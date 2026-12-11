import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type {
  Lesson,
  LearningPath,
  PracticeSessionActionResponse,
  PracticeSessionPublic,
  WorkspaceSnapshot,
} from '../../shared/types';
import { createApiRouter } from './api';
import { createIsolatedTestDataDir } from './testDataDir';

const SECRET_REF_SOL = 'SECRET_REFERENCE_SOLUTION_94812';
const SECRET_TEST_CODE = 'SECRET_SANDBOX_TEST_HARNESS_55129';

async function withTestServer(
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { dataDir, cleanup } = createIsolatedTestDataDir(
    'skillforge-challenge-quality-'
  );
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  process.env.SKILLFORGE_DATA_DIR = dataDir;

  const mockLessonEnrichAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          motivation: 'Imagine a quick status light on your coffee machine showing it is powered on.',
          problemSolved: 'Clients would keep retrying a dead endpoint without a quick health check.',
          relationToPrevious: 'Builds on your Python setup to create a real endpoint.',
          conceptualExplanation:
            'FastAPI turns Python functions into web endpoints.\n\nKey Terms & Syntax Decoded:\n- **FastAPI**: Web app framework\n- **@app.get**: Registers a GET route',
          internalMechanics: '1. Create app. 2. Decorate route. 3. Return JSON dictionary.',
          whenToUse: 'Use on every web API.',
          commonMistakes: ['Forgetting the @app.get decorator causes no route to register.'],
          practicalApplications: ['Kubernetes health probes check /health.'],
          tradeoffsAndAlternatives: [
            {
              approach: 'FastAPI route',
              pros: 'Fast async JSON responses',
              cons: 'Requires ASGI server',
              whenToUse: 'Modern APIs',
            },
          ],
          diagram: {
            title: 'Health Check Flow',
            nodes: [
              { id: 'n1', label: 'Client', role: 'Sends GET /health' },
              { id: 'n2', label: 'FastAPI', role: 'Returns JSON' },
            ],
            edges: [{ from: 'n1', to: 'n2', label: 'HTTP GET' }],
          },
          codeExamples: [
            {
              title: 'Minimal health route',
              language: 'python',
              code: 'from fastapi import FastAPI\n\napp = FastAPI()\n\n@app.get("/health")\nasync def health():\n    return {"status": "ok"}',
              explanation: 'Defines a single GET route returning a JSON status.',
              engineeringContext: 'FastAPI basics',
            },
          ],
          practicalDemonstration: 'Visit /health in your browser to inspect JSON output.',
          exercises: [
            {
              title: 'Implement GET /health',
              type: 'guided',
              prompt: 'Complete the /health route to return status ok and a timestamp.',
              starterCode:
                'from fastapi import FastAPI\n\napp = FastAPI()\n\n@app.get("/health")\nasync def health():\n    # TODO (Step 1/1): Return status ok\n    pass',
              language: 'python',
              targetSignature: '@app.get("/health")\nasync def health()',
              expectedExamples: [
                { input: 'GET /health', output: '{"status": "ok"}' },
              ],
              acceptanceCriteria: [
                'Returns {"status": "ok"}',
                'Function is decorated with @app.get("/health")',
              ],
              hints: ['Return a Python dictionary inside health().'],
              referenceSolution: SECRET_REF_SOL,
              sandboxTestCode: SECRET_TEST_CODE,
            },
          ],
          summary: 'You created a working FastAPI health endpoint.',
          acceptanceCriteria: ['GET /health returns 200 JSON'],
        }),
      }),
    },
  };

  const mockPracticeAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'partially_correct',
          scorePercent: 55,
          feedbackSummary: 'Route decorator is right; include the status key in the return dict.',
          criterionResults: [
            {
              criterionId: 'crit-1',
              description: 'Implements route handler',
              met: 'partial',
              scorePercent: 55,
              feedback: 'Add the required return fields.',
            },
          ],
          reasoningGaps: ['Return {"status": "ok"} from the handler.'],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Edit and resubmit your handler.'],
        }),
      }),
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      lessonEnrichAiClient: mockLessonEnrichAi,
      practiceAiClient: mockPracticeAi,
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  try {
    await run(`http://127.0.0.1:${port}/api`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    if (prevDataDir === undefined) {
      delete process.env.SKILLFORGE_DATA_DIR;
    } else {
      process.env.SKILLFORGE_DATA_DIR = prevDataDir;
    }
    cleanup();
  }
}

async function reqJson<T>(
  baseUrl: string,
  urlPath: string,
  init?: RequestInit
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

test('Challenge retry lifecycle preserves attempt history, restores unlocked state, enforces idempotency and 409 conflicts, and tracks assistance provenance', async () => {
  await withTestServer(async (baseUrl) => {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.equal(ws.status, 200);
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const compId = mod.competencyIds[0];

    // 1. Start lesson challenge session
    const started = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      '/practice/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: lp.id,
          moduleId: mod.id,
          lessonId: les.id,
          competencyId: compId,
          source: 'lesson_challenge',
          clientRequestId: 'start-1',
        }),
      }
    );
    assert.equal(started.status, 201);
    const session1 = started.body.session;
    assert.equal(session1.currentExerciseSubmitted, false);
    assert.ok(session1.currentExercise);

    // 2. Submit first attempt independently
    const code1 = 'const firstAttempt = true;';
    const submitted1 = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${session1.id}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          submission: { codeResponse: code1 },
          expectedVersion: session1.version,
          clientRequestId: 'sub-1',
        }),
      }
    );
    assert.equal(submitted1.status, 200);
    assert.equal(submitted1.body.session.currentExerciseSubmitted, true);
    assert.equal(submitted1.body.session.attempts.length, 1);
    assert.equal(submitted1.body.session.attempts[0].assistanceLevel, 'independent');
    assert.equal(submitted1.body.session.attempts[0].submission.codeResponse, code1);

    // 3. Reload session via GET (simulates browser refresh / navigate away & return)
    const reloaded = await reqJson<{ session: PracticeSessionPublic }>(
      baseUrl,
      `/practice/sessions/${session1.id}`
    );
    assert.equal(reloaded.status, 200);
    assert.equal(reloaded.body.session.currentExerciseSubmitted, true);
    assert.equal(reloaded.body.session.attempts[0].submission.codeResponse, code1);

    // 4. Stale version on Edit & Retry triggers 409 Conflict
    const staleRetry = await reqJson<{ error: string }>(
      baseUrl,
      `/practice/sessions/${session1.id}/next`,
      {
        method: 'POST',
        body: JSON.stringify({
          retryCurrent: true,
          expectedVersion: 1, // stale
          clientRequestId: 'retry-stale',
        }),
      }
    );
    assert.equal(staleRetry.status, 409);

    // 5. Valid Edit & Retry unlocks editor without erasing attempt #1
    const unlocked = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${session1.id}/next`,
      {
        method: 'POST',
        body: JSON.stringify({
          retryCurrent: true,
          expectedVersion: reloaded.body.session.version,
          clientRequestId: 'retry-1',
        }),
      }
    );
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.session.currentExerciseSubmitted, false);
    assert.match(unlocked.body.session.currentExercise?.id ?? '', /-retry-2$/);
    assert.equal(unlocked.body.session.attempts.length, 1);

    // 6. Idempotent replay of retry-1 does not duplicate version increment
    const replayRetry = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${session1.id}/next`,
      {
        method: 'POST',
        body: JSON.stringify({
          retryCurrent: true,
          expectedVersion: unlocked.body.session.version,
          clientRequestId: 'retry-1',
        }),
      }
    );
    assert.equal(replayRetry.status, 200);
    assert.equal(replayRetry.body.idempotentReplay, true);
    assert.equal(replayRetry.body.session.version, unlocked.body.session.version);

    // 7. Request hint before submitting attempt #2 -> assistance provenance recorded!
    const hinted = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${session1.id}/hint`,
      {
        method: 'POST',
        body: JSON.stringify({
          requestWorkedSolution: false,
          expectedVersion: unlocked.body.session.version,
          clientRequestId: 'hint-retry-1',
        }),
      }
    );
    assert.equal(hinted.status, 200);
    assert.equal(hinted.body.session.currentAssistanceLevel, 'small_hint');

    const code2 = 'const secondAttempt = true;';
    const submitted2 = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${session1.id}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          submission: { codeResponse: code2 },
          expectedVersion: hinted.body.session.version,
          clientRequestId: 'sub-2',
        }),
      }
    );
    assert.equal(submitted2.status, 200);
    assert.equal(submitted2.body.session.attempts.length, 2);
    assert.equal(submitted2.body.session.attempts[0].assistanceLevel, 'independent');
    assert.equal(submitted2.body.session.attempts[1].assistanceLevel, 'small_hint');
  });
});

test('Hidden reference solutions and sandbox test harnesses NEVER leak across any learner-facing API endpoint', async () => {
  await withTestServer(async (baseUrl) => {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];

    // Enrich lesson with mock AI that returns referenceSolution and sandboxTestCode
    const enriched = await reqJson<Lesson>(baseUrl, '/lessons/enrich', {
      method: 'POST',
      body: JSON.stringify({
        pathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
      }),
    });
    assert.equal(enriched.status, 200);
    assert.equal(
      JSON.stringify(enriched.body).includes(SECRET_REF_SOL),
      false,
      'POST /lessons/enrich must strip referenceSolution'
    );
    assert.equal(
      JSON.stringify(enriched.body).includes(SECRET_TEST_CODE),
      false,
      'POST /lessons/enrich must strip sandboxTestCode'
    );
    assert.equal(
      enriched.body.exercises[0]?.targetSignature,
      '@app.get("/health")\nasync def health()'
    );

    // PUT /paths/:pathId must also strip secrets in response
    const putPath = await reqJson<LearningPath>(baseUrl, `/paths/${lp.id}`, {
      method: 'PUT',
      body: JSON.stringify({ title: lp.title }),
    });
    assert.equal(putPath.status, 200);
    assert.equal(JSON.stringify(putPath.body).includes(SECRET_REF_SOL), false);
    assert.equal(JSON.stringify(putPath.body).includes(SECRET_TEST_CODE), false);

    // GET /workspace after enrichment must not expose secrets
    const ws2 = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.equal(JSON.stringify(ws2.body.learningPaths).includes(SECRET_REF_SOL), false);
    assert.equal(JSON.stringify(ws2.body.learningPaths).includes(SECRET_TEST_CODE), false);

    // POST /practice/sessions + GET /practice/sessions/:id + POST /hint must strip secrets pre-submission
    const started = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      '/practice/sessions',
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: lp.id,
          moduleId: mod.id,
          lessonId: les.id,
          competencyId: mod.competencyIds[0],
          source: 'lesson_challenge',
          clientRequestId: 'sec-start-1',
        }),
      }
    );
    assert.equal(started.status, 201);
    assert.equal(JSON.stringify(started.body).includes(SECRET_REF_SOL), false);
    assert.equal(JSON.stringify(started.body).includes(SECRET_TEST_CODE), false);

    const fetched = await reqJson<{ session: PracticeSessionPublic }>(
      baseUrl,
      `/practice/sessions/${started.body.session.id}`
    );
    assert.equal(JSON.stringify(fetched.body).includes(SECRET_REF_SOL), false);
    assert.equal(JSON.stringify(fetched.body).includes(SECRET_TEST_CODE), false);

    const hinted = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${started.body.session.id}/hint`,
      {
        method: 'POST',
        body: JSON.stringify({
          requestWorkedSolution: false,
          expectedVersion: fetched.body.session.version,
          clientRequestId: 'sec-hint-1',
        }),
      }
    );
    assert.equal(hinted.status, 200);
    assert.equal(JSON.stringify(hinted.body).includes(SECRET_REF_SOL), false);
    assert.equal(JSON.stringify(hinted.body).includes(SECRET_TEST_CODE), false);
  });
});
