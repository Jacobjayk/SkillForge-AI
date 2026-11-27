import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  PracticeAttemptRecord,
  PracticeExerciseFull,
  PracticeSession,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { createSeedState } from '../../data/seedData';
import { projectKnowledgeNode } from '../knowledgeModel';
import { buildAdaptivePracticeContext } from '../practiceContextBuilder';
import {
  classifyPracticeAssistance,
  computeExerciseFingerprint,
  isPracticeExerciseDistinctFromRecent,
  isPracticeExerciseNovelForTransfer,
  mapPracticeAttemptToEvidenceSpec,
  sanitizeExerciseForLearner,
  sanitizePracticeSessionForClient,
  selectAdaptivePractice,
  selectExerciseFormatForContext,
  selectPracticeDifficulty,
} from '../practiceSelector';
import { defaultSubjectAdapterRegistry } from '../subjectAdapters';

function makeExercise(
  overrides: Partial<PracticeExerciseFull> = {}
): PracticeExerciseFull {
  return {
    id: 'pex-1',
    mode: 'application',
    difficulty: 'Intermediate',
    format: 'short_written',
    title: 'Lifetime Safety Under Concurrent Requests',
    prompt:
      'Explain why injecting a Scoped repository into a Singleton background processor causes state corruption.',
    instructions: ['Identify the lifetime mismatch', 'Describe the concurrency failure'],
    estimatedMinutes: 6,
    targetCompetencyId: 'comp-di-lifetimes',
    targetCompetencyCode: 'ASP-DI-01',
    targetCompetencyTitle: 'Dependency Injection Lifetimes',
    selectionRationale: 'Builds independent causal reasoning.',
    patternFingerprint: 'short_written:application:lifetime-safety-concurrent',
    hints: [
      {
        level: 1,
        assistanceLevel: 'small_hint',
        prompt: 'When is a Singleton constructed?',
        guidance: 'Think about how many times the constructor executes.',
      },
      {
        level: 2,
        assistanceLevel: 'substantial_assistance',
        prompt: 'What happens to a Scoped instance captured in that constructor?',
        guidance: 'It stays alive for the whole process and is shared across requests.',
      },
    ],
    expectedAnswer: 'The Scoped dependency becomes a captive dependency.',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Identifies captive dependency lifetime capture',
        weight: 50,
        requiredForFullCredit: true,
      },
      {
        id: 'c2',
        description: 'Explains concurrent access / disposed context failure',
        weight: 50,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: '50% if captive dependency identified without concurrency explanation.',
    referenceSolution:
      'Inject IServiceScopeFactory into the Singleton and create a fresh scope per unit of work.',
    explanation:
      'A Singleton lives for the process lifetime, capturing any Scoped dependency injected into its constructor.',
    generatedByModel: 'gemini-3-flash-preview',
    generatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

function makeAttempt(
  overrides: Partial<PracticeAttemptRecord> = {}
): PracticeAttemptRecord {
  return {
    id: `patt-${Math.random().toString(36).slice(2, 6)}`,
    exerciseId: 'pex-prev',
    exerciseTitle: 'Previous Exercise',
    mode: 'application',
    difficulty: 'Intermediate',
    format: 'short_written',
    targetCompetencyId: 'comp-di-lifetimes',
    promptSummary: 'Previous prompt',
    patternFingerprint: 'short_written:application:prev-prompt',
    submission: { textResponse: 'My answer' },
    assistanceLevel: 'independent',
    hintsUsedCount: 0,
    workedSolutionViewedBeforeSubmit: false,
    evaluation: {
      outcome: 'correct',
      scorePercent: 88,
      passed: true,
      verificationMethod: 'ai_rubric',
      feedbackSummary: 'Good job',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'Explanation',
      referenceSolution: 'Reference',
      evaluatedAt: '2026-04-01T09:00:00.000Z',
    },
    evidenceRecorded: true,
    evidenceReason: 'Independent evidence recorded',
    misconceptionIdsRecorded: [],
    submittedAt: '2026-04-01T09:00:00.000Z',
    ...overrides,
  };
}

function createSeedWorkspaceSnapshot(): WorkspaceSnapshot {
  const state = createSeedState();
  return {
    ...state,
    practiceSessions: [],
    adaptiveAssessmentSessions: [],
    retentionRevisionSessions: [],
    recommendations: [],
    storageNotice: {
      engine: 'Local File Store',
      postgresqlReady: false,
      message: 'test',
    },
  };
}

function buildSeededContext(
  mutate?: (snap: WorkspaceSnapshot) => void,
  practiceSessions?: PracticeSession[]
) {
  const snap = createSeedWorkspaceSnapshot();
  const lp = snap.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const les = mod.lessons[0];
  const compId = mod.competencyIds[0];
  if (mutate) mutate(snap);

  const context = buildAdaptivePracticeContext(snap, {
    userId: snap.user.id,
    learningPathId: lp.id,
    moduleId: mod.id,
    lessonId: les.id,
    competencyId: compId,
    practiceSessions,
  });
  return { snap, lp, mod, les, compId, context };
}

test('buildAdaptivePracticeContext enforces path/user ownership and isolates cross-path practice attempts', () => {
  const snap = createSeedWorkspaceSnapshot();
  const lp = snap.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const les = mod.lessons[0];
  const compId = mod.competencyIds[0];

  assert.throws(() =>
    buildAdaptivePracticeContext(snap, {
      userId: 'other-user',
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: les.id,
      competencyId: compId,
    })
  );

  const foreignSession: PracticeSession = {
    id: 'psess-foreign',
    userId: 'other-user',
    learningPathId: lp.id,
    moduleId: mod.id,
    lessonId: les.id,
    competencyId: compId,
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI',
    subject: lp.subject,
    instructionalFormat: 'coding_and_debugging',
    status: 'active',
    currentMode: 'application',
    currentDifficulty: 'Expert',
    currentAssistanceLevel: 'independent',
    currentHintIndex: 0,
    workedSolutionRevealedForCurrent: false,
    currentExerciseSubmitted: false,
    currentExercise: null,
    attempts: [makeAttempt({ targetCompetencyId: compId, difficulty: 'Expert' })],
    recentFingerprints: ['foreign-fp'],
    version: 1,
    processedRequestIds: [],
    createdAt: '2026-04-01T08:00:00.000Z',
    updatedAt: '2026-04-01T08:00:00.000Z',
  };

  const ctx = buildAdaptivePracticeContext(snap, {
    userId: snap.user.id,
    learningPathId: lp.id,
    moduleId: mod.id,
    lessonId: les.id,
    competencyId: compId,
    practiceSessions: [foreignSession],
  });

  assert.equal(ctx.recentPracticeAttempts.length, 0);
  assert.equal(ctx.lastDifficulty, null);
  assert.deepEqual(ctx.recentPatternFingerprints, []);
});

test('selectAdaptivePractice prioritizes foundational mode when prerequisites are unhealthy', () => {
  const { context } = buildSeededContext((snap) => {
    const lp = snap.learningPaths[0];
    const mod0 = lp.milestones[0].modules[0];
    const targetComp = snap.competencies.find((c) => c.id === mod0.competencyIds[0])!;
    const prereqComp = snap.competencies.find(
      (c) => c.learningPathId === lp.id && c.id !== targetComp.id
    )!;
    // Place prereqComp before targetComp in the same module so it acts as an unmet prerequisite
    mod0.competencyIds = [prereqComp.id, targetComp.id];
    prereqComp.status = 'not_started';
    prereqComp.confidenceScore = 10;
    snap.knowledgeNodes = (snap.knowledgeNodes ?? []).filter(
      (n) => n.competencyId !== prereqComp.id
    );
    snap.competencyEvidence = snap.competencyEvidence.filter(
      (e) => e.competencyId !== prereqComp.id
    );
  });

  const decision = selectAdaptivePractice(context, {
    // Even if learner asks for challenge, unmet prerequisites must not be bypassed
    preferredMode: 'challenge',
  });
  assert.equal(decision.mode, 'foundational');
  assert.ok(decision.targetPrerequisiteId);
  assert.ok(
    decision.difficulty === 'Beginner' || decision.difficulty === 'Developing'
  );
});

test('selectAdaptivePractice selects misconception_targeted when active misconceptions exist and prerequisites are healthy', () => {
  const { context } = buildSeededContext((snap) => {
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const targetId = mod.competencyIds[0];
    mod.prerequisiteModuleIds = [];
    mod.competencyIds = [targetId];
    snap.misconceptions = [
      {
        id: 'mis-captive-1',
        userId: snap.user.id,
        learningPathId: lp.id,
        competencyId: targetId,
        label: 'Singleton refreshes scoped dependencies per request',
        description: 'Confuses constructor injection timing with per-call resolution.',
        severity: 'high',
        status: 'open',
        lifecycleStage: 'active',
        occurrenceCount: 2,
        detectedAt: '2026-04-01T08:00:00.000Z',
        lastUpdatedAt: '2026-04-01T09:00:00.000Z',
      },
    ];
  });

  const decision = selectAdaptivePractice(context);
  assert.equal(decision.mode, 'misconception_targeted');
  assert.deepEqual(decision.targetMisconceptionIds, ['mis-captive-1']);
});

test('selectAdaptivePractice selects retention mode for stale demonstrated competencies and transfer mode for established fresh competencies without transfer', () => {
  const { context: staleCtx } = buildSeededContext((snap) => {
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const compId = mod.competencyIds[0];
    mod.prerequisiteModuleIds = [];
    mod.competencyIds = [compId];
    const comp = snap.competencies.find((c) => c.id === compId)!;
    snap.misconceptions = [];
    snap.knowledgeNodes = [
      {
        id: `kn-${compId}`,
        userId: snap.user.id,
        competencyId: compId,
        learningPathId: lp.id,
        code: comp.code,
        title: comp.title,
        proficiency: 'demonstrated_independently',
        evidenceMaturity: 'single_demonstration',
        transferStatus: 'not_tested',
        confidenceScore: 76,
        freshnessScale: 0.45,
        freshnessStatus: 'stale',
        retentionFailureStreak: 0,
        distinctRichUnaidedSessions: 2,
        activeMisconceptionIds: [],
        activeMisconceptionSummaries: [],
        hasVerifiedRichUnaidedPass: true,
        appliedConfidenceCap: 100,
        lastEvaluatedAt: '2026-01-01T00:00:00.000Z',
        lastDemonstratedAt: '2026-01-01T00:00:00.000Z',
        legacyStatusProjection: 'practising',
        projectionVersion: 1,
        lastInputTimestamp: '2026-01-01T00:00:00.000Z',
        projectedAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
      },
    ];
  });

  const retentionDecision = selectAdaptivePractice(staleCtx);
  assert.equal(retentionDecision.mode, 'retention');

  const { context: transferCtx } = buildSeededContext((snap) => {
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const compId = mod.competencyIds[0];
    mod.prerequisiteModuleIds = [];
    mod.competencyIds = [compId];
    const comp = snap.competencies.find((c) => c.id === compId)!;
    snap.misconceptions = [];
    const now = new Date().toISOString();
    snap.knowledgeNodes = [
      {
        id: `kn-${compId}`,
        userId: snap.user.id,
        competencyId: compId,
        learningPathId: lp.id,
        code: comp.code,
        title: comp.title,
        proficiency: 'demonstrated_independently',
        evidenceMaturity: 'single_demonstration',
        transferStatus: 'not_tested',
        confidenceScore: 84,
        freshnessScale: 0.95,
        freshnessStatus: 'fresh',
        retentionFailureStreak: 0,
        distinctRichUnaidedSessions: 2,
        activeMisconceptionIds: [],
        activeMisconceptionSummaries: [],
        hasVerifiedRichUnaidedPass: true,
        appliedConfidenceCap: 100,
        lastEvaluatedAt: now,
        lastDemonstratedAt: now,
        legacyStatusProjection: 'practising',
        projectionVersion: 1,
        lastInputTimestamp: now,
        projectedAt: now,
        updatedAt: now,
      },
    ];
  });

  const transferDecision = selectAdaptivePractice(transferCtx);
  assert.equal(transferDecision.mode, 'transfer');
  assert.equal(transferDecision.requiresTransferNovelty, true);
});

test('selectPracticeDifficulty enforces gradual +/- 1 step changes and steps down on repeated failure or worked solution', () => {
  const { context } = buildSeededContext((snap) => {
    const mod = snap.learningPaths[0].milestones[0].modules[0];
    const targetId = mod.competencyIds[0];
    mod.prerequisiteModuleIds = [];
    mod.competencyIds = [targetId];
    snap.misconceptions = [];
  });

  // 2 consecutive independent passes from Beginner -> Developing (never jumps to Advanced)
  context.lastDifficulty = 'Beginner';
  context.consecutiveIndependentPasses = 2;
  context.consecutivePracticeFailures = 0;
  context.recentPracticeAttempts = [
    {
      attemptId: 'a2',
      exerciseId: 'e2',
      mode: 'application',
      difficulty: 'Beginner',
      format: 'short_written',
      outcome: 'correct',
      scorePercent: 92,
      assistanceLevel: 'independent',
      patternFingerprint: 'fp2',
      submittedAt: '2026-04-01T10:00:00.000Z',
    },
    {
      attemptId: 'a1',
      exerciseId: 'e1',
      mode: 'application',
      difficulty: 'Beginner',
      format: 'scenario',
      outcome: 'correct',
      scorePercent: 90,
      assistanceLevel: 'independent',
      patternFingerprint: 'fp1',
      submittedAt: '2026-04-01T09:00:00.000Z',
    },
  ];
  assert.equal(
    selectPracticeDifficulty({ context, mode: 'challenge' }),
    'Developing'
  );

  // Worked solution viewed on Intermediate -> steps down 1 level to Developing
  context.lastDifficulty = 'Intermediate';
  context.consecutiveIndependentPasses = 0;
  context.recentPracticeAttempts = [
    {
      attemptId: 'a3',
      exerciseId: 'e3',
      mode: 'application',
      difficulty: 'Intermediate',
      format: 'short_written',
      outcome: 'correct',
      scorePercent: 100,
      assistanceLevel: 'worked_solution',
      patternFingerprint: 'fp3',
      submittedAt: '2026-04-01T11:00:00.000Z',
    },
  ];
  assert.equal(
    selectPracticeDifficulty({ context, mode: 'application' }),
    'Developing'
  );

  // Substantial assistance holds difficulty steady
  context.lastDifficulty = 'Intermediate';
  context.recentPracticeAttempts[0].assistanceLevel = 'substantial_assistance';
  assert.equal(
    selectPracticeDifficulty({ context, mode: 'application' }),
    'Intermediate'
  );
});

test('selectExerciseFormatForContext adapts across domains, rotates away from recent formats, and never assigns code formats to non-programming subjects', () => {
  const mathAdapter = defaultSubjectAdapterRegistry.getAdapter(
    'mathematical_derivation'
  );
  const mathFirst = selectExerciseFormatForContext({
    subject: 'Linear Algebra and Calculus',
    adapter: mathAdapter,
    mode: 'application',
    difficulty: 'Intermediate',
    recentFormats: [],
  });
  assert.ok(
    ['numerical', 'mathematical_derivation', 'scenario'].includes(mathFirst.format)
  );
  assert.notEqual(mathFirst.format, 'code_writing');
  assert.notEqual(mathFirst.format, 'debugging');

  // Format rotation avoids immediate repeat
  const mathNext = selectExerciseFormatForContext({
    subject: 'Linear Algebra and Calculus',
    adapter: mathAdapter,
    mode: 'application',
    difficulty: 'Intermediate',
    recentFormats: [mathFirst.format],
  });
  assert.notEqual(mathNext.format, mathFirst.format);

  // Humanities / Business non-programming check
  const businessAdapter = defaultSubjectAdapterRegistry.getAdapter(
    'applied_case_and_analysis'
  );
  const modes = [
    'foundational',
    'guided',
    'application',
    'misconception_targeted',
    'transfer',
    'challenge',
    'retention',
  ] as const;
  for (const mode of modes) {
    const picked = selectExerciseFormatForContext({
      subject: 'Constitutional Law & Business Ethics',
      adapter: businessAdapter,
      mode,
      difficulty: 'Intermediate',
      recentFormats: [],
    });
    assert.notEqual(picked.format, 'code_writing');
    assert.notEqual(picked.format, 'debugging');
  }

  // Cloud / Networking picks configuration_analysis or scenario
  const infraAdapter = defaultSubjectAdapterRegistry.getAdapter(
    'systems_and_networking'
  );
  const infraPicked = selectExerciseFormatForContext({
    subject: 'Kubernetes & Cloud Networking',
    adapter: infraAdapter,
    mode: 'application',
    difficulty: 'Intermediate',
    recentFormats: [],
  });
  assert.ok(
    ['configuration_analysis', 'scenario', 'practical_task'].includes(
      infraPicked.format
    )
  );
});

test('mapPracticeAttemptToEvidenceSpec preserves Phase 4.0 caps, blocks worked-solution/ambiguous mastery inflation, and labels unexecuted code honestly', () => {
  const nowIso = '2026-04-01T12:00:00.000Z';

  // 1. Ambiguous -> never recorded
  const ambigSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: makeExercise(),
    evaluation: {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'ai_rubric',
      feedbackSummary: 'Unclear response',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'E',
      referenceSolution: 'R',
      evaluatedAt: nowIso,
    },
    assistanceLevel: 'independent',
    attemptId: 'att-ambig',
  });
  assert.equal(ambigSpec.shouldRecord, false);

  // 2. Worked solution viewed -> formative only, never recorded
  const workedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: makeExercise(),
    evaluation: {
      outcome: 'correct',
      scorePercent: 100,
      passed: true,
      verificationMethod: 'ai_rubric',
      feedbackSummary: 'Matches reference',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'E',
      referenceSolution: 'R',
      evaluatedAt: nowIso,
    },
    assistanceLevel: 'worked_solution',
    attemptId: 'att-worked',
  });
  assert.equal(workedSpec.shouldRecord, false);

  // 3. Objective-only MCQ -> objective_only scope (Phase 4.0 caps confidence <= 65 & blocks independent mastery)
  const mcqSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: makeExercise({ format: 'multiple_choice' }),
    evaluation: {
      outcome: 'correct',
      scorePercent: 100,
      passed: true,
      verificationMethod: 'deterministic',
      feedbackSummary: 'Correct',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'E',
      referenceSolution: 'R',
      evaluatedAt: nowIso,
    },
    assistanceLevel: 'independent',
    attemptId: 'att-mcq',
  });
  assert.equal(mcqSpec.shouldRecord, true);
  assert.equal(mcqSpec.evidenceScope, 'objective_only');
  assert.equal(mcqSpec.assisted, false);

  const dummyComp = {
    id: 'comp-di-lifetimes',
    learningPathId: 'lp-1',
    code: 'ASP-DI-01',
    title: 'DI',
    description: 'Dependency injection lifetimes',
    status: 'practising' as const,
    confidenceScore: 0,
    lastEvaluatedAt: null,
    evidenceCount: 0,
  };

  const mcqNode = projectKnowledgeNode({
    competency: dummyComp,
    evidence: [
      {
        id: 'ev-mcq-1',
        competencyId: 'comp-di-lifetimes',
        sourceType: mcqSpec.sourceType,
        sourceId: 'att-mcq',
        verificationType: mcqSpec.verificationType,
        assisted: mcqSpec.assisted,
        evidenceScope: mcqSpec.evidenceScope,
        dimension: mcqSpec.dimension,
        score: 100,
        passed: true,
        createdAt: nowIso,
      },
    ],
    misconceptions: [],
    nowIso,
  });
  assert.ok(mcqNode.confidenceScore <= 65);
  assert.notEqual(mcqNode.proficiency, 'demonstrated_independently');
  assert.notEqual(mcqNode.proficiency, 'mastered');

  // 4. Assisted practice -> assisted=true (Phase 4.0 caps confidence <= 70 & blocks independent mastery)
  const assistedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: makeExercise(),
    evaluation: {
      outcome: 'correct',
      scorePercent: 95,
      passed: true,
      verificationMethod: 'ai_rubric',
      feedbackSummary: 'Good with hint',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'E',
      referenceSolution: 'R',
      evaluatedAt: nowIso,
    },
    assistanceLevel: 'small_hint',
    attemptId: 'att-hint',
  });
  assert.equal(assistedSpec.shouldRecord, true);
  assert.equal(assistedSpec.assisted, true);

  const assistedNode = projectKnowledgeNode({
    competency: dummyComp,
    evidence: [
      {
        id: 'ev-assist-1',
        competencyId: 'comp-di-lifetimes',
        sourceType: assistedSpec.sourceType,
        sourceId: 'att-hint',
        verificationType: assistedSpec.verificationType,
        assisted: assistedSpec.assisted,
        evidenceScope: assistedSpec.evidenceScope,
        dimension: assistedSpec.dimension,
        score: 95,
        passed: true,
        createdAt: nowIso,
      },
    ],
    misconceptions: [],
    nowIso,
  });
  assert.ok(assistedNode.confidenceScore <= 70);
  assert.notEqual(assistedNode.proficiency, 'demonstrated_independently');
  assert.notEqual(assistedNode.proficiency, 'mastered');

  // 5. Unexecuted AI code review -> never claims sandbox_execution or practical_lab
  const unexecSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: makeExercise({ format: 'code_writing', codeLanguage: 'go' }),
    evaluation: {
      outcome: 'correct',
      scorePercent: 90,
      passed: true,
      verificationMethod: 'ai_advisory_unexecuted',
      feedbackSummary: 'Looks solid (not executed)',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'E',
      referenceSolution: 'R',
      evaluatedAt: nowIso,
    },
    assistanceLevel: 'independent',
    attemptId: 'att-unexec',
  });
  assert.equal(unexecSpec.sourceType, 'exercise');
  assert.equal(unexecSpec.verificationType, 'ai_rubric');
  assert.ok(unexecSpec.summary.includes('code not executed'));
});

test('sanitizeExerciseForLearner and sanitizePracticeSessionForClient strip all server-only answer keys before submission', () => {
  const fullExercise = makeExercise({
    format: 'multiple_choice',
    options: [
      { id: 'A', label: 'Scoped per request' },
      { id: 'B', label: 'Singleton captures scoped' },
      { id: 'C', label: 'Transient shares state' },
    ],
    correctOptionIds: ['B'],
    expectedNumericValue: 42,
    numericTolerance: 0.5,
    sandboxTestCode: 'assert.strictEqual(solve(), 42);',
  });

  const beforeSubmit = sanitizeExerciseForLearner(fullExercise, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  })!;

  const serialized = JSON.stringify(beforeSubmit);
  assert.equal('correctOptionIds' in beforeSubmit, false);
  assert.equal('expectedAnswer' in beforeSubmit, false);
  assert.equal('rubricCriteria' in beforeSubmit, false);
  assert.equal('referenceSolution' in beforeSubmit, false);
  assert.equal('explanation' in beforeSubmit, false);
  assert.equal('sandboxTestCode' in beforeSubmit, false);
  assert.equal('expectedNumericValue' in beforeSubmit, false);
  assert.equal(beforeSubmit.workedSolution, undefined);
  assert.equal(beforeSubmit.revealedHints.length, 0);
  assert.equal(beforeSubmit.totalHintsAvailable, 2);
  assert.equal(serialized.includes('IServiceScopeFactory'), false);
  assert.equal(serialized.includes('assert.strictEqual'), false);

  // Hint 1 revealed exposes only hint 1, still hides answer key
  const afterHint1 = sanitizeExerciseForLearner(fullExercise, {
    currentHintIndex: 1,
    workedSolutionRevealed: false,
    submitted: false,
  })!;
  assert.equal(afterHint1.revealedHints.length, 1);
  assert.equal(afterHint1.revealedHints[0].level, 1);
  assert.equal(afterHint1.workedSolution, undefined);

  // Worked solution revealed exposes referenceSolution + explanation ONLY
  const afterWorked = sanitizeExerciseForLearner(fullExercise, {
    currentHintIndex: 1,
    workedSolutionRevealed: true,
    submitted: false,
  })!;
  assert.ok(afterWorked.workedSolution);
  assert.equal(
    afterWorked.workedSolution.referenceSolution,
    fullExercise.referenceSolution
  );
  assert.equal('correctOptionIds' in afterWorked, false);
  assert.equal('sandboxTestCode' in afterWorked, false);

  const session: PracticeSession = {
    id: 'psess-sec',
    userId: 'u1',
    learningPathId: 'lp1',
    moduleId: 'm1',
    lessonId: 'l1',
    competencyId: 'c1',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    status: 'active',
    currentMode: 'application',
    currentDifficulty: 'Intermediate',
    currentAssistanceLevel: 'independent',
    currentHintIndex: 0,
    workedSolutionRevealedForCurrent: false,
    currentExerciseSubmitted: false,
    currentExercise: fullExercise,
    attempts: [],
    recentFingerprints: ['fp-1'],
    version: 1,
    processedRequestIds: ['req-secret'],
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
  };

  const sanitizedSession = sanitizePracticeSessionForClient(session);
  assert.equal('recentFingerprints' in sanitizedSession, false);
  assert.equal('processedRequestIds' in sanitizedSession, false);
  assert.equal(sanitizedSession.currentExercise?.workedSolution, undefined);
});

test('assistance classification, fingerprint deduplication, and transfer novelty detection behave deterministically', () => {
  assert.equal(
    classifyPracticeAssistance({ hintsRevealedCount: 0, workedSolutionViewed: false }),
    'independent'
  );
  assert.equal(
    classifyPracticeAssistance({ hintsRevealedCount: 1, workedSolutionViewed: false }),
    'small_hint'
  );
  assert.equal(
    classifyPracticeAssistance({ hintsRevealedCount: 2, workedSolutionViewed: false }),
    'substantial_assistance'
  );
  assert.equal(
    classifyPracticeAssistance({ hintsRevealedCount: 0, workedSolutionViewed: true }),
    'worked_solution'
  );

  const fp = computeExerciseFingerprint({
    format: 'scenario',
    mode: 'transfer',
    title: 'Multi-Region Cache Invalidation',
    prompt: 'Design an invalidation policy when regional replicas lag by 400ms.',
  });
  assert.equal(
    isPracticeExerciseDistinctFromRecent({
      candidatePrompt: 'Design an invalidation policy when regional replicas lag by 400ms.',
      candidateFingerprint: fp,
      recentPrompts: [],
      recentFingerprints: [fp],
    }),
    false
  );

  assert.equal(
    isPracticeExerciseNovelForTransfer({
      candidatePrompt:
        'Explain why injecting a Scoped DbContext into a Singleton service causes captive dependency errors in ASP.NET Core.',
      lessonTitle: 'Dependency Injection Lifetimes',
      lessonExcerptText:
        'Injecting a Scoped DbContext into a Singleton service causes captive dependency errors in ASP.NET Core.',
      recentPrompts: [],
    }),
    false
  );

  assert.equal(
    isPracticeExerciseNovelForTransfer({
      candidatePrompt:
        'A hospital telemetry pipeline maintains a process-wide HL7 router while opening per-patient audit transactions. Diagnose how lifetime capture leaks clinical records across wards.',
      candidateScenario:
        'Hospital clinical telemetry pipeline with long-lived router and per-patient transactional writers.',
      lessonTitle: 'Dependency Injection Lifetimes',
      lessonExcerptText:
        'Injecting a Scoped DbContext into a Singleton service causes captive dependency errors in ASP.NET Core.',
      recentPrompts: [],
    }),
    true
  );
});
