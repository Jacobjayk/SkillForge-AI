import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  AIUsageDailySummary,
  EffectiveAIUsageLimits,
} from '../../shared/types';
import { getPgPool, isPostgresConfigured } from '../../src/db/index.ts';
import { isProductionEnvironment } from '../middleware/auth';
import { AIProviderError } from './providers/errors';

export type ReservationPriority = 'interactive' | 'background';

export interface AcquireSharedQuotaParams {
  userId: string;
  fundingSource: 'platform' | 'byok';
  effectiveLimits: EffectiveAIUsageLimits;
  priority: ReservationPriority;
  ownerId?: string;
  ttlMs?: number;
  reserveTokens?: number;
  reserveCostUsd?: number;
  asyncWait?: boolean;
  maxWaitMs?: number;
  signal?: AbortSignal;
}

export interface AIQuotaReservationStore {
  acquire(params: AcquireSharedQuotaParams): Promise<() => Promise<void>>;
  getActiveCount(userId: string): Promise<number>;
  hasActiveInteractive(userId: string): Promise<boolean>;
}

const DEFAULT_RESERVATION_TTL_MS = 180_000;
const DEFAULT_INTERACTIVE_WAIT_MS = 15_000;

function resolveReservationTtlMs(
  overrideMs?: number,
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = overrideMs ?? Number(env.AI_QUOTA_RESERVATION_TTL_MS || 0);
  if (Number.isFinite(raw) && raw >= 5_000) {
    return Math.min(15 * 60_000, Math.floor(raw));
  }
  return DEFAULT_RESERVATION_TTL_MS;
}

function defaultOwnerId(): string {
  return process.env.WORKER_ID || `api-${process.pid}`;
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ??
        new AIProviderError({
          statusCode: 429,
          code: 'CONCURRENT_LIMIT_REACHED',
          retryable: true,
          message: 'AI reservation wait cancelled.',
        })
    );
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(
        signal?.reason ??
          new AIProviderError({
            statusCode: 429,
            code: 'CONCURRENT_LIMIT_REACHED',
            retryable: true,
            message: 'AI reservation wait cancelled.',
          })
      );
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function checkQuotaInTransaction(params: {
  effectiveLimits: EffectiveAIUsageLimits;
  dailySummary: AIUsageDailySummary;
  reservedPlatformRequests: number;
  reservedByokRequests: number;
  reservedPlatformTokens: number;
  reservedPlatformCostUsd: number;
  pendingPlatformTokenReservation: number;
  pendingPlatformCostReservationUsd: number;
}): void {
  const {
    effectiveLimits,
    dailySummary,
    reservedPlatformRequests,
    reservedByokRequests,
    reservedPlatformTokens,
    reservedPlatformCostUsd,
    pendingPlatformTokenReservation,
    pendingPlatformCostReservationUsd,
  } = params;

  if (effectiveLimits.fundingSource === 'platform') {
    const usedRequests =
      dailySummary.platformRequestCount +
      dailySummary.unknownRequestCount +
      reservedPlatformRequests;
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
          usedTokens + pendingPlatformTokenReservation >
            effectiveLimits.dailyTokenLimit))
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
          usedCost + pendingPlatformCostReservationUsd >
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

  const totalRequests =
    dailySummary.totalCountedRequests +
    reservedPlatformRequests +
    reservedByokRequests;
  if (totalRequests >= effectiveLimits.byokDailyRequestCeiling) {
    throw new AIProviderError({
      statusCode: 429,
      code: 'QUOTA_EXCEEDED',
      retryable: false,
      message: `Platform-wide daily AI abuse ceiling reached (${totalRequests}/${effectiveLimits.byokDailyRequestCeiling}). Wait for the UTC daily reset.`,
    });
  }

  const byokRequests = dailySummary.byokRequestCount + reservedByokRequests;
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
}

export class PostgresAIQuotaReservationStore
  implements AIQuotaReservationStore
{
  private readonly pool?: Pool;

  constructor(pool?: Pool) {
    this.pool = pool;
  }

  private getPool(): Pool {
    return this.pool ?? getPgPool();
  }

  private async withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.getPool().connect();
    try {
      return await fn(client);
    } finally {
      client.release();
    }
  }

  private async tryAcquireOnce(
    params: AcquireSharedQuotaParams
  ): Promise<(() => Promise<void>) | null> {
    const ttlMs = resolveReservationTtlMs(params.ttlMs);
    const ownerId = params.ownerId || defaultOwnerId();
    const reserveTokens = Math.max(0, Math.floor(params.reserveTokens ?? 0));
    const reserveCostUsd = Math.max(
      0,
      Number((params.reserveCostUsd ?? 0).toFixed(6))
    );
    const reservationId = `air-${crypto.randomUUID()}`;

    return this.withClient(async (client) => {
      await client.query('BEGIN');
      try {
        // Per-user transaction-scoped advisory lock serializes API + worker checks.
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `sf_ai_quota:${params.userId}`,
        ]);

        // Reclaim expired reservations using PostgreSQL clock so crashed processes never leak slots.
        await client.query(
          `DELETE FROM ai_usage_reservations
            WHERE user_id = $1
              AND expires_at <= NOW()`,
          [params.userId]
        );

        const resAgg = await client.query<{
          active_interactive: string;
          active_background: string;
          reserved_platform_requests: string;
          reserved_byok_requests: string;
          reserved_platform_tokens: string;
          reserved_platform_cost_usd: string;
        }>(
          `SELECT
             COALESCE(COUNT(*) FILTER (WHERE priority = 'interactive'), 0)::text AS active_interactive,
             COALESCE(COUNT(*) FILTER (WHERE priority = 'background'), 0)::text AS active_background,
             COALESCE(SUM(reserved_requests) FILTER (WHERE funding_source = 'platform'), 0)::text AS reserved_platform_requests,
             COALESCE(SUM(reserved_requests) FILTER (WHERE funding_source = 'byok'), 0)::text AS reserved_byok_requests,
             COALESCE(SUM(reserved_tokens) FILTER (WHERE funding_source = 'platform'), 0)::text AS reserved_platform_tokens,
             COALESCE(SUM(reserved_cost_usd) FILTER (WHERE funding_source = 'platform'), 0)::text AS reserved_platform_cost_usd
           FROM ai_usage_reservations
           WHERE user_id = $1
             AND expires_at > NOW()`,
          [params.userId]
        );
        const aggRow = resAgg.rows[0];
        const activeInteractive = Number(aggRow?.active_interactive ?? 0);
        const activeBackground = Number(aggRow?.active_background ?? 0);
        const activeTotal = activeInteractive + activeBackground;
        const reservedPlatformRequests = Number(
          aggRow?.reserved_platform_requests ?? 0
        );
        const reservedByokRequests = Number(
          aggRow?.reserved_byok_requests ?? 0
        );
        const reservedPlatformTokens = Number(
          aggRow?.reserved_platform_tokens ?? 0
        );
        const reservedPlatformCostUsd = Number(
          Number(aggRow?.reserved_platform_cost_usd ?? 0).toFixed(6)
        );

        // Enforce concurrency + interactive priority across all replicas.
        const maxConcurrent = params.effectiveLimits.maxConcurrentRequests;
        if (params.priority === 'background') {
          if (
            maxConcurrent < 2 ||
            activeInteractive > 0 ||
            activeBackground >= 1 ||
            activeTotal + 1 >= maxConcurrent
          ) {
            await client.query('COMMIT');
            return null;
          }
        } else if (activeTotal >= maxConcurrent) {
          await client.query('COMMIT');
          return null;
        }

        const usageAgg = await client.query<{
          platform_requests: string;
          byok_requests: string;
          unknown_requests: string;
          platform_tokens: string;
          byok_tokens: string;
          unknown_tokens: string;
          platform_cost: string;
          byok_cost: string;
          unknown_cost: string;
        }>(
          `SELECT
             COALESCE(COUNT(*) FILTER (WHERE funding_source = 'platform'), 0)::text AS platform_requests,
             COALESCE(COUNT(*) FILTER (WHERE funding_source = 'byok'), 0)::text AS byok_requests,
             COALESCE(COUNT(*) FILTER (WHERE funding_source NOT IN ('platform', 'byok')), 0)::text AS unknown_requests,
             COALESCE(SUM(COALESCE(total_tokens, 0)) FILTER (WHERE funding_source = 'platform'), 0)::text AS platform_tokens,
             COALESCE(SUM(COALESCE(total_tokens, 0)) FILTER (WHERE funding_source = 'byok'), 0)::text AS byok_tokens,
             COALESCE(SUM(COALESCE(total_tokens, 0)) FILTER (WHERE funding_source NOT IN ('platform', 'byok')), 0)::text AS unknown_tokens,
             COALESCE(SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0)) FILTER (WHERE funding_source = 'platform'), 0)::text AS platform_cost,
             COALESCE(SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0)) FILTER (WHERE funding_source = 'byok'), 0)::text AS byok_cost,
             COALESCE(SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0)) FILTER (WHERE funding_source NOT IN ('platform', 'byok')), 0)::text AS unknown_cost
           FROM ai_usage_records
           WHERE user_id = $1
             AND status <> 'quota_exceeded'
             AND created_at >= to_char(date_trunc('day', NOW() AT TIME ZONE 'UTC'), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
          [params.userId]
        );
        const u = usageAgg.rows[0];
        const platformRequestCount = Number(u?.platform_requests ?? 0);
        const byokRequestCount = Number(u?.byok_requests ?? 0);
        const unknownRequestCount = Number(u?.unknown_requests ?? 0);
        const dailySummary: AIUsageDailySummary = {
          platformRequestCount,
          byokRequestCount,
          unknownRequestCount,
          totalCountedRequests:
            platformRequestCount + byokRequestCount + unknownRequestCount,
          platformTotalTokens: Number(u?.platform_tokens ?? 0),
          byokTotalTokens: Number(u?.byok_tokens ?? 0),
          unknownTotalTokens: Number(u?.unknown_tokens ?? 0),
          platformTotalCostUsd: Number(Number(u?.platform_cost ?? 0).toFixed(6)),
          byokTotalCostUsd: Number(Number(u?.byok_cost ?? 0).toFixed(6)),
          unknownTotalCostUsd: Number(Number(u?.unknown_cost ?? 0).toFixed(6)),
        };

        const remainingTokens =
          params.fundingSource === 'platform' &&
          params.effectiveLimits.dailyTokenLimit !== null
            ? Math.max(
                0,
                params.effectiveLimits.dailyTokenLimit -
                  (dailySummary.platformTotalTokens +
                    dailySummary.unknownTotalTokens +
                    reservedPlatformTokens)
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
                    (dailySummary.platformTotalCostUsd +
                      dailySummary.unknownTotalCostUsd +
                      reservedPlatformCostUsd)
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

        checkQuotaInTransaction({
          effectiveLimits: params.effectiveLimits,
          dailySummary,
          reservedPlatformRequests,
          reservedByokRequests,
          reservedPlatformTokens,
          reservedPlatformCostUsd,
          pendingPlatformTokenReservation: reserveTokens,
          pendingPlatformCostReservationUsd: reserveCostUsd,
        });

        await client.query(
          `INSERT INTO ai_usage_reservations (
             id, user_id, funding_source, priority,
             reserved_requests, reserved_tokens, reserved_cost_usd,
             owner_id, expires_at
           )
           VALUES ($1, $2, $3, $4, 1, $5, $6, $7, NOW() + ($8::bigint * interval '1 millisecond'))`,
          [
            reservationId,
            params.userId,
            params.fundingSource,
            params.priority,
            effectiveReserveTokens,
            effectiveReserveCostUsd,
            ownerId,
            ttlMs,
          ]
        );

        await client.query('COMMIT');

        let released = false;
        return async () => {
          if (released) return;
          released = true;
          await this.withClient(async (releaseClient) => {
            await releaseClient.query(
              `DELETE FROM ai_usage_reservations WHERE id = $1`,
              [reservationId]
            );
          });
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
    });
  }

  async acquire(
    params: AcquireSharedQuotaParams
  ): Promise<() => Promise<void>> {
    const canWait = Boolean(params.asyncWait);
    const maxWaitMs =
      typeof params.maxWaitMs === 'number' && params.maxWaitMs >= 0
        ? params.maxWaitMs
        : params.priority === 'interactive'
          ? DEFAULT_INTERACTIVE_WAIT_MS
          : 0;
    const deadline = Date.now() + maxWaitMs;

    while (true) {
      if (params.signal?.aborted) {
        throw (
          params.signal.reason ??
          new AIProviderError({
            statusCode: 429,
            code: 'CONCURRENT_LIMIT_REACHED',
            retryable: true,
            message: 'AI reservation cancelled.',
          })
        );
      }
      const release = await this.tryAcquireOnce(params);
      if (release) {
        return release;
      }
      if (!canWait || Date.now() >= deadline) {
        throw new AIProviderError({
          statusCode: 429,
          code: 'CONCURRENT_LIMIT_REACHED',
          retryable: true,
          message:
            params.priority === 'background'
              ? 'Background AI task yielded to interactive capacity limits.'
              : `Concurrent AI request limit reached (${params.effectiveLimits.maxConcurrentRequests} active across instances).`,
        });
      }
      const waitMs = Math.min(
        250 + Math.floor(Math.random() * 150),
        Math.max(25, deadline - Date.now())
      );
      await sleepWithSignal(waitMs, params.signal);
    }
  }

  async getActiveCount(userId: string): Promise<number> {
    return this.withClient(async (client) => {
      const res = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
           FROM ai_usage_reservations
          WHERE user_id = $1
            AND expires_at > NOW()`,
        [userId]
      );
      return Number(res.rows[0]?.cnt ?? 0);
    });
  }

  async hasActiveInteractive(userId: string): Promise<boolean> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `SELECT id
           FROM ai_usage_reservations
          WHERE user_id = $1
            AND priority = 'interactive'
            AND expires_at > NOW()
          LIMIT 1`,
        [userId]
      );
      return Boolean(res.rows[0]);
    });
  }
}

let testStoreOverride: AIQuotaReservationStore | null | undefined = undefined;
let cachedPgStore: PostgresAIQuotaReservationStore | null = null;

export function setSharedAIQuotaReservationStoreForTesting(
  store: AIQuotaReservationStore | null | undefined
): void {
  testStoreOverride = store;
}

export function resolveSharedAIQuotaReservationStore(
  env: NodeJS.ProcessEnv = process.env
): AIQuotaReservationStore | null {
  if (testStoreOverride !== undefined) {
    return testStoreOverride;
  }
  if (isPostgresConfigured(env)) {
    if (!cachedPgStore) {
      cachedPgStore = new PostgresAIQuotaReservationStore();
    }
    return cachedPgStore;
  }
  if (isProductionEnvironment(env)) {
    throw new AIProviderError({
      statusCode: 503,
      code: 'QUOTA_STORE_UNAVAILABLE',
      retryable: true,
      message:
        'Shared PostgreSQL AI quota reservation store is unavailable in production.',
    });
  }
  return null;
}
