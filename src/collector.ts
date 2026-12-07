import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { EvidenceRecord, PlanManifest } from "./types";

function safeExec(cmd: string, cwd: string): string {
  try {
    return execSync(cmd, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

export function collectEvidence(
  repoRoot: string,
  manifest: PlanManifest,
  baseRef: string,
  headRef: string
): EvidenceRecord {
  const diffFilesRaw = safeExec(`git diff --name-only ${baseRef}..${headRef}`, repoRoot);
  const changed_files = diffFilesRaw
    ? diffFilesRaw.split(/\r?\n/).filter(Boolean)
    : [];

  const candidatePaths = new Set<string>(changed_files);
  for (const task of manifest.tasks) {
    for (const art of task.expected_artifacts) {
      candidatePaths.add(art);
    }
    for (const testPath of task.expected_tests) {
      candidatePaths.add(testPath);
    }
  }

  const existing_files = new Set<string>();
  const file_contents = new Map<string, string>();
  const diff_by_file = new Map<string, string>();

  for (const relPath of candidatePaths) {
    const absPath = path.resolve(repoRoot, relPath);
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      existing_files.add(relPath);
      file_contents.set(relPath, fs.readFileSync(absPath, "utf-8"));
    }
    if (changed_files.includes(relPath)) {
      const fileDiff = safeExec(`git diff -U5 ${baseRef}..${headRef} -- "${relPath}"`, repoRoot);
      if (fileDiff) {
        diff_by_file.set(relPath, fileDiff);
      }
    }
  }

  return {
    changed_files,
    existing_files,
    file_contents,
    diff_by_file,
    findings: [],
  };
}
