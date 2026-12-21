import type {
  AIBenchmarkCase,
  AIBenchmarkCaseResult,
  AIBenchmarkExecutionMode,
  AIBenchmarkRun,
  AIBenchmarkTargetSpec,
  AIUsageRecord,
  AIUsageStatus,
} from '../../../shared/types';
import { calculateAIUsageCost } from '../../ai/pricingRegistry';
import { AIProviderError, redactSecretText } from '../../ai/providers/errors';
import { createProviderAdapter } from '../../ai/providers/registry';
import type { AIProviderAdapter, ResolvedProviderConfig } from '../../ai/providers/types';
import {
  BENCHMARK_RUBRIC_VERSION,
  BENCHMARK_SUITE_VERSION,
  computeInputManifestHash,
} from './datasets';
import {
  runDeterministicEvaluation,
  runMultiJudgeRubricEvaluation,
} from './evaluators';
import { computeConsistencyStats } from './statistics';

export interface BenchmarkTargetInput {
  spec: AIBenchmarkTargetSpec;
  resolved: ResolvedProviderConfig;
}

export async function executeBenchmarkRun(params: {
  userId: string;
  evaluatorEmail?: string;
  executionMode?: AIBenchmarkExecutionMode;
  repetitions?: number;
  cases: readonly AIBenchmarkCase[];
  targets: readonly BenchmarkTargetInput[];
  judgeResolved?: ResolvedProviderConfig | null;
  judgeResolvedList?: readonly ResolvedProviderConfig[];
  fetchImpl?: typeof fetch;
  acquireGuardrail?: () => Promise<() => void>;
  recordUsage?: (
    entry: Omit<AIUsageRecord, 'id' | 'userId' | 'createdAt'>
  ) => Promise<unknown>;
}): Promise<AIBenchmarkRun> {
  const createdAt = new Date().toISOString();
  const repetitions = Math.max(1, Math.min(10, Math.floor(params.repetitions ?? 1)));
  const executionMode: AIBenchmarkExecutionMode =
    params.executionMode ?? (params.fetchImpl ? 'mocked_provider' : 'live_provider');
  const inputManifestHash = computeInputManifestHash(params.cases);
  const results: AIBenchmarkCaseResult[] = [];

  const allJudgeConfigs: ResolvedProviderConfig[] = [
    ...(params.judgeResolvedList ?? []),
    ...(params.judgeResolved ? [params.judgeResolved] : []),
  ];
  // Deduplicate judge configs by provider::model
  const uniqueJudgeConfigs = Array.from(
    new Map(
      allJudgeConfigs.map((j) => [`${j.provider}::${j.model}`, j])
    ).values()
  );

  const judgeAdapters: AIProviderAdapter[] = uniqueJudgeConfigs.map((j) =>
    createProviderAdapter(j, { fetchImpl: params.fetchImpl })
  );

  for (const target of params.targets) {
    let adapter: AIProviderAdapter;
    try {
      adapter = createProviderAdapter(target.resolved, {
        fetchImpl: params.fetchImpl,
      });
    } catch (initErr) {
      const msg = redactSecretText(
        initErr instanceof Error ? initErr.message : String(initErr)
      ).slice(0, 240);
      for (const benchCase of params.cases) {
        for (let rep = 1; rep <= repetitions; rep++) {
          results.push({
            caseId: benchCase.id,
            caseTitle: benchCase.title,
            domain: benchCase.domain,
            task: benchCase.task,
            proficiency: benchCase.proficiency,
            repetitionIndex: rep,
            inputFingerprint: benchCase.inputFingerprint,
            configId: target.spec.configId,
            configLabel: target.spec.label,
            provider: target.spec.provider,
            model: target.spec.model,
            status: 'error',
            outputValid: false,
            deterministicScore: 0,
            deterministicChecks: [],
            qualitativeScore: null,
            qualitativeJudgeModel: null,
            rubricScores: [],
            judgeReports: [],
            judgeAgreementDelta: null,
            latencyMs: 0,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            tokenUsageReported: false,
            estimatedCostUsd: null,
            actualCostUsd: null,
            costSource: 'unavailable',
            errorCode:
              initErr instanceof AIProviderError
                ? initErr.code
                : 'PROVIDER_NOT_CONFIGURED',
            errorSummary: msg,
            rawOutputExcerpt: null,
          });
        }
      }
      continue;
    }

    for (const benchCase of params.cases) {
      for (let rep = 1; rep <= repetitions; rep++) {
        const t0 = Date.now();
        let releaseSlot: (() => void) | null = null;
        try {
          if (params.acquireGuardrail) {
            releaseSlot = await params.acquireGuardrail();
          }

          // Identical inputs sent to every target provider/model across all repetitions
          const resp = await adapter.generate({
            model: target.spec.model,
            systemInstruction: benchCase.systemInstruction,
            prompt: benchCase.prompt,
            jsonMode: true,
          });
          const latencyMs = Date.now() - t0;
          const effectiveModel = resp.model || target.spec.model;

          const inputTokens =
            typeof resp.usage?.promptTokens === 'number' &&
            Number.isFinite(resp.usage.promptTokens)
              ? resp.usage.promptTokens
              : null;
          const outputTokens =
            typeof resp.usage?.completionTokens === 'number' &&
            Number.isFinite(resp.usage.completionTokens)
              ? resp.usage.completionTokens
              : null;
          const totalTokens =
            typeof resp.usage?.totalTokens === 'number' &&
            Number.isFinite(resp.usage.totalTokens)
              ? resp.usage.totalTokens
              : inputTokens !== null && outputTokens !== null
                ? inputTokens + outputTokens
                : null;
          const tokenUsageReported =
            inputTokens !== null || outputTokens !== null || totalTokens !== null;

          const cost = calculateAIUsageCost({
            provider: target.spec.provider,
            model: effectiveModel,
            inputTokens,
            outputTokens,
            providerReportedCostUsd: resp.usage?.providerReportedCostUsd ?? null,
          });

          await params
            .recordUsage?.({
              provider: target.spec.provider,
              model: effectiveModel,
              taskType: 'other',
              status: 'success',
              fundingSource: target.resolved.fundingSource ?? 'byok',
              inputTokens,
              outputTokens,
              totalTokens,
              tokenUsageReported,
              latencyMs,
              estimatedCostUsd: cost.estimatedCostUsd,
              actualCostUsd: cost.actualCostUsd,
              costSource: cost.costSource,
              errorCode: null,
              errorSummary: null,
            })
            .catch(() => {});

          const det = runDeterministicEvaluation(benchCase, resp.text);

          // Optional multi-judge independent qualitative rubric evaluation
          const qual =
            judgeAdapters.length > 0 && det.outputValid
              ? await runMultiJudgeRubricEvaluation({
                  judgeAdapters,
                  benchCase,
                  candidateOutput: resp.text,
                })
              : null;

          const passed = det.outputValid && det.deterministicScore >= 75;

          results.push({
            caseId: benchCase.id,
            caseTitle: benchCase.title,
            domain: benchCase.domain,
            task: benchCase.task,
            proficiency: benchCase.proficiency,
            repetitionIndex: rep,
            inputFingerprint: benchCase.inputFingerprint,
            configId: target.spec.configId,
            configLabel: target.spec.label,
            provider: target.spec.provider,
            model: effectiveModel,
            status: passed ? 'passed' : 'failed',
            outputValid: det.outputValid,
            deterministicScore: det.deterministicScore,
            deterministicChecks: det.checks,
            qualitativeScore: qual ? qual.qualitativeScore : null,
            qualitativeJudgeModel: qual ? qual.qualitativeJudgeModel : null,
            rubricScores: qual ? qual.rubricScores : [],
            judgeReports: qual ? qual.judgeReports : [],
            judgeAgreementDelta: qual ? qual.judgeAgreementDelta : null,
            latencyMs,
            inputTokens,
            outputTokens,
            totalTokens,
            tokenUsageReported,
            estimatedCostUsd: cost.estimatedCostUsd,
            actualCostUsd: cost.actualCostUsd,
            costSource: cost.costSource,
            errorCode: null,
            errorSummary: null,
            rawOutputExcerpt: redactSecretText(resp.text).slice(0, 320),
          });
        } catch (err) {
          const latencyMs = Date.now() - t0;
          const errorCode =
            err instanceof AIProviderError ? err.code : 'UPSTREAM_ERROR';
          const errorSummary = redactSecretText(
            err instanceof Error ? err.message : String(err)
          ).slice(0, 240);
          const usageStatus: AIUsageStatus =
            errorCode === 'RATE_LIMITED'
              ? 'rate_limited'
              : errorCode === 'QUOTA_EXCEEDED'
                ? 'quota_exceeded'
                : errorCode === 'TIMEOUT'
                  ? 'timeout'
                  : 'error';

          await params
            .recordUsage?.({
              provider: target.spec.provider,
              model: target.spec.model,
              taskType: 'other',
              status: usageStatus,
              fundingSource: target.resolved.fundingSource ?? 'byok',
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              tokenUsageReported: false,
              latencyMs,
              estimatedCostUsd: null,
              actualCostUsd: null,
              costSource: 'unavailable',
              errorCode,
              errorSummary,
            })
            .catch(() => {});

          results.push({
            caseId: benchCase.id,
            caseTitle: benchCase.title,
            domain: benchCase.domain,
            task: benchCase.task,
            proficiency: benchCase.proficiency,
            repetitionIndex: rep,
            inputFingerprint: benchCase.inputFingerprint,
            configId: target.spec.configId,
            configLabel: target.spec.label,
            provider: target.spec.provider,
            model: target.spec.model,
            status: 'error',
            outputValid: false,
            deterministicScore: 0,
            deterministicChecks: [],
            qualitativeScore: null,
            qualitativeJudgeModel: null,
            rubricScores: [],
            judgeReports: [],
            judgeAgreementDelta: null,
            latencyMs,
            inputTokens: null,
            outputTokens: null,
            totalTokens: null,
            tokenUsageReported: false,
            estimatedCostUsd: null,
            actualCostUsd: null,
            costSource: 'unavailable',
            errorCode,
            errorSummary,
            rawOutputExcerpt: null,
          });
        } finally {
          releaseSlot?.();
        }
      }
    }
  }

  const consistencyStats = computeConsistencyStats(results, repetitions);

  return {
    id: `bench-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    suiteVersion: BENCHMARK_SUITE_VERSION,
    rubricVersion: BENCHMARK_RUBRIC_VERSION,
    executionMode,
    repetitions,
    createdByUserId: params.userId,
    evaluatorEmail: params.evaluatorEmail || `${params.userId}@local`,
    createdAt,
    completedAt: new Date().toISOString(),
    caseIds: params.cases.map((c) => c.id),
    inputManifestHash,
    targets: params.targets.map((t) => t.spec),
    judgeTarget: uniqueJudgeConfigs[0]
      ? {
          provider: uniqueJudgeConfigs[0].provider,
          model: uniqueJudgeConfigs[0].model,
        }
      : null,
    judgeTargets: uniqueJudgeConfigs.map((j) => ({
      provider: j.provider,
      model: j.model,
    })),
    consistencyStats,
    results,
  };
}
