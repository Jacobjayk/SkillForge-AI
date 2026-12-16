import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {
  PracticeSessionActionResponse,
  PracticeSessionPublic,
  WorkspaceSnapshot,
} from '../../shared/types';
import type { PracticeGeminiClientLike } from '../ai/services/adaptivePracticeService';
import { evaluatePrerequisiteHealth } from '../adaptive/knowledgeModel';
import { DEFAULT_SUBJECT_ADAPTERS } from '../adaptive/subjectAdapters';
import { createApiRouter } from './api';
import { createIsolatedTestDataDir } from './testDataDir';

const SECRET_ANSWER_MARKER = 'SECRET_SERVER_ONLY_ANSWER_KEY_99182';
const SECRET_TEST_HARNESS_MARKER = 'SECRET_SANDBOX_ASSERTION_77231';

function createStatefulMockPracticeAi() {
  let exerciseCounter = 0;

  const client: PracticeGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        const contents = String(args.contents ?? '');

        if (contents.includes('Generate ONE authentic, self-contained practice exercise')) {
          exerciseCounter += 1;
          const formatMatch = contents.match(/Required Exercise Format:\s*([a-z_]+)/);
          const format = formatMatch?.[1] ?? 'short_written';

          const distinctScenarios = [
            {
              title: 'Captive Dependency Under Concurrent Checkout Load',
              prompt:
                'Diagnose why registering an order repository as Scoped while injecting it into a Singleton worker corrupts concurrent checkout transactions.',
              scenario:
                'High-throughput retail checkout microservice handling 300 simultaneous HTTP requests.',
            },
            {
              title: 'Background Scheduler Scope Disposal Strategy',
              prompt:
                'Design a nightly billing settlement job hosted as a long-lived worker that safely resolves per-tenant database contexts without leaking connections.',
              scenario:
                'Multi-tenant recurring billing scheduler executing isolated customer settlement batches.',
            },
            {
              title: 'Middleware Per-Request Audit Logging Pipeline',
              prompt:
                'Evaluate how transient correlation writers interact with scoped request loggers when tracing distributed gateway failures.',
              scenario:
                'API gateway tracing pipeline across distributed upstream services.',
            },
          ];
          const picked =
            distinctScenarios[(exerciseCounter - 1) % distinctScenarios.length];

          const base = {
            title: `${picked.title} (${format})`,
            prompt: picked.prompt,
            scenarioContext: picked.scenario,
            instructions: [
              'State the root architectural constraint.',
              'Explain how to prevent shared state leakage.',
            ],
            estimatedMinutes: 6,
            expectedAnswer: `${SECRET_ANSWER_MARKER} — Use per-operation scope boundaries.`,
            rubricCriteria: [
              {
                id: 'c1',
                description: 'Identifies lifetime mismatch cleanly',
                weight: 50,
                requiredForFullCredit: true,
              },
              {
                id: 'c2',
                description: 'Provides valid isolation mechanism',
                weight: 50,
                requiredForFullCredit: true,
              },
            ],
            partialCreditGuidance: 'Award 50% if only one criterion is met.',
            hints: [
              {
                level: 1,
                prompt: 'Compare the lifespans of the outer and inner objects.',
                guidance: 'Check whether the outer service outlives a single request.',
              },
              {
                level: 2,
                prompt: 'How do you create a short-lived scope on demand?',
                guidance: 'Inject a scope factory rather than a request-scoped instance directly.',
              },
              {
                level: 3,
                prompt: 'Wrap the work inside a disposed scope block.',
                guidance: 'Resolve the scoped service inside using var scope = factory.CreateScope().',
              },
            ],
            referenceSolution: `${SECRET_ANSWER_MARKER}: Inject IServiceScopeFactory and create a scope per operation.`,
            explanation: `${SECRET_ANSWER_MARKER}: Scoped objects captured in Singletons become captive dependencies.`,
          };

          if (format === 'multiple_choice') {
            return {
              text: JSON.stringify({
                ...base,
                options: [
                  { id: 'A', label: 'Register DbContext as Singleton' },
                  { id: 'B', label: 'Create a per-operation scope via IServiceScopeFactory' },
                  { id: 'C', label: 'Store DbContext in a static field' },
                  { id: 'D', label: 'Disable dependency validation' },
                ],
                correctOptionIds: ['B'],
              }),
            };
          }

          if (format === 'multiple_select') {
            return {
              text: JSON.stringify({
                ...base,
                options: [
                  { id: 'A', label: 'Use IServiceScopeFactory inside Singletons' },
                  { id: 'B', label: 'Keep request-scoped services inside request scopes' },
                  { id: 'C', label: 'Inject Scoped DbContext directly into Singleton constructor' },
                  { id: 'D', label: 'Share one DbContext across background threads' },
                ],
                correctOptionIds: ['A', 'B'],
              }),
            };
          }

          if (format === 'numerical') {
            return {
              text: JSON.stringify({
                ...base,
                expectedNumericValue: 42.5,
                numericTolerance: 0.5,
                numericUnit: 'ms',
                calculationExpression: '85 / 2',
              }),
            };
          }

          if (format === 'code_writing' || format === 'debugging') {
            return {
              text: JSON.stringify({
                ...base,
                codeLanguage: 'javascript',
                starterCode: 'function isolate(x) { return x; }\nmodule.exports = { isolate };',
                referenceSolution: `/* ${base.referenceSolution} */\nfunction isolate(x) { return x * 2; }\nmodule.exports = { isolate };`,
                sandboxTestCode: `/* ${SECRET_TEST_HARNESS_MARKER} */\nconst assert = require('assert');\nconst { isolate } = require('./solution.js');\nconst tests = [{ name: 'isolates', fn: () => assert.strictEqual(isolate(2), 4) }];`,
              }),
            };
          }

          return { text: JSON.stringify(base) };
        }

        // Written / rubric evaluation
        const submissionMatch = contents.match(/LEARNER SUBMISSION\n([\s\S]*?)\n\nGRADING RULES/);
        const submissionText = (submissionMatch?.[1] ?? '').trim().toLowerCase();

        if (submissionText === 'idk' || submissionText === 'maybe') {
          return {
            text: JSON.stringify({
              outcome: 'ambiguous',
              scorePercent: 0,
              feedbackSummary: 'Response is too brief to assess conceptual accuracy.',
              criterionResults: [
                {
                  criterionId: 'c1',
                  description: 'Identifies lifetime mismatch cleanly',
                  met: 'missed',
                  scorePercent: 0,
                  feedback: 'Clarify your reasoning.',
                },
              ],
              reasoningGaps: ['Provide an explicit mechanism for lifetime isolation.'],
              detectedMisconceptions: [],
              suggestedNextSteps: ['Explain how long each service lives.'],
              uncertaintyNote: 'Ambiguous reply — not penalized.',
            }),
          };
        }

        if (submissionText.includes('wrong')) {
          return {
            text: JSON.stringify({
              outcome: 'incorrect',
              scorePercent: 20,
              feedbackSummary:
                'Incorrect: Singletons do not re-resolve constructor parameters per request.',
              criterionResults: [
                {
                  criterionId: 'c1',
                  description: 'Identifies lifetime mismatch cleanly',
                  met: 'missed',
                  scorePercent: 20,
                  feedback: 'Misunderstands constructor injection lifecycle.',
                },
              ],
              reasoningGaps: ['Missed captive dependency behavior.'],
              detectedMisconceptions: [
                {
                  label: 'Singleton re-resolves scoped constructor dependencies',
                  description:
                    'Believes DI re-injects constructor arguments on each method invocation.',
                  severity: 'high',
                },
              ],
              suggestedNextSteps: ['Review DI scope creation in Singletons.'],
            }),
          };
        }

        return {
          text: JSON.stringify({
            outcome: 'correct',
            scorePercent: 92,
            feedbackSummary:
              'Strong explanation clearly identifying captive dependency capture and scope factory isolation.',
            criterionResults: [
              {
                criterionId: 'c1',
                description: 'Identifies lifetime mismatch cleanly',
                met: 'full',
                scorePercent: 95,
                feedback: 'Clearly explained why Singleton retains Scoped dependency.',
              },
              {
                criterionId: 'c2',
                description: 'Provides valid isolation mechanism',
                met: 'full',
                scorePercent: 90,
                feedback: 'Correctly proposed IServiceScopeFactory per unit of work.',
              },
            ],
            reasoningGaps: [],
            detectedMisconceptions: [],
            suggestedNextSteps: ['Try a transfer scenario next.'],
          }),
        };
      },
    },
  };

  return { client, getExerciseCounter: () => exerciseCounter };
}

async function startPracticeTestServer(aiClient: PracticeGeminiClientLike) {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const aliceUid = `prac-alice-${runTag}`;
  const bobUid = `prac-bob-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  const isolatedData = createIsolatedTestDataDir('skillforge-prac-test');

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      practiceAiClient: aiClient,
      practiceSandboxRunner: async ({ submissionId, language, learnerCode }) => {
        const passes = learnerCode.includes('return x * 2');
        return {
          id: `exec-${submissionId}`,
          submissionId,
          language,
          status: passes ? 'passed' : 'failed',
          passed: passes,
          totalTests: 1,
          passedTests: passes ? 1 : 0,
          durationMs: 12,
          timedOut: false,
          stdout: passes ? 'PASS: isolates' : 'FAIL: isolates',
          stderr: passes ? '' : 'AssertionError: expected 4',
          testResults: [
            {
              name: 'isolates',
              passed: passes,
              message: passes ? undefined : 'Expected 4',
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
    close: async () => {
      if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
      else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
      await new Promise<void>((res) => server.close(() => res()));
      isolatedData.cleanup();
    },
  };
}

function buildValidSubmissionForExercise(ex: PracticeSessionPublic['currentExercise']) {
  assert.ok(ex);
  if (ex.format === 'multiple_choice') {
    return { selectedOptionIds: ['B'] };
  }
  if (ex.format === 'multiple_select') {
    return { selectedOptionIds: ['A', 'B'] };
  }
  if (ex.format === 'numerical') {
    return { numericResponse: '42.5' };
  }
  if (ex.format === 'code_writing' || ex.format === 'debugging') {
    return { codeResponse: 'function isolate(x) { return x * 2; }\nmodule.exports = { isolate };' };
  }
  return {
    textResponse:
      'Inject IServiceScopeFactory so each request or batch creates and disposes its own scoped service cleanly.',
  };
}

test('Adaptive Practice API: auth/tenant isolation, zero answer leakage, hints, worked solution, idempotent submission, anti-duplicate evidence, concurrency, and lifecycle', async () => {
  const mockAi = createStatefulMockPracticeAi();
  const srv = await startPracticeTestServer(mockAi.client);

  const aliceHeaders = {
    Authorization: 'Bearer token-alice',
    'Content-Type': 'application/json',
  };
  const bobHeaders = {
    Authorization: 'Bearer token-bob',
    'Content-Type': 'application/json',
  };

  try {
    // 1. Unauthenticated requests rejected with 401
    const unauth = await fetch(`${srv.baseUrl}/practice/sessions`);
    assert.equal(unauth.status, 401);

    // Fetch Alice's seeded workspace to obtain valid path/module/lesson/competency IDs
    const wsRes = await fetch(`${srv.baseUrl}/workspace`, { headers: aliceHeaders });
    assert.equal(wsRes.status, 200);
    const ws = (await wsRes.json()) as WorkspaceSnapshot;
    const lp = ws.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const compId = mod.competencyIds[0];

    // 2. Start Adaptive Practice session
    const startRes = await fetch(`${srv.baseUrl}/practice/sessions`, {
      method: 'POST',
      headers: aliceHeaders,
      body: JSON.stringify({
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: compId,
        clientRequestId: 'req-start-1',
      }),
    });
    assert.equal(startRes.status, 201);
    const startBody = (await startRes.json()) as PracticeSessionActionResponse;
    assert.ok(startBody.session.currentExercise);
    assert.equal(startBody.session.version, 1);

    // CRITICAL SECURITY CHECK: Zero server-only answer keys or test harnesses leaked before submission!
    const rawStartPayload = JSON.stringify(startBody);
    assert.equal(rawStartPayload.includes(SECRET_ANSWER_MARKER), false);
    assert.equal(rawStartPayload.includes(SECRET_TEST_HARNESS_MARKER), false);
    assert.equal(
      'correctOptionIds' in (startBody.session.currentExercise as unknown as Record<string, unknown>),
      false
    );
    assert.equal(
      'expectedAnswer' in (startBody.session.currentExercise as unknown as Record<string, unknown>),
      false
    );
    assert.equal(
      'rubricCriteria' in (startBody.session.currentExercise as unknown as Record<string, unknown>),
      false
    );
    assert.equal(startBody.session.currentExercise?.revealedHints.length, 0);

    // Check GET /workspace and GET /practice/sessions also never leak secrets
    const wsAfterStart = await fetch(`${srv.baseUrl}/workspace`, { headers: aliceHeaders });
    const wsText = await wsAfterStart.text();
    assert.equal(wsText.includes(SECRET_ANSWER_MARKER), false);
    assert.equal(wsText.includes(SECRET_TEST_HARNESS_MARKER), false);

    // 3. Cross-tenant isolation: Bob cannot read or mutate Alice's practice session
    const bobGet = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}`,
      { headers: bobHeaders }
    );
    assert.equal(bobGet.status, 404);

    // 4. Request progressive Hint 1 -> assistance becomes small_hint, answer still hidden
    const hint1Res = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/hint`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          expectedVersion: startBody.session.version,
          clientRequestId: 'req-hint-1',
        }),
      }
    );
    assert.equal(hint1Res.status, 200);
    const hint1Body = (await hint1Res.json()) as PracticeSessionActionResponse;
    assert.equal(hint1Body.session.currentAssistanceLevel, 'small_hint');
    assert.equal(hint1Body.session.currentExercise?.revealedHints.length, 1);
    assert.equal(JSON.stringify(hint1Body).includes(SECRET_ANSWER_MARKER), false);

    // 5. Stale expectedVersion returns 409 conflict
    const staleRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/hint`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          expectedVersion: 1, // stale, current is 2
          clientRequestId: 'req-hint-stale',
        }),
      }
    );
    assert.equal(staleRes.status, 409);

    // 6. Submit answer with idempotency key -> evaluates, records assisted evidence, reveals referenceSolution & explanation
    const submitPayload = buildValidSubmissionForExercise(
      hint1Body.session.currentExercise
    );
    const submitRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          submission: submitPayload,
          expectedVersion: hint1Body.session.version,
          clientRequestId: 'req-submit-1',
        }),
      }
    );
    assert.equal(submitRes.status, 200);
    const submitBody = (await submitRes.json()) as PracticeSessionActionResponse;
    assert.equal(submitBody.session.currentExerciseSubmitted, true);
    assert.equal(submitBody.session.attempts.length, 1);
    assert.equal(submitBody.latestAttempt?.assistanceLevel, 'small_hint');
    assert.ok(submitBody.evidenceRecorded);
    assert.equal(submitBody.evidenceRecorded?.assisted, true);
    assert.ok(submitBody.latestAttempt?.evaluation.referenceSolution);

    const wsAfterSubmit1 = (await (
      await fetch(`${srv.baseUrl}/workspace`, { headers: aliceHeaders })
    ).json()) as WorkspaceSnapshot;
    const evCountAfterSubmit1 = wsAfterSubmit1.competencyEvidence.length;

    // 7. Replaying exact same clientRequestId is idempotent and does NOT create duplicate evidence
    const replayRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          submission: submitPayload,
          expectedVersion: hint1Body.session.version,
          clientRequestId: 'req-submit-1',
        }),
      }
    );
    assert.equal(replayRes.status, 200);
    const replayBody = (await replayRes.json()) as PracticeSessionActionResponse;
    assert.equal(replayBody.idempotentReplay, true);
    assert.equal(replayBody.session.attempts.length, 1);

    // 8. Different clientRequestId resubmitting same already-submitted exercise is rejected with 409
    const dupRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          submission: submitPayload,
          expectedVersion: submitBody.session.version,
          clientRequestId: 'req-submit-duplicate-attempt',
        }),
      }
    );
    assert.equal(dupRes.status, 409);

    const wsAfterDup = (await (
      await fetch(`${srv.baseUrl}/workspace`, { headers: aliceHeaders })
    ).json()) as WorkspaceSnapshot;
    assert.equal(wsAfterDup.competencyEvidence.length, evCountAfterSubmit1);

    // 9. Feedback endpoint returns persisted attempt & evaluation
    const attemptId = submitBody.latestAttempt!.id;
    const fbRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/attempts/${attemptId}/feedback`,
      { headers: aliceHeaders }
    );
    assert.equal(fbRes.status, 200);
    const fbBody = (await fbRes.json()) as {
      attempt: { id: string };
      evaluation: { scorePercent: number };
    };
    assert.equal(fbBody.attempt.id, attemptId);

    // 10. Next recommended exercise -> fresh exercise, reset assistance/hints, zero secret leakage
    const nextRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/next`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          expectedVersion: submitBody.session.version,
          clientRequestId: 'req-next-1',
        }),
      }
    );
    assert.equal(nextRes.status, 200);
    const nextBody = (await nextRes.json()) as PracticeSessionActionResponse;
    assert.equal(nextBody.session.currentExerciseSubmitted, false);
    assert.equal(nextBody.session.currentAssistanceLevel, 'independent');
    assert.notEqual(
      nextBody.session.currentExercise?.id,
      startBody.session.currentExercise?.id
    );
    assert.equal(JSON.stringify(nextBody.session.currentExercise).includes(SECRET_ANSWER_MARKER), false);

    // 11. Reveal worked solution before submitting -> formative only, NO evidence added on submit
    const workedRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/hint`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          requestWorkedSolution: true,
          expectedVersion: nextBody.session.version,
          clientRequestId: 'req-worked-sol',
        }),
      }
    );
    assert.equal(workedRes.status, 200);
    const workedBody = (await workedRes.json()) as PracticeSessionActionResponse;
    assert.equal(workedBody.session.currentAssistanceLevel, 'worked_solution');
    assert.ok(workedBody.session.currentExercise?.workedSolution?.referenceSolution);

    const submitWorkedRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/submit`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          submission: buildValidSubmissionForExercise(
            workedBody.session.currentExercise
          ),
          expectedVersion: workedBody.session.version,
          clientRequestId: 'req-submit-worked',
        }),
      }
    );
    assert.equal(submitWorkedRes.status, 200);
    const submitWorkedBody =
      (await submitWorkedRes.json()) as PracticeSessionActionResponse;
    assert.equal(submitWorkedBody.evidenceRecorded, undefined);
    assert.equal(submitWorkedBody.latestAttempt?.evidenceRecorded, false);

    const wsAfterWorked = (await (
      await fetch(`${srv.baseUrl}/workspace`, { headers: aliceHeaders })
    ).json()) as WorkspaceSnapshot;
    assert.equal(wsAfterWorked.competencyEvidence.length, evCountAfterSubmit1);

    // 12. Pause -> Resume -> Complete status lifecycle
    const pauseRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/status`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          action: 'abandon',
          expectedVersion: submitWorkedBody.session.version,
          clientRequestId: 'req-pause',
        }),
      }
    );
    assert.equal(pauseRes.status, 200);
    const pauseBody = (await pauseRes.json()) as PracticeSessionActionResponse;
    assert.equal(pauseBody.session.status, 'abandoned');

    const resumeRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/status`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          action: 'resume',
          expectedVersion: pauseBody.session.version,
          clientRequestId: 'req-resume',
        }),
      }
    );
    assert.equal(resumeRes.status, 200);
    const resumeBody = (await resumeRes.json()) as PracticeSessionActionResponse;
    assert.equal(resumeBody.session.status, 'active');

    const completeRes = await fetch(
      `${srv.baseUrl}/practice/sessions/${startBody.session.id}/status`,
      {
        method: 'POST',
        headers: aliceHeaders,
        body: JSON.stringify({
          action: 'complete',
          expectedVersion: resumeBody.session.version,
          clientRequestId: 'req-complete',
        }),
      }
    );
    assert.equal(completeRes.status, 200);
    const completeBody =
      (await completeRes.json()) as PracticeSessionActionResponse;
    assert.equal(completeBody.session.status, 'completed');
    assert.ok(completeBody.session.completedAt);
  } finally {
    await srv.close();
  }
});

test('POST /practice/sessions/:id/submit resolves open misconceptions on clean independent pass (never on worked_solution)', async () => {
  const { client } = createStatefulMockPracticeAi();
  const srv = await startPracticeTestServer(client);
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer token-alice' };
  try {
    const ws = (await (await fetch(`${srv.baseUrl}/workspace`, { headers })).json()) as WorkspaceSnapshot;
    const lp = ws.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const compId = mod.competencyIds[0];

    const startRes = await fetch(`${srv.baseUrl}/practice/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: compId,
        preferredMode: 'retention',
        clientRequestId: 'misc-start',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as PracticeSessionActionResponse;
    assert.ok(started.session.currentExercise);

    // 1. Failing attempt creates open misconception and blocks prerequisite health with clear reason
    const failRes = await fetch(`${srv.baseUrl}/practice/sessions/${started.session.id}/submit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        submission: { textResponse: 'WRONG' },
        expectedVersion: started.session.version,
        clientRequestId: 'misc-fail-1',
      }),
    });
    assert.equal(failRes.status, 200);
    const failed = (await failRes.json()) as PracticeSessionActionResponse;
    assert.equal(failed.updatedKnowledgeNode?.activeMisconceptionIds.length, 1);
    const misGateReq = {
      competencyId: compId,
      minProficiency: failed.updatedKnowledgeNode!.proficiency,
      minConfidence: 0,
    };
    const blockedHealth = evaluatePrerequisiteHealth(
      [misGateReq],
      new Map([[compId, failed.updatedKnowledgeNode!]]),
      DEFAULT_SUBJECT_ADAPTERS[0].prerequisitePolicy
    );
    assert.equal(blockedHealth.allHealthy, false);
    assert.match(blockedHealth.unhealthyPrerequisites[0]?.reason ?? '', /unresolved misconception/i);

    // 2. Retry with worked_solution revealed -> pass does NOT resolve open misconception
    const retryWorkedRes = await fetch(`${srv.baseUrl}/practice/sessions/${started.session.id}/next`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        retryCurrent: true,
        expectedVersion: failed.session.version,
        clientRequestId: 'misc-retry-worked',
      }),
    });
    const retryWorked = (await retryWorkedRes.json()) as PracticeSessionActionResponse;
    const revealRes = await fetch(`${srv.baseUrl}/practice/sessions/${started.session.id}/hint`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        requestWorkedSolution: true,
        expectedVersion: retryWorked.session.version,
        clientRequestId: 'misc-worked-sol',
      }),
    });
    const revealed = (await revealRes.json()) as PracticeSessionActionResponse;
    const validSub = buildValidSubmissionForExercise(revealed.session.currentExercise);
    const submitWorkedRes = await fetch(`${srv.baseUrl}/practice/sessions/${started.session.id}/submit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        submission: validSub,
        expectedVersion: revealed.session.version,
        clientRequestId: 'misc-submit-worked',
      }),
    });
    const workedSubmit = (await submitWorkedRes.json()) as PracticeSessionActionResponse;
    assert.equal(workedSubmit.latestAttempt?.assistanceLevel, 'worked_solution');
    const wsStillBlocked = (await (await fetch(`${srv.baseUrl}/workspace`, { headers })).json()) as WorkspaceSnapshot;
    assert.equal((wsStillBlocked.misconceptions ?? []).filter((m) => m.competencyId === compId && m.status !== 'resolved').length, 1);

    // 3. Clean independent retry pass resolves the open misconception and makes prerequisite healthy
    const retryCleanRes = await fetch(`${srv.baseUrl}/practice/sessions/${started.session.id}/next`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        retryCurrent: true,
        expectedVersion: workedSubmit.session.version,
        clientRequestId: 'misc-retry-clean',
      }),
    });
    const retryClean = (await retryCleanRes.json()) as PracticeSessionActionResponse;
    const passRes = await fetch(`${srv.baseUrl}/practice/sessions/${started.session.id}/submit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        submission: buildValidSubmissionForExercise(retryClean.session.currentExercise),
        expectedVersion: retryClean.session.version,
        clientRequestId: 'misc-pass-clean',
      }),
    });
    assert.equal(passRes.status, 200);
    const passed = (await passRes.json()) as PracticeSessionActionResponse;
    assert.equal(passed.latestAttempt?.assistanceLevel, 'independent');
    assert.deepEqual(passed.updatedKnowledgeNode?.activeMisconceptionIds, []);

    const wsAfterResolve = (await (await fetch(`${srv.baseUrl}/workspace`, { headers })).json()) as WorkspaceSnapshot;
    const resolvedMisc = (wsAfterResolve.misconceptions ?? []).find((m) => m.competencyId === compId);
    assert.equal(resolvedMisc?.status, 'resolved');

    const healthyAfter = evaluatePrerequisiteHealth(
      [misGateReq],
      new Map([[compId, passed.updatedKnowledgeNode!]]),
      DEFAULT_SUBJECT_ADAPTERS[0].prerequisitePolicy
    );
    assert.equal(healthyAfter.allHealthy, true);
  } finally {
    await srv.close();
  }
});
