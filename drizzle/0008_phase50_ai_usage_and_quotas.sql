-- Phase 5.0 Additive Migration: AI Usage Tracking, Cost Accounting & Per-User Guardrails

CREATE TABLE IF NOT EXISTS ai_usage_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  task_type TEXT NOT NULL,
  status TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  token_usage_reported BOOLEAN NOT NULL DEFAULT FALSE,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd DOUBLE PRECISION,
  actual_cost_usd DOUBLE PRECISION,
  cost_source TEXT NOT NULL DEFAULT 'unavailable',
  error_code TEXT,
  error_summary TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_records_user_created
  ON ai_usage_records (user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_usage_records_user_provider
  ON ai_usage_records (user_id, provider, model);

CREATE TABLE IF NOT EXISTS ai_usage_quotas (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily_request_limit INTEGER NOT NULL DEFAULT 250,
  daily_token_limit INTEGER,
  daily_estimated_cost_limit_usd DOUBLE PRECISION,
  max_concurrent_requests INTEGER NOT NULL DEFAULT 4,
  connection_tests_per_minute INTEGER NOT NULL DEFAULT 10,
  updated_at TEXT NOT NULL
);
