import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from './api';
import { resolveRepositoryForLearner } from '../data/repositoryFactory';
import { getPublicLabExercises } from '../labs/exercises';
import type {
  Competency,
  LabExercise,
  LearningPath,
  WorkspaceSnapshot,
} from '../../shared/types';

async function startLabTestServer() {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const aliceUid = `lab-ctx-alice-${runTag}`;
  const bobUid = `lab-ctx-bob-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return {
            uid: aliceUid,
            email: 'alice-labs@example.com',
            name: 'Alice',
          };
        }
        if (token === 'token-bob') {
          return {
            uid: bobUid,
            email: 'bob-labs@example.com',
            name: 'Bob',
          };
        }
        throw new Error('Invalid Firebase ID token');
      },
    })
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  return {
    baseUrl,
    aliceUid,
    bobUid,
    close: async () => {
      if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
      else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
      await new Promise<void>((res) => server.close(() => res()));
      const usersDir = path.resolve(process.cwd(), '.skillforge-data', 'users');
      for (const uid of [aliceUid, bobUid]) {
        const f = path.join(usersDir, `${uid}.json`);
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
      }
    },
  };
}

test('Labs routes disambiguate duplicate competency codes across paths, validate ownership/path match, and reject invalid or ambiguous context', async () => {
  const srv = await startLabTestServer();
  const ALICE_UID = srv.aliceUid;
  try {
    // 1. Initialize isolated workspaces for Alice and Bob
    const aliceWsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(aliceWsRes.status, 200);
    const aliceInitial = (await aliceWsRes.json()) as WorkspaceSnapshot;

    const bobWsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-bob' },
    });
    assert.equal(bobWsRes.status, 200);

    const origCompAsp102 = aliceInitial.competencies.find(
      (c) =>
        c.learningPathId === 'path-aspnet-prod' && c.code === 'ASP-102'
    );
    assert.ok(origCompAsp102, 'Seed workspace should include ASP-102 competency');

    // Add a second ACTIVE learning path for Alice that duplicates competency code ASP-102
    const aliceRepo = resolveRepositoryForLearner(
      {
        uid: ALICE_UID,
        email: 'alice-labs@example.com',
        displayName: 'Alice',
        authMode: 'firebase_authenticated',
      },
      { ...process.env, NODE_ENV: 'test', USE_LOCAL_UID_FALLBACK: 'true' }
    );
    const secondPathId = 'lp-resilience-duplicate';
    const secondCompId = 'comp-dup-asp102';
    const secondPath: LearningPath = {
      id: secondPathId,
      userId: ALICE_UID,
      goalId: 'goal-resilience-2',
      title: 'Distributed Resilience Track',
      subject: 'Backend Resilience',
      overallObjective: 'Implement rate limiters and fault tolerance',
      startingProficiency: 'intermediate',
      desiredProficiency: 'advanced',
      suggestedDurationWeeks: 3,
      status: 'active',
      approvedAt: '2026-11-18T00:00:00.000Z',
      prerequisites: [],
      completionCriteria: [],
      milestones: [],
      projects: [],
      createdAt: '2026-11-18T00:00:00.000Z',
      updatedAt: '2026-11-18T00:00:00.000Z',
    };
    const secondComp: Competency = {
      id: secondCompId,
      learningPathId: secondPathId,
      code: 'ASP-102',
      title: 'Rate Limiting & Traffic Shaping',
      description: 'Second path competency sharing code ASP-102',
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
    };
    await aliceRepo.saveLearningPath(secondPath, [secondComp], []);

    const tokenBucketMeta = getPublicLabExercises().find(
      (e) => e.id === 'lab-js-token-bucket'
    );
    assert.ok(tokenBucketMeta);
    const validFiles = tokenBucketMeta.starterFiles;

    // 2. With TWO active paths sharing ASP-102, GET /labs/exercises without learningPathId must NOT silently bind the first match
    const ambiguousListRes = await fetch(`${srv.baseUrl}/labs/exercises`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(ambiguousListRes.status, 200);
    const ambiguousListBody = (await ambiguousListRes.json()) as {
      exercises: LabExercise[];
    };
    const listedBucketNoPath = ambiguousListBody.exercises.find(
      (e) => e.id === 'lab-js-token-bucket'
    );
    assert.ok(listedBucketNoPath);
    assert.equal(listedBucketNoPath.competencyId, undefined);
    assert.equal(listedBucketNoPath.learningPathId, undefined);

    // 3. With TWO active paths sharing ASP-102, POST /labs/run without learningPathId or competencyId must reject with 409
    const ambiguousRunRes = await fetch(`${srv.baseUrl}/labs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        exerciseId: 'lab-js-token-bucket',
        exerciseTitle: tokenBucketMeta.title,
        language: 'javascript',
        files: validFiles,
      }),
    });
    assert.equal(ambiguousRunRes.status, 409);

    // 4. GET /labs/exercises?learningPathId=<secondPathId> resolves strictly to secondCompId
    const scopedListRes = await fetch(
      `${srv.baseUrl}/labs/exercises?learningPathId=${encodeURIComponent(secondPathId)}`,
      {
        headers: { Authorization: 'Bearer token-alice' },
      }
    );
    assert.equal(scopedListRes.status, 200);
    const scopedListBody = (await scopedListRes.json()) as {
      exercises: LabExercise[];
    };
    const listedBucketScoped = scopedListBody.exercises.find(
      (e) => e.id === 'lab-js-token-bucket'
    );
    assert.equal(listedBucketScoped?.competencyId, secondCompId);
    assert.equal(listedBucketScoped?.learningPathId, secondPathId);

    // 5. POST /labs/run with explicit learningPathId attributes evidence strictly to secondCompId (never path-aspnet-prod)
    const scopedRunRes = await fetch(`${srv.baseUrl}/labs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        exerciseId: 'lab-js-token-bucket',
        exerciseTitle: tokenBucketMeta.title,
        language: 'javascript',
        files: validFiles,
        learningPathId: secondPathId,
        sessionId: 'sess-scoped-1',
      }),
    });
    assert.equal(scopedRunRes.status, 200);
    const scopedRunBody = (await scopedRunRes.json()) as {
      submission: { learningPathId?: string; competencyId?: string };
      evidence?: { competencyId: string };
      competency?: Competency;
    };
    assert.equal(scopedRunBody.submission.learningPathId, secondPathId);
    assert.equal(scopedRunBody.submission.competencyId, secondCompId);
    assert.equal(scopedRunBody.evidence?.competencyId, secondCompId);
    assert.equal(scopedRunBody.competency?.id, secondCompId);

    const afterScopedWs = await (
      await fetch(`${srv.baseUrl}/workspace`, {
        headers: { Authorization: 'Bearer token-alice' },
      })
    ).json() as WorkspaceSnapshot;
    const origAfterScoped = afterScopedWs.competencies.find(
      (c) => c.id === origCompAsp102.id
    );
    assert.equal(
      afterScopedWs.competencyEvidence.filter(
        (e) => e.competencyId === origCompAsp102.id
      ).length,
      aliceInitial.competencyEvidence.filter(
        (e) => e.competencyId === origCompAsp102.id
      ).length
    );
    assert.equal(origAfterScoped?.status, origCompAsp102.status);

    // 6. Invalid & cross-path / cross-user contexts must be rejected
    // 6a. Mismatched learningPathId (secondPathId) + competencyId from first path (origCompAsp102.id)
    const mismatchRunRes = await fetch(`${srv.baseUrl}/labs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        exerciseId: 'lab-js-token-bucket',
        exerciseTitle: tokenBucketMeta.title,
        language: 'javascript',
        files: validFiles,
        learningPathId: secondPathId,
        competencyId: origCompAsp102.id,
      }),
    });
    assert.equal(mismatchRunRes.status, 400);

    // 6b. Foreign learner (Bob) trying to attribute to Alice's competencyId or learningPathId
    const bobStealCompRes = await fetch(`${srv.baseUrl}/labs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({
        exerciseId: 'lab-js-token-bucket',
        exerciseTitle: tokenBucketMeta.title,
        language: 'javascript',
        files: validFiles,
        competencyId: secondCompId,
      }),
    });
    assert.equal(bobStealCompRes.status, 404);

    const bobStealPathExercisesRes = await fetch(
      `${srv.baseUrl}/labs/exercises?learningPathId=${encodeURIComponent(secondPathId)}`,
      {
        headers: { Authorization: 'Bearer token-bob' },
      }
    );
    assert.equal(bobStealPathExercisesRes.status, 404);

    // 6c. Empty/malformed context IDs rejected with 400
    const blankQueryRes = await fetch(
      `${srv.baseUrl}/labs/exercises?learningPathId=%20%20`,
      {
        headers: { Authorization: 'Bearer token-alice' },
      }
    );
    assert.equal(blankQueryRes.status, 400);

    const blankBodyIdRes = await fetch(`${srv.baseUrl}/labs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        exerciseId: 'lab-js-token-bucket',
        language: 'javascript',
        files: validFiles,
        competencyId: '   ',
      }),
    });
    assert.equal(blankBodyIdRes.status, 400);

    // 7. When first path is completed and secondPathId is the sole active path, omitting learningPathId selects sole active path unambiguously
    const completeFirstRes = await fetch(
      `${srv.baseUrl}/paths/path-aspnet-prod`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer token-alice',
        },
        body: JSON.stringify({ status: 'completed' }),
      }
    );
    assert.equal(completeFirstRes.status, 200);

    const activeListRes = await fetch(`${srv.baseUrl}/labs/exercises`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(activeListRes.status, 200);
    const activeListBody = (await activeListRes.json()) as {
      exercises: LabExercise[];
    };
    const activeBucket = activeListBody.exercises.find(
      (e) => e.id === 'lab-js-token-bucket'
    );
    assert.equal(activeBucket?.competencyId, secondCompId);
    assert.equal(activeBucket?.learningPathId, secondPathId);

    const activeRunRes = await fetch(`${srv.baseUrl}/labs/run`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        exerciseId: 'lab-js-token-bucket',
        exerciseTitle: tokenBucketMeta.title,
        language: 'javascript',
        files: validFiles,
        sessionId: 'sess-active-2',
      }),
    });
    assert.equal(activeRunRes.status, 200);
    const activeRunBody = (await activeRunRes.json()) as {
      submission: { learningPathId?: string; competencyId?: string };
      evidence?: { competencyId: string };
    };
    assert.equal(activeRunBody.submission.learningPathId, secondPathId);
    assert.equal(activeRunBody.submission.competencyId, secondCompId);
    assert.equal(activeRunBody.evidence?.competencyId, secondCompId);
  } finally {
    await srv.close();
  }
});
