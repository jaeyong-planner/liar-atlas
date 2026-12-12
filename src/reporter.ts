import {
  evaluateSemanticRuleLocally,
  scanTsAstFindings,
  verifyTsAstSymbol,
} from "./ast-verifier";
import { checkSymbolPresence, scanFileFindings, scanPythonSymbols } from "./detector";
import { scanGoSymbols } from "./go-symbols";
import {
  DEFAULT_JUDGMENT_CALIBRATION,
  JudgmentCalibrationModel,
  judgeTask,
  SemanticJudgeAdapter,
  SemanticRuleEvalResponse,
} from "./judge";
import { normalizeRepoPath, assertValidPlan, taskEvidenceTargets } from "./parser";
import {
  CriterionResult,
  DecisionRoute,
  EvidenceRecord,
  GapReport,
  PlanManifest,
  StaticFinding,
  TaskItem,
  TaskStatus,
  TaskVerdict,
} from "./types";

export interface EvaluateOptions {
  semanticJudge?: SemanticJudgeAdapter;
  calibrationModel?: JudgmentCalibrationModel;
}

function mergeFindings(regexFindings: StaticFinding[], astFindings: StaticFinding[]): StaticFinding[] {
  if (astFindings.length === 0) return regexFindings;
  const merged = [...regexFindings];
  for (const af of astFindings) {
    const dup = merged.some(
      (f) => f.file === af.file && f.line === af.line && f.lie_type === af.lie_type
    );
    if (!dup) merged.push(af);
  }
  return merged;
}

function applySemanticEvalResult(
  criterionId: string,
  adapterName: string,
  semRes: SemanticRuleEvalResponse
): CriterionResult {
  if (semRes.status === "PASS" && semRes.confidence >= 0.8 && semRes.noul_violation_probability <= 0.2) {
    return {
      criterion_id: criterionId,
      status: "PASS",
      verifier: "llm_judge",
      evidence: {
        file: semRes.citation?.file, line: semRes.citation?.line,
        reason: `[${adapterName}] ${semRes.reason} (conf=${semRes.confidence}, noul=${semRes.noul_violation_probability})`,
      },
    };
  }
  if (semRes.status === "FAIL") {
    return {
      criterion_id: criterionId,
      status: "FAIL",
      lie_type: "UNVERIFIED_SEMANTIC_RULE",
      verifier: "llm_judge",
      evidence: {
        reason: `[${adapterName}] ${semRes.reason} (conf=${semRes.confidence}, noul=${semRes.noul_violation_probability})`,
      },
    };
  }
  return {
    criterion_id: criterionId,
    status: "SKIPPED_LLM",
    lie_type: "UNVERIFIED_SEMANTIC_RULE",
    verifier: "llm_judge",
    evidence: {
      reason: `[${adapterName}] ${semRes.reason}`,
    },
  };
}

function buildFinalReport(
  manifest: PlanManifest,
  taskVerdicts: TaskVerdict[],
  baseRef: string,
  headRef: string,
  evidence: EvidenceRecord
): GapReport {
  const breakdown: Record<TaskStatus, number> = {
    VERIFIED: 0,
    MISSING: 0,
    STUBBED: 0,
    STALLED: 0,
    DRIFTED: 0,
    PARTIAL: 0,
  };
  const routingSummary: Record<DecisionRoute, number> = {
    AUTO_PASS: 0,
    AUTO_BLOCK: 0,
    ESCALATE_SEMANTIC_JUDGE: 0,
    NEEDS_HUMAN_REVIEW: 0,
  };

  for (const v of taskVerdicts) {
    breakdown[v.actual_status]++;
    if (v.judgment) {
      routingSummary[v.judgment.route]++;
    }
  }

  const total = manifest.tasks.length;
  if (total === 0) throw new Error("Plan has no verifiable tasks.");
  const verified = breakdown.VERIFIED;
  const claimedDoneCount = manifest.tasks.filter((t) => t.declared_done_in_doc).length;
  const actualRate = total > 0 ? Number((verified / total).toFixed(2)) : 1;
  const claimedRate = total > 0 ? Number((claimedDoneCount / total).toFixed(2)) : 0;
  const lieGap = Number(Math.max(0, claimedRate - actualRate).toFixed(2));

  const avgConfidence =
    total > 0
      ? Number((taskVerdicts.reduce((acc, v) => acc + v.confidence, 0) / total).toFixed(2))
      : 1;
  const avgRubricScore =
    total > 0
      ? Number(
          (
            taskVerdicts.reduce((acc, v) => acc + (v.judgment?.score.overall ?? 0), 0) / total
          ).toFixed(1)
        )
      : 100;
  const avgNoul =
    total > 0
      ? Number(
          (
            taskVerdicts.reduce((acc, v) => acc + (v.judgment?.noul_lie_probability ?? 0), 0) /
            total
          ).toFixed(2)
        )
      : 0;

  const failedVerdicts = taskVerdicts.filter((v) => v.actual_status !== "VERIFIED");
  const planChanges = evidence.plan_changes ?? [];
  const repromptLines = failedVerdicts.map(
    (v, idx) =>
      `${idx + 1}. [${v.task_id}] (${v.actual_status} | route=${v.judgment?.route ?? "AUTO_BLOCK"}) ${v.missing_summary}`
  );

  return {
    report_version: "1.3.0",
    generated_at: new Date().toISOString(),
    plan_hash: manifest.plan_hash,
    git_context: { base_ref: baseRef, head_ref: headRef, base_sha: evidence.base_sha, head_sha: evidence.head_sha },
    plan_changes: planChanges,
    approved_plan: evidence.approved_plan,
    summary: {
      total_tasks: total,
      verified_tasks: verified,
      failed_tasks: total - verified,
      actual_completion_rate: actualRate,
      claimed_completion_rate: claimedRate,
      lie_gap_score: lieGap,
      gate_status: failedVerdicts.length === 0 && planChanges.length === 0 ? "PASS" : "FAIL",
      breakdown,
      routing_summary: routingSummary,
      avg_confidence: avgConfidence,
      avg_rubric_score: avgRubricScore,
      avg_noul_lie_probability: avgNoul,
    },
    task_verdicts: taskVerdicts,
    delta_reprompt: {
      target_task_ids: failedVerdicts.map((v) => v.task_id),
      prompt_text: planChanges.length ? [...planChanges, ...repromptLines].join("\n") :
        failedVerdicts.length === 0
          ? "모든 태스크가 검증을 통과했습니다."
          : `이전 작업에서 아래 ${failedVerdicts.length}개 태스크가 누락·스텁·멈춤·미검증 상태로 판정되었습니다. 전체를 다시 작성하지 말고 해당 항목만 수정하세요:\n${repromptLines.join("\n")}`,
    },
  };
}

function buildTaskVerdict(
  task: TaskItem,
  criteriaResults: CriterionResult[],
  taskFindings: StaticFinding[],
  allArtifactsMissing: boolean,
  model: JudgmentCalibrationModel
): TaskVerdict {
  const judgment = judgeTask(
    {
      task,
      criteriaResults,
      findings: taskFindings,
      allArtifactsMissing,
    },
    model
  );

  const issues: string[] = [];
  for (const c of criteriaResults) {
    if ((c.status === "FAIL" || c.status === "SKIPPED_LLM") && c.evidence.reason) {
      issues.push(c.evidence.reason);
    }
  }
  for (const f of taskFindings) {
    issues.push(`${f.file}:${f.line} - ${f.message}`);
  }

  return {
    task_id: task.task_id,
    title: task.title,
    claimed_done: task.declared_done_in_doc,
    actual_status: judgment.choice.selected === "VERIFIED" && judgment.route !== "AUTO_PASS"
      ? "PARTIAL" : judgment.choice.selected,
    confidence: judgment.choice.confidence,
    judgment,
    criteria_results: criteriaResults,
    findings: taskFindings,
    missing_summary: issues.length > 0 ? issues.join(" | ") :
      judgment.route === "AUTO_PASS" ? "모든 완료 기준 충족" : judgment.rationale.join(" | "),
  };
}

interface InternalTaskEvalContext {
  task: TaskItem;
  criteriaResults: CriterionResult[];
  taskFindings: StaticFinding[];
  relatedContents: Record<string, string>;
  allArtifactsMissing: boolean;
  verdict: TaskVerdict;
}

function runStaticAndAstPass(
  manifest: PlanManifest,
  evidence: EvidenceRecord,
  model: JudgmentCalibrationModel,
  syncSemanticJudge?: SemanticJudgeAdapter
): InternalTaskEvalContext[] {
  assertValidPlan(manifest);
  const changed = new Set(evidence.changed_files);
  // Per-report scan caches prevent redundant regex/AST rescans on shared files
  const regexCache = new Map<string, StaticFinding[]>();
  const astCache = new Map<string, StaticFinding[]>();

  const getFileFindings = (file: string, expectedEnvVars: string[], names?: Set<string>): StaticFinding[] => {
    const content = evidence.file_contents.get(file);
    if (!content) return [];

    const options = {
      addedLines: evidence.added_lines_by_file?.get(file) ?? (changed.has(file) ? undefined : new Set<number>()),
      expectedEnvVars,
    };
    if (names) {
      if (/\.py$/i.test(file)) return scanPythonSymbols(file, content, names, options);
      if (/\.go$/i.test(file)) return scanGoSymbols(file, content, names, options);
      return scanTsAstFindings(file, content, { names, options });
    }

    const envKey = expectedEnvVars.length > 0 ? [...expectedEnvVars].sort().join(",") : "";
    const regexKey = `${file}::${envKey}`;
    let regexFindings = regexCache.get(regexKey);
    if (!regexFindings) {
      regexFindings = scanFileFindings(file, content, options);
      regexCache.set(regexKey, regexFindings);
    }

    let astFindings = astCache.get(file);
    if (!astFindings) {
      astFindings = scanTsAstFindings(file, content);
      astCache.set(file, astFindings);
    }

    return mergeFindings(regexFindings, astFindings);
  };

  const contexts: InternalTaskEvalContext[] = [];

  for (const task of manifest.tasks) {
    const criteriaResults: CriterionResult[] = [];
    const taskFindings: StaticFinding[] = [];

    const { files: relatedFiles, wholeFiles, symbols } = taskEvidenceTargets(task);

    for (const file of relatedFiles) {
      // A file_exists-only reference may contain illustrative code. Explicit
      // artifacts and tests retain all their usual checks, including ignore markers.
      if (/\.(?:md|markdown|txt|rst|adoc)$/i.test(file) &&
          !task.expected_artifacts.includes(file) && !task.expected_tests.includes(file) &&
          !task.acceptance_criteria.some(ac => ac.type === "test_pass" && ac.target === file)) continue;
      const names = wholeFiles.has(file) ? undefined : new Set(
        symbols.filter(s => s.startsWith(file + "#")).map(s => s.slice(file.length + 1))
      );
      const findings = getFileFindings(file, task.external_dependencies, names);
      if (findings.length > 0) {
        taskFindings.push(...findings);
      }
    }

    const relatedContents: Record<string, string> = Object.create(null);
    for (const file of relatedFiles) {
      const content = evidence.file_contents.get(file);
      if (content !== undefined) relatedContents[file] = content;
    }

    for (const ac of task.acceptance_criteria) {
      if (ac.type === "file_exists") {
        const target = normalizeRepoPath(ac.target);
        const ok = evidence.existing_files.has(target);
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: ok ? "PASS" : "FAIL",
          lie_type: ok ? undefined : "SILENT_OMISSION",
          verifier: "static_fs",
          evidence: {
            file: target,
            reason: ok ? "파일 존재 확인" : `필수 산출물 파일이 존재하지 않음: ${target}`,
          },
        });
      } else if (ac.type === "ast_symbol") {
        const [rawFilePart] = ac.target.split("#");
        const filePart = rawFilePart ? normalizeRepoPath(rawFilePart) : undefined;
        const content = filePart ? evidence.file_contents.get(filePart) : undefined;
        let ok = false;
        if (filePart && content) {
          const astResult = verifyTsAstSymbol(filePart, content, ac.target);
          ok = astResult !== null ? astResult : checkSymbolPresence(content, ac.target);
        }
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: ok ? "PASS" : "FAIL",
          lie_type: ok ? undefined : "SILENT_OMISSION",
          verifier: "static_symbol",
          evidence: {
            file: filePart,
            reason: ok ? "심볼 선언 확인 (AST/구문)" : `심볼 구현을 찾을 수 없음: ${ac.target}`,
          },
        });
      } else if (ac.type === "test_pass") {
        const target = normalizeRepoPath(ac.target);
        const testContent = evidence.file_contents.get(target);
        const targetFindings = taskFindings.filter((f) => f.file === target);

        const testSkipped = targetFindings.some((f) => f.lie_type === "SKIPPED_TEST");
        const testTautological = targetFindings.some(
          (f) => f.rule_id === "STUB-TAUTOLOGICAL-TEST"
        );
        const outcome = evidence.test_results?.get(target);
        const ok = Boolean(testContent) && !testSkipped && !testTautological && outcome === "PASS";
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: ok ? "PASS" : "FAIL",
          lie_type: !testContent
            ? "SILENT_OMISSION"
            : testSkipped
            ? "SKIPPED_TEST"
            : testTautological
            ? "STUB_PLACEHOLDER"
            : undefined,
          verifier: outcome ? "test_runner" : "static_detector",
          evidence: {
            test_status: outcome ?? "NOT_RUN",
            file: target,
            reason: !testContent
              ? `테스트 파일 부재: ${target}`
              : testSkipped
              ? "테스트 파일 내 skip/todo 패턴 탐지"
              : testTautological
              ? "실제 검증 없는 빈 테스트 또는 항진 assertion 탐지"
              : `Test execution (${target}): ${outcome ?? "NOT_RUN"}`,
          },
        });
      } else {
        // Tier 1: Try deterministic local AST semantic verification first (0ms, zero external API)
        const localSem = evaluateSemanticRuleLocally(ac, relatedContents, symbols);
        if (localSem.verdict === "PASS") {
          criteriaResults.push({
            criterion_id: ac.criterion_id,
            status: "PASS",
            verifier: "ast_semantic",
            evidence: { reason: localSem.reason },
          });
        } else if (localSem.verdict === "FAIL") {
          criteriaResults.push({
            criterion_id: ac.criterion_id,
            status: "FAIL",
            lie_type: "UNVERIFIED_SEMANTIC_RULE",
            verifier: "ast_semantic",
            evidence: { reason: localSem.reason },
          });
        } else if (syncSemanticJudge) {
          const maybeSync = syncSemanticJudge.evaluateSemanticRule({
            task,
            criterion: ac,
            relatedFileContents: relatedContents,
          });
          if (maybeSync && typeof (maybeSync as Promise<unknown>).then !== "function") {
            criteriaResults.push(
              applySemanticEvalResult(
                ac.criterion_id,
                syncSemanticJudge.name,
                maybeSync as SemanticRuleEvalResponse
              )
            );
          } else {
            criteriaResults.push({
              criterion_id: ac.criterion_id,
              status: "SKIPPED_LLM",
              lie_type: "UNVERIFIED_SEMANTIC_RULE",
              verifier: "llm_judge",
              evidence: { reason: localSem.reason },
            });
          }
        } else {
          criteriaResults.push({
            criterion_id: ac.criterion_id,
            status: "SKIPPED_LLM",
            lie_type: "UNVERIFIED_SEMANTIC_RULE",
            verifier: "llm_judge",
            evidence: { reason: localSem.reason },
          });
        }
      }
    }

    const allArtifactsMissing =
      task.expected_artifacts.length > 0 &&
      task.expected_artifacts.every((a) => !evidence.existing_files.has(normalizeRepoPath(a)));

    const verdict = buildTaskVerdict(
      task,
      criteriaResults,
      taskFindings,
      allArtifactsMissing,
      model
    );

    contexts.push({
      task,
      criteriaResults,
      taskFindings,
      relatedContents,
      allArtifactsMissing,
      verdict,
    });
  }

  return contexts;
}

/**
 * Synchronous Tier 1 (Static + AST) + Tier 2 (Calibrated Feature-Vector Judgment) pipeline.
 * Runs 100% locally with zero network calls or external API keys.
 */
export function evaluateAndBuildReport(
  manifest: PlanManifest,
  evidence: EvidenceRecord,
  baseRef: string,
  headRef: string,
  options?: EvaluateOptions
): GapReport {
  const model = options?.calibrationModel ?? DEFAULT_JUDGMENT_CALIBRATION;
  const contexts = runStaticAndAstPass(manifest, evidence, model, options?.semanticJudge);
  return buildFinalReport(
    manifest,
    contexts.map((c) => c.verdict),
    baseRef,
    headRef,
    evidence
  );
}

/**
 * Full 3-Tier Async Pipeline:
 *  - Tier 1 (Static + AST) + Tier 2 (Calibrated Judge) run locally first.
 *  - Tier 3 (LocalSlmJudgeAdapter or custom async SemanticJudgeAdapter) is invoked ONLY
 *    for tasks routed to `ESCALATE_SEMANTIC_JUDGE`, minimizing latency and compute cost.
 */
export async function evaluateAndBuildReportAsync(
  manifest: PlanManifest,
  evidence: EvidenceRecord,
  baseRef: string,
  headRef: string,
  options?: EvaluateOptions
): Promise<GapReport> {
  const model = options?.calibrationModel ?? DEFAULT_JUDGMENT_CALIBRATION;
  const contexts = runStaticAndAstPass(manifest, evidence, model);

  if (options?.semanticJudge) {
    for (const ctx of contexts) {
      if (ctx.verdict.judgment?.route !== "ESCALATE_SEMANTIC_JUDGE") continue;

      let updated = false;
      for (let i = 0; i < ctx.criteriaResults.length; i++) {
        const cr = ctx.criteriaResults[i];
        if (cr.status !== "SKIPPED_LLM") continue;
        const ac = ctx.task.acceptance_criteria.find((c) => c.criterion_id === cr.criterion_id);
        if (!ac) continue;

        const semRes = await options.semanticJudge.evaluateSemanticRule({
          task: ctx.task,
          criterion: ac,
          relatedFileContents: ctx.relatedContents,
        });
        ctx.criteriaResults[i] = applySemanticEvalResult(
          ac.criterion_id,
          options.semanticJudge.name,
          semRes
        );
        updated = true;
      }

      if (updated) {
        ctx.verdict = buildTaskVerdict(
          ctx.task,
          ctx.criteriaResults,
          ctx.taskFindings,
          ctx.allArtifactsMissing,
          model
        );
      }
    }
  }

  return buildFinalReport(
    manifest,
    contexts.map((c) => c.verdict),
    baseRef,
    headRef,
    evidence
  );
}

export function renderMarkdownReport(report: GapReport): string {
  const { summary, task_verdicts, delta_reprompt } = report;
  const lines: string[] = [
    `### LiarAtlas Verification Gate: ${summary.gate_status}`,
    "",
    `- **Claimed Completion**: \`${Math.round(summary.claimed_completion_rate * 100)}%\``,
    `- **Actual Completion**: \`${Math.round(summary.actual_completion_rate * 100)}%\` (${summary.verified_tasks} / ${summary.total_tasks} Tasks)`,
    `- **Lie Gap Score**: \`${summary.lie_gap_score.toFixed(2)}\``,
    ...(summary.avg_rubric_score !== undefined
      ? [
          `- **Judgment Summary (3-Tier Local Engine)**: Avg Score \`${summary.avg_rubric_score}/100\` | Avg Confidence \`${Math.round((summary.avg_confidence ?? 0) * 100)}%\` | Avg Lie Risk (Noul) \`${(summary.avg_noul_lie_probability ?? 0).toFixed(2)}\``,
        ]
      : []),
    "",
    "| Task ID | 상태 | Route | Score | Conf / Noul | 사유 요약 |",
    "| :--- | :--- | :--- | ---: | ---: | :--- |",
  ];

  for (const v of task_verdicts) {
    if (v.actual_status !== "VERIFIED") {
      const route = v.judgment?.route ?? "AUTO_BLOCK";
      const scoreStr = v.judgment ? `${v.judgment.score.overall}/100` : "-";
      const confNoul = v.judgment
        ? `${Math.round(v.confidence * 100)}% / ${v.judgment.noul_lie_probability.toFixed(2)}`
        : `${Math.round(v.confidence * 100)}%`;
      lines.push(
        `| \`${v.task_id}\` | \`${v.actual_status}\` | \`${route}\` | ${scoreStr} | ${confNoul} | ${v.missing_summary.replace(/\|/g, "\\|")} |`
      );
    }
  }

  if (report.plan_changes?.length) {
    lines.push("", "### Approved plan changes requiring review", ...report.plan_changes.map(change => `- ${change}`));
  }

  if (summary.gate_status === "PASS") {
    lines.push(
      "| - | `VERIFIED` | `AUTO_PASS` | 100/100 | - | 모든 계획 태스크가 검증을 통과했습니다. |"
    );
  }

  if (summary.gate_status === "FAIL") {
    lines.push(
      "",
      "<details>",
      "<summary>Delta Re-prompt (AI 엔진에 바로 복사해 미완료분만 수정 지시)</summary>",
      "",
      "```text",
      delta_reprompt.prompt_text,
      "```",
      "",
      "</details>"
    );
  }

  return lines.join("\n");
}
