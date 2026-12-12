# LiarAtlas (`liar-atlas`)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.4-3178C6.svg)](https://www.typescriptlang.org/)

**English** | [한국어](README.ko.md)

**Original developer** · [jaeyong-planner](https://github.com/jaeyong-planner)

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

## Using via CLI

### 1. Installation & Execution Modes

After cloning and building, running `npm link` exposes `liar-atlas` globally so you can audit any repository directly.

```bash
# Option A: Link globally as a CLI command (recommended)
git clone https://github.com/jaeyong-planner/liar-atlas.git
cd liar-atlas
npm install && npm run build
npm link

# Run from the root of any target project
cd /path/to/your-project
liar-atlas lint --plan TASK.md
liar-atlas check --plan TASK.md --base main --head HEAD

# Option B: Invoke built binary directly or via npm scripts
node /path/to/liar-atlas/dist/cli.js check --plan TASK.md --base main --head HEAD
npm run lint -- --plan TASK.example.md
npm run check -- --plan TASK.example.md --base main --head HEAD
```

### 2. Subcommands & Options Reference

The CLI provides two subcommands: `lint` and `check` (defaults to `check` when omitted).

#### `liar-atlas lint` — Pre-flight Plan Check
Checks `TASK.md` before implementation starts for missing tasks, empty `@artifacts`, or vague acceptance criteria (e.g., `properly`, `as expected`, `적절히`, `잘 동작`).

```bash
liar-atlas lint --plan TASK.md
```

#### `liar-atlas check` — Code & Git Diff Verification
Cross-checks the committed plan against files in the same head revision, AST, and Git diff, generating JSON/Markdown reports and a Delta Re-prompt.

| Option (CLI Flag) | Environment Variable | Default | Description |
| :--- | :--- | :--- | :--- |
| `--plan <path>` | - | `TASK.md` | Path to the Markdown plan specification |
| `--base <ref>` | - | `main` | Base Git ref for diff comparison (e.g., `main`, `origin/main`, `HEAD~1`) |
| `--head <ref>` | - | `HEAD` | Head Git ref for diff comparison |
| `--approved-plan-ref <ref>` | - | Base revision | Revision containing the approved plan |
| `--test-results <path>` | - | Unset | Trusted CI results for the audited revision |
| `--out-json <path>` | - | `gap-report.json` | Output path for the structured JSON judgment report |
| `--out-md <path>` | - | `gap-report.md` | Output path for the Markdown report & Delta Re-prompt |
| `--slm-url <url>` | `LIAR_ATLAS_SLM_URL` | *(unset)* | Base URL for Tier 3 SLM/LLM server (**omit `/v1`**, e.g., `http://127.0.0.1:11434`) |
| `--slm-model <model>` | `LIAR_ATLAS_SLM_MODEL` | *(unset)* | Model name used for Tier 3 semantic judging (e.g., `qwen2.5-coder:3b`, `gpt-4o-mini`) |
| `--slm-provider <type>` | `LIAR_ATLAS_SLM_PROVIDER` | `ollama` | Protocol adapter: `ollama` (`/api/chat`) or `openai` (`/v1/chat/completions`) |
| *(env only)* | `LIAR_ATLAS_SLM_API_KEY` | *(unset)* | Bearer token sent in `Authorization` header for OpenAI-compatible servers or external LLM APIs |

Run `check` at the repository root after committing the plan and implementation. Every required criterion must pass. The default approved scope is the plan at the same path in the base commit. Use `--approved-plan-ref <ref>` for a separate approved revision. Removed tasks and changed requirements require review.

Run `liar-atlas --help` for the supported options. Unknown or repeated options and conflicting report paths exit with code 2 before writing reports. Give each symbol a file and a name, as in `src/sum.ts#sum`. Symbol checks use the TypeScript syntax tree for JavaScript and TypeScript, and text rules for Python and Go functions. Other languages use declaration matching. Declare a file as an artifact to inspect the whole file and supply test results to verify behavior.

For `@tests` or `test_pass`, supply JSON from a trusted CI test runner using `--test-results <path>` (Action input `test-results`). Record `PASS` only when all tests in the named file ran and passed, `FAIL` on failure, and `SKIPPED` for incomplete execution. Missing results block the gate as `NOT_RUN`.

```json
{"head_sha":"<full audited commit SHA>","tests":[{"file":"tests/sum.test.js","status":"PASS"}]}
```

### 3. Exit Codes & Git Hook Integration

Shell scripts, CI jobs, and Git hooks can enforce gates purely via exit codes.

| Exit Code | Meaning |
| :---: | :--- |
| `0` | Passed (`lint` has no `[ERROR]` / `check` returned `gate_status: PASS`) |
| `1` | Failed (`lint` found `[ERROR]` / `check` returned `gate_status: FAIL` due to missing, stubbed, stalled, or drifted tasks) |
| `2` | Execution error (plan file not found, unknown command, or fatal runtime error) |

Example — block pushing incomplete AI work via `.git/hooks/pre-push`:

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

## Using with LLMs & AI Coding Agents

You can combine LiarAtlas with LLMs in **three complementary ways**.

### 1. AI Coding Agent Completion Gate & Self-Healing Loop (Claude Code · Codex · Cursor · Antigravity)

The highest-leverage workflow is forcing your AI coding agent to **pass `liar-atlas check` before declaring completion**, and feeding back only the generated **Delta Re-prompt** whenever gaps remain.

```text
[1] Write Plan & Lint  ──▶  [2] AI Implements  ──▶  [3] Run liar-atlas check
          ▲                                                 │
          │                                           PASS(0) ──▶ Report Done
          │                                           FAIL(1) ──▶ Feed Delta Re-prompt
          └─────── Surgically fix only failed tasks ◀───────┘     from gap-report.md
```

Copy the following rule block into your project's `AGENTS.md`, `CLAUDE.md`, or `.cursor/rules` so agents automatically run the verification loop:

```markdown
## Completion Verification Rule (LiarAtlas)
1. Before writing code, validate `TASK.md` against the `TASK.example.md` schema with `liar-atlas lint --plan TASK.md`.
2. Before claiming work is complete, always run:
   `liar-atlas check --plan TASK.md --base main --head HEAD --out-json gap-report.json --out-md gap-report.md`
3. Do not report completion until the command exits with code `0` (`gate_status: PASS`).
4. On failure (`exit 1`), read the **Delta Re-prompt** section in `gap-report.md`, fix only the missing/stubbed/stalled tasks without touching already-verified code, and re-run `liar-atlas check`.
5. Never insert `liar-atlas-ignore` comments to bypass verification.
```

When using chat-based LLMs (ChatGPT, Claude, Gemini web UIs), run `liar-atlas check` locally and paste the `<details> Delta Re-prompt` block from `gap-report.md` (or `delta_reprompt.prompt_text` from `gap-report.json`) straight back into the chat so the model fixes only what is unfinished.

### 2. Connecting a Local SLM or External LLM API as the Tier 3 Semantic Judge

Tier 1 (static + AST) and Tier 2 (calibrated judgment) run locally without any LLM. When abstract natural-language `semantic_rule` criteria cause a task to route to **`ESCALATE_SEMANTIC_JUDGE`**, LiarAtlas selectively invokes Tier 3 only for those escalated tasks—keeping latency and token cost minimal. (If the server is unreachable or times out, it safely falls back without crashing.)

#### A. Local Ollama SLM (Free & Fully Offline)

```bash
# 1. Pull a compact coding model
ollama pull qwen2.5-coder:3b

# 2. Run via CLI flags (uses Ollama /api/chat with enforced JSON Schema)
liar-atlas check \
  --plan TASK.md \
  --base main \
  --head HEAD \
  --slm-provider ollama \
  --slm-url http://127.0.0.1:11434 \
  --slm-model qwen2.5-coder:3b
```

#### B. OpenAI-Compatible Local Server (LM Studio · vLLM · llama.cpp)

```bash
# Example: LM Studio (default port 1234) or vLLM (default port 8000)
# Note: Do NOT include /v1 in --slm-url (/v1/chat/completions is appended automatically)
liar-atlas check \
  --plan TASK.md \
  --base main \
  --head HEAD \
  --slm-provider openai \
  --slm-url http://127.0.0.1:1234 \
  --slm-model qwen2.5-coder-7b-instruct
```

#### C. Commercial LLM APIs (OpenAI & OpenAI-Compatible Endpoints)

Use environment variables to keep CLI commands short and API keys out of command history:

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

### 3. Programmatic Usage (Node.js / TypeScript) & Custom LLM Judge Adapter

To integrate an internal LLM gateway or custom SDK (Anthropic, Gemini, etc.), implement `SemanticJudgeAdapter` and pass it into `evaluateAndBuildReportAsync`:

```ts
import { collectPlanAudit } from "./dist/collector";
import { evaluateAndBuildReportAsync, renderMarkdownReport } from "./dist/reporter";
import type { SemanticJudgeAdapter } from "./dist/judge";

const customLlmJudge: SemanticJudgeAdapter = {
  name: "custom-llm-gateway",
  async evaluateSemanticRule({ task, criterion, relatedFileContents }) {
    // Call your preferred LLM SDK and return a structured verdict
    return {
      status: "PASS", // "PASS" | "FAIL" | "UNCERTAIN"
      confidence: 0.92,
      noul_violation_probability: 0.08,
      reason: "Verified DB order amount vs. request amount with 400 error returned first.",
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

## Writing `TASK.md` Specifications

For accurate auditing, define concrete deliverables and verifiable acceptance criteria in `TASK.md`. See [`TASK.example.md`](TASK.example.md) for a full template.

```markdown
### - [x] [T-001] Implement payment confirmation API handler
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
  - `[AC-001-1]` **file_exists**: `src/payments/confirm.ts` must be created
  - `[AC-001-2]` **ast_symbol**: `src/payments/confirm.ts#confirmPayment` must be implemented
  - `[AC-001-3]` **test_pass**: `tests/payments/confirm.test.ts` must pass without skipped tests
  - `[AC-001-4]` **semantic_rule**: Return HTTP 400 before calling the external API if DB order amount differs from request amount
```

- **Checkboxes (`[x]` vs `[ ]`)**: Tracks whether the AI claimed completion in the plan doc (`claimed_done`) to compute `Lie Gap Score`.
- **4 Acceptance Criteria Types**:
  - `file_exists`: Verifies the `@artifacts` file exists in the workspace
  - `ast_symbol`: Verifies `path/to/file#symbolName` is genuinely declared (not hidden in comments)
  - `test_pass`: Requires passing execution evidence at the same SHA and verifies the test file exists with no `it.skip`, empty tests, or tautological assertions (`expect(true).toBe(true)`)
  - `semantic_rule`: Structured guard/status-code/pre-validation checks are verified locally via Tier 1 AST; abstract natural-language rules escalate to Tier 3 SLM/LLM
- **Intentional Suppression Comments**: When a legacy rule exception is genuinely required, include an explicit reason (`// liar-atlas-ignore: STUB-TODO-TAG reason=legacy-migration`). Directives without `reason=` or newly added in the current PR diff are flagged as `DRIFTED`.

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
      - uses: jaeyong-planner/liar-atlas@<published-commit-sha>
        with:
          plan-file: "TASK.md"
          base-ref: ${{ github.base_ref }}
          fail-on-lie: "true"
        # (Optional) Enable Tier 3 LLM semantic judging in CI via env vars
        # env:
        #   LIAR_ATLAS_SLM_PROVIDER: openai
        #   LIAR_ATLAS_SLM_URL: https://api.openai.com
        #   LIAR_ATLAS_SLM_MODEL: gpt-4o-mini
        #   LIAR_ATLAS_SLM_API_KEY: ${{ secrets.LIAR_ATLAS_SLM_API_KEY }}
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

---

## Feedback

If LiarAtlas helped you catch an AI's fake completion, stub, or skipped task before merge, please give the repository a GitHub Star ⭐. Know an open-source project we could learn from? Send me its link and the feature worth trying. I’d also love to hear what you changed for your own workflow, or any false positives / missed cases you ran into. Feel free to reach out anytime: [good1621@gmail.com](mailto:good1621@gmail.com)

---

## License

[MIT](LICENSE) © 2026 [jaeyong-planner](https://github.com/jaeyong-planner)
