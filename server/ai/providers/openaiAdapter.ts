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
      stream: false,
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
    const timeoutMs = resolveEffectiveTimeoutMs(request.timeoutMs, 90_000);
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      if (this.isCustomBaseUrl) {
        await assertSafeEndpointDns(this.baseUrl, {
          dnsLookup: this.dnsLookup,
          env: this.env,
        });
      }

      let res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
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

      // Self-healing gateway compatibility loop (max 3 adjustments):
      // 1. Strict `response_format: { type: 'json_object' }` rejections on Groq / open-weight
      //    reasoning models ("Failed to generate/validate JSON", `failed_generation`, etc.) ->
      //    drop `response_format` and let `safeJsonParse` + Zod normalize the response.
      // 2. Upstream router quality-validation filters (e.g. Omniroute rejecting valid educational
      //    prose containing `forbidden substring "rate limit"` with HTTP 400 or 502) ->
      //    instruct the model to avoid that exact phrase and retry transparently.
      // 3. HTTP 413 TPM payload+max_tokens rejections (e.g. Groq on-demand 8000 TPM limit when
      //    `prompt_tokens + max_tokens` exceeds the ceiling) -> shrink `max_tokens` to fit cleanly.
      const workingBody: Record<string, unknown> = {
        ...body,
        messages: [...messages],
      };
      const avoidedSubstrings = new Set<string>();
      for (let healAttempt = 0; healAttempt < 3 && !res.ok; healAttempt++) {
        if (res.status !== 400 && res.status !== 413 && res.status !== 502) break;
        const errText = await res.text().catch(() => '');

        const isJsonModeRejection =
          res.status === 400 &&
          Boolean(workingBody.response_format) &&
          /failed to (?:generate|validate) json|json_validate_failed|failed_generation|response_format|json_schema|json_object|structured output|must contain the word.*json/i.test(
            errText
          );

        const forbiddenMatch = errText.match(
          /forbidden substring\s+\\?"([^"\\]+)\\?"/i
        );
        const forbiddenPhrase = forbiddenMatch?.[1]?.trim();

        let healed413 = false;
        if (res.status === 413) {
          const tpmMatch = errText.match(/limit\s+(\d+)[\s\S]*?requested\s+(\d+)/i);
          if (tpmMatch) {
            const limit = Number(tpmMatch[1]);
            const requested = Number(tpmMatch[2]);
            if (typeof workingBody.max_tokens === 'number' && requested > limit) {
              const excess = requested - limit;
              const nextMax = Math.max(
                1024,
                Math.floor(workingBody.max_tokens - excess - 256)
              );
              if (nextMax < workingBody.max_tokens) {
                workingBody.max_tokens = nextMax;
                healed413 = true;
              }
            } else if (workingBody.max_tokens === undefined && limit >= 2048) {
              workingBody.max_tokens = Math.max(1024, Math.floor(limit * 0.55));
              healed413 = true;
            }
          } else if (
            typeof workingBody.max_tokens === 'number' &&
            workingBody.max_tokens > 2048
          ) {
            workingBody.max_tokens = Math.max(
              2048,
              Math.floor(workingBody.max_tokens * 0.5)
            );
            healed413 = true;
          }
        }

        if (!isJsonModeRejection && !forbiddenPhrase && !healed413) {
          throw normalizeHttpProviderError({
            provider: this.provider,
            status: res.status,
            bodyText: errText,
            model: targetModel,
            apiKey: this.apiKey,
            retryAfterHeader: res.headers.get('retry-after'),
          });
        }

        if (isJsonModeRejection) {
          delete workingBody.response_format;
        }
        if (forbiddenPhrase && !avoidedSubstrings.has(forbiddenPhrase.toLowerCase())) {
          avoidedSubstrings.add(forbiddenPhrase.toLowerCase());
          const avoidList = Array.from(avoidedSubstrings)
            .map((p) => `"${p}"`)
            .join(', ');
          workingBody.messages = [
            ...(workingBody.messages as Array<Record<string, unknown>>),
            {
              role: 'system',
              content: `IMPORTANT: Do NOT write the exact phrase ${avoidList} anywhere in your response (use an alternative phrase like "request throttling" or "quota control" instead).`,
            },
          ];
        }

        res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(workingBody),
          redirect: 'manual',
          signal: controller.signal,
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
          retryAfterHeader: res.headers.get('retry-after'),
        });
      }

      const rawText = await res.text();
      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const trimmedRaw = rawText.trim();

      // Some OpenAI-compatible routers/combos (e.g. Omniroute) reply with SSE
      // (`data: {...}\n\ndata: [DONE]`) even when `stream: false` is sent.
      if (
        contentType.includes('text/event-stream') ||
        trimmedRaw.startsWith('data:')
      ) {
        let assembledText = '';
        let resolvedModel = targetModel;
        let usage: AIResponse['usage'] | undefined;
        let sawDone = false;
        let sawFinishReason = false;
        let parsedFrameCount = 0;
        let malformedFrameCount = 0;
        const toolCallMap = new Map<
          number,
          { name: string; argsText: string }
        >();

        for (const line of rawText.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(':')) continue;
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload) continue;
          if (payload === '[DONE]') {
            sawDone = true;
            break;
          }
          let chunk: {
            error?: { message?: string; type?: string; code?: string };
            model?: string;
            choices?: Array<{
              finish_reason?: string | null;
              delta?: {
                content?: string | null;
                tool_calls?: Array<{
                  index?: number;
                  function?: { name?: string; arguments?: string };
                }>;
              };
              message?: { content?: string | null };
            }>;
            usage?: {
              prompt_tokens?: number;
              completion_tokens?: number;
              total_tokens?: number;
              cost?: number;
            };
          };
          try {
            chunk = JSON.parse(payload);
          } catch {
            malformedFrameCount++;
            continue;
          }

          if (chunk.error) {
            throw new AIProviderError({
              provider: this.provider,
              statusCode: 502,
              code: 'UPSTREAM_ERROR',
              retryable: true,
              message: redactSecretText(
                `${this.provider} stream error: ${chunk.error.message || chunk.error.code || 'Upstream provider error'}`,
                [this.apiKey]
              ),
              secretsToRedact: [this.apiKey],
            });
          }

          parsedFrameCount++;
          if (chunk.model) resolvedModel = chunk.model;
          const choice = chunk.choices?.[0];
          if (choice?.finish_reason) {
            sawFinishReason = true;
          }
          if (typeof choice?.delta?.content === 'string') {
            assembledText += choice.delta.content;
          } else if (typeof choice?.message?.content === 'string') {
            assembledText += choice.message.content;
          }
          if (Array.isArray(choice?.delta?.tool_calls)) {
            for (const tc of choice.delta.tool_calls) {
              const idx = tc.index ?? 0;
              const entry = toolCallMap.get(idx) ?? { name: '', argsText: '' };
              if (tc.function?.name) entry.name += tc.function.name;
              if (tc.function?.arguments) entry.argsText += tc.function.arguments;
              toolCallMap.set(idx, entry);
            }
          }
          if (chunk.usage) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens,
              completionTokens: chunk.usage.completion_tokens,
              totalTokens: chunk.usage.total_tokens,
              ...(typeof chunk.usage.cost === 'number' &&
              Number.isFinite(chunk.usage.cost)
                ? { providerReportedCostUsd: chunk.usage.cost }
                : {}),
            };
          }
        }

        if (parsedFrameCount === 0) {
          throw new AIProviderError({
            provider: this.provider,
            statusCode: 502,
            code: malformedFrameCount > 0 ? 'INVALID_JSON' : 'EMPTY_RESPONSE',
            retryable: true,
            message:
              malformedFrameCount > 0
                ? `${this.provider} returned malformed SSE frames that could not be parsed as JSON.`
                : `${this.provider} returned an empty SSE stream.`,
          });
        }

        if (!sawDone && !sawFinishReason) {
          throw new AIProviderError({
            provider: this.provider,
            statusCode: 502,
            code: 'UPSTREAM_ERROR',
            retryable: true,
            message: `${this.provider} SSE stream terminated early without [DONE] or finish_reason (partial response rejected).`,
          });
        }

        const toolCalls: AIToolCall[] = Array.from(toolCallMap.values())
          .filter((tc) => tc.name)
          .map((tc) => {
            let parsedArgs: Record<string, unknown> = {};
            try {
              parsedArgs = JSON.parse(tc.argsText || '{}') as Record<
                string,
                unknown
              >;
            } catch {
              parsedArgs = {};
            }
            return { name: tc.name, args: parsedArgs };
          });

        if (!assembledText.trim() && toolCalls.length === 0) {
          throw new AIProviderError({
            provider: this.provider,
            statusCode: 502,
            code: 'EMPTY_RESPONSE',
            retryable: true,
            message: `${this.provider} SSE stream completed with empty content.`,
          });
        }

        return {
          text: assembledText,
          provider: this.provider,
          model: resolvedModel,
          ...(toolCalls.length > 0 ? { toolCalls } : {}),
          ...(usage ? { usage } : {}),
        };
      }

      const data = JSON.parse(rawText) as {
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
        maxTokens: 256,
        timeoutMs: 20_000,
      });
      const stripped = res.text
        .trim()
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      let jsonVerified = false;
      try {
        const parsed = JSON.parse(stripped) as { status?: unknown };
        jsonVerified =
          typeof parsed === 'object' &&
          parsed !== null &&
          String(parsed.status ?? '').toLowerCase() === 'ok';
      } catch {
        jsonVerified = false;
      }

      if (!jsonVerified) {
        return {
          ok: false,
          provider: this.provider,
          model: res.model || this.model,
          latencyMs: Date.now() - t0,
          capabilities: this.getCapabilities(),
          message: `Endpoint responded, but did not return valid {"status":"ok"} JSON (received: "${stripped.slice(0, 80)}"). Structured outputs may be unreliable on this model.`,
          errorCode: 'INVALID_JSON',
        };
      }

      const isInsecurePublicHttp =
        this.baseUrl.startsWith('http://') &&
        !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(this.baseUrl);
      const securityNote = isInsecurePublicHttp
        ? ' Warning: endpoint uses unencrypted HTTP on a non-loopback address — use HTTPS before sending real keys or sensitive data.'
        : '';

      return {
        ok: true,
        provider: this.provider,
        model: res.model || this.model,
        latencyMs: Date.now() - t0,
        capabilities: this.getCapabilities(),
        message: `Connected to ${this.provider} (${res.model || this.model}) and verified structured JSON output.${securityNote}`,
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
