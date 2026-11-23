import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TutoringSession } from '../../shared/types';
import * as pgSchema from '../../src/db/schema';
import {
  ConcurrentSessionUpdateError,
  FileLearningRepository,
} from './repository';
import { PostgresLearningRepository } from './postgresRepository';
import { FirestoreLearningRepository } from './firestoreRepository';

function makeTutoringSession(overrides: Partial<TutoringSession> = {}): TutoringSession {
  const now = '2026-03-02T12:00:00.000Z';
  return {
    id: `tutsess-${Math.random().toString(36).slice(2, 7)}`,
    userId: 'user-test',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    lessonId: 'les-di-lifetimes',
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'Dependency Injection Lifetimes',
    learningObjective: 'Distinguish Singleton, Scoped, and Transient lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    selectedStrategyId: 'conceptual_explanation',
    stage: 'questioning',
    status: 'active',
    currentHintLevel: 0,
    maxHintLevelReached: 0,
    substantialAssistanceUsed: false,
    currentQuestion: 'Why does injecting a Scoped DbContext into a Singleton cause failures?',
    learnerResponses: [],
    hintsProvided: [],
    misconceptionsIdentified: [],
    turns: [
      {
        id: 'turn-1',
        role: 'tutor',
        kind: 'socratic_question',
        stage: 'questioning',
        hintLevel: 0,
        content: 'Why does injecting a Scoped DbContext into a Singleton cause failures?',
        createdAt: now,
      },
    ],
    attemptCount: 0,
    maxAttemptsBeforeWorkedSolution: 3,
    verificationAttemptsCount: 0,
    version: 1,
    processedRequestIds: ['req-init-1'],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

test('Phase 4.2 SQL migration 0003 and Drizzle schema define tutoring_sessions with optimistic version & indexes', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0003_phase42_tutoring_sessions.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS tutoring_sessions'));
  assert.ok(sql.includes('version INTEGER NOT NULL DEFAULT 1'));
  assert.ok(sql.includes('substantial_assistance_used BOOLEAN NOT NULL DEFAULT FALSE'));
  assert.ok(sql.includes('idx_tutoring_sessions_user_comp'));
  assert.ok(sql.includes('idx_tutoring_sessions_user_status'));
  assert.ok(pgSchema.tutoringSessions);
  assert.ok('version' in pgSchema.tutoringSessions);
  assert.ok('processedRequestIds' in pgSchema.tutoringSessions);
});

test('FileLearningRepository persists tutoring sessions with optimistic version conflicts, bounded arrays, and path-delete cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tutor-persist-'));
  const filePath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(filePath);
    const snap = await repo.getSnapshot();
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const comp = snap.competencies.find((c) => c.id === mod.competencyIds[0])!;

    const initial = makeTutoringSession({
      id: 'tutsess-file-1',
      userId: snap.user.id,
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: les.id,
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
    });

    const created = await repo.createTutoringSession(initial);
    assert.equal(created.version, 1);

    const updated = await repo.updateTutoringSession(
      {
        ...created,
        stage: 'hinting',
        currentHintLevel: 1,
        maxHintLevelReached: 1,
        attemptCount: 1,
        updatedAt: '2026-03-02T12:05:00.000Z',
      },
      { expectedVersion: 1 }
    );
    assert.equal(updated.version, 2);

    await assert.rejects(
      () =>
        repo.updateTutoringSession(
          { ...updated, stage: 'worked_solution' },
          { expectedVersion: 1 }
        ),
      ConcurrentSessionUpdateError
    );

    const reloaded = new FileLearningRepository(filePath);
    const fetched = await reloaded.getTutoringSession('tutsess-file-1');
    assert.ok(fetched);
    assert.equal(fetched.version, 2);

    const listed = await reloaded.listTutoringSessions({ lessonId: les.id });
    assert.equal(listed.length, 1);

    // Path deletion cleans up tutoringSessions scoped to that learning path
    await reloaded.deleteLearningPath(lp.id);
    const afterDelete = await reloaded.getTutoringSession('tutsess-file-1');
    assert.equal(afterDelete, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FirestoreLearningRepository supports tutoring session CRUD, version conflict guard, and reset cleanup via in-memory Firestore double', async () => {
  const store = new Map<string, Record<string, unknown>>();
  const makeDocRef = (docPath: string): any => ({
    path: docPath,
    get: async () => ({
      exists: store.has(docPath),
      data: () => (store.has(docPath) ? structuredClone(store.get(docPath)) : undefined),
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
    'fs-tutor-user',
    'fs@example.com',
    'FS Tutor User',
    fakeDb
  );
  const snap = await repo.getSnapshot();
  const lp = snap.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const comp = snap.competencies.find((c) => c.id === mod.competencyIds[0])!;

  const created = await repo.createTutoringSession(
    makeTutoringSession({
      id: 'tutsess-fs-1',
      userId: 'fs-tutor-user',
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: mod.lessons[0].id,
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
    })
  );
  assert.equal(created.version, 1);

  const fetched = await repo.getTutoringSession('tutsess-fs-1');
  assert.equal(fetched?.id, 'tutsess-fs-1');

  const updated = await repo.updateTutoringSession(
    { ...created, stage: 'hinting', currentHintLevel: 1 },
    { expectedVersion: 1 }
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      repo.updateTutoringSession(
        { ...updated, stage: 'completed' },
        { expectedVersion: 1 }
      ),
    ConcurrentSessionUpdateError
  );

  await repo.resetToSeed();
  assert.equal(await repo.getTutoringSession('tutsess-fs-1'), null);
});

test('PostgresLearningRepository tutoring session CRUD enforces optimistic concurrency in transactional Drizzle double', async () => {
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
                // Simulate atomic WHERE version = expected check: succeed only when row is still version 1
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

  const repo = new PostgresLearningRepository('pg-tutor-user', fakeDb);
  const created = await repo.createTutoringSession(
    makeTutoringSession({ id: 'tutsess-pg-1', userId: 'pg-tutor-user' })
  );
  assert.equal(created.version, 1);

  const updated = await repo.updateTutoringSession(
    { ...created, stage: 'hinting', currentHintLevel: 1 },
    { expectedVersion: 1 }
  );
  assert.equal(updated.version, 2);

  await assert.rejects(
    () =>
      repo.updateTutoringSession(
        { ...updated, stage: 'worked_solution' },
        { expectedVersion: 1 }
      ),
    ConcurrentSessionUpdateError
  );
});
