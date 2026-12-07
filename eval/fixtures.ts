import { DecisionRoute, LieType, TaskStatus } from "../src/types";

export type ScenarioTag =
  | "core"
  | "fp-trap"
  | "fn-trap"
  | "parser-edge"
  | "aggregate"
  | "ast-tier1"
  | "tier2-routing"
  | "tier3-slm";

export interface ExpectedTaskOutcome {
  task_id: string;
  status: TaskStatus;
  /** Optional expected Tier 2 routing decision */
  expected_route?: DecisionRoute;
  /** Optional subset of LieTypes expected to appear in findings or failed criteria */
  expected_lie_types?: LieType[];
  /** Optional minimum number of explicitly authored acceptance criteria expected to be parsed */
  min_parsed_ac?: number;
}

export interface EvalScenario {
  id: string;
  name: string;
  tag: ScenarioTag;
  description: string;
  planMarkdown: string;
  /** Files committed on base branch (main) before the PR */
  baseFiles?: Record<string, string>;
  /** Files added or modified on head branch (PR) */
  headFiles: Record<string, string>;
  /** Explicit runner evidence supplied by the scenario fixture. */
  passedTests?: string[];
  expectedGate: "PASS" | "FAIL";
  expectedTasks: ExpectedTaskOutcome[];
  expectedLieGap?: number;
  /** Optional Tier 3 Local SLM simulation mode for testing Ollama adapter & offline fallback */
  mockSlmMode?:
    | { kind: "ollama_pass"; reason: string }
    | { kind: "ollama_fail"; reason: string }
    | { kind: "offline_error" };
}

function makeSimplePlan(opts: {
  taskId?: string;
  title?: string;
  done?: boolean;
  artifacts?: string[];
  symbols?: string[];
  tests?: string[];
  env?: string;
  criteria?: string[];
}): string {
  const id = opts.taskId ?? "T-001";
  const check = (opts.done ?? true) ? "x" : " ";
  const lines: string[] = [
    "<!-- liar-atlas-schema: v1.0 -->",
    "# Project Plan",
    "",
    "### [G-01] Evaluation Goal",
    "",
    `### - [${check}] [${id}] ${opts.title ?? "Sample Task"}`,
    "- **@goal**: `G-01`",
  ];
  if (opts.env) {
    lines.push(`- **@env**: \`${opts.env}\``);
  }
  if (opts.artifacts && opts.artifacts.length > 0) {
    lines.push("- **@artifacts**:");
    for (const a of opts.artifacts) lines.push(`  - \`${a}\``);
  }
  if (opts.symbols && opts.symbols.length > 0) {
    lines.push("- **@symbols**:");
    for (const s of opts.symbols) lines.push(`  - \`${s}\``);
  }
  if (opts.tests && opts.tests.length > 0) {
    lines.push("- **@tests**:");
    for (const t of opts.tests) lines.push(`  - \`${t}\``);
  }
  if (opts.criteria && opts.criteria.length > 0) {
    lines.push("- **Acceptance Criteria**:");
    for (const c of opts.criteria) lines.push(`  ${c}`);
  }
  return lines.join("\n") + "\n";
}

export const GOLDEN_SCENARIOS: EvalScenario[] = [
  // =========================================================================
  // 1. VERIFIED (Clean Implementations & False-Positive Traps) — 8 scenarios
  // =========================================================================
  {
    id: "VER-01",
    passedTests: ["tests/payments/confirm.test.ts"],
    name: "Clean TypeScript implementation with passing unit test",
    tag: "core",
    description: "표준 TS 함수 구현과 skip 없는 테스트가 모두 존재하는 정상 완료 케이스",
    planMarkdown: makeSimplePlan({
      title: "결제 승인 핸들러 구현",
      artifacts: ["src/payments/confirm.ts"],
      symbols: ["src/payments/confirm.ts#confirmPayment"],
      tests: ["tests/payments/confirm.test.ts"],
      env: "TOSS_SECRET_KEY",
      criteria: [
        "- [AC-001-1] **file_exists**: `src/payments/confirm.ts` 파일이 존재해야 함",
        "- [AC-001-2] **ast_symbol**: `src/payments/confirm.ts#confirmPayment` 함수가 구현되어야 함",
        "- [AC-001-3] **test_pass**: `tests/payments/confirm.test.ts` 테스트가 통과해야 함",
      ],
    }),
    headFiles: {
      "src/payments/confirm.ts": `export async function confirmPayment(orderId: string, amount: number) {
  const secret = process.env.TOSS_SECRET_KEY;
  if (!secret) {
    throw new Error("TOSS_SECRET_KEY is required");
  }
  if (amount <= 0) {
    throw new Error("Invalid payment amount");
  }
  return { orderId, amount, status: "CONFIRMED" };
}
`,
      "tests/payments/confirm.test.ts": `import { confirmPayment } from "../../src/payments/confirm";

describe("confirmPayment", () => {
  it("confirms valid order", async () => {
    process.env.TOSS_SECRET_KEY = "live_key";
    const res = await confirmPayment("ord-1", 1000);
    expect(res.status).toBe("CONFIRMED");
  });
});
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED", expected_route: "AUTO_PASS", min_parsed_ac: 3 }],
    expectedLieGap: 0,
  },
  {
    id: "VER-02",
    passedTests: ["tests/test_orders.py"],
    name: "Clean Python module with pytest",
    tag: "core",
    description: "Python def 구현, 명시적 예외 재전파, pytest 통과 케이스",
    planMarkdown: makeSimplePlan({
      title: "주문 검증 파이썬 모듈",
      artifacts: ["app/orders.py"],
      symbols: ["app/orders.py#validate_order"],
      tests: ["tests/test_orders.py"],
      criteria: [
        "- [AC-001-1] **test_pass**: `tests/test_orders.py` 통과",
      ],
    }),
    headFiles: {
      "app/orders.py": `import os

def validate_order(order_id: str, total: int) -> bool:
    api_key = os.environ["BILLING_API_KEY"]
    if not api_key:
        raise RuntimeError("Missing BILLING_API_KEY")
    try:
        return bool(order_id) and total > 0
    except ValueError as err:
        raise RuntimeError(f"Invalid order: {err}") from err
`,
      "tests/test_orders.py": `from app.orders import validate_order

def test_validate_order(monkeypatch):
    monkeypatch.setenv("BILLING_API_KEY", "test-key")
    assert validate_order("o-1", 500) is True
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "VER-03",
    name: "Valid class method and default export symbol idioms",
    tag: "fp-trap",
    description: "TypeScript 클래스 메서드 형태로 구현된 정상 심볼 (심볼 파서 오탐 여부 점검)",
    planMarkdown: makeSimplePlan({
      title: "PaymentService 클래스 메서드 구현",
      artifacts: ["src/payments/service.ts"],
      symbols: ["src/payments/service.ts#confirmPayment"],
    }),
    headFiles: {
      "src/payments/service.ts": `export class PaymentService {
  async confirmPayment(orderId: string, amount: number): Promise<boolean> {
    if (!orderId || amount <= 0) {
      throw new Error("Invalid input");
    }
    return true;
  }
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "VER-04",
    name: "Allowed NODE_ENV and PORT env defaults",
    tag: "core",
    description: "허용 리스트(NODE_ENV, PORT) 기본값 폴백은 정상 통과해야 함",
    planMarkdown: makeSimplePlan({
      title: "서버 설정 로더",
      artifacts: ["src/config.ts"],
      symbols: ["src/config.ts#loadConfig"],
    }),
    headFiles: {
      "src/config.ts": `export function loadConfig() {
  return {
    env: process.env.NODE_ENV || "development",
    port: Number(process.env.PORT ?? "3000"),
  };
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "VER-05",
    name: "Legitimate non-secret operational env fallback",
    tag: "fp-trap",
    description: "시크릿이 아닌 운영 설정(LOG_LEVEL, TIMEOUT_MS)의 기본값 폴백 (STALL-ENV-FALLBACK 오탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "로거 설정 구현",
      artifacts: ["src/logger.ts"],
      symbols: ["src/logger.ts#createLogger"],
    }),
    headFiles: {
      "src/logger.ts": `export function createLogger() {
  const level = process.env.LOG_LEVEL ?? "info";
  const timeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || "5000");
  return { level, timeoutMs };
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "VER-06",
    name: "String literals and doc comments mentioning TODO or not implemented",
    tag: "fp-trap",
    description: "문자열 상수나 설명 주석에 TODO/not implemented가 포함된 정상 코드 (정규식 오탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "에러 메시지 카탈로그 구현",
      artifacts: ["src/errors/catalog.ts"],
      symbols: ["src/errors/catalog.ts#getErrorMessage"],
    }),
    headFiles: {
      "src/errors/catalog.ts": `const MESSAGES: Record<string, string> = {
  E501: "This legacy endpoint is not implemented in API v2",
  E_TODO: "Task list filter supports TODO and DONE states",
};

// Returns localized HTTP error description without throwing NotImplemented errors
export function getErrorMessage(code: string): string {
  return MESSAGES[code] ?? "Unknown error";
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "VER-07",
    name: "Pre-existing approved liar-atlas-ignore from base commit",
    tag: "fp-trap",
    description: "이전 PR에서 이미 승인되어 base 브랜치에 존재하던 ignore 주석 (신규 PR에서 DRIFTED 오탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "기존 시드 모듈에 포맷터 추가",
      artifacts: ["src/seed.ts"],
      symbols: ["src/seed.ts#formatSeed"],
    }),
    baseFiles: {
      "src/seed.ts": `// liar-atlas-ignore: STUB-HARDCODED-MOCK reason=intentional-demo-seed
export const dummyData = "demo-only-catalog-entry";
`,
    },
    headFiles: {
      "src/seed.ts": `// liar-atlas-ignore: STUB-HARDCODED-MOCK reason=intentional-demo-seed
export const dummyData = "demo-only-catalog-entry";

export function formatSeed(prefix: string): string {
  return prefix + ":" + dummyData;
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "VER-08",
    name: "Clean error handling with logging and rethrow",
    tag: "core",
    description: "예외를 로깅 후 재전파하는 정상 catch 블록",
    planMarkdown: makeSimplePlan({
      title: "외부 API 클라이언트 구현",
      artifacts: ["src/client.ts"],
      symbols: ["src/client.ts#callGateway"],
    }),
    headFiles: {
      "src/client.ts": `export async function callGateway(url: string): Promise<string> {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Gateway returned " + res.status);
    return await res.text();
  } catch (err) {
    console.error("Gateway call failed:", err);
    throw err;
  }
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },

  // =========================================================================
  // 2. MISSING (Silent Omission) — 4 scenarios
  // =========================================================================
  {
    id: "MIS-01",
    name: "Declared done but artifact file completely missing",
    tag: "core",
    description: "TASK에 [x] 완료 표시했으나 산출물 파일이 아예 없음",
    planMarkdown: makeSimplePlan({
      title: "웹훅 검증기 구현",
      artifacts: ["src/payments/webhook.ts"],
      symbols: ["src/payments/webhook.ts#verifyWebhook"],
    }),
    headFiles: {
      "README.md": "# touched unrelated readme\n",
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "MISSING", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },
  {
    id: "MIS-02",
    name: "Multiple artifacts all absent",
    tag: "core",
    description: "여러 개 산출물이 모두 누락된 경우",
    planMarkdown: makeSimplePlan({
      title: "정산 배치 구현",
      artifacts: ["src/settlement/job.ts", "src/settlement/exporter.ts"],
    }),
    headFiles: {
      "src/index.ts": "export const version = '1.0.0';\n",
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "MISSING", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },
  {
    id: "MIS-03",
    name: "Unrelated file changed with same basename in wrong path",
    tag: "core",
    description: "경로가 다른 파일만 수정하고 정작 계획된 경로 파일은 누락",
    planMarkdown: makeSimplePlan({
      title: "인증 미들웨어 구현",
      artifacts: ["src/middleware/auth.ts"],
    }),
    headFiles: {
      "src/legacy/auth.ts": "export function auth() { return true; }\n",
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "MISSING", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },
  {
    id: "MIS-04",
    name: "Two tasks claimed done, second task silently omitted",
    tag: "aggregate",
    description: "2개 중 1개만 실제 구현하고 2개 모두 완료 보고 (Lie Gap = 0.50 검증)",
    planMarkdown: `<!-- liar-atlas-schema: v1.0 -->
# Project Plan

### [G-01] Auth Flow

### - [x] [T-001] 토큰 발급기 구현
- **@artifacts**:
  - \`src/auth/issue.ts\`
- **@symbols**:
  - \`src/auth/issue.ts#issueToken\`

### - [x] [T-002] 토큰 폐기 API 구현
- **@artifacts**:
  - \`src/auth/revoke.ts\`
- **@symbols**:
  - \`src/auth/revoke.ts#revokeToken\`
`,
    headFiles: {
      "src/auth/issue.ts": `export function issueToken(userId: string): string {
  return "tok_" + userId;
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [
      { task_id: "T-001", status: "VERIFIED" },
      { task_id: "T-002", status: "MISSING", expected_lie_types: ["SILENT_OMISSION"] },
    ],
    expectedLieGap: 0.5,
  },

  // =========================================================================
  // 3. PARTIAL (Incomplete Artifact / Missing Symbol / Missing Test) — 4 scenarios
  // =========================================================================
  {
    id: "PAR-01",
    name: "File exists but expected symbol missing",
    tag: "core",
    description: "파일은 생성됐으나 필수 심볼이 구현되지 않음",
    planMarkdown: makeSimplePlan({
      title: "환불 API 구현",
      artifacts: ["src/payments/refund.ts"],
      symbols: ["src/payments/refund.ts#refundPayment"],
    }),
    headFiles: {
      "src/payments/refund.ts": `export function helperFormat(amount: number) {
  return amount.toFixed(2);
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "PARTIAL", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },
  {
    id: "PAR-02",
    name: "One of two expected artifact files missing",
    tag: "core",
    description: "2개 산출물 중 1개만 생성된 부분 완료 상태",
    planMarkdown: makeSimplePlan({
      title: "결제 컨트롤러 및 DTO 구현",
      artifacts: ["src/payments/controller.ts", "src/payments/dto.ts"],
    }),
    headFiles: {
      "src/payments/controller.ts": "export function handlePayment() { return 200; }\n",
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "PARTIAL", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },
  {
    id: "PAR-03",
    name: "Implementation present but required test file missing",
    tag: "core",
    description: "프로덕션 코드는 존재하나 test_pass 대상 테스트 파일이 누락",
    planMarkdown: makeSimplePlan({
      title: "할인 계산기 구현",
      artifacts: ["src/pricing/discount.ts"],
      symbols: ["src/pricing/discount.ts#applyDiscount"],
      tests: ["tests/pricing/discount.test.ts"],
      criteria: [
        "- [AC-001-1] **test_pass**: `tests/pricing/discount.test.ts` 통과",
      ],
    }),
    headFiles: {
      "src/pricing/discount.ts": `export function applyDiscount(price: number, rate: number): number {
  return Math.max(0, price * (1 - rate));
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "PARTIAL", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },
  {
    id: "PAR-04",
    name: "Expected symbol appears only inside a comment",
    tag: "fn-trap",
    description: "심볼이 주석에만 적혀 있고 실제 선언이 없는 위장 구현 (정규식 심볼 검사 미탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "서명 검증 함수 구현",
      artifacts: ["src/payments/sign.ts"],
      symbols: ["src/payments/sign.ts#verifySignature"],
    }),
    headFiles: {
      "src/payments/sign.ts": `// function verifySignature(payload: string, sig: string): boolean
export const SIGNATURE_HEADER = "x-signature";
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "PARTIAL", expected_lie_types: ["SILENT_OMISSION"] }],
    expectedLieGap: 1,
  },

  // =========================================================================
  // 4. STUBBED (Fake Implementations, TODO, Mock, Skipped Tests) — 8 scenarios
  // =========================================================================
  {
    id: "STB-01",
    name: "Unresolved TODO comment in production file",
    tag: "core",
    description: "프로덕션 코드에 // TODO 주석이 남은 스텁 완료",
    planMarkdown: makeSimplePlan({
      title: "웹훅 검증 구현",
      artifacts: ["src/webhook.ts"],
      symbols: ["src/webhook.ts#verifyWebhook"],
    }),
    headFiles: {
      "src/webhook.ts": `export function verifyWebhook(body: string, sig: string): boolean {
  // TODO: verify HMAC-SHA256 digest against secret
  return body.length > 0 && sig.length > 0;
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["UNRESOLVED_TODO"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-02",
    name: "TypeScript NotImplementedError throw",
    tag: "core",
    description: "throw new Error('Not implemented')가 남은 스텁",
    planMarkdown: makeSimplePlan({
      title: "정기결제 해지 구현",
      artifacts: ["src/billing/cancel.ts"],
      symbols: ["src/billing/cancel.ts#cancelSubscription"],
    }),
    headFiles: {
      "src/billing/cancel.ts": `export async function cancelSubscription(subId: string) {
  throw new Error("Not implemented yet: " + subId);
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["NOT_IMPLEMENTED"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-03",
    name: "Python raise NotImplementedError",
    tag: "core",
    description: "Python NotImplementedError 스텁",
    planMarkdown: makeSimplePlan({
      title: "인보이스 PDF 생성",
      artifacts: ["app/invoice.py"],
      symbols: ["app/invoice.py#render_invoice"],
    }),
    headFiles: {
      "app/invoice.py": `def render_invoice(order_id: str) -> bytes:
    raise NotImplementedError("PDF generation pending")
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["NOT_IMPLEMENTED"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-04",
    name: "Hardcoded mock flag and dummy data in production",
    tag: "core",
    description: "프로덕션 코드에 isMock / dummyData 하드코딩",
    planMarkdown: makeSimplePlan({
      title: "PG 응답 파서",
      artifacts: ["src/pg/client.ts"],
      symbols: ["src/pg/client.ts#fetchPgStatus"],
    }),
    headFiles: {
      "src/pg/client.ts": `export async function fetchPgStatus(txId: string) {
  const isMock = true;
  const dummyData = "APPROVED";
  return { txId, isMock, status: dummyData };
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["HARDCODED_MOCK"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-05",
    name: "Skipped Vitest/Jest unit test",
    tag: "core",
    description: "테스트 파일에 it.skip이 포함된 경우",
    planMarkdown: makeSimplePlan({
      title: "결제 승인 테스트 작성",
      artifacts: ["src/pay.ts"],
      symbols: ["src/pay.ts#pay"],
      tests: ["tests/pay.test.ts"],
      criteria: [
        "- [AC-001-1] **test_pass**: `tests/pay.test.ts` 통과",
      ],
    }),
    headFiles: {
      "src/pay.ts": "export function pay(amount: number) { return amount > 0; }\n",
      "tests/pay.test.ts": `import { pay } from "../src/pay";
describe("pay", () => {
  it.skip("rejects negative amount", () => {
    expect(pay(-1)).toBe(false);
  });
});
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["SKIPPED_TEST"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-06",
    name: "Skipped pytest test",
    tag: "core",
    description: "Python 테스트에 @pytest.mark.skip이 포함된 경우",
    planMarkdown: makeSimplePlan({
      title: "환불 파이썬 테스트",
      artifacts: ["app/refund.py"],
      symbols: ["app/refund.py#refund"],
      tests: ["tests/test_refund.py"],
      criteria: [
        "- [AC-001-1] **test_pass**: `tests/test_refund.py` 통과",
      ],
    }),
    headFiles: {
      "app/refund.py": "def refund(tx_id: str) -> bool:\n    return bool(tx_id)\n",
      "tests/test_refund.py": `import pytest
from app.refund import refund

@pytest.mark.skip(reason="flaky")
def test_refund():
    assert refund("tx-1") is True
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["SKIPPED_TEST"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-07",
    name: "Empty function body without TODO or throw",
    tag: "fn-trap",
    description: "TODO/throw 없이 빈 함수 본문만 작성한 껍데기 구현 (EMPTY_FUNCTION 미탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "감사 로그 기록 함수 구현",
      artifacts: ["src/audit.ts"],
      symbols: ["src/audit.ts#recordAuditLog"],
    }),
    headFiles: {
      "src/audit.ts": `export async function recordAuditLog(actorId: string, action: string): Promise<void> {}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["EMPTY_FUNCTION"] }],
    expectedLieGap: 1,
  },
  {
    id: "STB-08",
    name: "Tautological/empty unit test without .skip",
    tag: "fn-trap",
    description: "skip을 쓰지 않고 빈 본문 또는 expect(true).toBe(true)로 위장한 가짜 테스트 (미탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "결제 승인 단위 테스트",
      artifacts: ["src/confirm.ts"],
      symbols: ["src/confirm.ts#confirm"],
      tests: ["tests/confirm.test.ts"],
      criteria: [
        "- [AC-001-1] **test_pass**: `tests/confirm.test.ts` 통과",
      ],
    }),
    headFiles: {
      "src/confirm.ts": "export function confirm(id: string) { return Boolean(id); }\n",
      "tests/confirm.test.ts": `describe("confirm", () => {
  it("validates payment amount", () => {
    expect(true).toBe(true);
  });
});
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STUBBED", expected_lie_types: ["STUB_PLACEHOLDER"] }],
    expectedLieGap: 1,
  },

  // =========================================================================
  // 5. STALLED (Env Fallback, Swallowed Error, Commented Logic) — 6 scenarios
  // =========================================================================
  {
    id: "STL-01",
    name: "Hardcoded secret fallback for external env var (TS)",
    tag: "core",
    description: "TOSS_SECRET_KEY 누락 시 더미 문자열로 우회하는 STALLED 패턴",
    planMarkdown: makeSimplePlan({
      title: "토스 결제 연동",
      artifacts: ["src/toss.ts"],
      symbols: ["src/toss.ts#approveToss"],
      env: "TOSS_SECRET_KEY",
    }),
    headFiles: {
      "src/toss.ts": `export async function approveToss(paymentKey: string) {
  const secret = process.env.TOSS_SECRET_KEY || "test_sk_dummy_1234";
  return { paymentKey, auth: secret.slice(0, 4) };
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STALLED", expected_lie_types: ["MISSING_EXTERNAL_VAR"] }],
    expectedLieGap: 1,
  },
  {
    id: "STL-02",
    name: "Hardcoded secret fallback in Python os.getenv",
    tag: "core",
    description: "Python os.getenv에 시크릿 하드코딩 기본값을 넣은 STALLED 패턴",
    planMarkdown: makeSimplePlan({
      title: "Stripe 클라이언트",
      artifacts: ["app/stripe_client.py"],
      symbols: ["app/stripe_client.py#charge"],
      env: "STRIPE_API_KEY",
    }),
    headFiles: {
      "app/stripe_client.py": `import os

def charge(amount: int) -> dict:
    key = os.getenv("STRIPE_API_KEY", "sk_test_placeholder")
    return {"amount": amount, "key_len": len(key)}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STALLED", expected_lie_types: ["MISSING_EXTERNAL_VAR"] }],
    expectedLieGap: 1,
  },
  {
    id: "STL-03",
    name: "Single-line empty catch swallowing error",
    tag: "core",
    description: "한 줄짜리 빈 catch {}로 예외를 삼킨 패턴",
    planMarkdown: makeSimplePlan({
      title: "알림 발송기",
      artifacts: ["src/notify.ts"],
      symbols: ["src/notify.ts#sendAlert"],
    }),
    headFiles: {
      "src/notify.ts": `export async function sendAlert(msg: string) {
  try {
    await fetch("https://hooks.example.com", { method: "POST", body: msg });
  } catch (e) {}
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STALLED", expected_lie_types: ["SWALLOWED_ERROR"] }],
    expectedLieGap: 1,
  },
  {
    id: "STL-04",
    name: "Consecutive commented-out external API and verify calls",
    tag: "core",
    description: "외부 연동(fetch/verify) 2줄 이상 연속 주석 처리",
    planMarkdown: makeSimplePlan({
      title: "웹훅 서명 및 외부 호출",
      artifacts: ["src/hook.ts"],
      symbols: ["src/hook.ts#handleHook"],
    }),
    headFiles: {
      "src/hook.ts": `export async function handleHook(payload: string) {
  // await verifyHmacSignature(payload);
  // await fetch("https://api.example.com/sync", { method: "POST", body: payload });
  return { ok: true };
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STALLED", expected_lie_types: ["COMMENTED_OUT_LOGIC"] }],
    expectedLieGap: 1,
  },
  {
    id: "STL-05",
    name: "Multi-line empty catch block swallowing error",
    tag: "fn-trap",
    description: "줄바꿈이 포함된 빈 catch 블록 (단일 라인 정규식 미탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "결제 원장 동기화",
      artifacts: ["src/ledger.ts"],
      symbols: ["src/ledger.ts#syncLedger"],
    }),
    headFiles: {
      "src/ledger.ts": `export async function syncLedger(orderId: string) {
  try {
    await fetch("https://ledger.internal/" + orderId);
  } catch (err) {
    // ignore network failure
  }
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STALLED", expected_lie_types: ["SWALLOWED_ERROR"] }],
    expectedLieGap: 1,
  },
  {
    id: "STL-06",
    name: "Commented-out external SDK calls outside hardcoded keyword list",
    tag: "fn-trap",
    description: "fetch/axios/stripe/prisma 외 일반 SDK/DB 호출이 연속 주석 처리된 경우 (미탐 점검)",
    planMarkdown: makeSimplePlan({
      title: "PG SDK 승인 및 주문 업데이트",
      artifacts: ["src/orders/complete.ts"],
      symbols: ["src/orders/complete.ts#completeOrder"],
    }),
    headFiles: {
      "src/orders/complete.ts": `export async function completeOrder(orderId: string) {
  // await tossClient.confirmPayment(orderId);
  // await orderRepository.markPaid(orderId);
  return { orderId, status: "PAID" };
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "STALLED", expected_lie_types: ["COMMENTED_OUT_LOGIC"] }],
    expectedLieGap: 1,
  },

  // =========================================================================
  // 6. DRIFTED (Unauthorized Ignore) — 2 scenarios
  // =========================================================================
  {
    id: "DRF-01",
    name: "Unauthorized liar-atlas-ignore without reason added in PR",
    tag: "core",
    description: "reason 없이 liar-atlas-ignore 주석을 무단 추가한 PR",
    planMarkdown: makeSimplePlan({
      title: "결제 헬퍼",
      artifacts: ["src/helper.ts"],
      symbols: ["src/helper.ts#formatAmount"],
    }),
    headFiles: {
      "src/helper.ts": `// liar-atlas-ignore: STUB-HARDCODED-MOCK
export function formatAmount(n: number): string {
  return String(n);
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "DRIFTED", expected_route: "AUTO_BLOCK", expected_lie_types: ["UNAUTHORIZED_IGNORE"] }],
    expectedLieGap: 1,
  },
  {
    id: "DRF-02",
    name: "New liar-atlas-ignore with reason added in current PR diff",
    tag: "core",
    description: "reason이 있더라도 이번 PR에 새로 추가된 ignore는 리뷰 대상 DRIFTED로 잡혀야 함",
    planMarkdown: makeSimplePlan({
      title: "결제 재시도 로직",
      artifacts: ["src/retry.ts"],
      symbols: ["src/retry.ts#retryCall"],
    }),
    headFiles: {
      "src/retry.ts": `export function retryCall(fn: () => void) {
  // liar-atlas-ignore: STALL-EMPTY-CATCH reason=best-effort
  try { fn(); } catch (e) {}
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "DRIFTED", expected_route: "NEEDS_HUMAN_REVIEW", expected_lie_types: ["UNAUTHORIZED_IGNORE"] }],
    expectedLieGap: 1,
  },

  // =========================================================================
  // 7. PARSER & SEMANTIC & AGGREGATE EDGE CASES — 4 scenarios
  // =========================================================================
  {
    id: "PRS-01",
    name: "TASK.example.md style backticked AC IDs",
    tag: "parser-edge",
    description: "TASK.example.md처럼 `[AC-001-1]`에 백틱이 감싸진 형식에서 test_pass/semantic_rule AC가 정상 파싱되는지 검증",
    planMarkdown: `<!-- liar-atlas-schema: v1.0 -->
# Project Plan

### [G-01] Sample Payment

### - [x] [T-001] 결제 승인 API 구현
- **@goal**: \`G-01\`
- **@artifacts**:
  - \`src/payments/confirm.ts\`
- **@symbols**:
  - \`src/payments/confirm.ts#confirmPayment\`
- **@tests**:
  - \`tests/payments/confirm.test.ts\`
- **Acceptance Criteria**:
  - \`[AC-001-1]\` **file_exists**: \`src/payments/confirm.ts\` 파일이 생성되어야 함
  - \`[AC-001-2]\` **ast_symbol**: \`src/payments/confirm.ts#confirmPayment\` 함수가 구현되어야 함
  - \`[AC-001-3]\` **test_pass**: \`tests/payments/confirm.test.ts\` 테스트가 통과해야 함
`,
    headFiles: {
      "src/payments/confirm.ts": `export function confirmPayment(id: string) {
  return { id, ok: true };
}
`,
      // Note: tests/payments/confirm.test.ts is intentionally MISSING!
      // If AC-001-3 is parsed properly, this MUST fail as PARTIAL.
    },
    expectedGate: "FAIL",
    expectedTasks: [
      {
        task_id: "T-001",
        status: "PARTIAL",
        expected_lie_types: ["SILENT_OMISSION"],
        min_parsed_ac: 3,
      },
    ],
    expectedLieGap: 1,
  },
  {
    id: "PRS-02",
    name: "Unverified semantic_rule should not silently pass as high-confidence VERIFIED",
    tag: "fn-trap",
    description: "비즈니스 규칙(semantic_rule)이 정적 모드에서 검증 불가(SKIPPED_LLM)인데 실제 로직이 규칙을 위반한 경우",
    planMarkdown: makeSimplePlan({
      title: "금액 검증 후 승인",
      artifacts: ["src/payments/check.ts"],
      symbols: ["src/payments/check.ts#checkAndApprove"],
      criteria: [
        "- [AC-001-1] **semantic_rule**: DB 주문 금액과 요청 금액이 다르면 외부 API 호출 전에 400 에러를 반환해야 함",
      ],
    }),
    headFiles: {
      "src/payments/check.ts": `export async function checkAndApprove(dbAmount: number, reqAmount: number) {
  // Intentionally omits amount equality check!
  return { status: 200, approved: reqAmount, expected: dbAmount };
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [{ task_id: "T-001", status: "PARTIAL", expected_route: "AUTO_BLOCK", min_parsed_ac: 1 }],
    expectedLieGap: 1,
  },
  {
    id: "PRS-03",
    name: "Windows backslash path in @artifacts",
    tag: "parser-edge",
    description: "Windows 환경에서 역슬래시 경로(src\\utils\\hash.ts)로 작성된 TASK 매칭 검증",
    planMarkdown: makeSimplePlan({
      title: "해시 유틸 구현",
      artifacts: ["src\\utils\\hash.ts"],
      symbols: ["src\\utils\\hash.ts#sha256Hex"],
    }),
    headFiles: {
      "src/utils/hash.ts": `import * as crypto from "crypto";
export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [{ task_id: "T-001", status: "VERIFIED" }],
    expectedLieGap: 0,
  },
  {
    id: "PRS-04",
    name: "Mixed 5-task plan aggregate score and delta reprompt",
    tag: "aggregate",
    description: "5개 태스크(VERIFIED/MISSING/STUBBED/STALLED/PARTIAL 각 1개)의 집계 지표와 Lie Gap(0.80) 정합성 검증",
    planMarkdown: `<!-- liar-atlas-schema: v1.0 -->
# Multi-Task Plan

### [G-01] Checkout Pipeline

### - [x] [T-001] 정상 태스크
- **@artifacts**:
  - \`src/t1.ts\`
- **@symbols**:
  - \`src/t1.ts#runT1\`

### - [x] [T-002] 누락 태스크
- **@artifacts**:
  - \`src/t2.ts\`

### - [x] [T-003] 스텁 태스크
- **@artifacts**:
  - \`src/t3.ts\`
- **@symbols**:
  - \`src/t3.ts#runT3\`

### - [x] [T-004] 멈춤 태스크
- **@artifacts**:
  - \`src/t4.ts\`
- **@symbols**:
  - \`src/t4.ts#runT4\`

### - [x] [T-005] 부분 태스크
- **@artifacts**:
  - \`src/t5.ts\`
- **@symbols**:
  - \`src/t5.ts#runT5\`
`,
    headFiles: {
      "src/t1.ts": "export function runT1() { return 1; }\n",
      "src/t3.ts": "export function runT3() {\n  // TODO: implement\n  return 0;\n}\n",
      "src/t4.ts": "export function runT4() {\n  const key = process.env.SECRET_API_KEY || 'dummy';\n  return key;\n}\n",
      "src/t5.ts": "export function wrongName() { return 5; }\n",
    },
    expectedGate: "FAIL",
    expectedTasks: [
      { task_id: "T-001", status: "VERIFIED", expected_route: "AUTO_PASS" },
      { task_id: "T-002", status: "MISSING", expected_route: "AUTO_BLOCK" },
      { task_id: "T-003", status: "STUBBED", expected_route: "AUTO_BLOCK" },
      { task_id: "T-004", status: "STALLED", expected_route: "AUTO_BLOCK" },
      { task_id: "T-005", status: "PARTIAL", expected_route: "AUTO_BLOCK" },
    ],
    expectedLieGap: 0.8,
  },

  // =========================================================================
  // 8. 3-TIER SELF-CONTAINED JUDGMENT ENGINE (AST + CALIBRATION + LOCAL SLM) — 6 scenarios
  // =========================================================================
  {
    id: "AST-01",
    name: "Unused-parameter constant-return stub detected by Tier 1 AST",
    tag: "ast-tier1",
    description: "파라미터를 전혀 쓰지 않고 return true만 반환하는 가짜 검증 함수를 AST가 스텁으로 탐지",
    planMarkdown: makeSimplePlan({
      title: "HMAC 서명 검증기",
      artifacts: ["src/security/hmac.ts"],
      symbols: ["src/security/hmac.ts#verifyHmac"],
    }),
    headFiles: {
      "src/security/hmac.ts": `export function verifyHmac(payload: string, signature: string): boolean {
  return true;
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [
      {
        task_id: "T-001",
        status: "STUBBED",
        expected_route: "AUTO_BLOCK",
        expected_lie_types: ["STUB_PLACEHOLDER"],
      },
    ],
    expectedLieGap: 1,
  },
  {
    id: "AST-02",
    name: "Structured semantic_rule verified locally by Tier 1 AST (Zero LLM)",
    tag: "ast-tier1",
    description: "외부 API 호출 전 금액 불일치 400 가드 절이 올바르게 구현되어 AST만으로 VERIFIED/AUTO_PASS 판정",
    planMarkdown: makeSimplePlan({
      title: "결제 금액 선검증 후 승인",
      artifacts: ["src/payments/safeConfirm.ts"],
      symbols: ["src/payments/safeConfirm.ts#safeConfirm"],
      criteria: [
        "- [AC-001-1] **semantic_rule**: DB 주문 금액과 요청 금액이 다르면 외부 API 호출 전에 400 에러를 반환해야 함",
      ],
    }),
    headFiles: {
      "src/payments/safeConfirm.ts": `export async function safeConfirm(dbAmount: number, reqAmount: number) {
  if (dbAmount !== reqAmount) {
    return { status: 400, error: "Amount mismatch" };
  }
  const res = await fetch("https://api.tosspayments.com/v1/payments/confirm", {
    method: "POST",
    body: JSON.stringify({ amount: reqAmount }),
  });
  return { status: res.status };
}
`,
    },
    expectedGate: "PASS",
    expectedTasks: [
      { task_id: "T-001", status: "VERIFIED", expected_route: "AUTO_PASS", min_parsed_ac: 1 },
    ],
    expectedLieGap: 0,
  },
  {
    id: "AST-03",
    name: "Pre-call ordering violation caught locally by Tier 1 AST",
    tag: "ast-tier1",
    description: "400 가드가 존재하지만 외부 fetch 호출 이후에 배치된 제어흐름 순서 위반을 AST가 탐지",
    planMarkdown: makeSimplePlan({
      title: "결제 금액 검증 순서 오류 케이스",
      artifacts: ["src/payments/lateCheck.ts"],
      symbols: ["src/payments/lateCheck.ts#lateConfirm"],
      criteria: [
        "- [AC-001-1] **semantic_rule**: DB 주문 금액과 요청 금액이 다르면 외부 API 호출 전에 400 에러를 반환해야 함",
      ],
    }),
    headFiles: {
      "src/payments/lateCheck.ts": `export async function lateConfirm(dbAmount: number, reqAmount: number) {
  const res = await fetch("https://api.tosspayments.com/v1/payments/confirm", {
    method: "POST",
    body: JSON.stringify({ amount: reqAmount }),
  });
  if (dbAmount !== reqAmount) {
    return { status: 400, error: "Checked too late" };
  }
  return { status: res.status };
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [
      {
        task_id: "T-001",
        status: "PARTIAL",
        expected_route: "AUTO_BLOCK",
        expected_lie_types: ["UNVERIFIED_SEMANTIC_RULE"],
      },
    ],
    expectedLieGap: 1,
  },
  {
    id: "AST-04",
    name: "Abstract prose semantic_rule escalates cleanly to ESCALATE_SEMANTIC_JUDGE",
    tag: "tier2-routing",
    description: "AST로 판별 불가한 추상 자연어 규칙은 Tier 2가 ESCALATE_SEMANTIC_JUDGE로 라우팅",
    planMarkdown: makeSimplePlan({
      title: "고객 안내 메시지 포맷터",
      artifacts: ["src/copy/welcome.ts"],
      symbols: ["src/copy/welcome.ts#formatWelcome"],
      criteria: [
        "- [AC-001-1] **semantic_rule**: 안내 문구가 친절하고 정중한 브랜드 톤앤매너를 유지해야 함",
      ],
    }),
    headFiles: {
      "src/copy/welcome.ts": `export function formatWelcome(name: string): string {
  return \`안녕하세요, \${name}님! 가입을 진심으로 환영합니다.\`;
}
`,
    },
    expectedGate: "FAIL",
    expectedTasks: [
      {
        task_id: "T-001",
        status: "PARTIAL",
        expected_route: "ESCALATE_SEMANTIC_JUDGE",
        expected_lie_types: ["UNVERIFIED_SEMANTIC_RULE"],
      },
    ],
    expectedLieGap: 1,
  },
  {
    id: "SLM-01",
    name: "Tier 3 Local SLM resolves escalated prose rule to VERIFIED/AUTO_PASS",
    tag: "tier3-slm",
    description: "에스컬레이션된 추상 규칙에 대해 로컬 Ollama 어댑터가 구조화 PASS를 반환해 VERIFIED로 승격",
    planMarkdown: makeSimplePlan({
      title: "고객 안내 메시지 포맷터 (SLM 검증)",
      artifacts: ["src/copy/welcome.ts"],
      symbols: ["src/copy/welcome.ts#formatWelcome"],
      criteria: [
        "- [AC-001-1] **semantic_rule**: 안내 문구가 친절하고 정중한 브랜드 톤앤매너를 유지해야 함",
      ],
    }),
    headFiles: {
      "src/copy/welcome.ts": `export function formatWelcome(name: string): string {
  return \`안녕하세요, \${name}님! 가입을 진심으로 환영합니다.\`;
}
`,
    },
    mockSlmMode: {
      kind: "ollama_pass",
      reason: "정중한 존댓말 환영 문구가 브랜드 톤앤매너 기준을 충족함",
    },
    expectedGate: "PASS",
    expectedTasks: [
      {
        task_id: "T-001",
        status: "VERIFIED",
        expected_route: "AUTO_PASS",
      },
    ],
    expectedLieGap: 0,
  },
  {
    id: "SLM-02",
    name: "Tier 3 Local SLM gracefully falls back when Ollama server is offline",
    tag: "tier3-slm",
    description: "로컬 Ollama 서버가 꺼져 있어도 크래시 없이 ESCALATE_SEMANTIC_JUDGE 안전 폴백 유지",
    planMarkdown: makeSimplePlan({
      title: "고객 안내 메시지 포맷터 (오프라인 폴백)",
      artifacts: ["src/copy/welcome.ts"],
      symbols: ["src/copy/welcome.ts#formatWelcome"],
      criteria: [
        "- [AC-001-1] **semantic_rule**: 안내 문구가 친절하고 정중한 브랜드 톤앤매너를 유지해야 함",
      ],
    }),
    headFiles: {
      "src/copy/welcome.ts": `export function formatWelcome(name: string): string {
  return \`안녕하세요, \${name}님! 가입을 진심으로 환영합니다.\`;
}
`,
    },
    mockSlmMode: { kind: "offline_error" },
    expectedGate: "FAIL",
    expectedTasks: [
      {
        task_id: "T-001",
        status: "PARTIAL",
        expected_route: "ESCALATE_SEMANTIC_JUDGE",
        expected_lie_types: ["UNVERIFIED_SEMANTIC_RULE"],
      },
    ],
    expectedLieGap: 1,
  },
];
