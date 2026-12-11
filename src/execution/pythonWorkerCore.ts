import {
  createNonExecutedResult,
  type CodeExecutionRequest,
  type CodeExecutionResult,
  type ExecutionProgressEvent,
  type ExecutionTestCaseResult,
} from '../../shared/executionContract';
import { routeChallengeExecution } from '../../shared/runtimeRouting';

export interface PyodideLike {
  version?: string;
  loadPackage(names: string | string[]): Promise<void>;
  globals: {
    set(name: string, value: unknown): void;
    delete?(name: string): void;
  };
  runPythonAsync(code: string): Promise<unknown>;
}

export type PyodideLoader = () => Promise<PyodideLike>;

interface PythonRunnerRawOutcome {
  phase: 'ok' | 'compilation_error' | 'runtime_error';
  pythonVersion?: string;
  stdout: string;
  stderr: string;
  compilationError?: string;
  runtimeError?: string;
  testResults: ExecutionTestCaseResult[];
}

const PYTHON_EXECUTION_HARNESS = `
import contextlib
import io
import json
import sys
import time
import traceback

def _sf_run_submission():
    source = _sf_source
    fixtures = json.loads(_sf_fixtures_json)
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    ns = {"__name__": "__main__"}
    py_ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"

    try:
        compiled = compile(source, "solution.py", "exec")
    except SyntaxError as exc:
        err_msg = f"{type(exc).__name__}: {exc.msg} (line {exc.lineno})"
        return json.dumps({
            "phase": "compilation_error",
            "pythonVersion": py_ver,
            "stdout": "",
            "stderr": err_msg,
            "compilationError": err_msg,
            "testResults": [],
        })

    try:
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            exec(compiled, ns)
    except Exception:
        tb = traceback.format_exc()
        return json.dumps({
            "phase": "runtime_error",
            "pythonVersion": py_ver,
            "stdout": stdout_buf.getvalue()[:32768],
            "stderr": (stderr_buf.getvalue() + "\\n" + tb).strip()[:32768],
            "runtimeError": tb.strip(),
            "testResults": [],
        })

    results = []
    for fx in fixtures:
        expr = (fx.get("expression") or fx.get("input") or "").strip()
        if not expr:
            continue
        t0 = time.monotonic()
        try:
            with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
                val = eval(expr, ns)
            actual = val if isinstance(val, str) else repr(val)
            try:
                if not isinstance(val, str):
                    actual_json = json.dumps(val)
                else:
                    actual_json = val
            except Exception:
                actual_json = actual
            expected = fx.get("expectedOutput")
            dur = int((time.monotonic() - t0) * 1000)
            if expected is not None:
                exp_clean = str(expected).strip().strip("'\\"")
                act_clean = str(actual_json).strip().strip("'\\"")
                passed = act_clean == exp_clean or str(actual).strip() == str(expected).strip()
                results.append({
                    "id": fx.get("id", "tc"),
                    "name": fx.get("name", expr),
                    "passed": passed,
                    "status": "passed" if passed else "failed",
                    "expected": str(expected),
                    "actual": str(actual_json),
                    **({} if passed else {"message": f"Expected {expected}, got {actual_json}"}),
                    "durationMs": dur,
                })
            else:
                results.append({
                    "id": fx.get("id", "tc"),
                    "name": fx.get("name", expr),
                    "passed": True,
                    "status": "passed",
                    "actual": str(actual_json),
                    "durationMs": dur,
                })
        except Exception as exc:
            dur = int((time.monotonic() - t0) * 1000)
            results.append({
                "id": fx.get("id", "tc"),
                "name": fx.get("name", expr),
                "passed": False,
                "status": "error",
                **({"expected": str(fx.get("expectedOutput"))} if fx.get("expectedOutput") is not None else {}),
                "message": f"{type(exc).__name__}: {exc}",
                "durationMs": dur,
            })

    return json.dumps({
        "phase": "ok",
        "pythonVersion": py_ver,
        "stdout": stdout_buf.getvalue()[:32768],
        "stderr": stderr_buf.getvalue()[:32768],
        "testResults": results,
    })

_sf_run_submission()
`;

function filterRunnablePythonFixtures(request: CodeExecutionRequest) {
  return (request.fixtures ?? []).filter((f) => {
    const candidate = (f.expression ?? f.input ?? '').trim();
    return Boolean(candidate && /^[A-Za-z_][A-Za-z0-9_.]*\s*\([\s\S]*\)$/.test(candidate));
  });
}

/**
 * Creates a lazy-loading, cached Pyodide worker runtime engine suitable both
 * inside browser Web Workers and deterministic Node tests with mock Pyodide loaders.
 */
export function createPythonWorkerRuntime(loader: PyodideLoader) {
  let cachedPyodidePromise: Promise<PyodideLike> | null = null;
  const installedPackages = new Set<string>();

  const ensurePyodide = async (): Promise<PyodideLike> => {
    if (!cachedPyodidePromise) {
      cachedPyodidePromise = loader().catch((err) => {
        cachedPyodidePromise = null;
        throw err;
      });
    }
    return cachedPyodidePromise;
  };

  const execute = async (
    request: CodeExecutionRequest,
    onProgress?: (event: ExecutionProgressEvent) => void
  ): Promise<CodeExecutionResult> => {
    const startedAt = Date.now();
    const runtimeId = 'browser_pyodide';
    const runtimeName = 'Pyodide (WebAssembly Python)';

    const route = routeChallengeExecution({
      language: request.language,
      sourceCode: request.sourceCode,
      declaredPackages: request.packages,
      targetSignature: request.targetSignature,
      browserWorkerAvailable: true,
    });

    if (!route.supported || route.target !== 'browser_pyodide') {
      return createNonExecutedResult({
        executionId: request.executionId,
        status: route.statusIfUnsupported ?? 'unsupported_challenge',
        mode: request.mode,
        runtimeId: 'unavailable',
        runtimeName,
        reason:
          route.reason ??
          'This Python challenge requires packages or server features unsupported in Pyodide.',
        durationMs: Date.now() - startedAt,
      });
    }

    onProgress?.({
      executionId: request.executionId,
      phase: 'loading_runtime',
      detail: cachedPyodidePromise
        ? 'Using cached Pyodide WebAssembly runtime...'
        : 'Loading Pyodide WebAssembly Python runtime...',
    });

    let pyodide: PyodideLike;
    try {
      pyodide = await ensurePyodide();
    } catch (err) {
      const reason =
        err instanceof Error
          ? `Pyodide initialization failed: ${err.message}`
          : 'Pyodide runtime failed to initialize.';
      return createNonExecutedResult({
        executionId: request.executionId,
        status: 'unavailable_runtime',
        mode: request.mode,
        runtimeId: 'unavailable',
        runtimeName,
        reason,
        durationMs: Date.now() - startedAt,
      });
    }

    const neededPackages = Array.from(
      new Set([
        ...route.requiredPyodidePackages,
        ...(request.packages ?? []).map((p) => p.toLowerCase()),
      ])
    ).filter((p) => !installedPackages.has(p));

    if (neededPackages.length > 0) {
      onProgress?.({
        executionId: request.executionId,
        phase: 'installing_packages',
        detail: `Loading Pyodide packages: ${neededPackages.join(', ')}...`,
      });
      try {
        await pyodide.loadPackage(neededPackages);
        for (const p of neededPackages) installedPackages.add(p);
      } catch (err) {
        const reason =
          err instanceof Error
            ? `Failed to install compatible browser packages (${neededPackages.join(', ')}): ${err.message}`
            : `Failed to install Pyodide packages: ${neededPackages.join(', ')}.`;
        return createNonExecutedResult({
          executionId: request.executionId,
          status: 'unavailable_runtime',
          mode: request.mode,
          runtimeId: 'unavailable',
          runtimeName,
          runtimeVersion: pyodide.version,
          reason,
          durationMs: Date.now() - startedAt,
        });
      }
    }

    onProgress?.({
      executionId: request.executionId,
      phase: 'running',
      detail: 'Executing Python code in Pyodide worker...',
    });

    const runnableFixtures = filterRunnablePythonFixtures(request);
    try {
      pyodide.globals.set('_sf_source', request.sourceCode);
      pyodide.globals.set('_sf_fixtures_json', JSON.stringify(runnableFixtures));
      const rawJson = await pyodide.runPythonAsync(PYTHON_EXECUTION_HARNESS);
      const parsed = JSON.parse(String(rawJson)) as PythonRunnerRawOutcome;
      const version = pyodide.version ?? parsed.pythonVersion;

      if (parsed.phase === 'compilation_error') {
        return createNonExecutedResult({
          executionId: request.executionId,
          status: 'compilation_error',
          mode: request.mode,
          runtimeId,
          runtimeName,
          runtimeVersion: version,
          compilationError: parsed.compilationError ?? parsed.stderr,
          stderr: parsed.stderr,
          durationMs: Date.now() - startedAt,
        });
      }

      if (parsed.phase === 'runtime_error') {
        return {
          executionId: request.executionId,
          status: 'runtime_error',
          passed: false,
          executed: true,
          mode: request.mode,
          runtimeId,
          runtimeName,
          ...(version ? { runtimeVersion: version } : {}),
          stdout: parsed.stdout ?? '',
          stderr: parsed.stderr ?? '',
          runtimeError: parsed.runtimeError ?? parsed.stderr,
          testResults: [],
          passedTests: 0,
          failedTests: 0,
          totalTests: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      const testResults = parsed.testResults ?? [];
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
        ...(version ? { runtimeVersion: version } : {}),
        stdout: parsed.stdout ?? '',
        stderr: parsed.stderr ?? '',
        testResults,
        passedTests,
        failedTests,
        totalTests,
        durationMs: Date.now() - startedAt,
        ...(totalTests === 0
          ? {
              limitationNote:
                'Execution succeeded with zero runnable public test assertions (not counted as passed); submit for authoritative evaluation.',
            }
          : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        executionId: request.executionId,
        status: 'runtime_error',
        passed: false,
        executed: true,
        mode: request.mode,
        runtimeId,
        runtimeName,
        ...(pyodide.version ? { runtimeVersion: pyodide.version } : {}),
        stdout: '',
        stderr: msg,
        runtimeError: msg,
        testResults: [],
        passedTests: 0,
        failedTests: 0,
        totalTests: 0,
        durationMs: Date.now() - startedAt,
      };
    } finally {
      pyodide.globals.delete?.('_sf_source');
      pyodide.globals.delete?.('_sf_fixtures_json');
    }
  };

  return { execute };
}
