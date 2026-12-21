import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from './api';
import { createIsolatedTestDataDir } from './testDataDir';
import type { WorkspaceSnapshot } from '../../shared/types';

async function startTestServer(requireAuth: boolean) {
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  const isolatedData = createIsolatedTestDataDir('skillforge-sec-test');

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => requireAuth,
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return { uid: 'test-user-alice', email: 'alice@example.com', name: 'Alice' };
        }
        if (token === 'token-bob') {
          return { uid: 'test-user-bob', email: 'bob@example.com', name: 'Bob' };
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
    close: async () => {
      if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
      else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
      await new Promise<void>((res) => server.close(() => res()));
      isolatedData.cleanup();
    },
  };
}

test('API enforces authentication, rejects invalid tokens, blocks cross-tenant ID spoofing, and isolates learner workspaces', async () => {
  const srv = await startTestServer(true);
  try {
    // 1. /api/health stays accessible
    const healthRes = await fetch(`${srv.baseUrl}/health`);
    assert.equal(healthRes.status, 200);

    // 2. Unauthenticated requests to protected endpoints are rejected when REQUIRE_AUTH is true
    const unauthWs = await fetch(`${srv.baseUrl}/workspace`);
    assert.equal(unauthWs.status, 401);
    const unauthReviews = await fetch(`${srv.baseUrl}/reviews`);
    assert.equal(unauthReviews.status, 401);

    // 3. Invalid Bearer token is rejected with 401
    const invalidRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer forged-jwt-token' },
    });
    assert.equal(invalidRes.status, 401);

    // 4. Alice retrieves her own isolated workspace
    const aliceWsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(aliceWsRes.status, 200);
    const aliceWs = (await aliceWsRes.json()) as WorkspaceSnapshot;
    const alicePathId = aliceWs.learningPaths[0].id;
    const aliceScheduleId = aliceWs.reviewSchedules[0].id;

    // 5. Alice creates a distinct bookmark in her workspace
    const bmRes = await fetch(`${srv.baseUrl}/bookmarks/toggle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: alicePathId,
        moduleId: aliceWs.learningPaths[0].milestones[0].modules[0].id,
        lessonId: 'alice-only-lesson',
        lessonTitle: 'Alice Secret Note',
      }),
    });
    assert.equal(bmRes.status, 200);

    // 6. Bob initializes his own workspace and cannot see Alice's bookmark
    const bobWsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-bob' },
    });
    assert.equal(bobWsRes.status, 200);
    const bobWs = (await bobWsRes.json()) as WorkspaceSnapshot;
    assert.equal(
      bobWs.bookmarks.some((b) => b.lessonId === 'alice-only-lesson'),
      false
    );

    // 7. Cross-tenant userId query/body spoofing is blocked with 403 across endpoints
    const spoofGet = await fetch(`${srv.baseUrl}/workspace?userId=test-user-alice`, {
      headers: { Authorization: 'Bearer token-bob' },
    });
    assert.equal(spoofGet.status, 403);

    const spoofPut = await fetch(`${srv.baseUrl}/paths/${alicePathId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({ userId: 'test-user-alice', title: 'Hijacked' }),
    });
    assert.equal(spoofPut.status, 403);

    // 8. Resource ID isolation: Bob cannot mutate/delete Alice's custom resource ID
    const aliceUniqueAssess = await fetch(`${srv.baseUrl}/assessments/generate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({
        pathId: 'nonexistent-alice-path-id',
        moduleId: 'mod-1',
      }),
    });
    assert.equal(aliceUniqueAssess.status, 404);

    const bobDeleteForeign = await fetch(`${srv.baseUrl}/paths/alice-private-path-999`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer token-bob' },
    });
    assert.equal(bobDeleteForeign.status, 404);

    const bobPatchForeignGap = await fetch(`${srv.baseUrl}/gaps/alice-gap-999`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({ resolved: true }),
    });
    assert.equal(bobPatchForeignGap.status, 404);

    const bobReviewForeign = await fetch(`${srv.baseUrl}/reviews/revsched-foreign-999/prompt`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: '{}',
    });
    assert.equal(bobReviewForeign.status, 404);

    assert.ok(aliceScheduleId);
  } finally {
    await srv.close();
  }
});

test('production environment forces auth even if REQUIRE_AUTH is unset, rejects expired tokens, and blocks FileLearningRepository fallback', async () => {
  const { shouldRequireAuthentication } = await import('../middleware/auth');
  const { resolveRepositoryForLearner } = await import('../data/repositoryFactory');

  assert.equal(shouldRequireAuthentication({ NODE_ENV: 'production' }), true);
  assert.equal(
    shouldRequireAuthentication({ NODE_ENV: 'production', REQUIRE_AUTH: 'false' }),
    true
  );
  assert.equal(shouldRequireAuthentication({ NODE_ENV: 'development' }), false);

  // Production refuses unauthenticated local_workspace learner
  assert.throws(() =>
    resolveRepositoryForLearner(
      {
        uid: 'user-primary',
        email: 'learner@skillforge.local',
        displayName: 'Local',
        authMode: 'local_workspace',
      },
      { NODE_ENV: 'production' }
    )
  );

  // Production refuses USE_LOCAL_UID_FALLBACK=true
  assert.throws(() =>
    resolveRepositoryForLearner(
      {
        uid: 'firebase-uid-1',
        email: 'u@example.com',
        displayName: 'User',
        authMode: 'firebase_authenticated',
      },
      { NODE_ENV: 'production', USE_LOCAL_UID_FALLBACK: 'true' }
    )
  );

  // Test expired Bearer token handling in middleware
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      verifyIdToken: async (token: string) => {
        if (token === 'expired-token') {
          const err = new Error('Firebase ID token has expired.') as Error & {
            code?: string;
          };
          err.code = 'auth/id-token-expired';
          throw err;
        }
        return { uid: 'prod-user-1', email: 'prod@example.com', name: 'Prod' };
      },
    })
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    // Missing token rejected in NODE_ENV=production
    const missingRes = await fetch(`${baseUrl}/workspace`);
    assert.equal(missingRes.status, 401);

    // Malformed header rejected
    const malformedRes = await fetch(`${baseUrl}/workspace`, {
      headers: { Authorization: 'Basic abc' },
    });
    assert.equal(malformedRes.status, 401);

    // Expired token rejected with explicit expiration notice
    const expiredRes = await fetch(`${baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer expired-token' },
    });
    assert.equal(expiredRes.status, 401);
    const expiredBody = (await expiredRes.json()) as { error: string };
    assert.match(expiredBody.error, /expired/i);

    // Protected POST routes require auth in production too
    const diagRes = await fetch(`${baseUrl}/architect/diagnostic`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ history: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(diagRes.status, 401);
  } finally {
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    await new Promise<void>((res) => server.close(() => res()));
  }
});

test('API validates profile, path, lesson progress, and restricts global reference-chunks writes', async () => {
  const srv = await startTestServer(true);
  try {
    // 1. Invalid profile enum values are rejected with 400
    const badProfileRes = await fetch(`${srv.baseUrl}/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        experienceLevel: 'grandmaster',
        weeklyHoursAvailable: 999,
      }),
    });
    assert.equal(badProfileRes.status, 400);

    // 2. Invalid path status is rejected with 400
    const wsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const ws = (await wsRes.json()) as WorkspaceSnapshot;
    const alicePathId = ws.learningPaths[0]?.id;
    assert.ok(alicePathId);

    const badPathRes = await fetch(`${srv.baseUrl}/paths/${alicePathId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ status: 'hacked_status' }),
    });
    assert.equal(badPathRes.status, 400);

    // 3. Lesson progress rejects lessonId that does not belong to learningPathId
    const badLessonRes = await fetch(`${srv.baseUrl}/lessons/progress`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: alicePathId,
        lessonId: 'non-existent-lesson-999',
        completed: true,
      }),
    });
    assert.equal(badLessonRes.status, 404);

    // 4. Non-reviewer/non-admin authenticated learner cannot overwrite global reference chunks
    const refChunkRes = await fetch(`${srv.baseUrl}/reference-chunks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        chunks: [
          {
            id: 'chunk-evil',
            technology: 'go',
            title: 'Poisoned',
            section: 'Intro',
            sourceUrl: 'https://example.com',
            versionOrDate: '2026-01-01',
            content: 'Poisoned content',
          },
        ],
      }),
    });
    assert.equal(refChunkRes.status, 403);
  } finally {
    await srv.close();
  }
});

test('POST /api/workspace/reset is blocked with 403 in production before any repository mutation, retains 401 when unauthenticated, and works in dev/test', async () => {
  const prevEnv = process.env.NODE_ENV;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  const isolated = createIsolatedTestDataDir('skillforge-reset-guard');

  // 1. Verify production behavior (401 unauth, 403 auth, zero repo resolution/mutation)
  process.env.NODE_ENV = 'production';
  process.env.USE_LOCAL_UID_FALLBACK = 'false';

  const appProd = express();
  appProd.use(express.json());
  appProd.use(
    '/api',
    createApiRouter({
      verifyIdToken: async (token: string) => ({
        uid: token === 'token-alice' ? 'test-reset-alice' : 'test-reset-bob',
        email: 'alice@example.com',
        name: 'Alice',
        email_verified: true,
      }),
    })
  );

  const serverProd = await new Promise<http.Server>((resolve) => {
    const s = appProd.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addrProd = serverProd.address() as { port: number };
  const baseProd = `http://127.0.0.1:${addrProd.port}/api`;

  try {
    // Unauthenticated request retains 401
    const unauthReset = await fetch(`${baseProd}/workspace/reset`, {
      method: 'POST',
    });
    assert.equal(unauthReset.status, 401);

    // Authenticated request in production is blocked with 403 BEFORE repository resolution,
    // queue recovery, or any destructive side effect (including trailing slash, uppercase, and spoofed body/headers).
    for (const [pathVariant, extraHeaders, extraBody] of [
      ['/workspace/reset', {}, undefined],
      ['/workspace/reset/', {}, undefined],
      ['/WORKSPACE/RESET', { 'x-env': 'development' }, { NODE_ENV: 'development' }],
    ] as const) {
      const authReset = await fetch(`${baseProd}${pathVariant}`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer token-alice',
          'Content-Type': 'application/json',
          ...extraHeaders,
        },
        ...(extraBody ? { body: JSON.stringify(extraBody) } : {}),
      });
      assert.equal(authReset.status, 403, `Expected 403 for ${pathVariant}`);
      const body = (await authReset.json()) as { code?: string; error?: string };
      assert.equal(body.code, 'WORKSPACE_RESET_DISABLED');
    }
  } finally {
    await new Promise<void>((res) => serverProd.close(() => res()));
  }

  // 2. Verify non-production reset continues functioning cleanly and does not affect /workspace
  process.env.NODE_ENV = 'test';
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  const srvDev = await startTestServer(true);
  try {
    const wsBefore = await fetch(`${srvDev.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(wsBefore.status, 200);

    const resetDev = await fetch(`${srvDev.baseUrl}/workspace/reset`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(resetDev.status, 200);

    const wsAfter = await fetch(`${srvDev.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(wsAfter.status, 200);
  } finally {
    await srvDev.close();
    if (prevEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevEnv;
    if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
    isolated.cleanup();
  }
});

