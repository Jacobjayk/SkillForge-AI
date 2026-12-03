import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type {
  AIModelRoutingOverviewResponse,
  AIUsageDashboardResponse,
} from '../../../shared/types';
import { AI_TASK_CATALOG, validateModelForTask } from '../modelRouting';
import { getCapabilitiesForProvider, PROVIDER_CATALOG } from '../providers/registry';
import { resetInMemoryUsageGuardrailsForTests } from '../usageGuardrails';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';

interface RoutingTestServer {
  baseUrl: string;
  close: () => Promise<void>;
}

async function startRoutingTestServer(
  aiProviderFetch: typeof fetch
): Promise<RoutingTestServer> {
  const { cleanup } = createIsolatedTestDataDir('phase51-routing');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      aiProviderFetch,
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

test('Capability registry is honest (no false streaming claims) and rejects incompatible models', () => {
  // All 10 required tasks are defined
  assert.equal(AI_TASK_CATALOG.length, 10);

  // No adapter falsely advertises streaming when adapters are non-streaming HTTP
  for (const entry of PROVIDER_CATALOG) {
    assert.equal(entry.capabilities.streaming, false);
    for (const model of entry.models) {
      assert.equal(model.capabilities.streaming, false);
      assert.ok(
        typeof model.capabilities.contextWindowTokens === 'number' &&
          model.capabilities.contextWindowTokens > 0
      );
    }
  }

  // Incompatible non-JSON / small-context model rejected for curriculum & diagnostic
  const instructCaps = getCapabilitiesForProvider('openai', 'gpt-3.5-turbo-instruct');
  assert.equal(instructCaps.structuredOutputs, false);
  const compatDiag = validateModelForTask({
    task: 'diagnostic',
    provider: 'openai',
    model: 'gpt-3.5-turbo-instruct',
    capabilities: instructCaps,
  });
  assert.equal(compatDiag.compatible, false);
  assert.ok(compatDiag.errors.some((e) => e.includes('structured JSON')));

  // Embedding model rejected for curriculum
  const embedCaps = getCapabilitiesForProvider('openai', 'text-embedding-3-small');
  const compatCurr = validateModelForTask({
    task: 'curriculum',
    provider: 'openai',
    model: 'text-embedding-3-small',
    capabilities: embedCaps,
  });
  assert.equal(compatCurr.compatible, false);
  assert.ok(compatCurr.errors.length >= 2);

  // Compatible model with advisory warnings (OpenAI for mentor has no web search grounding)
  const gpt4oMiniCaps = getCapabilitiesForProvider('openai', 'gpt-4o-mini');
  const compatMentor = validateModelForTask({
    task: 'mentor',
    provider: 'openai',
    model: 'gpt-4o-mini',
    capabilities: gpt4oMiniCaps,
  });
  assert.equal(compatMentor.compatible, true);
  assert.equal(compatMentor.errors.length, 0);
  assert.ok(compatMentor.warnings.some((w) => w.includes('web-search grounding')));
});

test('End-to-end Phase 5.1: per-task routing, default inheritance, capability blocking, concurrent users, no silent fallback, usage attribution & learning integrity', async () => {
  resetInMemoryUsageGuardrailsForTests();

  const observedCalls: Array<{ url: string; model: string }> = [];
  let failAnthropicAuth = false;

  const mockFetch: typeof fetch = async (url, init) => {
    const urlStr = String(url);
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const model = String(body.model ?? '');
    observedCalls.push({ url: urlStr, model });

    if (urlStr.includes('anthropic.com')) {
      if (failAnthropicAuth) {
        return new Response(
          JSON.stringify({ error: { message: 'Invalid Anthropic API key' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: `Anthropic reply from ${model}` }],
          usage: { input_tokens: 110, output_tokens: 40 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // OpenAI response (supports both mentor plain text and diagnostic JSON)
    const isJson =
      (body.response_format as { type?: string } | undefined)?.type === 'json_object';
    const content = isJson
      ? JSON.stringify({
          assistantReply: 'What is your current experience with distributed caching?',
          readyToGenerateCurriculum: false,
          followUpSuggestions: ['I have used Redis in production'],
          collectedProfile: {
            subject: 'Distributed Systems',
            learningObjective: 'Build resilient distributed services',
            currentExperience: '3 years backend engineering',
            existingKnowledge: ['REST APIs'],
            desiredProficiency: 'Production readiness',
            weeklyHours: 6,
            preferredApproach: 'hands_on_first',
            practicalOutcomes: ['Design fault-tolerant cache invalidation'],
            verifiedProficiencyBand: 'conceptual_understanding',
            diagnosticEvidence: ['Understands stateless HTTP services'],
            identifiedWeaknesses: ['Consensus protocols'],
          },
        })
      : `OpenAI reply from ${model}`;

    return new Response(
      JSON.stringify({
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const srv = await startRoutingTestServer(mockFetch);
  try {
    const headersFor = (uid: string) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${uid}`,
    });

    // 1. Alice creates OpenAI + Anthropic configs; Bob creates Anthropic config
    const aliceOpenAI = (await (
      await fetch(`${srv.baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('user-alice'),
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
      await fetch(`${srv.baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('user-alice'),
        body: JSON.stringify({
          provider: 'anthropic',
          label: 'Alice Anthropic',
          model: 'claude-3-5-sonnet-latest',
          apiKey: 'sk-ant-alice-222222',
          isActive: false,
        }),
      })
    ).json()) as { config: { id: string } };

    const bobAnthropic = (await (
      await fetch(`${srv.baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('user-bob'),
        body: JSON.stringify({
          provider: 'anthropic',
          label: 'Bob Anthropic',
          model: 'claude-3-5-haiku-latest',
          apiKey: 'sk-ant-bob-333333',
          isActive: true,
        }),
      })
    ).json()) as { config: { id: string } };
    assert.ok(bobAnthropic.config.id);

    // 2. Configure Alice's global default = OpenAI gpt-4o-mini,
    //    override `mentor` = Anthropic claude-3-5-sonnet-latest,
    //    override `diagnostic` = OpenAI gpt-4.1 (model override on OpenAI config!)
    const putRoutingRes = await fetch(`${srv.baseUrl}/api/ai/routing`, {
      method: 'PUT',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        defaultTarget: { configId: aliceOpenAI.config.id, model: 'gpt-4o-mini' },
        taskOverrides: {
          mentor: {
            configId: aliceAnthropic.config.id,
            model: 'claude-3-5-sonnet-latest',
          },
          diagnostic: {
            configId: aliceOpenAI.config.id,
            model: 'gpt-4.1',
          },
        },
      }),
    });
    assert.equal(putRoutingRes.status, 200);
    const routingOverview = (await putRoutingRes.json()) as AIModelRoutingOverviewResponse;
    assert.equal(routingOverview.tasks.length, 10);

    const mentorRoute = routingOverview.effectiveRoutes.find((r) => r.task === 'mentor')!;
    assert.equal(mentorRoute.source, 'task_override');
    assert.equal(mentorRoute.provider, 'anthropic');
    assert.equal(mentorRoute.model, 'claude-3-5-sonnet-latest');

    const diagRoute = routingOverview.effectiveRoutes.find((r) => r.task === 'diagnostic')!;
    assert.equal(diagRoute.source, 'task_override');
    assert.equal(diagRoute.provider, 'openai');
    assert.equal(diagRoute.model, 'gpt-4.1');

    // Global default inheritance for non-overridden tasks (e.g. practice)
    const practiceRoute = routingOverview.effectiveRoutes.find((r) => r.task === 'practice')!;
    assert.equal(practiceRoute.source, 'global_default');
    assert.equal(practiceRoute.provider, 'openai');
    assert.equal(practiceRoute.model, 'gpt-4o-mini');

    // 3. Execute concurrent requests for Alice (mentor -> Anthropic sonnet, diagnostic -> OpenAI gpt-4.1)
    //    and Bob (mentor -> Anthropic haiku)
    const [aliceMentorRes, aliceDiagRes, bobMentorRes] = await Promise.all([
      fetch(`${srv.baseUrl}/api/mentor/chat`, {
        method: 'POST',
        headers: headersFor('user-alice'),
        body: JSON.stringify({ message: 'Explain CQRS', mode: 'mentor' }),
      }),
      fetch(`${srv.baseUrl}/api/architect/diagnostic`, {
        method: 'POST',
        headers: headersFor('user-alice'),
        body: JSON.stringify({
          history: [{ role: 'user', content: 'I want to learn Distributed Systems' }],
        }),
      }),
      fetch(`${srv.baseUrl}/api/mentor/chat`, {
        method: 'POST',
        headers: headersFor('user-bob'),
        body: JSON.stringify({ message: 'Explain event sourcing', mode: 'mentor' }),
      }),
    ]);

    assert.equal(aliceMentorRes.status, 200);
    assert.equal(aliceMentorRes.headers.get('x-ai-provider'), 'anthropic');
    assert.equal(aliceMentorRes.headers.get('x-ai-model'), 'claude-3-5-sonnet-latest');

    assert.equal(aliceDiagRes.status, 200);
    assert.equal(aliceDiagRes.headers.get('x-ai-provider'), 'openai');
    assert.equal(aliceDiagRes.headers.get('x-ai-model'), 'gpt-4.1');

    assert.equal(bobMentorRes.status, 200);
    assert.equal(bobMentorRes.headers.get('x-ai-provider'), 'anthropic');
    assert.equal(bobMentorRes.headers.get('x-ai-model'), 'claude-3-5-haiku-latest');

    // 4. Verify usage attribution to the exact selected models
    const aliceUsage = (await (
      await fetch(`${srv.baseUrl}/api/ai/usage`, { headers: headersFor('user-alice') })
    ).json()) as AIUsageDashboardResponse;
    const aliceModels = new Set(aliceUsage.recentRequests.map((r) => `${r.provider}/${r.model}`));
    assert.ok(aliceModels.has('anthropic/claude-3-5-sonnet-latest'));
    assert.ok(aliceModels.has('openai/gpt-4.1'));

    const aliceRoutingAfter = (await (
      await fetch(`${srv.baseUrl}/api/ai/routing`, { headers: headersFor('user-alice') })
    ).json()) as AIModelRoutingOverviewResponse;
    const mentorAfter = aliceRoutingAfter.effectiveRoutes.find((r) => r.task === 'mentor')!;
    assert.equal(mentorAfter.lastHandledBy?.model, 'claude-3-5-sonnet-latest');
    const diagAfter = aliceRoutingAfter.effectiveRoutes.find((r) => r.task === 'diagnostic')!;
    assert.equal(diagAfter.lastHandledBy?.model, 'gpt-4.1');

    // 5. Capability incompatibility blocks execution explicitly (no silent fallback)
    await fetch(`${srv.baseUrl}/api/ai/routing`, {
      method: 'PUT',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        taskOverrides: {
          diagnostic: {
            configId: aliceOpenAI.config.id,
            model: 'gpt-3.5-turbo-instruct',
          },
        },
      }),
    });

    const testIncompatRes = await fetch(`${srv.baseUrl}/api/ai/routing/test`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        task: 'diagnostic',
        configId: aliceOpenAI.config.id,
        model: 'gpt-3.5-turbo-instruct',
      }),
    });
    assert.equal(testIncompatRes.status, 400);
    const testIncompatBody = (await testIncompatRes.json()) as { code: string };
    assert.equal(testIncompatBody.code, 'UNSUPPORTED_CAPABILITY');

    const callsBeforeBlocked = observedCalls.length;
    const blockedDiagRes = await fetch(`${srv.baseUrl}/api/architect/diagnostic`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        history: [{ role: 'user', content: 'Should be blocked before upstream call' }],
      }),
    });
    assert.equal(blockedDiagRes.status, 400);
    const blockedDiagBody = (await blockedDiagRes.json()) as { code: string };
    assert.equal(blockedDiagBody.code, 'UNSUPPORTED_CAPABILITY');
    // Confirmed zero upstream calls made — no silent fallback!
    assert.equal(observedCalls.length, callsBeforeBlocked);

    // 6. No silent fallback when selected routed provider fails upstream (401)
    failAnthropicAuth = true;
    const failedAnthropicRes = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'Should fail on Anthropic without OpenAI fallback', mode: 'mentor' }),
    });
    failAnthropicAuth = false;
    assert.equal(failedAnthropicRes.status, 401);

    // 7. Reset individual override (`mentor`) -> inherits global default (`openai/gpt-4o-mini`)
    const resetRes = await fetch(`${srv.baseUrl}/api/ai/routing/overrides/mentor`, {
      method: 'DELETE',
      headers: headersFor('user-alice'),
    });
    assert.equal(resetRes.status, 200);
    const resetOverview = (await resetRes.json()) as AIModelRoutingOverviewResponse;
    const mentorReset = resetOverview.effectiveRoutes.find((r) => r.task === 'mentor')!;
    assert.equal(mentorReset.source, 'global_default');
    assert.equal(mentorReset.provider, 'openai');
    assert.equal(mentorReset.model, 'gpt-4o-mini');

    // 8. Learning integrity: switching providers/models preserves all learning records
    const wsBefore = (await (
      await fetch(`${srv.baseUrl}/api/workspace`, { headers: headersFor('user-alice') })
    ).json()) as {
      learningPaths: unknown[];
      competencies: unknown[];
      competencyEvidence: unknown[];
      reviewSchedules: unknown[];
    };

    const mentorInheritedRes = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'After reset to global default', mode: 'mentor' }),
    });
    assert.equal(mentorInheritedRes.status, 200);
    assert.equal(mentorInheritedRes.headers.get('x-ai-provider'), 'openai');
    assert.equal(mentorInheritedRes.headers.get('x-ai-model'), 'gpt-4o-mini');

    const wsAfter = (await (
      await fetch(`${srv.baseUrl}/api/workspace`, { headers: headersFor('user-alice') })
    ).json()) as {
      learningPaths: unknown[];
      competencies: unknown[];
      competencyEvidence: unknown[];
      reviewSchedules: unknown[];
    };
    assert.equal(wsAfter.learningPaths.length, wsBefore.learningPaths.length);
    assert.equal(wsAfter.competencies.length, wsBefore.competencies.length);
    assert.equal(wsAfter.competencyEvidence.length, wsBefore.competencyEvidence.length);
    assert.equal(wsAfter.reviewSchedules.length, wsBefore.reviewSchedules.length);

    // 9. Deleted provider referenced by an override -> explicit error, never silent fallback
    await fetch(`${srv.baseUrl}/api/ai/routing`, {
      method: 'PUT',
      headers: headersFor('user-alice'),
      body: JSON.stringify({
        taskOverrides: {
          mentor: { configId: aliceAnthropic.config.id },
        },
      }),
    });
    await fetch(`${srv.baseUrl}/api/ai/providers/${aliceAnthropic.config.id}`, {
      method: 'DELETE',
      headers: headersFor('user-alice'),
    });
    const brokenRefRes = await fetch(`${srv.baseUrl}/api/mentor/chat`, {
      method: 'POST',
      headers: headersFor('user-alice'),
      body: JSON.stringify({ message: 'Should fail cleanly on deleted config', mode: 'mentor' }),
    });
    assert.equal(brokenRefRes.status, 400);
    const brokenRefBody = (await brokenRefRes.json()) as { code: string };
    assert.equal(brokenRefBody.code, 'PROVIDER_NOT_CONFIGURED');
  } finally {
    await srv.close();
  }
});
