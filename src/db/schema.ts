import {
  boolean,
  customType,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

export const pgVector768 = customType<{
  data: number[] | null;
  driverData: string | null;
}>({
  dataType() {
    return 'vector(768)';
  },
  toDriver(value: number[] | null): string | null {
    if (!value) return null;
    if (
      !Array.isArray(value) ||
      value.length !== 768 ||
      value.some((n) => typeof n !== 'number' || !Number.isFinite(n))
    ) {
      throw new Error(
        `pgVector(768) expects an array of 768 finite numbers (got length ${Array.isArray(value) ? value.length : typeof value}).`
      );
    }
    return `[${value.join(',')}]`;
  },
  fromDriver(value: string | null): number[] | null {
    if (!value) return null;
    const inner = value.trim().replace(/^\[|\]$/g, '');
    if (!inner) return [];
    return inner.split(',').map((s) => Number(s));
  },
});

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const learnerProfiles = pgTable('learner_profiles', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  experienceLevel: text('experience_level').notNull(),
  primaryRole: text('primary_role').notNull(),
  weeklyHoursAvailable: integer('weekly_hours_available').notNull().default(6),
  preferredApproach: text('preferred_approach').notNull(),
  currentStreakDays: integer('current_streak_days').notNull().default(0),
  lastActiveDate: text('last_active_date').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const learningGoals = pgTable('learning_goals', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  subject: text('subject').notNull(),
  rawGoalPrompt: text('raw_goal_prompt').notNull(),
  targetProficiency: text('target_proficiency').notNull(),
  existingKnowledge: jsonb('existing_knowledge').$type<string[]>().notNull(),
  practicalOutcomes: jsonb('practical_outcomes').$type<string[]>().notNull(),
  weeklyHours: integer('weekly_hours').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const learningPaths = pgTable('learning_paths', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  goalId: text('goal_id').notNull(),
  title: text('title').notNull(),
  subject: text('subject').notNull(),
  overallObjective: text('overall_objective').notNull(),
  startingProficiency: text('starting_proficiency').notNull(),
  desiredProficiency: text('desired_proficiency').notNull(),
  suggestedDurationWeeks: integer('suggested_duration_weeks').notNull(),
  status: text('status').notNull(),
  approvedAt: text('approved_at'),
  prerequisites: jsonb('prerequisites').notNull(),
  completionCriteria: jsonb('completion_criteria').notNull(),
  milestones: jsonb('milestones').notNull(),
  projects: jsonb('projects').notNull(),
  expectedCoverage: jsonb('expected_coverage'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const competencies = pgTable('competencies', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPathId: text('learning_path_id')
    .notNull()
    .references(() => learningPaths.id, { onDelete: 'cascade' }),
  code: text('code').notNull(),
  title: text('title').notNull(),
  description: text('description').notNull(),
  status: text('status').notNull(),
  confidenceScore: integer('confidence_score').notNull().default(0),
  lastEvaluatedAt: text('last_evaluated_at'),
  dimensionScores: jsonb('dimension_scores'),
  independentDemonstrationsCount: integer('independent_demonstrations_count')
    .notNull()
    .default(0),
  retentionFailureStreak: integer('retention_failure_streak').notNull().default(0),
  lastTransitionReason: text('last_transition_reason'),
});

export const competencyEvidence = pgTable('competency_evidence', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  competencyId: text('competency_id')
    .notNull()
    .references(() => competencies.id, { onDelete: 'cascade' }),
  sourceType: text('source_type').notNull(),
  sourceId: text('source_id').notNull(),
  verificationType: text('verification_type').notNull(),
  assisted: boolean('assisted').notNull().default(false),
  summary: text('summary').notNull(),
  score: integer('score').notNull(),
  dimension: text('dimension'),
  passed: boolean('passed'),
  resultingStatus: text('resulting_status'),
  decisionReason: text('decision_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const assessments = pgTable('assessments', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPathId: text('learning_path_id')
    .notNull()
    .references(() => learningPaths.id, { onDelete: 'cascade' }),
  moduleId: text('module_id').notNull(),
  title: text('title').notNull(),
  learningObjectives: jsonb('learning_objectives').$type<string[]>().notNull(),
  passThresholdPercent: integer('pass_threshold_percent').notNull(),
  questions: jsonb('questions').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const assessmentResults = pgTable('assessment_results', {
  id: text('id').primaryKey(),
  attemptId: text('attempt_id').notNull(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  assessmentId: text('assessment_id').notNull(),
  learningPathId: text('learning_path_id').notNull(),
  moduleId: text('module_id').notNull(),
  scorePercent: integer('score_percent').notNull(),
  passed: boolean('passed').notNull(),
  assisted: boolean('assisted').notNull().default(false),
  questionEvaluations: jsonb('question_evaluations').notNull(),
  conceptualUnderstandingScore: integer('conceptual_understanding_score').notNull(),
  practicalImplementationScore: integer('practical_implementation_score').notNull(),
  explanationClarityScore: integer('explanation_clarity_score').notNull(),
  remediationRecommendations: jsonb('remediation_recommendations').notNull(),
  knowledgeGapsIdentified: jsonb('knowledge_gaps_identified').notNull(),
  evaluatedAt: text('evaluated_at').notNull(),
});

export const progressRecords = pgTable('progress_records', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPathId: text('learning_path_id')
    .notNull()
    .references(() => learningPaths.id, { onDelete: 'cascade' }),
  lessonId: text('lesson_id').notNull(),
  completed: boolean('completed').notNull().default(false),
  completedAt: text('completed_at'),
  lastStudiedAt: text('last_studied_at').notNull(),
  timeSpentMinutes: integer('time_spent_minutes').notNull().default(0),
});

export const knowledgeGaps = pgTable('knowledge_gaps', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPathId: text('learning_path_id').notNull(),
  competencyId: text('competency_id'),
  topic: text('topic').notNull(),
  description: text('description').notNull(),
  severity: text('severity').notNull(),
  recommendedAction: text('recommended_action').notNull(),
  resolved: boolean('resolved').notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const bookmarks = pgTable('bookmarks', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPathId: text('learning_path_id').notNull(),
  moduleId: text('module_id').notNull(),
  lessonId: text('lesson_id').notNull(),
  lessonTitle: text('lesson_title').notNull(),
  note: text('note').notNull(),
  createdAt: text('created_at').notNull(),
});

export const aiConversations = pgTable('ai_conversations', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  contextType: text('context_type').notNull(),
  learningPathId: text('learning_path_id'),
  moduleId: text('module_id'),
  lessonId: text('lesson_id'),
  title: text('title').notNull(),
  messages: jsonb('messages').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const reviewSchedules = pgTable('review_schedules', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  learningPathId: text('learning_path_id')
    .notNull()
    .references(() => learningPaths.id, { onDelete: 'cascade' }),
  moduleId: text('module_id'),
  competencyId: text('competency_id')
    .notNull()
    .references(() => competencies.id, { onDelete: 'cascade' }),
  competencyCode: text('competency_code').notNull(),
  competencyTitle: text('competency_title').notNull(),
  intervalDays: integer('interval_days').notNull().default(2),
  easeFactor: numeric('ease_factor', { precision: 4, scale: 2 }).notNull(),
  repetitions: integer('repetitions').notNull().default(0),
  retentionFailureCount: integer('retention_failure_count').notNull().default(0),
  lastReviewedAt: text('last_reviewed_at'),
  nextDueAt: text('next_due_at').notNull(),
  lastScore: integer('last_score'),
  preferredFormat: text('preferred_format').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

export const reviewAttempts = pgTable('review_attempts', {
  id: text('id').primaryKey(),
  scheduleId: text('schedule_id')
    .notNull()
    .references(() => reviewSchedules.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  competencyId: text('competency_id').notNull(),
  learningPathId: text('learning_path_id').notNull(),
  format: text('format').notNull(),
  prompt: text('prompt').notNull(),
  learnerAnswer: text('learner_answer').notNull(),
  scorePercent: integer('score_percent').notNull(),
  passed: boolean('passed').notNull(),
  assisted: boolean('assisted').notNull().default(false),
  feedback: text('feedback').notNull(),
  criteriaMet: jsonb('criteria_met').$type<string[]>().notNull(),
  criteriaMissed: jsonb('criteria_missed').$type<string[]>().notNull(),
  previousStatus: text('previous_status').notNull(),
  newStatus: text('new_status').notNull(),
  decisionReason: text('decision_reason').notNull(),
  nextIntervalDays: integer('next_interval_days').notNull(),
  nextDueAt: text('next_due_at').notNull(),
  createdAt: text('created_at').notNull(),
});

export const labSubmissions = pgTable('lab_submissions', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  exerciseId: text('exercise_id').notNull(),
  exerciseTitle: text('exercise_title').notNull(),
  learningPathId: text('learning_path_id'),
  competencyId: text('competency_id'),
  language: text('language').notNull(),
  files: jsonb('files').notNull(),
  executionResult: jsonb('execution_result').notNull(),
  aiAdvisoryReview: text('ai_advisory_review'),
  competencyEvidenceId: text('competency_evidence_id'),
  submittedAt: text('submitted_at').notNull(),
});

export const labExecutionResults = pgTable('lab_execution_results', {
  id: text('id').primaryKey(),
  submissionId: text('submission_id')
    .notNull()
    .references(() => labSubmissions.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  language: text('language').notNull(),
  status: text('status').notNull(),
  passed: boolean('passed').notNull(),
  passedTests: integer('passed_tests').notNull(),
  totalTests: integer('total_tests').notNull(),
  testResults: jsonb('test_results').notNull(),
  stdout: text('stdout').notNull(),
  stderr: text('stderr').notNull(),
  durationMs: integer('duration_ms').notNull(),
  timedOut: boolean('timed_out').notNull().default(false),
  blockedReason: text('blocked_reason'),
  sandboxIsolation: jsonb('sandbox_isolation').notNull(),
  executedAt: text('executed_at').notNull(),
});

export const referenceDocumentChunks = pgTable('reference_document_chunks', {
  id: text('id').primaryKey(),
  technology: text('technology').notNull(),
  subject: text('subject'),
  title: text('title').notNull(),
  section: text('section').notNull(),
  sourceUrl: text('source_url').notNull(),
  versionOrDate: text('version_or_date').notNull(),
  content: text('content').notNull(),
  embeddingModel: text('embedding_model'),
  embeddingDimensions: integer('embedding_dimensions'),
  embeddingVector: jsonb('embedding_vector').$type<number[] | null>(),
  embedding: pgVector768('embedding'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  metadataUuid: uuid('metadata_uuid'),
});
