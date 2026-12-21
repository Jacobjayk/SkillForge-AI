import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AIConnectionTestResult,
  AIProviderCapabilities,
} from '../../../shared/types';
import {
  AIProviderError,
  parseRetryAfterMs,
  redactSecretText,
  resolveEffectiveTimeoutMs,
} from './errors';
import type {
  AIProviderAdapter,
  AIRequest,
  AIResponse,
  AIToolCall,
} from './types';

export const GEMINI_CAPABILITIES: AIProviderCapabilities = {
  structuredOutputs: true,
  toolCalling: true,
  streaming: false,
  imageInputs: true,
  webSearchGrounding: true,
  reasoningControl: true,
};

export class GeminiProviderAdapter implements AIProviderAdapter {
  readonly provider = 'gemini' as const;
  readonly model: string;
  private readonly apiKey: string;
  private readonly client: GoogleGenAI;

  constructor(params: { apiKey: string; model: string; client?: GoogleGenAI }) {
    if (!params.apiKey || params.apiKey === 'MY_GEMINI_API_KEY') {
      throw new AIProviderError({
        provider: 'gemini',
        statusCode: 503,
        code: 'MISSING_API_KEY',
        message:
          'Google Gemini API key is not configured. Add your API key in Settings > AI Providers.',
      });
    }
    this.apiKey = params.apiKey;
    this.model = params.model;
    this.client =
      params.client ??
      new GoogleGenAI({
        apiKey: params.apiKey,
        httpOptions: {
          headers: { 'User-Agent': 'skillforge-ai' },
        },
      });
  }

  getCapabilities(): AIProviderCapabilities {
    return { ...GEMINI_CAPABILITIES };
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const targetModel = request.model || this.model;
    const contents =
      request.prompt ??
      (request.messages
        ? request.messages
            .filter((m) => m.role !== 'system')
            .map((m) =>
              typeof m.content === 'string'
                ? `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${m.content}`
                : m.content
                    .filter((p) => p.type === 'text' && p.text)
                    .map((p) => p.text)
                    .join('\n')
            )
            .join('\n\n')
        : '');

    const config: Record<string, unknown> = {};
    if (request.systemInstruction) {
      config.systemInstruction = request.systemInstruction;
    }
    if (request.thinkingLevel) {
      config.thinkingConfig = {
        thinkingLevel:
          request.thinkingLevel === 'low'
            ? ThinkingLevel.LOW
            : request.thinkingLevel === 'high'
              ? ThinkingLevel.HIGH
              : ThinkingLevel.MEDIUM,
      };
    }
    if (request.jsonMode) {
      config.responseMimeType = 'application/json';
      if (request.jsonSchema) {
        config.responseSchema = request.jsonSchema;
      }
    }
    if (typeof request.temperature === 'number') {
      config.temperature = request.temperature;
    }
    if (typeof request.maxTokens === 'number') {
      config.maxOutputTokens = request.maxTokens;
    }

    const tools: Record<string, unknown>[] = [];
    if (request.enableWebSearch) {
      tools.push({ googleSearch: {} });
    }
    if (request.tools && request.tools.length > 0) {
      tools.push({
        functionDeclarations: request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      });
    }
    if (tools.length > 0) {
      config.tools = tools;
    }

    const timeoutMs = resolveEffectiveTimeoutMs(request.timeoutMs, 90_000);
    const controller = new AbortController();
    config.abortSignal = controller.signal;
    config.httpOptions = { timeout: timeoutMs };

    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutTimer = setTimeout(() => {
        const timeoutErr = new AIProviderError({
          provider: 'gemini',
          statusCode: 504,
          code: 'TIMEOUT',
          retryable: true,
          message: `Google Gemini request timed out after ${timeoutMs}ms.`,
          secretsToRedact: [this.apiKey],
        });
        controller.abort(timeoutErr);
        reject(timeoutErr);
      }, timeoutMs);
    });

    try {
      const resp = await Promise.race([
        this.client.models.generateContent({
          model: targetModel,
          contents,
          config,
        }),
        timeoutPromise,
      ]);

      const toolCalls: AIToolCall[] = (resp.functionCalls ?? [])
        .filter((fc) => typeof fc.name === 'string')
        .map((fc) => ({
          name: fc.name as string,
          args: (fc.args ?? {}) as Record<string, unknown>,
        }));

      const chunks =
        resp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const citations = chunks
        .filter((c) => c.web?.uri)
        .map((c) => ({
          title: c.web?.title || 'Reference',
          uri: c.web!.uri!,
        }));

      const meta = (
        resp as unknown as {
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            totalTokenCount?: number;
          };
        }
      ).usageMetadata;

      const hasUsage =
        typeof meta?.promptTokenCount === 'number' ||
        typeof meta?.candidatesTokenCount === 'number' ||
        typeof meta?.totalTokenCount === 'number';

      return {
        text: resp.text ?? '',
        provider: 'gemini',
        model: targetModel,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(citations.length > 0 ? { citations } : {}),
        ...(hasUsage
          ? {
              usage: {
                ...(typeof meta?.promptTokenCount === 'number'
                  ? { promptTokens: meta.promptTokenCount }
                  : {}),
                ...(typeof meta?.candidatesTokenCount === 'number'
                  ? { completionTokens: meta.candidatesTokenCount }
                  : {}),
                ...(typeof meta?.totalTokenCount === 'number'
                  ? { totalTokens: meta.totalTokenCount }
                  : {}),
              },
            }
          : {}),
      };
    } catch (err) {
      if (err instanceof AIProviderError) {
        throw err;
      }
      if (
        controller.signal.aborted ||
        (err instanceof Error && err.name === 'AbortError')
      ) {
        throw new AIProviderError({
          provider: 'gemini',
          statusCode: 504,
          code: 'TIMEOUT',
          retryable: true,
          message: `Google Gemini request timed out after ${timeoutMs}ms.`,
          secretsToRedact: [this.apiKey],
        });
      }
      const msg = redactSecretText(
        err instanceof Error ? err.message : String(err),
        [this.apiKey]
      );
      if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('401') || msg.includes('403')) {
        throw new AIProviderError({
          provider: 'gemini',
          statusCode: 401,
          code: 'INVALID_API_KEY',
          retryable: false,
          message: 'Google Gemini API key was rejected. Check your key in Settings > AI Providers.',
          secretsToRedact: [this.apiKey],
        });
      }
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
        throw new AIProviderError({
          provider: 'gemini',
          statusCode: 429,
          code: 'RATE_LIMITED',
          retryable: true,
          retryAfterMs: parseRetryAfterMs(undefined, msg),
          message: 'Google Gemini rate limit or quota exceeded (429).',
          secretsToRedact: [this.apiKey],
        });
      }
      if (msg.includes('404') || msg.includes('NOT_FOUND')) {
        throw new AIProviderError({
          provider: 'gemini',
          statusCode: 400,
          code: 'MODEL_NOT_FOUND',
          retryable: false,
          message: `Google Gemini model "${targetModel}" was not found.`,
          secretsToRedact: [this.apiKey],
        });
      }
      throw new AIProviderError({
        provider: 'gemini',
        statusCode: 502,
        code: 'UPSTREAM_ERROR',
        retryable: msg.includes('500') || msg.includes('503') || msg.includes('UNAVAILABLE'),
        message: `Google Gemini request failed: ${msg}`,
        secretsToRedact: [this.apiKey],
      });
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
    }
  }

  async testConnection(): Promise<AIConnectionTestResult> {
    const t0 = Date.now();
    try {
      const res = await this.generate({
        model: this.model,
        prompt: 'Respond with the exact JSON object {"status":"ok"} and nothing else.',
        jsonMode: true,
        thinkingLevel: 'low',
        maxTokens: 32,
      });
      return {
        ok: Boolean(res.text.trim()),
        provider: 'gemini',
        model: this.model,
        latencyMs: Date.now() - t0,
        capabilities: this.getCapabilities(),
        message: `Connected to Google Gemini (${this.model}).`,
      };
    } catch (err) {
      const e = err instanceof AIProviderError ? err : null;
      return {
        ok: false,
        provider: 'gemini',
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
