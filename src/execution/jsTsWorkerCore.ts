import {
  createNonExecutedResult,
  type CodeExecutionRequest,
  type CodeExecutionResult,
  type ExecutionProgressEvent,
  type ExecutionTestCaseResult,
  type ExecutionTestFixture,
} from '../../shared/executionContract';
import { detectUnsupportedNodeApis } from '../../shared/runtimeRouting';
import { transpileForBrowser } from './tsTranspiler';

const MAX_OUTPUT_BYTES = 32 * 1024;

function appendCapped(current: string, addition: string): string {
  if (!addition) return current;
  const combined = current ? `${current}\n${addition}` : addition;
  if (combined.length <= MAX_OUTPUT_BYTES) return combined;
  return `${combined.slice(0, MAX_OUTPUT_BYTES)}\n...[output truncated]`;
}

function formatConsoleArg(val: unknown): string {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || val === null || val === undefined) {
    return String(val);
  }
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function normalizeExpectedString(val: string): string {
  return val.trim().replace(/^['"]|['"]$/g, '');
}

function formatActualValue(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val === undefined) return 'undefined';
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function isRunnableFixture(fixture: ExecutionTestFixture): { runnable: boolean; expr?: string } {
  const candidate = (fixture.expression ?? fixture.input ?? '').trim();
  if (!candidate) return { runnable: false };
  // Only evaluate expression-shaped fixtures like `fn(1, 2)` or `checkLimit({})`
  if (/^[A-Za-z_$][\w$.]*\s*\([\s\S]*\)$/.test(candidate)) {
    return { runnable: true, expr: candidate };
  }
  return { runnable: false };
}

/**
 * Pure execution core for JavaScript and TypeScript inside a browser Web Worker.
 * Isolates module evaluation from Node.js APIs (`require`, `process`, `Buffer`, `global`)
 * and cleanly separates compilation errors from runtime exceptions.
 */
export async function executeJsTsInWorkerCore(
  request: CodeExecutionRequest,
  onProgress?: (event: ExecutionProgressEvent) => void
): Promise<CodeExecutionResult> {
  const startedAt = Date.now();
  const isTs = request.language === 'typescript';
  const runtimeId = isTs ? 'browser_ts_worker' : 'browser_js_worker';
  const runtimeName = isTs
    ? 'Browser TypeScript Worker (Sucrase + V8)'
    : 'Browser JavaScript Worker (V8 Isolate)';

  if (request.language !== 'javascript' && request.language !== 'typescript') {
    return createNonExecutedResult({
      executionId: request.executionId,
      status: 'unsupported_challenge',
      mode: request.mode,
      runtimeId,
      runtimeName,
      reason: `JS/TS worker does not execute "${request.language}".`,
    });
  }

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

  onProgress?.({
    executionId: request.executionId,
    phase: isTs ? 'transpiling' : 'running',
    detail: isTs ? 'Transpiling TypeScript...' : 'Compiling JavaScript...',
  });

  const transpiled = transpileForBrowser(
    request.sourceCode,
    isTs ? 'typescript' : 'javascript'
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
      durationMs: Date.now() - startedAt,
    });
  }

  const compiledFactory = (() => {
    try {
      return new Function(
        'exports',
        'module',
        'console',
        'require',
        'process',
        'Buffer',
        'global',
        `"use strict";\n${transpiled.jsCode}`
      );
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err));
    }
  })();

  if (compiledFactory instanceof Error) {
    return createNonExecutedResult({
      executionId: request.executionId,
      status: 'compilation_error',
      mode: request.mode,
      runtimeId,
      runtimeName,
      compilationError: compiledFactory.message,
      stderr: compiledFactory.message,
      durationMs: Date.now() - startedAt,
    });
  }

  onProgress?.({
    executionId: request.executionId,
    phase: 'running',
    detail: `Executing ${isTs ? 'transpiled TypeScript' : 'JavaScript'} in isolated worker...`,
  });

  let stdout = '';
  let stderr = '';
  const capturedConsole = {
    log: (...args: unknown[]) => {
      stdout = appendCapped(stdout, args.map(formatConsoleArg).join(' '));
    },
    info: (...args: unknown[]) => {
      stdout = appendCapped(stdout, args.map(formatConsoleArg).join(' '));
    },
    debug: (...args: unknown[]) => {
      stdout = appendCapped(stdout, args.map(formatConsoleArg).join(' '));
    },
    warn: (...args: unknown[]) => {
      stderr = appendCapped(stderr, args.map(formatConsoleArg).join(' '));
    },
    error: (...args: unknown[]) => {
      stderr = appendCapped(stderr, args.map(formatConsoleArg).join(' '));
    },
  };

  const blockedRequire = (specifier: string) => {
    throw new Error(
      `Node.js require("${specifier}") is unavailable in the browser sandbox.`
    );
  };

  const exportsObj: Record<string, unknown> = {};
  const moduleObj: { exports: Record<string, unknown> | unknown } = {
    exports: exportsObj,
  };

  try {
    compiledFactory(
      exportsObj,
      moduleObj,
      capturedConsole,
      blockedRequire,
      undefined,
      undefined,
      undefined
    );
  } catch (err) {
    const message = err instanceof Error ? err.stack || err.message : String(err);
    stderr = appendCapped(stderr, message);
    return {
      executionId: request.executionId,
      status: 'runtime_error',
      passed: false,
      executed: true,
      mode: request.mode,
      runtimeId,
      runtimeName,
      stdout,
      stderr,
      runtimeError: message,
      testResults: [],
      passedTests: 0,
      failedTests: 0,
      totalTests: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  // Merge exported bindings so public fixture expressions can call exported symbols directly
  const exportedScope: Record<string, unknown> = {
    ...(typeof moduleObj.exports === 'object' && moduleObj.exports !== null
      ? (moduleObj.exports as Record<string, unknown>)
      : {}),
    ...exportsObj,
  };

  const runnableFixtures = (request.fixtures ?? [])
    .map((f) => ({ fixture: f, parsed: isRunnableFixture(f) }))
    .filter((item) => item.parsed.runnable && item.parsed.expr);

  const testResults: ExecutionTestCaseResult[] = [];
  for (const { fixture, parsed } of runnableFixtures) {
    const tStart = Date.now();
    try {
      const argNames = Object.keys(exportedScope).filter((k) =>
        /^[A-Za-z_$][\w$]*$/.test(k)
      );
      const argValues = argNames.map((k) => exportedScope[k]);
      const fn = new Function(
        ...argNames,
        `"use strict"; return (${parsed.expr});`
      );
      let actualVal = fn(...argValues);
      if (actualVal && typeof (actualVal as Promise<unknown>).then === 'function') {
        actualVal = await (actualVal as Promise<unknown>);
      }
      const actualStr = formatActualValue(actualVal);
      if (fixture.expectedOutput !== undefined) {
        const expectedNorm = normalizeExpectedString(fixture.expectedOutput);
        const actualNorm = normalizeExpectedString(actualStr);
        const passed =
          actualNorm === expectedNorm || actualStr.trim() === fixture.expectedOutput.trim();
        testResults.push({
          id: fixture.id,
          name: fixture.name,
          passed,
          status: passed ? 'passed' : 'failed',
          expected: fixture.expectedOutput,
          actual: actualStr,
          ...(passed
            ? {}
            : { message: `Expected ${fixture.expectedOutput}, received ${actualStr}` }),
          durationMs: Date.now() - tStart,
        });
      } else {
        testResults.push({
          id: fixture.id,
          name: fixture.name,
          passed: true,
          status: 'passed',
          actual: actualStr,
          durationMs: Date.now() - tStart,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      testResults.push({
        id: fixture.id,
        name: fixture.name,
        passed: false,
        status: 'error',
        ...(fixture.expectedOutput ? { expected: fixture.expectedOutput } : {}),
        message: msg,
        durationMs: Date.now() - tStart,
      });
    }
  }

  const passedTests = testResults.filter((t) => t.passed).length;
  const totalTests = testResults.length;
  const failedTests = totalTests - passedTests;
  const status =
    totalTests === 0 ? 'executed_no_tests' : failedTests === 0 ? 'passed' : 'failed';
  const passed = totalTests > 0 && failedTests === 0;

  return {
    executionId: request.executionId,
    status,
    passed,
    executed: true,
    mode: request.mode,
    runtimeId,
    runtimeName,
    stdout,
    stderr,
    testResults,
    passedTests,
    failedTests,
    totalTests,
    durationMs: Date.now() - startedAt,
    ...(totalTests === 0
      ? {
          limitationNote:
            'Execution succeeded with zero runnable public test assertions (not counted as passed); submit for authoritative server evaluation.',
        }
      : {}),
  };
}
