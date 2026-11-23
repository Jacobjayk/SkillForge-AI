import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PracticeSession } from '../../shared/types';
import * as pgSchema from '../../src/db/schema';
import { FirestoreLearningRepository } from './firestoreRepository';
import { PostgresLearningRepository } from './postgresRepository';
import {
  ConcurrentSessionUpdateError,
  FileLearningRepository,
} from './repository';

function makePracticeSession(
  overrides: Partial<PracticeSession> = {}
): PracticeSession {
  const now = '2026-04-01T12:00:00.000Z';
  return {
    id: `psess-${Math.random().toString(36).slice(2, 7)}`,
    userId: 'user-test',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    lessonId: 'les-di-lifetimes',
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'Dependency Injection Lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    status: 'active',
    currentMode: 'application',
    currentDifficulty: 'Intermediate',
    currentAssistanceLevel: 'independent',
    currentHintIndex: 0,
    workedSolutionRevealedForCurrent: false,
    currentExerciseSubmitted: false,
    currentExercise: {
      id: 'pex-persist-1',
      mode: 'application',
      difficulty: 'Intermediate',
      format: 'multiple_choice',
      title: 'Lifetime Boundary Selection',
      prompt: 'Which lifetime isolates per-request state?',
      instructions: ['Pick one option.'],
      estimatedMinutes: 5,
      targetCompetencyId: 'comp-di-lifetimes',
      targetCompetencyCode: 'ASP-DI-01',
      targetCompetencyTitle: 'Dependency Injection Lifetimes',
      selectionRationale: 'Check core lifetime distinction.',
      patternFingerprint: 'multiple_choice:application:lifetime-boundary',
      options: [
        { id: 'A', label: 'Singleton' },
        { id: 'B', label: 'Scoped' },
        { id: 'C', label: 'Static' },
      ],
      correctOptionIds: ['B'],
      hints: [
        {
          level: 1,
          assistanceLevel: 'small_hint',
          prompt: 'How long does an HTTP request last?',
          guidance: 'Pick the lifetime aligned with one request.',
        },
        {
          level: 2,
          assistanceLevel: 'substantial_assistance',
          prompt: 'Which lifetime disposes at request end?',
          guidance: 'Scoped services are disposed at request completion.',
        },
      ],
      expectedAnswer: 'TOP_SECRET_EXPECTED_ANSWER',
      rubricCriteria: [
        {
          id: 'c1',
          description: 'Selects Scoped',
          weight: 100,
          requiredForFullCredit: true,
        },
      ],
      partialCreditGuidance: 'Full credit for B.',
      referenceSolution: 'TOP_SECRET_REFERENCE_SOLUTION',
      explanation: 'TOP_SECRET_EXPLANATION',
      generatedByModel: 'gemini-3-flash-preview',
      generatedAt: now,
    },
    attempts: [],
    recentFingerprints: ['multiple_choice:application:lifetime-boundary'],
    version: 1,
    processedRequestIds: ['req-init-1'],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('Phase 4.3 SQL migration 0004 and Drizzle schema define practice_sessions with FKs, version, JSONB columns, and indexes', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0004_phase43_adaptive_practice.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS practice_sessions'));
  assert.ok(sql.includes('version INTEGER NOT NULL DEFAULT 1'));
  assert.ok(sql.includes('current_exercise JSONB'));
  assert.ok(sql.includes('attempts JSONB'));
  assert.ok(sql.includes('idx_practice_sessions_user_comp'));
  assert.ok(sql.includes('idx_practice_sessions_user_status'));
  assert.ok(pgSchema.practiceSessions);
  assert.ok('version' in pgSchema.practiceSessions);
  assert.ok('currentExercise' in pgSchema.practiceSessions);
  assert.ok('attempts' in pgSchema.practiceSessions);
});

test('FileLearningRepository persists practice sessions with optimistic concurrency, sanitized getSnapshot, and path-delete cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-prac-persist-'));
  const filePath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(filePath);
    const snap = await repo.getSnapshot();
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const comp = snap.competencies.find((c) => c.id === mod.competencyIds[0])!;

    const created = await repo.createPracticeSession(
      makePracticeSession({
        id: 'psess-file-1',
        userId: snap.user.id,
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: comp.id,
        competencyCode: comp.code,
        competencyTitle: comp.title,
      })
    );
    assert.equal(created.version, 1);

    // getSnapshot MUST sanitize practiceSessions (never leak answer keys)
    const snapWithPractice = await repo.getSnapshot();
    assert.equal(snapWithPractice.practiceSessions?.length, 1);
    const serializedSnap = JSON.stringify(snapWithPractice.practiceSessions);
    assert.equal(serializedSnap.includes('TOP_SECRET_EXPECTED_ANSWER'), false);
    assert.equal(serializedSnap.includes('TOP_SECRET_REFERENCE_SOLUTION'), false);

    // Server-side getPracticeSession preserves full exercise secrets for server grading
    const serverFetched = await repo.getPracticeSession('psess-file-1');
    assert.equal(
      serverFetched?.currentExercise?.expectedAnswer,
      'TOP_SECRET_EXPECTED_ANSWER'
    );

    const updated = await repo.updatePracticeSession(
      {
        ...created,
        currentHintIndex: 1,
        currentAssistanceLevel: 'small_hint',
        updatedAt: '2026-04-01T12:05:00.000Z',
      },
      { expectedVersion: 1 }
    );
    assert.equal(updated.version, 2);

    await assert.rejects(
      () =>
        repo.updatePracticeSession(
          { ...updated, currentHintIndex: 2 },
          { expectedVersion: 1 }
        ),
      ConcurrentSessionUpdateError
    );

    // Reload from disk and verify persistence, resetToSeed cleanup, and path-delete cleanup
    const reloaded = new FileLearningRepository(filePath);
    const listed = await reloaded.listPracticeSessions({ lessonId: les.id });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].version, 2);

    const resetSnap = await reloaded.resetToSeed();
    assert.equal(resetSnap.practiceSessions?.length ?? 0, 0);
    assert.equal(await reloaded.getPracticeSession('psess-file-1'), null);

    // Re-create to verify deleteLearningPath also removes practice sessions
    await reloaded.createPracticeSession(
      makePracticeSession({
        id: 'psess-file-2',
        userId: snap.user.id,
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: comp.id,
        competencyCode: comp.code,
        competencyTitle: comp.title,
      })
    );
    await reloaded.deleteLearningPath(lp.id);
    assert.equal(await reloaded.getPracticeSession('psess-file-2'), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FirestoreLearningRepository supports practice session CRUD, sanitized getSnapshot, version conflicts, and reset cleanup via in-memory Firestore double', async () => {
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
    'fs-prac-user',
    'fs-prac@example.com',
    'FS Practice User',
    fakeDb
  );
  const snap = await repo.getSnapshot();
  const lp = snap.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const comp = snap.competencies.find((c) => c.id === mod.competencyIds[0])!;

  const created = await repo.createPracticeSession(
    makePracticeSession({
      id: 'psess-fs-1',
      userId: 'fs-prac-user',
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: mod.lessons[0].id,
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
    })
  );
  assert.equal(created.version, 1);

  const snapAfter = await repo.getSnapshot();
  assert.equal(snapAfter.practiceSessions?.length, 1);
  assert.equal(
    JSON.stringify(snapAfter.practiceSessions).includes('TOP_SECRET_EXPECTED_ANSWER'),
    false
  );

  const updated = await repo.updatePracticeSession(
    { ...created, currentHintIndex: 1, currentAssistanceLevel: 'small_hint' },
    { expectedVersion: 1 }
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      repo.updatePracticeSession(
        { ...updated, status: 'completed' },
        { expectedVersion: 1 }
      ),
    ConcurrentSessionUpdateError
  );

  await repo.resetToSeed();
  assert.equal(await repo.getPracticeSession('psess-fs-1'), null);
});

test('PostgresLearningRepository practice session CRUD enforces optimistic concurrency in transactional Drizzle double', async () => {
  const rows: Record<string, unknown>[] = [];
  const selectFromTable = (table: unknown) => {
    if (table === pgSchema.learningPaths) {
      return {
        where: () => ({
          limit: async () => [{ id: 'lp-aspnet-core' }],
        }),
      };
    }
    if (table === pgSchema.competencies) {
      return {
        where: () => ({
          limit: async () => [{ id: 'comp-di-lifetimes' }],
        }),
      };
    }
    return {
      where: () => ({
        limit: async () => structuredClone(rows.slice(0, 1)),
        orderBy: () => ({
          limit: async () => structuredClone(rows),
        }),
      }),
    };
  };

  const fakeDb: any = {
    select: () => ({
      from: selectFromTable,
    }),
    insert: () => ({
      values: async (val: Record<string, unknown>) => {
        rows.push(structuredClone(val));
      },
    }),
    transaction: async (fn: (tx: any) => Promise<unknown>) => {
      const tx = {
        insert: () => ({
          values: async (val: Record<string, unknown>) => {
            rows.push(structuredClone(val));
          },
        }),
        select: () => ({
          from: selectFromTable,
        }),
        update: () => ({
          set: (patch: Record<string, unknown>) => ({
            where: () => ({
              returning: async () => {
                if (rows.length === 0 || (rows[0].version as number) !== 1) {
                  return [];
                }
                rows[0] = { ...rows[0], ...structuredClone(patch) };
                return [structuredClone(rows[0])];
              },
            }),
          }),
        }),
      };
      return fn(tx);
    },
  };

  const repo = new PostgresLearningRepository('pg-prac-user', fakeDb);
  const created = await repo.createPracticeSession(
    makePracticeSession({ id: 'psess-pg-1', userId: 'pg-prac-user' })
  );
  assert.equal(created.version, 1);

  const updated = await repo.updatePracticeSession(
    { ...created, currentHintIndex: 1, currentAssistanceLevel: 'small_hint' },
    { expectedVersion: 1 }
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      repo.updatePracticeSession(
        { ...updated, status: 'completed' },
        { expectedVersion: 1 }
      ),
    ConcurrentSessionUpdateError
  );
});
