import type { ExecutionMode, ExecutionRuntimeId } from './executionContract';
import type { LabLanguage } from './types';

export const PYODIDE_ALLOWED_PACKAGES = [
  'pydantic',
  'numpy',
  'pandas',
  'scipy',
  'pytest',
  'micropip',
  'packaging',
  'typing-extensions',
  'annotated-types',
] as const;

export const PYODIDE_UNSUPPORTED_PACKAGES = [
  'fastapi',
  'uvicorn',
  'starlette',
  'flask',
  'django',
  'httpx',
  'aiohttp',
  'torch',
  'tensorflow',
  'transformers',
  'psycopg2',
  'sqlalchemy',
  'docker',
  'subprocess',
  'socket',
  'multiprocessing',
  'ctypes',
  'celery',
  'redis',
  'js',
  'pyodide-js',
  'pyodide_js',
] as const;

const PYTHON_STDLIB_MODULES = new Set([
  'abc',
  'argparse',
  'array',
  'ast',
  'asyncio',
  'base64',
  'bisect',
  'builtins',
  'collections',
  'contextlib',
  'copy',
  'csv',
  'dataclasses',
  'datetime',
  'decimal',
  'enum',
  'functools',
  'hashlib',
  'heapq',
  'inspect',
  'io',
  'itertools',
  'json',
  'logging',
  'math',
  'operator',
  'os',
  'pathlib',
  'pprint',
  'random',
  're',
  'secrets',
  'statistics',
  'string',
  'sys',
  'textwrap',
  'time',
  'traceback',
  'typing',
  'unittest',
  'urllib',
  'uuid',
  'warnings',
  'weakref',
]);

const PYODIDE_ALLOWED_SET = new Set<string>(PYODIDE_ALLOWED_PACKAGES);
const PYODIDE_UNSUPPORTED_SET = new Set<string>(PYODIDE_UNSUPPORTED_PACKAGES);

/**
 * Extracts top-level Python module names from import statements while ignoring
 * Python comments and string literals.
 */
export function extractImportedPythonPackages(code: string): string[] {
  const found = new Set<string>();
  const lines = (code ?? '').replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const fromMatch = line.match(/^from\s+([A-Za-z_][A-Za-z0-9_]*)(?:\.[A-Za-z0-9_.]*)?\s+import\b/);
    if (fromMatch) {
      const pkg = fromMatch[1].toLowerCase().replace(/_/g, '-');
      if (!PYTHON_STDLIB_MODULES.has(fromMatch[1].toLowerCase()) && pkg !== 'solution') {
        found.add(pkg);
      }
      continue;
    }

    const importMatch = line.match(/^import\s+([A-Za-z_][A-Za-z0-9_.,\s]*)$/);
    if (importMatch) {
      const specs = importMatch[1].split(',');
      for (const spec of specs) {
        const root = spec
          .trim()
          .split(/\s+as\s+/i)[0]
          .split('.')[0]
          .trim()
          .toLowerCase();
        const normalized = root.replace(/_/g, '-');
        if (root && !PYTHON_STDLIB_MODULES.has(root) && normalized !== 'solution') {
          found.add(normalized);
        }
      }
    }
  }
  return Array.from(found);
}

const NODE_ONLY_MODULE_NAMES = [
  'fs',
  'fs/promises',
  'path',
  'http',
  'https',
  'net',
  'tls',
  'child_process',
  'os',
  'cluster',
  'dgram',
  'dns',
  'readline',
  'worker_threads',
  'vm',
  'stream',
  'crypto',
  'express',
  'fastify',
  'pg',
] as const;

export function detectUnsupportedNodeApis(code: string): string[] {
  const hits = new Set<string>();
  const src = (code ?? '').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

  for (const mod of NODE_ONLY_MODULE_NAMES) {
    const escaped = mod.replace('/', '\\/');
    const importRe = new RegExp(
      `(?:import\\s+(?:[^;\\n]*?\\s+from\\s+)?['"](?:node:)?${escaped}['"]|require\\s*\\(\\s*['"](?:node:)?${escaped}['"]\\s*\\))`,
      'i'
    );
    if (importRe.test(src)) {
      hits.add(mod);
    }
  }

  if (/\brequire\s*\(\s*['"]node:[^'"]+['"]\s*\)/.test(src)) {
    hits.add('node:*');
  }
  if (/\bprocess\.(?:env|exit|argv|cwd|stdout|stderr)\b/.test(src)) {
    hits.add('process.*');
  }
  if (/\bBuffer\.from\b/.test(src)) {
    hits.add('Buffer');
  }

  return Array.from(hits);
}

export function isFastApiChallenge(
  code: string,
  declaredPackages?: string[],
  targetSignature?: string
): boolean {
  const pkgs = new Set([
    ...extractImportedPythonPackages(code),
    ...(declaredPackages ?? []).map((p) => p.toLowerCase()),
  ]);
  if (pkgs.has('fastapi') || pkgs.has('uvicorn') || pkgs.has('starlette')) {
    return true;
  }
  const combined = `${code ?? ''}\n${targetSignature ?? ''}`;
  return /@(?:app|router)\.(?:get|post|put|delete|patch)\s*\(/i.test(combined);
}

export interface RuntimeRouteDecision {
  target: ExecutionRuntimeId;
  supported: boolean;
  mode: ExecutionMode;
  statusIfUnsupported?: 'unsupported_challenge' | 'unavailable_runtime';
  reason?: string;
  requiredPyodidePackages: string[];
  detectedUnsupportedItems: string[];
  runtimeLabel: string;
}

/**
 * Determines the honest execution target for a coding challenge given its language,
 * imported/declared dependencies, and live browser/server runtime availability.
 * Never claims C#, Go, FastAPI, or Node-only challenges execute in the browser.
 */
export function routeChallengeExecution(params: {
  language: LabLanguage;
  sourceCode: string;
  declaredPackages?: string[];
  targetSignature?: string;
  browserWorkerAvailable?: boolean;
  serverRuntimes?: Partial<Record<LabLanguage, boolean>>;
}): RuntimeRouteDecision {
  const browserOk = params.browserWorkerAvailable !== false;
  const serverOk = Boolean(params.serverRuntimes?.[params.language]);

  if (params.language === 'python') {
    const imported = extractImportedPythonPackages(params.sourceCode);
    const declared = (params.declaredPackages ?? []).map((p) => p.toLowerCase().trim()).filter(Boolean);
    const allPkgs = Array.from(new Set([...imported, ...declared]));

    const unsupportedPkgs = allPkgs.filter(
      (pkg) => PYODIDE_UNSUPPORTED_SET.has(pkg) || !PYODIDE_ALLOWED_SET.has(pkg)
    );
    const allowedPkgs = allPkgs.filter((pkg) => PYODIDE_ALLOWED_SET.has(pkg));
    const fastapiDetected = isFastApiChallenge(
      params.sourceCode,
      declared,
      params.targetSignature
    );

    if (fastapiDetected || unsupportedPkgs.length > 0) {
      const items = fastapiDetected
        ? Array.from(new Set(['fastapi/ASGI', ...unsupportedPkgs]))
        : unsupportedPkgs;

      if (serverOk) {
        return {
          target: 'server_sandbox',
          supported: true,
          mode: 'server_authoritative',
          requiredPyodidePackages: [],
          detectedUnsupportedItems: items,
          runtimeLabel: 'Server Python Sandbox',
        };
      }

      return {
        target: 'unavailable',
        supported: false,
        mode: 'browser_formative',
        statusIfUnsupported: 'unsupported_challenge',
        reason: fastapiDetected
          ? 'FastAPI / ASGI web-server challenges require a real Python ASGI runtime and are unsupported in browser Pyodide WebAssembly.'
          : `Unsupported Python dependencies for browser Pyodide: ${items.join(', ')}.`,
        requiredPyodidePackages: [],
        detectedUnsupportedItems: items,
        runtimeLabel: 'Unsupported in Browser (Requires Server Python)',
      };
    }

    if (browserOk) {
      return {
        target: 'browser_pyodide',
        supported: true,
        mode: 'browser_formative',
        requiredPyodidePackages: allowedPkgs,
        detectedUnsupportedItems: [],
        runtimeLabel:
          allowedPkgs.length > 0
            ? `Pyodide WASM (${allowedPkgs.join(', ')})`
            : 'Pyodide WASM (Browser Python)',
      };
    }

    if (serverOk) {
      return {
        target: 'server_sandbox',
        supported: true,
        mode: 'server_authoritative',
        requiredPyodidePackages: [],
        detectedUnsupportedItems: [],
        runtimeLabel: 'Server Python Sandbox',
      };
    }

    return {
      target: 'unavailable',
      supported: false,
      mode: 'browser_formative',
      statusIfUnsupported: 'unavailable_runtime',
      reason: 'Neither browser Pyodide Web Worker nor server Python runtime is available.',
      requiredPyodidePackages: [],
      detectedUnsupportedItems: [],
      runtimeLabel: 'Python Runtime Unavailable',
    };
  }

  if (params.language === 'javascript' || params.language === 'typescript') {
    const nodeApis = detectUnsupportedNodeApis(params.sourceCode);
    if (nodeApis.length > 0) {
      if (serverOk) {
        return {
          target: 'server_sandbox',
          supported: true,
          mode: 'server_authoritative',
          requiredPyodidePackages: [],
          detectedUnsupportedItems: nodeApis,
          runtimeLabel: `Server ${params.language === 'typescript' ? 'TypeScript' : 'Node.js'} Sandbox`,
        };
      }
      return {
        target: 'unavailable',
        supported: false,
        mode: 'browser_formative',
        statusIfUnsupported: 'unsupported_challenge',
        reason: `Uses Node-only APIs unavailable in the browser sandbox: ${nodeApis.join(', ')}.`,
        requiredPyodidePackages: [],
        detectedUnsupportedItems: nodeApis,
        runtimeLabel: 'Unsupported in Browser (Requires Node.js)',
      };
    }

    if (browserOk) {
      return {
        target:
          params.language === 'typescript' ? 'browser_ts_worker' : 'browser_js_worker',
        supported: true,
        mode: 'browser_formative',
        requiredPyodidePackages: [],
        detectedUnsupportedItems: [],
        runtimeLabel:
          params.language === 'typescript'
            ? 'Browser TypeScript Worker'
            : 'Browser JavaScript Worker',
      };
    }

    if (serverOk) {
      return {
        target: 'server_sandbox',
        supported: true,
        mode: 'server_authoritative',
        requiredPyodidePackages: [],
        detectedUnsupportedItems: [],
        runtimeLabel: `Server ${params.language === 'typescript' ? 'TypeScript' : 'Node.js'} Sandbox`,
      };
    }

    return {
      target: 'unavailable',
      supported: false,
      mode: 'browser_formative',
      statusIfUnsupported: 'unavailable_runtime',
      reason: 'Browser Web Worker execution and server runtime are both unavailable.',
      requiredPyodidePackages: [],
      detectedUnsupportedItems: [],
      runtimeLabel: 'Runtime Unavailable',
    };
  }

  // Go and C# are never browser-executable in Pass 2
  if (serverOk) {
    return {
      target: 'server_sandbox',
      supported: true,
      mode: 'server_authoritative',
      requiredPyodidePackages: [],
      detectedUnsupportedItems: [],
      runtimeLabel: `Server ${params.language === 'go' ? 'Go' : 'C# / .NET'} Sandbox`,
    };
  }

  return {
    target: 'unavailable',
    supported: false,
    mode: 'browser_formative',
    statusIfUnsupported: 'unavailable_runtime',
    reason: `${params.language === 'go' ? 'Go' : 'C#'} execution is not supported in the browser and the native server toolchain is unavailable.`,
    requiredPyodidePackages: [],
    detectedUnsupportedItems: [],
    runtimeLabel: `${params.language === 'go' ? 'Go' : 'C#'} Toolchain Unavailable`,
  };
}
