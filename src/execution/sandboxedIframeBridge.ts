import type { CodeExecutionRequest } from '../../shared/executionContract';
import type { WorkerLike, WorkerMessagePayload } from './browserRuntimeManager';

export const DEFAULT_PYODIDE_CDN_URL =
  'https://cdn.jsdelivr.net/pyodide/v0.27.5/full/';

export const JS_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:",
  'worker-src blob:',
  "connect-src 'none'",
  "img-src 'none'",
  "style-src 'none'",
  "frame-src 'none'",
].join('; ');

export const PYTHON_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net",
  'worker-src blob:',
  'connect-src https://cdn.jsdelivr.net',
  "img-src 'none'",
  "style-src 'none'",
  "frame-src 'none'",
].join('; ');

function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/<\/script/gi, '<\\/script');
}

const JS_SANDBOX_WORKER_SOURCE = `
"use strict";
const _post = self.postMessage.bind(self);
try {
  Object.defineProperty(self, 'postMessage', {
    value: undefined,
    configurable: false,
    writable: false,
  });
} catch (_) {}

const MAX_OUTPUT_BYTES = 32 * 1024;
function appendCapped(cur, add) {
  if (!add) return cur;
  const next = cur ? cur + "\\n" + add : add;
  return next.length <= MAX_OUTPUT_BYTES
    ? next
    : next.slice(0, MAX_OUTPUT_BYTES) + "\\n...[output truncated]";
}

function formatVal(v) {
  if (typeof v === 'string') return v;
  if (v === undefined) return 'undefined';
  try {
    return JSON.stringify(v);
  } catch (_) {
    return String(v);
  }
}

function normExpected(v) {
  return String(v).trim().replace(/^['"]|['"]$/g, '');
}

self.onmessage = async (event) => {
  const payload = event.data;
  if (!payload || payload.type !== 'execute' || !payload.request) return;
  const req = payload.request;
  const t0 = Date.now();
  const isTs = req.language === 'typescript';
  const runtimeId = isTs ? 'browser_ts_worker' : 'browser_js_worker';
  const runtimeName = isTs
    ? 'Browser TypeScript Worker (Sandboxed)'
    : 'Browser JavaScript Worker (Sandboxed)';

  _post({
    type: 'progress',
    executionId: req.executionId,
    phase: 'running',
    detail: 'Executing in opaque-origin sandboxed worker...',
  });

  let factory;
  try {
    factory = new Function(
      'exports',
      'module',
      'console',
      'require',
      'process',
      'Buffer',
      'global',
      'postMessage',
      '"use strict";\\n' + (req.compiledJsCode || req.sourceCode)
    );
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    _post({
      type: 'result',
      executionId: req.executionId,
      result: {
        executionId: req.executionId,
        status: 'compilation_error',
        passed: false,
        executed: false,
        mode: req.mode,
        runtimeId,
        runtimeName,
        stdout: '',
        stderr: msg,
        compilationError: msg,
        testResults: [],
        passedTests: 0,
        failedTests: 0,
        totalTests: 0,
        durationMs: Date.now() - t0,
      },
    });
    return;
  }

  let stdout = '';
  let stderr = '';
  const capConsole = {
    log: (...a) => { stdout = appendCapped(stdout, a.map(formatVal).join(' ')); },
    info: (...a) => { stdout = appendCapped(stdout, a.map(formatVal).join(' ')); },
    debug: (...a) => { stdout = appendCapped(stdout, a.map(formatVal).join(' ')); },
    warn: (...a) => { stderr = appendCapped(stderr, a.map(formatVal).join(' ')); },
    error: (...a) => { stderr = appendCapped(stderr, a.map(formatVal).join(' ')); },
  };
  const blockedRequire = (spec) => {
    throw new Error('Node.js require("' + spec + '") is unavailable in the browser sandbox.');
  };
  const blockedPost = () => {
    throw new Error('Worker message bridge is restricted inside learner code.');
  };
  const exportsObj = {};
  const moduleObj = { exports: exportsObj };

  try {
    factory(
      exportsObj,
      moduleObj,
      capConsole,
      blockedRequire,
      undefined,
      undefined,
      undefined,
      blockedPost
    );
  } catch (err) {
    const msg = err && (err.stack || err.message) ? (err.stack || err.message) : String(err);
    stderr = appendCapped(stderr, msg);
    _post({
      type: 'result',
      executionId: req.executionId,
      result: {
        executionId: req.executionId,
        status: 'runtime_error',
        passed: false,
        executed: true,
        mode: req.mode,
        runtimeId,
        runtimeName,
        stdout,
        stderr,
        runtimeError: msg,
        testResults: [],
        passedTests: 0,
        failedTests: 0,
        totalTests: 0,
        durationMs: Date.now() - t0,
      },
    });
    return;
  }

  const scope = Object.assign(
    {},
    typeof moduleObj.exports === 'object' && moduleObj.exports !== null
      ? moduleObj.exports
      : {},
    exportsObj
  );
  const fixtures = Array.isArray(req.fixtures) ? req.fixtures : [];
  const testResults = [];

  for (const fx of fixtures) {
    const expr = (fx.expression || fx.input || '').trim();
    if (!/^[A-Za-z_$][\\w$.]*\\s*\\([\\s\\S]*\\)$/.test(expr)) continue;
    const ts0 = Date.now();
    try {
      const names = Object.keys(scope).filter((k) => /^[A-Za-z_$][\\w$]*$/.test(k));
      const vals = names.map((k) => scope[k]);
      const fn = new Function(...names, '"use strict"; return (' + expr + ');');
      let actual = fn(...vals);
      if (actual && typeof actual.then === 'function') actual = await actual;
      const actualStr = formatVal(actual);
      if (fx.expectedOutput !== undefined) {
        const ok =
          normExpected(actualStr) === normExpected(fx.expectedOutput) ||
          actualStr.trim() === String(fx.expectedOutput).trim();
        testResults.push({
          id: fx.id || 'tc',
          name: fx.name || expr,
          passed: ok,
          status: ok ? 'passed' : 'failed',
          expected: String(fx.expectedOutput),
          actual: actualStr,
          ...(ok ? {} : { message: 'Expected ' + fx.expectedOutput + ', received ' + actualStr }),
          durationMs: Date.now() - ts0,
        });
      } else {
        testResults.push({
          id: fx.id || 'tc',
          name: fx.name || expr,
          passed: true,
          status: 'passed',
          actual: actualStr,
          durationMs: Date.now() - ts0,
        });
      }
    } catch (err) {
      testResults.push({
        id: fx.id || 'tc',
        name: fx.name || expr,
        passed: false,
        status: 'error',
        ...(fx.expectedOutput ? { expected: String(fx.expectedOutput) } : {}),
        message: err && err.message ? err.message : String(err),
        durationMs: Date.now() - ts0,
      });
    }
  }

  const passedTests = testResults.filter((t) => t.passed).length;
  const totalTests = testResults.length;
  const failedTests = totalTests - passedTests;
  const status =
    totalTests === 0 ? 'executed_no_tests' : failedTests === 0 ? 'passed' : 'failed';

  _post({
    type: 'result',
    executionId: req.executionId,
    result: {
      executionId: req.executionId,
      status,
      passed: totalTests > 0 && failedTests === 0,
      executed: true,
      mode: req.mode,
      runtimeId,
      runtimeName,
      stdout,
      stderr,
      testResults,
      passedTests,
      failedTests,
      totalTests,
      durationMs: Date.now() - t0,
      ...(totalTests === 0
        ? {
            limitationNote:
              'Execution succeeded with zero runnable public test assertions (not counted as passed); submit for authoritative server evaluation.',
          }
        : {}),
    },
  });
};
`;

const PYTHON_HARNESS_SOURCE = `
import contextlib, io, json, sys, time, traceback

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
                actual_json = val if isinstance(val, str) else json.dumps(val)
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

function buildPythonWorkerSource(pyodideIndexUrl: string): string {
  const indexJson = JSON.stringify(pyodideIndexUrl);
  const harnessJson = JSON.stringify(PYTHON_HARNESS_SOURCE);
  return `
const INDEX_URL = ${indexJson};
const MOD_URL = INDEX_URL + "pyodide.mjs";
const HARNESS_CODE = ${harnessJson};
const _post = self.postMessage.bind(self);
let cachedPromise = null;
const installed = new Set();

async function ensurePy() {
  if (!cachedPromise) {
    cachedPromise = import(MOD_URL)
      .then((m) => m.loadPyodide({ indexURL: INDEX_URL }))
      .catch(() => {
        importScripts(INDEX_URL + 'pyodide.js');
        return self.loadPyodide({ indexURL: INDEX_URL });
      })
      .catch((e) => { cachedPromise = null; throw e; });
  }
  return cachedPromise;
}

self.onmessage = async (event) => {
  const payload = event.data;
  if (!payload || payload.type !== 'execute' || !payload.request) return;
  const req = payload.request;
  const t0 = Date.now();
  const runtimeId = 'browser_pyodide';
  const runtimeName = 'Pyodide (WebAssembly Python)';

  _post({
    type: 'progress',
    executionId: req.executionId,
    phase: 'loading_runtime',
    detail: cachedPromise
      ? 'Using cached Pyodide WASM runtime...'
      : 'Loading Pyodide WebAssembly Python runtime...',
  });

  let py;
  try {
    py = await ensurePy();
  } catch (err) {
    const reason =
      err && err.message
        ? 'Pyodide initialization failed: ' + err.message
        : 'Pyodide runtime failed to initialize.';
    _post({
      type: 'result',
      executionId: req.executionId,
      result: {
        executionId: req.executionId,
        status: 'unavailable_runtime',
        passed: false,
        executed: false,
        mode: req.mode,
        runtimeId: 'unavailable',
        runtimeName,
        stdout: '',
        stderr: reason,
        testResults: [],
        passedTests: 0,
        failedTests: 0,
        totalTests: 0,
        durationMs: Date.now() - t0,
        unsupportedReason: reason,
      },
    });
    return;
  }

  const needed = Array.isArray(req.packages)
    ? req.packages.filter((p) => !installed.has(String(p).toLowerCase()))
    : [];
  if (needed.length > 0) {
    _post({
      type: 'progress',
      executionId: req.executionId,
      phase: 'installing_packages',
      detail: 'Loading Pyodide packages: ' + needed.join(', ') + '...',
    });
    try {
      await py.loadPackage(needed);
      for (const p of needed) installed.add(String(p).toLowerCase());
    } catch (err) {
      const reason =
        err && err.message
          ? 'Failed to install Pyodide packages (' + needed.join(', ') + '): ' + err.message
          : 'Failed to install Pyodide packages.';
      _post({
        type: 'result',
        executionId: req.executionId,
        result: {
          executionId: req.executionId,
          status: 'unavailable_runtime',
          passed: false,
          executed: false,
          mode: req.mode,
          runtimeId: 'unavailable',
          runtimeName,
          ...(py.version ? { runtimeVersion: py.version } : {}),
          stdout: '',
          stderr: reason,
          testResults: [],
          passedTests: 0,
          failedTests: 0,
          totalTests: 0,
          durationMs: Date.now() - t0,
          unsupportedReason: reason,
        },
      });
      return;
    }
  }

  _post({
    type: 'progress',
    executionId: req.executionId,
    phase: 'running',
    detail: 'Executing Python code in sandboxed Pyodide worker...',
  });

  const runnable = (Array.isArray(req.fixtures) ? req.fixtures : []).filter((f) =>
    /^[A-Za-z_][A-Za-z0-9_.]*\\s*\\([\\s\\S]*\\)$/.test((f.expression || f.input || '').trim())
  );

  try {
    py.globals.set('_sf_source', req.sourceCode);
    py.globals.set('_sf_fixtures_json', JSON.stringify(runnable));
    const raw = await py.runPythonAsync(HARNESS_CODE);
    const parsed = JSON.parse(String(raw));
    const ver = parsed.pythonVersion
      ? py.version
        ? py.version + ' (Python ' + parsed.pythonVersion + ')'
        : parsed.pythonVersion
      : py.version;

    if (parsed.phase === 'compilation_error') {
      _post({
        type: 'result',
        executionId: req.executionId,
        result: {
          executionId: req.executionId,
          status: 'compilation_error',
          passed: false,
          executed: false,
          mode: req.mode,
          runtimeId,
          runtimeName,
          ...(ver ? { runtimeVersion: ver } : {}),
          stdout: '',
          stderr: parsed.stderr || '',
          compilationError: parsed.compilationError || parsed.stderr || '',
          testResults: [],
          passedTests: 0,
          failedTests: 0,
          totalTests: 0,
          durationMs: Date.now() - t0,
        },
      });
      return;
    }

    if (parsed.phase === 'runtime_error') {
      _post({
        type: 'result',
        executionId: req.executionId,
        result: {
          executionId: req.executionId,
          status: 'runtime_error',
          passed: false,
          executed: true,
          mode: req.mode,
          runtimeId,
          runtimeName,
          ...(ver ? { runtimeVersion: ver } : {}),
          stdout: parsed.stdout || '',
          stderr: parsed.stderr || '',
          runtimeError: parsed.runtimeError || parsed.stderr || '',
          testResults: [],
          passedTests: 0,
          failedTests: 0,
          totalTests: 0,
          durationMs: Date.now() - t0,
        },
      });
      return;
    }

    const testResults = parsed.testResults || [];
    const passedTests = testResults.filter((t) => t.passed).length;
    const totalTests = testResults.length;
    const failedTests = totalTests - passedTests;
    const status =
      totalTests === 0 ? 'executed_no_tests' : failedTests === 0 ? 'passed' : 'failed';

    _post({
      type: 'result',
      executionId: req.executionId,
      result: {
        executionId: req.executionId,
        status,
        passed: totalTests > 0 && failedTests === 0,
        executed: true,
        mode: req.mode,
        runtimeId,
        runtimeName,
        ...(ver ? { runtimeVersion: ver } : {}),
        stdout: parsed.stdout || '',
        stderr: parsed.stderr || '',
        testResults,
        passedTests,
        failedTests,
        totalTests,
        durationMs: Date.now() - t0,
        ...(totalTests === 0
          ? {
              limitationNote:
                'Execution succeeded with zero runnable public test assertions (not counted as passed); submit for authoritative server evaluation.',
            }
          : {}),
      },
    });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    _post({
      type: 'result',
      executionId: req.executionId,
      result: {
        executionId: req.executionId,
        status: 'runtime_error',
        passed: false,
        executed: true,
        mode: req.mode,
        runtimeId,
        runtimeName,
        ...(py.version ? { runtimeVersion: py.version } : {}),
        stdout: '',
        stderr: msg,
        runtimeError: msg,
        testResults: [],
        passedTests: 0,
        failedTests: 0,
        totalTests: 0,
        durationMs: Date.now() - t0,
      },
    });
  } finally {
    if (py && py.globals && py.globals.delete) {
      try {
        py.globals.delete('_sf_source');
        py.globals.delete('_sf_fixtures_json');
      } catch (_) {}
    }
  }
};
`;
}

/**
 * Builds an isolated opaque-origin srcdoc host for JavaScript/TypeScript execution.
 * Each execution spawns a fresh ephemeral Blob Worker inside the sandboxed iframe with
 * `connect-src 'none'`, shadowed postMessage/require/process/global, and zero storage access.
 */
export function buildJsSandboxSrcdoc(bridgeToken: string): string {
  const tokenJson = safeJsonForScript(bridgeToken);
  const workerSourceJson = safeJsonForScript(JS_SANDBOX_WORKER_SOURCE);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(JS_SANDBOX_CSP)}">
</head>
<body>
<script>
(() => {
  const BRIDGE_TOKEN = ${tokenJson};
  const WORKER_SCRIPT = ${workerSourceJson};
  let activeWorker = null;
  let activeUrl = null;

  window.onerror = (msg) => {
    window.parent.postMessage({ bridgeToken: BRIDGE_TOKEN, type: 'error', detail: String(msg) }, '*');
  };

  function cleanupActive() {
    if (activeWorker) {
      try { activeWorker.terminate(); } catch (_) {}
      activeWorker = null;
    }
    if (activeUrl) {
      try { URL.revokeObjectURL(activeUrl); } catch (_) {}
      activeUrl = null;
    }
  }

  window.addEventListener('pagehide', cleanupActive);

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.bridgeToken !== BRIDGE_TOKEN || msg.type !== 'execute' || !msg.request) return;
    cleanupActive();
    const blob = new Blob([WORKER_SCRIPT], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    const w = new Worker(url);
    activeWorker = w;
    activeUrl = url;
    w.onmessage = (we) => {
      const data = we.data;
      window.parent.postMessage({ bridgeToken: BRIDGE_TOKEN, ...data }, '*');
      if (data && data.type === 'result') {
        cleanupActive();
      }
    };
    w.onerror = (err) => {
      window.parent.postMessage({
        bridgeToken: BRIDGE_TOKEN,
        type: 'result',
        executionId: msg.request.executionId,
        result: {
          executionId: msg.request.executionId,
          status: 'unavailable_runtime',
          passed: false,
          executed: false,
          mode: msg.request.mode,
          runtimeId: 'unavailable',
          runtimeName: 'Browser JS/TS Worker',
          stdout: '',
          stderr: err.message || 'Sandboxed JS/TS worker failed.',
          testResults: [],
          passedTests: 0,
          failedTests: 0,
          totalTests: 0,
          durationMs: 0,
          unsupportedReason: err.message || 'Sandboxed JS/TS worker failed.',
        }
      }, '*');
      cleanupActive();
    };
    w.postMessage({ type: 'execute', request: msg.request });
  });

  window.parent.postMessage({ bridgeToken: BRIDGE_TOKEN, type: 'ready' }, '*');
})();
</script>
</body>
</html>`;
}

/**
 * Builds an isolated opaque-origin srcdoc host for lazy Pyodide WebAssembly execution.
 * Enforces CSP allowing only Pyodide CDN (`https://cdn.jsdelivr.net`) and caches the
 * initialized Pyodide worker across Python runs while preventing parent/origin storage access.
 */
export function buildPythonSandboxSrcdoc(
  bridgeToken: string,
  pyodideIndexUrl: string = DEFAULT_PYODIDE_CDN_URL
): string {
  const tokenJson = safeJsonForScript(bridgeToken);
  const workerSourceJson = safeJsonForScript(buildPythonWorkerSource(pyodideIndexUrl));

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(PYTHON_SANDBOX_CSP)}">
</head>
<body>
<script>
(() => {
  const BRIDGE_TOKEN = ${tokenJson};
  const WORKER_SCRIPT = ${workerSourceJson};
  let activeExecId = '';

  window.onerror = (msg) => {
    window.parent.postMessage({ bridgeToken: BRIDGE_TOKEN, type: 'error', detail: String(msg) }, '*');
  };

  const blob = new Blob([WORKER_SCRIPT], { type: 'text/javascript' });
  const workerUrl = URL.createObjectURL(blob);
  const pyWorker = new Worker(workerUrl);

  window.addEventListener('pagehide', () => {
    try { pyWorker.terminate(); } catch (_) {}
    try { URL.revokeObjectURL(workerUrl); } catch (_) {}
  });

  document.addEventListener('securitypolicyviolation', (ev) => {
    window.parent.postMessage({
      bridgeToken: BRIDGE_TOKEN,
      type: 'error',
      detail: 'CSP violation: ' + ev.violatedDirective + ' blocked ' + ev.blockedURI,
    }, '*');
  });

  pyWorker.onmessage = (we) => {
    window.parent.postMessage({ bridgeToken: BRIDGE_TOKEN, ...we.data }, '*');
  };
  pyWorker.onerror = (err) => {
    window.parent.postMessage({
      bridgeToken: BRIDGE_TOKEN,
      type: 'result',
      executionId: activeExecId,
      result: {
        executionId: activeExecId,
        status: 'unavailable_runtime',
        passed: false,
        executed: false,
        mode: 'browser_formative',
        runtimeId: 'unavailable',
        runtimeName: 'Pyodide (WebAssembly Python)',
        stdout: '',
        stderr: err.message || 'Sandboxed Pyodide worker failed.',
        testResults: [],
        passedTests: 0,
        failedTests: 0,
        totalTests: 0,
        durationMs: 0,
        unsupportedReason: err.message || 'Sandboxed Pyodide worker failed.',
      }
    }, '*');
  };

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || msg.bridgeToken !== BRIDGE_TOKEN || msg.type !== 'execute' || !msg.request) return;
    activeExecId = msg.request.executionId || '';
    pyWorker.postMessage({ type: 'execute', request: msg.request });
  });

  window.parent.postMessage({ bridgeToken: BRIDGE_TOKEN, type: 'ready' }, '*');
})();
</script>
</body>
</html>`;
}

/**
 * Spawns an opaque-origin `<iframe sandbox="allow-scripts">` (NO `allow-same-origin`)
 * hosting an isolated Blob Web Worker for learner execution.
 */
export function createSandboxedIframeWorker(
  kind: 'js' | 'python',
  options?: { pyodideIndexUrl?: string }
): WorkerLike {
  if (typeof document === 'undefined' || !document.body) {
    throw new Error('DOM document is unavailable for sandboxed iframe worker.');
  }

  const bridgeToken = `sf-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.setAttribute('data-sf-sandbox', kind);
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.display = 'none';
  iframe.srcdoc =
    kind === 'python'
      ? buildPythonSandboxSrcdoc(bridgeToken, options?.pyodideIndexUrl)
      : buildJsSandboxSrcdoc(bridgeToken);

  let ready = false;
  let disposed = false;
  const pendingMessages: Array<{ type: 'execute'; request: CodeExecutionRequest }> = [];

  const flushPending = () => {
    if (!ready || disposed || !iframe.contentWindow) return;
    while (pendingMessages.length > 0) {
      const next = pendingMessages.shift();
      if (next) {
        iframe.contentWindow.postMessage({ bridgeToken, ...next }, '*');
      }
    }
  };

  iframe.addEventListener('load', () => {
    ready = true;
    flushPending();
  });

  const wrapper: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(message: unknown) {
      if (disposed) return;
      const typed = message as { type: 'execute'; request: CodeExecutionRequest };
      pendingMessages.push(typed);
      flushPending();
    },
    terminate() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('message', onWindowMessage);
      try {
        iframe.srcdoc = '';
      } catch {
        // ignore cleanup error
      }
      iframe.remove();
    },
  };

  const onWindowMessage = (event: MessageEvent) => {
    if (disposed) return;
    if (event.source !== iframe.contentWindow) return;
    const data = event.data as
      | (Omit<WorkerMessagePayload, 'type'> & {
          bridgeToken?: string;
          type?: string;
          detail?: string;
        })
      | null
      | undefined;
    if (!data || data.bridgeToken !== bridgeToken) return;
    if (data.type === 'ready') {
      ready = true;
      flushPending();
      return;
    }
    if (data.type === 'error') {
      wrapper.onerror?.({ message: data.detail || 'Sandboxed iframe script error.' });
      return;
    }
    if (data.type !== 'progress' && data.type !== 'result') return;
    wrapper.onmessage?.({
      data: {
        type: data.type,
        executionId: data.executionId,
        phase: data.phase,
        detail: data.detail,
        result: data.result,
      },
    });
  };

  window.addEventListener('message', onWindowMessage);
  document.body.appendChild(iframe);

  return wrapper;
}
