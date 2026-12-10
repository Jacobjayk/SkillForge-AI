import type {
  AdaptiveLearnerContext,
  ExplanationRequestMode,
  KnowledgeNode,
  MisconceptionRecord,
  StrategySelectionResult,
  TaskState,
  TeachingStrategyId,
} from '../../shared/types';
import {
  deriveLegacyCompetencyStatus,
  getProficiencyRank,
  meetsProficiencyThreshold,
} from '../../src/utils/progression';
import {
  createInitialTaskState,
  decideNextTeachingStep,
} from './teachingOrchestrator';
import {
  defaultSubjectAdapterRegistry,
  type SubjectAdapterRegistry,
} from './subjectAdapters';

export const TEACHING_STRATEGY_LABELS: Record<TeachingStrategyId, string> = {
  foundation_first: 'Foundation First',
  conceptual_explanation: 'Conceptual Explanation',
  analogy_based: 'Analogy-Based Mental Model',
  step_by_step_breakdown: 'Step-by-Step Breakdown',
  worked_example: 'Worked Example',
  compare_and_contrast: 'Compare & Contrast',
  misconception_correction: 'Misconception Correction',
  guided_walkthrough: 'Guided Walkthrough',
  practical_application: 'Practical Application',
  alternative_explanation: 'Alternative Perspective',
  challenge_explanation: 'Challenge & Transfer Deepening',
};

const SECONDARY_ROTATION_POOL: readonly TeachingStrategyId[] = [
  'alternative_explanation',
  'analogy_based',
  'compare_and_contrast',
  'step_by_step_breakdown',
  'worked_example',
  'practical_application',
  'guided_walkthrough',
  'conceptual_explanation',
];

function buildContextKnowledgeNode(context: AdaptiveLearnerContext): KnowledgeNode {
  const { knowledgeState, targetCompetency, activeMisconceptions } = context;
  const distinctRichUnaidedSessions =
    knowledgeState.evidenceMaturity === 'repeatedly_demonstrated'
      ? 2
      : knowledgeState.evidenceMaturity === 'single_demonstration'
        ? 1
        : 0;

  return {
    competencyId: targetCompetency.id,
    learningPathId: context.learningPathId,
    code: targetCompetency.code,
    title: targetCompetency.title,
    proficiency: knowledgeState.proficiency,
    evidenceMaturity: knowledgeState.evidenceMaturity,
    transferStatus: knowledgeState.transferStatus,
    confidenceScore: knowledgeState.confidenceScore,
    freshnessScale: knowledgeState.freshnessScale,
    retentionFailureStreak: knowledgeState.retentionFailureStreak,
    distinctRichUnaidedSessions,
    activeMisconceptionIds: activeMisconceptions.map((m) => m.id),
    hasVerifiedRichUnaidedPass: knowledgeState.hasVerifiedRichUnaidedPass,
    appliedConfidenceCap: knowledgeState.appliedConfidenceCap,
    lastEvaluatedAt: knowledgeState.lastDemonstratedAt,
    legacyStatusProjection: deriveLegacyCompetencyStatus({
      proficiency: knowledgeState.proficiency,
      evidenceMaturity: knowledgeState.evidenceMaturity,
      transferStatus: knowledgeState.transferStatus,
      retentionFailureStreak: knowledgeState.retentionFailureStreak,
    }),
  };
}

function buildContextTaskState(
  context: AdaptiveLearnerContext,
  nowIso: string
): TaskState {
  const base = createInitialTaskState({
    taskId: `explain-${context.lessonId}-${context.targetCompetency.id}`,
    competencyId: context.targetCompetency.id,
    objectiveId: context.lessonObjectives[0]?.id,
    format: context.instructionalFormat,
    sessionId: 'explain-session',
    nowIso,
  });

  const recentFailCount = Math.max(
    context.recentFailedAttempts.length,
    context.knowledgeState.retentionFailureStreak
  );

  return {
    ...base,
    consecutiveFailures: recentFailCount,
    activeMisconceptionId: context.activeMisconceptions[0]?.id ?? null,
  };
}

function isChallengeAllowed(context: AdaptiveLearnerContext): boolean {
  const { knowledgeState, provenanceSummary } = context;
  // Objective-only, assisted-only, or unverified legacy evidence NEVER qualifies for challenge mastery deepening
  if (!knowledgeState.hasVerifiedRichUnaidedPass) {
    return false;
  }
  if (provenanceSummary.richUnaidedPassCount === 0) {
    return false;
  }
  return meetsProficiencyThreshold(
    knowledgeState.proficiency,
    'demonstrated_independently'
  );
}

function buildCandidateOrder(params: {
  context: AdaptiveLearnerContext;
  ruleId: string;
  requestMode: ExplanationRequestMode;
  challengeAllowed: boolean;
}): TeachingStrategyId[] {
  const { context, ruleId, requestMode, challengeAllowed } = params;
  const prof = context.knowledgeState.proficiency;
  const rank = getProficiencyRank(prof);

  if (requestMode === 'practical_example') {
    const base: TeachingStrategyId[] = [
      'practical_application',
      'worked_example',
      'guided_walkthrough',
      'step_by_step_breakdown',
      'compare_and_contrast',
      'alternative_explanation',
    ];
    return challengeAllowed ? base : base.filter((s) => s !== 'challenge_explanation');
  }

  if (requestMode === 'simplify_concept') {
    return [
      'analogy_based',
      'step_by_step_breakdown',
      'foundation_first',
      'conceptual_explanation',
      'guided_walkthrough',
      'alternative_explanation',
    ];
  }

  if (requestMode === 'understand_mistake') {
    return [
      'misconception_correction',
      'compare_and_contrast',
      'step_by_step_breakdown',
      'worked_example',
      'guided_walkthrough',
      'alternative_explanation',
    ];
  }

  let ordered: TeachingStrategyId[];

  if (ruleId === 'P1' || !context.prerequisiteHealth.allHealthy) {
    ordered = [
      'foundation_first',
      'step_by_step_breakdown',
      'analogy_based',
      'guided_walkthrough',
      'conceptual_explanation',
      'alternative_explanation',
    ];
  } else if (
    ruleId === 'P4' ||
    ruleId === 'P2' ||
    context.activeMisconceptions.length > 0
  ) {
    ordered = [
      'misconception_correction',
      'compare_and_contrast',
      'worked_example',
      'analogy_based',
      'step_by_step_breakdown',
      'alternative_explanation',
    ];
  } else if (ruleId === 'P6') {
    ordered = [
      'compare_and_contrast',
      'practical_application',
      'worked_example',
      'conceptual_explanation',
      'alternative_explanation',
    ];
  } else if (
    challengeAllowed &&
    (ruleId === 'P8' ||
      ruleId === 'P10b' ||
      context.knowledgeState.transferStatus === 'transfer_failing' ||
      context.knowledgeState.transferStatus === 'not_tested')
  ) {
    ordered = [
      'challenge_explanation',
      'practical_application',
      'compare_and_contrast',
      'worked_example',
      'alternative_explanation',
    ];
  } else if (ruleId === 'P7') {
    ordered = [
      'practical_application',
      'worked_example',
      'compare_and_contrast',
      ...(challengeAllowed ? (['challenge_explanation'] as const) : []),
      'alternative_explanation',
    ];
  } else if (
    rank <= getProficiencyRank('introduced') &&
    context.recentFailedAttempts.length === 0
  ) {
    ordered = [
      'conceptual_explanation',
      'analogy_based',
      'step_by_step_breakdown',
      'worked_example',
      'alternative_explanation',
    ];
  } else if (
    rank <= getProficiencyRank('practising') ||
    context.recentFailedAttempts.length > 0
  ) {
    ordered = [
      'step_by_step_breakdown',
      'guided_walkthrough',
      'worked_example',
      'analogy_based',
      'compare_and_contrast',
      'alternative_explanation',
    ];
  } else if (rank <= getProficiencyRank('demonstrated_with_assistance')) {
    ordered = [
      'guided_walkthrough',
      'worked_example',
      'practical_application',
      'compare_and_contrast',
      'alternative_explanation',
    ];
  } else {
    ordered = [
      'practical_application',
      'compare_and_contrast',
      'worked_example',
      'conceptual_explanation',
      'alternative_explanation',
    ];
  }

  return challengeAllowed
    ? ordered
    : ordered.filter((s) => s !== 'challenge_explanation');
}

export function selectTeachingStrategy(params: {
  context: AdaptiveLearnerContext;
  requestMode?: ExplanationRequestMode;
  previousStrategyId?: TeachingStrategyId | null;
  markPreviousUnsuccessful?: boolean;
  nowIso?: string;
  adapterRegistry?: SubjectAdapterRegistry;
}): StrategySelectionResult {
  const { context } = params;
  const requestMode: ExplanationRequestMode =
    params.requestMode ?? 'help_understand';
  const nowIso = params.nowIso ?? new Date().toISOString();
  const registry = params.adapterRegistry ?? defaultSubjectAdapterRegistry;

  const adapter = registry.getAdapter(context.instructionalFormat);
  const node = buildContextKnowledgeNode(context);
  const taskState = buildContextTaskState(context, nowIso);
  const misconceptions: MisconceptionRecord[] = context.activeMisconceptions.map(
    (m) => ({
      id: m.id,
      competencyId: context.targetCompetency.id,
      label: m.label,
      description: m.description,
      severity: m.severity,
      status: m.status,
      occurrenceCount: m.occurrenceCount,
      detectedAt: nowIso,
      lastUpdatedAt: nowIso,
      resolvedAt: null,
    })
  );

  const orchestratorDecision = decideNextTeachingStep({
    node,
    taskState,
    prerequisiteHealth: context.prerequisiteHealth,
    misconceptions,
    nowIso,
    adapterRegistry: registry,
  });

  const challengeAllowed = isChallengeAllowed(context);
  const orderedCandidates = buildCandidateOrder({
    context,
    ruleId: orchestratorDecision.ruleId,
    requestMode,
    challengeAllowed,
  });

  const previousStrategy = params.previousStrategyId ?? context.lastStrategyUsed;
  const avoidedSet = new Set<TeachingStrategyId>(context.unsuccessfulStrategies);

  if (
    previousStrategy &&
    (params.markPreviousUnsuccessful || requestMode === 'explain_differently')
  ) {
    avoidedSet.add(previousStrategy);
  }

  const attemptedSet = new Set<TeachingStrategyId>(context.attemptedStrategies);

  let selected: TeachingStrategyId | undefined;

  if (requestMode === 'explain_differently') {
    // First prefer an eligible candidate that was neither avoided nor previously attempted
    selected = orderedCandidates.find(
      (id) => !avoidedSet.has(id) && !attemptedSet.has(id)
    );
    if (!selected) {
      selected = orderedCandidates.find((id) => !avoidedSet.has(id));
    }
    if (!selected) {
      const secondaryPool = SECONDARY_ROTATION_POOL.filter(
        (id) => challengeAllowed || id !== 'challenge_explanation'
      );
      selected =
        secondaryPool.find(
          (id) => !avoidedSet.has(id) && !attemptedSet.has(id)
        ) ??
        secondaryPool.find((id) => !avoidedSet.has(id)) ??
        secondaryPool.find((id) => id !== previousStrategy) ??
        'alternative_explanation';
    }
  } else {
    selected = orderedCandidates.find((id) => !avoidedSet.has(id));
    if (!selected) {
      const secondaryPool = SECONDARY_ROTATION_POOL.filter(
        (id) => challengeAllowed || id !== 'challenge_explanation'
      );
      selected =
        secondaryPool.find((id) => !avoidedSet.has(id)) ??
        orderedCandidates[0] ??
        'conceptual_explanation';
    }
  }

  const unhealthyPrereqIds = context.prerequisites
    .filter((p) => p.status !== 'healthy')
    .map((p) => p.competencyId);
  const activeMisconceptionIds = context.activeMisconceptions.map((m) => m.id);

  const focusPoints: string[] = [];
  if (unhealthyPrereqIds.length > 0) {
    const names = context.prerequisites
      .filter((p) => p.status !== 'healthy')
      .map((p) => `${p.code} (${p.title}, ${p.status})`)
      .join(', ');
    focusPoints.push(`Repair or reconnect prerequisite grounding: ${names}.`);
  }
  if (activeMisconceptionIds.length > 0) {
    focusPoints.push(
      `Directly address active misconception(s): ${context.activeMisconceptions
        .map((m) => m.label)
        .join('; ')}.`
    );
  }
  if (!challengeAllowed && context.knowledgeState.confidenceScore > 0) {
    focusPoints.push(
      'Treat prior objective-only, assisted, or legacy evidence conservatively; reinforce independent mechanism understanding before advancing.'
    );
  }
  if (context.knowledgeState.freshnessStatus !== 'fresh' && context.knowledgeState.lastDemonstratedAt) {
    focusPoints.push(
      `Evidence freshness is ${context.knowledgeState.freshnessStatus}; reactivate core invariants before testing transfer.`
    );
  }
  if (requestMode === 'practical_example') {
    focusPoints.push(
      `Center the explanation on an authentic ${adapter.label} practical scenario (${adapter.preferredPracticeModes[0] ?? 'applied scenario'}).`
    );
  }
  if (avoidedSet.size > 0) {
    focusPoints.push(
      `Shift instructional framing away from prior strategy (${Array.from(avoidedSet).join(', ')}).`
    );
  }
  if (!adapter.isProgrammingDomain) {
    focusPoints.push(
      `Keep examples strictly within non-programming discipline (${adapter.label}); do not generate source code.`
    );
  }

  const rationaleParts: string[] = [
    `Orchestrator rule ${orchestratorDecision.ruleId} (${orchestratorDecision.action}) under ${adapter.label}.`,
    `Selected "${TEACHING_STRATEGY_LABELS[selected]}" for proficiency "${context.knowledgeState.proficiency}" (maturity=${context.knowledgeState.evidenceMaturity}, transfer=${context.knowledgeState.transferStatus}).`,
  ];
  if (avoidedSet.size > 0) {
    rationaleParts.push(
      `Rotated away from ${Array.from(avoidedSet).join(', ')}.`
    );
  }
  if (requestMode === 'explain_differently' && previousStrategy) {
    rationaleParts.push(
      `Learner requested an alternative framing after "${previousStrategy}".`
    );
  } else if (requestMode === 'practical_example') {
    rationaleParts.push('Learner explicitly requested a practical example.');
  }

  return {
    strategyId: selected,
    strategyLabel: TEACHING_STRATEGY_LABELS[selected],
    instructionalFormat: adapter.format,
    adapterId: adapter.id,
    adapterLabel: adapter.label,
    isProgrammingDomain: adapter.isProgrammingDomain,
    orchestratorDecision,
    rationale: rationaleParts.join(' '),
    adaptedFocusPoints: focusPoints,
    avoidedStrategies: Array.from(avoidedSet),
    targetMisconceptionIds: activeMisconceptionIds,
    targetPrerequisiteIds: unhealthyPrereqIds,
  };
}
