import type { z } from 'zod';
import { GeminiServiceError, safeJsonParse } from './client';

export interface GeminiClientLike {
  models: {
    generateContent: (params: Record<string, unknown>) => Promise<{
      text?: string;
      candidates?: Array<{
        groundingMetadata?: {
          groundingChunks?: Array<{
            web?: { uri?: string; title?: string };
          }>;
        };
      }>;
    }>;
  };
}

export function formatZodValidationErrors(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'root';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

function snakeToCamelKey(key: string): string {
  return key.replace(/_([a-z0-9])/gi, (_, ch: string) => ch.toUpperCase());
}

/**
 * Recursively normalizes snake_case keys to camelCase while preserving any
 * explicitly provided camelCase keys. Makes all structured-output services
 * resilient to OpenAI-compatible / open-weight models that drift to snake_case.
 */
export function normalizeCamelCaseKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeCamelCaseKeys(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const input = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    const normalizedVal = normalizeCamelCaseKeys(v);
    out[k] = normalizedVal;
    if (k.includes('_')) {
      const camel = snakeToCamelKey(k);
      if (!(camel in input) && !(camel in out)) {
        out[camel] = normalizedVal;
      }
    }
  }
  return out;
}

export function recoverSingleObjectArrayEnvelope(value: unknown): unknown | null {
  if (
    Array.isArray(value) &&
    value.length === 1 &&
    value[0] &&
    typeof value[0] === 'object' &&
    !Array.isArray(value[0])
  ) {
    return value[0];
  }
  return null;
}

function unwrapSingleKeyEnvelope(value: unknown): unknown | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value as Record<string, unknown>);
  if (keys.length !== 1) return null;
  const inner = (value as Record<string, unknown>)[keys[0]];
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    return inner;
  }
  return recoverSingleObjectArrayEnvelope(inner);
}

/**
 * Executes a structured AI call with bounded retries, JSON parsing, snake_case
 * + envelope normalization, Zod schema validation, and optional semantic
 * validation. Never silently converts completely invalid AI output into
 * fabricated educational content.
 */
export async function executeWithZodValidation<T>(params: {
  operationName: string;
  schema: z.ZodType<T>;
  generate: (correctionHint?: string) => Promise<{ text?: string }>;
  semanticValidate?: (value: T) => string | null | Promise<string | null>;
  maxAttempts?: number;
  allowTruncatedRecovery?: boolean;
}): Promise<T> {
  const maxAttempts = Math.max(1, params.maxAttempts ?? 2);
  let lastReason = 'Unknown validation failure.';
  let correctionHint: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await params.generate(correctionHint);
    let rawJson: unknown;
    try {
      rawJson = safeJsonParse<unknown>(response.text, params.operationName, {
        allowTruncatedRecovery: params.allowTruncatedRecovery,
      });
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
      correctionHint = `Previous output was not valid JSON (${lastReason}). Return ONLY a single valid JSON object matching the schema, with no markdown fences or extra text.`;
      if (attempt === maxAttempts) {
        if (err instanceof GeminiServiceError) throw err;
        throw new GeminiServiceError(
          `${params.operationName} returned malformed JSON: ${lastReason}`,
          502,
          'INVALID_JSON'
        );
      }
      continue;
    }

    const normalized = normalizeCamelCaseKeys(rawJson);
    let parsed = params.schema.safeParse(normalized);
    let innerArrayFailureReason: string | null = null;
    if (!parsed.success) {
      if (Array.isArray(rawJson)) {
        const singleObj = recoverSingleObjectArrayEnvelope(rawJson);
        if (singleObj) {
          const normalizedInner = normalizeCamelCaseKeys(singleObj);
          const retrySingle = params.schema.safeParse(normalizedInner);
          if (retrySingle.success) {
            parsed = retrySingle;
          } else {
            const innerKeyed = unwrapSingleKeyEnvelope(singleObj);
            if (innerKeyed) {
              const retryInnerKeyed = params.schema.safeParse(
                normalizeCamelCaseKeys(innerKeyed)
              );
              if (retryInnerKeyed.success) {
                parsed = retryInnerKeyed;
              } else {
                innerArrayFailureReason = formatZodValidationErrors(
                  retryInnerKeyed.error
                );
              }
            }
            if (!parsed.success && !innerArrayFailureReason) {
              innerArrayFailureReason = formatZodValidationErrors(
                retrySingle.error
              );
            }
          }
        }
      } else {
        const unwrapped = unwrapSingleKeyEnvelope(rawJson);
        if (unwrapped) {
          const retryUnwrapped = params.schema.safeParse(
            normalizeCamelCaseKeys(unwrapped)
          );
          if (retryUnwrapped.success) {
            parsed = retryUnwrapped;
          }
        }
      }
    }
    if (!parsed.success) {
      const baseReason = formatZodValidationErrors(parsed.error);
      lastReason = innerArrayFailureReason
        ? `${baseReason} (inside single-element array: ${innerArrayFailureReason})`
        : baseReason;
      const shapeHint = Array.isArray(rawJson)
        ? 'Previous JSON was a top-level array [...]. Return ONE single JSON OBJECT starting with { and ending with } using the exact camelCase property names from the schema.'
        : 'Return a flat JSON object using the exact camelCase property names from the schema and fix every listed field.';
      correctionHint = `Previous JSON failed schema validation (${lastReason}). ${shapeHint}`;
      if (attempt === maxAttempts) {
        throw new GeminiServiceError(
          `${params.operationName} returned invalid structured output: ${lastReason}`,
          502,
          'INVALID_AI_OUTPUT'
        );
      }
      continue;
    }

    if (params.semanticValidate) {
      const semanticError = await params.semanticValidate(parsed.data);
      if (semanticError) {
        lastReason = semanticError;
        correctionHint = `Previous JSON failed semantic validation (${semanticError}). Fix this defect and return valid JSON.`;
        if (attempt === maxAttempts) {
          throw new GeminiServiceError(
            `${params.operationName} failed semantic validation: ${semanticError}`,
            502,
            'INVALID_AI_OUTPUT'
          );
        }
        continue;
      }
    }

    return parsed.data;
  }

  throw new GeminiServiceError(
    `${params.operationName} failed validation: ${lastReason}`,
    502,
    'INVALID_AI_OUTPUT'
  );
}
