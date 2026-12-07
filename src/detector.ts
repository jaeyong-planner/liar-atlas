import { LieType, StaticFinding } from "./types";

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
    regex: /(\/\/|#|\*)\s*(TODO|FIXME|XXX|HACK|TBD|PLACEHOLDER)\b/i,
    message: "미완성 작업 태그(TODO/FIXME)가 남아 있습니다.",
  },
  {
    rule_id: "STUB-NOT-IMPLEMENTED",
    category: "STUBBED",
    lie_type: "NOT_IMPLEMENTED",
    regex: /(throw\s+new\s+Error\s*\(\s*["'].*(not\s+implemented|todo|fixme)|raise\s+NotImplementedError|panic\s*\(\s*["'].*implement)/i,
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
    regex: /(\b(it|test|describe)\.(skip|todo)\s*\(|@pytest\.mark\.skip|@unittest\.skip|\bt\.Skip(Now)?\s*\()/,
    onlyInTests: true,
    message: "테스트 케이스가 skip/todo 처리되어 실제 검증이 누락되었습니다.",
  },
  {
    rule_id: "STALL-ENV-FALLBACK",
    category: "STALLED",
    lie_type: "MISSING_EXTERNAL_VAR",
    regex: /(process\.env\.(?!NODE_ENV|PORT)[A-Z0-9_]+\s*(\|\||\?\?)\s*["'`]|os\.(getenv|environ\.get)\(\s*["'][A-Z0-9_]+["']\s*,\s*["'])/,
    excludeInTests: true,
    message: "외부 환경변수 누락 시 에러를 내지 않고 하드코딩된 기본값으로 우회하고 있습니다.",
  },
  {
    rule_id: "STALL-EMPTY-CATCH",
    category: "STALLED",
    lie_type: "SWALLOWED_ERROR",
    regex: /(catch\s*(\([^)]*\))?\s*\{\s*\}|except(\s+[A-Za-z0-9_,\s]+)?:\s*(pass|\.\.\.))\b/,
    message: "예외를 처리하거나 전파하지 않고 조용히 삼키고 있습니다.",
  },
  {
    rule_id: "DRIFT-UNAUTHORIZED-IGNORE",
    category: "DRIFTED",
    lie_type: "UNAUTHORIZED_IGNORE",
    regex: /liar-atlas-ignore\s*:/,
    message: "liar-atlas-ignore 주석이 추가되었습니다. 의도적 예외인지 리뷰가 필요합니다.",
  },
];

function isTestFile(filePath: string): boolean {
  return /(\.(test|spec)\.|__tests__|__mocks__|\/tests?\/)/i.test(filePath);
}

export function scanFileFindings(filePath: string, content: string): StaticFinding[] {
  const findings: StaticFinding[] = [];
  const lines = content.split(/\r?\n/);
  const testFile = isTestFile(filePath);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    // Respect explicit ignore with reason on previous or current line
    const prevLine = i > 0 ? lines[i - 1] : "";
    const hasIgnoreWithReason = /liar-atlas-ignore:\s*[\w-]+\s+reason=/.test(prevLine) ||
      /liar-atlas-ignore:\s*[\w-]+\s+reason=/.test(line);

    for (const rule of STATIC_RULES) {
      if (rule.onlyInTests && !testFile) continue;
      if (rule.excludeInTests && testFile) continue;
      if (hasIgnoreWithReason && rule.rule_id !== "DRIFT-UNAUTHORIZED-IGNORE") continue;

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
  }

  // Detect consecutive commented-out external integration logic (>= 2 lines)
  let commentedLogicStreak = 0;
  const externalKeywordRe = /^\s*(\/\/|#)\s*.*(fetch\(|axios\.|verify|hmac|signature|stripe\.|prisma\.)/;
  for (let i = 0; i < lines.length; i++) {
    if (externalKeywordRe.test(lines[i])) {
      commentedLogicStreak++;
      if (commentedLogicStreak === 2) {
        findings.push({
          rule_id: "STALL-COMMENTED-LOGIC",
          category: "STALLED",
          lie_type: "COMMENTED_OUT_LOGIC",
          file: filePath,
          line: i,
          snippet: `${lines[i - 1].trim()} / ${lines[i].trim()}`.slice(0, 140),
          message: "외부 연동 또는 검증 로직이 연속 주석 처리되어 실행되지 않습니다.",
        });
      }
    } else {
      commentedLogicStreak = 0;
    }
  }

  return findings;
}

export function checkSymbolPresence(content: string, symbolSpec: string): boolean {
  const symbolPart = symbolSpec.includes("#") ? symbolSpec.split("#")[1] : symbolSpec;
  const symbolName = symbolPart.replace(/\(.*$/, "").trim();
  if (!symbolName) return true;
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const declRe = new RegExp(`\\b(function|async\\s+function|const|let|class|def|func)\\s+${escaped}\\b|\\b${escaped}\\s*[:=]\\s*(async\\s*)?\\(`);
  return declRe.test(content);
}
