import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type {
  PracticeExercisePublic,
  PracticeSessionActionResponse,
  WorkspaceSnapshot,
} from '../../shared/types';
import type { CodeExecutionResult } from '../../shared/executionContract';
import { buildPublicExecutionRequest } from '../../src/execution/challengeExecutionClient';
import { createApiRouter } from './api';
import { createIsolatedTestDataDir } from './testDataDir';

async function withIntegrityServer(
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const { dataDir, cleanup } = createIsolatedTestDataDir(
    'skillforge-browser-exec-integrity-'
  );
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  process.env.SKILLFORGE_DATA_DIR = dataDir;

  const mockPracticeAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'incorrect',
          scorePercent: 20,
          feedbackSummary: 'Server evaluation found the submitted logic incorrect.',
          criterionResults: [
            {
              criterionId: 'crit-1',
              description: 'Implements expected solution',
              met: 'missed',
              scorePercent: 20,
              feedback: 'Did not satisfy server verification.',
            },
          ],
          reasoningGaps: ['Returned incorrect value.'],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Fix the logic and resubmit.'],
        }),
      }),
    },
  };

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({ practiceAiClient: mockPracticeAi }));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };

  try {
    await run(`http://127.0.0.1:${addr.port}/api`);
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

async function jsonReq<T>(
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

test('buildPublicExecutionRequest strips private tests, reference solutions, and server evaluation fields', () => {
  const secretRef = 'SECRET_REFERENCE_SOLUTION_XYZ';
  const secretAssertion = 'assert secret_hidden_check() == 42';

  const exerciseWithUnexpectedServerFields = {
    id: 'ex-public-1',
    format: 'code_implementation',
    codeLanguage: 'python',
    difficulty: 'introductory',
    bloomLevel: 'apply',
    prompt: 'Implement double(x)',
    starterCode: 'def double(x):\n    pass',
    publicExamples: [{ input: 'double(3)', output: '6', description: 'Basic double' }],
    visibleChecks: [{ id: 'vc-1', label: 'Doubles integers', input: 'double(5)', expectedOutput: '10' }],
    acceptanceCriteria: ['Returns 2 * x'],
    hintsRevealedCount: 0,
    totalHintsAvailable: 1,
    revealedHints: [],
    runtimeRequirements: { packages: ['pydantic'], requiresServerSandbox: false },
    // Simulated accidental leakage attempt
    referenceSolution: secretRef,
    privateTestCases: [{ id: 'priv-1', assertion: secretAssertion }],
    sandboxTestCode: secretAssertion,
  } as unknown as PracticeExercisePublic;

  const req = buildPublicExecutionRequest({
    exercise: exerciseWithUnexpectedServerFields,
    sourceCode: 'def double(x): return x * 2',
    language: 'python',
    scopeKey: 'lesson-1:ex-public-1',
    executionId: 'exec-iso-1',
  });

  const serialized = JSON.stringify(req);
  assert.equal(serialized.includes(secretRef), false);
  assert.equal(serialized.includes(secretAssertion), false);
  assert.equal(serialized.includes('privateTestCases'), false);
  assert.equal(serialized.includes('sandboxTestCode'), false);
  assert.equal(req.mode, 'browser_formative');
  assert.equal(req.fixtures?.length, 2);
  assert.equal(req.fixtures?.[0]?.input, 'double(3)');
  assert.equal(req.fixtures?.[0]?.expectedOutput, '6');
  assert.equal(req.fixtures?.[1]?.input, 'double(5)');
  assert.equal(req.fixtures?.[1]?.expectedOutput, '10');
});

test('GET /api/labs/runtimes and POST /api/labs/quick-run conform to unified execution contract without false passes', async () => {
  await withIntegrityServer(async (baseUrl) => {
    const runtimesRes = await jsonReq<{
      runtimes: Record<string, boolean>;
      runtimeCapabilities: Record<string, unknown>;
      sandboxCapabilities: { productionMultiTenantIsolated: boolean };
    }>(baseUrl, '/labs/runtimes');
    assert.equal(runtimesRes.status, 200);
    assert.equal(typeof runtimesRes.body.runtimes.python, 'boolean');
    assert.equal(typeof runtimesRes.body.runtimeCapabilities, 'object');
    assert.equal(typeof runtimesRes.body.sandboxCapabilities.productionMultiTenantIsolated, 'boolean');

    const quickRunRes = await jsonReq<CodeExecutionResult>(baseUrl, '/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify({
        executionId: 'srv-qr-1',
        language: 'python',
        code: 'print(2 + 2)',
      }),
    });
    assert.equal(quickRunRes.status, 200);
    assert.equal(quickRunRes.body.executionId, 'srv-qr-1');
    assert.equal(quickRunRes.body.mode, 'server_authoritative');
    assert.equal(typeof quickRunRes.body.executed, 'boolean');
    assert.ok(Array.isArray(quickRunRes.body.testResults));
    if (!quickRunRes.body.executed) {
      assert.equal(quickRunRes.body.passed, false);
      assert.equal(quickRunRes.body.status, 'unavailable_runtime');
    }
  });
});

test('Practice submission rejects tampered client execution fields, ignores top-level mastery overrides, and preserves assistance provenance', async () => {
  await withIntegrityServer(async (baseUrl) => {
    const ws = await jsonReq<WorkspaceSnapshot>(baseUrl, '/workspace');
    assert.equal(ws.status, 200);
    const lp = ws.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const compId = mod.competencyIds[0];

    const started = await jsonReq<PracticeSessionActionResponse>(baseUrl, '/practice/sessions', {
      method: 'POST',
      body: JSON.stringify({
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        competencyId: compId,
        source: 'lesson_challenge',
        clientRequestId: 'integrity-start-1',
      }),
    });
    assert.equal(started.status, 201);
    const session0 = started.body.session;

    // 1. Tampered extra field inside `submission` object is strictly rejected with 400
    const tamperedNested = await jsonReq<{ error?: string }>(
      baseUrl,
      `/practice/sessions/${session0.id}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: session0.version,
          clientRequestId: 'tamper-1',
          submission: {
            codeResponse: 'def solve(): return 42',
            passed: true,
            clientExecutionResult: { passed: true, scorePercent: 100 },
          },
        }),
      }
    );
    assert.equal(tamperedNested.status, 400);

    // 2. Request a progressive hint first so attempt provenance is marked assisted
    const hinted = await jsonReq<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${session0.id}/hint`,
      {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: session0.version,
          requestWorkedSolution: false,
          clientRequestId: 'hint-1',
        }),
      }
    );
    assert.equal(hinted.status, 200);
    const sessionAfterHint = hinted.body.session;

    // 3. Submit with extra top-level tampered overrides; server ignores them, evaluates authoritatively (20% incorrect),
    // and keeps assisted provenance + non-mastered competency state.
    const submitted = await jsonReq<PracticeSessionActionResponse>(
      baseUrl,
      `/practice/sessions/${sessionAfterHint.id}/submit`,
      {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: sessionAfterHint.version,
          clientRequestId: 'integrity-submit-1',
          clientBrowserExecutionPassed: true,
          grantMasteryOverride: true,
          submission: {
            codeResponse: 'def solve(): return 0',
          },
        }),
      }
    );
    assert.equal(submitted.status, 200);
    const latestAttempt =
      submitted.body.session.attempts[submitted.body.session.attempts.length - 1];
    assert.ok(latestAttempt);
    assert.equal(latestAttempt.evaluation.outcome, 'incorrect');
    assert.equal(latestAttempt.evaluation.scorePercent, 20);
    assert.equal(latestAttempt.assistanceLevel, 'small_hint');
    assert.ok(latestAttempt.hintsUsedCount >= 1);

    const wsAfter = await jsonReq<WorkspaceSnapshot>(baseUrl, '/workspace');
    const compAfter = wsAfter.body.competencies.find((c) => c.id === compId);
    assert.ok(compAfter);
    assert.notEqual(compAfter.status, 'Mastered');
  });
});
