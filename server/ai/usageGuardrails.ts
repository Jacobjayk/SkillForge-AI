import type {
  AIUsageDashboardResponse,
  AIUsageProviderBreakdown,
  AIUsageQuotaConfig,
  AIUsageRecord,
  AIUsageTaskType,
} from '../../shared/types';
import { AI_PRICING_VERSION } from './pricingRegistry';
import { AIProviderError } from './providers/errors';

export const MAX_AI_USAGE_RECORDS_IN_STATE = 500;

export function createDefaultAIUsageQuota(
  nowIso = new Date().toISOString(),
  env: NodeJS.ProcessEnv = process.env
): AIUsageQuotaConfig {
  const dailyReq = Number(env.AI_DEFAULT_DAILY_REQUEST_LIMIT || 200);
  const maxConc = Number(env.AI_DEFAULT_MAX_CONCURRENT_REQUESTS || 4);
  const connPerMin = Number(env.AI_DEFAULT_CONNECTION_TESTS_PER_MIN || 6);
  return {
    dailyRequestLimit:
      Number.isFinite(dailyReq) && dailyReq >= 1 ? Math.floor(dailyReq) : 200,
    dailyTokenLimit: null,
    dailyEstimatedCostLimitUsd: null,
    maxConcurrentRequests:
      Number.isFinite(maxConc) && maxConc >= 1 ? Math.floor(maxConc) : 4,
    connectionTestsPerMinute:
      Number.isFinite(connPerMin) && connPerMin >= 1 ? Math.floor(connPerMin) : 6,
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
      ? Math.max(1, Math.min(10_000, Math.floor(raw.dailyRequestLimit)))
      : defaults.dailyRequestLimit;

  const dailyTokenLimit =
    raw.dailyTokenLimit === null || raw.dailyTokenLimit === undefined
      ? null
      : typeof raw.dailyTokenLimit === 'number' &&
          Number.isFinite(raw.dailyTokenLimit) &&
          raw.dailyTokenLimit >= 100
        ? Math.min(100_000_000, Math.floor(raw.dailyTokenLimit))
        : null;

  const dailyEstimatedCostLimitUsd =
    raw.dailyEstimatedCostLimitUsd === null ||
    raw.dailyEstimatedCostLimitUsd === undefined
      ? null
      : typeof raw.dailyEstimatedCostLimitUsd === 'number' &&
          Number.isFinite(raw.dailyEstimatedCostLimitUsd) &&
          raw.dailyEstimatedCostLimitUsd > 0
        ? Number(Math.min(1000, raw.dailyEstimatedCostLimitUsd).toFixed(4))
        : null;

  const maxConcurrentRequests =
    typeof raw.maxConcurrentRequests === 'number' &&
    Number.isFinite(raw.maxConcurrentRequests)
      ? Math.max(1, Math.min(20, Math.floor(raw.maxConcurrentRequests)))
      : defaults.maxConcurrentRequests;

  const connectionTestsPerMinute =
    typeof raw.connectionTestsPerMinute === 'number' &&
    Number.isFinite(raw.connectionTestsPerMinute)
      ? Math.max(1, Math.min(60, Math.floor(raw.connectionTestsPerMinute)))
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

export function assertDailyQuotaAvailable(params: {
  quota: AIUsageQuotaConfig;
  todayRecords: readonly AIUsageRecord[];
}): void {
  // Count requests that actually ran or succeeded (exclude quota_exceeded rejections from inflating count)
  const counted = params.todayRecords.filter(
    (r) => r.status !== 'quota_exceeded'
  );
  const requestCount = counted.length;

  if (requestCount >= params.quota.dailyRequestLimit) {
    throw new AIProviderError({
      statusCode: 429,
      code: 'QUOTA_EXCEEDED',
      retryable: false,
      message: `Daily AI request quota reached (${requestCount}/${params.quota.dailyRequestLimit}). Increase your limit in Settings > AI Usage & Quotas.`,
    });
  }

  if (params.quota.dailyTokenLimit !== null) {
    const totalTokens = counted.reduce((s, r) => s + (r.totalTokens ?? 0), 0);
    if (totalTokens >= params.quota.dailyTokenLimit) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: `Daily AI token quota reached (${totalTokens.toLocaleString()}/${params.quota.dailyTokenLimit.toLocaleString()} tokens). Increase your limit in Settings > AI Usage & Quotas.`,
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
        message: `Daily estimated AI spend limit reached ($${totalCost.toFixed(4)} / $${params.quota.dailyEstimatedCostLimitUsd.toFixed(2)}). Increase your limit in Settings > AI Usage & Quotas.`,
      });
    }
  }
}

export function buildAIUsageDashboard(params: {
  userId: string;
  records: readonly AIUsageRecord[];
  quota: AIUsageQuotaConfig;
  nowIso?: string;
}): AIUsageDashboardResponse {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const dayStart = getUtcDayStartIso(nowIso);

  const sorted = [...params.records].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );

  let todayRequestCount = 0;
  let todayTotalTokens = 0;
  let todayEstimatedCost = 0;
  let todayActualCost = 0;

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
    quota: params.quota,
    today: {
      requestCount: todayRequestCount,
      totalTokens: todayTotalTokens,
      estimatedCostUsd: Number(todayEstimatedCost.toFixed(6)),
      actualCostUsd: Number(todayActualCost.toFixed(6)),
      activeConcurrentRequests: getActiveConcurrentRequests(params.userId),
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
