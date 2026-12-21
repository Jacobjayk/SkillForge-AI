import dns from 'node:dns';
import net from 'node:net';
import type { AIProviderType, EnrichmentErrorCategory } from '../../../shared/types';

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

export type AIErrorCode =
  | 'MISSING_API_KEY'
  | 'INVALID_API_KEY'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'MODEL_NOT_FOUND'
  | 'UNSUPPORTED_CAPABILITY'
  | 'INVALID_ENDPOINT'
  | 'TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'EMPTY_RESPONSE'
  | 'INVALID_JSON'
  | 'INVALID_AI_OUTPUT'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'CONCURRENT_LIMIT_REACHED'
  | 'QUOTA_STORE_UNAVAILABLE'
  | 'ENRICHMENT_QUEUE_UNAVAILABLE';

const SECRET_PATTERNS: RegExp[] = [
  /AIza[0-9A-Za-z\-_]{20,}/g,
  /sk-ant-[0-9A-Za-z\-_]{10,}/g,
  /sk-or-v1-[0-9A-Za-z\-_]{10,}/g,
  /sk-proj-[0-9A-Za-z\-_]{10,}/g,
  /sk-[0-9A-Za-z\-_]{16,}/g,
  /Bearer\s+[0-9A-Za-z\-_.~+/]+=*/gi,
];

/**
 * Redacts any API keys or bearer tokens from error messages and log output.
 */
export function redactSecretText(
  input: string,
  extraSecrets: readonly (string | undefined)[] = []
): string {
  let out = String(input ?? '');
  for (const secret of extraSecrets) {
    if (secret && secret.trim().length >= 6) {
      out = out.split(secret.trim()).join('[REDACTED_KEY]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED_KEY]');
  }
  return out;
}

/**
 * Normalized provider-agnostic error extending GeminiServiceError so existing
 * Express error handlers and tests remain 100% backward compatible.
 */
export class AIProviderError extends GeminiServiceError {
  readonly provider?: AIProviderType;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(params: {
    message: string;
    statusCode: number;
    code: AIErrorCode;
    provider?: AIProviderType;
    retryable?: boolean;
    retryAfterMs?: number;
    secretsToRedact?: readonly (string | undefined)[];
  }) {
    super(
      redactSecretText(params.message, params.secretsToRedact),
      params.statusCode,
      params.code
    );
    this.name = 'AIProviderError';
    this.provider = params.provider;
    this.retryable = Boolean(params.retryable);
    this.retryAfterMs =
      typeof params.retryAfterMs === 'number' && Number.isFinite(params.retryAfterMs)
        ? Math.max(0, Math.round(params.retryAfterMs))
        : undefined;
  }
}

export function parseRetryAfterMs(
  retryAfterHeader?: string | null,
  bodyText?: string
): number | undefined {
  const clamp = (ms: number): number =>
    Math.max(500, Math.min(120_000, Math.round(ms)));

  if (retryAfterHeader && retryAfterHeader.trim()) {
    const trimmed = retryAfterHeader.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const sec = Number(trimmed);
      if (Number.isFinite(sec) && sec > 0) return clamp(sec * 1000);
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - Date.now();
      if (delta > 0) return clamp(delta);
    }
  }

  if (bodyText) {
    const secMatch =
      /(?:reset after|try again in|retry after)\s*(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds|m|min|minutes)?/i.exec(
        bodyText
      );
    if (secMatch) {
      const n = Number(secMatch[1]);
      const unit = (secMatch[2] || 's').toLowerCase();
      if (Number.isFinite(n) && n > 0) {
        if (unit === 'ms') return clamp(n);
        if (unit === 'm' || unit.startsWith('min')) return clamp(n * 60_000);
        return clamp(n * 1000);
      }
    }
  }

  return undefined;
}

export function normalizeHttpProviderError(params: {
  provider: AIProviderType;
  status: number;
  bodyText: string;
  model?: string;
  apiKey?: string;
  retryAfterHeader?: string | null;
}): AIProviderError {
  const safeBody = redactSecretText(params.bodyText, [params.apiKey]).slice(0, 400);
  const retryAfterMs = parseRetryAfterMs(params.retryAfterHeader, safeBody);

  if (params.status === 401 || params.status === 403) {
    return new AIProviderError({
      provider: params.provider,
      statusCode: 401,
      code: 'INVALID_API_KEY',
      retryable: false,
      message: `${params.provider} rejected authentication (HTTP ${params.status}). Verify your API key in Settings > AI Providers.`,
    });
  }

  if (params.status === 429) {
    return new AIProviderError({
      provider: params.provider,
      statusCode: 429,
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterMs,
      message: `${params.provider} rate limit or quota exceeded (HTTP 429). Retry shortly or switch models in Settings.`,
    });
  }

  if (
    params.status === 413 &&
    /tokens per minute|\btpm\b|rate limit|reset after/i.test(safeBody)
  ) {
    return new AIProviderError({
      provider: params.provider,
      statusCode: 429,
      code: 'RATE_LIMITED',
      retryable: true,
      retryAfterMs,
      message: `${params.provider} tokens-per-minute request limit exceeded (HTTP 413): ${safeBody}`,
    });
  }

  if (params.status === 404) {
    return new AIProviderError({
      provider: params.provider,
      statusCode: 400,
      code: 'MODEL_NOT_FOUND',
      retryable: false,
      message: `${params.provider} reported model or endpoint not found (HTTP 404${params.model ? ` for "${params.model}"` : ''}). Verify the model ID and endpoint URL.`,
    });
  }

  if (params.status === 408 || params.status === 504) {
    return new AIProviderError({
      provider: params.provider,
      statusCode: 504,
      code: 'TIMEOUT',
      retryable: true,
      message: `${params.provider} request timed out (HTTP ${params.status}).`,
    });
  }

  if (params.status >= 500 || params.status === 529) {
    return new AIProviderError({
      provider: params.provider,
      statusCode: 502,
      code: 'UPSTREAM_ERROR',
      retryable: true,
      message: `${params.provider} upstream service error (HTTP ${params.status}): ${safeBody || 'Service temporarily unavailable.'}`,
    });
  }

  return new AIProviderError({
    provider: params.provider,
    statusCode: 502,
    code: 'UPSTREAM_ERROR',
    retryable: false,
    message: `${params.provider} request failed (HTTP ${params.status}): ${safeBody || 'Unexpected response.'}`,
  });
}

export type DnsLookupAllFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata.goog',
  'metadata.azure.com',
  'instance-data',
]);

function isPrivateOrReservedIpv4(ip: string, allowLoopback: boolean): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8 unspecified
  if (a === 10) return true; // 10.0.0.0/8 RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return !allowLoopback; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

export function isPrivateOrDisallowedIp(
  rawIp: string,
  allowLoopback = false
): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0].toLowerCase();
  if (!ip) return true;

  if (net.isIPv4(ip)) {
    return isPrivateOrReservedIpv4(ip, allowLoopback);
  }

  if (net.isIPv6(ip)) {
    if (ip === '::' || ip === '0:0:0:0:0:0:0:0') return true;
    if (ip === '::1' || ip === '0:0:0:0:0:0:0:1') return !allowLoopback;

    // IPv4-mapped IPv6 in dotted form: ::ffff:127.0.0.1
    const dottedMapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (dottedMapped) {
      return isPrivateOrReservedIpv4(dottedMapped[1], allowLoopback);
    }

    // IPv4-mapped IPv6 in hex form: ::ffff:7f00:1 or ::ffff:a9fe:a9fe
    const hexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const hi = parseInt(hexMapped[1], 16);
      const lo = parseInt(hexMapped[2], 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIpv4(ipv4, allowLoopback);
    }

    // Unique Local Addresses (fc00::/7 -> fc.. or fd..)
    if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
    // Link-local (fe80::/10 -> fe8..feb)
    if (/^fe[89ab]/.test(ip)) return true;
    // Multicast (ff00::/8)
    if (ip.startsWith('ff')) return true;
    return false;
  }

  return true;
}

function isLoopbackAllowed(env: NodeJS.ProcessEnv): boolean {
  if (env.ALLOW_LOCAL_AI_ENDPOINTS === 'true') return true;
  if (env.ALLOW_LOCAL_AI_ENDPOINTS === 'false') return false;
  return env.NODE_ENV !== 'production';
}

export function validateCustomEndpointUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: 'Custom endpoint must be a valid http:// or https:// URL.',
    });
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: 'Custom endpoint URL must use http:// or https://.',
    });
  }

  if (parsed.username || parsed.password) {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: 'Custom endpoint URL must not include embedded credentials.',
    });
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const allowLoopback = isLoopbackAllowed(env);

  if (BLOCKED_METADATA_HOSTS.has(host) || host.endsWith('.internal')) {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: 'Custom endpoint cannot target internal or cloud metadata hosts.',
    });
  }

  if (host === 'localhost' || host.endsWith('.localhost')) {
    if (!allowLoopback) {
      throw new AIProviderError({
        provider: 'openai_compatible',
        statusCode: 400,
        code: 'INVALID_ENDPOINT',
        message: 'Loopback endpoints are disabled in production.',
      });
    }
  } else if (net.isIP(host)) {
    if (isPrivateOrDisallowedIp(host, allowLoopback)) {
      throw new AIProviderError({
        provider: 'openai_compatible',
        statusCode: 400,
        code: 'INVALID_ENDPOINT',
        message: `Custom endpoint IP "${host}" is in a private, link-local, or disallowed range (SSRF protection).`,
      });
    }
  }

  if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: 'Custom endpoints must use https:// in production.',
    });
  }

  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Resolves DNS right before an outgoing provider HTTP call to block DNS
 * rebinding and hostnames resolving to private, link-local, or metadata IPs.
 */
export async function assertSafeEndpointDns(
  rawUrl: string,
  options?: {
    dnsLookup?: DnsLookupAllFn;
    env?: NodeJS.ProcessEnv;
  }
): Promise<void> {
  const env = options?.env ?? process.env;
  const validated = validateCustomEndpointUrl(rawUrl, env);
  const parsed = new URL(validated);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const allowLoopback = isLoopbackAllowed(env);

  if (net.isIP(host)) {
    if (isPrivateOrDisallowedIp(host, allowLoopback)) {
      throw new AIProviderError({
        provider: 'openai_compatible',
        statusCode: 400,
        code: 'INVALID_ENDPOINT',
        message: `Endpoint IP "${host}" is blocked by SSRF policy.`,
      });
    }
    return;
  }

  if ((host === 'localhost' || host.endsWith('.localhost')) && allowLoopback) {
    return;
  }

  const lookupFn: DnsLookupAllFn =
    options?.dnsLookup ??
    ((h: string) => dns.promises.lookup(h, { all: true }));

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(host);
  } catch {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: `Unable to resolve endpoint hostname "${host}".`,
    });
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message: `Endpoint hostname "${host}" resolved to no IP addresses.`,
    });
  }

  for (const rec of records) {
    if (isPrivateOrDisallowedIp(rec.address, allowLoopback)) {
      throw new AIProviderError({
        provider: 'openai_compatible',
        statusCode: 400,
        code: 'INVALID_ENDPOINT',
        message: `Endpoint hostname "${host}" resolved to disallowed IP address (SSRF / DNS rebinding protection).`,
      });
    }
  }
}

export interface ClassifiedEnrichmentError {
  category: EnrichmentErrorCategory;
  code: string;
  statusCode: number;
  retryable: boolean;
  retryAfterMs?: number;
  message: string;
}

/**
 * Classifies AI / validation / upstream errors into structured categories for
 * queue retry policy and learner-facing diagnostics.
 */
export function classifyEnrichmentError(err: unknown): ClassifiedEnrichmentError {
  const message = redactSecretText(
    err instanceof Error ? err.message : String(err ?? 'Unexpected server error')
  );

  if (err instanceof AIProviderError) {
    const code = err.code;
    if (code === 'RATE_LIMITED') {
      return {
        category: 'rate_limit',
        code,
        statusCode: 429,
        retryable: true,
        retryAfterMs: err.retryAfterMs ?? parseRetryAfterMs(undefined, message),
        message,
      };
    }
    if (code === 'QUOTA_EXCEEDED') {
      return {
        category: 'rate_limit',
        code,
        statusCode: 429,
        retryable: false,
        message,
      };
    }
    if (code === 'INVALID_JSON' || code === 'INVALID_AI_OUTPUT') {
      return {
        category: 'invalid_structured_output',
        code,
        statusCode: err.statusCode || 502,
        retryable: false,
        message,
      };
    }
    if (code === 'EMPTY_RESPONSE') {
      return {
        category: 'invalid_structured_output',
        code,
        statusCode: err.statusCode || 502,
        retryable: true,
        message,
      };
    }
    if (
      code === 'MISSING_API_KEY' ||
      code === 'INVALID_API_KEY' ||
      code === 'MODEL_NOT_FOUND' ||
      code === 'UNSUPPORTED_CAPABILITY' ||
      code === 'INVALID_ENDPOINT' ||
      code === 'PROVIDER_NOT_CONFIGURED'
    ) {
      return {
        category: 'provider_error',
        code,
        statusCode: err.statusCode || 400,
        retryable: false,
        message,
      };
    }
    return {
      category: 'provider_error',
      code,
      statusCode: err.statusCode || 502,
      retryable: err.retryable || code === 'TIMEOUT',
      retryAfterMs: err.retryAfterMs ?? parseRetryAfterMs(undefined, message),
      message,
    };
  }

  if (err instanceof GeminiServiceError) {
    const code = err.code || 'UPSTREAM_ERROR';
    if (code === 'INVALID_JSON' || code === 'INVALID_AI_OUTPUT') {
      return {
        category: 'invalid_structured_output',
        code,
        statusCode: err.statusCode || 502,
        retryable: false,
        message,
      };
    }
    if (code === 'RATE_LIMITED') {
      return {
        category: 'rate_limit',
        code,
        statusCode: 429,
        retryable: true,
        retryAfterMs: parseRetryAfterMs(undefined, message),
        message,
      };
    }
    if (code === 'QUOTA_EXCEEDED') {
      return {
        category: 'rate_limit',
        code,
        statusCode: 429,
        retryable: false,
        message,
      };
    }
    if (
      code === 'MISSING_API_KEY' ||
      code === 'API_KEY_INVALID' ||
      code === 'INVALID_API_KEY' ||
      code === 'PROVIDER_NOT_CONFIGURED'
    ) {
      return {
        category: 'provider_error',
        code,
        statusCode: err.statusCode || 403,
        retryable: false,
        message,
      };
    }
    if (code === 'TIMEOUT' || code === 'UPSTREAM_ERROR') {
      return {
        category: 'provider_error',
        code,
        statusCode: err.statusCode || 502,
        retryable: true,
        retryAfterMs: parseRetryAfterMs(undefined, message),
        message,
      };
    }
    return {
      category: 'server_error',
      code,
      statusCode: err.statusCode || 500,
      retryable: false,
      message,
    };
  }

  const lower = message.toLowerCase();
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('resource_exhausted')) {
    return {
      category: 'rate_limit',
      code: 'RATE_LIMITED',
      statusCode: 429,
      retryable: true,
      retryAfterMs: parseRetryAfterMs(undefined, message),
      message,
    };
  }
  if (
    lower.includes('timeout') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('socket hang up') ||
    lower.includes('fetch failed') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('502')
  ) {
    return {
      category: 'provider_error',
      code: 'UPSTREAM_ERROR',
      statusCode: 502,
      retryable: true,
      message,
    };
  }

  return {
    category: 'server_error',
    code: 'SERVER_ERROR',
    statusCode: 500,
    retryable: false,
    message,
  };
}

/**
 * Resolves a safe positive integer timeout in milliseconds.
 * Falls back to `defaultMs` for missing, non-finite, zero, or negative inputs.
 */
export function resolveEffectiveTimeoutMs(
  timeoutMs: unknown,
  defaultMs = 90_000
): number {
  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    return Math.floor(timeoutMs);
  }
  return defaultMs;
}

