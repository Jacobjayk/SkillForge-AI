import type { AICostSource, AIProviderType } from '../../shared/types';

export interface ModelPricingRate {
  provider: AIProviderType;
  modelPattern: string;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export const AI_PRICING_VERSION = '2026-12-default-v1';

/**
 * Default estimated pricing table (USD per 1M tokens).
 * Clearly marked as `estimated_registry` — never presented as billed/actual cost.
 * Overridable via AI_PRICING_OVERRIDES_JSON environment variable.
 */
const DEFAULT_PRICING_RATES: readonly ModelPricingRate[] = [
  // Google Gemini
  { provider: 'gemini', modelPattern: 'gemini-3.1-flash-lite', inputPerMillionUsd: 0.1, outputPerMillionUsd: 0.4 },
  { provider: 'gemini', modelPattern: 'gemini-2.5-flash', inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  { provider: 'gemini', modelPattern: 'gemini-2.5-pro', inputPerMillionUsd: 1.25, outputPerMillionUsd: 5.0 },
  // OpenAI
  { provider: 'openai', modelPattern: 'gpt-4o-mini', inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  { provider: 'openai', modelPattern: 'gpt-4o', inputPerMillionUsd: 2.5, outputPerMillionUsd: 10.0 },
  { provider: 'openai', modelPattern: 'gpt-4.1', inputPerMillionUsd: 2.0, outputPerMillionUsd: 8.0 },
  // Anthropic
  { provider: 'anthropic', modelPattern: 'claude-3-5-haiku', inputPerMillionUsd: 0.8, outputPerMillionUsd: 4.0 },
  { provider: 'anthropic', modelPattern: 'claude-3-5-sonnet', inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 },
  { provider: 'anthropic', modelPattern: 'claude-sonnet-4', inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 },
  // OpenRouter common slugs
  { provider: 'openrouter', modelPattern: 'openai/gpt-4o-mini', inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
  { provider: 'openrouter', modelPattern: 'anthropic/claude-3.5-sonnet', inputPerMillionUsd: 3.0, outputPerMillionUsd: 15.0 },
  { provider: 'openrouter', modelPattern: 'google/gemini-2.5-flash', inputPerMillionUsd: 0.15, outputPerMillionUsd: 0.6 },
];

function parseEnvPricingOverrides(
  env: NodeJS.ProcessEnv = process.env
): ModelPricingRate[] {
  const raw = env.AI_PRICING_OVERRIDES_JSON?.trim();
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ModelPricingRate =>
        Boolean(item) &&
        typeof item.provider === 'string' &&
        typeof item.modelPattern === 'string' &&
        typeof item.inputPerMillionUsd === 'number' &&
        Number.isFinite(item.inputPerMillionUsd) &&
        item.inputPerMillionUsd >= 0 &&
        typeof item.outputPerMillionUsd === 'number' &&
        Number.isFinite(item.outputPerMillionUsd) &&
        item.outputPerMillionUsd >= 0
    );
  } catch {
    return [];
  }
}

export function lookupModelPricing(
  provider: AIProviderType,
  model: string,
  options?: {
    overrides?: readonly ModelPricingRate[];
    env?: NodeJS.ProcessEnv;
  }
): ModelPricingRate | null {
  const normalizedModel = model.trim().toLowerCase();
  const candidates = [
    ...(options?.overrides ?? []),
    ...parseEnvPricingOverrides(options?.env),
    ...DEFAULT_PRICING_RATES,
  ];

  // Exact match first, then prefix match
  const exact = candidates.find(
    (r) =>
      r.provider === provider &&
      r.modelPattern.toLowerCase() === normalizedModel
  );
  if (exact) return exact;

  const prefix = candidates.find(
    (r) =>
      r.provider === provider &&
      normalizedModel.startsWith(r.modelPattern.toLowerCase())
  );
  return prefix ?? null;
}

export function calculateAIUsageCost(params: {
  provider: AIProviderType;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  providerReportedCostUsd?: number | null;
  overrides?: readonly ModelPricingRate[];
  env?: NodeJS.ProcessEnv;
}): {
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costSource: AICostSource;
} {
  if (
    typeof params.providerReportedCostUsd === 'number' &&
    Number.isFinite(params.providerReportedCostUsd) &&
    params.providerReportedCostUsd >= 0
  ) {
    return {
      actualCostUsd: Number(params.providerReportedCostUsd.toFixed(6)),
      estimatedCostUsd: null,
      costSource: 'provider_reported',
    };
  }

  if (
    params.inputTokens === null ||
    params.outputTokens === null ||
    !Number.isFinite(params.inputTokens) ||
    !Number.isFinite(params.outputTokens)
  ) {
    return {
      actualCostUsd: null,
      estimatedCostUsd: null,
      costSource: 'unavailable',
    };
  }

  const rate = lookupModelPricing(params.provider, params.model, {
    overrides: params.overrides,
    env: params.env,
  });
  if (!rate) {
    return {
      actualCostUsd: null,
      estimatedCostUsd: null,
      costSource: 'unavailable',
    };
  }

  const rawUsd =
    (Math.max(0, params.inputTokens) / 1_000_000) * rate.inputPerMillionUsd +
    (Math.max(0, params.outputTokens) / 1_000_000) * rate.outputPerMillionUsd;

  return {
    actualCostUsd: null,
    estimatedCostUsd: Number(rawUsd.toFixed(6)),
    costSource: 'estimated_registry',
  };
}
