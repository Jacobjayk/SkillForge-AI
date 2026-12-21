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
  SandboxExecutionPolicyInfo,
} from '../../shared/types';
import { sanitizeEntryFileName } from '../../shared/challengeUtils';
import { extractImportedPythonPackages } from '../../shared/runtimeRouting';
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
 * Resolves the active server sandbox runtime policy with strict fail-closed semantics:
 * - Production (`NODE_ENV === 'production'`) ALWAYS enforces container/OS isolation and
 *   ignores `ALLOW_DEV_SUBPROCESS_SANDBOX`, `SANDBOX_EXECUTION_MODE=dev_subprocess`, and
 *   test overrides.
 * - Non-production hosts without Docker/Podman/nsjail/bwrap also fail closed unless
 *   `ALLOW_DEV_SUBPROCESS_SANDBOX=true` (or an explicit test-runner context).
 */
export function resolveSandboxExecutionPolicy(params?: {
  env?: NodeJS.ProcessEnv;
  containerCaps?: ContainerCapabilities;
  allowDevSubprocessInTest?: boolean;
}): SandboxExecutionPolicyInfo {
  const env = params?.env ?? process.env;
  const caps = params?.containerCaps ?? detectContainerCapabilities();
  const isProduction = env.NODE_ENV === 'production';
  const containerRuntime: SandboxExecutionPolicyInfo['containerRuntime'] =
    caps.dockerDaemonReachable
      ? 'docker'
      : caps.podmanInstalled
        ? 'podman'
        : caps.nsjailInstalled
          ? 'nsjail'
          : caps.bwrapInstalled
            ? 'bwrap'
            : null;

  if (isProduction) {
    if (containerRuntime) {
      return {
        configuredMode: 'container_required',
        selectedBackend: 'container_sandbox',
        containerRuntime,
        productionMultiTenantSafe: true,
        isProduction: true,
        devFallbackExplicitlyEnabled: false,
      };
    }
    return {
      configuredMode: 'container_required',
      selectedBackend: 'unavailable',
      containerRuntime: null,
      productionMultiTenantSafe: false,
      isProduction: true,
      devFallbackExplicitlyEnabled: false,
      unavailableReason: `${caps.unavailableReason ? `${caps.unavailableReason} ` : 'Secure isolated execution (Docker daemon, Podman, nsjail, or bwrap) is unavailable in this runtime environment. '}Host dev_subprocess execution is disabled in production.`,
    };
  }

  const explicitlyRequiresContainer =
    env.REQUIRE_CONTAINER_SANDBOX === 'true' ||
    env.SANDBOX_EXECUTION_MODE === 'container_required';

  if (explicitlyRequiresContainer) {
    if (containerRuntime) {
      return {
        configuredMode: 'container_required',
        selectedBackend: 'container_sandbox',
        containerRuntime,
        productionMultiTenantSafe: true,
        isProduction: false,
        devFallbackExplicitlyEnabled: false,
      };
    }
    return {
      configuredMode: 'container_required',
      selectedBackend: 'unavailable',
      containerRuntime: null,
      productionMultiTenantSafe: false,
      isProduction: false,
      devFallbackExplicitlyEnabled: false,
      unavailableReason:
        caps.unavailableReason ||
        'Secure isolated execution (Docker daemon, Podman, nsjail, or bwrap) is required but unavailable in this runtime environment.',
    };
  }

  if (containerRuntime && env.SANDBOX_EXECUTION_MODE !== 'dev_subprocess') {
    return {
      configuredMode: 'container_required',
      selectedBackend: 'container_sandbox',
      containerRuntime,
      productionMultiTenantSafe: true,
      isProduction: false,
      devFallbackExplicitlyEnabled: false,
    };
  }

  if (env.ALLOW_DEV_SUBPROCESS_SANDBOX === 'false') {
    return {
      configuredMode: 'container_required',
      selectedBackend: 'unavailable',
      containerRuntime: null,
      productionMultiTenantSafe: false,
      isProduction: false,
      devFallbackExplicitlyEnabled: false,
      unavailableReason:
        caps.unavailableReason ||
        'Secure isolated execution is unavailable and ALLOW_DEV_SUBPROCESS_SANDBOX=false disables host subprocess fallback.',
    };
  }

  const devOptIn =
    env.ALLOW_DEV_SUBPROCESS_SANDBOX === 'true' ||
    env.SANDBOX_EXECUTION_MODE === 'dev_subprocess' ||
    params?.allowDevSubprocessInTest === true;

  if (devOptIn) {
    return {
      configuredMode: 'dev_subprocess',
      selectedBackend: 'dev_subprocess',
      containerRuntime: null,
      productionMultiTenantSafe: false,
      isProduction: false,
      devFallbackExplicitlyEnabled: true,
      developmentWarning:
        'Development-only host subprocess fallback (not production-safe; lacks container/OS isolation).',
    };
  }

  const inTestContext =
    (Boolean(env.NODE_TEST_CONTEXT) || env.NODE_ENV === 'test') &&
    params?.allowDevSubprocessInTest !== false;

  if (inTestContext) {
    return {
      configuredMode: 'dev_subprocess',
      selectedBackend: 'dev_subprocess',
      containerRuntime: null,
      productionMultiTenantSafe: false,
      isProduction: false,
      devFallbackExplicitlyEnabled: false,
      developmentWarning:
        'Test-runner host subprocess fallback (not production-safe).',
    };
  }

  return {
    configuredMode: 'container_required',
    selectedBackend: 'unavailable',
    containerRuntime: null,
    productionMultiTenantSafe: false,
    isProduction: false,
    devFallbackExplicitlyEnabled: false,
    unavailableReason:
      'Secure isolated execution (Docker daemon, Podman, nsjail, or bwrap) is unavailable. Host dev_subprocess execution is disabled by default; for local non-production development only, set ALLOW_DEV_SUBPROCESS_SANDBOX=true.',
  };
}

export function ensureContainerReadableSubmissionDir(dir: string): void {
  fs.chmodSync(dir, 0o755);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile()) {
      fs.chmodSync(path.join(dir, entry.name), 0o644);
    }
  }
}

/**
 * Builds hardened rootless container argument vector for production isolated execution
 * (non-root UID/GID, network disabled, read-only rootfs, dropped capabilities, strict CPU/RAM/swap/PID limits).
 */
export function buildContainerRunArgs(params: {
  image: string;
  workspaceHostDir: string;
  containerName?: string;
  user?: string;
  memoryLimit?: string;
  cpuLimit?: string;
  pidsLimit?: number;
  envVars?: Record<string, string>;
  command: string[];
}): string[] {
  const mem = params.memoryLimit ?? '128m';
  const mergedEnv: Record<string, string> = {
    HOME: '/tmp',
    TMPDIR: '/tmp',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUNBUFFERED: '1',
    PYTHONPATH: '/submission',
    NODE_NO_WARNINGS: '1',
    ...(params.envVars ?? {}),
  };
  const envFlags: string[] = [];
  for (const [k, v] of Object.entries(mergedEnv)) {
    envFlags.push('-e', `${k}=${v}`);
  }
  return [
    'run',
    '--rm',
    '--init',
    ...(params.containerName ? ['--name', params.containerName] : []),
    '--user',
    params.user ?? '65532:65532',
    '--read-only',
    '--network=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--memory=${mem}`,
    `--memory-swap=${mem}`,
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
    ...envFlags,
    params.image,
    ...params.command,
  ];
}

export function buildBwrapRunArgs(params: {
  workspaceHostDir: string;
  command: string[];
  roBindDirs?: string[];
}): string[] {
  const extraBinds = (params.roBindDirs ?? []).flatMap((dir) => ['--ro-bind', dir, dir]);
  return [
    '--unshare-all',
    '--die-with-parent',
    '--ro-bind',
    '/usr',
    '/usr',
    ...extraBinds,
    '--ro-bind',
    params.workspaceHostDir,
    '/submission',
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/workspace',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--chdir',
    '/workspace',
    '--clearenv',
    '--setenv',
    'HOME',
    '/tmp',
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--setenv',
    'PYTHONDONTWRITEBYTECODE',
    '1',
    '--setenv',
    'PYTHONUNBUFFERED',
    '1',
    '--setenv',
    'PYTHONPATH',
    '/submission',
    ...params.command,
  ];
}

export function buildNsjailRunArgs(params: {
  workspaceHostDir: string;
  command: string[];
  memoryLimitBytes?: number;
  cpuSeconds?: number;
  pidsLimit?: number;
}): string[] {
  return [
    '--mode',
    'o',
    '--disable_proc',
    '--rlimit_as',
    String(params.memoryLimitBytes ?? 256 * 1024 * 1024),
    '--time_limit',
    String(params.cpuSeconds ?? 5),
    '--cgroup_pids_max',
    String(params.pidsLimit ?? 32),
    '--bindmount_ro',
    '/usr',
    '--bindmount_ro',
    `${params.workspaceHostDir}:/submission`,
    '--tmpfsmount',
    '/tmp',
    '--cwd',
    '/submission',
    '--env',
    'HOME=/tmp',
    '--env',
    'TMPDIR=/tmp',
    '--env',
    'PYTHONDONTWRITEBYTECODE=1',
    '--env',
    'PYTHONUNBUFFERED=1',
    '--env',
    'PYTHONPATH=/submission',
    '--',
    ...params.command,
  ];
}

function getContainerImageForLanguage(language: LabLanguage): string {
  if (language === 'python') {
    return process.env.SKILLFORGE_PYTHON_SANDBOX_IMAGE?.trim() || 'python:3.11-alpine';
  }
  if (language === 'javascript' || language === 'typescript') {
    return process.env.SKILLFORGE_NODE_SANDBOX_IMAGE?.trim() || 'node:22-alpine';
  }
  if (language === 'go') return 'golang:1.22-alpine';
  return 'mcr.microsoft.com/dotnet/sdk:8.0';
}

function buildContainerClientEnv(tmpDir: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || tmpDir,
    TMPDIR: tmpDir,
    TEMP: tmpDir,
    ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
    ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
    ...(process.env.DOCKER_CONFIG ? { DOCKER_CONFIG: process.env.DOCKER_CONFIG } : {}),
    ...(process.env.DOCKER_TLS_VERIFY ? { DOCKER_TLS_VERIFY: process.env.DOCKER_TLS_VERIFY } : {}),
    ...(process.env.DOCKER_CERT_PATH ? { DOCKER_CERT_PATH: process.env.DOCKER_CERT_PATH } : {}),
    ...(process.platform === 'win32'
      ? {
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
        }
      : {}),
  };
}

export class ContainerSandboxAdapter implements LabExecutionBackend {
  readonly mode = 'container_sandbox' as const;
  readonly productionMultiTenantSafe = true;

  buildInvocation(params: {
    language: LabLanguage;
    workspaceHostDir: string;
    entrypointCommand: string[];
    containerName?: string;
    runtime?: 'docker' | 'podman' | 'nsjail' | 'bwrap';
  }): { binary: string; args: string[]; containerName?: string } {
    const runtime = params.runtime ?? 'docker';
    if (runtime === 'bwrap') {
      return {
        binary: 'bwrap',
        args: buildBwrapRunArgs({
          workspaceHostDir: params.workspaceHostDir,
          command: params.entrypointCommand,
        }),
      };
    }
    if (runtime === 'nsjail') {
      return {
        binary: 'nsjail',
        args: buildNsjailRunArgs({
          workspaceHostDir: params.workspaceHostDir,
          command: params.entrypointCommand,
        }),
      };
    }
    const image = getContainerImageForLanguage(params.language);
    return {
      binary: runtime,
      ...(params.containerName ? { containerName: params.containerName } : {}),
      args: buildContainerRunArgs({
        image,
        workspaceHostDir: params.workspaceHostDir,
        containerName: params.containerName,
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
    const policy = resolveSandboxExecutionPolicy({ containerCaps: caps });
    const now = new Date().toISOString();
    const timeoutMs = Math.max(
      500,
      Math.min(8000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    );
    const reason =
      caps.unavailableReason ||
      policy.unavailableReason ||
      'Container isolation backend required for multi-tenant execution, but container execution is unavailable on host infrastructure.';

    if (!caps.productionMultiTenantIsolated || !policy.containerRuntime) {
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
        stderr: reason,
        durationMs: 0,
        timedOut: false,
        blockedReason: reason,
        blockedSource: 'infrastructure',
        infrastructureFailure: true,
        sandboxIsolation: {
          mode: 'container_sandbox',
          containerRuntime: null,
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

    // When container/OS sandbox runtime IS available and files are provided, execute inside it.
    if (params.files.length === 0) {
      return {
        id: `exec-${Date.now()}`,
        submissionId: params.submissionId,
        language: params.language,
        status: 'failed',
        passed: false,
        passedTests: 0,
        totalTests: 0,
        testResults: [],
        stdout: '',
        stderr: 'No source files supplied for container execution.',
        durationMs: 0,
        timedOut: false,
        sandboxIsolation: {
          mode: 'container_sandbox',
          containerRuntime: policy.containerRuntime,
          productionMultiTenantSafe: true,
          separateProcess: true,
          strippedEnv: true,
          ephemeralWorkspaceCleaned: true,
          networkGuardApplied: true,
          timeoutMs,
          maxOutputBytes: MAX_OUTPUT_BYTES,
        },
        executedAt: now,
      };
    }

    const entryFile = params.files[0].name;
    const entrypointCommand =
      params.language === 'python'
        ? ['python3', '-I', '-B', `/submission/${entryFile}`]
        : params.language === 'typescript'
          ? ['node', '--experimental-strip-types', `/submission/${entryFile}`]
          : ['node', `/submission/${entryFile}`];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-ctr-'));
    try {
      for (const f of params.files) {
        fs.writeFileSync(path.join(tmpDir, f.name), f.content, 'utf-8');
      }
      ensureContainerReadableSubmissionDir(tmpDir);
      const proc = await spawnInContainerOrOsSandbox({
        runtime: policy.containerRuntime,
        language: params.language,
        workspaceHostDir: tmpDir,
        entrypointCommand,
        timeoutMs,
      });
      return {
        id: `exec-${Date.now()}`,
        submissionId: params.submissionId,
        language: params.language,
        status: proc.timedOut ? 'timeout' : proc.exitCode === 0 ? 'passed' : 'runtime_error',
        passed: !proc.timedOut && proc.exitCode === 0,
        passedTests: !proc.timedOut && proc.exitCode === 0 ? 1 : 0,
        totalTests: 1,
        testResults: [],
        stdout: proc.stdout,
        stderr: proc.stderr,
        durationMs: proc.durationMs,
        timedOut: proc.timedOut,
        sandboxIsolation: {
          mode: 'container_sandbox',
          containerRuntime: policy.containerRuntime,
          productionMultiTenantSafe: true,
          separateProcess: true,
          strippedEnv: true,
          ephemeralWorkspaceCleaned: true,
          networkGuardApplied: true,
          timeoutMs,
          maxOutputBytes: MAX_OUTPUT_BYTES,
        },
        executedAt: now,
      };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
    }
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
    pattern: /^\s*(?:from\s+(subprocess|socket|http|urllib|requests|ctypes|pty|shutil|importlib|webbrowser|multiprocessing|pathlib|glob|ftplib|smtplib|ssl|_posixsubprocess|_winapi|posix|nt)\b|import\s+(?:[A-Za-z0-9_.]+\s*(?:as\s+\w+\s*)?,\s*)*(subprocess|socket|http|urllib|requests|ctypes|pty|shutil|importlib|webbrowser|multiprocessing|pathlib|glob|ftplib|smtplib|ssl|_posixsubprocess|_winapi|posix|nt)\b)/m,
    reason: 'Restricted Python system/network/subprocess module import is blocked in sandbox.',
  },
  {
    pattern: /\b(?:os|posix|nt)\s*\.\s*(system|popen|spawn\w*|exec\w*|environ|fork|kill|remove|unlink|rmdir|listdir|scandir|chmod|rename|replace|makedirs|mkdir)\b|^\s*from\s+(?:os|posix|nt)\s+import\s+/m,
    reason: 'Host OS process, environment, or filesystem calls are blocked in sandbox.',
  },
  {
    pattern: /\basyncio\s*\.\s*(create_subprocess_\w+|open_connection|start_server|open_unix_connection)\b/,
    reason: 'Async subprocess and network socket primitives are blocked in sandbox.',
  },
  {
    pattern: /\b(__import__|eval|exec|compile|io\.open|codecs\.open)\s*\(/,
    reason: 'Dynamic code execution primitives are blocked in sandbox.',
  },
  {
    pattern: /\bopen\s*\(\s*['"`](?:\/|\\|\.\.|[A-Za-z]:[/\\])/,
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
    pattern: /\bopen\s*\(\s*['"`](?:\/|\\|\.\.|[A-Za-z]:[/\\])/,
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

export function buildMinimalEnv(tmpDir: string): NodeJS.ProcessEnv {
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
          LOCALAPPDATA: tmpDir,
          ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
          ...(process.env.WINDIR ? { WINDIR: process.env.WINDIR } : {}),
        }
      : {}),
  };
}

function buildPythonSandboxRuntimePreamble(workspaceDirExpr = 'os.path.realpath(".")'): string {
  return `
try:
    import resource as _sf_resource
    for _sf_lim_name, _sf_lim_val in (
        ("RLIMIT_CPU", (4, 4)),
        ("RLIMIT_FSIZE", (1024 * 1024, 1024 * 1024)),
        ("RLIMIT_AS", (512 * 1024 * 1024, 512 * 1024 * 1024)),
    ):
        _sf_lim = getattr(_sf_resource, _sf_lim_name, None)
        if _sf_lim is not None:
            try:
                _sf_resource.setrlimit(_sf_lim, _sf_lim_val)
            except Exception:
                pass
except Exception:
    pass

def _sf_install_audit_hook():
    import os as _aud_os
    import sys as _aud_sys
    import socket as _aud_socket
    _ws_root = _aud_os.path.realpath(${workspaceDirExpr})
    _harness_file = _aud_os.path.realpath(__file__)
    _runtime_roots = tuple(
        _aud_os.path.realpath(p)
        for p in (
            getattr(_aud_sys, "prefix", ""),
            getattr(_aud_sys, "base_prefix", ""),
            getattr(_aud_sys, "exec_prefix", ""),
            getattr(_aud_sys, "base_exec_prefix", ""),
            *_aud_sys.path,
        )
        if p and _aud_os.path.realpath(p) != _ws_root
    )
    _stdlib_roots = tuple(
        _aud_os.path.realpath(p)
        for p in (
            getattr(_aud_sys, "prefix", ""),
            getattr(_aud_sys, "base_prefix", ""),
            getattr(_aud_sys, "exec_prefix", ""),
            getattr(_aud_sys, "base_exec_prefix", ""),
        )
        if p
    )
    _sp_active = [False]
    _orig_socketpair = getattr(_aud_socket, "socketpair", None)
    if callable(_orig_socketpair):
        def _sf_socketpair(*args, **kwargs):
            _sp_active[0] = True
            try:
                return _orig_socketpair(*args, **kwargs)
            finally:
                _sp_active[0] = False
        _aud_socket.socketpair = _sf_socketpair

    def _called_from_stdlib_socket():
        try:
            f = _aud_sys._getframe(1)
            while f is not None:
                fn = _aud_os.path.realpath(f.f_code.co_filename or "")
                if any(fn.startswith(r + _aud_os.sep) for r in _stdlib_roots) and fn.endswith("socket.py"):
                    return True
                f = f.f_back
        except Exception:
            return False
        return False

    def _is_within(path_str, root):
        return path_str == root or path_str.startswith(root + _aud_os.sep)

    def _resolve_target(raw_path):
        if isinstance(raw_path, bytes):
            raw_path = raw_path.decode("utf-8", errors="ignore")
        if not isinstance(raw_path, str):
            return None
        return _aud_os.path.realpath(raw_path)

    def _audit(event, args):
        if event in (
            "subprocess.Popen",
            "os.system",
            "os.posix_spawn",
            "os.fork",
            "os.spawn",
            "os.kill",
            "ctypes.dlopen",
            "ctypes.dlsym",
            "urllib.Request",
        ):
            raise PermissionError(f"Sandbox audit hook blocked prohibited operation: {event}")

        if event == "socket.bind":
            addr = args[1] if len(args) > 1 else None
            if not (
                _sp_active[0]
                and _called_from_stdlib_socket()
                and isinstance(addr, tuple)
                and len(addr) >= 2
                and addr[0] in ("127.0.0.1", "::1")
                and addr[1] == 0
            ):
                raise PermissionError(f"Sandbox audit hook blocked socket.bind: {addr}")
            return

        if event == "socket.connect":
            addr = args[1] if len(args) > 1 else None
            if not (
                _sp_active[0]
                and _called_from_stdlib_socket()
                and isinstance(addr, tuple)
                and len(addr) >= 2
                and addr[0] in ("127.0.0.1", "::1")
            ):
                raise PermissionError(f"Sandbox audit hook blocked outbound network connect: {addr}")
            return

        if event in ("socket.getaddrinfo",):
            host = args[0] if args else None
            if isinstance(host, bytes):
                host = host.decode("utf-8", errors="ignore")
            if host not in (None, "", "127.0.0.1", "::1", "localhost"):
                raise PermissionError(f"Sandbox audit hook blocked DNS/network resolution: {host}")
            return

        if event in ("socket.sendto", "socket.sendmsg"):
            raise PermissionError(f"Sandbox audit hook blocked socket datagram send: {event}")

        if event == "open":
            if not args or not isinstance(args[0], (str, bytes)):
                return
            resolved = _resolve_target(args[0])
            if resolved is None:
                return
            if resolved == _harness_file:
                raise PermissionError("Sandbox audit hook blocked access to private harness file.")
            mode = args[1] if len(args) > 1 and isinstance(args[1], str) else ""
            flags = args[2] if len(args) > 2 and isinstance(args[2], int) else 0
            is_write = (
                any(ch in mode for ch in ("w", "a", "x", "+"))
                or bool(flags & (getattr(_aud_os, "O_WRONLY", 1) | getattr(_aud_os, "O_RDWR", 2) | getattr(_aud_os, "O_CREAT", 0) | getattr(_aud_os, "O_TRUNC", 0) | getattr(_aud_os, "O_APPEND", 0)))
            )
            if is_write:
                if not _is_within(resolved, _ws_root):
                    raise PermissionError(f"Sandbox audit hook blocked write outside workspace: {resolved}")
            else:
                if not (_is_within(resolved, _ws_root) or any(_is_within(resolved, r) for r in _runtime_roots)):
                    raise PermissionError(f"Sandbox audit hook blocked read outside workspace: {resolved}")
            return

        if event in ("os.remove", "os.unlink", "os.rmdir", "os.chmod", "shutil.rmtree"):
            target = _resolve_target(args[0] if args else None)
            if target == _harness_file or (target is not None and not _is_within(target, _ws_root)):
                raise PermissionError(f"Sandbox audit hook blocked {event} outside workspace.")
            return

        if event in ("os.rename",):
            src = _resolve_target(args[0] if len(args) > 0 else None)
            dst = _resolve_target(args[1] if len(args) > 1 else None)
            if src == _harness_file or dst == _harness_file or (src and not _is_within(src, _ws_root)) or (dst and not _is_within(dst, _ws_root)):
                raise PermissionError("Sandbox audit hook blocked rename outside workspace.")
            return

        if event in ("os.listdir", "os.scandir"):
            raw = args[0] if args else "."
            if isinstance(raw, int):
                return
            target = _resolve_target(raw)
            if target is not None and not (_is_within(target, _ws_root) or any(_is_within(target, r) for r in _runtime_roots)):
                raise PermissionError(f"Sandbox audit hook blocked directory listing outside workspace: {target}")
            return

    _aud_sys.addaudithook(_audit)

_sf_install_audit_hook()
`;
}

function spawnIsolatedProcess(params: {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  onTimeout?: () => void;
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
      env: params.env ?? buildMinimalEnv(params.cwd),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    const killProcessTree = () => {
      try {
        params.onTimeout?.();
      } catch {
        // Ignore hook failure
      }
      try {
        if (child.pid && process.platform === 'win32') {
          try {
            execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              timeout: 2000,
            });
          } catch {
            child.kill('SIGKILL');
          }
        } else if (child.pid && process.platform !== 'win32') {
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

async function spawnInContainerOrOsSandbox(params: {
  runtime: 'docker' | 'podman' | 'nsjail' | 'bwrap';
  language: LabLanguage;
  workspaceHostDir: string;
  entrypointCommand: string[];
  timeoutMs: number;
}): Promise<{
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}> {
  const containerName =
    params.runtime === 'docker' || params.runtime === 'podman'
      ? `sf-sbx-${crypto.randomUUID().slice(0, 12)}`
      : undefined;
  const adapter = new ContainerSandboxAdapter();
  const inv = adapter.buildInvocation({
    language: params.language,
    workspaceHostDir: params.workspaceHostDir,
    entrypointCommand: params.entrypointCommand,
    containerName,
    runtime: params.runtime,
  });
  return spawnIsolatedProcess({
    cmd: inv.binary,
    args: inv.args,
    cwd: params.workspaceHostDir,
    timeoutMs: params.timeoutMs,
    env:
      params.runtime === 'docker' || params.runtime === 'podman'
        ? buildContainerClientEnv(params.workspaceHostDir)
        : buildMinimalEnv(params.workspaceHostDir),
    onTimeout: containerName
      ? () => {
          try {
            execFileSync(params.runtime, ['kill', containerName], {
              stdio: 'ignore',
              timeout: 2000,
              env: buildContainerClientEnv(params.workspaceHostDir),
            });
          } catch {
            // Best-effort container cleanup
          }
        }
      : undefined,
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
 * Builds the `sandboxIsolation` metadata and, when the resolved policy selects
 * `'unavailable'`, returns a fail-closed `unavailable_runtime` `LabExecutionResult`.
 */
function prepareExecutionPolicy(params: {
  submissionId: string;
  language: LabLanguage;
  timeoutMs: number;
  allowDevSubprocessInTest?: boolean;
  idPrefix: string;
  now: string;
}):
  | {
      blockedResult: LabExecutionResult;
    }
  | {
      blockedResult: null;
      policy: SandboxExecutionPolicyInfo;
      baseIsolation: LabExecutionResult['sandboxIsolation'];
    } {
  const containerCaps = detectContainerCapabilities();
  const policy = resolveSandboxExecutionPolicy({
    containerCaps,
    allowDevSubprocessInTest: params.allowDevSubprocessInTest,
  });

  if (policy.selectedBackend === 'unavailable') {
    const reason =
      policy.unavailableReason ||
      'Secure isolated execution (Docker daemon, Podman, nsjail, or bwrap) is unavailable in this runtime environment.';
    return {
      blockedResult: {
        id: `${params.idPrefix}-${Date.now()}`,
        submissionId: params.submissionId,
        language: params.language,
        status: 'unavailable_runtime',
        passed: false,
        passedTests: 0,
        totalTests: 0,
        testResults: [],
        stdout: '',
        stderr: reason,
        durationMs: 0,
        timedOut: false,
        blockedReason: reason,
        blockedSource: 'infrastructure',
        infrastructureFailure: true,
        sandboxIsolation: {
          mode: 'container_sandbox',
          containerRuntime: null,
          productionMultiTenantSafe: true,
          containerUnavailableReason: reason,
          separateProcess: false,
          strippedEnv: true,
          ephemeralWorkspaceCleaned: true,
          networkGuardApplied: true,
          timeoutMs: params.timeoutMs,
          maxOutputBytes: MAX_OUTPUT_BYTES,
        },
        executedAt: params.now,
      },
    };
  }

  const isContainer = policy.selectedBackend === 'container_sandbox';
  return {
    blockedResult: null,
    policy,
    baseIsolation: {
      mode: isContainer ? 'container_sandbox' : 'dev_subprocess',
      containerRuntime: policy.containerRuntime,
      productionMultiTenantSafe: isContainer,
      ...(containerCaps.unavailableReason && !isContainer
        ? { containerUnavailableReason: containerCaps.unavailableReason }
        : {}),
      ...(policy.developmentWarning
        ? { developmentWarning: policy.developmentWarning }
        : {}),
      ...(params.language === 'python' ? { auditHookApplied: true } : {}),
      separateProcess: true,
      strippedEnv: true,
      ephemeralWorkspaceCleaned: true,
      networkGuardApplied: true,
      timeoutMs: params.timeoutMs,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    },
  };
}

/**
 * Executes learner code.
 * - Fails closed with `unavailable_runtime` when container/OS isolation is unavailable
 *   unless explicitly opted into non-production local development (`ALLOW_DEV_SUBPROCESS_SANDBOX=true`
 *   or active test-runner context).
 * - Never permits `dev_subprocess` execution when `NODE_ENV === 'production'`.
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
  const prep = prepareExecutionPolicy({
    submissionId: params.submissionId,
    language: params.language,
    timeoutMs,
    allowDevSubprocessInTest: params.allowDevSubprocessInTest,
    idPrefix: 'exec',
    now,
  });
  if (prep.blockedResult) {
    return prep.blockedResult;
  }
  const { policy, baseIsolation } = prep;

  if (
    params.language !== 'javascript' &&
    params.language !== 'typescript' &&
    params.language !== 'python'
  ) {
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
        `No compiler/runtime harness for ${params.language} is available in this execution environment.`,
      durationMs: 0,
      timedOut: false,
      blockedReason: `Runtime unavailable: ${params.language}`,
      blockedSource: 'infrastructure',
      infrastructureFailure: true,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  if (policy.selectedBackend === 'dev_subprocess') {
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
        blockedSource: 'infrastructure',
        infrastructureFailure: true,
        sandboxIsolation: baseIsolation,
        executedAt: now,
      };
    }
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
import json, os, sys, time, traceback

_sf_ws_dir = os.path.dirname(os.path.realpath(__file__))
if _sf_ws_dir not in sys.path:
    sys.path.insert(0, _sf_ws_dir)

${buildPythonSandboxRuntimePreamble('os.path.dirname(os.path.realpath(__file__))')}

${
  ex
    ? ex.harnessCode
    : `
import importlib.util
spec = importlib.util.spec_from_file_location("submission", os.path.join(_sf_ws_dir, "${params.files[0].name}"))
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
      if (policy.selectedBackend === 'container_sandbox') {
        args = ['python3', '-I', '-B', '/submission/__harness__.py'];
      } else {
        const py = resolvePythonInterpreter();
        cmd = py.cmd;
        args = [...py.prefixArgs, '-I', '-B', '__harness__.py'];
      }
    }

    if (policy.selectedBackend === 'container_sandbox' && policy.containerRuntime) {
      ensureContainerReadableSubmissionDir(tmpDir);
    }

    const proc =
      policy.selectedBackend === 'container_sandbox' && policy.containerRuntime
        ? await spawnInContainerOrOsSandbox({
            runtime: policy.containerRuntime,
            language: params.language,
            workspaceHostDir: tmpDir,
            entrypointCommand:
              params.language === 'python'
                ? args
                : params.language === 'typescript'
                  ? ['node', '--experimental-strip-types', '/submission/__harness__.ts']
                  : ['node', '/submission/__harness__.cjs'],
            timeoutMs,
          })
        : await spawnIsolatedProcess({
            cmd,
            args,
            cwd: tmpDir,
            timeoutMs,
          });

    const { cleanStdout, testResults } = parseMarkerResults(proc.stdout);
    const totalTests = testResults.length;
    const passedTests = testResults.filter((t) => t.passed).length;

    const auditHookTripped =
      proc.stderr.includes('Sandbox audit hook blocked') ||
      testResults.some((t) => !t.passed && (t.message ?? '').includes('Sandbox audit hook blocked'));

    let status: LabExecutionResult['status'] = 'passed';
    let blockedReason: string | undefined;
    let blockedSource: LabExecutionResult['blockedSource'];
    if (proc.timedOut) {
      status = 'timeout';
    } else if (auditHookTripped) {
      status = 'security_blocked';
      blockedSource = 'learner_code';
      blockedReason =
        'Runtime sandbox audit hook blocked a restricted host filesystem, network, or subprocess operation.';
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
      testResults: auditHookTripped ? [] : testResults,
      stdout: cleanStdout,
      stderr: proc.timedOut
        ? `Execution aborted after exceeding ${timeoutMs}ms sandbox wall-clock timeout.`
        : stripBenignLauncherWarnings(proc.stderr),
      durationMs: proc.durationMs,
      timedOut: proc.timedOut,
      ...(blockedReason ? { blockedReason } : {}),
      ...(blockedSource ? { blockedSource } : {}),
      ...(auditHookTripped ? { infrastructureFailure: false } : {}),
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
  requiredPackages?: string[];
  timeoutMs?: number;
  allowDevSubprocessInTest?: boolean;
}): Promise<LabExecutionResult> {
  const timeoutMs = Math.max(
    500,
    Math.min(6000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  );
  const now = new Date().toISOString();
  const prep = prepareExecutionPolicy({
    submissionId: params.submissionId,
    language: params.language,
    timeoutMs,
    allowDevSubprocessInTest: params.allowDevSubprocessInTest,
    idPrefix: 'exec-prac',
    now,
  });
  if (prep.blockedResult) {
    return prep.blockedResult;
  }
  const { policy, baseIsolation } = prep;

  if (
    params.language !== 'javascript' &&
    params.language !== 'typescript' &&
    params.language !== 'python'
  ) {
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
      stderr: `No compiler/runtime harness for ${params.language} is available in this execution environment.`,
      durationMs: 0,
      timedOut: false,
      blockedReason: `Runtime unavailable: ${params.language}`,
      blockedSource: 'infrastructure',
      infrastructureFailure: true,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  if (policy.selectedBackend === 'dev_subprocess') {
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
        blockedSource: 'infrastructure',
        infrastructureFailure: true,
        sandboxIsolation: baseIsolation,
        executedAt: now,
      };
    }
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

  // Enforce strict trust-boundary separation between untrusted learner code and private test harness
  const learnerViolation = scanFilesForSecurityViolations(params.language, filesToScan);
  if (learnerViolation) {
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
      stderr: `Sandbox Security Guard rejected learner submission: ${learnerViolation}`,
      durationMs: 0,
      timedOut: false,
      blockedReason: learnerViolation,
      blockedSource: 'learner_code',
      infrastructureFailure: false,
      sandboxIsolation: baseIsolation,
      executedAt: now,
    };
  }

  const harnessViolation = scanHarnessForSecurityViolations(
    params.language,
    normalizedHarnessCode
  );
  if (harnessViolation) {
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
      stderr: `Sandbox Security Guard rejected private test harness: ${harnessViolation}`,
      durationMs: 0,
      timedOut: false,
      blockedReason: harnessViolation,
      blockedSource: 'private_harness',
      infrastructureFailure: true,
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
import json, os, sys, time, unittest

_sf_ws_dir = os.path.dirname(os.path.realpath(__file__))
if _sf_ws_dir not in sys.path:
    sys.path.insert(0, _sf_ws_dir)

${buildPythonSandboxRuntimePreamble('os.path.dirname(os.path.realpath(__file__))')}

import importlib, importlib.util
_sf_sol = importlib.import_module(${JSON.stringify(entryModuleName)})
for _sf_alias in ("solution", "student_code", "submission", "user_code", "learner_code", "main", "app", "answer", "exercise"):
    if _sf_alias not in sys.modules and importlib.util.find_spec(_sf_alias) is None:
        sys.modules[_sf_alias] = _sf_sol

globals().setdefault(${JSON.stringify(entryModuleName)}, _sf_sol)
globals().setdefault("solution", _sf_sol)
_sf_reserved = {
    "json", "os", "sys", "time", "unittest", "importlib",
    "TESTS", "results", "_sf_sol", "_sf_alias", "_sf_reserved", "_sf_sym", "_sf_val", "_sf_ws_dir",
    "_sf_import", "_sf_blocked_imports", "_sf_pytest_shim", "_sf_install_audit_hook",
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
      if (policy.selectedBackend === 'container_sandbox') {
        args = ['python3', '-I', '-B', '/submission/__harness__.py'];
      } else {
        const py = resolvePythonInterpreter();
        cmd = py.cmd;
        args = [...py.prefixArgs, '-I', '-B', '__harness__.py'];
      }
    }

    if (policy.selectedBackend === 'container_sandbox' && policy.containerRuntime) {
      ensureContainerReadableSubmissionDir(tmpDir);
    }

    const proc =
      policy.selectedBackend === 'container_sandbox' && policy.containerRuntime
        ? await spawnInContainerOrOsSandbox({
            runtime: policy.containerRuntime,
            language: params.language,
            workspaceHostDir: tmpDir,
            entrypointCommand:
              params.language === 'python'
                ? args
                : params.language === 'typescript'
                  ? ['node', '--experimental-strip-types', '/submission/__harness__.ts']
                  : ['node', '/submission/__harness__.cjs'],
            timeoutMs,
          })
        : await spawnIsolatedProcess({
            cmd,
            args,
            cwd: tmpDir,
            timeoutMs,
          });

    const { cleanStdout, testResults } = parseMarkerResults(proc.stdout);
    const totalTests = testResults.length;
    const passedTests = testResults.filter((t) => t.passed).length;

    const auditHookTripped =
      proc.stderr.includes('Sandbox audit hook blocked') ||
      testResults.some((t) => !t.passed && (t.message ?? '').includes('Sandbox audit hook blocked'));

    let status: LabExecutionResult['status'] = 'passed';
    let missingDependency: string | undefined;
    let blockedReason: string | undefined;
    let blockedSource: LabExecutionResult['blockedSource'];
    let infrastructureFailure = false;

    if (proc.timedOut) {
      status = 'timeout';
    } else if (auditHookTripped) {
      status = 'security_blocked';
      blockedSource = 'learner_code';
      blockedReason =
        'Runtime sandbox audit hook blocked a restricted host filesystem, network, or subprocess operation.';
      infrastructureFailure = false;
    } else if (totalTests === 0 && proc.exitCode !== 0) {
      const modNotFoundMatch =
        params.language === 'python'
          ? proc.stderr.match(/ModuleNotFoundError:\s*No module named\s*['"]([A-Za-z0-9_.-]+)['"]/)
          : null;
      if (modNotFoundMatch) {
        const missingRootRaw = modNotFoundMatch[1].split('.')[0];
        const missingNorm = missingRootRaw.toLowerCase().replace(/_/g, '-');
        const entryBaseNorm = entryFileName.replace(/\.py$/i, '').toLowerCase().replace(/_/g, '-');
        const requiredPkgSet = new Set(
          [
            ...(params.requiredPackages ?? []).map((p) => p.trim().toLowerCase().replace(/_/g, '-')),
            ...extractImportedPythonPackages(normalizedHarnessCode),
          ].filter(
            (p) =>
              p &&
              p !== entryBaseNorm &&
              p !== 'solution' &&
              p !== 'main' &&
              p !== 'app' &&
              p !== 'student-code' &&
              p !== 'pytest'
          )
        );
        if (requiredPkgSet.has(missingNorm)) {
          status = 'unavailable_runtime';
          missingDependency = missingRootRaw;
          blockedSource = 'infrastructure';
          infrastructureFailure = true;
          blockedReason = `Required Python dependency "${missingRootRaw}" is not installed in the server execution environment.`;
        } else {
          status = 'runtime_error';
        }
      } else {
        status =
          proc.stderr.includes('SyntaxError') ||
          proc.stderr.includes('IndentationError') ||
          proc.stderr.includes('TS')
            ? 'compile_error'
            : 'runtime_error';
      }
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
      testResults: auditHookTripped ? [] : testResults,
      stdout: cleanStdout,
      stderr: proc.timedOut
        ? `Execution aborted after exceeding ${timeoutMs}ms sandbox wall-clock timeout.`
        : stripBenignLauncherWarnings(proc.stderr),
      durationMs: proc.durationMs,
      timedOut: proc.timedOut,
      ...(blockedReason ? { blockedReason } : {}),
      ...(blockedSource ? { blockedSource } : {}),
      ...(missingDependency ? { missingDependency } : {}),
      ...(infrastructureFailure ? { infrastructureFailure: true } : {}),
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

