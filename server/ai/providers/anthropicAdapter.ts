import type {
  AIConnectionTestResult,
  AIProviderCapabilities,
} from '../../../shared/types';
import {
  AIProviderError,
  assertSafeEndpointDns,
  normalizeHttpProviderError,
  redactSecretText,
  resolveEffectiveTimeoutMs,
  validateCustomEndpointUrl,
  type DnsLookupAllFn,
} from './errors';
import type {
  AIProviderAdapter,
  AIRequest,
  AIResponse,
  AIToolCall,
} from './types';

export const ANTHROPIC_DEFAULT_BASE_URL = 'https://api.anthropic.com/v1';

export const ANTHROPIC_CAPABILITIES: AIProviderCapabilities = {
  structuredOutputs: true,
  toolCalling: true,
  streaming: false,
  imageInputs: true,
  webSearchGrounding: false,
  reasoningControl: false,
};

function convertSchemaTypesLower(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(convertSchemaTypesLower);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else {
      out[k] = convertSchemaTypesLower(v);
    }
  }
  return out;
}

export class AnthropicProviderAdapter implements AIProviderAdapter {
  readonly provider = 'anthropic' as const;
  readonly model: string;
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly dnsLookup?: DnsLookupAllFn;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly isCustomBaseUrl: boolean;

  constructor(params: {
    apiKey: string;
    model: string;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
    dnsLookup?: DnsLookupAllFn;
    env?: NodeJS.ProcessEnv;
  }) {
    if (!params.apiKey?.trim()) {
      throw new AIProviderError({
        provider: 'anthropic',
        statusCode: 503,
        code: 'MISSING_API_KEY',
        message:
          'Anthropic API key is required. Configure your key in Settings > AI Providers.',
      });
    }
    this.apiKey = params.apiKey.trim();
    this.model = params.model;
    const rawUrl = (params.baseUrl || ANTHROPIC_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.isCustomBaseUrl = rawUrl !== ANTHROPIC_DEFAULT_BASE_URL;
    this.baseUrl = this.isCustomBaseUrl
      ? validateCustomEndpointUrl(rawUrl, params.env)
      : rawUrl;
    this.fetchImpl = params.fetchImpl ?? fetch;
    this.dnsLookup = params.dnsLookup;
    this.env = params.env;
  }

  getCapabilities(): AIProviderCapabilities {
    return { ...ANTHROPIC_CAPABILITIES };
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const targetModel = request.model || this.model;
    let systemText = request.systemInstruction ?? '';
    if (request.jsonMode) {
      const schemaSuffix = request.jsonSchema
        ? `\n\nRespond with ONLY a valid JSON object matching this schema (no markdown fences or commentary):\n${JSON.stringify(convertSchemaTypesLower(request.jsonSchema))}`
        : '\n\nRespond with ONLY a valid JSON object (no markdown fences or commentary).';
      systemText = `${systemText}${schemaSuffix}`.trim();
    }

    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];
    if (request.messages && request.messages.length > 0) {
      for (const m of request.messages) {
        if (m.role === 'system') continue;
        if (typeof m.content === 'string') {
          messages.push({ role: m.role, content: m.content });
        } else {
          messages.push({
            role: m.role,
            content: m.content.map((part) => {
              if (part.type === 'image_url' && part.imageUrl) {
                const dataUriMatch = part.imageUrl.match(
                  /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/
                );
                if (dataUriMatch) {
                  return {
                    type: 'image',
                    source: {
                      type: 'base64',
                      media_type: dataUriMatch[1],
                      data: dataUriMatch[2],
                    },
                  };
                }
                return {
                  type: 'image',
                  source: { type: 'url', url: part.imageUrl },
                };
              }
              return { type: 'text', text: part.text ?? '' };
            }),
          });
        }
      }
    } else if (request.prompt) {
      messages.push({ role: 'user', content: request.prompt });
    }

    const body: Record<string, unknown> = {
      model: targetModel,
      max_tokens: request.maxTokens ?? 4096,
      messages,
    };
    if (systemText) {
      body.system = systemText;
    }
    if (typeof request.temperature === 'number') {
      body.temperature = request.temperature;
    }
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: convertSchemaTypesLower(t.parameters),
      }));
    }

    const controller = new AbortController();
    const timeoutMs = resolveEffectiveTimeoutMs(request.timeoutMs, 90_000);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (this.isCustomBaseUrl) {
        await assertSafeEndpointDns(this.baseUrl, {
          dnsLookup: this.dnsLookup,
          env: this.env,
        });
      }

      const res = await this.fetchImpl(`${this.baseUrl}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        throw new AIProviderError({
          provider: 'anthropic',
          statusCode: 400,
          code: 'INVALID_ENDPOINT',
          retryable: false,
          message: `Anthropic endpoint returned HTTP ${res.status} redirect. Redirects are blocked for SSRF protection.`,
        });
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw normalizeHttpProviderError({
          provider: 'anthropic',
          status: res.status,
          bodyText: errText,
          model: targetModel,
          apiKey: this.apiKey,
          retryAfterHeader: res.headers.get('retry-after'),
        });
      }

      const data = (await res.json()) as {
        model?: string;
        content?: Array<{
          type: string;
          text?: string;
          name?: string;
          input?: Record<string, unknown>;
        }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };

      const textParts: string[] = [];
      const toolCalls: AIToolCall[] = [];
      for (const block of data.content ?? []) {
        if (block.type === 'text' && typeof block.text === 'string') {
          textParts.push(block.text);
        } else if (block.type === 'tool_use' && block.name) {
          toolCalls.push({
            name: block.name,
            args: block.input ?? {},
          });
        }
      }

      return {
        text: textParts.join('\n').trim(),
        provider: 'anthropic',
        model: data.model || targetModel,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(data.usage
          ? {
              usage: {
                promptTokens: data.usage.input_tokens,
                completionTokens: data.usage.output_tokens,
                totalTokens:
                  (data.usage.input_tokens ?? 0) + (data.usage.output_tokens ?? 0),
              },
            }
          : {}),
      };
    } catch (err) {
      if (err instanceof AIProviderError) throw err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new AIProviderError({
        provider: 'anthropic',
        statusCode: isAbort ? 504 : 502,
        code: isAbort ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        retryable: true,
        message: isAbort
          ? `Anthropic request timed out after ${timeoutMs}ms.`
          : `Anthropic network error: ${redactSecretText(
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
        provider: 'anthropic',
        model: res.model || this.model,
        latencyMs: Date.now() - t0,
        capabilities: this.getCapabilities(),
        message: `Connected to Anthropic (${res.model || this.model}).`,
      };
    } catch (err) {
      const e = err instanceof AIProviderError ? err : null;
      return {
        ok: false,
        provider: 'anthropic',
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
