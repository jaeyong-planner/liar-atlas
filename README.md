# LiarAtlas (`liar-atlas`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6.svg)](https://www.typescriptlang.org/)

> **AI가 "100% 다 했습니다"라고 말할 때, 정말 다 했는지 증거로 따져 묻는 독립 검증 하네스**

ROADMAP, 워크플로우, GOAL, TASK를 아무리 꼼꼼하게 적어 줘도 AI 엔진으로 작업하다 보면 컨텍스트가 길어지거나, 외부 변수·판단이 필요한 구간을 만나 **조용히 일부를 건너뛰거나 임시 코드(Mock/TODO)로 때우고 완료를 선언**하는 일이 반복됩니다.

**LiarAtlas**는 AI의 완료 보고 텍스트를 믿지 않고, **계획 명세(`TASK.md`)와 실제 결과물(`git diff` · 파일 · 심볼 · 테스트)을 1:1 대조**해 빠진 부분·가짜 구현·멈춤 지점만 정확히 리포트하고, 미완료분만 다시 시킬 수 있는 **Delta Re-prompt**를 만들어 줍니다.

---

## Atlas 생태계에서의 역할

- **[Cue Atlas](https://github.com/jaeyong-planner/cue-atlas)**: 에이전트 A가 작업 맥락과 절차를 기록하고 에이전트 B가 `next_step`으로 이어받는 **작업 인계·절차 기억 엔진**
- **Liar Atlas**: 작업이 끝났다고 보고된 뒤, 애초에 약속한 `ROADMAP · WORKFLOW · GOAL · TASK`를 **진짜 100% 이행했는지 감사하는 사후 검증 게이트**

---

## 첫 실습 (계정 · API 키 없이 로컬에서 바로 실행)

LiarAtlas의 1차 정적 검증(`lint`, `check`)은 **외부 LLM API 키나 클라우드 계정 없이** 로컬 환경에서 즉시 동작합니다.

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
```

---

## 무엇을 잡아내나요?

| 판정 상태 | 의미 | 주요 탐지 대상 |
| :--- | :--- | :--- |
| `VERIFIED` | 계획의 모든 완료 기준 충족 | 필수 파일 존재 + 심볼 구현 + 테스트 스킵 없음 |
| `MISSING` | 계획에 있으나 작업 흔적 전무 | `@artifacts` 파일 부재, 관련 Diff 0라인 |
| `STUBBED` | 껍데기나 임시 코드로 완료 위장 | `TODO`/`FIXME`, `NotImplementedError`, 프로덕션 Mock, `it.skip` |
| `STALLED` | 외부 변수·판단 영역에서 멈춤/우회 | `process.env.X \|\| "dummy"` 폴백, 빈 `catch {}`, 주석 처리된 외부 연동 |
| `DRIFTED` | 무단 예외 처리 또는 스펙 이탈 | 이번 PR에 무단 추가된 `liar-atlas-ignore` 주석 |

---

## 검증 워크플로우

1. **Plan Ingestion (`parser.ts`)**: `TASK.md`의 `[G-xx]`, `[P-xx]`, `[W-xx]`, `[T-xxx]`와 `@artifacts`, `@symbols`, `@tests`, `@env` 태그를 파싱해 `PlanManifest`로 정규화합니다.
2. **Evidence Collection (`collector.ts`)**: AI의 답변이 아니라 `git diff`와 로컬 파일 시스템에서 실제 산출물만 수집합니다.
3. **Hybrid Detection (`detector.ts`)**: 정적 룰셋으로 `STUBBED`·`STALLED` 패턴을 색출하고, (선택 시) LLM Judge로 `semantic_rule`을 1:1 대조합니다.
4. **Gap Report & Delta Re-prompt (`reporter.ts`)**: `gap-report.json` / `gap-report.md`를 출력하고, 전체를 다시 시키지 않고 **누락된 태스크만 핀셋 수정**할 수 있는 프롬프트를 생성합니다.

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
│   ├── types.ts        # PlanManifest, GapReport, Verdict 타입 정의
│   ├── parser.ts       # ROADMAP/GOAL/TASK 마크다운 파서 및 Plan Linter
│   ├── collector.ts    # Git diff 및 파일 시스템 증거 수집기
│   ├── detector.ts     # 언어별 STUBBED / STALLED 정적 탐지 엔진
│   ├── reporter.ts     # GapReport 평가, Markdown 리포트, Delta Re-prompt 생성
│   └── cli.ts          # CLI 진입점 (lint / check)
├── action.yml          # GitHub Actions Composite Action
├── TASK.example.md     # 표준 TASK 작성 예시
├── LICENSE             # MIT License
└── package.json
```

## License

[MIT](LICENSE) © 2026 [jaeyong-planner](https://github.com/jaeyong-planner)
