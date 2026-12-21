import type {
  AIUsageDailySummary,
  AIUsageDashboardResponse,
  AIUsageFundingSource,
  AIUsageProviderBreakdown,
  AIUsageQuotaConfig,
  AIUsageRecord,
  AIUsageTaskType,
  EffectiveAIUsageLimits,
  PersonalByokSafetyLimits,
  PlatformAIUsageLimits,
} from '../../shared/types';
import { AI_PRICING_VERSION } from './pricingRegistry';
import { AIProviderError } from './providers/errors';
import {
  resolveSharedAIQuotaReservationStore,
  type AIQuotaReservationStore,
} from './quotaReservationStore';

export const MAX_AI_USAGE_RECORDS_IN_STATE = 500;

export type PlatformAIUsageLimitOverride = Partial<
  Omit<PlatformAIUsageLimits, 'source' | 'updatedAt'>
> & { updatedAt?: string };

function clampPositiveInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(min, Math.min(max, Math.floor(value)));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.max(min, Math.min(max, Math.floor(parsed)));
    }
  }
  return fallback;
}

function clampPositiveFloat(
  value: unknown,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Number(Math.max(min, Math.min(max, value)).toFixed(4));
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Number(Math.max(min, Math.min(max, parsed)).toFixed(4));
    }
  }
  return fallback;
}

export function resolvePlatformAIHardCeilings(
  env: NodeJS.ProcessEnv = process.env
): {
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  dailyEstimatedCostLimitUsd: number;
  maxConcurrentRequests: number;
  connectionTestsPerMinute: number;
  byokDailyRequestCeiling: number;
} {
  return {
    dailyRequestLimit: clampPositiveInt(
      env.AI_PLATFORM_HARD_MAX_DAILY_REQUEST_LIMIT,
      10_000,
      1,
      100_000
    ),
    dailyTokenLimit: clampPositiveInt(
      env.AI_PLATFORM_HARD_MAX_DAILY_TOKEN_LIMIT,
      50_000_000,
      1_000,
      500_000_000
    ),
    dailyEstimatedCostLimitUsd: clampPositiveFloat(
      env.AI_PLATFORM_HARD_MAX_DAILY_COST_LIMIT_USD,
      500,
      0.01,
      10_000
    ),
    maxConcurrentRequests: clampPositiveInt(
      env.AI_PLATFORM_HARD_MAX_CONCURRENT_REQUESTS,
      16,
      1,
      32
    ),
    connectionTestsPerMinute: clampPositiveInt(
      env.AI_PLATFORM_HARD_MAX_CONNECTION_TESTS_PER_MIN,
      60,
      1,
      120
    ),
    byokDailyRequestCeiling: clampPositiveInt(
      env.AI_PLATFORM_HARD_MAX_BYOK_DAILY_REQUEST_CEILING,
      20_000,
      1,
      100_000
    ),
  };
}

export function resolveConservativePlatformReservation(
  env: NodeJS.ProcessEnv = process.env
): { tokensPerRequest: number; costUsdPerRequest: number } {
  return {
    tokensPerRequest: clampPositiveInt(
      env.AI_PLATFORM_CONSERVATIVE_TOKENS_PER_REQ,
      4_000,
      1,
      1_000_000
    ),
    costUsdPerRequest: clampPositiveFloat(
      env.AI_PLATFORM_CONSERVATIVE_COST_USD_PER_REQ,
      0.02,
      0.0001,
      100
    ),
  };
}

/**
 * Resolves trusted server/admin-enforced AI usage ceilings.
 * Platform limits are ALWAYS strictly positive, non-null, and clamped by
 * environment-configured hard ceilings — neither ordinary learners nor DB
 * overrides can exceed those hard caps or remove mandatory safety limits.
 */
export function resolvePlatformAIUsageLimits(
  adminOverride?: PlatformAIUsageLimitOverride | null,
  nowIso = new Date().toISOString(),
  env: NodeJS.ProcessEnv = process.env
): PlatformAIUsageLimits {
  const hard = resolvePlatformAIHardCeilings(env);
  const defaultDailyReq = clampPositiveInt(
    env.AI_PLATFORM_DAILY_REQUEST_LIMIT || env.AI_DEFAULT_DAILY_REQUEST_LIMIT,
    200,
    1,
    hard.dailyRequestLimit
  );
  const defaultDailyTokens = clampPositiveInt(
    env.AI_PLATFORM_DAILY_TOKEN_LIMIT,
    500_000,
    1_000,
    hard.dailyTokenLimit
  );
  const defaultDailyCost = clampPositiveFloat(
    env.AI_PLATFORM_DAILY_COST_LIMIT_USD,
    2.0,
    0.01,
    hard.dailyEstimatedCostLimitUsd
  );
  const defaultMaxConc = clampPositiveInt(
    env.AI_PLATFORM_MAX_CONCURRENT_REQUESTS ||
      env.AI_DEFAULT_MAX_CONCURRENT_REQUESTS,
    4,
    1,
    hard.maxConcurrentRequests
  );
  const defaultConnPerMin = clampPositiveInt(
    env.AI_PLATFORM_CONNECTION_TESTS_PER_MIN ||
      env.AI_DEFAULT_CONNECTION_TESTS_PER_MIN,
    6,
    1,
    hard.connectionTestsPerMinute
  );
  const defaultByokCeiling = clampPositiveInt(
    env.AI_PLATFORM_BYOK_DAILY_REQUEST_CEILING,
    2_000,
    1,
    hard.byokDailyRequestCeiling
  );

  const hasOverride = Boolean(
    adminOverride &&
      (typeof adminOverride.dailyRequestLimit === 'number' ||
        typeof adminOverride.dailyTokenLimit === 'number' ||
        typeof adminOverride.dailyEstimatedCostLimitUsd === 'number' ||
        typeof adminOverride.maxConcurrentRequests === 'number' ||
        typeof adminOverride.connectionTestsPerMinute === 'number' ||
        typeof adminOverride.byokDailyRequestCeiling === 'number')
  );

  return {
    dailyRequestLimit:
      typeof adminOverride?.dailyRequestLimit === 'number'
        ? clampPositiveInt(
            adminOverride.dailyRequestLimit,
            defaultDailyReq,
            1,
            hard.dailyRequestLimit
          )
        : defaultDailyReq,
    dailyTokenLimit:
      typeof adminOverride?.dailyTokenLimit === 'number'
        ? clampPositiveInt(
            adminOverride.dailyTokenLimit,
            defaultDailyTokens,
            1_000,
            hard.dailyTokenLimit
          )
        : defaultDailyTokens,
    dailyEstimatedCostLimitUsd:
      typeof adminOverride?.dailyEstimatedCostLimitUsd === 'number'
        ? clampPositiveFloat(
            adminOverride.dailyEstimatedCostLimitUsd,
            defaultDailyCost,
            0.01,
            hard.dailyEstimatedCostLimitUsd
          )
        : defaultDailyCost,
    maxConcurrentRequests:
      typeof adminOverride?.maxConcurrentRequests === 'number'
        ? clampPositiveInt(
            adminOverride.maxConcurrentRequests,
            defaultMaxConc,
            1,
            hard.maxConcurrentRequests
          )
        : defaultMaxConc,
    connectionTestsPerMinute:
      typeof adminOverride?.connectionTestsPerMinute === 'number'
        ? clampPositiveInt(
            adminOverride.connectionTestsPerMinute,
            defaultConnPerMin,
            1,
            hard.connectionTestsPerMinute
          )
        : defaultConnPerMin,
    byokDailyRequestCeiling:
      typeof adminOverride?.byokDailyRequestCeiling === 'number'
        ? clampPositiveInt(
            adminOverride.byokDailyRequestCeiling,
            defaultByokCeiling,
            1,
            hard.byokDailyRequestCeiling
          )
        : defaultByokCeiling,
    source: hasOverride ? 'admin_override' : 'server_default',
    updatedAt:
      typeof adminOverride?.updatedAt === 'string' && adminOverride.updatedAt.trim()
        ? adminOverride.updatedAt
        : nowIso,
  };
}

export function createDefaultPersonalByokSafetyLimits(
  nowIso = new Date().toISOString()
): PersonalByokSafetyLimits {
  return {
    dailyRequestLimit: null,
    dailyTokenLimit: null,
    dailyEstimatedCostLimitUsd: null,
    maxConcurrentRequests: null,
    connectionTestsPerMinute: null,
    updatedAt: nowIso,
  };
}

export function normalizePersonalByokSafetyLimits(
  raw?: Partial<PersonalByokSafetyLimits> | Partial<AIUsageQuotaConfig> | null,
  nowIso = new Date().toISOString()
): PersonalByokSafetyLimits {
  if (!raw) return createDefaultPersonalByokSafetyLimits(nowIso);

  const dailyRequestLimit =
    raw.dailyRequestLimit === null || raw.dailyRequestLimit === undefined
      ? null
      : typeof raw.dailyRequestLimit === 'number' &&
          Number.isFinite(raw.dailyRequestLimit)
        ? Math.max(1, Math.min(100_000, Math.floor(raw.dailyRequestLimit)))
        : null;

  const dailyTokenLimit =
    raw.dailyTokenLimit === null || raw.dailyTokenLimit === undefined
      ? null
      : typeof raw.dailyTokenLimit === 'number' &&
          Number.isFinite(raw.dailyTokenLimit) &&
          raw.dailyTokenLimit >= 100
        ? Math.min(500_000_000, Math.floor(raw.dailyTokenLimit))
        : null;

  const dailyEstimatedCostLimitUsd =
    raw.dailyEstimatedCostLimitUsd === null ||
    raw.dailyEstimatedCostLimitUsd === undefined
      ? null
      : typeof raw.dailyEstimatedCostLimitUsd === 'number' &&
          Number.isFinite(raw.dailyEstimatedCostLimitUsd) &&
          raw.dailyEstimatedCostLimitUsd > 0
        ? Number(Math.min(10_000, raw.dailyEstimatedCostLimitUsd).toFixed(4))
        : null;

  const maxConcurrentRequests =
    raw.maxConcurrentRequests === null || raw.maxConcurrentRequests === undefined
      ? null
      : typeof raw.maxConcurrentRequests === 'number' &&
          Number.isFinite(raw.maxConcurrentRequests)
        ? Math.max(1, Math.min(32, Math.floor(raw.maxConcurrentRequests)))
        : null;

  const connectionTestsPerMinute =
    raw.connectionTestsPerMinute === null ||
    raw.connectionTestsPerMinute === undefined
      ? null
      : typeof raw.connectionTestsPerMinute === 'number' &&
          Number.isFinite(raw.connectionTestsPerMinute)
        ? Math.max(1, Math.min(120, Math.floor(raw.connectionTestsPerMinute)))
        : null;

  return {
    dailyRequestLimit,
    dailyTokenLimit,
    dailyEstimatedCostLimitUsd,
    maxConcurrentRequests,
    connectionTestsPerMinute,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt
        : nowIso,
  };
}

/**
 * Computes effective runtime enforcement ceilings by combining immutable
 * server/admin platform limits with optional user-configured BYOK safety caps.
 * A personal setting may tighten limits further, but can NEVER exceed or clear
 * platform-enforced ceilings.
 */
export function resolveEffectiveAIUsageLimits(params: {
  platformLimits: PlatformAIUsageLimits;
  personalLimits: PersonalByokSafetyLimits;
  fundingSource: 'platform' | 'byok';
}): EffectiveAIUsageLimits {
  const { platformLimits, personalLimits, fundingSource } = params;
  const effectiveMaxConcurrent = Math.min(
    personalLimits.maxConcurrentRequests ?? platformLimits.maxConcurrentRequests,
    platformLimits.maxConcurrentRequests
  );
  const effectiveConnTestsPerMin = Math.min(
    personalLimits.connectionTestsPerMinute ??
      platformLimits.connectionTestsPerMinute,
    platformLimits.connectionTestsPerMinute
  );

  if (fundingSource === 'platform') {
    return {
      fundingSource: 'platform',
      dailyRequestLimit: platformLimits.dailyRequestLimit,
      dailyTokenLimit: platformLimits.dailyTokenLimit,
      dailyEstimatedCostLimitUsd: platformLimits.dailyEstimatedCostLimitUsd,
      maxConcurrentRequests: effectiveMaxConcurrent,
      connectionTestsPerMinute: effectiveConnTestsPerMin,
      byokDailyRequestCeiling: platformLimits.byokDailyRequestCeiling,
    };
  }

  return {
    fundingSource: 'byok',
    dailyRequestLimit: Math.min(
      personalLimits.dailyRequestLimit ?? platformLimits.byokDailyRequestCeiling,
      platformLimits.byokDailyRequestCeiling
    ),
    dailyTokenLimit: personalLimits.dailyTokenLimit,
    dailyEstimatedCostLimitUsd: personalLimits.dailyEstimatedCostLimitUsd,
    maxConcurrentRequests: effectiveMaxConcurrent,
    connectionTestsPerMinute: effectiveConnTestsPerMin,
    byokDailyRequestCeiling: platformLimits.byokDailyRequestCeiling,
  };
}

export function createDefaultAIUsageQuota(
  nowIso = new Date().toISOString(),
  env: NodeJS.ProcessEnv = process.env
): AIUsageQuotaConfig {
  const platform = resolvePlatformAIUsageLimits(undefined, nowIso, env);
  return {
    dailyRequestLimit: platform.dailyRequestLimit,
    dailyTokenLimit: null,
    dailyEstimatedCostLimitUsd: null,
    maxConcurrentRequests: platform.maxConcurrentRequests,
    connectionTestsPerMinute: platform.connectionTestsPerMinute,
    updatedAt: nowIso,
  };
}

export function normalizeAIUsageQuota(
  raw?: Partial<AIUsageQuotaConfig> | null,
  nowIso = new Date().toISOString()
): AIUsageQuotaConfig {
  const defaults = createDefaultAIUsageQuota(nowIso);
  if (!raw) return defaults;

  const dailyRequestLimit =
    typeof raw.dailyRequestLimit === 'number' &&
    Number.isFinite(raw.dailyRequestLimit)
      ? Math.max(1, Math.min(100_000, Math.floor(raw.dailyRequestLimit)))
      : defaults.dailyRequestLimit;

  const dailyTokenLimit =
    raw.dailyTokenLimit === null || raw.dailyTokenLimit === undefined
      ? null
      : typeof raw.dailyTokenLimit === 'number' &&
          Number.isFinite(raw.dailyTokenLimit) &&
          raw.dailyTokenLimit >= 100
        ? Math.min(500_000_000, Math.floor(raw.dailyTokenLimit))
        : null;

  const dailyEstimatedCostLimitUsd =
    raw.dailyEstimatedCostLimitUsd === null ||
    raw.dailyEstimatedCostLimitUsd === undefined
      ? null
      : typeof raw.dailyEstimatedCostLimitUsd === 'number' &&
          Number.isFinite(raw.dailyEstimatedCostLimitUsd) &&
          raw.dailyEstimatedCostLimitUsd > 0
        ? Number(Math.min(10_000, raw.dailyEstimatedCostLimitUsd).toFixed(4))
        : null;

  const maxConcurrentRequests =
    typeof raw.maxConcurrentRequests === 'number' &&
    Number.isFinite(raw.maxConcurrentRequests)
      ? Math.max(1, Math.min(32, Math.floor(raw.maxConcurrentRequests)))
      : defaults.maxConcurrentRequests;

  const connectionTestsPerMinute =
    typeof raw.connectionTestsPerMinute === 'number' &&
    Number.isFinite(raw.connectionTestsPerMinute)
      ? Math.max(1, Math.min(120, Math.floor(raw.connectionTestsPerMinute)))
      : defaults.connectionTestsPerMinute;

  return {
    dailyRequestLimit,
    dailyTokenLimit,
    dailyEstimatedCostLimitUsd,
    maxConcurrentRequests,
    connectionTestsPerMinute,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt
        : nowIso,
  };
}

export function normalizeUtcIsoTimestamp(raw?: string): string {
  if (raw && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      return new Date(ms).toISOString();
    }
  }
  return new Date().toISOString();
}

export function normalizeAIUsageFundingSource(
  raw: unknown
): AIUsageFundingSource {
  if (raw === 'platform' || raw === 'byok' || raw === 'unknown') return raw;
  return 'unknown';
}

export function summarizeDailyAIUsage(
  records: readonly AIUsageRecord[],
  sinceIso?: string
): AIUsageDailySummary {
  const sinceMs =
    sinceIso && Number.isFinite(Date.parse(sinceIso))
      ? Date.parse(sinceIso)
      : null;
  const summary: AIUsageDailySummary = {
    totalCountedRequests: 0,
    platformRequestCount: 0,
    platformTotalTokens: 0,
    platformTotalCostUsd: 0,
    byokRequestCount: 0,
    byokTotalTokens: 0,
    byokTotalCostUsd: 0,
    unknownRequestCount: 0,
    unknownTotalTokens: 0,
    unknownTotalCostUsd: 0,
  };

  for (const r of records) {
    if (r.status === 'quota_exceeded') continue;
    if (sinceMs !== null) {
      const recMs = Date.parse(r.createdAt);
      if (Number.isFinite(recMs) ? recMs < sinceMs : r.createdAt < sinceIso!) {
        continue;
      }
    }
    const tokens = r.totalTokens ?? 0;
    const cost = r.actualCostUsd ?? r.estimatedCostUsd ?? 0;
    const source = normalizeAIUsageFundingSource(r.fundingSource);
    summary.totalCountedRequests += 1;
    if (source === 'platform') {
      summary.platformRequestCount += 1;
      summary.platformTotalTokens += tokens;
      summary.platformTotalCostUsd += cost;
    } else if (source === 'byok') {
      summary.byokRequestCount += 1;
      summary.byokTotalTokens += tokens;
      summary.byokTotalCostUsd += cost;
    } else {
      summary.unknownRequestCount += 1;
      summary.unknownTotalTokens += tokens;
      summary.unknownTotalCostUsd += cost;
    }
  }

  summary.platformTotalCostUsd = Number(summary.platformTotalCostUsd.toFixed(6));
  summary.byokTotalCostUsd = Number(summary.byokTotalCostUsd.toFixed(6));
  summary.unknownTotalCostUsd = Number(summary.unknownTotalCostUsd.toFixed(6));
  return summary;
}

export function inferTaskTypeFromRoutePath(routePath: string): AIUsageTaskType {
  const p = routePath.toLowerCase();
  if (p.includes('/ai/providers/test') || p.includes('/ai/routing/test')) return 'connection_test';
  if (p.includes('/topic-coverage') || p.includes('/coverage')) return 'topic_coverage';
  if (p.includes('/architect/diagnostic')) return 'diagnostic';
  if (p.includes('/architect/curriculum')) return 'curriculum';
  if (p.includes('/lessons/enrich')) return 'lesson';
  if (p.includes('/lessons/explain')) return 'explanation';
  if (p.includes('/tutoring/') || p.includes('/labs/hint')) return 'tutoring';
  if (p.includes('/practice/')) return 'practice';
  if (p.includes('/adaptive-assessments/') || p.includes('/assessments/'))
    return 'assessment';
  if (p.includes('/retention/') || p.includes('/reviews/')) return 'retention';
  if (p.includes('/mentor/') || p.includes('/labs/')) return 'mentor';
  if (p.includes('/docs/search')) return 'research';
  return 'other';
}

export type AIRequestPriority = 'interactive' | 'background';

interface UserConcurrencyState {
  activeInteractive: number;
  activeBackground: number;
  pendingInteractive: number;
  inFlightReservedPlatformRequests: number;
  inFlightReservedByokRequests: number;
  inFlightReservedPlatformTokens: number;
  inFlightReservedPlatformCostUsd: number;
  providerRateLimitUntilMs: number;
  interactiveWaiters: Array<() => void>;
  backgroundWaiters: Array<() => void>;
  activeBackgroundPreemptors: Set<() => void>;
  rateLimitTimer: ReturnType<typeof setTimeout> | null;
}

// Per-user active concurrent request counters & priority waiters (in-process)
const concurrencyStateByUser = new Map<string, UserConcurrencyState>();

function getOrCreateUserConcurrencyState(userId: string): UserConcurrencyState {
  let state = concurrencyStateByUser.get(userId);
  if (!state) {
    state = {
      activeInteractive: 0,
      activeBackground: 0,
      pendingInteractive: 0,
      inFlightReservedPlatformRequests: 0,
      inFlightReservedByokRequests: 0,
      inFlightReservedPlatformTokens: 0,
      inFlightReservedPlatformCostUsd: 0,
      providerRateLimitUntilMs: 0,
      interactiveWaiters: [],
      backgroundWaiters: [],
      activeBackgroundPreemptors: new Set(),
      rateLimitTimer: null,
    };
    concurrencyStateByUser.set(userId, state);
  }
  return state;
}

function cleanupUserConcurrencyStateIfIdle(userId: string, nowMs = Date.now()): void {
  const st = concurrencyStateByUser.get(userId);
  if (!st) return;
  if (
    st.activeInteractive === 0 &&
    st.activeBackground === 0 &&
    st.pendingInteractive === 0 &&
    st.inFlightReservedPlatformRequests === 0 &&
    st.inFlightReservedByokRequests === 0 &&
    st.inFlightReservedPlatformTokens === 0 &&
    st.inFlightReservedPlatformCostUsd <= 0 &&
    st.interactiveWaiters.length === 0 &&
    st.backgroundWaiters.length === 0 &&
    st.activeBackgroundPreemptors.size === 0 &&
    st.providerRateLimitUntilMs <= nowMs
  ) {
    if (st.rateLimitTimer) {
      clearTimeout(st.rateLimitTimer);
      st.rateLimitTimer = null;
    }
    concurrencyStateByUser.delete(userId);
  }
}

export function preemptActiveBackgroundSlots(userId: string): number {
  const st = concurrencyStateByUser.get(userId);
  if (!st || st.activeBackgroundPreemptors.size === 0) return 0;
  const callbacks = Array.from(st.activeBackgroundPreemptors);
  let invoked = 0;
  for (const cb of callbacks) {
    invoked += 1;
    try {
      cb();
    } catch {
      // Preemption callbacks must never block interactive slot acquisition
    }
  }
  return invoked;
}

function notifyUserConcurrencyWaiters(userId: string): void {
  const st = concurrencyStateByUser.get(userId);
  if (!st) return;
  while (st.interactiveWaiters.length > 0) {
    const resolve = st.interactiveWaiters.shift();
    resolve?.();
  }
  if (
    st.activeInteractive === 0 &&
    st.pendingInteractive === 0 &&
    st.backgroundWaiters.length > 0 &&
    st.providerRateLimitUntilMs <= Date.now()
  ) {
    const waiters = st.backgroundWaiters.splice(0, st.backgroundWaiters.length);
    for (const resolve of waiters) {
      resolve();
    }
  }
  cleanupUserConcurrencyStateIfIdle(userId);
}

export function getActiveConcurrentRequests(userId: string): number {
  const st = concurrencyStateByUser.get(userId);
  if (!st) return 0;
  return st.activeInteractive + st.activeBackground;
}

export function getActiveInteractiveRequests(userId: string): number {
  return concurrencyStateByUser.get(userId)?.activeInteractive ?? 0;
}

export function getActiveBackgroundRequests(userId: string): number {
  return concurrencyStateByUser.get(userId)?.activeBackground ?? 0;
}

export function isInteractiveAIActive(userId: string): boolean {
  const st = concurrencyStateByUser.get(userId);
  if (!st) return false;
  return st.activeInteractive > 0 || st.pendingInteractive > 0;
}

export function getProviderRateLimitRemainingMs(
  userId: string,
  nowMs = Date.now()
): number {
  const until = concurrencyStateByUser.get(userId)?.providerRateLimitUntilMs ?? 0;
  return until > nowMs ? until - nowMs : 0;
}

export function recordProviderRateLimitBackoff(
  userId: string,
  retryAfterMs: number,
  nowMs = Date.now()
): void {
  const clamped = Math.max(0, Math.min(120_000, Math.round(retryAfterMs)));
  if (clamped <= 0) return;
  const st = getOrCreateUserConcurrencyState(userId);
  const nextUntil = nowMs + clamped;
  if (nextUntil > st.providerRateLimitUntilMs) {
    st.providerRateLimitUntilMs = nextUntil;
    if (st.rateLimitTimer) {
      clearTimeout(st.rateLimitTimer);
    }
    st.rateLimitTimer = setTimeout(() => {
      st.rateLimitTimer = null;
      notifyUserConcurrencyWaiters(userId);
    }, clamped);
    st.rateLimitTimer.unref?.();
  }
}

export function canAcquireBackgroundSlot(
  userId: string,
  maxConcurrent: number,
  nowMs = Date.now()
): boolean {
  // Single-concurrency providers (maxConcurrent <= 1) MUST keep their sole slot
  // reserved exclusively for interactive AI features (Tutor, grading, explanations).
  if (maxConcurrent < 2) return false;
  const st = concurrencyStateByUser.get(userId);
  const activeInteractive = st?.activeInteractive ?? 0;
  const activeBackground = st?.activeBackground ?? 0;
  const pendingInteractive = st?.pendingInteractive ?? 0;
  const total = activeInteractive + activeBackground;
  if (st && st.providerRateLimitUntilMs > nowMs) return false;
  if (activeBackground >= 1) return false;
  if (activeInteractive > 0 || pendingInteractive > 0) return false;
  // Always leave at least 1 slot immediately available for interactive AI requests
  return total + 1 < maxConcurrent;
}

export function acquireUserAIConcurrencySlot(
  userId: string,
  maxConcurrent: number,
  priority: AIRequestPriority = 'interactive',
  opts?: { onPreempt?: () => void }
): () => void {
  const st = getOrCreateUserConcurrencyState(userId);
  const current = st.activeInteractive + st.activeBackground;

  if (priority === 'background') {
    if (!canAcquireBackgroundSlot(userId, maxConcurrent)) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'RATE_LIMITED',
        retryable: true,
        message:
          maxConcurrent < 2
            ? 'Background AI enrichment is disabled when maxConcurrentRequests is 1 to keep the slot reserved for interactive AI requests.'
            : `Background AI enrichment yielded to active/pending interactive requests or provider concurrency reserve (limit ${maxConcurrent}).`,
      });
    }
    st.activeBackground += 1;
    const preemptCb = opts?.onPreempt;
    if (preemptCb) {
      st.activeBackgroundPreemptors.add(preemptCb);
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (preemptCb) {
        st.activeBackgroundPreemptors.delete(preemptCb);
      }
      st.activeBackground = Math.max(0, st.activeBackground - 1);
      notifyUserConcurrencyWaiters(userId);
    };
  }

  if (current >= maxConcurrent) {
    throw new AIProviderError({
      statusCode: 429,
      code: 'RATE_LIMITED',
      retryable: false,
      message: `Concurrent AI request limit reached (${maxConcurrent} active). Wait for an in-flight request to finish or raise your concurrency limit in Settings.`,
    });
  }
  st.activeInteractive += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    st.activeInteractive = Math.max(0, st.activeInteractive - 1);
    notifyUserConcurrencyWaiters(userId);
  };
}

export async function acquireUserAIConcurrencySlotAsync(
  userId: string,
  maxConcurrent: number,
  priority: AIRequestPriority = 'interactive',
  opts?: { maxWaitMs?: number; signal?: AbortSignal; onPreempt?: () => void }
): Promise<() => void> {
  if (priority === 'interactive') {
    const st = getOrCreateUserConcurrencyState(userId);
    const total = st.activeInteractive + st.activeBackground;
    // Fast-path synchronous acquisition when capacity is free
    if (total < maxConcurrent) {
      return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'interactive');
    }
    // If slots are occupied because a background job is holding a slot
    // (e.g. maxConcurrent lowered to 1 mid-flight or all remaining slots used by
    // concurrent interactive calls), signal preemption immediately so the
    // background job aborts cleanly and releases its slot without stalling the learner.
    if (st.activeBackground > 0 && st.activeInteractive < maxConcurrent) {
      const deadline = Date.now() + Math.max(500, opts?.maxWaitMs ?? 15_000);
      st.pendingInteractive += 1;
      preemptActiveBackgroundSlots(userId);
      try {
        while (true) {
          const cur = getOrCreateUserConcurrencyState(userId);
          if (cur.activeInteractive + cur.activeBackground < maxConcurrent) {
            return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'interactive');
          }
          if (opts?.signal?.aborted) {
            throw new Error('Aborted while waiting for AI concurrency slot.');
          }
          const remaining = deadline - Date.now();
          if (remaining <= 0) {
            return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'interactive');
          }
          await waitForWaiterSlot(cur.interactiveWaiters, remaining, opts?.signal);
        }
      } finally {
        const cur = concurrencyStateByUser.get(userId);
        if (cur) {
          cur.pendingInteractive = Math.max(0, cur.pendingInteractive - 1);
          notifyUserConcurrencyWaiters(userId);
        }
      }
    }
    return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'interactive');
  }

  // Background request: if maxConcurrent < 2, fail fast instead of blocking forever
  if (maxConcurrent < 2) {
    return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'background', {
      onPreempt: opts?.onPreempt,
    });
  }

  // Background request: wait cleanly until interactive requests & rate-limit cooldown clear
  const deadline = Date.now() + Math.max(1000, opts?.maxWaitMs ?? 120_000);
  while (true) {
    if (opts?.signal?.aborted) {
      throw new AIProviderError({
        statusCode: 499,
        code: 'TIMEOUT',
        retryable: false,
        message: 'Background enrichment wait aborted.',
      });
    }
    const nowMs = Date.now();
    if (canAcquireBackgroundSlot(userId, maxConcurrent, nowMs)) {
      return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'background', {
        onPreempt: opts?.onPreempt,
      });
    }
    const remaining = deadline - nowMs;
    if (remaining <= 0) {
      return acquireUserAIConcurrencySlot(userId, maxConcurrent, 'background', {
        onPreempt: opts?.onPreempt,
      });
    }
    const st = getOrCreateUserConcurrencyState(userId);
    const rateWait = getProviderRateLimitRemainingMs(userId, nowMs);
    const waitMs = Math.min(remaining, Math.max(rateWait, 500));
    await waitForWaiterSlot(st.backgroundWaiters, waitMs, opts?.signal);
  }
}

function waitForWaiterSlot(
  queue: Array<() => void>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const idx = queue.indexOf(finish);
      if (idx !== -1) queue.splice(idx, 1);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, Math.max(10, timeoutMs));
    timer.unref?.();
    queue.push(finish);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

// Sliding 60s window for connection test rate limiting per user
const connectionTestTimestamps = new Map<string, number[]>();

export function assertConnectionTestRateLimit(
  userId: string,
  maxPerMinute: number,
  nowMs = Date.now()
): void {
  const windowStart = nowMs - 60_000;
  const recent = (connectionTestTimestamps.get(userId) ?? []).filter(
    (ts) => ts >= windowStart
  );
  if (recent.length >= maxPerMinute) {
    connectionTestTimestamps.set(userId, recent);
    throw new AIProviderError({
      statusCode: 429,
      code: 'RATE_LIMITED',
      retryable: true,
      message: `Connection test rate limit exceeded (${maxPerMinute}/min). Wait a moment before testing again.`,
    });
  }
  recent.push(nowMs);
  connectionTestTimestamps.set(userId, recent);
}

export function resetInMemoryUsageGuardrailsForTests(userId?: string): void {
  if (userId) {
    const st = concurrencyStateByUser.get(userId);
    if (st?.rateLimitTimer) {
      clearTimeout(st.rateLimitTimer);
    }
    st?.activeBackgroundPreemptors.clear();
    concurrencyStateByUser.delete(userId);
    connectionTestTimestamps.delete(userId);
  } else {
    for (const st of concurrencyStateByUser.values()) {
      if (st.rateLimitTimer) {
        clearTimeout(st.rateLimitTimer);
      }
      st.activeBackgroundPreemptors.clear();
    }
    concurrencyStateByUser.clear();
    connectionTestTimestamps.clear();
  }
}

export function getUtcDayStartIso(nowIso = new Date().toISOString()): string {
  const d = new Date(nowIso);
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0)
  ).toISOString();
}

export function assertDailyQuotaAvailable(
  params:
    | {
        effectiveLimits: EffectiveAIUsageLimits;
        dailySummary: AIUsageDailySummary;
        inFlightReservedPlatform?: number;
        inFlightReservedByok?: number;
        inFlightReservedPlatformTokens?: number;
        inFlightReservedPlatformCostUsd?: number;
        pendingPlatformTokenReservation?: number;
        pendingPlatformCostReservationUsd?: number;
      }
    | {
        quota: AIUsageQuotaConfig;
        todayRecords: readonly AIUsageRecord[];
      }
): void {
  if ('effectiveLimits' in params) {
    const { effectiveLimits, dailySummary } = params;
    const reservedPlatform = params.inFlightReservedPlatform ?? 0;
    const reservedByok = params.inFlightReservedByok ?? 0;
    const reservedPlatformTokens = params.inFlightReservedPlatformTokens ?? 0;
    const reservedPlatformCostUsd = params.inFlightReservedPlatformCostUsd ?? 0;
    const pendingTokens = params.pendingPlatformTokenReservation ?? 0;
    const pendingCostUsd = params.pendingPlatformCostReservationUsd ?? 0;
    const reservedTotal = reservedPlatform + reservedByok;

    if (effectiveLimits.fundingSource === 'platform') {
      // Legacy 'unknown' rows count conservatively against platform limits so
      // pre-migration usage cannot be bypassed.
      const usedRequests =
        dailySummary.platformRequestCount +
        dailySummary.unknownRequestCount +
        reservedPlatform;
      if (usedRequests >= effectiveLimits.dailyRequestLimit) {
        throw new AIProviderError({
          statusCode: 429,
          code: 'QUOTA_EXCEEDED',
          retryable: false,
          message: `Platform daily AI request limit reached (${usedRequests}/${effectiveLimits.dailyRequestLimit}). Wait for the UTC daily reset or configure your own API key in Settings > AI Providers.`,
        });
      }

      const usedTokens =
        dailySummary.platformTotalTokens +
        dailySummary.unknownTotalTokens +
        reservedPlatformTokens;
      if (
        effectiveLimits.dailyTokenLimit !== null &&
        (usedTokens >= effectiveLimits.dailyTokenLimit ||
          (reservedPlatformTokens > 0 &&
            usedTokens + pendingTokens > effectiveLimits.dailyTokenLimit))
      ) {
        throw new AIProviderError({
          statusCode: 429,
          code: 'QUOTA_EXCEEDED',
          retryable: false,
          message: `Platform daily AI token limit reached (${usedTokens.toLocaleString()}/${effectiveLimits.dailyTokenLimit.toLocaleString()} tokens). Wait for the UTC daily reset or configure your own API key in Settings > AI Providers.`,
        });
      }

      const usedCost =
        dailySummary.platformTotalCostUsd +
        dailySummary.unknownTotalCostUsd +
        reservedPlatformCostUsd;
      if (
        effectiveLimits.dailyEstimatedCostLimitUsd !== null &&
        (usedCost >= effectiveLimits.dailyEstimatedCostLimitUsd ||
          (reservedPlatformCostUsd > 0 &&
            usedCost + pendingCostUsd >
              effectiveLimits.dailyEstimatedCostLimitUsd))
      ) {
        throw new AIProviderError({
          statusCode: 429,
          code: 'QUOTA_EXCEEDED',
          retryable: false,
          message: `Platform daily AI spend limit reached ($${usedCost.toFixed(4)} / $${effectiveLimits.dailyEstimatedCostLimitUsd.toFixed(2)}). Wait for the UTC daily reset or configure your own API key in Settings > AI Providers.`,
        });
      }
      return;
    }

    // BYOK funding source: enforce platform-wide abuse ceiling FIRST, then personal caps.
    const totalRequests = dailySummary.totalCountedRequests + reservedTotal;
    if (totalRequests >= effectiveLimits.byokDailyRequestCeiling) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Platform-wide daily AI abuse ceiling reached (${totalRequests}/${effectiveLimits.byokDailyRequestCeiling}). Wait for the UTC daily reset.`,
      });
    }

    const byokRequests = dailySummary.byokRequestCount + reservedByok;
    if (byokRequests >= effectiveLimits.dailyRequestLimit) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Personal BYOK daily request limit reached (${byokRequests}/${effectiveLimits.dailyRequestLimit}). Adjust your personal BYOK limit in Settings > AI Usage & Quotas.`,
      });
    }

    if (
      effectiveLimits.dailyTokenLimit !== null &&
      dailySummary.byokTotalTokens >= effectiveLimits.dailyTokenLimit
    ) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Personal BYOK daily token limit reached (${dailySummary.byokTotalTokens.toLocaleString()}/${effectiveLimits.dailyTokenLimit.toLocaleString()} tokens). Adjust your personal BYOK limit in Settings > AI Usage & Quotas.`,
      });
    }

    if (
      effectiveLimits.dailyEstimatedCostLimitUsd !== null &&
      dailySummary.byokTotalCostUsd >= effectiveLimits.dailyEstimatedCostLimitUsd
    ) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Personal BYOK daily spend limit reached ($${dailySummary.byokTotalCostUsd.toFixed(4)} / $${effectiveLimits.dailyEstimatedCostLimitUsd.toFixed(2)}). Adjust your personal BYOK limit in Settings > AI Usage & Quotas.`,
      });
    }
    return;
  }

  // Legacy fallback shape for backward compatibility with direct unit callers
  const counted = params.todayRecords.filter(
    (r) => r.status !== 'quota_exceeded'
  );
  const requestCount = counted.length;

  if (requestCount >= params.quota.dailyRequestLimit) {
    throw new AIProviderError({
      statusCode: 429,
      code: 'QUOTA_EXCEEDED',
      retryable: false,
      message: `Daily AI request quota reached (${requestCount}/${params.quota.dailyRequestLimit}).`,
    });
  }

  if (params.quota.dailyTokenLimit !== null) {
    const totalTokens = counted.reduce((s, r) => s + (r.totalTokens ?? 0), 0);
    if (totalTokens >= params.quota.dailyTokenLimit) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Daily AI token quota reached (${totalTokens.toLocaleString()}/${params.quota.dailyTokenLimit.toLocaleString()} tokens).`,
      });
    }
  }

  if (params.quota.dailyEstimatedCostLimitUsd !== null) {
    const totalCost = counted.reduce(
      (s, r) => s + (r.actualCostUsd ?? r.estimatedCostUsd ?? 0),
      0
    );
    if (totalCost >= params.quota.dailyEstimatedCostLimitUsd) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Daily estimated AI spend limit reached ($${totalCost.toFixed(4)} / $${params.quota.dailyEstimatedCostLimitUsd.toFixed(2)}).`,
      });
    }
  }
}

/**
 * Atomically checks the daily quota (including in-flight reservations in this
 * process), reserves 1 request against the matching funding source, and acquires
 * the user's concurrency slot. Releasing the returned callback frees both the
 * concurrency slot and the in-flight reservation.
 *
 * NOTE: When PostgreSQL is configured (or an explicit `reservationStore` is passed),
 * reservations are coordinated atomically across all API replicas and workers via
 * `ai_usage_reservations`. Otherwise (local non-production dev/tests), reservations
 * fall back to process-local memory.
 */
export async function acquireGuardedAIExecutionSlot(params: {
  userId: string;
  fundingSource: 'platform' | 'byok';
  effectiveLimits: EffectiveAIUsageLimits;
  dailySummary: AIUsageDailySummary;
  getDailySummary?: () => Promise<AIUsageDailySummary>;
  priority?: AIRequestPriority;
  asyncWait?: boolean;
  maxWaitMs?: number;
  signal?: AbortSignal;
  onPreempt?: () => void;
  reservationStore?: AIQuotaReservationStore | null;
}): Promise<() => void | Promise<void>> {
  const priority = params.priority ?? 'interactive';
  const conservative = resolveConservativePlatformReservation();
  const reserveTokens =
    params.fundingSource === 'platform' &&
    params.effectiveLimits.dailyTokenLimit !== null
      ? Math.min(
          conservative.tokensPerRequest,
          params.effectiveLimits.dailyTokenLimit
        )
      : 0;
  const reserveCostUsd =
    params.fundingSource === 'platform' &&
    params.effectiveLimits.dailyEstimatedCostLimitUsd !== null
      ? Math.min(
          conservative.costUsdPerRequest,
          params.effectiveLimits.dailyEstimatedCostLimitUsd
        )
      : 0;

  const sharedStore =
    params.reservationStore !== undefined
      ? params.reservationStore
      : resolveSharedAIQuotaReservationStore();
  if (sharedStore) {
    return sharedStore.acquire({
      userId: params.userId,
      fundingSource: params.fundingSource,
      effectiveLimits: params.effectiveLimits,
      priority,
      reserveTokens,
      reserveCostUsd,
      asyncWait: params.asyncWait,
      maxWaitMs: params.maxWaitMs,
      signal: params.signal,
    });
  }

  const reserveAndWrap = (
    releaseSlot: () => void,
    summaryForCheck: AIUsageDailySummary
  ): (() => void) => {
    const st = getOrCreateUserConcurrencyState(params.userId);
    const remainingTokens =
      params.fundingSource === 'platform' &&
      params.effectiveLimits.dailyTokenLimit !== null
        ? Math.max(
            0,
            params.effectiveLimits.dailyTokenLimit -
              (summaryForCheck.platformTotalTokens +
                summaryForCheck.unknownTotalTokens +
                st.inFlightReservedPlatformTokens)
          )
        : 0;
    const remainingCostUsd =
      params.fundingSource === 'platform' &&
      params.effectiveLimits.dailyEstimatedCostLimitUsd !== null
        ? Math.max(
            0,
            Number(
              (
                params.effectiveLimits.dailyEstimatedCostLimitUsd -
                (summaryForCheck.platformTotalCostUsd +
                  summaryForCheck.unknownTotalCostUsd +
                  st.inFlightReservedPlatformCostUsd)
              ).toFixed(6)
            )
          )
        : 0;
    const effectiveReserveTokens =
      params.fundingSource === 'platform' &&
      params.effectiveLimits.dailyTokenLimit !== null
        ? Math.min(reserveTokens, remainingTokens)
        : 0;
    const effectiveReserveCostUsd =
      params.fundingSource === 'platform' &&
      params.effectiveLimits.dailyEstimatedCostLimitUsd !== null
        ? Math.min(reserveCostUsd, remainingCostUsd)
        : 0;

    try {
      assertDailyQuotaAvailable({
        effectiveLimits: params.effectiveLimits,
        dailySummary: summaryForCheck,
        inFlightReservedPlatform: st.inFlightReservedPlatformRequests,
        inFlightReservedByok: st.inFlightReservedByokRequests,
        inFlightReservedPlatformTokens: st.inFlightReservedPlatformTokens,
        inFlightReservedPlatformCostUsd: st.inFlightReservedPlatformCostUsd,
        pendingPlatformTokenReservation: reserveTokens,
        pendingPlatformCostReservationUsd: reserveCostUsd,
      });
    } catch (err) {
      releaseSlot();
      throw err;
    }

    if (params.fundingSource === 'platform') {
      st.inFlightReservedPlatformRequests += 1;
      st.inFlightReservedPlatformTokens += effectiveReserveTokens;
      st.inFlightReservedPlatformCostUsd = Number(
        (st.inFlightReservedPlatformCostUsd + effectiveReserveCostUsd).toFixed(6)
      );
    } else {
      st.inFlightReservedByokRequests += 1;
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = concurrencyStateByUser.get(params.userId);
      if (cur) {
        if (params.fundingSource === 'platform') {
          cur.inFlightReservedPlatformRequests = Math.max(
            0,
            cur.inFlightReservedPlatformRequests - 1
          );
          cur.inFlightReservedPlatformTokens = Math.max(
            0,
            cur.inFlightReservedPlatformTokens - effectiveReserveTokens
          );
          cur.inFlightReservedPlatformCostUsd = Math.max(
            0,
            Number(
              (
                cur.inFlightReservedPlatformCostUsd - effectiveReserveCostUsd
              ).toFixed(6)
            )
          );
        } else {
          cur.inFlightReservedByokRequests = Math.max(
            0,
            cur.inFlightReservedByokRequests - 1
          );
        }
      }
      releaseSlot();
    };
  };

  if (params.asyncWait) {
    const releaseSlot = await acquireUserAIConcurrencySlotAsync(
      params.userId,
      params.effectiveLimits.maxConcurrentRequests,
      priority,
      {
        maxWaitMs: params.maxWaitMs,
        signal: params.signal,
        onPreempt: params.onPreempt,
      }
    );
    let freshSummary = params.dailySummary;
    if (params.getDailySummary) {
      try {
        freshSummary = await params.getDailySummary();
      } catch (err) {
        releaseSlot();
        throw err;
      }
    }
    return reserveAndWrap(releaseSlot, freshSummary);
  }

  const releaseSlot = acquireUserAIConcurrencySlot(
    params.userId,
    params.effectiveLimits.maxConcurrentRequests,
    priority,
    { onPreempt: params.onPreempt }
  );
  return reserveAndWrap(releaseSlot, params.dailySummary);
}

export function buildAIUsageDashboard(params: {
  userId: string;
  records: readonly AIUsageRecord[];
  quota?: AIUsageQuotaConfig;
  platformLimits?: PlatformAIUsageLimits;
  personalByokLimits?: PersonalByokSafetyLimits;
  dailySummary?: AIUsageDailySummary;
  nowIso?: string;
}): AIUsageDashboardResponse {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const dayStart = getUtcDayStartIso(nowIso);
  const platformLimits =
    params.platformLimits ?? resolvePlatformAIUsageLimits(undefined, nowIso);
  const personalByokLimits =
    params.personalByokLimits ??
    (params.quota
      ? normalizePersonalByokSafetyLimits(params.quota, nowIso)
      : createDefaultPersonalByokSafetyLimits(nowIso));
  const effectivePlatform = resolveEffectiveAIUsageLimits({
    platformLimits,
    personalLimits: personalByokLimits,
    fundingSource: 'platform',
  });
  const effectiveByok = resolveEffectiveAIUsageLimits({
    platformLimits,
    personalLimits: personalByokLimits,
    fundingSource: 'byok',
  });
  const compatQuota: AIUsageQuotaConfig = params.quota ?? {
    dailyRequestLimit: effectiveByok.dailyRequestLimit,
    dailyTokenLimit: effectiveByok.dailyTokenLimit,
    dailyEstimatedCostLimitUsd: effectiveByok.dailyEstimatedCostLimitUsd,
    maxConcurrentRequests: effectiveByok.maxConcurrentRequests,
    connectionTestsPerMinute: effectiveByok.connectionTestsPerMinute,
    updatedAt: personalByokLimits.updatedAt,
  };

  const sorted = [...params.records]
    .map((r) => ({
      ...r,
      fundingSource: normalizeAIUsageFundingSource(r.fundingSource),
    }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  let todayRequestCount = 0;
  let todayTotalTokens = 0;
  let todayEstimatedCost = 0;
  let todayActualCost = 0;
  let todayPlatformCount = 0;
  let todayByokCount = 0;
  let todayUnknownCount = 0;

  let successCount = 0;
  let errorCount = 0;
  let totalTokens = 0;
  let unreportedTokenRequests = 0;
  let totalEstimatedCost = 0;
  let totalActualCost = 0;

  const breakdownMap = new Map<string, AIUsageProviderBreakdown>();

  for (const r of sorted) {
    const isToday = r.createdAt >= dayStart && r.status !== 'quota_exceeded';
    if (isToday) {
      todayRequestCount += 1;
      todayTotalTokens += r.totalTokens ?? 0;
      todayEstimatedCost += r.estimatedCostUsd ?? 0;
      todayActualCost += r.actualCostUsd ?? 0;
      if (r.fundingSource === 'platform') todayPlatformCount += 1;
      else if (r.fundingSource === 'byok') todayByokCount += 1;
      else todayUnknownCount += 1;
    }

    if (r.status === 'success') successCount += 1;
    else errorCount += 1;

    if (r.tokenUsageReported && r.totalTokens !== null) {
      totalTokens += r.totalTokens;
    } else {
      unreportedTokenRequests += 1;
    }
    totalEstimatedCost += r.estimatedCostUsd ?? 0;
    totalActualCost += r.actualCostUsd ?? 0;

    const key = `${r.provider}::${r.model}`;
    let bucket = breakdownMap.get(key);
    if (!bucket) {
      bucket = {
        provider: r.provider,
        model: r.model,
        requestCount: 0,
        successCount: 0,
        errorCount: 0,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        unreportedTokenRequests: 0,
        estimatedCostUsd: 0,
        actualCostUsd: 0,
        hasUnpricedUsage: false,
      };
      breakdownMap.set(key, bucket);
    }
    bucket.requestCount += 1;
    if (r.status === 'success') bucket.successCount += 1;
    else bucket.errorCount += 1;
    if (r.tokenUsageReported && r.totalTokens !== null) {
      bucket.inputTokens += r.inputTokens ?? 0;
      bucket.outputTokens += r.outputTokens ?? 0;
      bucket.totalTokens += r.totalTokens;
    } else {
      bucket.unreportedTokenRequests += 1;
    }
    bucket.estimatedCostUsd = Number(
      (bucket.estimatedCostUsd + (r.estimatedCostUsd ?? 0)).toFixed(6)
    );
    bucket.actualCostUsd = Number(
      (bucket.actualCostUsd + (r.actualCostUsd ?? 0)).toFixed(6)
    );
    if (r.costSource === 'unavailable') {
      bucket.hasUnpricedUsage = true;
    }
  }

  return {
    quota: compatQuota,
    platformLimits,
    personalByokLimits,
    effectiveLimits: {
      platform: effectivePlatform,
      byok: effectiveByok,
    },
    today: {
      requestCount: params.dailySummary
        ? params.dailySummary.totalCountedRequests
        : todayRequestCount,
      totalTokens: params.dailySummary
        ? params.dailySummary.platformTotalTokens +
          params.dailySummary.byokTotalTokens +
          params.dailySummary.unknownTotalTokens
        : todayTotalTokens,
      estimatedCostUsd: Number(todayEstimatedCost.toFixed(6)),
      actualCostUsd: Number(todayActualCost.toFixed(6)),
      activeConcurrentRequests: getActiveConcurrentRequests(params.userId),
      platformRequestCount: params.dailySummary
        ? params.dailySummary.platformRequestCount
        : todayPlatformCount,
      byokRequestCount: params.dailySummary
        ? params.dailySummary.byokRequestCount
        : todayByokCount,
      unknownRequestCount: params.dailySummary
        ? params.dailySummary.unknownRequestCount
        : todayUnknownCount,
    },
    totals: {
      requestCount: sorted.length,
      successCount,
      errorCount,
      totalTokens,
      unreportedTokenRequests,
      estimatedCostUsd: Number(totalEstimatedCost.toFixed(6)),
      actualCostUsd: Number(totalActualCost.toFixed(6)),
    },
    breakdown: Array.from(breakdownMap.values()).sort(
      (a, b) => b.requestCount - a.requestCount
    ),
    recentRequests: sorted.slice(0, 50),
    pricingVersion: AI_PRICING_VERSION,
  };
}
