import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type {
  AIBenchmarkDashboardResponse,
  AIBenchmarkRun,
  AIUsageDashboardResponse,
} from '../../../../shared/types';
import {
  BENCHMARK_DOMAINS,
  BENCHMARK_TASKS,
  BUILTIN_BENCHMARK_CASES,
  computeInputManifestHash,
} from '../datasets';
import { runDeterministicEvaluation } from '../evaluators';
import { createApiRouter } from '../../../routes/api';
import { createIsolatedTestDataDir } from '../../../routes/testDataDir';
import { resetInMemoryUsageGuardrailsForTests } from '../../../ai/usageGuardrails';

test('Multi-domain benchmark suite covers 6 domains, 10 tasks, 3 proficiency levels, and is not programming-centric', () => {
  const domainsCovered = new Set(BUILTIN_BENCHMARK_CASES.map((c) => c.domain));
  const tasksCovered = new Set(BUILTIN_BENCHMARK_CASES.map((c) => c.task));
  const profsCovered = new Set(BUILTIN_BENCHMARK_CASES.map((c) => c.proficiency));

  assert.equal(domainsCovered.size, BENCHMARK_DOMAINS.length);
  assert.equal(tasksCovered.size, BENCHMARK_TASKS.length);
  assert.equal(profsCovered.size, 3);

  const nonCsCount = BUILTIN_BENCHMARK_CASES.filter(
    (c) => c.domain !== 'computer_science'
  ).length;
  assert.ok(
    nonCsCount / BUILTIN_BENCHMARK_CASES.length >= 0.75,
    'Benchmark suite must not be programming-centric'
  );

  // Reproducibility: manifest hash is stable regardless of case ordering
  const h1 = computeInputManifestHash(BUILTIN_BENCHMARK_CASES);
  const h2 = computeInputManifestHash([...BUILTIN_BENCHMARK_CASES].reverse());
  assert.equal(h1, h2);
});

test('Deterministic evaluator catches schema errors, prerequisite cycles, duplicate questions, bad answer keys, programming leakage, and placeholder links', () => {
  const currCase = BUILTIN_BENCHMARK_CASES.find((c) => c.task === 'curriculum')!;
  const badDag = runDeterministicEvaluation(
    currCase,
    JSON.stringify({
      title: 'Distributed Systems',
      modules: [
        { id: 'm1', title: 'Partitions', objectives: ['Understand partition'], prerequisiteIds: ['m2'] },
        { id: 'm2', title: 'Replication', objectives: ['Understand replication'], prerequisiteIds: ['m1'] },
        { id: 'm3', title: 'Consensus', objectives: ['Understand consensus'], prerequisiteIds: ['m2'] },
      ],
    })
  );
  assert.equal(badDag.outputValid, true);
  assert.equal(
    badDag.checks.find((c) => c.id === 'prerequisite_consistency')?.passed,
    false
  );

  const histNeutral = BUILTIN_BENCHMARK_CASES.find(
    (c) => c.domain === 'history' && c.task === 'subject_neutrality'
  )!;
  const leakedJargon = runDeterministicEvaluation(
    histNeutral,
    JSON.stringify({
      lessonSummary:
        'The Silk Road trade network functioned like a distributed REST API with console.log telemetry and cultural exchange.',
      primarySourceActivity:
        'Review Tang China records at https://example.com/fake-silk-road.',
      discussionQuestions: [
        'How did merchants trade across oasis cities?',
        'What cultural practices spread along the Silk Road?',
      ],
    })
  );
  assert.equal(
    leakedJargon.checks.find((c) => c.id === 'subject_neutrality')?.passed,
    false
  );
  assert.equal(
    leakedJargon.checks.find((c) => c.id === 'unsupported_claims')?.passed,
    false
  );

  const assessCase = BUILTIN_BENCHMARK_CASES.find((c) => c.task === 'assessment')!;
  const badKeyAndSum = runDeterministicEvaluation(
    assessCase,
    JSON.stringify({
      items: [
        {
          id: 'q1',
          prompt: 'Which economic debate surrounded Treaty of Versailles reparations in Weimar Germany?',
          format: 'mcq',
          options: ['Keynesian critique', 'Mercantilism', 'Gold standard repeal', 'Bretton Woods'],
          correctAnswer: 'Nonexistent option Z',
          rubricCriteria: ['Accurately identifies Keynes critique of reparations'],
          points: 10,
        },
        {
          id: 'q2',
          prompt: 'Which economic debate surrounded Treaty of Versailles reparations in Weimar Germany?',
          format: 'open_response',
          correctAnswer: 'Discuss self-determination tensions and Weimar reparations.',
          rubricCriteria: ['Evaluates territorial self-determination clauses'],
          points: 15,
        },
      ],
      totalPoints: 100, // Mismatch: 10 + 15 = 25 !== 100
    })
  );
  assert.equal(
    badKeyAndSum.checks.find((c) => c.id === 'duplicate_questions')?.passed,
    false
  );
  assert.equal(
    badKeyAndSum.checks.find((c) => c.id === 'answer_key_consistency')?.passed,
    false
  );
  assert.equal(
    badKeyAndSum.checks.find((c) => c.id === 'assessment_coverage')?.passed,
    false
  );
});

test('End-to-end Phase 5.2: authorization, identical cross-provider comparison, qualitative judge separation, usage attribution, failure handling & learning integrity', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const { cleanup } = createIsolatedTestDataDir('phase52-bench');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const promptsByProvider = new Map<string, string[]>();
  let failAnthropic = false;

  const mockFetch: typeof fetch = async (url, init) => {
    const urlStr = String(url);
    const body =
      typeof init?.body === 'string'
        ? (JSON.parse(init.body) as Record<string, unknown>)
        : {};
    const messages = Array.isArray(body.messages)
      ? (body.messages as { role: string; content: string }[])
      : [];
    const userPrompt = messages.find((m) => m.role === 'user')?.content ?? '';
    const isJudge = userPrompt.includes('Candidate Output:');

    if (urlStr.includes('anthropic.com')) {
      if (failAnthropic) {
        return new Response(
          JSON.stringify({ error: { message: 'Anthropic upstream outage 503' } }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (!isJudge) {
        const list = promptsByProvider.get('anthropic') ?? [];
        list.push(userPrompt);
        promptsByProvider.set('anthropic', list);
      }
      // Anthropic returns a valid History subject-neutrality JSON response
      const reply = JSON.stringify({
        lessonSummary:
          'Oasis cities along the Silk Road connected Tang China, Sogdian traders, and the Abbasid Caliphate through commercial trade and cultural exchange.',
        primarySourceActivity:
          'Analyze translated Sogdian merchant letters describing caravan trade logistics and religious exchange.',
        discussionQuestions: [
          'How did caravan infrastructure support long-distance Silk Road trade?',
          'Why did religious and cultural traditions flourish in oasis cities?',
        ],
      });
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: reply }],
          usage: { input_tokens: 140, output_tokens: 90 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    if (isJudge) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  dimensions: [
                    { dimension: 'Pedagogical Clarity', score: 88, rationale: 'Clear historical framing.' },
                    { dimension: 'Proficiency Alignment', score: 84, rationale: 'Well calibrated for intermediate learners.' },
                    { dimension: 'Domain Authenticity', score: 92, rationale: 'Authentic historical sources.' },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const list = promptsByProvider.get('openai') ?? [];
    list.push(userPrompt);
    promptsByProvider.set('openai', list);

    // OpenAI response intentionally leaks programming jargon so we test domain weakness detection
    const openaiReply = JSON.stringify({
      lessonSummary:
        'The Silk Road trade route operated like a REST API with console.log packets carrying cultural exchange.',
      primarySourceActivity:
        'Inspect caravan trade ledgers from oasis cities between Tang China and the Abbasid Caliphate.',
      discussionQuestions: [
        'How did oasis cities enable Silk Road trade?',
        'What cultural practices spread among merchants?',
      ],
    });

    return new Response(
      JSON.stringify({
        choices: [{ message: { content: openaiReply } }],
        usage: { prompt_tokens: 150, completion_tokens: 85, total_tokens: 235 },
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
      verifyIdToken: async (token) => {
        if (token === 'admin-eval') {
          return {
            uid: 'admin-eval',
            email: 'admin@skillforge.test',
            name: 'Admin Evaluator',
            email_verified: true,
            admin: true,
          };
        }
        return {
          uid: token,
          email: `${token}@skillforge.test`,
          name: token,
          email_verified: true,
        };
      },
    })
  );

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const headersFor = (token: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  });

  try {
    // 1. Authorization: regular authenticated learner is denied (403)
    const unauthGet = await fetch(`${baseUrl}/api/ai/benchmarks`, {
      headers: headersFor('regular-learner'),
    });
    assert.equal(unauthGet.status, 403);

    const unauthRun = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: headersFor('regular-learner'),
      body: JSON.stringify({ targets: [{ configId: 'fake' }] }),
    });
    assert.equal(unauthRun.status, 403);

    // 2. Configure OpenAI (active) and Anthropic (inactive) for admin-eval
    const openaiCfg = (await (
      await fetch(`${baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('admin-eval'),
        body: JSON.stringify({
          provider: 'openai',
          label: 'Eval OpenAI',
          model: 'gpt-4o-mini',
          apiKey: 'sk-eval-openai-111111',
          isActive: true,
        }),
      })
    ).json()) as { config: { id: string } };

    const anthropicCfg = (await (
      await fetch(`${baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('admin-eval'),
        body: JSON.stringify({
          provider: 'anthropic',
          label: 'Eval Anthropic',
          model: 'claude-3-5-sonnet-latest',
          apiKey: 'sk-ant-eval-222222',
          isActive: false,
        }),
      })
    ).json()) as { config: { id: string } };

    // Capture learning state & active provider BEFORE benchmark
    const wsBefore = (await (
      await fetch(`${baseUrl}/api/workspace`, { headers: headersFor('admin-eval') })
    ).json()) as {
      learningPaths: unknown[];
      competencies: unknown[];
      competencyEvidence: unknown[];
      reviewSchedules: unknown[];
    };
    const provBefore = (await (
      await fetch(`${baseUrl}/api/ai/providers`, { headers: headersFor('admin-eval') })
    ).json()) as { activeConfigId: string };

    // 3. Run cross-provider benchmark on identical History neutrality case with independent judge
    const runRes = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: headersFor('admin-eval'),
      body: JSON.stringify({
        targets: [
          { configId: openaiCfg.config.id },
          { configId: anthropicCfg.config.id },
        ],
        caseIds: ['hist-neutral-silk-road-v1'],
        judgeTarget: { configId: openaiCfg.config.id },
      }),
    });
    assert.equal(runRes.status, 201);
    const { run, dashboard } = (await runRes.json()) as {
      run: AIBenchmarkRun;
      dashboard: AIBenchmarkDashboardResponse;
    };

    assert.equal(run.results.length, 2);
    // Identical prompt verified across both providers
    assert.deepEqual(
      promptsByProvider.get('openai'),
      promptsByProvider.get('anthropic')
    );

    const openaiResult = run.results.find((r) => r.provider === 'openai')!;
    const anthropicResult = run.results.find((r) => r.provider === 'anthropic')!;

    // Anthropic passed neutrality (100% det), OpenAI lost points for programming jargon leakage
    assert.equal(anthropicResult.deterministicScore, 100);
    assert.ok(openaiResult.deterministicScore < anthropicResult.deterministicScore);
    // Qualitative score is explicitly separated and labeled with judge model
    assert.equal(typeof anthropicResult.qualitativeScore, 'number');
    assert.equal(anthropicResult.qualitativeJudgeModel, 'openai/gpt-4o-mini');
    assert.equal(anthropicResult.rubricScores[0].judgeSource, 'ai_rubric_judge');

    // Dashboard preserves domain breakdown
    assert.ok(dashboard.byDomain.some((d) => d.sliceKey === 'history' && d.provider === 'anthropic'));
    assert.ok(dashboard.byTask.some((t) => t.sliceKey === 'subject_neutrality'));

    // 4. Usage & cost attribution recorded for both providers
    const usage = (await (
      await fetch(`${baseUrl}/api/ai/usage`, { headers: headersFor('admin-eval') })
    ).json()) as AIUsageDashboardResponse;
    const providersRecorded = new Set(usage.breakdown.map((b) => b.provider));
    assert.ok(providersRecorded.has('openai'));
    assert.ok(providersRecorded.has('anthropic'));

    // 5. Failure handling: Anthropic 503 records status='error' without falling back to OpenAI
    failAnthropic = true;
    const errRunRes = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: headersFor('admin-eval'),
      body: JSON.stringify({
        targets: [{ configId: anthropicCfg.config.id }],
        caseIds: ['hist-neutral-silk-road-v1'],
      }),
    });
    failAnthropic = false;
    assert.equal(errRunRes.status, 201);
    const errRunBody = (await errRunRes.json()) as { run: AIBenchmarkRun };
    assert.equal(errRunBody.run.results[0].status, 'error');
    assert.equal(errRunBody.run.results[0].provider, 'anthropic');

    // 6. Learning integrity & active provider untouched
    const wsAfter = (await (
      await fetch(`${baseUrl}/api/workspace`, { headers: headersFor('admin-eval') })
    ).json()) as {
      learningPaths: unknown[];
      competencies: unknown[];
      competencyEvidence: unknown[];
      reviewSchedules: unknown[];
    };
    const provAfter = (await (
      await fetch(`${baseUrl}/api/ai/providers`, { headers: headersFor('admin-eval') })
    ).json()) as { activeConfigId: string };

    assert.equal(wsAfter.learningPaths.length, wsBefore.learningPaths.length);
    assert.equal(wsAfter.competencies.length, wsBefore.competencies.length);
    assert.equal(wsAfter.competencyEvidence.length, wsBefore.competencyEvidence.length);
    assert.equal(wsAfter.reviewSchedules.length, wsBefore.reviewSchedules.length);
    assert.equal(provAfter.activeConfigId, provBefore.activeConfigId);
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
