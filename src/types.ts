export type CriterionType = "file_exists" | "ast_symbol" | "test_pass" | "semantic_rule";

export type TaskStatus = "VERIFIED" | "MISSING" | "STUBBED" | "STALLED" | "DRIFTED" | "PARTIAL";

export type DecisionRoute =
  | "AUTO_PASS"
  | "AUTO_BLOCK"
  | "ESCALATE_SEMANTIC_JUDGE"
  | "NEEDS_HUMAN_REVIEW";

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
  | "UNAUTHORIZED_IGNORE"
  | "UNVERIFIED_SEMANTIC_RULE";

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
  diagnostics?: string[];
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

export type TestOutcome = "PASS" | "FAIL" | "SKIPPED";
export interface EvidenceRecord {
  base_sha?: string;
  head_sha?: string;
  test_results?: Map<string, TestOutcome>;
  plan_changes?: string[];
  approved_plan?: { sha: string; hash: string };
  changed_files: string[];
  existing_files: Set<string>;
  file_contents: Map<string, string>;
  diff_by_file: Map<string, string>;
  added_lines_by_file?: Map<string, Set<number>>;
  findings: StaticFinding[];
}

export interface CriterionResult {
  criterion_id: string;
  status: "PASS" | "FAIL" | "SKIPPED_LLM";
  lie_type?: LieType;
  verifier: "static_fs" | "test_runner" | "static_detector" | "static_symbol" | "ast_semantic" | "llm_judge";
  evidence: {
    file?: string;
    line?: number;
    snippet?: string;
    test_status?: TestOutcome | "NOT_RUN";
    reason?: string;
  };
}

/**
 * Jev-inspired System 1 typed judgment primitives:
 * - Choice: selected discrete status with calibrated probability distribution & confidence
 * - Score: rubric-based quality score (0..100) across 5 dimensions
 * - Noul: continuous risk probability (0.0..1.0) of incomplete/fake completion
 * - Route: automated gating / escalation decision
 */
export interface JudgmentChoice<T extends string> {
  selected: T;
  confidence: number;
  distribution: Record<T, number>;
}

export interface JudgmentRubricScore {
  overall: number;
  max: number;
  dimensions: {
    artifacts: number;
    symbols: number;
    hygiene: number;
    tests: number;
    semantics: number;
  };
}

export interface JudgmentFeatureVector {
  all_artifacts_missing: number;
  artifact_fail_ratio: number;
  symbol_fail_ratio: number;
  test_fail_ratio: number;
  stub_signal: number;
  stall_signal: number;
  drift_signal: number;
  drift_reasonless: number;
  semantic_fail_ratio: number;
  semantic_uncertain_ratio: number;
  has_test_evidence: number;
}

export interface TaskJudgment {
  choice: JudgmentChoice<TaskStatus>;
  score: JudgmentRubricScore;
  noul_lie_probability: number;
  route: DecisionRoute;
  features: JudgmentFeatureVector;
  rationale: string[];
}

export interface TaskVerdict {
  task_id: string;
  title: string;
  claimed_done: boolean;
  actual_status: TaskStatus;
  confidence: number;
  judgment?: TaskJudgment;
  criteria_results: CriterionResult[];
  findings: StaticFinding[];
  missing_summary: string;
}

export interface GapReport {
  report_version: string;
  generated_at: string;
  plan_hash: string;
  plan_changes?: string[];
  approved_plan?: { sha: string; hash: string };
  git_context: {
    base_sha?: string;
    head_sha?: string;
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
    routing_summary?: Record<DecisionRoute, number>;
    avg_confidence?: number;
    avg_rubric_score?: number;
    avg_noul_lie_probability?: number;
  };
  task_verdicts: TaskVerdict[];
  delta_reprompt: {
    target_task_ids: string[];
    prompt_text: string;
  };
}
