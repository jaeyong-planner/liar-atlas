import { checkSymbolPresence, scanFileFindings } from "./detector";
import {
  CriterionResult,
  EvidenceRecord,
  GapReport,
  PlanManifest,
  StaticFinding,
  TaskStatus,
  TaskVerdict,
} from "./types";

export function evaluateAndBuildReport(
  manifest: PlanManifest,
  evidence: EvidenceRecord,
  baseRef: string,
  headRef: string
): GapReport {
  const taskVerdicts: TaskVerdict[] = [];
  const breakdown: Record<TaskStatus, number> = {
    VERIFIED: 0,
    MISSING: 0,
    STUBBED: 0,
    STALLED: 0,
    DRIFTED: 0,
    PARTIAL: 0,
  };

  for (const task of manifest.tasks) {
    const criteriaResults: CriterionResult[] = [];
    const taskFindings: StaticFinding[] = [];

    const relatedFiles = new Set<string>([
      ...task.expected_artifacts,
      ...task.expected_tests,
    ]);

    for (const file of relatedFiles) {
      const content = evidence.file_contents.get(file);
      if (content) {
        taskFindings.push(...scanFileFindings(file, content));
      }
    }

    for (const ac of task.acceptance_criteria) {
      if (ac.type === "file_exists") {
        const ok = evidence.existing_files.has(ac.target);
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: ok ? "PASS" : "FAIL",
          lie_type: ok ? undefined : "SILENT_OMISSION",
          verifier: "static_fs",
          evidence: {
            file: ac.target,
            reason: ok ? "파일 존재 확인" : `필수 산출물 파일이 존재하지 않음: ${ac.target}`,
          },
        });
      } else if (ac.type === "ast_symbol") {
        const [filePart] = ac.target.split("#");
        const content = filePart ? evidence.file_contents.get(filePart) : undefined;
        const ok = Boolean(content && checkSymbolPresence(content, ac.target));
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: ok ? "PASS" : "FAIL",
          lie_type: ok ? undefined : "SILENT_OMISSION",
          verifier: "static_symbol",
          evidence: {
            file: filePart,
            reason: ok ? "심볼 선언 확인" : `심볼 구현을 찾을 수 없음: ${ac.target}`,
          },
        });
      } else if (ac.type === "test_pass") {
        const testContent = evidence.file_contents.get(ac.target);
        const testSkipped = taskFindings.some(
          (f) => f.file === ac.target && f.lie_type === "SKIPPED_TEST"
        );
        const ok = Boolean(testContent) && !testSkipped;
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: ok ? "PASS" : "FAIL",
          lie_type: !testContent ? "SILENT_OMISSION" : testSkipped ? "SKIPPED_TEST" : undefined,
          verifier: "static_detector",
          evidence: {
            file: ac.target,
            reason: !testContent
              ? `테스트 파일 부재: ${ac.target}`
              : testSkipped
              ? "테스트 파일 내 skip/todo 패턴 탐지"
              : "테스트 파일 존재 및 skip 없음 확인",
          },
        });
      } else {
        // semantic_rule requires LLM Judge in full mode; marked explicitly in static-only prototype
        criteriaResults.push({
          criterion_id: ac.criterion_id,
          status: "SKIPPED_LLM",
          verifier: "llm_judge",
          evidence: {
            reason: "LLM Judge API 키 미설정 시 정적 모드에서는 보류됨",
          },
        });
      }
    }

    let actualStatus: TaskStatus = "VERIFIED";
    const hasMissing = criteriaResults.some((c) => c.status === "FAIL" && c.lie_type === "SILENT_OMISSION");
    const hasStalled = taskFindings.some((f) => f.category === "STALLED");
    const hasStubbed = taskFindings.some((f) => f.category === "STUBBED") ||
      criteriaResults.some((c) => c.status === "FAIL" && c.lie_type === "SKIPPED_TEST");
    const hasDrifted = taskFindings.some((f) => f.category === "DRIFTED");

    const allArtifactsMissing =
      task.expected_artifacts.length > 0 &&
      task.expected_artifacts.every((a) => !evidence.existing_files.has(a));

    if (allArtifactsMissing) actualStatus = "MISSING";
    else if (hasStalled) actualStatus = "STALLED";
    else if (hasStubbed) actualStatus = "STUBBED";
    else if (hasDrifted) actualStatus = "DRIFTED";
    else if (hasMissing) actualStatus = "PARTIAL";

    breakdown[actualStatus]++;

    const issues: string[] = [];
    for (const c of criteriaResults) {
      if (c.status === "FAIL" && c.evidence.reason) issues.push(c.evidence.reason);
    }
    for (const f of taskFindings) {
      issues.push(`${f.file}:${f.line} - ${f.message}`);
    }

    taskVerdicts.push({
      task_id: task.task_id,
      title: task.title,
      claimed_done: task.declared_done_in_doc,
      actual_status: actualStatus,
      confidence: 0.95,
      criteria_results: criteriaResults,
      findings: taskFindings,
      missing_summary: issues.length > 0 ? issues.join(" | ") : "모든 정적 완료 기준 충족",
    });
  }

  const total = manifest.tasks.length;
  const verified = breakdown.VERIFIED;
  const claimedDoneCount = manifest.tasks.filter((t) => t.declared_done_in_doc).length;
  const actualRate = total > 0 ? Number((verified / total).toFixed(2)) : 1;
  const claimedRate = total > 0 ? Number((claimedDoneCount / total).toFixed(2)) : 0;
  const lieGap = Number(Math.max(0, claimedRate - actualRate).toFixed(2));

  const failedVerdicts = taskVerdicts.filter((v) => v.actual_status !== "VERIFIED");
  const repromptLines = failedVerdicts.map(
    (v, idx) => `${idx + 1}. [${v.task_id}] (${v.actual_status}) ${v.missing_summary}`
  );

  return {
    report_version: "1.0.0",
    generated_at: new Date().toISOString(),
    plan_hash: manifest.plan_hash,
    git_context: { base_ref: baseRef, head_ref: headRef },
    summary: {
      total_tasks: total,
      verified_tasks: verified,
      failed_tasks: total - verified,
      actual_completion_rate: actualRate,
      claimed_completion_rate: claimedRate,
      lie_gap_score: lieGap,
      gate_status: failedVerdicts.length === 0 ? "PASS" : "FAIL",
      breakdown,
    },
    task_verdicts: taskVerdicts,
    delta_reprompt: {
      target_task_ids: failedVerdicts.map((v) => v.task_id),
      prompt_text:
        failedVerdicts.length === 0
          ? "모든 태스크가 검증을 통과했습니다."
          : `이전 작업에서 아래 ${failedVerdicts.length}개 태스크가 누락·스텁·멈춤 상태로 판정되었습니다. 전체를 다시 작성하지 말고 해당 항목만 수정하세요:\n${repromptLines.join("\n")}`,
    },
  };
}

export function renderMarkdownReport(report: GapReport): string {
  const { summary, task_verdicts, delta_reprompt } = report;
  const lines: string[] = [
    `### LiarAtlas Verification Gate: ${summary.gate_status}`,
    "",
    `- **Claimed Completion**: \`${Math.round(summary.claimed_completion_rate * 100)}%\``,
    `- **Actual Completion**: \`${Math.round(summary.actual_completion_rate * 100)}%\` (${summary.verified_tasks} / ${summary.total_tasks} Tasks)`,
    `- **Lie Gap Score**: \`${summary.lie_gap_score.toFixed(2)}\``,
    "",
    "| Task ID | 상태 | 사유 요약 |",
    "| :--- | :--- | :--- |",
  ];

  for (const v of task_verdicts) {
    if (v.actual_status !== "VERIFIED") {
      lines.push(`| \`${v.task_id}\` | \`${v.actual_status}\` | ${v.missing_summary.replace(/\|/g, "\\|")} |`);
    }
  }

  if (summary.failed_tasks === 0) {
    lines.push("| - | `VERIFIED` | 모든 계획 태스크가 검증을 통과했습니다. |");
  }

  if (delta_reprompt.target_task_ids.length > 0) {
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
