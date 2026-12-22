import type {
  AdaptiveAssessmentSession,
  AssessmentCompetencyResult,
  AssessmentCompletionConditionsSummary,
  AssessmentEvaluationConfidence,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  AssessmentItemFull,
  AssessmentRemediationRecommendation,
  AssessmentResponseRecord,
  CompetencyEvidence,
  EvidenceDimension,
  EvidenceScopeHint,
  PracticeExerciseFull,
  PracticeExerciseFormat,
  WorkspaceSnapshot,
} from '../../shared/types';
import { hasNonEmptySubmission } from './assessmentLifecycle';
import {
  evaluatePracticeSubmission,
  type PracticeSandboxRunnerFn,
} from './practiceEvaluator';
import type { PracticeGeminiClientLike } from '../ai/services/adaptivePracticeService';

const OBJECTIVE_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'multiple_choice',
  'multiple_select',
  'fill_in_blank',
  'concept_check',
  'numerical',
  'sequence',
  'terminal_command',
]);

function adaptAssessmentItemToPracticeExercise(
  item: AssessmentItemFull,
  session: AdaptiveAssessmentSession
): PracticeExerciseFull {
  const mode =
    session.assessmentType === 'transfer' || item.requiresTransferNovelty
      ? 'transfer'
      : session.assessmentType === 'retention'
        ? 'retention'
        : session.assessmentType === 'diagnostic'
          ? 'foundational'
          : 'application';

  return {
    id: item.id,
    mode,
    difficulty: item.difficulty,
    format: item.format,
    title: item.title,
    prompt: item.prompt,
    ...(item.scenarioContext ? { scenarioContext: item.scenarioContext } : {}),
    instructions: item.instructions,
    estimatedMinutes: item.estimatedMinutes,
    targetCompetencyId: item.competencyId,
    targetCompetencyCode: item.competencyCode,
    targetCompetencyTitle: item.competencyTitle,
    selectionRationale: item.selectionRationale,
    patternFingerprint: item.patternFingerprint,
    ...(item.noveltyNote ? { noveltyNote: item.noveltyNote } : {}),
    ...(item.options ? { options: item.options } : {}),
    ...(item.numericUnit ? { numericUnit: item.numericUnit } : {}),
    ...(item.starterCode !== undefined ? { starterCode: item.starterCode } : {}),
    ...(item.codeLanguage ? { codeLanguage: item.codeLanguage } : {}),
    hints: item.hints ?? [],
    ...(item.correctOptionIds ? { correctOptionIds: item.correctOptionIds } : {}),
    ...(typeof item.expectedNumericValue === 'number'
      ? { expectedNumericValue: item.expectedNumericValue }
      : {}),
    ...(typeof item.numericTolerance === 'number'
      ? { numericTolerance: item.numericTolerance }
      : {}),
    expectedAnswer: item.expectedAnswer,
    rubricCriteria: item.rubricCriteria,
    partialCreditGuidance: item.partialCreditGuidance,
    referenceSolution: item.referenceSolution,
    explanation: item.explanation,
    ...(item.sandboxTestCode ? { sandboxTestCode: item.sandboxTestCode } : {}),
    generatedByModel: item.generatedByModel,
    generatedAt: item.generatedAt,
  };
}

export interface AssessmentEvidenceSpec {
  shouldRecord: boolean;
  reason: string;
  competencyId: string;
  sourceType: CompetencyEvidence['sourceType'];
  verificationType: CompetencyEvidence['verificationType'];
  assisted: boolean;
  evidenceScope: EvidenceScopeHint;
  dimension: EvidenceDimension;
  score: number;
  passed: boolean;
  summary: string;
}

/**
 * Evaluates a single assessment item by reusing Phase 4.3's hybrid evaluator.
 * Explicitly distinguishes unanswered items and flags uncertain/ambiguous evaluations
 * for review instead of silently awarding 0 or full credit.
 */
export async function evaluateAssessmentItem(params: {
  session: AdaptiveAssessmentSession;
  item: AssessmentItemFull;
  response: AssessmentResponseRecord | undefined;
  client?: PracticeGeminiClientLike;
  sandboxRunner?: PracticeSandboxRunnerFn;
  nowIso?: string;
}): Promise<AssessmentItemEvaluation> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const { session, item, response } = params;
  const answered = Boolean(
    response && hasNonEmptySubmission(item.format, response.submission)
  );

  if (!answered || !response) {
    return {
      itemId: item.id,
      index: item.index,
      sectionId: item.sectionId,
      competencyId: item.competencyId,
      competencyCode: item.competencyCode,
      competencyTitle: item.competencyTitle,
      objectiveId: item.objectiveId,
      objectiveText: item.objectiveText,
      format: item.format,
      difficulty: item.difficulty,
      weight: item.weight,
      answered: false,
      outcome: 'unanswered',
      scorePercent: 0,
      weightedScore: 0,
      maxWeight: item.weight,
      passed: false,
      verificationMethod: 'unanswered',
      evaluationConfidence: 'high',
      requiresReview: false,
      feedbackSummary:
        'No response was submitted for this item. Unanswered questions receive 0 points and are tracked separately from incorrect attempts.',
      criterionResults: [],
      reasoningGaps: ['Question was left unanswered.'],
      detectedMisconceptions: [],
      explanation: item.explanation,
      referenceSolution: item.referenceSolution,
      evaluatedAt: nowIso,
    };
  }

  const exerciseProxy = adaptAssessmentItemToPracticeExercise(item, session);
  const evalResult = await evaluatePracticeSubmission({
    exercise: exerciseProxy,
    submission: response.submission,
    subject: session.subject,
    attemptId: `${session.id}-${item.id}`,
    client: params.client,
    sandboxRunner: params.sandboxRunner,
    nowIso,
  });

  const isDeterministicOrSandbox =
    evalResult.verificationMethod === 'deterministic' ||
    evalResult.verificationMethod === 'numeric_tolerance' ||
    evalResult.verificationMethod === 'sandbox_execution';

  const hasUncertaintyFlag =
    evalResult.outcome === 'ambiguous' ||
    (Boolean(evalResult.uncertaintyNote && evalResult.uncertaintyNote.trim().length > 0) &&
      evalResult.verificationMethod !== 'ai_advisory_unexecuted');

  const requiresReview =
    session.blueprint.scoringRules.uncertaintyTriggersReview && hasUncertaintyFlag;

  const evaluationConfidence: AssessmentEvaluationConfidence = requiresReview
    ? 'low'
    : isDeterministicOrSandbox
      ? 'high'
      : 'medium';

  const effectiveOutcome = requiresReview ? 'needs_review' : evalResult.outcome;
  const weightedScore = Number(
    ((evalResult.scorePercent / 100) * item.weight).toFixed(2)
  );

  return {
    itemId: item.id,
    index: item.index,
    sectionId: item.sectionId,
    competencyId: item.competencyId,
    competencyCode: item.competencyCode,
    competencyTitle: item.competencyTitle,
    objectiveId: item.objectiveId,
    objectiveText: item.objectiveText,
    format: item.format,
    difficulty: item.difficulty,
    weight: item.weight,
    answered: true,
    outcome: effectiveOutcome,
    scorePercent: evalResult.scorePercent,
    weightedScore,
    maxWeight: item.weight,
    passed: !requiresReview && evalResult.passed,
    verificationMethod: requiresReview
      ? 'needs_review'
      : evalResult.verificationMethod,
    evaluationConfidence,
    requiresReview,
    ...(requiresReview
      ? {
          reviewReason:
            evalResult.uncertaintyNote ||
            'Response was ambiguous or could not be evaluated with high confidence; requires review or follow-up verification.',
        }
      : {}),
    feedbackSummary: evalResult.feedbackSummary,
    criterionResults: evalResult.criterionResults,
    reasoningGaps: evalResult.reasoningGaps,
    detectedMisconceptions: evalResult.detectedMisconceptions,
    ...(evalResult.sandboxSummary
      ? { sandboxSummary: evalResult.sandboxSummary }
      : {}),
    explanation: evalResult.explanation,
    referenceSolution: evalResult.referenceSolution,
    evaluatedAt: nowIso,
  };
}

/**
 * Maps a competency's aggregated assessment performance into a Phase 4.0-compliant
 * CompetencyEvidence specification without bypassing any Phase 4.0 mastery safeguard.
 */
export function mapAssessmentCompetencyToEvidenceSpec(params: {
  session: AdaptiveAssessmentSession;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  itemEvals: AssessmentItemEvaluation[];
  responses: Record<string, AssessmentResponseRecord>;
  passThresholdPercent: number;
}): {
  competencySummary: Omit<
    AssessmentCompetencyResult,
    'evidenceRecorded' | 'evidenceId' | 'resultingProficiency' | 'resultingEvidenceMaturity' | 'resultingTransferStatus' | 'resultingConfidence'
  >;
  evidenceSpec: AssessmentEvidenceSpec;
} {
  const {
    session,
    competencyId,
    competencyCode,
    competencyTitle,
    itemEvals,
    responses,
    passThresholdPercent,
  } = params;

  const totalWeight = itemEvals.reduce((acc, e) => acc + e.maxWeight, 0);
  const earnedWeight = itemEvals.reduce((acc, e) => acc + e.weightedScore, 0);
  const scorePercent =
    totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : 0;

  const itemsTotal = itemEvals.length;
  const itemsAnswered = itemEvals.filter((e) => e.answered).length;
  const itemsPassed = itemEvals.filter((e) => e.passed).length;
  const itemsRequiringReview = itemEvals.filter((e) => e.requiresReview).length;

  const objectiveIdsTargeted = [...new Set(itemEvals.map((e) => e.objectiveId))];
  const objectiveIdsPassed = [
    ...new Set(itemEvals.filter((e) => e.passed).map((e) => e.objectiveId)),
  ];
  const objectiveCoveragePercent =
    objectiveIdsTargeted.length > 0
      ? Math.round((objectiveIdsPassed.length / objectiveIdsTargeted.length) * 100)
      : 0;

  const anyHintsUsed = itemEvals.some(
    (e) =>
      (session.hintsUsedByItem?.[e.itemId] ?? 0) > 0 ||
      (responses[e.itemId]?.hintsUsedCount ?? 0) > 0
  );
  const anySelfAssisted =
    session.selfReportedAssisted ||
    itemEvals.some((e) => responses[e.itemId]?.selfReportedAssisted);
  const anyReferenceViewed = itemEvals.some((e) =>
    Boolean(responses[e.itemId]?.referenceMaterialViewed)
  );
  const assisted = anyHintsUsed || anySelfAssisted || anyReferenceViewed;
  const independent = !assisted && itemsAnswered > 0;

  const isSecurityBlockedItem = (e: AssessmentItemEvaluation): boolean =>
    e.verificationMethod === 'sandbox_execution' &&
    (e.sandboxSummary?.status === 'security_blocked' ||
      e.sandboxSummary?.executed === false);

  const isSandboxExecutedItem = (e: AssessmentItemEvaluation): boolean =>
    e.verificationMethod === 'sandbox_execution' && !isSecurityBlockedItem(e);

  const answeredEvals = itemEvals.filter((e) => e.answered);
  const executableAnsweredEvals = answeredEvals.filter(
    (e) => !isSecurityBlockedItem(e)
  );
  const passedEvals = executableAnsweredEvals.filter((e) => e.passed);
  const passedSandboxEvals = passedEvals.filter(isSandboxExecutedItem);
  const passedSubstantiveEvals = passedEvals.filter(
    (e) =>
      !OBJECTIVE_ONLY_FORMATS.has(e.format) &&
      e.verificationMethod !== 'unanswered' &&
      e.verificationMethod !== 'needs_review'
  );

  const demonstratedUnderstanding =
    itemsAnswered > 0 &&
    executableAnsweredEvals.length > 0 &&
    itemsRequiringReview === 0 &&
    scorePercent >= passThresholdPercent;

  // On a passing competency slice, only items that were actually passed can elevate
  // provenance above objective_only or claim practical/sandbox verification.
  const objectiveOnly = demonstratedUnderstanding
    ? passedSubstantiveEvals.length === 0
    : executableAnsweredEvals.length > 0 &&
      executableAnsweredEvals.every((e) => OBJECTIVE_ONLY_FORMATS.has(e.format));

  const sandboxExecuted = demonstratedUnderstanding
    ? passedSandboxEvals.length > 0
    : executableAnsweredEvals.some(isSandboxExecutedItem);

  const practicalOrExecutionVerified =
    demonstratedUnderstanding && passedSandboxEvals.length > 0;

  const substantiveReasoning = demonstratedUnderstanding
    ? passedSubstantiveEvals.length > 0
    : executableAnsweredEvals.some(
        (e) =>
          !OBJECTIVE_ONLY_FORMATS.has(e.format) &&
          e.verificationMethod !== 'unanswered' &&
          e.verificationMethod !== 'needs_review'
      );

  const hasNovelTransferPass =
    independent &&
    itemsRequiringReview === 0 &&
    passedSubstantiveEvals.some((e) => {
      const item = session.items.find((it) => it.id === e.itemId);
      return Boolean(item?.requiresTransferNovelty);
    });
  const supportsTransfer =
    hasNovelTransferPass && !objectiveOnly && demonstratedUnderstanding;

  const additionalAssessmentRequired =
    itemsRequiringReview > 0 ||
    itemsAnswered < itemsTotal ||
    !demonstratedUnderstanding ||
    objectiveOnly ||
    assisted;

  const blueprintTarget = session.blueprint.competencies.find(
    (c) => c.competencyId === competencyId
  );

  // Determine whether evidence should be recorded & exact Phase 4.0 provenance fields
  let shouldRecord = true;
  let reason = '';
  let sourceType: CompetencyEvidence['sourceType'] =
    session.assessmentType === 'retention'
      ? 'retention_review'
      : sandboxExecuted && !objectiveOnly
        ? 'practical_lab'
        : 'assessment';

  let verificationType: CompetencyEvidence['verificationType'] =
    sandboxExecuted && !objectiveOnly
      ? 'sandbox_execution'
      : objectiveOnly
        ? 'deterministic'
        : 'ai_rubric';

  const evidenceScope: EvidenceScopeHint = objectiveOnly
    ? 'objective_only'
    : 'mixed_or_practical';

  let dimension: EvidenceDimension = 'conceptual_understanding';
  if (supportsTransfer) {
    dimension = 'transfer_unfamiliar';
  } else if (session.assessmentType === 'retention') {
    dimension = 'knowledge_retention';
  } else if (sandboxExecuted && !objectiveOnly) {
    dimension = 'practical_implementation';
  } else if (substantiveReasoning) {
    dimension = 'explanation_reasoning';
  } else {
    dimension = 'conceptual_understanding';
  }

  const hasUnexecutedCode = executableAnsweredEvals.some(
    (e) => e.verificationMethod === 'ai_advisory_unexecuted'
  );

  if (itemsAnswered === 0) {
    shouldRecord = false;
    reason =
      'All items for this competency were left unanswered; no competency evidence recorded.';
  } else if (executableAnsweredEvals.length === 0) {
    shouldRecord = false;
    reason =
      'All answered coding items were blocked by sandbox security policy before execution; no competency evidence recorded.';
  } else if (itemsRequiringReview === itemsAnswered) {
    shouldRecord = false;
    reason =
      'All answered items for this competency require review due to evaluation uncertainty; no unverified pass/fail evidence recorded.';
  } else if (itemsRequiringReview > 0 && scorePercent >= passThresholdPercent) {
    shouldRecord = false;
    reason =
      'One or more items require review due to low evaluation confidence; passing evidence withheld pending verification.';
  } else if (assisted) {
    const assistSources: string[] = [];
    if (anyHintsUsed) assistSources.push('hints');
    if (anyReferenceViewed) assistSources.push('reference materials');
    if (anySelfAssisted) assistSources.push('self-reported assistance');
    reason = `Recorded as assisted ${sourceType} evidence (${evidenceScope}; ${assistSources.join(', ')}); Phase 4.0 caps confidence <= 70 and blocks independent mastery promotion.`;
  } else if (objectiveOnly) {
    reason = `Recorded as objective-only ${sourceType} evidence (Phase 4.0 caps confidence <= 65 and blocks independent mastery promotion).`;
  } else if (sandboxExecuted) {
    reason = `Recorded as independent sandbox-verified ${sourceType} evidence (${dimension}). Mastery remains governed by Phase 4.0 repetition, transfer, and retention rules.`;
  } else {
    reason = hasUnexecutedCode
      ? `Recorded as independent AI-rubric ${sourceType} evidence (code was NOT executed in a runtime; cannot be counted as sandbox execution).`
      : `Recorded as independent ${sourceType} evidence (${dimension}, ${verificationType}). Mastery remains governed by Phase 4.0 safeguards.`;
  }

  const passedForEvidence = shouldRecord && demonstratedUnderstanding;

  const unexecutedNote =
    hasUnexecutedCode && verificationType !== 'sandbox_execution'
      ? ' [AI advisory review — code not executed]'
      : '';
  const summary = `[${competencyCode}] Adaptive ${session.assessmentType.replace(/_/g, ' ')} assessment (${scorePercent}%, ${assisted ? 'assisted' : 'independent'}, ${evidenceScope}, ${verificationType})${unexecutedNote}.`;

  return {
    competencySummary: {
      competencyId,
      competencyCode,
      competencyTitle,
      blueprintWeightPercent: blueprintTarget?.weightPercent ?? 100,
      scorePercent,
      itemsTotal,
      itemsAnswered,
      itemsPassed,
      itemsRequiringReview,
      objectiveIdsTargeted,
      objectiveIdsPassed,
      objectiveCoveragePercent,
      demonstratedUnderstanding,
      independent,
      assisted,
      objectiveOnly,
      substantiveReasoning,
      practicalOrExecutionVerified,
      supportsTransfer,
      evidenceFresh: true,
      additionalAssessmentRequired,
      evidenceReason: reason,
    },
    evidenceSpec: {
      shouldRecord,
      reason,
      competencyId,
      sourceType,
      verificationType,
      assisted,
      evidenceScope,
      dimension,
      score: scorePercent,
      passed: passedForEvidence,
      summary,
    },
  };
}

/**
 * Deterministically maps assessment results to existing Phase 4.1–4.4 learning systems
 * (Foundational Lesson, Adaptive Explanation, Socratic Tutoring, Adaptive Practice,
 * Retention Practice, Transfer Assessment, or Challenge Assessment).
 */
export function buildAssessmentRemediationRecommendations(params: {
  session: AdaptiveAssessmentSession;
  competencyResults: AssessmentCompetencyResult[];
  itemEvaluations: AssessmentItemEvaluation[];
  snapshot: WorkspaceSnapshot;
}): AssessmentRemediationRecommendation[] {
  const { session, competencyResults, itemEvaluations, snapshot } = params;
  const recommendations: AssessmentRemediationRecommendation[] = [];

  const learningPath = snapshot.learningPaths.find(
    (p) => p.id === session.learningPathId
  );
  const allModules = learningPath
    ? learningPath.milestones.flatMap((ms) => ms.modules)
    : [];

  const findLessonLocation = (
    competencyId: string
  ): { moduleId?: string; lessonId?: string } => {
    const mod = allModules.find((m) => m.competencyIds.includes(competencyId));
    if (!mod) return { moduleId: session.moduleId };
    return { moduleId: mod.id, lessonId: mod.lessons[0]?.id };
  };

  for (const compRes of competencyResults) {
    const bpTarget = session.blueprint.competencies.find(
      (c) => c.competencyId === compRes.competencyId
    );
    const compEvals = itemEvaluations.filter(
      (e) => e.competencyId === compRes.competencyId
    );
    const loc = findLessonLocation(compRes.competencyId);
    const hasReasoningGaps = compEvals.some(
      (e) => e.reasoningGaps.length > 0 || e.detectedMisconceptions.length > 0
    );

    if (bpTarget && bpTarget.unmetPrerequisiteIds.length > 0 && compRes.scorePercent < 75) {
      recommendations.push({
        id: `rem-${compRes.competencyId}-prereq`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'foundational_lesson',
        priority: 'high',
        title: `Strengthen prerequisites for ${compRes.competencyCode}`,
        rationale: `Performance (${compRes.scorePercent}%) reflects ${bpTarget.unmetPrerequisiteIds.length} unmet prerequisite(s). Revisit foundational lessons before re-assessing.`,
      });
      continue;
    }

    if (compRes.itemsRequiringReview > 0) {
      recommendations.push({
        id: `rem-${compRes.competencyId}-verify`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'additional_verification',
        priority: 'high',
        title: `Complete follow-up verification for ${compRes.competencyCode}`,
        rationale: `${compRes.itemsRequiringReview} item(s) had ambiguous or low-confidence evaluation and require targeted independent verification.`,
        suggestedAssessmentType: 'competency',
      });
      continue;
    }

    if (compRes.scorePercent < 55) {
      recommendations.push({
        id: `rem-${compRes.competencyId}-explain`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'adaptive_explanation',
        priority: 'high',
        title: `Request an adaptive explanation for ${compRes.competencyCode}`,
        rationale: `Low conceptual score (${compRes.scorePercent}%) indicates core mental models need re-teaching before additional timed testing.`,
      });
      continue;
    }

    if (compRes.scorePercent < session.blueprint.scoringRules.passThresholdPercent && hasReasoningGaps) {
      recommendations.push({
        id: `rem-${compRes.competencyId}-tutor`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'socratic_tutoring',
        priority: 'high',
        title: `Work through reasoning gaps with Socratic Tutor (${compRes.competencyCode})`,
        rationale: `Score (${compRes.scorePercent}%) showed specific reasoning gaps or misconceptions; guided Socratic questioning will repair the mental model.`,
      });
      continue;
    }

    if (compRes.scorePercent < session.blueprint.scoringRules.passThresholdPercent || compRes.assisted) {
      recommendations.push({
        id: `rem-${compRes.competencyId}-practice`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'adaptive_practice',
        priority: 'medium',
        title: `Run targeted adaptive practice on ${compRes.competencyCode}`,
        rationale: compRes.assisted
          ? `Assessment responses used assistance; practice independently to build unassisted evidence.`
          : `Application score (${compRes.scorePercent}%) is approaching proficiency; targeted practice will close the remaining gap.`,
        suggestedPracticeMode: 'application',
      });
      continue;
    }

    if (bpTarget && bpTarget.freshnessStatus !== 'fresh' && session.assessmentType !== 'retention') {
      recommendations.push({
        id: `rem-${compRes.competencyId}-retention`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'retention_practice',
        priority: 'medium',
        title: `Refresh aging recall for ${compRes.competencyCode}`,
        rationale: `Prior evidence freshness is ${bpTarget.freshnessStatus.replace(/_/g, ' ')}; spaced retention practice will stabilize long-term confidence.`,
        suggestedPracticeMode: 'retention',
      });
      continue;
    }

    if (!compRes.supportsTransfer && bpTarget?.transferStatus !== 'transfer_established') {
      recommendations.push({
        id: `rem-${compRes.competencyId}-transfer`,
        competencyId: compRes.competencyId,
        competencyCode: compRes.competencyCode,
        competencyTitle: compRes.competencyTitle,
        learningPathId: session.learningPathId,
        ...loc,
        actionType: 'transfer_assessment',
        priority: 'low',
        title: `Verify transfer in a novel context for ${compRes.competencyCode}`,
        rationale: `Strong performance (${compRes.scorePercent}%), but independent transfer in an unfamiliar scenario has not yet been verified.`,
        suggestedAssessmentType: 'transfer',
      });
      continue;
    }

    recommendations.push({
      id: `rem-${compRes.competencyId}-challenge`,
      competencyId: compRes.competencyId,
      competencyCode: compRes.competencyCode,
      competencyTitle: compRes.competencyTitle,
      learningPathId: session.learningPathId,
      ...loc,
      actionType: 'challenge_assessment',
      priority: 'low',
      title: `Advance to a higher-rigor verification for ${compRes.competencyCode}`,
      rationale: `Strong independent performance (${compRes.scorePercent}%). Ready for cross-competency or final mastery assessment.`,
      suggestedAssessmentType: 'final_mastery',
    });
  }

  return recommendations;
}

/**
 * Evaluates all items in an adaptive assessment session, aggregates blueprint-weighted scores,
 * builds honest completion conditions, produces evidence specs per competency, and generates
 * deterministic remediation recommendations.
 */
export async function evaluateAdaptiveAssessmentSession(params: {
  session: AdaptiveAssessmentSession;
  snapshot: WorkspaceSnapshot;
  timedOut?: boolean;
  client?: PracticeGeminiClientLike;
  sandboxRunner?: PracticeSandboxRunnerFn;
  nowIso?: string;
}): Promise<{
  itemEvaluations: AssessmentItemEvaluation[];
  evidenceSpecs: AssessmentEvidenceSpec[];
  report: AssessmentEvaluationReport;
  nextStatus: 'completed' | 'awaiting_review';
}> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const { session, snapshot } = params;

  const itemEvaluations: AssessmentItemEvaluation[] = [];
  for (const item of session.items) {
    const evalItem = await evaluateAssessmentItem({
      session,
      item,
      response: session.responses[item.id],
      client: params.client,
      sandboxRunner: params.sandboxRunner,
      nowIso,
    });
    itemEvaluations.push(evalItem);
  }

  // Group item evaluations by competency
  const evalsByComp = new Map<string, AssessmentItemEvaluation[]>();
  for (const ev of itemEvaluations) {
    const list = evalsByComp.get(ev.competencyId) ?? [];
    list.push(ev);
    evalsByComp.set(ev.competencyId, list);
  }

  const competencyResults: AssessmentCompetencyResult[] = [];
  const evidenceSpecs: AssessmentEvidenceSpec[] = [];

  for (const target of session.blueprint.competencies) {
    const compEvals = evalsByComp.get(target.competencyId) ?? [];
    if (compEvals.length === 0) continue;
    const mapped = mapAssessmentCompetencyToEvidenceSpec({
      session,
      competencyId: target.competencyId,
      competencyCode: target.code,
      competencyTitle: target.title,
      itemEvals: compEvals,
      responses: session.responses,
      passThresholdPercent: session.blueprint.scoringRules.passThresholdPercent,
    });
    competencyResults.push({
      ...mapped.competencySummary,
      evidenceRecorded: false,
    });
    evidenceSpecs.push(mapped.evidenceSpec);
  }

  // Compute blueprint-weighted overall score
  const totalWeight = itemEvaluations.reduce((sum, e) => sum + e.maxWeight, 0);
  const totalEarned = itemEvaluations.reduce((sum, e) => sum + e.weightedScore, 0);
  const overallScorePercent =
    totalWeight > 0 ? Math.round((totalEarned / totalWeight) * 100) : 0;

  const itemsRequiringReview = itemEvaluations
    .filter((e) => e.requiresReview)
    .map((e) => ({
      itemId: e.itemId,
      index: e.index,
      title: session.items.find((it) => it.id === e.itemId)?.title ?? `Item ${e.index + 1}`,
      competencyCode: e.competencyCode,
      reason: e.reviewReason ?? 'Low evaluation confidence; review required.',
    }));

  const requiresReview = itemsRequiringReview.length > 0;

  // Completion conditions (honest reporting — never pretending to guarantee proctored integrity)
  const startedMs = session.startedAt ? Date.parse(session.startedAt) : Date.parse(session.createdAt);
  const nowMs = Date.parse(nowIso);
  const timeElapsedSeconds =
    Number.isFinite(startedMs) && Number.isFinite(nowMs)
      ? Math.max(0, Math.round((nowMs - startedMs) / 1000))
      : 0;

  const hintsUsedCount = Object.values(session.hintsUsedByItem ?? {}).reduce(
    (a, b) => a + b,
    0
  );
  const referenceMaterialsViewedCount = Object.values(session.responses).filter(
    (r) => r.referenceMaterialViewed
  ).length;
  const answeredItemCount = itemEvaluations.filter((e) => e.answered).length;
  const unansweredItemCount = itemEvaluations.length - answeredItemCount;
  const objectivelyVerifiedItemCount = itemEvaluations.filter(
    (e) =>
      e.verificationMethod === 'deterministic' ||
      e.verificationMethod === 'numeric_tolerance'
  ).length;
  const sandboxExecutedItemCount = itemEvaluations.filter(
    (e) =>
      e.verificationMethod === 'sandbox_execution' &&
      e.sandboxSummary?.status !== 'security_blocked' &&
      e.sandboxSummary?.executed !== false
  ).length;
  const aiUnexecutedCodeItemCount = itemEvaluations.filter(
    (e) => e.verificationMethod === 'ai_advisory_unexecuted'
  ).length;
  const aiEvaluatedItemCount = itemEvaluations.filter(
    (e) =>
      e.verificationMethod === 'ai_rubric' ||
      e.verificationMethod === 'ai_advisory_unexecuted'
  ).length;

  const independentCompletion =
    !session.selfReportedAssisted &&
    hintsUsedCount === 0 &&
    referenceMaterialsViewedCount === 0 &&
    !Object.values(session.responses).some((r) => r.selfReportedAssisted);

  const completionConditions: AssessmentCompletionConditionsSummary = {
    assessmentType: session.assessmentType,
    timeElapsedSeconds,
    ...(session.blueprint.conditions.timeLimitMinutes
      ? { timeLimitMinutes: session.blueprint.conditions.timeLimitMinutes }
      : {}),
    timedOut: Boolean(params.timedOut),
    hintsPermitted: session.blueprint.conditions.hintsPermitted,
    hintsUsedCount,
    referenceMaterialsPermitted:
      session.blueprint.conditions.referenceMaterialsPermitted,
    referenceMaterialsViewedCount,
    selfReportedAssisted: session.selfReportedAssisted,
    independentCompletion,
    answeredItemCount,
    unansweredItemCount,
    totalItemCount: itemEvaluations.length,
    objectivelyVerifiedItemCount,
    sandboxExecutedItemCount,
    aiEvaluatedItemCount,
    aiUnexecutedCodeItemCount,
    itemsRequiringReviewCount: itemsRequiringReview.length,
    integrityDisclosure:
      'Recorded under self-paced application conditions without invasive proctoring. Evidence strength reflects declared assistance, hints, and verification method (objective, sandbox-executed, or AI-evaluated).',
  };

  // Passing criteria evaluation
  const passingCriteriaDetails: string[] = [];
  const scoreMet =
    overallScorePercent >= session.blueprint.scoringRules.passThresholdPercent;
  passingCriteriaDetails.push(
    `Score threshold (${session.blueprint.scoringRules.passThresholdPercent}%): ${overallScorePercent}% (${scoreMet ? 'Met' : 'Not met'}).`
  );

  const independentMet =
    !session.blueprint.conditions.independentCompletionRequired ||
    independentCompletion;
  if (session.blueprint.conditions.independentCompletionRequired) {
    passingCriteriaDetails.push(
      `Independent completion required: ${independentCompletion ? 'Met' : 'Not met (assistance, hints, or reference materials recorded)'}.`
    );
  }

  const hasRichPass = itemEvaluations.some(
    (e) =>
      !OBJECTIVE_ONLY_FORMATS.has(e.format) &&
      e.passed &&
      e.verificationMethod !== 'unanswered' &&
      e.verificationMethod !== 'needs_review' &&
      !(
        e.verificationMethod === 'sandbox_execution' &&
        (e.sandboxSummary?.status === 'security_blocked' ||
          e.sandboxSummary?.executed === false)
      )
  );
  const richMet =
    !session.blueprint.scoringRules.requireRichEvidenceForPass || hasRichPass;
  if (session.blueprint.scoringRules.requireRichEvidenceForPass) {
    passingCriteriaDetails.push(
      `Substantive non-objective verification required: ${richMet ? 'Met' : 'Not met'}.`
    );
  }

  if (requiresReview) {
    passingCriteriaDetails.push(
      `Pending review: ${itemsRequiringReview.length} item(s) had uncertain evaluation confidence and prevent automatic pass promotion.`
    );
  }

  const passingCriteriaMet =
    scoreMet && independentMet && richMet && !requiresReview;

  // Objective coverage summary
  const targetedObjectiveIds = new Set(itemEvaluations.map((e) => e.objectiveId));
  const passedObjectiveIds = new Set(
    itemEvaluations.filter((e) => e.passed).map((e) => e.objectiveId)
  );
  const weakObjectives = itemEvaluations
    .filter((e) => !e.passed)
    .map((e) => ({
      objectiveId: e.objectiveId,
      competencyCode: e.competencyCode,
      text: e.objectiveText,
      scorePercent: e.scorePercent,
      outcome: e.outcome,
    }));

  const overallEvaluationConfidence: AssessmentEvaluationConfidence = requiresReview
    ? 'low'
    : aiEvaluatedItemCount === 0
      ? 'high'
      : 'medium';

  const strongAreas = competencyResults
    .filter((c) => c.scorePercent >= session.blueprint.scoringRules.passThresholdPercent && c.itemsRequiringReview === 0)
    .map((c) => `${c.competencyCode}: ${c.competencyTitle} (${c.scorePercent}%)`);

  const weakAreas = competencyResults
    .filter((c) => c.scorePercent < session.blueprint.scoringRules.passThresholdPercent || c.itemsRequiringReview > 0)
    .map((c) => `${c.competencyCode}: ${c.competencyTitle} (${c.scorePercent}%)`);

  const identifiedMisconceptions = itemEvaluations.flatMap((e) =>
    e.detectedMisconceptions.map((m) => ({
      competencyId: e.competencyId,
      competencyCode: e.competencyCode,
      label: m.label,
      description: m.description,
      severity: m.severity,
    }))
  );

  const evidenceQualityParts: string[] = [];
  if (sandboxExecutedItemCount > 0) {
    evidenceQualityParts.push(`${sandboxExecutedItemCount} sandbox-executed`);
  }
  if (objectivelyVerifiedItemCount > 0) {
    evidenceQualityParts.push(`${objectivelyVerifiedItemCount} objectively graded`);
  }
  if (aiEvaluatedItemCount > 0) {
    evidenceQualityParts.push(
      `${aiEvaluatedItemCount} AI-rubric evaluated${aiUnexecutedCodeItemCount > 0 ? ` (${aiUnexecutedCodeItemCount} unexecuted static code review)` : ''}`
    );
  }
  if (itemsRequiringReview.length > 0) {
    evidenceQualityParts.push(`${itemsRequiringReview.length} awaiting review`);
  }
  if (unansweredItemCount > 0) {
    evidenceQualityParts.push(`${unansweredItemCount} unanswered`);
  }

  const evidenceQualitySummary = `${independentCompletion ? 'Independent completion' : 'Assisted completion'} · ${evidenceQualityParts.join(', ') || 'No verified items'}. Assessment scores provide evidence to the Phase 4.0 knowledge model and never automatically bypass mastery requirements.`;

  const remediationRecommendations = buildAssessmentRemediationRecommendations({
    session,
    competencyResults,
    itemEvaluations,
    snapshot,
  });

  const report: AssessmentEvaluationReport = {
    sessionId: session.id,
    blueprintId: session.blueprintId,
    overallScorePercent,
    passed: passingCriteriaMet,
    passingCriteriaMet,
    passingCriteriaDetails,
    overallEvaluationConfidence,
    requiresReview,
    competencyResults,
    objectiveCoverage: {
      totalObjectives: session.blueprint.objectives.length,
      coveredObjectives: targetedObjectiveIds.size,
      passedObjectives: passedObjectiveIds.size,
      coveragePercent:
        session.blueprint.objectives.length > 0
          ? Math.round(
              (targetedObjectiveIds.size / session.blueprint.objectives.length) *
                100
            )
          : 100,
      weakObjectives,
    },
    strongAreas,
    weakAreas,
    identifiedMisconceptions,
    itemsRequiringReview,
    evidenceQualitySummary,
    completionConditions,
    remediationRecommendations,
    evaluatedAt: nowIso,
  };

  return {
    itemEvaluations,
    evidenceSpecs,
    report,
    nextStatus: requiresReview ? 'awaiting_review' : 'completed',
  };
}
