import * as fs from "fs";
import * as crypto from "crypto";
import {
  AcceptanceCriterion,
  CriterionType,
  GoalItem,
  PlanManifest,
  RoadmapPhase,
  TaskItem,
  WorkflowStage,
} from "./types";

export function normalizeRepoPath(rawPath: string): string {
  return rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

function normalizeSymbolSpec(rawSpec: string): string {
  const trimmed = rawSpec.trim();
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx === -1) return trimmed;
  const filePart = normalizeRepoPath(trimmed.slice(0, hashIdx));
  const symPart = trimmed.slice(hashIdx + 1).trim();
  return `${filePart}#${symPart}`;
}

function symbolTarget(spec: string): { file: string; name: string } | undefined {
  const hash = spec.indexOf("#");
  if (hash < 1) return undefined;
  const file = normalizeRepoPath(spec.slice(0, hash));
  const name = spec.slice(hash + 1).split("(", 1)[0].trim();
  return file && name && !name.includes("#") ? { file, name } : undefined;
}

/** Collection and static checks must cover the same files, including explicit criteria. */
export function taskEvidenceTargets(task: TaskItem) {
  const wholeFiles = new Set([...task.expected_artifacts, ...task.expected_tests].map(normalizeRepoPath));
  const files = new Set(wholeFiles);
  const symbols = new Set<string>();
  for (const ac of task.acceptance_criteria) {
    if (ac.type === "file_exists" || ac.type === "test_pass") {
      wholeFiles.add(normalizeRepoPath(ac.target));
      files.add(normalizeRepoPath(ac.target));
    } else if (ac.type === "ast_symbol") {
      const target = symbolTarget(ac.target);
      if (target) {
        files.add(target.file);
        symbols.add(`${target.file}#${target.name}`);
      }
    }
  }
  return { files, wholeFiles, symbols: [...symbols] };
}

export function parsePlanMarkdown(filePath: string): PlanManifest {
  const raw = fs.readFileSync(filePath, "utf-8");
  return parsePlanText(filePath, raw);
}

export function parsePlanText(filePath: string, raw: string): PlanManifest {
  const lines = raw.split(/\r?\n/);
  const planHash = "sha256:" + crypto.createHash("sha256").update(raw).digest("hex").slice(0, 16);

  const diagnostics: string[] = [];
  const goals: GoalItem[] = [];
  const roadmap: RoadmapPhase[] = [];
  const workflow_stages: WorkflowStage[] = [];
  const tasks: TaskItem[] = [];

  let currentTask: TaskItem | null = null;
  let currentListKey: "artifacts" | "symbols" | "tests" | "ac" | null = null;

  const goalRe = /^###\s+\[(G-\d+)\]\s+(.+)$/;
  const phaseRe = /^###\s+\[(P-\d+)\]\s+(.+)$/;
  const stageRe = /^###\s+\[(W-\d+)\]\s+(.+)$/;
  const taskRe = /^###\s+-\s+\[([ xX])\]\s+\[(T-\d+)\]\s+(.+)$/;
  const inlineTagRe = /^-\s+\*\*@(goal|phase|stage|env|artifacts|symbols|tests)\*\*:\s*(.*)$/;
  const acHeaderRe = /^-\s+\*\*Acceptance Criteria.*\*\*:/i;
  // Support both `- [AC-001-1] **type**: ...` and `- `[AC-001-1]` **type**: ...` (TASK.example.md style)
  const acItemRe =
    /^\s*-\s+`?\[(AC-\d+-\d+)\]`?\s+\*\*(file_exists|ast_symbol|test_pass|semantic_rule)\*\*:\s*(.+)$/;
  const subListRe = /^\s+-\s+`?([^`\n]+)`?/;

  const flushTask = () => {
    if (!currentTask) return;
    // Ensure every @artifacts and @symbols entry has a deterministic criterion if not explicitly listed
    for (const artifact of currentTask.expected_artifacts) {
      const exists = currentTask.acceptance_criteria.some(
        (c) => c.type === "file_exists" && c.target === artifact
      );
      if (!exists) {
        currentTask.acceptance_criteria.push({
          criterion_id: `${currentTask.task_id}-FS-${currentTask.acceptance_criteria.length + 1}`,
          type: "file_exists",
          target: artifact,
          description: `Artifact file must exist: ${artifact}`,
          required: true,
        });
      }
    }
    for (const sym of currentTask.expected_symbols) {
      const exists = currentTask.acceptance_criteria.some(
        (c) => c.type === "ast_symbol" && c.target === sym
      );
      if (!exists) {
        currentTask.acceptance_criteria.push({
          criterion_id: `${currentTask.task_id}-SYM-${currentTask.acceptance_criteria.length + 1}`,
          type: "ast_symbol",
          target: sym,
          description: `Symbol must be implemented: ${sym}`,
          required: true,
        });
      }
    }
    for (const target of currentTask.expected_tests) {
      if (!currentTask.acceptance_criteria.some(c => c.type === "test_pass" && c.target === target)) {
        currentTask.acceptance_criteria.push({
          criterion_id: `${currentTask.task_id}-TEST-${currentTask.acceptance_criteria.length + 1}`,
          type: "test_pass", target, description: `Test must pass: ${target}`, required: true,
        });
      }
    }
    tasks.push(currentTask);
    currentTask = null;
    currentListKey = null;
  };

  for (const line of lines) {
    const gMatch = line.match(goalRe);
    if (gMatch) {
      flushTask();
      goals.push({ goal_id: gMatch[1], title: gMatch[2].trim() });
      continue;
    }

    const pMatch = line.match(phaseRe);
    if (pMatch) {
      flushTask();
      roadmap.push({ phase_id: pMatch[1], name: pMatch[2].trim(), task_ids: [] });
      continue;
    }

    const wMatch = line.match(stageRe);
    if (wMatch) {
      flushTask();
      workflow_stages.push({
        stage_id: wMatch[1],
        order: workflow_stages.length + 1,
        name: wMatch[2].trim(),
      });
      continue;
    }

    const tMatch = line.match(taskRe);
    if (tMatch) {
      flushTask();
      currentTask = {
        task_id: tMatch[2],
        title: tMatch[3].trim(),
        declared_done_in_doc: tMatch[1].toLowerCase() === "x",
        external_dependencies: [],
        expected_artifacts: [],
        expected_symbols: [],
        expected_tests: [],
        acceptance_criteria: [],
      };
      continue;
    }

    if (!currentTask) continue;

    const tagMatch = line.match(inlineTagRe);
    if (tagMatch) {
      const key = tagMatch[1];
      const val = tagMatch[2].replace(/`/g, "").trim();
      currentListKey = null;

      if (key === "goal" && val) currentTask.goal_id = val;
      else if (key === "phase" && val) currentTask.phase_id = val;
      else if (key === "stage" && val) currentTask.workflow_stage_id = val;
      else if (key === "env" && val) {
        currentTask.external_dependencies.push(
          ...val.split(",").map((s) => s.trim()).filter(Boolean)
        );
      } else if (key === "artifacts") {
        currentListKey = "artifacts";
        if (val) currentTask.expected_artifacts.push(normalizeRepoPath(val));
      } else if (key === "symbols") {
        currentListKey = "symbols";
        if (val) currentTask.expected_symbols.push(normalizeSymbolSpec(val));
      } else if (key === "tests") {
        currentListKey = "tests";
        if (val) currentTask.expected_tests.push(normalizeRepoPath(val));
      }
      continue;
    }

    if (acHeaderRe.test(line)) {
      currentListKey = "ac";
      continue;
    }

    if (currentListKey === "ac") {
      const acMatch = line.match(acItemRe);
      if (acMatch) {
        const type = acMatch[2] as CriterionType;
        const desc = acMatch[3].trim();
        const backtickTarget = desc.match(/`([^`]+)`/);
        let target = backtickTarget ? backtickTarget[1] : desc;
        if (type === "file_exists" || type === "test_pass") {
          target = normalizeRepoPath(target);
        } else if (type === "ast_symbol") {
          target = normalizeSymbolSpec(target);
        }
        const criterion: AcceptanceCriterion = {
          criterion_id: acMatch[1],
          type,
          target,
          description: desc,
          required: true,
        };
        currentTask.acceptance_criteria.push(criterion);
      } else if (/^\s*-\s+`?\[AC-/i.test(line)) {
        diagnostics.push(`[ERROR] ${currentTask.task_id}: malformed acceptance criterion: ${line.trim()}`);
      }
      continue;
    }

    if (
      currentListKey &&
      (currentListKey === "artifacts" ||
        currentListKey === "symbols" ||
        currentListKey === "tests")
    ) {
      const subMatch = line.match(subListRe);
      if (subMatch) {
        const cleaned = subMatch[1].replace(/\s*\(.*?\)\s*$/, "").trim();
        if (currentListKey === "artifacts") {
          currentTask.expected_artifacts.push(normalizeRepoPath(cleaned));
        }
        if (currentListKey === "symbols") {
          currentTask.expected_symbols.push(normalizeSymbolSpec(cleaned));
        }
        if (currentListKey === "tests") {
          currentTask.expected_tests.push(normalizeRepoPath(cleaned));
        }
      }
    }
  }

  flushTask();

  return {
    manifest_version: "1.0.0",
    generated_at: new Date().toISOString(),
    source_file: filePath,
    diagnostics,
    plan_hash: planHash,
    goals,
    roadmap,
    workflow_stages,
    tasks,
  };
}

export function lintPlanManifest(manifest: PlanManifest): string[] {
  const warnings = [...(manifest.diagnostics ?? [])];
  const vagueWords = ["적절히", "잘 동작", "알맞게", "정상적으로 처리", "properly", "as expected"];

  if (manifest.tasks.length === 0) {
    warnings.push("[ERROR] 파싱된 TASK가 없습니다. `### - [ ] [T-001] 제목` 형식을 확인하세요.");
  }

  const seenTasks = new Set<string>();
  for (const task of manifest.tasks) {
    if (seenTasks.has(task.task_id)) warnings.push(`[ERROR] Duplicate task: ${task.task_id}`);
    seenTasks.add(task.task_id);
    for (const [ref, ids] of [
      [task.goal_id, manifest.goals.map(g => g.goal_id)],
      [task.phase_id, manifest.roadmap.map(p => p.phase_id)],
      [task.workflow_stage_id, manifest.workflow_stages.map(s => s.stage_id)],
    ] as const) {
      if (ref && !ids.includes(ref)) warnings.push(`[ERROR] ${task.task_id}: unknown reference ${ref}`);
    }
    const ids = task.acceptance_criteria.map(c => c.criterion_id);
    if (new Set(ids).size !== ids.length) warnings.push(`[ERROR] Duplicate criterion in ${task.task_id}`);
    if (task.expected_artifacts.length === 0) {
      warnings.push(
        `[WARN] ${task.task_id}: @artifacts가 비어 있어 파일 존재 검증을 수행할 수 없습니다.`
      );
    }
    if (task.acceptance_criteria.length === 0) {
      warnings.push(`[ERROR] ${task.task_id}: Acceptance Criteria가 없습니다.`);
    }
    for (const ac of task.acceptance_criteria) {
      if (ac.type === "ast_symbol" && !symbolTarget(ac.target)) {
        warnings.push(`[ERROR] ${task.task_id} (${ac.criterion_id}): expected file#symbol, got "${ac.target}".`);
      }
      if (vagueWords.some((w) => ac.description.includes(w))) {
        warnings.push(
          `[WARN] ${task.task_id} (${ac.criterion_id}): 모호한 완료 조건('${ac.description}')을 구체적 입출력/에러로 수정하세요.`
        );
      }
    }
  }
  return warnings;
}

/** Changes to the approved scope require review. Additive criteria are allowed. */
export function comparePlanScope(approved: PlanManifest, current: PlanManifest): string[] {
  const changes: string[] = [];
  const byId = new Map(current.tasks.map(t => [t.task_id, t]));
  for (const previous of approved.tasks) {
    const next = byId.get(previous.task_id);
    if (!next) {
      changes.push(`Removed task: ${previous.task_id}`);
      continue;
    }
    if (previous.title !== next.title || previous.goal_id !== next.goal_id ||
        previous.phase_id !== next.phase_id || previous.workflow_stage_id !== next.workflow_stage_id ||
        previous.external_dependencies.some(dep => !next.external_dependencies.includes(dep))) {
      changes.push(`Changed task scope: ${previous.task_id}`);
    }
    for (const ac of previous.acceptance_criteria.filter(c => c.required)) {
      const retained = next.acceptance_criteria.some(c => c.required && c.type === ac.type &&
        c.target === ac.target && c.description === ac.description &&
        (!ac.criterion_id.startsWith("AC-") || c.criterion_id === ac.criterion_id));
      if (!retained) changes.push(`Removed or changed requirement: ${previous.task_id}/${ac.criterion_id}`);
    }
  }
  return changes;
}

export function assertValidPlan(manifest: PlanManifest): void {
  const errors = lintPlanManifest(manifest).filter(warning => warning.startsWith("[ERROR]"));
  if (errors.length) throw new Error(errors.join("\n"));
}
