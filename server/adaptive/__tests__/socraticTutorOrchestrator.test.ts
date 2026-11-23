import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  SubjectAdapter,
  TutoringEvaluationResult,
  TutoringHintEntry,
  TutoringSession,
  TutoringStage,
} from '../../../shared/types';
import {
  ALLOWED_TUTORING_TRANSITIONS,
  InvalidTutoringTransitionError,
  allowedDomainExampleFormatsForAdapter,
  appendLearnerResponse,
  appendProcessedRequestId,
  appendTutoringHint,
  appendTutoringTurn,
  assertValidTutoringTransition,
  buildVerificationEvidenceInput,
  canTransitionTutoringStage,
  decideNextHintEscalation,
  decideNextSocraticStep,
  hasProcessedRequestId,
  isHintNovel,
  isSubstantialAssistanceActive,
  isVerificationPromptDistinct,
  mergeMisconceptionLabels,
} from '../socraticTutorOrchestrator';
import {
  MAX_TUTORING_HINTS,
  MAX_TUTORING_MISCONCEPTIONS,
  MAX_TUTORING_REQUEST_IDS,
  MAX_TUTORING_RESPONSES,
  MAX_TUTORING_TURNS,
} from '../../data/repository';

const progAdapter: SubjectAdapter = {
  id: 'coding-debugging',
  format: 'coding_and_debugging',
  label: 'Coding & Debugging',
  isProgrammingDomain: true,
  preferredPracticeModes: ['code_trace'],
  verificationPreferences: ['sandbox_execution', 'ai_rubric'],
  hintLadderStyle: 'socratic_trace',
  prerequisitePolicy: {
    strictOrder: true,
    minPrerequisiteProficiency: 'demonstrated_independently',
    minPrerequisiteConfidence: 65,
    allowSoftRemediationBypass: false,
  },
  supportsExecutableLabs: true,
};

const nonProgAdapter: SubjectAdapter = {
  id: 'applied-case',
  format: 'applied_case_and_analysis',
  label: 'Applied Case & Analysis',
  isProgrammingDomain: false,
  preferredPracticeModes: ['case_analysis'],
  verificationPreferences: ['ai_rubric'],
  hintLadderStyle: 'scenario_tradeoff',
  prerequisitePolicy: {
    strictOrder: false,
    minPrerequisiteProficiency: 'demonstrated_with_assistance',
    minPrerequisiteConfidence: 55,
    allowSoftRemediationBypass: true,
  },
  supportsExecutableLabs: false,
};

function makeSession(overrides: Partial<TutoringSession> = {}): TutoringSession {
  return {
    id: 'tut-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-1',
    competencyId: 'comp-1',
    competencyCode: 'C1',
    competencyTitle: 'Service Lifetimes',
    learningObjective: 'Distinguish Singleton and Scoped lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    selectedStrategyId: 'conceptual_explanation',
    stage: 'questioning',
    status: 'active',
    currentHintLevel: 0,
    maxHintLevelReached: 0,
    substantialAssistanceUsed: false,
    currentQuestion: 'Why does injecting a Scoped DbContext into a Singleton fail?',
    learnerResponses: [],
    hintsProvided: [],
    misconceptionsIdentified: [],
    turns: [],
    attemptCount: 0,
    maxAttemptsBeforeWorkedSolution: 3,
    verificationAttemptsCount: 0,
    version: 1,
    processedRequestIds: [],
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeEval(
  overrides: Partial<TutoringEvaluationResult> = {}
): TutoringEvaluationResult {
  return {
    outcome: 'incorrect',
    reasoningQuality: 'flawed',
    whatUnderstood: 'Recognized DI containers build services',
    whatMisunderstood: 'Conflated app lifetime with request scope',
    identifiedMisconceptions: [],
    nextAction: 'give_hint',
    offerHint: true,
    readyForIndependentVerification: false,
    feedbackToLearner: 'Think about how long each instance stays alive.',
    evaluatedAt: '2026-03-01T10:01:00.000Z',
    ...overrides,
  };
}

test('validated tutoring state machine covers all 9 stages and rejects invalid jumps', () => {
  const allStages: TutoringStage[] = [
    'initializing',
    'questioning',
    'evaluating_response',
    'hinting',
    'guided_practice',
    'worked_solution',
    'independent_verification',
    'completed',
    'abandoned',
  ];
  for (const s of allStages) {
    assert.ok(Array.isArray(ALLOWED_TUTORING_TRANSITIONS[s]));
  }

  assert.equal(canTransitionTutoringStage('questioning', 'evaluating_response'), true);
  assert.equal(canTransitionTutoringStage('worked_solution', 'independent_verification'), true);
  assert.equal(canTransitionTutoringStage('completed', 'questioning'), false);
  assert.equal(canTransitionTutoringStage('initializing', 'completed'), false);

  assert.throws(
    () => assertValidTutoringTransition('worked_solution', 'completed'),
    InvalidTutoringTransitionError
  );
});

test('progressive hint ladder escalates 0->1->2->3->4 and escalates cleanly to worked_solution at level 5', () => {
  for (const lvl of [0, 1, 2, 3] as const) {
    const esc = decideNextHintEscalation(makeSession({ currentHintLevel: lvl }));
    assert.equal(esc.targetHintLevel, lvl + 1);
    assert.equal(esc.escalateToWorkedSolution, false);
  }

  const ceilingEsc = decideNextHintEscalation(
    makeSession({ stage: 'hinting', currentHintLevel: 4 })
  );
  assert.equal(ceilingEsc.targetHintLevel, 5);
  assert.equal(ceilingEsc.escalateToWorkedSolution, true);

  // During independent_verification, level 4 stays at 4 rather than switching out of verification
  const verCeiling = decideNextHintEscalation(
    makeSession({ stage: 'independent_verification', currentHintLevel: 4 })
  );
  assert.equal(verCeiling.targetHintLevel, 4);
  assert.equal(verCeiling.escalateToWorkedSolution, false);

  assert.throws(
    () => decideNextHintEscalation(makeSession({ stage: 'completed' })),
    InvalidTutoringTransitionError
  );
});

test('ambiguous learner responses trigger clarifying questions without burning attempt count', () => {
  const step = decideNextSocraticStep({
    session: makeSession({ attemptCount: 1, currentHintLevel: 1 }),
    evaluation: makeEval({
      outcome: 'ambiguous',
      reasoningQuality: 'unclear',
      clarifiedAmbiguityQuestion: 'Do you mean per HTTP request or app startup?',
    }),
    adapter: progAdapter,
  });

  assert.equal(step.askClarifyingOnly, true);
  assert.equal(step.shouldIncrementAttempt, false);
  assert.equal(step.shouldGenerateHint, false);
  assert.equal(step.nextStage, 'questioning');
});

test('superficial keyword-dropping answers cannot pass to independent verification or record mastery evidence', () => {
  const step = decideNextSocraticStep({
    session: makeSession({ stage: 'questioning' }),
    evaluation: makeEval({
      outcome: 'correct',
      reasoningQuality: 'superficial',
    }),
    adapter: progAdapter,
  });

  assert.equal(step.askClarifyingOnly, true);
  assert.equal(step.shouldGenerateVerification, false);
  assert.equal(step.shouldRecordVerificationEvidence, false);
  assert.equal(step.nextStage, 'questioning');

  const verEvidence = buildVerificationEvidenceInput({
    session: makeSession({ stage: 'independent_verification' }),
    evaluation: makeEval({ outcome: 'correct', reasoningQuality: 'superficial' }),
    passed: true,
    assistedDuringVerification: false,
    verificationTaskId: 'ver-1',
  });
  assert.equal(verEvidence.shouldRecord, false);
});

test('substantial assistance flags correctly and requires fresh unaided verification before unassisted evidence', () => {
  assert.equal(
    isSubstantialAssistanceActive({
      currentHintLevel: 1,
      maxHintLevelReached: 1,
      hasWorkedSolution: false,
      priorSubstantialFlag: false,
    }),
    false
  );
  assert.equal(
    isSubstantialAssistanceActive({
      currentHintLevel: 2,
      maxHintLevelReached: 2,
      hasWorkedSolution: false,
      priorSubstantialFlag: false,
    }),
    true
  );

  // Even a strong guided answer moves to independent_verification rather than completed
  const guidedCorrect = decideNextSocraticStep({
    session: makeSession({
      stage: 'guided_practice',
      currentHintLevel: 2,
      maxHintLevelReached: 2,
      substantialAssistanceUsed: true,
    }),
    evaluation: makeEval({
      outcome: 'correct',
      reasoningQuality: 'strong',
    }),
    adapter: progAdapter,
  });
  assert.equal(guidedCorrect.nextStage, 'independent_verification');
  assert.equal(guidedCorrect.shouldGenerateVerification, true);
  assert.equal(guidedCorrect.shouldRecordVerificationEvidence, false);

  // Passing independent_verification with hints used inside verification marks assisted=true
  const assistedVer = decideNextSocraticStep({
    session: makeSession({
      stage: 'independent_verification',
      substantialAssistanceUsed: true,
      verificationTask: {
        id: 'ver-1',
        prompt: 'Fresh scenario',
        scenarioContext: 'Context',
        domainFormat: 'scenario',
        expectedReasoningCriteria: ['c1', 'c2'],
        noveltyNote: 'Changed context',
        verificationHintsUsed: 1,
        generatedAt: '2026-03-01T10:05:00.000Z',
      },
    }),
    evaluation: makeEval({
      outcome: 'correct',
      reasoningQuality: 'strong',
    }),
    adapter: progAdapter,
  });
  assert.equal(assistedVer.nextStage, 'completed');
  assert.equal(assistedVer.shouldRecordVerificationEvidence, true);
  assert.equal(assistedVer.verificationPassedUnaided, false);

  // Passing independent_verification with 0 verification hints records unaided=true verification evidence
  const unaidedVer = decideNextSocraticStep({
    session: makeSession({
      stage: 'independent_verification',
      substantialAssistanceUsed: true,
      verificationTask: {
        id: 'ver-1',
        prompt: 'Fresh scenario',
        scenarioContext: 'Context',
        domainFormat: 'scenario',
        expectedReasoningCriteria: ['c1', 'c2'],
        noveltyNote: 'Changed context',
        verificationHintsUsed: 0,
        generatedAt: '2026-03-01T10:05:00.000Z',
      },
    }),
    evaluation: makeEval({
      outcome: 'correct',
      reasoningQuality: 'strong',
    }),
    adapter: progAdapter,
  });
  assert.equal(unaidedVer.verificationPassedUnaided, true);
});

test('non-programming adapter excludes code format while novelty and bounded array helpers hold invariants', () => {
  assert.equal(
    allowedDomainExampleFormatsForAdapter(nonProgAdapter).includes('code'),
    false
  );
  assert.equal(
    allowedDomainExampleFormatsForAdapter(progAdapter).includes('code'),
    true
  );

  const priorHints: TutoringHintEntry[] = [
    {
      id: 'h1',
      level: 1,
      style: 'socratic_trace',
      focusPoint: 'Scope',
      guidance: 'Check how long the container keeps a Singleton alive.',
      prompt: 'Does it reset per request?',
      createdAt: '2026-03-01T10:01:00.000Z',
    },
  ];
  assert.equal(
    isHintNovel('Check how long the container keeps a Singleton alive!', priorHints),
    false
  );
  assert.equal(
    isHintNovel('Compare the disposal timing of Scoped vs Singleton services.', priorHints),
    true
  );

  assert.equal(
    isVerificationPromptDistinct({
      candidatePrompt: 'Why does injecting a Scoped DbContext into a Singleton fail?',
      initialQuestion: 'Why does injecting a Scoped DbContext into a Singleton fail?',
    }),
    false
  );
  assert.equal(
    isVerificationPromptDistinct({
      candidatePrompt:
        'A background HostedService reads tenant claims from an injected scoped repository. Explain the lifetime failure.',
      initialQuestion: 'Why does injecting a Scoped DbContext into a Singleton fail?',
    }),
    true
  );

  let turns: TutoringSession['turns'] = [];
  for (let i = 0; i < MAX_TUTORING_TURNS + 10; i++) {
    turns = appendTutoringTurn(turns, {
      id: `t-${i}`,
      role: 'tutor',
      kind: 'socratic_question',
      stage: 'questioning',
      hintLevel: 0,
      content: `Turn ${i}`,
      createdAt: '2026-03-01T10:00:00.000Z',
    });
  }
  assert.equal(turns.length, MAX_TUTORING_TURNS);

  let hints: TutoringHintEntry[] = [];
  for (let i = 0; i < MAX_TUTORING_HINTS + 5; i++) {
    hints = appendTutoringHint(hints, {
      id: `h-${i}`,
      level: 1,
      style: 'socratic_trace',
      focusPoint: 'F',
      guidance: `Guidance ${i}`,
      prompt: `Prompt ${i}`,
      createdAt: '2026-03-01T10:00:00.000Z',
    });
  }
  assert.equal(hints.length, MAX_TUTORING_HINTS);

  let resps: string[] = [];
  for (let i = 0; i < MAX_TUTORING_RESPONSES + 5; i++) {
    resps = appendLearnerResponse(resps, `Ans ${i}`);
  }
  assert.equal(resps.length, MAX_TUTORING_RESPONSES);

  const misc = mergeMisconceptionLabels(
    Array.from({ length: MAX_TUTORING_MISCONCEPTIONS + 5 }, (_, i) => `M${i}`),
    ['M0', 'FinalMisc']
  );
  assert.equal(misc.length, MAX_TUTORING_MISCONCEPTIONS);
  assert.equal(misc[misc.length - 1], 'FinalMisc');

  let reqIds: string[] = [];
  for (let i = 0; i < MAX_TUTORING_REQUEST_IDS + 5; i++) {
    reqIds = appendProcessedRequestId(reqIds, `req-${i}`);
  }
  assert.equal(reqIds.length, MAX_TUTORING_REQUEST_IDS);
  assert.equal(
    hasProcessedRequestId(makeSession({ processedRequestIds: ['req-a'] }), 'req-a'),
    true
  );
});
