import {
  createNonExecutedResult,
  type CodeExecutionEngine,
  type CodeExecutionRequest,
  type CodeExecutionResult,
  type ExecutionProgressEvent,
  type ExecutionProgressPhase,
} from '../../shared/executionContract';
import { detectUnsupportedNodeApis } from '../../shared/runtimeRouting';
import type { LabLanguage } from '../../shared/types';
import { createSandboxedIframeWorker } from './sandboxedIframeBridge';
import { transpileForBrowser } from './tsTranspiler';

export interface WorkerMessagePayload {
  type: 'progress' | 'result';
  executionId: string;
  phase?: ExecutionProgressPhase;
  detail?: string;
  result?: CodeExecutionResult;
}

export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: WorkerMessagePayload }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
}

export interface BrowserRuntimeManagerOptions {
  createJsTsWorker?: () => WorkerLike;
  createPythonWorker?: () => WorkerLike;
  defaultJsTimeoutMs?: number;
  defaultPythonTimeoutMs?: number;
}

function defaultCreateJsTsWorker(): WorkerLike {
  if (typeof document !== 'undefined' && document.body) {
    return createSandboxedIframeWorker('js');
  }
  return new Worker(new URL('./jsTsWorker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

function defaultCreatePythonWorker(): WorkerLike {
  if (typeof document !== 'undefined' && document.body) {
    return createSandboxedIframeWorker('python');
  }
  return new Worker(new URL('./pythonWorker.ts', import.meta.url), {
    type: 'module',
  }) as unknown as WorkerLike;
}

interface PendingExecution {
  executionId: string;
  scopeKey: string;
  workerKind: 'js' | 'python';
  request: CodeExecutionRequest;
  onProgress?: (event: ExecutionProgressEvent) => void;
  timer: ReturnType<typeof setTimeout>;
  finish: (result: CodeExecutionResult, stale?: boolean) => void;
}

export interface BrowserManagedExecutionResult extends CodeExecutionResult {
  stale?: boolean;
}

/**
 * Manages cached browser Web Workers for JS/TS and Pyodide Python execution,
 * enforcing hard timeouts, user cancellation, worker crash recovery, and
 * stale-response isolation across concurrent or rapidly switched challenges.
 */
export class BrowserCodeExecutionManager implements CodeExecutionEngine {
  readonly runtimeId = 'browser_pyodide' as const;
  readonly supportedLanguages: readonly LabLanguage[] = [
    'python',
    'javascript',
    'typescript',
  ];

  private jsWorker: WorkerLike | null = null;
  private pyWorker: WorkerLike | null = null;
  private activeByExecutionId = new Map<string, PendingExecution>();
  private latestByScope = new Map<string, string>();
  private readonly createJsTsWorker: () => WorkerLike;
  private readonly createPythonWorker: () => WorkerLike;
  private readonly defaultJsTimeoutMs: number;
  private readonly defaultPythonTimeoutMs: number;

  constructor(options?: BrowserRuntimeManagerOptions) {
    this.createJsTsWorker = options?.createJsTsWorker ?? defaultCreateJsTsWorker;
    this.createPythonWorker = options?.createPythonWorker ?? defaultCreatePythonWorker;
    this.defaultJsTimeoutMs = options?.defaultJsTimeoutMs ?? 5000;
    this.defaultPythonTimeoutMs = options?.defaultPythonTimeoutMs ?? 15000;
  }

  private getWorker(kind: 'js' | 'python'): WorkerLike {
    if (kind === 'python') {
      if (!this.pyWorker) {
        this.pyWorker = this.createPythonWorker();
        this.bindWorkerHandlers('python', this.pyWorker);
      }
      return this.pyWorker;
    }
    if (!this.jsWorker) {
      this.jsWorker = this.createJsTsWorker();
      this.bindWorkerHandlers('js', this.jsWorker);
    }
    return this.jsWorker;
  }

  private resetWorker(kind: 'js' | 'python'): void {
    const w = kind === 'python' ? this.pyWorker : this.jsWorker;
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      try {
        w.terminate();
      } catch {
        // ignore termination failures
      }
    }
    if (kind === 'python') this.pyWorker = null;
    else this.jsWorker = null;
  }

  private bindWorkerHandlers(kind: 'js' | 'python', worker: WorkerLike): void {
    worker.onmessage = (event) => {
      const msg = event.data;
      if (!msg || !msg.executionId) return;
      const pending = this.activeByExecutionId.get(msg.executionId);
      if (!pending) return;

      const isStale = this.latestByScope.get(pending.scopeKey) !== msg.executionId;
      if (msg.type === 'progress') {
        if (!isStale && pending.onProgress && msg.phase) {
          pending.onProgress({
            executionId: msg.executionId,
            phase: msg.phase,
            detail: msg.detail ?? '',
          });
        }
        return;
      }

      if (msg.type === 'result' && msg.result) {
        this.activeByExecutionId.delete(msg.executionId);
        clearTimeout(pending.timer);
        pending.finish(msg.result, isStale);
      }
    };

    worker.onerror = (errEvent) => {
      const errText = errEvent?.message || 'Worker execution crashed unexpectedly.';
      const matchingIds = Array.from(this.activeByExecutionId.entries())
        .filter(([, p]) => p.workerKind === kind)
        .map(([id]) => id);

      this.resetWorker(kind);

      for (const execId of matchingIds) {
        const pending = this.activeByExecutionId.get(execId);
        if (!pending) continue;
        this.activeByExecutionId.delete(execId);
        clearTimeout(pending.timer);
        const isStale = this.latestByScope.get(pending.scopeKey) !== execId;
        pending.finish(
          createNonExecutedResult({
            executionId: execId,
            status: 'unavailable_runtime',
            mode: pending.request.mode,
            runtimeId: 'unavailable',
            runtimeName:
              kind === 'python' ? 'Pyodide (WebAssembly Python)' : 'Browser JS/TS Worker',
            reason: errText,
          }),
          isStale
        );
      }
    };
  }

  isScopeCurrent(scopeKey: string, executionId: string): boolean {
    return this.latestByScope.get(scopeKey) === executionId;
  }

  getActiveSandboxCount(): number {
    return (this.jsWorker ? 1 : 0) + (this.pyWorker ? 1 : 0);
  }

  async execute(
    request: CodeExecutionRequest,
    options?: {
      onProgress?: (event: ExecutionProgressEvent) => void;
    }
  ): Promise<BrowserManagedExecutionResult> {
    if (
      request.language !== 'python' &&
      request.language !== 'javascript' &&
      request.language !== 'typescript'
    ) {
      return createNonExecutedResult({
        executionId: request.executionId,
        status: 'unavailable_runtime',
        mode: request.mode,
        runtimeId: 'unavailable',
        runtimeName: `${request.language} runtime`,
        reason: `${request.language} is not supported in browser Web Workers.`,
      });
    }

    const kind: 'js' | 'python' = request.language === 'python' ? 'python' : 'js';
    const scopeKey = request.scopeKey ?? '__default__';
    this.latestByScope.set(scopeKey, request.executionId);

    // If the same worker kind already has an active run for this exact scope, cancel the old one first
    for (const [oldId, oldPending] of Array.from(this.activeByExecutionId.entries())) {
      if (oldPending.scopeKey === scopeKey && oldId !== request.executionId) {
        this.cancel(oldId);
      }
    }

    // For JS/TS, enforce Node API guard and transpile TypeScript/ESM BEFORE sending
    // compiled JS into the opaque-origin iframe (`connect-src 'none'`).
    let outboundRequest: CodeExecutionRequest & { compiledJsCode?: string } = request;
    if (kind === 'js') {
      const runtimeId =
        request.language === 'typescript' ? 'browser_ts_worker' : 'browser_js_worker';
      const runtimeName =
        request.language === 'typescript'
          ? 'Browser TypeScript Worker (Sandboxed)'
          : 'Browser JavaScript Worker (Sandboxed)';
      const nodeApis = detectUnsupportedNodeApis(request.sourceCode);
      if (nodeApis.length > 0) {
        return createNonExecutedResult({
          executionId: request.executionId,
          status: 'unsupported_challenge',
          mode: request.mode,
          runtimeId,
          runtimeName,
          reason: `Node.js-specific APIs (${nodeApis.join(', ')}) are unavailable in the browser runtime.`,
        });
      }
      const transpiled = transpileForBrowser(
        request.sourceCode,
        request.language === 'typescript' ? 'typescript' : 'javascript'
      );
      if (transpiled.ok === false) {
        return createNonExecutedResult({
          executionId: request.executionId,
          status: 'compilation_error',
          mode: request.mode,
          runtimeId,
          runtimeName,
          compilationError: transpiled.error,
          stderr: transpiled.error,
        });
      }
      outboundRequest = { ...request, compiledJsCode: transpiled.jsCode };
    }

    let worker: WorkerLike;
    try {
      worker = this.getWorker(kind);
    } catch (err) {
      return createNonExecutedResult({
        executionId: request.executionId,
        status: 'unavailable_runtime',
        mode: request.mode,
        runtimeId: 'unavailable',
        runtimeName: kind === 'python' ? 'Pyodide (WebAssembly Python)' : 'Browser JS/TS Worker',
        reason:
          err instanceof Error
            ? `Browser Web Worker failed to start: ${err.message}`
            : 'Browser Web Worker API is unavailable.',
      });
    }

    const timeoutMs =
      request.timeoutMs ??
      (kind === 'python' ? this.defaultPythonTimeoutMs : this.defaultJsTimeoutMs);

    return new Promise<BrowserManagedExecutionResult>((resolve) => {
      const finish = (res: CodeExecutionResult, stale = false) => {
        resolve({ ...res, ...(stale ? { stale: true } : {}) });
      };

      const timer = setTimeout(() => {
        const pending = this.activeByExecutionId.get(request.executionId);
        if (!pending) return;
        this.activeByExecutionId.delete(request.executionId);
        this.resetWorker(kind);
        const isStale = this.latestByScope.get(scopeKey) !== request.executionId;
        finish(
          {
            executionId: request.executionId,
            status: 'timeout',
            passed: false,
            executed: true,
            mode: request.mode,
            runtimeId:
              kind === 'python'
                ? 'browser_pyodide'
                : request.language === 'typescript'
                  ? 'browser_ts_worker'
                  : 'browser_js_worker',
            runtimeName:
              kind === 'python'
                ? 'Pyodide (WebAssembly Python)'
                : request.language === 'typescript'
                  ? 'Browser TypeScript Worker'
                  : 'Browser JavaScript Worker',
            stdout: '',
            stderr: `Execution timed out after ${timeoutMs}ms and the worker was terminated.`,
            runtimeError: `Timed out after ${timeoutMs}ms.`,
            testResults: [],
            passedTests: 0,
            failedTests: 0,
            totalTests: 0,
            durationMs: timeoutMs,
          },
          isStale
        );
      }, timeoutMs);

      this.activeByExecutionId.set(request.executionId, {
        executionId: request.executionId,
        scopeKey,
        workerKind: kind,
        request,
        onProgress: options?.onProgress,
        timer,
        finish,
      });

      worker.postMessage({ type: 'execute', request: outboundRequest });
    });
  }

  cancel(executionId: string): void {
    const pending = this.activeByExecutionId.get(executionId);
    if (!pending) return;
    this.activeByExecutionId.delete(executionId);
    clearTimeout(pending.timer);
    this.resetWorker(pending.workerKind);
    const isStale = this.latestByScope.get(pending.scopeKey) !== executionId;
    pending.finish(
      createNonExecutedResult({
        executionId,
        status: 'cancelled',
        mode: pending.request.mode,
        runtimeId:
          pending.workerKind === 'python'
            ? 'browser_pyodide'
            : pending.request.language === 'typescript'
              ? 'browser_ts_worker'
              : 'browser_js_worker',
        runtimeName:
          pending.workerKind === 'python'
            ? 'Pyodide (WebAssembly Python)'
            : 'Browser JS/TS Worker',
        reason: 'Execution was cancelled by the learner.',
      }),
      isStale
    );
  }

  dispose(): void {
    for (const id of Array.from(this.activeByExecutionId.keys())) {
      this.cancel(id);
    }
    this.resetWorker('js');
    this.resetWorker('python');
  }
}

let sharedBrowserManager: BrowserCodeExecutionManager | null = null;

export function getSharedBrowserExecutionManager(): BrowserCodeExecutionManager {
  if (!sharedBrowserManager) {
    sharedBrowserManager = new BrowserCodeExecutionManager();
  }
  return sharedBrowserManager;
}
