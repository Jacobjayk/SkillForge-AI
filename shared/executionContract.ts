import type { LabExecutionResult, LabLanguage } from './types';

export type ExecutionStatus =
  | 'passed'
  | 'failed'
  | 'executed_no_tests'
  | 'compilation_error'
  | 'runtime_error'
  | 'timeout'
  | 'cancelled'
  | 'security_blocked'
  | 'unavailable_runtime'
  | 'unsupported_challenge';

export type ExecutionRuntimeId =
  | 'browser_pyodide'
  | 'browser_js_worker'
  | 'browser_ts_worker'
  | 'server_sandbox'
  | 'unavailable';

export type ExecutionMode = 'browser_formative' | 'server_authoritative';

export type ExecutionProgressPhase =
  | 'idle'
  | 'loading_runtime'
  | 'installing_packages'
  | 'transpiling'
  | 'running'
  | 'completed';

export interface ExecutionTestFixture {
  id: string;
  name: string;
  input?: string;
  expectedOutput?: string;
  expression?: string;
}

export interface ExecutionTestCaseResult {
  id: string;
  name: string;
  passed: boolean;
  status: 'passed' | 'failed' | 'error';
  input?: string;
  expected?: string;
  actual?: string;
  message?: string;
  durationMs: number;
}

export interface CodeExecutionRequest {
  executionId: string;
  challengeId?: string;
  scopeKey?: string;
  language: LabLanguage;
  runtime?: ExecutionRuntimeId;
  sourceCode: string;
  entryPoint?: string;
  targetSignature?: string;
  packages?: string[];
  fixtures?: ExecutionTestFixture[];
  timeoutMs?: number;
  mode: ExecutionMode;
}

export interface CodeExecutionResult {
  executionId: string;
  status: ExecutionStatus;
  passed: boolean;
  executed: boolean;
  mode: ExecutionMode;
  runtimeId: ExecutionRuntimeId;
  runtimeName: string;
  runtimeVersion?: string;
  stdout: string;
  stderr: string;
  compilationError?: string;
  runtimeError?: string;
  testResults: ExecutionTestCaseResult[];
  passedTests: number;
  failedTests: number;
  totalTests: number;
  durationMs: number;
  limitationNote?: string;
  unsupportedReason?: string;
  blockedSource?: 'learner_code' | 'private_harness' | 'infrastructure';
  missingDependency?: string;
  infrastructureFailure?: boolean;
}

export interface ExecutionProgressEvent {
  executionId: string;
  phase: ExecutionProgressPhase;
  detail: string;
}

export interface CodeExecutionEngine {
  readonly runtimeId: ExecutionRuntimeId;
  readonly supportedLanguages: readonly LabLanguage[];
  execute(
    request: CodeExecutionRequest,
    options?: {
      onProgress?: (event: ExecutionProgressEvent) => void;
    }
  ): Promise<CodeExecutionResult>;
  cancel?(executionId: string): void;
  dispose?(): void;
}

/**
 * Helper guaranteeing non-executed terminal states NEVER masquerade as passed execution.
 */
export function createNonExecutedResult(params: {
  executionId: string;
  status: Extract<
    ExecutionStatus,
    | 'unavailable_runtime'
    | 'unsupported_challenge'
    | 'security_blocked'
    | 'cancelled'
    | 'compilation_error'
  >;
  mode: ExecutionMode;
  runtimeId: ExecutionRuntimeId;
  runtimeName: string;
  runtimeVersion?: string;
  compilationError?: string;
  stderr?: string;
  reason?: string;
  limitationNote?: string;
  durationMs?: number;
}): CodeExecutionResult {
  return {
    executionId: params.executionId,
    status: params.status,
    passed: false,
    executed: false,
    mode: params.mode,
    runtimeId: params.runtimeId,
    runtimeName: params.runtimeName,
    ...(params.runtimeVersion ? { runtimeVersion: params.runtimeVersion } : {}),
    stdout: '',
    stderr: params.stderr ?? params.reason ?? '',
    ...(params.compilationError ? { compilationError: params.compilationError } : {}),
    testResults: [],
    passedTests: 0,
    failedTests: 0,
    totalTests: 0,
    durationMs: params.durationMs ?? 0,
    ...(params.limitationNote ? { limitationNote: params.limitationNote } : {}),
    ...(params.reason ? { unsupportedReason: params.reason } : {}),
  };
}

/**
 * Normalizes a server-side LabExecutionResult onto the unified CodeExecutionResult contract.
 */
export function toCodeExecutionResultFromLabResult(params: {
  executionId: string;
  mode: ExecutionMode;
  result: LabExecutionResult;
  runtimeName?: string;
  runtimeVersion?: string;
}): CodeExecutionResult {
  const { result } = params;
  const mappedStatus: ExecutionStatus =
    result.status === 'passed'
      ? 'passed'
      : result.status === 'timeout'
        ? 'timeout'
        : result.status === 'unavailable_runtime'
          ? 'unavailable_runtime'
          : result.status === 'unsupported_challenge'
            ? 'unsupported_challenge'
            : result.status === 'security_blocked'
              ? 'security_blocked'
              : result.status === 'compile_error'
                ? 'compilation_error'
                : result.status === 'runtime_error'
                  ? 'runtime_error'
                  : 'failed';

  const genuinelyExecuted =
    result.status !== 'unavailable_runtime' &&
    result.status !== 'unsupported_challenge' &&
    result.status !== 'security_blocked';

  const infrastructureFailure = Boolean(
    result.infrastructureFailure ||
      mappedStatus === 'unavailable_runtime' ||
      mappedStatus === 'unsupported_challenge' ||
      (mappedStatus === 'security_blocked' && result.blockedSource === 'private_harness')
  );

  const testResults: ExecutionTestCaseResult[] = (result.testResults ?? []).map((t, i) => ({
    id: `srv-tc-${i + 1}`,
    name: t.name,
    passed: t.passed,
    status: t.passed ? 'passed' : mappedStatus === 'runtime_error' ? 'error' : 'failed',
    ...(t.input !== undefined ? { input: t.input } : {}),
    ...(t.expected !== undefined ? { expected: t.expected } : {}),
    ...(t.actual !== undefined ? { actual: t.actual } : {}),
    ...(t.message ? { message: t.message } : {}),
    durationMs: t.durationMs,
  }));

  const passedTests = result.passedTests ?? testResults.filter((t) => t.passed).length;
  const totalTests = result.totalTests ?? testResults.length;
  const failedTests = Math.max(0, totalTests - passedTests);
  const resolvedStatus: ExecutionStatus =
    mappedStatus === 'passed' && totalTests === 0
      ? 'executed_no_tests'
      : mappedStatus;
  const effectivePassed =
    genuinelyExecuted && resolvedStatus === 'passed' && totalTests > 0
      ? Boolean(result.passed)
      : false;

  return {
    executionId: params.executionId,
    status: resolvedStatus,
    passed: effectivePassed,
    executed: genuinelyExecuted,
    mode: params.mode,
    runtimeId:
      result.status === 'unavailable_runtime' ? 'unavailable' : 'server_sandbox',
    runtimeName:
      params.runtimeName ??
      (result.sandboxIsolation?.mode === 'container_sandbox'
        ? 'Server Container Sandbox'
        : 'Server Process Sandbox'),
    ...(params.runtimeVersion ? { runtimeVersion: params.runtimeVersion } : {}),
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    ...(resolvedStatus === 'compilation_error' && result.stderr
      ? { compilationError: result.stderr }
      : {}),
    ...(resolvedStatus === 'runtime_error' && result.stderr
      ? { runtimeError: result.stderr }
      : {}),
    testResults,
    passedTests,
    failedTests,
    totalTests,
    durationMs: result.durationMs ?? 0,
    ...(resolvedStatus === 'executed_no_tests'
      ? {
          limitationNote:
            'Execution completed cleanly with no runnable assertion fixtures. Empty tests never count as a challenge pass.',
        }
      : !genuinelyExecuted && result.sandboxIsolation?.containerUnavailableReason
        ? { limitationNote: result.sandboxIsolation.containerUnavailableReason }
        : {}),
    ...(result.blockedReason ? { unsupportedReason: result.blockedReason } : {}),
    ...(result.blockedSource ? { blockedSource: result.blockedSource } : {}),
    ...(result.missingDependency ? { missingDependency: result.missingDependency } : {}),
    ...(infrastructureFailure ? { infrastructureFailure: true } : {}),
  };
}
