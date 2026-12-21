import type {
  AIBenchmarkHumanScoreRecord,
  AIBenchmarkPilotProviderStatus,
  AIBenchmarkRun,
  AIHumanVsAiDisagreement,
  AIHumanVsAiReliabilityReport,
  AIProviderType,
} from '../../../shared/types';
import {
  listUserAIProviderConfigs,
  listUserAIProviderConfigsAsync,
  resolveSavedProviderConfigById,
  resolveSavedProviderConfigByIdAsync,
} from '../../ai/providerStore';
import type { AIProviderRepository } from '../../ai/providerRepository';
import { getModelForRole } from '../../ai/modelConfig';
import type { BenchmarkTargetInput } from './runner';
import { classifySampleAdequacy } from './statistics';

const PILOT_PROVIDERS: readonly AIProviderType[] = [
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
];

/**
 * Inspects which of the 4 major providers (Gemini, OpenAI, Anthropic, OpenRouter)
 * actually have configured credentials for the evaluator. Never fabricates results
 * for unavailable providers — returns explicit `not_configured` statuses for them.
 */
export function resolvePilotProviderTargets(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): {
  targets: BenchmarkTargetInput[];
  providerStatuses: AIBenchmarkPilotProviderStatus[];
} {
  const savedConfigs = listUserAIProviderConfigs(userId, env);
  const targets: BenchmarkTargetInput[] = [];
  const providerStatuses: AIBenchmarkPilotProviderStatus[] = [];

  for (const provider of PILOT_PROVIDERS) {
    const match =
      savedConfigs.find((c) => c.provider === provider && c.isActive) ??
      savedConfigs.find((c) => c.provider === provider);

    if (match) {
      const resolved = resolveSavedProviderConfigById(userId, match.id, env);
      if (resolved) {
        targets.push({
          spec: {
            configId: match.id,
            label: match.label,
            provider: resolved.provider,
            model: resolved.model,
          },
          resolved,
        });
        providerStatuses.push({
          provider,
          status: 'evaluated',
          configId: match.id,
          model: resolved.model,
        });
        continue;
      }
    }

    // Optional server GEMINI_API_KEY fallback ONLY for Gemini if configured in env
    if (provider === 'gemini') {
      const serverKey = env.GEMINI_API_KEY?.trim();
      if (serverKey && serverKey !== 'MY_GEMINI_API_KEY') {
        const model = getModelForRole('diagnostic');
        targets.push({
          spec: {
            configId: 'server-gemini-env',
            label: 'Server Gemini (Env)',
            provider: 'gemini',
            model,
          },
          resolved: {
            provider: 'gemini',
            model,
            apiKey: serverKey,
            label: 'Server Gemini (Env)',
          },
        });
        providerStatuses.push({
          provider: 'gemini',
          status: 'evaluated',
          configId: 'server-gemini-env',
          model,
        });
        continue;
      }
    }

    providerStatuses.push({
      provider,
      status: 'not_configured',
      configId: null,
      model: null,
      reason: `No ${provider} credentials configured for this evaluator; skipped without fabricating results.`,
    });
  }

  return { targets, providerStatuses };
}

export async function resolvePilotProviderTargetsAsync(
  userId: string,
  opts?: { repository?: AIProviderRepository; env?: NodeJS.ProcessEnv }
): Promise<{
  targets: BenchmarkTargetInput[];
  providerStatuses: AIBenchmarkPilotProviderStatus[];
}> {
  const env = opts?.env ?? process.env;
  const savedConfigs = await listUserAIProviderConfigsAsync(userId, {
    repository: opts?.repository,
    env,
  });
  const targets: BenchmarkTargetInput[] = [];
  const providerStatuses: AIBenchmarkPilotProviderStatus[] = [];

  for (const provider of PILOT_PROVIDERS) {
    const match =
      savedConfigs.find((c) => c.provider === provider && c.isActive) ??
      savedConfigs.find((c) => c.provider === provider);

    if (match) {
      const resolved = await resolveSavedProviderConfigByIdAsync(userId, match.id, {
        repository: opts?.repository,
        env,
      });
      if (resolved) {
        targets.push({
          spec: {
            configId: match.id,
            label: match.label,
            provider: resolved.provider,
            model: resolved.model,
          },
          resolved,
        });
        providerStatuses.push({
          provider,
          status: 'evaluated',
          configId: match.id,
          model: resolved.model,
        });
        continue;
      }
    }

    if (provider === 'gemini') {
      const serverKey = env.GEMINI_API_KEY?.trim();
      if (serverKey && serverKey !== 'MY_GEMINI_API_KEY') {
        const model = getModelForRole('diagnostic');
        targets.push({
          spec: {
            configId: 'server-gemini-env',
            label: 'Server Gemini (Env)',
            provider: 'gemini',
            model,
          },
          resolved: {
            provider: 'gemini',
            model,
            apiKey: serverKey,
            label: 'Server Gemini (Env)',
            fundingSource: 'platform',
          },
        });
        providerStatuses.push({
          provider: 'gemini',
          status: 'evaluated',
          configId: 'server-gemini-env',
          model,
        });
        continue;
      }
    }

    providerStatuses.push({
      provider,
      status: 'not_configured',
      configId: null,
      model: null,
      reason: `No ${provider} credentials configured for this evaluator; skipped without fabricating results.`,
    });
  }

  return { targets, providerStatuses };
}

function pearsonR(xs: number[], ys: number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    dx2 += dx * dx;
    dy2 += dy * dy;
  }
  const denom = Math.sqrt(dx2 * dy2);
  if (denom === 0) return null;
  return Number((num / denom).toFixed(3));
}

function rankArray(vals: number[]): number[] {
  const indexed = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(vals.length);
  for (let idx = 0; idx < indexed.length; idx++) {
    ranks[indexed[idx].i] = idx + 1;
  }
  return ranks;
}

/**
 * Compares human expert scores against AI judge scores across matched benchmark
 * evaluations to measure inter-rater agreement, judge disagreement, and model
 * ranking stability. Explicitly NEVER auto-promotes models (`autoPromotionEnabled: false`).
 */
export function computeHumanVsAiReliability(
  runs: readonly AIBenchmarkRun[],
  humanScores: readonly AIBenchmarkHumanScoreRecord[]
): AIHumanVsAiReliabilityReport {
  // Index benchmark results by runId::caseId::provider::model::rep
  const aiScoreMap = new Map<string, number>();
  for (const run of runs) {
    for (const r of run.results) {
      if (typeof r.qualitativeScore === 'number') {
        const key = `${run.id}::${r.caseId}::${r.provider}::${r.model}::${r.repetitionIndex ?? 1}`;
        aiScoreMap.set(key, r.qualitativeScore);
      }
    }
  }

  const matchedHuman: number[] = [];
  const matchedAi: number[] = [];
  const disagreements: AIHumanVsAiDisagreement[] = [];

  // Group human scores by exact item to measure human-vs-human inter-rater MAE
  const humanByItem = new Map<string, AIBenchmarkHumanScoreRecord[]>();
  // Group matched scores by model to measure ranking stability
  const modelHumanScores = new Map<string, number[]>();
  const modelAiScores = new Map<string, number[]>();

  for (const hs of humanScores) {
    const itemKey = `${hs.runId}::${hs.caseId}::${hs.provider}::${hs.model}::${hs.repetitionIndex}`;
    const list = humanByItem.get(itemKey) ?? [];
    list.push(hs);
    humanByItem.set(itemKey, list);

    const aiScore = aiScoreMap.get(itemKey);
    if (typeof aiScore === 'number') {
      matchedHuman.push(hs.overallScore);
      matchedAi.push(aiScore);

      const delta = Math.abs(hs.overallScore - aiScore);
      if (delta >= 15 || hs.disagreementFlag) {
        disagreements.push({
          runId: hs.runId,
          caseId: hs.caseId,
          provider: hs.provider,
          model: hs.model,
          humanScore: hs.overallScore,
          aiJudgeScore: aiScore,
          delta: Number(delta.toFixed(1)),
          reviewerEmail: hs.reviewerEmail,
        });
      }

      const modelKey = `${hs.provider}::${hs.model}`;
      const mh = modelHumanScores.get(modelKey) ?? [];
      mh.push(hs.overallScore);
      modelHumanScores.set(modelKey, mh);
      const ma = modelAiScores.get(modelKey) ?? [];
      ma.push(aiScore);
      modelAiScores.set(modelKey, ma);
    }
  }

  // Pairwise human-vs-human MAE on items scored by >=2 human reviewers
  let humanPairSum = 0;
  let humanPairCount = 0;
  for (const group of humanByItem.values()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        humanPairSum += Math.abs(group[i].overallScore - group[j].overallScore);
        humanPairCount++;
      }
    }
  }
  const humanInterRaterMae =
    humanPairCount > 0 ? Number((humanPairSum / humanPairCount).toFixed(2)) : null;

  const matchedCount = matchedHuman.length;
  const meanAbsoluteError =
    matchedCount > 0
      ? Number(
          (
            matchedHuman.reduce((s, h, i) => s + Math.abs(h - matchedAi[i]), 0) /
            matchedCount
          ).toFixed(2)
        )
      : null;

  const within10PointsAgreementRate =
    matchedCount > 0
      ? Math.round(
          (matchedHuman.filter((h, i) => Math.abs(h - matchedAi[i]) <= 10).length /
            matchedCount) *
            100
        )
      : null;

  const corr = pearsonR(matchedHuman, matchedAi);

  // Spearman rank correlation across models if >= 3 models have matched human+AI scores
  const commonModels = Array.from(modelHumanScores.keys()).filter((k) =>
    modelAiScores.has(k)
  );
  let rankingStabilitySpearman: number | null = null;
  if (commonModels.length >= 3) {
    const avgH = commonModels.map((k) => {
      const arr = modelHumanScores.get(k)!;
      return arr.reduce((s, v) => s + v, 0) / arr.length;
    });
    const avgA = commonModels.map((k) => {
      const arr = modelAiScores.get(k)!;
      return arr.reduce((s, v) => s + v, 0) / arr.length;
    });
    rankingStabilitySpearman = pearsonR(rankArray(avgH), rankArray(avgA));
  }

  const { adequacy, note } = classifySampleAdequacy(matchedCount);
  const summaryNote =
    matchedCount === 0
      ? 'No human expert scores matched against AI judge scores yet. Human expert review is required before trusting AI judge rankings.'
      : `${note} Benchmark scores never automatically promote a model.`;

  return {
    matchedEvaluations: matchedCount,
    humanEvaluationsTotal: humanScores.length,
    meanAbsoluteError,
    within10PointsAgreementRate,
    pearsonCorrelation: corr,
    humanInterRaterMae,
    rankingStabilitySpearman,
    sampleAdequacy: adequacy,
    autoPromotionEnabled: false,
    summaryNote,
    disagreements: disagreements.slice(0, 50),
  };
}
