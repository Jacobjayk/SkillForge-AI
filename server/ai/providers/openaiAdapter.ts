import type {
  AIConnectionTestResult,
  AIProviderCapabilities,
  AIProviderType,
} from '../../../shared/types';
import {
  AIProviderError,
  assertSafeEndpointDns,
  normalizeHttpProviderError,
  redactSecretText,
  validateCustomEndpointUrl,
  type DnsLookupAllFn,
} from './errors';
import type {
  AIProviderAdapter,
  AIRequest,
  AIResponse,
  AIToolCall,
} from './types';

export const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1';

export const OPENAI_CAPABILITIES: AIProviderCapabilities = {
  structuredOutputs: true,
  toolCalling: true,
  streaming: false,
  imageInputs: true,
  webSearchGrounding: false,
  reasoningControl: false,
};

function convertGeminiSchemaTypes(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(convertGeminiSchemaTypes);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else {
      out[k] = convertGeminiSchemaTypes(v);
    }
  }
  return out;
}

export interface OpenAICompatibleAdapterOptions {
  provider?: AIProviderType;
  apiKey?: string;
  model: string;
  baseUrl?: string;
  extraHeaders?: Record<string, string>;
  requireApiKey?: boolean;
  capabilities?: Partial<AIProviderCapabilities>;
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupAllFn;
  env?: NodeJS.ProcessEnv;
}

const KNOWN_VENDOR_URLS = new Set([
  OPENAI_DEFAULT_BASE_URL,
  'https://openrouter.ai/api/v1',
]);

/**
 * Unified OpenAI Chat Completions adapter — powers OpenAI directly,
 * OpenRouter, and OpenAI-compatible custom endpoints (Ollama, vLLM, Groq, etc.).
 */
export class OpenAIProviderAdapter implements AIProviderAdapter {
  readonly provider: AIProviderType;
  readonly model: string;
  readonly baseUrl: string;
  protected readonly apiKey: string;
  protected readonly extraHeaders: Record<string, string>;
  protected readonly capabilities: AIProviderCapabilities;
  protected readonly fetchImpl: typeof fetch;
  protected readonly dnsLookup?: DnsLookupAllFn;
  protected readonly env?: NodeJS.ProcessEnv;
  protected readonly isCustomBaseUrl: boolean;

  constructor(options: OpenAICompatibleAdapterOptions) {
    this.provider = options.provider ?? 'openai';
    this.model = options.model;
    const rawUrl = (options.baseUrl || OPENAI_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.isCustomBaseUrl = !KNOWN_VENDOR_URLS.has(rawUrl);
    this.baseUrl = this.isCustomBaseUrl
      ? validateCustomEndpointUrl(rawUrl, options.env)
      : rawUrl;
    this.apiKey = (options.apiKey ?? '').trim();
    this.extraHeaders = options.extraHeaders ?? {};
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.dnsLookup = options.dnsLookup;
    this.env = options.env;
    this.capabilities = {
      ...OPENAI_CAPABILITIES,
      ...(options.capabilities ?? {}),
    };

    const requireKey = options.requireApiKey ?? this.provider !== 'openai_compatible';
    if (requireKey && !this.apiKey) {
      throw new AIProviderError({
        provider: this.provider,
        statusCode: 503,
        code: 'MISSING_API_KEY',
        message: `${this.provider} API key is required. Configure your key in Settings > AI Providers.`,
      });
    }
  }

  getCapabilities(): AIProviderCapabilities {
    return { ...this.capabilities };
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const caps = this.getCapabilities();
    if (request.requireImageInputs && !caps.imageInputs) {
      throw new AIProviderError({
        provider: this.provider,
        statusCode: 400,
        code: 'UNSUPPORTED_CAPABILITY',
        message: `${this.provider} (${this.model}) does not support image inputs.`,
      });
    }
    if (request.tools && request.tools.length > 0 && !caps.toolCalling) {
      throw new AIProviderError({
        provider: this.provider,
        statusCode: 400,
        code: 'UNSUPPORTED_CAPABILITY',
        message: `${this.provider} (${this.model}) does not support tool calling.`,
      });
    }

    const targetModel = request.model || this.model;
    const messages: Array<Record<string, unknown>> = [];

    let systemText = request.systemInstruction ?? '';
    if (request.jsonMode) {
      const schemaSuffix = request.jsonSchema
        ? `\n\nReturn ONLY a valid JSON object strictly matching this JSON schema:\n${JSON.stringify(convertGeminiSchemaTypes(request.jsonSchema))}`
        : '\n\nReturn ONLY a valid JSON object with no markdown fences or extra prose.';
      systemText = `${systemText}${schemaSuffix}`.trim();
    }
    if (systemText) {
      messages.push({ role: 'system', content: systemText });
    }

    if (request.messages && request.messages.length > 0) {
      for (const msg of request.messages) {
        if (msg.role === 'system') continue;
        if (typeof msg.content === 'string') {
          messages.push({ role: msg.role, content: msg.content });
        } else {
          messages.push({
            role: msg.role,
            content: msg.content.map((part) =>
              part.type === 'image_url' && part.imageUrl
                ? { type: 'image_url', image_url: { url: part.imageUrl } }
                : { type: 'text', text: part.text ?? '' }
            ),
          });
        }
      }
    } else if (request.prompt) {
      messages.push({ role: 'user', content: request.prompt });
    }

    const body: Record<string, unknown> = {
      model: targetModel,
      messages,
    };

    if (request.jsonMode && caps.structuredOutputs) {
      body.response_format = { type: 'json_object' };
    }
    if (typeof request.temperature === 'number') {
      body.temperature = request.temperature;
    }
    if (typeof request.maxTokens === 'number') {
      body.max_tokens = request.maxTokens;
    }
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: convertGeminiSchemaTypes(t.parameters),
        },
      }));
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.extraHeaders,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const controller = new AbortController();
    const timeoutMs = request.timeoutMs ?? 90_000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (this.isCustomBaseUrl) {
        await assertSafeEndpointDns(this.baseUrl, {
          dnsLookup: this.dnsLookup,
          env: this.env,
        });
      }

      const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        throw new AIProviderError({
          provider: this.provider,
          statusCode: 400,
          code: 'INVALID_ENDPOINT',
          retryable: false,
          message: `${this.provider} endpoint returned HTTP ${res.status} redirect. Redirects are blocked for SSRF protection.`,
        });
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw normalizeHttpProviderError({
          provider: this.provider,
          status: res.status,
          bodyText: errText,
          model: targetModel,
          apiKey: this.apiKey,
        });
      }

      const data = (await res.json()) as {
        model?: string;
        choices?: Array<{
          message?: {
            content?: string | null;
            tool_calls?: Array<{
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
          cost?: number;
        };
      };

      const msg = data.choices?.[0]?.message;
      const text = typeof msg?.content === 'string' ? msg.content : '';
      const toolCalls: AIToolCall[] = [];
      for (const tc of msg?.tool_calls ?? []) {
        if (tc.function?.name) {
          let parsedArgs: Record<string, unknown> = {};
          if (typeof tc.function.arguments === 'string') {
            try {
              parsedArgs = JSON.parse(tc.function.arguments) as Record<string, unknown>;
            } catch {
              parsedArgs = {};
            }
          }
          toolCalls.push({ name: tc.function.name, args: parsedArgs });
        }
      }

      return {
        text,
        provider: this.provider,
        model: data.model || targetModel,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(data.usage
          ? {
              usage: {
                promptTokens: data.usage.prompt_tokens,
                completionTokens: data.usage.completion_tokens,
                totalTokens: data.usage.total_tokens,
                ...(typeof data.usage.cost === 'number' && Number.isFinite(data.usage.cost)
                  ? { providerReportedCostUsd: data.usage.cost }
                  : {}),
              },
            }
          : {}),
      };
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new AIProviderError({
        provider: this.provider,
        statusCode: isAbort ? 504 : 502,
        code: isAbort ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        retryable: true,
        message: isAbort
          ? `${this.provider} request timed out after ${timeoutMs}ms.`
          : `${this.provider} network error: ${redactSecretText(
              err instanceof Error ? err.message : String(err),
              [this.apiKey]
            )}`,
        secretsToRedact: [this.apiKey],
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async testConnection(): Promise<AIConnectionTestResult> {
    const t0 = Date.now();
    try {
      const res = await this.generate({
        model: this.model,
        prompt: 'Return the exact JSON object {"status":"ok"} and nothing else.',
        jsonMode: true,
        maxTokens: 32,
        timeoutMs: 20_000,
      });
      return {
        ok: Boolean(res.text.trim()),
        provider: this.provider,
        model: res.model || this.model,
        latencyMs: Date.now() - t0,
        capabilities: this.getCapabilities(),
        message: `Connected to ${this.provider} (${res.model || this.model}).`,
      };
    } catch (err) {
      const e = err instanceof AIProviderError ? err : null;
      return {
        ok: false,
        provider: this.provider,
        model: this.model,
        latencyMs: Date.now() - t0,
        capabilities: this.getCapabilities(),
        message: redactSecretText(
          err instanceof Error ? err.message : 'Connection test failed.',
          [this.apiKey]
        ),
        errorCode: e?.code ?? 'UPSTREAM_ERROR',
      };
    }
  }
}
