import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdaptiveAssessmentSession,
  AssessmentBlueprint,
} from '../../shared/types';
import * as pgSchema from '../../src/db/schema';
import { FirestoreLearningRepository } from './firestoreRepository';
import { PostgresLearningRepository } from './postgresRepository';
import {
  ConcurrentSessionUpdateError,
  FileLearningRepository,
} from './repository';

function makeBlueprint(
  overrides: Partial<AssessmentBlueprint> = {}
): AssessmentBlueprint {
  const now = '2026-04-02T10:00:00.000Z';
  return {
    id: `abp-${Math.random().toString(36).slice(2, 7)}`,
    userId: 'user-test',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    isProgrammingDomain: true,
    assessmentType: 'module',
    title: 'Dependency Injection Module Assessment',
    purpose: 'Verify understanding of DI lifetimes and scope isolation.',
    scopeSummary: 'Covers DI lifetimes in Module 1',
    instructions: ['Complete all items independently.'],
    sections: [
      {
        id: 'sec-1',
        title: 'Core Concepts',
        objectiveFocus: 'Prevent captive dependencies.',
        itemCount: 2,
        formats: ['multiple_choice', 'short_written'],
        targetCompetencyIds: ['comp-di-lifetimes'],
        weightPercent: 100,
      },
    ],
    competencies: [
      {
        competencyId: 'comp-di-lifetimes',
        code: 'ASP-DI-01',
        title: 'Dependency Injection Lifetimes',
        weightPercent: 100,
        targetItemCount: 2,
        currentProficiency: 'practising',
        currentEvidenceMaturity: 'insufficient_evidence',
        currentConfidence: 55,
        freshnessStatus: 'fresh',
        transferStatus: 'not_tested',
        activeMisconceptionCount: 1,
        unmetPrerequisiteIds: [],
      },
    ],
    objectives: [
      {
        id: 'obj-1',
        competencyId: 'comp-di-lifetimes',
        competencyCode: 'ASP-DI-01',
        moduleId: 'mod-di-lifetimes',
        moduleTitle: 'Dependency Injection',
        lessonId: 'les-di-lifetimes',
        text: 'Prevent captive dependencies between Singleton and Scoped services.',
        requiredCoverageCount: 1,
      },
    ],
    prerequisites: [],
    requiredFormats: ['multiple_choice', 'short_written'],
    difficultyDistribution: {
      Beginner: 0,
      Developing: 0,
      Intermediate: 2,
      Advanced: 0,
      Expert: 0,
    },
    totalItems: 2,
    estimatedMinutes: 14,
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
    ...overrides,
  };
}

function makeAssessmentSession(
  blueprint: AssessmentBlueprint,
  overrides: Partial<AdaptiveAssessmentSession> = {}
): AdaptiveAssessmentSession {
  const now = '2026-04-02T10:05:00.000Z';
  return {
    id: `asess-${Math.random().toString(36).slice(2, 7)}`,
    userId: blueprint.userId,
    blueprintId: blueprint.id,
    learningPathId: blueprint.learningPathId,
    moduleId: blueprint.moduleId,
    subject: blueprint.subject,
    assessmentType: blueprint.assessmentType,
    title: blueprint.title,
    status: 'in_progress',
    blueprint,
    items: [
      {
        id: 'aitem-1',
        index: 0,
        sectionId: 'sec-1',
        sectionTitle: 'Core Concepts',
        competencyId: 'comp-di-lifetimes',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'Dependency Injection Lifetimes',
        objectiveId: 'obj-1',
        objectiveText: 'Prevent captive dependencies.',
        format: 'multiple_choice',
        difficulty: 'Intermediate',
        weight: 50,
        title: 'Scope Boundary Selection',
        prompt: 'Which pattern prevents captive dependencies in Singletons?',
        instructions: ['Select the single best option.'],
        estimatedMinutes: 5,
        requiresTransferNovelty: false,
        selectionRationale: 'Check lifetime distinction.',
        patternFingerprint: 'multiple_choice:di-scope-selection',
        options: [
          { id: 'A', label: 'Static field' },
          { id: 'B', label: 'IServiceScopeFactory' },
          { id: 'C', label: 'Singleton DbContext' },
        ],
        correctOptionIds: ['B'],
        hints: [
          {
            level: 1,
            assistanceLevel: 'small_hint',
            prompt: 'Think about scope factories.',
            guidance: 'SECRET_UNREVEALED_HINT_GUIDANCE',
          },
        ],
        expectedAnswer: 'TOP_SECRET_ASSESSMENT_ANSWER',
        rubricCriteria: [
          {
            id: 'c1',
            description: 'Selects IServiceScopeFactory',
            weight: 100,
            requiredForFullCredit: true,
          },
        ],
        partialCreditGuidance: 'Full credit for B.',
        referenceSolution: 'TOP_SECRET_ASSESSMENT_SOLUTION',
        explanation: 'TOP_SECRET_ASSESSMENT_EXPLANATION',
        generatedByModel: 'gemini-3-flash-preview',
        generatedAt: now,
      },
    ],
    responses: {},
    currentItemIndex: 0,
    hintsUsedByItem: {},
    selfReportedAssisted: false,
    startedAt: now,
    expiresAt: '2026-04-02T10:25:00.000Z',
    version: 1,
    processedRequestIds: ['req-init-1'],
    evidenceIdsRecorded: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('Phase 4.4 SQL migration 0005 and Drizzle schema define assessment_blueprints and adaptive_assessment_sessions with FKs, JSONB, version, and indexes', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0005_phase44_adaptive_assessments.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS assessment_blueprints'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS adaptive_assessment_sessions'));
  assert.ok(sql.includes('blueprint_payload JSONB NOT NULL'));
  assert.ok(sql.includes('version INTEGER NOT NULL DEFAULT 1'));
  assert.ok(sql.includes('items JSONB NOT NULL'));
  assert.ok(sql.includes('responses JSONB NOT NULL'));
  assert.ok(sql.includes('idx_assessment_blueprints_user_path'));
  assert.ok(sql.includes('idx_adaptive_assessment_sessions_user_status'));

  assert.ok(pgSchema.assessmentBlueprints);
  assert.ok('blueprintPayload' in pgSchema.assessmentBlueprints);
  assert.ok(pgSchema.adaptiveAssessmentSessions);
  assert.ok('version' in pgSchema.adaptiveAssessmentSessions);
  assert.ok('responses' in pgSchema.adaptiveAssessmentSessions);
  assert.ok('evidenceIdsRecorded' in pgSchema.adaptiveAssessmentSessions);
});

test('FileLearningRepository persists blueprints and assessment sessions with sanitized getSnapshot, optimistic concurrency, deleteLearningPath cascade, and resetToSeed cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-assess-persist-'));
  const filePath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(filePath);
    const snap = await repo.getSnapshot();
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const comp = snap.competencies.find((c) => c.id === mod.competencyIds[0])!;

    const bp = makeBlueprint({
      id: 'abp-file-1',
      userId: snap.user.id,
      learningPathId: lp.id,
      moduleId: mod.id,
      competencies: [
        {
          competencyId: comp.id,
          code: comp.code,
          title: comp.title,
          weightPercent: 100,
          targetItemCount: 1,
          currentProficiency: 'practising',
          currentEvidenceMaturity: 'insufficient_evidence',
          currentConfidence: 55,
          freshnessStatus: 'fresh',
          transferStatus: 'not_tested',
          activeMisconceptionCount: 0,
          unmetPrerequisiteIds: [],
        },
      ],
    });
    await repo.createAssessmentBlueprint(bp);
    const listedBps = await repo.listAssessmentBlueprints({ learningPathId: lp.id });
    assert.equal(listedBps.length, 1);

    const created = await repo.createAdaptiveAssessmentSession(
      makeAssessmentSession(bp, { id: 'asess-file-1' })
    );
    assert.equal(created.version, 1);

    // getSnapshot MUST sanitize assessment sessions (never expose secret answer keys)
    const snapWithAssess = await repo.getSnapshot();
    assert.equal(snapWithAssess.assessmentBlueprints?.length, 1);
    assert.equal(snapWithAssess.adaptiveAssessmentSessions?.length, 1);
    const serialized = JSON.stringify(snapWithAssess.adaptiveAssessmentSessions);
    assert.equal(serialized.includes('TOP_SECRET_ASSESSMENT_ANSWER'), false);
    assert.equal(serialized.includes('TOP_SECRET_ASSESSMENT_SOLUTION'), false);
    assert.equal(serialized.includes('SECRET_UNREVEALED_HINT_GUIDANCE'), false);

    // Server-side getAdaptiveAssessmentSession retains full items for grading
    const serverSess = await repo.getAdaptiveAssessmentSession('asess-file-1');
    assert.equal(
      serverSess?.items[0].expectedAnswer,
      'TOP_SECRET_ASSESSMENT_ANSWER'
    );

    const updated = await repo.updateAdaptiveAssessmentSession(
      {
        ...created,
        responses: {
          'aitem-1': {
            itemId: 'aitem-1',
            submission: { selectedOptionIds: ['B'] },
            answered: true,
            hintsUsedCount: 0,
            referenceMaterialViewed: false,
            selfReportedAssisted: false,
            finalized: false,
            savedAt: '2026-04-02T10:08:00.000Z',
          },
        },
      },
      { expectedVersion: 1 }
    );
    assert.equal(updated.version, 2);

    await assert.rejects(
      () =>
        repo.updateAdaptiveAssessmentSession(
          { ...updated, status: 'completed' },
          { expectedVersion: 1 }
        ),
      ConcurrentSessionUpdateError
    );

    // Reload from disk and verify cleanup via resetToSeed and deleteLearningPath
    const reloaded = new FileLearningRepository(filePath);
    const fetchedAfterReload = await reloaded.getAdaptiveAssessmentSession('asess-file-1');
    assert.equal(fetchedAfterReload?.version, 2);
    assert.deepEqual(
      fetchedAfterReload?.responses['aitem-1']?.submission.selectedOptionIds,
      ['B']
    );

    const resetSnap = await reloaded.resetToSeed();
    assert.equal(resetSnap.assessmentBlueprints?.length ?? 0, 0);
    assert.equal(resetSnap.adaptiveAssessmentSessions?.length ?? 0, 0);

    // Re-create and verify deleteLearningPath cascades cleanly
    await reloaded.createAssessmentBlueprint(bp);
    await reloaded.createAdaptiveAssessmentSession(
      makeAssessmentSession(bp, { id: 'asess-file-2' })
    );
    await reloaded.deleteLearningPath(lp.id);
    assert.equal(await reloaded.getAssessmentBlueprint('abp-file-1'), null);
    assert.equal(await reloaded.getAdaptiveAssessmentSession('asess-file-2'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FirestoreLearningRepository supports blueprint & assessment session CRUD, sanitized getSnapshot, version conflicts, and reset cleanup via in-memory Firestore double', async () => {
  const store = new Map<string, Record<string, unknown>>();
  const makeDocRef = (docPath: string): any => ({
    path: docPath,
    get: async () => ({
      exists: store.has(docPath),
      data: () =>
        store.has(docPath) ? structuredClone(store.get(docPath)) : undefined,
    }),
    set: async (data: Record<string, unknown>) => {
      store.set(docPath, structuredClone(data));
    },
    delete: async () => {
      store.delete(docPath);
    },
    collection: (sub: string) => makeColRef(`${docPath}/${sub}`),
  });
  const makeColRef = (colPath: string): any => ({
    doc: (id: string) => makeDocRef(`${colPath}/${id}`),
    get: async () => {
      const prefix = `${colPath}/`;
      const docs = [...store.entries()]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map(([k, v]) => ({
          id: k.slice(prefix.length),
          ref: makeDocRef(k),
          data: () => structuredClone(v),
        }));
      return { empty: docs.length === 0, docs };
    },
  });
  const fakeDb: any = {
    collection: (name: string) => makeColRef(name),
    runTransaction: async (fn: (tx: any) => Promise<unknown>) => {
      const tx = {
        get: async (ref: any) => ref.get(),
        set: (ref: any, data: Record<string, unknown>) => ref.set(data),
        delete: (ref: any) => ref.delete(),
      };
      return fn(tx);
    },
    batch: () => {
      const ops: (() => Promise<void>)[] = [];
      return {
        delete: (ref: any) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  };

  const repo = new FirestoreLearningRepository(
    'fs-assess-user',
    'fs-assess@example.com',
    'FS Assessment User',
    fakeDb
  );
  const snap = await repo.getSnapshot();
  const lp = snap.learningPaths[0];
  const mod = lp.milestones[0].modules[0];

  const bp = makeBlueprint({
    id: 'abp-fs-1',
    userId: 'fs-assess-user',
    learningPathId: lp.id,
    moduleId: mod.id,
  });
  await repo.createAssessmentBlueprint(bp);
  const created = await repo.createAdaptiveAssessmentSession(
    makeAssessmentSession(bp, { id: 'asess-fs-1' })
  );
  assert.equal(created.version, 1);

  const snapAfter = await repo.getSnapshot();
  assert.equal(snapAfter.assessmentBlueprints?.length, 1);
  assert.equal(snapAfter.adaptiveAssessmentSessions?.length, 1);
  assert.equal(
    JSON.stringify(snapAfter.adaptiveAssessmentSessions).includes(
      'TOP_SECRET_ASSESSMENT_ANSWER'
    ),
    false
  );

  const updated = await repo.updateAdaptiveAssessmentSession(
    { ...created, status: 'abandoned' },
    { expectedVersion: 1 }
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      repo.updateAdaptiveAssessmentSession(
        { ...updated, status: 'completed' },
        { expectedVersion: 1 }
      ),
    ConcurrentSessionUpdateError
  );

  await repo.resetToSeed();
  assert.equal(await repo.getAssessmentBlueprint('abp-fs-1'), null);
  assert.equal(await repo.getAdaptiveAssessmentSession('asess-fs-1'), null);
});

test('PostgresLearningRepository blueprint & assessment session CRUD enforces optimistic concurrency in transactional Drizzle double', async () => {
  const bpRows: Record<string, unknown>[] = [];
  const sessRows: Record<string, unknown>[] = [];

  const selectFromTable = (table: unknown) => {
    if (table === pgSchema.learningPaths) {
      return {
        where: () => ({
          limit: async () => [{ id: 'lp-aspnet-core' }],
        }),
      };
    }
    if (table === pgSchema.assessmentBlueprints) {
      return {
        where: () => ({
          limit: async () => structuredClone(bpRows.slice(0, 1)),
          orderBy: async () => structuredClone(bpRows),
        }),
      };
    }
    return {
      where: () => ({
        limit: async () => structuredClone(sessRows.slice(0, 1)),
        orderBy: async () => structuredClone(sessRows),
      }),
    };
  };

  const insertIntoTable = (table: unknown) => ({
    values: async (val: Record<string, unknown>) => {
      if (table === pgSchema.assessmentBlueprints) {
        bpRows.push(structuredClone(val));
      } else {
        sessRows.push(structuredClone(val));
      }
    },
  });

  const fakeDb: any = {
    select: () => ({ from: selectFromTable }),
    insert: insertIntoTable,
    transaction: async (fn: (tx: any) => Promise<unknown>) => {
      const tx = {
        insert: insertIntoTable,
        select: () => ({ from: selectFromTable }),
        update: () => ({
          set: (patch: Record<string, unknown>) => ({
            where: () => ({
              returning: async () => {
                if (
                  sessRows.length === 0 ||
                  (sessRows[0].version as number) !== 1
                ) {
                  return [];
                }
                sessRows[0] = { ...sessRows[0], ...structuredClone(patch) };
                return [structuredClone(sessRows[0])];
              },
            }),
          }),
        }),
      };
      return fn(tx);
    },
  };

  const repo = new PostgresLearningRepository('pg-assess-user', fakeDb);
  const bp = makeBlueprint({
    id: 'abp-pg-1',
    userId: 'pg-assess-user',
  });
  const createdBp = await repo.createAssessmentBlueprint(bp);
  assert.equal(createdBp.id, 'abp-pg-1');
  assert.equal((await repo.listAssessmentBlueprints()).length, 1);

  const created = await repo.createAdaptiveAssessmentSession(
    makeAssessmentSession(bp, { id: 'asess-pg-1' })
  );
  assert.equal(created.version, 1);

  const updated = await repo.updateAdaptiveAssessmentSession(
    { ...created, status: 'abandoned' },
    { expectedVersion: 1 }
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      repo.updateAdaptiveAssessmentSession(
        { ...updated, status: 'completed' },
        { expectedVersion: 1 }
      ),
    ConcurrentSessionUpdateError
  );
});
