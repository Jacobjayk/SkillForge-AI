import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AdaptiveAssessmentSession,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  CompetencyEvidence,
  HumanReviewActor,
} from '../../../shared/types';
import { resolveServerPrivileges } from '../../middleware/auth';
import {
  buildHumanReviewFromAssessmentSession,
  HumanReviewError,
  isValidHumanReviewTransition,
  prepareHumanReviewTransition,
} from '../humanReviewService';

function makeBlueprint(
  overrides: Partial<AssessmentBlueprint> = {}
): AssessmentBlueprint {
  const now = '2026-04-05T10:00:00.000Z';
  return {
    id: 'abp-hr-1',
    userId: 'learner-alice',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    isProgrammingDomain: true,
    assessmentType: 'module',
    title: 'DI Lifetimes Module Assessment',
    purpose: 'Verify understanding of Scoped vs Singleton lifetimes.',
    scopeSummary: 'Covers DI lifetimes',
    instructions: ['Complete independently.'],
    sections: [
      {
        id: 'sec-1',
        title: 'Lifetimes',
        objectiveFocus: 'Avoid captive dependencies.',
        itemCount: 3,
        formats: ['short_written', 'multiple_choice', 'code_writing'],
        targetCompetencyIds: ['comp-di'],
        weightPercent: 100,
      },
    ],
    competencies: [
      {
        competencyId: 'comp-di',
        code: 'ASP-DI-01',
        title: 'Dependency Injection Lifetimes',
        weightPercent: 100,
        targetItemCount: 3,
        currentProficiency: 'practising',
        currentEvidenceMaturity: 'insufficient_evidence',
        currentConfidence: 50,
        freshnessStatus: 'fresh',
        transferStatus: 'not_tested',
        activeMisconceptionCount: 0,
        unmetPrerequisiteIds: [],
      },
    ],
    objectives: [
      {
        id: 'obj-1',
        competencyId: 'comp-di',
        competencyCode: 'ASP-DI-01',
        moduleId: 'mod-di',
        moduleTitle: 'Dependency Injection',
        lessonId: 'les-di',
        text: 'Explain why capturing a Scoped service in a Singleton fails.',
        requiredCoverageCount: 1,
      },
    ],
    prerequisites: [],
    requiredFormats: ['short_written', 'multiple_choice', 'code_writing'],
    difficultyDistribution: {
      Beginner: 0,
      Developing: 0,
      Intermediate: 3,
      Advanced: 0,
      Expert: 0,
    },
    totalItems: 3,
    estimatedMinutes: 20,
    scoringRules: {
      weightedByBlueprint: true,
      partialCreditEnabled: true,
      unansweredCountsAsZero: true,
      uncertaintyTriggersReview: true,
      passThresholdPercent: 75,
      minimumIndependentSharePercent: 75,
      requireRichEvidenceForPass: true,
    },
    conditions: {
      allowNavigation: true,
      allowResume: true,
      hintsPermitted: false,
      referenceMaterialsPermitted: false,
      independentCompletionRequired: true,
      timeLimitMinutes: 30,
      allowFinalizedEdits: false,
    },
    createdAt: now,
    validatedAt: now,
    ...overrides,
  };
}

function makeAwaitingReviewSession(
  overrides: Partial<AdaptiveAssessmentSession> = {}
): AdaptiveAssessmentSession {
  const blueprint = overrides.blueprint ?? makeBlueprint();
  const now = '2026-04-05T10:15:00.000Z';
  const itemEvaluations: AssessmentItemEvaluation[] = [
    {
      itemId: 'item-1',
      index: 0,
      sectionId: 'sec-1',
      competencyId: 'comp-di',
      competencyCode: 'ASP-DI-01',
      competencyTitle: 'Dependency Injection Lifetimes',
      objectiveId: 'obj-1',
      objectiveText: 'Explain why capturing a Scoped service fails.',
      format: 'short_written',
      difficulty: 'Intermediate',
      weight: 50,
      maxWeight: 50,
      answered: true,
      outcome: 'ambiguous',
      scorePercent: 55,
      weightedScore: 27.5,
      passed: false,
      verificationMethod: 'needs_review',
      evaluationConfidence: 'low',
      requiresReview: true,
      reviewReason: 'AI grader flagged borderline explanation.',
      feedbackSummary: 'Borderline reasoning; needs human review.',
      criterionResults: [],
      reasoningGaps: ['Mention per-request disposal explicitly.'],
      detectedMisconceptions: [],
      explanation: 'Singleton services must not hold Scoped services directly.',
      referenceSolution: 'Use IServiceScopeFactory to create explicit scopes.',
      evaluatedAt: now,
    },
    {
      itemId: 'item-2',
      index: 1,
      sectionId: 'sec-1',
      competencyId: 'comp-di',
      competencyCode: 'ASP-DI-01',
      competencyTitle: 'Dependency Injection Lifetimes',
      objectiveId: 'obj-1',
      objectiveText: 'Select safe resolution pattern.',
      format: 'multiple_choice',
      difficulty: 'Intermediate',
      weight: 25,
      maxWeight: 25,
      answered: true,
      outcome: 'correct',
      scorePercent: 100,
      weightedScore: 25,
      passed: true,
      verificationMethod: 'deterministic',
      evaluationConfidence: 'high',
      requiresReview: false,
      feedbackSummary: 'Correct option selected.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      explanation: 'IServiceScopeFactory creates a fresh scope per operation.',
      referenceSolution: 'B',
      evaluatedAt: now,
    },
    {
      itemId: 'item-3',
      index: 2,
      sectionId: 'sec-1',
      competencyId: 'comp-di',
      competencyCode: 'ASP-DI-01',
      competencyTitle: 'Dependency Injection Lifetimes',
      objectiveId: 'obj-1',
      objectiveText: 'Implement scope factory wrapper.',
      format: 'code_writing',
      difficulty: 'Intermediate',
      weight: 25,
      maxWeight: 25,
      answered: false,
      outcome: 'unanswered',
      scorePercent: 0,
      weightedScore: 0,
      passed: false,
      verificationMethod: 'deterministic',
      evaluationConfidence: 'high',
      requiresReview: false,
      feedbackSummary: 'Item was left unanswered.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      explanation: 'Dispose scope on completion.',
      referenceSolution: 'using var scope = factory.CreateScope();',
      evaluatedAt: now,
    },
  ];

  const report: AssessmentEvaluationReport = {
    sessionId: 'asess-hr-1',
    blueprintId: blueprint.id,
    overallScorePercent: 53,
    passed: false,
    passingCriteriaMet: false,
    passingCriteriaDetails: ['Item 1 requires human verification.'],
    overallEvaluationConfidence: 'low',
    requiresReview: true,
    competencyResults: [
      {
        competencyId: 'comp-di',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'Dependency Injection Lifetimes',
        blueprintWeightPercent: 100,
        scorePercent: 53,
        itemsTotal: 3,
        itemsAnswered: 2,
        itemsPassed: 1,
        itemsRequiringReview: 1,
        objectiveIdsTargeted: ['obj-1'],
        objectiveIdsPassed: [],
        objectiveCoveragePercent: 67,
        demonstratedUnderstanding: false,
        independent: true,
        assisted: false,
        objectiveOnly: false,
        substantiveReasoning: false,
        practicalOrExecutionVerified: false,
        supportsTransfer: false,
        evidenceFresh: true,
        additionalAssessmentRequired: true,
        evidenceRecorded: false,
        evidenceReason: 'Pending human review resolution.',
      },
    ],
    objectiveCoverage: {
      totalObjectives: 1,
      coveredObjectives: 1,
      passedObjectives: 0,
      coveragePercent: 53,
      weakObjectives: [],
    },
    strongAreas: [],
    weakAreas: ['DI Lifetimes'],
    identifiedMisconceptions: [],
    itemsRequiringReview: [
      {
        itemId: 'item-1',
        index: 0,
        title: 'Captive Dependency Trade-off',
        competencyCode: 'ASP-DI-01',
        reason: 'AI grader flagged borderline explanation.',
      },
    ],
    evidenceQualitySummary: 'Awaiting human review before recording evidence.',
    completionConditions: {
      assessmentType: 'module',
      timeElapsedSeconds: 420,
      timeLimitMinutes: 30,
      timedOut: false,
      hintsPermitted: false,
      hintsUsedCount: 0,
      referenceMaterialsPermitted: false,
      referenceMaterialsViewedCount: 0,
      selfReportedAssisted: false,
      independentCompletion: true,
      answeredItemCount: 2,
      unansweredItemCount: 1,
      totalItemCount: 3,
      objectivelyVerifiedItemCount: 1,
      sandboxExecutedItemCount: 0,
      aiEvaluatedItemCount: 0,
      aiUnexecutedCodeItemCount: 0,
      itemsRequiringReviewCount: 1,
      integrityDisclosure: 'Completed independently.',
    },
    remediationRecommendations: [],
    evaluatedAt: now,
  };

  return {
    id: 'asess-hr-1',
    userId: 'learner-alice',
    blueprintId: blueprint.id,
    learningPathId: blueprint.learningPathId,
    moduleId: blueprint.moduleId,
    competencyId: 'comp-di',
    subject: 'ASP.NET Core',
    assessmentType: 'module',
    title: 'DI Lifetimes Module Assessment',
    status: 'awaiting_review',
    blueprint,
    items: [
      {
        id: 'item-1',
        index: 0,
        sectionId: 'sec-1',
        sectionTitle: 'Lifetimes',
        competencyId: 'comp-di',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'Dependency Injection Lifetimes',
        objectiveId: 'obj-1',
        objectiveText: 'Explain why capturing a Scoped service fails.',
        format: 'short_written',
        difficulty: 'Intermediate',
        weight: 50,
        title: 'Captive Dependency Trade-off',
        prompt: 'Explain why capturing a Scoped service in a Singleton fails.',
        instructions: ['Explain lifetime mismatch.'],
        estimatedMinutes: 8,
        selectionRationale: 'Measures conceptual understanding of service lifetimes.',
        patternFingerprint: 'fp-hr-1',
        requiresTransferNovelty: false,
        expectedAnswer: 'Singleton holds the first scoped instance forever.',
        rubricCriteria: [],
        partialCreditGuidance: 'Partial credit for identifying lifetime mismatch.',
        referenceSolution: 'Use IServiceScopeFactory.',
        hints: [],
        explanation: 'Use IServiceScopeFactory.',
        generatedByModel: 'test-fixture',
        generatedAt: now,
      },
      {
        id: 'item-2',
        index: 1,
        sectionId: 'sec-1',
        sectionTitle: 'Lifetimes',
        competencyId: 'comp-di',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'Dependency Injection Lifetimes',
        objectiveId: 'obj-1',
        objectiveText: 'Select safe resolution pattern.',
        format: 'multiple_choice',
        difficulty: 'Intermediate',
        weight: 25,
        title: 'Safe Resolution Pattern',
        prompt: 'Choose the safe pattern.',
        instructions: ['Pick one.'],
        estimatedMinutes: 4,
        selectionRationale: 'Verifies pattern recognition.',
        patternFingerprint: 'fp-hr-2',
        requiresTransferNovelty: false,
        options: [
          { id: 'A', label: 'Static field' },
          { id: 'B', label: 'IServiceScopeFactory' },
        ],
        correctOptionIds: ['B'],
        expectedAnswer: 'B',
        rubricCriteria: [],
        partialCreditGuidance: 'All or nothing.',
        referenceSolution: 'B',
        hints: [],
        explanation: 'Create a scope per operation.',
        generatedByModel: 'test-fixture',
        generatedAt: now,
      },
      {
        id: 'item-3',
        index: 2,
        sectionId: 'sec-1',
        sectionTitle: 'Lifetimes',
        competencyId: 'comp-di',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'Dependency Injection Lifetimes',
        objectiveId: 'obj-1',
        objectiveText: 'Implement scope factory wrapper.',
        format: 'code_writing',
        difficulty: 'Intermediate',
        weight: 25,
        title: 'Scope Wrapper Implementation',
        prompt: 'Implement RunInScope.',
        instructions: ['Write clean code.'],
        estimatedMinutes: 8,
        selectionRationale: 'Checks practical implementation.',
        patternFingerprint: 'fp-hr-3',
        requiresTransferNovelty: false,
        codeLanguage: 'javascript',
        expectedAnswer: 'Use scope factory.',
        rubricCriteria: [],
        partialCreditGuidance: 'Requires scope creation and disposal.',
        referenceSolution: 'using var scope = factory.CreateScope();',
        hints: [],
        explanation: 'Dispose scope on completion.',
        generatedByModel: 'test-fixture',
        generatedAt: now,
      },
    ],
    responses: {
      'item-1': {
        itemId: 'item-1',
        submission: {
          textResponse:
            'A Singleton lives for the whole app so holding a Scoped service keeps request state around across requests.',
        },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: now,
      },
      'item-2': {
        itemId: 'item-2',
        submission: { selectedOptionIds: ['B'] },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: now,
      },
    },
    currentItemIndex: 2,
    hintsUsedByItem: {},
    selfReportedAssisted: false,
    itemEvaluations,
    report,
    evidenceIdsRecorded: [],
    version: 3,
    processedRequestIds: [],
    createdAt: '2026-04-05T10:00:00.000Z',
    submittedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const REVIEWER_A: HumanReviewActor = {
  uid: 'reviewer-1',
  email: 'reviewer1@skillforge.test',
  displayName: 'Reviewer One',
  role: 'reviewer',
};

const REVIEWER_B: HumanReviewActor = {
  uid: 'reviewer-2',
  email: 'reviewer2@skillforge.test',
  displayName: 'Reviewer Two',
  role: 'reviewer',
};

const ADMIN_ACTOR: HumanReviewActor = {
  uid: 'admin-1',
  email: 'admin1@skillforge.test',
  displayName: 'Admin One',
  role: 'admin',
};

test('resolveServerPrivileges grants reviewer/admin only from verified claims or allowlists', () => {
  assert.deepEqual(
    resolveServerPrivileges({ uid: 'u1', email: 'u1@test.com' }, {}),
    { isReviewer: false, isAdmin: false, emailVerified: false }
  );

  assert.deepEqual(
    resolveServerPrivileges(
      { uid: 'u1', email: 'rev@test.com', reviewer: true },
      {}
    ),
    { isReviewer: true, isAdmin: false, emailVerified: false }
  );

  assert.deepEqual(
    resolveServerPrivileges(
      { uid: 'u2', email: 'admin@test.com', roles: ['Admin'] },
      {}
    ),
    { isReviewer: true, isAdmin: true, emailVerified: false }
  );

  // Allowlist by UID
  assert.deepEqual(
    resolveServerPrivileges(
      { uid: 'rev-uid-9' },
      { REVIEWER_USER_IDS: 'rev-uid-8, rev-uid-9' }
    ),
    { isReviewer: true, isAdmin: false, emailVerified: false }
  );

  // In production, unverified email must NOT match REVIEWER_EMAILS
  assert.deepEqual(
    resolveServerPrivileges(
      { uid: 'u3', email: 'rev@skillforge.io', email_verified: false },
      { NODE_ENV: 'production', REVIEWER_EMAILS: 'rev@skillforge.io' }
    ),
    { isReviewer: false, isAdmin: false, emailVerified: false }
  );

  assert.deepEqual(
    resolveServerPrivileges(
      { uid: 'u3', email: 'rev@skillforge.io', email_verified: true },
      { NODE_ENV: 'production', REVIEWER_EMAILS: 'rev@skillforge.io' }
    ),
    { isReviewer: true, isAdmin: false, emailVerified: true }
  );
});

test('buildHumanReviewFromAssessmentSession requires awaiting_review and snapshots immutable original evaluations', () => {
  const completedSession = makeAwaitingReviewSession({ status: 'completed' });
  assert.throws(
    () => buildHumanReviewFromAssessmentSession({ session: completedSession }),
    (err: unknown) =>
      err instanceof HumanReviewError && err.code === 'SESSION_NOT_AWAITING_REVIEW'
  );

  const awaiting = makeAwaitingReviewSession();
  const { review, createdEvent } = buildHumanReviewFromAssessmentSession({
    session: awaiting,
    learnerEmail: 'alice@test.com',
    learnerDisplayName: 'Alice',
  });

  assert.equal(review.status, 'pending');
  assert.equal(review.assessmentSessionId, awaiting.id);
  assert.equal(review.learnerUserId, 'learner-alice');
  assert.equal(review.itemsRequiringReview.length, 1);
  assert.equal(createdEvent.eventType, 'created');
  assert.ok(createdEvent.originalEvaluationsSnapshot);
  assert.equal(createdEvent.originalEvaluationsSnapshot!.overallScorePercent, 53);

  // Mutating source session arrays must not mutate review or snapshot
  awaiting.itemEvaluations![0].scorePercent = 99;
  assert.equal(review.originalItemEvaluations[0].scorePercent, 55);
  assert.equal(
    createdEvent.originalEvaluationsSnapshot!.itemEvaluations[0].scorePercent,
    55
  );
});

test('lifecycle transition matrix enforces valid transitions and rejects invalid ones', () => {
  assert.equal(isValidHumanReviewTransition('pending', 'claimed'), true);
  assert.equal(isValidHumanReviewTransition('pending', 'cancelled'), true);
  assert.equal(isValidHumanReviewTransition('pending', 'in_review'), false);
  assert.equal(isValidHumanReviewTransition('pending', 'resolved'), false);
  assert.equal(isValidHumanReviewTransition('claimed', 'in_review'), true);
  assert.equal(isValidHumanReviewTransition('claimed', 'resolved'), true);
  assert.equal(isValidHumanReviewTransition('claimed', 'dismissed'), true);
  assert.equal(isValidHumanReviewTransition('claimed', 'cancelled'), true);
  assert.equal(
    isValidHumanReviewTransition('in_review', 'in_review', {
      isEscalateAction: true,
    }),
    true
  );
  assert.equal(
    isValidHumanReviewTransition('in_review', 'claimed', {
      escalatedUnassigned: true,
    }),
    true
  );
  assert.equal(isValidHumanReviewTransition('in_review', 'claimed'), false);
  assert.equal(isValidHumanReviewTransition('resolved', 'claimed'), false);
  assert.equal(isValidHumanReviewTransition('dismissed', 'pending'), false);
  assert.equal(isValidHumanReviewTransition('cancelled', 'claimed'), false);
});

test('authorization blocks learners, self-review, non-assignees, and enforces version & idempotency', () => {
  const session = makeAwaitingReviewSession();
  const { review } = buildHumanReviewFromAssessmentSession({ session });

  // Non-reviewer blocked
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review,
        session,
        actor: {
          uid: 'other-learner',
          email: 'other@test.com',
          displayName: 'Other',
          role: 'learner',
        },
        action: 'claim',
      }),
    (err: unknown) =>
      err instanceof HumanReviewError && err.code === 'REVIEWER_REQUIRED'
  );

  // Learner cannot review own assessment even with reviewer/admin role
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review,
        session,
        actor: {
          uid: 'learner-alice',
          email: 'alice@test.com',
          displayName: 'Alice',
          role: 'admin',
        },
        action: 'claim',
      }),
    (err: unknown) =>
      err instanceof HumanReviewError && err.code === 'SELF_REVIEW_FORBIDDEN'
  );

  // Claim by Reviewer A
  const claimed = prepareHumanReviewTransition({
    review,
    session,
    actor: REVIEWER_A,
    action: 'claim',
    clientRequestId: 'req-claim-1',
  });
  assert.equal(claimed.nextReview.status, 'claimed');
  assert.equal(claimed.nextReview.assignedReviewerId, REVIEWER_A.uid);
  assert.equal(claimed.nextReview.version, 2);

  // Duplicate clientRequestId is idempotent
  const replay = prepareHumanReviewTransition({
    review: claimed.nextReview,
    session: claimed.nextSession,
    actor: REVIEWER_A,
    action: 'claim',
    clientRequestId: 'req-claim-1',
  });
  assert.equal(replay.idempotentReplay, true);

  // Stale expectedVersion throws 409
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review: claimed.nextReview,
        session: claimed.nextSession,
        actor: REVIEWER_A,
        action: 'start_review',
        expectedVersion: 1,
      }),
    (err: unknown) =>
      err instanceof HumanReviewError &&
      err.statusCode === 409 &&
      err.code === 'CONCURRENT_SESSION_UPDATE'
  );

  // Reviewer B cannot claim, start, resolve, or dismiss review owned by Reviewer A
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review: claimed.nextReview,
        session: claimed.nextSession,
        actor: REVIEWER_B,
        action: 'claim',
      }),
    (err: unknown) =>
      err instanceof HumanReviewError && err.code === 'REVIEW_ALREADY_CLAIMED'
  );
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review: claimed.nextReview,
        session: claimed.nextSession,
        actor: REVIEWER_B,
        action: 'resolve',
        decision: 'accept_evaluation',
        rationale: 'Trying to steal review.',
      }),
    (err: unknown) =>
      err instanceof HumanReviewError &&
      err.code === 'REVIEW_ASSIGNED_TO_OTHER_REVIEWER'
  );

  // Admin CAN dismiss a claimed review if needed
  const adminDismiss = prepareHumanReviewTransition({
    review: claimed.nextReview,
    session: claimed.nextSession,
    actor: ADMIN_ACTOR,
    action: 'dismiss',
    rationale: 'Duplicate review ticket dismissed by admin.',
  });
  assert.equal(adminDismiss.nextReview.status, 'dismissed');
  assert.equal(adminDismiss.evidenceSpecsToRecord.length, 0);
});

test('adjust_evaluation validates adjustments, blocks unanswered/security-blocked credit, and preserves originals', () => {
  const session = makeAwaitingReviewSession();
  const { review } = buildHumanReviewFromAssessmentSession({ session });
  const claimed = prepareHumanReviewTransition({
    review,
    session,
    actor: REVIEWER_A,
    action: 'claim',
  });
  const started = prepareHumanReviewTransition({
    review: claimed.nextReview,
    session: claimed.nextSession,
    actor: REVIEWER_A,
    action: 'start_review',
  });

  // Cannot adjust unanswered item (item-3)
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review: started.nextReview,
        session: started.nextSession,
        actor: REVIEWER_A,
        action: 'resolve',
        decision: 'adjust_evaluation',
        rationale: 'Trying to award points for blank code item.',
        itemAdjustments: [
          { itemId: 'item-3', adjustedScorePercent: 80, adjustedPassed: true },
        ],
      }),
    (err: unknown) =>
      err instanceof HumanReviewError &&
      err.code === 'CANNOT_ADJUST_UNANSWERED_ITEM'
  );

  // Cannot adjust security-blocked coding item
  const blockedSession = makeAwaitingReviewSession();
  blockedSession.itemEvaluations![2] = {
    ...blockedSession.itemEvaluations![2],
    answered: true,
    verificationMethod: 'sandbox_execution',
    sandboxSummary: {
      executed: false,
      language: 'javascript',
      status: 'security_blocked',
      passedTests: 0,
      totalTests: 1,
      stdout: '',
      stderr: 'Blocked require(fs)',
      durationMs: 0,
      note: 'Blocked require(fs)',
    },
  };
  blockedSession.responses['item-3'] = {
    itemId: 'item-3',
    submission: { codeResponse: 'require("fs")' },
    answered: true,
    hintsUsedCount: 0,
    referenceMaterialViewed: false,
    selfReportedAssisted: false,
    finalized: true,
    savedAt: '2026-04-05T10:15:00.000Z',
  };
  assert.throws(
    () =>
      prepareHumanReviewTransition({
        review: started.nextReview,
        session: blockedSession,
        actor: REVIEWER_A,
        action: 'resolve',
        decision: 'adjust_evaluation',
        rationale: 'Override blocked sandbox item.',
        itemAdjustments: [
          { itemId: 'item-3', adjustedScorePercent: 90, adjustedPassed: true },
        ],
      }),
    (err: unknown) =>
      err instanceof HumanReviewError &&
      err.code === 'CANNOT_BYPASS_SECURITY_BLOCKED_ITEM'
  );

  // Escalate -> releases lock in in_review -> Reviewer B claims -> adjusts item-1 -> resolves
  const escalated = prepareHumanReviewTransition({
    review: started.nextReview,
    session: started.nextSession,
    actor: REVIEWER_A,
    action: 'escalate',
    rationale: 'Needs senior .NET reviewer.',
  });
  assert.equal(escalated.nextReview.status, 'in_review');
  assert.equal(escalated.nextReview.escalated, true);
  assert.equal(escalated.nextReview.assignedReviewerId, null);

  const claimedByB = prepareHumanReviewTransition({
    review: escalated.nextReview,
    session: escalated.nextSession,
    actor: REVIEWER_B,
    action: 'claim',
  });
  assert.equal(claimedByB.nextReview.status, 'claimed');
  assert.equal(claimedByB.nextReview.assignedReviewerId, REVIEWER_B.uid);

  const resolved = prepareHumanReviewTransition({
    review: claimedByB.nextReview,
    session: claimedByB.nextSession,
    actor: REVIEWER_B,
    action: 'resolve',
    decision: 'adjust_evaluation',
    rationale: 'Learner accurately explained captive dependency semantics.',
    itemAdjustments: [
      {
        itemId: 'item-1',
        adjustedScorePercent: 85,
        adjustedPassed: true,
        adjustmentNote: 'Sound conceptual explanation.',
      },
    ],
  });

  assert.equal(resolved.nextReview.status, 'resolved');
  assert.equal(resolved.nextSession.status, 'completed');
  assert.equal(resolved.nextSession.humanReviewDecision, 'adjust_evaluation');
  // Original automated evaluations remain untouched!
  assert.equal(resolved.nextSession.itemEvaluations![0].scorePercent, 55);
  assert.equal(resolved.nextReview.originalItemEvaluations[0].scorePercent, 55);
  assert.equal(resolved.evidenceSpecsToRecord.length, 1);
  assert.equal(resolved.evidenceSpecsToRecord[0].assisted, false);

  // If evidence already exists for the session, do not double-record
  const existingEv: CompetencyEvidence[] = [
    {
      id: 'ev-existing',
      userId: 'learner-alice',
      competencyId: 'comp-di',
      sourceType: 'assessment',
      sourceId: session.id,
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'Already recorded.',
      score: 70,
      sessionId: session.id,
      createdAt: '2026-04-05T10:15:00.000Z',
    },
  ];
  const noDup = prepareHumanReviewTransition({
    review: claimedByB.nextReview,
    session: claimedByB.nextSession,
    existingEvidenceForSession: existingEv,
    actor: REVIEWER_B,
    action: 'resolve',
    decision: 'accept_evaluation',
    rationale: 'Confirming existing evidence.',
  });
  assert.equal(noDup.evidenceSpecsToRecord.length, 0);
});

test('request_resubmission, reject_evidence, and cancel promote zero evidence', () => {
  const session = makeAwaitingReviewSession();
  const { review } = buildHumanReviewFromAssessmentSession({ session });

  const cancelled = prepareHumanReviewTransition({
    review,
    session,
    actor: REVIEWER_A,
    action: 'cancel',
    rationale: 'Assessment cancelled by faculty.',
  });
  assert.equal(cancelled.nextReview.status, 'cancelled');
  assert.equal(cancelled.evidenceSpecsToRecord.length, 0);
  assert.equal(cancelled.nextSession.status, 'awaiting_review');

  const claimed = prepareHumanReviewTransition({
    review,
    session,
    actor: REVIEWER_A,
    action: 'claim',
  });
  const resub = prepareHumanReviewTransition({
    review: claimed.nextReview,
    session: claimed.nextSession,
    actor: REVIEWER_A,
    action: 'request_resubmission',
    rationale: 'Response lacked concrete code example.',
    resubmissionInstructions: 'Include IServiceScopeFactory disposal block.',
  });
  assert.equal(resub.nextReview.status, 'resolved');
  assert.equal(resub.nextReview.decision, 'request_resubmission');
  assert.equal(resub.nextSession.resubmissionRequested, true);
  assert.equal(resub.evidenceSpecsToRecord.length, 0);

  const rejected = prepareHumanReviewTransition({
    review: claimed.nextReview,
    session: claimed.nextSession,
    actor: REVIEWER_A,
    action: 'resolve',
    decision: 'reject_evidence',
    rationale: 'Response copied verbatim from reference material.',
  });
  assert.equal(rejected.nextReview.status, 'resolved');
  assert.equal(rejected.nextReview.decision, 'reject_evidence');
  assert.equal(rejected.evidenceSpecsToRecord.length, 0);
});
