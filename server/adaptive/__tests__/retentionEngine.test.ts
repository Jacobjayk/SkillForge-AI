import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Competency,
  CompetencyEvidence,
  KnowledgeGap,
  LearningPath,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeExerciseFull,
  RetentionRevisionSession,
  ReviewSchedule,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { FileLearningRepository } from '../../data/repository';
import {
  createDefaultDimensionScores,
  evaluateCompetencyTransition,
} from '../../../src/utils/progression';
import {
  buildRetentionPlan,
  buildRevisionSessionSlots,
  interleaveCompetencyOrder,
  mapRevisionAttemptToEvidenceSpec,
  resolveSubjectAdapter,
  RetentionEngineError,
  sanitizeRetentionRevisionSessionForClient,
  selectRetentionFormatsForSubject,
} from '../retentionEngine';

const NOW = '2026-11-27T12:00:00.000Z';

function makeCompetency(overrides: Partial<Competency> = {}): Competency {
  return {
    id: 'comp-1',
    learningPathId: 'path-1',
    code: 'COMP-1',
    title: 'Dependency Injection & Service Lifetimes',
    description: 'Configure scoped, transient, and singleton lifetimes safely.',
    status: 'demonstrated_independently',
    confidenceScore: 82,
    lastEvaluatedAt: '2026-11-01T12:00:00.000Z',
    dimensionScores: {
      ...createDefaultDimensionScores(75),
      knowledge_retention: 80,
      transfer_unfamiliar: 78,
    },
    independentDemonstrationsCount: 2,
    retentionFailureStreak: 0,
    ...overrides,
  };
}

function makePath(overrides: Partial<LearningPath> = {}): LearningPath {
  return {
    id: 'path-1',
    userId: 'user-1',
    goalId: 'goal-1',
    title: 'ASP.NET Core Architecture',
    subject: 'C# & ASP.NET Core',
    overallObjective: 'Build scalable web services',
    startingProficiency: 'Intermediate',
    desiredProficiency: 'Production',
    suggestedDurationWeeks: 6,
    status: 'active',
    approvedAt: '2026-10-01T12:00:00.000Z',
    prerequisites: [],
    completionCriteria: ['Ship API service'],
    projects: [],
    createdAt: '2026-10-01T12:00:00.000Z',
    updatedAt: '2026-11-01T12:00:00.000Z',
    milestones: [
      {
        id: 'ms-1',
        learningPathId: 'path-1',
        title: 'Foundations',
        outcome: 'Core architecture',
        completionCriteria: ['Master DI and pipeline'],
        estimatedHours: 8,
        orderIndex: 1,
        modules: [
          {
            id: 'mod-1',
            milestoneId: 'ms-1',
            title: 'Service Lifetimes',
            rationale: 'DI fundamentals',
            orderIndex: 1,
            estimatedMinutes: 45,
            format: 'coding_and_debugging',
            competencyIds: ['comp-1'],
            lessons: [],
            practicalAssignment: {
              id: 'pa-1',
              title: 'Audit DI scopes',
              scenario: 'Billing service',
              deliverables: ['Fix captive scope'],
              acceptanceCriteria: ['Uses IServiceScopeFactory'],
            },
          },
          {
            id: 'mod-2',
            milestoneId: 'ms-1',
            title: 'Middleware & Routing',
            rationale: 'HTTP pipeline',
            orderIndex: 2,
            estimatedMinutes: 45,
            format: 'coding_and_debugging',
            competencyIds: ['comp-2'],
            lessons: [],
            practicalAssignment: {
              id: 'pa-2',
              title: 'Order middleware',
              scenario: 'Gateway pipeline',
              deliverables: ['Auth before endpoints'],
              acceptanceCriteria: ['Short-circuits unauthorized traffic'],
            },
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeSchedule(overrides: Partial<ReviewSchedule> = {}): ReviewSchedule {
  return {
    id: 'sched-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    competencyId: 'comp-1',
    competencyCode: 'COMP-1',
    competencyTitle: 'Dependency Injection & Service Lifetimes',
    moduleId: 'mod-1',
    intervalDays: 6,
    easeFactor: 2.5,
    repetitions: 2,
    lastReviewedAt: '2026-11-10T12:00:00.000Z',
    nextDueAt: '2026-11-20T12:00:00.000Z',
    lastScore: 84,
    retentionFailureCount: 0,
    preferredFormat: 'applied_scenario',
    createdAt: '2026-11-01T12:00:00.000Z',
    updatedAt: '2026-11-10T12:00:00.000Z',
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    user: {
      id: 'user-1',
      email: 'learner@skillforge.ai',
      displayName: 'Test Learner',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: NOW,
    },
    profile: {
      id: 'prof-1',
      userId: 'user-1',
      experienceLevel: 'intermediate',
      primaryRole: 'Backend Engineer',
      weeklyHoursAvailable: 6,
      preferredApproach: 'hands_on_first',
      currentStreakDays: 3,
      lastActiveDate: '2026-11-27',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: NOW,
    },
    learningPaths: [makePath()],
    competencies: [
      makeCompetency(),
      makeCompetency({
        id: 'comp-2',
        code: 'COMP-2',
        title: 'Middleware Ordering',
        status: 'practising',
        confidenceScore: 68,
      }),
    ],
    competencyEvidence: [
      {
        id: 'ev-1',
        userId: 'user-1',
        sourceId: 'assess-1',
        competencyId: 'comp-1',
        sourceType: 'assessment',
        verificationType: 'ai_rubric',
        assisted: false,
        score: 85,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'Initial independent assessment',
        createdAt: '2026-11-10T12:00:00.000Z',
      },
      {
        id: 'ev-2',
        userId: 'user-1',
        sourceId: 'assess-2',
        competencyId: 'comp-2',
        sourceType: 'assessment',
        verificationType: 'ai_rubric',
        assisted: false,
        score: 80,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'Recent middleware check',
        createdAt: '2026-11-26T12:00:00.000Z',
      },
    ],
    progressRecords: [],
    assessments: [],
    assessmentResults: [],
    knowledgeGaps: [],
    bookmarks: [],
    reviewSchedules: [
      makeSchedule(),
      makeSchedule({
        id: 'sched-2',
        competencyId: 'comp-2',
        competencyCode: 'COMP-2',
        competencyTitle: 'Middleware Ordering',
        moduleId: 'mod-2',
        nextDueAt: '2026-12-04T12:00:00.000Z',
        lastReviewedAt: '2026-11-26T12:00:00.000Z',
      }),
    ],
    reviewAttempts: [],
    labSubmissions: [],
    conversations: [],
    knowledgeNodes: [],
    misconceptions: [],
    recommendations: [],
    storageNotice: {
      engine: 'Local File Store',
      postgresqlReady: false,
      message: 'test',
    },
    ...overrides,
  };
}

test('buildRetentionPlan prioritizes overdue, stale, misconception-active, and needs_reassessment items accurately', () => {
  const staleEvidence: CompetencyEvidence[] = [
    {
      id: 'ev-old',
      userId: 'user-1',
      sourceId: 'assess-old',
      competencyId: 'comp-1',
      sourceType: 'assessment',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 90,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      summary: 'Old assessment',
      createdAt: '2026-08-01T12:00:00.000Z',
    },
    {
      id: 'ev-fail-1',
      userId: 'user-1',
      sourceId: 'ret-fail-1',
      competencyId: 'comp-1',
      sourceType: 'retention_review',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 48,
      passed: false,
      evidenceScope: 'mixed_or_practical',
      summary: 'Missed recall 1',
      createdAt: '2026-11-18T12:00:00.000Z',
    },
    {
      id: 'ev-fail-2',
      userId: 'user-1',
      sourceId: 'ret-fail-2',
      competencyId: 'comp-1',
      sourceType: 'retention_review',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 52,
      passed: false,
      evidenceScope: 'mixed_or_practical',
      summary: 'Missed recall 2',
      createdAt: '2026-11-22T12:00:00.000Z',
    },
  ];

  const activeMisconception: PersistedMisconceptionRecord = {
    id: 'misc-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    competencyId: 'comp-1',
    label: 'Captive Dependency Confusion',
    description: 'Confused Singleton and Scoped disposal lifetimes',
    severity: 'high',
    status: 'open',
    lifecycleStage: 'active',
    occurrenceCount: 2,
    detectedAt: '2026-11-18T12:00:00.000Z',
    lastUpdatedAt: '2026-11-22T12:00:00.000Z',
  };

  const openGap: KnowledgeGap = {
    id: 'gap-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    competencyId: 'comp-1',
    topic: 'Retention Review: Service Lifetimes',
    description: 'Needs independent verification under concurrent load',
    severity: 'high',
    recommendedAction: 'Take formal retention reassessment',
    resolved: false,
    createdAt: '2026-11-22T12:00:00.000Z',
  };

  const snap = makeSnapshot({
    competencies: [
      makeCompetency({
        id: 'comp-1',
        retentionFailureStreak: 2,
      }),
      makeCompetency({
        id: 'comp-2',
        code: 'COMP-2',
        title: 'Middleware Ordering',
        status: 'demonstrated_independently',
        confidenceScore: 84,
      }),
    ],
    competencyEvidence: [
      ...staleEvidence,
      {
        id: 'ev-comp2-fresh',
        userId: 'user-1',
        sourceId: 'assess-comp2-fresh',
        competencyId: 'comp-2',
        sourceType: 'assessment',
        verificationType: 'ai_rubric',
        assisted: false,
        score: 88,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'Fresh middleware pass',
        createdAt: '2026-11-26T12:00:00.000Z',
      },
    ],
    misconceptions: [activeMisconception],
    knowledgeGaps: [openGap],
    reviewSchedules: [
      makeSchedule({
        id: 'sched-1',
        nextDueAt: '2026-11-15T12:00:00.000Z',
        lastScore: 52,
        retentionFailureCount: 2,
      }),
      makeSchedule({
        id: 'sched-2',
        competencyId: 'comp-2',
        competencyCode: 'COMP-2',
        competencyTitle: 'Middleware Ordering',
        moduleId: 'mod-2',
        nextDueAt: '2026-12-05T12:00:00.000Z',
      }),
    ],
  });

  const plan = buildRetentionPlan(snap, { nowIso: NOW });
  assert.equal(plan.items.length, 2);
  assert.equal(plan.items[0].competencyId, 'comp-1');
  assert.equal(plan.items[0].urgency, 'critical');
  assert.equal(plan.items[0].requiresFormalReassessment, true);
  assert.equal(plan.items[0].recommendedWorkflow, 'targeted_reassessment');
  assert.equal(plan.items[0].recommendedKind, 'formal_retention_assessment');
  assert.equal(plan.items[0].activeMisconceptionsCount, 1);
  assert.equal(plan.items[0].openGapsCount, 1);

  assert.equal(plan.items[1].competencyId, 'comp-2');
  assert.equal(plan.items[1].recommendedKind, 'ordinary_revision_exercise');

  assert.equal(plan.overdueItems.length, 1);
  assert.equal(plan.targetedReassessmentItems.length, 1);
  assert.equal(plan.interleavedPlans.length, 1);
  assert.deepEqual(plan.interleavedPlans[0].competencyIds, ['comp-1', 'comp-2']);
});

test('selectRetentionFormatsForSubject blocks programming formats on non-programming domains', () => {
  const econAdapter = resolveSubjectAdapter(
    'Microeconomics & Monetary Policy'
  );
  assert.equal(econAdapter.isProgrammingDomain, false);

  const formats = selectRetentionFormatsForSubject({
    adapter: econAdapter,
    preferredFormats: ['code_writing', 'debugging', 'scenario'],
    count: 5,
  });

  assert.ok(!formats.includes('code_writing'));
  assert.ok(!formats.includes('debugging'));
  assert.ok(formats.includes('scenario'));
});

test('interleaveCompetencyOrder avoids adjacent competencies from the same module when alternatives exist', () => {
  const snap = makeSnapshot();
  const base = buildRetentionPlan(snap, { nowIso: NOW }).items;
  const itemMod1A = { ...base[0], scheduleId: 's1', competencyId: 'c1', moduleId: 'mod-A' };
  const itemMod1B = { ...base[0], scheduleId: 's2', competencyId: 'c2', moduleId: 'mod-A' };
  const itemMod2 = { ...base[1], scheduleId: 's3', competencyId: 'c3', moduleId: 'mod-B' };

  const ordered = interleaveCompetencyOrder([itemMod1A, itemMod1B, itemMod2]);
  assert.equal(ordered[0].competencyId, 'c1');
  assert.equal(ordered[1].competencyId, 'c3');
  assert.equal(ordered[2].competencyId, 'c2');
});

test('buildRevisionSessionSlots rejects cross-path competencies and generates distinct slots across competencies & formats', () => {
  const snap = makeSnapshot();
  assert.throws(
    () =>
      buildRevisionSessionSlots({
        snapshot: snap,
        learningPathId: 'path-1',
        workflowMode: 'interleaved_revision',
        competencyIds: ['nonexistent-comp'],
      }),
    (err: unknown) =>
      err instanceof RetentionEngineError && err.code === 'COMPETENCY_OUT_OF_PATH'
  );

  const planned = buildRevisionSessionSlots({
    snapshot: snap,
    learningPathId: 'path-1',
    workflowMode: 'interleaved_revision',
    targetItemCount: 2,
    nowIso: NOW,
  });

  assert.equal(planned.slots.length, 2);
  assert.notEqual(planned.slots[0].competencyId, planned.slots[1].competencyId);
  assert.notEqual(planned.slots[0].format, planned.slots[1].format);
});

test('sanitizeRetentionRevisionSessionForClient strips all answer keys, rubrics, unrevealed hints, and test code', () => {
  const secretExercise: PracticeExerciseFull = {
    id: 'ex-secret-1',
    mode: 'retention',
    difficulty: 'Intermediate',
    format: 'multiple_choice',
    title: 'Scope Validation Check',
    prompt: 'Which configuration fails fast on startup when a captive dependency exists?',
    instructions: ['Select one'],
    estimatedMinutes: 3,
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'COMP-1',
    targetCompetencyTitle: 'Dependency Injection',
    selectionRationale: 'Retention check',
    patternFingerprint: 'fp-1',
    options: [
      { id: 'A', label: 'ValidateScopes = true' },
      { id: 'B', label: 'IgnoreScopes = true' },
    ],
    hints: [
      {
        level: 1,
        assistanceLevel: 'small_hint',
        prompt: 'UNREVEALED_HINT_SECRET',
        guidance: 'UNREVEALED_GUIDANCE_SECRET',
      },
    ],
    correctOptionIds: ['A'],
    expectedNumericValue: 99,
    numericTolerance: 0.1,
    expectedAnswer: 'ANSWER_KEY_SECRET',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'RUBRIC_SECRET',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'PARTIAL_SECRET',
    referenceSolution: 'REF_SOLUTION_SECRET',
    explanation: 'EXPLANATION_SECRET',
    sandboxTestCode: 'SANDBOX_SECRET',
    generatedByModel: 'gemini-3.1-pro',
    generatedAt: NOW,
  };

  const session: RetentionRevisionSession = {
    id: 'ret-sess-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    learningPathTitle: 'ASP.NET Core Architecture',
    subject: 'C# & ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    title: 'Spaced Revision',
    workflowMode: 'spaced_practice',
    sessionCategory: 'ordinary_revision_exercise',
    status: 'active',
    currentSlotIndex: 0,
    slots: [
      {
        slotIndex: 0,
        competencyId: 'comp-1',
        competencyCode: 'COMP-1',
        competencyTitle: 'Dependency Injection',
        format: 'multiple_choice',
        difficulty: 'Intermediate',
        retrievalFocus: 'spaced_recall',
        exercise: secretExercise,
        hintsRevealedCount: 0,
        workedSolutionRevealed: false,
        submitted: false,
      },
    ],
    attempts: [],
    recentFingerprints: ['fp-1'],
    version: 1,
    processedRequestIds: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const sanitized = JSON.stringify(
    sanitizeRetentionRevisionSessionForClient(session)
  );
  assert.ok(!sanitized.includes('ANSWER_KEY_SECRET'));
  assert.ok(!sanitized.includes('RUBRIC_SECRET'));
  assert.ok(!sanitized.includes('REF_SOLUTION_SECRET'));
  assert.ok(!sanitized.includes('SANDBOX_SECRET'));
  assert.ok(!sanitized.includes('UNREVEALED_HINT_SECRET'));
  assert.ok(!sanitized.includes('correctOptionIds'));
  assert.ok(!sanitized.includes('expectedNumericValue'));
});

test('Phase 4.0 anti-single-recall mastery safeguard: single successful ordinary revision recall NEVER promotes to mastered', async () => {
  const spec = mapRevisionAttemptToEvidenceSpec({
    slot: {
      slotIndex: 0,
      competencyId: 'comp-1',
      competencyCode: 'COMP-1',
      competencyTitle: 'Dependency Injection',
      format: 'scenario',
      difficulty: 'Intermediate',
      retrievalFocus: 'spaced_recall',
      exercise: null,
      hintsRevealedCount: 0,
      workedSolutionRevealed: false,
      submitted: false,
    },
    exercise: {
      id: 'ex-1',
      mode: 'retention',
      difficulty: 'Intermediate',
      format: 'scenario',
      title: 'Scope Check',
      prompt: 'Prompt',
      instructions: [],
      estimatedMinutes: 4,
      targetCompetencyId: 'comp-1',
      targetCompetencyCode: 'COMP-1',
      targetCompetencyTitle: 'Dependency Injection',
      selectionRationale: 'Test',
      patternFingerprint: 'fp-1',
      hints: [],
      expectedAnswer: 'Expected',
      rubricCriteria: [],
      partialCreditGuidance: 'None',
      referenceSolution: 'Ref',
      explanation: 'Exp',
      generatedByModel: 'gemini',
      generatedAt: NOW,
    },
    evaluation: {
      outcome: 'correct',
      scorePercent: 95,
      passed: true,
      verificationMethod: 'ai_rubric',
      feedbackSummary: 'Accurate',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'Exp',
      referenceSolution: 'Ref',
      evaluatedAt: NOW,
    },
    assistanceLevel: 'independent',
  });

  // Must always map to formative 'exercise', NEVER formal 'retention_review'
  assert.equal(spec.shouldRecord, true);
  assert.equal(spec.sourceType, 'exercise');

  // Verify on fresh not_started/practising competency that 1 recall cannot jump to mastered
  const transition = evaluateCompetencyTransition(
    makeCompetency({
      status: 'practising',
      confidenceScore: 45,
      independentDemonstrationsCount: 0,
    }),
    {
      sourceType: spec.sourceType,
      assisted: spec.assisted,
      score: spec.score,
      passed: spec.passed,
      evidenceScope: spec.evidenceScope,
      dimensions: {
        [spec.dimension]: spec.score,
      },
    }
  );

  assert.notEqual(transition.newStatus, 'mastered');

  // Also test repository-level recordRetentionReview and recordRevisionItemAttempt cannot award mastery from 1 recall
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'skillforge-retention-safeguard-')
  );
  const tmpFile = path.join(tmpDir, 'workspace.json');
  try {
    const repo = new FileLearningRepository(tmpFile, { id: 'user-safeguard' });
    const snap = await repo.getSnapshot();
    const targetComp = snap.competencies[0];
    const targetSched = snap.reviewSchedules[0];
    const activePath = snap.learningPaths[0];
    assert.ok(targetComp && targetSched && activePath);

    const outcome = await repo.recordRetentionReview({
      scheduleId: targetSched.id,
      format: 'applied_scenario',
      prompt: 'Explain invariant from memory',
      learnerAnswer: 'Detailed unaided explanation',
      scorePercent: 98,
      passed: true,
      assisted: false,
      feedback: 'Strong recall',
      criteriaMet: ['Core mechanism'],
      criteriaMissed: [],
      dimensions: {
        knowledge_retention: 98,
        conceptual_understanding: 98,
      },
    });

    assert.notEqual(outcome.competency.status, 'mastered');
    assert.equal(outcome.evidence.sourceType, 'retention_review');

    // Ordinary revision exercise session MUST record sourceType 'exercise', never 'retention_review', and never grant mastery
    const freshComp = snap.competencies[1] ?? targetComp;
    await repo.createRetentionRevisionSession({
      id: 'ret-sess-safeguard',
      userId: snap.user.id,
      learningPathId: activePath.id,
      learningPathTitle: activePath.title,
      subject: activePath.subject,
      instructionalFormat: 'coding_and_debugging',
      title: 'Ordinary Revision Safeguard Check',
      workflowMode: 'spaced_practice',
      sessionCategory: 'ordinary_revision_exercise',
      status: 'active',
      currentSlotIndex: 0,
      slots: [
        {
          slotIndex: 0,
          competencyId: freshComp.id,
          competencyCode: freshComp.code,
          competencyTitle: freshComp.title,
          format: 'scenario',
          difficulty: 'Intermediate',
          retrievalFocus: 'spaced_recall',
          exercise: {
            id: 'ex-safeguard',
            mode: 'retention',
            difficulty: 'Intermediate',
            format: 'scenario',
            title: 'Scenario Retrieval',
            prompt: 'Explain scope lifetime constraints cleanly.',
            instructions: ['Answer unaided.'],
            estimatedMinutes: 3,
            targetCompetencyId: freshComp.id,
            targetCompetencyCode: freshComp.code,
            targetCompetencyTitle: freshComp.title,
            selectionRationale: 'Safeguard check',
            patternFingerprint: 'fp-safeguard',
            hints: [],
            expectedAnswer: 'Isolate per-unit scope.',
            rubricCriteria: [],
            partialCreditGuidance: 'None',
            referenceSolution: 'Use IServiceScopeFactory',
            explanation: 'Avoids captive dependencies.',
            generatedByModel: 'gemini',
            generatedAt: NOW,
          },
          hintsRevealedCount: 0,
          workedSolutionRevealed: false,
          submitted: false,
        },
      ],
      attempts: [],
      recentFingerprints: [],
      version: 1,
      processedRequestIds: [],
      createdAt: NOW,
      updatedAt: NOW,
    });

    const revOutcome = await repo.recordRevisionItemAttempt({
      sessionId: 'ret-sess-safeguard',
      slotIndex: 0,
      submission: { textResponse: 'Isolate per-operation scopes with IServiceScopeFactory.' },
      evaluation: {
        outcome: 'correct',
        scorePercent: 99,
        passed: true,
        verificationMethod: 'ai_rubric',
        feedbackSummary: 'Accurate',
        criterionResults: [],
        reasoningGaps: [],
        detectedMisconceptions: [],
        suggestedNextSteps: [],
        explanation: 'Avoids captive dependencies.',
        referenceSolution: 'Use IServiceScopeFactory',
        evaluatedAt: NOW,
      },
      assistanceLevel: 'independent',
      expectedVersion: 1,
      clientRequestId: 'req-safeguard-1',
      nowIso: NOW,
    });

    assert.equal(revOutcome.evidence?.sourceType, 'exercise');
    assert.notEqual(revOutcome.competency?.status, 'mastered');
  } finally {
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 50,
    });
  }
});
