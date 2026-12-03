import type {
  AIBenchmarkCase,
  AIBenchmarkCaseResult,
  AIBenchmarkConsistencyStats,
  AIBenchmarkPreRunEstimate,
  AIBenchmarkSampleAdequacy,
  AIProviderType,
  AIUsageQuotaConfig,
  AIUsageRecord,
} from '../../../shared/types';
import { calculateAIUsageCost } from '../../ai/pricingRegistry';

// Two-tailed 95% t-critical values for small sample sizes (df = n - 1)
function tCritical95(df: number): number {
  const table: Record<number, number> = {
    1: 12.706,
    2: 4.303,
    3: 3.182,
    4: 2.776,
    5: 2.571,
    6: 2.447,
    7: 2.365,
    8: 2.306,
    9: 2.262,
    10: 2.228,
    15: 2.131,
    20: 2.086,
    30: 2.042,
  };
  if (df <= 10) return table[df] ?? 2.228;
  if (df <= 15) return table[15];
  if (df <= 20) return table[20];
  if (df <= 30) return table[30];
  return 1.96;
}

export function classifySampleAdequacy(sampleCount: number): {
  adequacy: AIBenchmarkSampleAdequacy;
  note: string;
} {
  if (sampleCount < 3) {
    return {
      adequacy: 'insufficient_sample',
      note: `Only ${sampleCount} sample(s) recorded — insufficient for statistical confidence intervals or reliable ranking.`,
    };
  }
  if (sampleCount < 10) {
    return {
      adequacy: 'preliminary',
      note: `${sampleCount} samples recorded — preliminary directional signal only; run >=10 samples across domains for reliable conclusions.`,
    };
  }
  return {
    adequacy: 'statistically_meaningful',
    note: `${sampleCount} samples recorded — 95% confidence interval reflects observed variance across cases and repetitions.`,
  };
}

/**
 * Computes statistical reliability and consistency metrics per (provider, model)
 * across benchmark results, including repeated-run output consistency, 95% CIs
 * (only when n >= 3), judge agreement, and deterministic vs. qualitative delta.
 */
export function computeConsistencyStats(
  results: readonly AIBenchmarkCaseResult[],
  repetitionsPerCase = 1
): AIBenchmarkConsistencyStats[] {
  const byModel = new Map<string, AIBenchmarkCaseResult[]>();
  for (const r of results) {
    const key = `${r.provider}::${r.model}`;
    const list = byModel.get(key) ?? [];
    list.push(r);
    byModel.set(key, list);
  }

  return Array.from(byModel.values()).map((rows) => {
    const sample = rows[0];
    const n = rows.length;
    const scores = rows.map((r) => r.deterministicScore);
    const mean = scores.reduce((s, v) => s + v, 0) / n;

    let stdDev: number | null = null;
    let ci95Lower: number | null = null;
    let ci95Upper: number | null = null;

    if (n >= 3) {
      const variance =
        scores.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / (n - 1);
      stdDev = Number(Math.sqrt(variance).toFixed(2));
      const margin = tCritical95(n - 1) * (stdDev / Math.sqrt(n));
      ci95Lower = Number(Math.max(0, mean - margin).toFixed(1));
      ci95Upper = Number(Math.min(100, mean + margin).toFixed(1));
    }

    // Measure repeated-run consistency per caseId (status stability across repetitions)
    const byCase = new Map<string, AIBenchmarkCaseResult[]>();
    for (const r of rows) {
      const list = byCase.get(r.caseId) ?? [];
      list.push(r);
      byCase.set(r.caseId, list);
    }

    let consistentGroups = 0;
    let totalGroups = 0;
    for (const group of byCase.values()) {
      totalGroups++;
      if (group.length === 1) {
        if (group[0].outputValid) consistentGroups++;
      } else {
        const statuses = new Set(group.map((g) => g.status));
        const minS = Math.min(...group.map((g) => g.deterministicScore));
        const maxS = Math.max(...group.map((g) => g.deterministicScore));
        if (statuses.size === 1 && maxS - minS <= 10) {
          consistentGroups++;
        }
      }
    }
    const outputConsistencyRate =
      totalGroups > 0 ? Math.round((consistentGroups / totalGroups) * 100) : 0;

    const qualRows = rows.filter((r) => typeof r.qualitativeScore === 'number');
    const meanQualitativeScore =
      qualRows.length > 0
        ? Number(
            (
              qualRows.reduce((s, r) => s + (r.qualitativeScore ?? 0), 0) /
              qualRows.length
            ).toFixed(1)
          )
        : null;

    const judgeDeltas = rows
      .map((r) => r.judgeAgreementDelta)
      .filter((d): d is number => typeof d === 'number');
    const judgeAgreementDelta =
      judgeDeltas.length > 0
        ? Number(
            (judgeDeltas.reduce((s, v) => s + v, 0) / judgeDeltas.length).toFixed(2)
          )
        : null;

    const detVsQualDelta =
      meanQualitativeScore !== null
        ? Number(Math.abs(mean - meanQualitativeScore).toFixed(1))
        : null;

    const { adequacy, note } = classifySampleAdequacy(n);

    return {
      provider: sample.provider,
      model: sample.model,
      sampleCount: n,
      repetitionsPerCase,
      meanDeterministicScore: Number(mean.toFixed(1)),
      stdDevDeterministicScore: stdDev,
      ci95Lower,
      ci95Upper,
      outputConsistencyRate,
      meanQualitativeScore,
      judgeAgreementDelta,
      detVsQualDelta,
      sampleAdequacy: adequacy,
      adequacyNote: note,
    };
  });
}

/**
 * Estimates total model calls, token volume, USD cost, and daily quota impact
 * BEFORE launching a live or large benchmark run.
 */
export function estimateBenchmarkRunCostAndQuota(params: {
  cases: readonly AIBenchmarkCase[];
  targets: readonly { provider: AIProviderType; model: string }[];
  repetitions: number;
  judgeTargets: readonly { provider: AIProviderType; model: string }[];
  quota: AIUsageQuotaConfig;
  todayRecords: readonly AIUsageRecord[];
}): AIBenchmarkPreRunEstimate {
  const reps = Math.max(1, Math.min(10, Math.floor(params.repetitions)));
  const candidateCalls = params.cases.length * params.targets.length * reps;
  const judgeCalls = candidateCalls * params.judgeTargets.length;
  const totalModelCalls = candidateCalls + judgeCalls;

  // Conservative per-call token estimates for pre-run budgeting
  const AVG_INPUT_TOKENS = 420;
  const AVG_OUTPUT_TOKENS = 480;
  const estimatedInputTokens = totalModelCalls * AVG_INPUT_TOKENS;
  const estimatedOutputTokens = totalModelCalls * AVG_OUTPUT_TOKENS;

  let estimatedCostUsd = 0;
  let hasUnpricedModels = false;

  for (const t of params.targets) {
    const calls = params.cases.length * reps;
    const cost = calculateAIUsageCost({
      provider: t.provider,
      model: t.model,
      inputTokens: calls * AVG_INPUT_TOKENS,
      outputTokens: calls * AVG_OUTPUT_TOKENS,
    });
    if (cost.estimatedCostUsd !== null) estimatedCostUsd += cost.estimatedCostUsd;
    else hasUnpricedModels = true;
  }

  for (const j of params.judgeTargets) {
    const cost = calculateAIUsageCost({
      provider: j.provider,
      model: j.model,
      inputTokens: candidateCalls * AVG_INPUT_TOKENS,
      outputTokens: candidateCalls * 220,
    });
    if (cost.estimatedCostUsd !== null) estimatedCostUsd += cost.estimatedCostUsd;
    else hasUnpricedModels = true;
  }

  estimatedCostUsd = Number(estimatedCostUsd.toFixed(5));

  const countedToday = params.todayRecords.filter(
    (r) => r.status !== 'quota_exceeded'
  );
  const todayReqs = countedToday.length;
  const todayTokens = countedToday.reduce((s, r) => s + (r.totalTokens ?? 0), 0);
  const todayCost = countedToday.reduce(
    (s, r) => s + (r.actualCostUsd ?? r.estimatedCostUsd ?? 0),
    0
  );

  const exceedsDailyRequestQuota =
    todayReqs + totalModelCalls > params.quota.dailyRequestLimit;
  const exceedsDailyTokenQuota =
    params.quota.dailyTokenLimit !== null &&
    todayTokens + estimatedInputTokens + estimatedOutputTokens >
      params.quota.dailyTokenLimit;
  const exceedsDailyCostQuota =
    params.quota.dailyEstimatedCostLimitUsd !== null &&
    todayCost + estimatedCostUsd > params.quota.dailyEstimatedCostLimitUsd;

  const warnings: string[] = [];
  if (exceedsDailyRequestQuota) {
    warnings.push(
      `Estimated ${totalModelCalls} calls would exceed your daily request quota (${todayReqs}/${params.quota.dailyRequestLimit} used today).`
    );
  }
  if (exceedsDailyTokenQuota) {
    warnings.push(
      `Estimated tokens would exceed your daily token quota (${params.quota.dailyTokenLimit?.toLocaleString()}).`
    );
  }
  if (exceedsDailyCostQuota) {
    warnings.push(
      `Estimated cost ($${estimatedCostUsd.toFixed(4)}) would exceed your daily estimated cost limit ($${params.quota.dailyEstimatedCostLimitUsd}).`
    );
  }
  if (hasUnpricedModels) {
    warnings.push(
      'One or more selected models have no pricing registry entry; actual cost may be higher.'
    );
  }
  if (params.cases.length * reps < 3) {
    warnings.push(
      'Small sample size (<3 evaluations per model): results will be marked as insufficient for statistical confidence intervals.'
    );
  }

  return {
    caseCount: params.cases.length,
    targetCount: params.targets.length,
    repetitions: reps,
    judgeCount: params.judgeTargets.length,
    totalModelCalls,
    estimatedInputTokens,
    estimatedOutputTokens,
    estimatedCostUsd,
    hasUnpricedModels,
    exceedsDailyRequestQuota,
    exceedsDailyTokenQuota,
    exceedsDailyCostQuota,
    warnings,
  };
}
