# LiarAtlas (`liar-atlas`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6.svg)](https://www.typescriptlang.org/)

**English** | [한국어](README.ko.md)

> **An independent verification harness that demands proof when an AI claims "100% done."**

No matter how carefully you write a ROADMAP, workflow, GOAL, or TASK specification, long contexts, external dependencies, and ambiguous decision points repeatedly cause AI coding agents to **silently skip items or patch over them with temporary code (Mocks/TODOs) while reporting full completion**.

**LiarAtlas** does not trust an AI's self-reported completion summary. Instead, it **cross-checks your plan specification (`TASK.md`) 1:1 against actual workspace evidence (`git diff`, files, AST, symbols, and tests)**, pinpoints only what is missing, stubbed, or stalled, and generates a surgical **Delta Re-prompt** so you can re-assign only the unfinished work.

---

## Role in the Atlas Ecosystem

- **[Cue Atlas](https://github.com/jaeyong-planner/cue-atlas)**: A **handoff and procedural memory engine** where Agent A records task context and procedures so Agent B can resume cleanly via `next_step`.
- **Liar Atlas**: A **post-completion verification gate** that audits whether the originally promised `ROADMAP · WORKFLOW · GOAL · TASK` was truly delivered 100% once work is reported done.

---

## Quick Start (Runs Locally Without Accounts or API Keys)

Tier 1 and Tier 2 verification (`lint`, `check`, AST semantic verification, and calibrated judgment) run completely locally with **zero external LLM API keys or cloud accounts**.

```bash
git clone https://github.com/jaeyong-planner/liar-atlas.git
cd liar-atlas
npm install
npm run build

# 1. Lint your plan (TASK.md) beforehand to catch vague completion criteria
node dist/cli.js lint --plan TASK.example.md

# 2. Cross-check against actual code and Git Diff to catch fake completions
node dist/cli.js check \
  --plan TASK.example.md \
  --base main \
  --head HEAD \
  --out-json gap-report.json \
  --out-md gap-report.md

# 3. (Optional) Connect a local Ollama SLM for abstract semantic_rule escalation
node dist/cli.js check \
  --plan TASK.example.md \
  --base main \
  --head HEAD \
  --slm-url http://127.0.0.1:11434 \
  --slm-model qwen2.5-coder:3b \
  --slm-provider ollama
```

---

## What It Catches

| Verdict | Meaning | Primary Detection Targets |
| :--- | :--- | :--- |
| `VERIFIED` | All planned acceptance criteria met | Required files exist + AST symbols implemented + no fake tests + semantic rules satisfied |
| `MISSING` | Planned task has zero implementation trace | All `@artifacts` files absent |
| `PARTIAL` | Some artifacts, symbols, or semantic rules unmet | Missing subset of files, unimplemented symbols (including comment-only fakes), AST pre-validation ordering violations, unverified `semantic_rule` |
| `STUBBED` | Completion faked with shells or placeholders | `TODO`/`FIXME`, `NotImplementedError`, empty functions, unused-parameter constant-return stubs, production mocks, `it.skip` / tautological tests (`expect(true).toBe(true)`) |
| `STALLED` | Blocked or bypassed at external dependencies / decisions | Hardcoded fallbacks for sensitive/`@env` variables, single/multi-line empty `catch`/`except`, consecutive commented-out external/SDK calls |
| `DRIFTED` | Unauthorized bypasses or specification drift | `liar-atlas-ignore` without `reason=`, or newly added `liar-atlas-ignore` directives in the current PR diff |

---

## 3-Tier Self-Contained Judgment Pipeline (No External API)

Instead of depending on external commercial Judge APIs, LiarAtlas embeds a local System 1-style pipeline that maps **workspace state → structured judgments (`Choice` · `Score` · `Noul` · `Route`)**.

1. **Plan Ingestion (`parser.ts`)**: Parses `[G-xx]`, `[P-xx]`, `[W-xx]`, `[T-xxx]`, `@artifacts`, `@symbols`, `@tests`, `@env`, and backtick-containing ACs (`[AC-001-1]`) from `TASK.md`, normalizing Windows/POSIX paths.
2. **Fast Evidence Collection (`collector.ts`)**: Replaces N per-file `git diff` calls with a **single unified `git diff -U0`** to collect changed files, per-file diffs, and **newly added line numbers (`added_lines_by_file`)** in one pass.
3. **Tier 1 — Static & AST Verifier (`detector.ts`, `ast-verifier.ts`)**:
   - Combines linear ($O(n)$) regex rulesets with TypeScript Compiler API (`ts.createSourceFile`) AST analysis.
   - Catches empty `catch` blocks, empty functions, unused-parameter constant-return stubs, and tautological tests at the syntax level, and evaluates structured `semantic_rule` checks (guard conditions, error status codes like `400`, pre-validation ordering before external API calls) directly via AST control flow without an LLM.
4. **Tier 2 — Calibrated Judgment Engine (`judge.ts`)**:
   - Computes 4 typed outputs from an 11-dimensional evidence feature vector (`JudgmentFeatureVector`) and serializable calibration weights:
     - **`Choice`**: Full probability `distribution` across all 6 verdicts and calibrated `confidence`
     - **`Score`**: 0–100 score across 5 dimensions (`artifacts`, `symbols`, `hygiene`, `tests`, `semantics`, 20 pts each)
     - **`Noul`**: Continuous probability (`0.00`–`1.00`) representing incomplete / fake-completion risk
     - **`Route`**: `AUTO_PASS` / `AUTO_BLOCK` / `ESCALATE_SEMANTIC_JUDGE` / `NEEDS_HUMAN_REVIEW`
5. **Tier 3 — Optional Local SLM Escalation (`local-slm-judge.ts`)**:
   - Invokes a local Ollama (`/api/chat` with JSON Schema enforcement) or OpenAI-compatible local server **only** for tasks routed to `ESCALATE_SEMANTIC_JUDGE` due to abstract natural-language rules. Falls back safely without crashing if no local server is running.
6. **Gap Report & Delta Re-prompt (`reporter.ts`)**: Outputs `gap-report.json` and `gap-report.md` (including `Route`, `Score`, `Confidence`, and `Noul`) along with a surgical **Delta Re-prompt** targeting only unfinished tasks.

---

## Benchmarks & Verification

LiarAtlas ships with a reproducible local evaluation harness (`eval/`) for accuracy, calibration, and runtime regression testing.

```bash
# Accuracy + probability calibration + routing eval (42 Golden scenarios · 47 tasks)
npm run eval:accuracy -- --strict

# Scalability latency · Collector bottleneck · shared-file caching · ReDoS stress benchmark
npm run eval:perf

# Run full evaluation suite (writes reports to eval-reports/*.md, *.json)
npm run eval
```

### 1. Detection Accuracy & Calibration (Before vs After)

Measured results comparing the initial static prototype (v0.1.0 Baseline) against the 3-Tier self-contained judgment engine.

| Metric | Baseline (v0.1.0, 36 scenarios) | Final 3-Tier (42 scenarios · 47 tasks) | Improvement |
| :--- | ---: | ---: | :--- |
| Full Scenario Exact Match | 24 / 36 (66.7%) | **42 / 42 (100.0%)** | **+33.3%p** |
| Gate Accuracy / F1 | 66.7% / 75.0% | **100.0% / 100.0%** | **+33.3%p / +25.0%p** |
| **FNR (False Negative Rate)** | 33.3% (9 cases) | **0.0% (0 cases)** | **-33.3%p** |
| **FPR (False Positive Rate)** | 33.3% (3 cases) | **0.0% (0 cases)** | **-33.3%p** |
| Task Exact Match / Macro-F1 | 70.7% / 75.1% | **100.0% / 100.0%** | **+29.3%p / +24.9%p** |
| Lie Gap MAE | 0.3333 | **0.0000** | Exact match |
| Decision Route Accuracy | - | **15 / 15 (100.0%)** | `AUTO_PASS`/`BLOCK`/`ESCALATE`/`HUMAN` |
| **Noul Brier Score** | - | **0.0282** | Verified mean `0.047` vs Incomplete mean `0.859` |

* **Pass rate by scenario tag**: `core` 22/22, `fp-trap` 4/4, `fn-trap` 6/6, `parser-edge` 2/2, `aggregate` 2/2, `ast-tier1` 3/3, `tier2-routing` 1/1, `tier3-slm` 2/2 (**100%** across all categories)

### 2. Runtime Performance, Scalability & ReDoS Stress (Before vs After)

*Environment: Windows x64, Node.js v24.13.1, Intel Core i7-14700, end-to-end against real temporary Git repositories*

| Workload | Baseline (v0.1.0) | Final 3-Tier (incl. full TS AST) | Speedup |
| :--- | ---: | ---: | ---: |
| `S` Small PR (10 files, 5 tasks) | 833.0 ms | **168.4 ms** | **4.9×** |
| `M` Medium PR (50 files, 20 tasks) | 3,541.7 ms | **236.2 ms** | **15.0×** |
| `L` Large PR (150 files, 50 tasks) | 10,441.3 ms | **455.7 ms** | **22.9×** |
| `XL` Monorepo PR (300 files, 100 tasks) | 21,128.6 ms (14.2 files/s) | **641.9 ms (467.3 files/s)** | **32.9×** |
| Collector bottleneck (`L`, 151 files) | N× `git diff` 9,898.3 ms | Single `git diff` **168.4 ms** | **58.8×** |
| ReDoS (`minified-500kb-1line`) | 277.23 ms (1.72 MB/s, $O(n^2)$) | **3.32 ms (143.6 MB/s, $O(n)$)** | **83.5×** |

---

## Block PR Merges with GitHub Actions

Add `.github/workflows/liar-atlas-gate.yml` to automatically run verification on every PR, post the `gap-report` as a PR comment, and block merges whenever incomplete items remain.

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

## Directory Structure

```text
liar-atlas/
├── src/
│   ├── types.ts            # PlanManifest, GapReport, Verdict, and Judgment type definitions
│   ├── parser.ts           # ROADMAP/GOAL/TASK Markdown parser and Plan Linter
│   ├── collector.ts        # Single unified git diff and filesystem evidence collector
│   ├── detector.ts         # Linear-regex STUBBED / STALLED / DRIFTED detection engine
│   ├── ast-verifier.ts     # Tier 1: TypeScript AST symbol, stub, and control-flow verifier
│   ├── judge.ts            # Tier 2: Feature-vector calibrated judgment engine (Choice/Score/Noul/Route)
│   ├── local-slm-judge.ts  # Tier 3: Optional local SLM (Ollama/OpenAI-compatible) adapter
│   ├── reporter.ts         # File scan caching, 3-tier aggregation, Markdown & Delta Re-prompt generator
│   └── cli.ts              # CLI entrypoint (lint / check / --slm-* options)
├── eval/
│   ├── fixtures.ts         # 42 Golden scenarios (accuracy, FP/FN traps, AST, routing, SLM)
│   ├── accuracy.ts         # Accuracy, confusion matrix, Route, and Noul Brier Score runner
│   └── perf.ts             # E2E latency, Collector, caching, and ReDoS benchmark runner
├── action.yml              # GitHub Actions Composite Action
├── TASK.example.md         # Standard TASK specification example
├── README.md               # English documentation
├── README.ko.md            # Korean documentation
├── tsconfig.json           # Main build configuration
├── tsconfig.eval.json      # Evaluation harness build configuration
├── LICENSE                 # MIT License
└── package.json
```

## License

[MIT](LICENSE) © 2026 [jaeyong-planner](https://github.com/jaeyong-planner)
