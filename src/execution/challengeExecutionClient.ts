import {
  createNonExecutedResult,
  type CodeExecutionRequest,
  type CodeExecutionResult,
  type ExecutionProgressEvent,
  type ExecutionTestFixture,
} from '../../shared/executionContract';
import { routeChallengeExecution } from '../../shared/runtimeRouting';
import type { LabLanguage, PracticeExercisePublic } from '../../shared/types';
import { apiClient } from '../services/apiClient';
import {
  getSharedBrowserExecutionManager,
  type BrowserManagedExecutionResult,
} from './browserRuntimeManager';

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
  const examples = exercise.publicExamples ?? exercise.expectedExamples ?? [];
  const checks = exercise.visibleChecks ?? [];

  const fixtures: ExecutionTestFixture[] =
    examples.length > 0
      ? examples.map((ex, idx) => ({
          id: `ex-${idx + 1}`,
          name: ex.description?.trim() || `Example ${idx + 1}`,
          input: ex.input,
          expectedOutput: ex.output,
        }))
      : checks.map((c, idx) => ({
          id: c.id || `chk-${idx + 1}`,
          name: c.label,
          ...(c.input ? { input: c.input } : {}),
          ...(c.expectedOutput ? { expectedOutput: c.expectedOutput } : {}),
        }));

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
    fixtures,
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
    const srvRes: CodeExecutionResult = await apiClient.quickRunCode({
      language: params.language,
      code: params.sourceCode,
      executionId: params.executionId,
    });
    return {
      ...srvRes,
      executionId: params.executionId,
    };
  }

  const manager = getSharedBrowserExecutionManager();
  return manager.execute(request, { onProgress: params.onProgress });
}
