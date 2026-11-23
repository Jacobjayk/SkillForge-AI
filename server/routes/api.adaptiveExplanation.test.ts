import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from './api';
import { GeminiServiceError } from '../ai/client';
import type { AdaptiveGeminiClientLike } from '../ai/services/adaptiveExplanationService';
import { resolveRepositoryForLearner } from '../data/repositoryFactory';
import {
  buildAdaptiveExplanationRequest,
  formatAdaptiveContextMetadata,
  formatExampleKindLabel,
} from '../../src/utils/adaptiveExplanationUi';
import type {
  AdaptiveExplanationResponse,
  WorkspaceSnapshot,
} from '../../shared/types';

function createDynamicMockGemini(): AdaptiveGeminiClientLike {
  return {
    models: {
      generateContent: async (args) => {
        const promptText = String(args.contents ?? '');
        const sysText = String(
          (args.config as { systemInstruction?: string } | undefined)
            ?.systemInstruction ?? ''
        );

        const strategyMatch = sysText.match(/strategyId MUST equal "([^"]+)"/);
        const formatMatch = sysText.match(/instructionalFormat MUST equal "([^"]+)"/);
        const strategyId = strategyMatch?.[1] ?? 'conceptual_explanation';
        const instructionalFormat = formatMatch?.[1] ?? 'coding_and_debugging';
        const isNonProg = sysText.includes('NON-PROGRAMMING DISCIPLINE');
        const hasMisconception = promptText.includes('[');

        const payload = {
          teachingObjective: `Targeted ${strategyId} objective for lesson`,
          strategyId,
          instructionalFormat,
          opening:
            'Here is a tailored explanation calibrated to your current progress.',
          coreExplanation:
            'We examine the underlying lifetime boundary invariant step by step so you can reason reliably without guessing.',
          concreteExample: {
            title: isNonProg ? 'Applied Boundary Scenario' : 'Scoped Service Trace',
            format: isNonProg ? 'scenario' : 'code',
            ...(isNonProg ? {} : { language: 'csharp' }),
            content: isNonProg
              ? 'Request A resolves Scoped state cleanly while Request B stays isolated.'
              : 'builder.Services.AddScoped<IOrderRepo, SqlOrderRepo>();',
            walkthrough:
              'Each HTTP request creates a fresh scope so short-lived dependencies are disposed safely.',
          },
          ...(hasMisconception
            ? {
                commonMisunderstanding: {
                  misconceptionLabel: 'Misconception addressed',
                  whyItHappens: 'Container registration looks global at startup.',
                  correction: 'Scope resolution happens per request scope, not at startup.',
                },
              }
            : {}),
          practicalConnection:
            'Prevents stale connections and cross-request data corruption in production.',
          keyTakeaway:
            'Never inject a shorter-lived service into a longer-lived singleton.',
          understandingCheck: {
            prompt:
              'What happens when a Singleton holds a direct reference to a Scoped DbContext?',
            expectedReasoning:
              'The DbContext becomes captive to the Singleton and is shared unsafely across requests.',
            selfCheckNote: 'Self-check only — does not promote mastery.',
          },
        };

        return { text: JSON.stringify(payload) };
      },
    },
  };
}

async function startExplainTestServer(aiClient: AdaptiveGeminiClientLike) {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const aliceUid = `explain-alice-${runTag}`;
  const bobUid = `explain-bob-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      adaptiveExplanationAiClient: aiClient,
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return { uid: aliceUid, email: 'alice@example.com', name: 'Alice' };
        }
        if (token === 'token-bob') {
          return { uid: bobUid, email: 'bob@example.com', name: 'Bob' };
        }
        throw new Error('Invalid token');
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

test('POST /api/lessons/explain generates explanation, rotates on explain_differently, persists interaction only, and enforces isolation without mastery mutation', async () => {
  const srv = await startExplainTestServer(createDynamicMockGemini());
  try {
    const wsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(wsRes.status, 200);
    const initialSnap = (await wsRes.json()) as WorkspaceSnapshot;

    const pathObj = initialSnap.learningPaths[0];
    const modObj = pathObj.milestones[0].modules[0];
    const lessonObj = modObj.lessons[0];
    const targetCompId = modObj.competencyIds[0];
    const compBefore = initialSnap.competencies.find((c) => c.id === targetCompId)!;
    const evidenceCountBefore = initialSnap.competencyEvidence.length;

    // 1. First adaptive explanation call (with client-supplied spoof proficiency that MUST be ignored)
    const explainRes1 = await fetch(`${srv.baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: pathObj.id,
        moduleId: modObj.id,
        lessonId: lessonObj.id,
        requestMode: 'help_understand',
        proficiency: 'mastered',
        confidenceScore: 100,
      }),
    });
    assert.equal(explainRes1.status, 200);
    const body1 = (await explainRes1.json()) as AdaptiveExplanationResponse;
    assert.equal(body1.contextSummary.targetCompetencyCode, compBefore.code);
    assert.notEqual(body1.contextSummary.proficiency, 'mastered');
    assert.equal(body1.interaction.eventType, 'adaptive_explanation');

    // UI helper metadata formatting check (zero-pill string list)
    const meta = formatAdaptiveContextMetadata(body1);
    assert.ok(meta.includes(body1.strategyDecision.strategyLabel));
    assert.equal(formatExampleKindLabel(body1.explanation.concreteExample.format), 'Code Walkthrough');

    // 2. Request "Explain differently" -> rotates away from previous strategy
    const uiReq = buildAdaptiveExplanationRequest({
      learningPathId: pathObj.id,
      moduleId: modObj.id,
      lessonId: lessonObj.id,
      competencyId: targetCompId,
      requestMode: 'explain_differently',
      currentResponse: body1,
    });
    assert.equal(uiReq.markPreviousUnsuccessful, true);
    assert.equal(uiReq.previousStrategyId, body1.strategyDecision.strategyId);

    const explainRes2 = await fetch(`${srv.baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify(uiReq),
    });
    assert.equal(explainRes2.status, 200);
    const body2 = (await explainRes2.json()) as AdaptiveExplanationResponse;
    assert.notEqual(
      body2.strategyDecision.strategyId,
      body1.strategyDecision.strategyId
    );
    assert.ok(
      body2.strategyDecision.avoidedStrategies.includes(
        body1.strategyDecision.strategyId
      )
    );

    // 3. Verify NO mastery promotion, NO evidence creation, and bounded interaction log persisted
    const afterRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const afterSnap = (await afterRes.json()) as WorkspaceSnapshot;
    const compAfter = afterSnap.competencies.find((c) => c.id === targetCompId)!;
    assert.equal(compAfter.status, compBefore.status);
    assert.equal(compAfter.confidenceScore, compBefore.confidenceScore);
    assert.equal(afterSnap.competencyEvidence.length, evidenceCountBefore);

    const aliceRepo = resolveRepositoryForLearner(
      {
        uid: srv.aliceUid,
        email: 'alice@example.com',
        displayName: 'Alice',
        authMode: 'firebase_authenticated',
      },
      { ...process.env, NODE_ENV: 'test', USE_LOCAL_UID_FALLBACK: 'true' }
    );
    const logs = await aliceRepo.listTeachingInteractions({
      competencyId: targetCompId,
    });
    assert.equal(
      logs.filter((l) => l.eventType === 'adaptive_explanation').length,
      2
    );

    // 4. Cross-user isolation: Bob cannot explain Alice's custom path ID
    const bobPathId = 'alice-only-path';
    await aliceRepo.saveLearningPath(
      {
        ...pathObj,
        id: bobPathId,
        userId: srv.aliceUid,
        milestones: [
          {
            ...pathObj.milestones[0],
            id: 'ms-alice-only',
            learningPathId: bobPathId,
            modules: [
              {
                ...modObj,
                id: 'mod-alice-only',
                milestoneId: 'ms-alice-only',
                competencyIds: ['comp-alice-only'],
                lessons: [{ ...lessonObj, id: 'les-alice-only', moduleId: 'mod-alice-only' }],
              },
            ],
          },
        ],
      },
      [
        {
          ...compBefore,
          id: 'comp-alice-only',
          learningPathId: bobPathId,
        },
      ],
      []
    );

    const bobAttempt = await fetch(`${srv.baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({
        learningPathId: bobPathId,
        moduleId: 'mod-alice-only',
        lessonId: 'les-alice-only',
      }),
    });
    assert.equal(bobAttempt.status, 404);

    // 5. Cross-tenant userId spoof -> 403
    const spoofRes = await fetch(`${srv.baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({
        userId: srv.aliceUid,
        learningPathId: pathObj.id,
        moduleId: modObj.id,
        lessonId: lessonObj.id,
      }),
    });
    assert.equal(spoofRes.status, 403);

    // 6. Invalid request validation -> 400
    const badModeRes = await fetch(`${srv.baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: pathObj.id,
        moduleId: modObj.id,
        lessonId: lessonObj.id,
        requestMode: 'grant_mastery_now',
      }),
    });
    assert.equal(badModeRes.status, 400);
  } finally {
    await srv.close();
  }
});

test('POST /api/lessons/explain returns Gemini error cleanly without persisting interaction on AI failure', async () => {
  const failingAi: AdaptiveGeminiClientLike = {
    models: {
      generateContent: async () => {
        throw new GeminiServiceError('GEMINI_API_KEY missing', 503, 'MISSING_API_KEY');
      },
    },
  };
  const srv = await startExplainTestServer(failingAi);
  try {
    const wsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const snap = (await wsRes.json()) as WorkspaceSnapshot;
    const pathObj = snap.learningPaths[0];
    const modObj = pathObj.milestones[0].modules[0];
    const lessonObj = modObj.lessons[0];

    const res = await fetch(`${srv.baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: pathObj.id,
        moduleId: modObj.id,
        lessonId: lessonObj.id,
      }),
    });
    assert.equal(res.status, 503);
    const errBody = (await res.json()) as { error?: string; code?: string };
    assert.equal(errBody.code, 'MISSING_API_KEY');

    const aliceRepo = resolveRepositoryForLearner(
      {
        uid: srv.aliceUid,
        email: 'alice@example.com',
        displayName: 'Alice',
        authMode: 'firebase_authenticated',
      },
      { ...process.env, NODE_ENV: 'test', USE_LOCAL_UID_FALLBACK: 'true' }
    );
    const logs = await aliceRepo.listTeachingInteractions();
    assert.equal(
      logs.filter((l) => l.eventType === 'adaptive_explanation').length,
      0
    );
  } finally {
    await srv.close();
  }
});
