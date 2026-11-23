-- SkillForge AI — Phase 4.0B Adaptive Knowledge Persistence Integration
-- Additive migration preserving historical evidence rows (nullable evidence_scope / session_id)

ALTER TABLE competency_evidence
  ADD COLUMN IF NOT EXISTS evidence_scope TEXT,
  ADD COLUMN IF NOT EXISTS session_id TEXT;

CREATE TABLE IF NOT EXISTS learner_knowledge_nodes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  competency_id TEXT NOT NULL REFERENCES competencies(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  subject TEXT,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  proficiency TEXT NOT NULL,
  evidence_maturity TEXT NOT NULL,
  transfer_status TEXT NOT NULL,
  confidence_score INTEGER NOT NULL DEFAULT 0,
  freshness_scale DOUBLE PRECISION NOT NULL DEFAULT 0,
  freshness_status TEXT NOT NULL DEFAULT 'needs_reassessment',
  retention_failure_streak INTEGER NOT NULL DEFAULT 0,
  distinct_rich_unaided_sessions INTEGER NOT NULL DEFAULT 0,
  active_misconception_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  active_misconception_summaries JSONB NOT NULL DEFAULT '[]'::jsonb,
  has_verified_rich_unaided_pass BOOLEAN NOT NULL DEFAULT FALSE,
  applied_confidence_cap INTEGER NOT NULL DEFAULT 0,
  last_evaluated_at TEXT,
  last_demonstrated_at TEXT,
  legacy_status_projection TEXT NOT NULL DEFAULT 'not_started',
  projection_version INTEGER NOT NULL DEFAULT 1,
  last_input_timestamp TEXT,
  projected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_nodes_user_comp
  ON learner_knowledge_nodes(user_id, competency_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_nodes_user_path
  ON learner_knowledge_nodes(user_id, learning_path_id);

CREATE TABLE IF NOT EXISTS misconception_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  competency_id TEXT NOT NULL REFERENCES competencies(id) ON DELETE CASCADE,
  learning_path_id TEXT REFERENCES learning_paths(id) ON DELETE CASCADE,
  subject TEXT,
  label TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  lifecycle_stage TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  source_evidence_id TEXT,
  detected_at TEXT NOT NULL,
  last_updated_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_misconceptions_user_comp
  ON misconception_records(user_id, competency_id);
CREATE INDEX IF NOT EXISTS idx_misconceptions_user_status
  ON misconception_records(user_id, status);

CREATE TABLE IF NOT EXISTS teaching_interaction_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  competency_id TEXT NOT NULL,
  learning_path_id TEXT,
  session_id TEXT,
  event_type TEXT NOT NULL,
  active_task_kind TEXT,
  post_remediation_state TEXT,
  rule_id TEXT,
  action TEXT,
  misconception_id TEXT,
  evidence_id TEXT,
  reason_summary TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_teaching_logs_user_comp_time
  ON teaching_interaction_logs(user_id, competency_id, occurred_at);
