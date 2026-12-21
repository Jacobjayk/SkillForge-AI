-- Phase 1A Additive Migration: AI Quota Separation & Funding-Source Accounting
-- Backward-compatible and idempotent. Historical ai_usage_records remain 'unknown'
-- rather than fabricating attribution.

ALTER TABLE ai_usage_records
  ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'unknown';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_ai_usage_records_funding_source'
  ) THEN
    ALTER TABLE ai_usage_records
      ADD CONSTRAINT chk_ai_usage_records_funding_source
      CHECK (funding_source IN ('platform', 'byok', 'unknown'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_ai_usage_records_user_funding_created
  ON ai_usage_records (user_id, funding_source, created_at);

-- Personal BYOK safety limits are optional/nullable; null means no additional
-- personal cap below the platform-enforced ceiling.
ALTER TABLE ai_usage_quotas
  ALTER COLUMN daily_request_limit DROP NOT NULL,
  ALTER COLUMN max_concurrent_requests DROP NOT NULL,
  ALTER COLUMN connection_tests_per_minute DROP NOT NULL;

ALTER TABLE ai_usage_quotas
  ALTER COLUMN daily_request_limit DROP DEFAULT,
  ALTER COLUMN max_concurrent_requests DROP DEFAULT,
  ALTER COLUMN connection_tests_per_minute DROP DEFAULT;

-- Server/admin-only platform limit overrides (never writable by ordinary learners).
ALTER TABLE ai_usage_quotas
  ADD COLUMN IF NOT EXISTS admin_platform_daily_request_limit INTEGER,
  ADD COLUMN IF NOT EXISTS admin_platform_daily_token_limit INTEGER,
  ADD COLUMN IF NOT EXISTS admin_platform_daily_cost_limit_usd DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS admin_platform_max_concurrent_requests INTEGER,
  ADD COLUMN IF NOT EXISTS admin_platform_connection_tests_per_minute INTEGER,
  ADD COLUMN IF NOT EXISTS admin_platform_byok_daily_request_ceiling INTEGER;
