import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import type { Server } from 'node:http';
import type {
  AIBenchmarkCase,
  AIBenchmarkCaseReviewRecord,
  AIBenchmarkDatasetAuditReport,
  AIBenchmarkPilotResponse,
  AIHumanVsAiReliabilityReport,
} from '../../../../shared/types';
import { BUILTIN_BENCHMARK_CASES } from '../datasets';
import { auditBenchmarkDataset } from '../datasetAudit';
import { createApiRouter } from '../../../routes/api';
import { createIsolatedTestDataDir } from '../../../routes/testDataDir';
import { resetInMemoryUsageGuardrailsForTests } from '../../../ai/usageGuardrails';

test('Dataset audit honestly distinguishes 30 expert-curated human-verified cases from 170 template scaffolds and produces full 6x10 coverage matrix', () => {
  const report = auditBenchmarkDataset(BUILTIN_BENCHMARK_CASES);

  assert.equal(report.totalCases, 200);
  assert.equal(report.expertCuratedCount, 30);
  assert.equal(report.templateScaffoldCount, 170);
  assert.equal(report.humanVerifiedReferenceCount, 30);
  assert.equal(report.unverifiedReferenceCount, 170);
  assert.equal(report.coverageMatrix.length, 60); // 6 domains x 10 tasks
  assert.ok(report.adversarialCount >= 20);

  // Every template scaffold is flagged honestly in audit findings
  const templateFindings = report.findings.filter(
    (f) => f.category === 'template_generated'
  );
  assert.equal(templateFindings.length, 170);

  // Expert curated collection covers all 6 domains, all 10 tasks, and all 3 proficiencies
  const curated = BUILTIN_BENCHMARK_CASES.filter(
    (c) => c.curationTier === 'expert_curated'
  );
  assert.equal(new Set(curated.map((c) => c.domain)).size, 6);
  assert.equal(new Set(curated.map((c) => c.task)).size, 10);
  assert.equal(new Set(curated.map((c) => c.proficiency)).size, 3);
});

test('End-to-end Phase 5.4: expert-review authorization, reference approval history, controlled pilot (no fabricated providers), and human-vs-AI reliability', async () => {
  resetInMemoryUsageGuardrailsForTests();
  const { cleanup } = createIsolatedTestDataDir('phase54-pilot');
  const prevLocalFallback = process.env.USE_LOCAL_UID_FALLBACK;
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  delete process.env.GEMINI_API_KEY; // Ensure Gemini is genuinely unconfigured for pilot honesty check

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

    if (isJudge) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  dimensions: [
                    {
                      dimension: 'Pedagogical Clarity',
                      score: 85,
                      rationale: 'Clear historical context.',
                      evidenceExcerpt: 'Silk Road',
                    },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 160, completion_tokens: 50, total_tokens: 210 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    const silkRoadReply = JSON.stringify({
      lessonSummary:
        'Silk Road oasis cities linked Tang China and the Abbasid Caliphate through trade and cultural exchange.',
      primarySourceActivity:
        'Read Sogdian caravan letters illustrating commercial trade and religious diversity.',
      discussionQuestions: [
        'How did oasis cities facilitate Silk Road trade?',
        'What cultural practices spread across Eurasia?',
      ],
    });

    if (urlStr.includes('anthropic.com')) {
      return new Response(
        JSON.stringify({
          content: [{ type: 'text', text: silkRoadReply }],
          usage: { input_tokens: 130, output_tokens: 80 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return new Response(
      JSON.stringify({
        choices: [{ message: { content: silkRoadReply } }],
        usage: { prompt_tokens: 140, completion_tokens: 85, total_tokens: 225 },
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
        admin: token === 'expert-admin',
      }),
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
    // 1. Authorization: regular learner denied on audit, review, and pilot
    assert.equal(
      (await fetch(`${baseUrl}/api/ai/benchmarks/audit`, { headers: headersFor('learner-1') })).status,
      403
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/api/ai/benchmarks/pilot`, {
          method: 'POST',
          headers: headersFor('learner-1'),
          body: JSON.stringify({}),
        })
      ).status,
      403
    );

    // 2. Expert review approves a template scaffold case -> upgrades to human_verified & preserves history
    const scaffoldCase = BUILTIN_BENCHMARK_CASES.find(
      (c) => c.curationTier === 'template_scaffold'
    )!;
    assert.equal(scaffoldCase.referenceAnswer.verificationStatus, 'ai_draft_unverified');

    const reviewRes = await fetch(
      `${baseUrl}/api/ai/benchmarks/cases/${encodeURIComponent(scaffoldCase.id)}/review`,
      {
        method: 'POST',
        headers: headersFor('expert-admin'),
        body: JSON.stringify({
          decision: 'approved',
          approveReferenceAnswer: true,
          rationale: 'Verified key concepts and added alternative phrasings.',
          updatedAlternatives: ['verified alternative phrasing'],
        }),
      }
    );
    assert.equal(reviewRes.status, 201);
    const revBody = (await reviewRes.json()) as {
      review: AIBenchmarkCaseReviewRecord;
      updatedCase: AIBenchmarkCase;
      audit: AIBenchmarkDatasetAuditReport;
    };
    assert.equal(revBody.review.previousVerificationStatus, 'ai_draft_unverified');
    assert.equal(revBody.review.newVerificationStatus, 'human_verified');
    assert.equal(revBody.updatedCase.referenceAnswer.verificationStatus, 'human_verified');
    assert.equal(revBody.updatedCase.referenceAnswer.reviewedBy, 'expert-admin@skillforge.test');
    assert.equal(revBody.audit.humanVerifiedReferenceCount, 31);

    // 3. Configure ONLY OpenAI & Anthropic (leaving Gemini & OpenRouter unconfigured)
    const openaiCfg = (await (
      await fetch(`${baseUrl}/api/ai/providers`, {
        method: 'POST',
        headers: headersFor('expert-admin'),
        body: JSON.stringify({
          provider: 'openai',
          label: 'Pilot OpenAI',
          model: 'gpt-4o-mini',
          apiKey: 'sk-pilot-openai-111111',
          isActive: true,
        }),
      })
    ).json()) as { config: { id: string } };

    await fetch(`${baseUrl}/api/ai/providers`, {
      method: 'POST',
      headers: headersFor('expert-admin'),
      body: JSON.stringify({
        provider: 'anthropic',
        label: 'Pilot Anthropic',
        model: 'claude-3-5-sonnet-latest',
        apiKey: 'sk-ant-pilot-222222',
        isActive: false,
      }),
    });

    // 4. Execute controlled pilot -> evaluates OpenAI & Anthropic, marks Gemini & OpenRouter not_configured
    const pilotRes = await fetch(`${baseUrl}/api/ai/benchmarks/pilot`, {
      method: 'POST',
      headers: headersFor('expert-admin'),
      body: JSON.stringify({
        caseIds: ['hist-neutral-silk-road-v1'],
        curatedOnly: true,
        executionMode: 'mocked_provider',
        judgeTarget: { configId: openaiCfg.config.id },
      }),
    });
    assert.equal(pilotRes.status, 201);
    const pilot = (await pilotRes.json()) as AIBenchmarkPilotResponse;
    assert.ok(pilot.run);
    assert.equal(pilot.run.results.length, 2);

    const statusByProvider = new Map(
      pilot.providerStatuses.map((s) => [s.provider, s.status])
    );
    assert.equal(statusByProvider.get('openai'), 'evaluated');
    assert.equal(statusByProvider.get('anthropic'), 'evaluated');
    assert.equal(statusByProvider.get('gemini'), 'not_configured');
    assert.equal(statusByProvider.get('openrouter'), 'not_configured');

    // 5. Submit human expert scores and verify Human vs AI Judge reliability metrics
    // OpenAI AI judge scored 85; human scores OpenAI = 60 (delta 25 -> flagged disagreement)
    const hs1Res = await fetch(
      `${baseUrl}/api/ai/benchmarks/runs/${encodeURIComponent(pilot.run.id)}/human-score`,
      {
        method: 'POST',
        headers: headersFor('expert-admin'),
        body: JSON.stringify({
          caseId: 'hist-neutral-silk-road-v1',
          provider: 'openai',
          model: 'gpt-4o-mini',
          overallScore: 60,
          rationale: 'Primary source activity was too generic compared to expert standard.',
          disagreementFlag: true,
        }),
      }
    );
    assert.equal(hs1Res.status, 201);

    // Anthropic AI judge scored 85; human scores Anthropic = 88 (within 10 pts -> agreement)
    const hs2Res = await fetch(
      `${baseUrl}/api/ai/benchmarks/runs/${encodeURIComponent(pilot.run.id)}/human-score`,
      {
        method: 'POST',
        headers: headersFor('expert-admin'),
        body: JSON.stringify({
          caseId: 'hist-neutral-silk-road-v1',
          provider: 'anthropic',
          model: 'claude-3-5-sonnet-latest',
          overallScore: 88,
          rationale: 'Strong authentic historical framing and primary source activity.',
        }),
      }
    );
    assert.equal(hs2Res.status, 201);
    const { reliability } = (await hs2Res.json()) as {
      reliability: AIHumanVsAiReliabilityReport;
    };

    assert.equal(reliability.matchedEvaluations, 2);
    assert.equal(reliability.meanAbsoluteError, 14); // (|60-85| + |88-85|) / 2 = (25 + 3)/2 = 14
    assert.equal(reliability.within10PointsAgreementRate, 50); // 1 of 2 within 10 pts
    assert.equal(reliability.disagreements.length, 1);
    assert.equal(reliability.disagreements[0].provider, 'openai');
    assert.equal(reliability.autoPromotionEnabled, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevLocalFallback === undefined) {
      delete process.env.USE_LOCAL_UID_FALLBACK;
    } else {
      process.env.USE_LOCAL_UID_FALLBACK = prevLocalFallback;
    }
    if (prevGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
    cleanup();
  }
});
