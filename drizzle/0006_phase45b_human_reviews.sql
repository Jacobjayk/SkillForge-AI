-- Phase 4.5B: Human Review Backend Persistence & Immutable Audit Trail
-- Additive migration preserving all Phase 1-4.4 tables and constraints.

ALTER TABLE adaptive_assessment_sessions
  ADD COLUMN IF NOT EXISTS human_review_id TEXT,
  ADD COLUMN IF NOT EXISTS human_review_status TEXT,
  ADD COLUMN IF NOT EXISTS human_review_decision TEXT,
  ADD COLUMN IF NOT EXISTS human_reviewed_at TEXT,
  ADD COLUMN IF NOT EXISTS human_reviewed_by TEXT,
  ADD COLUMN IF NOT EXISTS resubmission_requested BOOLEAN DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS human_reviews (
  id TEXT PRIMARY KEY,
  assessment_session_id TEXT NOT NULL REFERENCES adaptive_assessment_sessions(id) ON DELETE CASCADE,
  blueprint_id TEXT NOT NULL REFERENCES assessment_blueprints(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  learner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learner_email TEXT,
  learner_display_name TEXT,
  subject TEXT NOT NULL,
  assessment_type TEXT NOT NULL,
  assessment_title TEXT NOT NULL,
  competencies JSONB NOT NULL DEFAULT '[]'::jsonb,
  review_reason TEXT NOT NULL,
  items_requiring_review JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL,
  assigned_reviewer_id TEXT,
  assigned_reviewer_email TEXT,
  assigned_reviewer_display_name TEXT,
  decision TEXT,
  rationale TEXT,
  item_adjustments JSONB,
  escalated BOOLEAN NOT NULL DEFAULT FALSE,
  escalated_by_reviewer_id TEXT,
  escalation_reason TEXT,
  resubmission_instructions TEXT,
  evidence_ids_applied JSONB NOT NULL DEFAULT '[]'::jsonb,
  original_item_evaluations JSONB NOT NULL DEFAULT '[]'::jsonb,
  original_report JSONB,
  version INTEGER NOT NULL DEFAULT 1,
  processed_request_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TEXT NOT NULL,
  claimed_at TEXT,
  review_started_at TEXT,
  escalated_at TEXT,
  resolved_at TEXT,
  dismissed_at TEXT,
  cancelled_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_human_reviews_assessment_session
  ON human_reviews (assessment_session_id);

CREATE INDEX IF NOT EXISTS idx_human_reviews_status_updated
  ON human_reviews (status, updated_at);

CREATE INDEX IF NOT EXISTS idx_human_reviews_learner_status
  ON human_reviews (learner_user_id, status);

CREATE INDEX IF NOT EXISTS idx_human_reviews_reviewer_status
  ON human_reviews (assigned_reviewer_id, status);

CREATE TABLE IF NOT EXISTS human_review_audit_events (
  id TEXT PRIMARY KEY,
  review_id TEXT NOT NULL REFERENCES human_reviews(id) ON DELETE CASCADE,
  assessment_session_id TEXT NOT NULL,
  learner_user_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL,
  actor_email TEXT,
  actor_role TEXT NOT NULL,
  event_type TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  decision TEXT,
  rationale TEXT,
  original_evaluations_snapshot JSONB,
  adjustment_details JSONB,
  evidence_impact_summary TEXT,
  evidence_ids_applied JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_human_review_audit_events_review
  ON human_review_audit_events (review_id, created_at);

CREATE INDEX IF NOT EXISTS idx_human_review_audit_events_session
  ON human_review_audit_events (assessment_session_id, created_at);
