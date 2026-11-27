-- Phase 4.6 Additive Migration: Persistent Long-Term Retention & Interleaved Revision Sessions

CREATE TABLE IF NOT EXISTS retention_revision_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  learning_path_title TEXT NOT NULL,
  subject TEXT NOT NULL,
  instructional_format TEXT NOT NULL,
  title TEXT NOT NULL,
  workflow_mode TEXT NOT NULL,
  session_category TEXT NOT NULL,
  status TEXT NOT NULL,
  current_slot_index INTEGER NOT NULL DEFAULT 0,
  slots JSONB NOT NULL DEFAULT '[]'::jsonb,
  attempts JSONB NOT NULL DEFAULT '[]'::jsonb,
  recent_fingerprints JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  processed_request_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_retention_revision_sessions_user_path
  ON retention_revision_sessions (user_id, learning_path_id);

CREATE INDEX IF NOT EXISTS idx_retention_revision_sessions_user_status
  ON retention_revision_sessions (user_id, status, updated_at);
