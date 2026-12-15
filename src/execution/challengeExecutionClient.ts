import {
  resolveChallengeEntryFileName,
} from '../../shared/challengeUtils';
import {
  createNonExecutedResult,
  type CodeExecutionRequest,
  type CodeExecutionResult,
  type ExecutionProgressEvent,
  type ExecutionTestFixture,
} from '../../shared/executionContract';
import {
  isFastApiChallenge,
  routeChallengeExecution,
} from '../../shared/runtimeRouting';
import type { LabLanguage, PracticeExercisePublic } from '../../shared/types';
import { apiClient } from '../services/apiClient';
import {
  getSharedBrowserExecutionManager,
  type BrowserManagedExecutionResult,
} from './browserRuntimeManager';

const CALLABLE_EXPRESSION_RE = /^[A-Za-z_$][\w$.]*\s*\([\s\S]*\)$/;
const PROSE_HTTP_FIXTURE_RE =
  /^(?:send\s+(?:a\s+)?)?(GET|POST|PUT|DELETE|PATCH)\b(?:\s+(?:request|call))?(?:\s+(?:to|at|on|endpoint|path|route|url))*\s+(\/[^\s,;'"`)\]]+)(?:\s+([\s\S]+))?$/i;

function extractBalancedJson(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  const openChar = trimmed[0];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        const candidate = trimmed.slice(0, i + 1);
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * Normalizes both strict HTTP fixtures (`GET /hello`) and natural-language
 * check descriptions (`GET request to /hello using TestClient`,
 * `Send a POST request to /items with {"name": "book"}`) into a runnable
 * `METHOD /path` (or `METHOD /path <json>`) string, or `null` if not HTTP.
 */
export function normalizeHttpFixtureInput(candidate?: string): string | null {
  const trimmed = candidate?.trim() ?? '';
  if (!trimmed) return null;
  const m = trimmed.match(PROSE_HTTP_FIXTURE_RE);
  if (!m) return null;
  const method = m[1].toUpperCase();
  const path = m[2].replace(/[.,;:'")\]`]+$/, '');
  if (!path.startsWith('/')) return null;

  const rest = (m[3] ?? '').trim();
  if (!rest) return `${method} ${path}`;

  const bodyCandidate = rest.replace(/^(?:with\s+(?:(?:json|body|payload)\s+)?)/i, '').trim();
  const jsonBody = extractBalancedJson(bodyCandidate);
  if (jsonBody) {
    return `${method} ${path} ${jsonBody}`;
  }
  return `${method} ${path}`;
}

const NON_RUNNABLE_TEST_ROOTS = new Set([
  'client',
  'test_client',
  'testclient',
  'response',
  'resp',
  'res',
  'req',
  'request',
  'curl',
  'http',
  'httpx',
  'requests',
  'uvicorn',
  'pytest',
  'session',
  'browser',
  'page',
]);

export function isRunnableExpressionFixture(candidate?: string): boolean {
  const trimmed = candidate?.trim() ?? '';
  if (!trimmed || !CALLABLE_EXPRESSION_RE.test(trimmed)) return false;
  const dotMatch = trimmed.match(/^([A-Za-z_$][\w$]*)\s*\./);
  if (dotMatch && NON_RUNNABLE_TEST_ROOTS.has(dotMatch[1].toLowerCase())) {
    return false;
  }
  return true;
}

export function isRunnableHttpFixture(candidate?: string): boolean {
  return Boolean(normalizeHttpFixtureInput(candidate));
}

const SAFE_PYTHON_INSPECTION_BANNED_RE =
  /\b(?:eval|exec|compile|__import__|open|input|globals|locals|vars|dir)\s*\(|\b(?:os|sys|subprocess|socket|importlib|shutil|pathlib|ctypes|requests|urllib|http)\b|__(?:builtins|subclasses|globals|code|closure|mro|bases)__/;

/**
 * Detects read-only Python module inspection public checks (e.g.
 * `import main; print(main.app.title)` or `import main; print(type(main.app).__name__)`)
 * so Run can evaluate them safely inside the server sandbox without requiring a separate script.
 */
export function isRunnablePythonInspectionFixture(
  candidate?: string,
  entryModuleName = 'solution'
): boolean {
  const trimmed = candidate?.trim() ?? '';
  if (!trimmed || trimmed.length > 260) return false;
  if (SAFE_PYTHON_INSPECTION_BANNED_RE.test(trimmed)) return false;

  const allowedMods = new Set([
    entryModuleName,
    'solution',
    'main',
    'app',
    'student_code',
  ]);

  const importMatches = Array.from(
    trimmed.matchAll(/(?:^|[;\n])\s*(?:import|from)\s+([A-Za-z_][A-Za-z0-9_]*)\b/g)
  );
  if (importMatches.length > 0) {
    for (const m of importMatches) {
      if (!allowedMods.has(m[1])) return false;
    }
    return /\bprint\s*\(/.test(trimmed) || new RegExp(`\\b(${Array.from(allowedMods).join('|')})\\.`).test(trimmed);
  }

  if (/[;\n]/.test(trimmed)) return false;
  if (/[^=!<>]=[^=]/.test(trimmed)) return false;
  return new RegExp(
    `(?:\\b(?:${Array.from(allowedMods).join('|')})\\.[A-Za-z_][A-Za-z0-9_]*\\b)`
  ).test(trimmed);
}

export function collectServerPythonInspectionFixtures(
  exercise: PracticeExercisePublic,
  entryModuleName = 'solution'
): ExecutionTestFixture[] {
  const examples = exercise.publicExamples ?? exercise.expectedExamples ?? [];
  const checks = exercise.visibleChecks ?? [];
  const out: ExecutionTestFixture[] = [];

  const pushUnique = (fixture: ExecutionTestFixture) => {
    if (
      !out.some(
        (f) => f.input === fixture.input && f.expectedOutput === fixture.expectedOutput
      )
    ) {
      out.push(fixture);
    }
  };

  examples.forEach((ex, idx) => {
    const raw = ex.input?.trim();
    if (raw && isRunnablePythonInspectionFixture(raw, entryModuleName)) {
      pushUnique({
        id: `py-ex-${idx + 1}`,
        name: ex.description?.trim() || raw,
        input: raw,
        ...(ex.output ? { expectedOutput: ex.output } : {}),
      });
    }
  });

  checks.forEach((c, idx) => {
    const raw = c.input?.trim();
    if (raw && isRunnablePythonInspectionFixture(raw, entryModuleName)) {
      pushUnique({
        id: c.id || `py-chk-${idx + 1}`,
        name: c.label,
        input: raw,
        ...(c.expectedOutput ? { expectedOutput: c.expectedOutput } : {}),
      });
    }
  });

  return out;
}

/**
 * Collects public HTTP route fixtures (e.g. `GET /greet/Alice` or
 * `GET request to /hello using TestClient`) from public examples and visible
 * checks for server-sandbox execution.
 */
export function collectServerHttpFixtures(
  exercise: PracticeExercisePublic
): ExecutionTestFixture[] {
  const examples = exercise.publicExamples ?? exercise.expectedExamples ?? [];
  const checks = exercise.visibleChecks ?? [];
  const httpFixtures: ExecutionTestFixture[] = [];

  const pushUnique = (fixture: ExecutionTestFixture) => {
    const exists = httpFixtures.some(
      (f) => f.input === fixture.input && f.expectedOutput === fixture.expectedOutput
    );
    if (!exists) {
      httpFixtures.push(fixture);
    }
  };

  examples.forEach((ex, idx) => {
    const normalizedInput = normalizeHttpFixtureInput(ex.input);
    if (normalizedInput) {
      pushUnique({
        id: `http-ex-${idx + 1}`,
        name: ex.description?.trim() || ex.input.trim(),
        input: normalizedInput,
        ...(ex.output ? { expectedOutput: ex.output } : {}),
      });
    }
  });

  checks.forEach((c, idx) => {
    const normalizedInput = normalizeHttpFixtureInput(c.input);
    if (normalizedInput) {
      pushUnique({
        id: c.id || `http-chk-${idx + 1}`,
        name: c.label,
        input: normalizedInput,
        ...(c.expectedOutput ? { expectedOutput: c.expectedOutput } : {}),
      });
    }
  });

  return httpFixtures;
}

function findValidJsonTemplateInText(text: string): string | undefined {
  const candidates = text.match(/\{[^{}]+\}/g) ?? [];
  for (const raw of candidates) {
    const probed = raw.replace(/<([A-Za-z_][A-Za-z0-9_]*)>|\{([A-Za-z_][A-Za-z0-9_]*)\}/g, 'sample');
    try {
      const parsed = JSON.parse(probed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return raw.trim();
      }
    } catch {
      // ignore non-JSON braces in prose
    }
  }
  return undefined;
}

/**
 * Fallback for legacy or prose-only FastAPI challenges that lack explicit
 * `IN -> OUT` HTTP fixtures: derives concrete public `GET` checks strictly
 * from learner-visible route signatures, starter code, and prompt prose.
 */
export function inferPublicFastApiHttpFixtures(
  exercise: PracticeExercisePublic,
  sourceCode: string
): ExecutionTestFixture[] {
  if (
    !isFastApiChallenge(
      sourceCode,
      exercise.runtimeRequirements?.packages,
      exercise.targetSignature
    )
  ) {
    return [];
  }

  const codeAndSig = `${sourceCode ?? ''}\n${exercise.targetSignature ?? ''}`;
  const getRouteMatch = codeAndSig.match(
    /@(?:app|router)\.get\s*\(\s*["'](\/[^"']*)["']/i
  );
  const proseRouteMatch =
    getRouteMatch ??
    (exercise.prompt ?? '').match(/\bGET\s+(?:endpoint\s+at\s+)?[`"']?(\/[A-Za-z0-9_{}/-]+)[`"']?/i) ??
    (exercise.prompt ?? '').match(/[`"'](\/[A-Za-z0-9_-]*\{[A-Za-z0-9_]+\}[A-Za-z0-9_{}/-]*)[`"']/i);

  const routePath = proseRouteMatch?.[1]?.trim();
  if (!routePath) return [];

  const promptAndCriteria = `${exercise.prompt ?? ''}\n${(exercise.instructions ?? []).join('\n')}`;
  const jsonTemplate = findValidJsonTemplateInText(promptAndCriteria);
  const pathParams = Array.from(routePath.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)).map(
    (m) => m[1]
  );

  if (pathParams.length === 1) {
    const paramName = pathParams[0];
    const samples = /(?:^id$|_id$|num|count|age|index)/i.test(paramName)
      ? ['1', '2']
      : ['Alice', 'Bob'];
    return samples.map((sample, idx) => {
      const concretePath = routePath.replace(`{${paramName}}`, sample);
      let expectedOutput: string | undefined;
      if (jsonTemplate) {
        const substituted = jsonTemplate.replace(
          new RegExp(`<${paramName}>|\\{${paramName}\\}`, 'gi'),
          sample
        );
        try {
          JSON.parse(substituted);
          expectedOutput = substituted;
        } catch {
          expectedOutput = undefined;
        }
      }
      return {
        id: `inferred-http-${idx + 1}`,
        name: `GET ${concretePath}`,
        input: `GET ${concretePath}`,
        ...(expectedOutput ? { expectedOutput } : {}),
      };
    });
  }

  if (pathParams.length === 0) {
    let expectedOutput: string | undefined;
    if (jsonTemplate) {
      try {
        JSON.parse(jsonTemplate);
        expectedOutput = jsonTemplate;
      } catch {
        expectedOutput = undefined;
      }
    }
    return [
      {
        id: 'inferred-http-1',
        name: `GET ${routePath}`,
        input: `GET ${routePath}`,
        ...(expectedOutput ? { expectedOutput } : {}),
      },
    ];
  }

  return [];
}

export interface PartitionedPublicFixtures {
  executableFixtures: ExecutionTestFixture[];
  descriptiveExamples: Array<{
    id: string;
    name: string;
    input?: string;
    expectedOutput?: string;
  }>;
}

/**
 * Separates callable expression fixtures (executable in browser workers) from
 * descriptive examples (such as prose checklists or HTTP curl illustrations)
 * while strictly reading only public learner-safe fields.
 */
export function partitionPublicFixtures(
  exercise: PracticeExercisePublic
): PartitionedPublicFixtures {
  const examples = exercise.publicExamples ?? exercise.expectedExamples ?? [];
  const checks = exercise.visibleChecks ?? [];
  const executableFixtures: ExecutionTestFixture[] = [];
  const descriptiveExamples: PartitionedPublicFixtures['descriptiveExamples'] = [];

  examples.forEach((ex, idx) => {
    const id = `ex-${idx + 1}`;
    const name = ex.description?.trim() || `Example ${idx + 1}`;
    if (isRunnableExpressionFixture(ex.input)) {
      executableFixtures.push({
        id,
        name,
        input: ex.input.trim(),
        expectedOutput: ex.output,
      });
    } else {
      descriptiveExamples.push({
        id,
        name,
        ...(ex.input ? { input: ex.input } : {}),
        ...(ex.output ? { expectedOutput: ex.output } : {}),
      });
    }
  });

  checks.forEach((c, idx) => {
    const id = c.id || `chk-${idx + 1}`;
    if (isRunnableExpressionFixture(c.input)) {
      const alreadyIncluded = executableFixtures.some(
        (f) => f.input === c.input?.trim() && f.expectedOutput === c.expectedOutput
      );
      if (!alreadyIncluded) {
        executableFixtures.push({
          id,
          name: c.label,
          input: c.input!.trim(),
          ...(c.expectedOutput ? { expectedOutput: c.expectedOutput } : {}),
        });
      }
    } else {
      descriptiveExamples.push({
        id,
        name: c.label,
        ...(c.input ? { input: c.input } : {}),
        ...(c.expectedOutput ? { expectedOutput: c.expectedOutput } : {}),
      });
    }
  });

  return { executableFixtures, descriptiveExamples };
}

/**
 * Builds a CodeExecutionRequest strictly from public learner-facing challenge fields
 * (publicExamples / expectedExamples / visibleChecks). Never includes private tests or reference solutions.
 */
export function buildPublicExecutionRequest(params: {
  exercise: PracticeExercisePublic;
  sourceCode: string;
  language: LabLanguage;
  scopeKey: string;
  executionId: string;
}): CodeExecutionRequest {
  const { exercise } = params;
  const { executableFixtures } = partitionPublicFixtures(exercise);
  const entryFileName = resolveChallengeEntryFileName({
    language: params.language,
    entryFileName: exercise.entryFileName,
    targetSignature: exercise.targetSignature,
    prompt: exercise.prompt,
    visibleChecks: exercise.visibleChecks,
    publicExamples: exercise.publicExamples ?? exercise.expectedExamples,
  });

  return {
    executionId: params.executionId,
    challengeId: exercise.id,
    scopeKey: params.scopeKey,
    language: params.language,
    sourceCode: params.sourceCode,
    entryPoint: entryFileName,
    ...(exercise.targetSignature ? { targetSignature: exercise.targetSignature } : {}),
    ...(exercise.runtimeRequirements?.packages
      ? { packages: [...exercise.runtimeRequirements.packages] }
      : {}),
    fixtures: executableFixtures,
    mode: 'browser_formative',
  };
}

export async function executeChallengeInBestRuntime(params: {
  exercise: PracticeExercisePublic;
  sourceCode: string;
  language: LabLanguage;
  scopeKey: string;
  executionId: string;
  practiceSessionId?: string;
  serverRuntimes?: Partial<Record<LabLanguage, boolean>>;
  onProgress?: (event: ExecutionProgressEvent) => void;
}): Promise<BrowserManagedExecutionResult> {
  const request = buildPublicExecutionRequest({
    exercise: params.exercise,
    sourceCode: params.sourceCode,
    language: params.language,
    scopeKey: params.scopeKey,
    executionId: params.executionId,
  });

  const browserWorkerAvailable = typeof Worker !== 'undefined';
  const route = routeChallengeExecution({
    language: params.language,
    sourceCode: params.sourceCode,
    declaredPackages: request.packages,
    targetSignature: request.targetSignature,
    browserWorkerAvailable,
    serverRuntimes: params.serverRuntimes,
  });

  if (!route.supported) {
    return createNonExecutedResult({
      executionId: params.executionId,
      status: route.statusIfUnsupported ?? 'unsupported_challenge',
      mode: 'browser_formative',
      runtimeId: 'unavailable',
      runtimeName: route.runtimeLabel,
      reason:
        route.reason ??
        'Execution is unavailable for this challenge in the current runtime.',
      limitationNote: route.reason,
    });
  }

  if (route.target === 'server_sandbox') {
    params.onProgress?.({
      executionId: params.executionId,
      phase: 'running',
      detail: `Executing in ${route.runtimeLabel}...`,
    });
    const entryFileName =
      request.entryPoint ??
      resolveChallengeEntryFileName({
        language: params.language,
        entryFileName: params.exercise.entryFileName,
        targetSignature: params.exercise.targetSignature,
        prompt: params.exercise.prompt,
        visibleChecks: params.exercise.visibleChecks,
        publicExamples:
          params.exercise.publicExamples ?? params.exercise.expectedExamples,
      });
    const entryModuleName = entryFileName.replace(/\.(?:py|js|ts|go|cs)$/i, '');
    const combinedFixtures = [...(request.fixtures ?? [])];
    for (const httpFx of collectServerHttpFixtures(params.exercise)) {
      const dup = combinedFixtures.some(
        (f) => f.input === httpFx.input && f.expectedOutput === httpFx.expectedOutput
      );
      if (!dup) combinedFixtures.push(httpFx);
    }
    if (params.language === 'python') {
      for (const pyFx of collectServerPythonInspectionFixtures(
        params.exercise,
        entryModuleName
      )) {
        const dup = combinedFixtures.some(
          (f) => f.input === pyFx.input && f.expectedOutput === pyFx.expectedOutput
        );
        if (!dup) combinedFixtures.push(pyFx);
      }
    }
    if (combinedFixtures.length === 0 && params.language === 'python') {
      for (const inferredFx of inferPublicFastApiHttpFixtures(
        params.exercise,
        params.sourceCode
      )) {
        combinedFixtures.push(inferredFx);
      }
    }
    const srvRes: CodeExecutionResult = await apiClient.quickRunCode({
      language: params.language,
      code: params.sourceCode,
      entryFileName,
      executionId: params.executionId,
      ...(params.practiceSessionId ? { practiceSessionId: params.practiceSessionId } : {}),
      ...(combinedFixtures.length > 0 ? { fixtures: combinedFixtures } : {}),
    });
    return {
      ...srvRes,
      executionId: params.executionId,
    };
  }

  if (
    (request.fixtures?.length ?? 0) === 0 &&
    params.practiceSessionId &&
    params.serverRuntimes?.[params.language]
  ) {
    params.onProgress?.({
      executionId: params.executionId,
      phase: 'running',
      detail: 'Executing against server test harness...',
    });
    const srvRes: CodeExecutionResult = await apiClient.quickRunCode({
      language: params.language,
      code: params.sourceCode,
      entryFileName: request.entryPoint,
      executionId: params.executionId,
      practiceSessionId: params.practiceSessionId,
    });
    return {
      ...srvRes,
      executionId: params.executionId,
    };
  }

  const manager = getSharedBrowserExecutionManager();
  return manager.execute(request, { onProgress: params.onProgress });
}
