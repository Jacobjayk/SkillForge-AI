import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type { LabHintResponse } from '../../../shared/types';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';
import { resetInMemoryUsageGuardrailsForTests } from '../../ai/usageGuardrails';
import { getPublicLabExercises } from '../exercises';

test('POST /api/labs/hint returns Zod-validated progressive tips routed via BYOK tutoring model and validates inputs', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const { cleanup } = createIsolatedTestDataDir('lab-hints-api');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                title: 'Check your boundary condition',
                tip: 'Look closely at how your rate limiter handles timestamps that fall exactly on the window boundary.',
                focusArea: 'Sliding window expiration check',
                checkQuestion:
                  'What happens when a request arrives at exactly windowStart + windowMs?',
              }),
            },
          },
        ],
        usage: { prompt_tokens: 180, completion_tokens: 60, total_tokens: 240 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      aiProviderFetch: mockFetch,
      verifyIdToken: async (token) => ({
        uid: token,
        email: `${token}@skillforge.test`,
        name: token,
        email_verified: true,
      }),
    })
  );

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const headers = {
      'Content-Type': 'application/json',
      Authorization: 'Bearer learner-lab-hint',
    };

    // Configure BYOK OpenAI provider
    const createRes = await fetch(`${baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        provider: 'openai',
        label: 'Lab Coach OpenAI',
        model: 'gpt-4o-mini',
        apiKey: 'sk-lab-hint-test-123456',
        isActive: true,
      }),
    });
    assert.equal(createRes.status, 201);

    const firstEx = getPublicLabExercises()[0];
    assert.ok(firstEx);

    // 1. Valid Level 1 hint request
    const hintRes = await fetch(`${baseUrl}/api/labs/hint`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        exerciseId: firstEx.id,
        language: firstEx.language,
        files: firstEx.starterFiles,
        hintLevel: 1,
        failedTestNames: ['handles boundary window'],
        learnerQuestion: 'Why does the second call fail?',
      }),
    });
    assert.equal(hintRes.status, 200);
    assert.equal(hintRes.headers.get('x-ai-provider'), 'openai');
    assert.equal(hintRes.headers.get('x-ai-model'), 'gpt-4o-mini');

    const hintBody = (await hintRes.json()) as { hint: LabHintResponse };
    assert.equal(hintBody.hint.level, 1);
    assert.equal(hintBody.hint.levelLabel, 'Conceptual Nudge');
    assert.equal(hintBody.hint.marksAttemptAssisted, true);
    assert.ok(hintBody.hint.tip.length > 10);

    // 2. Invalid hintLevel -> 400
    const badLevel = await fetch(`${baseUrl}/api/labs/hint`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        exerciseId: firstEx.id,
        language: firstEx.language,
        files: firstEx.starterFiles,
        hintLevel: 99,
      }),
    });
    assert.equal(badLevel.status, 400);

    // 3. Unknown exerciseId -> 404
    const missingEx = await fetch(`${baseUrl}/api/labs/hint`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        exerciseId: 'nonexistent-lab-999',
        language: firstEx.language,
        files: firstEx.starterFiles,
        hintLevel: 1,
      }),
    });
    assert.equal(missingEx.status, 404);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevLocalFallback === undefined) {
      delete process.env.USE_LOCAL_UID_FALLBACK;
    } else {
      process.env.USE_LOCAL_UID_FALLBACK = prevLocalFallback;
    }
    cleanup();
  }
});
