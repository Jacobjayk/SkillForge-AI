import { spawnSync } from 'node:child_process';
import type { LabExecutionResult, LabLanguage } from '../../shared/types';
import {
  PYODIDE_ALLOWED_PACKAGES,
  PYODIDE_UNSUPPORTED_PACKAGES,
  detectUnsupportedNodeApis,
  extractImportedPythonPackages,
  routeChallengeExecution,
} from '../../shared/runtimeRouting';
import { resolveChallengeEntryFileName } from '../../shared/challengeUtils';
import { executePracticeCodeInSandbox } from '../labs/sandboxRunner';

export type ServerPythonPackageProbeFn = (
  packages: string[]
) => { available: boolean; installed: Record<string, boolean> };

export type SandboxCodeExecFn = typeof executePracticeCodeInSandbox;

export interface DependencyAuditResult {
  valid: boolean;
  language: LabLanguage;
  importedPackages: string[];
  selectedRuntime: 'browser_pyodide' | 'browser_js_worker' | 'browser_ts_worker' | 'server_sandbox' | 'unavailable';
  serverRuntimeAvailable: boolean;
  missingOnServer: string[];
  missingInPyodide: string[];
  unnecessaryPackages: string[];
  errors: string[];
}

export interface ReferenceSolutionVerificationResult {
  verified: boolean;
  status:
    | 'verified'
    | 'dependency_mismatch'
    | 'missing_reference_or_tests'
    | 'harness_coupling_violation'
    | 'reference_failed'
    | 'zero_tests'
    | 'vacuous_tests'
    | 'unavailable_runtime';
  dependencyAudit: DependencyAuditResult;
  referenceExecution?: {
    status: LabExecutionResult['status'];
    passed: boolean;
    passedTests: number;
    totalTests: number;
    durationMs: number;
    stderr: string;
  };
  starterExecution?: {
    status: LabExecutionResult['status'];
    passed: boolean;
    passedTests: number;
    totalTests: number;
  };
  errors: string[];
}

const PYODIDE_ALLOWED_SET = new Set<string>(PYODIDE_ALLOWED_PACKAGES);
const PYODIDE_UNSUPPORTED_SET = new Set<string>(PYODIDE_UNSUPPORTED_PACKAGES);

let cachedPythonBin: { cmd: string; prefixArgs: string[] } | null | undefined;
const serverPackageInstallCache = new Map<string, boolean>();

function detectServerPythonBinary(): { cmd: string; prefixArgs: string[] } | null {
  if (cachedPythonBin !== undefined) return cachedPythonBin;
  for (const candidate of [
    { cmd: 'python3', prefixArgs: [] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'py', prefixArgs: ['-3'] },
  ]) {
    try {
      const res = spawnSync(candidate.cmd, [...candidate.prefixArgs, '--version'], {
        encoding: 'utf-8',
        timeout: 4000,
        windowsHide: true,
      });
      if (res.status === 0 && /python\s+3\./i.test(`${res.stdout}\n${res.stderr}`)) {
        cachedPythonBin = candidate;
        return cachedPythonBin;
      }
    } catch {
      // Try next binary
    }
  }
  cachedPythonBin = null;
  return null;
}

/**
 * Probes the actual installed Python packages on the server interpreter via
 * `importlib.util.find_spec` (cached per package name). Never conflates
 * browser Pyodide allowlists with server Python installed packages.
 */
export function probeServerPythonPackages(
  packages: string[]
): { available: boolean; installed: Record<string, boolean> } {
  const py = detectServerPythonBinary();
  if (!py) {
    return { available: false, installed: {} };
  }

  const normalized = Array.from(
    new Set(
      packages
        .map((p) => p.trim().toLowerCase().replace(/-/g, '_'))
        .filter((p) => /^[a-z_][a-z0-9_]*$/.test(p))
    )
  );
  const toProbe = normalized.filter((p) => !serverPackageInstallCache.has(p));

  if (toProbe.length > 0) {
    const script = [
      'import importlib.util, json, sys',
      'pkgs = json.loads(sys.argv[1])',
      'print(json.dumps({p: bool(importlib.util.find_spec(p)) for p in pkgs}))',
    ].join('; ');
    try {
      const res = spawnSync(
        py.cmd,
        [...py.prefixArgs, '-I', '-c', script, JSON.stringify(toProbe)],
        {
          encoding: 'utf-8',
          timeout: 5000,
          windowsHide: true,
        }
      );
      if (res.status === 0 && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout.trim()) as Record<string, boolean>;
        for (const pkg of toProbe) {
          serverPackageInstallCache.set(pkg, Boolean(parsed[pkg]));
        }
      }
    } catch {
      for (const pkg of toProbe) {
        serverPackageInstallCache.set(pkg, false);
      }
    }
  }

  const installed: Record<string, boolean> = {};
  for (const raw of packages) {
    const modName = raw.trim().toLowerCase().replace(/-/g, '_');
    installed[raw] = Boolean(serverPackageInstallCache.get(modName));
  }
  return { available: true, installed };
}

/**
 * Finds third-party Python imports that are imported in code but never referenced
 * anywhere outside import lines.
 */
function findUnusedPythonImports(code: string, thirdPartyPkgs: string[]): string[] {
  const unused: string[] = [];
  const lines = (code ?? '').replace(/\r?\n/g, '\n').split('\n');
  const nonImportBody = lines
    .filter((l) => !/^\s*(?:import|from)\s+/.test(l))
    .map((l) => l.replace(/#.*$/, ''))
    .join('\n');

  for (const pkg of thirdPartyPkgs) {
    const modName = pkg.replace(/-/g, '_');
    // Check `import pkg` or `import pkg as alias`
    const importLineRe = new RegExp(
      `^\\s*import\\s+[^\\n#]*\\b${modName}\\b(?:\\s+as\\s+([A-Za-z_][A-Za-z0-9_]*))?`,
      'm'
    );
    const m = code.match(importLineRe);
    if (m) {
      const symbol = m[1] || modName;
      if (!new RegExp(`\\b${symbol}\\b`).test(nonImportBody)) {
        unused.push(pkg);
      }
      continue;
    }
    // Check `from pkg import a, b`
    const fromRe = new RegExp(
      `^\\s*from\\s+${modName}(?:\\.[A-Za-z0-9_.]+)?\\s+import\\s+([^\\n#]+)`,
      'gm'
    );
    let sawFrom = false;
    let anyUsed = false;
    let fm: RegExpExecArray | null;
    while ((fm = fromRe.exec(code)) !== null) {
      sawFrom = true;
      const names = fm[1]
        .replace(/[()]/g, '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => {
          const asParts = s.split(/\s+as\s+/i);
          return (asParts[1] ?? asParts[0]).trim();
        });
      if (names.some((n) => n === '*' || new RegExp(`\\b${n}\\b`).test(nonImportBody))) {
        anyUsed = true;
      }
    }
    if (sawFrom && !anyUsed) {
      unused.push(pkg);
    }
  }
  return unused;
}

const JS_TS_ALLOWED_BUILTINS = new Set([
  'assert',
  'assert/strict',
  'util',
  'url',
  'events',
  'timers',
  'timers/promises',
  'querystring',
  'string_decoder',
  'buffer',
]);

/**
 * Extracts non-relative third-party package imports from JavaScript/TypeScript code
 * (excluding Node built-in test/utility modules like `assert`).
 */
function extractJsTsThirdPartyImports(code: string): string[] {
  const src = (code ?? '').replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const found = new Set<string>();
  const re =
    /(?:import\s+(?:[^;\n]*?\s+from\s+)?|require\s*\(\s*)['"]([^'"./][^'"]*)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const spec = m[1].trim();
    if (spec && !spec.startsWith('node:') && !JS_TS_ALLOWED_BUILTINS.has(spec)) {
      const root = spec.startsWith('@')
        ? spec.split('/').slice(0, 2).join('/')
        : spec.split('/')[0];
      if (!JS_TS_ALLOWED_BUILTINS.has(root)) {
        found.add(root);
      }
    }
  }
  return Array.from(found);
}

/**
 * Checks imports in starterCode, referenceSolution, and sandboxTestCode against
 * actual browser & server runtime capabilities, rejecting unavailable or
 * unnecessary third-party package dependencies.
 */
export function auditCodeChallengeDependencies(params: {
  language: LabLanguage;
  starterCode: string;
  referenceSolution?: string;
  sandboxTestCode?: string;
  targetSignature?: string;
  declaredPackages?: string[];
  lessonContextText?: string;
  serverPackageProbe?: ServerPythonPackageProbeFn;
}): DependencyAuditResult {
  const errors: string[] = [];
  const combinedSource = [params.starterCode, params.referenceSolution ?? ''].join('\n');
  const fullContext = (params.lessonContextText ?? '').toLowerCase();

  if (params.language === 'python') {
    const entryName = resolveChallengeEntryFileName({
      language: 'python',
      targetSignature: params.targetSignature,
      prompt: params.lessonContextText,
    }).replace(/\.py$/i, '').toLowerCase();

    const stripEntry = (pkgs: string[]) =>
      pkgs.filter((p) => p !== entryName && p !== 'solution' && p !== 'main');

    const starterPkgs = stripEntry(extractImportedPythonPackages(params.starterCode));
    const refPkgs = stripEntry(extractImportedPythonPackages(params.referenceSolution ?? ''));
    const harnessPkgs = stripEntry(extractImportedPythonPackages(params.sandboxTestCode ?? ''));
    const declared = stripEntry(
      (params.declaredPackages ?? []).map((p) => p.toLowerCase().trim()).filter(Boolean)
    );
    const allPkgs = Array.from(new Set([...starterPkgs, ...refPkgs, ...harnessPkgs, ...declared]));
    // `pytest` is shimmed natively inside sandboxRunner.ts
    const nonShimmedPkgs = allPkgs.filter((p) => p !== 'pytest');

    const probeFn = params.serverPackageProbe ?? probeServerPythonPackages;
    const probe = probeFn(nonShimmedPkgs);

    const missingOnServer = probe.available
      ? nonShimmedPkgs.filter((p) => !probe.installed[p])
      : [];
    const missingInPyodide = nonShimmedPkgs.filter(
      (p) => PYODIDE_UNSUPPORTED_SET.has(p) || !PYODIDE_ALLOWED_SET.has(p)
    );

    const route = routeChallengeExecution({
      language: 'python',
      sourceCode: combinedSource,
      declaredPackages: nonShimmedPkgs,
      targetSignature: params.targetSignature,
      browserWorkerAvailable: true,
      serverRuntimes: { python: probe.available && missingOnServer.length === 0 },
    });

    // 1. Unavailable on server Python (authoritative grading cannot execute it!)
    if (probe.available && missingOnServer.length > 0) {
      const pyodideNote = missingOnServer
        .map((p) =>
          PYODIDE_ALLOWED_SET.has(p)
            ? `"${p}" (allowed in Pyodide but NOT installed in server Python grading runtime)`
            : `"${p}" (unavailable in both browser Pyodide and server Python)`
        )
        .join(', ');
      errors.push(
        `Unavailable Python package dependencies: ${pyodideNote}. Use Python standard library modules or packages installed in the runtime (e.g., pydantic, fastapi, httpx, numpy, scipy).`
      );
    }

    // 2. Unused third-party imports in starterCode or referenceSolution
    const unusedInRef = params.referenceSolution
      ? findUnusedPythonImports(params.referenceSolution, refPkgs)
      : [];
    const unnecessaryPackages: string[] = [...unusedInRef];
    if (unusedInRef.length > 0) {
      errors.push(
        `Reference solution imports unused third-party package(s): ${unusedInRef.join(', ')}. Remove unnecessary dependencies.`
      );
    }

    // 3. Unnecessary non-Pyodide third-party imports not requested by the lesson/objective
    if (fullContext.trim().length > 0) {
      for (const pkg of Array.from(new Set([...starterPkgs, ...refPkgs]))) {
        if (pkg === 'pytest') continue;
        const pkgAlias = pkg.replace(/-/g, '_');
        const explicitlyMentioned =
          fullContext.includes(pkg) ||
          fullContext.includes(pkgAlias) ||
          (pkg === 'fastapi' && /@(?:app|router)\.(?:get|post|put|delete|patch)\s*\(/i.test(`${params.starterCode}\n${params.targetSignature ?? ''}`)) ||
          (pkg === 'starlette' && fullContext.includes('fastapi')) ||
          (pkg === 'uvicorn' && fullContext.includes('fastapi')) ||
          (pkg === 'httpx' && fullContext.includes('fastapi')) ||
          (pkg === 'typing-extensions' && fullContext.includes('pydantic'));

        if (!explicitlyMentioned && missingInPyodide.includes(pkg)) {
          unnecessaryPackages.push(pkg);
          errors.push(
            `Unnecessary runtime dependency "${pkg}" is imported in starterCode/referenceSolution even though the lesson does not require "${pkg}" and it is unsupported in browser Pyodide. Use Python standard library instead.`
          );
        }
      }
    }

    return {
      valid: errors.length === 0,
      language: 'python',
      importedPackages: allPkgs,
      selectedRuntime: route.target,
      serverRuntimeAvailable: probe.available,
      missingOnServer,
      missingInPyodide,
      unnecessaryPackages: Array.from(new Set(unnecessaryPackages)),
      errors,
    };
  }

  if (params.language === 'javascript' || params.language === 'typescript') {
    const nodeApis = detectUnsupportedNodeApis(combinedSource);
    const externalPkgs = extractJsTsThirdPartyImports(
      [combinedSource, params.sandboxTestCode ?? ''].join('\n')
    ).filter((p) => !nodeApis.includes(p));

    if (externalPkgs.length > 0) {
      errors.push(
        `Unavailable third-party ${params.language} packages in sandbox: ${externalPkgs.join(', ')}. Use standard ${params.language} APIs only.`
      );
    }

    const route = routeChallengeExecution({
      language: params.language,
      sourceCode: combinedSource,
      browserWorkerAvailable: true,
      serverRuntimes: { [params.language]: true },
    });

    return {
      valid: errors.length === 0,
      language: params.language,
      importedPackages: [...nodeApis, ...externalPkgs],
      selectedRuntime: route.target,
      serverRuntimeAvailable: true,
      missingOnServer: externalPkgs,
      missingInPyodide: [],
      unnecessaryPackages: [],
      errors,
    };
  }

  return {
    valid: true,
    language: params.language,
    importedPackages: [],
    selectedRuntime: 'server_sandbox',
    serverRuntimeAvailable: false,
    missingOnServer: [],
    missingInPyodide: [],
    unnecessaryPackages: [],
    errors: [],
  };
}

/**
 * Checks whether the private test harness depends on undocumented private
 * implementation details from referenceSolution (e.g. importing `_helper`
 * symbols absent from starterCode/prompt, or reading raw source via inspect.getsource).
 */
export function auditTestHarnessCoupling(params: {
  language: LabLanguage;
  starterCode: string;
  sandboxTestCode: string;
  targetSignature?: string;
  prompt?: string;
}): string[] {
  const errors: string[] = [];
  const harness = (params.sandboxTestCode ?? '').trim();
  if (!harness) return errors;

  if (params.language === 'python') {
    if (/\binspect\.getsource\s*\(/.test(harness)) {
      errors.push(
        'sandboxTestCode inspects raw source text via inspect.getsource(), coupling tests to reference implementation formatting instead of behavior.'
      );
    }

    const entryModule = resolveChallengeEntryFileName({
      language: 'python',
      targetSignature: params.targetSignature,
      prompt: params.prompt,
    }).replace(/\.py$/i, '');

    const importRe = new RegExp(
      `^\\s*from\\s+(?:solution|main|${entryModule})\\s+import\\s+([^\\n#]+)`,
      'gm'
    );
    const starterAndPrompt = `${params.starterCode}\n${params.targetSignature ?? ''}\n${params.prompt ?? ''}`;
    let m: RegExpExecArray | null;
    while ((m = importRe.exec(harness)) !== null) {
      const importedSyms = m[1]
        .replace(/[()]/g, '')
        .split(',')
        .map((s) => s.trim().split(/\s+as\s+/i)[0].trim())
        .filter((s) => s && s !== '*');

      for (const sym of importedSyms) {
        if (sym.startsWith('_') && !new RegExp(`\\b${sym}\\b`).test(starterAndPrompt)) {
          errors.push(
            `sandboxTestCode imports private symbol "${sym}" that is not exposed in starterCode, targetSignature, or prompt (over-coupled to referenceSolution).`
          );
        }
      }
    }
  }

  return errors;
}

/**
 * Performs generation-time verification of an executable `code_editor` or `debugging`
 * challenge before publication:
 * 1. Audits starterCode, referenceSolution, and sandboxTestCode imports against
 *    actual browser & server runtime capabilities.
 * 2. Audits private test harness for implementation-detail coupling.
 * 3. Executes referenceSolution in the sandbox and requires >= 1 test AND 100% pass.
 * 4. Executes unmodified starterCode in the sandbox and requires it to FAIL
 *    (proving tests are non-vacuous and starterCode does not already pass).
 */
export async function verifyExecutableCodeChallenge(params: {
  language: LabLanguage;
  starterCode: string;
  referenceSolution?: string;
  sandboxTestCode?: string;
  targetSignature?: string;
  entryFileName?: string;
  declaredPackages?: string[];
  lessonContextText?: string;
  prompt?: string;
  serverPackageProbe?: ServerPythonPackageProbeFn;
  sandboxRunner?: SandboxCodeExecFn;
  allowDevSubprocessInTest?: boolean;
}): Promise<ReferenceSolutionVerificationResult> {
  const dependencyAudit = auditCodeChallengeDependencies({
    language: params.language,
    starterCode: params.starterCode,
    referenceSolution: params.referenceSolution,
    sandboxTestCode: params.sandboxTestCode,
    targetSignature: params.targetSignature,
    declaredPackages: params.declaredPackages,
    lessonContextText: params.lessonContextText ?? params.prompt,
    serverPackageProbe: params.serverPackageProbe,
  });

  if (!dependencyAudit.valid) {
    return {
      verified: false,
      status: 'dependency_mismatch',
      dependencyAudit,
      errors: dependencyAudit.errors,
    };
  }

  const refCode = (params.referenceSolution ?? '').trim();
  const harnessCode = (params.sandboxTestCode ?? '').trim();

  if (!['python', 'javascript', 'typescript'].includes(params.language)) {
    return {
      verified: true,
      status: 'verified',
      dependencyAudit,
      errors: [],
    };
  }

  if (!refCode) {
    return {
      verified: false,
      status: 'missing_reference_or_tests',
      dependencyAudit,
      errors: [
        `Executable ${params.language} challenge must include a complete server-private referenceSolution for generation-time verification.`,
      ],
    };
  }

  if (!harnessCode) {
    return {
      verified: false,
      status: 'missing_reference_or_tests',
      dependencyAudit,
      errors: [
        `Executable ${params.language} challenge must include a runnable private sandboxTestCode harness with assertions.`,
      ],
    };
  }

  const couplingErrors = auditTestHarnessCoupling({
    language: params.language,
    starterCode: params.starterCode,
    sandboxTestCode: harnessCode,
    targetSignature: params.targetSignature,
    prompt: params.prompt,
  });
  if (couplingErrors.length > 0) {
    return {
      verified: false,
      status: 'harness_coupling_violation',
      dependencyAudit,
      errors: couplingErrors,
    };
  }

  const entryFileName = resolveChallengeEntryFileName({
    language: params.language,
    entryFileName: params.entryFileName,
    targetSignature: params.targetSignature,
    prompt: params.prompt ?? params.lessonContextText,
  });

  const runner = params.sandboxRunner ?? executePracticeCodeInSandbox;
  const allowSubproc =
    params.allowDevSubprocessInTest ?? (process.env.NODE_ENV === 'test' ? true : undefined);

  // 1. Reference solution MUST pass >= 1 tests with 100% pass rate
  const refExec = await runner({
    submissionId: `gen-verify-ref-${Date.now().toString(36)}`,
    language: params.language,
    learnerCode: refCode,
    harnessCode,
    entryFileName,
    allowDevSubprocessInTest: allowSubproc,
  });

  const refSummary = {
    status: refExec.status,
    passed: refExec.passed,
    passedTests: refExec.passedTests,
    totalTests: refExec.totalTests,
    durationMs: refExec.durationMs,
    stderr: refExec.stderr.slice(0, 600),
  };

  if (refExec.status === 'unavailable_runtime') {
    return {
      verified: false,
      status: 'unavailable_runtime',
      dependencyAudit,
      referenceExecution: refSummary,
      errors: [
        `Cannot execute referenceSolution verification because ${params.language} server runtime is unavailable.`,
      ],
    };
  }

  if (refExec.totalTests === 0) {
    return {
      verified: false,
      status: 'zero_tests',
      dependencyAudit,
      referenceExecution: refSummary,
      errors: [
        `Private sandboxTestCode produced 0 executable test cases (status=${refExec.status}). Define explicit TESTS = [...] or test_*() functions with assertions.${refExec.stderr ? ` Stderr: ${refExec.stderr.slice(0, 260)}` : ''}`,
      ],
    };
  }

  if (!refExec.passed || refExec.passedTests < refExec.totalTests) {
    const failedNames = refExec.testResults
      .filter((t) => !t.passed)
      .map((t) => `${t.name}: ${t.message || 'failed'}`)
      .slice(0, 3)
      .join('; ');
    return {
      verified: false,
      status: 'reference_failed',
      dependencyAudit,
      referenceExecution: refSummary,
      errors: [
        `Generated referenceSolution failed its own private tests (${refExec.passedTests}/${refExec.totalTests}, status=${refExec.status}). ${failedNames || refExec.stderr.slice(0, 260)}`,
      ],
    };
  }

  // 2. Unmodified starterCode (incomplete TODO stub or buggy debugging code) MUST fail tests
  const starterExec = await runner({
    submissionId: `gen-verify-starter-${Date.now().toString(36)}`,
    language: params.language,
    learnerCode: params.starterCode,
    harnessCode,
    entryFileName,
    allowDevSubprocessInTest: allowSubproc,
  });

  const starterSummary = {
    status: starterExec.status,
    passed: starterExec.passed,
    passedTests: starterExec.passedTests,
    totalTests: starterExec.totalTests,
  };

  if (starterExec.passed && starterExec.totalTests > 0) {
    return {
      verified: false,
      status: 'vacuous_tests',
      dependencyAudit,
      referenceExecution: refSummary,
      starterExecution: starterSummary,
      errors: [
        `Generated challenge failed anti-vacuous check: unmodified starterCode already passed all ${starterExec.totalTests} private tests. Ensure starterCode has real unfinished TODOs (or a real bug for debugging) and tests verify the required implementation.`,
      ],
    };
  }

  return {
    verified: true,
    status: 'verified',
    dependencyAudit,
    referenceExecution: refSummary,
    starterExecution: starterSummary,
    errors: [],
  };
}
