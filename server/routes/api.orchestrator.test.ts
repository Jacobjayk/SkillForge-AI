import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {
  LearnerOrchestrationPlan,
  WorkspaceSnapshot,
} from '../../shared/types';
import { createApiRouter } from './api';
import { createIsolatedTestDataDir } from './testDataDir';

async function startOrchestratorTestServer() {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const learnerUid = `orch-learner-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  const isolatedData = createIsolatedTestDataDir('skillforge-orch-test');

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      verifyIdToken: async (token: string) => {
        if (token === 'token-learner') {
          return {
            uid: learnerUid,
            email: 'learner-orch@example.com',
            name: 'Orch Learner',
          };
        }
        throw new Error('Invalid token');
      },
    })
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}/api`;
  const learnerFile = path.join(
    isolatedData.dataDir,
    'users',
    `${learnerUid}.json`
  );

  return {
    baseUrl,
    learnerUid,
    learnerFile,
    close: async () => {
      if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
      else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      isolatedData.cleanup();
    },
  };
}

async function jsonFetch<T>(
  url: string,
  token = 'token-learner',
  init?: RequestInit
): Promise<{ status: number; body: T; rawText: string }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });
  const rawText = await res.text();
  return {
    status: res.status,
    body: JSON.parse(rawText) as T,
    rawText,
  };
}

test('Phase 4.7 API: GET /api/orchestrator/recommendation, workspace attachment, security checks, and lesson progress updates', async () => {
  const srv = await startOrchestratorTestServer();
  const { baseUrl } = srv;

  try {
    // 1. Workspace includes orchestratorPlan deterministically
    const ws = await jsonFetch<WorkspaceSnapshot>(`${baseUrl}/workspace`);
    assert.equal(ws.status, 200);
    assert.ok(ws.body.orchestratorPlan);
    assert.ok(ws.body.orchestratorPlan.primaryRecommendation);

    const activePath = ws.body.learningPaths[0];
    const secondMod = activePath.milestones[0]?.modules[1];
    assert.ok(activePath && secondMod);
    const uncompletedLesson = secondMod.lessons.find(
      (l) => !ws.body.progressRecords.some((p) => p.lessonId === l.id && p.completed)
    );
    assert.ok(uncompletedLesson);

    // 2. Unscoped GET /api/orchestrator/recommendation returns full plan
    const recResp = await jsonFetch<{ plan: LearnerOrchestrationPlan }>(
      `${baseUrl}/orchestrator/recommendation`
    );
    assert.equal(recResp.status, 200);
    assert.ok(recResp.body.plan.primaryRecommendation);
    assert.ok(recResp.body.plan.recommendations.length >= 1);

    // 3. Lesson-scoped GET /api/orchestrator/recommendation returns lessonGuidance
    const lessonScoped = await jsonFetch<{ plan: LearnerOrchestrationPlan }>(
      `${baseUrl}/orchestrator/recommendation?learningPathId=${encodeURIComponent(
        activePath.id
      )}&moduleId=${encodeURIComponent(secondMod.id)}&lessonId=${encodeURIComponent(
        uncompletedLesson.id
      )}&competencyId=${encodeURIComponent(secondMod.competencyIds[0] ?? '')}`
    );
    assert.equal(lessonScoped.status, 200);
    assert.ok(lessonScoped.body.plan.lessonGuidance);
    assert.equal(lessonScoped.body.plan.lessonGuidance.lessonId, uncompletedLesson.id);
    assert.ok(lessonScoped.body.plan.lessonGuidance.primaryRecommendation.rationale.length > 0);

    // 4. Unknown learningPathId returns 404
    const missingPath = await jsonFetch<{ error: string }>(
      `${baseUrl}/orchestrator/recommendation?learningPathId=nonexistent-path-999`
    );
    assert.equal(missingPath.status, 404);

    // 5. Cross-tenant query spoof blocked with 403
    const spoofResp = await jsonFetch<{ error: string }>(
      `${baseUrl}/orchestrator/recommendation?userId=someone-else`
    );
    assert.equal(spoofResp.status, 403);

    // 6. Toggling lesson completion immediately prevents recommending that lesson as learn_new_concept
    const toggleResp = await jsonFetch<{ completed: boolean; lessonId: string }>(
      `${baseUrl}/lessons/progress`,
      'token-learner',
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: activePath.id,
          lessonId: uncompletedLesson.id,
          completed: true,
        }),
      }
    );
    assert.equal(toggleResp.status, 200);
    assert.equal(toggleResp.body.completed, true);

    const updatedWs = await jsonFetch<WorkspaceSnapshot>(`${baseUrl}/workspace`);
    assert.equal(updatedWs.status, 200);
    const updatedLearnForCompletedLesson = updatedWs.body.orchestratorPlan?.recommendations.find(
      (r) => r.actionType === 'learn_new_concept' && r.lessonId === uncompletedLesson.id
    );
    assert.equal(updatedLearnForCompletedLesson, undefined);
  } finally {
    await srv.close();
  }
});
