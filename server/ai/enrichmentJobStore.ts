import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type {
  EnrichmentErrorCategory,
  LessonEnrichmentJob,
  LessonEnrichmentJobStatus,
} from '../../shared/types';
import { getPgPool } from '../../src/db/index.ts';

export interface ClaimedEnrichmentJob extends LessonEnrichmentJob {
  workerId: string;
  leaseToken: string;
  lockedAt: string;
  heartbeatAt: string;
  leaseExpiresAt: string;
}

export interface ClaimNextJobParams {
  workerId: string;
  leaseDurationMs: number;
  leaseToken?: string;
  excludeUserIds?: string[];
}

export interface RenewLeaseParams {
  jobId: string;
  workerId: string;
  leaseToken: string;
  leaseDurationMs: number;
}

export interface LeaseIdentityParams {
  jobId: string;
  workerId: string;
  leaseToken: string;
}

export interface RetryJobIfOwnedParams extends LeaseIdentityParams {
  backoffMs: number;
  error: string;
  errorCode: string | null;
  errorCategory: EnrichmentErrorCategory | null;
  preserveAttemptCount?: boolean;
}

export interface FailJobIfOwnedParams extends LeaseIdentityParams {
  error: string;
  errorCode: string | null;
  errorCategory: EnrichmentErrorCategory | null;
}

export interface CancelJobIfOwnedParams extends LeaseIdentityParams {
  reason: string;
}

export interface ReleaseJobOnShutdownParams extends LeaseIdentityParams {
  reason?: string;
}

export interface SchemaCompatibilityResult {
  ok: boolean;
  missingMigrations: string[];
  missingItems: string[];
}

export const REQUIRED_SCHEMA_CHECKS: ReadonlyArray<{
  migration: string;
  table: string;
  columns: readonly string[];
}> = [
  {
    migration: '0011_ai_provider_storage.sql',
    table: 'user_ai_providers',
    columns: ['encrypted_api_key', 'encryption_alg', 'encryption_key_version'],
  },
  {
    migration: '0011_ai_provider_storage.sql',
    table: 'user_ai_routing',
    columns: ['fallback_consent_acknowledged'],
  },
  {
    migration: '0012_distributed_enrichment_and_quota_reservations.sql',
    table: 'lesson_enrichment_jobs',
    columns: [
      'worker_id',
      'locked_at',
      'lease_expires_at',
      'heartbeat_at',
      'lease_token',
      'force_refresh',
    ],
  },
  {
    migration: '0012_distributed_enrichment_and_quota_reservations.sql',
    table: 'ai_usage_reservations',
    columns: [
      'funding_source',
      'priority',
      'reserved_requests',
      'reserved_tokens',
      'reserved_cost_usd',
      'owner_id',
      'expires_at',
    ],
  },
];

export function checkSchemaCompatibilityFromMetadata(
  tableColumns: Map<string, Set<string>>
): SchemaCompatibilityResult {
  const missingMigrations = new Set<string>();
  const missingItems: string[] = [];

  for (const check of REQUIRED_SCHEMA_CHECKS) {
    const cols = tableColumns.get(check.table);
    if (!cols) {
      missingMigrations.add(check.migration);
      missingItems.push(`table ${check.table}`);
      continue;
    }
    for (const col of check.columns) {
      if (!cols.has(col)) {
        missingMigrations.add(check.migration);
        missingItems.push(`column ${check.table}.${col}`);
      }
    }
  }

  return {
    ok: missingItems.length === 0,
    missingMigrations: Array.from(missingMigrations),
    missingItems,
  };
}

export interface DistributedEnrichmentJobStore {
  verifySchemaCompatibility(): Promise<SchemaCompatibilityResult>;
  reclaimExhaustedExpiredLeases(): Promise<number>;
  claimNextJob(params: ClaimNextJobParams): Promise<ClaimedEnrichmentJob | null>;
  renewLease(
    params: RenewLeaseParams
  ): Promise<{ renewed: boolean; leaseExpiresAt?: string }>;
  verifyLeaseOwnership(params: LeaseIdentityParams): Promise<boolean>;
  completeJobIfOwned(params: LeaseIdentityParams): Promise<boolean>;
  retryJobIfOwned(params: RetryJobIfOwnedParams): Promise<boolean>;
  failJobIfOwned(params: FailJobIfOwnedParams): Promise<boolean>;
  cancelJobIfOwned(params: CancelJobIfOwnedParams): Promise<boolean>;
  releaseJobOnShutdownIfOwned(
    params: ReleaseJobOnShutdownParams
  ): Promise<boolean>;
}

interface PgJobRow {
  id: string;
  user_id: string;
  learning_path_id: string;
  module_id: string;
  lesson_id: string;
  lesson_title: string;
  curriculum_version: string;
  status: string;
  priority: number;
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  last_error_category: string | null;
  retryable: boolean;
  started_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  worker_id: string | null;
  locked_at: Date | string | null;
  lease_expires_at: Date | string | null;
  heartbeat_at: Date | string | null;
  lease_token: string | null;
  force_refresh: boolean | null;
  created_at: string;
  updated_at: string;
}

function toIsoStringOrNull(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapPgJobRow(r: PgJobRow): LessonEnrichmentJob {
  return {
    id: r.id,
    userId: r.user_id,
    learningPathId: r.learning_path_id,
    moduleId: r.module_id,
    lessonId: r.lesson_id,
    lessonTitle: r.lesson_title,
    curriculumVersion: r.curriculum_version,
    status: r.status as LessonEnrichmentJobStatus,
    priority: Number(r.priority),
    attemptCount: Number(r.attempt_count),
    maxAttempts: Number(r.max_attempts),
    nextRetryAt: r.next_retry_at ?? null,
    lastError: r.last_error ?? null,
    lastErrorCode: r.last_error_code ?? null,
    lastErrorCategory: (r.last_error_category as EnrichmentErrorCategory | null) ?? null,
    retryable: Boolean(r.retryable),
    startedAt: r.started_at ?? null,
    completedAt: r.completed_at ?? null,
    cancelledAt: r.cancelled_at ?? null,
    workerId: r.worker_id ?? null,
    lockedAt: toIsoStringOrNull(r.locked_at),
    leaseExpiresAt: toIsoStringOrNull(r.lease_expires_at),
    heartbeatAt: toIsoStringOrNull(r.heartbeat_at),
    leaseToken: r.lease_token ?? null,
    forceRefresh: Boolean(r.force_refresh),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function sanitizeLeaseDurationMs(value: number): number {
  if (!Number.isFinite(value) || value < 1_000) return 60_000;
  return Math.min(15 * 60_000, Math.floor(value));
}

function sanitizeBackoffMs(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(60 * 60_000, Math.floor(value));
}

const PG_UTC_NOW_TEXT = `to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export class PostgresEnrichmentJobStore
  implements DistributedEnrichmentJobStore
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

  async verifySchemaCompatibility(): Promise<SchemaCompatibilityResult> {
    const tables = Array.from(
      new Set(REQUIRED_SCHEMA_CHECKS.map((c) => c.table))
    );
    return this.withClient(async (client) => {
      const tblRes = await client.query<{ table_name: string }>(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = ANY($1::text[])`,
        [tables]
      );
      const colRes = await client.query<{
        table_name: string;
        column_name: string;
      }>(
        `SELECT table_name, column_name
           FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = ANY($1::text[])`,
        [tables]
      );
      const metadata = new Map<string, Set<string>>();
      for (const row of tblRes.rows) {
        metadata.set(row.table_name, new Set<string>());
      }
      for (const row of colRes.rows) {
        const set = metadata.get(row.table_name) ?? new Set<string>();
        set.add(row.column_name);
        metadata.set(row.table_name, set);
      }
      return checkSchemaCompatibilityFromMetadata(metadata);
    });
  }

  async reclaimExhaustedExpiredLeases(): Promise<number> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE lesson_enrichment_jobs
            SET status = 'failed',
                next_retry_at = NULL,
                last_error = 'Worker lease expired after maximum enrichment attempts.',
                last_error_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
                last_error_category = 'server_error',
                retryable = FALSE,
                worker_id = NULL,
                locked_at = NULL,
                lease_expires_at = NULL,
                heartbeat_at = NULL,
                lease_token = NULL,
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE status = 'processing'
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at <= NOW()
            AND attempt_count >= max_attempts
          RETURNING id`
      );
      return res.rowCount ?? res.rows.length;
    });
  }

  async claimNextJob(
    params: ClaimNextJobParams
  ): Promise<ClaimedEnrichmentJob | null> {
    const leaseDurationMs = sanitizeLeaseDurationMs(params.leaseDurationMs);
    const leaseToken = params.leaseToken || crypto.randomUUID();
    const excludeUserIds = params.excludeUserIds ?? [];

    return this.withClient(async (client) => {
      await client.query('BEGIN');
      try {
        // Ensure exhausted expired leases cannot stay stuck in 'processing'.
        await client.query(
          `UPDATE lesson_enrichment_jobs
              SET status = 'failed',
                  next_retry_at = NULL,
                  last_error = 'Worker lease expired after maximum enrichment attempts.',
                  last_error_code = 'LEASE_EXPIRED_MAX_ATTEMPTS',
                  last_error_category = 'server_error',
                  retryable = FALSE,
                  worker_id = NULL,
                  locked_at = NULL,
                  lease_expires_at = NULL,
                  heartbeat_at = NULL,
                  lease_token = NULL,
                  updated_at = ${PG_UTC_NOW_TEXT}
            WHERE status = 'processing'
              AND lease_expires_at IS NOT NULL
              AND lease_expires_at <= NOW()
              AND attempt_count >= max_attempts`
        );

        const selectRes = await client.query<PgJobRow>(
          `SELECT j.*
             FROM lesson_enrichment_jobs j
            WHERE (
                    (
                      j.status = 'pending'
                      AND (
                        j.next_retry_at IS NULL
                        OR j.next_retry_at::timestamptz <= NOW()
                      )
                    )
                    OR (
                      j.status = 'processing'
                      AND j.lease_expires_at IS NOT NULL
                      AND j.lease_expires_at <= NOW()
                      AND j.attempt_count < j.max_attempts
                    )
                  )
              AND NOT EXISTS (
                    SELECT 1
                      FROM lesson_enrichment_jobs active
                     WHERE active.user_id = j.user_id
                       AND active.status = 'processing'
                       AND active.lease_expires_at IS NOT NULL
                       AND active.lease_expires_at > NOW()
                       AND active.id <> j.id
                  )
              AND (cardinality($1::text[]) = 0 OR j.user_id <> ALL($1::text[]))
            ORDER BY
              CASE
                WHEN EXISTS (
                  SELECT 1
                    FROM ai_usage_reservations r
                   WHERE r.user_id = j.user_id
                     AND r.priority = 'interactive'
                     AND r.expires_at > NOW()
                ) THEN 1
                ELSE 0
              END ASC,
              j.priority DESC,
              j.created_at ASC,
              j.id ASC
            FOR UPDATE OF j SKIP LOCKED
            LIMIT 1`,
          [excludeUserIds]
        );

        const candidate = selectRes.rows[0];
        if (!candidate) {
          await client.query('COMMIT');
          return null;
        }

        const updateRes = await client.query<PgJobRow>(
          `UPDATE lesson_enrichment_jobs
              SET status = 'processing',
                  worker_id = $2,
                  lease_token = $3,
                  locked_at = NOW(),
                  heartbeat_at = NOW(),
                  lease_expires_at = NOW() + ($4::bigint * interval '1 millisecond'),
                  attempt_count = attempt_count + 1,
                  next_retry_at = NULL,
                  started_at = ${PG_UTC_NOW_TEXT},
                  updated_at = ${PG_UTC_NOW_TEXT}
            WHERE id = $1
            RETURNING *`,
          [candidate.id, params.workerId, leaseToken, leaseDurationMs]
        );

        await client.query('COMMIT');
        const updated = updateRes.rows[0];
        if (!updated) return null;
        const mapped = mapPgJobRow(updated);
        return {
          ...mapped,
          workerId: mapped.workerId ?? params.workerId,
          leaseToken: mapped.leaseToken ?? leaseToken,
          lockedAt: mapped.lockedAt ?? new Date().toISOString(),
          heartbeatAt: mapped.heartbeatAt ?? new Date().toISOString(),
          leaseExpiresAt:
            mapped.leaseExpiresAt ??
            new Date(Date.now() + leaseDurationMs).toISOString(),
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      }
    });
  }

  async renewLease(
    params: RenewLeaseParams
  ): Promise<{ renewed: boolean; leaseExpiresAt?: string }> {
    const leaseDurationMs = sanitizeLeaseDurationMs(params.leaseDurationMs);
    return this.withClient(async (client) => {
      const res = await client.query<{ lease_expires_at: Date | string }>(
        `UPDATE lesson_enrichment_jobs
            SET heartbeat_at = NOW(),
                lease_expires_at = NOW() + ($4::bigint * interval '1 millisecond'),
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          RETURNING lease_expires_at`,
        [params.jobId, params.workerId, params.leaseToken, leaseDurationMs]
      );
      if (!res.rows[0]) {
        return { renewed: false };
      }
      return {
        renewed: true,
        leaseExpiresAt:
          toIsoStringOrNull(res.rows[0].lease_expires_at) ?? undefined,
      };
    });
  }

  async verifyLeaseOwnership(params: LeaseIdentityParams): Promise<boolean> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `SELECT id
           FROM lesson_enrichment_jobs
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          LIMIT 1`,
        [params.jobId, params.workerId, params.leaseToken]
      );
      return Boolean(res.rows[0]);
    });
  }

  async completeJobIfOwned(params: LeaseIdentityParams): Promise<boolean> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE lesson_enrichment_jobs
            SET status = 'completed',
                next_retry_at = NULL,
                last_error = NULL,
                last_error_code = NULL,
                last_error_category = NULL,
                retryable = FALSE,
                completed_at = ${PG_UTC_NOW_TEXT},
                worker_id = NULL,
                locked_at = NULL,
                lease_expires_at = NULL,
                heartbeat_at = NULL,
                lease_token = NULL,
                force_refresh = FALSE,
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          RETURNING id`,
        [params.jobId, params.workerId, params.leaseToken]
      );
      return Boolean(res.rows[0]);
    });
  }

  async retryJobIfOwned(params: RetryJobIfOwnedParams): Promise<boolean> {
    const backoffMs = sanitizeBackoffMs(params.backoffMs);
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE lesson_enrichment_jobs
            SET status = 'pending',
                attempt_count = CASE
                  WHEN $8::boolean THEN GREATEST(0, attempt_count - 1)
                  ELSE attempt_count
                END,
                next_retry_at = to_char((NOW() + ($4::bigint * interval '1 millisecond')) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                last_error = $5,
                last_error_code = $6,
                last_error_category = $7,
                retryable = TRUE,
                worker_id = NULL,
                locked_at = NULL,
                lease_expires_at = NULL,
                heartbeat_at = NULL,
                lease_token = NULL,
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          RETURNING id`,
        [
          params.jobId,
          params.workerId,
          params.leaseToken,
          backoffMs,
          params.error,
          params.errorCode,
          params.errorCategory,
          Boolean(params.preserveAttemptCount),
        ]
      );
      return Boolean(res.rows[0]);
    });
  }

  async failJobIfOwned(params: FailJobIfOwnedParams): Promise<boolean> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE lesson_enrichment_jobs
            SET status = 'failed',
                next_retry_at = NULL,
                last_error = $4,
                last_error_code = $5,
                last_error_category = $6,
                retryable = FALSE,
                worker_id = NULL,
                locked_at = NULL,
                lease_expires_at = NULL,
                heartbeat_at = NULL,
                lease_token = NULL,
                force_refresh = FALSE,
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          RETURNING id`,
        [
          params.jobId,
          params.workerId,
          params.leaseToken,
          params.error,
          params.errorCode,
          params.errorCategory,
        ]
      );
      return Boolean(res.rows[0]);
    });
  }

  async cancelJobIfOwned(params: CancelJobIfOwnedParams): Promise<boolean> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE lesson_enrichment_jobs
            SET status = 'cancelled',
                next_retry_at = NULL,
                last_error = $4,
                cancelled_at = ${PG_UTC_NOW_TEXT},
                worker_id = NULL,
                locked_at = NULL,
                lease_expires_at = NULL,
                heartbeat_at = NULL,
                lease_token = NULL,
                force_refresh = FALSE,
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          RETURNING id`,
        [params.jobId, params.workerId, params.leaseToken, params.reason]
      );
      return Boolean(res.rows[0]);
    });
  }

  async releaseJobOnShutdownIfOwned(
    params: ReleaseJobOnShutdownParams
  ): Promise<boolean> {
    return this.withClient(async (client) => {
      const res = await client.query<{ id: string }>(
        `UPDATE lesson_enrichment_jobs
            SET status = 'pending',
                attempt_count = GREATEST(0, attempt_count - 1),
                next_retry_at = NULL,
                last_error = $4,
                retryable = TRUE,
                worker_id = NULL,
                locked_at = NULL,
                lease_expires_at = NULL,
                heartbeat_at = NULL,
                lease_token = NULL,
                updated_at = ${PG_UTC_NOW_TEXT}
          WHERE id = $1
            AND status = 'processing'
            AND worker_id = $2
            AND lease_token = $3
            AND lease_expires_at IS NOT NULL
            AND lease_expires_at > NOW()
          RETURNING id`,
        [
          params.jobId,
          params.workerId,
          params.leaseToken,
          params.reason ?? 'Worker shut down gracefully before job finished.',
        ]
      );
      return Boolean(res.rows[0]);
    });
  }
}
