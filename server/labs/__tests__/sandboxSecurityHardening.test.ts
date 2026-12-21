import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import type { PracticeExerciseFull, PracticeSession, WorkspaceSnapshot } from '../../../shared/types';
import { evaluatePracticeSubmission } from '../../adaptive/practiceEvaluator';
import {
  mapPracticeAttemptToEvidenceSpec,
  sanitizePracticeSessionForClient,
} from '../../adaptive/practiceSelector';
import { resolveRepositoryForLearner } from '../../data/repositoryFactory';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';
import {
  buildBwrapRunArgs,
  buildContainerRunArgs,
  buildMinimalEnv,
  buildNsjailRunArgs,
  ContainerSandboxAdapter,
  detectContainerCapabilities,
  executeLabInSandbox,
  executePracticeCodeInSandbox,
  resolveSandboxExecutionPolicy,
} from '../sandboxRunner';

const UNAVAILABLE_CAPS = {
  dockerCliInstalled: false,
  dockerDaemonReachable: false,
  podmanInstalled: false,
  nsjailInstalled: false,
  bwrapInstalled: false,
  productionMultiTenantIsolated: false,
  recommendedProductionBackend: 'Rootless Docker',
  unavailableReason: 'No container runtime installed.',
};

const DOCKER_CAPS = {
  dockerCliInstalled: true,
  dockerDaemonReachable: true,
  podmanInstalled: false,
  nsjailInstalled: false,
  bwrapInstalled: false,
  productionMultiTenantIsolated: true,
  recommendedProductionBackend: 'Rootless Docker',
};

// ============================================================================
// Group 1: OS / Container Policy & Adapter Boundary Verification
// ============================================================================

test('[Policy] fail-closed runtime selection enforces container isolation in production and default dev', async () => {
  // Production MUST fail closed even if ALLOW_DEV_SUBPROCESS_SANDBOX=true or allowDevSubprocessInTest=true
  const prodUnavailable = resolveSandboxExecutionPolicy({
    env: {
      NODE_ENV: 'production',
      ALLOW_DEV_SUBPROCESS_SANDBOX: 'true',
      SANDBOX_EXECUTION_MODE: 'dev_subprocess',
    },
    containerCaps: UNAVAILABLE_CAPS,
    allowDevSubprocessInTest: true,
  });
  assert.equal(prodUnavailable.selectedBackend, 'unavailable');
  assert.equal(prodUnavailable.configuredMode, 'container_required');
  assert.equal(prodUnavailable.productionMultiTenantSafe, false);
  assert.equal(prodUnavailable.devFallbackExplicitlyEnabled, false);
  assert.match(prodUnavailable.unavailableReason ?? '', /disabled in production/i);

  // Production with Docker daemon selects container_sandbox
  const prodDocker = resolveSandboxExecutionPolicy({
    env: { NODE_ENV: 'production' },
    containerCaps: DOCKER_CAPS,
  });
  assert.equal(prodDocker.selectedBackend, 'container_sandbox');
  assert.equal(prodDocker.containerRuntime, 'docker');
  assert.equal(prodDocker.productionMultiTenantSafe, true);

  // Local non-test dev without opt-in MUST fail closed (no silent dev_subprocess fallback)
  const devDefaultClosed = resolveSandboxExecutionPolicy({
    env: { NODE_ENV: 'development' },
    containerCaps: UNAVAILABLE_CAPS,
  });
  assert.equal(devDefaultClosed.selectedBackend, 'unavailable');
  assert.match(devDefaultClosed.unavailableReason ?? '', /ALLOW_DEV_SUBPROCESS_SANDBOX=true/);

  // Explicit non-production dev opt-in selects dev_subprocess with explicit non-production warning
  const devOptIn = resolveSandboxExecutionPolicy({
    env: { NODE_ENV: 'development', ALLOW_DEV_SUBPROCESS_SANDBOX: 'true' },
    containerCaps: UNAVAILABLE_CAPS,
  });
  assert.equal(devOptIn.selectedBackend, 'dev_subprocess');
  assert.equal(devOptIn.productionMultiTenantSafe, false);
  assert.equal(devOptIn.devFallbackExplicitlyEnabled, true);
  assert.match(devOptIn.developmentWarning ?? '', /not production-safe/i);

  // REQUIRE_CONTAINER_SANDBOX=true overrides ALLOW_DEV_SUBPROCESS_SANDBOX=true
  const requiredContainer = resolveSandboxExecutionPolicy({
    env: {
      NODE_ENV: 'development',
      REQUIRE_CONTAINER_SANDBOX: 'true',
      ALLOW_DEV_SUBPROCESS_SANDBOX: 'true',
    },
    containerCaps: UNAVAILABLE_CAPS,
  });
  assert.equal(requiredContainer.selectedBackend, 'unavailable');
});

test('[Adapter] Container, Bubblewrap, and Nsjail builders enforce non-root, read-only, no-network, resource limits', async () => {
  const dockerArgs = buildContainerRunArgs({
    image: 'python:3.11-alpine',
    workspaceHostDir: '/tmp/ws-123',
    containerName: 'sf-sbx-test',
    command: ['python3', '-I', '-B', '/submission/__harness__.py'],
  });
  for (const requiredFlag of [
    '--rm',
    '--init',
    '--name',
    'sf-sbx-test',
    '--user',
    '65532:65532',
    '--read-only',
    '--network=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--memory=128m',
    '--memory-swap=128m',
    '--cpus=0.5',
    '--pids-limit=32',
    '/tmp:rw,noexec,nosuid,size=32m',
    '/workspace:rw,noexec,nosuid,size=64m',
    '/tmp/ws-123:/submission:ro',
  ]) {
    assert.ok(dockerArgs.includes(requiredFlag), `Missing hardened container flag: ${requiredFlag}`);
  }
  const argsJoined = dockerArgs.join(' ');
  assert.equal(argsJoined.includes('GEMINI_API_KEY'), false);
  assert.equal(argsJoined.includes('DATABASE_URL'), false);

  const bwrapArgs = buildBwrapRunArgs({
    workspaceHostDir: '/tmp/ws-bwrap',
    command: ['python3', '-I', '-B', '/submission/__harness__.py'],
  });
  assert.ok(bwrapArgs.includes('--unshare-all'));
  assert.ok(bwrapArgs.includes('--die-with-parent'));
  assert.ok(bwrapArgs.includes('--clearenv'));
  assert.ok(bwrapArgs.includes('--ro-bind'));

  const nsjailArgs = buildNsjailRunArgs({
    workspaceHostDir: '/tmp/ws-nsjail',
    command: ['python3', '-I', '-B', '/submission/__harness__.py'],
  });
  assert.ok(nsjailArgs.includes('--disable_proc'));
  assert.ok(nsjailArgs.includes('--rlimit_as'));
  assert.ok(nsjailArgs.includes('--cgroup_pids_max'));
});

test('[Fail-Closed Production E2E] executeLabInSandbox & executePracticeCodeInSandbox refuse host execution in NODE_ENV=production when no container exists', async () => {
  const caps = detectContainerCapabilities();
  if (caps.productionMultiTenantIsolated) {
    // Host actually has container/OS sandbox available; assert policy selects container_sandbox.
    const policy = resolveSandboxExecutionPolicy({ env: { NODE_ENV: 'production' }, containerCaps: caps });
    assert.equal(policy.selectedBackend, 'container_sandbox');
    return;
  }

  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllowDev = process.env.ALLOW_DEV_SUBPROCESS_SANDBOX;
  process.env.NODE_ENV = 'production';
  process.env.ALLOW_DEV_SUBPROCESS_SANDBOX = 'true';
  try {
    const pracRes = await executePracticeCodeInSandbox({
      submissionId: 'sub-prod-fail-closed',
      language: 'python',
      learnerCode: 'x = 1',
      harnessCode: 'assert x == 1',
      allowDevSubprocessInTest: true,
    });
    assert.equal(pracRes.status, 'unavailable_runtime');
    assert.equal(pracRes.passed, false);
    assert.equal(pracRes.infrastructureFailure, true);
    assert.equal(pracRes.blockedSource, 'infrastructure');

    const labRes = await executeLabInSandbox({
      submissionId: 'lab-prod-fail-closed',
      exerciseId: 'lab-py-lru',
      language: 'python',
      files: [{ name: 'lru_cache.py', language: 'python', content: 'x = 1' }],
      allowDevSubprocessInTest: true,
    });
    assert.equal(labRes.status, 'unavailable_runtime');
    assert.equal(labRes.infrastructureFailure, true);

    const adapter = new ContainerSandboxAdapter();
    const adapterRes = await adapter.execute({
      submissionId: 'ctr-fail-closed',
      exerciseId: 'lab-py-lru',
      language: 'python',
      files: [{ name: 'lru_cache.py', language: 'python', content: 'x = 1' }],
    });
    assert.equal(adapterRes.status, 'unavailable_runtime');
    assert.equal(adapterRes.infrastructureFailure, true);
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevAllowDev === undefined) delete process.env.ALLOW_DEV_SUBPROCESS_SANDBOX;
    else process.env.ALLOW_DEV_SUBPROCESS_SANDBOX = prevAllowDev;
  }
});

// ============================================================================
// Group 2: Application-Level Defense-in-Depth Tests (dev_subprocess)
// Note: These verify static AST/regex + CPython sys.addaudithook + stripped env
// + tree cleanup in host subprocess mode (not OS/container virtualization).
// ============================================================================

test('[App Guard: dev_subprocess] blocks filesystem reads/writes outside workspace and private harness reads (static & runtime audit hook)', async () => {
  // 1. Static catch: comma-separated restricted imports, aliased OS calls, pathlib, drive-letter open
  for (const snippet of [
    'import json, socket\n',
    'import pathlib\n',
    'import os as o\no.system("echo hi")\n',
    'from posix import system\n',
    'open("C:/Windows/System32/drivers/etc/hosts", "r").read()\n',
    'open("../secret.txt", "r").read()\n',
  ]) {
    const res = await executePracticeCodeInSandbox({
      submissionId: 'prac-static-fs',
      language: 'python',
      learnerCode: snippet,
      harnessCode: 'def test_ok():\n    assert True\n',
      allowDevSubprocessInTest: true,
    });
    assert.equal(res.status, 'security_blocked', `Expected static security_blocked for: ${snippet}`);
    assert.equal(res.blockedSource, 'learner_code');
  }

  // 2. Runtime sys.addaudithook catch: string concatenation bypass attempting to read __harness__.py
  const readHarnessAttempt = await executePracticeCodeInSandbox({
    submissionId: 'prac-aud-harness',
    language: 'python',
    learnerCode: 'secret_data = open("__har" + "ness__.py", "r").read()\n',
    harnessCode: 'def test_ok():\n    assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(readHarnessAttempt.status, 'security_blocked');
  assert.equal(readHarnessAttempt.blockedSource, 'learner_code');
  assert.equal(readHarnessAttempt.stdout.includes('RESULT_MARKER'), false);

  // 3. Runtime sys.addaudithook catch: outside workspace file read via dynamically constructed path
  const hostSecretFile = path.join(os.tmpdir(), `sf-host-secret-${Date.now()}.txt`);
  fs.writeFileSync(hostSecretFile, 'TOP_HOST_SECRET_12345', 'utf-8');
  try {
    const encodedPath = JSON.stringify(hostSecretFile);
    const dynamicRead = await executePracticeCodeInSandbox({
      submissionId: 'prac-aud-read-outside',
      language: 'python',
      learnerCode: `p = "".join(list(${encodedPath}))\nleak = open(p, "r").read()\n`,
      harnessCode: 'def test_ok():\n    assert True\n',
      allowDevSubprocessInTest: true,
    });
    assert.equal(dynamicRead.status, 'security_blocked');
    assert.equal(dynamicRead.blockedSource, 'learner_code');
    assert.equal(dynamicRead.stdout.includes('TOP_HOST_SECRET_12345'), false);

    // 4. Runtime sys.addaudithook catch: outside workspace file write
    const hostWriteTarget = path.join(os.tmpdir(), `sf-host-pwn-${Date.now()}.txt`);
    const dynamicWrite = await executePracticeCodeInSandbox({
      submissionId: 'prac-aud-write-outside',
      language: 'python',
      learnerCode: `p = "".join(list(${JSON.stringify(hostWriteTarget)}))\nopen(p, "w").write("pwned")\n`,
      harnessCode: 'def test_ok():\n    assert True\n',
      allowDevSubprocessInTest: true,
    });
    assert.equal(dynamicWrite.status, 'security_blocked');
    assert.equal(fs.existsSync(hostWriteTarget), false);
  } finally {
    fs.rmSync(hostSecretFile, { force: true });
  }
});

test('[App Guard: dev_subprocess] blocks outbound network, non-socketpair local sockets, and child-process spawn while keeping FastAPI TestClient working', async () => {
  const impExpr = '(__builtins__["__im" + "port__"] if isinstance(__builtins__, dict) else getattr(__builtins__, "__im" + "port__"))';

  // 1a. Runtime audit hook blocks external socket connection even when import bypasses static regex
  const extSocketAttempt = await executePracticeCodeInSandbox({
    submissionId: 'prac-aud-net-ext',
    language: 'python',
    learnerCode: [
      `smod = ${impExpr}("soc" + "ket")`,
      's = smod.socket()',
      's.connect(("8.8.8.8", 53))',
    ].join('\n'),
    harnessCode: 'def test_ok():\n    assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(extSocketAttempt.status, 'security_blocked');
  assert.equal(extSocketAttempt.blockedSource, 'learner_code');

  // 1b. Runtime audit hook blocks local service socket probing (e.g. 127.0.0.1:3000)
  const localSocketAttempt = await executePracticeCodeInSandbox({
    submissionId: 'prac-aud-net-local',
    language: 'python',
    learnerCode: [
      `smod = ${impExpr}("soc" + "ket")`,
      's = smod.socket()',
      's.connect(("127.0.0.1", 3000))',
    ].join('\n'),
    harnessCode: 'def test_ok():\n    assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(localSocketAttempt.status, 'security_blocked');
  assert.equal(localSocketAttempt.blockedSource, 'learner_code');

  // 1c. Runtime audit hook blocks runtime subprocess.Popen even when import bypasses static regex
  const runtimeSubprocAttempt = await executePracticeCodeInSandbox({
    submissionId: 'prac-aud-subproc-runtime',
    language: 'python',
    learnerCode: [
      `subp = ${impExpr}("sub" + "process")`,
      'subp.Popen(["python", "-V"])',
    ].join('\n'),
    harnessCode: 'def test_ok():\n    assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(runtimeSubprocAttempt.status, 'security_blocked');
  assert.equal(runtimeSubprocAttempt.blockedSource, 'learner_code');

  // Direct test of runtime hook blocking urllib / socket connect & asyncio subprocess without literal import syntax:
  const execDynamicSocket = await executePracticeCodeInSandbox({
    submissionId: 'prac-aud-net-asyncio',
    language: 'python',
    learnerCode: [
      'import asyncio',
      'async def attack():',
      '    return await asyncio.open_connection("8.8.8.8", 53)',
      'asyncio.run(attack())',
    ].join('\n'),
    harnessCode: 'def test_ok():\n    assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(execDynamicSocket.status, 'security_blocked');
  assert.equal(execDynamicSocket.blockedSource, 'learner_code');

  // 2. Asyncio subprocess spawn blocked statically
  const asyncProc = await executePracticeCodeInSandbox({
    submissionId: 'prac-static-subproc',
    language: 'python',
    learnerCode: 'import asyncio\nasync def run():\n    await asyncio.create_subprocess_exec("whoami")\n',
    harnessCode: 'def test_ok():\n    assert True\n',
    allowDevSubprocessInTest: true,
  });
  assert.equal(asyncProc.status, 'security_blocked');
  assert.equal(asyncProc.blockedSource, 'learner_code');

  // 3. FastAPI TestClient + async route still execute cleanly under CPython audit hook!
  const fastApiRes = await executePracticeCodeInSandbox({
    submissionId: 'prac-fastapi-audit-ok',
    language: 'python',
    entryFileName: 'main.py',
    learnerCode: [
      'from fastapi import FastAPI',
      'app = FastAPI(title="Text-Image Generator")',
      '@app.get("/ping")',
      'async def ping():',
      '    return {"ok": True}',
    ].join('\n'),
    harnessCode: [
      'from fastapi import FastAPI',
      'from fastapi.testclient import TestClient',
      'import main',
      'def test_title():',
      '    assert isinstance(main.app, FastAPI)',
      '    assert main.app.title == "Text-Image Generator"',
      'def test_ping():',
      '    r = TestClient(main.app).get("/ping")',
      '    assert r.status_code == 200 and r.json() == {"ok": True}',
    ].join('\n'),
    requiredPackages: ['fastapi'],
    allowDevSubprocessInTest: true,
  });
  assert.equal(fastApiRes.status, 'passed', fastApiRes.stderr);
  assert.equal(fastApiRes.passedTests, 2);
  assert.equal(fastApiRes.sandboxIsolation.auditHookApplied, true);
  assert.equal(fastApiRes.sandboxIsolation.productionMultiTenantSafe, false);
});

test('[App Guard: dev_subprocess] scrubs host credentials/secrets from child env and caps output/file sizes and timeouts', async () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevDb = process.env.DATABASE_URL;
  const prevCred = process.env.AI_CREDENTIALS_SECRET;
  process.env.GEMINI_API_KEY = 'SUPER_SECRET_GEMINI_999';
  process.env.DATABASE_URL = 'postgres://admin:topsecret@localhost:5432/prod';
  process.env.AI_CREDENTIALS_SECRET = 'TOP_SECRET_CRED_KEY_321';

  try {
    // 1. Check host secrets & host LOCALAPPDATA are scrubbed from minimal child environment
    const scrubbedEnv = buildMinimalEnv(os.tmpdir());
    assert.equal(scrubbedEnv.GEMINI_API_KEY, undefined);
    assert.equal(scrubbedEnv.DATABASE_URL, undefined);
    assert.equal(scrubbedEnv.AI_CREDENTIALS_SECRET, undefined);
    if (process.platform === 'win32') {
      assert.equal(scrubbedEnv.LOCALAPPDATA, os.tmpdir());
    }

    const envCheck = await executePracticeCodeInSandbox({
      submissionId: 'prac-env-scrub',
      language: 'python',
      learnerCode: 'ANSWER = 42\n',
      harnessCode: [
        'from solution import ANSWER',
        'def test_answer():',
        '    assert ANSWER == 42',
      ].join('\n'),
      allowDevSubprocessInTest: true,
    });
    assert.equal(envCheck.status, 'passed');
    assert.equal(envCheck.sandboxIsolation.strippedEnv, true);

    // 2. Check oversized submission (> 64KB) rejected prior to execution
    const oversized = await executePracticeCodeInSandbox({
      submissionId: 'prac-oversize',
      language: 'python',
      learnerCode: `x = "${'A'.repeat(70 * 1024)}"\n`,
      harnessCode: 'def test_ok():\n    assert True\n',
      allowDevSubprocessInTest: true,
    });
    assert.equal(oversized.status, 'security_blocked');

    // 3. Check stdout flood is truncated cleanly at MAX_OUTPUT_BYTES (32KB) and temp dir is removed
    const subPrefix = 'skillforge-prac-prac-flood-timeout-';
    const floodRes = await executePracticeCodeInSandbox({
      submissionId: 'prac-flood-timeout',
      language: 'python',
      learnerCode: 'while True:\n    print("X" * 2000)\n',
      harnessCode: 'from solution import *\ndef test_ok():\n    assert True\n',
      timeoutMs: 600,
      allowDevSubprocessInTest: true,
    });
    assert.equal(floodRes.status, 'timeout');
    assert.equal(floodRes.timedOut, true);
    assert.ok(Buffer.byteLength(floodRes.stdout, 'utf8') <= 32 * 1024 + 256);

    const afterDirs = fs
      .readdirSync(os.tmpdir())
      .filter((n) => n.startsWith(subPrefix));
    assert.equal(afterDirs.length, 0);
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
    if (prevCred === undefined) delete process.env.AI_CREDENTIALS_SECRET;
    else process.env.AI_CREDENTIALS_SECRET = prevCred;
  }
});

// ============================================================================
// Group 3: Private Assessment Protection & Formative / Authoritative Boundary
// ============================================================================

test('[Private Assessment Security] formative quick-run with public fixtures never executes private harness, non-executed submit hides referenceSolution, and workspace paths redact', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-sec-boundary-');
  const prevDataDir = process.env.SKILLFORGE_DATA_DIR;
  process.env.SKILLFORGE_DATA_DIR = dataDir;

  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter({}));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;

  try {
    const wsRes = await fetch(`${baseUrl}/workspace`);
    const ws = (await wsRes.json()) as WorkspaceSnapshot;
    const lp = ws.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const compId = mod.competencyIds[0];

    const repo = resolveRepositoryForLearner(undefined, process.env);
    const PRIVATE_SECRET = 'PRIVATE_HARNESS_MARKER_ZXQ99';
    const REF_SECRET = 'from fastapi import FastAPI\napp = FastAPI(title="Text-Image Generator")';
    const sessionId = 'prac-sec-boundary-1';
    const exercise: PracticeExerciseFull = {
      id: 'ex-sec-boundary-1',
      mode: 'guided',
      difficulty: 'Beginner',
      format: 'code_writing',
      title: 'Initialize FastAPI App',
      prompt: 'Initialize FastAPI(title="Text-Image Generator")',
      instructions: ['app.title equals Text-Image Generator'],
      estimatedMinutes: 5,
      targetCompetencyId: compId,
      targetCompetencyCode: ws.competencies[0].code,
      targetCompetencyTitle: ws.competencies[0].title,
      selectionRationale: 'Boundary test',
      patternFingerprint: 'sec-boundary',
      codeLanguage: 'python',
      entryFileName: 'main.py',
      targetSignature: 'main.app (FastAPI)',
      expectedExamples: [{ input: 'import main; print(main.app.title)', output: 'Text-Image Generator' }],
      visibleChecks: [
        {
          id: 'vc-pub-1',
          label: 'Check title',
          input: 'import main; print(main.app.title)',
          expectedOutput: 'Text-Image Generator',
        },
      ],
      starterCode: '# TODO: create app',
      hints: [
        {
          level: 1,
          assistanceLevel: 'small_hint',
          prompt: 'Hint 1',
          guidance: 'Use FastAPI(title="Text-Image Generator")',
        },
      ],
      expectedAnswer: REF_SECRET,
      referenceSolution: REF_SECRET,
      sandboxTestCode: [
        'import main',
        'def test_private_secret():',
        `    print("${PRIVATE_SECRET}")`,
        '    assert main.app.title == "Text-Image Generator"',
      ].join('\n'),
      rubricCriteria: [{ id: 'c1', description: 'Title check', weight: 100, requiredForFullCredit: true }],
      partialCreditGuidance: 'None',
      explanation: 'Sets title.',
      runtimeRequirements: { language: 'python', packages: ['fastapi'], executionMode: 'sandbox' },
      generatedByModel: 'test',
      generatedAt: '2026-12-16T00:00:00Z',
    };

    const session: PracticeSession = {
      id: sessionId,
      userId: ws.user.id,
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: les.id,
      competencyId: compId,
      competencyCode: ws.competencies[0].code,
      competencyTitle: ws.competencies[0].title,
      subject: lp.subject,
      instructionalFormat: 'coding_and_debugging',
      status: 'active',
      currentMode: 'guided',
      currentDifficulty: 'Beginner',
      currentAssistanceLevel: 'independent',
      currentHintIndex: 0,
      workedSolutionRevealedForCurrent: false,
      currentExerciseSubmitted: false,
      currentExercise: exercise,
      attempts: [],
      recentFingerprints: [],
      version: 1,
      processedRequestIds: [],
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
    };
    await repo.createPracticeSession(session);

    // 1. Formative quick-run with public fixtures does NOT execute private harness (no PRIVATE_SECRET in stdout!)
    const qrunRes = await fetch(`${baseUrl}/labs/quick-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: 'python',
        entryFileName: 'main.py',
        practiceSessionId: sessionId,
        code: REF_SECRET,
        fixtures: [
          {
            id: 'vc-pub-1',
            name: 'Check title',
            input: 'import main; print(main.app.title)',
            expectedOutput: 'Text-Image Generator',
          },
        ],
      }),
    });
    const qrunBody = (await qrunRes.json()) as { status: string; passed: boolean; stdout: string; totalTests: number };
    assert.equal(qrunBody.status, 'passed');
    assert.equal(qrunBody.totalTests, 1);
    assert.equal(qrunBody.stdout.includes(PRIVATE_SECRET), false);

    // 2. Security-blocked submission must NOT reveal referenceSolution or workedSolution or host temp path
    const blockedEval = await evaluatePracticeSubmission({
      exercise,
      submission: { codeResponse: 'eval("1+1")' },
      subject: lp.subject,
      attemptId: 'att-sec-blocked',
    });
    assert.equal(blockedEval.sandboxSummary?.status, 'security_blocked');
    assert.equal(blockedEval.sandboxSummary?.executed, false);
    assert.equal(blockedEval.referenceSolution, '');
    assert.equal(blockedEval.referenceSolution.includes(REF_SECRET), false);

    const publicAfterBlocked = sanitizePracticeSessionForClient({
      ...session,
      currentExerciseSubmitted: true,
      attempts: [
        {
          id: 'att-sec-blocked',
          exerciseId: exercise.id,
          exerciseTitle: exercise.title,
          mode: 'guided',
          difficulty: 'Beginner',
          format: 'code_writing',
          targetCompetencyId: compId,
          promptSummary: exercise.prompt,
          patternFingerprint: exercise.patternFingerprint,
          submission: { codeResponse: 'eval("1+1")' },
          assistanceLevel: 'independent',
          hintsUsedCount: 0,
          workedSolutionViewedBeforeSubmit: false,
          evaluation: blockedEval,
          evidenceRecorded: false,
          evidenceReason: 'Sandbox blocked learner code before execution.',
          misconceptionIdsRecorded: [],
          submittedAt: '2026-12-16T00:01:00Z',
        },
      ],
    });
    assert.equal(publicAfterBlocked.currentExercise?.workedSolution, undefined);

    // 3. Infrastructure unavailable_runtime produces zero mastery mutation and redacts workspace path
    const unavailEval = await evaluatePracticeSubmission({
      exercise,
      submission: { codeResponse: REF_SECRET },
      subject: lp.subject,
      attemptId: 'att-unavail',
      sandboxRunner: async () => ({
        id: 'exec-unavail',
        submissionId: 'att-unavail',
        language: 'python',
        status: 'unavailable_runtime',
        passed: false,
        passedTests: 0,
        totalTests: 0,
        testResults: [],
        stdout: '',
        stderr: 'C:\\Users\\Admin\\AppData\\Local\\Temp\\skillforge-prac-123\\main.py unavailable',
        durationMs: 0,
        timedOut: false,
        blockedSource: 'infrastructure',
        infrastructureFailure: true,
        sandboxIsolation: {
          mode: 'container_sandbox',
          productionMultiTenantSafe: true,
          separateProcess: false,
          strippedEnv: true,
          ephemeralWorkspaceCleaned: true,
          networkGuardApplied: true,
          timeoutMs: 4000,
          maxOutputBytes: 32768,
        },
        executedAt: '2026-12-16T00:02:00Z',
      }),
    });
    assert.equal(unavailEval.outcome, 'ambiguous');
    assert.equal(unavailEval.referenceSolution, '');
    assert.equal(unavailEval.sandboxSummary?.stderr.includes('skillforge-prac-123'), false);
    assert.match(unavailEval.sandboxSummary?.stderr ?? '', /<workspace>\//);

    const spec = mapPracticeAttemptToEvidenceSpec({
      exercise,
      evaluation: unavailEval,
      assistanceLevel: 'independent',
      attemptId: 'att-unavail',
    });
    assert.equal(spec.shouldRecord, false);

    // Verify via real HTTP POST /api/practice/sessions/:id/submit that security_blocked does not reveal
    // workedSolution or mutate workspace competency evidence
    const submitBlockedRes = await fetch(`${baseUrl}/practice/sessions/${sessionId}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        submission: { codeResponse: 'eval("1+1")' },
        clientRequestId: 'req-sec-blocked-1',
      }),
    });
    assert.equal(submitBlockedRes.status, 200);
    const submitBlockedBody = (await submitBlockedRes.json()) as {
      session: { currentExercise?: { workedSolution?: unknown } };
      latestAttempt: { evidenceRecorded: boolean; evaluation: { referenceSolution: string } };
    };
    assert.equal(submitBlockedBody.latestAttempt.evidenceRecorded, false);
    assert.equal(submitBlockedBody.latestAttempt.evaluation.referenceSolution, '');
    assert.equal(submitBlockedBody.session.currentExercise?.workedSolution, undefined);

    const wsAfter = (await (await fetch(`${baseUrl}/workspace`)).json()) as WorkspaceSnapshot;
    const compAfter = wsAfter.competencies.find((c) => c.id === compId);
    assert.equal(compAfter?.confidenceScore, ws.competencies[0].confidenceScore);
    assert.equal(wsAfter.competencyEvidence.length, ws.competencyEvidence.length);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    if (prevDataDir === undefined) delete process.env.SKILLFORGE_DATA_DIR;
    else process.env.SKILLFORGE_DATA_DIR = prevDataDir;
    cleanup();
  }
});
