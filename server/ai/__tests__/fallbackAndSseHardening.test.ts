import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AIUsageDashboardResponse } from '../../../shared/types';
import { createProviderAdapter } from '../providers/registry';
import { resetFallbackCircuitBreakersForTests } from '../fallbackChain';
import { resetInMemoryUsageGuardrailsForTests } from '../usageGuardrails';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';

test('OpenAI SSE parser handles multi-frame streams, rejects inline error frames, rejects truncated streams, and testConnection validates JSON status=ok', async () => {
  // 1. Valid multi-frame SSE with [DONE]
  const validSseFetch: typeof fetch = async () =>
    new Response(
      [
        'data: {"model":"gpt-oss-120b","choices":[{"delta":{"content":"{\\"status\\":"}}]}',
        'data: {"model":"gpt-oss-120b","choices":[{"delta":{"content":"\\"ok\\"}"},"finish_reason":"stop"}]}',
        'data: [DONE]',
      ].join('\n\n'),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );

  const okAdapter = createProviderAdapter(
    {
      provider: 'openai_compatible',
      baseUrl: 'http://158.101.9.27:20128/v1',
      apiKey: 'sk-test-sse-123456',
      model: 'OracleCombo',
    },
    { fetchImpl: validSseFetch }
  );
  const testRes = await okAdapter.testConnection();
  assert.equal(testRes.ok, true);
  assert.equal(testRes.model, 'gpt-oss-120b');
  assert.ok(testRes.message.includes('unencrypted HTTP'));

  // 2. Inline provider error frame inside SSE is rejected
  const errorFrameFetch: typeof fetch = async () =>
    new Response(
      'data: {"error":{"message":"Upstream model overloaded","code":"overloaded"}}\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  const errAdapter = createProviderAdapter(
    { provider: 'openai', apiKey: 'sk-test-123456', model: 'gpt-4o-mini' },
    { fetchImpl: errorFrameFetch }
  );
  await assert.rejects(
    () => errAdapter.generate({ prompt: 'hi' }),
    /stream error/i
  );

  // 3. Truncated SSE stream (no [DONE] and no finish_reason) is rejected
  const truncatedFetch: typeof fetch = async () =>
    new Response(
      'data: {"choices":[{"delta":{"content":"Partial answer cut off"}}]}\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  const truncAdapter = createProviderAdapter(
    { provider: 'openai', apiKey: 'sk-test-123456', model: 'gpt-4o-mini' },
    { fetchImpl: truncatedFetch }
  );
  await assert.rejects(
    () => truncAdapter.generate({ prompt: 'hi' }),
    /partial response rejected/i
  );

  // 4. testConnection rejects HTTP 200 returning garbage non-JSON text
  const garbageFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Sure! Here is a friendly greeting.' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  const garbageAdapter = createProviderAdapter(
    { provider: 'openai', apiKey: 'sk-test-123456', model: 'gpt-4o-mini' },
    { fetchImpl: garbageFetch }
  );
  const garbageTest = await garbageAdapter.testConnection();
  assert.equal(garbageTest.ok, false);
  assert.equal(garbageTest.errorCode, 'INVALID_JSON');
});

test('Opt-in fallback chain: requires consent, selectively falls back on 503/timeout, never on 401, isolates circuit breakers per user, and exposes full telemetry', async () => {
  resetInMemoryUsageGuardrailsForTests();
  resetFallbackCircuitBreakersForTests();

  const { cleanup } = createIsolatedTestDataDir('phase55-fallback');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  let openaiMode: 'ok' | '503' | '401' | 'timeout' = '503';
  let openaiCalls = 0;
  let anthropicCalls = 0;

  const mockFetch: typeof fetch = async (url, init) => {
    const urlStr = String(url);
    const authHeader =
      init?.headers && !Array.isArray(init.headers)
        ? String((init.headers as Record<string, string>).Authorization ?? '')
        : '';

    if (urlStr.includes('anthropic.com')) {
      anthropicCalls++;
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'Handled by Anthropic fallback.' }],
          usage: { input_tokens: 90, output_tokens: 35 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    openaiCalls++;
    // Bob's OpenAI key always succeeds (to verify Alice's circuit breaker never affects Bob)
    if (authHeader.includes('sk-bob-openai')) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Bob OpenAI succeeded.' } }],
          usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (openaiMode === '503') {
      return new Response(
        JSON.stringify({ error: { message: 'Temporary 503 outage' } }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (openaiMode === '401') {
      return new Response(
        JSON.stringify({ error: { message: 'Invalid API key' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (openaiMode === 'timeout') {
      return new Response(
        JSON.stringify({ error: { message: 'Gateway timeout' } }),
        { status: 504, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Alice OpenAI succeeded.' } }],
        usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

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
  const headersFor = (uid: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${uid}`,
  });

  try {
    // 1. Alice configures OpenAI (active) + Anthropic (fallback); Bob configures OpenAI (active)
    const aliceOpenAI = (await (
      await fetch(`${baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('alice-fb'),
        body: JSON.stringify({
          provider: 'openai',
          label: 'Alice OpenAI',
          model: 'gpt-4o-mini',
          apiKey: 'sk-alice-openai-111111',
          isActive: true,
        }),
      })
    ).json()) as { config: { id: string } };

    const aliceAnthropic = (await (
      await fetch(`${baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('alice-fb'),
        body: JSON.stringify({
          provider: 'anthropic',
          label: 'Alice Anthropic',
          model: 'claude-3-5-haiku-latest',
          apiKey: 'sk-ant-alice-222222',
          isActive: false,
        }),
      })
    ).json()) as { config: { id: string } };

    await fetch(`${baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers: headersFor('bob-fb'),
      body: JSON.stringify({
        provider: 'openai',
        label: 'Bob OpenAI',
        model: 'gpt-4o-mini',
        apiKey: 'sk-bob-openai-333333',
        isActive: true,
      }),
    });

    // 2. Enabling fallback WITHOUT consentAcknowledged -> 400
    const noConsentRes = await fetch(`${baseUrl}/api/ai/routing`, {
      method: 'PUT',
      headers: headersFor('alice-fb'),
      body: JSON.stringify({
        fallbackChain: {
          enabled: true,
          consentAcknowledged: false,
          targets: [{ configId: aliceAnthropic.config.id }],
        },
      }),
    });
    assert.equal(noConsentRes.status, 400);

    // 3. Enable fallback WITH explicit consent
    const enableRes = await fetch(`${baseUrl}/api/ai/routing`, {
      method: 'PUT',
      headers: headersFor('alice-fb'),
      body: JSON.stringify({
        defaultTarget: { configId: aliceOpenAI.config.id },
        fallbackChain: {
          enabled: true,
          consentAcknowledged: true,
          targets: [{ configId: aliceAnthropic.config.id }],
          maxAttempts: 3,
          cooldownMs: 60_000,
        },
      }),
    });
    assert.equal(enableRes.status, 200);

    // 4. Primary 503 -> transparently falls back to Anthropic + sets headers + records both attempts
    openaiMode = '503';
    const fbRes = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('alice-fb'),
      body: JSON.stringify({ message: 'Explain CAP theorem', mode: 'mentor' }),
    });
    assert.equal(fbRes.status, 200);
    assert.equal(fbRes.headers.get('x-ai-requested-provider'), 'openai');
    assert.equal(fbRes.headers.get('x-ai-provider'), 'anthropic');
    assert.equal(fbRes.headers.get('x-ai-fallback-used'), 'true');
    assert.equal(fbRes.headers.get('x-ai-attempts'), '2');

    // 5. Primary 504 timeout -> falls back AND records ambiguousOutcome=true on the timed-out attempt
    openaiMode = 'timeout';
    const timeoutFbRes = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('alice-fb'),
      body: JSON.stringify({ message: 'Explain Paxos', mode: 'mentor' }),
    });
    assert.equal(timeoutFbRes.status, 200);
    assert.equal(timeoutFbRes.headers.get('x-ai-provider'), 'anthropic');

    const aliceUsage = (await (
      await fetch(`${baseUrl}/api/ai/usage`, { headers: headersFor('alice-fb') })
    ).json()) as AIUsageDashboardResponse;
    assert.ok(aliceUsage.recentRequests.some((r) => r.fallbackUsed === true && r.provider === 'anthropic'));
    assert.ok(aliceUsage.recentRequests.some((r) => r.ambiguousOutcome === true && r.provider === 'openai'));

    // 6. Circuit breaker now open for Alice's OpenAI (2 consecutive failures) -> 3rd call skips OpenAI directly!
    const openaiCallsBeforeCooldown = openaiCalls;
    const cooldownRes = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('alice-fb'),
      body: JSON.stringify({ message: 'Circuit breaker check', mode: 'mentor' }),
    });
    assert.equal(cooldownRes.status, 200);
    assert.equal(cooldownRes.headers.get('x-ai-provider'), 'anthropic');
    assert.equal(cooldownRes.headers.get('x-ai-attempts'), '1');
    assert.equal(openaiCalls, openaiCallsBeforeCooldown); // Skipped primary cleanly!

    // Meanwhile Bob's OpenAI is completely unaffected by Alice's circuit breaker!
    const bobRes = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('bob-fb'),
      body: JSON.stringify({ message: 'Bob unaffected', mode: 'mentor' }),
    });
    assert.equal(bobRes.status, 200);
    assert.equal(bobRes.headers.get('x-ai-provider'), 'openai');

    // 7. Primary 401 (INVALID_API_KEY) -> NEVER falls back to Anthropic!
    resetFallbackCircuitBreakersForTests();
    openaiMode = '401';
    const anthropicBefore401 = anthropicCalls;
    const authErrRes = await fetch(`${baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('alice-fb'),
      body: JSON.stringify({ message: 'Should NOT fallback on 401', mode: 'mentor' }),
    });
    assert.equal(authErrRes.status, 401);
    assert.equal(anthropicCalls, anthropicBefore401); // Zero fallback calls made!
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

test('OpenAIProviderAdapter retries once without response_format when gateway returns HTTP 400 Failed to generate JSON (Groq reasoning model quirk)', async () => {
  const seenBodies: Array<Record<string, unknown>> = [];
  const mockFetch: typeof fetch = async (_url, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    seenBodies.push(parsed);
    if (seenBodies.length === 1) {
      return new Response(
        JSON.stringify({
          error: {
            message: '[400]: Failed to generate JSON. Please adjust your prompt.',
            type: 'invalid_request_error',
            code: 'bad_request',
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        model: 'groq/openai/gpt-oss-120b',
        choices: [{ message: { content: '{"status":"ok"}' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const adapter = createProviderAdapter(
    {
      provider: 'openai_compatible',
      model: 'OracleCombo',
      apiKey: 'sk-test-groq-json',
      baseUrl: 'https://router.example.com/v1',
    },
    {
      fetchImpl: mockFetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    }
  );

  const res = await adapter.generate({
    prompt: 'Return JSON',
    jsonMode: true,
  });

  assert.equal(seenBodies.length, 2);
  assert.deepEqual(seenBodies[0].response_format, { type: 'json_object' });
  assert.equal(seenBodies[1].response_format, undefined);
  assert.equal(res.text, '{"status":"ok"}');
});

test('OpenAIProviderAdapter retries once without response_format when Groq returns HTTP 400 Failed to validate JSON / failed_generation', async () => {
  const seenBodies: Array<Record<string, unknown>> = [];
  const mockFetch: typeof fetch = async (_url, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    seenBodies.push(parsed);
    if (seenBodies.length === 1) {
      return new Response(
        JSON.stringify({
          error: {
            message:
              "[400]: Failed to validate JSON. Please adjust your prompt. See 'failed_generation' for more details.",
            type: 'invalid_request_error',
            code: 'bad_request',
          },
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(
      JSON.stringify({
        model: 'groq/openai/gpt-oss-120b',
        choices: [{ message: { content: '<think>reasoning</think>\n{"status":"ok"}' } }],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const adapter = createProviderAdapter(
    {
      provider: 'openai_compatible',
      model: 'OracleCombo',
      apiKey: 'sk-test-groq-validate-json',
      baseUrl: 'https://router.example.com/v1',
    },
    {
      fetchImpl: mockFetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    }
  );

  const res = await adapter.generate({
    prompt: 'Return JSON',
    jsonMode: true,
  });

  assert.equal(seenBodies.length, 2);
  assert.deepEqual(seenBodies[0].response_format, { type: 'json_object' });
  assert.equal(seenBodies[1].response_format, undefined);
  assert.equal(res.text, '<think>reasoning</think>\n{"status":"ok"}');
});

test('OpenAIProviderAdapter self-heals upstream forbidden substring filter on HTTP 400/502 and retries with avoidance prompt', async () => {
  for (const status of [400, 502] as const) {
    const seenBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      seenBodies.push(parsed);
      if (seenBodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                'Upstream response failed quality validation: response contains forbidden substring "rate limit"',
              type: 'invalid_request_error',
              code: 'bad_request',
            },
          }),
          { status, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          model: 'groq/openai/gpt-oss-120b',
          choices: [{ message: { content: '{"topic":"request throttling"}' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const adapter = createProviderAdapter(
      {
        provider: 'openai_compatible',
        model: 'OracleCombo',
        apiKey: 'sk-test-forbidden-substr',
        baseUrl: 'https://router.example.com/v1',
      },
      {
        fetchImpl: mockFetch,
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }
    );

    const res = await adapter.generate({
      prompt: 'Design an API quota syllabus',
      jsonMode: true,
    });

    assert.equal(seenBodies.length, 2);
    const msgs = seenBodies[1].messages as Array<{ role: string; content: string }>;
    assert.ok(
      msgs.some((m) => m.role === 'system' && m.content.includes('"rate limit"')),
      `Expected avoidance system message on HTTP ${status}`
    );
    assert.equal(res.text, '{"topic":"request throttling"}');
  }
});
