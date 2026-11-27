import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdaptiveAssessmentSession,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  HumanReviewActor,
} from '../../shared/types';
import * as pgSchema from '../../src/db/schema';
import { HumanReviewError } from '../adaptive/humanReviewService';
import {
  FirestoreLearningRepository,
  type FirestoreDocSnapLike,
  type FirestoreLike,
  type FirestoreTransactionLike,
} from './firestoreRepository';
import { PostgresLearningRepository } from './postgresRepository';
import { FileLearningRepository } from './repository';

const REVIEWER_ACTOR: HumanReviewActor = {
  uid: 'reviewer-pers-1',
  email: 'rev1@skillforge.test',
  displayName: 'Reviewer One',
  role: 'reviewer',
};

function makeBlueprintForSession(params: {
  userId: string;
  learningPathId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
}): AssessmentBlueprint {
  const now = '2026-04-06T09:00:00.000Z';
  return {
    id: `abp-${Math.random().toString(36).slice(2, 7)}`,
    userId: params.userId,
    learningPathId: params.learningPathId,
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    isProgrammingDomain: true,
    assessmentType: 'module',
    title: 'Captive Dependency Assessment',
    purpose: 'Verify DI service lifetime mastery.',
    scopeSummary: 'Covers DI lifetimes',
    instructions: ['Complete independently.'],
    sections: [
      {
        id: 'sec-1',
        title: 'Core Concepts',
        objectiveFocus: 'Prevent captive dependencies.',
        itemCount: 1,
        formats: ['short_written'],
        targetCompetencyIds: [params.competencyId],
        weightPercent: 100,
      },
    ],
    competencies: [
      {
        competencyId: params.competencyId,
        code: params.competencyCode,
        title: params.competencyTitle,
        weightPercent: 100,
        targetItemCount: 1,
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
        competencyId: params.competencyId,
        competencyCode: params.competencyCode,
        moduleId: 'mod-1',
        moduleTitle: 'Module 1',
        lessonId: 'les-1',
        text: 'Explain DI scope boundaries.',
        requiredCoverageCount: 1,
      },
    ],
    prerequisites: [],
    requiredFormats: ['short_written'],
    difficultyDistribution: {
      Beginner: 0,
      Developing: 0,
      Intermediate: 1,
      Advanced: 0,
      Expert: 0,
    },
    totalItems: 1,
    estimatedMinutes: 10,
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
      timeLimitMinutes: 20,
      allowFinalizedEdits: false,
    },
    createdAt: now,
    validatedAt: now,
  };
}

function makeAwaitingSession(
  blueprint: AssessmentBlueprint,
  overrides: Partial<AdaptiveAssessmentSession> = {}
): AdaptiveAssessmentSession {
  const now = '2026-04-06T09:10:00.000Z';
  const comp = blueprint.competencies[0];
  const itemEvaluations: AssessmentItemEvaluation[] = [
    {
      itemId: 'aitem-1',
      index: 0,
      sectionId: 'sec-1',
      competencyId: comp.competencyId,
      competencyCode: comp.code,
      competencyTitle: comp.title,
      objectiveId: 'obj-1',
      objectiveText: 'Explain DI scope boundaries.',
      format: 'short_written',
      difficulty: 'Intermediate',
      weight: 100,
      maxWeight: 100,
      answered: true,
      outcome: 'ambiguous',
      scorePercent: 60,
      weightedScore: 60,
      passed: false,
      verificationMethod: 'needs_review',
      evaluationConfidence: 'low',
      requiresReview: true,
      reviewReason: 'Ambiguous AI grading requires human verification.',
      feedbackSummary: 'Borderline written explanation.',
      criterionResults: [],
      reasoningGaps: ['Mention per-request disposal explicitly.'],
      detectedMisconceptions: [],
      explanation: 'Use per-operation scopes.',
      referenceSolution: 'Use IServiceScopeFactory.',
      evaluatedAt: now,
    },
  ];
  const report: AssessmentEvaluationReport = {
    sessionId: overrides.id ?? 'asess-hr-pers-1',
    blueprintId: blueprint.id,
    overallScorePercent: 60,
    passed: false,
    passingCriteriaMet: false,
    passingCriteriaDetails: ['Pending human review.'],
    overallEvaluationConfidence: 'low',
    requiresReview: true,
    competencyResults: [
      {
        competencyId: comp.competencyId,
        competencyCode: comp.code,
        competencyTitle: comp.title,
        blueprintWeightPercent: 100,
        scorePercent: 60,
        itemsTotal: 1,
        itemsAnswered: 1,
        itemsPassed: 0,
        itemsRequiringReview: 1,
        objectiveIdsTargeted: ['obj-1'],
        objectiveIdsPassed: [],
        objectiveCoveragePercent: 100,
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
        evidenceReason: 'Pending human review.',
      },
    ],
    objectiveCoverage: {
      totalObjectives: 1,
      coveredObjectives: 1,
      passedObjectives: 0,
      coveragePercent: 60,
      weakObjectives: [],
    },
    strongAreas: [],
    weakAreas: [comp.title],
    identifiedMisconceptions: [],
    itemsRequiringReview: [
      {
        itemId: 'aitem-1',
        index: 0,
        title: 'Captive Dependency',
        competencyCode: comp.code,
        reason: 'Ambiguous AI grading requires human verification.',
      },
    ],
    evidenceQualitySummary: 'Pending human review.',
    completionConditions: {
      assessmentType: 'module',
      timeElapsedSeconds: 210,
      timeLimitMinutes: 20,
      timedOut: false,
      hintsPermitted: false,
      hintsUsedCount: 0,
      referenceMaterialsPermitted: false,
      referenceMaterialsViewedCount: 0,
      selfReportedAssisted: false,
      independentCompletion: true,
      answeredItemCount: 1,
      unansweredItemCount: 0,
      totalItemCount: 1,
      objectivelyVerifiedItemCount: 0,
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
    id: overrides.id ?? 'asess-hr-pers-1',
    userId: blueprint.userId,
    blueprintId: blueprint.id,
    learningPathId: blueprint.learningPathId,
    subject: blueprint.subject,
    assessmentType: blueprint.assessmentType,
    title: blueprint.title,
    status: 'awaiting_review',
    blueprint,
    items: [
      {
        id: 'aitem-1',
        index: 0,
        sectionId: 'sec-1',
        sectionTitle: 'Core Concepts',
        competencyId: comp.competencyId,
        competencyCode: comp.code,
        competencyTitle: comp.title,
        objectiveId: 'obj-1',
        objectiveText: 'Explain DI scope boundaries.',
        format: 'short_written',
        difficulty: 'Intermediate',
        weight: 100,
        title: 'Captive Dependency',
        prompt: 'Explain why capturing a Scoped dependency in a Singleton is unsafe.',
        instructions: ['Explain scope capture.'],
        estimatedMinutes: 10,
        selectionRationale: 'Verifies captive dependency conceptual reasoning.',
        patternFingerprint: 'fp-pers-1',
        requiresTransferNovelty: false,
        expectedAnswer: 'Use IServiceScopeFactory.',
        rubricCriteria: [],
        partialCreditGuidance: 'Partial credit for identifying shared state.',
        referenceSolution: 'Use IServiceScopeFactory.',
        hints: [],
        explanation: 'Use per-operation scopes.',
        generatedByModel: 'test-fixture',
        generatedAt: now,
      },
    ],
    responses: {
      'aitem-1': {
        itemId: 'aitem-1',
        submission: {
          textResponse:
            'A Singleton lives for the whole process and holds onto the first Scoped instance forever, causing cross-request state leaks.',
        },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: now,
      },
    },
    currentItemIndex: 0,
    hintsUsedByItem: {},
    selfReportedAssisted: false,
    itemEvaluations,
    report,
    evidenceIdsRecorded: [],
    version: 2,
    processedRequestIds: [],
    createdAt: '2026-04-06T09:00:00.000Z',
    submittedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createStrictInMemoryFirestore(): {
  client: FirestoreLike;
  store: Map<string, unknown>;
} {
  const store = new Map<string, unknown>();
  const pathByRef = new WeakMap<object, string>();
  const clone = <T>(v: T): T => structuredClone(v);

  const makeDocRef = (docPath: string, id: string, backing: Map<string, unknown>) => {
    const ref: any = {
      id,
      async get(): Promise<FirestoreDocSnapLike> {
        const hit = backing.get(docPath);
        return {
          exists: hit !== undefined,
          id,
          ref,
          data: () => (hit === undefined ? undefined : clone(hit)),
        };
      },
      async set(data: unknown) {
        backing.set(docPath, clone(data));
      },
      async delete() {
        backing.delete(docPath);
      },
      collection(sub: string) {
        return makeColRef(`${docPath}/${sub}`, backing);
      },
    };
    pathByRef.set(ref, docPath);
    return ref;
  };

  const makeColRef = (colPrefix: string, backing: Map<string, unknown>): any => ({
    doc(id: string) {
      return makeDocRef(`${colPrefix}/${id}`, id, backing);
    },
    async get() {
      const prefix = `${colPrefix}/`;
      const docs: FirestoreDocSnapLike[] = [];
      for (const [k, v] of backing.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
          const id = k.slice(prefix.length);
          docs.push({
            exists: true,
            id,
            ref: makeDocRef(k, id, backing),
            data: () => clone(v),
          });
        }
      }
      return { docs };
    },
  });

  const client: FirestoreLike = {
    collection: (name: string) => makeColRef(name, store),
    async runTransaction<T>(fn: (tx: FirestoreTransactionLike) => Promise<T>): Promise<T> {
      const staged = new Map<string, unknown>(
        [...store.entries()].map(([k, v]) => [k, clone(v)])
      );
      const deleted = new Set<string>();
      let hasWritten = false;

      const tx: FirestoreTransactionLike = {
        async get(ref) {
          if (hasWritten) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.'
            );
          }
          const p = pathByRef.get(ref);
          if (!p) throw new Error(`Unknown Firestore ref ${ref.id}`);
          const hit = deleted.has(p) ? undefined : staged.get(p);
          return {
            exists: hit !== undefined,
            id: ref.id,
            ref,
            data: () => (hit === undefined ? undefined : clone(hit)),
          };
        },
        set(ref, data) {
          hasWritten = true;
          const p = pathByRef.get(ref);
          if (!p) throw new Error(`Unknown Firestore ref ${ref.id}`);
          deleted.delete(p);
          staged.set(p, clone(data));
        },
        delete(ref) {
          hasWritten = true;
          const p = pathByRef.get(ref);
          if (!p) throw new Error(`Unknown Firestore ref ${ref.id}`);
          staged.delete(p);
          deleted.add(p);
        },
      };

      const res = await fn(tx);
      for (const d of deleted) store.delete(d);
      for (const [k, v] of staged.entries()) store.set(k, v);
      return res;
    },
  };

  return { client, store };
}

test('SQL migration 0006 and Drizzle schema define human_reviews, human_review_audit_events, and session linkage columns', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0006_phase45b_human_reviews.sql'
  );
  assert.equal(fs.existsSync(migrationPath), true);
  const sqlText = fs.readFileSync(migrationPath, 'utf-8');
  assert.match(sqlText, /CREATE TABLE IF NOT EXISTS human_reviews/i);
  assert.match(sqlText, /CREATE TABLE IF NOT EXISTS human_review_audit_events/i);
  assert.match(sqlText, /human_review_id/i);
  assert.match(sqlText, /uq_human_reviews_assessment_session/i);

  assert.ok(pgSchema.humanReviews);
  assert.ok(pgSchema.humanReviewAuditEvents);
  assert.ok(pgSchema.adaptiveAssessmentSessions.humanReviewId);
});

test('FileLearningRepository persists human reviews across multi-user files, enforces concurrency & idempotency, and cleans up', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-hr-file-'));
  try {
    const usersDir = path.join(tmpDir, 'users');
    fs.mkdirSync(usersDir, { recursive: true });

    const learnerFile = path.join(usersDir, 'learner-alice.json');
    const reviewerFile = path.join(usersDir, 'reviewer-pers-1.json');

    const learnerRepo = new FileLearningRepository(learnerFile);
    const learnerSnap = await learnerRepo.getSnapshot();
    const lp = learnerSnap.learningPaths[0];
    const comp = learnerSnap.competencies.find((c) => c.learningPathId === lp.id)!;

    const bp = makeBlueprintForSession({
      userId: learnerSnap.user.id,
      learningPathId: lp.id,
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
    });
    await learnerRepo.createAssessmentBlueprint(bp);
    const session = makeAwaitingSession(bp, {
      id: 'asess-file-hr-1',
      userId: learnerSnap.user.id,
    });
    await learnerRepo.createAdaptiveAssessmentSession(session);

    const ensured1 = await learnerRepo.ensureReviewForAssessmentSession({
      session,
      learnerEmail: 'alice@test.com',
      learnerDisplayName: 'Alice',
    });
    assert.equal(ensured1.created, true);
    assert.equal(ensured1.review.status, 'pending');

    // Idempotent second call returns existing review
    const ensured2 = await learnerRepo.ensureReviewForAssessmentSession({
      session,
    });
    assert.equal(ensured2.created, false);
    assert.equal(ensured2.review.id, ensured1.review.id);

    // Cross-user reviewer repository reads shared human-reviews.json & updates learner file
    const reviewerRepo = new FileLearningRepository(reviewerFile);
    const listed = await reviewerRepo.listHumanReviews({ status: 'pending' });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].id, ensured1.review.id);

    const claimed = await reviewerRepo.applyHumanReviewTransition({
      reviewId: ensured1.review.id,
      actor: REVIEWER_ACTOR,
      action: 'claim',
      expectedVersion: 1,
      clientRequestId: 'claim-1',
    });
    assert.equal(claimed.review.status, 'claimed');
    assert.equal(claimed.review.version, 2);

    // Concurrent stale version rejected
    await assert.rejects(
      () =>
        reviewerRepo.applyHumanReviewTransition({
          reviewId: ensured1.review.id,
          actor: REVIEWER_ACTOR,
          action: 'start_review',
          expectedVersion: 1,
        }),
      (err: unknown) =>
        err instanceof HumanReviewError &&
        err.statusCode === 409 &&
        err.code === 'CONCURRENT_SESSION_UPDATE'
    );

    const resolved = await reviewerRepo.applyHumanReviewTransition({
      reviewId: ensured1.review.id,
      actor: REVIEWER_ACTOR,
      action: 'resolve',
      decision: 'adjust_evaluation',
      rationale: 'Clear conceptual explanation of lifetime leak.',
      itemAdjustments: [
        { itemId: 'aitem-1', adjustedScorePercent: 88, adjustedPassed: true },
      ],
      expectedVersion: 2,
      clientRequestId: 'resolve-1',
    });
    assert.equal(resolved.review.status, 'resolved');
    assert.equal(resolved.session.status, 'completed');
    assert.equal(resolved.evidenceRecorded.length, 1);
    assert.equal(resolved.updatedKnowledgeNodes.length, 1);
    // Original automated score preserved untouched!
    assert.equal(resolved.session.itemEvaluations![0].scorePercent, 60);
    // Phase 4.0 multi-session mastery requirement preserved (1 session cannot be mastered)
    assert.notEqual(resolved.updatedKnowledgeNodes[0].proficiency, 'mastered');

    // Duplicate clientRequestId replays without duplicating evidence
    const replay = await reviewerRepo.applyHumanReviewTransition({
      reviewId: ensured1.review.id,
      actor: REVIEWER_ACTOR,
      action: 'resolve',
      decision: 'adjust_evaluation',
      rationale: 'Retry',
      itemAdjustments: [
        { itemId: 'aitem-1', adjustedScorePercent: 88, adjustedPassed: true },
      ],
      clientRequestId: 'resolve-1',
    });
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.evidenceRecorded.length, 0);

    // Reload learner snapshot from disk and verify cross-user projection persisted
    const reloadedLearner = new FileLearningRepository(learnerFile);
    const afterSnap = await reloadedLearner.getSnapshot();
    assert.equal(
      afterSnap.competencyEvidence.some((e) => e.id === resolved.evidenceRecorded[0].id),
      true
    );
    assert.equal(
      afterSnap.teachingInteractions?.some((t) => t.eventType === 'human_review'),
      true
    );

    // deleteLearningPath cleans up reviews and audit events
    await reloadedLearner.deleteLearningPath(lp.id);
    assert.equal(await reviewerRepo.getHumanReview(ensured1.review.id), null);
    assert.equal(
      (await reviewerRepo.listHumanReviewAuditEvents(ensured1.review.id)).length,
      0
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FirestoreLearningRepository enforces strict read-before-write transaction ordering and persists cross-user human review', async () => {
  const { client } = createStrictInMemoryFirestore();
  const learnerRepo = new FirestoreLearningRepository(
    'fs-learner-1',
    'alice@fs.test',
    'Alice FS',
    client
  );
  const reviewerRepo = new FirestoreLearningRepository(
    REVIEWER_ACTOR.uid,
    REVIEWER_ACTOR.email,
    REVIEWER_ACTOR.displayName,
    client
  );

  const snap = await learnerRepo.getSnapshot();
  const lp = snap.learningPaths[0];
  const comp = snap.competencies.find((c) => c.learningPathId === lp.id)!;

  const bp = makeBlueprintForSession({
    userId: 'fs-learner-1',
    learningPathId: lp.id,
    competencyId: comp.id,
    competencyCode: comp.code,
    competencyTitle: comp.title,
  });
  await learnerRepo.createAssessmentBlueprint(bp);
  const session = makeAwaitingSession(bp, {
    id: 'asess-fs-hr-1',
    userId: 'fs-learner-1',
  });
  await learnerRepo.createAdaptiveAssessmentSession(session);

  const { review, created } = await learnerRepo.ensureReviewForAssessmentSession({
    session,
    learnerEmail: 'alice@fs.test',
    learnerDisplayName: 'Alice FS',
  });
  assert.equal(created, true);

  await reviewerRepo.applyHumanReviewTransition({
    reviewId: review.id,
    actor: REVIEWER_ACTOR,
    action: 'claim',
    expectedVersion: 1,
    clientRequestId: 'fs-claim',
  });

  const resolved = await reviewerRepo.applyHumanReviewTransition({
    reviewId: review.id,
    actor: REVIEWER_ACTOR,
    action: 'resolve',
    decision: 'accept_evaluation',
    rationale: 'Verified evaluation faithfully reflects learner response.',
    expectedVersion: 2,
    clientRequestId: 'fs-resolve',
  });
  assert.equal(resolved.review.status, 'resolved');
  assert.equal(resolved.session.status, 'completed');
  assert.equal(resolved.auditEvents.length, 3);
  assert.equal(resolved.evidenceRecorded.length, 1);

  const afterLearnerSnap = await learnerRepo.getSnapshot();
  assert.equal(
    afterLearnerSnap.teachingInteractions?.some((t) => t.eventType === 'human_review'),
    true
  );

  await learnerRepo.resetToSeed();
  assert.equal(await reviewerRepo.getHumanReview(review.id), null);
});

test('PostgresLearningRepository supports human review CRUD, optimistic concurrency, and cross-user evidence projection in Drizzle double', async () => {
  const userRows: Record<string, unknown>[] = [
    {
      id: 'pg-learner-1',
      email: 'alice@pg.test',
      displayName: 'Alice PG',
      createdAt: new Date('2026-04-06T08:00:00.000Z'),
      updatedAt: new Date('2026-04-06T08:00:00.000Z'),
    },
  ];
  const pathRows: Record<string, unknown>[] = [
    {
      id: 'lp-pg-1',
      userId: 'pg-learner-1',
      subject: 'ASP.NET Core',
    },
  ];
  const compRows: Record<string, unknown>[] = [
    {
      id: 'comp-pg-1',
      userId: 'pg-learner-1',
      learningPathId: 'lp-pg-1',
      code: 'ASP-DI-01',
      title: 'DI Lifetimes',
      description: 'Understand DI lifetimes',
      status: 'attempted',
      confidenceScore: 30,
      lastEvaluatedAt: '2026-04-06T08:00:00.000Z',
      dimensionScores: {},
      independentDemonstrationsCount: 0,
      retentionFailureStreak: 0,
      lastTransitionReason: null,
    },
  ];
  const evRows: Record<string, unknown>[] = [];
  const misRows: Record<string, unknown>[] = [];
  const nodeRows: Record<string, unknown>[] = [];
  const logRows: Record<string, unknown>[] = [];
  const schedRows: Record<string, unknown>[] = [];
  const sessRows: Record<string, unknown>[] = [];
  const reviewRows: Record<string, unknown>[] = [];
  const auditRows: Record<string, unknown>[] = [];

  const rowsForTable = (table: unknown): Record<string, unknown>[] => {
    if (table === pgSchema.users) return userRows;
    if (table === pgSchema.learningPaths) return pathRows;
    if (table === pgSchema.competencies) return compRows;
    if (table === pgSchema.competencyEvidence) return evRows;
    if (table === pgSchema.misconceptionRecords) return misRows;
    if (table === pgSchema.learnerKnowledgeNodes) return nodeRows;
    if (table === pgSchema.teachingInteractionLogs) return logRows;
    if (table === pgSchema.reviewSchedules) return schedRows;
    if (table === pgSchema.adaptiveAssessmentSessions) return sessRows;
    if (table === pgSchema.humanReviews) return reviewRows;
    if (table === pgSchema.humanReviewAuditEvents) return auditRows;
    return [];
  };

  const selectFromTable = (table: unknown) => {
    const store = rowsForTable(table);
    const makeResult = () => ({
      limit: async (n: number) => structuredClone(store.slice(0, n)),
      orderBy: async () => structuredClone(store),
      then: (resolve: (v: unknown) => void) => resolve(structuredClone(store)),
    });
    return {
      where: () => makeResult(),
      orderBy: async () => structuredClone(store),
      limit: async (n: number) => structuredClone(store.slice(0, n)),
      then: (resolve: (v: unknown) => void) => resolve(structuredClone(store)),
    };
  };

  const insertIntoTable = (table: unknown) => ({
    values: (val: Record<string, unknown>) => {
      const store = rowsForTable(table);
      const execute = async () => {
        store.push(structuredClone(val));
      };
      return {
        onConflictDoUpdate: async ({ set }: { set: Record<string, unknown> }) => {
          const idx = store.findIndex(
            (r) =>
              r.userId === val.userId &&
              r.competencyId !== undefined &&
              r.competencyId === val.competencyId
          );
          if (idx >= 0) {
            store[idx] = { ...store[idx], ...structuredClone(set) };
          } else {
            store.push(structuredClone(val));
          }
        },
        then: (resolve: (v: unknown) => void) => execute().then(resolve),
      };
    },
  });

  const updateTable = (table: unknown) => ({
    set: (patch: Record<string, unknown>) => ({
      where: () => {
        const store = rowsForTable(table);
        const execute = async () => {
          if (table === pgSchema.humanReviews) {
            if (
              store.length === 0 ||
              (typeof patch.version === 'number' &&
                (store[0].version as number) !== patch.version - 1)
            ) {
              return [];
            }
          }
          if (store.length > 0) {
            store[0] = { ...store[0], ...structuredClone(patch) };
            return [structuredClone(store[0])];
          }
          return [];
        };
        return {
          returning: execute,
          then: (resolve: (v: unknown) => void) => execute().then(resolve),
        };
      },
    }),
  });

  const fakeDb: any = {
    select: () => ({ from: selectFromTable }),
    insert: insertIntoTable,
    update: updateTable,
    transaction: async (fn: (tx: any) => Promise<unknown>) => fn(fakeDb),
  };

  const learnerRepo = new PostgresLearningRepository('pg-learner-1', fakeDb);
  const reviewerRepo = new PostgresLearningRepository(REVIEWER_ACTOR.uid, fakeDb);

  const bp = makeBlueprintForSession({
    userId: 'pg-learner-1',
    learningPathId: 'lp-pg-1',
    competencyId: 'comp-pg-1',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
  });
  const session = makeAwaitingSession(bp, {
    id: 'asess-pg-hr-1',
    userId: 'pg-learner-1',
  });
  await learnerRepo.createAdaptiveAssessmentSession(session);

  const ensured = await learnerRepo.ensureReviewForAssessmentSession({ session });
  assert.equal(ensured.created, true);
  assert.equal(reviewRows.length, 1);
  assert.equal(auditRows.length, 1);

  const claimed = await reviewerRepo.applyHumanReviewTransition({
    reviewId: ensured.review.id,
    actor: REVIEWER_ACTOR,
    action: 'claim',
    expectedVersion: 1,
    clientRequestId: 'pg-claim',
  });
  assert.equal(claimed.review.status, 'claimed');
  assert.equal(claimed.review.version, 2);

  await assert.rejects(
    () =>
      reviewerRepo.applyHumanReviewTransition({
        reviewId: ensured.review.id,
        actor: REVIEWER_ACTOR,
        action: 'start_review',
        expectedVersion: 1,
      }),
    (err: unknown) =>
      err instanceof HumanReviewError && err.code === 'CONCURRENT_SESSION_UPDATE'
  );

  const resolved = await reviewerRepo.applyHumanReviewTransition({
    reviewId: ensured.review.id,
    actor: REVIEWER_ACTOR,
    action: 'resolve',
    decision: 'adjust_evaluation',
    rationale: 'Verified in PG transaction double.',
    itemAdjustments: [
      { itemId: 'aitem-1', adjustedScorePercent: 85, adjustedPassed: true },
    ],
    expectedVersion: 2,
    clientRequestId: 'pg-resolve',
  });
  assert.equal(resolved.review.status, 'resolved');
  assert.equal(resolved.session.status, 'completed');
  assert.equal(resolved.evidenceRecorded.length, 1);
  assert.equal(resolved.evidenceRecorded[0].userId, 'pg-learner-1');
  assert.equal(resolved.updatedKnowledgeNodes[0].userId, 'pg-learner-1');
  assert.equal(
    logRows.some(
      (l) => l.eventType === 'human_review' && l.userId === 'pg-learner-1'
    ),
    true
  );
});
