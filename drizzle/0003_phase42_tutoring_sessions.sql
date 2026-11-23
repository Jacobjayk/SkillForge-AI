-- Phase 4.2 Additive Migration: Persistent Socratic Tutoring Sessions

CREATE TABLE IF NOT EXISTS tutoring_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  competency_id TEXT NOT NULL REFERENCES competencies(id) ON DELETE CASCADE,
  competency_code TEXT NOT NULL,
  competency_title TEXT NOT NULL,
  learning_objective TEXT NOT NULL,
  subject TEXT NOT NULL,
  instructional_format TEXT NOT NULL,
  selected_strategy_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  current_hint_level INTEGER NOT NULL DEFAULT 0,
  max_hint_level_reached INTEGER NOT NULL DEFAULT 0,
  substantial_assistance_used BOOLEAN NOT NULL DEFAULT FALSE,
  current_question TEXT NOT NULL,
  learner_responses JSONB NOT NULL DEFAULT '[]'::jsonb,
  hints_provided JSONB NOT NULL DEFAULT '[]'::jsonb,
  misconceptions_identified JSONB NOT NULL DEFAULT '[]'::jsonb,
  turns JSONB NOT NULL DEFAULT '[]'::jsonb,
  worked_solution JSONB,
  verification_task JSONB,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts_before_worked_solution INTEGER NOT NULL DEFAULT 3,
  verification_attempts_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  processed_request_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_tutoring_sessions_user_comp
  ON tutoring_sessions (user_id, competency_id);

CREATE INDEX IF NOT EXISTS idx_tutoring_sessions_user_status
  ON tutoring_sessions (user_id, status, updated_at);
