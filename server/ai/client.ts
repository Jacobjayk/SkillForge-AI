import { GoogleGenAI } from '@google/genai';
import { createCompatClientFromAdapter } from './providers/registry';
import { GeminiProviderAdapter } from './providers/geminiAdapter';
import {
  AIProviderError,
  GeminiServiceError,
  redactSecretText,
} from './providers/errors';
import {
  getActiveAIError,
  getActiveAIProvider,
  getActiveAIUsageHooks,
} from './runtimeContext';

export { GeminiServiceError };

let cachedClient: GoogleGenAI | null = null;

/**
 * Returns the active AI client for the current request:
 * 1. If the user's active BYOK config failed to resolve/decrypt/initialize,
 *    throws that AIProviderError immediately (NEVER silently falls back to
 *    a central server GEMINI_API_KEY).
 * 2. If a per-user BYOK AIProviderAdapter is bound in AsyncLocalStorage,
 *    returns a compat client backed by that provider adapter (Gemini, OpenAI,
 *    Anthropic, OpenRouter, or OpenAI-compatible custom endpoint).
 * 3. Otherwise falls back to the server-configured GEMINI_API_KEY for full
 *    backward compatibility.
 */
export function getAIClient(): GoogleGenAI {
  const activeError = getActiveAIError();
  if (activeError) {
    throw activeError;
  }

  const activeAdapter = getActiveAIProvider();
  if (activeAdapter) {
    return createCompatClientFromAdapter(activeAdapter) as unknown as GoogleGenAI;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiServiceError(
      'No AI provider is configured. Add your API key in Settings > AI Providers (or configure GEMINI_API_KEY on the server).',
      503,
      'MISSING_API_KEY'
    );
  }
  if (getActiveAIUsageHooks()) {
    const fallbackAdapter = new GeminiProviderAdapter({
      model: 'gemini-2.5-flash',
      apiKey,
    });
    return createCompatClientFromAdapter(fallbackAdapter) as unknown as GoogleGenAI;
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedClient;
}

/**
 * Backward-compatible alias for getAIClient() so all existing services
 * automatically route through the active BYOK provider when configured.
 */
export function getGeminiClient(): GoogleGenAI {
  return getAIClient();
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operationName: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new GeminiServiceError(`${operationName} timed out after ${timeoutMs}ms`, 504, 'TIMEOUT'));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export async function withGeminiRetry<T>(
  operationName: string,
  fn: () => Promise<T>,
  maxAttempts = 3,
  timeoutMs = 90_000
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTimeout(fn(), timeoutMs, operationName);
    } catch (err) {
      lastError = err;
      const msg = redactSecretText(
        err instanceof Error ? err.message : String(err)
      );
      const isTransient =
        (err instanceof AIProviderError
          ? err.retryable
          : msg.includes('429') ||
            msg.includes('500') ||
            msg.includes('502') ||
            msg.includes('503') ||
            msg.includes('504') ||
            msg.includes('UNAVAILABLE') ||
            msg.includes('RESOURCE_EXHAUSTED') ||
            msg.includes('ECONNRESET') ||
            msg.includes('ETIMEDOUT') ||
            msg.includes('ECONNABORTED') ||
            msg.includes('socket hang up') ||
            msg.includes('fetch failed')) ||
        (err instanceof GeminiServiceError && err.code === 'TIMEOUT');

      if (!isTransient || attempt === maxAttempts) {
        console.error(`[AI:${operationName}] Failed on attempt ${attempt}:`, msg);
        if (err instanceof GeminiServiceError) throw err;
        if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
          throw new GeminiServiceError(
            'AI provider API key was rejected. Check your key in Settings > AI Providers.',
            403,
            'API_KEY_INVALID'
          );
        }
        throw new GeminiServiceError(
          `${operationName} failed: ${msg}`,
          502,
          'UPSTREAM_ERROR'
        );
      }

      const backoffMs = 450 * Math.pow(2, attempt - 1);
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw lastError;
}

function extractBalancedJsonCandidate(text: string): string | null {
  const startObj = text.indexOf('{');
  const startArr = text.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';
  if (startObj !== -1 && (startArr === -1 || startObj < startArr)) {
    start = startObj;
    openChar = '{';
    closeChar = '}';
  } else if (startArr !== -1) {
    start = startArr;
    openChar = '[';
    closeChar = ']';
  }
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

export function safeJsonParse<T>(raw: string | undefined, context: string): T {
  if (!raw || !raw.trim()) {
    throw new GeminiServiceError(
      `Model returned an empty payload for ${context}.`,
      502,
      'EMPTY_RESPONSE'
    );
  }

  // Remove <think>...</think> reasoning blocks emitted by reasoning models
  const withoutThink = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  const tryParse = (candidate: string): { ok: true; value: T } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(candidate) as T };
    } catch {
      // Retry after stripping trailing commas before } or ]
      const noTrailingCommas = candidate.replace(/,\s*([}\]])/g, '$1');
      try {
        return { ok: true, value: JSON.parse(noTrailingCommas) as T };
      } catch {
        return { ok: false };
      }
    }
  };

  const direct = tryParse(withoutThink);
  if (direct.ok) return direct.value;

  // Strip markdown code fences (start/end or embedded ```json ... ```)
  const fencedMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const stripped = (fencedMatch ? fencedMatch[1] : withoutThink)
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  const fromFence = tryParse(stripped);
  if (fromFence.ok) return fromFence.value;

  // Extract outermost balanced JSON object/array if model added prose around it
  const balanced = extractBalancedJsonCandidate(stripped);
  if (balanced) {
    const fromBalanced = tryParse(balanced);
    if (fromBalanced.ok) return fromBalanced.value;
  }

  throw new GeminiServiceError(
    `Failed to parse structured JSON for ${context}.`,
    502,
    'INVALID_JSON'
  );
}
