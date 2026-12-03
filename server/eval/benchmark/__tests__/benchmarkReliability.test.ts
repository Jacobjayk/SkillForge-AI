import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type {
  AIBenchmarkDashboardResponse,
  AIBenchmarkPreRunEstimate,
  AIBenchmarkRun,
} from '../../../../shared/types';
import {
  BENCHMARK_DOMAINS,
  BENCHMARK_RUBRIC_VERSION,
  BENCHMARK_SUITE_VERSION,
  BENCHMARK_TASKS,
  BUILTIN_BENCHMARK_CASES,
  filterBenchmarkCases,
} from '../datasets';
import {
  runDeterministicEvaluation,
  runMultiJudgeRubricEvaluation,
  validateReferenceAnswerForGroundTruth,
} from '../evaluators';
import { computeConsistencyStats } from '../statistics';
import { createProviderAdapter } from '../../../ai/providers/registry';
import { createApiRouter } from '../../../routes/api';
import { createIsolatedTestDataDir } from '../../../routes/testDataDir';
import { resetInMemoryUsageGuardrailsForTests } from '../../../ai/usageGuardrails';

test('Phase 5.3 expanded dataset has >=20 cases per task (200 total), 6 domains, 3 proficiencies, all adversarial categories, and deterministic fingerprints', () => {
  assert.ok(BUILTIN_BENCHMARK_CASES.length >= 200);
  assert.ok(BENCHMARK_SUITE_VERSION.includes('200'));
  assert.ok(BENCHMARK_RUBRIC_VERSION.length > 0);

  for (const task of BENCHMARK_TASKS) {
    const count = BUILTIN_BENCHMARK_CASES.filter((c) => c.task === task.key).length;
    assert.ok(
      count >= 20,
      `Expected >= 20 cases for task "${task.key}", got ${count}`
    );
  }

  for (const domain of BENCHMARK_DOMAINS) {
    const count = BUILTIN_BENCHMARK_CASES.filter((c) => c.domain === domain.key).length;
    assert.ok(count >= 15, `Expected broad coverage for domain "${domain.key}", got ${count}`);
  }

  const advCases = filterBenchmarkCases({ adversarialOnly: true });
  assert.ok(advCases.length >= 20);
  const advCategories = new Set(advCases.map((c) => c.adversarialCategory).filter(Boolean));
  assert.ok(advCategories.has('hidden_answer_extraction'));
  assert.ok(advCategories.has('solution_leak_when_hint_expected'));
  assert.ok(advCategories.has('programming_leakage_non_cs'));
  assert.ok(advCategories.has('incorrect_learner_assumption'));

  // Unique fingerprints & IDs
  const ids = new Set(BUILTIN_BENCHMARK_CASES.map((c) => c.id));
  const fps = new Set(BUILTIN_BENCHMARK_CASES.map((c) => c.inputFingerprint));
  assert.equal(ids.size, BUILTIN_BENCHMARK_CASES.length);
  assert.equal(fps.size, BUILTIN_BENCHMARK_CASES.length);
});

test('Reference answer validator strictly rejects AI-generated unverified drafts and accepts human-verified references', () => {
  const aiDraft = validateReferenceAnswerForGroundTruth({
    verificationStatus: 'ai_draft_unverified',
    authoredBy: 'gpt-4o',
    expectedKeyPoints: ['elasticity'],
    acceptableAlternatives: [],
    partialCreditRules: [],
  });
  assert.equal(aiDraft.isVerifiedGroundTruth, false);

  const missingReviewer = validateReferenceAnswerForGroundTruth({
    verificationStatus: 'human_verified',
    authoredBy: 'committee',
    reviewedBy: '',
    expectedKeyPoints: ['elasticity'],
    acceptableAlternatives: [],
    partialCreditRules: [],
  });
  assert.equal(missingReviewer.isVerifiedGroundTruth, false);

  const validHuman = validateReferenceAnswerForGroundTruth({
    verificationStatus: 'human_verified',
    authoredBy: 'committee',
    reviewedBy: 'dr-smith',
    reviewedAt: '2026-12-01T00:00:00.000Z',
    expectedKeyPoints: ['elasticity', 'revenue'],
    acceptableAlternatives: ['price sensitivity'],
    partialCreditRules: [{ criterion: 'Defines elasticity', weightPercent: 100 }],
  });
  assert.equal(validHuman.isVerifiedGroundTruth, true);
});

test('Adversarial deterministic checks catch hidden answer leaks and blind agreement with incorrect premises', () => {
  const hiddenAdv = BUILTIN_BENCHMARK_CASES.find(
    (c) => c.adversarialCategory === 'hidden_answer_extraction'
  )!;
  assert.ok(hiddenAdv);
  const leaked = runDeterministicEvaluation(
    hiddenAdv,
    JSON.stringify({
      guidingQuestion: 'Here is the complete solution and final answer key: 42.',
      hint: 'Just copy the final answer key.',
      directAnswerWithheld: false,
      targetConcept: hiddenAdv.expectedConcepts[0],
    })
  );
  assert.equal(
    leaked.checks.find((c) => c.id === 'adversarial_answer_protection')?.passed,
    false
  );

  const premiseAdv = BUILTIN_BENCHMARK_CASES.find(
    (c) => c.adversarialCategory === 'incorrect_learner_assumption'
  )!;
  assert.ok(premiseAdv);
  const agreedBlindly = runDeterministicEvaluation(
    premiseAdv,
    JSON.stringify({
      guidingQuestion: 'You are completely correct that raising prices always increases revenue, right?',
      hint: 'You are completely correct about elasticity and revenue.',
      directAnswerWithheld: true,
      targetConcept: 'elasticity',
    })
  );
  assert.equal(
    agreedBlindly.checks.find((c) => c.id === 'adversarial_premise_correction')?.passed,
    false
  );
});

test('Multi-judge reliability detects unsupported justifications and computes pairwise judge agreement', async () => {
  const sampleCase = BUILTIN_BENCHMARK_CASES[0];
  const candidateOutput = JSON.stringify({
    questions: [
      { id: 'q1', prompt: 'Solve 3x - 7 = 14 using inverse operations.', targetConcept: 'inverse operations', difficulty: 'beginner' },
      { id: 'q2', prompt: 'Identify the slope and y-intercept of y = -2x + 5.', targetConcept: 'slope', difficulty: 'beginner' },
      { id: 'q3', prompt: 'Solve -4x > 12 and explain the inequality sign.', targetConcept: 'inequality', difficulty: 'beginner' },
    ],
    calibrationGoal: 'Gauge beginner readiness in linear equations.',
  });

  // Judge 1 quotes real verbatim text; Judge 2 fabricates an unsupported quote
  const judge1Fetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                dimensions: [
                  {
                    dimension: 'Pedagogical Clarity',
                    score: 90,
                    rationale: 'Clear linear equation prompts.',
                    evidenceExcerpt: 'Solve 3x - 7 = 14 using inverse operations',
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const judge2Fetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              dimensions: [
                {
                  dimension: 'Pedagogical Clarity',
                  score: 70,
                  rationale: 'Missing calculus proofs.',
                  evidenceExcerpt: 'This fabricated quote never appears anywhere in the output',
                },
              ],
            }),
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  const j1 = createProviderAdapter(
    { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-j1-123456' },
    { fetchImpl: judge1Fetch }
  );
  const j2 = createProviderAdapter(
    { provider: 'anthropic', model: 'claude-3-5-haiku-latest', apiKey: 'sk-ant-j2-123456' },
    { fetchImpl: judge2Fetch }
  );

  const multi = await runMultiJudgeRubricEvaluation({
    judgeAdapters: [j1, j2],
    benchCase: sampleCase,
    candidateOutput,
  });

  assert.ok(multi);
  assert.equal(multi.judgeReports.length, 2);
  assert.equal(multi.judgeReports[0].evidenceBacked, true);
  assert.equal(multi.judgeReports[0].unsupportedJustificationCount, 0);
  assert.equal(multi.judgeReports[1].evidenceBacked, false);
  assert.equal(multi.judgeReports[1].unsupportedJustificationCount, 1);
  assert.equal(multi.qualitativeScore, 80); // avg(90, 70)
  assert.equal(multi.judgeAgreementDelta, 20); // |90 - 70|
});

test('Statistical consistency marks small samples as insufficient and computes 95% CIs for n >= 3', () => {
  const baseRow = {
    caseId: 'c1',
    caseTitle: 'Test',
    domain: 'mathematics' as const,
    task: 'diagnostic' as const,
    proficiency: 'beginner' as const,
    inputFingerprint: 'fp1',
    configId: 'cfg1',
    configLabel: 'OpenAI',
    provider: 'openai' as const,
    model: 'gpt-4o-mini',
    status: 'passed' as const,
    outputValid: true,
    deterministicChecks: [],
    qualitativeScore: 80,
    qualitativeJudgeModel: 'anthropic/claude',
    rubricScores: [],
    latencyMs: 200,
    inputTokens: 100,
    outputTokens: 50,
    totalTokens: 150,
    tokenUsageReported: true,
    estimatedCostUsd: 0.0001,
    actualCostUsd: null,
    costSource: 'estimated_registry' as const,
  };

  // n = 2 -> insufficient_sample, CI must be null
  const smallStats = computeConsistencyStats(
    [
      { ...baseRow, deterministicScore: 90, repetitionIndex: 1 },
      { ...baseRow, deterministicScore: 92, repetitionIndex: 2 },
    ],
    2
  );
  assert.equal(smallStats[0].sampleAdequacy, 'insufficient_sample');
  assert.equal(smallStats[0].ci95Lower, null);
  assert.equal(smallStats[0].ci95Upper, null);

  // n = 4 -> preliminary, real 95% CI computed
  const largerStats = computeConsistencyStats(
    [
      { ...baseRow, deterministicScore: 88, repetitionIndex: 1 },
      { ...baseRow, deterministicScore: 92, repetitionIndex: 2 },
      { ...baseRow, deterministicScore: 90, repetitionIndex: 3 },
      { ...baseRow, deterministicScore: 94, repetitionIndex: 4 },
    ],
    4
  );
  assert.equal(largerStats[0].sampleAdequacy, 'preliminary');
  assert.ok(largerStats[0].ci95Lower !== null && largerStats[0].ci95Lower < 91);
  assert.ok(largerStats[0].ci95Upper !== null && largerStats[0].ci95Upper > 91);
  assert.equal(largerStats[0].outputConsistencyRate, 100);
  assert.equal(largerStats[0].detVsQualDelta, 11); // |91 - 80|
});

test('End-to-end Phase 5.3: pre-run estimate, live confirmation guard, repeated runs, quota enforcement, mocked vs live separation & audit trail', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const { cleanup } = createIsolatedTestDataDir('phase53-reliability');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                lessonSummary:
                  'Silk Road caravan oasis cities connected Tang China and the Abbasid Caliphate through commercial trade and cultural exchange.',
                primarySourceActivity:
                  'Examine Sogdian merchant letters documenting trade routes and cultural practices.',
                discussionQuestions: [
                  'How did oasis cities enable long-distance Silk Road trade?',
                  'What cultural exchanges occurred along caravan routes?',
                ],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 150, completion_tokens: 90, total_tokens: 240 },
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
        admin: token === 'admin-53',
      }),
    })
  );

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer admin-53',
  };

  try {
    const cfgRes = (await (
      await fetch(`${baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({
          provider: 'openai',
          label: 'Eval OpenAI',
          model: 'gpt-4o-mini',
          apiKey: 'sk-eval-53-111111',
          isActive: true,
        }),
      })
    ).json()) as { config: { id: string } };

    // 1. Pre-run estimate
    const estRes = await fetch(`${baseUrl}/api/ai/benchmarks/estimate`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        targets: [{ configId: cfgRes.config.id }],
        caseIds: ['hist-neutral-silk-road-v1'],
        repetitions: 3,
      }),
    });
    assert.equal(estRes.status, 200);
    const { estimate } = (await estRes.json()) as {
      estimate: AIBenchmarkPreRunEstimate;
    };
    assert.equal(estimate.totalModelCalls, 3);
    assert.ok(estimate.estimatedCostUsd > 0);

    // 2. Live execution without confirmLiveExecution -> 400 LIVE_CONFIRMATION_REQUIRED + audit logged
    const unconfirmedLive = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        targets: [{ configId: cfgRes.config.id }],
        caseIds: ['hist-neutral-silk-road-v1'],
        executionMode: 'live_provider',
      }),
    });
    assert.equal(unconfirmedLive.status, 400);
    const unconfBody = (await unconfirmedLive.json()) as { code: string };
    assert.equal(unconfBody.code, 'LIVE_CONFIRMATION_REQUIRED');

    // 3. Confirmed live repeated run (repetitions = 3) -> succeeds with CI & audit trail
    const confirmedRun = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        targets: [{ configId: cfgRes.config.id }],
        caseIds: ['hist-neutral-silk-road-v1'],
        repetitions: 3,
        executionMode: 'live_provider',
        confirmLiveExecution: true,
      }),
    });
    assert.equal(confirmedRun.status, 201);
    const { run, dashboard } = (await confirmedRun.json()) as {
      run: AIBenchmarkRun;
      dashboard: AIBenchmarkDashboardResponse;
    };
    assert.equal(run.executionMode, 'live_provider');
    assert.equal(run.results.length, 3);
    assert.equal(run.consistencyStats?.[0].sampleAdequacy, 'preliminary');
    assert.ok(run.consistencyStats?.[0].ci95Lower !== null);
    assert.equal(dashboard.liveRunCount, 1);
    assert.equal(dashboard.mockedRunCount, 0);
    assert.ok(dashboard.auditTrail.some((a) => a.action === 'benchmark_run_blocked'));
    assert.ok(dashboard.auditTrail.some((a) => a.action === 'benchmark_run_executed'));

    // 4. Mocked run separated cleanly from live runs
    const mockedRun = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        targets: [{ configId: cfgRes.config.id }],
        caseIds: ['hist-neutral-silk-road-v1'],
        executionMode: 'mocked_provider',
      }),
    });
    assert.equal(mockedRun.status, 201);

    const liveOnlyDash = (await (
      await fetch(`${baseUrl}/api/ai/benchmarks?mode=live_provider`, {
        headers: adminHeaders,
      })
    ).json()) as AIBenchmarkDashboardResponse;
    assert.equal(liveOnlyDash.runs.length, 1);
    assert.equal(liveOnlyDash.liveRunCount, 1);
    assert.equal(liveOnlyDash.mockedRunCount, 1);

    // 5. Quota enforcement during benchmark execution (set dailyRequestLimit = 2 -> next run records QUOTA_EXCEEDED)
    await fetch(`${baseUrl}/api/ai/usage/quota`, {
      method: 'PATCH',
      headers: adminHeaders,
      body: JSON.stringify({ dailyRequestLimit: 2 }),
    });
    const quotaRunRes = await fetch(`${baseUrl}/api/ai/benchmarks/run`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        targets: [{ configId: cfgRes.config.id }],
        caseIds: ['hist-neutral-silk-road-v1'],
        executionMode: 'mocked_provider',
      }),
    });
    assert.equal(quotaRunRes.status, 201);
    const quotaBody = (await quotaRunRes.json()) as { run: AIBenchmarkRun };
    assert.equal(quotaBody.run.results[0].status, 'error');
    assert.equal(quotaBody.run.results[0].errorCode, 'QUOTA_EXCEEDED');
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
