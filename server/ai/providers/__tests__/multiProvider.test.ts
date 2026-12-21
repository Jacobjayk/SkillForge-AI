import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from '../../../routes/api';
import { createIsolatedTestDataDir } from '../../../routes/testDataDir';
import {
  createUserAIProviderConfig,
  deleteUserAIProviderConfig,
  listUserAIProviderConfigs,
  resolveActiveProviderConfigForUser,
  updateUserAIProviderConfig,
} from '../../providerStore';
import {
  AIProviderError,
  assertSafeEndpointDns,
  isPrivateOrDisallowedIp,
  resolveEffectiveTimeoutMs,
  validateCustomEndpointUrl,
} from '../errors';
import { GeminiProviderAdapter } from '../geminiAdapter';
import { FallbackChainAdapter } from '../../fallbackChain';
import {
  createCompatClientFromAdapter,
  createProviderAdapter,
  PROVIDER_CATALOG,
} from '../registry';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('OpenAI, Anthropic, OpenRouter, and OpenAI-compatible adapters normalize responses, tool calls, and headers', async () => {
  const seenRequests: Array<{ url: string; headers: Record<string, string> }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seenRequests.push({ url, headers });

    if (url.includes('api.anthropic.com')) {
      return mockJsonResponse({
        model: 'claude-3-5-sonnet-latest',
        content: [
          { type: 'text', text: '{"status":"ok"}' },
          {
            type: 'tool_use',
            name: 'logKnowledgeGap',
            input: { topic: 'Backpressure', severity: 'high' },
          },
        ],
        usage: { input_tokens: 10, output_tokens: 12 },
      });
    }

    return mockJsonResponse({
      model: 'gpt-4o-mini',
      choices: [
        {
          message: {
            content: '{"status":"ok"}',
            tool_calls: [
              {
                function: {
                  name: 'logKnowledgeGap',
                  arguments: JSON.stringify({ topic: 'Idempotency', severity: 'medium' }),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 8, completion_tokens: 14, total_tokens: 22 },
    });
  };

  // 1. OpenAI
  const openai = createProviderAdapter(
    { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test-openai-secret-9999' },
    { fetchImpl: mockFetch }
  );
  const oaiRes = await openai.generate({ prompt: 'Hello', jsonMode: true });
  assert.equal(oaiRes.provider, 'openai');
  assert.equal(oaiRes.text, '{"status":"ok"}');
  assert.equal(oaiRes.toolCalls?.[0]?.name, 'logKnowledgeGap');

  // 2. Anthropic
  const anthropic = createProviderAdapter(
    { provider: 'anthropic', model: 'claude-3-5-sonnet-latest', apiKey: 'sk-ant-secret-8888' },
    { fetchImpl: mockFetch }
  );
  const antRes = await anthropic.generate({ prompt: 'Hello', jsonMode: true });
  assert.equal(antRes.provider, 'anthropic');
  assert.equal(antRes.toolCalls?.[0]?.args.topic, 'Backpressure');
  const antReq = seenRequests.find((r) => r.url.includes('api.anthropic.com'));
  assert.equal(antReq?.headers['x-api-key'], 'sk-ant-secret-8888');
  assert.equal(antReq?.headers['anthropic-version'], '2023-06-01');

  // 3. OpenRouter
  const openrouter = createProviderAdapter(
    { provider: 'openrouter', model: 'openai/gpt-4o-mini', apiKey: 'sk-or-v1-secret-7777' },
    { fetchImpl: mockFetch }
  );
  const orRes = await openrouter.generate({ prompt: 'Hello', jsonMode: true });
  assert.equal(orRes.provider, 'openrouter');
  const orReq = seenRequests.find((r) => r.url.includes('openrouter.ai'));
  assert.equal(orReq?.headers['X-Title'], 'SkillForge AI');

  // 4. OpenAI-compatible custom endpoint (no API key required for local Ollama)
  const custom = createProviderAdapter(
    {
      provider: 'openai_compatible',
      model: 'llama3.1:8b',
      baseUrl: 'http://127.0.0.1:11434/v1',
    },
    { fetchImpl: mockFetch }
  );
  const customRes = await custom.generate({ prompt: 'Hello', jsonMode: true });
  assert.equal(customRes.provider, 'openai_compatible');
  assert.equal(customRes.text, '{"status":"ok"}');
});

test('Provider adapters normalize auth failures, rate limits, unsupported capabilities, SSRF blocks, and redact secrets', async () => {
  const secretKey = 'sk-proj-supersecretkey1234567890';

  // Auth failure (401) must normalize to INVALID_API_KEY and NEVER leak secretKey
  const authFailAdapter = createProviderAdapter(
    { provider: 'openai', model: 'gpt-4o', apiKey: secretKey },
    {
      fetchImpl: async () =>
        new Response(`Invalid API key provided: ${secretKey}`, { status: 401 }),
    }
  );
  await assert.rejects(
    () => authFailAdapter.generate({ prompt: 'hi' }),
    (err: unknown) =>
      err instanceof AIProviderError &&
      err.code === 'INVALID_API_KEY' &&
      err.retryable === false &&
      !err.message.includes(secretKey)
  );

  // Rate limit (429) must normalize to RATE_LIMITED with retryable: true
  const rateLimitAdapter = createProviderAdapter(
    { provider: 'anthropic', model: 'claude-3-5-haiku-latest', apiKey: 'sk-ant-1234567890' },
    {
      fetchImpl: async () => new Response('Rate limit exceeded', { status: 429 }),
    }
  );
  await assert.rejects(
    () => rateLimitAdapter.generate({ prompt: 'hi' }),
    (err: unknown) =>
      err instanceof AIProviderError &&
      err.code === 'RATE_LIMITED' &&
      err.retryable === true
  );

  // Unsupported capability: imageInputs on openai_compatible
  const customAdapter = createProviderAdapter({
    provider: 'openai_compatible',
    model: 'llama3.1:8b',
    baseUrl: 'http://127.0.0.1:11434/v1',
  });
  await assert.rejects(
    () => customAdapter.generate({ prompt: 'describe image', requireImageInputs: true }),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'UNSUPPORTED_CAPABILITY'
  );

  // Unsupported capability: googleSearch grounding on OpenAI compat bridge
  const compatClient = createCompatClientFromAdapter(authFailAdapter);
  await assert.rejects(
    () =>
      compatClient.models.generateContent({
        model: 'gpt-4o',
        contents: 'search docs',
        config: { tools: [{ googleSearch: {} }] },
      }),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'UNSUPPORTED_CAPABILITY'
  );

  // SSRF protection on custom endpoints
  assert.throws(
    () => validateCustomEndpointUrl('http://169.254.169.254/latest/meta-data'),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'INVALID_ENDPOINT'
  );
  assert.throws(
    () =>
      validateCustomEndpointUrl('http://api.example.com/v1', {
        NODE_ENV: 'production',
      }),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'INVALID_ENDPOINT'
  );
});

test('Per-user encrypted credential store never writes plaintext keys and isolates tenants', () => {
  const isolated = createIsolatedTestDataDir('skillforge-byok-store');
  try {
    const rawKey = 'sk-proj-very-sensitive-key-abcdef9876';
    const created = createUserAIProviderConfig({
      userId: 'alice-uid',
      provider: 'openai',
      label: 'Alice OpenAI',
      model: 'gpt-4o-mini',
      apiKey: rawKey,
    });

    assert.equal(created.hasApiKey, true);
    assert.equal(created.keyFingerprint, '••••9876');
    assert.equal((created as unknown as { apiKey?: string }).apiKey, undefined);

    // Verify file on disk is encrypted and contains zero plaintext API key
    const storeFile = path.join(isolated.dataDir, 'ai-providers', 'alice-uid.json');
    const diskText = fs.readFileSync(storeFile, 'utf-8');
    assert.ok(!diskText.includes(rawKey), 'Plaintext API key must never appear on disk');
    assert.ok(diskText.includes('aes-256-gcm'));

    // Multi-config support + activation switching
    const second = createUserAIProviderConfig({
      userId: 'alice-uid',
      provider: 'anthropic',
      label: 'Alice Claude',
      model: 'claude-3-5-sonnet-latest',
      apiKey: 'sk-ant-second-key-4321',
      isActive: false,
    });
    assert.equal(listUserAIProviderConfigs('alice-uid').length, 2);
    assert.equal(
      resolveActiveProviderConfigForUser('alice-uid')?.provider,
      'openai'
    );

    updateUserAIProviderConfig({
      userId: 'alice-uid',
      configId: second.id,
      isActive: true,
    });
    const resolvedActive = resolveActiveProviderConfigForUser('alice-uid');
    assert.equal(resolvedActive?.provider, 'anthropic');
    assert.equal(resolvedActive?.apiKey, 'sk-ant-second-key-4321');

    // Tenant isolation: Bob sees zero configs and cannot delete Alice's config
    assert.equal(listUserAIProviderConfigs('bob-uid').length, 0);
    assert.equal(deleteUserAIProviderConfig('bob-uid', created.id), false);
  } finally {
    isolated.cleanup();
  }
});

test('BYOK API routes work end-to-end without GEMINI_API_KEY and route existing AI services through user provider', async () => {
  const isolated = createIsolatedTestDataDir('skillforge-byok-api');
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  delete process.env.GEMINI_API_KEY;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  let mockMode: 'ok' | 'malformed' = 'ok';
  const mockFetch: typeof fetch = async (_input, init) => {
    const bodyText = String(init?.body ?? '');
    if (
      bodyText.includes('\\"status\\":\\"ok\\"') ||
      bodyText.includes('"status":"ok"')
    ) {
      return mockJsonResponse({
        model: 'gpt-4o-mini',
        choices: [{ message: { content: '{"status":"ok"}' } }],
      });
    }
    if (mockMode === 'malformed') {
      return mockJsonResponse({
        model: 'gpt-4o-mini',
        choices: [{ message: { content: '{not valid json' } }],
      });
    }
    return mockJsonResponse({
      model: 'gpt-4o-mini',
      choices: [
        {
          message: {
            content: JSON.stringify({
              assistantReply: 'Calibrated via BYOK OpenAI.',
              readyToGenerateCurriculum: true,
              followUpSuggestions: ['Generate my path'],
              collectedProfile: {
                subject: 'Macroeconomics',
                learningObjective: 'Understand monetary policy transmission',
                currentExperience: 'Beginner',
                existingKnowledge: ['Supply and demand'],
                desiredProficiency: 'Intermediate',
                weeklyHours: 5,
                preferredApproach: 'theory_then_practice',
                practicalOutcomes: ['Analyze central bank rate decisions'],
                verifiedProficiencyBand: 'conceptual_understanding',
                diagnosticEvidence: ['Explained interest rate channel'],
                identifiedWeaknesses: ['Taylor rule'],
              },
            }),
          },
        },
      ],
    });
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      aiProviderFetch: mockFetch,
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return { uid: 'byok-alice', email: 'alice@example.com', name: 'Alice' };
        }
        if (token === 'token-bob') {
          return { uid: 'byok-bob', email: 'bob@example.com', name: 'Bob' };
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

  try {
    // 1. Alice creates an OpenAI BYOK config
    const createRes = await fetch(`${baseUrl}/ai/providers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        provider: 'openai',
        label: 'Alice GPT-4o mini',
        model: 'gpt-4o-mini',
        apiKey: 'sk-alice-byok-key-1122',
      }),
    });
    assert.equal(createRes.status, 201);
    const createdBody = (await createRes.json()) as {
      config: { id: string; keyFingerprint: string; apiKey?: string };
    };
    assert.equal(createdBody.config.keyFingerprint, '••••1122');
    assert.equal(createdBody.config.apiKey, undefined);

    // 2. Test connection endpoint succeeds
    const testRes = await fetch(`${baseUrl}/ai/providers/test`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ configId: createdBody.config.id }),
    });
    assert.equal(testRes.status, 200);
    const testBody = (await testRes.json()) as { result: { ok: boolean } };
    assert.equal(testBody.result.ok, true);

    // 3. Existing diagnostic route works for Alice via her OpenAI BYOK key (NO GEMINI_API_KEY!)
    const diagRes = await fetch(`${baseUrl}/architect/diagnostic`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        history: [{ role: 'user', content: 'Teach me macroeconomics' }],
      }),
    });
    assert.equal(diagRes.status, 200);
    const diagBody = (await diagRes.json()) as { assistantReply: string };
    assert.match(diagBody.assistantReply, /BYOK OpenAI/);

    // 4. Malformed output from BYOK provider fails cleanly with 502 INVALID_JSON (Zod/JSON guard)
    mockMode = 'malformed';
    const badDiagRes = await fetch(`${baseUrl}/architect/diagnostic`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        history: [{ role: 'user', content: 'Teach me macroeconomics' }],
      }),
    });
    assert.equal(badDiagRes.status, 502);

    // 5. Bob (no BYOK key, no GEMINI_API_KEY) gets 503 MISSING_API_KEY
    const bobDiagRes = await fetch(`${baseUrl}/architect/diagnostic`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-bob',
      },
      body: JSON.stringify({
        history: [{ role: 'user', content: 'Teach me macroeconomics' }],
      }),
    });
    assert.equal(bobDiagRes.status, 503);
  } finally {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
    await new Promise<void>((res) => server.close(() => res()));
    isolated.cleanup();
  }
});

test('SSRF protection blocks private IPv4/IPv6, IPv4-mapped IPv6, embedded credentials, DNS rebinding, and HTTP redirects', async () => {
  // 1. Private / reserved IPv4 & IPv6 checks
  for (const blockedIp of [
    '10.0.0.1',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.5',
    '::ffff:a9fe:a9fe',
  ]) {
    assert.equal(
      isPrivateOrDisallowedIp(blockedIp, true),
      true,
      `Expected ${blockedIp} to be blocked`
    );
  }
  assert.equal(isPrivateOrDisallowedIp('127.0.0.1', false), true);
  assert.equal(isPrivateOrDisallowedIp('::1', false), true);
  assert.equal(isPrivateOrDisallowedIp('93.184.216.34', false), false);

  // 2. Embedded credentials & production loopback rejected
  assert.throws(
    () => validateCustomEndpointUrl('https://user:pass@api.example.com/v1'),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'INVALID_ENDPOINT'
  );
  assert.throws(
    () =>
      validateCustomEndpointUrl('https://localhost:11434/v1', {
        NODE_ENV: 'production',
      }),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'INVALID_ENDPOINT'
  );

  // 3. DNS rebinding: first resolves public IP, second rebinds to metadata IP
  let lookupCall = 0;
  let fetchCalled = 0;
  const rebindingDns = async () => {
    lookupCall++;
    if (lookupCall === 1) {
      return [{ address: '93.184.216.34', family: 4 }];
    }
    return [{ address: '169.254.169.254', family: 4 }];
  };

  const rebindAdapter = createProviderAdapter(
    {
      provider: 'openai_compatible',
      model: 'llama3.1:8b',
      baseUrl: 'https://rebind.attacker.example/v1',
    },
    {
      dnsLookup: rebindingDns,
      fetchImpl: async () => {
        fetchCalled++;
        return mockJsonResponse({
          model: 'llama3.1:8b',
          choices: [{ message: { content: '{"status":"ok"}' } }],
        });
      },
    }
  );

  const firstOk = await rebindAdapter.generate({ prompt: 'first' });
  assert.equal(firstOk.text, '{"status":"ok"}');
  assert.equal(fetchCalled, 1);

  await assert.rejects(
    () => rebindAdapter.generate({ prompt: 'second after rebind' }),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'INVALID_ENDPOINT'
  );
  // Fetch must NOT have been called on the rebinding attempt
  assert.equal(fetchCalled, 1);

  // 4. HTTP 302 redirect is blocked on custom endpoint
  const redirectAdapter = createProviderAdapter(
    {
      provider: 'openai_compatible',
      model: 'llama3.1:8b',
      baseUrl: 'https://redirect.attacker.example/v1',
    },
    {
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
        }),
    }
  );
  await assert.rejects(
    () => redirectAdapter.generate({ prompt: 'hi' }),
    (err: unknown) =>
      err instanceof AIProviderError &&
      err.code === 'INVALID_ENDPOINT' &&
      /redirect/i.test(err.message)
  );

  // Direct assertSafeEndpointDns rejects IPv6 link-local DNS record
  await assert.rejects(
    () =>
      assertSafeEndpointDns('https://ipv6-priv.example/v1', {
        dnsLookup: async () => [{ address: 'fe80::1', family: 6 }],
      }),
    (err: unknown) =>
      err instanceof AIProviderError && err.code === 'INVALID_ENDPOINT'
  );
});

test('Concurrent multi-user BYOK requests remain strictly isolated in AsyncLocalStorage and never silently fall back to server GEMINI_API_KEY', async () => {
  const isolated = createIsolatedTestDataDir('skillforge-byok-concurrency');
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  // Intentionally set a central server GEMINI_API_KEY to verify broken user BYOK NEVER falls back to it!
  process.env.GEMINI_API_KEY = 'AIza-central-server-key-never-use-on-byok-fail';
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;

    if (url.includes('api.openai.com')) {
      assert.equal(headers.Authorization, 'Bearer sk-alice-concurrent-1111');
      await new Promise((r) => setTimeout(r, 35));
      return mockJsonResponse({
        model: 'gpt-4o-mini',
        choices: [
          {
            message: {
              content: JSON.stringify({
                assistantReply: 'FROM_OPENAI_ALICE',
                readyToGenerateCurriculum: true,
                followUpSuggestions: ['Go'],
                collectedProfile: {
                  subject: 'Physics',
                  learningObjective: 'Classical mechanics',
                  currentExperience: 'Beginner',
                  existingKnowledge: [],
                  desiredProficiency: 'Intermediate',
                  weeklyHours: 5,
                  preferredApproach: 'theory_then_practice',
                  practicalOutcomes: ['Solve Lagrangian equations'],
                  verifiedProficiencyBand: 'familiarity',
                  diagnosticEvidence: [],
                  identifiedWeaknesses: [],
                },
              }),
            },
          },
        ],
      });
    }

    if (url.includes('api.anthropic.com')) {
      assert.equal(headers['x-api-key'], 'sk-ant-bob-concurrent-2222');
      await new Promise((r) => setTimeout(r, 10));
      return mockJsonResponse({
        model: 'claude-3-5-sonnet-latest',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              assistantReply: 'FROM_ANTHROPIC_BOB',
              readyToGenerateCurriculum: true,
              followUpSuggestions: ['Go'],
              collectedProfile: {
                subject: 'History',
                learningObjective: 'Economic history',
                currentExperience: 'Beginner',
                existingKnowledge: [],
                desiredProficiency: 'Intermediate',
                weeklyHours: 5,
                preferredApproach: 'theory_then_practice',
                practicalOutcomes: ['Evaluate monetary regimes'],
                verifiedProficiencyBand: 'familiarity',
                diagnosticEvidence: [],
                identifiedWeaknesses: [],
              },
            }),
          },
        ],
      });
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  createUserAIProviderConfig({
    userId: 'conc-alice',
    provider: 'openai',
    label: 'Alice OpenAI',
    model: 'gpt-4o-mini',
    apiKey: 'sk-alice-concurrent-1111',
  });
  createUserAIProviderConfig({
    userId: 'conc-bob',
    provider: 'anthropic',
    label: 'Bob Anthropic',
    model: 'claude-3-5-sonnet-latest',
    apiKey: 'sk-ant-bob-concurrent-2222',
  });
  // Charlie has a BYOK config whose ciphertext we will corrupt to simulate decryption failure
  createUserAIProviderConfig({
    userId: 'conc-charlie',
    provider: 'openai',
    label: 'Charlie Broken',
    model: 'gpt-4o-mini',
    apiKey: 'sk-charlie-broken-3333',
  });
  const charlieFile = path.join(isolated.dataDir, 'ai-providers', 'conc-charlie.json');
  const charlieJson = JSON.parse(fs.readFileSync(charlieFile, 'utf-8'));
  charlieJson.configs[0].encryptedApiKey.ciphertext = 'AAAA_CORRUPTED_CIPHERTEXT';
  fs.writeFileSync(charlieFile, JSON.stringify(charlieJson, null, 2), 'utf-8');

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      aiProviderFetch: mockFetch,
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return { uid: 'conc-alice', email: 'a@example.com', name: 'Alice' };
        }
        if (token === 'token-bob') {
          return { uid: 'conc-bob', email: 'b@example.com', name: 'Bob' };
        }
        if (token === 'token-charlie') {
          return { uid: 'conc-charlie', email: 'c@example.com', name: 'Charlie' };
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

  try {
    // 1. Fire 8 concurrent interleaved requests for Alice and Bob
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, idx) => {
        const isAlice = idx % 2 === 0;
        return fetch(`${baseUrl}/architect/diagnostic`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: isAlice ? 'Bearer token-alice' : 'Bearer token-bob',
          },
          body: JSON.stringify({
            history: [{ role: 'user', content: `Turn ${idx}` }],
          }),
        }).then(async (res) => ({
          isAlice,
          status: res.status,
          body: (await res.json()) as { assistantReply?: string },
        }));
      })
    );

    for (const r of results) {
      assert.equal(r.status, 200);
      assert.equal(
        r.body.assistantReply,
        r.isAlice ? 'FROM_OPENAI_ALICE' : 'FROM_ANTHROPIC_BOB'
      );
    }

    // 2. Charlie can still load Settings (/ai/providers) to fix his broken config...
    const charlieSettings = await fetch(`${baseUrl}/ai/providers`, {
      headers: { Authorization: 'Bearer token-charlie' },
    });
    assert.equal(charlieSettings.status, 200);

    // ...but his AI route fails explicitly and NEVER silently falls back to central GEMINI_API_KEY!
    const charlieDiag = await fetch(`${baseUrl}/architect/diagnostic`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-charlie',
      },
      body: JSON.stringify({
        history: [{ role: 'user', content: 'Hello' }],
      }),
    });
    assert.equal(charlieDiag.status, 500);
    const charlieErr = (await charlieDiag.json()) as { code?: string };
    assert.equal(charlieErr.code, 'PROVIDER_NOT_CONFIGURED');
  } finally {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;
    if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
    await new Promise<void>((res) => server.close(() => res()));
    isolated.cleanup();
  }
});

test('Anthropic adapter translates base64 data-URI images properly and catalog capabilities are honest', async () => {
  let capturedBody: Record<string, unknown> | null = null;
  const anthropic = createProviderAdapter(
    {
      provider: 'anthropic',
      model: 'claude-3-5-sonnet-latest',
      apiKey: 'sk-ant-img-test-1234',
    },
    {
      fetchImpl: async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return mockJsonResponse({
          model: 'claude-3-5-sonnet-latest',
          content: [{ type: 'text', text: 'Described image' }],
        });
      },
    }
  );

  await anthropic.generate({
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this diagram?' },
          { type: 'image_url', imageUrl: 'data:image/png;base64,iVBORw0KGgo=' },
        ],
      },
    ],
  });

  const sentMessages = (capturedBody as unknown as {
    messages: Array<{ content: Array<{ type: string; source?: Record<string, string> }> }>;
  }).messages;
  assert.equal(sentMessages[0].content[1].type, 'image');
  assert.equal(sentMessages[0].content[1].source?.type, 'base64');
  assert.equal(sentMessages[0].content[1].source?.media_type, 'image/png');
  assert.equal(sentMessages[0].content[1].source?.data, 'iVBORw0KGgo=');

  // Verify no catalog entry falsely advertises streaming while streaming is unimplemented
  for (const entry of PROVIDER_CATALOG) {
    assert.equal(entry.capabilities.streaming, false);
    if (entry.provider !== 'gemini') {
      assert.equal(entry.capabilities.reasoningControl, false);
      assert.equal(entry.capabilities.webSearchGrounding, false);
    }
  }
});

test('OpenAIAdapter shrinks max_tokens on HTTP 413 TPM ceiling errors and surfaces unrecoverable 413 TPM as retryable RATE_LIMITED', async () => {
  const seenMaxTokens: Array<number | undefined> = [];
  const adapter = createProviderAdapter(
    {
      provider: 'openai',
      model: 'groq/openai/gpt-oss-120b',
      apiKey: 'sk-test-413-heal-1234',
    },
    {
      fetchImpl: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as {
          max_tokens?: number;
        };
        seenMaxTokens.push(parsed.max_tokens);
        if (seenMaxTokens.length === 1) {
          return new Response(
            JSON.stringify({
              error: {
                message:
                  '[groq/openai/gpt-oss-120b] [413]: Request too large for model on tokens per minute (TPM): Limit 8000, Requested 10425, please reduce your message size and try again.',
              },
            }),
            { status: 413, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return mockJsonResponse({
          model: 'groq/openai/gpt-oss-120b',
          choices: [{ message: { content: '{"ok":true}' } }],
        });
      },
    }
  );

  const okRes = await adapter.generate({
    prompt: 'Enrich lesson',
    maxTokens: 8192,
  });
  assert.equal(okRes.text, '{"ok":true}');
  assert.deepEqual(seenMaxTokens, [8192, 5511]);

  // Persistent 413 TPM exhaustion even after shrinking should surface as retryable RATE_LIMITED
  const always413 = createProviderAdapter(
    {
      provider: 'openai',
      model: 'groq/openai/gpt-oss-120b',
      apiKey: 'sk-test-413-fail-1234',
    },
    {
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              message:
                'Request too large for model on tokens per minute (TPM): Limit 1000, Requested 4500',
            },
          }),
          { status: 413, headers: { 'Content-Type': 'application/json' } }
        ),
    }
  );

  await assert.rejects(
    () => always413.generate({ prompt: 'Enrich lesson', maxTokens: 1024 }),
    (err: unknown) =>
      err instanceof AIProviderError &&
      err.code === 'RATE_LIMITED' &&
      err.retryable === true
  );
});

test('createCompatClientFromAdapter forwards config.timeoutMs to adapter.generate', async () => {
  const seenTimeouts: Array<number | undefined> = [];
  const fakeAdapter = {
    provider: 'openai' as const,
    model: 'mock-model',
    getCapabilities: () => ({
      structuredOutputs: true,
      toolCalling: false,
      streaming: false,
      imageInputs: false,
      webSearchGrounding: false,
      reasoningControl: false,
    }),
    testConnection: async () => ({
      ok: true,
      provider: 'openai' as const,
      model: 'mock-model',
      latencyMs: 1,
      message: 'ok',
      capabilities: {
        structuredOutputs: true,
        toolCalling: false,
        streaming: false,
        imageInputs: false,
        webSearchGrounding: false,
        reasoningControl: false,
      },
    }),
    generate: async (req: { timeoutMs?: number }) => {
      seenTimeouts.push(req.timeoutMs);
      return {
        provider: 'openai' as const,
        model: 'mock-model',
        text: '{"ok":true}',
      };
    },
  };

  const client = createCompatClientFromAdapter(fakeAdapter);
  await client.models.generateContent({
    model: 'mock-model',
    contents: 'Hello',
    config: { timeoutMs: 55_000 },
  });
  await client.models.generateContent({
    model: 'mock-model',
    contents: 'Default timeout',
    config: {},
  });
  await client.models.generateContent({
    model: 'mock-model',
    contents: 'Invalid timeout',
    config: { timeoutMs: -10 },
  });

  assert.deepEqual(seenTimeouts, [55_000, undefined, undefined]);
});

test('All provider adapters and FallbackChainAdapter enforce valid timeoutMs and fall back safely on invalid values', async () => {
  // Helper sanity check
  assert.equal(resolveEffectiveTimeoutMs(undefined, 90_000), 90_000);
  assert.equal(resolveEffectiveTimeoutMs(0, 90_000), 90_000);
  assert.equal(resolveEffectiveTimeoutMs(-5, 90_000), 90_000);
  assert.equal(resolveEffectiveTimeoutMs(Number.NaN, 90_000), 90_000);
  assert.equal(resolveEffectiveTimeoutMs(12_345.9, 90_000), 12_345);

  // OpenAI, OpenRouter, OpenAI-compatible, and Anthropic all time out accurately on positive timeoutMs
  // and safely fall back to 90_000 on 0 / -5 / NaN.
  const hangingFetch: typeof fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });

  for (const adapter of [
    createProviderAdapter(
      { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test-t-oai-1234' },
      { fetchImpl: hangingFetch }
    ),
    createProviderAdapter(
      { provider: 'openrouter', model: 'openai/gpt-4o-mini', apiKey: 'sk-or-v1-t-1234' },
      { fetchImpl: hangingFetch }
    ),
    createProviderAdapter(
      { provider: 'openai_compatible', model: 'llama3.1:8b', baseUrl: 'http://127.0.0.1:11434/v1' },
      { fetchImpl: hangingFetch }
    ),
    createProviderAdapter(
      { provider: 'anthropic', model: 'claude-3-5-sonnet-latest', apiKey: 'sk-ant-t-1234' },
      { fetchImpl: hangingFetch }
    ),
  ]) {
    await assert.rejects(
      () => adapter.generate({ prompt: 'hang', timeoutMs: 25 }),
      (err: unknown) =>
        err instanceof AIProviderError &&
        err.code === 'TIMEOUT' &&
        err.statusCode === 504 &&
        err.retryable === true &&
        err.message.includes('25ms')
    );
  }

  // Gemini adapter passes abortSignal + httpOptions.timeout, enforces positive timeout even if client ignores abortSignal,
  // and falls back to 90_000 for 0 / -5 / NaN.
  const seenGeminiConfigs: Array<Record<string, unknown>> = [];
  const geminiMockClient = {
    models: {
      generateContent: async (params: { config?: Record<string, unknown> }) => {
        const cfg = params.config ?? {};
        seenGeminiConfigs.push(cfg);
        return { text: '{"ok":true}' };
      },
    },
  };
  const geminiFast = new GeminiProviderAdapter({
    apiKey: 'AIzaTestFakeKeyForTimeout123456',
    model: 'gemini-2.5-flash',
    client: geminiMockClient as unknown as import('@google/genai').GoogleGenAI,
  });
  await geminiFast.generate({ prompt: 'ok', timeoutMs: 12_000 });
  await geminiFast.generate({ prompt: 'zero', timeoutMs: 0 });
  await geminiFast.generate({ prompt: 'neg', timeoutMs: -5 });
  await geminiFast.generate({ prompt: 'nan', timeoutMs: Number.NaN });

  assert.equal((seenGeminiConfigs[0].httpOptions as { timeout?: number })?.timeout, 12_000);
  assert.ok(seenGeminiConfigs[0].abortSignal instanceof AbortSignal);
  assert.equal((seenGeminiConfigs[1].httpOptions as { timeout?: number })?.timeout, 90_000);
  assert.equal((seenGeminiConfigs[2].httpOptions as { timeout?: number })?.timeout, 90_000);
  assert.equal((seenGeminiConfigs[3].httpOptions as { timeout?: number })?.timeout, 90_000);

  const geminiHanging = new GeminiProviderAdapter({
    apiKey: 'AIzaTestFakeKeyForTimeout123456',
    model: 'gemini-2.5-flash',
    client: {
      models: {
        generateContent: () => new Promise(() => {}),
      },
    } as unknown as import('@google/genai').GoogleGenAI,
  });
  await assert.rejects(
    () => geminiHanging.generate({ prompt: 'hang', timeoutMs: 25 }),
    (err: unknown) =>
      err instanceof AIProviderError &&
      err.code === 'TIMEOUT' &&
      err.statusCode === 504 &&
      err.retryable === true &&
      err.message.includes('25ms')
  );

  // FallbackChainAdapter falls back to remainingMs on 0 / -5 and clamps valid timeoutMs to remainingMs.
  const chainTimeouts: Array<number | undefined> = [];
  const chain = new FallbackChainAdapter({
    userId: 'timeout-chain-user',
    maxAttempts: 2,
    totalDeadlineMs: 10_000,
    cooldownMs: 5_000,
    members: [
      {
        configKey: 'primary',
        adapter: {
          provider: 'openai',
          model: 'm1',
          getCapabilities: () => ({
            structuredOutputs: true,
            toolCalling: false,
            streaming: false,
            imageInputs: false,
            webSearchGrounding: false,
            reasoningControl: false,
          }),
          testConnection: async () => ({
            ok: true,
            provider: 'openai',
            model: 'm1',
            latencyMs: 1,
            message: 'ok',
            capabilities: {
              structuredOutputs: true,
              toolCalling: false,
              streaming: false,
              imageInputs: false,
              webSearchGrounding: false,
              reasoningControl: false,
            },
          }),
          generate: async (req) => {
            chainTimeouts.push(req.timeoutMs);
            return { provider: 'openai', model: 'm1', text: '{"ok":true}' };
          },
        },
      },
    ],
  });
  await chain.generate({ prompt: 'valid', timeoutMs: 3_000 });
  await chain.generate({ prompt: 'too-large', timeoutMs: 55_000 });
  await chain.generate({ prompt: 'zero', timeoutMs: 0 });
  await chain.generate({ prompt: 'neg', timeoutMs: -5 });

  assert.equal(chainTimeouts[0], 3_000);
  assert.ok(typeof chainTimeouts[1] === 'number' && chainTimeouts[1] > 0 && chainTimeouts[1] <= 10_000);
  assert.ok(typeof chainTimeouts[2] === 'number' && chainTimeouts[2] > 0 && chainTimeouts[2] <= 10_000);
  assert.ok(typeof chainTimeouts[3] === 'number' && chainTimeouts[3] > 0 && chainTimeouts[3] <= 10_000);
});
