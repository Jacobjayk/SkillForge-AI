import { GoogleGenAI } from '@google/genai';

let cachedClient: GoogleGenAI | null = null;

export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new GeminiServiceError(
      'GEMINI_API_KEY is not configured. Add a valid Gemini API key in Settings > Secrets.',
      503,
      'MISSING_API_KEY'
    );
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

export class GeminiServiceError extends Error {
  statusCode: number;
  code: string;

  constructor(message: string, statusCode = 502, code = 'GEMINI_ERROR') {
    super(message);
    this.name = 'GeminiServiceError';
    this.statusCode = statusCode;
    this.code = code;
  }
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
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient =
        msg.includes('429') ||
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
        msg.includes('fetch failed') ||
        (err instanceof GeminiServiceError && err.code === 'TIMEOUT');

      if (!isTransient || attempt === maxAttempts) {
        console.error(`[Gemini:${operationName}] Failed on attempt ${attempt}:`, msg);
        if (err instanceof GeminiServiceError) throw err;
        if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
          throw new GeminiServiceError(
            'Gemini API key was rejected. Check your key in Settings > Secrets.',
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

export function safeJsonParse<T>(raw: string | undefined, context: string): T {
  if (!raw || !raw.trim()) {
    throw new GeminiServiceError(
      `Model returned an empty payload for ${context}.`,
      502,
      'EMPTY_RESPONSE'
    );
  }
  try {
    return JSON.parse(raw.trim()) as T;
  } catch (err) {
    // Strip accidental markdown fences if any
    const stripped = raw
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    try {
      return JSON.parse(stripped) as T;
    } catch {
      throw new GeminiServiceError(
        `Failed to parse structured JSON for ${context}.`,
        502,
        'INVALID_JSON'
      );
    }
  }
}
