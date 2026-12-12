import * as ts from "typescript";
import { isTestFile, scanFileFindings, ScanFileOptions } from "./detector";
import { AcceptanceCriterion, StaticFinding } from "./types";

const TS_JS_EXT_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const EXTERNAL_CALL_RE =
  /(fetch|axios|got|superagent|stripe|toss|prisma|client|gateway|provider|sdk|api|http|request|charge|confirm|approve|webhook|db|repo|repository|order|payment)/i;

export function isTsOrJsFile(filePath: string): boolean {
  return TS_JS_EXT_RE.test(filePath);
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

export function parseTsAst(filePath: string, content: string): ts.SourceFile | null {
  if (!isTsOrJsFile(filePath)) return null;
  try {
    return ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(filePath)
    );
  } catch {
    return null;
  }
}

function getLineNumber(sf: ts.SourceFile, pos: number): number {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function isTrivialLiteralExpression(expr: ts.Expression | undefined): boolean {
  if (!expr) return true;
  if (
    ts.isStringLiteral(expr) ||
    ts.isNoSubstitutionTemplateLiteral(expr) ||
    ts.isNumericLiteral(expr) ||
    expr.kind === ts.SyntaxKind.TrueKeyword ||
    expr.kind === ts.SyntaxKind.FalseKeyword ||
    expr.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(expr) && expr.text === "undefined")
  ) {
    return true;
  }
  if (ts.isObjectLiteralExpression(expr) && expr.properties.length === 0) return true;
  if (ts.isArrayLiteralExpression(expr) && expr.elements.length === 0) return true;
  return false;
}

function bodyReferencesAnyParam(
  body: ts.ConciseBody,
  paramNames: Set<string>
): boolean {
  if (paramNames.size === 0) return true;
  let used = false;
  const visit = (node: ts.Node) => {
    if (used) return;
    if (ts.isIdentifier(node) && paramNames.has(node.text)) {
      // Exclude property name on `obj.param` unless it's a shorthand property assignment
      const parent = node.parent;
      if (
        parent &&
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node
      ) {
        return;
      }
      if (parent && ts.isPropertyAssignment(parent) && parent.name === node) {
        return;
      }
      used = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return used;
}

function collectParamNames(params: ts.NodeArray<ts.ParameterDeclaration>): Set<string> {
  const names = new Set<string>();
  for (const p of params) {
    if (ts.isIdentifier(p.name) && !p.name.text.startsWith("_")) {
      names.add(p.name.text);
    }
  }
  return names;
}

function isConstantStubFunction(
  params: ts.NodeArray<ts.ParameterDeclaration>,
  body: ts.ConciseBody | undefined
): "empty" | "constant_stub" | null {
  if (!body) return null;
  if (ts.isBlock(body)) {
    if (body.statements.length === 0) return "empty";
    if (body.statements.length === 1 && ts.isReturnStatement(body.statements[0])) {
      const paramNames = collectParamNames(params);
      if (
        paramNames.size > 0 &&
        isTrivialLiteralExpression(body.statements[0].expression) &&
        !bodyReferencesAnyParam(body, paramNames)
      ) {
        return "constant_stub";
      }
    }
    return null;
  }
  // Expression-bodied arrow function: `(a, b) => true`
  const paramNames = collectParamNames(params);
  if (
    paramNames.size > 0 &&
    isTrivialLiteralExpression(body) &&
    !bodyReferencesAnyParam(body, paramNames)
  ) {
    return "constant_stub";
  }
  return null;
}

function hasIgnoreLine(lines: string[], lineNum: number): boolean {
  const idx = lineNum - 1;
  const prev = idx > 0 ? lines[idx - 1] : "";
  const curr = lines[idx] ?? "";
  const re = /liar-atlas-ignore:\s*[\w-]+\s+reason=\S+/;
  return re.test(prev) || re.test(curr);
}

function declarationName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) && node.body) return node.name?.text;
  if (ts.isClassDeclaration(node)) return node.name?.text;
  if ((ts.isMethodDeclaration(node) && node.body) ||
      (ts.isVariableDeclaration(node) && node.initializer) ||
      (ts.isPropertyAssignment(node) &&
       (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)))) {
    if (ts.isIdentifier(node.name)) return node.name.text;
  }
  return undefined;
}

/** Return null for non-TS/JS sources so callers can use the fallback verifier. */
export function verifyTsAstSymbol(
  filePath: string,
  content: string,
  symbolSpec: string
): boolean | null {
  const sf = parseTsAst(filePath, content);
  if (!sf) return null;

  const symbolPart = symbolSpec.includes("#") ? symbolSpec.split("#")[1] : symbolSpec;
  const symbolName = symbolPart.replace(/\(.*$/, "").trim();
  if (!symbolName) return false;

  const visit = (node: ts.Node): boolean | undefined =>
    declarationName(node) === symbolName ? true : ts.forEachChild(node, visit);
  return visit(sf) === true;
}

/**
 * Tier 1 AST Hygiene & Stub Scanner for TS/JS files.
 * Complements regex rules with syntax-accurate detection of:
 *  - Empty catch blocks (any formatting/comments)
 *  - Empty function/method bodies
 *  - Unused-parameter constant-return stubs (`function verify(a, b) { return true; }`)
 *  - Empty or tautological test cases
 */
export function scanTsAstFindings(
  filePath: string,
  content: string,
  scope?: { names: ReadonlySet<string>; options: ScanFileOptions }
): StaticFinding[] {
  const sf = parseTsAst(filePath, content);
  if (!sf) return [];

  const findings: StaticFinding[] = [];
  const lines = content.split(/\r?\n/);
  const testFile = isTestFile(filePath);

  const pushUnique = (finding: StaticFinding) => {
    const dup = findings.some(
      (f) => f.line === finding.line && f.lie_type === finding.lie_type
    );
    if (!dup) findings.push(finding);
  };

  const visit = (node: ts.Node) => {
    // 1. Empty catch clause (AST guarantees comments/whitespace are ignored)
    if (ts.isCatchClause(node) && node.block.statements.length === 0) {
      const lineNum = getLineNumber(sf, node.getStart(sf));
      if (!hasIgnoreLine(lines, lineNum)) {
        pushUnique({
          rule_id: "AST-EMPTY-CATCH",
          category: "STALLED",
          lie_type: "SWALLOWED_ERROR",
          file: filePath,
          line: lineNum,
          snippet: (lines[lineNum - 1] ?? "").trim().slice(0, 140),
          message: "AST 분석: catch 블록에 실행 문장이 없어 예외가 조용히 삼켜집니다.",
        });
      }
    }

    // 2. Production function/method empty or constant-return stub
    if (!testFile) {
      if (ts.isFunctionDeclaration(node) && node.body) {
        const stubKind = isConstantStubFunction(node.parameters, node.body);
        if (stubKind) {
          const lineNum = getLineNumber(sf, node.getStart(sf));
          if (!hasIgnoreLine(lines, lineNum)) {
            pushUnique({
              rule_id: stubKind === "empty" ? "AST-EMPTY-FUNCTION" : "AST-CONSTANT-STUB",
              category: "STUBBED",
              lie_type: stubKind === "empty" ? "EMPTY_FUNCTION" : "STUB_PLACEHOLDER",
              file: filePath,
              line: lineNum,
              snippet: (lines[lineNum - 1] ?? "").trim().slice(0, 140),
              message:
                stubKind === "empty"
                  ? "AST 분석: 본문이 비어 있는 함수 선언이 감지되었습니다."
                  : "AST 분석: 파라미터를 사용하지 않고 고정 상수만 반환하는 스텁 함수가 감지되었습니다.",
            });
          }
        }
      } else if (ts.isMethodDeclaration(node) && node.body) {
        const stubKind = isConstantStubFunction(node.parameters, node.body);
        if (stubKind) {
          const lineNum = getLineNumber(sf, node.getStart(sf));
          if (!hasIgnoreLine(lines, lineNum)) {
            pushUnique({
              rule_id: stubKind === "empty" ? "AST-EMPTY-FUNCTION" : "AST-CONSTANT-STUB",
              category: "STUBBED",
              lie_type: stubKind === "empty" ? "EMPTY_FUNCTION" : "STUB_PLACEHOLDER",
              file: filePath,
              line: lineNum,
              snippet: (lines[lineNum - 1] ?? "").trim().slice(0, 140),
              message:
                stubKind === "empty"
                  ? "AST 분석: 본문이 비어 있는 클래스 메서드가 감지되었습니다."
                  : "AST 분석: 파라미터를 사용하지 않고 고정 상수만 반환하는 스텁 메서드가 감지되었습니다.",
            });
          }
        }
      } else if (
        ts.isVariableDeclaration(node) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
      ) {
        const fn = node.initializer;
        const stubKind = isConstantStubFunction(fn.parameters, fn.body);
        if (stubKind) {
          const lineNum = getLineNumber(sf, node.getStart(sf));
          if (!hasIgnoreLine(lines, lineNum)) {
            pushUnique({
              rule_id: stubKind === "empty" ? "AST-EMPTY-FUNCTION" : "AST-CONSTANT-STUB",
              category: "STUBBED",
              lie_type: stubKind === "empty" ? "EMPTY_FUNCTION" : "STUB_PLACEHOLDER",
              file: filePath,
              line: lineNum,
              snippet: (lines[lineNum - 1] ?? "").trim().slice(0, 140),
              message:
                stubKind === "empty"
                  ? "AST 분석: 본문이 비어 있는 화살표/익명 함수가 감지되었습니다."
                  : "AST 분석: 파라미터를 사용하지 않고 고정 상수만 반환하는 스텁 함수가 감지되었습니다.",
            });
          }
        }
      }
    }

    // 3. Test file empty test callback (`it("...", () => {})`)
    if (testFile && ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if ((callee === "it" || callee === "test") && node.arguments.length >= 2) {
        const cb = node.arguments[1];
        if (
          (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) &&
          ts.isBlock(cb.body) &&
          cb.body.statements.length === 0
        ) {
          const lineNum = getLineNumber(sf, node.getStart(sf));
          if (!hasIgnoreLine(lines, lineNum)) {
            pushUnique({
              rule_id: "STUB-TAUTOLOGICAL-TEST",
              category: "STUBBED",
              lie_type: "STUB_PLACEHOLDER",
              file: filePath,
              line: lineNum,
              snippet: (lines[lineNum - 1] ?? "").trim().slice(0, 140),
              message: "AST 분석: 검증 로직이 전혀 없는 빈 테스트 케이스가 감지되었습니다.",
            });
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  if (scope) {
    const select = (node: ts.Node) => {
      const name = declarationName(node);
      if (!name || !scope.names.has(name)) {
        ts.forEachChild(node, select);
        return;
      }
      // Scan just this declaration. Keep original line numbers for diff-aware rules.
      // The first variable owns the leading comments on its const/let statement.
      // getFullText alone also includes a previous declaration's trailing comment.
      const owner = ts.isVariableDeclaration(node) && ts.isVariableDeclarationList(node.parent) &&
        node.parent.declarations[0] === node && ts.isVariableStatement(node.parent.parent)
        ? node.parent.parent : node;
      const comments = ts.getLeadingCommentRanges(sf.text, owner.getFullStart());
      const start = comments?.[0]?.pos ?? owner.getStart(sf);
      const offset = getLineNumber(sf, start) - 1;
      const selected = scanFileFindings(filePath, sf.text.slice(start, node.end), { ...scope.options, offset });
      selected.forEach(pushUnique);
      visit(node);
    };
    select(sf);
  } else {
    visit(sf);
  }
  return findings;
}

export interface LocalSemanticCheckResult {
  verdict: "PASS" | "FAIL" | "UNCERTAIN";
  confidence: number;
  noul_violation_probability: number;
  reason: string;
  checked_constraints: string[];
}

interface ExtractedRuleConstraints {
  requiresGuardCondition: boolean;
  requiresErrorOrReject: boolean;
  expectedStatusCodes: number[];
  requiresBeforeExternalCall: boolean;
  hasStructuredSignal: boolean;
}

function extractRuleConstraints(description: string): ExtractedRuleConstraints {
  const requiresGuardCondition =
    /(다르면|불일치|일치하지|같지\s*않|없으면|누락|유효하지|초과|미만|이상|이하|음수|비어|mismatch|differ|not\s+equal|invalid|missing|exceed|empty|when\s+.*\s+fails)/i.test(
      description
    );
  const requiresErrorOrReject =
    /(에러|오류|예외|반환|거부|차단|실패|throw|error|reject|fail|exception|status\s*\d{3}|4\d{2}|5\d{2})/i.test(
      description
    );
  const statusMatches = description.match(/\b(400|401|403|404|409|422|429|500|502|503)\b/g) ?? [];
  const expectedStatusCodes = Array.from(new Set(statusMatches.map(Number)));
  const requiresBeforeExternalCall =
    /(외부\s*API|외부\s*호출|PG|결제\s*승인|DB\s*저장|호출\s*전|호출하기\s*전|before\s+(calling|external|api|fetch|request|charge|db))/i.test(
      description
    );

  // Only attempt deterministic AST verdict when the rule expresses concrete behavioral/control-flow constraints
  const hasStructuredSignal =
    (requiresGuardCondition && requiresErrorOrReject) ||
    expectedStatusCodes.length > 0 ||
    requiresBeforeExternalCall;

  return {
    requiresGuardCondition,
    requiresErrorOrReject,
    expectedStatusCodes,
    requiresBeforeExternalCall,
    hasStructuredSignal,
  };
}

// Only a direct guard in the selected function can establish early-return ordering.
function analyzeFunction(sf: ts.SourceFile, body: ts.Block) {
  const guards: Array<{end: number; hasComparison: boolean; codes: Set<number>}> = [];
  const calls: number[] = [];
  const hasComparisonExpr = (expr: ts.Expression): boolean => {
    let found = false;
    const walk = (n: ts.Node) => {
      if (found) return;
      if (ts.isBinaryExpression(n)) {
        const op = n.operatorToken.kind;
        if (
          op === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
          op === ts.SyntaxKind.ExclamationEqualsToken ||
          op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          op === ts.SyntaxKind.EqualsEqualsToken ||
          op === ts.SyntaxKind.LessThanToken ||
          op === ts.SyntaxKind.LessThanEqualsToken ||
          op === ts.SyntaxKind.GreaterThanToken ||
          op === ts.SyntaxKind.GreaterThanEqualsToken
        ) {
          found = true;
          return;
        }
      }
      if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.ExclamationToken) {
        found = true;
        return;
      }
      ts.forEachChild(n, walk);
    };
    walk(expr);
    return found;
  };

  const inspectCall = (node: ts.Node) => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node) && EXTERNAL_CALL_RE.test(node.expression.getText(sf))) {
      calls.push(node.getStart(sf));
    }
    ts.forEachChild(node, inspectCall);
  };
  inspectCall(body);
  for (const stmt of body.statements) {
    if (!ts.isIfStatement(stmt)) continue;
    const branch = stmt.thenStatement;
    const exit = ts.isBlock(branch) ? branch.statements[branch.statements.length - 1] : branch;
    if (!exit || !(ts.isReturnStatement(exit) || ts.isThrowStatement(exit))) continue;
    const codes = new Set<number>();
    const value = exit.expression;
    if (value && ts.isObjectLiteralExpression(value)) {
      for (const prop of value.properties) {
        if (ts.isPropertyAssignment(prop) && ["status", "statusCode"].includes(prop.name.getText(sf)) &&
            ts.isNumericLiteral(prop.initializer)) codes.add(Number(prop.initializer.text));
      }
    }
    guards.push({ end: stmt.getEnd(), hasComparison: hasComparisonExpr(stmt.expression), codes });
  }
  return { guards, calls };
}

/**
 * Tier 1 Local AST Semantic Rule Verifier (Zero LLM / Zero External API):
 * Evaluates structured behavioral rules (guard clauses, HTTP error codes, pre-call ordering)
 * directly on TS/JS AST. Returns UNCERTAIN for abstract prose rules so Tier 2/3 can escalate.
 */
export function evaluateSemanticRuleLocally(
  criterion: AcceptanceCriterion,
  relatedFileContents: Record<string, string>,
  expectedSymbols: string[] = []
): LocalSemanticCheckResult {
  const constraints = extractRuleConstraints(criterion.description);
  if (!constraints.hasStructuredSignal) {
    return {
      verdict: "UNCERTAIN",
      confidence: 0.5,
      noul_violation_probability: 0.52,
      reason: "정적 AST로 검증 가능한 구조적 제약이 없어 Semantic Judge(SLM/LLM) 판단이 필요합니다.",
      checked_constraints: [],
    };
  }

  const tsEntries = Object.entries(relatedFileContents).filter(
    ([file]) => isTsOrJsFile(file) && !isTestFile(file)
  );
  if (tsEntries.length === 0) {
    return {
      verdict: "UNCERTAIN",
      confidence: 0.5,
      noul_violation_probability: 0.52,
      reason: "TS/JS 프로덕션 AST 대상 파일이 없어 정적 의미 검증을 보류합니다.",
      checked_constraints: [],
    };
  }

  const uncertain = (reason: string): LocalSemanticCheckResult => ({
    verdict: "UNCERTAIN", confidence: 0.5, noul_violation_probability: 0.52,
    reason, checked_constraints: [],
  });
  const targets: Array<{ sf: ts.SourceFile; body: ts.Block }> = [];
  for (const [file, content] of tsEntries) {
    const sf = parseTsAst(file, content);
    if (!sf) continue;
    const visit = (n: ts.Node) => {
      if (ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n)) {
        const name = n.name?.getText(sf) ?? (ts.isVariableDeclaration(n.parent) ? n.parent.name.getText(sf) : "");
        if (n.body && ts.isBlock(n.body) && (!expectedSymbols.length || expectedSymbols.includes(`${file}#${name}`))) {
          targets.push({ sf, body: n.body });
        }
        return;
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  if (targets.length !== 1) return uncertain("의미 규칙을 단일 대상 함수에 연결할 수 없습니다.");
  const { guards, calls } = analyzeFunction(targets[0].sf, targets[0].body);
  const matching = guards.filter(g => (!constraints.requiresGuardCondition || g.hasComparison) &&
    constraints.expectedStatusCodes.every(code => g.codes.has(code)));
  const checked = ["function_guard"];
  if (!matching.length && constraints.requiresGuardCondition && !calls.length && !guards.length) {
    return { verdict: "FAIL", confidence: 0.89, noul_violation_probability: 0.9,
      reason: "대상 함수에 필요한 검증 가드가 없습니다.", checked_constraints: checked };
  }
  if (!matching.length) return uncertain("대상 함수의 조건 분기에서 요구한 반환을 확인할 수 없습니다.");
  if (constraints.requiresBeforeExternalCall) {
    if (!calls.length) return uncertain("대상 함수에서 외부 호출 순서를 증명할 수 없습니다.");
    checked.push("pre_call_ordering");
    if (!matching.some(g => g.end < calls[0])) {
      return { verdict: "FAIL", confidence: 0.89, noul_violation_probability: 0.9,
        reason: "외부 호출 전 가드 조건을 충족하지 못했습니다.", checked_constraints: checked };
    }
  }
  return { verdict: "PASS", confidence: 0.86, noul_violation_probability: 0.1,
    reason: "대상 함수의 직접 가드와 반환을 확인했습니다.", checked_constraints: checked };
}
