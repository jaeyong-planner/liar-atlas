import { readFileSync } from "node:fs";
import { normalizeRepoPath } from "./parser";
import { TestOutcome } from "./types";

/** Read the trusted CI runner's per-file results for the exact audited revision. */
export function readTestResults(file: string, headSha: string): Map<string, TestOutcome> {
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (data?.head_sha !== headSha || !Array.isArray(data.tests)) {
    throw new Error("Test report must contain the audited head_sha and a tests array.");
  }
  const results = new Map<string, TestOutcome>();
  for (const row of data.tests) {
    if (typeof row?.file !== "string" || !row.file.trim() || !["PASS", "FAIL", "SKIPPED"].includes(row.status)) {
      throw new Error("Invalid test result. Expected file and PASS, FAIL or SKIPPED.");
    }
    const name = normalizeRepoPath(row.file);
    if (results.has(name)) throw new Error(`Duplicate test result: ${name}`);
    results.set(name, row.status);
  }
  return results;
}
