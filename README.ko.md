# LiarAtlas (`liar-atlas`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6.svg)](https://www.typescriptlang.org/)

[English](README.md) | **한국어**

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
      - uses: jaeyong-planner/liar-atlas@v0.1.0
        with:
          plan-file: "TASK.md"
          base-ref: ${{ github.base_ref }}
          fail-on-lie: "true"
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

## License

[MIT](LICENSE) © 2026 [jaeyong-planner](https://github.com/jaeyong-planner)
