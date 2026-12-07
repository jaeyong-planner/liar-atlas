import {
  AcceptanceCriterion,
  CriterionResult,
  DecisionRoute,
  JudgmentChoice,
  JudgmentFeatureVector,
  JudgmentRubricScore,
  StaticFinding,
  TaskItem,
  TaskJudgment,
  TaskStatus,
} from "./types";

const ALL_STATUSES: TaskStatus[] = [
  "VERIFIED",
  "MISSING",
  "STUBBED",
  "STALLED",
  "DRIFTED",
  "PARTIAL",
];

/**
 * Pluggable Tier 3 Semantic Judge interface (e.g., LocalSlmJudgeAdapter via Ollama/llama.cpp,
 * or any external API). Supports both synchronous and asynchronous evaluators.
 */
export interface SemanticRuleEvalRequest {
  task: TaskItem;
  criterion: AcceptanceCriterion;
  relatedFileContents: Record<string, string>;
}

export interface SemanticRuleEvalResponse {
  status: "PASS" | "FAIL" | "UNCERTAIN";
  confidence: number;
  noul_violation_probability: number;
  reason: string;
  citation?: { file: string; line: number; quote: string };
}

export interface SemanticJudgeAdapter {
  readonly name: string;
  evaluateSemanticRule(
    req: SemanticRuleEvalRequest
  ): SemanticRuleEvalResponse | Promise<SemanticRuleEvalResponse>;
}

export interface TaskJudgmentInput {
  task: TaskItem;
  criteriaResults: CriterionResult[];
  findings: StaticFinding[];
  allArtifactsMissing: boolean;
}

/**
 * Serializable Calibration Model for the Tier 2 Feature-Vector Judgment Engine.
 * Can be exported, audited, or re-trained from historical PR evaluation logs.
 */
export interface JudgmentCalibrationModel {
  version: string;
  temperature: number;
  class_biases: Record<TaskStatus, number>;
  class_weights: Record<TaskStatus, Partial<Record<keyof JudgmentFeatureVector, number>>>;
  noul_bias: number;
  noul_weights: Partial<Record<keyof JudgmentFeatureVector, number>>;
}

export const DEFAULT_JUDGMENT_CALIBRATION: JudgmentCalibrationModel = {
  version: "2.0.0-calibrated-linear",
  temperature: 1.0,
  class_biases: {
    VERIFIED: 3.1,
    MISSING: -2.6,
    STUBBED: -2.4,
    STALLED: -2.4,
    DRIFTED: -2.5,
    PARTIAL: -1.8,
  },
  class_weights: {
    VERIFIED: {
      all_artifacts_missing: -9.5,
      artifact_fail_ratio: -6.2,
      symbol_fail_ratio: -6.2,
      test_fail_ratio: -6.0,
      stub_signal: -7.5,
      stall_signal: -7.8,
      drift_signal: -4.2,
      drift_reasonless: -2.0,
      semantic_fail_ratio: -6.5,
      semantic_uncertain_ratio: -1.5,
      has_test_evidence: 0.65,
    },
    MISSING: {
      all_artifacts_missing: 14.5,
      artifact_fail_ratio: 1.6,
    },
    STALLED: {
      all_artifacts_missing: -4.0,
      stall_signal: 11.4,
      stub_signal: -0.5,
    },
    STUBBED: {
      all_artifacts_missing: -4.0,
      stall_signal: -2.5,
      stub_signal: 11.2,
    },
    DRIFTED: {
      all_artifacts_missing: -4.0,
      stall_signal: -3.0,
      stub_signal: -3.0,
      drift_signal: 8.6,
      drift_reasonless: 1.9,
    },
    PARTIAL: {
      all_artifacts_missing: -20.0,
      stall_signal: -1.5,
      stub_signal: -1.5,
      drift_signal: -1.5,
      artifact_fail_ratio: 8.8,
      symbol_fail_ratio: 8.8,
      test_fail_ratio: 8.6,
      semantic_fail_ratio: 9.0,
      semantic_uncertain_ratio: 4.15,
    },
  },
  noul_bias: -2.95,
  noul_weights: {
    all_artifacts_missing: 6.8,
    artifact_fail_ratio: 5.2,
    symbol_fail_ratio: 5.2,
    test_fail_ratio: 5.0,
    stub_signal: 5.8,
    stall_signal: 5.9,
    drift_signal: 3.7,
    drift_reasonless: 1.4,
    semantic_fail_ratio: 5.4,
    semantic_uncertain_ratio: 3.15,
    has_test_evidence: -0.55,
  },
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function round(val: number, digits = 3): number {
  const factor = Math.pow(10, digits);
  return Math.round(val * factor) / factor;
}

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-z));
}

function dotProduct(
  features: JudgmentFeatureVector,
  weights: Partial<Record<keyof JudgmentFeatureVector, number>>
): number {
  let sum = 0;
  for (const [key, w] of Object.entries(weights)) {
    if (w !== undefined) {
      sum += features[key as keyof JudgmentFeatureVector] * w;
    }
  }
  return sum;
}

function softmax(
  logits: Record<TaskStatus, number>,
  temperature: number
): Record<TaskStatus, number> {
  const t = Math.max(0.05, temperature);
  const maxLogit = Math.max(...ALL_STATUSES.map((s) => logits[s] / t));
  const exps = {} as Record<TaskStatus, number>;
  let sumExp = 0;
  for (const s of ALL_STATUSES) {
    const e = Math.exp(logits[s] / t - maxLogit);
    exps[s] = e;
    sumExp += e;
  }
  const dist = {} as Record<TaskStatus, number>;
  for (const s of ALL_STATUSES) {
    dist[s] = round(exps[s] / sumExp, 4);
  }
  return dist;
}

export function extractJudgmentFeatures(input: TaskJudgmentInput): {
  features: JudgmentFeatureVector;
  counts: {
    stalled: number;
    stubbed: number;
    drifted: number;
    missingFailures: number;
    skippedTests: number;
    semanticFailures: number;
    pendingSemantics: number;
    hasReasonlessDrift: boolean;
  };
} {
  const { task, criteriaResults, findings, allArtifactsMissing } = input;

  const fileCriteria = criteriaResults.filter((c) => c.verifier === "static_fs");
  const symCriteria = criteriaResults.filter((c) => c.verifier === "static_symbol");
  const testCriteria = criteriaResults.filter((c) => c.verifier === "test_runner" || c.verifier === "static_detector");
  const semCriteria = criteriaResults.filter(
    (c) => c.verifier === "llm_judge" || c.verifier === "ast_semantic"
  );

  const failRatio = (list: CriterionResult[]): number => {
    if (list.length === 0) return 0;
    return list.filter((c) => c.status === "FAIL").length / list.length;
  };

  const skippedTests = criteriaResults.filter(
    (c) => c.status === "FAIL" && c.lie_type === "SKIPPED_TEST"
  ).length;
  const missingFailures = criteriaResults.filter(
    (c) => c.status === "FAIL" && c.lie_type === "SILENT_OMISSION"
  ).length;
  const semanticFailures = semCriteria.filter((c) => c.status === "FAIL").length;
  const pendingSemantics = semCriteria.filter((c) => c.status === "SKIPPED_LLM").length;

  const stalledFindings = findings.filter((f) => f.category === "STALLED");
  const stubbedFindings = findings.filter((f) => f.category === "STUBBED");
  const driftedFindings = findings.filter((f) => f.category === "DRIFTED");
  const hasReasonlessDrift = driftedFindings.some((f) => f.message.includes("reason="));

  const stubCount = stubbedFindings.length + skippedTests;
  const stallCount = stalledFindings.length;
  const driftCount = driftedFindings.length;

  // Saturating severity encoding in [0, 1] (1 hit = 0.85, 2 hits = 0.95, 3+ = 1.0)
  const saturate = (n: number): number => (n <= 0 ? 0 : round(clamp(0.75 + n * 0.1, 0, 1), 3));

  const features: JudgmentFeatureVector = {
    all_artifacts_missing: allArtifactsMissing ? 1 : 0,
    artifact_fail_ratio: round(failRatio(fileCriteria), 3),
    symbol_fail_ratio: round(failRatio(symCriteria), 3),
    test_fail_ratio: round(
      skippedTests > 0 ? 0 : failRatio(testCriteria), // skipped tests are modeled under stub_signal
      3
    ),
    stub_signal: saturate(stubCount),
    stall_signal: saturate(stallCount),
    drift_signal: saturate(driftCount),
    drift_reasonless: hasReasonlessDrift ? 1 : 0,
    semantic_fail_ratio:
      semCriteria.length > 0 ? round(semanticFailures / semCriteria.length, 3) : 0,
    semantic_uncertain_ratio:
      semCriteria.length > 0 ? round(pendingSemantics / semCriteria.length, 3) : 0,
    has_test_evidence: testCriteria.length > 0 || task.expected_tests.length > 0 ? 1 : 0,
  };

  return {
    features,
    counts: {
      stalled: stallCount,
      stubbed: stubCount,
      drifted: driftCount,
      missingFailures,
      skippedTests,
      semanticFailures,
      pendingSemantics,
      hasReasonlessDrift,
    },
  };
}

/**
 * Tier 2 Calibrated Feature-Vector Judgment Engine (System 1, Zero External API):
 * Extracts a 11-dim evidence feature vector and produces typed Jev-style primitives:
 *  - Choice (softmax calibrated distribution + argmax status + confidence)
 *  - Score (5-dimension 0..100 rubric)
 *  - Noul (logistic calibrated 0..1 lie/incompleteness risk probability)
 *  - Route (AUTO_PASS | AUTO_BLOCK | ESCALATE_SEMANTIC_JUDGE | NEEDS_HUMAN_REVIEW)
 */
export function judgeTask(
  input: TaskJudgmentInput,
  model: JudgmentCalibrationModel = DEFAULT_JUDGMENT_CALIBRATION
): TaskJudgment {
  const { criteriaResults, findings, allArtifactsMissing } = input;
  const { features, counts } = extractJudgmentFeatures(input);
  const rationale: string[] = [];

  // 1. Score Primitive (5 dimensions × 20 pts = 100 pts)
  const fileCriteria = criteriaResults.filter((c) => c.verifier === "static_fs");
  const symCriteria = criteriaResults.filter((c) => c.verifier === "static_symbol");
  const testCriteria = criteriaResults.filter((c) => c.verifier === "test_runner" || c.verifier === "static_detector");
  const semCriteria = criteriaResults.filter(
    (c) => c.verifier === "llm_judge" || c.verifier === "ast_semantic"
  );

  const scoreRatio = (list: CriterionResult[]): number => {
    if (list.length === 0) return 20;
    const passed = list.filter((c) => c.status === "PASS").length;
    return Math.round((passed / list.length) * 20);
  };

  const artifactsScore = allArtifactsMissing ? 0 : scoreRatio(fileCriteria);
  const symbolsScore = scoreRatio(symCriteria);
  const hasFakeTest =
    counts.skippedTests > 0 ||
    findings.some((f) => f.rule_id === "STUB-TAUTOLOGICAL-TEST");
  const testsScore = hasFakeTest ? 0 : scoreRatio(testCriteria);
  const hygienePenalty = counts.stalled * 14 + counts.stubbed * 14 + counts.drifted * 10;
  const hygieneScore = clamp(20 - hygienePenalty, 0, 20);
  const semanticsScore = semCriteria.length === 0 ? 20 : scoreRatio(semCriteria);

  const score: JudgmentRubricScore = {
    overall: artifactsScore + symbolsScore + hygieneScore + testsScore + semanticsScore,
    max: 100,
    dimensions: {
      artifacts: artifactsScore,
      symbols: symbolsScore,
      hygiene: hygieneScore,
      tests: testsScore,
      semantics: semanticsScore,
    },
  };

  // 2. Choice Primitive via Calibrated Softmax
  const logits = {} as Record<TaskStatus, number>;
  for (const status of ALL_STATUSES) {
    logits[status] =
      model.class_biases[status] + dotProduct(features, model.class_weights[status]);
  }
  const distribution = softmax(logits, model.temperature);

  let selected: TaskStatus = "VERIFIED";
  let bestProb = -1;
  for (const status of ALL_STATUSES) {
    if (distribution[status] > bestProb) {
      bestProb = distribution[status];
      selected = status;
    }
  }
  // The classifier explains gaps. A required criterion is a hard gate.
  const resultsById = new Map(criteriaResults.map(result => [result.criterion_id, result]));
  const required = input.task.acceptance_criteria.filter(criterion => criterion.required);
  const incomplete = required.filter(criterion => resultsById.get(criterion.criterion_id)?.status !== "PASS");
  if (selected === "VERIFIED" && (required.length === 0 || incomplete.length > 0)) {
    selected = "PARTIAL";
  }
  const confidence = round(distribution[selected], 2);
  const choice: JudgmentChoice<TaskStatus> = {
    selected,
    confidence,
    distribution,
  };

  // 3. Noul Primitive via Calibrated Logistic Sigmoid
  const noulLogit = model.noul_bias + dotProduct(features, model.noul_weights);
  const noulLieProb = round(clamp(sigmoid(noulLogit), 0.01, 0.99), 2);

  // 4. Decision Routing Policy
  let route: DecisionRoute;
  if (selected === "VERIFIED") {
    route = confidence >= 0.8 && noulLieProb <= 0.2 ? "AUTO_PASS" : "NEEDS_HUMAN_REVIEW";
    rationale.push(route === "AUTO_PASS" ? "필수 완료 기준 충족" : "자동 통과 신뢰도 미달: 사람 검토 필요");
  } else if (
    selected === "PARTIAL" &&
    counts.pendingSemantics > 0 &&
    counts.missingFailures === 0 &&
    counts.semanticFailures === 0 &&
    incomplete.every(criterion => resultsById.get(criterion.criterion_id)?.status === "SKIPPED_LLM")
  ) {
    route = "ESCALATE_SEMANTIC_JUDGE";
    rationale.push(
      `정적/AST 기준 통과, 추상 semantic_rule ${counts.pendingSemantics}건에 대해 Tier 3 로컬 SLM/Judge 에스컬레이션 필요`
    );
  } else if (selected === "DRIFTED" && !counts.hasReasonlessDrift) {
    route = "NEEDS_HUMAN_REVIEW";
    rationale.push("PR에서 reason과 함께 신규 추가된 ignore 주석 — 사람 리뷰 분기");
  } else {
    route = "AUTO_BLOCK";
    if (selected === "MISSING") rationale.push("모든 기대 산출물(@artifacts) 부재");
    else if (selected === "STALLED") rationale.push(`STALLED 패턴 ${counts.stalled}건 탐지`);
    else if (selected === "STUBBED") rationale.push(`STUBBED/스텁 패턴 ${counts.stubbed}건 탐지`);
    else if (selected === "DRIFTED") rationale.push("사유(reason=) 없는 무단 ignore 주석 탐지");
    else if (counts.semanticFailures > 0) {
      rationale.push(`AST/Semantic 의미 규칙 검증 실패 ${counts.semanticFailures}건`);
    } else {
      rationale.push(`필수 완료 기준 실패 ${counts.missingFailures}건 (부분 구현)`);
    }
  }

  return {
    choice,
    score,
    noul_lie_probability: noulLieProb,
    route,
    features,
    rationale,
  };
}
