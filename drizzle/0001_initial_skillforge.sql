-- SkillForge AI — Phase 3 Initial Relational + pgvector Schema Migration
-- Target: PostgreSQL 15+ with pgvector extension

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS learner_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  experience_level TEXT NOT NULL,
  primary_role TEXT NOT NULL,
  weekly_hours_available INTEGER NOT NULL DEFAULT 6,
  preferred_approach TEXT NOT NULL,
  current_streak_days INTEGER NOT NULL DEFAULT 0,
  last_active_date TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS learning_goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  raw_goal_prompt TEXT NOT NULL,
  target_proficiency TEXT NOT NULL,
  existing_knowledge JSONB NOT NULL DEFAULT '[]'::jsonb,
  practical_outcomes JSONB NOT NULL DEFAULT '[]'::jsonb,
  weekly_hours INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS learning_paths (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  goal_id TEXT NOT NULL,
  title TEXT NOT NULL,
  subject TEXT NOT NULL,
  overall_objective TEXT NOT NULL,
  starting_proficiency TEXT NOT NULL,
  desired_proficiency TEXT NOT NULL,
  suggested_duration_weeks INTEGER NOT NULL,
  status TEXT NOT NULL,
  approved_at TEXT,
  prerequisites JSONB NOT NULL DEFAULT '[]'::jsonb,
  completion_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
  milestones JSONB NOT NULL DEFAULT '[]'::jsonb,
  projects JSONB NOT NULL DEFAULT '[]'::jsonb,
  expected_coverage JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS competencies (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,
  confidence_score INTEGER NOT NULL DEFAULT 0,
  last_evaluated_at TEXT,
  dimension_scores JSONB,
  independent_demonstrations_count INTEGER NOT NULL DEFAULT 0,
  retention_failure_streak INTEGER NOT NULL DEFAULT 0,
  last_transition_reason TEXT
);

CREATE TABLE IF NOT EXISTS competency_evidence (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  competency_id TEXT NOT NULL REFERENCES competencies(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  verification_type TEXT NOT NULL,
  assisted BOOLEAN NOT NULL DEFAULT FALSE,
  summary TEXT NOT NULL,
  score INTEGER NOT NULL,
  dimension TEXT,
  passed BOOLEAN,
  resulting_status TEXT,
  decision_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS assessments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL,
  title TEXT NOT NULL,
  learning_objectives JSONB NOT NULL DEFAULT '[]'::jsonb,
  pass_threshold_percent INTEGER NOT NULL,
  questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS assessment_results (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assessment_id TEXT NOT NULL,
  learning_path_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  score_percent INTEGER NOT NULL,
  passed BOOLEAN NOT NULL,
  assisted BOOLEAN NOT NULL DEFAULT FALSE,
  question_evaluations JSONB NOT NULL DEFAULT '[]'::jsonb,
  conceptual_understanding_score INTEGER NOT NULL,
  practical_implementation_score INTEGER NOT NULL,
  explanation_clarity_score INTEGER NOT NULL,
  remediation_recommendations JSONB NOT NULL DEFAULT '[]'::jsonb,
  knowledge_gaps_identified JSONB NOT NULL DEFAULT '[]'::jsonb,
  evaluated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS progress_records (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  completed_at TEXT,
  last_studied_at TEXT NOT NULL,
  time_spent_minutes INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS knowledge_gaps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL,
  competency_id TEXT,
  topic TEXT NOT NULL,
  description TEXT NOT NULL,
  severity TEXT NOT NULL,
  recommended_action TEXT NOT NULL,
  resolved BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  lesson_title TEXT NOT NULL,
  note TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  context_type TEXT NOT NULL,
  learning_path_id TEXT,
  module_id TEXT,
  lesson_id TEXT,
  title TEXT NOT NULL,
  messages JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_schedules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  learning_path_id TEXT NOT NULL REFERENCES learning_paths(id) ON DELETE CASCADE,
  module_id TEXT,
  competency_id TEXT NOT NULL REFERENCES competencies(id) ON DELETE CASCADE,
  competency_code TEXT NOT NULL,
  competency_title TEXT NOT NULL,
  interval_days INTEGER NOT NULL DEFAULT 2,
  ease_factor NUMERIC(4,2) NOT NULL,
  repetitions INTEGER NOT NULL DEFAULT 0,
  retention_failure_count INTEGER NOT NULL DEFAULT 0,
  last_reviewed_at TEXT,
  next_due_at TEXT NOT NULL,
  last_score INTEGER,
  preferred_format TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_attempts (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES review_schedules(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  competency_id TEXT NOT NULL,
  learning_path_id TEXT NOT NULL,
  format TEXT NOT NULL,
  prompt TEXT NOT NULL,
  learner_answer TEXT NOT NULL,
  score_percent INTEGER NOT NULL,
  passed BOOLEAN NOT NULL,
  assisted BOOLEAN NOT NULL DEFAULT FALSE,
  feedback TEXT NOT NULL,
  criteria_met JSONB NOT NULL DEFAULT '[]'::jsonb,
  criteria_missed JSONB NOT NULL DEFAULT '[]'::jsonb,
  previous_status TEXT NOT NULL,
  new_status TEXT NOT NULL,
  decision_reason TEXT NOT NULL,
  next_interval_days INTEGER NOT NULL,
  next_due_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lab_submissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exercise_id TEXT NOT NULL,
  exercise_title TEXT NOT NULL,
  learning_path_id TEXT,
  competency_id TEXT,
  language TEXT NOT NULL,
  files JSONB NOT NULL,
  execution_result JSONB NOT NULL,
  ai_advisory_review TEXT,
  competency_evidence_id TEXT,
  submitted_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS lab_execution_results (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES lab_submissions(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  status TEXT NOT NULL,
  passed BOOLEAN NOT NULL,
  passed_tests INTEGER NOT NULL,
  total_tests INTEGER NOT NULL,
  test_results JSONB NOT NULL,
  stdout TEXT NOT NULL,
  stderr TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  timed_out BOOLEAN NOT NULL DEFAULT FALSE,
  blocked_reason TEXT,
  sandbox_isolation JSONB NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reference_document_chunks (
  id TEXT PRIMARY KEY,
  technology TEXT NOT NULL,
  subject TEXT,
  title TEXT NOT NULL,
  section TEXT NOT NULL,
  source_url TEXT NOT NULL,
  version_or_date TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding_model TEXT,
  embedding_dimensions INTEGER,
  embedding_vector JSONB,
  embedding vector(768),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata_uuid UUID
);

CREATE INDEX IF NOT EXISTS idx_learning_paths_user ON learning_paths(user_id);
CREATE INDEX IF NOT EXISTS idx_competencies_path ON competencies(user_id, learning_path_id);
CREATE INDEX IF NOT EXISTS idx_evidence_comp ON competency_evidence(user_id, competency_id);
CREATE INDEX IF NOT EXISTS idx_review_schedules_due ON review_schedules(user_id, next_due_at);
CREATE INDEX IF NOT EXISTS idx_lab_submissions_user ON lab_submissions(user_id, submitted_at);
CREATE INDEX IF NOT EXISTS idx_ref_chunks_tech ON reference_document_chunks(technology);
CREATE INDEX IF NOT EXISTS idx_ref_chunks_subject ON reference_document_chunks(subject);
CREATE INDEX IF NOT EXISTS idx_ref_chunks_embedding ON reference_document_chunks USING hnsw (embedding vector_cosine_ops);
