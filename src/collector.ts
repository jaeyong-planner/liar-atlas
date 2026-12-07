import { execFileSync } from "child_process";
import * as path from "path";
import { readTestResults } from "./test-results";
import { assertValidPlan, comparePlanScope, normalizeRepoPath, parsePlanText } from "./parser";
import { EvidenceRecord, PlanManifest } from "./types";

const MAX_UNREFERENCED_FILE_BYTES = 1024 * 1024; // 1 MB cap for non-plan files

const MAX_REFERENCED_BYTES = 16 * 1024 * 1024;
const MAX_BATCH_BYTES = 64 * 1024 * 1024;

function git(cwd: string, args: string[], input?: string): Buffer {
  return execFileSync("git", args, { cwd, input, maxBuffer: MAX_BATCH_BYTES,
    stdio: ["pipe", "pipe", "pipe"] });
}

function resolveCommit(root: string, ref: string): string {
  return git(root, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).toString().trim();
}

function repoPath(name: string): string {
  const file = normalizeRepoPath(name);
  if (!file || path.win32.isAbsolute(file) || file.includes(":") ||
      file.split("/").some(part => !part || part === ".." || part === ".") || /[\x00-\x1f]/.test(file)) {
    throw new Error(`Invalid repository path: ${file}`);
  }
  return file;
}

type TreeEntry = { id: string; size: number };
function readTree(root: string, sha: string, file?: string): Map<string, TreeEntry> {
  const args = ["--literal-pathspecs", "ls-tree", "-r", "-l", "-z", sha];
  if (file) args.push("--", repoPath(file));
  const entries = new Map<string, TreeEntry>();
  for (const line of git(root, args).toString().split("\0")) {
    // Accept only ordinary blobs (100644/100755), never symlinks or submodules.
    const match = line.match(/^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/);
    if (match) entries.set(match[3], { id: match[1], size: Number(match[2]) });
  }
  return entries;
}

function readPlanAtCommit(root: string, sha: string, file: string): string | undefined {
  const name = repoPath(file);
  const entry = readTree(root, sha, name).get(name);
  if (!entry) return undefined;
  if (entry.size > MAX_REFERENCED_BYTES) throw new Error(`Plan exceeds size limit: ${name}`);
  return git(root, ["cat-file", "blob", entry.id]).toString();
}

/**
 * Parses a single unified `git diff -U0` output in O(N) into:
 *  - diff_by_file: per-file diff text
 *  - added_lines_by_file: exact 1-based new-file line numbers added in this PR
 */
function parseUnifiedDiff(unifiedDiff: string): {
  diff_by_file: Map<string, string>;
  added_lines_by_file: Map<string, Set<number>>;
} {
  const diff_by_file = new Map<string, string>();
  const added_lines_by_file = new Map<string, Set<number>>();
  if (!unifiedDiff) return { diff_by_file, added_lines_by_file };

  const lines = unifiedDiff.split(/\r?\n/);
  let currentFile: string | null = null;
  let currentLines: string[] = [];
  let currentNewLine = 0;

  const flush = () => {
    if (currentFile && currentLines.length > 0) {
      diff_by_file.set(currentFile, currentLines.join("\n"));
    }
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      currentLines = [line];
      currentNewLine = 0;
      const m = line.match(/^diff --git a\/.+ b\/(.+)$/);
      currentFile = m ? normalizeRepoPath(m[1].replace(/^"|"$/g, "")) : null;
      if (currentFile && !added_lines_by_file.has(currentFile)) {
        added_lines_by_file.set(currentFile, new Set<number>());
      }
      continue;
    }

    if (line.startsWith("+++ b/")) {
      const bPath = normalizeRepoPath(line.slice(6).replace(/^"|"$/g, ""));
      if (bPath !== currentFile) {
        currentFile = bPath;
        if (!added_lines_by_file.has(currentFile)) {
          added_lines_by_file.set(currentFile, new Set<number>());
        }
      }
      currentLines.push(line);
      continue;
    }

    if (currentFile) {
      currentLines.push(line);
      if (line.startsWith("@@ ")) {
        const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (hunk) {
          currentNewLine = Number(hunk[1]);
        }
      } else if (line.startsWith("+") && !line.startsWith("+++ ")) {
        if (currentNewLine > 0) {
          added_lines_by_file.get(currentFile)!.add(currentNewLine);
          currentNewLine++;
        }
      } else if (line.startsWith(" ")) {
        if (currentNewLine > 0) currentNewLine++;
      }
    }
  }

  flush();
  return { diff_by_file, added_lines_by_file };
}

export function collectEvidence(
  repoRoot: string,
  manifest: PlanManifest,
  baseRef: string,
  headRef: string
): EvidenceRecord {
  const baseSha = resolveCommit(repoRoot, baseRef);
  const headSha = resolveCommit(repoRoot, headRef);
  return collectAtCommits(repoRoot, manifest, baseSha, headSha);
}

function collectAtCommits(repoRoot: string, manifest: PlanManifest, baseSha: string, headSha: string): EvidenceRecord {
  const range = `${baseSha}..${headSha}`;
  const changed_files = git(repoRoot, ["diff", "--no-renames", "--name-only", "-z", range, "--"])
    .toString().split("\0").filter(Boolean);
  const unifiedDiff = changed_files.length ? git(repoRoot, [
    "-c", "core.quotePath=false", "diff", "--no-renames", "--no-ext-diff", "--no-textconv",
    "-U0", "--no-color", range, "--",
  ]).toString() : "";
  const { diff_by_file, added_lines_by_file } = parseUnifiedDiff(unifiedDiff);

  // 3. Collect all plan-referenced files + changed files
  const planReferenced = new Set<string>();
  for (const task of manifest.tasks) {
    for (const art of task.expected_artifacts) {
      planReferenced.add(normalizeRepoPath(art));
    }
    for (const testPath of task.expected_tests) {
      planReferenced.add(normalizeRepoPath(testPath));
    }
    for (const ac of task.acceptance_criteria) {
      if (ac.type === "file_exists" || ac.type === "test_pass") {
        planReferenced.add(normalizeRepoPath(ac.target));
      } else if (ac.type === "ast_symbol") {
        const [filePart] = ac.target.split("#");
        if (filePart) planReferenced.add(normalizeRepoPath(filePart));
      }
    }
  }

  const candidatePaths = new Set<string>([...planReferenced, ...changed_files]);
  const existing_files = new Set<string>();
  const file_contents = new Map<string, string>();

  const tree = readTree(repoRoot, headSha);
  const files: Array<[string, TreeEntry]> = [];
  let totalBytes = 0;
  for (const name of candidatePaths) {
    if (planReferenced.has(name)) repoPath(name);
    const entry = tree.get(name);
    if (!entry) continue;
    existing_files.add(name);
    if (!planReferenced.has(name) && entry.size > MAX_UNREFERENCED_FILE_BYTES) continue;
    totalBytes += entry.size + 128;
    if (entry.size > MAX_REFERENCED_BYTES || totalBytes > MAX_BATCH_BYTES) {
      throw new Error(`Evidence exceeds collection limit at ${name}`);
    }
    files.push([name, entry]);
  }

  if (files.length) {
    const input = files.map(([, entry]) => entry.id).join("\n") + "\n";
    const output = git(repoRoot, ["cat-file", "--batch"], input);
    let offset = 0;
    for (const [name, entry] of files) {
      const end = output.indexOf(10, offset);
      if (end < 0 || output.toString("ascii", offset, end) !== `${entry.id} blob ${entry.size}`) {
        throw new Error(`Incomplete Git evidence for ${name}`);
      }
      file_contents.set(name, output.toString("utf8", end + 1, end + 1 + entry.size));
      offset = end + entry.size + 2;
    }
  }
  return {
    base_sha: baseSha,
    head_sha: headSha,
    changed_files,
    existing_files,
    file_contents,
    diff_by_file,
    added_lines_by_file,
    findings: [],
  };
}

/** Shared CLI/SDK entry point. Plan, files, test results and scope are bound to resolved commits. */
export function collectPlanAudit(root: string, file: string, baseRef: string, headRef: string,
  options: { approvedPlanRef?: string; testResultsFile?: string } = {}) {
  const baseSha = resolveCommit(root, baseRef);
  const headSha = resolveCommit(root, headRef);
  const name = path.relative(root, path.resolve(root, file));
  const source = readPlanAtCommit(root, headSha, name);
  if (source === undefined) throw new Error(`Plan missing from audited commit: ${name}`);
  const manifest = parsePlanText(name, source);
  assertValidPlan(manifest);
  const evidence = collectAtCommits(root, manifest, baseSha, headSha);
  if (options.testResultsFile) evidence.test_results = readTestResults(options.testResultsFile, headSha);
  const approvedSha = options.approvedPlanRef ? resolveCommit(root, options.approvedPlanRef) : baseSha;
  const previous = readPlanAtCommit(root, approvedSha, name);
  if (options.approvedPlanRef && previous === undefined) throw new Error("Approved plan missing from specified revision.");
  if (previous !== undefined) {
    const approved = parsePlanText(name, previous);
    assertValidPlan(approved);
    evidence.approved_plan = { sha: approvedSha, hash: approved.plan_hash };
    evidence.plan_changes = comparePlanScope(approved, manifest);
  }
  return { manifest, evidence };
}
