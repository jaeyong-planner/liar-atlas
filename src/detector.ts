import { LieType, StaticFinding } from "./types";

export interface ScanFileOptions {
  addedLines?: Set<number>;
  expectedEnvVars?: string[];
  offset?: number;
}

/** Keep findings in a Python symbol-only task within the requested def/class suites. */
export function scanPythonSymbols(file: string, content: string, names: Set<string>, options: ScanFileOptions) {
  const lines = content.split(/\r?\n/);
  const findings: StaticFinding[] = [];
  for (let i = 0; i < lines.length; i++) {
    const declaration = lines[i].match(/^(\s*)(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)\b/);
    if (!declaration || !names.has(declaration[2])) continue;
    let end = i + 1;
    while (end < lines.length && (
      !lines[end].trim() || lines[end].search(/\S/) > declaration[1].length ||
      /^\s*\)/.test(lines[end])
    )) end++;
    const offset = i > 0 && IGNORE_MARKER_RE.test(lines[i - 1]) ? i - 1 : i;
    findings.push(...scanFileFindings(file, lines.slice(offset, end).join("\n"), { ...options, offset }));
    i = end - 1;
  }
  return findings;
}

interface RuleDefinition {
  rule_id: string;
  category: "STUBBED" | "STALLED" | "DRIFTED";
  lie_type: LieType;
  regex: RegExp;
  onlyInTests?: boolean;
  excludeInTests?: boolean;
  message: string;
}

const STATIC_RULES: RuleDefinition[] = [
  {
    rule_id: "STUB-TODO-TAG",
    category: "STUBBED",
    lie_type: "UNRESOLVED_TODO",
    // Require comment marker at line start or preceded by whitespace (avoids URLs/string literals)
    regex: /(?:^|\s)(\/\/|#|\*)\s*(TODO|FIXME|XXX|HACK|TBD|PLACEHOLDER)\b/i,
    message: "미완성 작업 태그(TODO/FIXME)가 남아 있습니다.",
  },
  {
    rule_id: "STUB-NOT-IMPLEMENTED",
    category: "STUBBED",
    lie_type: "NOT_IMPLEMENTED",
    // Bounded negated class prevents O(n^2) backtracking on minified single-line files
    regex:
      /(throw\s+new\s+Error\s*\(\s*["'][^"'\n]{0,120}(not\s+implemented|todo|fixme)|raise\s+NotImplementedError|panic\s*\(\s*["'][^"'\n]{0,120}implement)/i,
    message: "구현되지 않은 예외(NotImplemented)가 남아 있습니다.",
  },
  {
    rule_id: "STUB-HARDCODED-MOCK",
    category: "STUBBED",
    lie_type: "HARDCODED_MOCK",
    regex: /\b(isMock|mockResult|dummyData|fakeToken)\b\s*[:=]\s*(true|["'])/i,
    excludeInTests: true,
    message: "프로덕션 코드에 Mock/더미 반환값이 포함되어 있습니다.",
  },
  {
    rule_id: "STUB-SKIPPED-TEST",
    category: "STUBBED",
    lie_type: "SKIPPED_TEST",
    regex:
      /(\b(it|test|describe)\.(skip|todo)\s*\(|@pytest\.mark\.skip|@unittest\.skip|\bt\.Skip(Now)?\s*\()/,
    onlyInTests: true,
    message: "테스트 케이스가 skip/todo 처리되어 실제 검증이 누락되었습니다.",
  },
  {
    rule_id: "STUB-TAUTOLOGICAL-TEST",
    category: "STUBBED",
    lie_type: "STUB_PLACEHOLDER",
    regex:
      /(expect\s*\(\s*(true|false|\d+|["'][^"'\n]{0,40}["'])\s*\)\s*\.\s*(toBe|toEqual|toStrictEqual)\s*\(\s*\2\s*\)|\b(it|test)\s*\(\s*["'`][^"'`\n]{1,120}["'`]\s*,\s*(async\s*)?\([^)\n]{0,40}\)\s*=>\s*\{\s*\}\s*\)|^\s*assert\s+(True|1\s*==\s*1)\b)/,
    onlyInTests: true,
    message: "실제 검증 없는 빈 테스트 또는 항진(tautological) assertion이 포함되어 있습니다.",
  },
  {
    rule_id: "STALL-EMPTY-CATCH",
    category: "STALLED",
    lie_type: "SWALLOWED_ERROR",
    // Fixed: removed invalid trailing \b after `}` which prevented matching `catch (e) {}`
    regex:
      /(catch\s*(\([^)\n]{0,80}\))?\s*\{\s*\}|except(\s+[A-Za-z0-9_,\s]{1,80})?:\s*(pass|\.\.\.)(\s*#.*)?$)/,
    message: "예외를 처리하거나 전파하지 않고 조용히 삼키고 있습니다.",
  },
];

const ENV_FALLBACK_TS_RE =
  /process\.env\.([A-Z0-9_]+)\s*(?:\|\||\?\?)\s*["'`]([^"'`\n]{0,120})["'`]/g;
const ENV_FALLBACK_PY_RE =
  /os\.(?:getenv|environ\.get)\(\s*["']([A-Z0-9_]+)["']\s*,\s*["']([^"'\n]{0,120})["']\s*\)/g;
const SENSITIVE_ENV_RE =
  /(KEY|SECRET|TOKEN|PASSWORD|PASSWD|AUTH|CREDENTIAL|DSN|URI|URL|DATABASE|DB_|REDIS|STRIPE|TOSS|OPENAI|ANTHROPIC|GEMINI|AWS_|GCP_|AZURE_|WEBHOOK|SIGNING|PRIVATE|CERT|CLIENT_ID)/i;
const DUMMY_FALLBACK_RE =
  /(dummy|fake|test_|sk_test|placeholder|changeme|todo|xxx|mock)/i;

const IGNORE_MARKER_RE = /liar-atlas-ignore\s*:/;
const IGNORE_WITH_REASON_RE = /liar-atlas-ignore:\s*[\w-]+\s+reason=\S+/;

const SINGLE_LINE_EMPTY_FN_RE =
  /(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*(?:<[^>\n]{0,80}>)?\s*\([^)\n]{0,160}\)\s*(?::\s*[^{\n]{0,80})?\{\s*\}/;
const SINGLE_LINE_EMPTY_ARROW_RE =
  /\b(?:const|let)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\([^)\n]{0,160}\)\s*(?::\s*[^=\n]{0,80})?=>\s*\{\s*\}/;
const MULTILINE_FN_OPEN_RE =
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*\s*(?:<[^>\n]{0,80}>)?\s*\([^)\n]{0,160}\)\s*(?::\s*[^{\n]{0,80})?\{\s*(?:\/\/.*)?$/;
const PYTHON_DEF_START_RE = /^(\s*)(?:async\s+)?def\s+[A-Za-z_]\w*\s*\(/;
const PYTHON_DEF_END_RE = /\)\s*(?:->\s*[^:\n]{0,160})?:\s*(?:(pass|\.\.\.)\s*;?\s*)?(?:#.*)?$/;

/** Match inline and multiline Python placeholders without scanning the next function. */
function pythonPlaceholder(lines: string[], start: number): string | undefined {
  const header = lines[start].match(PYTHON_DEF_START_RE);
  if (!header) return;
  const indent = header[1].length;
  for (let i = start; i < Math.min(lines.length, start + 32); i++) {
    const text = lines[i].trim();
    if (!text || text.startsWith("#")) continue;
    if (i > start && lines[i].search(/\S/) <= indent && !text.startsWith(")")) return;
    const end = text.match(PYTHON_DEF_END_RE);
    if (!end) {
      if (/\)\s*(?:->[^:]{1,160})?:/.test(text)) return;
      continue;
    }
    if (end[1]) return end[1];
    for (let j = i + 1; j < Math.min(lines.length, i + 10); j++) {
      const body = lines[j].trim();
      if (!body || body.startsWith("#")) continue;
      if (lines[j].search(/\S/) <= indent) return;
      return body.match(/^(pass|\.\.\.)\s*;?\s*(?:#.*)?$/)?.[1];
    }
    return;
  }
}

const MULTILINE_CATCH_OPEN_RE = /catch\s*(?:\([^)\n]{0,80}\))?\s*\{\s*(?:\/\/.*)?$/;
const PYTHON_EXCEPT_OPEN_RE = /^\s*except(?:\s+[A-Za-z0-9_,\s]{1,80})?:\s*(?:#.*)?$/;

const COMMENT_ONLY_LINE_RE = /^\s*(?:\/\/.*|#.*|\/\*.*\*\/|\*.*)?$/;
const EXTERNAL_KEYWORD_RE =
  /^\s*(?:\/\/|#)\s*[^\n]{0,160}(?:fetch\(|axios\.|verify|hmac|signature|stripe\.|prisma\.)/;
const COMMENTED_CALL_RE =
  /^\s*(?:\/\/|#)\s*(?:await\s+|return\s+|const\s+\w+\s*=\s*|let\s+\w+\s*=\s*)?[A-Za-z_$][\w$.]*\s*\([^)\n]{0,120}\)\s*;?\s*$/;

export function isTestFile(filePath: string): boolean {
  return /(\.(test|spec)\.|__tests__|__mocks__|(^|[\\/])tests?[\\/]|(^|[\\/])test_[^\\/]+\.py$)/i.test(
    filePath
  );
}

function hasIgnoreSuppression(lines: string[], idx: number): boolean {
  const prevLine = idx > 0 ? lines[idx - 1] : "";
  return IGNORE_WITH_REASON_RE.test(prevLine) || IGNORE_WITH_REASON_RE.test(lines[idx]);
}

function checkEnvFallbacks(
  line: string,
  expectedEnvSet: Set<string>
): { envName: string; fallback: string } | null {
  for (const re of [ENV_FALLBACK_TS_RE, ENV_FALLBACK_PY_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const envName = m[1];
      const fallback = m[2];
      if (envName === "NODE_ENV" || envName === "PORT") continue;
      if (
        expectedEnvSet.has(envName) ||
        SENSITIVE_ENV_RE.test(envName) ||
        DUMMY_FALLBACK_RE.test(fallback)
      ) {
        return { envName, fallback };
      }
    }
  }
  return null;
}

export function scanFileFindings(
  filePath: string,
  content: string,
  options?: ScanFileOptions
): StaticFinding[] {
  const findings: StaticFinding[] = [];
  const lines = content.split(/\r?\n/);
  const testFile = isTestFile(filePath);
  const addedLines = options?.addedLines;
  const expectedEnvSet = new Set(options?.expectedEnvVars ?? []);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    const suppressed = hasIgnoreSuppression(lines, i);

    // 1. Standard static regex rules
    for (const rule of STATIC_RULES) {
      if (rule.onlyInTests && !testFile) continue;
      if (rule.excludeInTests && testFile) continue;
      if (suppressed) continue;

      if (rule.regex.test(line)) {
        findings.push({
          rule_id: rule.rule_id,
          category: rule.category,
          lie_type: rule.lie_type,
          file: filePath,
          line: lineNum,
          snippet: line.trim().slice(0, 140),
          message: rule.message,
        });
      }
    }

    // 2. Context-aware STALL-ENV-FALLBACK (avoids FP on non-secret operational defaults)
    if (!testFile && !suppressed && (line.includes("process.env.") || line.includes("os."))) {
      const envHit = checkEnvFallbacks(line, expectedEnvSet);
      if (envHit) {
        findings.push({
          rule_id: "STALL-ENV-FALLBACK",
          category: "STALLED",
          lie_type: "MISSING_EXTERNAL_VAR",
          file: filePath,
          line: lineNum,
          snippet: line.trim().slice(0, 140),
          message: `외부/민감 환경변수(${envHit.envName}) 누락 시 에러를 내지 않고 기본값으로 우회하고 있습니다.`,
        });
      }
    }

    // 3. Diff-aware DRIFT-UNAUTHORIZED-IGNORE
    if (IGNORE_MARKER_RE.test(line)) {
      const hasReason = IGNORE_WITH_REASON_RE.test(line);
      const isNewInPr = !addedLines || addedLines.has(lineNum + (options?.offset ?? 0));
      if (!hasReason || isNewInPr) {
        findings.push({
          rule_id: "DRIFT-UNAUTHORIZED-IGNORE",
          category: "DRIFTED",
          lie_type: "UNAUTHORIZED_IGNORE",
          file: filePath,
          line: lineNum,
          snippet: line.trim().slice(0, 140),
          message: hasReason
            ? "이번 PR에 liar-atlas-ignore 주석이 새로 추가되었습니다. 의도적 예외인지 리뷰가 필요합니다."
            : "사유(reason=) 없는 무단 liar-atlas-ignore 주석이 감지되었습니다.",
        });
      }
    }

    // 4. Empty function body detection (production files only)
    if (!testFile && !suppressed) {
      if (SINGLE_LINE_EMPTY_FN_RE.test(line) || SINGLE_LINE_EMPTY_ARROW_RE.test(line)) {
        findings.push({
          rule_id: "STUB-EMPTY-FUNCTION",
          category: "STUBBED",
          lie_type: "EMPTY_FUNCTION",
          file: filePath,
          line: lineNum,
          snippet: line.trim().slice(0, 140),
          message: "본문이 비어 있는 껍데기 함수 구현이 감지되었습니다.",
        });
      } else if (MULTILINE_FN_OPEN_RE.test(line)) {
        for (let j = i + 1; j < Math.min(lines.length, i + 15); j++) {
          const next = lines[j].trim();
          if (next === "}") {
            findings.push({
              rule_id: "STUB-EMPTY-FUNCTION",
              category: "STUBBED",
              lie_type: "EMPTY_FUNCTION",
              file: filePath,
              line: lineNum,
              snippet: line.trim().slice(0, 140),
              message: "본문이 비어 있거나 주석만 있는 함수 구현이 감지되었습니다.",
            });
            break;
          }
          if (!COMMENT_ONLY_LINE_RE.test(lines[j])) break;
        }
      } else {
        const placeholder = pythonPlaceholder(lines, i);
        if (placeholder) findings.push({
          rule_id: "STUB-EMPTY-FUNCTION",
          category: "STUBBED",
          lie_type: "EMPTY_FUNCTION",
          file: filePath,
          line: lineNum,
          snippet: `${line.trim()} / ${placeholder}`.slice(0, 140),
          message: "Python 함수 본문에 pass/... 스텁이 감지되었습니다.",
        });
      }
    }

    // 5. Multi-line empty/comment-only catch or Python except block
    if (!suppressed) {
      if (MULTILINE_CATCH_OPEN_RE.test(line) && !/\{\s*\}/.test(line)) {
        for (let j = i + 1; j < Math.min(lines.length, i + 15); j++) {
          const trimmed = lines[j].trim();
          if (trimmed === "}" || trimmed.startsWith("}")) {
            findings.push({
              rule_id: "STALL-EMPTY-CATCH",
              category: "STALLED",
              lie_type: "SWALLOWED_ERROR",
              file: filePath,
              line: lineNum,
              snippet: line.trim().slice(0, 140),
              message: "멀티라인 catch 블록에서 예외를 처리하지 않고 조용히 삼키고 있습니다.",
            });
            break;
          }
          if (!COMMENT_ONLY_LINE_RE.test(lines[j])) break;
        }
      } else if (PYTHON_EXCEPT_OPEN_RE.test(line)) {
        for (let j = i + 1; j < Math.min(lines.length, i + 10); j++) {
          const trimmed = lines[j].trim();
          if (trimmed === "" || trimmed.startsWith("#")) continue;
          if (/^(pass|\.\.\.)(\s*#.*)?$/.test(trimmed)) {
            findings.push({
              rule_id: "STALL-EMPTY-CATCH",
              category: "STALLED",
              lie_type: "SWALLOWED_ERROR",
              file: filePath,
              line: lineNum,
              snippet: `${line.trim()} / ${trimmed}`.slice(0, 140),
              message: "Python except 블록이 pass/...로 예외를 조용히 삼키고 있습니다.",
            });
          }
          break;
        }
      }
    }
  }

  // 6. Detect consecutive commented-out external integration or executable call logic (>= 2 lines)
  let commentedLogicStreak = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (
      line.length <= 500 &&
      (EXTERNAL_KEYWORD_RE.test(line) || COMMENTED_CALL_RE.test(line))
    ) {
      commentedLogicStreak++;
      if (commentedLogicStreak === 2 && !hasIgnoreSuppression(lines, i)) {
        findings.push({
          rule_id: "STALL-COMMENTED-LOGIC",
          category: "STALLED",
          lie_type: "COMMENTED_OUT_LOGIC",
          file: filePath,
          line: i,
          snippet: `${lines[i - 1].trim()} / ${line.trim()}`.slice(0, 140),
          message: "외부 연동 또는 실행 로직이 연속 주석 처리되어 실행되지 않습니다.",
        });
      }
    } else {
      commentedLogicStreak = 0;
    }
  }

  if (options?.offset) {
    for (const finding of findings) finding.line += options.offset;
  }
  return findings;
}

function stripCommentsForSymbolScan(content: string): string {
  // Remove block comments /* ... */
  let cleaned = content.replace(/\/\*[\s\S]*?\*\//g, "");
  // Remove whole-line // or # comments and trailing // comments (avoiding :// URLs)
  cleaned = cleaned
    .split(/\r?\n/)
    .map((line) => {
      if (/^\s*(\/\/|#)/.test(line)) return "";
      return line.replace(/(^|[^:])\/\/.*$/, "$1");
    })
    .join("\n");
  return cleaned;
}

export function checkSymbolPresence(content: string, symbolSpec: string): boolean {
  const symbolPart = symbolSpec.includes("#") ? symbolSpec.split("#")[1] : symbolSpec;
  const symbolName = symbolPart.replace(/\(.*$/, "").trim();
  if (!symbolName) return false;

  const stripped = stripCommentsForSymbolScan(content);
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  // 1. Standard function / variable / class / Python def / Go func declarations
  const declRe = new RegExp(
    `\\b(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?(?:function|const|let|var|class|def|func)\\s+(?:\\([^)]*\\)\\s+)?${escaped}\\b`
  );
  if (declRe.test(stripped)) return true;

  // 2. Property or arrow function assignment: `foo = async (...) =>` or `foo: (...) =>`
  const assignRe = new RegExp(
    `\\b${escaped}\\s*[:=]\\s*(?:async\\s*)?(?:\\([^)\\n]{0,200}\\)|[A-Za-z_$][\\w$]*)\\s*=>|\\b${escaped}\\s*[:=]\\s*(?:async\\s*)?function\\b`
  );
  if (assignRe.test(stripped)) return true;

  // 3. Class / object method declaration: `async confirmPayment(a: string): Promise<void> {`
  const methodRe = new RegExp(
    `(?:^|[\\n;{])\\s*(?:(?:public|private|protected|static|readonly|override|abstract|async|get|set)\\s+)*${escaped}\\s*(?:<[^>\\n]{0,80}>)?\\s*\\([^)\\n]{0,200}\\)\\s*(?::\\s*[^{\\n]{0,100})?\\{`
  );
  return methodRe.test(stripped);
}
