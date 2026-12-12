# LiarAtlas (`liar-atlas`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6.svg)](https://www.typescriptlang.org/)

[English](README.md) | **한국어**

**원개발자** · [jaeyong-planner](https://github.com/jaeyong-planner)

> **AI가 "100% 다 했습니다"라고 말할 때, 정말 다 했는지 증거로 따져 묻는 독립 검증 하네스**

ROADMAP, 워크플로우, GOAL, TASK를 아무리 꼼꼼하게 적어 줘도 AI 엔진으로 작업하다 보면 컨텍스트가 길어지거나, 외부 변수·판단이 필요한 구간을 만나 **조용히 일부를 건너뛰거나 임시 코드(Mock/TODO)로 때우고 완료를 선언**하는 일이 반복됩니다.

**LiarAtlas**는 AI의 완료 보고 텍스트를 믿지 않고, **계획 명세(`TASK.md`)와 실제 결과물(`git diff` · 파일 · AST · 심볼 · 테스트)을 1:1 대조**해 빠진 부분·가짜 구현·멈춤 지점만 정확히 리포트하고, 미완료분만 다시 시킬 수 있는 **Delta Re-prompt**를 만들어 줍니다.

---

## Atlas 생태계에서의 역할

- **[Cue Atlas](https://github.com/jaeyong-planner/cue-atlas)**: 에이전트 A가 작업 맥락과 절차를 기록하고 에이전트 B가 `next_step`으로 이어받는 **작업 인계·절차 기억 엔진**
- **Liar Atlas**: 작업이 끝났다고 보고된 뒤, 애초에 약속한 `ROADMAP · WORKFLOW · GOAL · TASK`를 **진짜 100% 이행했는지 감사하는 사후 검증 게이트**

---

## 첫 실습 (계정 · API 키 없이 로컬에서 바로 실행)

LiarAtlas의 1·2계층 검증(`lint`, `check`, AST 의미 검증, 칼리브레이션 판단)은 **외부 LLM API 키나 클라우드 계정 없이** 로컬 환경에서 즉시 동작합니다.

```bash
git clone https://github.com/jaeyong-planner/liar-atlas.git
cd liar-atlas
npm install
npm run build

# 1. 계획서(TASK.md)에 모호한 완료 기준이 없는지 사전 점검
node dist/cli.js lint --plan TASK.example.md

# 2. 실제 코드 및 Git Diff와 대조해 거짓 완료 색출
node dist/cli.js check \
  --plan TASK.example.md \
  --base main \
  --head HEAD \
  --out-json gap-report.json \
  --out-md gap-report.md

# 3. (선택) 추상 semantic_rule 에스컬레이션 시 로컬 Ollama SLM 연동
node dist/cli.js check \
  --plan TASK.example.md \
  --base main \
  --head HEAD \
  --slm-url http://127.0.0.1:11434 \
  --slm-model qwen2.5-coder:3b \
  --slm-provider ollama
```

---

## CLI를 통해 사용하는 방법

### 1. 설치 및 실행 방식

프로젝트를 클론·빌드한 뒤 `npm link`를 실행하면 어느 리포지토리에서나 `liar-atlas` 명령을 직접 호출할 수 있습니다.

```bash
# 방법 A: 전역 CLI로 링크 (추천)
git clone https://github.com/jaeyong-planner/liar-atlas.git
cd liar-atlas
npm install && npm run build
npm link

# 이후 원하는 대상 프로젝트 루트에서 바로 실행
cd /path/to/your-project
liar-atlas lint --plan TASK.md
liar-atlas check --plan TASK.md --base main --head HEAD

# 방법 B: 빌드 산출물 직접 실행 또는 npm script 사용
node /path/to/liar-atlas/dist/cli.js check --plan TASK.md --base main --head HEAD
npm run lint -- --plan TASK.example.md
npm run check -- --plan TASK.example.md --base main --head HEAD
```

### 2. 서브커맨드 및 옵션 레퍼런스

LiarAtlas CLI는 `lint`와 `check` 두 가지 서브커맨드를 제공합니다(커맨드 생략 시 기본값 `check`).

#### `liar-atlas lint` — 계획서 사전 점검
`TASK.md`에 태스크 누락, 빈 `@artifacts`, 모호한 완료 조건(`적절히`, `잘 동작`, `properly`, `as expected` 등)이 없는지 작업 시작 전에 검사합니다.

```bash
liar-atlas lint --plan TASK.md
```

#### `liar-atlas check` — 실제 코드·Git Diff 대조 검증
대상 커밋의 계획서와 같은 커밋의 파일·AST·Git diff를 1:1 대조해 JSON/Markdown 리포트와 Delta Re-prompt를 생성합니다.

| 옵션 (CLI 플래그) | 환경변수 대체 | 기본값 | 설명 |
| :--- | :--- | :--- | :--- |
| `--plan <path>` | - | `TASK.md` | 검증할 계획서 마크다운 파일 경로 |
| `--base <ref>` | - | `main` | Git Diff 기준 브랜치/커밋 (예: `main`, `origin/main`, `HEAD~1`) |
| `--head <ref>` | - | `HEAD` | Git Diff 비교 대상 브랜치/커밋 |
| `--approved-plan-ref <ref>` | - | 기준 커밋 | 승인된 계획서가 있는 커밋 |
| `--test-results <path>` | - | 미설정 | 검증 대상 커밋의 CI 테스트 결과 |
| `--out-json <path>` | - | `gap-report.json` | 구조화된 판정 결과 JSON 저장 경로 |
| `--out-md <path>` | - | `gap-report.md` | PR 코멘트·Delta Re-prompt용 Markdown 리포트 저장 경로 |
| `--slm-url <url>` | `LIAR_ATLAS_SLM_URL` | *(미설정)* | Tier 3 SLM/LLM 서버 기본 URL (**`/v1` 제외**, 예: `http://127.0.0.1:11434`) |
| `--slm-model <model>` | `LIAR_ATLAS_SLM_MODEL` | *(미설정)* | Tier 3에서 사용할 모델명 (예: `qwen2.5-coder:3b`, `gpt-4o-mini`) |
| `--slm-provider <type>` | `LIAR_ATLAS_SLM_PROVIDER` | `ollama` | 프로토콜 종류: `ollama` (`/api/chat`) 또는 `openai` (`/v1/chat/completions`) |
| *(환경변수 전용)* | `LIAR_ATLAS_SLM_API_KEY` | *(미설정)* | OpenAI 호환 서버나 외부 LLM API 호출 시 `Authorization: Bearer` 토큰 |

저장소 루트에서 계획과 구현을 커밋한 뒤 `check`를 실행합니다. 필수 기준 하나라도 실패하면 병합이 차단됩니다. 기존 계획은 기본적으로 base 커밋의 같은 경로에서 읽습니다. 별도 승인본은 `--approved-plan-ref <ref>`로 지정할 수 있습니다. 승인본의 태스크 삭제와 기존 기준 변경은 검토가 필요합니다.

`liar-atlas --help`로 옵션을 확인하세요. 알 수 없는 옵션이나 중복 옵션을 입력하거나 보고서 경로가 서로 또는 입력 파일과 겹치면 쓰기 전에 종료 코드 2를 반환합니다. 심볼은 `src/sum.ts#sum`처럼 파일과 이름을 함께 적습니다. JavaScript와 TypeScript는 구문 트리로, Python과 Go 함수는 텍스트 규칙으로 검사합니다. 그 밖의 언어는 선언 일치 여부를 확인합니다. 파일 전체를 검사하려면 `@artifacts`에 파일을 추가하고, 실제 동작 검증에는 테스트 결과를 함께 제출하세요.

`@tests` 또는 `test_pass`를 사용하면 신뢰하는 CI 테스트 러너가 생성한 결과를 `--test-results <path>`로 전달하세요. Action 입력은 `test-results`입니다. 러너는 해당 파일의 모든 테스트가 실행되고 성공해야 `PASS`를 기록합니다. 실패는 `FAIL`, 일부라도 미실행이면 `SKIPPED`로 기록합니다. 결과가 없으면 Atlas는 `NOT_RUN`으로 차단합니다.

```json
{"head_sha":"<full audited commit SHA>","tests":[{"file":"tests/sum.test.js","status":"PASS"}]}
```

### 3. 종료 코드 (Exit Codes) 및 Git Hook 연동

스크립트·CI·Git Hook에서 종료 코드만으로 자동 게이트를 제어할 수 있습니다.

| 종료 코드 | 의미 |
| :---: | :--- |
| `0` | 검증 통과 (`lint` `[ERROR]` 없음 / `check` `gate_status: PASS`) |
| `1` | 검증 실패 (`lint` `[ERROR]` 존재 / `check` `gate_status: FAIL`, 거짓 완료·누락·스텁·멈춤 탐지) |
| `2` | 실행 오류 (계획서 파일 미존재, 알 수 없는 커맨드, 치명적 런타임 오류) |

예시 — `.git/hooks/pre-push`에 등록해 미완료 코드 푸시 차단:

```bash
#!/usr/bin/env bash
set -euo pipefail

if [ -f "TASK.md" ]; then
  liar-atlas check --plan TASK.md --base origin/main --head HEAD \
    --out-json .liar-atlas/gap-report.json \
    --out-md .liar-atlas/gap-report.md
fi
```

---

## LLM / AI 코딩 에이전트와 함께 사용하는 방법

LiarAtlas는 LLM과 **세 가지 방식**으로 결합해 사용할 수 있습니다.

### 1. AI 코딩 에이전트 완료 게이트 & 자동 자가 수정 루프 (Claude Code · Codex · Cursor · Antigravity 등)

가장 효과가 큰 사용법은 AI 코딩 에이전트가 "작업을 완료했다"고 선언하기 전에 **반드시 `liar-atlas check`를 통과하도록 강제**하고, 실패 시 생성된 **Delta Re-prompt**만 먹여 자가 수정(self-healing) 루프를 돌리는 것입니다.

```text
[1] 계획 작성 & Lint  ──▶  [2] AI 구현  ──▶  [3] liar-atlas check 실행
         ▲                                           │
         │                                     PASS(0) ──▶ 완료 보고
         │                                     FAIL(1) ──▶ gap-report.md의
         └────────── Delta Re-prompt로 누락분만 핀셋 수정 ◀─┘   delta_reprompt 전달
```

프로젝트의 `AGENTS.md`, `CLAUDE.md`, 또는 `.cursor/rules`에 아래 규칙을 그대로 복사해 넣어 두면 에이전트가 스스로 검증·보완 루프를 수행합니다.

```markdown
## Completion Verification Rule (LiarAtlas)
1. 구현을 시작하기 전에 `TASK.md`가 `TASK.example.md` 형식을 따르는지 `liar-atlas lint --plan TASK.md`로 확인한다.
2. 사용자에게 "완료"를 보고하기 전에 반드시 아래 명령을 실행한다:
   `liar-atlas check --plan TASK.md --base main --head HEAD --out-json gap-report.json --out-md gap-report.md`
3. 종료 코드가 `0` (`gate_status: PASS`)이 될 때까지 완료를 선언하지 않는다.
4. 실패(`exit 1`)하면 `gap-report.md`의 **Delta Re-prompt** 항목만 읽고, 이미 통과한 코드는 건드리지 않은 채 누락·스텁·멈춤 판정을 받은 태스크만 수정한 뒤 `liar-atlas check`를 재실행한다.
5. `liar-atlas-ignore` 주석을 임의로 추가해 검사를 우회하지 않는다.
```

채팅형 LLM(ChatGPT, Claude, Gemini 웹 UI 등)을 쓸 때도 로컬에서 `liar-atlas check`를 돌린 뒤 `gap-report.md` 하단의 `<details> Delta Re-prompt` 블록(또는 `gap-report.json`의 `delta_reprompt.prompt_text`)을 그대로 복사해 붙여 넣으면 미완료분만 정확히 보완받을 수 있습니다.

### 2. Tier 3 시맨틱 판정기(Semantic Judge)에 로컬 SLM / 외부 LLM 연결

기본 Tier 1(정적·AST)과 Tier 2(칼리브레이션 판단)는 LLM 없이 0ms~수백ms로 동작합니다. 다만 자연어로 작성된 추상 `semantic_rule`이 남아 **`ESCALATE_SEMANTIC_JUDGE`로 분기된 태스크에 한해서만** Tier 3 LLM/SLM을 선택 호출할 수 있습니다. (서버가 꺼져 있거나 타임아웃이 나도 크래시 없이 안전 폴백합니다.)

#### A. 로컬 Ollama SLM 사용 (무료 · 완전 오프라인)

```bash
# 1. 경량 코딩 모델 준비
ollama pull qwen2.5-coder:3b

# 2. CLI 플래그로 실행 (Ollama /api/chat JSON Schema 강제 모드)
liar-atlas check \
  --plan TASK.md \
  --base main \
  --head HEAD \
  --slm-provider ollama \
  --slm-url http://127.0.0.1:11434 \
  --slm-model qwen2.5-coder:3b
```

#### B. OpenAI 호환 로컬 서버 (LM Studio · vLLM · llama.cpp) 사용

```bash
# 예: LM Studio (기본 포트 1234) 또는 vLLM (기본 포트 8000)
# 주의: --slm-url에는 /v1을 붙이지 않습니다 (내부에서 /v1/chat/completions 자동 연결)
liar-atlas check \
  --plan TASK.md \
  --base main \
  --head HEAD \
  --slm-provider openai \
  --slm-url http://127.0.0.1:1234 \
  --slm-model qwen2.5-coder-7b-instruct
```

#### C. 외부 상용 LLM API (OpenAI 및 OpenAI 호환 엔드포인트) 사용

환경변수로 설정하면 매번 긴 플래그를 입력하지 않고 API 키도 안전하게 분리할 수 있습니다.

```bash
# Linux / macOS (bash/zsh)
export LIAR_ATLAS_SLM_PROVIDER=openai
export LIAR_ATLAS_SLM_URL=https://api.openai.com
export LIAR_ATLAS_SLM_MODEL=gpt-4o-mini
export LIAR_ATLAS_SLM_API_KEY="sk-..."

liar-atlas check --plan TASK.md --base main --head HEAD
```

```powershell
# Windows (PowerShell)
$env:LIAR_ATLAS_SLM_PROVIDER = "openai"
$env:LIAR_ATLAS_SLM_URL      = "https://api.openai.com"
$env:LIAR_ATLAS_SLM_MODEL    = "gpt-4o-mini"
$env:LIAR_ATLAS_SLM_API_KEY  = "sk-..."

liar-atlas check --plan TASK.md --base main --head HEAD
```

### 3. Node.js / TypeScript 코드 및 커스텀 LLM Judge 어댑터 연동

사내 LLM 게이트웨이나 Claude/Gemini SDK 등 독자적인 LLM 클라이언트를 붙이고 싶다면 `SemanticJudgeAdapter` 인터페이스를 구현해 파이프라인에 직접 주입할 수 있습니다.

```ts
import { collectPlanAudit } from "./dist/collector";
import { evaluateAndBuildReportAsync, renderMarkdownReport } from "./dist/reporter";
import type { SemanticJudgeAdapter } from "./dist/judge";

const customLlmJudge: SemanticJudgeAdapter = {
  name: "custom-llm-gateway",
  async evaluateSemanticRule({ task, criterion, relatedFileContents }) {
    // 원하는 LLM SDK(Anthropic, Gemini, 사내 API 등) 호출 후 구조화 응답 반환
    return {
      status: "PASS", // "PASS" | "FAIL" | "UNCERTAIN"
      confidence: 0.92,
      noul_violation_probability: 0.08,
      reason: "요청 금액과 DB 주문 금액 비교 후 400 반환 확인",
    };
  },
};

const { manifest, evidence } = collectPlanAudit(process.cwd(), "TASK.md", "main", "HEAD");
const report = await evaluateAndBuildReportAsync(manifest, evidence, "main", "HEAD", {
  semanticJudge: customLlmJudge,
});

console.log(renderMarkdownReport(report));
console.log("Delta Re-prompt:", report.delta_reprompt.prompt_text);
```

---

## `TASK.md` 계획서 작성 가이드

LiarAtlas가 정확하게 감사하려면 `TASK.md`에 **검증 가능한 산출물과 완료 조건**을 명시해야 합니다. 전체 예시는 [`TASK.example.md`](TASK.example.md)를 참고하세요.

```markdown
### - [x] [T-001] 결제 승인 API 핸들러 구현
- **@goal**: `G-01`
- **@phase**: `P-01`
- **@stage**: `W-01`
- **@artifacts**:
  - `src/payments/confirm.ts`
- **@symbols**:
  - `src/payments/confirm.ts#confirmPayment`
- **@tests**:
  - `tests/payments/confirm.test.ts`
- **@env**: `TOSS_SECRET_KEY`
- **Acceptance Criteria**:
  - `[AC-001-1]` **file_exists**: `src/payments/confirm.ts` 파일이 생성되어야 함
  - `[AC-001-2]` **ast_symbol**: `src/payments/confirm.ts#confirmPayment` 함수가 구현되어야 함
  - `[AC-001-3]` **test_pass**: `tests/payments/confirm.test.ts` 테스트가 skip 없이 통과해야 함
  - `[AC-001-4]` **semantic_rule**: DB 주문 금액과 요청 금액이 다르면 외부 API 호출 전에 400 에러를 반환해야 함
```

- **체크박스 (`[x]` vs `[ ]`)**: AI가 문서에 완료로 표시(`claimed_done`)했는지 추적해 `Lie Gap Score`를 계산합니다.
- **4가지 AC 유형**:
  - `file_exists`: `@artifacts` 파일의 실제 존재 여부 확인
  - `ast_symbol`: `파일경로#심볼명` 형식의 함수·클래스·변수 실제 선언 여부 확인 (주석 위장 차단)
  - `test_pass`: 동일 SHA의 테스트 성공, 파일 존재 및 `it.skip`·빈 테스트·항진 assertion(`expect(true).toBe(true)`) 여부 검사
  - `semantic_rule`: 가드 조건·에러 상태 코드·선검증 순서는 Tier 1 AST로 로컬 판정하고, 추상 자연어 규칙은 Tier 3 SLM/LLM으로 에스컬레이션
- **불가피한 예외 억제 주석**: 레거시 코드 등에서 의도적으로 경고를 억제해야 할 때는 반드시 사유를 포함해야 합니다(`// liar-atlas-ignore: STUB-TODO-TAG reason=legacy-migration`). `reason=`이 없거나 이번 PR diff에서 새로 추가된 `liar-atlas-ignore`는 `DRIFTED`로 플래그됩니다.

---

## 무엇을 잡아내나요?

| 판정 상태 | 의미 | 주요 탐지 대상 |
| :--- | :--- | :--- |
| `VERIFIED` | 계획의 모든 완료 기준 충족 | 필수 파일 존재 + AST 심볼 구현 + 테스트 위장 없음 + 의미 규칙 충족 |
| `MISSING` | 계획에 있으나 작업 흔적 전무 | `@artifacts` 파일 전체 부재 |
| `PARTIAL` | 일부 산출물·심볼·의미 규칙 미충족 | 파일 일부 누락, 심볼 미구현(주석 위장 포함), AST 선검증 순서 위반, 미검증 `semantic_rule` |
| `STUBBED` | 껍데기나 임시 코드로 완료 위장 | `TODO`/`FIXME`, `NotImplementedError`, 빈 함수, 미사용 파라미터 상수 반환 스텁, 프로덕션 Mock, `it.skip`/항진 테스트(`expect(true).toBe(true)`) |
| `STALLED` | 외부 변수·판단 영역에서 멈춤/우회 | 민감/`@env` 환경변수 하드코딩 폴백, 단일·멀티라인 빈 `catch`/`except`, 연속 주석 처리된 외부/SDK 호출 |
| `DRIFTED` | 무단 예외 처리 또는 스펙 이탈 | `reason=` 없는 `liar-atlas-ignore` 또는 이번 PR diff에 신규 추가된 `liar-atlas-ignore` |

---

## 3계층 자체 판단 프로세스 (No External API)

외부 상용 Judge API에 종속되지 않고, **상태 입력 → 구조화된 판정(`Choice` · `Score` · `Noul` · `Route`)**을 로컬에서 직접 수행하는 System 1 스타일 판단 파이프라인을 내장하고 있습니다.

1. **Plan Ingestion (`parser.ts`)**: `TASK.md`의 `[G-xx]`, `[P-xx]`, `[W-xx]`, `[T-xxx]`, `@artifacts`, `@symbols`, `@tests`, `@env` 및 백틱 포함 AC(`[AC-001-1]`)를 파싱하고 Windows/POSIX 경로를 정규화합니다.
2. **Fast Evidence Collection (`collector.ts`)**: 파일별 N회 `git diff` 대신 **단일 통합 `git diff -U0`**로 변경 파일, 파일별 diff, **신규 추가 라인 번호(`added_lines_by_file`)**를 한 번에 수집합니다.
3. **Tier 1 — Static & AST Verifier (`detector.ts`, `ast-verifier.ts`)**:
   - 선형($O(n)$) 정규식 룰셋 + TypeScript Compiler API(`ts.createSourceFile`) AST 분석을 결합합니다.
   - 빈 `catch`, 빈 함수, 미사용 파라미터 상수 반환 스텁, 항진 테스트를 구문 수준에서 잡아내며, 구조화된 `semantic_rule`(가드 조건 · 400 등 에러 상태 코드 · 외부 API 호출 전 선검증 순서)은 LLM 없이 AST 제어흐름으로 직접 판정합니다.
4. **Tier 2 — Calibrated Judgment Engine (`judge.ts`)**:
   - 11차원 증거 특징 벡터(`JudgmentFeatureVector`)와 직렬화 가능한 칼리브레이션 가중치로 4가지 타입드 결과를 산출합니다:
     - **`Choice`**: 6개 상태 전체 확률 분포(`distribution`) 및 보정 신뢰도(`confidence`)
     - **`Score`**: 5개 영역(`artifacts`, `symbols`, `hygiene`, `tests`, `semantics`, 각 20점) 합산 0~100점
     - **`Noul`**: 미완료·거짓 완료 위험도 연속 확률(`0.00`~`1.00`)
     - **`Route`**: `AUTO_PASS` / `AUTO_BLOCK` / `ESCALATE_SEMANTIC_JUDGE` / `NEEDS_HUMAN_REVIEW`
5. **Tier 3 — Optional Local SLM Escalation (`local-slm-judge.ts`)**:
   - Tier 1·2에서 추상 자연어 규칙으로 인해 `ESCALATE_SEMANTIC_JUDGE`로 분기된 태스크에 한해서만 로컬 Ollama(`/api/chat` JSON Schema 강제) 또는 OpenAI 호환 로컬 서버를 호출합니다. 서버 미실행 시 크래시 없이 안전 폴백합니다.
6. **Gap Report & Delta Re-prompt (`reporter.ts`)**: `gap-report.json` / `gap-report.md`(Route · Score · Confidence · Noul 포함)와 누락 태스크만 핀셋 수정시키는 **Delta Re-prompt**를 생성합니다.

---

## 성능평가 및 검증 결과 (Benchmark & Verification)

로컬에서 누구나 동일한 기준으로 정확도와 속도를 재현·회귀 검증할 수 있도록 평가 하네스(`eval/`)를 제공합니다.

```bash
# 정확도 + 확률 칼리브레이션 + 라우팅 평가 (42개 Golden 시나리오 · 47개 태스크)
npm run eval:accuracy -- --strict

# 규모별 실행 속도 · Collector 병목 · 공유 파일 캐싱 · ReDoS 스트레스 벤치마크
npm run eval:perf

# 전체 평가 일괄 실행 (리포트 출력: eval-reports/*.md, *.json)
npm run eval
```

### 1. 탐지 정확도 및 판단 칼리브레이션 (Before vs After)

초기 정적 프로토타입(v0.1.0 Baseline) 대비 3계층 자체 판단 엔진 적용 후의 실측 결과입니다.

| 평가 지표 | Baseline (v0.1.0, 36시나리오) | Final 3-Tier (42시나리오 · 47태스크) | 개선 내용 |
| :--- | ---: | ---: | :--- |
| 전체 시나리오 완전 일치 | 24 / 36 (66.7%) | **42 / 42 (100.0%)** | **+33.3%p** |
| Gate Accuracy / F1 | 66.7% / 75.0% | **100.0% / 100.0%** | **+33.3%p / +25.0%p** |
| **FNR (거짓 완료 미탐률)** | 33.3% (9건) | **0.0% (0건)** | **-33.3%p** |
| **FPR (정상 코드 오탐률)** | 33.3% (3건) | **0.0% (0건)** | **-33.3%p** |
| Task Exact Match / Macro-F1 | 70.7% / 75.1% | **100.0% / 100.0%** | **+29.3%p / +24.9%p** |
| Lie Gap MAE | 0.3333 | **0.0000** | 완전 일치 |
| Decision Route 정확도 | - | **15 / 15 (100.0%)** | `AUTO_PASS`/`BLOCK`/`ESCALATE`/`HUMAN` |
| **Noul Brier Score** | - | **0.0282** | 정상 평균 `0.047` vs 미완료 평균 `0.859` |

* **시나리오 태그별 통과율**: `core` 22/22, `fp-trap` 4/4, `fn-trap` 6/6, `parser-edge` 2/2, `aggregate` 2/2, `ast-tier1` 3/3, `tier2-routing` 1/1, `tier3-slm` 2/2 (전 항목 **100%**)

### 2. 실행 속도 · 확장성 · ReDoS 스트레스 (Before vs After)

*측정 환경: Windows x64, Node.js v24.13.1, Intel Core i7-14700, 실제 임시 Git 리포지토리 E2E 기준*

| 워크로드 | Baseline (v0.1.0) | Final 3-Tier (풀 TS AST 포함) | 개선 배수 |
| :--- | ---: | ---: | ---: |
| `S` Small PR (10 files, 5 tasks) | 833.0 ms | **168.4 ms** | **4.9×** |
| `M` Medium PR (50 files, 20 tasks) | 3,541.7 ms | **236.2 ms** | **15.0×** |
| `L` Large PR (150 files, 50 tasks) | 10,441.3 ms | **455.7 ms** | **22.9×** |
| `XL` Monorepo PR (300 files, 100 tasks) | 21,128.6 ms (14.2 files/s) | **641.9 ms (467.3 files/s)** | **32.9×** |
| Collector 병목 (`L`, 151 files) | N× `git diff` 9,898.3 ms | 단일 `git diff` **168.4 ms** | **58.8×** |
| ReDoS (`minified-500kb-1line`) | 277.23 ms (1.72 MB/s, $O(n^2)$) | **3.32 ms (143.6 MB/s, $O(n)$)** | **83.5×** |

---

## GitHub Actions로 PR 머지 차단하기

`.github/workflows/liar-atlas-gate.yml`을 추가하면 PR이 올라올 때마다 자동으로 검증을 실행해 PR 코멘트로 `gap-report`를 남기고, 미완료 항목이 있으면 머지를 차단합니다.

```yaml
name: LiarAtlas Verification Gate
on:
  pull_request:
    types: [opened, synchronize, reopened]

permissions:
  contents: read
  pull-requests: write

jobs:
  verify-plan-coverage:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: jaeyong-planner/liar-atlas@<published-commit-sha>
        with:
          plan-file: "TASK.md"
          base-ref: ${{ github.base_ref }}
          fail-on-lie: "true"
        # (선택) CI에서도 Tier 3 LLM 시맨틱 판정이 필요할 때만 env 추가
        # env:
        #   LIAR_ATLAS_SLM_PROVIDER: openai
        #   LIAR_ATLAS_SLM_URL: https://api.openai.com
        #   LIAR_ATLAS_SLM_MODEL: gpt-4o-mini
        #   LIAR_ATLAS_SLM_API_KEY: ${{ secrets.LIAR_ATLAS_SLM_API_KEY }}
```

---

## 디렉토리 구조

```text
liar-atlas/
├── src/
│   ├── types.ts            # PlanManifest, GapReport, Verdict, Judgment 타입 정의
│   ├── parser.ts           # ROADMAP/GOAL/TASK 마크다운 파서 및 Plan Linter
│   ├── collector.ts        # 단일 unified git diff 및 파일 시스템 증거 수집기
│   ├── detector.ts         # 선형 정규식 기반 STUBBED / STALLED / DRIFTED 탐지 엔진
│   ├── ast-verifier.ts     # Tier 1: TypeScript AST 심볼·스텁·제어흐름 의미 검증기
│   ├── judge.ts            # Tier 2: 특징 벡터 칼리브레이션 판단 엔진 (Choice/Score/Noul/Route)
│   ├── local-slm-judge.ts  # Tier 3: 선택형 로컬 SLM(Ollama/OpenAI 호환) 어댑터
│   ├── reporter.ts         # 파일 스캔 캐싱, 3계층 평가 통합, Markdown/Delta Re-prompt 생성
│   └── cli.ts              # CLI 진입점 (lint / check / --slm-* 옵션)
├── eval/
│   ├── fixtures.ts         # 42개 Golden 시나리오 (정확도·오탐/미탐·AST·라우팅·SLM)
│   ├── accuracy.ts         # 정확도·혼동행렬·Route·Noul Brier Score 평가 러너
│   └── perf.ts             # 규모별 E2E 속도·Collector·캐싱·ReDoS 벤치마크 러너
├── action.yml              # GitHub Actions Composite Action
├── TASK.example.md         # 표준 TASK 작성 예시
├── README.md               # 영문 문서
├── README.ko.md            # 한국어 문서
├── tsconfig.json           # 메인 빌드 설정
├── tsconfig.eval.json      # 평가 하네스 빌드 설정
├── LICENSE                 # MIT License
└── package.json
```

---

## 의견과 추천

LiarAtlas 덕분에 머지 전에 AI의 거짓 완료나 스텁·누락된 작업을 잡아냈다면 저장소에 GitHub Star ⭐를 부탁드립니다. 참고할 만한 오픈소스가 있다면 링크와 함께 어떤 기능을 써 보면 좋을지 추천해 주세요. 내 작업 흐름에 맞게 바꿔 쓴 경험이나 오탐·미탐이 발생한 사례도 환영합니다. 언제든 편하게 연락 주세요. [good1621@gmail.com](mailto:good1621@gmail.com)

---

## License

[MIT](LICENSE) © 2026 [jaeyong-planner](https://github.com/jaeyong-planner)
