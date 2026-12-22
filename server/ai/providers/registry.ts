import type {
  AIProviderCapabilities,
  AIProviderCatalogEntry,
  AIProviderType,
  AIUsageFundingSource,
  AIUsageStatus,
} from '../../../shared/types';
import { calculateAIUsageCost } from '../pricingRegistry';
import { getActiveAIContext, getActiveAIUsageHooks } from '../runtimeContext';
import { recordProviderRateLimitBackoff } from '../usageGuardrails';
import type { GeminiClientLike } from '../validation';
import {
  ANTHROPIC_CAPABILITIES,
  ANTHROPIC_DEFAULT_BASE_URL,
  AnthropicProviderAdapter,
} from './anthropicAdapter';
import {
  AIProviderError,
  assertSafeEndpointDns,
  redactSecretText,
  validateCustomEndpointUrl,
} from './errors';
import { GEMINI_CAPABILITIES, GeminiProviderAdapter } from './geminiAdapter';
import {
  OPENAI_CAPABILITIES,
  OPENAI_DEFAULT_BASE_URL,
  OpenAIProviderAdapter,
} from './openaiAdapter';
import {
  OPENAI_COMPATIBLE_CAPABILITIES,
  OpenAICompatibleProviderAdapter,
} from './openaiCompatibleAdapter';
import {
  OPENROUTER_CAPABILITIES,
  OPENROUTER_DEFAULT_BASE_URL,
  OpenRouterProviderAdapter,
} from './openrouterAdapter';
import type {
  AIProviderAdapter,
  AIRequest,
  AIToolDefinition,
  ResolvedProviderConfig,
} from './types';

export const PROVIDER_CATALOG: readonly AIProviderCatalogEntry[] = [
  {
    provider: 'gemini',
    label: 'Google Gemini',
    description:
      'Google AI Studio / Gemini models with native structured outputs, tool calling, and Google Search grounding.',
    requiresApiKey: true,
    supportsCustomEndpoint: false,
    defaultModel: 'gemini-3.1-flash-lite',
    capabilities: { ...GEMINI_CAPABILITIES, contextWindowTokens: 1_048_576 },
    models: [
      {
        id: 'gemini-3.1-flash-lite',
        label: 'Gemini 3.1 Flash Lite',
        description: 'Fast, cost-effective default for interactive learning & assessments.',
        capabilities: { ...GEMINI_CAPABILITIES, contextWindowTokens: 1_048_576 },
      },
      {
        id: 'gemini-2.5-flash',
        label: 'Gemini 2.5 Flash',
        description: 'Balanced speed and reasoning depth with grounding support.',
        capabilities: { ...GEMINI_CAPABILITIES, contextWindowTokens: 1_048_576 },
      },
      {
        id: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        description: 'Deep reasoning for complex curricula and rubric grading.',
        capabilities: { ...GEMINI_CAPABILITIES, contextWindowTokens: 1_048_576 },
      },
    ],
  },
  {
    provider: 'openai',
    label: 'OpenAI',
    description:
      'OpenAI Chat Completions API with JSON mode, function calling, and vision models.',
    requiresApiKey: true,
    supportsCustomEndpoint: true,
    defaultBaseUrl: OPENAI_DEFAULT_BASE_URL,
    defaultModel: 'gpt-4o-mini',
    capabilities: { ...OPENAI_CAPABILITIES, contextWindowTokens: 128_000 },
    models: [
      {
        id: 'gpt-4o-mini',
        label: 'GPT-4o mini',
        description: 'Fast, economical model for tutoring, practice, and JSON outputs.',
        capabilities: { ...OPENAI_CAPABILITIES, contextWindowTokens: 128_000 },
      },
      {
        id: 'gpt-4o',
        label: 'GPT-4o',
        description: 'High-accuracy multimodal flagship model.',
        capabilities: { ...OPENAI_CAPABILITIES, contextWindowTokens: 128_000 },
      },
      {
        id: 'gpt-4.1',
        label: 'GPT-4.1',
        description: 'Strong instruction following and technical curriculum authoring.',
        capabilities: { ...OPENAI_CAPABILITIES, contextWindowTokens: 1_047_576 },
      },
    ],
  },
  {
    provider: 'anthropic',
    label: 'Anthropic',
    description:
      'Anthropic Messages API (Claude) with strong pedagogy, Socratic tutoring, and tool use.',
    requiresApiKey: true,
    supportsCustomEndpoint: true,
    defaultBaseUrl: ANTHROPIC_DEFAULT_BASE_URL,
    defaultModel: 'claude-3-5-haiku-latest',
    capabilities: { ...ANTHROPIC_CAPABILITIES, contextWindowTokens: 200_000 },
    models: [
      {
        id: 'claude-3-5-haiku-latest',
        label: 'Claude 3.5 Haiku',
        description: 'Low-latency model for fast interactive practice and hints.',
        capabilities: {
          ...ANTHROPIC_CAPABILITIES,
          reasoningControl: false,
          contextWindowTokens: 200_000,
        },
      },
      {
        id: 'claude-3-5-sonnet-latest',
        label: 'Claude 3.5 Sonnet',
        description: 'High-precision reasoning for curriculum design and rubric evaluation.',
        capabilities: { ...ANTHROPIC_CAPABILITIES, contextWindowTokens: 200_000 },
      },
      {
        id: 'claude-sonnet-4-20250514',
        label: 'Claude Sonnet 4',
        description: 'Frontier reasoning and deep instructional authoring.',
        capabilities: { ...ANTHROPIC_CAPABILITIES, contextWindowTokens: 200_000 },
      },
    ],
  },
  {
    provider: 'openrouter',
    label: 'OpenRouter',
    description:
      'Unified multi-model router giving access to OpenAI, Anthropic, Google, Meta, and DeepSeek models with one API key.',
    requiresApiKey: true,
    supportsCustomEndpoint: true,
    defaultBaseUrl: OPENROUTER_DEFAULT_BASE_URL,
    defaultModel: 'openai/gpt-4o-mini',
    capabilities: { ...OPENROUTER_CAPABILITIES, contextWindowTokens: 128_000 },
    models: [
      {
        id: 'openai/gpt-4o-mini',
        label: 'OpenAI GPT-4o mini (via OpenRouter)',
        description: 'Fast JSON and tutoring via OpenRouter.',
        capabilities: {
          ...OPENROUTER_CAPABILITIES,
          imageInputs: true,
          contextWindowTokens: 128_000,
        },
      },
      {
        id: 'anthropic/claude-3.5-sonnet',
        label: 'Claude 3.5 Sonnet (via OpenRouter)',
        description: 'High-rigor Socratic tutoring and evaluation.',
        capabilities: {
          ...OPENROUTER_CAPABILITIES,
          imageInputs: true,
          contextWindowTokens: 200_000,
        },
      },
      {
        id: 'google/gemini-2.5-flash',
        label: 'Gemini 2.5 Flash (via OpenRouter)',
        description: 'Fast Gemini access through OpenRouter billing.',
        capabilities: {
          ...OPENROUTER_CAPABILITIES,
          imageInputs: true,
          contextWindowTokens: 1_048_576,
        },
      },
    ],
  },
  {
    provider: 'openai_compatible',
    label: 'OpenAI-Compatible Custom Endpoint',
    description:
      'Connect any OpenAI-compatible server (Ollama, LM Studio, vLLM, Groq, Together, LiteLLM, Azure OpenAI proxy).',
    requiresApiKey: false,
    supportsCustomEndpoint: true,
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'llama3.1:8b',
    capabilities: { ...OPENAI_COMPATIBLE_CAPABILITIES, contextWindowTokens: 32_768 },
    models: [
      {
        id: 'llama3.1:8b',
        label: 'Llama 3.1 8B (Ollama / Local)',
        description: 'Local open-weights model via Ollama or vLLM.',
        capabilities: { ...OPENAI_COMPATIBLE_CAPABILITIES, contextWindowTokens: 32_768 },
      },
      {
        id: 'qwen2.5:14b',
        label: 'Qwen 2.5 14B (Ollama / Local)',
        description: 'Strong structured JSON & technical reasoning locally.',
        capabilities: { ...OPENAI_COMPATIBLE_CAPABILITIES, contextWindowTokens: 32_768 },
      },
    ],
  },
];

export function getProviderCatalogEntry(
  provider: AIProviderType
): AIProviderCatalogEntry {
  const found = PROVIDER_CATALOG.find((e) => e.provider === provider);
  if (!found) {
    throw new AIProviderError({
      statusCode: 400,
      code: 'PROVIDER_NOT_CONFIGURED',
      message: `Unsupported AI provider "${provider}".`,
    });
  }
  return found;
}

export function getCapabilitiesForProvider(
  provider: AIProviderType,
  model?: string
): AIProviderCapabilities {
  const entry = getProviderCatalogEntry(provider);
  const preset = model
    ? entry.models.find((m) => m.id === model)
    : undefined;
  const base: AIProviderCapabilities = {
    ...(preset?.capabilities ?? entry.capabilities),
  };

  if (!model || preset) {
    return base;
  }

  // Honest model-specific capability tightening for custom / non-preset model IDs.
  // Never advertise capabilities that the model family is known not to support.
  const lower = model.toLowerCase();

  // Embedding, TTS, moderation, or image-gen-only models cannot produce chat or structured JSON
  if (
    lower.includes('embedding') ||
    lower.includes('whisper') ||
    lower.includes('tts') ||
    lower.includes('dall-e') ||
    lower.includes('moderation')
  ) {
    return {
      structuredOutputs: false,
      toolCalling: false,
      streaming: false,
      imageInputs: false,
      webSearchGrounding: false,
      reasoningControl: false,
      contextWindowTokens: 8_192,
    };
  }

  // Legacy small-context or non-JSON models (e.g. gpt-3.5-turbo-instruct, text-davinci, tiny local models)
  if (
    lower.includes('instruct') ||
    lower.includes('davinci') ||
    lower.includes('babbage') ||
    lower.includes('no-json')
  ) {
    return {
      ...base,
      structuredOutputs: false,
      toolCalling: false,
      imageInputs: false,
      reasoningControl: false,
      contextWindowTokens: 4_096,
    };
  }

  if (lower.includes('gpt-3.5')) {
    return {
      ...base,
      imageInputs: false,
      reasoningControl: false,
      contextWindowTokens: 16_385,
    };
  }

  // Open-weights / text-only models on OpenRouter or custom endpoints
  if (
    lower.includes('llama') ||
    lower.includes('mistral') ||
    lower.includes('mixtral') ||
    lower.includes('deepseek') ||
    lower.includes('qwen')
  ) {
    const isVision = lower.includes('vision') || lower.includes('-vl');
    return {
      ...base,
      imageInputs: isVision,
      reasoningControl: false,
      contextWindowTokens: lower.includes('deepseek') ? 64_000 : 32_768,
    };
  }

  return base;
}

export function createProviderAdapter(
  config: ResolvedProviderConfig,
  options?: {
    fetchImpl?: typeof fetch;
    dnsLookup?: import('./errors').DnsLookupAllFn;
    env?: NodeJS.ProcessEnv;
  }
): AIProviderAdapter {
  switch (config.provider) {
    case 'gemini':
      return new GeminiProviderAdapter({
        apiKey: config.apiKey ?? '',
        model: config.model,
      });
    case 'openai':
      return new OpenAIProviderAdapter({
        provider: 'openai',
        apiKey: config.apiKey ?? '',
        model: config.model,
        baseUrl: config.baseUrl || OPENAI_DEFAULT_BASE_URL,
        fetchImpl: options?.fetchImpl,
        dnsLookup: options?.dnsLookup,
        env: options?.env,
      });
    case 'anthropic':
      return new AnthropicProviderAdapter({
        apiKey: config.apiKey ?? '',
        model: config.model,
        baseUrl: config.baseUrl || ANTHROPIC_DEFAULT_BASE_URL,
        fetchImpl: options?.fetchImpl,
        dnsLookup: options?.dnsLookup,
        env: options?.env,
      });
    case 'openrouter':
      return new OpenRouterProviderAdapter({
        apiKey: config.apiKey ?? '',
        model: config.model,
        baseUrl: config.baseUrl || OPENROUTER_DEFAULT_BASE_URL,
        fetchImpl: options?.fetchImpl,
        dnsLookup: options?.dnsLookup,
        env: options?.env,
      });
    case 'openai_compatible':
      if (!config.baseUrl?.trim()) {
        throw new AIProviderError({
          provider: 'openai_compatible',
          statusCode: 400,
          code: 'INVALID_ENDPOINT',
          message:
            'A baseUrl is required for OpenAI-compatible custom endpoints.',
        });
      }
      return new OpenAICompatibleProviderAdapter({
        apiKey: config.apiKey,
        model: config.model,
        baseUrl: config.baseUrl,
        fetchImpl: options?.fetchImpl,
        dnsLookup: options?.dnsLookup,
        env: options?.env,
      });
  }
}

export interface CompatGenerateContentResult {
  text?: string;
  functionCalls?: Array<{ name?: string; args?: Record<string, unknown> }>;
  candidates?: Array<{
    groundingMetadata?: {
      groundingChunks?: Array<{
        web?: { uri?: string; title?: string };
      }>;
    };
  }>;
}

/**
 * Bridges any AIProviderAdapter into the `client.models.generateContent(...)`
 * interface used by all 11 SkillForge AI services, translating Gemini-style
 * configs (systemInstruction, responseMimeType, responseSchema, tools) into
 * normalized AIRequest calls and normalizing responses back.
 */
export function createCompatClientFromAdapter(
  adapter: AIProviderAdapter,
  options?: { fundingSource?: AIUsageFundingSource }
): GeminiClientLike & {
  readonly activeProvider: AIProviderType;
  readonly activeModel: string;
  readonly isFallbackChain: boolean;
  readonly capabilities: AIProviderCapabilities;
  models: {
    generateContent: (
      params: Record<string, unknown>
    ) => Promise<CompatGenerateContentResult>;
  };
} {
  return {
    activeProvider: adapter.provider,
    activeModel: adapter.model,
    isFallbackChain: Boolean(
      (adapter as { isFallbackChain?: boolean }).isFallbackChain
    ),
    capabilities: adapter.getCapabilities(),
    models: {
      generateContent: async (
        rawParams: Record<string, unknown>
      ): Promise<CompatGenerateContentResult> => {
        const cfg = (rawParams.config ?? {}) as Record<string, unknown>;
        const rawTools = Array.isArray(cfg.tools)
          ? (cfg.tools as Record<string, unknown>[])
          : [];

        const enableWebSearch = rawTools.some((t) => 'googleSearch' in t);
        const functionDeclarations: AIToolDefinition[] = [];
        for (const t of rawTools) {
          if (Array.isArray(t.functionDeclarations)) {
            for (const fn of t.functionDeclarations as Array<Record<string, unknown>>) {
              if (typeof fn.name === 'string') {
                functionDeclarations.push({
                  name: fn.name,
                  description:
                    typeof fn.description === 'string' ? fn.description : '',
                  parameters: (fn.parameters ?? { type: 'object', properties: {} }) as Record<
                    string,
                    unknown
                  >,
                });
              }
            }
          }
        }

        const caps = adapter.getCapabilities();
        if (enableWebSearch && !caps.webSearchGrounding && functionDeclarations.length === 0) {
          throw new AIProviderError({
            provider: adapter.provider,
            statusCode: 400,
            code: 'UNSUPPORTED_CAPABILITY',
            message: `${adapter.provider} (${adapter.model}) does not support native web search grounding.`,
          });
        }

        const thinkingRaw = (cfg.thinkingConfig as { thinkingLevel?: unknown } | undefined)
          ?.thinkingLevel;
        const thinkingLevel =
          typeof thinkingRaw === 'string' && thinkingRaw.toLowerCase().includes('low')
            ? 'low'
            : typeof thinkingRaw === 'string' && thinkingRaw.toLowerCase().includes('high')
              ? 'high'
              : 'medium';

        // Always honor the user's configured BYOK model when using a non-Gemini adapter
        // or when the user explicitly configured a Gemini BYOK model.
        const req: AIRequest = {
          model: adapter.model,
          systemInstruction:
            typeof cfg.systemInstruction === 'string'
              ? cfg.systemInstruction
              : undefined,
          prompt:
            typeof rawParams.contents === 'string'
              ? rawParams.contents
              : JSON.stringify(rawParams.contents ?? ''),
          jsonMode: cfg.responseMimeType === 'application/json',
          jsonSchema:
            cfg.responseSchema && typeof cfg.responseSchema === 'object'
              ? (cfg.responseSchema as Record<string, unknown>)
              : undefined,
          tools: functionDeclarations.length > 0 ? functionDeclarations : undefined,
          enableWebSearch: enableWebSearch && caps.webSearchGrounding,
          thinkingLevel,
          maxTokens:
            typeof cfg.maxOutputTokens === 'number' && Number.isFinite(cfg.maxOutputTokens)
              ? cfg.maxOutputTokens
              : undefined,
          timeoutMs:
            typeof cfg.timeoutMs === 'number' && Number.isFinite(cfg.timeoutMs) && cfg.timeoutMs > 0
              ? cfg.timeoutMs
              : undefined,
        };

        const usageHooks = getActiveAIUsageHooks();
        const t0 = Date.now();
        let releaseSlot: (() => void | Promise<void>) | null = null;

        try {
          if (usageHooks) {
            releaseSlot = await usageHooks.acquireGuardrail();
          }

          const res = await adapter.generate(req);
          const latencyMs = Date.now() - t0;

          if (usageHooks) {
            const inputTokens =
              typeof res.usage?.promptTokens === 'number' &&
              Number.isFinite(res.usage.promptTokens)
                ? res.usage.promptTokens
                : null;
            const outputTokens =
              typeof res.usage?.completionTokens === 'number' &&
              Number.isFinite(res.usage.completionTokens)
                ? res.usage.completionTokens
                : null;
            const totalTokens =
              typeof res.usage?.totalTokens === 'number' &&
              Number.isFinite(res.usage.totalTokens)
                ? res.usage.totalTokens
                : inputTokens !== null && outputTokens !== null
                  ? inputTokens + outputTokens
                  : null;
            const tokenUsageReported =
              inputTokens !== null ||
              outputTokens !== null ||
              totalTokens !== null;
            const actualProvider = res.provider || adapter.provider;
            const actualModel = res.model || adapter.model;
            const cost = calculateAIUsageCost({
              provider: actualProvider,
              model: actualModel,
              inputTokens,
              outputTokens,
              providerReportedCostUsd: res.usage?.providerReportedCostUsd ?? null,
            });
            await usageHooks
              .recordUsage({
                provider: actualProvider,
                model: actualModel,
                taskType: usageHooks.taskType,
                status: 'success',
                fundingSource:
                  res.actualFundingSource ??
                  options?.fundingSource ??
                  usageHooks.fundingSource ??
                  'unknown',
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
                ...(res.fallbackMeta
                  ? {
                      requestedProvider: res.fallbackMeta.requestedProvider,
                      requestedModel: res.fallbackMeta.requestedModel,
                      fallbackUsed: res.fallbackMeta.fallbackUsed,
                      fallbackReason: res.fallbackMeta.fallbackReason,
                      attemptNumber: res.fallbackMeta.attemptNumber,
                      ambiguousOutcome: res.fallbackMeta.ambiguousOutcome ?? false,
                    }
                  : {}),
              })
              .catch(() => {
                // Usage telemetry persistence must never break a completed response
              });
          }

          return {
            text: res.text,
            ...(res.toolCalls && res.toolCalls.length > 0
              ? { functionCalls: res.toolCalls }
              : {}),
            ...(res.citations && res.citations.length > 0
              ? {
                  candidates: [
                    {
                      groundingMetadata: {
                        groundingChunks: res.citations.map((c) => ({
                          web: { uri: c.uri, title: c.title },
                        })),
                      },
                    },
                  ],
                }
              : {}),
          };
        } catch (err) {
          const latencyMs = Date.now() - t0;
          if (err instanceof AIProviderError && err.code === 'RATE_LIMITED') {
            const ctxUserId = getActiveAIContext()?.userId;
            if (ctxUserId) {
              recordProviderRateLimitBackoff(ctxUserId, err.retryAfterMs ?? 5_000);
            }
          }
          if (usageHooks) {
            const code =
              err instanceof AIProviderError ? err.code : 'UPSTREAM_ERROR';
            const status: AIUsageStatus =
              code === 'QUOTA_EXCEEDED'
                ? 'quota_exceeded'
                : code === 'RATE_LIMITED'
                  ? 'rate_limited'
                  : code === 'TIMEOUT'
                    ? 'timeout'
                    : 'error';
            const summary = redactSecretText(
              err instanceof Error ? err.message : String(err)
            ).slice(0, 240);
            await usageHooks
              .recordUsage({
                provider: adapter.provider,
                model: adapter.model,
                taskType: usageHooks.taskType,
                status,
                fundingSource:
                  options?.fundingSource ??
                  usageHooks.fundingSource ??
                  'unknown',
                inputTokens: null,
                outputTokens: null,
                totalTokens: null,
                tokenUsageReported: false,
                latencyMs,
                estimatedCostUsd: null,
                actualCostUsd: null,
                costSource: 'unavailable',
                errorCode: code,
                errorSummary: summary,
                ...(code === 'TIMEOUT' ? { ambiguousOutcome: true } : {}),
              })
              .catch(() => {
                // Best-effort error telemetry
              });
          }
          throw err;
        } finally {
          if (releaseSlot) {
            await Promise.resolve(releaseSlot()).catch(() => undefined);
          }
        }
      },
    },
  };
}

export interface DiscoveredProviderModel {
  id: string;
  label: string;
}

/**
 * Fetches available models directly from the configured provider endpoint
 * with full SSRF validation, DNS rebinding protection, manual redirect rejection,
 * and secret redaction.
 */
export async function fetchProviderModels(params: {
  provider: AIProviderType;
  apiKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  dnsLookup?: import('./errors').DnsLookupAllFn;
  env?: NodeJS.ProcessEnv;
}): Promise<{
  models: DiscoveredProviderModel[];
  source: 'live_endpoint';
}> {
  const fetchFn = params.fetchImpl ?? fetch;
  const env = params.env ?? process.env;
  const apiKey = params.apiKey?.trim() || '';

  let url = '';
  const headers: Record<string, string> = { Accept: 'application/json' };

  if (params.provider === 'gemini') {
    if (!apiKey) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'MISSING_API_KEY',
        provider: 'gemini',
        message: 'Provide a Gemini API key to load available models.',
      });
    }
    url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`;
  } else if (params.provider === 'anthropic') {
    if (!apiKey) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'MISSING_API_KEY',
        provider: 'anthropic',
        message: 'Provide an Anthropic API key to load available models.',
      });
    }
    const base = (params.baseUrl?.trim() || ANTHROPIC_DEFAULT_BASE_URL).replace(/\/+$/, '');
    if (params.baseUrl?.trim()) {
      validateCustomEndpointUrl(base, env);
      await assertSafeEndpointDns(base, { env, dnsLookup: params.dnsLookup });
    }
    url = `${base}/v1/models`;
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    const defaultBase =
      params.provider === 'openai'
        ? OPENAI_DEFAULT_BASE_URL
        : params.provider === 'openrouter'
          ? OPENROUTER_DEFAULT_BASE_URL
          : '';
    const base = (params.baseUrl?.trim() || defaultBase).replace(/\/+$/, '');
    if (!base) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'INVALID_ENDPOINT',
        provider: params.provider,
        message: 'Provide a Custom Base URL before loading models.',
      });
    }
    if (params.provider === 'openai_compatible' || params.baseUrl?.trim()) {
      validateCustomEndpointUrl(base, env);
      await assertSafeEndpointDns(base, { env, dnsLookup: params.dnsLookup });
    }
    url = base.endsWith('/models') ? base : `${base}/models`;
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const resp = await fetchFn(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: controller.signal,
    });

    if (resp.status >= 300 && resp.status < 400) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'INVALID_ENDPOINT',
        provider: params.provider,
        message: 'Endpoint returned an HTTP redirect, which is blocked for SSRF protection.',
      });
    }

    const rawText = await resp.text();
    if (!resp.ok) {
      throw new AIProviderError({
        statusCode: resp.status === 401 || resp.status === 403 ? resp.status : 502,
        code: resp.status === 401 || resp.status === 403 ? 'INVALID_API_KEY' : 'UPSTREAM_ERROR',
        provider: params.provider,
        message: redactSecretText(
          `Failed to load models from ${params.provider} (HTTP ${resp.status}): ${rawText.slice(0, 220)}`
        ),
      });
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new AIProviderError({
        statusCode: 502,
        code: 'INVALID_JSON',
        provider: params.provider,
        message: 'Models endpoint returned non-JSON output.',
      });
    }

    const rawList = Array.isArray(parsed.data)
      ? parsed.data
      : Array.isArray(parsed.models)
        ? parsed.models
        : [];

    const seen = new Set<string>();
    const models: DiscoveredProviderModel[] = [];

    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;

      if (params.provider === 'gemini') {
        const methods = Array.isArray(obj.supportedGenerationMethods)
          ? (obj.supportedGenerationMethods as string[])
          : [];
        if (methods.length > 0 && !methods.includes('generateContent')) continue;
        const rawName = String(obj.name ?? '').replace(/^models\//, '').trim();
        if (!rawName || seen.has(rawName)) continue;
        seen.add(rawName);
        models.push({
          id: rawName,
          label: String(obj.displayName || rawName),
        });
      } else {
        const id = String(obj.id ?? obj.name ?? '').trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const label =
          typeof obj.display_name === 'string' && obj.display_name.trim()
            ? obj.display_name.trim()
            : typeof obj.name === 'string' && obj.name.trim() && obj.name !== id
              ? `${obj.name.trim()} (${id})`
              : id;
        models.push({ id, label });
      }
    }

    models.sort((a, b) => a.id.localeCompare(b.id));
    return { models, source: 'live_endpoint' };
  } catch (err) {
    if (err instanceof AIProviderError) throw err;
    throw new AIProviderError({
      statusCode: 502,
      code: 'UPSTREAM_ERROR',
      provider: params.provider,
      message: redactSecretText(
        err instanceof Error
          ? `Could not load models: ${err.message}`
          : 'Could not load models from endpoint.'
      ),
    });
  } finally {
    clearTimeout(timer);
  }
}
