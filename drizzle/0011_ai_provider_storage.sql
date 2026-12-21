-- Phase 1B.1 Additive Migration: PostgreSQL-Backed AI Provider Storage & Model Routing
-- Stores ONLY AES-256-GCM encrypted API keys (never plaintext keys and never master keys).
-- Strictly additive and idempotent.

CREATE TABLE IF NOT EXISTS user_ai_providers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (
    provider IN ('gemini', 'openai', 'anthropic', 'openrouter', 'openai_compatible')
  ),
  model TEXT NOT NULL,
  base_url TEXT,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  encrypted_api_key JSONB,
  encryption_alg TEXT,
  encryption_key_version TEXT,
  key_fingerprint TEXT NOT NULL DEFAULT '',
  last_tested_at TEXT,
  last_test_status TEXT CHECK (
    last_test_status IS NULL OR last_test_status IN ('ok', 'error')
  ),
  last_test_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_ai_providers_user_created
  ON user_ai_providers (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_ai_providers_user_active
  ON user_ai_providers (user_id, is_active);

-- Enforce at most one active BYOK provider per user across concurrent instances.
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_ai_providers_one_active
  ON user_ai_providers (user_id)
  WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS user_ai_routing (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  default_target JSONB,
  task_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
  fallback_chain JSONB NOT NULL,
  fallback_consent_acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
