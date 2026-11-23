import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {
  AdaptiveAssessmentSessionPublic,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  WorkspaceSnapshot,
} from '../../shared/types';
import type { PracticeGeminiClientLike } from '../ai/services/adaptivePracticeService';
import { createApiRouter } from './api';

const SECRET_ANSWER_MARKER = 'SECRET_ASSESSMENT_ANSWER_KEY_44102';
const SECRET_SANDBOX_MARKER = 'SECRET_SANDBOX_ASSERTION_44981';
const SECRET_HINT_MARKER = 'SECRET_UNREVEALED_HINT_44771';

function createStatefulMockAssessmentAi() {
  let generationCalls = 0;

  const client: PracticeGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        const contents = String(args.contents ?? '');

        if (contents.includes('REQUIRED SLOTS')) {
          generationCalls += 1;
          const slotLines = contents
            .split('\n')
            .filter((line) => line.trim().startsWith('{"slotIndex":'));
          const slots = slotLines.map((line) => JSON.parse(line));

          const scenarioBank = [
            {
              title: 'Checkout Worker Captive Dependency Fault',
              prompt:
                'A high-volume e-commerce checkout worker resolves a Scoped DbContext inside a Singleton payment dispatcher, causing intermittent transaction cross-contamination under load.',
              scenario: 'Retail checkout service under 500 concurrent requests.',
            },
            {
              title: 'Multi-Tenant Telemetry Sink Lifetime Boundary',
              prompt:
                'An aviation telemetry ingestion daemon runs for days while logging per-flight diagnostics using request-scoped formatting services and transient buffers.',
              scenario: 'Real-time aviation telemetry ingestion pipeline.',
            },
            {
              title: 'Healthcare Billing Export Scope Isolation',
              prompt:
                'A hospital claims reconciliation service spawns parallel background exports that need isolated unit-of-work database contexts without leaking tenant credentials.',
              scenario: 'Hospital claims export microservice.',
            },
            {
              title: 'Logistics Routing Cache Invalidation Design',
              prompt:
                'A freight routing engine shares an in-memory pricing graph across requests while reading per-shipment tariff overrides from a scoped repository.',
              scenario: 'Global freight routing optimizer.',
            },
            {
              title: 'Energy Grid Alerting Pipeline Diagnostics',
              prompt:
                'An electrical substation alerting service fails intermittently after six hours due to exhausted connection pools from misconfigured service lifetimes.',
              scenario: 'Grid substation real-time monitoring service.',
            },
          ];

          const items = slots.map((slot: any, idx: number) => {
            const picked =
              scenarioBank[(idx + generationCalls - 1) % scenarioBank.length];
            const format: string = slot.format;
            const base: Record<string, unknown> = {
              slotIndex: slot.slotIndex,
              title: `${picked.title} [Slot ${slot.slotIndex + 1}]`,
              prompt: `${picked.prompt} Address competency "${slot.competencyTitle}" focusing on "${slot.objectiveText}".`,
              scenarioContext: picked.scenario,
              instructions: [
                'Identify the core lifetime or architectural rule governing the scenario.',
                'Specify a concrete, maintainable resolution.',
              ],
              referenceMaterial:
                'Reference note: Scoped services live per scope boundary; Singletons persist for application lifetime.',
              estimatedMinutes: 6,
              noveltyNote: slot.requiresTransferNovelty
                ? `Unfamiliar domain transfer context (${picked.scenario}).`
                : undefined,
              expectedAnswer: `${SECRET_ANSWER_MARKER}: Isolate per-operation scoped dependencies using a scope factory.`,
              rubricCriteria: [
                {
                  id: `c1-${slot.slotIndex}`,
                  description: 'Accurately identifies lifetime boundary risk',
                  weight: 50,
                  requiredForFullCredit: true,
                },
                {
                  id: `c2-${slot.slotIndex}`,
                  description: 'Proposes valid per-operation scope isolation strategy',
                  weight: 50,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance: 'Award 50% if only one core criterion is satisfied.',
              hints: [
                {
                  level: 1,
                  prompt: 'Compare outer service lifetime with inner dependency lifetime.',
                  guidance: `${SECRET_HINT_MARKER}: Check whether the consumer outlives the dependency.`,
                },
                {
                  level: 2,
                  prompt: 'How can a long-lived worker safely obtain short-lived services?',
                  guidance: 'Create an explicit scope per operation via a scope factory.',
                },
              ],
              referenceSolution: `${SECRET_ANSWER_MARKER}: Inject IServiceScopeFactory and dispose each operation scope cleanly.`,
              explanation: `${SECRET_ANSWER_MARKER}: Capturing a Scoped service inside a Singleton creates a captive dependency.`,
            };

            if (format === 'multiple_choice') {
              base.options = [
                { id: 'A', label: 'Promote DbContext to Singleton globally' },
                {
                  id: 'B',
                  label: 'Create an explicit per-operation scope via IServiceScopeFactory',
                },
                { id: 'C', label: 'Cache DbContext in a static field' },
                { id: 'D', label: 'Disable scope validation in production' },
              ];
              base.correctOptionIds = ['B'];
            } else if (format === 'multiple_select') {
              base.options = [
                { id: 'A', label: 'Resolve Scoped services inside an explicit operation scope' },
                { id: 'B', label: 'Dispose each operation scope after work completes' },
                { id: 'C', label: 'Inject Scoped DbContext directly into Singleton constructor' },
                { id: 'D', label: 'Share one DbContext across parallel threads' },
              ];
              base.correctOptionIds = ['A', 'B'];
            } else if (format === 'numerical') {
              base.expectedNumericValue = 25;
              base.numericTolerance = 0.5;
              base.numericUnit = 'ms';
            } else if (format === 'code_writing' || format === 'debugging') {
              base.codeLanguage = 'javascript';
              base.starterCode =
                'function computeScopeWeight(n) {\n  return n;\n}\nmodule.exports = { computeScopeWeight };';
              base.sandboxTestCode = `/* ${SECRET_SANDBOX_MARKER} */\nconst assert = require('assert');\nconst { computeScopeWeight } = require('./solution.js');\nconst tests = [{ name: 'doubles weight', fn: () => assert.strictEqual(computeScopeWeight(3), 6) }];`;
            }

            return base;
          });

          return { text: JSON.stringify({ items }) };
        }

        // Written / rubric evaluation from Phase 4.3 evaluator reused by Phase 4.4
        const submissionMatch = contents.match(
          /LEARNER SUBMISSION\n([\s\S]*?)\n\nGRADING RULES/
        );
        const submissionText = (submissionMatch?.[1] ?? '').trim().toLowerCase();

        if (submissionText.includes('ambiguous_trigger')) {
          return {
            text: JSON.stringify({
              outcome: 'ambiguous',
              scorePercent: 0,
              feedbackSummary:
                'Response is too brief to verify reasoning reliably; flagged for human review.',
              criterionResults: [
                {
                  criterionId: 'c1-0',
                  description: 'Accurately identifies lifetime boundary risk',
                  met: 'missed',
                  scorePercent: 0,
                  feedback: 'Insufficient detail.',
                },
              ],
              reasoningGaps: ['Clarify the concrete scope boundary mechanism.'],
              detectedMisconceptions: [],
              suggestedNextSteps: ['Explain how long-lived workers create short-lived scopes.'],
              uncertaintyNote: 'Ambiguous submission — requires review.',
            }),
          };
        }

        if (submissionText.includes('wrong')) {
          return {
            text: JSON.stringify({
              outcome: 'incorrect',
              scorePercent: 25,
              feedbackSummary:
                'Incorrect: Singleton constructors are invoked once, not re-resolved per request.',
              criterionResults: [
                {
                  criterionId: 'c1-0',
                  description: 'Accurately identifies lifetime boundary risk',
                  met: 'missed',
                  scorePercent: 25,
                  feedback: 'Misunderstands Singleton constructor injection.',
                },
              ],
              reasoningGaps: ['Missed captive dependency lifetime capture.'],
              detectedMisconceptions: [
                {
                  label: 'Singleton re-resolves scoped constructor parameters',
                  description:
                    'Assumes DI refreshes constructor dependencies on each incoming call.',
                  severity: 'high',
                },
              ],
              suggestedNextSteps: ['Review DI scope creation inside Singletons.'],
            }),
          };
        }

        return {
          text: JSON.stringify({
            outcome: 'correct',
            scorePercent: 90,
            feedbackSummary:
              'Clear, accurate diagnosis of captive dependency capture with explicit per-operation scope isolation.',
            criterionResults: [
              {
                criterionId: 'c1-0',
                description: 'Accurately identifies lifetime boundary risk',
                met: 'full',
                scorePercent: 92,
                feedback: 'Correctly explained why Singleton traps Scoped dependencies.',
              },
              {
                criterionId: 'c2-0',
                description: 'Proposes valid per-operation scope isolation strategy',
                met: 'full',
                scorePercent: 88,
                feedback: 'Proposed IServiceScopeFactory with deterministic disposal.',
              },
            ],
            reasoningGaps: [],
            detectedMisconceptions: [],
            suggestedNextSteps: ['Attempt a transfer verification assessment.'],
          }),
        };
      },
    },
  };

  return { client, getGenerationCalls: () => generationCalls };
}

async function startAssessmentTestServer(aiClient: PracticeGeminiClientLike) {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const aliceUid = `assess-alice-${runTag}`;
  const bobUid = `assess-bob-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      adaptiveAssessmentAiClient: aiClient,
      adaptiveAssessmentSandboxRunner: async ({ submissionId, language, learnerCode }) => {
        const passes = learnerCode.includes('return n * 2');
        return {
          id: `exec-${submissionId}`,
          submissionId,
          language,
          status: passes ? 'passed' : 'failed',
          passed: passes,
          totalTests: 1,
          passedTests: passes ? 1 : 0,
          durationMs: 14,
          timedOut: false,
          stdout: passes ? 'PASS: doubles weight' : 'FAIL: doubles weight',
          stderr: passes ? '' : 'AssertionError: expected 6',
          testResults: [
            {
              name: 'doubles weight',
              passed: passes,
              message: passes ? undefined : 'Expected 6',
              durationMs: 4,
            },
          ],
          sandboxIsolation: {
            mode: 'dev_subprocess',
            productionMultiTenantSafe: false,
            separateProcess: true,
            strippedEnv: true,
            ephemeralWorkspaceCleaned: true,
            networkGuardApplied: false,
            timeoutMs: 5000,
            maxOutputBytes: 65536,
          },
          executedAt: new Date().toISOString(),
        };
      },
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
    userDataFile: (uid: string) =>
      path.resolve(process.cwd(), '.skillforge-data', 'users', `${uid}.json`),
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

function buildCorrectSubmissionForItem(
  item: AdaptiveAssessmentSessionPublic['items'][number]
) {
  if (item.format === 'multiple_choice') {
    return { selectedOptionIds: ['B'] };
  }
  if (item.format === 'multiple_select') {
    return { selectedOptionIds: ['A', 'B'] };
  }
  if (item.format === 'numerical') {
    return { numericResponse: '25' };
  }
  if (item.format === 'code_writing' || item.format === 'debugging') {
    return {
      codeResponse:
        'function computeScopeWeight(n) {\n  return n * 2;\n}\nmodule.exports = { computeScopeWeight };',
    };
  }
  return {
    textResponse:
      'Injecting a Scoped DbContext directly into a Singleton causes a captive dependency; inject IServiceScopeFactory and create a disposed per-operation scope.',
  };
}

function assertZeroSecretsInPayload(payload: unknown, label: string) {
  const serialized = JSON.stringify(payload);
  assert.equal(
    serialized.includes(SECRET_ANSWER_MARKER),
    false,
    `${label} leaked SECRET_ANSWER_MARKER`
  );
  assert.equal(
    serialized.includes(SECRET_SANDBOX_MARKER),
    false,
    `${label} leaked SECRET_SANDBOX_MARKER`
  );
  assert.equal(
    serialized.includes(SECRET_HINT_MARKER),
    false,
    `${label} leaked SECRET_HINT_MARKER`
  );
  for (const forbiddenKey of [
    '"correctOptionIds"',
    '"expectedNumericValue"',
    '"numericTolerance"',
    '"expectedAnswer"',
    '"rubricCriteria"',
    '"partialCreditGuidance"',
    '"referenceSolution"',
    '"sandboxTestCode"',
  ]) {
    assert.equal(
      serialized.includes(forbiddenKey),
      false,
      `${label} leaked forbidden key ${forbiddenKey}`
    );
  }
}

test('Adaptive Assessment API enforces auth, zero secret leakage, save/resume, hint rules, optimistic locking, idempotent submission, and Phase 4.0 evidence projection', async () => {
  const mockAi = createStatefulMockAssessmentAi();
  const srv = await startAssessmentTestServer(mockAi.client);
  const aliceHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer token-alice',
  };
  const bobHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer token-bob',
  };

  try {
    // 1. Fetch Alice's seeded workspace
    const wsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    assert.equal(wsRes.status, 200);
    const ws = (await wsRes.json()) as WorkspaceSnapshot;
    const lp = ws.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const compId = mod.competencyIds[0];
    const initialEvidenceCount = ws.competencyEvidence?.length ?? 0;

    // 2. Reject cross-tenant userId spoofing
    const spoofRes = await fetch(`${srv.baseUrl}/adaptive-assessments/blueprints`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({
        userId: 'someone-else-uid',
        assessmentType: 'module',
        learningPathId: lp.id,
        moduleId: mod.id,
      }),
    });
    assert.equal(spoofRes.status, 403);
    const spoofErr = (await spoofRes.json()) as { error?: string; code?: string };
    assert.ok(
      spoofErr.code === 'CROSS_TENANT_FORBIDDEN' ||
        /forbidden|mismatch|cross-tenant|user/i.test(spoofErr.error ?? ''),
      `Expected cross-tenant rejection message, got ${JSON.stringify(spoofErr)}`
    );

    // 3. Reject unknown learning path
    const invalidPathRes = await fetch(`${srv.baseUrl}/adaptive-assessments/blueprints`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({
        assessmentType: 'module',
        learningPathId: 'lp-does-not-exist',
        moduleId: mod.id,
      }),
    });
    assert.equal(invalidPathRes.status, 404);

    // 4. Create blueprint (module, 3 items, hints disabled by default on module)
    const bpRes = await fetch(`${srv.baseUrl}/adaptive-assessments/blueprints`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({
        assessmentType: 'module',
        learningPathId: lp.id,
        moduleId: mod.id,
        targetItemCount: 3,
      }),
    });
    assert.equal(bpRes.status, 201);
    const bpBody = (await bpRes.json()) as { blueprint: AssessmentBlueprint };
    assert.equal(bpBody.blueprint.assessmentType, 'module');
    assert.equal(bpBody.blueprint.totalItems, 3);
    assert.equal(bpBody.blueprint.conditions.hintsPermitted, false);

    // List blueprints
    const listBpRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/blueprints?learningPathId=${encodeURIComponent(lp.id)}`,
      { headers: { Authorization: 'Bearer token-alice' } }
    );
    assert.equal(listBpRes.status, 200);
    const listBp = (await listBpRes.json()) as { blueprints: AssessmentBlueprint[] };
    assert.equal(listBp.blueprints.length, 1);

    // 5. Start assessment session from blueprint
    const startRes = await fetch(`${srv.baseUrl}/adaptive-assessments/sessions`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ blueprintId: bpBody.blueprint.id }),
    });
    assert.equal(startRes.status, 201);
    const startBody = (await startRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
    };
    const session = startBody.session;
    assert.equal(session.status, 'in_progress');
    assert.equal(session.items.length, 3);
    assert.equal(session.version, 1);

    // CRITICAL: Zero secret leakage in start response AND WorkspaceSnapshot
    assertZeroSecretsInPayload(startBody, 'POST /sessions');
    const wsDuringRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const wsDuring = (await wsDuringRes.json()) as WorkspaceSnapshot;
    assertZeroSecretsInPayload(wsDuring.adaptiveAssessmentSessions, 'GET /workspace');

    // Bob cannot access Alice's session
    const bobGetRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}`,
      { headers: bobHeaders }
    );
    assert.equal(bobGetRes.status, 404);

    // Results before completion -> 409
    const earlyResultsRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/results`,
      { headers: { Authorization: 'Bearer token-alice' } }
    );
    assert.equal(earlyResultsRes.status, 409);

    // 6. Hint request blocked when blueprint disallows hints
    const deniedHintRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/responses`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          itemId: session.items[0].id,
          submission: {},
          requestHint: true,
          expectedVersion: session.version,
        }),
      }
    );
    assert.equal(deniedHintRes.status, 403);
    const deniedHintBody = (await deniedHintRes.json()) as { code: string };
    assert.equal(deniedHintBody.code, 'HINTS_NOT_PERMITTED');

    // 7. Save progress for Item 0 + verify persistence across GET /sessions/:id and GET /next-item
    const save0Res = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/responses`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          itemId: session.items[0].id,
          submission: buildCorrectSubmissionForItem(session.items[0]),
          expectedVersion: session.version,
          clientRequestId: 'save-item-0-req',
        }),
      }
    );
    assert.equal(save0Res.status, 200);
    const save0Body = (await save0Res.json()) as {
      session: AdaptiveAssessmentSessionPublic;
    };
    assert.equal(save0Body.session.version, 2);
    assertZeroSecretsInPayload(save0Body, 'POST /responses');

    // Stale expectedVersion -> 409 optimistic locking
    const staleRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/responses`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          itemId: session.items[1].id,
          submission: buildCorrectSubmissionForItem(session.items[1]),
          expectedVersion: 1,
        }),
      }
    );
    assert.equal(staleRes.status, 409);

    // Next item should point to item 1 (index 1)
    const nextRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/next-item`,
      { headers: { Authorization: 'Bearer token-alice' } }
    );
    assert.equal(nextRes.status, 200);
    const nextBody = (await nextRes.json()) as {
      index: number;
      item: AdaptiveAssessmentSessionPublic['items'][number] | null;
      allAnswered: boolean;
      totalItems: number;
    };
    assert.equal(nextBody.allAnswered, false);
    assert.equal(nextBody.index, 1);
    assert.equal(nextBody.item?.id, session.items[1].id);
    assertZeroSecretsInPayload(nextBody, 'GET /next-item');

    // 8. Pause (abandon) and Resume lifecycle
    const pauseRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/lifecycle`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          action: 'abandon',
          expectedVersion: save0Body.session.version,
        }),
      }
    );
    assert.equal(pauseRes.status, 200);
    const pausedBody = (await pauseRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
    };
    assert.equal(pausedBody.session.status, 'abandoned');

    const resumeRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/lifecycle`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          action: 'resume',
          expectedVersion: pausedBody.session.version,
        }),
      }
    );
    assert.equal(resumeRes.status, 200);
    const resumedBody = (await resumeRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
    };
    assert.equal(resumedBody.session.status, 'in_progress');
    assert.ok(resumedBody.session.responses[session.items[0].id]);

    // 9. Submit assessment with final responses + idempotent replay check
    const submitRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          expectedVersion: resumedBody.session.version,
          clientRequestId: 'submit-final-req-1',
          responses: {
            [session.items[1].id]: buildCorrectSubmissionForItem(session.items[1]),
            [session.items[2].id]: buildCorrectSubmissionForItem(session.items[2]),
          },
        }),
      }
    );
    assert.equal(submitRes.status, 200);
    const submitBody = (await submitRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
      report: AssessmentEvaluationReport;
      idempotentReplay?: boolean;
    };
    assert.equal(submitBody.session.status, 'completed');
    assert.equal(submitBody.report.completionConditions.answeredItemCount, 3);
    assert.ok(submitBody.report.overallScorePercent >= 80);
    assert.ok(submitBody.report.competencyResults.length >= 1);
    assert.ok(submitBody.report.remediationRecommendations.length >= 1);

    // Phase 4.0 evidence projection actually recorded evidence & updated knowledge nodes
    const wsAfterRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const wsAfter = (await wsAfterRes.json()) as WorkspaceSnapshot;
    const afterEvidenceCount = wsAfter.competencyEvidence?.length ?? 0;
    assert.ok(
      afterEvidenceCount > initialEvidenceCount,
      'Expected adaptive assessment submission to record Phase 4.0 CompetencyEvidence'
    );
    const updatedNode = wsAfter.knowledgeNodes?.find(
      (n) => n.competencyId === compId
    );
    assert.ok(updatedNode, 'Expected knowledgeNode to exist for assessed competency');

    // Duplicate submit with same clientRequestId -> idempotent replay, ZERO duplicate evidence!
    const replayRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          clientRequestId: 'submit-final-req-1',
        }),
      }
    );
    assert.equal(replayRes.status, 200);
    const replayBody = (await replayRes.json()) as { idempotentReplay?: boolean };
    assert.equal(replayBody.idempotentReplay, true);

    const wsReplayRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const wsReplay = (await wsReplayRes.json()) as WorkspaceSnapshot;
    assert.equal(
      wsReplay.competencyEvidence?.length ?? 0,
      afterEvidenceCount,
      'Idempotent submit replay must not create duplicate evidence records'
    );

    // Post-finalization edit MUST be rejected (409)
    const postEditRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/responses`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          itemId: session.items[0].id,
          submission: { textResponse: 'Trying to tamper after grading' },
        }),
      }
    );
    assert.equal(postEditRes.status, 409);

    // GET /results returns completed report
    const resultsRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/results`,
      { headers: { Authorization: 'Bearer token-alice' } }
    );
    assert.equal(resultsRes.status, 200);
    const resultsBody = (await resultsRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
      report: AssessmentEvaluationReport;
      itemEvaluations: AssessmentItemEvaluation[];
    };
    assert.equal(resultsBody.report.overallScorePercent, submitBody.report.overallScorePercent);
    assert.equal(resultsBody.itemEvaluations.length, 3);
  } finally {
    await srv.close();
  }
});

test('Adaptive Assessment API supports permitted hints on diagnostic assessments and enforces server-side expiration', async () => {
  const mockAi = createStatefulMockAssessmentAi();
  const srv = await startAssessmentTestServer(mockAi.client);
  const aliceHeaders = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer token-alice',
  };

  try {
    const wsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const ws = (await wsRes.json()) as WorkspaceSnapshot;
    const lp = ws.learningPaths[0];
    const mod = lp.milestones[0].modules[0];

    // Diagnostic permits hints (maxHintsPerItem: 1)
    const diagBpRes = await fetch(`${srv.baseUrl}/adaptive-assessments/blueprints`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({
        assessmentType: 'diagnostic',
        learningPathId: lp.id,
        moduleId: mod.id,
        targetItemCount: 2,
      }),
    });
    assert.equal(diagBpRes.status, 201);
    const { blueprint: diagBp } = (await diagBpRes.json()) as {
      blueprint: AssessmentBlueprint;
    };
    assert.equal(diagBp.conditions.hintsPermitted, true);

    const startRes = await fetch(`${srv.baseUrl}/adaptive-assessments/sessions`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({ blueprintId: diagBp.id }),
    });
    assert.equal(startRes.status, 201);
    const { session } = (await startRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
    };
    assertZeroSecretsInPayload(session, 'Diagnostic start');

    // Request permitted hint 1 -> succeeds and reveals hint 1 only
    const hintRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/responses`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          itemId: session.items[0].id,
          submission: {},
          requestHint: true,
          expectedVersion: session.version,
        }),
      }
    );
    assert.equal(hintRes.status, 200);
    const hintBody = (await hintRes.json()) as {
      session: AdaptiveAssessmentSessionPublic;
    };
    assert.equal(hintBody.session.items[0].revealedHints.length, 1);
    assert.equal(
      hintBody.session.responses[session.items[0].id]?.hintsUsedCount,
      1
    );

    // Force server-side expiration by editing persisted expiresAt into the past
    const userFile = srv.userDataFile(srv.aliceUid);
    const persisted = JSON.parse(fs.readFileSync(userFile, 'utf-8'));
    persisted.adaptiveAssessmentSessions[0].expiresAt = '2020-01-01T00:00:00.000Z';
    fs.writeFileSync(userFile, JSON.stringify(persisted, null, 2));

    // GET /status must transition to expired server-side
    const statusRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/status`,
      { headers: { Authorization: 'Bearer token-alice' } }
    );
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as {
      status: string;
      remainingSeconds: number | null;
    };
    assert.equal(statusBody.status, 'expired');
    assert.equal(statusBody.remainingSeconds, 0);

    // Attempting to submit an expired session MUST return 409 ASSESSMENT_EXPIRED
    const expiredSubmitRes = await fetch(
      `${srv.baseUrl}/adaptive-assessments/sessions/${session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({}),
      }
    );
    assert.equal(expiredSubmitRes.status, 409);
    const expiredErr = (await expiredSubmitRes.json()) as { code: string };
    assert.equal(expiredErr.code, 'ASSESSMENT_EXPIRED');
  } finally {
    await srv.close();
  }
});
