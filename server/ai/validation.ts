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

/**
 * Executes a structured Gemini call with bounded retries, JSON parsing, Zod schema
 * validation, and optional semantic validation. Never silently converts invalid
 * AI output into fabricated educational content.
 */
export async function executeWithZodValidation<T>(params: {
  operationName: string;
  schema: z.ZodType<T>;
  generate: (correctionHint?: string) => Promise<{ text?: string }>;
  semanticValidate?: (value: T) => string | null;
  maxAttempts?: number;
}): Promise<T> {
  const maxAttempts = Math.max(1, params.maxAttempts ?? 2);
  let lastReason = 'Unknown validation failure.';
  let correctionHint: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await params.generate(correctionHint);
    let rawJson: unknown;
    try {
      rawJson = safeJsonParse<unknown>(response.text, params.operationName);
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
      correctionHint = `Previous output was not valid JSON (${lastReason}). Return strictly valid JSON matching the schema.`;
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

    const parsed = params.schema.safeParse(rawJson);
    if (!parsed.success) {
      lastReason = formatZodValidationErrors(parsed.error);
      correctionHint = `Previous JSON failed schema validation (${lastReason}). Fix every listed field and return valid JSON.`;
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
      const semanticError = params.semanticValidate(parsed.data);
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
