import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {
  AdaptiveAssessmentActionResponse,
  RetentionPlanResponse,
  RetentionRevisionActionResponse,
  RetentionRevisionSessionPublic,
  WorkspaceSnapshot,
} from '../../shared/types';
import type { PracticeGeminiClientLike } from '../ai/services/adaptivePracticeService';
import { createApiRouter } from './api';

const SECRET_ANSWER_MARKER = 'SECRET_RETENTION_ANSWER_4601';
const SECRET_HINT_MARKER = 'SECRET_RETENTION_HINT_4602';

function createStatefulMockRetentionAi() {
  let batchCalls = 0;

  const client: PracticeGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        const contents = String(args.contents ?? '');

        if (contents.includes('Recent Fingerprints To Avoid Repeating:')) {
          batchCalls += 1;
          const slotLines = contents
            .split('\n')
            .filter((line) => line.trim().startsWith('{"slotIndex":'));
          const slots = slotLines.map((line) => JSON.parse(line));

          const scenarios = [
            {
              title: 'Captive Dependency Lifetime Audit',
              prompt:
                'A billing worker resolves a Scoped DbContext inside a Singleton dispatcher. Explain the failure mode and fix.',
              scenario: 'Retail checkout daemon under concurrent traffic.',
            },
            {
              title: 'Middleware Short-Circuit Ordering Bug',
              prompt:
                'Authentication runs after endpoint execution in an API gateway pipeline. Identify the security risk and correct middleware ordering.',
              scenario: 'Multi-tenant edge API gateway.',
            },
            {
              title: 'Async Cancellation Propagation Check',
              prompt:
                'A slow query ignores CancellationToken after client disconnect. Explain how propagating CancellationToken protects connection pools.',
              scenario: 'Reporting export endpoint.',
            },
          ];

          const items = slots.map((slot: any, idx: number) => {
            const picked = scenarios[(idx + batchCalls - 1) % scenarios.length];
            const format: string = slot.format;
            const base: Record<string, unknown> = {
              slotIndex: slot.slotIndex,
              title: `${picked.title} [Slot ${slot.slotIndex + 1}]`,
              prompt: `${picked.prompt} Target: ${slot.competencyTitle}.`,
              scenarioContext: picked.scenario,
              instructions: [
                'Answer strictly from memory without reference shortcuts.',
                'Explain both the risk and concrete remediation.',
              ],
              estimatedMinutes: 4,
              noveltyNote: `Fresh retrieval variant (${format}) for ${slot.competencyCode}`,
              expectedAnswer: `${SECRET_ANSWER_MARKER}: Isolate per-operation scope via IServiceScopeFactory or order auth before endpoints.`,
              rubricCriteria: [
                {
                  id: `c1-${slot.slotIndex}`,
                  description: 'Identifies root mechanism',
                  weight: 50,
                  requiredForFullCredit: true,
                },
                {
                  id: `c2-${slot.slotIndex}`,
                  description: 'Specifies concrete remediation',
                  weight: 50,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance: '50% if only root mechanism is explained.',
              hints: [
                {
                  level: 1,
                  prompt: 'Check lifetime or execution boundary.',
                  guidance: `${SECRET_HINT_MARKER}: Compare request lifetime vs process lifetime.`,
                },
                {
                  level: 2,
                  prompt: 'Think of the factory or ordering invariant.',
                  guidance: 'Create scope per unit of work or register auth middleware first.',
                },
              ],
              referenceSolution: `${SECRET_ANSWER_MARKER}: Create explicit scopes per operation.`,
              explanation: `${SECRET_ANSWER_MARKER}: Preserves isolation across requests.`,
            };

            if (format === 'multiple_choice') {
              return {
                ...base,
                options: [
                  { id: 'A', label: 'Create per-operation scopes cleanly' },
                  { id: 'B', label: 'Convert DbContext to Singleton' },
                  { id: 'C', label: 'Ignore scope disposal' },
                  { id: 'D', label: 'Disable dependency validation' },
                ],
                correctOptionIds: ['A'],
              };
            }
            if (format === 'multiple_select') {
              return {
                ...base,
                options: [
                  { id: 'A', label: 'Use IServiceScopeFactory in Singleton' },
                  { id: 'B', label: 'Keep auth before endpoints' },
                  { id: 'C', label: 'Share mutable scoped state globally' },
                  { id: 'D', label: 'Skip cancellation token propagation' },
                ],
                correctOptionIds: ['A', 'B'],
              };
            }
            if (format === 'numerical') {
              return {
                ...base,
                expectedNumericValue: 12,
                numericTolerance: 0.5,
                numericUnit: 'ms',
              };
            }
            if (format === 'code_writing' || format === 'debugging') {
              return {
                ...base,
                codeLanguage: 'javascript',
                starterCode: 'function solve() {\n  return false;\n}\n',
                sandboxTestCode:
                  'if (solve() !== true) { throw new Error("expected true"); }',
              };
            }
            return base;
          });

          return { text: JSON.stringify({ items }) };
        }

        // Assessment blueprint slots (Phase 4.4 handoff test)
        if (contents.includes('REQUIRED SLOTS')) {
          const slotLines = contents
            .split('\n')
            .filter((line) => line.trim().startsWith('{"slotIndex":'));
          const slots = slotLines.map((line) => JSON.parse(line));
          const topics = [
            'Service lifetime isolation under concurrent background workers',
            'HTTP pipeline middleware short-circuit sequencing and correlation headers',
            'Asynchronous database query cancellation and socket cleanup',
            'Structured health probes and readiness checks for downstream dependencies',
          ];
          const items = slots.map((slot: any, idx: number) => {
            const topic = topics[idx % topics.length];
            const fmt: string = slot.format;
            return {
              slotIndex: slot.slotIndex,
              title: `Formal Retention Check: ${topic} [Slot ${slot.slotIndex + 1}]`,
              prompt: `Formal retention assessment for ${slot.competencyTitle} focusing on ${topic}. Explain the invariant, failure mode, and trade-offs in full detail.`,
              scenarioContext: `Production audit scenario (${topic})`,
              instructions: ['Provide complete technical reasoning independently.'],
              estimatedMinutes: 5,
              noveltyNote: `Distinct formal audit scenario for slot ${slot.slotIndex + 1}: ${topic}`,
              expectedAnswer: `${SECRET_ANSWER_MARKER}: Explicit scope isolation`,
              rubricCriteria: [
                {
                  id: `fa-${slot.slotIndex}-1`,
                  description: 'Demonstrates durable independent retention',
                  weight: 50,
                  requiredForFullCredit: true,
                },
                {
                  id: `fa-${slot.slotIndex}-2`,
                  description: 'Identifies boundary trade-offs cleanly',
                  weight: 50,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance: '50% if only partial mechanism is explained.',
              hints: [
                {
                  level: 1,
                  prompt: 'Review scope boundary constraints.',
                  guidance: `${SECRET_HINT_MARKER}: Check lifetime alignment.`,
                },
              ],
              referenceSolution: `${SECRET_ANSWER_MARKER}: Formal reference for ${topic}`,
              explanation: `${SECRET_ANSWER_MARKER}: Formal explanation for ${topic}`,
              ...(fmt === 'multiple_choice'
                ? {
                    options: [
                      { id: 'A', label: 'Isolate per-unit scope cleanly' },
                      { id: 'B', label: 'Share scoped instance globally' },
                      { id: 'C', label: 'Suppress lifetime validation' },
                      { id: 'D', label: 'Bypass middleware ordering' },
                    ],
                    correctOptionId: 'A',
                    correctOptionIds: ['A'],
                  }
                : {}),
              ...(fmt === 'multiple_select'
                ? {
                    options: [
                      { id: 'A', label: 'Isolate per-unit scope cleanly' },
                      { id: 'B', label: 'Enforce ordered auth middleware' },
                      { id: 'C', label: 'Cache request context in singleton' },
                      { id: 'D', label: 'Swallow cancellation signals' },
                    ],
                    correctOptionIds: ['A', 'B'],
                  }
                : {}),
              ...(fmt === 'numerical'
                ? {
                    expectedNumericValue: 15,
                    numericTolerance: 0.5,
                    numericUnit: 'ms',
                  }
                : {}),
              ...(fmt === 'code_writing' || fmt === 'debugging'
                ? {
                    codeLanguage: 'javascript',
                    starterCode: 'function solve(x) {\n  return x;\n}\n',
                    sandboxTestCode:
                      'if (solve(2) !== 4) { throw new Error("expected 4"); }',
                  }
                : {}),
            };
          });
          return { text: JSON.stringify({ items }) };
        }

        // Open-response evaluation for Phase 4.3/4.4/4.6 evaluators
        const learnerMatch = contents.match(
          /LEARNER SUBMISSION\n([\s\S]*?)\n\nGRADING RULES/
        );
        const learnerText = (learnerMatch?.[1] ?? '').toLowerCase();
        const isWeak =
          learnerText.includes('weak') ||
          learnerText.includes('unsure') ||
          learnerText.length < 15;

        return {
          text: JSON.stringify({
            outcome: isWeak ? 'incorrect' : 'correct',
            scorePercent: isWeak ? 35 : 90,
            passed: !isWeak,
            feedbackSummary: isWeak
              ? 'Response omitted core isolation mechanism.'
              : 'Strong independent recall with accurate architectural invariant.',
            criterionResults: [
              {
                criterionId: 'c1-0',
                description: 'Identifies root mechanism',
                met: isWeak ? 'missed' : 'full',
                scorePercent: isWeak ? 35 : 90,
                feedback: isWeak ? 'Incomplete mechanism.' : 'Clear explanation.',
              },
            ],
            reasoningGaps: isWeak ? ['Missing scope boundary explanation'] : [],
            detectedMisconceptions: [],
            suggestedNextSteps: ['Proceed with scheduled spacing'],
          }),
        };
      },
    },
  };

  return { client };
}

async function startRetentionTestServer(aiClient: PracticeGeminiClientLike) {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const aliceUid = `ret-alice-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      retentionAiClient: aiClient,
      practiceAiClient: aiClient,
      adaptiveAssessmentAiClient: aiClient,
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
          durationMs: 10,
          timedOut: false,
          stdout: passes ? 'PASS' : 'FAIL',
          stderr: passes ? '' : 'AssertionError',
          testResults: [
            {
              name: 'check',
              passed: passes,
              message: passes ? undefined : 'Failed',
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
          return {
            uid: aliceUid,
            email: 'alice-retention@example.com',
            name: 'Alice Retention',
          };
        }
        throw new Error('Invalid token');
      },
    })
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}/api`;
  const userFilePath = path.resolve(
    process.cwd(),
    '.skillforge-data',
    'users',
    `${aliceUid}.json`
  );

  return {
    baseUrl,
    close: async () => {
      if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
      else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (fs.existsSync(userFilePath)) {
        fs.unlinkSync(userFilePath);
      }
    },
  };
}

async function jsonFetch<T>(
  url: string,
  init?: RequestInit
): Promise<{ status: number; body: T; rawText: string }> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer token-alice',
      ...(init?.headers ?? {}),
    },
  });
  const rawText = await res.text();
  return {
    status: res.status,
    body: JSON.parse(rawText) as T,
    rawText,
  };
}

test('Phase 4.6 API lifecycle: plan prioritization, interleaved session, anti-leakage, hints, submit updates SM-2 + Phase 4.0 exercise evidence, and distinguishes formal retention assessment', async () => {
  const { client } = createStatefulMockRetentionAi();
  const srv = await startRetentionTestServer(client);
  const { baseUrl } = srv;

  try {
    // 1. Load initial workspace to find active learningPathId
    const wsResp = await jsonFetch<WorkspaceSnapshot>(`${baseUrl}/workspace`);
    assert.equal(wsResp.status, 200);
    const activePath = wsResp.body.learningPaths[0];
    assert.ok(activePath);

    // 2. Cross-tenant query spoof blocked with 403
    const spoofPlan = await jsonFetch<{ error: string }>(
      `${baseUrl}/retention/plan?userId=other-user`
    );
    assert.equal(spoofPlan.status, 403);
    assert.ok(spoofPlan.body.error.toLowerCase().includes('forbidden'));

    // 3. GET /api/retention/plan returns prioritized triage & interleaved plans
    const planResp = await jsonFetch<RetentionPlanResponse>(
      `${baseUrl}/retention/plan?learningPathId=${encodeURIComponent(activePath.id)}`
    );
    assert.equal(planResp.status, 200);
    assert.ok(planResp.body.items.length >= 2);
    assert.ok(planResp.body.interleavedPlans.length >= 1);
    assert.ok(
      planResp.body.items[0].singleRecallCannotGrantMasteryNote.includes(
        'never grants mastery'
      )
    );

    const targetPlan = planResp.body.interleavedPlans[0];

    // 4. Create interleaved revision session with clientRequestId idempotency
    const createReqId = 'req-create-interleaved-1';
    const created1 = await jsonFetch<RetentionRevisionActionResponse>(
      `${baseUrl}/retention/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: targetPlan.learningPathId,
          workflowMode: 'interleaved_revision',
          competencyIds: targetPlan.competencyIds.slice(0, 2),
          targetItemCount: 2,
          preferredFormats: ['short_written', 'multiple_choice'],
          clientRequestId: createReqId,
        }),
      }
    );
    assert.equal(created1.status, 201);
    assert.equal(created1.body.sessionCategory, 'ordinary_revision_exercise');
    assert.equal(created1.body.session.slots.length, 2);
    // Strict anti-leakage check
    assert.ok(!created1.rawText.includes(SECRET_ANSWER_MARKER));
    assert.ok(!created1.rawText.includes(SECRET_HINT_MARKER));

    // Idempotent replay
    const createdReplay = await jsonFetch<RetentionRevisionActionResponse>(
      `${baseUrl}/retention/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: targetPlan.learningPathId,
          workflowMode: 'interleaved_revision',
          competencyIds: targetPlan.competencyIds.slice(0, 2),
          targetItemCount: 2,
          clientRequestId: createReqId,
        }),
      }
    );
    assert.equal(createdReplay.status, 200);
    assert.equal(createdReplay.body.idempotentReplay, true);
    assert.equal(createdReplay.body.session.id, created1.body.session.id);

    const sessionId = created1.body.session.id;
    let currentVersion = created1.body.session.version;

    // 5. Reveal a hint on slot 0 (with stale version check + valid hint reveal)
    const staleHint = await jsonFetch<{ code: string }>(
      `${baseUrl}/retention/sessions/${sessionId}/hint`,
      {
        method: 'POST',
        body: JSON.stringify({ slotIndex: 0, expectedVersion: 999 }),
      }
    );
    assert.equal(staleHint.status, 409);
    assert.equal(staleHint.body.code, 'CONCURRENT_SESSION_UPDATE');

    const hintResp = await jsonFetch<RetentionRevisionActionResponse>(
      `${baseUrl}/retention/sessions/${sessionId}/hint`,
      {
        method: 'POST',
        body: JSON.stringify({
          slotIndex: 0,
          expectedVersion: currentVersion,
          clientRequestId: 'hint-slot-0',
        }),
      }
    );
    assert.equal(hintResp.status, 200);
    assert.equal(
      hintResp.body.session.slots[0].exercise?.revealedHints.length,
      1
    );
    currentVersion = hintResp.body.session.version;

    // 6. Submit slot 0 (assisted because hint was revealed) -> records 'exercise' evidence, never 'retention_review', never 'mastered'
    const slot0Sub =
      hintResp.body.session.slots[0].format === 'multiple_choice'
        ? { selectedOptionIds: ['A'] }
        : {
            textResponse:
              'Inject IServiceScopeFactory and create an explicit per-operation scope to isolate DbContext lifetimes.',
          };

    const submit0 = await jsonFetch<RetentionRevisionActionResponse>(
      `${baseUrl}/retention/sessions/${sessionId}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          slotIndex: 0,
          submission: slot0Sub,
          expectedVersion: currentVersion,
          clientRequestId: 'submit-slot-0',
        }),
      }
    );
    assert.equal(submit0.status, 200);
    assert.ok(submit0.body.attempt);
    assert.equal(submit0.body.attempt.assisted, true);
    assert.equal(submit0.body.evidence?.sourceType, 'exercise');
    assert.notEqual(submit0.body.competency?.status, 'mastered');
    assert.equal(submit0.body.session.status, 'active');
    currentVersion = submit0.body.session.version;

    // Duplicate slot 0 submission rejected with 409
    const dupSlot0 = await jsonFetch<{ code: string }>(
      `${baseUrl}/retention/sessions/${sessionId}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          slotIndex: 0,
          submission: slot0Sub,
          expectedVersion: currentVersion,
          clientRequestId: 'submit-slot-0-dup',
        }),
      }
    );
    assert.equal(dupSlot0.status, 409);
    assert.equal(dupSlot0.body.code, 'RETENTION_SLOT_ALREADY_SUBMITTED');

    // 7. Submit weak answer on slot 1 -> records KnowledgeGap & completes session
    const slot1Sub =
      submit0.body.session.slots[1].format === 'multiple_choice'
        ? { selectedOptionIds: ['B'] }
        : { textResponse: 'weak unsure' };

    const slot1CompId = submit0.body.session.slots[1].competencyId;
    const hadOpenGapBefore = wsResp.body.knowledgeGaps.some(
      (g) => !g.resolved && g.competencyId === slot1CompId
    );
    const submit1 = await jsonFetch<RetentionRevisionActionResponse>(
      `${baseUrl}/retention/sessions/${sessionId}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          slotIndex: 1,
          submission: slot1Sub,
          expectedVersion: currentVersion,
          clientRequestId: 'submit-slot-1',
        }),
      }
    );
    assert.equal(submit1.status, 200);
    assert.equal(submit1.body.session.status, 'completed');
    assert.equal(submit1.body.attempt?.evaluation.passed, false);
    assert.equal(submit1.body.schedule?.intervalDays, 1);
    if (!hadOpenGapBefore) {
      assert.ok(submit1.body.gapCreated);
    }
    assert.equal(submit1.body.evidence?.sourceType, 'exercise');

    // 8. List revision sessions
    const listResp = await jsonFetch<{ sessions: RetentionRevisionSessionPublic[] }>(
      `${baseUrl}/retention/sessions?learningPathId=${encodeURIComponent(activePath.id)}`
    );
    assert.equal(listResp.status, 200);
    assert.ok(listResp.body.sessions.some((s) => s.id === sessionId));

    // 9. Formal retention assessment (Phase 4.4) stays strictly separated & records 'retention_review' evidence
    const startFormal = await jsonFetch<AdaptiveAssessmentActionResponse>(
      `${baseUrl}/adaptive-assessments/sessions`,
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: activePath.id,
          assessmentType: 'retention',
          competencyId: targetPlan.competencyIds[0],
          targetItemCount: 2,
          clientRequestId: 'formal-ret-1',
        }),
      }
    );
    assert.equal(startFormal.status, 201);
    assert.equal(startFormal.body.session.assessmentType, 'retention');

    const formalResponses: Record<string, any> = {};
    for (const item of startFormal.body.session.items) {
      if (item.format === 'multiple_choice') {
        formalResponses[item.id] = { selectedOptionIds: ['A'] };
      } else if (item.format === 'multiple_select') {
        formalResponses[item.id] = { selectedOptionIds: ['A', 'B'] };
      } else if (item.format === 'numerical') {
        formalResponses[item.id] = { numericResponse: '15' };
      } else if (item.format === 'code_writing' || item.format === 'debugging') {
        formalResponses[item.id] = { codeResponse: 'function solve(x) { return x * 2; }' };
      } else {
        formalResponses[item.id] = {
          textResponse:
            'Isolate scoped dependencies with IServiceScopeFactory and validate lifetimes cleanly across concurrent workers.',
        };
      }
    }

    const submitFormal = await jsonFetch<AdaptiveAssessmentActionResponse>(
      `${baseUrl}/adaptive-assessments/sessions/${startFormal.body.session.id}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          selfReportedAssisted: false,
          responses: formalResponses,
          expectedVersion: startFormal.body.session.version,
          clientRequestId: 'formal-ret-submit-1',
        }),
      }
    );
    assert.equal(submitFormal.status, 200);
    assert.ok(
      (submitFormal.body.evidenceRecorded ?? []).some(
        (ev) => ev.sourceType === 'retention_review'
      )
    );
  } finally {
    await srv.close();
  }
});
