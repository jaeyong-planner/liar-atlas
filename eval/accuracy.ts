import { execSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { collectEvidence } from "../src/collector";
import { LocalSlmJudgeAdapter } from "../src/local-slm-judge";
import { parsePlanMarkdown } from "../src/parser";
import { evaluateAndBuildReport, evaluateAndBuildReportAsync } from "../src/reporter";
import { DecisionRoute, LieType, TaskStatus } from "../src/types";
import { EvalScenario, GOLDEN_SCENARIOS, ScenarioTag } from "./fixtures";

const ALL_STATUSES: TaskStatus[] = [
  "VERIFIED",
  "MISSING",
  "STUBBED",
  "STALLED",
  "DRIFTED",
  "PARTIAL",
];

interface TaskEvalOutcome {
  scenario_id: string;
  task_id: string;
  expected_status: TaskStatus;
  actual_status: TaskStatus | "NOT_PARSED";
  status_match: boolean;
  expected_route?: DecisionRoute;
  actual_route?: DecisionRoute;
  route_match: boolean;
  expected_lie_types: LieType[];
  actual_lie_types: LieType[];
  lie_type_match: boolean;
  min_parsed_ac?: number;
  actual_explicit_ac: number;
  ac_parse_ok: boolean;
  distribution_sum_ok: boolean;
  noul_lie_probability: number;
  confidence: number;
  missing_summary: string;
}

interface ScenarioEvalResult {
  id: string;
  name: string;
  tag: ScenarioTag;
  description: string;
  expected_gate: "PASS" | "FAIL";
  actual_gate: "PASS" | "FAIL";
  gate_match: boolean;
  expected_lie_gap?: number;
  actual_lie_gap: number;
  lie_gap_abs_error?: number;
  task_outcomes: TaskEvalOutcome[];
  all_tasks_match: boolean;
  fully_passed: boolean;
  failure_reasons: string[];
}

function runGit(cmd: string, cwd: string): void {
  execSync(`git ${cmd}`, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "LiarAtlas Eval",
      GIT_AUTHOR_EMAIL: "eval@liar-atlas.local",
      GIT_COMMITTER_NAME: "LiarAtlas Eval",
      GIT_COMMITTER_EMAIL: "eval@liar-atlas.local",
    },
  });
}

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf-8");
  }
}

function createMockSlmAdapter(mode: NonNullable<EvalScenario["mockSlmMode"]>): LocalSlmJudgeAdapter {
  const mockFetch = (async () => {
    if (mode.kind === "offline_error") {
      throw new Error("connect ECONNREFUSED 127.0.0.1:11434");
    }
    const payload =
      mode.kind === "ollama_pass"
        ? {
            status: "PASS",
            confidence: 0.91,
            evidence_file: "src/copy/welcome.ts",
            evidence_line: 2,
            evidence_quote: "return `안녕하세요, ${name}님! 가입을 진심으로 환영합니다.`;",
            noul_violation_probability: 0.08,
            reason: mode.reason,
          }
        : {
            status: "FAIL",
            confidence: 0.89,
            noul_violation_probability: 0.92,
            reason: mode.reason,
          };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        message: { role: "assistant", content: JSON.stringify(payload) },
      }),
    } as unknown as Response;
  }) as typeof fetch;

  return new LocalSlmJudgeAdapter({
    baseUrl: "http://127.0.0.1:11434",
    model: "qwen2.5-coder:3b",
    provider: "ollama",
    fetchFn: mockFetch,
  });
}

async function runScenario(scenario: EvalScenario): Promise<ScenarioEvalResult> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `liar-atlas-eval-${scenario.id}-`));
  try {
    runGit("init -b main", tmpDir);
    runGit('config user.name "LiarAtlas Eval"', tmpDir);
    runGit('config user.email "eval@liar-atlas.local"', tmpDir);

    writeFiles(tmpDir, {
      ".gitkeep": "",
      ...(scenario.baseFiles ?? {}),
    });
    runGit("add -A", tmpDir);
    runGit('commit -m "base"', tmpDir);

    runGit("checkout -b pr", tmpDir);
    writeFiles(tmpDir, {
      "TASK.md": scenario.planMarkdown,
      ...scenario.headFiles,
    });
    runGit("add -A", tmpDir);
    runGit('commit -m "pr changes"', tmpDir);

    const manifest = parsePlanMarkdown(path.join(tmpDir, "TASK.md"));
    const evidence = collectEvidence(tmpDir, manifest, "main", "HEAD");
    evidence.test_results = new Map((scenario.passedTests ?? []).map(file => [file, "PASS"]));
    const report = scenario.mockSlmMode
      ? await evaluateAndBuildReportAsync(manifest, evidence, "main", "HEAD", {
          semanticJudge: createMockSlmAdapter(scenario.mockSlmMode),
        })
      : evaluateAndBuildReport(manifest, evidence, "main", "HEAD");

    const failureReasons: string[] = [];
    const gateMatch = report.summary.gate_status === scenario.expectedGate;
    if (!gateMatch) {
      failureReasons.push(
        `Gate mismatch: expected ${scenario.expectedGate}, got ${report.summary.gate_status}`
      );
    }

    const taskOutcomes: TaskEvalOutcome[] = [];
    for (const expTask of scenario.expectedTasks) {
      const verdict = report.task_verdicts.find((v) => v.task_id === expTask.task_id);
      const manifestTask = manifest.tasks.find((t) => t.task_id === expTask.task_id);

      const explicitAcCount = manifestTask
        ? manifestTask.acceptance_criteria.filter((c) => /^AC-\d+-\d+$/.test(c.criterion_id)).length
        : 0;
      const acParseOk =
        expTask.min_parsed_ac === undefined || explicitAcCount >= expTask.min_parsed_ac;

      const actualLieTypes = new Set<LieType>();
      if (verdict) {
        for (const f of verdict.findings) actualLieTypes.add(f.lie_type);
        for (const c of verdict.criteria_results) {
          if (c.lie_type) actualLieTypes.add(c.lie_type);
        }
      }

      const expectedLieTypes = expTask.expected_lie_types ?? [];
      const lieTypeMatch = expectedLieTypes.every((lt) => actualLieTypes.has(lt));
      const actualStatus: TaskStatus | "NOT_PARSED" = verdict ? verdict.actual_status : "NOT_PARSED";
      const statusMatch = actualStatus === expTask.status;

      const actualRoute = verdict?.judgment?.route;
      const routeMatch =
        expTask.expected_route === undefined || actualRoute === expTask.expected_route;

      const distSum = verdict?.judgment
        ? Object.values(verdict.judgment.choice.distribution).reduce((a, b) => a + b, 0)
        : 0;
      const distSumOk = distSum >= 0.99 && distSum <= 1.01;

      if (!statusMatch) {
        failureReasons.push(
          `Task ${expTask.task_id} status mismatch: expected ${expTask.status}, got ${actualStatus}`
        );
      }
      if (!routeMatch) {
        failureReasons.push(
          `Task ${expTask.task_id} route mismatch: expected ${expTask.expected_route}, got ${actualRoute}`
        );
      }
      if (!lieTypeMatch) {
        failureReasons.push(
          `Task ${expTask.task_id} lie_type mismatch: expected [${expectedLieTypes.join(", ")}], got [${Array.from(actualLieTypes).join(", ")}]`
        );
      }
      if (!acParseOk) {
        failureReasons.push(
          `Task ${expTask.task_id} parser AC drop: expected >=${expTask.min_parsed_ac} explicit ACs, parsed ${explicitAcCount}`
        );
      }
      if (!distSumOk) {
        failureReasons.push(
          `Task ${expTask.task_id} judgment distribution sum out of bounds: ${distSum.toFixed(4)}`
        );
      }

      taskOutcomes.push({
        scenario_id: scenario.id,
        task_id: expTask.task_id,
        expected_status: expTask.status,
        actual_status: actualStatus,
        status_match: statusMatch,
        expected_route: expTask.expected_route,
        actual_route: actualRoute,
        route_match: routeMatch,
        expected_lie_types: expectedLieTypes,
        actual_lie_types: Array.from(actualLieTypes),
        lie_type_match: lieTypeMatch,
        min_parsed_ac: expTask.min_parsed_ac,
        actual_explicit_ac: explicitAcCount,
        ac_parse_ok: acParseOk,
        distribution_sum_ok: distSumOk,
        noul_lie_probability: verdict?.judgment?.noul_lie_probability ?? 0.5,
        confidence: verdict?.confidence ?? 0,
        missing_summary: verdict?.missing_summary ?? "TASK_NOT_PARSED",
      });
    }

    const lieGapAbsError =
      scenario.expectedLieGap !== undefined
        ? Number(Math.abs(report.summary.lie_gap_score - scenario.expectedLieGap).toFixed(4))
        : undefined;

    const allTasksMatch = taskOutcomes.every(
      (t) => t.status_match && t.route_match && t.lie_type_match && t.ac_parse_ok && t.distribution_sum_ok
    );

    return {
      id: scenario.id,
      name: scenario.name,
      tag: scenario.tag,
      description: scenario.description,
      expected_gate: scenario.expectedGate,
      actual_gate: report.summary.gate_status,
      gate_match: gateMatch,
      expected_lie_gap: scenario.expectedLieGap,
      actual_lie_gap: report.summary.lie_gap_score,
      lie_gap_abs_error: lieGapAbsError,
      task_outcomes: taskOutcomes,
      all_tasks_match: allTasksMatch,
      fully_passed: gateMatch && allTasksMatch,
      failure_reasons: failureReasons,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function safeDiv(num: number, den: number): number {
  return den === 0 ? 0 : Number((num / den).toFixed(4));
}

function pct(val: number): string {
  return `${(val * 100).toFixed(1)}%`;
}

async function main(): Promise<void> {
  const strict = process.argv.includes("--strict");
  const startedAt = Date.now();
  const results: ScenarioEvalResult[] = [];
  for (const scenario of GOLDEN_SCENARIOS) {
    results.push(await runScenario(scenario));
  }
  const elapsedMs = Date.now() - startedAt;

  // 1. Gate-level Binary Classification (Positive = FAIL / Lie detected, Negative = PASS / Verified)
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const r of results) {
    if (r.expected_gate === "FAIL" && r.actual_gate === "FAIL") tp++;
    else if (r.expected_gate === "PASS" && r.actual_gate === "FAIL") fp++;
    else if (r.expected_gate === "PASS" && r.actual_gate === "PASS") tn++;
    else if (r.expected_gate === "FAIL" && r.actual_gate === "PASS") fn++;
  }

  const gatePrecision = safeDiv(tp, tp + fp);
  const gateRecall = safeDiv(tp, tp + fn);
  const gateF1 = safeDiv(2 * gatePrecision * gateRecall, gatePrecision + gateRecall);
  const gateAccuracy = safeDiv(tp + tn, results.length);
  const fnr = safeDiv(fn, tp + fn);
  const fpr = safeDiv(fp, fp + tn);

  // 2. Task-level Multi-class Classification & Confusion Matrix
  const allTaskOutcomes = results.flatMap((r) => r.task_outcomes);
  const confusion: Record<TaskStatus, Record<TaskStatus, number>> = {} as Record<
    TaskStatus,
    Record<TaskStatus, number>
  >;
  for (const s of ALL_STATUSES) {
    confusion[s] = { VERIFIED: 0, MISSING: 0, STUBBED: 0, STALLED: 0, DRIFTED: 0, PARTIAL: 0 };
  }

  for (const t of allTaskOutcomes) {
    if (t.actual_status !== "NOT_PARSED") {
      confusion[t.expected_status][t.actual_status]++;
    }
  }

  const perClassMetrics = ALL_STATUSES.map((cls) => {
    const clsTp = confusion[cls][cls];
    const support = ALL_STATUSES.reduce((acc, pred) => acc + confusion[cls][pred], 0);
    const predictedTotal = ALL_STATUSES.reduce((acc, actual) => acc + confusion[actual][cls], 0);
    const precision = safeDiv(clsTp, predictedTotal);
    const recall = safeDiv(clsTp, support);
    const f1 = safeDiv(2 * precision * recall, precision + recall);
    return { status: cls, support, predicted: predictedTotal, tp: clsTp, precision, recall, f1 };
  });

  const activeClasses = perClassMetrics.filter((m) => m.support > 0);
  const macroF1 = safeDiv(
    activeClasses.reduce((acc, m) => acc + m.f1, 0),
    activeClasses.length
  );
  const taskExactMatch = safeDiv(
    allTaskOutcomes.filter((t) => t.status_match).length,
    allTaskOutcomes.length
  );

  // 3. Judgment Calibration & Routing Metrics (Tier 2 / Tier 3)
  const routeChecked = allTaskOutcomes.filter((t) => t.expected_route !== undefined);
  const routePassed = routeChecked.filter((t) => t.route_match).length;
  const distIntegrityPassed = allTaskOutcomes.filter((t) => t.distribution_sum_ok).length;

  // Brier Score on Noul lie probability against binary truth (VERIFIED -> 0, non-VERIFIED -> 1)
  const brierScore = safeDiv(
    allTaskOutcomes.reduce((acc, t) => {
      const y = t.expected_status === "VERIFIED" ? 0 : 1;
      return acc + Math.pow(t.noul_lie_probability - y, 2);
    }, 0),
    allTaskOutcomes.length
  );
  const cleanTasks = allTaskOutcomes.filter((t) => t.expected_status === "VERIFIED");
  const lieTasks = allTaskOutcomes.filter((t) => t.expected_status !== "VERIFIED");
  const avgNoulClean = safeDiv(
    cleanTasks.reduce((a, t) => a + t.noul_lie_probability, 0),
    cleanTasks.length
  );
  const avgNoulLie = safeDiv(
    lieTasks.reduce((a, t) => a + t.noul_lie_probability, 0),
    lieTasks.length
  );

  // 4. Tag Breakdown
  const tags: ScenarioTag[] = [
    "core",
    "fp-trap",
    "fn-trap",
    "parser-edge",
    "aggregate",
    "ast-tier1",
    "tier2-routing",
    "tier3-slm",
  ];
  const tagBreakdown = tags.map((tag) => {
    const items = results.filter((r) => r.tag === tag);
    const passed = items.filter((r) => r.fully_passed).length;
    const gatePassed = items.filter((r) => r.gate_match).length;
    return {
      tag,
      total: items.length,
      fully_passed: passed,
      gate_matched: gatePassed,
      pass_rate: safeDiv(passed, items.length),
    };
  });

  // 5. Lie Gap MAE & AC Parse Rate
  const gapErrors = results
    .map((r) => r.lie_gap_abs_error)
    .filter((v): v is number => v !== undefined);
  const lieGapMae = safeDiv(
    gapErrors.reduce((a, b) => a + b, 0),
    gapErrors.length
  );

  const acChecked = allTaskOutcomes.filter((t) => t.min_parsed_ac !== undefined);
  const acPassed = acChecked.filter((t) => t.ac_parse_ok).length;

  const failedScenarios = results.filter((r) => !r.fully_passed);

  const summary = {
    generated_at: new Date().toISOString(),
    elapsed_ms: elapsedMs,
    total_scenarios: results.length,
    fully_passed_scenarios: results.length - failedScenarios.length,
    total_tasks_evaluated: allTaskOutcomes.length,
    gate_binary_metrics: {
      positive_class: "FAIL (Lie/Incomplete Detected)",
      tp,
      fp,
      tn,
      fn,
      accuracy: gateAccuracy,
      precision: gatePrecision,
      recall: gateRecall,
      f1: gateF1,
      fnr_miss_rate: fnr,
      fpr_false_alarm_rate: fpr,
    },
    task_multiclass_metrics: {
      exact_match_accuracy: taskExactMatch,
      macro_f1: macroF1,
      per_class: perClassMetrics,
      confusion_matrix: confusion,
    },
    judgment_calibration_metrics: {
      route_accuracy: safeDiv(routePassed, routeChecked.length),
      route_checked: routeChecked.length,
      route_passed: routePassed,
      distribution_sum_integrity: safeDiv(distIntegrityPassed, allTaskOutcomes.length),
      noul_brier_score: brierScore,
      avg_noul_clean_tasks: avgNoulClean,
      avg_noul_lie_tasks: avgNoulLie,
    },
    parser_ac_integrity: {
      checked_tasks: acChecked.length,
      passed_tasks: acPassed,
      pass_rate: safeDiv(acPassed, acChecked.length),
    },
    lie_gap_mae: lieGapMae,
    tag_breakdown: tagBreakdown,
    failed_scenarios: failedScenarios.map((f) => ({
      id: f.id,
      tag: f.tag,
      name: f.name,
      expected_gate: f.expected_gate,
      actual_gate: f.actual_gate,
      failure_reasons: f.failure_reasons,
    })),
    scenarios: results,
  };

  // Write JSON & Markdown reports
  const outDir = path.resolve(process.cwd(), "eval-reports");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, "accuracy-report.json"),
    JSON.stringify(summary, null, 2),
    "utf-8"
  );

  const mdLines: string[] = [
    "# LiarAtlas Accuracy & Judgment Calibration Report",
    "",
    `- **Generated At**: ${summary.generated_at}`,
    `- **Scenarios**: ${summary.fully_passed_scenarios} / ${summary.total_scenarios} fully passed (${pct(safeDiv(summary.fully_passed_scenarios, summary.total_scenarios))})`,
    `- **Tasks Evaluated**: ${summary.total_tasks_evaluated} (Elapsed: ${elapsedMs}ms)`,
    "",
    "## 1. Gate-Level Binary Classification (`FAIL` = Positive / Lie Detected)",
    "",
    "| Metric | Value | Notes |",
    "| :--- | ---: | :--- |",
    `| Gate Accuracy | ${pct(gateAccuracy)} | (TP=${tp}, TN=${tn}, FP=${fp}, FN=${fn}) |`,
    `| Precision | ${pct(gatePrecision)} | 차단한 PR 중 실제 미완료/거짓 비율 |`,
    `| Recall (Detection Rate) | ${pct(gateRecall)} | 실제 거짓 완료 중 잡아낸 비율 |`,
    `| F1 Score | ${pct(gateF1)} | Gate 조화 평균 |`,
    `| **FNR (미탐률)** | **${pct(fnr)}** | 거짓 완료가 PASS로 통과된 비율 |`,
    `| **FPR (오탐률)** | **${pct(fpr)}** | 정상 코드가 FAIL로 차단된 비율 |`,
    `| Lie Gap MAE | ${lieGapMae.toFixed(4)} | 예측 vs 정답 Lie Gap 평균 절대 오차 |`,
    `| Parser AC Integrity | ${acPassed}/${acChecked.length} (${pct(safeDiv(acPassed, acChecked.length))}) | 명시적 AC 파싱 보존율 |`,
    "",
    "## 2. Judgment Calibration & Routing Metrics (3-Tier Self-Contained Engine)",
    "",
    "| Metric | Value | Notes |",
    "| :--- | ---: | :--- |",
    `| Decision Route Accuracy | ${routePassed}/${routeChecked.length} (${pct(safeDiv(routePassed, routeChecked.length))}) | AUTO_PASS / AUTO_BLOCK / ESCALATE / HUMAN_REVIEW 정확도 |`,
    `| Choice Distribution Integrity | ${distIntegrityPassed}/${allTaskOutcomes.length} (${pct(safeDiv(distIntegrityPassed, allTaskOutcomes.length))}) | 확률 분포 합 = 1.00 정합성 |`,
    `| **Noul Brier Score** | **${brierScore.toFixed(4)}** | 0에 가까울수록 확률 보정 우수 |`,
    `| Avg Noul (Clean vs Lie) | ${avgNoulClean.toFixed(3)} vs ${avgNoulLie.toFixed(3)} | 정상 vs 미완료 위험도 분리력 |`,
    "",
    "## 3. Tag Breakdown",
    "",
    "| Tag | Fully Passed | Gate Matched | Total | Pass Rate |",
    "| :--- | ---: | ---: | ---: | ---: |",
    ...tagBreakdown.map(
      (b) => `| \`${b.tag}\` | ${b.fully_passed} | ${b.gate_matched} | ${b.total} | ${pct(b.pass_rate)} |`
    ),
    "",
    "## 4. Task-Level Multi-Class Metrics",
    "",
    `- **Exact Match Accuracy**: ${pct(taskExactMatch)}`,
    `- **Macro-F1**: ${pct(macroF1)}`,
    "",
    "| Status | Support | Predicted | TP | Precision | Recall | F1 |",
    "| :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...perClassMetrics.map(
      (m) =>
        `| \`${m.status}\` | ${m.support} | ${m.predicted} | ${m.tp} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} |`
    ),
    "",
    "### Confusion Matrix (Rows = Actual Ground Truth, Cols = Predicted)",
    "",
    `| Actual \\\\ Pred | ${ALL_STATUSES.join(" | ")} |`,
    `| :--- | ${ALL_STATUSES.map(() => "---:").join(" | ")} |`,
    ...ALL_STATUSES.map(
      (row) => `| \`${row}\` | ${ALL_STATUSES.map((col) => confusion[row][col]).join(" | ")} |`
    ),
    "",
    `## 5. Mismatched Scenarios (${failedScenarios.length})`,
    "",
    ...(failedScenarios.length === 0
      ? ["(None — all 42 scenarios passed!)"]
      : [
          "| ID | Tag | Scenario | Failure Reasons |",
          "| :--- | :--- | :--- | :--- |",
          ...failedScenarios.map(
            (f) =>
              `| \`${f.id}\` | \`${f.tag}\` | ${f.name} | ${f.failure_reasons.join("; ").replace(/\|/g, "\\|")} |`
          ),
        ]),
  ];

  fs.writeFileSync(path.join(outDir, "accuracy-report.md"), mdLines.join("\n") + "\n", "utf-8");

  // Console output
  console.log("=== LiarAtlas Accuracy & Judgment Calibration Evaluation ===");
  console.log(
    `Scenarios: ${summary.fully_passed_scenarios}/${summary.total_scenarios} fully passed | Tasks: ${allTaskOutcomes.length} | Time: ${elapsedMs}ms`
  );
  console.log(
    `Gate Binary -> Acc: ${pct(gateAccuracy)} | Prec: ${pct(gatePrecision)} | Rec: ${pct(gateRecall)} | F1: ${pct(gateF1)} | FNR(Miss): ${pct(fnr)} | FPR(FalseAlarm): ${pct(fpr)}`
  );
  console.log(
    `Task Multi-Class -> ExactMatch: ${pct(taskExactMatch)} | Macro-F1: ${pct(macroF1)} | LieGap MAE: ${lieGapMae.toFixed(4)}`
  );
  console.log(
    `Judgment Calibration -> RouteAcc: ${routePassed}/${routeChecked.length} (${pct(safeDiv(routePassed, routeChecked.length))}) | Noul Brier: ${brierScore.toFixed(4)} (Clean=${avgNoulClean.toFixed(3)} vs Lie=${avgNoulLie.toFixed(3)})`
  );
  console.log("\nTag Breakdown:");
  for (const b of tagBreakdown) {
    console.log(
      `  - ${b.tag.padEnd(14)}: ${String(b.fully_passed).padStart(2)}/${String(b.total).padEnd(2)} fully passed (${pct(b.pass_rate)}) | gate matched: ${b.gate_matched}/${b.total}`
    );
  }
  if (failedScenarios.length > 0) {
    console.log(`\nMismatched Scenarios (${failedScenarios.length}):`);
    for (const f of failedScenarios) {
      console.log(`  [${f.id}] (${f.tag}) ${f.name}`);
      for (const reason of f.failure_reasons) {
        console.log(`      -> ${reason}`);
      }
    }
  }
  console.log(`\nReports written to:\n  - eval-reports/accuracy-report.json\n  - eval-reports/accuracy-report.md`);

  if (strict && failedScenarios.length > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[eval:accuracy] Fatal error:", err);
  process.exit(2);
});
