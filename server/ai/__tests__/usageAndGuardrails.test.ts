import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AIUsageDashboardResponse } from '../../../shared/types';
import { calculateAIUsageCost, lookupModelPricing } from '../pricingRegistry';
import { resetInMemoryUsageGuardrailsForTests } from '../usageGuardrails';
import { createApiRouter } from '../../routes/api';
import { FileLearningRepository } from '../../data/repository';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';

interface TestServerHandle {
  baseUrl: string;
  dataDir: string;
  close: () => Promise<void>;
}

async function startUsageTestServer(options: {
  aiProviderFetch: typeof fetch;
}): Promise<TestServerHandle> {
  const { dataDir, cleanup } = createIsolatedTestDataDir('phase50-usage');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      aiProviderFetch: options.aiProviderFetch,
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

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    dataDir,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (prevLocalFallback === undefined) {
        delete process.env.USE_LOCAL_UID_FALLBACK;
      } else {
        process.env.USE_LOCAL_UID_FALLBACK = prevLocalFallback;
      }
      cleanup();
    },
  };
}

test('Pricing registry distinguishes estimated_registry, provider_reported, unavailable, and custom overrides', () => {
  // 1. Known model -> estimated_registry
  const est = calculateAIUsageCost({
    provider: 'openai',
    model: 'gpt-4o-mini',
    inputTokens: 1_000_000,
    outputTokens: 1_000_000,
  });
  assert.equal(est.costSource, 'estimated_registry');
  assert.equal(est.actualCostUsd, null);
  assert.ok(est.estimatedCostUsd !== null && Math.abs(est.estimatedCostUsd - 0.75) < 1e-6);

  // 2. Provider-reported actual cost -> provider_reported
  const actual = calculateAIUsageCost({
    provider: 'openrouter',
    model: 'openai/gpt-4o-mini',
    inputTokens: 500,
    outputTokens: 250,
    providerReportedCostUsd: 0.0042,
  });
  assert.equal(actual.costSource, 'provider_reported');
  assert.equal(actual.actualCostUsd, 0.0042);

  // 3. Unknown / local custom model -> unavailable (never invents cost)
  const unknown = calculateAIUsageCost({
    provider: 'openai_compatible',
    model: 'local-llama-3-8b',
    inputTokens: 1000,
    outputTokens: 500,
  });
  assert.equal(unknown.costSource, 'unavailable');
  assert.equal(unknown.estimatedCostUsd, null);
  assert.equal(unknown.actualCostUsd, null);

  // 4. Missing tokens -> unavailable (never invents token counts or cost)
  const missingTokens = calculateAIUsageCost({
    provider: 'openai',
    model: 'gpt-4o-mini',
    inputTokens: null,
    outputTokens: null,
  });
  assert.equal(missingTokens.costSource, 'unavailable');
  assert.equal(missingTokens.estimatedCostUsd, null);

  // 5. Configurable override via AI_PRICING_OVERRIDES_JSON
  const prev = process.env.AI_PRICING_OVERRIDES_JSON;
  try {
    process.env.AI_PRICING_OVERRIDES_JSON = JSON.stringify([
      {
        provider: 'openai_compatible',
        modelPattern: 'local-llama-3',
        inputPerMillionUsd: 0.1,
        outputPerMillionUsd: 0.2,
      },
    ]);
    const rate = lookupModelPricing('openai_compatible', 'local-llama-3-8b');
    assert.ok(rate);
    assert.equal(rate.inputPerMillionUsd, 0.1);
    const customCalc = calculateAIUsageCost({
      provider: 'openai_compatible',
      model: 'local-llama-3-8b',
      inputTokens: 500_000,
      outputTokens: 500_000,
    });
    assert.equal(customCalc.costSource, 'estimated_registry');
    assert.ok(
      customCalc.estimatedCostUsd !== null &&
        Math.abs(customCalc.estimatedCostUsd - 0.15) < 1e-6
    );
  } finally {
    if (prev === undefined) delete process.env.AI_PRICING_OVERRIDES_JSON;
    else process.env.AI_PRICING_OVERRIDES_JSON = prev;
  }
});

test('Usage persistence survives repository restarts cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-usage-restart-'));
  const dbFile = path.join(dir, 'db.json');
  try {
    const repo1 = new FileLearningRepository(dbFile);
    await repo1.updateAIUsageQuota({
      dailyRequestLimit: 42,
      dailyTokenLimit: 50_000,
      dailyEstimatedCostLimitUsd: 1.5,
      maxConcurrentRequests: 2,
      connectionTestsPerMinute: 5,
    });
    await repo1.recordAIUsage({
      provider: 'openai',
      model: 'gpt-4o-mini',
      taskType: 'mentor',
      status: 'success',
      inputTokens: 120,
      outputTokens: 80,
      totalTokens: 200,
      tokenUsageReported: true,
      latencyMs: 310,
      estimatedCostUsd: 0.000066,
      actualCostUsd: null,
      costSource: 'estimated_registry',
      errorCode: null,
      errorSummary: null,
    });

    // Simulate process restart with a brand new repository instance on the same file
    const repo2 = new FileLearningRepository(dbFile);
    const quota = await repo2.getAIUsageQuota();
    assert.equal(quota.dailyRequestLimit, 42);
    assert.equal(quota.dailyTokenLimit, 50_000);
    assert.equal(quota.dailyEstimatedCostLimitUsd, 1.5);
    assert.equal(quota.maxConcurrentRequests, 2);
    assert.equal(quota.connectionTestsPerMinute, 5);

    const records = await repo2.listAIUsageRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].provider, 'openai');
    assert.equal(records[0].totalTokens, 200);
    assert.equal(records[0].costSource, 'estimated_registry');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('End-to-end Phase 5.0: tenant isolation, token/unreported tracking, quotas, concurrency, 429 handling, and provider switching', async () => {
  resetInMemoryUsageGuardrailsForTests();

  let slowResolve: () => void = () => {};
  let forceRateLimit = false;
  let omitUsageNext = false;

  const mockFetch: typeof fetch = async (url, init) => {
    const urlStr = String(url);
    const bodyStr = typeof init?.body === 'string' ? init.body : '';

    if (forceRateLimit) {
      return new Response(
        JSON.stringify({
          error: {
            message: 'Rate limit exceeded for key sk-secret-alice-leak-test-999999',
          },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (bodyStr.includes('SLOW_CONCURRENCY_CHECK')) {
      await new Promise<void>((resolve) => {
        slowResolve = resolve;
      });
    }

    // Anthropic response
    if (urlStr.includes('anthropic.com')) {
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'Anthropic mentor reply.' }],
          usage: { input_tokens: 150, output_tokens: 50 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // OpenAI / OpenRouter / OpenAI-compatible response
    const payload: Record<string, unknown> = {
      choices: [{ message: { content: 'OpenAI mentor reply.' } }],
    };
    if (!omitUsageNext) {
      payload.usage = {
        prompt_tokens: 400,
        completion_tokens: 100,
        total_tokens: 500,
      };
    } else {
      omitUsageNext = false;
    }

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const srv = await startUsageTestServer({ aiProviderFetch: mockFetch });
  try {
    const headersFor = (uid: string) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${uid}`,
    });

    // 1. Configure OpenAI for Alice and Anthropic for Bob
    const aliceProviderRes = await fetch(`${srv.baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        provider: 'openai',
        label: 'Alice OpenAI',
        model: 'gpt-4o-mini',
        apiKey: 'sk-secret-alice-leak-test-999999',
        isActive: true,
      }),
    });
    assert.equal(aliceProviderRes.status, 201);

    const bobProviderRes = await fetch(`${srv.baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers: headersFor('user-bob'),
      body: JSON.stringify({
        provider: 'anthropic',
        label: 'Bob Anthropic',
        model: 'claude-3-5-haiku-latest',
        apiKey: 'sk-ant-bob-secret-888888',
        isActive: true,
      }),
    });
    assert.equal(bobProviderRes.status, 201);

    // 2. Execute concurrent mentor requests for Alice and Bob
    const [aliceChat, bobChat] = await Promise.all([
      fetch(`${srv.baseUrl}/api/mentor/chat`, {
        method: 'POST',
        headers: headersFor('user-alice'),
        body: JSON.stringify({ message: 'Explain dependency injection', mode: 'mentor' }),
      }),
      fetch(`${srv.baseUrl}/api/mentor/chat`, {
        method: 'POST',
        headers: headersFor('user-bob'),
        body: JSON.stringify({ message: 'Explain middleware pipeline', mode: 'mentor' }),
      }),
    ]);
    assert.equal(aliceChat.status, 200);
    assert.equal(bobChat.status, 200);

    // 3. Verify strict tenant isolation in /api/ai/usage
    const aliceUsage = (await (
      await fetch(`${srv.baseUrl}/api/ai/usage`, { headers: headersFor('user-alice') })
    ).json()) as AIUsageDashboardResponse;
    const bobUsage = (await (
      await fetch(`${srv.baseUrl}/api/ai/usage`, { headers: headersFor('user-bob') })
    ).json()) as AIUsageDashboardResponse;

    assert.equal(aliceUsage.totals.requestCount, 1);
    assert.equal(aliceUsage.totals.totalTokens, 500);
    assert.equal(aliceUsage.recentRequests[0].provider, 'openai');
    assert.equal(aliceUsage.recentRequests[0].taskType, 'mentor');
    assert.equal(aliceUsage.recentRequests[0].costSource, 'estimated_registry');
    assert.ok((aliceUsage.recentRequests[0].estimatedCostUsd ?? 0) > 0);

    assert.equal(bobUsage.totals.requestCount, 1);
    assert.equal(bobUsage.totals.totalTokens, 200);
    assert.equal(bobUsage.recentRequests[0].provider, 'anthropic');

    // 4. Provider without token usage reporting -> null tokens, tokenUsageReported: false, costSource: unavailable
    omitUsageNext = true;
    const noUsageChat = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'No token usage test', mode: 'mentor' }),
    });
    assert.equal(noUsageChat.status, 200);

    const aliceUsageAfterNoTokens = (await (
      await fetch(`${srv.baseUrl}/api/ai/usage`, { headers: headersFor('user-alice') })
    ).json()) as AIUsageDashboardResponse;
    const latestRec = aliceUsageAfterNoTokens.recentRequests[0];
    assert.equal(latestRec.tokenUsageReported, false);
    assert.equal(latestRec.inputTokens, null);
    assert.equal(latestRec.outputTokens, null);
    assert.equal(latestRec.totalTokens, null);
    assert.equal(latestRec.costSource, 'unavailable');
    assert.equal(aliceUsageAfterNoTokens.totals.unreportedTokenRequests, 1);

    // 5. Provider 429 rate-limit error -> recorded as rate_limited, API key redacted from telemetry
    forceRateLimit = true;
    const rateLimitedRes = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'Trigger 429', mode: 'mentor' }),
    });
    forceRateLimit = false;
    assert.equal(rateLimitedRes.status, 429);
    const rlBody = (await rateLimitedRes.json()) as { error: string; code: string };
    assert.equal(rlBody.code, 'RATE_LIMITED');
    assert.ok(!rlBody.error.includes('sk-secret-alice-leak-test-999999'));

    const aliceUsageAfter429 = (await (
      await fetch(`${srv.baseUrl}/api/ai/usage`, { headers: headersFor('user-alice') })
    ).json()) as AIUsageDashboardResponse;
    const rlRec = aliceUsageAfter429.recentRequests[0];
    assert.equal(rlRec.status, 'rate_limited');
    assert.ok(!(rlRec.errorSummary ?? '').includes('sk-secret-alice-leak-test-999999'));

    // 6. Concurrent request limit enforcement (set maxConcurrentRequests = 1 for Alice)
    const patchQuotaRes = await fetch(`${srv.baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        maxConcurrentRequests: 1,
        connectionTestsPerMinute: 2,
      }),
    });
    assert.equal(patchQuotaRes.status, 200);

    const slowPromise = fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'SLOW_CONCURRENCY_CHECK', mode: 'mentor' }),
    });
    // Wait briefly for the first request to enter the mocked fetch
    await new Promise((r) => setTimeout(r, 60));

    const blockedConcurrent = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'Second concurrent request', mode: 'mentor' }),
    });
    assert.equal(blockedConcurrent.status, 429);
    const concBody = (await blockedConcurrent.json()) as { code: string };
    assert.equal(concBody.code, 'RATE_LIMITED');

    // Release slow request and verify slot is freed
    slowResolve?.();
    const slowRes = await slowPromise;
    assert.equal(slowRes.status, 200);

    // 7. Connection test rate limit enforcement (2/min -> 3rd fails with 429)
    const t1 = await fetch(`${srv.baseUrl}/api/ai/providers/test`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test-conn-123456',
      }),
    });
    assert.equal(t1.status, 200);
    const t2 = await fetch(`${srv.baseUrl}/api/ai/providers/test`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test-conn-123456',
      }),
    });
    assert.equal(t2.status, 200);
    const t3 = await fetch(`${srv.baseUrl}/api/ai/providers/test`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        provider: 'openai',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test-conn-123456',
      }),
    });
    assert.equal(t3.status, 429);
    const t3Body = (await t3.json()) as { code: string };
    assert.equal(t3Body.code, 'RATE_LIMITED');

    // 8. Daily quota enforcement (set dailyRequestLimit = 1 for Alice -> blocked with 429 QUOTA_EXCEEDED)
    // Meanwhile Bob's quota is unaffected!
    await fetch(`${srv.baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ dailyRequestLimit: 1 }),
    });
    const quotaBlocked = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'Should hit daily quota', mode: 'mentor' }),
    });
    assert.equal(quotaBlocked.status, 429);
    const quotaBody = (await quotaBlocked.json()) as { code: string };
    assert.equal(quotaBody.code, 'QUOTA_EXCEEDED');

    // Bob is still allowed
    const bobStillWorks = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-bob'),
      body: JSON.stringify({ message: 'Bob unaffected by Alice quota', mode: 'mentor' }),
    });
    assert.equal(bobStillWorks.status, 200);

    // 9. Switching Alice's active provider (OpenAI -> Anthropic) preserves learning progress AND historical usage
    await fetch(`${srv.baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ dailyRequestLimit: 250 }),
    });
    const wsBefore = (await (
      await fetch(`${srv.baseUrl}/api/workspace`, { headers: headersFor('user-alice') })
    ).json()) as { learningPaths: unknown[]; competencies: unknown[] };

    const addAnthropicRes = await fetch(`${srv.baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        provider: 'anthropic',
        label: 'Alice Anthropic',
        model: 'claude-3-5-haiku-latest',
        apiKey: 'sk-ant-alice-switch-777777',
        isActive: true,
      }),
    });
    assert.equal(addAnthropicRes.status, 201);

    const switchedChat = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'After switching to Anthropic', mode: 'mentor' }),
    });
    assert.equal(switchedChat.status, 200);

    const wsAfter = (await (
      await fetch(`${srv.baseUrl}/api/workspace`, { headers: headersFor('user-alice') })
    ).json()) as { learningPaths: unknown[]; competencies: unknown[] };
    assert.equal(wsAfter.learningPaths.length, wsBefore.learningPaths.length);
    assert.equal(wsAfter.competencies.length, wsBefore.competencies.length);

    const aliceUsageAfterSwitch = (await (
      await fetch(`${srv.baseUrl}/api/ai/usage`, { headers: headersFor('user-alice') })
    ).json()) as AIUsageDashboardResponse;
    const providersSeen = new Set(
      aliceUsageAfterSwitch.breakdown.map((b) => b.provider)
    );
    assert.ok(providersSeen.has('openai'));
    assert.ok(providersSeen.has('anthropic'));
  } finally {
    await srv.close();
  }
});
