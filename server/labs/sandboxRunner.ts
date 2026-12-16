import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LabExecutionResult,
  LabFile,
  LabLanguage,
  LabTestCaseResult,
} from '../../shared/types';
import { sanitizeEntryFileName } from '../../shared/challengeUtils';
import {
  detectAvailableRuntimes,
  findExerciseById,
  resolvePythonInterpreter,
} from './exercises';

export interface ContainerCapabilities {
  dockerCliInstalled: boolean;
  dockerDaemonReachable: boolean;
  podmanInstalled: boolean;
  nsjailInstalled: boolean;
  bwrapInstalled: boolean;
  productionMultiTenantIsolated: boolean;
  recommendedProductionBackend: string;
  unavailableReason?: string;
}

export interface LabExecutionBackend {
  readonly mode: 'dev_subprocess' | 'container_sandbox';
  readonly productionMultiTenantSafe: boolean;
  execute(params: {
    submissionId: string;
    exerciseId: string;
    language: LabLanguage;
    files: LabFile[];
    timeoutMs?: number;
  }): Promise<LabExecutionResult>;
}

function commandSucceeds(cmd: string, args: string[], timeoutMs = 1500): boolean {
  try {
    execFileSync(cmd, args, { stdio: 'ignore', timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

export function detectContainerCapabilities(): ContainerCapabilities {
  const dockerCliInstalled = commandSucceeds('docker', ['--version']);
  const dockerDaemonReachable = dockerCliInstalled
    ? commandSucceeds('docker', ['info'])
    : false;
  const podmanInstalled = commandSucceeds('podman', ['--version']);
  const nsjailInstalled = commandSucceeds('nsjail', ['--help']);
  const bwrapInstalled = commandSucceeds('bwrap', ['--version']);

  const productionMultiTenantIsolated =
    dockerDaemonReachable || podmanInstalled || nsjailInstalled || bwrapInstalled;

  return {
    dockerCliInstalled,
    dockerDaemonReachable,
    podmanInstalled,
    nsjailInstalled,
    bwrapInstalled,
    productionMultiTenantIsolated,
    recommendedProductionBackend:
      'Rootless Docker / gVisor (runsc) or nsjail ephemeral worker container service',
    ...(productionMultiTenantIsolated
      ? {}
      : {
          unavailableReason:
            'No container daemon or Linux sandbox binary (Docker daemon, Podman, nsjail, or bwrap) is available; isolated multi-tenant container execution is unavailable in this runtime environment.',
        }),
  };
}

/**
 * Builds hardened rootless Docker argument vector for production isolated execution
 * (network disabled, read-only rootfs, dropped capabilities, strict CPU/RAM/PID limits).
 */
export function buildContainerRunArgs(params: {
  image: string;
  workspaceHostDir: string;
  memoryLimit?: string;
  cpuLimit?: string;
  pidsLimit?: number;
  command: string[];
}): string[] {
  return [
    'run',
    '--rm',
    '--init',
    '--read-only',
    '--network=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--memory=${params.memoryLimit ?? '128m'}`,
    `--cpus=${params.cpuLimit ?? '0.5'}`,
    `--pids-limit=${params.pidsLimit ?? 32}`,
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=32m',
    '--tmpfs',
    '/workspace:rw,noexec,nosuid,size=64m',
    '-v',
    `${params.workspaceHostDir}:/submission:ro`,
    '-w',
    '/workspace',
    params.image,
    ...params.command,
  ];
}

export class ContainerSandboxAdapter implements LabExecutionBackend {
  readonly mode = 'container_sandbox' as const;
  readonly productionMultiTenantSafe = true;

  buildInvocation(params: {
    language: LabLanguage;
    workspaceHostDir: string;
    entrypointCommand: string[];
  }): { binary: string; args: string[] } {
    const imageByLang: Record<LabLanguage, string> = {
      javascript: 'node:22-alpine',
      typescript: 'node:22-alpine',
      python: 'python:3.11-alpine',
      go: 'golang:1.22-alpine',
      csharp: 'mcr.microsoft.com/dotnet/sdk:8.0',
    };
    return {
      binary: 'docker',
      args: buildContainerRunArgs({
        image: imageByLang[params.language],
        workspaceHostDir: params.workspaceHostDir,
        command: params.entrypointCommand,
      }),
    };
  }

  async execute(params: {
    submissionId: string;
    exerciseId: string;
    language: LabLanguage;
    files: LabFile[];
    timeoutMs?: number;
  }): Promise<LabExecutionResult> {
    const caps = detectContainerCapabilities();
    const now = new Date().toISOString();
    const timeoutMs = Math.max(
      500,
      Math.min(8000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    );
    const reason =
      caps.unavailableReason ||
      'Container isolation backend required for multi-tenant execution, but container execution is blocked by host infrastructure.';

    return {
      id: `exec-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status: 'security_blocked',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr: reason,
      durationMs: 0,
      timedOut: false,
      blockedReason: reason,
      sandboxIsolation: {
        mode: 'container_sandbox',
        productionMultiTenantSafe: true,
        containerUnavailableReason: reason,
        separateProcess: false,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs,
        maxOutputBytes: MAX_OUTPUT_BYTES,
      },
      executedAt: now,
    };
  }
}

const DEFAULT_TIMEOUT_MS = 4000;
const MAX_OUTPUT_BYTES = 32 * 1024;
const MAX_FILES_COUNT = 6;
const MAX_FILE_BYTES = 64 * 1024;
const RESULT_MARKER = '__SKILLFORGE_TEST_RESULTS__=';

interface SecurityPattern {
  pattern: RegExp;
  reason: string;
}

const JS_TS_SECURITY_RULES: SecurityPattern[] = [
  {
    pattern: /\b(require|import)\s*\(\s*['"`](node:)?(child_process|fs|fs\/promises|net|http|https|dgram|dns|tls|cluster|worker_threads|vm|inspector|os)['"`]\s*\)/i,
    reason: 'Restricted Node.js system/network/filesystem module import is blocked in sandbox.',
  },
  {
    pattern: /\bfrom\s+['"`](node:)?(child_process|fs|fs\/promises|net|http|https|dgram|dns|tls|cluster|worker_threads|vm|inspector|os)['"`]/i,
    reason: 'Restricted Node.js system/network/filesystem ESM import is blocked in sandbox.',
  },
  {
    pattern: /\bprocess\s*\.\s*(env|exit|kill|binding|dlopen|mainModule|chdir)/i,
    reason: 'Access to host process environment or control primitives is blocked in sandbox.',
  },
  {
    pattern: /\b(fetch|XMLHttpRequest|WebSocket|eval|Function)\s*\(/,
    reason: 'Network requests and dynamic eval/Function execution are blocked in sandbox.',
  },
  {
    pattern: /__harness__/,
    reason: 'Access to private sandbox harness is blocked in sandbox.',
  },
];

const PYTHON_SECURITY_RULES: SecurityPattern[] = [
  {
    pattern: /^\s*(import|from)\s+(subprocess|socket|http|urllib|requests|ctypes|pty|shutil|importlib|webbrowser|multiprocessing)\b/m,
    reason: 'Restricted Python system/network/subprocess module import is blocked in sandbox.',
  },
  {
    pattern: /\bos\s*\.\s*(system|popen|spawn\w*|exec\w*|environ|fork|kill|remove|unlink|rmdir)\b/,
    reason: 'Host OS process or filesystem mutation calls are blocked in sandbox.',
  },
  {
    pattern: /\b(__import__|eval|exec|compile)\s*\(/,
    reason: 'Dynamic code execution primitives are blocked in sandbox.',
  },
  {
    pattern: /\bopen\s*\(\s*['"`](\/|\\|\.\.)/,
    reason: 'Direct host filesystem traversal outside workspace is blocked in sandbox.',
  },
  {
    pattern: /__harness__|\bsys\s*\.\s*modules\b/,
    reason: 'Access to private sandbox harness or sys.modules is blocked in sandbox.',
  },
];

const PYTHON_HARNESS_SECURITY_RULES: SecurityPattern[] = [
  {
    pattern: /^\s*(import|from)\s+(subprocess|socket|http|urllib|requests|ctypes|pty|shutil|webbrowser|multiprocessing)\b/m,
    reason: 'Restricted Python system/network/subprocess module import is blocked in sandbox.',
  },
  {
    pattern: /\bos\s*\.\s*(system|popen|spawn\w*|exec\w*|environ|fork|kill|remove|unlink|rmdir)\b/,
    reason: 'Host OS process or filesystem mutation calls are blocked in sandbox.',
  },
  {
    pattern: /\b(__import__|eval|exec|compile)\s*\(/,
    reason: 'Dynamic code execution primitives are blocked in sandbox.',
  },
  {
    pattern: /\bopen\s*\(\s*['"`](\/|\\|\.\.)/,
    reason: 'Direct host filesystem traversal outside workspace is blocked in sandbox.',
  },
];

const JS_TS_HARNESS_SECURITY_RULES: SecurityPattern[] = JS_TS_SECURITY_RULES.slice(0, -1);

/**
 * Validates server-side private test harness code against host-escape primitives
 * without conflating trusted harness mechanics (such as importlib) with untrusted
 * learner submission rules.
 */
export function scanHarnessForSecurityViolations(
  language: LabLanguage,
  harnessCode: string
): string | null {
  if (Buffer.byteLength(harnessCode ?? '', 'utf8') > MAX_FILE_BYTES) {
    return `File "harness.txt" exceeds ${MAX_FILE_BYTES} byte sandbox limit.`;
  }
  const rules =
    language === 'python' ? PYTHON_HARNESS_SECURITY_RULES : JS_TS_HARNESS_SECURITY_RULES;
  for (const rule of rules) {
    if (rule.pattern.test(harnessCode ?? '')) {
      return `[harness.txt] ${rule.reason}`;
    }
  }
  return null;
}

export function scanFilesForSecurityViolations(
  language: LabLanguage,
  files: LabFile[]
): string | null {
  if (files.length === 0) {
    return 'At least one source file must be provided.';
  }
  if (files.length > MAX_FILES_COUNT) {
    return `Submission exceeds max allowed file count (${MAX_FILES_COUNT}).`;
  }

  const rules =
    language === 'python' ? PYTHON_SECURITY_RULES : JS_TS_SECURITY_RULES;

  for (const file of files) {
    if (!file.name || file.name.includes('..') || path.isAbsolute(file.name)) {
      return `Invalid workspace file name: "${file.name}".`;
    }
    if (!/^[a-zA-Z0-9_.-]+$/.test(file.name)) {
      return `Unsafe characters in file name: "${file.name}".`;
    }
    if (Buffer.byteLength(file.content ?? '', 'utf8') > MAX_FILE_BYTES) {
      return `File "${file.name}" exceeds ${MAX_FILE_BYTES} byte sandbox limit.`;
    }
    for (const rule of rules) {
      if (rule.pattern.test(file.content ?? '')) {
        return `[${file.name}] ${rule.reason}`;
      }
    }
  }
  return null;
}

function truncateUtf8(str: string, maxBytes: number): string {
  const buf = Buffer.from(str, 'utf8');
  if (buf.byteLength <= maxBytes) return str;
  return `${buf.subarray(0, maxBytes).toString('utf8')}\n...[output truncated at ${maxBytes} bytes]`;
}

function buildMinimalEnv(tmpDir: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: tmpDir,
    TMPDIR: tmpDir,
    TEMP: tmpDir,
    LANG: 'C.UTF-8',
    NODE_NO_WARNINGS: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    ...(process.platform === 'win32'
      ? {
          APPDATA: tmpDir,
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
          ...(process.env.LOCALAPPDATA ? { LOCALAPPDATA: process.env.LOCALAPPDATA } : {}),
        }
      : {}),
  };
}

function spawnIsolatedProcess(params: {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
}): Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}> {
  const startMs = Date.now();
  return new Promise((resolve) => {
    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let settled = false;

    const child = spawn(params.cmd, params.args, {
      cwd: params.cwd,
      env: buildMinimalEnv(params.cwd),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const killProcessTree = () => {
      try {
        if (child.pid && process.platform !== 'win32') {
          process.kill(-child.pid, 'SIGKILL');
        } else {
          child.kill('SIGKILL');
        }
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree();
    }, params.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        stdoutChunks.push(chunk.subarray(0, remaining));
        stdoutBytes += chunk.byteLength;
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        stderrChunks.push(chunk.subarray(0, remaining));
        stderrBytes += chunk.byteLength;
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: err.message,
        timedOut,
        durationMs: Date.now() - startMs,
      });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: truncateUtf8(
          Buffer.concat(stdoutChunks).toString('utf8'),
          MAX_OUTPUT_BYTES
        ),
        stderr: truncateUtf8(
          Buffer.concat(stderrChunks).toString('utf8'),
          MAX_OUTPUT_BYTES
        ),
        timedOut,
        durationMs: Date.now() - startMs,
      });
    });
  });
}

function stripBenignLauncherWarnings(stderr: string): string {
  if (!stderr) return '';
  return stderr
    .replace(
      /^\[WARNING\]\s*Environment variable %AppData% was not found[\s\S]*?rely on them\.\s*/gim,
      ''
    )
    .trim();
}

function parseMarkerResults(rawStdout: string): {
  cleanStdout: string;
  testResults: LabTestCaseResult[];
} {
  const lines = rawStdout.split(/\r?\n/);
  let testResults: LabTestCaseResult[] = [];
  const keptLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith(RESULT_MARKER)) {
      const jsonPart = line.slice(RESULT_MARKER.length);
      try {
        const parsed = JSON.parse(jsonPart);
        if (Array.isArray(parsed)) {
          testResults = parsed;
        }
      } catch {
        // Ignore malformed marker
      }
    } else {
      keptLines.push(line);
    }
  }

  return {
    cleanStdout: keptLines.join('\n').trim(),
    testResults,
  };
}

/**
 * Executes learner code.
 * - In container-enforced or production mode without an isolated container runtime
 *   (Docker daemon / Podman / nsjail / bwrap), fails closed with `security_blocked`
 *   rather than executing untrusted code directly in a host subprocess.
 * - In local development/test (`REQUIRE_CONTAINER_SANDBOX !== 'true'`), delegates
 *   to the isolated local subprocess runner (`node --permission`, `python3 -I -B`,
 *   stripped env, process-group SIGKILL timeout, truncated output, ephemeral dir cleanup)
 *   and explicitly marks `sandboxIsolation.mode = 'dev_subprocess'` and
 *   `productionMultiTenantSafe = false`.
 */
export async function executeLabInSandbox(params: {
  submissionId: string;
  exerciseId: string;
  language: LabLanguage;
  files: LabFile[];
  timeoutMs?: number;
  allowDevSubprocessInTest?: boolean;
}): Promise<LabExecutionResult> {
  const timeoutMs = Math.max(
    500,
    Math.min(8000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  );
  const now = new Date().toISOString();
  const containerCaps = detectContainerCapabilities();
  const requireContainer =
    process.env.REQUIRE_CONTAINER_SANDBOX === 'true' ||
    (process.env.NODE_ENV === 'production' && !params.allowDevSubprocessInTest);

  if (requireContainer && !containerCaps.productionMultiTenantIsolated) {
    const adapter = new ContainerSandboxAdapter();
    return adapter.execute(params);
  }

  const baseIsolation = {
    mode: 'dev_subprocess' as const,
    productionMultiTenantSafe: false,
    containerUnavailableReason: containerCaps.unavailableReason,
    separateProcess: true,
    strippedEnv: true,
    ephemeralWorkspaceCleaned: true,
    networkGuardApplied: true,
    timeoutMs,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  };

  const runtimes = detectAvailableRuntimes();
  if (!runtimes[params.language]) {
    const ex = findExerciseById(params.exerciseId);
    return {
      id: `exec-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status: 'unavailable_runtime',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr:
        ex?.unavailableReason ||
        `No compiler/runtime binary for ${params.language} is installed in this server container.`,
      durationMs: 0,
      timedOut: false,
      blockedReason: `Runtime unavailable: ${params.language}`,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  const securityViolation = scanFilesForSecurityViolations(
    params.language,
    params.files
  );
  if (securityViolation) {
    return {
      id: `exec-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status: 'security_blocked',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr: `Sandbox Security Guard rejected submission: ${securityViolation}`,
      durationMs: 0,
      timedOut: false,
      blockedReason: securityViolation,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  const ex = findExerciseById(params.exerciseId);
  const safeSubId = params.submissionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'run';
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `skillforge-lab-${safeSubId}-${crypto.randomUUID().slice(0, 6)}-`)
  );

  let workspaceCleaned = false;
  try {
    fs.chmodSync(tmpDir, 0o700);
    for (const file of params.files) {
      fs.writeFileSync(path.join(tmpDir, file.name), file.content, 'utf-8');
    }

    let cmd = process.execPath;
    let args: string[] = [];

    if (params.language === 'javascript') {
      const hasCustomTests = !ex;
      const driverCode = hasCustomTests
        ? `
const results = [];
try {
  const entry = require('./${params.files[0].name}');
  const t0 = Date.now();
  results.push({ name: 'module loads cleanly', passed: true, durationMs: Date.now() - t0 });
} catch (err) {
  results.push({ name: 'module loads cleanly', passed: false, message: err.message, durationMs: 0 });
}
console.log('${RESULT_MARKER}' + JSON.stringify(results));
`
        : `${ex.harnessCode}
const results = [];
for (const t of tests) {
  const t0 = Date.now();
  try {
    t.fn();
    results.push({ name: t.name, passed: true, durationMs: Date.now() - t0 });
  } catch (err) {
    results.push({
      name: t.name,
      passed: false,
      message: err && err.message ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }
}
console.log('${RESULT_MARKER}' + JSON.stringify(results));
if (results.some((r) => !r.passed)) process.exitCode = 1;
`;
      fs.writeFileSync(path.join(tmpDir, '__harness__.cjs'), driverCode, 'utf-8');
      args = [
        '--permission',
        `--allow-fs-read=${tmpDir}`,
        '--max-old-space-size=128',
        '__harness__.cjs',
      ];
    } else if (params.language === 'typescript') {
      const driverCode = ex
        ? `${ex.harnessCode}
const results = [];
for (const t of tests) {
  const t0 = Date.now();
  try {
    t.fn();
    results.push({ name: t.name, passed: true, durationMs: Date.now() - t0 });
  } catch (err) {
    results.push({
      name: t.name,
      passed: false,
      message: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    });
  }
}
console.log('${RESULT_MARKER}' + JSON.stringify(results));
if (results.some((r) => !r.passed)) process.exitCode = 1;
`
        : `
import * as mod from './${params.files[0].name}';
console.log('${RESULT_MARKER}' + JSON.stringify([{ name: 'TypeScript module executes', passed: Boolean(mod), durationMs: 0 }]));
`;
      fs.writeFileSync(path.join(tmpDir, '__harness__.ts'), driverCode, 'utf-8');
      args = [
        '--permission',
        `--allow-fs-read=${tmpDir}`,
        '--experimental-strip-types',
        '--max-old-space-size=128',
        '__harness__.ts',
      ];
    } else if (params.language === 'python') {
      const driverCode = `
import json, sys, time, traceback

sys.path.insert(0, ".")

try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (4, 4))
    resource.setrlimit(resource.RLIMIT_FSIZE, (1024 * 1024, 1024 * 1024))
except Exception:
    pass

${
  ex
    ? ex.harnessCode
    : `
import importlib.util
spec = importlib.util.spec_from_file_location("submission", "${params.files[0].name}")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
TESTS = [("module imports cleanly", lambda: None)]
`
}

results = []
for name, fn in TESTS:
    t0 = time.monotonic()
    try:
        meta = fn()
        entry = {
            "name": name,
            "passed": True,
            "durationMs": int((time.monotonic() - t0) * 1000),
        }
        if isinstance(meta, dict):
            for k in ("input", "expected", "actual"):
                if meta.get(k) is not None:
                    entry[k] = str(meta[k])
        results.append(entry)
    except Exception as exc:
        entry = {
            "name": name,
            "passed": False,
            "message": f"{type(exc).__name__}: {exc}",
            "durationMs": int((time.monotonic() - t0) * 1000),
        }
        for k in ("input", "expected", "actual"):
            val = getattr(exc, k, None)
            if val is not None:
                entry[k] = str(val)
        results.append(entry)

print("${RESULT_MARKER}" + json.dumps(results))
if any(not r["passed"] for r in results):
    sys.exit(1)
`;
      fs.writeFileSync(path.join(tmpDir, '__harness__.py'), driverCode, 'utf-8');
      const py = resolvePythonInterpreter();
      cmd = py.cmd;
      args = [...py.prefixArgs, '-I', '-B', '__harness__.py'];
    }

    const proc = await spawnIsolatedProcess({
      cmd,
      args,
      cwd: tmpDir,
      timeoutMs,
    });

    const { cleanStdout, testResults } = parseMarkerResults(proc.stdout);
    const totalTests = testResults.length;
    const passedTests = testResults.filter((t) => t.passed).length;

    let status: LabExecutionResult['status'] = 'passed';
    if (proc.timedOut) {
      status = 'timeout';
    } else if (totalTests === 0 && proc.exitCode !== 0) {
      status =
        proc.stderr.includes('SyntaxError') ||
        proc.stderr.includes('IndentationError') ||
        proc.stderr.includes('TS')
          ? 'compile_error'
          : 'runtime_error';
    } else if (passedTests < totalTests || proc.exitCode !== 0) {
      status = 'failed';
    }

    const passed = status === 'passed' && totalTests > 0 && passedTests === totalTests;

    return {
      id: `exec-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status,
      passed,
      passedTests,
      totalTests,
      testResults,
      stdout: cleanStdout,
      stderr: proc.timedOut
        ? `Execution aborted after exceeding ${timeoutMs}ms sandbox wall-clock timeout.`
        : stripBenignLauncherWarnings(proc.stderr),
      durationMs: proc.durationMs,
      timedOut: proc.timedOut,
      sandboxIsolation: {
        ...baseIsolation,
        ephemeralWorkspaceCleaned: true,
      },
      executedAt: now,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
      workspaceCleaned = !fs.existsSync(tmpDir);
    } catch {
      workspaceCleaned = !fs.existsSync(tmpDir);
    }
    if (!workspaceCleaned) {
      console.warn(`[SandboxRunner] Cleanup warning for ${tmpDir}`);
    }
  }
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(
    /^```[a-zA-Z0-9_+-]*\r?\n([\s\S]*?)\r?\n?```\s*$/
  );
  return fenced ? fenced[1].trim() : trimmed;
}

function scanUnquotedEscapes(
  code: string,
  language: LabLanguage
): {
  hasUnquotedNewline: boolean;
  hasUnquotedTab: boolean;
  hasUnquotedDoubleQuote: boolean;
  hasUnquotedSingleQuote: boolean;
} {
  let hasUnquotedNewline = false;
  let hasUnquotedTab = false;
  let hasUnquotedDoubleQuote = false;
  let hasUnquotedSingleQuote = false;
  let i = 0;

  while (i < code.length) {
    const ch = code[i];

    // Comments
    if (language === 'python' && ch === '#') {
      const nl = code.indexOf('\n', i);
      if (nl === -1) break;
      i = nl + 1;
      continue;
    }
    if (
      language !== 'python' &&
      ch === '/' &&
      (code[i + 1] === '/' || code[i + 1] === '*')
    ) {
      if (code[i + 1] === '/') {
        const nl = code.indexOf('\n', i);
        if (nl === -1) break;
        i = nl + 1;
      } else {
        const end = code.indexOf('*/', i + 2);
        if (end === -1) break;
        i = end + 2;
      }
      continue;
    }

    // String literals
    const isTriple =
      language === 'python' &&
      (ch === '"' || ch === "'") &&
      code[i + 1] === ch &&
      code[i + 2] === ch;
    if (
      isTriple ||
      ch === '"' ||
      ch === "'" ||
      (language !== 'python' && ch === '`')
    ) {
      const delim = isTriple ? ch.repeat(3) : ch;
      i += delim.length;
      while (i < code.length) {
        if (code[i] === '\\' && i + 1 < code.length) {
          i += 2;
          continue;
        }
        if (code.startsWith(delim, i)) {
          i += delim.length;
          break;
        }
        if (!isTriple && delim !== '`' && code[i] === '\n') {
          break;
        }
        i += 1;
      }
      continue;
    }

    // Outside strings and comments: check for illegal literal backslash sequences
    if (ch === '\\' && i + 1 < code.length) {
      const next = code[i + 1];
      if (next === 'n' || (next === 'r' && code[i + 2] === '\\' && code[i + 3] === 'n')) {
        hasUnquotedNewline = true;
      } else if (next === 't') {
        hasUnquotedTab = true;
      } else if (next === '"') {
        hasUnquotedDoubleQuote = true;
      } else if (next === "'") {
        hasUnquotedSingleQuote = true;
      }
      i += 2;
      continue;
    }

    i += 1;
  }

  return {
    hasUnquotedNewline,
    hasUnquotedTab,
    hasUnquotedDoubleQuote,
    hasUnquotedSingleQuote,
  };
}

/**
 * Normalizes AI-generated private test harnesses before writing them to disk:
 * strips markdown fences and expands double-escaped JSON literal sequences
 * (`\n`, `\t`, `\"`, `\'`) when detected outside valid string literals/comments.
 * Valid code whose escape sequences live strictly inside strings stays untouched.
 */
export function normalizeSandboxHarnessCode(
  raw: string,
  language: LabLanguage,
  entryFileName?: string
): string {
  let out = stripCodeFences(raw).replace(/\r\n/g, '\n');
  if (!out) return '';

  // Single-line double-escaped JSON block (e.g. `import solution\nTESTS = ...`)
  if (!out.includes('\n') && (out.includes('\\n') || out.includes('\\r\\n'))) {
    out = out
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '    ');
  }

  // Up to 2 passes: newline expansion can reveal multiline unquoted escapes (e.g. `\"`)
  for (let pass = 0; pass < 2; pass++) {
    const flags = scanUnquotedEscapes(out, language);
    if (
      !flags.hasUnquotedNewline &&
      !flags.hasUnquotedTab &&
      !flags.hasUnquotedDoubleQuote &&
      !flags.hasUnquotedSingleQuote
    ) {
      break;
    }
    if (flags.hasUnquotedNewline) {
      out = out.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
    }
    if (flags.hasUnquotedTab) {
      out = out.replace(/\\t/g, '    ');
    }
    if (flags.hasUnquotedDoubleQuote) {
      out = out.replace(/\\"/g, '"');
    }
    if (flags.hasUnquotedSingleQuote) {
      out = out.replace(/\\'/g, "'");
    }
  }

const BLOCKED_HARNESS_IMPORTS = new Set([
  'os',
  'subprocess',
  'socket',
  'http',
  'urllib',
  'requests',
  'ctypes',
  'pty',
  'shutil',
  'importlib',
  'webbrowser',
  'multiprocessing',
  'sys',
  'builtins',
  'posix',
  'nt',
]);

  if (language === 'python') {
    out = out.replace(
      /\b__import__\s*\(\s*(['"])([a-zA-Z_][a-zA-Z0-9_.]*)\1\s*\)/g,
      (full, quote: string, modName: string) => {
        const rootPkg = modName.split('.')[0];
        if (BLOCKED_HARNESS_IMPORTS.has(rootPkg)) {
          return full;
        }
        return `_sf_import(${quote}${modName}${quote})`;
      }
    );
  }

  if (language === 'javascript' || language === 'typescript') {
    const safeEntry = entryFileName
      ? sanitizeEntryFileName(entryFileName, language)
      : null;
    const entryBase = safeEntry
      ? safeEntry.replace(/\.(?:js|ts)$/i, '')
      : 'solution';
    const aliasPattern =
      /(\bfrom\s+['"]|\brequire\s*\(\s*['"])\.\/(?:solution|student_code|submission|user_code|learner_code|main|app|answer|exercise)(\.(?:[cm]?js|tsx?))?(['"])/g;
    out = out.replace(aliasPattern, (_full, prefix, ext = '', quote) => {
      return `${prefix}./${entryBase}${ext}${quote}`;
    });
  }

  return out;
}

function hasTopLevelPythonAssertion(code: string): boolean {
  const lines = code.split(/\r?\n/);
  let blockType: 'none' | 'def' | 'class' | 'main' | 'compound' = 'none';
  let currentDefName: string | null = null;
  let hasDirectTopAssert = false;
  const defsWithAssert = new Set<string>();
  const defCallGraph = new Map<string, Set<string>>();
  const topLevelCalledNames = new Set<string>();

  const recordCalls = (target: Set<string>, snippet: string) => {
    for (const m of snippet.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
      target.add(m[1]);
    }
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      currentDefName = null;
      const defMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (defMatch) {
        blockType = 'def';
        currentDefName = defMatch[1];
        if (!defCallGraph.has(currentDefName)) {
          defCallGraph.set(currentDefName, new Set());
        }
        const colonIdx = trimmed.indexOf(':');
        const inlineBody = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '';
        if (/^assert\b/.test(inlineBody)) {
          defsWithAssert.add(currentDefName);
        }
        recordCalls(defCallGraph.get(currentDefName)!, inlineBody);
        continue;
      }
      if (/^class\s+/.test(trimmed)) {
        blockType = 'class';
        continue;
      }
      if (/^if\s+__name__\s*==\s*['"]__main__['"]\s*:/.test(trimmed)) {
        blockType = 'main';
        const colonIdx = trimmed.indexOf(':');
        const inlineBody = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '';
        if (/^assert\b/.test(inlineBody)) {
          hasDirectTopAssert = true;
        }
        recordCalls(topLevelCalledNames, inlineBody);
        continue;
      }
      if (/^(?:for|while|with|if|try|elif|else|except|finally)\b/.test(trimmed)) {
        blockType = 'compound';
        const colonIdx = trimmed.indexOf(':');
        const inlineBody = colonIdx >= 0 ? trimmed.slice(colonIdx + 1).trim() : '';
        if (/^assert\b/.test(inlineBody)) {
          hasDirectTopAssert = true;
        }
        recordCalls(topLevelCalledNames, inlineBody);
        continue;
      }
      blockType = 'none';
      if (/^assert\b/.test(trimmed)) {
        hasDirectTopAssert = true;
      }
      recordCalls(topLevelCalledNames, trimmed);
      continue;
    }

    if (blockType === 'def' && currentDefName) {
      if (/^assert\b/.test(trimmed)) {
        defsWithAssert.add(currentDefName);
      }
      recordCalls(defCallGraph.get(currentDefName)!, trimmed);
    } else if (blockType === 'main') {
      if (/^assert\b/.test(trimmed)) {
        hasDirectTopAssert = true;
      }
      recordCalls(topLevelCalledNames, trimmed);
    } else if (blockType === 'compound') {
      if (/^assert\b/.test(trimmed)) {
        hasDirectTopAssert = true;
      }
      recordCalls(topLevelCalledNames, trimmed);
    }
  }

  if (hasDirectTopAssert) return true;

  // Transitive reachability: e.g. if __name__ == "__main__": asyncio.run(main()) -> await _test_two() -> assert
  const visited = new Set<string>();
  const queue = Array.from(topLevelCalledNames);
  while (queue.length > 0) {
    const fn = queue.shift()!;
    if (visited.has(fn)) continue;
    visited.add(fn);
    if (defsWithAssert.has(fn)) return true;
    const callees = defCallGraph.get(fn);
    if (callees) {
      for (const callee of callees) {
        if (!visited.has(callee)) queue.push(callee);
      }
    }
  }
  return false;
}

function hasTopLevelJsAssertion(code: string): boolean {
  const lines = code.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent === 0 && /^assert(?:\.[a-zA-Z0-9_]+)?\s*\(/.test(trimmed)) {
      return true;
    }
  }
  return false;
}

/**
 * Executes an adaptive practice coding submission against a provided test harness
 * inside the same hardened sandbox isolation boundary used by Practical Labs.
 * Scans both learner code and harness code for restricted primitives.
 */
export async function executePracticeCodeInSandbox(params: {
  submissionId: string;
  language: LabLanguage;
  learnerCode: string;
  harnessCode: string;
  entryFileName?: string;
  timeoutMs?: number;
  allowDevSubprocessInTest?: boolean;
}): Promise<LabExecutionResult> {
  const timeoutMs = Math.max(
    500,
    Math.min(6000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  );
  const now = new Date().toISOString();
  const containerCaps = detectContainerCapabilities();
  const requireContainer =
    process.env.REQUIRE_CONTAINER_SANDBOX === 'true' ||
    (process.env.NODE_ENV === 'production' && !params.allowDevSubprocessInTest);

  if (requireContainer && !containerCaps.productionMultiTenantIsolated) {
    const adapter = new ContainerSandboxAdapter();
    return adapter.execute({
      submissionId: params.submissionId,
      exerciseId: 'adaptive-practice',
      language: params.language,
      files: [],
      timeoutMs,
    });
  }

  const baseIsolation = {
    mode: 'dev_subprocess' as const,
    productionMultiTenantSafe: false,
    containerUnavailableReason: containerCaps.unavailableReason,
    separateProcess: true,
    strippedEnv: true,
    ephemeralWorkspaceCleaned: true,
    networkGuardApplied: true,
    timeoutMs,
    maxOutputBytes: MAX_OUTPUT_BYTES,
  };

  const runtimes = detectAvailableRuntimes();
  if (!runtimes[params.language]) {
    return {
      id: `exec-prac-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status: 'unavailable_runtime',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr: `No compiler/runtime binary for ${params.language} is installed in this server container.`,
      durationMs: 0,
      timedOut: false,
      blockedReason: `Runtime unavailable: ${params.language}`,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  const defaultEntryFileName =
    params.language === 'python'
      ? 'solution.py'
      : params.language === 'typescript'
        ? 'solution.ts'
        : 'solution.js';
  const entryFileName =
    sanitizeEntryFileName(params.entryFileName, params.language) ??
    defaultEntryFileName;

  const normalizedHarnessCode = normalizeSandboxHarnessCode(
    params.harnessCode,
    params.language,
    entryFileName
  );

  const filesToScan: LabFile[] = [
    { name: entryFileName, language: params.language, content: params.learnerCode },
  ];

  const securityViolation =
    scanFilesForSecurityViolations(params.language, filesToScan) ??
    scanHarnessForSecurityViolations(params.language, normalizedHarnessCode);
  if (securityViolation) {
    return {
      id: `exec-prac-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status: 'security_blocked',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr: `Sandbox Security Guard rejected practice submission: ${securityViolation}`,
      durationMs: 0,
      timedOut: false,
      blockedReason: securityViolation,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  const safeSubId =
    params.submissionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 20) || 'prac';
  const tmpDir = fs.mkdtempSync(
    path.join(
      os.tmpdir(),
      `skillforge-prac-${safeSubId}-${crypto.randomUUID().slice(0, 6)}-`
    )
  );

  try {
    fs.chmodSync(tmpDir, 0o700);
    fs.writeFileSync(
      path.join(tmpDir, entryFileName),
      params.learnerCode,
      'utf-8'
    );

    let cmd = process.execPath;
    let args: string[] = [];

    if (params.language === 'javascript') {
      const hasTopLevelJsAssert = hasTopLevelJsAssertion(normalizedHarnessCode);
      const driverCode = `
${normalizedHarnessCode}
const results = [];
const _sfTests = (typeof tests !== 'undefined' && Array.isArray(tests)) ? tests : [];
for (const t of _sfTests) {
  const t0 = Date.now();
  try {
    const meta = t.fn();
    const entry = { name: t.name, passed: true, durationMs: Date.now() - t0 };
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      for (const k of ['input', 'expected', 'actual']) {
        if (meta[k] !== undefined && meta[k] !== null) entry[k] = String(meta[k]);
      }
    }
    results.push(entry);
  } catch (err) {
    const entry = {
      name: t.name,
      passed: false,
      message: err && err.message ? err.message : String(err),
      durationMs: Date.now() - t0,
    };
    if (err && typeof err === 'object') {
      for (const k of ['input', 'expected', 'actual']) {
        if (err[k] !== undefined && err[k] !== null) entry[k] = String(err[k]);
      }
    }
    results.push(entry);
  }
}
if (results.length === 0 && ${hasTopLevelJsAssert ? 'true' : 'false'}) {
  results.push({ name: 'Verification assertions', passed: true, durationMs: 0 });
}
console.log('${RESULT_MARKER}' + JSON.stringify(results));
if (results.length === 0 || results.some((r) => !r.passed)) process.exitCode = 1;
`;
      fs.writeFileSync(path.join(tmpDir, '__harness__.cjs'), driverCode, 'utf-8');
      args = [
        '--permission',
        `--allow-fs-read=${tmpDir}`,
        '--max-old-space-size=128',
        '__harness__.cjs',
      ];
    } else if (params.language === 'typescript') {
      const hasTopLevelTsAssert = hasTopLevelJsAssertion(normalizedHarnessCode);
      const driverCode = `
${normalizedHarnessCode}
const results: Array<{ name: string; passed: boolean; message?: string; input?: string; expected?: string; actual?: string; durationMs: number }> = [];
const _sfTests: Array<{ name: string; fn: () => unknown }> =
  typeof tests !== 'undefined' && Array.isArray(tests) ? tests : [];
for (const t of _sfTests) {
  const t0 = Date.now();
  try {
    const meta: unknown = t.fn();
    const entry: { name: string; passed: boolean; input?: string; expected?: string; actual?: string; durationMs: number } = {
      name: t.name,
      passed: true,
      durationMs: Date.now() - t0,
    };
    if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
      const record = meta as Record<string, unknown>;
      for (const k of ['input', 'expected', 'actual'] as const) {
        if (record[k] !== undefined && record[k] !== null) entry[k] = String(record[k]);
      }
    }
    results.push(entry);
  } catch (err) {
    const entry: { name: string; passed: boolean; message?: string; input?: string; expected?: string; actual?: string; durationMs: number } = {
      name: t.name,
      passed: false,
      message: err instanceof Error ? err.message : String(err),
      durationMs: Date.now() - t0,
    };
    if (err && typeof err === 'object') {
      const record = err as Record<string, unknown>;
      for (const k of ['input', 'expected', 'actual'] as const) {
        if (record[k] !== undefined && record[k] !== null) entry[k] = String(record[k]);
      }
    }
    results.push(entry);
  }
}
if (results.length === 0 && ${hasTopLevelTsAssert ? 'true' : 'false'}) {
  results.push({ name: 'Verification assertions', passed: true, durationMs: 0 });
}
console.log('${RESULT_MARKER}' + JSON.stringify(results));
if (results.length === 0 || results.some((r) => !r.passed)) process.exitCode = 1;
`;
      fs.writeFileSync(path.join(tmpDir, '__harness__.ts'), driverCode, 'utf-8');
      args = [
        '--permission',
        `--allow-fs-read=${tmpDir}`,
        '--experimental-strip-types',
        '--max-old-space-size=128',
        '__harness__.ts',
      ];
    } else if (params.language === 'python') {
      const entryModuleName = entryFileName.replace(/\.py$/i, '');
      const hasTopLevelPyAssert = hasTopLevelPythonAssertion(normalizedHarnessCode);
      const driverCode = `
import json, sys, time, unittest

sys.path.insert(0, ".")

try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (4, 4))
    resource.setrlimit(resource.RLIMIT_FSIZE, (1024 * 1024, 1024 * 1024))
except Exception:
    pass

import importlib, importlib.util
_sf_sol = importlib.import_module(${JSON.stringify(entryModuleName)})
for _sf_alias in ("solution", "student_code", "submission", "user_code", "learner_code", "main", "app", "answer", "exercise"):
    if _sf_alias not in sys.modules and importlib.util.find_spec(_sf_alias) is None:
        sys.modules[_sf_alias] = _sf_sol

globals().setdefault(${JSON.stringify(entryModuleName)}, _sf_sol)
globals().setdefault("solution", _sf_sol)
_sf_reserved = {
    "json", "sys", "time", "unittest", "importlib", "resource",
    "TESTS", "results", "_sf_sol", "_sf_alias", "_sf_reserved", "_sf_sym", "_sf_val",
    "_sf_import", "_sf_blocked_imports", "_sf_pytest_shim",
    "_sf_start_t0", "_sf_results_emitted", "_sf_prev_excepthook", "_sf_harness_excepthook",
    "_sf_is_callable_test_list", "_sf_raw_tests", "_sf_runnable_tests",
}
for _sf_sym, _sf_val in vars(_sf_sol).items():
    if not _sf_sym.startswith("_") and _sf_sym not in _sf_reserved:
        globals().setdefault(_sf_sym, _sf_val)

_sf_blocked_imports = {
    "os", "subprocess", "socket", "http", "urllib", "requests",
    "ctypes", "pty", "shutil", "importlib", "webbrowser", "multiprocessing",
    "sys", "builtins", "posix", "nt",
}

def _sf_import(_sf_mod_name):
    if not isinstance(_sf_mod_name, str) or _sf_mod_name.split(".")[0] in _sf_blocked_imports:
        raise ImportError(f"Blocked module import in sandbox harness: {_sf_mod_name}")
    return importlib.import_module(_sf_mod_name)

if "pytest" not in sys.modules and importlib.util.find_spec("pytest") is None:
    import types as _sf_types
    class _SfRaisesCtx:
        def __init__(self, expected_exc):
            self.expected_exc = expected_exc
        def __enter__(self):
            return self
        def __exit__(self, exc_type, exc_val, exc_tb):
            if exc_type is None:
                raise AssertionError(f"DID NOT RAISE {self.expected_exc}")
            return issubclass(exc_type, self.expected_exc)
    _sf_pytest_shim = _sf_types.ModuleType("pytest")
    _sf_pytest_shim.raises = lambda exc: _SfRaisesCtx(exc)
    _sf_pytest_shim.fail = lambda msg="": (_ for _ in ()).throw(AssertionError(msg))
    _sf_pytest_shim.mark = type("_SfMark", (), {"__getattr__": lambda _s, _n: (lambda fn: fn)})()
    sys.modules["pytest"] = _sf_pytest_shim

# Prevent unittest.main() inside generated harnesses from exiting before structured results print
unittest.main = lambda *a, **kw: None

_sf_start_t0 = time.monotonic()
_sf_results_emitted = False
_sf_prev_excepthook = sys.excepthook

def _sf_harness_excepthook(exc_type, exc_value, exc_tb):
    if not _sf_results_emitted and isinstance(exc_value, AssertionError):
        _sf_fail_msg = str(exc_value).strip() or "Assertion failed"
        print("${RESULT_MARKER}" + json.dumps([{
            "name": "Verification assertions",
            "passed": False,
            "message": f"AssertionError: {_sf_fail_msg}",
            "durationMs": int((time.monotonic() - _sf_start_t0) * 1000),
        }]))
    _sf_prev_excepthook(exc_type, exc_value, exc_tb)

sys.excepthook = _sf_harness_excepthook

${normalizedHarnessCode}

def _sf_is_callable_test_list(val):
    return (
        isinstance(val, (list, tuple))
        and len(val) > 0
        and all(
            isinstance(item, (list, tuple))
            and len(item) == 2
            and isinstance(item[0], str)
            and callable(item[1])
            for item in val
        )
    )

_sf_raw_tests = globals().get("TESTS")
_sf_runnable_tests = []
if _sf_is_callable_test_list(_sf_raw_tests):
    _sf_runnable_tests = list(_sf_raw_tests)
else:
    _sf_collected = [
        (name.replace("_", " ").strip(), obj)
        for name, obj in list(globals().items())
        if name.startswith("test_") and callable(obj) and getattr(obj, "__module__", None) == "__main__"
    ]
    for _sf_cls_name, _sf_cls in list(globals().items()):
        if isinstance(_sf_cls, type) and issubclass(_sf_cls, unittest.TestCase) and _sf_cls is not unittest.TestCase and getattr(_sf_cls, "__module__", None) == "__main__":
            for _sf_m_name in sorted(dir(_sf_cls)):
                if _sf_m_name.startswith("test_") and callable(getattr(_sf_cls, _sf_m_name, None)):
                    def _make_tc_runner(cls=_sf_cls, m_name=_sf_m_name):
                        def _run_tc():
                            inst = cls(methodName=m_name)
                            inst.setUp()
                            try:
                                getattr(inst, m_name)()
                            finally:
                                inst.tearDown()
                        return _run_tc
                    _sf_collected.append((f"{_sf_cls_name}.{_sf_m_name}", _make_tc_runner()))
    if not _sf_collected and ${hasTopLevelPyAssert ? 'True' : 'False'}:
        if isinstance(_sf_raw_tests, (list, tuple)) and len(_sf_raw_tests) > 0 and all(isinstance(item, dict) for item in _sf_raw_tests):
            _sf_collected = [
                (
                    str(item.get("name") or item.get("path") or item.get("url") or f"Test case {idx + 1}"),
                    lambda: None,
                )
                for idx, item in enumerate(_sf_raw_tests)
            ]
        else:
            _sf_collected = [("Verification assertions", lambda: None)]
    elif not _sf_collected:
        _sf_run_tests_fn = globals().get("run_tests")
        if callable(_sf_run_tests_fn) and getattr(_sf_run_tests_fn, "__module__", None) == "__main__":
            _sf_collected = [("run tests", _sf_run_tests_fn)]
    _sf_runnable_tests = _sf_collected

results = []
import inspect as _sf_inspect
for name, fn in _sf_runnable_tests:
    t0 = time.monotonic()
    try:
        meta = fn()
        if _sf_inspect.iscoroutine(meta):
            import asyncio as _sf_asyncio
            meta = _sf_asyncio.run(meta)
        entry = {
            "name": name,
            "passed": True,
            "durationMs": int((time.monotonic() - t0) * 1000),
        }
        if isinstance(meta, dict):
            for k in ("input", "expected", "actual"):
                if meta.get(k) is not None:
                    entry[k] = str(meta[k])
        results.append(entry)
    except Exception as exc:
        entry = {
            "name": name,
            "passed": False,
            "message": f"{type(exc).__name__}: {exc}",
            "durationMs": int((time.monotonic() - t0) * 1000),
        }
        for k in ("input", "expected", "actual"):
            val = getattr(exc, k, None)
            if val is not None:
                entry[k] = str(val)
        results.append(entry)

_sf_results_emitted = True
print("${RESULT_MARKER}" + json.dumps(results))
if len(results) == 0 or any(not r["passed"] for r in results):
    sys.exit(1)
`;
      fs.writeFileSync(path.join(tmpDir, '__harness__.py'), driverCode, 'utf-8');
      const py = resolvePythonInterpreter();
      cmd = py.cmd;
      args = [...py.prefixArgs, '-I', '-B', '__harness__.py'];
    }

    const proc = await spawnIsolatedProcess({
      cmd,
      args,
      cwd: tmpDir,
      timeoutMs,
    });

    const { cleanStdout, testResults } = parseMarkerResults(proc.stdout);
    const totalTests = testResults.length;
    const passedTests = testResults.filter((t) => t.passed).length;

    let status: LabExecutionResult['status'] = 'passed';
    if (proc.timedOut) {
      status = 'timeout';
    } else if (totalTests === 0 && proc.exitCode !== 0) {
      status =
        proc.stderr.includes('SyntaxError') ||
        proc.stderr.includes('IndentationError') ||
        proc.stderr.includes('TS')
          ? 'compile_error'
          : 'runtime_error';
    } else if (totalTests === 0 || passedTests < totalTests || proc.exitCode !== 0) {
      status = 'failed';
    }

    const passed = status === 'passed' && totalTests > 0 && passedTests === totalTests;

    return {
      id: `exec-prac-${Date.now()}`,
      submissionId: params.submissionId,
      language: params.language,
      status,
      passed,
      passedTests,
      totalTests,
      testResults,
      stdout: cleanStdout,
      stderr: proc.timedOut
        ? `Execution aborted after exceeding ${timeoutMs}ms sandbox wall-clock timeout.`
        : stripBenignLauncherWarnings(proc.stderr),
      durationMs: proc.durationMs,
      timedOut: proc.timedOut,
      sandboxIsolation: {
        ...baseIsolation,
        ephemeralWorkspaceCleaned: true,
      },
      executedAt: now,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    } catch {
      // Ignore best-effort cleanup error
    }
  }
}

