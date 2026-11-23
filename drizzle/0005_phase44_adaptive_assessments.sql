-- Phase 4.4: Adaptive Assessment & Evidence-Based Mastery Verification Persistence
-- Additive migration preserving all Phase 1-4.3 tables and constraints.

CREATE TABLE IF NOT EXISTS assessment_blueprints (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  module_id TEXT,
  competency_id TEXT REFERENCES competencies(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  instructional_format TEXT NOT NULL,
  is_programming_domain BOOLEAN NOT NULL DEFAULT FALSE,
  assessment_type TEXT NOT NULL,
  title TEXT NOT NULL,
  purpose TEXT NOT NULL,
  scope_summary TEXT NOT NULL,
  blueprint_payload JSONB NOT NULL,
  total_items INTEGER NOT NULL,
  estimated_minutes INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  validated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assessment_blueprints_user_path
  ON assessment_blueprints (user_id, learning_path_id, created_at);

CREATE TABLE IF NOT EXISTS adaptive_assessment_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blueprint_id TEXT NOT NULL REFERENCES assessment_blueprints(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  module_id TEXT,
  competency_id TEXT REFERENCES competencies(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  assessment_type TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  blueprint JSONB NOT NULL,
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  responses JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_item_index INTEGER NOT NULL DEFAULT 0,
  hints_used_by_item JSONB NOT NULL DEFAULT '{}'::jsonb,
  self_reported_assisted BOOLEAN NOT NULL DEFAULT FALSE,
  item_evaluations JSONB,
  report JSONB,
  evidence_ids_recorded JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  processed_request_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TEXT NOT NULL,
  started_at TEXT,
  expires_at TEXT,
  submitted_at TEXT,
  completed_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_adaptive_assessment_sessions_user_path
  ON adaptive_assessment_sessions (user_id, learning_path_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_adaptive_assessment_sessions_user_status
  ON adaptive_assessment_sessions (user_id, status, updated_at);
