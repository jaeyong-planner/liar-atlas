import { scanFileFindings, ScanFileOptions } from "./detector";
import { StaticFinding } from "./types";

// Limit Go's existing text rules to the requested function or method. A return
// type or parameter can itself contain braces, as can strings and comments.
export function scanGoSymbols(file: string, source: string, names: Set<string>, options: ScanFileOptions) {
  const findings: StaticFinding[] = [];
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`|\w+|[{}()\[\]]|\n/g;
  let line = 1;
  let depth = 0;
  let inType = false;
  let params = 0;
  let start = -1;
  let offset = 0;
  let previous = "";
  for (const match of source.matchAll(tokens)) {
    const token = match[0];
    if (token === "\n" || token.startsWith("/") || token.startsWith("`")) {
      line += token === "\n" ? 1 : token.split("\n").length - 1;
      continue;
    }
    if (token === "func" && !depth && !params && start < 0) {
      const declaration = /^func\s+(?:\([^)]*\)\s*)?(\w+)\b/.exec(source.slice(match.index));
      if (declaration && names.has(declaration[1])) {
        start = match.index!;
        offset = line - 1;
      }
    }
    if (token === "(" || token === "[") params++;
    if (token === ")" || token === "]") params--;
    if (token === "{" && !params) {
      if (!depth) inType = previous === "struct" || previous === "interface";
      depth++;
    } else if (token === "}" && !params) {
      if (depth === 1 && !inType && start >= 0) {
        const body = source.slice(start, match.index! + 1);
        findings.push(...scanFileFindings(file, body, { ...options, offset }));
        start = -1;
      }
      depth = Math.max(0, depth - 1);
    }
    previous = token;
  }
  return findings;
}
