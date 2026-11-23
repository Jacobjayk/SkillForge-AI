import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createApiRouter } from './api';
import type { TutoringGeminiClientLike } from '../ai/services/socraticTutorService';
import type {
  TutoringSessionActionResponse,
  WorkspaceSnapshot,
} from '../../shared/types';

function createStatefulMockTutorAi(options?: {
  nonProgramming?: boolean;
}) {
  let callCount = 0;
  const isNonProg = Boolean(options?.nonProgramming);

  const client: TutoringGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        callCount += 1;
        const contents = String(args.contents ?? '');

        if (contents.includes('Start a Socratic tutoring dialogue')) {
          return {
            text: JSON.stringify({
              openingContext: isNonProg
                ? 'Consider a triage nurse balancing urgent acute patients against routine follow-ups.'
                : 'Let us examine what happens inside the DI container when lifetimes overlap.',
              question: isNonProg
                ? 'Why must severity stability outweigh arrival order when allocating first response?'
                : 'Why does injecting a Scoped DbContext into a Singleton break concurrency under load?',
              focusConcept: isNonProg ? 'Clinical Triage Priority' : 'Captive Dependency Lifetime',
              whyAsked: 'Checks causal mechanism before moving forward.',
            }),
          };
        }

        if (contents.includes('Evaluate this learner response')) {
          const match = contents.match(/Learner's Latest Response:\s*"([\s\S]*)"$/);
          const learnerResp = (match?.[1] ?? '').trim().toLowerCase();

          if (learnerResp === 'maybe' || learnerResp === 'depends') {
            return {
              text: JSON.stringify({
                outcome: 'ambiguous',
                reasoningQuality: 'unclear',
                whatUnderstood: 'Not yet clear what condition the learner is referring to.',
                whatMisunderstood: 'Needs explicit causal mechanism.',
                clarifiedAmbiguityQuestion:
                  'Can you clarify which factor determines the lifetime or priority here?',
                identifiedMisconceptions: [],
                nextAction: 'ask_clarifying_question',
                offerHint: false,
                readyForIndependentVerification: false,
                feedbackToLearner:
                  'Your reply is too brief to judge—tell me which specific constraint drives the behavior.',
              }),
            };
          }

          if (learnerResp.includes('wrong') || learnerResp.includes('singleton refreshes every request')) {
            return {
              text: JSON.stringify({
                outcome: 'incorrect',
                reasoningQuality: 'flawed',
                whatUnderstood: 'Recognized DI lifetimes control object creation.',
                whatMisunderstood: 'Believes constructor dependencies re-resolve per request inside Singletons.',
                identifiedMisconceptions: [
                  {
                    label: 'Singleton re-resolves Scoped parameters per call',
                    description: 'Constructor injection happens only once when the Singleton is constructed.',
                    severity: 'high',
                  },
                ],
                nextAction: 'give_hint',
                offerHint: true,
                readyForIndependentVerification: false,
                feedbackToLearner:
                  'Not quite—the constructor of a Singleton only runs once for the entire process.',
              }),
            };
          }

          return {
            text: JSON.stringify({
              outcome: 'correct',
              reasoningQuality: 'strong',
              whatUnderstood:
                'Correctly explained why the boundary invariant prevents shared mutable corruption.',
              whatMisunderstood: 'None',
              identifiedMisconceptions: [],
              nextAction: 'complete_session',
              offerHint: false,
              readyForIndependentVerification: true,
              feedbackToLearner:
                'Strong causal explanation covering both lifetime duration and state isolation.',
            }),
          };
        }

        if (contents.includes('Generate Hint Level')) {
          const levelMatch = contents.match(/Generate Hint Level (\d)/);
          const lvl = levelMatch?.[1] ?? '1';
          return {
            text: JSON.stringify({
              focusPoint: `Hint focus level ${lvl}`,
              guidance: `Level ${lvl} progressive guidance: trace when instantiation occurs versus when requests execute (${callCount}).`,
              guidingPrompt: 'What happens if two concurrent requests touch that same state?',
            }),
          };
        }

        if (contents.includes('Produce a structured worked solution')) {
          return {
            text: JSON.stringify({
              summary: isNonProg
                ? 'Acuity-weighted triage prevents deterioration from delayed care.'
                : 'A Singleton captures constructor dependencies permanently, turning a Scoped service into an unsafe global instance.',
              stepByStepWalkthrough: [
                'Identify how long the outer component remains alive.',
                'Verify whether the inner dependency shares mutable per-request state.',
              ],
              domainExampleFormat: isNonProg ? 'case_analysis' : 'code',
              domainExampleContent: isNonProg
                ? 'Case A (unstable airway) outranks Case B (minor sprain) regardless of check-in order.'
                : 'using var scope = scopeFactory.CreateScope();',
              keyInvariant: isNonProg
                ? 'Clinical risk trajectory dictates immediate allocation.'
                : 'Never capture a shorter-lived dependency directly inside a Singleton.',
              transitionToVerificationPrompt:
                'Test this invariant on a brand new independent scenario next.',
            }),
          };
        }

        return {
          text: JSON.stringify({
            prompt: isNonProg
              ? 'During an outbreak surge, two patients arrive with identical wait times—one shows falling SpO2, one has stable vitals. Justify your escalation order.'
              : 'A scheduled background worker registered as Singleton needs an Entity Framework DbContext per nightly batch. How should it resolve the DbContext safely?',
            scenarioContext: isNonProg
              ? 'Emergency surge triage shift with limited respiratory bays.'
              : 'Hosted background service running outside an HTTP request pipeline.',
            domainFormat: isNonProg ? 'scenario' : 'code',
            expectedReasoningCriteria: [
              'Explain isolation boundary cleanly',
              'Specify safe lifecycle management mechanism',
            ],
            noveltyNote: 'Fresh context outside the original prompt.',
          }),
        };
      },
    },
  };

  return {
    client,
    getCallCount: () => callCount,
  };
}

async function startTutorTestServer(aiClient: TutoringGeminiClientLike) {
  const runTag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const aliceUid = `tutor-alice-${runTag}`;
  const bobUid = `tutor-bob-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      socraticTutorAiClient: aiClient,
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
      const usersDir = path.resolve(process.cwd(), '.skillforge-data', 'users');
      for (const uid of [aliceUid, bobUid]) {
        const f = path.join(usersDir, `${uid}.json`);
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
      }
    },
  };
}

test('Socratic tutoring API: full struggle -> escalation -> worked solution -> fresh verification -> evidence gate + auth/concurrency/idempotency', async () => {
  const mockAi = createStatefulMockTutorAi();
  const srv = await startTutorTestServer(mockAi.client);

  try {
    // 1. Unauthenticated access rejected with 401
    const unauth = await fetch(`${srv.baseUrl}/tutoring/sessions`);
    assert.equal(unauth.status, 401);

    const wsRes = await fetch(`${srv.baseUrl}/workspace`, {
      headers: { Authorization: 'Bearer token-alice' },
    });
    const aliceWs = (await wsRes.json()) as WorkspaceSnapshot;
    const lp = aliceWs.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];

    // 2. Start tutoring session
    const startRes = await fetch(`${srv.baseUrl}/tutoring/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: mod.competencyIds[0],
        learnerQuestion: 'Why does Scoped fail in Singleton?',
        clientRequestId: 'start-req-1',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as TutoringSessionActionResponse;
    assert.equal(started.session.stage, 'questioning');
    assert.equal(started.session.currentHintLevel, 0);
    assert.equal(started.session.version, 1);

    const sessionId = started.session.id;

    // 3. Cross-tenant access blocked (Bob cannot read Alice's session)
    const bobGet = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}`, {
      headers: { Authorization: 'Bearer token-bob' },
    });
    assert.equal(bobGet.status, 404);

    // 4. Ambiguous response -> asks clarifying question without burning attemptCount
    const ambRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learnerResponse: 'maybe',
        expectedVersion: 1,
        clientRequestId: 'resp-amb-1',
      }),
    });
    assert.equal(ambRes.status, 200);
    const afterAmb = (await ambRes.json()) as TutoringSessionActionResponse;
    assert.equal(afterAmb.session.attemptCount, 0);
    assert.equal(afterAmb.session.version, 2);

    // 5. Idempotent replay of same clientRequestId -> zero duplicate AI calls
    const callsBeforeReplay = mockAi.getCallCount();
    const replayRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learnerResponse: 'maybe',
        expectedVersion: 2,
        clientRequestId: 'resp-amb-1',
      }),
    });
    const replayData = (await replayRes.json()) as TutoringSessionActionResponse;
    assert.equal(replayData.idempotentReplay, true);
    assert.equal(mockAi.getCallCount(), callsBeforeReplay);

    // 6. Stale expectedVersion rejected with 409 CONCURRENT_SESSION_UPDATE
    const staleRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/hint`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ expectedVersion: 1 }),
    });
    assert.equal(staleRes.status, 409);

    // 7. Wrong answer -> persists misconception + advances progressive hint level 1 -> no mastery evidence recorded yet
    const wrong1Res = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learnerResponse: 'Singleton refreshes every request automatically, totally wrong guess',
        expectedVersion: 2,
      }),
    });
    assert.equal(wrong1Res.status, 200);
    const afterWrong1 = (await wrong1Res.json()) as TutoringSessionActionResponse;
    assert.equal(afterWrong1.session.currentHintLevel, 1);
    assert.equal(afterWrong1.session.attemptCount, 1);
    assert.equal(afterWrong1.evidenceRecorded, undefined);
    assert.ok(afterWrong1.session.misconceptionsIdentified.length >= 1);

    // 8. Request explicit worked explanation -> enters worked_solution (Level 5, substantialAssistanceUsed=true)
    const expRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/explain`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ expectedVersion: afterWrong1.session.version }),
    });
    assert.equal(expRes.status, 200);
    const afterExp = (await expRes.json()) as TutoringSessionActionResponse;
    assert.equal(afterExp.session.stage, 'worked_solution');
    assert.equal(afterExp.session.substantialAssistanceUsed, true);
    assert.ok(afterExp.session.workedSolution);

    // Submitting a response before starting verification is rejected with 409
    const prematureResp = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learnerResponse: 'Ok I got it',
        expectedVersion: afterExp.session.version,
      }),
    });
    assert.equal(prematureResp.status, 409);

    // 9. Start independent verification -> generates fresh task distinct from initial question
    const verRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ expectedVersion: afterExp.session.version }),
    });
    assert.equal(verRes.status, 200);
    const afterVerStart = (await verRes.json()) as TutoringSessionActionResponse;
    assert.equal(afterVerStart.session.stage, 'independent_verification');
    assert.ok(afterVerStart.session.verificationTask);

    // 10. Request hint DURING verification -> marks verificationHintsUsed > 0 so completion counts as assisted (confidence <= 70, NOT mastered)
    const verHintRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/hint`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ expectedVersion: afterVerStart.session.version }),
    });
    assert.equal(verHintRes.status, 200);
    const afterVerHint = (await verHintRes.json()) as TutoringSessionActionResponse;
    assert.equal(afterVerHint.session.verificationTask?.verificationHintsUsed, 1);

    // 11. Complete verification -> records assisted evidence and NEVER promotes directly to mastered
    const finalVerRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${sessionId}/respond`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learnerResponse:
          'Use IServiceScopeFactory.CreateScope() per background job so each DbContext is isolated and disposed safely.',
        expectedVersion: afterVerHint.session.version,
      }),
    });
    assert.equal(finalVerRes.status, 200);
    const completed = (await finalVerRes.json()) as TutoringSessionActionResponse;
    assert.equal(completed.session.stage, 'completed');
    assert.equal(completed.session.status, 'completed');
    assert.ok(completed.evidenceRecorded);
    assert.equal(completed.evidenceRecorded.assisted, true);
    assert.notEqual(completed.updatedKnowledgeNode?.proficiency, 'mastered');
    assert.ok((completed.updatedKnowledgeNode?.confidenceScore ?? 0) <= 70);

    // 12. Pause (abandon) and resume lifecycle on a new session
    const s2Res = await fetch(`${srv.baseUrl}/tutoring/sessions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: mod.competencyIds[0],
        forceNew: true,
      }),
    });
    const s2 = (await s2Res.json()) as TutoringSessionActionResponse;
    const pauseRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${s2.session.id}/status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ action: 'abandon', expectedVersion: s2.session.version }),
    });
    const paused = (await pauseRes.json()) as TutoringSessionActionResponse;
    assert.equal(paused.session.status, 'abandoned');
    assert.equal(paused.session.stage, 'abandoned');

    const resumeRes = await fetch(`${srv.baseUrl}/tutoring/sessions/${s2.session.id}/status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer token-alice',
      },
      body: JSON.stringify({ action: 'resume', expectedVersion: paused.session.version }),
    });
    const resumed = (await resumeRes.json()) as TutoringSessionActionResponse;
    assert.equal(resumed.session.status, 'active');
    assert.equal(resumed.session.stage, 'questioning');
  } finally {
    await srv.close();
  }
});
