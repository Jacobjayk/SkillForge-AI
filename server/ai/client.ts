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
    return createCompatClientFromAdapter(fallbackAdapter, {
      fundingSource: 'platform',
    }) as unknown as GoogleGenAI;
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
      console.warn(
        `[AI:${operationName}] Attempt ${attempt}/${maxAttempts} failed (${msg}); retrying in ${backoffMs}ms...`
      );
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw lastError;
}

function extractBalancedFrom(
  text: string,
  openChar: '{' | '[',
  closeChar: '}' | ']',
  startOffset = 0
): { text: string; start: number; end: number } | null {
  const start = text.indexOf(openChar, startOffset);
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
        return { text: text.slice(start, i + 1), start, end: i };
      }
    }
  }
  return null;
}

function extractBalancedJsonCandidate(text: string): string | null {
  const obj = extractBalancedFrom(text, '{', '}');
  const arr = extractBalancedFrom(text, '[', ']');
  if (obj && arr) {
    // Only prefer the array if it genuinely encloses the object (e.g. `[{"title": ...}]`),
    // ignoring leading bracketed citations/tags like `[1] {"title": ...}` or `[Draft] {...}`.
    return arr.start < obj.start && arr.end > obj.start ? arr.text : obj.text;
  }
  return obj?.text ?? arr?.text ?? null;
}

function findValidTopLevelJsonObject<T>(
  text: string,
  tryParse: (candidate: string) => { ok: true; value: T } | { ok: false },
  scanFences: boolean
): T | null {
  if (scanFences) {
    const fencedBlocks = Array.from(text.matchAll(/```json\s*([\s\S]*?)```/gi));
    for (let i = fencedBlocks.length - 1; i >= 0; i--) {
      const body = fencedBlocks[i][1]?.trim();
      if (!body) continue;
      const parsedFence = tryParse(body);
      if (
        parsedFence.ok &&
        parsedFence.value !== null &&
        typeof parsedFence.value === 'object'
      ) {
        return parsedFence.value;
      }
    }
  }

  let bestValue: T | null = null;
  let bestLen = 0;
  let cursor = 0;

  while (cursor < text.length) {
    const nextOpen = text.indexOf('{', cursor);
    if (nextOpen === -1) break;
    const candidate = extractBalancedFrom(text, '{', '}', nextOpen);
    if (!candidate) {
      // Unclosed/truncated `{`: stop immediately rather than stepping inside and leaking a nested object.
      break;
    }
    const parsedCandidate = tryParse(candidate.text);
    if (
      parsedCandidate.ok &&
      parsedCandidate.value !== null &&
      typeof parsedCandidate.value === 'object' &&
      !Array.isArray(parsedCandidate.value)
    ) {
      if (candidate.text.length >= bestLen) {
        bestLen = candidate.text.length;
        bestValue = parsedCandidate.value;
      }
    }
    // Always advance past the balanced `{...}` block so nested objects are never promoted as root.
    cursor = candidate.end + 1;
  }

  return bestValue;
}

/**
 * Repairs common JSON formatting mistakes emitted by open-weight / reasoning LLMs:
 * - Unescaped literal newlines, carriage returns, or tabs inside quoted string values
 * - Invalid single-backslash escapes inside strings (e.g. \', \d, \s, \w, \_)
 * - Trailing commas before `}` or `]`
 */
function sanitizeJsonStringLiterals(candidate: string): string {
  let out = '';
  let inString = false;
  let i = 0;

  while (i < candidate.length) {
    const ch = candidate[i];
    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === '\\') {
      const next = candidate[i + 1];
      if (next === undefined) {
        out += '\\\\';
        i++;
        continue;
      }
      if ('"\\/bfnrt'.includes(next)) {
        out += ch + next;
        i += 2;
        continue;
      }
      if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(candidate.slice(i + 2, i + 6))) {
        out += candidate.slice(i, i + 6);
        i += 6;
        continue;
      }
      // Invalid escape (e.g. \', \d, \s, \_) -> escape the backslash
      out += '\\\\' + next;
      i += 2;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      i++;
      continue;
    }

    if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else if (ch.charCodeAt(0) < 0x20) {
      // Strip raw control characters illegal in JSON strings
    } else {
      out += ch;
    }
    i++;
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

/**
 * Best-effort recovery for JSON responses truncated near the end by provider
 * max_tokens limits: closes any open string literal, strips dangling commas or
 * incomplete key-value fragments, and closes unclosed arrays/objects.
 * Downstream Zod schema validation still enforces structural integrity.
 */
function tryCloseTruncatedJson(candidate: string): string | null {
  const start = candidate.indexOf('{');
  if (start === -1) return null;
  const slice = sanitizeJsonStringLiterals(candidate.slice(start)).trimEnd();
  if (slice.length < 16) return null;

  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if ((ch === '}' || ch === ']') && stack.length > 0) stack.pop();
  }

  if (stack.length === 0 && !inString) return null;

  let repaired = slice;
  if (inString) {
    // Avoid trailing lone backslash before closing quote
    if (repaired.endsWith('\\') && !repaired.endsWith('\\\\')) {
      repaired = repaired.slice(0, -1);
    }
    repaired += '"';
  }
  // Remove trailing dangling key/colon/comma before closing containers
  repaired = repaired
    .replace(/,\s*"[^"]*"\s*:\s*$/, '')
    .replace(/,\s*"[^"]*"\s*$/, '')
    .replace(/,\s*$/, '')
    .replace(/:\s*$/, ': null');

  return repaired + stack.reverse().join('');
}

export function safeJsonParse<T>(
  raw: string | undefined,
  context: string,
  options?: { allowTruncatedRecovery?: boolean }
): T {
  if (!raw || !raw.trim()) {
    throw new GeminiServiceError(
      `Model returned an empty payload for ${context}.`,
      502,
      'EMPTY_RESPONSE'
    );
  }

  // Remove closed <think>...</think> reasoning blocks AND any unclosed leading <think> preamble
  let withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (/^<think>/i.test(withoutThink)) {
    const firstBrace = withoutThink.indexOf('{');
    if (firstBrace !== -1) {
      withoutThink = withoutThink.slice(firstBrace).trim();
    }
  }

  const tryParse = (candidate: string): { ok: true; value: T } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(candidate) as T };
    } catch {
      const sanitized = sanitizeJsonStringLiterals(candidate);
      try {
        return { ok: true, value: JSON.parse(sanitized) as T };
      } catch {
        return { ok: false };
      }
    }
  };

  const direct = tryParse(withoutThink);
  if (direct.ok) return direct.value;

  // Strip OUTERMOST markdown code fence (greedy match avoids truncating on inner ``` inside code strings)
  const outerFenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*)```/i);
  const stripped = (outerFenceMatch ? outerFenceMatch[1] : withoutThink)
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```$/i, '')
    .trim();

  const fromFence = tryParse(stripped);
  if (fromFence.ok) return fromFence.value;

  // Preserve genuine top-level enclosing arrays (e.g., `[{"title": ...}]` wrapped in prose)
  const balanced = extractBalancedJsonCandidate(stripped);
  if (balanced && balanced.startsWith('[')) {
    const fromBalanced = tryParse(balanced);
    if (fromBalanced.ok) return fromBalanced.value;
  }

  const sanitizedStripped = sanitizeJsonStringLiterals(stripped);
  const sanitizedBalanced = extractBalancedJsonCandidate(sanitizedStripped);
  if (sanitizedBalanced && sanitizedBalanced.startsWith('[')) {
    const fromSanitizedBalanced = tryParse(sanitizedBalanced);
    if (fromSanitizedBalanced.ok) return fromSanitizedBalanced.value;
  }

  // Scan top-level fenced blocks (only when input does not already start with `{`/`[`)
  // and top-level balanced `{...}` objects without stepping into nested objects.
  const withoutThinkTrimmed = withoutThink.trimStart();
  const scanFences =
    !withoutThinkTrimmed.startsWith('{') && !withoutThinkTrimmed.startsWith('[');
  const fromTopLevelObject =
    findValidTopLevelJsonObject(withoutThink, tryParse, scanFences) ??
    (stripped !== withoutThink
      ? findValidTopLevelJsonObject(stripped, tryParse, false)
      : null) ??
    findValidTopLevelJsonObject(sanitizedStripped, tryParse, false);
  if (fromTopLevelObject !== null) return fromTopLevelObject;

  // Last-resort recovery for truncated JSON cut off near max_tokens (opt-out supported for patch operations)
  if (options?.allowTruncatedRecovery !== false) {
    const closed = tryCloseTruncatedJson(stripped);
    if (closed) {
      const fromClosed = tryParse(closed);
      if (fromClosed.ok) return fromClosed.value;
    }
  }

  console.warn(
    `[AI:${context}] safeJsonParse failed (len=${raw.length}). Head: ${raw.slice(0, 180).replace(/\s+/g, ' ')} | Tail: ${raw.slice(-160).replace(/\s+/g, ' ')}`
  );
  throw new GeminiServiceError(
    `Failed to parse structured JSON for ${context}.`,
    502,
    'INVALID_JSON'
  );
}
