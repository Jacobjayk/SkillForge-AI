import type {
  AdaptiveConcreteExampleFormat,
  AdaptiveLearnerContext,
  HintLevel,
  OrchestratorDecision,
  SubjectAdapter,
  TutoringEvaluationResult,
  TutoringHintEntry,
  TutoringSession,
  TutoringSessionStatus,
  TutoringStage,
  TutoringTurnEntry,
} from '../../shared/types';
import {
  MAX_TUTORING_HINTS,
  MAX_TUTORING_MISCONCEPTIONS,
  MAX_TUTORING_REQUEST_IDS,
  MAX_TUTORING_RESPONSES,
  MAX_TUTORING_TURNS,
} from '../data/repository';

export const ALLOWED_TUTORING_TRANSITIONS: Record<TutoringStage, TutoringStage[]> = {
  initializing: ['questioning', 'abandoned'],
  questioning: [
    'evaluating_response',
    'hinting',
    'guided_practice',
    'worked_solution',
    'independent_verification',
    'abandoned',
  ],
  evaluating_response: [
    'questioning',
    'hinting',
    'guided_practice',
    'worked_solution',
    'independent_verification',
    'completed',
    'abandoned',
  ],
  hinting: [
    'evaluating_response',
    'hinting',
    'guided_practice',
    'worked_solution',
    'independent_verification',
    'abandoned',
  ],
  guided_practice: [
    'evaluating_response',
    'hinting',
    'guided_practice',
    'worked_solution',
    'independent_verification',
    'abandoned',
  ],
  worked_solution: ['independent_verification', 'abandoned'],
  independent_verification: [
    'evaluating_response',
    'independent_verification',
    'hinting',
    'worked_solution',
    'completed',
    'abandoned',
  ],
  completed: [],
  abandoned: ['questioning', 'independent_verification'],
};

export const HINT_LEVEL_DESCRIPTIONS: Record<
  HintLevel,
  { label: string; instruction: string }
> = {
  0: {
    label: 'Socratic Question',
    instruction:
      'Ask a probing question that directs attention to the key mechanism or boundary without revealing hints.',
  },
  1: {
    label: 'Directional Hint',
    instruction:
      'Point toward which concept, constraint, or failure boundary to examine next, without naming the answer.',
  },
  2: {
    label: 'Conceptual Hint',
    instruction:
      'Clarify the underlying principle or cause-and-effect invariant at work while leaving the reasoning step to the learner.',
  },
  3: {
    label: 'Specific Hint',
    instruction:
      'Identify the specific step, relation, or edge case causing trouble and narrow down the choice space.',
  },
  4: {
    label: 'Partial Walkthrough',
    instruction:
      'Walk through the setup and intermediate reasoning almost to the end, stopping right before the final conclusion for the learner to complete.',
  },
  5: {
    label: 'Worked Solution',
    instruction:
      'Provide a complete step-by-step worked explanation of the concept and invariant, followed by a transition to independent verification.',
  },
};

export class InvalidTutoringTransitionError extends Error {
  readonly statusCode = 409;
  readonly code = 'INVALID_TUTORING_TRANSITION';
  constructor(from: TutoringStage, to: TutoringStage, detail?: string) {
    super(
      detail ??
        `Invalid tutoring stage transition from "${from}" to "${to}".`
    );
    this.name = 'InvalidTutoringTransitionError';
  }
}

export function canTransitionTutoringStage(
  from: TutoringStage,
  to: TutoringStage
): boolean {
  return ALLOWED_TUTORING_TRANSITIONS[from]?.includes(to) ?? false;
}

export function assertValidTutoringTransition(
  from: TutoringStage,
  to: TutoringStage
): void {
  if (!canTransitionTutoringStage(from, to)) {
    throw new InvalidTutoringTransitionError(from, to);
  }
}

export function isSubstantialHintLevel(level: HintLevel): boolean {
  return level >= 2;
}

export function isSubstantialAssistanceActive(params: {
  currentHintLevel: HintLevel;
  maxHintLevelReached: HintLevel;
  hasWorkedSolution: boolean;
  priorSubstantialFlag: boolean;
}): boolean {
  return (
    params.priorSubstantialFlag ||
    params.hasWorkedSolution ||
    isSubstantialHintLevel(params.currentHintLevel) ||
    isSubstantialHintLevel(params.maxHintLevelReached)
  );
}

export function decideNextHintEscalation(session: TutoringSession): {
  targetHintLevel: HintLevel;
  escalateToWorkedSolution: boolean;
  reason: string;
} {
  if (session.stage === 'completed' || session.stage === 'abandoned') {
    throw new InvalidTutoringTransitionError(
      session.stage,
      'hinting',
      `Cannot issue a hint while session is ${session.stage}.`
    );
  }
  if (session.stage === 'worked_solution') {
    throw new InvalidTutoringTransitionError(
      session.stage,
      'hinting',
      'Worked explanation has already been shown; proceed to independent verification.'
    );
  }

  // Never allow infinite loops on level 4; escalate cleanly to worked solution (level 5)
  if (session.currentHintLevel >= 4) {
    if (session.stage === 'independent_verification') {
      return {
        targetHintLevel: 4,
        escalateToWorkedSolution: false,
        reason:
          'Verification hint limit reached; offer final partial walkthrough check marked as assisted.',
      };
    }
    return {
      targetHintLevel: 5,
      escalateToWorkedSolution: true,
      reason:
        'Hint ladder reached partial walkthrough ceiling; escalating to structured worked solution.',
    };
  }

  const nextLevel = Math.min(4, session.currentHintLevel + 1) as HintLevel;
  return {
    targetHintLevel: nextLevel,
    escalateToWorkedSolution: false,
    reason: `Escalated progressive hint from level ${session.currentHintLevel} to level ${nextLevel} (${HINT_LEVEL_DESCRIPTIONS[nextLevel].label}).`,
  };
}

export interface SocraticStepDecision {
  nextStage: TutoringStage;
  status: TutoringSessionStatus;
  nextHintLevel: HintLevel;
  shouldIncrementAttempt: boolean;
  shouldIncrementVerificationAttempt: boolean;
  shouldGenerateHint: boolean;
  shouldGenerateWorkedSolution: boolean;
  shouldGenerateVerification: boolean;
  shouldRecordVerificationEvidence: boolean;
  verificationPassedUnaided: boolean;
  assistedDuringVerification: boolean;
  substantialAssistanceUsed: boolean;
  askClarifyingOnly: boolean;
  reason: string;
}

export function decideNextSocraticStep(params: {
  session: TutoringSession;
  evaluation: TutoringEvaluationResult;
  orchestratorDecision?: OrchestratorDecision;
  adapter: SubjectAdapter;
}): SocraticStepDecision {
  const { session, evaluation } = params;
  const isVerificationStage = session.stage === 'independent_verification';

  if (session.stage === 'completed' || session.stage === 'abandoned') {
    throw new InvalidTutoringTransitionError(
      session.stage,
      'evaluating_response',
      `Session is already ${session.stage}.`
    );
  }
  if (session.stage === 'worked_solution') {
    throw new InvalidTutoringTransitionError(
      session.stage,
      'evaluating_response',
      'Start independent verification before submitting a verification answer.'
    );
  }

  // Handle ambiguous/brief answers first across all active stages without burning attempts or falsely promoting
  if (evaluation.outcome === 'ambiguous') {
    const assistedDuringVerification =
      isVerificationStage &&
      (session.verificationTask?.verificationHintsUsed ?? 0) > 0;
    return {
      nextStage: isVerificationStage
        ? 'independent_verification'
        : session.stage === 'guided_practice'
          ? 'guided_practice'
          : 'questioning',
      status: 'active',
      nextHintLevel: session.currentHintLevel,
      shouldIncrementAttempt: false,
      shouldIncrementVerificationAttempt: false,
      shouldGenerateHint: false,
      shouldGenerateWorkedSolution: false,
      shouldGenerateVerification: false,
      shouldRecordVerificationEvidence: false,
      verificationPassedUnaided: false,
      assistedDuringVerification,
      substantialAssistanceUsed: session.substantialAssistanceUsed,
      askClarifyingOnly: true,
      reason:
        'Learner response was ambiguous or incomplete; asking a clarifying question before judging understanding.',
    };
  }

  if (isVerificationStage) {
    const hintsUsedInVerification =
      session.verificationTask?.verificationHintsUsed ?? 0;
    const assistedDuringVerification = hintsUsedInVerification > 0;

    if (
      evaluation.outcome === 'correct' &&
      evaluation.reasoningQuality !== 'superficial'
    ) {
      const unaidedDuringVerification = !assistedDuringVerification;
      return {
        nextStage: 'completed',
        status: 'completed',
        nextHintLevel: session.currentHintLevel,
        shouldIncrementAttempt: false,
        shouldIncrementVerificationAttempt: true,
        shouldGenerateHint: false,
        shouldGenerateWorkedSolution: false,
        shouldGenerateVerification: false,
        shouldRecordVerificationEvidence: true,
        verificationPassedUnaided: unaidedDuringVerification,
        assistedDuringVerification,
        substantialAssistanceUsed: session.substantialAssistanceUsed,
        askClarifyingOnly: false,
        reason: unaidedDuringVerification
          ? 'Learner passed independent verification on a fresh scenario without hints during verification; recording verified evidence for Phase 4.0 projection.'
          : 'Learner completed verification after receiving hints during verification; recording assisted verification evidence (independent mastery still blocked).',
      };
    }

    if (
      evaluation.outcome === 'correct' &&
      evaluation.reasoningQuality === 'superficial'
    ) {
      return {
        nextStage: 'independent_verification',
        status: 'active',
        nextHintLevel: session.currentHintLevel,
        shouldIncrementAttempt: false,
        shouldIncrementVerificationAttempt: true,
        shouldGenerateHint: false,
        shouldGenerateWorkedSolution: false,
        shouldGenerateVerification: false,
        shouldRecordVerificationEvidence: false,
        verificationPassedUnaided: false,
        assistedDuringVerification,
        substantialAssistanceUsed: session.substantialAssistanceUsed,
        askClarifyingOnly: true,
        reason:
          'Superficial keyword answer on verification task cannot satisfy mastery check; prompting learner for causal reasoning.',
      };
    }

    const nextVerAttempts = session.verificationAttemptsCount + 1;
    const escalateToWorked =
      !session.workedSolution &&
      (nextVerAttempts >= 2 || session.currentHintLevel >= 4);

    return {
      nextStage: escalateToWorked ? 'worked_solution' : 'independent_verification',
      status: 'active',
      nextHintLevel: escalateToWorked ? 5 : session.currentHintLevel,
      shouldIncrementAttempt: false,
      shouldIncrementVerificationAttempt: true,
      shouldGenerateHint: !escalateToWorked && evaluation.offerHint,
      shouldGenerateWorkedSolution: escalateToWorked,
      shouldGenerateVerification: false,
      shouldRecordVerificationEvidence: true,
      verificationPassedUnaided: false,
      assistedDuringVerification,
      substantialAssistanceUsed:
        session.substantialAssistanceUsed || escalateToWorked,
      askClarifyingOnly: false,
      reason: escalateToWorked
        ? 'Repeated struggle during independent verification; escalating to worked solution before a fresh verification scenario.'
        : 'Verification check showed gaps; recording failed attempt and prompting learner to revise reasoning.',
    };
  }

  // Normal Socratic stages: questioning / hinting / guided_practice
  if (evaluation.outcome === 'correct') {
    // Reject superficial keyword-dropping even when the model marked outcome=correct
    if (evaluation.reasoningQuality === 'superficial') {
      return {
        nextStage: 'questioning',
        status: 'active',
        nextHintLevel: session.currentHintLevel,
        shouldIncrementAttempt: true,
        shouldIncrementVerificationAttempt: false,
        shouldGenerateHint: false,
        shouldGenerateWorkedSolution: false,
        shouldGenerateVerification: false,
        shouldRecordVerificationEvidence: false,
        verificationPassedUnaided: false,
        assistedDuringVerification: false,
        substantialAssistanceUsed: session.substantialAssistanceUsed,
        askClarifyingOnly: true,
        reason:
          'Response relied on keywords without explaining why; asking follow-up reasoning check without advancing to verification yet.',
      };
    }

    // Even a strong guided answer transitions into a dedicated independent_verification
    // task so Socratic dialogue alone never directly mutates mastery status.
    return {
      nextStage: 'independent_verification',
      status: 'active',
      nextHintLevel: session.currentHintLevel,
      shouldIncrementAttempt: true,
      shouldIncrementVerificationAttempt: false,
      shouldGenerateHint: false,
      shouldGenerateWorkedSolution: false,
      shouldGenerateVerification: true,
      shouldRecordVerificationEvidence: false,
      verificationPassedUnaided: false,
      assistedDuringVerification: false,
      substantialAssistanceUsed: session.substantialAssistanceUsed,
      askClarifyingOnly: false,
      reason: session.substantialAssistanceUsed
        ? 'Learner reached a correct guided answer after substantial assistance; issuing a new independent verification scenario to test unaided transfer.'
        : 'Learner reasoned accurately; issuing an independent verification check to validate understanding on a fresh scenario.',
    };
  }

  // partially_correct or incorrect in questioning/hinting/guided_practice
  const nextAttemptCount = session.attemptCount + 1;
  const reachedAttemptCap =
    nextAttemptCount >= session.maxAttemptsBeforeWorkedSolution;
  const reachedHintCeiling = session.currentHintLevel >= 4;

  if (reachedAttemptCap || reachedHintCeiling) {
    return {
      nextStage: 'worked_solution',
      status: 'active',
      nextHintLevel: 5,
      shouldIncrementAttempt: true,
      shouldIncrementVerificationAttempt: false,
      shouldGenerateHint: false,
      shouldGenerateWorkedSolution: true,
      shouldGenerateVerification: false,
      shouldRecordVerificationEvidence: false,
      verificationPassedUnaided: false,
      assistedDuringVerification: false,
      substantialAssistanceUsed: true,
      askClarifyingOnly: false,
      reason:
        'Learner struggled across multiple attempts or reached hint ceiling; escalating cleanly to a subject-adapted worked solution.',
    };
  }

  const nextHintLevel = Math.min(4, session.currentHintLevel + 1) as HintLevel;
  const enterGuidedPractice =
    nextHintLevel >= 2 &&
    (evaluation.outcome === 'partially_correct' ||
      evaluation.nextAction === 'guided_practice_step');

  return {
    nextStage: enterGuidedPractice ? 'guided_practice' : 'hinting',
    status: 'active',
    nextHintLevel,
    shouldIncrementAttempt: true,
    shouldIncrementVerificationAttempt: false,
    shouldGenerateHint: true,
    shouldGenerateWorkedSolution: false,
    shouldGenerateVerification: false,
    shouldRecordVerificationEvidence: false,
    verificationPassedUnaided: false,
    assistedDuringVerification: false,
    substantialAssistanceUsed: isSubstantialAssistanceActive({
      currentHintLevel: nextHintLevel,
      maxHintLevelReached: Math.max(
        session.maxHintLevelReached,
        nextHintLevel
      ) as HintLevel,
      hasWorkedSolution: Boolean(session.workedSolution),
      priorSubstantialFlag: session.substantialAssistanceUsed,
    }),
    askClarifyingOnly: false,
    reason: `Identified reasoning gap (${evaluation.outcome}); advancing progressive hint ladder to level ${nextHintLevel}.`,
  };
}

export function allowedDomainExampleFormatsForAdapter(
  adapter: SubjectAdapter
): AdaptiveConcreteExampleFormat[] {
  if (adapter.isProgrammingDomain) {
    return ['code', 'diagram_text', 'scenario', 'cli', 'case_analysis'];
  }
  return ['scenario', 'diagram_text', 'cli', 'derivation', 'case_analysis'];
}

export function normalizeComparisonText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Guards against empty, duplicated, or trivially parroted independent verification tasks.
 */
export function isVerificationPromptDistinct(params: {
  candidatePrompt: string;
  initialQuestion: string;
  workedSolutionSummary?: string;
}): boolean {
  const cand = normalizeComparisonText(params.candidatePrompt);
  if (cand.length < 15) return false;
  const initQ = normalizeComparisonText(params.initialQuestion);
  if (cand === initQ) return false;
  if (params.workedSolutionSummary) {
    const worked = normalizeComparisonText(params.workedSolutionSummary);
    if (cand === worked) return false;
  }
  return true;
}

/**
 * Checks whether a candidate hint repeats an already-delivered hint too closely.
 */
export function isHintNovel(
  candidateGuidance: string,
  previousHints: TutoringHintEntry[]
): boolean {
  const normCandidate = normalizeComparisonText(candidateGuidance);
  if (normCandidate.length < 10) return false;
  return !previousHints.some(
    (prev) => normalizeComparisonText(prev.guidance) === normCandidate
  );
}

export function appendTutoringTurn(
  turns: TutoringTurnEntry[],
  turn: TutoringTurnEntry
): TutoringTurnEntry[] {
  return [...turns, turn].slice(-MAX_TUTORING_TURNS);
}

export function appendTutoringHint(
  hints: TutoringHintEntry[],
  hint: TutoringHintEntry
): TutoringHintEntry[] {
  return [...hints, hint].slice(-MAX_TUTORING_HINTS);
}

export function appendLearnerResponse(
  responses: string[],
  response: string
): string[] {
  return [...responses, response.trim().slice(0, 4000)].slice(
    -MAX_TUTORING_RESPONSES
  );
}

export function mergeMisconceptionLabels(
  existing: string[],
  incoming: string[]
): string[] {
  return Array.from(
    new Set(
      [...existing, ...incoming]
        .map((m) => m.trim().slice(0, 200))
        .filter(Boolean)
    )
  ).slice(-MAX_TUTORING_MISCONCEPTIONS);
}

export function appendProcessedRequestId(
  existing: string[],
  requestId?: string
): string[] {
  if (!requestId || !requestId.trim()) return existing;
  return Array.from(new Set([...existing, requestId.trim().slice(0, 128)])).slice(
    -MAX_TUTORING_REQUEST_IDS
  );
}

export function hasProcessedRequestId(
  session: TutoringSession,
  requestId?: string
): boolean {
  if (!requestId || !requestId.trim()) return false;
  return session.processedRequestIds.includes(requestId.trim().slice(0, 128));
}

/**
 * Determines conservative Phase 4.0 evidence classification for a completed
 * or failed independent verification attempt inside a Socratic tutoring session.
 */
export function buildVerificationEvidenceInput(params: {
  session: TutoringSession;
  evaluation: TutoringEvaluationResult;
  passed: boolean;
  assistedDuringVerification: boolean;
  verificationTaskId: string;
}): {
  shouldRecord: boolean;
  sourceType: 'exercise';
  verificationType: 'ai_rubric';
  evidenceScope: 'mixed_or_practical';
  assisted: boolean;
  score: number;
  passed: boolean;
  summary: string;
} {
  // Superficial answers never record promotion-eligible competency evidence.
  if (params.evaluation.reasoningQuality === 'superficial') {
    return {
      shouldRecord: false,
      sourceType: 'exercise',
      verificationType: 'ai_rubric',
      evidenceScope: 'mixed_or_practical',
      assisted: true,
      score: 40,
      passed: false,
      summary: 'Superficial tutoring response did not qualify for verification evidence.',
    };
  }

  let score = 45;
  if (params.passed) {
    score =
      params.evaluation.reasoningQuality === 'strong'
        ? params.assistedDuringVerification
          ? 76
          : 88
        : 74;
  } else if (params.evaluation.outcome === 'partially_correct') {
    score = 55;
  } else {
    score = 35;
  }

  return {
    shouldRecord: true,
    sourceType: 'exercise',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    assisted: params.assistedDuringVerification,
    score,
    passed: params.passed,
    summary: `[${params.session.competencyCode}] Socratic independent verification (${params.assistedDuringVerification ? 'assisted' : 'unaided'}, ${params.passed ? 'passed' : 'not passed'}): ${params.evaluation.whatUnderstood.slice(0, 160)}`,
  };
}

export function buildTutoringSessionContextSummary(
  context: AdaptiveLearnerContext
): string {
  const activeMisc =
    context.activeMisconceptions.length > 0
      ? context.activeMisconceptions
          .map((m) => `${m.label} (${m.severity})`)
          .join('; ')
      : 'None active';
  const prereqs =
    context.prerequisiteHealth.unhealthyPrerequisites.length > 0
      ? context.prerequisiteHealth.unhealthyPrerequisites
          .map((p) => `${p.competencyId}: ${p.reason}`)
          .join('; ')
      : 'All prerequisites healthy';

  return `Competency=${context.targetCompetency.code} (${context.targetCompetency.title}), Proficiency=${context.knowledgeState.proficiency}, Confidence=${context.knowledgeState.confidenceScore}%, Misconceptions=[${activeMisc}], Prerequisites=[${prereqs}]`;
}
