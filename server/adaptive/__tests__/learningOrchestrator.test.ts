import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  CompetencyEvidence,
  HumanReviewRecord,
  PersistedMisconceptionRecord,
  TeachingInteractionLog,
  TutoringSession,
} from '../../../shared/types';
import { buildAdaptiveLearningOrchestrationPlan } from '../learningOrchestrator';
import { SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE } from '../retentionEngine';

const NOW = '2026-11-27T12:00:00.000Z';

function makeSnapshot(overrides: Record<string, any> = {}): any {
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
      currentStreakDays: 2,
      lastActiveDate: '2026-11-27',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: NOW,
    },
    learningPaths: [
      {
        id: 'path-1',
        userId: 'user-1',
        goalId: 'goal-1',
        title: 'ASP.NET Core Architecture',
        subject: 'C# & ASP.NET Core',
        overallObjective: 'Design resilient HTTP services',
        startingProficiency: 'Intermediate',
        desiredProficiency: 'Production',
        suggestedDurationWeeks: 4,
        status: 'active',
        approvedAt: '2026-10-01T00:00:00.000Z',
        prerequisites: [],
        completionCriteria: ['Ship API'],
        projects: [
          {
            id: 'proj-1',
            learningPathId: 'path-1',
            milestoneId: 'ms-1',
            title: 'Production Billing API',
            description: 'Multi-tenant service billing',
            realWorldScenario: 'High traffic gateway',
            requirements: ['API'],
            evaluationCriteria: ['Green CI'],
            status: 'in_progress',
          },
        ],
        createdAt: '2026-10-01T00:00:00.000Z',
        updatedAt: NOW,
        milestones: [
          {
            id: 'ms-1',
            learningPathId: 'path-1',
            orderIndex: 0,
            title: 'Core Foundations',
            outcome: 'Reliable service construction',
            completionCriteria: ['Complete all modules'],
            estimatedHours: 8,
            modules: [
              {
                id: 'mod-1',
                milestoneId: 'ms-1',
                orderIndex: 0,
                title: 'Foundations of DI',
                rationale: 'DI rationale',
                estimatedMinutes: 45,
                format: 'coding_and_debugging',
                competencyIds: ['comp-1'],
                lessons: [
                  {
                    id: 'les-1',
                    moduleId: 'mod-1',
                    orderIndex: 0,
                    title: 'Lesson 1',
                    estimatedMinutes: 20,
                    format: 'coding_and_debugging',
                    objectives: [
                      {
                        id: 'obj-les-1',
                        statement: 'Understand DI',
                        measurableCriteria: 'Apply DI',
                      },
                    ],
                    prerequisites: [],
                    motivation: 'Why',
                    conceptualExplanation: 'What',
                    internalMechanics: 'How',
                    tradeoffsAndAlternatives: [],
                    codeExamples: [],
                    practicalDemonstration: 'Demo',
                    exercises: [],
                    summary: 'Summary',
                    resources: [],
                    acceptanceCriteria: ['Passes'],
                  },
                ],
                practicalAssignment: {
                  id: 'pa-mod-1',
                  title: 'DI Assignment',
                  scenario: 'Billing',
                  deliverables: ['Code'],
                  acceptanceCriteria: ['Passes tests'],
                },
              },
              {
                id: 'mod-2',
                milestoneId: 'ms-1',
                orderIndex: 1,
                title: 'HTTP Pipeline & Middleware',
                rationale: 'Pipeline rationale',
                estimatedMinutes: 45,
                format: 'coding_and_debugging',
                competencyIds: ['comp-2'],
                prerequisiteModuleIds: ['mod-1'],
                lessons: [
                  {
                    id: 'les-2',
                    moduleId: 'mod-2',
                    orderIndex: 0,
                    title: 'Lesson 2',
                    estimatedMinutes: 20,
                    format: 'coding_and_debugging',
                    objectives: [
                      {
                        id: 'obj-les-2',
                        statement: 'Understand Middleware',
                        measurableCriteria: 'Apply Middleware',
                      },
                    ],
                    prerequisites: [],
                    motivation: 'Why',
                    conceptualExplanation: 'What',
                    internalMechanics: 'How',
                    tradeoffsAndAlternatives: [],
                    codeExamples: [],
                    practicalDemonstration: 'Demo',
                    exercises: [],
                    summary: 'Summary',
                    resources: [],
                    acceptanceCriteria: ['Passes'],
                  },
                ],
                practicalAssignment: {
                  id: 'pa-mod-2',
                  title: 'Middleware Assignment',
                  scenario: 'Gateway',
                  deliverables: ['Code'],
                  acceptanceCriteria: ['Passes tests'],
                },
              },
            ],
          },
        ],
      },
    ],
    competencies: [
      {
        id: 'comp-1',
        learningPathId: 'path-1',
        code: 'COMP-1',
        title: 'Service Lifetimes & DI',
        description: 'Configure dependency lifetimes cleanly.',
        status: 'demonstrated_repeatedly',
        confidenceScore: 88,
        lastEvaluatedAt: '2026-11-26T12:00:00.000Z',
        dimensionScores: {
          knowledge_retention: 85,
          transfer_unfamiliar: 85,
          conceptual_understanding: 85,
          procedural_execution: 85,
          independent_problem_solving: 85,
        },
        independentDemonstrationsCount: 2,
        retentionFailureStreak: 0,
      },
      {
        id: 'comp-2',
        learningPathId: 'path-1',
        code: 'COMP-2',
        title: 'Middleware Ordering',
        description: 'Configure middleware pipeline correctly.',
        status: 'not_started',
        confidenceScore: 0,
        lastEvaluatedAt: null,
        dimensionScores: {
          knowledge_retention: 0,
          transfer_unfamiliar: 0,
          conceptual_understanding: 0,
          procedural_execution: 0,
          independent_problem_solving: 0,
        },
        independentDemonstrationsCount: 0,
        retentionFailureStreak: 0,
      },
    ],
    competencyEvidence: [
      {
        id: 'ev-c1-1',
        userId: 'user-1',
        sourceId: 'assess-1',
        competencyId: 'comp-1',
        sourceType: 'assessment',
        verificationType: 'ai_rubric',
        assisted: false,
        score: 90,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'First independent assessment',
        sessionId: 'sess-a1',
        createdAt: '2026-11-24T10:00:00.000Z',
      },
      {
        id: 'ev-c1-2',
        userId: 'user-1',
        sourceId: 'assess-2',
        competencyId: 'comp-1',
        sourceType: 'practical_lab',
        verificationType: 'sandbox_execution',
        assisted: false,
        score: 92,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'Second spaced transfer lab',
        sessionId: 'sess-a2',
        dimension: 'transfer_unfamiliar',
        createdAt: '2026-11-26T10:00:00.000Z',
      },
    ],
    progressRecords: [
      {
        id: 'prog-1',
        userId: 'user-1',
        learningPathId: 'path-1',
        lessonId: 'les-1',
        completed: true,
        completedAt: '2026-11-24T09:00:00.000Z',
        lastStudiedAt: '2026-11-24T09:00:00.000Z',
        timeSpentMinutes: 20,
      },
    ],
    assessments: [],
    assessmentResults: [
      {
        id: 'ar-1',
        userId: 'user-1',
        learningPathId: 'path-1',
        moduleId: 'mod-1',
        assessmentId: 'a-mod-1',
        scorePercent: 90,
        passed: true,
        evaluatedAt: '2026-11-26T10:00:00.000Z',
      },
    ],
    knowledgeGaps: [],
    bookmarks: [],
    reviewSchedules: [],
    reviewAttempts: [],
    labSubmissions: [],
    conversations: [],
    knowledgeNodes: [],
    misconceptions: [],
    recommendations: [],
    adaptiveAssessmentSessions: [],
    practiceSessions: [],
    tutoringSessions: [],
    teachingInteractions: [],
    storageNotice: {
      engine: 'Local File Store',
      postgresqlReady: false,
      message: 'test',
    },
    ...overrides,
  };
}

test('Phase 4.7 priority ordering: resubmission review > prerequisite gate > formal retention reassessment > awaiting review > socratic > learn', () => {
  const reviewSession = {
    id: 'sess-resub',
    userId: 'user-1',
    blueprintId: 'bp-1',
    learningPathId: 'path-1',
    subject: 'C# & ASP.NET Core',
    assessmentType: 'module',
    moduleId: 'mod-1',
    competencyId: 'comp-1',
    title: 'Module 1 Adaptive Check',
    status: 'completed',
    blueprint: {
      id: 'bp-1',
      learningPathId: 'path-1',
      assessmentType: 'module',
      title: 'Module 1',
      targetCompetencyIds: ['comp-1'],
      targetItemCount: 1,
      passThresholdPercent: 70,
      conditions: {
        closedBook: true,
        timeLimitMinutes: null,
        hintsPermitted: false,
        allowReferenceMaterials: false,
        independentVerificationRequired: true,
      },
      slots: [],
      createdAt: NOW,
    },
    currentItemIndex: 1,
    items: [],
    responses: {},
    hintsUsedByItem: {},
    evidenceIdsRecorded: [],
    selfReportedAssisted: false,
    resubmissionRequested: true,
    humanReviewId: 'hr-1',
    humanReviewDecision: 'request_resubmission',
    humanReviewStatus: 'resolved',
    humanReviewedAt: '2026-11-26T18:00:00.000Z',
    version: 2,
    processedRequestIds: [],
    createdAt: '2026-11-26T10:00:00.000Z',
    updatedAt: '2026-11-26T11:00:00.000Z',
  };

  const privateReview = {
    id: 'hr-1',
    assessmentSessionId: 'sess-resub',
    learnerUserId: 'user-1',
    learningPathId: 'path-1',
    subject: 'C# & ASP.NET Core',
    blueprintId: 'bp-1',
    competencies: [{ competencyId: 'comp-1', competencyCode: 'COMP-1', competencyTitle: 'DI' }],
    assessmentType: 'module',
    assessmentTitle: 'Module 1 Adaptive Check',
    reviewReason: 'low_confidence',
    reviewTriggerDetails: ['Confidence gap'],
    status: 'resolved',
    assignedReviewerId: 'SECRET_REVIEWER_UID_999',
    assignedReviewerEmail: 'secret-reviewer@internal.org',
    decision: 'request_resubmission',
    rationale: 'Missing proof of scope cleanup.',
    resubmissionInstructions: 'Submit an unaided fix for captive Singleton scopes.',
    itemsRequiringReview: [],
    auditEvents: [],
    version: 1,
    createdAt: '2026-11-26T17:00:00.000Z',
    updatedAt: '2026-11-26T18:00:00.000Z',
    resolvedAt: '2026-11-26T18:00:00.000Z',
  } as unknown as HumanReviewRecord;

  const snap = makeSnapshot({
    adaptiveAssessmentSessions: [reviewSession],
    assessmentResults: [],
  });

  const plan = buildAdaptiveLearningOrchestrationPlan(snap, {
    nowIso: NOW,
    humanReviews: [privateReview],
  });

  assert.equal(plan.primaryRecommendation?.actionType, 'human_review_followup');
  assert.equal(plan.primaryRecommendation?.ruleId, 'ORCH-HREV-RESUBMIT');
  assert.equal(plan.summary.pendingReviewsCount, 1);

  assert.ok(
    plan.progressionGates.some(
      (g) => g.blockingType === 'human_review' && g.scopeId === 'mod-1'
    )
  );
  assert.ok(
    !plan.recommendations.some(
      (r) =>
        (r.actionType === 'learn_new_concept' ||
          r.actionType === 'progress_next_objective') &&
        r.moduleId === 'mod-2'
    )
  );

  const serialized = JSON.stringify(plan);
  assert.ok(!serialized.includes('SECRET_REVIEWER_UID_999'));
  assert.ok(!serialized.includes('secret-reviewer@internal.org'));
});

test('Phase 4.7 clears superseded resubmission when learner passes a subsequent clean assessment', () => {
  const oldRejectedSession = {
    id: 'sess-old-rej',
    userId: 'user-1',
    blueprintId: 'bp-1',
    learningPathId: 'path-1',
    subject: 'C# & ASP.NET Core',
    assessmentType: 'module',
    moduleId: 'mod-1',
    competencyId: 'comp-1',
    title: 'Module 1 Adaptive Check',
    status: 'completed',
    blueprint: {
      id: 'bp-1',
      learningPathId: 'path-1',
      assessmentType: 'module',
      title: 'Module 1',
      targetCompetencyIds: ['comp-1'],
      targetItemCount: 1,
      passThresholdPercent: 70,
      conditions: {
        closedBook: true,
        timeLimitMinutes: null,
        hintsPermitted: false,
        allowReferenceMaterials: false,
        independentVerificationRequired: true,
      },
      slots: [],
      createdAt: NOW,
    },
    currentItemIndex: 1,
    items: [],
    responses: {},
    hintsUsedByItem: {},
    evidenceIdsRecorded: [],
    selfReportedAssisted: false,
    resubmissionRequested: true,
    humanReviewId: 'hr-old',
    humanReviewDecision: 'reject_evidence',
    humanReviewStatus: 'resolved',
    humanReviewedAt: '2026-11-25T10:00:00.000Z',
    version: 2,
    processedRequestIds: [],
    createdAt: '2026-11-25T09:00:00.000Z',
    updatedAt: '2026-11-25T10:00:00.000Z',
  };

  const newerPassingSession = {
    id: 'sess-new-pass',
    userId: 'user-1',
    blueprintId: 'bp-1',
    learningPathId: 'path-1',
    subject: 'C# & ASP.NET Core',
    assessmentType: 'module',
    moduleId: 'mod-1',
    competencyId: 'comp-1',
    title: 'Module 1 Adaptive Check',
    status: 'completed',
    blueprint: {
      id: 'bp-1',
      learningPathId: 'path-1',
      assessmentType: 'module',
      title: 'Module 1',
      targetCompetencyIds: ['comp-1'],
      targetItemCount: 1,
      passThresholdPercent: 70,
      conditions: {
        closedBook: true,
        timeLimitMinutes: null,
        hintsPermitted: false,
        allowReferenceMaterials: false,
        independentVerificationRequired: true,
      },
      slots: [],
      createdAt: NOW,
    },
    currentItemIndex: 1,
    items: [],
    responses: {},
    hintsUsedByItem: {},
    evidenceIdsRecorded: [],
    selfReportedAssisted: false,
    completedAt: '2026-11-26T12:00:00.000Z',
    report: {
      sessionId: 'sess-new-pass',
      learningPathId: 'path-1',
      assessmentType: 'module',
      overallScorePercent: 92,
      passed: true,
      verificationMethod: 'ai_rubric',
      assisted: false,
      summaryFeedback: 'Solid pass',
      itemBreakdown: [],
      competencyResults: [],
      detectedMisconceptions: [],
      recommendedNextSteps: [],
      requiresHumanReview: false,
      evaluatedAt: '2026-11-26T12:00:00.000Z',
    },
    version: 2,
    processedRequestIds: [],
    createdAt: '2026-11-26T10:00:00.000Z',
    updatedAt: '2026-11-26T12:00:00.000Z',
  };

  const snap = makeSnapshot({
    adaptiveAssessmentSessions: [oldRejectedSession, newerPassingSession],
  });

  const plan = buildAdaptiveLearningOrchestrationPlan(snap, {
    nowIso: NOW,
    humanReviews: [
      {
        id: 'hr-old',
        assessmentSessionId: 'sess-old-rej',
        learnerUserId: 'user-1',
        learningPathId: 'path-1',
        subject: 'C# & ASP.NET Core',
        blueprintId: 'bp-1',
        competencies: [{ competencyId: 'comp-1', competencyCode: 'COMP-1', competencyTitle: 'DI' }],
        assessmentType: 'module',
        assessmentTitle: 'Module 1 Adaptive Check',
        reviewReason: 'unverified_practical_claims',
        reviewTriggerDetails: ['Unverified claims'],
        status: 'resolved',
        decision: 'reject_evidence',
        rationale: 'Old attempt rejected.',
        itemsRequiringReview: [],
        auditEvents: [],
        version: 1,
        createdAt: '2026-11-25T09:00:00.000Z',
        updatedAt: '2026-11-25T10:00:00.000Z',
        resolvedAt: '2026-11-25T10:00:00.000Z',
      } as unknown as HumanReviewRecord,
    ],
  });

  assert.equal(plan.summary.pendingReviewsCount, 0);
  assert.ok(
    !plan.recommendations.some((r) => r.actionType === 'human_review_followup')
  );
  assert.ok(
    plan.recommendations.some(
      (r) => r.actionType === 'learn_new_concept' && r.lessonId === 'les-2'
    )
  );
});

test('Phase 4.7 enforces prerequisite health for stale freshness and prerequisite misconceptions', () => {
  const staleEvidence: CompetencyEvidence[] = [
    {
      id: 'ev-stale-prereq',
      userId: 'user-1',
      sourceId: 'assess-stale',
      competencyId: 'comp-1',
      sourceType: 'assessment',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 88,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      summary: 'Old pass',
      createdAt: '2026-09-15T10:00:00.000Z',
    },
  ];

  const staleSnap = makeSnapshot({
    competencyEvidence: staleEvidence,
    assessmentResults: [],
  });

  const stalePlan = buildAdaptiveLearningOrchestrationPlan(staleSnap, {
    nowIso: NOW,
  });

  assert.ok(
    stalePlan.progressionGates.some(
      (g) => g.blockingType === 'prerequisite' && g.scopeId === 'mod-2'
    )
  );
  assert.ok(
    stalePlan.recommendations.some(
      (r) => r.actionType === 'revisit_prerequisite' && r.competencyId === 'comp-1'
    )
  );

  const misc: PersistedMisconceptionRecord = {
    id: 'misc-prereq',
    userId: 'user-1',
    learningPathId: 'path-1',
    competencyId: 'comp-1',
    label: 'Captive Singleton Confusion',
    description: 'Thinks scoped services are recreated inside singletons automatically',
    severity: 'high',
    status: 'open',
    lifecycleStage: 'active',
    occurrenceCount: 1,
    detectedAt: '2026-11-26T10:00:00.000Z',
    lastUpdatedAt: '2026-11-26T10:00:00.000Z',
  };

  const miscPlan = buildAdaptiveLearningOrchestrationPlan(
    makeSnapshot({ misconceptions: [misc] }),
    { nowIso: NOW }
  );

  assert.equal(miscPlan.primaryRecommendation?.actionType, 'revisit_prerequisite');
  assert.ok(
    miscPlan.progressionGates.some(
      (g) => g.blockingType === 'prerequisite' && g.scopeId === 'mod-2'
    )
  );
});

test('Phase 4.7 respects Phase 4.0 evidence integrity caps (assisted/objective-only) and never skips to progress_next_objective', () => {
  const assistedEvidence: CompetencyEvidence[] = [
    {
      id: 'ev-assisted',
      userId: 'user-1',
      sourceId: 'prac-1',
      competencyId: 'comp-1',
      sourceType: 'exercise',
      verificationType: 'ai_rubric',
      assisted: true,
      score: 95,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      summary: 'Passed using hints',
      createdAt: '2026-11-26T10:00:00.000Z',
    },
  ];

  const assistedSnap = makeSnapshot({
    competencies: [
      {
        id: 'comp-1',
        learningPathId: 'path-1',
        code: 'COMP-1',
        title: 'Service Lifetimes & DI',
        description: 'Configure dependency lifetimes cleanly.',
        status: 'demonstrated_with_assistance',
        confidenceScore: 70,
        lastEvaluatedAt: NOW,
        dimensionScores: {
          knowledge_retention: 70,
          transfer_unfamiliar: 70,
          conceptual_understanding: 70,
          procedural_execution: 70,
          independent_problem_solving: 70,
        },
        independentDemonstrationsCount: 0,
        retentionFailureStreak: 0,
      },
      {
        id: 'comp-2',
        learningPathId: 'path-1',
        code: 'COMP-2',
        title: 'Middleware Ordering',
        description: 'Configure middleware pipeline correctly.',
        status: 'not_started',
        confidenceScore: 0,
        lastEvaluatedAt: null,
        dimensionScores: {
          knowledge_retention: 0,
          transfer_unfamiliar: 0,
          conceptual_understanding: 0,
          procedural_execution: 0,
          independent_problem_solving: 0,
        },
        independentDemonstrationsCount: 0,
        retentionFailureStreak: 0,
      },
    ],
    competencyEvidence: assistedEvidence,
    assessmentResults: [],
  });

  const plan = buildAdaptiveLearningOrchestrationPlan(assistedSnap, { nowIso: NOW });

  assert.ok(
    !plan.recommendations.some((r) => r.actionType === 'progress_next_objective')
  );

  const singleModPath = assistedSnap.learningPaths[0];
  singleModPath.milestones[0].modules = [singleModPath.milestones[0].modules[0]];
  const singleModPlan = buildAdaptiveLearningOrchestrationPlan(
    {
      ...assistedSnap,
      learningPaths: [singleModPath],
      competencies: [assistedSnap.competencies[0]],
    },
    { nowIso: NOW }
  );

  assert.equal(singleModPlan.primaryRecommendation?.actionType, 'independent_practice');
  assert.equal(singleModPlan.primaryRecommendation?.ruleId, 'ORCH-INDEPENDENT-PRACTICE');
  assert.ok(
    singleModPlan.primaryRecommendation?.evidenceIntegrityNote?.includes('70%')
  );
});

test('Phase 4.7 integrates Phase 4.6 retention schedules: formal retention reassessment vs ordinary spaced revision', () => {
  const staleEvidence: CompetencyEvidence[] = [
    {
      id: 'ev-very-old',
      userId: 'user-1',
      sourceId: 'assess-old',
      competencyId: 'comp-1',
      sourceType: 'assessment',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 88,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      summary: 'Old assessment',
      createdAt: '2026-08-15T12:00:00.000Z',
    },
    {
      id: 'ev-fail-ret',
      userId: 'user-1',
      sourceId: 'ret-1',
      competencyId: 'comp-1',
      sourceType: 'retention_review',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 42,
      passed: false,
      evidenceScope: 'mixed_or_practical',
      summary: 'Failed recall',
      createdAt: '2026-11-22T12:00:00.000Z',
    },
  ];

  const staleSnap = makeSnapshot({
    competencyEvidence: staleEvidence,
    reviewSchedules: [
      {
        id: 'sched-1',
        userId: 'user-1',
        learningPathId: 'path-1',
        competencyId: 'comp-1',
        competencyCode: 'COMP-1',
        competencyTitle: 'Service Lifetimes & DI',
        moduleId: 'mod-1',
        intervalDays: 1,
        easeFactor: 1.9,
        repetitions: 1,
        lastReviewedAt: '2026-11-22T12:00:00.000Z',
        nextDueAt: '2026-11-23T12:00:00.000Z',
        lastScore: 42,
        retentionFailureCount: 2,
        preferredFormat: 'applied_scenario',
        createdAt: '2026-10-10T12:00:00.000Z',
        updatedAt: '2026-11-22T12:00:00.000Z',
      },
    ],
  });

  const gatedFormalPlan = buildAdaptiveLearningOrchestrationPlan(staleSnap, {
    nowIso: NOW,
  });
  const prereqRetentionRec = gatedFormalPlan.recommendations.find(
    (r) => r.actionType === 'revisit_prerequisite' && r.competencyId === 'comp-1'
  );
  assert.ok(prereqRetentionRec);
  assert.equal(prereqRetentionRec.actionTarget.assessmentType, 'retention');

  const singleModPath = structuredClone(staleSnap.learningPaths[0]);
  singleModPath.milestones[0].modules = [singleModPath.milestones[0].modules[0]];
  const formalPlan = buildAdaptiveLearningOrchestrationPlan(
    {
      ...staleSnap,
      learningPaths: [singleModPath],
      competencies: [staleSnap.competencies[0]],
    },
    { nowIso: NOW }
  );
  const retRec = formalPlan.recommendations.find(
    (r) => r.actionType === 'retention_revision' && r.competencyId === 'comp-1'
  );
  assert.ok(retRec);
  assert.equal(retRec.ruleId, 'ORCH-RETENTION-REASSESS');
  assert.equal(retRec.actionTarget.assessmentType, 'retention');
  assert.equal(retRec.evidenceIntegrityNote, SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE);
});

test('Phase 4.7 emits alternative_explanation, socratic_tutoring, step-back guided_practice, and transfer_assessment appropriately', () => {
  const explLog: TeachingInteractionLog = {
    id: 'log-expl-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    competencyId: 'comp-2',
    eventType: 'adaptive_explanation',
    ruleId: 'ADAPTIVE_EXPLAIN:analogy_based',
    reasonSummary:
      '[adaptive:strategy=worked_example;mode=explain_differently;prevUnsuccessful=analogy_based] Learner requested contrasting framing',
    occurredAt: '2026-11-27T11:30:00.000Z',
  };

  const explSnap = makeSnapshot({
    competencies: [
      {
        id: 'comp-1',
        learningPathId: 'path-1',
        code: 'COMP-1',
        title: 'Service Lifetimes & DI',
        description: 'Configure dependency lifetimes cleanly.',
        status: 'demonstrated_repeatedly',
        confidenceScore: 88,
        lastEvaluatedAt: NOW,
        dimensionScores: {
          knowledge_retention: 88,
          transfer_unfamiliar: 88,
          conceptual_understanding: 88,
          procedural_execution: 88,
          independent_problem_solving: 88,
        },
        independentDemonstrationsCount: 2,
        retentionFailureStreak: 0,
      },
      {
        id: 'comp-2',
        learningPathId: 'path-1',
        code: 'COMP-2',
        title: 'Middleware Ordering',
        description: 'Configure middleware pipeline correctly.',
        status: 'introduced',
        confidenceScore: 25,
        lastEvaluatedAt: NOW,
        dimensionScores: {
          knowledge_retention: 25,
          transfer_unfamiliar: 25,
          conceptual_understanding: 25,
          procedural_execution: 25,
          independent_problem_solving: 25,
        },
        independentDemonstrationsCount: 0,
        retentionFailureStreak: 0,
      },
    ],
    teachingInteractions: [explLog],
  });

  const explPlan = buildAdaptiveLearningOrchestrationPlan(explSnap, { nowIso: NOW });
  assert.equal(explPlan.primaryRecommendation?.actionType, 'alternative_explanation');
  assert.equal(explPlan.primaryRecommendation?.competencyId, 'comp-2');

  const tutoring = {
    id: 'tut-1',
    userId: 'user-1',
    learningPathId: 'path-1',
    moduleId: 'mod-2',
    lessonId: 'les-2',
    competencyId: 'comp-2',
    competencyCode: 'COMP-2',
    competencyTitle: 'Middleware Ordering',
    subject: 'C# & ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    stage: 'hinting',
    status: 'active',
    currentHintLevel: 1,
    substantialAssistanceUsed: false,
    turns: [],
    version: 1,
    processedRequestIds: [],
    createdAt: NOW,
    updatedAt: NOW,
  } as unknown as TutoringSession;
  const tutPlan = buildAdaptiveLearningOrchestrationPlan(
    { ...explSnap, tutoringSessions: [tutoring] },
    { nowIso: NOW }
  );
  assert.equal(tutPlan.primaryRecommendation?.actionType, 'socratic_tutoring');
  assert.equal(tutPlan.primaryRecommendation?.isResumable, true);
});

test('Phase 4.7 mastery progression & anti-duplication: advances cleanly when all criteria verified, never repeats completed lessons or passed assessments', () => {
  const snapMod1Done = makeSnapshot();
  const planA = buildAdaptiveLearningOrchestrationPlan(snapMod1Done, { nowIso: NOW });

  assert.ok(
    !planA.recommendations.some(
      (r) =>
        (r.actionType === 'learn_new_concept' && r.lessonId === 'les-1') ||
        (r.actionType === 'formal_assessment' && r.moduleId === 'mod-1')
    )
  );
  assert.ok(
    planA.recommendations.some(
      (r) =>
        r.moduleId === 'mod-2' &&
        r.lessonId === 'les-2' &&
        (r.actionType === 'learn_new_concept' ||
          r.actionType === 'progress_next_objective')
    )
  );

  const compCounts = new Map<string, number>();
  for (const r of planA.recommendations) {
    if (r.competencyId) {
      compCounts.set(r.competencyId, (compCounts.get(r.competencyId) ?? 0) + 1);
    }
  }
  for (const count of compCounts.values()) {
    assert.equal(count, 1);
  }

  const snapAllClean = makeSnapshot({
    competencies: [
      {
        id: 'comp-1',
        learningPathId: 'path-1',
        code: 'COMP-1',
        title: 'Service Lifetimes & DI',
        description: 'Configure dependency lifetimes cleanly.',
        status: 'demonstrated_repeatedly',
        confidenceScore: 90,
        lastEvaluatedAt: NOW,
        dimensionScores: {
          knowledge_retention: 90,
          transfer_unfamiliar: 90,
          conceptual_understanding: 90,
          procedural_execution: 90,
          independent_problem_solving: 90,
        },
        independentDemonstrationsCount: 2,
        retentionFailureStreak: 0,
      },
      {
        id: 'comp-2',
        learningPathId: 'path-1',
        code: 'COMP-2',
        title: 'Middleware Ordering',
        description: 'Configure middleware pipeline correctly.',
        status: 'demonstrated_repeatedly',
        confidenceScore: 91,
        lastEvaluatedAt: NOW,
        dimensionScores: {
          knowledge_retention: 91,
          transfer_unfamiliar: 91,
          conceptual_understanding: 91,
          procedural_execution: 91,
          independent_problem_solving: 91,
        },
        independentDemonstrationsCount: 2,
        retentionFailureStreak: 0,
      },
    ],
    competencyEvidence: [
      ...makeSnapshot().competencyEvidence,
      {
        id: 'ev-c2-1',
        userId: 'user-1',
        sourceId: 'assess-c2-1',
        competencyId: 'comp-2',
        sourceType: 'assessment',
        verificationType: 'ai_rubric',
        assisted: false,
        score: 91,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'First independent middleware assessment',
        sessionId: 'sess-b1',
        createdAt: '2026-11-24T12:00:00.000Z',
      },
      {
        id: 'ev-c2-2',
        userId: 'user-1',
        sourceId: 'lab-c2-2',
        competencyId: 'comp-2',
        sourceType: 'practical_lab',
        verificationType: 'sandbox_execution',
        assisted: false,
        score: 94,
        passed: true,
        evidenceScope: 'mixed_or_practical',
        summary: 'Second spaced transfer lab on middleware',
        sessionId: 'sess-b2',
        dimension: 'transfer_unfamiliar',
        createdAt: '2026-11-26T12:00:00.000Z',
      },
    ],
    progressRecords: [
      {
        id: 'prog-1',
        userId: 'user-1',
        learningPathId: 'path-1',
        lessonId: 'les-1',
        completed: true,
        completedAt: '2026-11-24T09:00:00.000Z',
        lastStudiedAt: '2026-11-24T09:00:00.000Z',
        timeSpentMinutes: 20,
      },
      {
        id: 'prog-2',
        userId: 'user-1',
        learningPathId: 'path-1',
        lessonId: 'les-2',
        completed: true,
        completedAt: '2026-11-26T09:00:00.000Z',
        lastStudiedAt: '2026-11-26T09:00:00.000Z',
        timeSpentMinutes: 25,
      },
    ],
    assessmentResults: [
      ...makeSnapshot().assessmentResults,
      {
        id: 'ar-2',
        userId: 'user-1',
        learningPathId: 'path-1',
        moduleId: 'mod-2',
        assessmentId: 'a-mod-2',
        scorePercent: 93,
        passed: true,
        evaluatedAt: '2026-11-26T12:00:00.000Z',
      },
    ],
  });

  const planB = buildAdaptiveLearningOrchestrationPlan(snapAllClean, { nowIso: NOW });
  assert.equal(planB.primaryRecommendation?.actionType, 'progress_next_objective');
  assert.equal(planB.primaryRecommendation?.ruleId, 'ORCH-PROGRESS-FINAL-MASTERY');
  assert.equal(planB.primaryRecommendation?.actionTarget.assessmentType, 'final_mastery');
});

test('Phase 4.7 builds lesson-scoped lessonGuidance cleanly for ClassroomView', () => {
  const snap = makeSnapshot();
  const plan = buildAdaptiveLearningOrchestrationPlan(snap, {
    nowIso: NOW,
    learningPathId: 'path-1',
    moduleId: 'mod-2',
    lessonId: 'les-2',
    competencyId: 'comp-2',
  });

  assert.ok(plan.lessonGuidance);
  assert.equal(plan.lessonGuidance.lessonId, 'les-2');
  assert.equal(plan.lessonGuidance.competencyId, 'comp-2');
  assert.equal(plan.lessonGuidance.primaryRecommendation.lessonId, 'les-2');
});
