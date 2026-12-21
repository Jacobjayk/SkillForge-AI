import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type {
  Lesson,
  LearningPath,
  PracticeExerciseFull,
  PracticeSession,
  PracticeSessionActionResponse,
  PracticeSessionPublic,
  WorkspaceSnapshot,
} from '../../shared/types';
import { evaluatePracticeSubmission } from '../adaptive/practiceEvaluator';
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
              referenceSolution: `# ${SECRET_REF_SOL}\nfrom fastapi import FastAPI\n\napp = FastAPI()\n\n@app.get("/health")\nasync def health():\n    return {"status": "ok"}\n`,
              sandboxTestCode: `# ${SECRET_TEST_CODE}\nfrom solution import health\n\nasync def test_health_returns_ok():\n    assert await health() == {"status": "ok"}\n`,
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

const FORBIDDEN_PRE_SUBMIT_KEYS = new Set([
  'referenceSolution',
  'sandboxTestCode',
  'privateTestCases',
  'testCases',
  'correctOptionIds',
  'expectedNumericValue',
  'numericTolerance',
  'expectedAnswer',
  'rubricCriteria',
  'partialCreditGuidance',
  'partialCreditRules',
  'evaluationStrategy',
  'harnessCode',
  'referenceFiles',
  'patternFingerprint',
  'rubric',
  'expectedCriteria',
]);

function collectForbiddenHits(
  value: unknown,
  forbiddenKeys: Set<string>,
  forbiddenMarkers: string[],
  currentPath = 'root'
): string[] {
  const hits: string[] = [];
  if (typeof value === 'string') {
    for (const marker of forbiddenMarkers) {
      if (value.includes(marker)) {
        hits.push(`${currentPath} contains marker "${marker}"`);
      }
    }
    return hits;
  }
  if (!value || typeof value !== 'object') return hits;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      hits.push(
        ...collectForbiddenHits(item, forbiddenKeys, forbiddenMarkers, `${currentPath}[${idx}]`)
      );
    });
    return hits;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const childPath = `${currentPath}.${k}`;
    if (forbiddenKeys.has(k)) {
      hits.push(`forbidden key "${childPath}"`);
    }
    hits.push(...collectForbiddenHits(v, forbiddenKeys, forbiddenMarkers, childPath));
  }
  return hits;
}

test('Recursive serialization audit: NO forbidden answer/rubric/test fields or markers leak across any learner-facing API endpoint', async () => {
  await withTestServer(async (baseUrl) => {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.deepEqual(
      collectForbiddenHits(ws.body, FORBIDDEN_PRE_SUBMIT_KEYS, [SECRET_REF_SOL, SECRET_TEST_CODE], 'GET /workspace'),
      []
    );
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
    assert.deepEqual(
      collectForbiddenHits(
        enriched.body,
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'POST /lessons/enrich'
      ),
      []
    );
    assert.equal(
      enriched.body.exercises[0]?.targetSignature,
      '@app.get("/health")\nasync def health()'
    );
    assert.ok((enriched.body.exercises[0]?.visibleChecks?.length ?? 0) > 0);
    assert.ok((enriched.body.exercises[0]?.publicExamples?.length ?? 0) > 0);

    // PUT /paths/:pathId must also strip secrets in response
    const putPath = await reqJson<LearningPath>(baseUrl, `/paths/${lp.id}`, {
      method: 'PUT',
      body: JSON.stringify({ title: lp.title }),
    });
    assert.equal(putPath.status, 200);
    assert.deepEqual(
      collectForbiddenHits(
        putPath.body,
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'PUT /paths/:pathId'
      ),
      []
    );

    // GET /workspace & POST /workspace/reset must never expose forbidden fields
    const ws2 = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.deepEqual(
      collectForbiddenHits(
        { learningPaths: ws2.body.learningPaths, assessments: ws2.body.assessments },
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'GET /workspace (post-enrich)'
      ),
      []
    );

    // GET /labs/exercises must not expose harnessCode / referenceFiles
    const labsRes = await reqJson<{ exercises: unknown[] }>(baseUrl, '/labs/exercises');
    assert.equal(labsRes.status, 200);
    assert.deepEqual(
      collectForbiddenHits(labsRes.body.exercises, FORBIDDEN_PRE_SUBMIT_KEYS, [], 'GET /labs/exercises'),
      []
    );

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
    assert.deepEqual(
      collectForbiddenHits(
        started.body.session,
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'POST /practice/sessions'
      ),
      []
    );

    const fetched = await reqJson<{ session: PracticeSessionPublic }>(
      baseUrl,
      `/practice/sessions/${started.body.session.id}`
    );
    assert.deepEqual(
      collectForbiddenHits(
        fetched.body.session,
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'GET /practice/sessions/:id'
      ),
      []
    );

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
    assert.deepEqual(
      collectForbiddenHits(
        hinted.body.session,
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'POST /practice/sessions/:id/hint'
      ),
      []
    );

    // Even AFTER submission, private test harnesses, rubrics, expectedAnswer, correctOptionIds, and patternFingerprint must stay hidden
    const postSubmitForbidden = new Set([
      'sandboxTestCode',
      'privateTestCases',
      'testCases',
      'correctOptionIds',
      'expectedNumericValue',
      'numericTolerance',
      'expectedAnswer',
      'rubricCriteria',
      'partialCreditGuidance',
      'partialCreditRules',
      'evaluationStrategy',
    ]);
    const submitted = await reqJson<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${started.body.session.id}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          submission: { codeResponse: '@app.get("/health")\nasync def health():\n    return {"status": "ok"}' },
          expectedVersion: hinted.body.session.version,
          clientRequestId: 'sec-sub-1',
        }),
      }
    );
    assert.equal(submitted.status, 200);
    assert.deepEqual(
      collectForbiddenHits(
        submitted.body.session,
        postSubmitForbidden,
        [SECRET_TEST_CODE],
        'POST /practice/sessions/:id/submit'
      ),
      []
    );
    assert.equal(
      'patternFingerprint' in
        (submitted.body.session.currentExercise as unknown as Record<string, unknown>),
      false
    );

    // POST /workspace/reset must also sanitize paths and assessments
    const resetRes = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace/reset', {
      method: 'POST',
    });
    assert.equal(resetRes.status, 200);
    assert.deepEqual(
      collectForbiddenHits(
        { learningPaths: resetRes.body.learningPaths, assessments: resetRes.body.assessments },
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'POST /workspace/reset'
      ),
      []
    );

    // PATCH /api/paths/:pathId with sanitized milestones preserves server-private correctOptionIds / referenceSolution
    const enrichedTargetMod = enriched.body.id;
    assert.ok(enrichedTargetMod);
    const wsBeforePatch = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    const sanitizedPathForPatch = wsBeforePatch.body.learningPaths.find((p) => p.id === lp.id)!;
    const patched = await reqJson<LearningPath>(baseUrl, `/paths/${lp.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        approve: true,
        milestones: sanitizedPathForPatch.milestones,
      }),
    });
    assert.equal(patched.status, 200);
    assert.deepEqual(
      collectForbiddenHits(
        patched.body,
        FORBIDDEN_PRE_SUBMIT_KEYS,
        [SECRET_REF_SOL, SECRET_TEST_CODE],
        'PUT /paths/:pathId'
      ),
      []
    );

    const postPatchSession = await reqJson<PracticeSessionActionResponse>(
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
          clientRequestId: 'post-patch-start-1',
        }),
      }
    );
    assert.ok(postPatchSession.status === 200 || postPatchSession.status === 201);
  });
});

test('POST /lessons/enrich abandoning an unsubmitted session does not leave GET /practice/sessions stuck on a 0-attempt abandoned stub', async () => {
  await withTestServer(async (baseUrl) => {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];

    const preSession = await reqJson<PracticeSessionActionResponse>(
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
          clientRequestId: 'pre-enrich-stub-1',
        }),
      }
    );
    assert.ok(preSession.status === 200 || preSession.status === 201);

    const enriched = await reqJson<Lesson>(baseUrl, '/lessons/enrich', {
      method: 'POST',
      body: JSON.stringify({
        pathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
      }),
    });
    assert.equal(enriched.status, 200);

    const listAfter = await reqJson<{ sessions: PracticeSessionPublic[] }>(
      baseUrl,
      `/practice/sessions?learningPathId=${encodeURIComponent(lp.id)}&moduleId=${encodeURIComponent(mod.id)}&lessonId=${encodeURIComponent(les.id)}`
    );
    assert.equal(listAfter.status, 200);
    assert.equal(
      listAfter.body.sessions.some(
        (s) => s.status === 'abandoned' && s.attempts.length === 0
      ),
      false
    );

    const restarted = await reqJson<PracticeSessionActionResponse>(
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
          clientRequestId: 'post-enrich-fresh-1',
        }),
      }
    );
    assert.ok(restarted.status === 200 || restarted.status === 201);
    assert.equal(restarted.body.session.status, 'active');
    assert.equal(restarted.body.session.currentExerciseSubmitted, false);
  });
});

test('POST /labs/quick-run executes FastAPI code against public HTTP fixtures without hanging on __main__ uvicorn.run', async () => {
  await withTestServer(async (baseUrl) => {
    const runtimesRes = await reqJson<{
      runtimes: Record<string, boolean>;
      runtimeCapabilities: Record<string, { supported: boolean; version: string | null }>;
    }>(baseUrl, '/labs/runtimes');
    assert.equal(runtimesRes.status, 200);
    if (!runtimesRes.body.runtimes.python) {
      return;
    }

    const validFastApiCode = `from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI()

class GreetingResponse(BaseModel):
    message: str

@app.get("/greet/{name}", response_model=GreetingResponse)
def greet(name: str):
    return {"message": f"Hello, {name}!"}

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8000)
`;

    // 1. Zero fixtures -> smoke run reports executed_no_tests (never passed: true) and prints registered routes
    const smokeRes = await reqJson<{
      status: string;
      passed: boolean;
      executed: boolean;
      stdout: string;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: validFastApiCode,
        executionId: 'qrun-smoke-1',
      }),
    });
    assert.equal(smokeRes.status, 200);
    assert.equal(smokeRes.body.executed, true);
    assert.equal(smokeRes.body.passed, false);
    assert.equal(smokeRes.body.status, 'executed_no_tests');
    assert.match(smokeRes.body.stdout, /\/greet\/\{name\}/);

    // 2. Public HTTP fixture passes when endpoint interpolates f-string properly
    const passRes = await reqJson<{
      status: string;
      passed: boolean;
      executed: boolean;
      passedTests: number;
      totalTests: number;
      stdout: string;
      testResults: Array<{
        passed: boolean;
        input?: string;
        expected?: string;
        actual?: string;
      }>;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: validFastApiCode,
        executionId: 'qrun-pass-1',
        fixtures: [
          {
            id: 'fx-1',
            name: 'Greets Alice',
            input: 'GET /greet/Alice',
            expectedOutput: '{"message": "Hello, Alice!"}',
          },
        ],
      }),
    });
    assert.equal(passRes.status, 200);
    assert.equal(passRes.body.status, 'passed');
    assert.equal(passRes.body.passed, true);
    assert.equal(passRes.body.executed, true);
    assert.equal(passRes.body.passedTests, 1);
    assert.equal(passRes.body.totalTests, 1);
    assert.equal(passRes.body.testResults[0]?.passed, true);
    assert.equal(passRes.body.testResults[0]?.input, 'GET /greet/Alice');
    assert.equal(passRes.body.testResults[0]?.expected, '{"message": "Hello, Alice!"}');
    assert.deepEqual(JSON.parse(passRes.body.testResults[0]?.actual ?? '{}'), {
      message: 'Hello, Alice!',
    });

    // 3. Buggy non-f-string implementation fails the HTTP fixture cleanly
    const buggyCode = validFastApiCode.replace('f"Hello, {name}!"', '"Hello, {name}!"');
    const failRes = await reqJson<{
      status: string;
      passed: boolean;
      failedTests: number;
      testResults: Array<{
        passed: boolean;
        input?: string;
        expected?: string;
        actual?: string;
      }>;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: buggyCode,
        executionId: 'qrun-fail-1',
        fixtures: [
          {
            id: 'fx-1',
            name: 'Greets Alice',
            input: 'GET /greet/Alice',
            expectedOutput: '{"message": "Hello, Alice!"}',
          },
        ],
      }),
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.body.status, 'failed');
    assert.equal(failRes.body.passed, false);
    assert.equal(failRes.body.failedTests, 1);
    assert.equal(failRes.body.testResults[0]?.passed, false);
    assert.equal(failRes.body.testResults[0]?.input, 'GET /greet/Alice');
    assert.equal(failRes.body.testResults[0]?.expected, '{"message": "Hello, Alice!"}');
    assert.deepEqual(JSON.parse(failRes.body.testResults[0]?.actual ?? '{}'), {
      message: 'Hello, {name}!',
    });

    // 4. Syntax error maps to compilation_error with compilationError populated
    const syntaxRes = await reqJson<{
      status: string;
      passed: boolean;
      compilationError?: string;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: 'def broken(:\n    pass\n',
        executionId: 'qrun-syntax-1',
      }),
    });
    assert.equal(syntaxRes.status, 200);
    assert.equal(syntaxRes.body.status, 'compilation_error');
    assert.equal(syntaxRes.body.passed, false);
    assert.ok(syntaxRes.body.compilationError && syntaxRes.body.compilationError.includes('SyntaxError'));

    // 5. Natural-language HTTP fixtures & status_code=200, json={...} expectations (Lesson 3 regression)
    const helloCode = `from fastapi import FastAPI

app = FastAPI()

@app.get("/hello")
def hello():
    return {"message": "Hello, World!"}
`;
    const helloPassRes = await reqJson<{
      status: string;
      passed: boolean;
      passedTests: number;
      totalTests: number;
      stderr: string;
      unavailableReason?: string;
      limitationNote?: string;
      testResults: Array<{
        passed: boolean;
        input?: string;
        expected?: string;
        actual?: string;
      }>;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: helloCode,
        executionId: 'qrun-hello-pass',
        fixtures: [
          {
            id: 'chk-1',
            name: 'Calling the endpoint returns the greeting JSON.',
            input: 'GET request to /hello',
            expectedOutput: '{"message": "Hello, World!"}',
          },
          {
            id: 'chk-2',
            name: 'Test client confirms correct status and payload.',
            input: 'GET request to /hello using TestClient',
            expectedOutput: 'status_code=200, json={"message": "Hello, World!"}',
          },
        ],
      }),
    });
    assert.equal(helloPassRes.status, 200);
    assert.equal(helloPassRes.body.status, 'passed');
    assert.equal(helloPassRes.body.passed, true);
    assert.equal(helloPassRes.body.unavailableReason, undefined);
    assert.equal(String(helloPassRes.body.limitationNote ?? '').includes('No container daemon'), false);
    if (helloPassRes.body.limitationNote !== undefined) {
      assert.match(helloPassRes.body.limitationNote, /not production-safe/i);
    }
    assert.equal(helloPassRes.body.stderr.trim(), '');
    assert.equal(helloPassRes.body.passedTests, 2);
    assert.equal(helloPassRes.body.totalTests, 2);
    assert.equal(helloPassRes.body.testResults[0]?.passed, true);
    assert.equal(helloPassRes.body.testResults[1]?.passed, true);
    assert.equal(
      helloPassRes.body.testResults[1]?.expected,
      'status_code=200, json={"message": "Hello, World!"}'
    );
    assert.match(helloPassRes.body.testResults[1]?.actual ?? '', /status_code=200/);

    // Buggy /hello payload fails status_code + json comparison with clear actual output
    const helloFailRes = await reqJson<{
      status: string;
      passed: boolean;
      failedTests: number;
      testResults: Array<{
        passed: boolean;
        expected?: string;
        actual?: string;
      }>;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: helloCode.replace('Hello, World!', 'Wrong Greeting'),
        executionId: 'qrun-hello-fail',
        fixtures: [
          {
            id: 'chk-2',
            name: 'Test client confirms correct status and payload.',
            input: 'GET request to /hello using TestClient',
            expectedOutput: 'status_code=200, json={"message": "Hello, World!"}',
          },
        ],
      }),
    });
    assert.equal(helloFailRes.status, 200);
    assert.equal(helloFailRes.body.status, 'failed');
    assert.equal(helloFailRes.body.passed, false);
    assert.equal(helloFailRes.body.failedTests, 1);
    assert.equal(helloFailRes.body.testResults[0]?.passed, false);
    assert.match(helloFailRes.body.testResults[0]?.actual ?? '', /Wrong Greeting/);
  });
});

test('POST /lessons/enrich with mode: "simplified" preserves original lesson content, keeps active sessions, and caches simplifiedVersion', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-simplify-cache-');
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  process.env.SKILLFORGE_DATA_DIR = dataDir;
  let aiCallCount = 0;

  const mockSimplifyAi = {
    models: {
      generateContent: async () => {
        aiCallCount += 1;
        return {
          text: JSON.stringify({
            motivation: 'Think of @app.get("/health") like a simple open/closed shop sign.',
            conceptualExplanation:
              'When someone visits `/health`, FastAPI runs the function and sends back JSON.\n\n- **@app.get**: connects a URL to a function.',
            internalMechanics: '1. Visitor sends GET /health. 2. Function returns dict.',
            summary: 'Simple shop-sign summary.',
          }),
        };
      },
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ lessonEnrichAiClient: mockSimplifyAi }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const origMotivation = les.motivation;
    const origExplanation = les.conceptualExplanation;

    // Start an active unsubmitted session first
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
          clientRequestId: 'simp-pre-sess-1',
        }),
      }
    );
    assert.ok(started.status === 200 || started.status === 201);
    const activeSessId = started.body.session.id;

    // 1. Simplify mode saves simplifiedVersion without touching original explanation or active session
    const sim1 = await reqJson<Lesson>(baseUrl, '/lessons/enrich', {
      method: 'POST',
      body: JSON.stringify({
        pathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        mode: 'simplified',
      }),
    });
    assert.equal(sim1.status, 200);
    assert.equal(aiCallCount, 1);
    assert.equal(sim1.body.motivation, origMotivation);
    assert.equal(sim1.body.conceptualExplanation, origExplanation);
    assert.ok(sim1.body.simplifiedVersion);
    assert.match(sim1.body.simplifiedVersion?.motivation ?? '', /shop sign/);

    // Verify active session was NOT abandoned
    const sessCheck = await reqJson<{ session: PracticeSessionPublic }>(
      baseUrl,
      `/practice/sessions/${encodeURIComponent(activeSessId)}`
    );
    assert.equal(sessCheck.status, 200);
    assert.equal(sessCheck.body.session.status, 'active');

    // 2. Calling simplify again returns cached simplifiedVersion without another AI call
    const sim2 = await reqJson<Lesson>(baseUrl, '/lessons/enrich', {
      method: 'POST',
      body: JSON.stringify({
        pathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        mode: 'simplified',
      }),
    });
    assert.equal(sim2.status, 200);
    assert.equal(aiCallCount, 1);
    assert.equal(
      sim2.body.simplifiedVersion?.motivation,
      sim1.body.simplifiedVersion?.motivation
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    if (prevDataDir === undefined) delete process.env.SKILLFORGE_DATA_DIR;
    else process.env.SKILLFORGE_DATA_DIR = prevDataDir;
    cleanup();
  }
});

test('FastAPI Initialize instance challenge: Run evaluates main.py public checks cleanly and Submit grades authoritatively', async () => {
  const { detectRuntimeCapabilities, resolvePythonInterpreter } = await import(
    '../labs/exercises'
  );
  const { execFileSync } = await import('node:child_process');
  const pythonCaps = detectRuntimeCapabilities().python;
  let hasFastApi = false;
  if (pythonCaps.supported) {
    try {
      const py = resolvePythonInterpreter();
      if (py.ok) {
        execFileSync(py.cmd, [...py.prefixArgs, '-c', 'import fastapi, httpx'], {
          stdio: 'ignore',
        });
        hasFastApi = true;
      }
    } catch {
      hasFastApi = false;
    }
  }

  const validCode = [
    'from fastapi import FastAPI',
    '',
    'app = FastAPI(',
    '    title="Text-Image Generator"',
    ')',
  ].join('\n');

  const fastApiExercise: PracticeExerciseFull = {
    id: 'ex-fastapi-init-repro',
    mode: 'application',
    difficulty: 'Developing',
    format: 'code_writing',
    title: 'Initialize the Root FastAPI Application Object',
    prompt: "Set up the root FastAPI application instance within a provided 'main.py' layout.",
    instructions: [
      'The import statement exactly matches: from fastapi import FastAPI',
      "The variable name is globally assigned as 'app'",
      'The FastAPI() constructor is called without any syntax errors',
      "The app.title attribute returns the exact text: 'Text-Image Generator'",
    ],
    estimatedMinutes: 5,
    targetCompetencyId: 'comp-fastapi-101',
    targetCompetencyCode: 'FASTAPI-101',
    targetCompetencyTitle: 'FastAPI Fundamentals',
    selectionRationale: 'FastAPI regression check',
    patternFingerprint: 'fastapi-init-repro',
    codeLanguage: 'python',
    entryFileName: 'main.py',
    targetSignature: 'main.py exports variable: app (FastAPI)',
    visibleChecks: [
      {
        id: 'ex-chk-1',
        label: 'A script that inspects the title attribute of the app instance.',
        input: 'import main; print(main.app.title)',
        expectedOutput: 'Text-Image Generator',
      },
      {
        id: 'ex-chk-2',
        label: 'Checking that the instance is specifically of the FastAPI type.',
        input: 'import main; print(type(main.app).__name__)',
        expectedOutput: 'FastAPI',
      },
    ],
    starterCode:
      '# TODO: Import FastAPI from fastapi\n# TODO: Create an object assigned to app',
    hints: [],
    expectedAnswer: validCode,
    referenceSolution: validCode,
    sandboxTestCode: [
      'import pytest',
      'import main',
      'from fastapi.testclient import TestClient',
      'tests = [',
      '    (lambda: getattr(main, "app", None) is None, "ensure the main module contains the variable \'app\'"),',
      '    (lambda: not isinstance(main.app, __import__("fastapi").FastAPI), "ensure the \'app\' variable is of type FastAPI"),',
      '    (lambda: main.app.title != "Text-Image Generator", f"ensure the title is set. Current value: \'{main.app.title}\'"),',
      ']',
      'def test_app_initialization():',
      '    for check, desc in tests:',
      '        assert not check(), desc',
      '    with TestClient(main.app) as client:',
      '        response = client.get("/")',
      '        assert response.status_code == 404',
    ].join('\n'),
    rubricCriteria: [
      { id: 'c1', description: 'Import FastAPI', weight: 25, requiredForFullCredit: true },
      { id: 'c2', description: 'Assign app', weight: 25, requiredForFullCredit: true },
      { id: 'c3', description: 'Valid constructor', weight: 25, requiredForFullCredit: true },
      { id: 'c4', description: 'Set exact title', weight: 25, requiredForFullCredit: true },
    ],
    partialCreditGuidance: 'Partial credit when partially accurate.',
    explanation: 'Evaluates FastAPI app setup.',
    generatedByModel: 'test',
    generatedAt: '2026-12-15T00:00:00Z',
  };

  // 1. Live Run & Submit checks when Python + FastAPI are installed
  if (hasFastApi) {
    await withTestServer(async (baseUrl) => {
      const publicChecks = [
        {
          id: 'ex-chk-1',
          name: 'Inspect app.title',
          input: 'import main; print(main.app.title)',
          expectedOutput: 'Text-Image Generator',
        },
        {
          id: 'ex-chk-2',
          name: 'Inspect FastAPI type name',
          input: 'import main; print(type(main.app).__name__)',
          expectedOutput: 'FastAPI',
        },
      ];

      // Run with valid solution passes both public inspection checks
      const runPass = await reqJson<{
        status: string;
        passed: boolean;
        executed: boolean;
        passedTests: number;
        totalTests: number;
        limitationNote?: string;
        testResults: Array<{ passed: boolean; expected?: string; actual?: string }>;
      }>(baseUrl, '/labs/quick-run', {
        method: 'POST',
        body: JSON.stringify({
          language: 'python',
          entryFileName: 'main.py',
          code: validCode,
          fixtures: publicChecks,
        }),
      });
      assert.equal(runPass.status, 200);
      assert.equal(runPass.body.status, 'passed');
      assert.equal(runPass.body.passed, true);
      assert.equal(runPass.body.executed, true);
      assert.equal(runPass.body.passedTests, 2);
      assert.equal(runPass.body.totalTests, 2);
      assert.equal(String(runPass.body.limitationNote ?? '').includes('No container daemon'), false);
      if (runPass.body.limitationNote !== undefined) {
        assert.match(runPass.body.limitationNote, /not production-safe/i);
      }
      assert.equal(runPass.body.testResults[0]?.actual, 'Text-Image Generator');
      assert.equal(runPass.body.testResults[1]?.actual, 'FastAPI');

      // Run with wrong title fails check 1 while passing check 2
      const runWrongTitle = await reqJson<{
        status: string;
        passed: boolean;
        passedTests: number;
        totalTests: number;
        testResults: Array<{ passed: boolean; actual?: string }>;
      }>(baseUrl, '/labs/quick-run', {
        method: 'POST',
        body: JSON.stringify({
          language: 'python',
          entryFileName: 'main.py',
          code: 'from fastapi import FastAPI\napp = FastAPI(title="Other")\n',
          fixtures: publicChecks,
        }),
      });
      assert.equal(runWrongTitle.status, 200);
      assert.equal(runWrongTitle.body.passed, false);
      assert.equal(runWrongTitle.body.testResults[0]?.passed, false);
      assert.equal(runWrongTitle.body.testResults[0]?.actual, 'Other');
      assert.equal(runWrongTitle.body.testResults[1]?.passed, true);
    });

    // Submit authoritative grading: valid solution passes
    const submitPass = await evaluatePracticeSubmission({
      exercise: fastApiExercise,
      submission: { codeResponse: validCode },
      attemptId: 'att-fastapi-pass',
      subject: 'FastAPI',
    });
    assert.equal(submitPass.passed, true);
    assert.equal(submitPass.outcome, 'correct');
    assert.equal(submitPass.scorePercent, 100);
    assert.equal(submitPass.verificationMethod, 'sandbox_execution');
    assert.equal(submitPass.sandboxSummary?.passedTests, 1);

    // Submit missing app fails with clear assertion reason
    const submitMissingApp = await evaluatePracticeSubmission({
      exercise: fastApiExercise,
      submission: { codeResponse: 'from fastapi import FastAPI\nother = FastAPI()\n' },
      attemptId: 'att-fastapi-missing-app',
      subject: 'FastAPI',
    });
    assert.equal(submitMissingApp.passed, false);
    assert.equal(submitMissingApp.outcome, 'incorrect');
    assert.match(
      `${submitMissingApp.criterionResults[0]?.feedback ?? ''} ${submitMissingApp.reasoningGaps.join(' ')} ${submitMissingApp.sandboxSummary?.stderr ?? ''}`,
      /(?:contains the variable 'app'|has no attribute 'app')/i
    );

    // Submit wrong title fails with clear assertion reason
    const submitWrongTitle = await evaluatePracticeSubmission({
      exercise: fastApiExercise,
      submission: {
        codeResponse: 'from fastapi import FastAPI\napp = FastAPI(title="Wrong")\n',
      },
      attemptId: 'att-fastapi-wrong-title',
      subject: 'FastAPI',
    });
    assert.equal(submitWrongTitle.passed, false);
    assert.match(
      submitWrongTitle.criterionResults[0]?.feedback ?? '',
      /ensure the title is set/i
    );

    // Submit wrong import fails cleanly rather than passing
    const submitWrongImport = await evaluatePracticeSubmission({
      exercise: fastApiExercise,
      submission: {
        codeResponse: 'class FastAPI:\n    def __init__(self, title=""): self.title = title\napp = FastAPI(title="Text-Image Generator")\n',
      },
      attemptId: 'att-fastapi-wrong-type',
      subject: 'FastAPI',
    });
    assert.equal(submitWrongImport.passed, false);
    assert.match(
      submitWrongImport.criterionResults[0]?.feedback ?? '',
      /type FastAPI/i
    );
  }

  // 2. Harness security defect is never misreported as learner security violation
  const mockFallbackAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'correct',
          scorePercent: 95,
          feedbackSummary: 'Static review: code matches requirements.',
          criterionResults: [
            {
              criterionId: 'c1',
              description: 'Import FastAPI',
              met: 'full',
              scorePercent: 100,
              feedback: 'Good.',
            },
          ],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: [],
        }),
      }),
    },
  };
  const harnessBlockedEval = await evaluatePracticeSubmission({
    exercise: {
      ...fastApiExercise,
      sandboxTestCode: 'assert eval("1+1") == 2\n',
    },
    submission: { codeResponse: validCode },
    attemptId: 'att-harness-infra-block',
    subject: 'FastAPI',
    client: mockFallbackAi,
  });
  assert.equal(harnessBlockedEval.verificationMethod, 'ai_advisory_unexecuted');
  assert.equal(harnessBlockedEval.sandboxSummary?.status, 'security_blocked');
  assert.doesNotMatch(
    harnessBlockedEval.feedbackSummary,
    /Sandbox blocked execution for security policy reasons/i
  );
});

test('POST /labs/quick-run with practiceSessionId executes private session harness cleanly without leaking secrets or mutating attempts', async () => {
  const { detectRuntimeCapabilities, resolvePythonInterpreter } = await import(
    '../labs/exercises'
  );
  const { execFileSync } = await import('node:child_process');
  if (!detectRuntimeCapabilities().python.supported) return;
  let hasFastApi = false;
  try {
    const py = resolvePythonInterpreter();
    if (py.ok) {
      execFileSync(py.cmd, [...py.prefixArgs, '-c', 'import fastapi, httpx'], {
        stdio: 'ignore',
      });
      hasFastApi = true;
    }
  } catch {
    hasFastApi = false;
  }
  if (!hasFastApi) return;

  const { resolveRepositoryForLearner } = await import('../data/repositoryFactory');
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-quickrun-session-');
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  process.env.SKILLFORGE_DATA_DIR = dataDir;

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({}));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api`;

  try {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.equal(ws.status, 200);
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const compId = mod.competencyIds[0];

    const repo = resolveRepositoryForLearner(undefined, process.env);
    const sessionId = 'prac-hello-quickrun-repro';
    const sessionExercise: PracticeExerciseFull = {
      id: 'ex-hello-quickrun-repro',
      mode: 'application',
      difficulty: 'Developing',
      format: 'debugging',
      title: 'Define GET /hello route',
      prompt: 'Implement a FastAPI GET endpoint at "/hello" that returns {"message": "Hello, World!"}.',
      instructions: ['Returns JSON {"message": "Hello, World!"}', 'Responds with HTTP 200'],
      estimatedMinutes: 5,
      targetCompetencyId: compId,
      targetCompetencyCode: 'FASTAPI-101',
      targetCompetencyTitle: 'FastAPI Fundamentals',
      selectionRationale: 'Regression test for client.get/response.status_code public examples',
      patternFingerprint: 'hello-quickrun-repro',
      codeLanguage: 'python',
      targetSignature: 'def hello() -> dict:',
      expectedExamples: [
        { input: 'client.get("/hello")', output: '{"message": "Hello, World!"}' },
        { input: 'response.status_code', output: '200' },
      ],
      visibleChecks: [
        {
          id: 'ex-chk-1',
          label: 'The endpoint returns the greeting.',
          input: 'client.get("/hello")',
          expectedOutput: '{"message": "Hello, World!"}',
        },
      ],
      starterCode: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/hello")\nasync def hello():\n    pass\n',
      hints: [],
      expectedAnswer: SECRET_REF_SOL,
      referenceSolution: SECRET_REF_SOL,
      sandboxTestCode: [
        'from fastapi.testclient import TestClient',
        'from solution import app',
        `# ${SECRET_TEST_CODE}`,
        'client = TestClient(app)',
        'response = client.get("/hello")',
        'assert response.status_code == 200',
        'assert response.json() == {"message": "Hello, World!"}, "Expected greeting payload"',
      ].join('\n'),
      rubricCriteria: [{ id: 'c1', description: 'GET /hello', weight: 100, requiredForFullCredit: true }],
      partialCreditGuidance: 'Partial credit.',
      explanation: 'Evaluates GET /hello.',
      generatedByModel: 'test',
      generatedAt: '2026-12-15T00:00:00Z',
    };

    const sessionRecord: PracticeSession = {
      id: sessionId,
      userId: 'default-user',
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: les.id,
      competencyId: compId,
      competencyCode: 'FASTAPI-101',
      competencyTitle: 'FastAPI Fundamentals',
      subject: 'FastAPI',
      instructionalFormat: 'applied_case_and_analysis',
      status: 'active',
      currentMode: 'application',
      currentDifficulty: 'Developing',
      currentAssistanceLevel: 'independent',
      currentHintIndex: 0,
      workedSolutionRevealedForCurrent: false,
      currentExerciseSubmitted: false,
      currentExercise: sessionExercise,
      attempts: [],
      recentFingerprints: [],
      version: 1,
      processedRequestIds: [],
      createdAt: '2026-12-15T00:00:00Z',
      updatedAt: '2026-12-15T00:00:00Z',
    };
    await repo.createPracticeSession(sessionRecord);

    // 1. Valid solution passes cleanly without NameError on client
    const passRes = await reqJson<{
      status: string;
      passed: boolean;
      executed: boolean;
      passedTests: number;
      totalTests: number;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        practiceSessionId: sessionId,
        code: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/hello")\nasync def hello():\n    return {"message": "Hello, World!"}\n',
      }),
    });
    assert.equal(passRes.status, 200);
    assert.equal(passRes.body.status, 'passed');
    assert.equal(passRes.body.passed, true);
    assert.equal(passRes.body.executed, true);
    assert.equal(passRes.body.passedTests, 1);
    assert.equal(passRes.body.totalTests, 1);

    // 2. Wrong solution fails cleanly as 'failed' (1 test) and NEVER leaks harness or reference secrets
    const failRes = await reqJson<{
      status: string;
      passed: boolean;
      passedTests: number;
      totalTests: number;
      testResults: Array<{ message?: string }>;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        practiceSessionId: sessionId,
        code: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/hello")\nasync def hello():\n    return {"message": "Bye"}\n',
      }),
    });
    assert.equal(failRes.status, 200);
    assert.equal(failRes.body.status, 'failed');
    assert.equal(failRes.body.passed, false);
    assert.equal(failRes.body.totalTests, 1);
    const rawFailJson = JSON.stringify(failRes.body);
    assert.equal(rawFailJson.includes(SECRET_TEST_CODE), false);
    assert.equal(rawFailJson.includes(SECRET_REF_SOL), false);
    assert.equal(rawFailJson.includes('TestClient'), false);
    assert.equal(rawFailJson.includes("name 'client' is not defined"), false);
    assert.match(failRes.body.testResults[0]?.message ?? '', /Expected greeting payload/);

    // 3. Learner attempts to use prohibited dynamic execution remain blocked even with trusted harness
    for (const payloadCode of [
      'x = eval("1+1")\n',
      'exec("x = 1")\n',
      'c = compile("1", "", "eval")\n',
      'fastapi = __import__("fastapi")\napp = fastapi.FastAPI()\n',
    ]) {
      const secRes = await reqJson<{
        status: string;
        passed: boolean;
        executed: boolean;
        unsupportedReason?: string;
        stderr: string;
      }>(baseUrl, '/labs/quick-run', {
        method: 'POST',
        body: JSON.stringify({
          language: 'python',
          practiceSessionId: sessionId,
          code: payloadCode,
        }),
      });
      assert.equal(secRes.status, 200);
      assert.equal(secRes.body.passed, false);
      assert.equal(secRes.body.executed, false);
      assert.equal(secRes.body.status, 'security_blocked');
      assert.match(
        `${secRes.body.unsupportedReason ?? ''} ${secRes.body.stderr}`,
        /\[solution\.py\].*Dynamic code execution primitives are blocked in sandbox/i
      );
    }

    // 4. Formative quick-run must NOT mutate session attempts, submission state, or competency evidence
    const afterSession = await repo.getPracticeSession(sessionId);
    assert.equal(afterSession?.attempts.length, 0);
    assert.equal(afterSession?.currentExerciseSubmitted, false);
    const wsAfter = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.equal(wsAfter.status, 200);
    assert.equal(wsAfter.body.competencyEvidence.length, ws.body.competencyEvidence.length);

    // 5. Stateless quick-run on invalid Python syntax redacts internal __harness__ frames
    const statelessErrRes = await reqJson<{
      status: string;
      stderr: string;
      compilationError?: string;
    }>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        language: 'python',
        code: 'curl http://localhost:8000/hello\n',
      }),
    });
    assert.equal(statelessErrRes.status, 200);
    assert.equal(statelessErrRes.body.status, 'compilation_error');
    const combinedErr = `${statelessErrRes.body.compilationError ?? ''}\n${statelessErrRes.body.stderr}`;
    assert.equal(combinedErr.includes('__harness__.py'), false);
    assert.equal(combinedErr.includes('importlib.import_module'), false);
    assert.match(combinedErr, /Private test harness frame \(source redacted\)/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    if (prevDataDir === undefined) delete process.env.SKILLFORGE_DATA_DIR;
    else process.env.SKILLFORGE_DATA_DIR = prevDataDir;
    cleanup();
  }
});

test('POST /lessons/enrich deduplicates concurrent in-flight standard requests for the same lesson', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-enrich-dedupe-');
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  process.env.SKILLFORGE_DATA_DIR = dataDir;
  let structuredCallCount = 0;

  const mockStandardAi = {
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          return { text: '' };
        }
        structuredCallCount += 1;
        await new Promise((r) => setTimeout(r, 80));
        return {
          text: JSON.stringify({
            motivation: 'Direct motivation for building the health route.',
            problemSolved: 'Lets callers check service readiness before routing traffic.',
            relationToPrevious: 'Builds on basic Python modules to expose HTTP routes.',
            conceptualExplanation:
              'FastAPI routes connect URL paths to Python handler functions.\n\n- **@app.get**: binds HTTP GET.',
            internalMechanics: '1. Match route. 2. Run handler. 3. Serialize dict.',
            whenToUse: 'Add to every web service.',
            commonMistakes: ['Forgetting @app.get leaves the function unregistered.'],
            practicalApplications: ['Container health probes query /health.'],
            tradeoffsAndAlternatives: [
              {
                approach: 'FastAPI route',
                pros: 'Typed JSON serialization out of the box',
                cons: 'Requires ASGI server process',
                whenToUse: 'HTTP JSON services',
              },
            ],
            diagram: {
              title: 'Health Check Flow',
              nodes: [
                { id: 'n1', label: 'Client', role: 'Requests GET /health' },
                { id: 'n2', label: 'FastAPI', role: 'Returns JSON' },
              ],
              edges: [{ from: 'n1', to: 'n2', label: 'GET' }],
            },
            codeExamples: [
              {
                title: 'Minimal Health Route',
                language: 'python',
                code: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/health")\ndef health():\n    return {"status": "ok"}',
                explanation: 'Returns JSON status.',
                engineeringContext: 'FastAPI basics',
              },
            ],
            practicalDemonstration: 'Run uvicorn and inspect GET /health.',
            summary: 'Define routes cleanly with @app.get decorators.',
            acceptanceCriteria: ['GET /health returns {"status": "ok"}'],
            exercises: [
              {
                id: 'ex-dedupe-1',
                title: 'Build health endpoint',
                type: 'guided',
                prompt: 'Return {"status": "ok"} from health().',
                starterCode:
                  'def health() -> dict:\n    # TODO: return status ok\n    pass\n',
                language: 'python',
                targetSignature: 'def health() -> dict:',
                expectedExamples: [{ input: 'GET /health', output: '{"status": "ok"}' }],
                hints: ['Return a dict with key "status" and value "ok".'],
                acceptanceCriteria: ['health() returns {"status": "ok"}'],
                referenceSolution: 'def health() -> dict:\n    return {"status": "ok"}\n',
                sandboxTestCode: 'assert health() == {"status": "ok"}',
              },
            ],
          }),
        };
      },
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ lessonEnrichAiClient: mockStandardAi }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;

  try {
    const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];

    const payload = JSON.stringify({
      pathId: lp.id,
      moduleId: mod.id,
      lessonId: les.id,
      mode: 'standard',
    });

    const [r1, r2, r3] = await Promise.all([
      reqJson<Lesson>(baseUrl, '/lessons/enrich', { method: 'POST', body: payload }),
      reqJson<Lesson>(baseUrl, '/lessons/enrich', { method: 'POST', body: payload }),
      reqJson<Lesson>(baseUrl, '/lessons/enrich', { method: 'POST', body: payload }),
    ]);

    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r3.status, 200);
    assert.equal(structuredCallCount, 1);
    assert.equal(r1.body.motivation, 'Direct motivation for building the health route.');
    assert.equal(r2.body.motivation, r1.body.motivation);
    assert.equal(r3.body.motivation, r1.body.motivation);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    if (prevDataDir === undefined) delete process.env.SKILLFORGE_DATA_DIR;
    else process.env.SKILLFORGE_DATA_DIR = prevDataDir;
    cleanup();
  }
});
