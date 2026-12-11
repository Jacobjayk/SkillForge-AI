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
const HTTP_FIXTURE_RE = /^(GET|POST|PUT|DELETE|PATCH)\s+\/\S*(?:\s+[\s\S]+)?$/i;

export function isRunnableExpressionFixture(candidate?: string): boolean {
  const trimmed = candidate?.trim() ?? '';
  return Boolean(trimmed && CALLABLE_EXPRESSION_RE.test(trimmed));
}

export function isRunnableHttpFixture(candidate?: string): boolean {
  const trimmed = candidate?.trim() ?? '';
  return Boolean(trimmed && HTTP_FIXTURE_RE.test(trimmed));
}

/**
 * Collects public HTTP route fixtures (e.g. `GET /greet/Alice`) from public
 * examples and visible checks for server-sandbox execution.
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
    if (isRunnableHttpFixture(ex.input)) {
      pushUnique({
        id: `http-ex-${idx + 1}`,
        name: ex.description?.trim() || ex.input.trim(),
        input: ex.input.trim(),
        ...(ex.output ? { expectedOutput: ex.output } : {}),
      });
    }
  });

  checks.forEach((c, idx) => {
    if (isRunnableHttpFixture(c.input)) {
      pushUnique({
        id: c.id || `http-chk-${idx + 1}`,
        name: c.label,
        input: c.input!.trim(),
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

  return {
    executionId: params.executionId,
    challengeId: exercise.id,
    scopeKey: params.scopeKey,
    language: params.language,
    sourceCode: params.sourceCode,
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
    const combinedFixtures = [...(request.fixtures ?? [])];
    for (const httpFx of collectServerHttpFixtures(params.exercise)) {
      const dup = combinedFixtures.some(
        (f) => f.input === httpFx.input && f.expectedOutput === httpFx.expectedOutput
      );
      if (!dup) combinedFixtures.push(httpFx);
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
      executionId: params.executionId,
      ...(combinedFixtures.length > 0 ? { fixtures: combinedFixtures } : {}),
    });
    return {
      ...srvRes,
      executionId: params.executionId,
    };
  }

  const manager = getSharedBrowserExecutionManager();
  return manager.execute(request, { onProgress: params.onProgress });
}
