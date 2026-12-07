export type CriterionType = "file_exists" | "ast_symbol" | "test_pass" | "semantic_rule";

export type TaskStatus = "VERIFIED" | "MISSING" | "STUBBED" | "STALLED" | "DRIFTED" | "PARTIAL";

export type LieType =
  | "SILENT_OMISSION"
  | "STUB_PLACEHOLDER"
  | "EMPTY_FUNCTION"
  | "NOT_IMPLEMENTED"
  | "SKIPPED_TEST"
  | "UNRESOLVED_TODO"
  | "HARDCODED_MOCK"
  | "MISSING_EXTERNAL_VAR"
  | "SWALLOWED_ERROR"
  | "COMMENTED_OUT_LOGIC"
  | "UNAUTHORIZED_IGNORE";

export interface GoalItem {
  goal_id: string;
  title: string;
  success_metric?: string;
  priority?: string;
}

export interface RoadmapPhase {
  phase_id: string;
  name: string;
  task_ids: string[];
}

export interface WorkflowStage {
  stage_id: string;
  order: number;
  name: string;
}

export interface AcceptanceCriterion {
  criterion_id: string;
  type: CriterionType;
  target: string;
  description: string;
  required: boolean;
}

export interface TaskItem {
  task_id: string;
  goal_id?: string;
  phase_id?: string;
  workflow_stage_id?: string;
  title: string;
  declared_done_in_doc: boolean;
  external_dependencies: string[];
  expected_artifacts: string[];
  expected_symbols: string[];
  expected_tests: string[];
  acceptance_criteria: AcceptanceCriterion[];
}

export interface PlanManifest {
  manifest_version: string;
  generated_at: string;
  source_file: string;
  plan_hash: string;
  goals: GoalItem[];
  roadmap: RoadmapPhase[];
  workflow_stages: WorkflowStage[];
  tasks: TaskItem[];
}

export interface StaticFinding {
  rule_id: string;
  category: "STUBBED" | "STALLED" | "DRIFTED";
  lie_type: LieType;
  file: string;
  line: number;
  snippet: string;
  message: string;
}

export interface EvidenceRecord {
  changed_files: string[];
  existing_files: Set<string>;
  file_contents: Map<string, string>;
  diff_by_file: Map<string, string>;
  findings: StaticFinding[];
}

export interface CriterionResult {
  criterion_id: string;
  status: "PASS" | "FAIL" | "SKIPPED_LLM";
  lie_type?: LieType;
  verifier: "static_fs" | "static_detector" | "static_symbol" | "llm_judge";
  evidence: {
    file?: string;
    line?: number;
    snippet?: string;
    reason?: string;
  };
}

export interface TaskVerdict {
  task_id: string;
  title: string;
  claimed_done: boolean;
  actual_status: TaskStatus;
  confidence: number;
  criteria_results: CriterionResult[];
  findings: StaticFinding[];
  missing_summary: string;
}

export interface GapReport {
  report_version: string;
  generated_at: string;
  plan_hash: string;
  git_context: {
    base_ref: string;
    head_ref: string;
  };
  summary: {
    total_tasks: number;
    verified_tasks: number;
    failed_tasks: number;
    actual_completion_rate: number;
    claimed_completion_rate: number;
    lie_gap_score: number;
    gate_status: "PASS" | "FAIL";
    breakdown: Record<TaskStatus, number>;
  };
  task_verdicts: TaskVerdict[];
  delta_reprompt: {
    target_task_ids: string[];
    prompt_text: string;
  };
}
