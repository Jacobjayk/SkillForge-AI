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

test('Phase 1A: platform limits cannot be raised/cleared by learners, BYOK caps stay configurable, fundingSource is recorded accurately, and legacy records stay unknown', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const prevEnv = {
    req: process.env.AI_PLATFORM_DAILY_REQUEST_LIMIT,
    tok: process.env.AI_PLATFORM_DAILY_TOKEN_LIMIT,
    cost: process.env.AI_PLATFORM_DAILY_COST_LIMIT_USD,
    conc: process.env.AI_PLATFORM_MAX_CONCURRENT_REQUESTS,
    conn: process.env.AI_PLATFORM_CONNECTION_TESTS_PER_MIN,
    byokCeil: process.env.AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING,
    gemini: process.env.GEMINI_API_KEY,
    admins: process.env.ADMIN_USER_IDS,
    fallback: process.env.USE_LOCAL_UID_FALLBACK,
  };

  process.env.AI_PLATFORM_DAILY_REQUEST_LIMIT = '2';
  process.env.AI_PLATFORM_DAILY_TOKEN_LIMIT = '5000';
  process.env.AI_PLATFORM_DAILY_COST_LIMIT_USD = '0.25';
  process.env.AI_PLATFORM_MAX_CONCURRENT_REQUESTS = '2';
  process.env.AI_PLATFORM_CONNECTION_TESTS_PER_MIN = '3';
  process.env.AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING = '4';
  process.env.ADMIN_USER_IDS = 'user-admin';
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  delete process.env.GEMINI_API_KEY;

  const { dataDir, cleanup } = createIsolatedTestDataDir('phase1a-quota-sep');
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: 'BYOK ok' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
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
        ...(token === 'user-admin' ? { admin: true } : {}),
      }),
    })
  );

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  const headersFor = (uid: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${uid}`,
  });

  try {
    // 1. Ordinary learner trying to touch platformLimits payload on /quota -> 403
    const forgePlatformRes = await fetch(`${baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-learner'),
      body: JSON.stringify({ scope: 'platform', dailyRequestLimit: 99999 }),
    });
    assert.equal(forgePlatformRes.status, 403);

    const forgeAdminRouteRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: headersFor('user-learner'),
      body: JSON.stringify({ dailyRequestLimit: 99999 }),
    });
    assert.equal(forgeAdminRouteRes.status, 403);

    // 2. Ordinary learner sending huge values & nulls on /quota NEVER raises or removes platform ceilings
    const raiseRes = await fetch(`${baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-learner'),
      body: JSON.stringify({
        dailyRequestLimit: 50000,
        dailyTokenLimit: null,
        dailyEstimatedCostLimitUsd: null,
        maxConcurrentRequests: 32,
        connectionTestsPerMinute: 120,
      }),
    });
    assert.equal(raiseRes.status, 200);
    const raiseBody = (await raiseRes.json()) as {
      platformLimits: {
        dailyRequestLimit: number;
        dailyTokenLimit: number;
        dailyEstimatedCostLimitUsd: number;
        maxConcurrentRequests: number;
        connectionTestsPerMinute: number;
        byokDailyRequestCeiling: number;
      };
      effectiveLimits: {
        platform: {
          dailyRequestLimit: number;
          dailyTokenLimit: number | null;
          dailyEstimatedCostLimitUsd: number | null;
          maxConcurrentRequests: number;
          connectionTestsPerMinute: number;
        };
        byok: {
          dailyRequestLimit: number;
          maxConcurrentRequests: number;
          connectionTestsPerMinute: number;
        };
      };
    };

    assert.equal(raiseBody.platformLimits.dailyRequestLimit, 2);
    assert.equal(raiseBody.platformLimits.dailyTokenLimit, 5000);
    assert.equal(raiseBody.platformLimits.dailyEstimatedCostLimitUsd, 0.25);
    assert.equal(raiseBody.effectiveLimits.platform.dailyRequestLimit, 2);
    assert.equal(raiseBody.effectiveLimits.platform.dailyTokenLimit, 5000);
    assert.equal(raiseBody.effectiveLimits.platform.dailyEstimatedCostLimitUsd, 0.25);
    assert.equal(raiseBody.effectiveLimits.platform.maxConcurrentRequests, 2);
    assert.equal(raiseBody.effectiveLimits.platform.connectionTestsPerMinute, 3);
    // BYOK is still bounded by platform-wide abuse controls
    assert.equal(raiseBody.effectiveLimits.byok.dailyRequestLimit, 4);
    assert.equal(raiseBody.effectiveLimits.byok.maxConcurrentRequests, 2);
    assert.equal(raiseBody.effectiveLimits.byok.connectionTestsPerMinute, 3);

    // 3. Learner sends null for personal dailyRequestLimit -> BYOK clears personal cap (capped at platform abuse ceiling),
    //    platform limits stay completely intact.
    const clearPersonalRes = await fetch(`${baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-learner'),
      body: JSON.stringify({ dailyRequestLimit: null }),
    });
    assert.equal(clearPersonalRes.status, 200);
    const clearedBody = (await clearPersonalRes.json()) as {
      personalByokLimits: { dailyRequestLimit: number | null };
      effectiveLimits: {
        platform: { dailyRequestLimit: number };
        byok: { dailyRequestLimit: number };
      };
    };
    assert.equal(clearedBody.personalByokLimits.dailyRequestLimit, null);
    assert.equal(clearedBody.effectiveLimits.platform.dailyRequestLimit, 2);
    assert.equal(clearedBody.effectiveLimits.byok.dailyRequestLimit, 4);

    // 4. Seed a legacy usage record without fundingSource -> remains readable & classified as 'unknown'
    const repo = new FileLearningRepository(
      path.join(dataDir, 'users', 'user-learner.json')
    );
    await repo.recordAIUsage({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      taskType: 'mentor',
      status: 'success',
      inputTokens: 50,
      outputTokens: 50,
      totalTokens: 100,
      tokenUsageReported: true,
      latencyMs: 120,
      estimatedCostUsd: 0.001,
      actualCostUsd: null,
      costSource: 'estimated_registry',
      errorCode: null,
      errorSummary: null,
    });
    const listAfterLegacy = await repo.listAIUsageRecords();
    assert.equal(listAfterLegacy[0].fundingSource, 'unknown');

    // Also test raw JSON record omitting fundingSource entirely (simulating pre-migration row)
    const userJsonPath = path.join(dataDir, 'users', 'user-learner.json');
    const rawUserDb = JSON.parse(fs.readFileSync(userJsonPath, 'utf-8'));
    delete rawUserDb.aiUsageRecords[0].fundingSource;
    fs.writeFileSync(userJsonPath, JSON.stringify(rawUserDb, null, 2), 'utf-8');
    const listFromRawLegacy = await repo.listAIUsageRecords();
    assert.equal(listFromRawLegacy[0].fundingSource, 'unknown');

    // 5. Configure BYOK provider -> new request records fundingSource: 'byok'
    const addByokRes = await fetch(`${baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers: headersFor('user-learner'),
      body: JSON.stringify({
        provider: 'openai',
        label: 'Learner Key',
        model: 'gpt-4o-mini',
        apiKey: 'sk-learner-byok-key-123456',
        isActive: true,
      }),
    });
    assert.equal(addByokRes.status, 201);

    // Lower personal BYOK cap to 1 request/day and confirm enforcement
    await fetch(`${baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: headersFor('user-learner'),
      body: JSON.stringify({ dailyRequestLimit: 1 }),
    });

    const byokOk = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-learner'),
      body: JSON.stringify({ message: 'BYOK first request', mode: 'mentor' }),
    });
    assert.equal(byokOk.status, 200);

    const byokBlocked = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-learner'),
      body: JSON.stringify({ message: 'BYOK second request', mode: 'mentor' }),
    });
    assert.equal(byokBlocked.status, 429);

    const usageAfterByok = (await (
      await fetch(`${baseUrl}/api/ai/usage`, { headers: headersFor('user-learner') })
    ).json()) as AIUsageDashboardResponse;
    assert.equal(usageAfterByok.today.byokRequestCount, 1);
    assert.equal(usageAfterByok.today.unknownRequestCount, 1);
    const byokRec = usageAfterByok.recentRequests.find(
      (r) => r.fundingSource === 'byok'
    );
    assert.ok(byokRec);

    // 6. Admin can update platform limits (non-null strictly positive)
    const adminNullReject = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: headersFor('user-admin'),
      body: JSON.stringify({ dailyTokenLimit: null }),
    });
    assert.equal(adminNullReject.status, 400);

    const adminOk = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: headersFor('user-admin'),
      body: JSON.stringify({ dailyRequestLimit: 50 }),
    });
    assert.equal(adminOk.status, 200);
    const adminBody = (await adminOk.json()) as {
      platformLimits: { dailyRequestLimit: number; source: string };
    };
    assert.equal(adminBody.platformLimits.dailyRequestLimit, 50);
    assert.equal(adminBody.platformLimits.source, 'admin_override');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevEnv.req === undefined) delete process.env.AI_PLATFORM_DAILY_REQUEST_LIMIT;
    else process.env.AI_PLATFORM_DAILY_REQUEST_LIMIT = prevEnv.req;
    if (prevEnv.tok === undefined) delete process.env.AI_PLATFORM_DAILY_TOKEN_LIMIT;
    else process.env.AI_PLATFORM_DAILY_TOKEN_LIMIT = prevEnv.tok;
    if (prevEnv.cost === undefined) delete process.env.AI_PLATFORM_DAILY_COST_LIMIT_USD;
    else process.env.AI_PLATFORM_DAILY_COST_LIMIT_USD = prevEnv.cost;
    if (prevEnv.conc === undefined) delete process.env.AI_PLATFORM_MAX_CONCURRENT_REQUESTS;
    else process.env.AI_PLATFORM_MAX_CONCURRENT_REQUESTS = prevEnv.conc;
    if (prevEnv.conn === undefined) delete process.env.AI_PLATFORM_CONNECTION_TESTS_PER_MIN;
    else process.env.AI_PLATFORM_CONNECTION_TESTS_PER_MIN = prevEnv.conn;
    if (prevEnv.byokCeil === undefined) delete process.env.AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING;
    else process.env.AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING = prevEnv.byokCeil;
    if (prevEnv.gemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevEnv.gemini;
    if (prevEnv.admins === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = prevEnv.admins;
    if (prevEnv.fallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevEnv.fallback;
    cleanup();
  }
});

test('Phase 1A: shared platform fallback enforces platform limits regardless of learner personal settings, and in-process reservation prevents concurrent overspend', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const {
    acquireGuardedAIExecutionSlot,
    resolveEffectiveAIUsageLimits,
    resolvePlatformAIUsageLimits,
    createDefaultPersonalByokSafetyLimits,
  } = await import('../usageGuardrails');

  const platformLimits = resolvePlatformAIUsageLimits(null, '2026-12-21T00:00:00.000Z', {
    AI_PLATFORM_DAILY_REQUEST_LIMIT: '1',
    AI_PLATFORM_DAILY_TOKEN_LIMIT: '1000',
    AI_PLATFORM_DAILY_COST_LIMIT_USD: '0.10',
    AI_PLATFORM_MAX_CONCURRENT_REQUESTS: '4',
    AI_PLATFORM_CONNECTION_TESTS_PER_MIN: '5',
    AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING: '10',
  });
  const personalLimits = createDefaultPersonalByokSafetyLimits();
  const effectivePlatform = resolveEffectiveAIUsageLimits({
    platformLimits,
    personalLimits,
    fundingSource: 'platform',
  });

  const emptySummary = {
    totalCountedRequests: 0,
    platformRequestCount: 0,
    platformTotalTokens: 0,
    platformTotalCostUsd: 0,
    byokRequestCount: 0,
    byokTotalTokens: 0,
    byokTotalCostUsd: 0,
    unknownRequestCount: 0,
    unknownTotalTokens: 0,
    unknownTotalCostUsd: 0,
  };

  // Two simultaneous requests racing against dailyRequestLimit = 1:
  // In-process reservation MUST allow exactly 1 and reject the 2nd with QUOTA_EXCEEDED.
  const results = await Promise.allSettled([
    acquireGuardedAIExecutionSlot({
      userId: 'user-race-1',
      fundingSource: 'platform',
      effectiveLimits: effectivePlatform,
      dailySummary: emptySummary,
    }),
    acquireGuardedAIExecutionSlot({
      userId: 'user-race-1',
      fundingSource: 'platform',
      effectiveLimits: effectivePlatform,
      dailySummary: emptySummary,
    }),
  ]);

  const fulfilled = results.filter((r) => r.status === 'fulfilled');
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.match(String((rejected[0] as PromiseRejectedResult).reason), /Platform daily AI request limit/i);

  // Release the reservation cleanly
  (fulfilled[0] as PromiseFulfilledResult<() => void>).value();

  // Verify shared server GEMINI_API_KEY fallback records fundingSource: 'platform'
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  const prevGemini = process.env.GEMINI_API_KEY;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  process.env.GEMINI_API_KEY = 'fake-server-platform-key-for-test';
  const { dataDir, cleanup } = createIsolatedTestDataDir('phase1a-platform-fallback');

  try {
    const repo = new FileLearningRepository(
      path.join(dataDir, 'users', 'user-plat.json')
    );
    await repo.updatePersonalByokSafetyLimits({
      dailyRequestLimit: 99999,
      dailyTokenLimit: null,
      dailyEstimatedCostLimitUsd: null,
      maxConcurrentRequests: 32,
      connectionTestsPerMinute: 120,
    });
    const effectiveAfterPersonalPatch = resolveEffectiveAIUsageLimits({
      platformLimits,
      personalLimits: await repo.getPersonalByokSafetyLimits(),
      fundingSource: 'platform',
    });
    assert.equal(effectiveAfterPersonalPatch.dailyRequestLimit, 1);
    assert.equal(effectiveAfterPersonalPatch.dailyTokenLimit, 1000);
    assert.equal(effectiveAfterPersonalPatch.dailyEstimatedCostLimitUsd, 0.1);
    assert.equal(effectiveAfterPersonalPatch.maxConcurrentRequests, 4);
    assert.equal(effectiveAfterPersonalPatch.connectionTestsPerMinute, 5);

    const saved = await repo.recordAIUsage({
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      taskType: 'mentor',
      status: 'success',
      fundingSource: 'platform',
      inputTokens: 100,
      outputTokens: 50,
      totalTokens: 150,
      tokenUsageReported: true,
      latencyMs: 90,
      estimatedCostUsd: 0.001,
      actualCostUsd: null,
      costSource: 'estimated_registry',
      errorCode: null,
      errorSummary: null,
    });
    assert.equal(saved.fundingSource, 'platform');
    const summary = await repo.getDailyAIUsageSummary('2020-01-01T00:00:00.000Z');
    assert.equal(summary.platformRequestCount, 1);
    assert.equal(summary.byokRequestCount, 0);
  } finally {
    if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    cleanup();
  }
});

test('Phase 1A Verification: mixed-funding fallback rejected, hard env ceilings enforced, admin auth hardened, token/cost reservation works, and UTC offsets normalized', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const { FallbackChainAdapter } = await import('../fallbackChain');
  const { resolveFallbackConfigsForTask, createUserAIProviderConfig, updateUserAIModelRouting } =
    await import('../providerStore');
  const {
    acquireGuardedAIExecutionSlot,
    createDefaultPersonalByokSafetyLimits,
    normalizeUtcIsoTimestamp,
    resolveEffectiveAIUsageLimits,
    resolvePlatformAIUsageLimits,
    summarizeDailyAIUsage,
  } = await import('../usageGuardrails');

  // 1. Mixed-funding FallbackChainAdapter explicitly rejects combining BYOK + platform credentials
  const dummyCaps = {
    structuredOutputs: true,
    toolCalling: false,
    streaming: false,
    imageInputs: false,
    webSearchGrounding: false,
    reasoningControl: false,
  };
  const dummyAdapter = (provider: 'openai' | 'gemini', model: string) => ({
    provider,
    model,
    getCapabilities: () => dummyCaps,
    testConnection: async () => ({
      ok: true,
      provider,
      model,
      latencyMs: 1,
      message: 'ok',
      capabilities: dummyCaps,
    }),
    generate: async () => ({ text: 'ok', provider, model }),
  });

  assert.throws(
    () =>
      new FallbackChainAdapter({
        userId: 'u-mixed',
        members: [
          { configKey: 'c1', adapter: dummyAdapter('openai', 'gpt-4o-mini'), fundingSource: 'byok' },
          { configKey: 'c2', adapter: dummyAdapter('gemini', 'gemini-2.5-flash'), fundingSource: 'platform' },
        ],
        maxAttempts: 2,
        totalDeadlineMs: 15_000,
        cooldownMs: 5_000,
      }),
    /Mixed-funding fallback chains/i
  );

  // 2. resolveFallbackConfigsForTask never mixes BYOK fallback configs onto a platform primary
  const isoFallback = createIsolatedTestDataDir('phase1a-mixed-fb');
  try {
    const cfg = createUserAIProviderConfig({
      userId: 'u-fb-check',
      provider: 'openai',
      label: 'BYOK OpenAI',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test-byok-fb-123456',
      isActive: true,
    });
    updateUserAIModelRouting({
      userId: 'u-fb-check',
      fallbackChain: {
        enabled: true,
        consentAcknowledged: true,
        targets: [{ configId: cfg.id, model: 'gpt-4o-mini' }],
      },
    });
    const platFb = resolveFallbackConfigsForTask({
      userId: 'u-fb-check',
      primary: {
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        apiKey: 'server-key',
        fundingSource: 'platform',
      },
      task: 'mentor',
    });
    assert.equal(platFb.fallbackConfigs.length, 0);
  } finally {
    isoFallback.cleanup();
  }

  // 3. Conservative in-process platform token & cost reservation blocks concurrent burst
  //    when in-flight reservation exhausts remaining budget, then releases cleanly
  const prevTokensRes = process.env.AI_PLATFORM_CONSERVATIVE_TOKENS_PER_REQ;
  const prevCostRes = process.env.AI_PLATFORM_CONSERVATIVE_COST_USD_PER_REQ;
  process.env.AI_PLATFORM_CONSERVATIVE_TOKENS_PER_REQ = '2000';
  process.env.AI_PLATFORM_CONSERVATIVE_COST_USD_PER_REQ = '0.10';
  try {
    const platLimits = resolvePlatformAIUsageLimits(null, '2026-12-21T00:00:00.000Z', {
      AI_PLATFORM_DAILY_REQUEST_LIMIT: '10',
      AI_PLATFORM_DAILY_TOKEN_LIMIT: '2500',
      AI_PLATFORM_DAILY_COST_LIMIT_USD: '0.15',
      AI_PLATFORM_MAX_CONCURRENT_REQUESTS: '4',
      AI_PLATFORM_CONNECTION_TESTS_PER_MIN: '5',
      AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING: '20',
    });
    const effPlat = resolveEffectiveAIUsageLimits({
      platformLimits: platLimits,
      personalLimits: createDefaultPersonalByokSafetyLimits(),
      fundingSource: 'platform',
    });
    const emptySummary = {
      totalCountedRequests: 0,
      platformRequestCount: 0,
      platformTotalTokens: 0,
      platformTotalCostUsd: 0,
      byokRequestCount: 0,
      byokTotalTokens: 0,
      byokTotalCostUsd: 0,
      unknownRequestCount: 0,
      unknownTotalTokens: 0,
      unknownTotalCostUsd: 0,
    };

    const releaseFirst = await acquireGuardedAIExecutionSlot({
      userId: 'u-tok-res',
      fundingSource: 'platform',
      effectiveLimits: effPlat,
      dailySummary: emptySummary,
    });
    await assert.rejects(
      () =>
        acquireGuardedAIExecutionSlot({
          userId: 'u-tok-res',
          fundingSource: 'platform',
          effectiveLimits: effPlat,
          dailySummary: emptySummary,
        }),
      /Platform daily AI token limit reached/i
    );
    // After release (e.g. error/timeout), reservation is freed cleanly
    releaseFirst();
    const releaseSecond = await acquireGuardedAIExecutionSlot({
      userId: 'u-tok-res',
      fundingSource: 'platform',
      effectiveLimits: effPlat,
      dailySummary: emptySummary,
    });
    releaseSecond();
  } finally {
    if (prevTokensRes === undefined) delete process.env.AI_PLATFORM_CONSERVATIVE_TOKENS_PER_REQ;
    else process.env.AI_PLATFORM_CONSERVATIVE_TOKENS_PER_REQ = prevTokensRes;
    if (prevCostRes === undefined) delete process.env.AI_PLATFORM_CONSERVATIVE_COST_USD_PER_REQ;
    else process.env.AI_PLATFORM_CONSERVATIVE_COST_USD_PER_REQ = prevCostRes;
  }

  // 4. Hard env ceilings clamp DB overrides even if DB contains a higher value
  const clamped = resolvePlatformAIUsageLimits(
    {
      dailyRequestLimit: 999999,
      dailyTokenLimit: 999999999,
      dailyEstimatedCostLimitUsd: 99999,
      maxConcurrentRequests: 32,
      connectionTestsPerMinute: 120,
      byokDailyRequestCeiling: 999999,
    },
    '2026-12-21T00:00:00.000Z',
    {
      AI_PLATFORM_DAILY_REQUEST_LIMIT: '100',
      AI_PLATFORM_HARD_MAX_DAILY_REQUEST_LIMIT: '250',
      AI_PLATFORM_HARD_MAX_DAILY_TOKEN_LIMIT: '500000',
      AI_PLATFORM_HARD_MAX_DAILY_COST_LIMIT_USD: '5',
      AI_PLATFORM_HARD_MAX_CONCURRENT_REQUESTS: '4',
      AI_PLATFORM_HARD_MAX_CONNECTION_TESTS_PER_MIN: '10',
      AI_PLATFORM_HARD_MAX_BYOK_DAILY_REQUEST_CEILING: '1000',
    }
  );
  assert.equal(clamped.dailyRequestLimit, 250);
  assert.equal(clamped.dailyTokenLimit, 500000);
  assert.equal(clamped.dailyEstimatedCostLimitUsd, 5);
  assert.equal(clamped.maxConcurrentRequests, 4);
  assert.equal(clamped.connectionTestsPerMinute, 10);
  assert.equal(clamped.byokDailyRequestCeiling, 1000);

  // 5. UTC offset timestamp normalization (e.g. 2026-12-21T01:30:00+02:00 is 2026-12-20T23:30:00Z -> previous UTC day!)
  assert.equal(
    normalizeUtcIsoTimestamp('2026-12-21T01:30:00+02:00'),
    '2026-12-20T23:30:00.000Z'
  );
  const utcSummary = summarizeDailyAIUsage(
    [
      {
        id: 'r-prev-utc',
        userId: 'u-tz',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        taskType: 'mentor',
        status: 'success',
        fundingSource: 'platform',
        inputTokens: 10,
        outputTokens: 10,
        totalTokens: 20,
        tokenUsageReported: true,
        latencyMs: 5,
        estimatedCostUsd: 0.001,
        actualCostUsd: null,
        costSource: 'estimated_registry',
        createdAt: '2026-12-21T01:30:00+02:00',
      },
      {
        id: 'r-curr-utc',
        userId: 'u-tz',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        taskType: 'mentor',
        status: 'success',
        fundingSource: 'platform',
        inputTokens: 10,
        outputTokens: 10,
        totalTokens: 20,
        tokenUsageReported: true,
        latencyMs: 5,
        estimatedCostUsd: 0.001,
        actualCostUsd: null,
        costSource: 'estimated_registry',
        createdAt: '2026-12-21T02:30:00+02:00',
      },
    ],
    '2026-12-21T00:00:00.000Z'
  );
  assert.equal(utcSummary.platformRequestCount, 1);

  // 6. PATCH /api/ai/usage/platform-limits: reviewer, spoofed headers/body, empty, zero/neg/null, and >hard ceiling
  const prevHard = process.env.AI_PLATFORM_HARD_MAX_DAILY_REQUEST_LIMIT;
  const prevAdmins = process.env.ADMIN_USER_IDS;
  const prevReviewers = process.env.REVIEWER_USER_IDS;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.AI_PLATFORM_HARD_MAX_DAILY_REQUEST_LIMIT = '300';
  process.env.ADMIN_USER_IDS = 'u-real-admin';
  process.env.REVIEWER_USER_IDS = 'u-reviewer-only';
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  const isoApi = createIsolatedTestDataDir('phase1a-admin-limits');
  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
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
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  const hdr = (uid: string, extra: Record<string, string> = {}) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${uid}`,
    ...extra,
  });

  try {
    // Non-admin reviewer -> 403 ADMIN_REQUIRED
    const revRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: hdr('u-reviewer-only'),
      body: JSON.stringify({ dailyRequestLimit: 100 }),
    });
    assert.equal(revRes.status, 403);

    // Spoofed x-admin header -> 403 SPOOFED_REVIEWER_IDENTITY_FORBIDDEN
    const spoofHdrRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: hdr('u-learner', { 'x-admin': 'true' }),
      body: JSON.stringify({ dailyRequestLimit: 100 }),
    });
    assert.equal(spoofHdrRes.status, 403);

    // Spoofed isAdmin body field -> 403
    const spoofBodyRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: hdr('u-learner'),
      body: JSON.stringify({ isAdmin: true, dailyRequestLimit: 100 }),
    });
    assert.equal(spoofBodyRes.status, 403);

    // Admin sending empty, zero, negative, null -> 400
    for (const badPayload of [
      {},
      { dailyRequestLimit: 0 },
      { dailyRequestLimit: -5 },
      { dailyTokenLimit: null },
      { dailyEstimatedCostLimitUsd: -1 },
    ]) {
      const badRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
        method: 'PATCH',
        headers: hdr('u-real-admin'),
        body: JSON.stringify(badPayload),
      });
      assert.equal(badRes.status, 400);
    }

    // Admin exceeding env hard ceiling -> 400 PLATFORM_HARD_CEILING_EXCEEDED
    const overCeilRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: hdr('u-real-admin'),
      body: JSON.stringify({ dailyRequestLimit: 301 }),
    });
    assert.equal(overCeilRes.status, 400);
    const overCeilBody = (await overCeilRes.json()) as { code?: string };
    assert.equal(overCeilBody.code, 'PLATFORM_HARD_CEILING_EXCEEDED');

    // Admin within hard ceiling -> 200
    const okRes = await fetch(`${baseUrl}/api/ai/usage/platform-limits`, {
      method: 'PATCH',
      headers: hdr('u-real-admin'),
      body: JSON.stringify({ dailyRequestLimit: 250 }),
    });
    assert.equal(okRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevHard === undefined) delete process.env.AI_PLATFORM_HARD_MAX_DAILY_REQUEST_LIMIT;
    else process.env.AI_PLATFORM_HARD_MAX_DAILY_REQUEST_LIMIT = prevHard;
    if (prevAdmins === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = prevAdmins;
    if (prevReviewers === undefined) delete process.env.REVIEWER_USER_IDS;
    else process.env.REVIEWER_USER_IDS = prevReviewers;
    if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
    isoApi.cleanup();
  }
});
