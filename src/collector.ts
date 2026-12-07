import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { normalizeRepoPath } from "./parser";
import { EvidenceRecord, PlanManifest } from "./types";

const MAX_UNREFERENCED_FILE_BYTES = 1024 * 1024; // 1 MB cap for non-plan files

function safeExec(cmd: string, cwd: string): string {
  try {
    return execSync(cmd, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return "";
  }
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
  // 1. Single git call for changed file list
  const diffFilesRaw = safeExec(`git diff --name-only ${baseRef}..${headRef}`, repoRoot).trim();
  const changed_files = diffFilesRaw
    ? diffFilesRaw.split(/\r?\n/).filter(Boolean).map(normalizeRepoPath)
    : [];

  // 2. Single unified git diff call instead of N per-file subprocesses
  const unifiedDiff =
    changed_files.length > 0
      ? safeExec(`git diff -U0 --no-color ${baseRef}..${headRef}`, repoRoot)
      : "";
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

  for (const relPath of candidatePaths) {
    const absPath = path.resolve(repoRoot, relPath);
    if (!fs.existsSync(absPath)) continue;
    const stat = fs.statSync(absPath);
    if (!stat.isFile()) continue;

    existing_files.add(relPath);
    // Always read plan-referenced files; cap unreferenced changed files to avoid OOM on giant lockfiles/binaries
    if (planReferenced.has(relPath) || stat.size <= MAX_UNREFERENCED_FILE_BYTES) {
      file_contents.set(relPath, fs.readFileSync(absPath, "utf-8"));
    }
  }

  return {
    changed_files,
    existing_files,
    file_contents,
    diff_by_file,
    added_lines_by_file,
    findings: [],
  };
}
