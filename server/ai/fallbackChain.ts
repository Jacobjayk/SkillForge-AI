import type {
  AIConnectionTestResult,
  AIFallbackChainConfig,
  AIProviderCapabilities,
  AIProviderType,
  AIUsageStatus,
} from '../../shared/types';
import {
  AIProviderError,
  redactSecretText,
  resolveEffectiveTimeoutMs,
} from './providers/errors';
import type { AIProviderAdapter, AIRequest, AIResponse } from './providers/types';
import { getActiveAIUsageHooks } from './runtimeContext';

const CIRCUIT_BREAKER_FAILURE_THRESHOLD = 2;

interface CircuitBreakerState {
  consecutiveFailures: number;
  openUntilMs: number;
}

// Strictly scoped per (userId::configKey) so one user's provider outage
// never affects another concurrent user's requests.
const circuitBreakers = new Map<string, CircuitBreakerState>();

function breakerKey(userId: string, configKey: string): string {
  return `${userId}::${configKey}`;
}

export function isProviderInCooldown(
  userId: string,
  configKey: string,
  nowMs = Date.now()
): boolean {
  const st = circuitBreakers.get(breakerKey(userId, configKey));
  if (!st) return false;
  if (st.openUntilMs > nowMs) return true;
  if (st.openUntilMs > 0 && st.openUntilMs <= nowMs) {
    circuitBreakers.delete(breakerKey(userId, configKey));
  }
  return false;
}

export function recordCircuitBreakerSuccess(
  userId: string,
  configKey: string
): void {
  circuitBreakers.delete(breakerKey(userId, configKey));
}

export function recordCircuitBreakerFailure(
  userId: string,
  configKey: string,
  cooldownMs: number,
  nowMs = Date.now()
): void {
  const key = breakerKey(userId, configKey);
  const current = circuitBreakers.get(key) ?? {
    consecutiveFailures: 0,
    openUntilMs: 0,
  };
  const nextFailures = current.consecutiveFailures + 1;
  circuitBreakers.set(key, {
    consecutiveFailures: nextFailures,
    openUntilMs:
      nextFailures >= CIRCUIT_BREAKER_FAILURE_THRESHOLD
        ? nowMs + cooldownMs
        : 0,
  });
}

export function resetFallbackCircuitBreakersForTests(): void {
  circuitBreakers.clear();
}

export function createDefaultFallbackChainConfig(): AIFallbackChainConfig {
  return {
    enabled: false,
    consentAcknowledged: false,
    targets: [],
    maxAttempts: 3,
    totalDeadlineMs: 90_000,
    cooldownMs: 30_000,
  };
}

export function normalizeFallbackChainConfig(
  raw: Partial<AIFallbackChainConfig> | undefined | null
): AIFallbackChainConfig {
  const defaults = createDefaultFallbackChainConfig();
  if (!raw || typeof raw !== 'object') return defaults;

  const consentAcknowledged = raw.consentAcknowledged === true;
  // Never allow fallback to be enabled without explicit user consent acknowledgment
  const enabled = consentAcknowledged && raw.enabled === true;

  const targets = Array.isArray(raw.targets)
    ? raw.targets
        .filter(
          (t): t is { configId: string; model?: string } =>
            Boolean(t && typeof t.configId === 'string' && t.configId.trim())
        )
        .slice(0, 4)
        .map((t) => ({
          configId: t.configId.trim(),
          ...(typeof t.model === 'string' && t.model.trim()
            ? { model: t.model.trim().slice(0, 160) }
            : {}),
        }))
    : [];

  const maxAttempts =
    typeof raw.maxAttempts === 'number' && Number.isFinite(raw.maxAttempts)
      ? Math.max(1, Math.min(4, Math.floor(raw.maxAttempts)))
      : defaults.maxAttempts;

  const totalDeadlineMs =
    typeof raw.totalDeadlineMs === 'number' &&
    Number.isFinite(raw.totalDeadlineMs)
      ? Math.max(10_000, Math.min(120_000, Math.floor(raw.totalDeadlineMs)))
      : defaults.totalDeadlineMs;

  const cooldownMs =
    typeof raw.cooldownMs === 'number' && Number.isFinite(raw.cooldownMs)
      ? Math.max(5_000, Math.min(300_000, Math.floor(raw.cooldownMs)))
      : defaults.cooldownMs;

  return {
    enabled,
    consentAcknowledged,
    targets,
    maxAttempts,
    totalDeadlineMs,
    cooldownMs,
  };
}

export interface FallbackEligibilityResult {
  eligible: boolean;
  reason: string;
  ambiguousOutcome: boolean;
}

/**
 * Selective failure policy:
 * - Permits fallback ONLY on transient infrastructure/rate-limit errors:
 *   network errors, timeouts (marked ambiguousOutcome=true), HTTP 408/429/500/502/503/504.
 * - NEVER falls back on invalid API keys, auth/permission errors, invalid requests,
 *   unsupported model capabilities, user quota exceeded, or malformed configs.
 */
export function classifyFallbackEligibility(
  err: unknown
): FallbackEligibilityResult {
  if (err instanceof AIProviderError) {
    if (
      err.code === 'INVALID_API_KEY' ||
      err.code === 'MISSING_API_KEY' ||
      err.code === 'PROVIDER_NOT_CONFIGURED' ||
      err.code === 'UNSUPPORTED_CAPABILITY' ||
      err.code === 'INVALID_ENDPOINT' ||
      err.code === 'QUOTA_EXCEEDED'
    ) {
      return {
        eligible: false,
        reason: `Non-fallback error (${err.code})`,
        ambiguousOutcome: false,
      };
    }

    if (err.code === 'TIMEOUT' || err.statusCode === 408 || err.statusCode === 504) {
      return {
        eligible: true,
        reason: `timeout (${err.code})`,
        ambiguousOutcome: true,
      };
    }

    if (err.code === 'RATE_LIMITED' || err.statusCode === 429) {
      return {
        eligible: true,
        reason: 'rate_limited (HTTP 429)',
        ambiguousOutcome: false,
      };
    }

    if (
      err.statusCode === 500 ||
      err.statusCode === 502 ||
      err.statusCode === 503 ||
      (err.code === 'UPSTREAM_ERROR' && err.retryable)
    ) {
      return {
        eligible: true,
        reason: `upstream_error (HTTP ${err.statusCode})`,
        ambiguousOutcome: false,
      };
    }

    return {
      eligible: false,
      reason: `Non-retryable provider error (${err.code}, HTTP ${err.statusCode})`,
      ambiguousOutcome: false,
    };
  }

  const msg = err instanceof Error ? err.message : String(err);
  if (
    /timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|fetch failed|network/i.test(
      msg
    )
  ) {
    const isTimeout = /timeout|ETIMEDOUT|aborted/i.test(msg);
    return {
      eligible: true,
      reason: isTimeout ? 'network_timeout' : 'network_error',
      ambiguousOutcome: isTimeout,
    };
  }

  return {
    eligible: false,
    reason: 'Non-transient error',
    ambiguousOutcome: false,
  };
}

export interface FallbackChainMember {
  configKey: string;
  adapter: AIProviderAdapter;
  fundingSource?: 'platform' | 'byok';
}

export interface FallbackExecutionReport {
  requestedProvider: AIProviderType;
  requestedModel: string;
  actualProvider: AIProviderType;
  actualModel: string;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  attempts: number;
}

/**
 * Wraps a primary adapter + explicit user-opted-in fallback adapters with:
 * - Selective transient-only failover
 * - Per-(userId, configId) circuit breaker cooldowns
 * - Hard maxAttempts and totalDeadlineMs bounds
 * - Per-attempt usage/error telemetry (including ambiguousOutcome on timeouts)
 * - Zero global state leaks (operates strictly inside AsyncLocalStorage context)
 */
export class FallbackChainAdapter implements AIProviderAdapter {
  readonly isFallbackChain = true;
  readonly provider: AIProviderType;
  readonly model: string;
  readonly baseUrl?: string;

  private readonly userId: string;
  private readonly members: readonly FallbackChainMember[];
  private readonly maxAttempts: number;
  private readonly totalDeadlineMs: number;
  private readonly cooldownMs: number;
  private readonly onExecutionSettled?: (report: FallbackExecutionReport) => void;

  constructor(params: {
    userId: string;
    members: readonly FallbackChainMember[];
    maxAttempts: number;
    totalDeadlineMs: number;
    cooldownMs: number;
    onExecutionSettled?: (report: FallbackExecutionReport) => void;
  }) {
    if (params.members.length === 0) {
      throw new AIProviderError({
        statusCode: 500,
        code: 'PROVIDER_NOT_CONFIGURED',
        message: 'FallbackChainAdapter requires at least one provider member.',
      });
    }
    const declaredSources = new Set(
      params.members
        .map((m) => m.fundingSource)
        .filter((s): s is 'platform' | 'byok' => s === 'platform' || s === 'byok')
    );
    if (declaredSources.size > 1) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'UNSUPPORTED_CAPABILITY',
        retryable: false,
        message:
          'Mixed-funding fallback chains (combining BYOK and platform credentials) are not permitted.',
      });
    }
    this.userId = params.userId;
    this.members = params.members;
    this.provider = params.members[0].adapter.provider;
    this.model = params.members[0].adapter.model;
    this.baseUrl = params.members[0].adapter.baseUrl;
    this.maxAttempts = Math.max(1, Math.min(4, params.maxAttempts));
    this.totalDeadlineMs = Math.max(10_000, params.totalDeadlineMs);
    this.cooldownMs = Math.max(5_000, params.cooldownMs);
    this.onExecutionSettled = params.onExecutionSettled;
  }

  getCapabilities(model?: string): AIProviderCapabilities {
    return this.members[0].adapter.getCapabilities(model);
  }

  async testConnection(): Promise<AIConnectionTestResult> {
    return this.members[0].adapter.testConnection();
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const requestedProvider = this.members[0].adapter.provider;
    const requestedModel = this.members[0].adapter.model;
    const deadlineAt = Date.now() + this.totalDeadlineMs;
    const usageHooks = getActiveAIUsageHooks();

    let attempts = 0;
    let lastError: unknown = null;
    let lastFallbackReason: string | null = null;
    let skippedByCooldown = false;

    for (let idx = 0; idx < this.members.length; idx++) {
      if (attempts >= this.maxAttempts) break;
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 1_000) {
        lastError = new AIProviderError({
          provider: requestedProvider,
          statusCode: 504,
          code: 'TIMEOUT',
          retryable: false,
          message: `Fallback chain exceeded total request deadline (${this.totalDeadlineMs}ms).`,
        });
        break;
      }

      const member = this.members[idx];
      const isPrimary = idx === 0;

      // Respect per-user circuit breaker cooldown (if another candidate remains)
      if (
        isProviderInCooldown(this.userId, member.configKey) &&
        idx < this.members.length - 1
      ) {
        skippedByCooldown = true;
        if (isPrimary) {
          lastFallbackReason = `primary_in_cooldown (${member.adapter.provider}/${member.adapter.model})`;
        }
        continue;
      }

      attempts++;
      const t0 = Date.now();
      try {
        const res = await member.adapter.generate({
          ...request,
          model: member.adapter.model,
          timeoutMs: Math.min(
            resolveEffectiveTimeoutMs(request.timeoutMs, remainingMs),
            remainingMs
          ),
        });

        recordCircuitBreakerSuccess(this.userId, member.configKey);

        const actualProvider = member.adapter.provider;
        const actualModel = res.model || member.adapter.model;
        const fallbackUsed = !isPrimary || skippedByCooldown;

        this.onExecutionSettled?.({
          requestedProvider,
          requestedModel,
          actualProvider,
          actualModel,
          fallbackUsed,
          fallbackReason: fallbackUsed ? lastFallbackReason : null,
          attempts,
        });

        return {
          ...res,
          provider: actualProvider,
          model: actualModel,
          ...(member.fundingSource
            ? { actualFundingSource: member.fundingSource }
            : {}),
          fallbackMeta: {
            requestedProvider,
            requestedModel,
            fallbackUsed,
            fallbackReason: fallbackUsed ? lastFallbackReason : null,
            attemptNumber: attempts,
          },
        };
      } catch (err) {
        const latencyMs = Date.now() - t0;
        lastError = err;
        const eligibility = classifyFallbackEligibility(err);

        if (eligibility.eligible) {
          recordCircuitBreakerFailure(
            this.userId,
            member.configKey,
            this.cooldownMs
          );
          lastFallbackReason = eligibility.reason;

          // Record the failed attempt transparently in AI Usage before trying next fallback
          const hasNext =
            idx < this.members.length - 1 && attempts < this.maxAttempts;
          if (hasNext && usageHooks) {
            const code =
              err instanceof AIProviderError ? err.code : 'UPSTREAM_ERROR';
            const status: AIUsageStatus =
              code === 'RATE_LIMITED'
                ? 'rate_limited'
                : code === 'TIMEOUT'
                  ? 'timeout'
                  : 'error';
            await usageHooks
              .recordUsage({
                provider: member.adapter.provider,
                model: member.adapter.model,
                taskType: usageHooks.taskType,
                status,
                fundingSource:
                  member.fundingSource ?? usageHooks.fundingSource ?? 'unknown',
                inputTokens: null,
                outputTokens: null,
                totalTokens: null,
                tokenUsageReported: false,
                latencyMs,
                estimatedCostUsd: null,
                actualCostUsd: null,
                costSource: 'unavailable',
                errorCode: code,
                errorSummary: redactSecretText(
                  err instanceof Error ? err.message : String(err)
                ).slice(0, 220),
                requestedProvider,
                requestedModel,
                fallbackUsed: !isPrimary,
                fallbackReason: eligibility.reason,
                attemptNumber: attempts,
                ambiguousOutcome: eligibility.ambiguousOutcome,
              })
              .catch(() => {});
          }

          if (hasNext) continue;
        }

        // Non-eligible error (auth/invalid/capability/quota) or no remaining fallback -> fail immediately
        this.onExecutionSettled?.({
          requestedProvider,
          requestedModel,
          actualProvider: member.adapter.provider,
          actualModel: member.adapter.model,
          fallbackUsed: !isPrimary,
          fallbackReason: lastFallbackReason,
          attempts,
        });
        throw err;
      }
    }

    throw (
      lastError ??
      new AIProviderError({
        provider: requestedProvider,
        statusCode: 503,
        code: 'UPSTREAM_ERROR',
        retryable: false,
        message: 'All configured providers in the fallback chain failed.',
      })
    );
  }
}
