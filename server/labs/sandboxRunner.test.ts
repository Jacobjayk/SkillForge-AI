import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findExerciseById } from './exercises';
import {
  executeLabInSandbox,
  executePracticeCodeInSandbox,
  normalizeSandboxHarnessCode,
  scanFilesForSecurityViolations,
} from './sandboxRunner';

function countMatchingTmpDirs(tag: string): string[] {
  return fs
    .readdirSync(os.tmpdir())
    .filter((name) => name.startsWith(`skillforge-lab-${tag}-`));
}

test('sandboxRunner passes valid JavaScript solution and reports granular failures cleanly', async () => {
  const jsEx = findExerciseById('lab-js-token-bucket');
  assert.ok(jsEx, 'lab-js-token-bucket exercise should exist');

  // Starter skeleton must NOT already pass (learner must implement the solution)
  const starterRes = await executeLabInSandbox({
    submissionId: 'sub-js-starter',
    exerciseId: jsEx.id,
    language: 'javascript',
    files: jsEx.starterFiles,
  });
  assert.equal(starterRes.passed, false);

  // Reference working solution
  const passRes = await executeLabInSandbox({
    submissionId: 'sub-js-pass',
    exerciseId: jsEx.id,
    language: 'javascript',
    files: jsEx.referenceFiles ?? jsEx.starterFiles,
  });

  assert.equal(passRes.status, 'passed');
  assert.equal(passRes.passed, true);
  assert.equal(passRes.totalTests, 4);
  assert.equal(passRes.passedTests, 4);
  assert.equal(passRes.sandboxIsolation.separateProcess, true);
  assert.equal(passRes.sandboxIsolation.strippedEnv, true);
  assert.equal(passRes.sandboxIsolation.ephemeralWorkspaceCleaned, true);

  // Buggy code fails deterministically with < 4 passing tests
  const failRes = await executeLabInSandbox({
    submissionId: 'sub-js-fail',
    exerciseId: jsEx.id,
    language: 'javascript',
    files: [
      {
        name: 'rateLimiter.js',
        language: 'javascript',
        content: `function createTokenBucket() {
  return {
    allow() {
      return { allowed: true, remaining: 99 };
    },
  };
}
module.exports = { createTokenBucket };`,
      },
    ],
  });
  assert.equal(failRes.status, 'failed');
  assert.equal(failRes.passed, false);
  assert.equal(failRes.totalTests, 4);
  assert.ok(failRes.passedTests < 4);

  assert.equal(countMatchingTmpDirs('sub-js-pass').length, 0);
  assert.equal(countMatchingTmpDirs('sub-js-fail').length, 0);
});

test('sandboxRunner executes TypeScript and verifies Python runtime availability honestly', async (t) => {
  const { detectRuntimeCapabilities } = await import('./exercises');
  const caps = detectRuntimeCapabilities();
  const tsEx = findExerciseById('lab-ts-circuit-breaker');
  const pyEx = findExerciseById('lab-py-lru-cache');
  assert.ok(tsEx, 'lab-ts-circuit-breaker exercise should exist');
  assert.ok(pyEx, 'lab-py-lru-cache exercise should exist');

  await t.test('TypeScript solution executes in isolated subprocess', async () => {
    const tsRes = await executeLabInSandbox({
      submissionId: 'sub-ts-pass',
      exerciseId: tsEx.id,
      language: 'typescript',
      files: tsEx.referenceFiles ?? tsEx.starterFiles,
    });
    assert.equal(tsRes.status, 'passed');
    assert.equal(tsRes.passedTests, 4);
    assert.equal(countMatchingTmpDirs('sub-ts-pass').length, 0);
  });

  await t.test('Missing Python runtime reports unavailable_runtime distinctly from failed execution', async () => {
    if (caps.python.supported) {
      return;
    }
    const pyRes = await executeLabInSandbox({
      submissionId: 'sub-py-unavailable',
      exerciseId: pyEx.id,
      language: 'python',
      files: pyEx.referenceFiles ?? pyEx.starterFiles,
    });
    assert.equal(pyRes.status, 'unavailable_runtime');
    assert.equal(pyRes.passed, false);
    assert.notEqual(pyRes.status, 'failed');
    assert.notEqual(pyRes.status, 'runtime_error');
    assert.ok(pyRes.blockedReason && pyRes.blockedReason.toLowerCase().includes('unavailable'));
    assert.equal(countMatchingTmpDirs('sub-py-unavailable').length, 0);
  });

  await t.test('Live Python execution passes when Python 3 is available', async (sub) => {
    if (!caps.python.supported) {
      sub.skip('Python 3 interpreter (python3) unavailable on PATH; live Python execution not verified');
      return;
    }
    const pyRes = await executeLabInSandbox({
      submissionId: 'sub-py-pass',
      exerciseId: pyEx.id,
      language: 'python',
      files: pyEx.referenceFiles ?? pyEx.starterFiles,
    });
    assert.equal(pyRes.status, 'passed');
    assert.equal(pyRes.passedTests, 4);
    assert.equal(pyRes.stderr.includes('%AppData%'), false);
    assert.equal(countMatchingTmpDirs('sub-py-pass').length, 0);
  });
});

test('sandboxRunner blocks dangerous imports, env access, path traversal, and aborts infinite loops on timeout', async () => {
  assert.ok(
    scanFilesForSecurityViolations('javascript', [
      { name: 'evil.js', language: 'javascript', content: 'console.log(process.env);' },
    ])
  );
  assert.ok(
    scanFilesForSecurityViolations('python', [
      { name: 'evil.py', language: 'python', content: 'import subprocess\nsubprocess.run(["id"])' },
    ])
  );
  assert.ok(
    scanFilesForSecurityViolations('javascript', [
      { name: '../escape.js', language: 'javascript', content: 'module.exports = {};' },
    ])
  );

  const blockedRes = await executeLabInSandbox({
    submissionId: 'sub-sec',
    exerciseId: 'lab-js-token-bucket',
    language: 'javascript',
    files: [
      {
        name: 'rateLimiter.js',
        language: 'javascript',
        content: `const fs = require('fs'); module.exports = { createTokenBucket: () => fs.readdirSync('/') };`,
      },
    ],
  });
  assert.equal(blockedRes.status, 'security_blocked');
  assert.equal(blockedRes.passed, false);

  const timeoutRes = await executeLabInSandbox({
    submissionId: 'sub-timeout',
    exerciseId: 'lab-js-token-bucket',
    language: 'javascript',
    timeoutMs: 600,
    files: [
      {
        name: 'rateLimiter.js',
        language: 'javascript',
        content: `function createTokenBucket() { return { allow() { while (true) {} } }; } module.exports = { createTokenBucket };`,
      },
    ],
  });
  assert.equal(timeoutRes.status, 'timeout');
  assert.equal(timeoutRes.timedOut, true);
  assert.equal(timeoutRes.passed, false);

  // Verify output cap enforcement (< 34KB even if child floods stdout)
  const floodRes = await executeLabInSandbox({
    submissionId: 'sub-flood',
    exerciseId: 'custom-flood',
    language: 'javascript',
    files: [
      {
        name: 'flood.js',
        language: 'javascript',
        content: `console.log('X'.repeat(200000)); module.exports = {};`,
      },
    ],
  });
  assert.ok(Buffer.byteLength(floodRes.stdout, 'utf8') <= 34 * 1024);

  // Runtime --permission check: obfuscated require('node:'+'fs') bypasses static regex but is still blocked at V8/Node level
  const permBypassRes = await executeLabInSandbox({
    submissionId: 'sub-perm-bypass',
    exerciseId: 'custom-perm-bypass',
    language: 'javascript',
    files: [
      {
        name: 'escape.js',
        language: 'javascript',
        content: `const m = require('node:' + 'fs'); m.readdirSync('/'); module.exports = {};`,
      },
    ],
  });
  assert.equal(permBypassRes.passed, false);
  assert.ok(
    permBypassRes.stderr.includes('ERR_ACCESS_DENIED') ||
      permBypassRes.status === 'failed' ||
      permBypassRes.status === 'runtime_error'
  );
  assert.equal(countMatchingTmpDirs('sub-perm-bypass').length, 0);

  assert.equal(countMatchingTmpDirs('sub-timeout').length, 0);
  assert.equal(countMatchingTmpDirs('sub-flood').length, 0);
});

test('sandboxRunner honestly reports unavailable_runtime when Go or C# toolchain is absent', async () => {
  const res = await executeLabInSandbox({
    submissionId: 'sub-go',
    exerciseId: 'lab-go-worker-pool',
    language: 'go',
    files: [{ name: 'worker_pool.go', language: 'go', content: 'package pool' }],
  });
  assert.equal(res.status, 'unavailable_runtime');
  assert.equal(res.passed, false);
  assert.ok(res.blockedReason?.includes('unavailable'));
});

test('detectRuntimeCapabilities explicitly probes all 5 runtimes and sandboxRunner fails closed when container isolation is required', async () => {
  const { detectRuntimeCapabilities, resolvePythonInterpreter } = await import('./exercises');
  const {
    buildContainerRunArgs,
    ContainerSandboxAdapter,
    detectContainerCapabilities,
  } = await import('./sandboxRunner');

  const pyFallback = resolvePythonInterpreter((cmd, args) => {
    if (cmd === 'python3') return { ok: false, output: null };
    if (cmd === 'python') return { ok: true, output: 'Python was not found; run without arguments...' };
    if (cmd === 'py' && args[0] === '-3' && args[1] === '--version') return { ok: true, output: 'Python 3.14.7' };
    return { ok: false, output: null };
  });
  assert.equal(pyFallback.ok, true);
  assert.equal(pyFallback.cmd, 'py');
  assert.deepEqual(pyFallback.prefixArgs, ['-3']);
  assert.equal(pyFallback.version, 'Python 3.14.7');

  const pyDirectExe = resolvePythonInterpreter((cmd, args) => {
    if (cmd === 'py' && args[0] === '-3' && args[1] === '--version') {
      return { ok: true, output: 'Python 3.14.7' };
    }
    if (cmd === 'py' && args[0] === '-3' && args[1] === '-c') {
      return { ok: true, output: 'C:\\Python314\\python.exe' };
    }
    return { ok: false, output: null };
  });
  assert.equal(pyDirectExe.ok, true);
  assert.equal(pyDirectExe.cmd, 'C:\\Python314\\python.exe');
  assert.deepEqual(pyDirectExe.prefixArgs, []);

  const py2Rejected = resolvePythonInterpreter((cmd) => {
    if (cmd === 'python') return { ok: true, output: 'Python 2.7.18' };
    return { ok: false, output: null };
  });
  assert.equal(py2Rejected.ok, false);

  const caps = detectRuntimeCapabilities();
  assert.equal(caps.javascript.supported, true);
  assert.ok(caps.javascript.version?.startsWith('v'));
  assert.equal(caps.typescript.supported, true);
  if (caps.python.supported) {
    assert.ok(caps.python.version?.includes('Python'));
  } else {
    assert.equal(caps.python.isolationLevel, 'unavailable');
    assert.ok(caps.python.missingDependency?.includes('python3'));
  }

  // Deterministic mock probe coverage for both Python-present and Python-absent hosts
  const mockWithPython = detectRuntimeCapabilities((cmd) => {
    if (cmd === 'python3') return { ok: true, output: 'Python 3.11.9' };
    if (cmd === process.execPath) return { ok: true, output: 'v22.0.0' };
    return { ok: false, output: null };
  });
  assert.equal(mockWithPython.python.supported, true);
  assert.equal(mockWithPython.python.version, 'Python 3.11.9');
  assert.equal(mockWithPython.python.isolationLevel, 'dev_subprocess');

  const mockWithoutPython = detectRuntimeCapabilities((cmd) => {
    if (cmd === process.execPath) return { ok: true, output: 'v22.0.0' };
    return { ok: false, output: null };
  });
  assert.equal(mockWithoutPython.python.supported, false);
  assert.equal(mockWithoutPython.python.isolationLevel, 'unavailable');
  assert.ok(mockWithoutPython.python.missingDependency?.includes('python3'));

  // Missing binaries are explicitly documented without simulation
  if (!caps.go.supported) {
    assert.ok(caps.go.missingDependency?.includes('go'));
    assert.ok(caps.go.installHint?.includes('Go'));
  }
  if (!caps.csharp.supported) {
    assert.ok(caps.csharp.missingDependency?.includes('dotnet'));
    assert.ok(caps.csharp.installHint?.includes('.NET'));
  }

  // Container spec & args verify defense-in-depth flags
  const containerArgs = buildContainerRunArgs({
    image: 'node:22-alpine',
    workspaceHostDir: '/tmp/lab-123',
    command: ['node', 'rateLimiter.js'],
  });
  assert.ok(containerArgs.includes('--read-only'));
  assert.ok(containerArgs.includes('--network=none'));
  assert.ok(containerArgs.includes('--cap-drop=ALL'));
  assert.ok(containerArgs.includes('--security-opt=no-new-privileges'));

  const adapter = new ContainerSandboxAdapter();
  const inv = adapter.buildInvocation({
    language: 'python',
    workspaceHostDir: '/tmp/lab-py',
    entrypointCommand: ['python3', '-I', 'main.py'],
  });
  assert.equal(inv.binary, 'docker');
  assert.ok(inv.args.includes('python:3.11-alpine'));

  // Fail-closed check when container sandbox is required in an environment without Docker/Podman/nsjail
  const containerCaps = detectContainerCapabilities();
  if (!containerCaps.productionMultiTenantIsolated) {
    const prevFlag = process.env.REQUIRE_CONTAINER_SANDBOX;
    process.env.REQUIRE_CONTAINER_SANDBOX = 'true';
    try {
      const blocked = await executeLabInSandbox({
        submissionId: 'sub-prod-sandbox-block',
        exerciseId: 'lab-js-token-bucket',
        language: 'javascript',
        files: [{ name: 'rateLimiter.js', language: 'javascript', content: 'module.exports = {};' }],
      });
      assert.equal(blocked.status, 'unavailable_runtime');
      assert.equal(blocked.passed, false);
      assert.equal(blocked.infrastructureFailure, true);
      assert.equal(blocked.blockedSource, 'infrastructure');
      assert.equal(blocked.sandboxIsolation.mode, 'container_sandbox');
      assert.ok(blocked.blockedReason?.toLowerCase().includes('unavailable'));
    } finally {
      if (prevFlag === undefined) delete process.env.REQUIRE_CONTAINER_SANDBOX;
      else process.env.REQUIRE_CONTAINER_SANDBOX = prevFlag;
    }
  }
});

test('normalizeSandboxHarnessCode fixes double-escaped AI harnesses without altering valid string literals', async () => {
  // 1. Single-line double-escaped FastAPI harness (escaped \n + escaped \")
  const doubleEscaped =
    'import solution\\nfrom fastapi.testclient import TestClient\\n\\ndef test_hello():\\n\\tclient = TestClient(solution.app)\\n\\tassert client.get(\\"/hello\\").json() == {\\"message\\": \\"Hello, World!\\"}';
  const normalized = normalizeSandboxHarnessCode(doubleEscaped, 'python');
  assert.ok(normalized.includes('\n'));
  assert.ok(!normalized.includes('\\"'));
  assert.ok(normalized.includes('client.get("/hello").json() == {"message": "Hello, World!"}'));

  // 2. Multiline fenced harness with over-escaped quotes
  const fencedOverEscaped = [
    '```python',
    'import solution',
    'def check():',
    '    assert solution.hello() == {\\"message\\": \\"Hello, World!\\"}',
    '```',
  ].join('\n');
  const normalizedFenced = normalizeSandboxHarnessCode(fencedOverEscaped, 'python');
  assert.ok(!normalizedFenced.startsWith('```'));
  assert.ok(!normalizedFenced.endsWith('```'));
  assert.ok(normalizedFenced.includes('{"message": "Hello, World!"}'));

  // 3. Valid Python harness containing valid string escapes stays untouched
  const alreadyValid = [
    'import solution',
    'def check():',
    '    msg = "line1\\nline2 \\"quoted\\""',
    '    assert "\\n" in msg',
    'TESTS = [("valid escapes preserved", check)]',
  ].join('\n');
  assert.equal(normalizeSandboxHarnessCode(alreadyValid, 'python'), alreadyValid);

  // 4. End-to-end sandbox execution with double-escaped Python harness & test_* auto-discovery
  const { detectRuntimeCapabilities } = await import('./exercises');
  if (detectRuntimeCapabilities().python.supported) {
    const res = await executePracticeCodeInSandbox({
      submissionId: 'sub-py-norm',
      language: 'python',
      learnerCode: 'def hello():\n    return {"message": "Hello, World!"}\n',
      harnessCode:
        'import solution\\n\\ndef test_hello():\\n    assert solution.hello() == {\\"message\\": \\"Hello, World!\\"}',
      allowDevSubprocessInTest: true,
    });
    assert.equal(res.passed, true);
    assert.equal(res.passedTests, 1);
    assert.equal(res.totalTests, 1);
  }
});

test('sandboxRunner aliases common learner module names like student_code to solution', async () => {
  // JS/TS alias rewriting
  const jsRewritten = normalizeSandboxHarnessCode(
    `const mod = require('./student_code');\nconst tests = [{ name: 'ok', fn: () => {} }];`,
    'javascript'
  );
  assert.ok(jsRewritten.includes(`require('./solution')`));

  const tsRewritten = normalizeSandboxHarnessCode(
    `import { greet } from './user_code.ts';`,
    'typescript'
  );
  assert.ok(tsRewritten.includes(`from './solution.ts'`));

  // Python `import student_code` / `from student_code import ...` alias
  const { detectRuntimeCapabilities } = await import('./exercises');
  if (detectRuntimeCapabilities().python.supported) {
    const res = await executePracticeCodeInSandbox({
      submissionId: 'sub-py-alias',
      language: 'python',
      learnerCode: 'def hello():\n    return {"message": "Hello, World!"}\n',
      harnessCode:
        'import student_code\nfrom student_code import hello\n\nTESTS = [("uses student_code alias", lambda: None if student_code.hello() == {"message": "Hello, World!"} and hello()["message"] == "Hello, World!" else (_ for _ in ()).throw(AssertionError("mismatch")))]',
      allowDevSubprocessInTest: true,
    });
    assert.equal(res.passed, true);
    assert.equal(res.passedTests, 1);
    assert.equal(res.totalTests, 1);
  }
});

test('sandboxRunner executes unittest.TestCase and top-level assert harnesses while rejecting assertion-free harnesses', async () => {
  const { detectRuntimeCapabilities } = await import('./exercises');
  if (!detectRuntimeCapabilities().python.supported) return;

  // 1. Top-level assert script importing student_code (no TESTS list and no def test_*)
  const assertPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-toplevel-pass',
    language: 'python',
    learnerCode: 'def hello():\n    return {"message": "Hello, World!"}\n',
    harnessCode:
      'import student_code\nassert student_code.hello() == {"message": "Hello, World!"}\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(assertPass.passed, true);
  assert.equal(assertPass.passedTests, 1);
  assert.equal(assertPass.totalTests, 1);

  const assertFail = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-toplevel-fail',
    language: 'python',
    learnerCode: 'def hello():\n    return {"message": "Wrong"}\n',
    harnessCode:
      'import student_code\nassert student_code.hello() == {"message": "Hello, World!"}\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(assertFail.passed, false);

  // 2. unittest.TestCase class with unittest.main() call
  const unittestPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-unittest',
    language: 'python',
    learnerCode: 'def hello():\n    return {"message": "Hello, World!"}\n',
    harnessCode: [
      'import unittest',
      'from student_code import hello',
      'class TestHello(unittest.TestCase):',
      '    def test_greeting(self):',
      '        self.assertEqual(hello(), {"message": "Hello, World!"})',
      'if __name__ == "__main__":',
      '    unittest.main()',
    ].join('\n'),
    allowDevSubprocessInTest: true,
  });
  assert.equal(unittestPass.passed, true);
  assert.equal(unittestPass.passedTests, 1);
  assert.equal(unittestPass.totalTests, 1);

  // 3. Assertion-free harness must NEVER produce a false pass
  const emptyHarness = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-empty-harness',
    language: 'python',
    learnerCode: 'def hello():\n    return {"message": "Hello, World!"}\n',
    harnessCode: 'import student_code\nx = 1\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(emptyHarness.passed, false);
  assert.equal(emptyHarness.totalTests, 0);
});

test('sandboxRunner exposes learner public symbols directly for importless harnesses without collecting learner test_* helpers', async () => {
  const { detectRuntimeCapabilities } = await import('./exercises');
  if (!detectRuntimeCapabilities().python.supported) return;

  // 1. Top-level assertion harness calling get_curl_command() without import
  const topLevelPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-direct-sym-pass',
    language: 'python',
    learnerCode:
      'def get_curl_command():\n    return "curl http://127.0.0.1:8000/hello"\n',
    harnessCode:
      'assert get_curl_command() == "curl http://127.0.0.1:8000/hello"\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(topLevelPass.passed, true);
  assert.equal(topLevelPass.passedTests, 1);
  assert.equal(topLevelPass.totalTests, 1);

  const topLevelFail = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-direct-sym-fail',
    language: 'python',
    learnerCode:
      'def get_curl_command():\n    return "curl http://localhost:8000"\n',
    harnessCode:
      'assert get_curl_command() == "curl http://127.0.0.1:8000/hello"\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(topLevelFail.passed, false);

  // 2. def test_* harness calling get_curl_command() directly without import
  const testFnPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-direct-sym-fn-pass',
    language: 'python',
    learnerCode:
      'def get_curl_command():\n    return "curl http://127.0.0.1:8000/hello"\n',
    harnessCode:
      'def test_curl():\n    assert get_curl_command() == "curl http://127.0.0.1:8000/hello"\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(testFnPass.passed, true);
  assert.equal(testFnPass.passedTests, 1);
  assert.equal(testFnPass.totalTests, 1);

  // 3. Learner missing get_curl_command still fails honestly with NameError
  const missingSym = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-direct-sym-missing',
    language: 'python',
    learnerCode: 'def other():\n    return "nope"\n',
    harnessCode:
      'assert get_curl_command() == "curl http://127.0.0.1:8000/hello"\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(missingSym.passed, false);
  assert.match(missingSym.stderr, /NameError/);

  // 4. Learner test_* function must not be collected as a grading test
  const learnerFakeTest = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-learner-test-helper',
    language: 'python',
    learnerCode: 'def test_fake():\n    pass\n',
    harnessCode: 'x = 1\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(learnerFakeTest.passed, false);
  assert.equal(learnerFakeTest.totalTests, 0);
});

test('sandboxRunner safely rewrites allowlisted __import__("pkg") in harnesses while blocking dangerous harness/learner imports', async () => {
  const { detectRuntimeCapabilities, resolvePythonInterpreter } = await import('./exercises');
  const { execFileSync } = await import('node:child_process');
  const caps = detectRuntimeCapabilities();
  if (!caps.python.supported) return;

  // 1a. Generic Python package harness using __import__("json") always runs when Python is available
  const jsonHarness = [
    'import main',
    'assert getattr(main, "title", None) == __import__("json").loads(\'"Text-Image Generator"\')',
  ].join('\n');
  const jsonPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-json-import',
    language: 'python',
    learnerCode: 'title = "Text-Image Generator"\n',
    harnessCode: jsonHarness,
    allowDevSubprocessInTest: true,
  });
  assert.equal(jsonPass.passed, true);

  // 1b. Exact FastAPI harness using __import__('fastapi').FastAPI executes safely and passes valid solution
  let hasFastApiAndHttpx = false;
  try {
    const py = resolvePythonInterpreter();
    if (py.ok) {
      execFileSync(py.cmd, [...py.prefixArgs, '-c', 'import fastapi, httpx'], {
        stdio: 'ignore',
      });
      hasFastApiAndHttpx = true;
    }
  } catch {
    hasFastApiAndHttpx = false;
  }

  if (hasFastApiAndHttpx) {
    const fastapiHarness = [
      'import pytest',
      'import main',
      'from fastapi.testclient import TestClient',
      'tests = [',
      '    (lambda: getattr(main, "app", None) is None, "ensure app exists"),',
      '    (lambda: not isinstance(main.app, __import__("fastapi").FastAPI), "ensure FastAPI type"),',
      '    (lambda: main.app.title != "Text-Image Generator", "ensure title"),',
      ']',
      'def test_app_initialization():',
      '    for check, desc in tests:',
      '        assert not check(), desc',
      '    with TestClient(main.app) as client:',
      '        response = client.get("/")',
      '        assert response.status_code == 404',
    ].join('\n');

    const passRes = await executePracticeCodeInSandbox({
      submissionId: 'sub-py-fastapi-import',
      language: 'python',
      learnerCode:
        'from fastapi import FastAPI\napp = FastAPI(title="Text-Image Generator")\n',
      harnessCode: fastapiHarness,
      allowDevSubprocessInTest: true,
    });
    assert.equal(passRes.passed, true);
    assert.equal(passRes.passedTests, 1);
    assert.equal(passRes.totalTests, 1);

    const failRes = await executePracticeCodeInSandbox({
      submissionId: 'sub-py-fastapi-import-fail',
      language: 'python',
      learnerCode: 'from fastapi import FastAPI\napp = FastAPI(title="Wrong")\n',
      harnessCode: fastapiHarness,
      allowDevSubprocessInTest: true,
    });
    assert.equal(failRes.passed, false);
    assert.equal(failRes.status, 'failed');
  }

  // 2. Dangerous __import__('os') inside harness is STILL security_blocked
  const blockedHarness = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-blocked-harness-import',
    language: 'python',
    learnerCode: 'x = 1\n',
    harnessCode: 'assert __import__("os").name\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(blockedHarness.status, 'security_blocked');
  assert.match(blockedHarness.blockedReason ?? '', /^\[harness\.txt\]/);

  // 3. Learner code calling __import__('fastapi') is STILL security_blocked
  const blockedLearner = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-blocked-learner-import',
    language: 'python',
    learnerCode: 'mod = __import__("fastapi")\n',
    harnessCode: 'assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(blockedLearner.status, 'security_blocked');
  assert.match(blockedLearner.blockedReason ?? '', /^\[solution\.py\]/);
});

test('sandboxRunner materializes explicit entryFileName (main.py), isolates runs, and blocks private harness/sys.modules tampering', async () => {
  const { detectRuntimeCapabilities } = await import('./exercises');
  const caps = detectRuntimeCapabilities();
  if (!caps.python.supported) return;

  // 1. Explicit entryFileName: main.py writes main.py and lets harness import main cleanly
  const mainRun = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-entry-main',
    language: 'python',
    entryFileName: 'main.py',
    learnerCode: 'TITLE = "Text-Image Generator"\n',
    harnessCode: [
      'import importlib',
      'm = importlib.import_module("main")',
      'assert m.TITLE == "Text-Image Generator"',
    ].join('\n'),
    allowDevSubprocessInTest: true,
  });
  assert.equal(mainRun.passed, true);
  assert.equal(mainRun.totalTests, 1);

  // 2. Subsequent legacy run using default solution.py has zero stale module contamination from main.py
  const legacyRun = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-entry-solution',
    language: 'python',
    learnerCode: 'TITLE = "Legacy App"\n',
    harnessCode: 'import solution\nassert solution.TITLE == "Legacy App"\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(legacyRun.passed, true);

  // 3. Untrusted learner code attempting to read __harness__ or tamper with sys.modules is strictly blocked
  const harnessReadAttempt = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-tamper-harness',
    language: 'python',
    entryFileName: 'main.py',
    learnerCode: 'data = open("__harness__.py").read()\n',
    harnessCode: 'assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(harnessReadAttempt.status, 'security_blocked');
  assert.match(harnessReadAttempt.blockedReason ?? '', /^\[main\.py\]/);

  const sysModulesAttempt = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-tamper-sysmodules',
    language: 'python',
    entryFileName: 'main.py',
    learnerCode: 'import sys\nsys.modules["x"] = None\n',
    harnessCode: 'assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(sysModulesAttempt.status, 'security_blocked');
  assert.match(sysModulesAttempt.blockedReason ?? '', /^\[main\.py\]/);
});

test('sandboxRunner handles dict-list TESTS harnesses, run_tests() entrypoints, and top-level AssertionError failures cleanly', async () => {
  const { detectRuntimeCapabilities } = await import('./exercises');
  if (!detectRuntimeCapabilities().python.supported) return;

  // 1. Dict-list TESTS with for-loop assertions (pass & fail)
  const dictLoopHarness = [
    'from solution import greet',
    'TESTS = [',
    '    {"name": "default greeting", "arg": "World", "expected": "Hello, World!"},',
    '    {"name": "custom greeting", "arg": "Alice", "expected": "Hello, Alice!"},',
    ']',
    'for t in TESTS:',
    '    assert greet(t["arg"]) == t["expected"], f"Mismatch for {t[\'name\']}"',
  ].join('\n');

  const dictLoopPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-dict-loop-pass',
    language: 'python',
    learnerCode: 'def greet(name):\n    return f"Hello, {name}!"\n',
    harnessCode: dictLoopHarness,
    allowDevSubprocessInTest: true,
  });
  assert.equal(dictLoopPass.passed, true);
  assert.equal(dictLoopPass.status, 'passed');
  assert.equal(dictLoopPass.passedTests, 2);
  assert.equal(dictLoopPass.totalTests, 2);

  const dictLoopFail = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-dict-loop-fail',
    language: 'python',
    learnerCode: 'def greet(name):\n    return "Wrong"\n',
    harnessCode: dictLoopHarness,
    allowDevSubprocessInTest: true,
  });
  assert.equal(dictLoopFail.passed, false);
  assert.equal(dictLoopFail.status, 'failed');
  assert.equal(dictLoopFail.passedTests, 0);
  assert.equal(dictLoopFail.totalTests, 1);
  assert.match(dictLoopFail.testResults[0]?.message ?? '', /Mismatch for default greeting/);

  // 2. Dict-list TESTS + def run_tests() + if __name__ == "__main__": run_tests()
  const runTestsHarness = [
    'from solution import status',
    'TESTS = [{"name": "status ok", "expected": {"status": "ok"}}]',
    'def run_tests():',
    '    for t in TESTS:',
    '        assert status() == t["expected"], "status payload mismatch"',
    'if __name__ == "__main__":',
    '    run_tests()',
  ].join('\n');

  const runTestsPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-run-tests-pass',
    language: 'python',
    learnerCode: 'def status():\n    return {"status": "ok"}\n',
    harnessCode: runTestsHarness,
    allowDevSubprocessInTest: true,
  });
  assert.equal(runTestsPass.passed, true);
  assert.equal(runTestsPass.passedTests, 1);
  assert.equal(runTestsPass.totalTests, 1);

  const runTestsFail = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-run-tests-fail',
    language: 'python',
    learnerCode: 'def status():\n    return {"status": "down"}\n',
    harnessCode: runTestsHarness,
    allowDevSubprocessInTest: true,
  });
  assert.equal(runTestsFail.passed, false);
  assert.equal(runTestsFail.status, 'failed');
  assert.equal(runTestsFail.totalTests, 1);
  assert.match(runTestsFail.testResults[0]?.message ?? '', /status payload mismatch/);

  // 3. Top-level AssertionError produces structured failed test result instead of 0/0 runtime_error
  const topAssertFail = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-top-assert-fail',
    language: 'python',
    learnerCode: 'def hello():\n    return {"message": "Wrong"}\n',
    harnessCode:
      'from solution import hello\nassert hello() == {"message": "Hello, World!"}, "greeting mismatch"\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(topAssertFail.passed, false);
  assert.equal(topAssertFail.status, 'failed');
  assert.equal(topAssertFail.passedTests, 0);
  assert.equal(topAssertFail.totalTests, 1);
  assert.match(topAssertFail.testResults[0]?.message ?? '', /greeting mismatch/);
});

test('ensureContainerReadableSubmissionDir makes mounted submission directory and files readable by non-root container UID', async () => {
  const { ensureContainerReadableSubmissionDir } = await import('./sandboxRunner');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-chmod-test-'));
  try {
    fs.chmodSync(tmpDir, 0o700);
    const filePath = path.join(tmpDir, '__harness__.py');
    fs.writeFileSync(filePath, 'print("ok")\n', 'utf-8');
    ensureContainerReadableSubmissionDir(tmpDir);
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(tmpDir).mode & 0o777, 0o755);
      assert.equal(fs.statSync(filePath).mode & 0o777, 0o644);
    } else {
      assert.ok(fs.existsSync(filePath));
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
