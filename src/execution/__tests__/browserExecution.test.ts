import test from 'node:test';
import assert from 'node:assert/strict';
import type { CodeExecutionRequest } from '../../../shared/executionContract';
import type { PracticeExercisePublic } from '../../../shared/types';
import {
  collectServerHttpFixtures,
  executeChallengeInBestRuntime,
  inferPublicFastApiHttpFixtures,
  normalizeHttpFixtureInput,
  partitionPublicFixtures,
} from '../challengeExecutionClient';
import {
  buildJsSandboxSrcdoc,
  buildPythonSandboxSrcdoc,
  JS_SANDBOX_CSP,
  PYTHON_SANDBOX_CSP,
} from '../sandboxedIframeBridge';
import { transpileForBrowser } from '../tsTranspiler';
import { executeJsTsInWorkerCore } from '../jsTsWorkerCore';
import {
  createPythonWorkerRuntime,
  type PyodideLike,
} from '../pythonWorkerCore';
import {
  BrowserCodeExecutionManager,
  type WorkerLike,
  type WorkerMessagePayload,
} from '../browserRuntimeManager';

test('tsTranspiler transpiles valid TypeScript and reports syntax failures with compilation_error details', () => {
  const valid = transpileForBrowser(
    'export const double = (n: number): number => n * 2;',
    'typescript'
  );
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.match(valid.jsCode, /double/);
    assert.doesNotMatch(valid.jsCode, /:\s*number/);
  }

  const invalid = transpileForBrowser(
    'export function broken(a: number { return a; }',
    'typescript'
  );
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.ok(invalid.error.length > 0);
  }
});

test('executeJsTsInWorkerCore runs JS/TS functions, captures stdout/stderr, separates compilation vs runtime errors, and blocks Node APIs', async () => {
  // 1. Passing TS module + public fixtures
  const passRes = await executeJsTsInWorkerCore({
    executionId: 'js-pass-1',
    language: 'typescript',
    mode: 'browser_formative',
    sourceCode: `
export function sumEven(nums: number[]): number {
  console.log('computing even sum');
  return nums.filter((n) => n % 2 === 0).reduce((a, b) => a + b, 0);
}
`,
    fixtures: [
      { id: 'f1', name: 'evens [1,2,3,4]', expression: 'sumEven([1,2,3,4])', expectedOutput: '6' },
      { id: 'f2', name: 'empty []', expression: 'sumEven([])', expectedOutput: '0' },
    ],
  });
  assert.equal(passRes.status, 'passed');
  assert.equal(passRes.passed, true);
  assert.equal(passRes.executed, true);
  assert.equal(passRes.passedTests, 2);
  assert.equal(passRes.totalTests, 2);
  assert.match(passRes.stdout, /computing even sum/);

  // 2. Failing assertion test
  const failRes = await executeJsTsInWorkerCore({
    executionId: 'js-fail-1',
    language: 'javascript',
    mode: 'browser_formative',
    sourceCode: 'export function add(a, b) { return a - b; }',
    fixtures: [
      { id: 'f1', name: 'add(2, 3)', expression: 'add(2, 3)', expectedOutput: '5' },
    ],
  });
  assert.equal(failRes.status, 'failed');
  assert.equal(failRes.passed, false);
  assert.equal(failRes.executed, true);
  assert.equal(failRes.failedTests, 1);
  assert.equal(failRes.testResults[0]?.actual, '-1');

  // 3. TS Compilation error (not executed)
  const compileErr = await executeJsTsInWorkerCore({
    executionId: 'ts-compile-1',
    language: 'typescript',
    mode: 'browser_formative',
    sourceCode: 'export function bad(x: string): number { return ((( ; }',
  });
  assert.equal(compileErr.status, 'compilation_error');
  assert.equal(compileErr.executed, false);
  assert.equal(compileErr.passed, false);
  assert.ok(compileErr.compilationError);

  // 4. Runtime exception (executed = true)
  const runtimeErr = await executeJsTsInWorkerCore({
    executionId: 'js-runtime-1',
    language: 'javascript',
    mode: 'browser_formative',
    sourceCode: 'console.warn("about to crash"); throw new TypeError("boom");',
  });
  assert.equal(runtimeErr.status, 'runtime_error');
  assert.equal(runtimeErr.executed, true);
  assert.equal(runtimeErr.passed, false);
  assert.match(runtimeErr.runtimeError ?? '', /boom/);
  assert.match(runtimeErr.stderr, /about to crash/);

  // 5. Blocked Node API (require / fs)
  const nodeBlocked = await executeJsTsInWorkerCore({
    executionId: 'js-node-blocked',
    language: 'javascript',
    mode: 'browser_formative',
    sourceCode: "const fs = require('fs'); console.log(fs);",
  });
  assert.equal(nodeBlocked.status, 'unsupported_challenge');
  assert.equal(nodeBlocked.executed, false);
  assert.equal(nodeBlocked.passed, false);
});

test('createPythonWorkerRuntime lazy-loads and caches Pyodide, handles syntax vs runtime errors, allowlisted packages, FastAPI rejection, and init failures', async () => {
  let loadCount = 0;
  const loadedPackages: string[] = [];
  const globalsMap = new Map<string, unknown>();

  const mockPyodide: PyodideLike = {
    version: '0.27.5-mock',
    globals: {
      set: (k, v) => globalsMap.set(k, v),
      delete: (k) => globalsMap.delete(k),
    },
    loadPackage: async (names) => {
      const list = Array.isArray(names) ? names : [names];
      loadedPackages.push(...list);
    },
    runPythonAsync: async () => {
      const src = String(globalsMap.get('_sf_source') ?? '');
      if (src.includes('def broken(:')) {
        return JSON.stringify({
          phase: 'compilation_error',
          pythonVersion: '3.12.7',
          stdout: '',
          stderr: 'SyntaxError: invalid syntax (line 1)',
          compilationError: 'SyntaxError: invalid syntax (line 1)',
          testResults: [],
        });
      }
      if (src.includes('1 / 0')) {
        return JSON.stringify({
          phase: 'runtime_error',
          pythonVersion: '3.12.7',
          stdout: 'before crash\n',
          stderr: 'ZeroDivisionError: division by zero',
          runtimeError: 'Traceback...\nZeroDivisionError: division by zero',
          testResults: [],
        });
      }
      const fx = JSON.parse(String(globalsMap.get('_sf_fixtures_json') ?? '[]')) as Array<unknown>;
      return JSON.stringify({
        phase: 'ok',
        pythonVersion: '3.12.7',
        stdout: 'hello from pyodide\n',
        stderr: '',
        testResults:
          fx.length > 0
            ? [
                {
                  id: 'py-1',
                  name: 'double(4)',
                  passed: true,
                  status: 'passed',
                  expected: '8',
                  actual: '8',
                  durationMs: 2,
                },
              ]
            : [],
      });
    },
  };

  const runtime = createPythonWorkerRuntime(async () => {
    loadCount += 1;
    return mockPyodide;
  });

  // FastAPI rejected BEFORE Pyodide loads
  const fastapiRes = await runtime.execute({
    executionId: 'py-fastapi',
    language: 'python',
    mode: 'browser_formative',
    sourceCode: 'from fastapi import FastAPI\napp = FastAPI()',
  });
  assert.equal(fastapiRes.status, 'unsupported_challenge');
  assert.equal(fastapiRes.executed, false);
  assert.equal(loadCount, 0);

  // First valid execution triggers lazy load + package install
  const pyPass1 = await runtime.execute({
    executionId: 'py-ok-1',
    language: 'python',
    mode: 'browser_formative',
    packages: ['pydantic'],
    sourceCode: 'from pydantic import BaseModel\nprint("hello from pyodide")',
    fixtures: [{ id: 'py-1', name: 'double(4)', input: 'double(4)', expectedOutput: '8' }],
  });
  assert.equal(loadCount, 1);
  assert.equal(pyPass1.status, 'passed');
  assert.equal(pyPass1.passed, true);
  assert.equal(pyPass1.executed, true);
  assert.equal(pyPass1.runtimeVersion, '0.27.5-mock');
  assert.deepEqual(loadedPackages, ['pydantic']);

  // Second run reuses cached Pyodide & already-installed pydantic without reloading
  const pySyntax = await runtime.execute({
    executionId: 'py-syntax',
    language: 'python',
    mode: 'browser_formative',
    packages: ['pydantic'],
    sourceCode: 'def broken(: pass',
  });
  assert.equal(loadCount, 1);
  assert.deepEqual(loadedPackages, ['pydantic']);
  assert.equal(pySyntax.status, 'compilation_error');
  assert.equal(pySyntax.executed, false);

  // Runtime traceback
  const pyErr = await runtime.execute({
    executionId: 'py-runtime',
    language: 'python',
    mode: 'browser_formative',
    sourceCode: 'print("before crash"); 1 / 0',
  });
  assert.equal(pyErr.status, 'runtime_error');
  assert.equal(pyErr.executed, true);
  assert.match(pyErr.runtimeError ?? '', /ZeroDivisionError/);

  // Init failure recovery resets cached promise so subsequent attempts retry loading
  let attempts = 0;
  const recoveringRuntime = createPythonWorkerRuntime(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('CDN offline');
    return mockPyodide;
  });
  const initFail = await recoveringRuntime.execute({
    executionId: 'py-init-fail',
    language: 'python',
    mode: 'browser_formative',
    sourceCode: 'print(1)',
  });
  assert.equal(initFail.status, 'unavailable_runtime');
  assert.equal(initFail.executed, false);
  const initRecovered = await recoveringRuntime.execute({
    executionId: 'py-init-ok',
    language: 'python',
    mode: 'browser_formative',
    sourceCode: 'print(1)',
  });
  assert.equal(attempts, 2);
  assert.equal(initRecovered.status, 'executed_no_tests');
  assert.equal(initRecovered.executed, true);
  assert.equal(initRecovered.passed, false);
});

test('partitionPublicFixtures separates descriptive examples from executable fixtures and empty suites return executed_no_tests', async () => {
  const exercise = {
    id: 'ex-part-1',
    mode: 'reinforcement',
    difficulty: 'Beginner',
    format: 'code_writing',
    title: 'Add numbers',
    prompt: 'Implement add(a, b)',
    instructions: ['Return a + b'],
    estimatedMinutes: 5,
    targetCompetencyId: 'c1',
    targetCompetencyCode: 'C1',
    targetCompetencyTitle: 'Basics',
    selectionRationale: 'Practice',
    acceptanceCriteria: [],
    hintsRevealedCount: 0,
    totalHintsAvailable: 0,
    revealedHints: [],
    workedSolutionRevealed: false,
    expectedExamples: [
      { input: 'add(2, 3)', output: '5', description: 'Callable addition' },
      { input: 'GET /health', output: '{"status": "ok"}', description: 'Descriptive HTTP example' },
    ],
    visibleChecks: [
      { id: 'vc-1', label: 'Descriptive requirement without callable syntax' },
      { id: 'vc-2', label: 'Negative sum', input: 'add(-1, 1)', expectedOutput: '0' },
    ],
  } as unknown as PracticeExercisePublic;

  const partitioned = partitionPublicFixtures(exercise);
  assert.equal(partitioned.executableFixtures.length, 2);
  assert.equal(partitioned.executableFixtures[0]?.input, 'add(2, 3)');
  assert.equal(partitioned.executableFixtures[1]?.input, 'add(-1, 1)');
  assert.equal(partitioned.descriptiveExamples.length, 2);
  assert.equal(partitioned.descriptiveExamples[0]?.input, 'GET /health');

  const noTestsRes = await executeJsTsInWorkerCore({
    executionId: 'js-no-tests',
    language: 'javascript',
    mode: 'browser_formative',
    sourceCode: 'console.log("script ran");',
    fixtures: [],
  });
  assert.equal(noTestsRes.status, 'executed_no_tests');
  assert.equal(noTestsRes.executed, true);
  assert.equal(noTestsRes.passed, false);
  assert.match(noTestsRes.stdout, /script ran/);
});

test('sandboxed iframe CSP srcdoc templates isolate network, storage, and worker bridge', () => {
  const jsDoc = buildJsSandboxSrcdoc('tok-js-123');
  assert.ok(jsDoc.includes(JS_SANDBOX_CSP));
  assert.match(jsDoc, /connect-src 'none'/);
  assert.match(jsDoc, /default-src 'none'/);
  assert.match(jsDoc, /worker-src blob:/);
  assert.match(jsDoc, /Object\.defineProperty\(self, ['"]postMessage['"]/);

  const pyDoc = buildPythonSandboxSrcdoc('tok-py-123');
  assert.ok(pyDoc.includes(PYTHON_SANDBOX_CSP));
  assert.match(pyDoc, /connect-src https:\/\/cdn\.jsdelivr\.net/);
  assert.match(pyDoc, /'wasm-unsafe-eval'/);
  assert.match(pyDoc, /new Worker\(workerUrl\)/);
});

class MockWorker implements WorkerLike {
  onmessage: ((event: { data: WorkerMessagePayload }) => void) | null = null;
  onerror: ((event: { message?: string }) => void) | null = null;
  terminated = false;
  posted: Array<{ type: string; request: CodeExecutionRequest }> = [];
  constructor(private onPost: (msg: { type: string; request: CodeExecutionRequest }, w: MockWorker) => void) {}
  postMessage(message: unknown): void {
    const typed = message as { type: string; request: CodeExecutionRequest };
    this.posted.push(typed);
    this.onPost(typed, this);
  }
  terminate(): void {
    this.terminated = true;
  }
}

test('BrowserCodeExecutionManager enforces timeouts, cancellation, worker crash recovery, and stale response isolation', async () => {
  const createdWorkers: MockWorker[] = [];
  const manager = new BrowserCodeExecutionManager({
    defaultJsTimeoutMs: 40,
    createJsTsWorker: () => {
      const w = new MockWorker((msg, self) => {
        if (msg.request.executionId === 'hang-timeout') {
          // Never respond so timeout fires
          return;
        }
        if (msg.request.executionId === 'cancel-me') {
          // Delay longer than cancel
          return;
        }
        if (msg.request.executionId === 'crash-worker') {
          setTimeout(() => self.onerror?.({ message: 'Out of memory' }), 5);
          return;
        }
        const delay = msg.request.executionId === 'stale-old' ? 25 : 5;
        setTimeout(() => {
          self.onmessage?.({
            data: {
              type: 'result',
              executionId: msg.request.executionId,
              result: {
                executionId: msg.request.executionId,
                status: 'passed',
                passed: true,
                executed: true,
                mode: 'browser_formative',
                runtimeId: 'browser_js_worker',
                runtimeName: 'Mock JS Worker',
                stdout: `ran ${msg.request.executionId}`,
                stderr: '',
                testResults: [],
                passedTests: 0,
                failedTests: 0,
                totalTests: 0,
                durationMs: delay,
              },
            },
          });
        }, delay);
      });
      createdWorkers.push(w);
      return w;
    },
  });

  // 1. Timeout terminates hung worker and spawns a fresh one on next run
  const timeoutRes = await manager.execute({
    executionId: 'hang-timeout',
    scopeKey: 'lesson-1:ex-1',
    language: 'javascript',
    sourceCode: 'while(true){}',
    mode: 'browser_formative',
  });
  assert.equal(timeoutRes.status, 'timeout');
  assert.equal(timeoutRes.passed, false);
  assert.equal(createdWorkers[0].terminated, true);

  // 2. Cancellation marks cancelled without passed/executed
  const cancelPromise = manager.execute({
    executionId: 'cancel-me',
    scopeKey: 'lesson-1:ex-1',
    language: 'javascript',
    sourceCode: 'console.log(1)',
    mode: 'browser_formative',
  });
  manager.cancel('cancel-me');
  const cancelRes = await cancelPromise;
  assert.equal(cancelRes.status, 'cancelled');
  assert.equal(cancelRes.executed, false);
  assert.equal(createdWorkers[1].terminated, true);

  // 3. Stale response in same scope: second execution supersedes first
  const pOld = manager.execute({
    executionId: 'stale-old',
    scopeKey: 'lesson-1:ex-2',
    language: 'javascript',
    sourceCode: 'console.log("old")',
    mode: 'browser_formative',
  });
  const pNew = manager.execute({
    executionId: 'fresh-new',
    scopeKey: 'lesson-1:ex-2',
    language: 'javascript',
    sourceCode: 'console.log("new")',
    mode: 'browser_formative',
  });
  const [resOld, resNew] = await Promise.all([pOld, pNew]);
  // Launching pNew cancelled pOld on the shared scopeKey and superseded its scope
  assert.equal(resOld.stale, true);
  assert.equal(resNew.stale, undefined);
  assert.equal(resNew.status, 'passed');
  assert.equal(manager.isScopeCurrent('lesson-1:ex-2', 'fresh-new'), true);
  assert.equal(manager.isScopeCurrent('lesson-1:ex-2', 'stale-old'), false);

  // 4. Worker crash resolves gracefully with unavailable_runtime
  const crashRes = await manager.execute({
    executionId: 'crash-worker',
    scopeKey: 'lesson-1:ex-3',
    language: 'javascript',
    sourceCode: 'console.log("crash")',
    mode: 'browser_formative',
  });
  assert.equal(crashRes.status, 'unavailable_runtime');
  assert.equal(crashRes.executed, false);
  assert.match(crashRes.unsupportedReason ?? '', /Out of memory/);

  // 5. Concurrent independent scopes remain isolated and current for their own scopes
  const [c1, c2] = await Promise.all([
    manager.execute({
      executionId: 'scope-a-1',
      scopeKey: 'lesson-A:ex-1',
      language: 'javascript',
      sourceCode: 'console.log("A")',
      mode: 'browser_formative',
    }),
    manager.execute({
      executionId: 'scope-b-1',
      scopeKey: 'lesson-B:ex-1',
      language: 'javascript',
      sourceCode: 'console.log("B")',
      mode: 'browser_formative',
    }),
  ]);
  assert.equal(c1.stdout, 'ran scope-a-1');
  assert.equal(c2.stdout, 'ran scope-b-1');
  assert.equal(c1.stale, undefined);
  assert.equal(c2.stale, undefined);

  manager.dispose();
});

test('collectServerHttpFixtures extracts public HTTP route checks and forwards them to server quick-run', async () => {
  const exercise = {
    id: 'ex-fastapi-greet',
    competencyId: 'comp-1',
    title: 'Greeting Endpoint',
    format: 'code_implementation',
    difficulty: 'foundation',
    prompt: 'Create GET /greet/{name}',
    instructions: ['Return GreetingResponse JSON'],
    codeLanguage: 'python',
    targetSignature: '@app.get("/greet/{name}")\ndef greet(name: str)',
    publicExamples: [
      { input: 'GET /greet/Alice', output: '{"message": "Hello, Alice!"}', description: 'Greets Alice' },
      { input: 'Run uvicorn locally', output: 'Starts server' },
    ],
    visibleChecks: [
      { id: 'chk-1', label: 'Greets Bob', input: 'GET /greet/Bob', expectedOutput: '{"message": "Hello, Bob!"}' },
      { id: 'chk-2', label: 'Duplicate Alice', input: 'GET /greet/Alice', expectedOutput: '{"message": "Hello, Alice!"}' },
    ],
    hintsRevealedCount: 0,
    totalHintsAvailable: 0,
    revealedHints: [],
    workedSolutionRevealed: false,
    expectedExamples: [],
  } as unknown as PracticeExercisePublic;

  const httpFixtures = collectServerHttpFixtures(exercise);
  assert.equal(httpFixtures.length, 2);
  assert.equal(httpFixtures[0]?.input, 'GET /greet/Alice');
  assert.equal(httpFixtures[1]?.input, 'GET /greet/Bob');

  const prevFetch = globalThis.fetch;
  const captured: { body: { language?: string; fixtures?: unknown[] } | null } = {
    body: null,
  };
  globalThis.fetch = (async (_url, init) => {
    captured.body = JSON.parse(String(init?.body ?? '{}')) as {
      language?: string;
      fixtures?: unknown[];
    };
    return new Response(
      JSON.stringify({
        executionId: 'exec-fastapi-1',
        status: 'passed',
        passed: true,
        executed: true,
        mode: 'server_authoritative',
        runtimeId: 'server_sandbox',
        runtimeName: 'Server Python Sandbox',
        stdout: '[HTTP] GET /greet/Alice -> 200 {"message":"Hello, Alice!"}',
        stderr: '',
        testResults: [
          { id: 'srv-tc-1', name: 'Greets Alice', passed: true, status: 'passed', durationMs: 12 },
          { id: 'srv-tc-2', name: 'Greets Bob', passed: true, status: 'passed', durationMs: 8 },
        ],
        passedTests: 2,
        failedTests: 0,
        totalTests: 2,
        durationMs: 25,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const res = await executeChallengeInBestRuntime({
      exercise,
      sourceCode: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/greet/{name}")\ndef greet(name: str):\n    return {"message": f"Hello, {name}!"}',
      language: 'python',
      scopeKey: 'lesson-1:ex-fastapi-greet',
      executionId: 'exec-fastapi-1',
      serverRuntimes: { python: true },
    });
    assert.equal(res.status, 'passed');
    assert.equal(res.passed, true);
    assert.equal(res.passedTests, 2);
    assert.ok(captured.body);
    assert.equal(captured.body.language, 'python');
    assert.ok(Array.isArray(captured.body.fixtures));
    assert.equal(captured.body.fixtures.length, 2);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('inferPublicFastApiHttpFixtures derives concrete GET fixtures from prose-only FastAPI challenges', () => {
  const proseExercise = {
    id: 'ex-fastapi-prose',
    competencyId: 'comp-1',
    title: 'Greeting endpoint',
    format: 'code_writing',
    difficulty: 'Beginner',
    prompt:
      'Write a FastAPI application that defines a single GET endpoint at /greet/{name}. The endpoint must return a JSON response with the shape {"message": "Hello, <name>!"} where <name> is the path parameter.',
    instructions: [
      'Install FastAPI and Uvicorn (e.g., pip install fastapi uvicorn).',
      'Complete the starter code below.',
    ],
    codeLanguage: 'python',
    revealedHints: [],
    totalHintsAvailable: 0,
    hintsRevealedCount: 0,
    workedSolutionRevealed: false,
  } as unknown as PracticeExercisePublic;

  const inferred = inferPublicFastApiHttpFixtures(
    proseExercise,
    'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/greet/{name}")\ndef greet(name: str):\n    return {"message": f"Hello, {name}!"}'
  );
  assert.equal(inferred.length, 2);
  assert.equal(inferred[0]?.input, 'GET /greet/Alice');
  assert.equal(inferred[0]?.expectedOutput, '{"message": "Hello, Alice!"}');
  assert.equal(inferred[1]?.input, 'GET /greet/Bob');
  assert.equal(inferred[1]?.expectedOutput, '{"message": "Hello, Bob!"}');
});

test('normalizeHttpFixtureInput and collectServerHttpFixtures support natural-language FastAPI route descriptions', () => {
  assert.equal(normalizeHttpFixtureInput('GET request to /hello'), 'GET /hello');
  assert.equal(
    normalizeHttpFixtureInput('GET request to /hello using TestClient'),
    'GET /hello'
  );
  assert.equal(
    normalizeHttpFixtureInput('Send a POST request to /items with {"name": "book"} using TestClient'),
    'POST /items {"name": "book"}'
  );
  assert.equal(normalizeHttpFixtureInput('add(1, 2)'), null);
  assert.equal(normalizeHttpFixtureInput('Install FastAPI'), null);

  const exercise = {
    id: 'ex-hello-prose',
    competencyId: 'comp-1',
    title: 'Build first GET endpoint',
    format: 'code_writing',
    difficulty: 'Beginner',
    prompt: 'Define GET /hello',
    instructions: ['Return {"message": "Hello, World!"}'],
    codeLanguage: 'python',
    visibleChecks: [
      {
        id: 'chk-1',
        label: 'Calling the endpoint returns the greeting JSON.',
        input: 'GET request to /hello',
        expectedOutput: '{"message": "Hello, World!"}',
      },
      {
        id: 'chk-2',
        label: 'Test client confirms correct status and payload.',
        input: 'GET request to /hello using TestClient',
        expectedOutput: 'status_code=200, json={"message": "Hello, World!"}',
      },
    ],
    hintsRevealedCount: 0,
    totalHintsAvailable: 0,
    revealedHints: [],
    workedSolutionRevealed: false,
    expectedExamples: [],
  } as unknown as PracticeExercisePublic;

  const collected = collectServerHttpFixtures(exercise);
  assert.equal(collected.length, 2);
  assert.equal(collected[0]?.input, 'GET /hello');
  assert.equal(collected[0]?.expectedOutput, '{"message": "Hello, World!"}');
  assert.equal(collected[1]?.input, 'GET /hello');
  assert.equal(
    collected[1]?.expectedOutput,
    'status_code=200, json={"message": "Hello, World!"}'
  );
});
