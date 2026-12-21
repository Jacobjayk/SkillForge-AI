-- Additive Migration: Distributed PostgreSQL Lesson Enrichment Leases & Shared AI Quota Reservations (Phase 1B.2)

ALTER TABLE lesson_enrichment_jobs
  ADD COLUMN IF NOT EXISTS worker_id TEXT,
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS heartbeat_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lease_token TEXT,
  ADD COLUMN IF NOT EXISTS force_refresh BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_lesson_enrichment_jobs_claimable
  ON lesson_enrichment_jobs (status, priority DESC, created_at ASC)
  WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_lesson_enrichment_jobs_lease_expiry
  ON lesson_enrichment_jobs (lease_expires_at)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_lesson_enrichment_jobs_user_active_lease
  ON lesson_enrichment_jobs (user_id, lease_expires_at)
  WHERE status = 'processing';

CREATE TABLE IF NOT EXISTS ai_usage_reservations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  funding_source TEXT NOT NULL CHECK (funding_source IN ('platform', 'byok')),
  priority TEXT NOT NULL CHECK (priority IN ('interactive', 'background')),
  reserved_requests INTEGER NOT NULL DEFAULT 1 CHECK (reserved_requests >= 0),
  reserved_tokens INTEGER NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  reserved_cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (reserved_cost_usd >= 0),
  owner_id TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_reservations_user_expires
  ON ai_usage_reservations (user_id, expires_at);

CREATE INDEX IF NOT EXISTS idx_ai_usage_reservations_expires
  ON ai_usage_reservations (expires_at);
