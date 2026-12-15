import test from 'node:test';
import assert from 'node:assert/strict';
import type { LabExecutionResult, PracticeExercisePublic } from '../types';
import {
  resolveChallengeEntryFileName,
  sanitizeEntryFileName,
} from '../challengeUtils';
import {
  createNonExecutedResult,
  toCodeExecutionResultFromLabResult,
} from '../executionContract';
import {
  detectUnsupportedNodeApis,
  extractImportedPythonPackages,
  isFastApiChallenge,
  routeChallengeExecution,
} from '../runtimeRouting';
import {
  collectServerPythonInspectionFixtures,
  isRunnableExpressionFixture,
  isRunnablePythonInspectionFixture,
} from '../../src/execution/challengeExecutionClient';

test('createNonExecutedResult never marks unavailable, unsupported, cancelled, or compilation_error as passed or executed', () => {
  const statuses = [
    'unavailable_runtime',
    'unsupported_challenge',
    'cancelled',
    'compilation_error',
  ] as const;

  for (const status of statuses) {
    const res = createNonExecutedResult({
      executionId: `exec-${status}`,
      status,
      mode: 'browser_formative',
      runtimeId: 'unavailable',
      runtimeName: 'Test Runtime',
      reason: `Blocked for ${status}`,
    });
    assert.equal(res.passed, false);
    assert.equal(res.executed, false);
    assert.equal(res.status, status);
    assert.equal(res.unsupportedReason, `Blocked for ${status}`);
  }
});

function makeLabResult(
  overrides: Partial<LabExecutionResult> &
    Pick<
      LabExecutionResult,
      'status' | 'passed' | 'stdout' | 'stderr' | 'testResults' | 'passedTests' | 'totalTests' | 'durationMs'
    >
): LabExecutionResult {
  return {
    id: 'lab-res-1',
    submissionId: 'lab-sub-1',
    language: 'python',
    timedOut: overrides.status === 'timeout',
    sandboxIsolation: {
      separateProcess: true,
      strippedEnv: true,
      ephemeralWorkspaceCleaned: true,
      networkGuardApplied: true,
      timeoutMs: 5000,
      maxOutputBytes: 32768,
    },
    executedAt: '2026-12-11T00:00:00.000Z',
    ...overrides,
  };
}

test('toCodeExecutionResultFromLabResult maps unavailable_runtime and security_blocked accurately without false pass', () => {
  const unavail = toCodeExecutionResultFromLabResult({
    executionId: 'srv-1',
    mode: 'server_authoritative',
    result: makeLabResult({
      status: 'unavailable_runtime',
      passed: false,
      stdout: '',
      stderr: 'No python binary installed',
      testResults: [],
      passedTests: 0,
      totalTests: 0,
      durationMs: 2,
      sandboxIsolation: {
        mode: 'container_sandbox',
        productionMultiTenantSafe: true,
        containerUnavailableReason: 'No container daemon or Linux sandbox binary available.',
        separateProcess: false,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 5000,
        maxOutputBytes: 32768,
      },
    }),
  });
  assert.equal(unavail.executed, false);
  assert.equal(unavail.passed, false);
  assert.equal(unavail.status, 'unavailable_runtime');
  assert.equal(unavail.runtimeId, 'unavailable');
  assert.equal(unavail.limitationNote, 'No container daemon or Linux sandbox binary available.');

  const blocked = toCodeExecutionResultFromLabResult({
    executionId: 'srv-2',
    mode: 'server_authoritative',
    result: makeLabResult({
      status: 'security_blocked',
      passed: false,
      stdout: '',
      stderr: 'Dangerous pattern blocked',
      testResults: [],
      passedTests: 0,
      totalTests: 0,
      durationMs: 1,
      blockedReason: 'Blocked subprocess import',
    }),
  });
  assert.equal(blocked.executed, false);
  assert.equal(blocked.passed, false);
  assert.equal(blocked.status, 'unsupported_challenge');
  assert.equal(blocked.unsupportedReason, 'Blocked subprocess import');

  const passed = toCodeExecutionResultFromLabResult({
    executionId: 'srv-3',
    mode: 'server_authoritative',
    result: makeLabResult({
      status: 'passed',
      passed: true,
      stdout: 'ok',
      stderr: '',
      testResults: [{ name: 'case 1', passed: true, durationMs: 5 }],
      passedTests: 1,
      totalTests: 1,
      durationMs: 14,
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        containerUnavailableReason: 'No container daemon or Linux sandbox binary available.',
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 5000,
        maxOutputBytes: 32768,
      },
    }),
  });
  assert.equal(passed.executed, true);
  assert.equal(passed.passed, true);
  assert.equal(passed.status, 'passed');
  assert.equal(passed.passedTests, 1);
  assert.equal(passed.totalTests, 1);
  assert.equal(passed.limitationNote, undefined);

  const emptySuite = toCodeExecutionResultFromLabResult({
    executionId: 'srv-4',
    mode: 'server_authoritative',
    result: makeLabResult({
      status: 'passed',
      passed: true,
      stdout: 'ran script cleanly',
      stderr: '',
      testResults: [],
      passedTests: 0,
      totalTests: 0,
      durationMs: 9,
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        containerUnavailableReason: 'No container daemon or Linux sandbox binary available.',
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 5000,
        maxOutputBytes: 32768,
      },
    }),
  });
  assert.equal(emptySuite.executed, true);
  assert.equal(emptySuite.passed, false);
  assert.equal(emptySuite.status, 'executed_no_tests');
  assert.match(emptySuite.limitationNote ?? '', /Empty tests never count as a challenge pass/i);
});

test('extractImportedPythonPackages ignores stdlib and comments while detecting external modules', () => {
  const code = `
import json
import math
# import fastapi
from datetime import datetime
import pydantic
import numpy as np
from torch.nn import Linear
`;
  const pkgs = extractImportedPythonPackages(code);
  assert.deepEqual(pkgs.sort(), ['numpy', 'pydantic', 'torch']);
});

test('routeChallengeExecution routes pure and allowlisted Python to Pyodide, but marks FastAPI/unallowlisted as unsupported in browser', () => {
  const purePy = routeChallengeExecution({
    language: 'python',
    sourceCode: 'import math\ndef area(r):\n    return round(math.pi * r * r, 2)',
    browserWorkerAvailable: true,
    serverRuntimes: { python: false },
  });
  assert.equal(purePy.supported, true);
  assert.equal(purePy.target, 'browser_pyodide');
  assert.equal(purePy.mode, 'browser_formative');

  const pydanticPy = routeChallengeExecution({
    language: 'python',
    sourceCode: 'from pydantic import BaseModel\nclass User(BaseModel):\n    id: int',
    declaredPackages: ['pydantic'],
    browserWorkerAvailable: true,
    serverRuntimes: { python: false },
  });
  assert.equal(pydanticPy.supported, true);
  assert.equal(pydanticPy.target, 'browser_pyodide');
  assert.deepEqual(pydanticPy.requiredPyodidePackages, ['pydantic']);

  const fastapiSrc = 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/health")\nasync def health():\n    return {"status": "ok"}';
  assert.equal(isFastApiChallenge(fastapiSrc), true);

  const fastapiNoServer = routeChallengeExecution({
    language: 'python',
    sourceCode: fastapiSrc,
    browserWorkerAvailable: true,
    serverRuntimes: { python: false },
  });
  assert.equal(fastapiNoServer.supported, false);
  assert.equal(fastapiNoServer.statusIfUnsupported, 'unsupported_challenge');
  assert.match(fastapiNoServer.reason ?? '', /FastAPI|ASGI/i);

  const fastapiWithServer = routeChallengeExecution({
    language: 'python',
    sourceCode: fastapiSrc,
    browserWorkerAvailable: true,
    serverRuntimes: { python: true },
  });
  assert.equal(fastapiWithServer.supported, true);
  assert.equal(fastapiWithServer.target, 'server_sandbox');
  assert.equal(fastapiWithServer.mode, 'server_authoritative');
});

test('routeChallengeExecution detects Node-only APIs in JS/TS and never claims Go or C# execute in browser', () => {
  const browserJs = routeChallengeExecution({
    language: 'javascript',
    sourceCode: 'export function add(a, b) { return a + b; }',
    browserWorkerAvailable: true,
    serverRuntimes: { javascript: false },
  });
  assert.equal(browserJs.supported, true);
  assert.equal(browserJs.target, 'browser_js_worker');
  assert.equal(browserJs.mode, 'browser_formative');

  const browserTs = routeChallengeExecution({
    language: 'typescript',
    sourceCode: 'export function add(a: number, b: number): number { return a + b; }',
    browserWorkerAvailable: true,
    serverRuntimes: { typescript: false },
  });
  assert.equal(browserTs.supported, true);
  assert.equal(browserTs.target, 'browser_ts_worker');

  const nodeApis = detectUnsupportedNodeApis("import fs from 'node:fs';\nconsole.log(process.env);");
  assert.equal(nodeApis.length > 0, true);

  const nodeBlockedInBrowser = routeChallengeExecution({
    language: 'javascript',
    sourceCode: "const fs = require('fs');\nconsole.log(fs.readFileSync('a.txt', 'utf8'));",
    browserWorkerAvailable: true,
    serverRuntimes: { javascript: false },
  });
  assert.equal(nodeBlockedInBrowser.supported, false);
  assert.equal(nodeBlockedInBrowser.statusIfUnsupported, 'unsupported_challenge');

  const goNoServer = routeChallengeExecution({
    language: 'go',
    sourceCode: 'package main\nfunc main() {}',
    browserWorkerAvailable: true,
    serverRuntimes: { go: false },
  });
  assert.equal(goNoServer.supported, false);
  assert.equal(goNoServer.statusIfUnsupported, 'unavailable_runtime');

  const csharpNoServer = routeChallengeExecution({
    language: 'csharp',
    sourceCode: 'public class Program { public static void Main() {} }',
    browserWorkerAvailable: true,
    serverRuntimes: { csharp: false },
  });
  assert.equal(csharpNoServer.supported, false);
  assert.equal(csharpNoServer.statusIfUnsupported, 'unavailable_runtime');

  const goWithServer = routeChallengeExecution({
    language: 'go',
    sourceCode: 'package main\nfunc main() {}',
    browserWorkerAvailable: true,
    serverRuntimes: { go: true },
  });
  assert.equal(goWithServer.supported, true);
  assert.equal(goWithServer.target, 'server_sandbox');

  const pyodideJsBlocked = routeChallengeExecution({
    language: 'python',
    sourceCode: 'import js\njs.fetch("https://example.com")',
    browserWorkerAvailable: true,
    serverRuntimes: { python: false },
  });
  assert.equal(pyodideJsBlocked.supported, false);
  assert.equal(pyodideJsBlocked.statusIfUnsupported, 'unsupported_challenge');
});

test('resolveChallengeEntryFileName supports explicit main.py, legacy solution.py fallback, and rejects unsafe filenames', () => {
  // Explicit entryFileName
  assert.equal(
    resolveChallengeEntryFileName({ language: 'python', entryFileName: 'main.py' }),
    'main.py'
  );

  // Target signature & prompt mentions (FastAPI challenge)
  assert.equal(
    resolveChallengeEntryFileName({
      language: 'python',
      targetSignature: 'main.py exports variable: app (FastAPI)',
      prompt: "Set up the root FastAPI application instance within a provided 'main.py' layout.",
    }),
    'main.py'
  );

  // Visible check module import inference
  assert.equal(
    resolveChallengeEntryFileName({
      language: 'python',
      visibleChecks: [
        { input: 'import main; print(main.app.title)' },
        { input: 'import main; print(type(main.app).__name__)' },
      ],
    }),
    'main.py'
  );

  // Legacy challenges without main.py fall back cleanly to solution.py
  assert.equal(
    resolveChallengeEntryFileName({
      language: 'python',
      targetSignature: 'def hello() -> dict',
      prompt: 'Return a JSON dict from hello().',
      visibleChecks: [{ input: 'GET /hello' }],
    }),
    'solution.py'
  );

  // Security sanitization rejects path traversal, wrong extension, and __harness__.py
  assert.equal(sanitizeEntryFileName('../evil.py', 'python'), null);
  assert.equal(sanitizeEntryFileName('__harness__.py', 'python'), null);
  assert.equal(sanitizeEntryFileName('main.js', 'python'), null);
});

test('collectServerPythonInspectionFixtures extracts safe Python module inspection checks while rejecting unsafe scripts', () => {
  assert.equal(
    isRunnablePythonInspectionFixture('import main; print(main.app.title)', 'main'),
    true
  );
  assert.equal(
    isRunnablePythonInspectionFixture('import main; print(type(main.app).__name__)', 'main'),
    true
  );
  assert.equal(
    isRunnablePythonInspectionFixture('import os; print(os.environ)', 'main'),
    false
  );
  assert.equal(
    isRunnablePythonInspectionFixture('main.app.__globals__', 'main'),
    false
  );

  const exercise = {
    id: 'ex-fastapi-init',
    mode: 'application',
    difficulty: 'Developing',
    format: 'code_writing',
    title: 'Initialize the Root FastAPI Application Object',
    prompt: "Set up FastAPI inside 'main.py'.",
    instructions: [],
    estimatedMinutes: 5,
    targetCompetencyId: 'c1',
    targetCompetencyCode: 'FASTAPI-101',
    targetCompetencyTitle: 'FastAPI',
    selectionRationale: 'Test',
    codeLanguage: 'python',
    visibleChecks: [
      {
        id: 'ex-chk-1',
        label: 'Inspect app.title',
        input: 'import main; print(main.app.title)',
        expectedOutput: 'Text-Image Generator',
      },
      {
        id: 'ex-chk-2',
        label: 'Inspect type name',
        input: 'import main; print(type(main.app).__name__)',
        expectedOutput: 'FastAPI',
      },
    ],
    totalHintsAvailable: 0,
    revealedHints: [],
    workedSolutionRevealed: false,
    generatedAt: '2026-12-15T00:00:00Z',
  } satisfies PracticeExercisePublic;

  const extracted = collectServerPythonInspectionFixtures(exercise, 'main');
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].input, 'import main; print(main.app.title)');
  assert.equal(extracted[0].expectedOutput, 'Text-Image Generator');
  assert.equal(extracted[1].input, 'import main; print(type(main.app).__name__)');
  assert.equal(extracted[1].expectedOutput, 'FastAPI');
});

test('isRunnableExpressionFixture rejects client/response prose examples while keeping direct calls', () => {
  assert.equal(isRunnableExpressionFixture('client.get("/hello")'), false);
  assert.equal(isRunnableExpressionFixture('response.json()'), false);
  assert.equal(isRunnableExpressionFixture('response.status_code'), false);
  assert.equal(isRunnableExpressionFixture('httpx.get("http://localhost:8000")'), false);
  assert.equal(isRunnableExpressionFixture('hello()'), true);
  assert.equal(isRunnableExpressionFixture('add(2, 3)'), true);
});
