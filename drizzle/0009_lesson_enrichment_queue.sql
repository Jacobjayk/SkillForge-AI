-- Additive Migration: Sequential Background Lesson Enrichment Queue

CREATE TABLE IF NOT EXISTS lesson_enrichment_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  lesson_title TEXT NOT NULL,
  curriculum_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')),
  priority INTEGER NOT NULL DEFAULT 100,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  next_retry_at TEXT,
  last_error TEXT,
  last_error_code TEXT,
  last_error_category TEXT,
  retryable BOOLEAN NOT NULL DEFAULT TRUE,
  started_at TEXT,
  completed_at TEXT,
  cancelled_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lesson_enrichment_jobs_user_path_lesson
  ON lesson_enrichment_jobs (user_id, learning_path_id, lesson_id);

CREATE INDEX IF NOT EXISTS idx_lesson_enrichment_jobs_user_path_status
  ON lesson_enrichment_jobs (user_id, learning_path_id, status);

CREATE INDEX IF NOT EXISTS idx_lesson_enrichment_jobs_learning_path
  ON lesson_enrichment_jobs (learning_path_id);

CREATE INDEX IF NOT EXISTS idx_lesson_enrichment_jobs_status_priority
  ON lesson_enrichment_jobs (status, priority DESC, created_at ASC, id ASC);
