import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  ActiveMisconceptionSummary,
  AIFallbackChainConfig,
  AIModelRouteTarget,
  AITaskRouteKey,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  AssessmentItemFull,
  AssessmentResponseRecord,
  HumanReviewCompetencySummary,
  HumanReviewFlaggedItem,
  HumanReviewItemAdjustment,
  HumanReviewOriginalSnapshot,
  PracticeAttemptRecord,
  PracticeExerciseFull,
  RetentionRevisionAttemptRecord,
  RetentionRevisionSlot,
  TutoringHintEntry,
  TutoringTurnEntry,
  TutoringVerificationTask,
  TutoringWorkedSolution,
} from '../../shared/types';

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
  evidenceScope: text('evidence_scope'),
  sessionId: text('session_id'),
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

export const learnerKnowledgeNodes = pgTable(
  'learner_knowledge_nodes',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    competencyId: text('competency_id')
      .notNull()
      .references(() => competencies.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    subject: text('subject'),
    code: text('code').notNull(),
    title: text('title').notNull(),
    proficiency: text('proficiency').notNull(),
    evidenceMaturity: text('evidence_maturity').notNull(),
    transferStatus: text('transfer_status').notNull(),
    confidenceScore: integer('confidence_score').notNull().default(0),
    freshnessScale: doublePrecision('freshness_scale').notNull().default(0),
    freshnessStatus: text('freshness_status')
      .notNull()
      .default('needs_reassessment'),
    retentionFailureStreak: integer('retention_failure_streak')
      .notNull()
      .default(0),
    distinctRichUnaidedSessions: integer('distinct_rich_unaided_sessions')
      .notNull()
      .default(0),
    activeMisconceptionIds: jsonb('active_misconception_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    activeMisconceptionSummaries: jsonb('active_misconception_summaries')
      .$type<ActiveMisconceptionSummary[]>()
      .notNull()
      .default([]),
    hasVerifiedRichUnaidedPass: boolean('has_verified_rich_unaided_pass')
      .notNull()
      .default(false),
    appliedConfidenceCap: integer('applied_confidence_cap').notNull().default(0),
    lastEvaluatedAt: text('last_evaluated_at'),
    lastDemonstratedAt: text('last_demonstrated_at'),
    legacyStatusProjection: text('legacy_status_projection')
      .notNull()
      .default('not_started'),
    projectionVersion: integer('projection_version').notNull().default(1),
    lastInputTimestamp: text('last_input_timestamp'),
    projectedAt: text('projected_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_knowledge_nodes_user_comp').on(
      table.userId,
      table.competencyId
    ),
    index('idx_knowledge_nodes_user_path').on(
      table.userId,
      table.learningPathId
    ),
  ]
);

export const misconceptionRecords = pgTable(
  'misconception_records',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    competencyId: text('competency_id')
      .notNull()
      .references(() => competencies.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id').references(
      () => learningPaths.id,
      { onDelete: 'cascade' }
    ),
    subject: text('subject'),
    label: text('label').notNull(),
    description: text('description').notNull(),
    severity: text('severity').notNull(),
    status: text('status').notNull(),
    lifecycleStage: text('lifecycle_stage').notNull(),
    occurrenceCount: integer('occurrence_count').notNull().default(1),
    sourceEvidenceId: text('source_evidence_id'),
    detectedAt: text('detected_at').notNull(),
    lastUpdatedAt: text('last_updated_at').notNull(),
    resolvedAt: text('resolved_at'),
  },
  (table) => [
    index('idx_misconceptions_user_comp').on(table.userId, table.competencyId),
    index('idx_misconceptions_user_status').on(table.userId, table.status),
  ]
);

export const teachingInteractionLogs = pgTable(
  'teaching_interaction_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    competencyId: text('competency_id').notNull(),
    learningPathId: text('learning_path_id'),
    sessionId: text('session_id'),
    eventType: text('event_type').notNull(),
    activeTaskKind: text('active_task_kind'),
    postRemediationState: text('post_remediation_state'),
    ruleId: text('rule_id'),
    action: text('action'),
    misconceptionId: text('misconception_id'),
    evidenceId: text('evidence_id'),
    reasonSummary: text('reason_summary').notNull(),
    occurredAt: text('occurred_at').notNull(),
  },
  (table) => [
    index('idx_teaching_logs_user_comp_time').on(
      table.userId,
      table.competencyId,
      table.occurredAt
    ),
  ]
);

export const tutoringSessions = pgTable(
  'tutoring_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    moduleId: text('module_id').notNull(),
    lessonId: text('lesson_id').notNull(),
    competencyId: text('competency_id')
      .notNull()
      .references(() => competencies.id, { onDelete: 'cascade' }),
    competencyCode: text('competency_code').notNull(),
    competencyTitle: text('competency_title').notNull(),
    learningObjective: text('learning_objective').notNull(),
    subject: text('subject').notNull(),
    instructionalFormat: text('instructional_format').notNull(),
    selectedStrategyId: text('selected_strategy_id').notNull(),
    stage: text('stage').notNull(),
    status: text('status').notNull(),
    currentHintLevel: integer('current_hint_level').notNull().default(0),
    maxHintLevelReached: integer('max_hint_level_reached').notNull().default(0),
    substantialAssistanceUsed: boolean('substantial_assistance_used')
      .notNull()
      .default(false),
    currentQuestion: text('current_question').notNull(),
    learnerResponses: jsonb('learner_responses')
      .$type<string[]>()
      .notNull()
      .default([]),
    hintsProvided: jsonb('hints_provided')
      .$type<TutoringHintEntry[]>()
      .notNull()
      .default([]),
    misconceptionsIdentified: jsonb('misconceptions_identified')
      .$type<string[]>()
      .notNull()
      .default([]),
    turns: jsonb('turns')
      .$type<TutoringTurnEntry[]>()
      .notNull()
      .default([]),
    workedSolution: jsonb('worked_solution').$type<TutoringWorkedSolution | null>(),
    verificationTask: jsonb('verification_task').$type<TutoringVerificationTask | null>(),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttemptsBeforeWorkedSolution: integer('max_attempts_before_worked_solution')
      .notNull()
      .default(3),
    verificationAttemptsCount: integer('verification_attempts_count')
      .notNull()
      .default(0),
    version: integer('version').notNull().default(1),
    processedRequestIds: jsonb('processed_request_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_tutoring_sessions_user_comp').on(table.userId, table.competencyId),
    index('idx_tutoring_sessions_user_status').on(
      table.userId,
      table.status,
      table.updatedAt
    ),
  ]
);

export const practiceSessions = pgTable(
  'practice_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    moduleId: text('module_id').notNull(),
    lessonId: text('lesson_id').notNull(),
    competencyId: text('competency_id')
      .notNull()
      .references(() => competencies.id, { onDelete: 'cascade' }),
    competencyCode: text('competency_code').notNull(),
    competencyTitle: text('competency_title').notNull(),
    subject: text('subject').notNull(),
    instructionalFormat: text('instructional_format').notNull(),
    status: text('status').notNull(),
    currentMode: text('current_mode').notNull(),
    currentDifficulty: text('current_difficulty').notNull(),
    currentAssistanceLevel: text('current_assistance_level').notNull(),
    currentHintIndex: integer('current_hint_index').notNull().default(0),
    workedSolutionRevealedForCurrent: boolean(
      'worked_solution_revealed_for_current'
    )
      .notNull()
      .default(false),
    currentExerciseSubmitted: boolean('current_exercise_submitted')
      .notNull()
      .default(false),
    currentExercise: jsonb('current_exercise').$type<PracticeExerciseFull | null>(),
    attempts: jsonb('attempts')
      .$type<PracticeAttemptRecord[]>()
      .notNull()
      .default([]),
    recentFingerprints: jsonb('recent_fingerprints')
      .$type<string[]>()
      .notNull()
      .default([]),
    version: integer('version').notNull().default(1),
    processedRequestIds: jsonb('processed_request_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_practice_sessions_user_comp').on(table.userId, table.competencyId),
    index('idx_practice_sessions_user_status').on(
      table.userId,
      table.status,
      table.updatedAt
    ),
  ]
);

export const assessmentBlueprints = pgTable(
  'assessment_blueprints',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    moduleId: text('module_id'),
    competencyId: text('competency_id').references(() => competencies.id, {
      onDelete: 'set null',
    }),
    subject: text('subject').notNull(),
    instructionalFormat: text('instructional_format').notNull(),
    isProgrammingDomain: boolean('is_programming_domain')
      .notNull()
      .default(false),
    assessmentType: text('assessment_type').notNull(),
    title: text('title').notNull(),
    purpose: text('purpose').notNull(),
    scopeSummary: text('scope_summary').notNull(),
    blueprintPayload: jsonb('blueprint_payload')
      .$type<AssessmentBlueprint>()
      .notNull(),
    totalItems: integer('total_items').notNull(),
    estimatedMinutes: integer('estimated_minutes').notNull(),
    createdAt: text('created_at').notNull(),
    validatedAt: text('validated_at').notNull(),
  },
  (table) => [
    index('idx_assessment_blueprints_user_path').on(
      table.userId,
      table.learningPathId,
      table.createdAt
    ),
  ]
);

export const adaptiveAssessmentSessions = pgTable(
  'adaptive_assessment_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blueprintId: text('blueprint_id')
      .notNull()
      .references(() => assessmentBlueprints.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    moduleId: text('module_id'),
    competencyId: text('competency_id').references(() => competencies.id, {
      onDelete: 'set null',
    }),
    subject: text('subject').notNull(),
    assessmentType: text('assessment_type').notNull(),
    title: text('title').notNull(),
    status: text('status').notNull(),
    blueprint: jsonb('blueprint').$type<AssessmentBlueprint>().notNull(),
    items: jsonb('items').$type<AssessmentItemFull[]>().notNull().default([]),
    responses: jsonb('responses')
      .$type<Record<string, AssessmentResponseRecord>>()
      .notNull()
      .default({}),
    currentItemIndex: integer('current_item_index').notNull().default(0),
    hintsUsedByItem: jsonb('hints_used_by_item')
      .$type<Record<string, number>>()
      .notNull()
      .default({}),
    selfReportedAssisted: boolean('self_reported_assisted')
      .notNull()
      .default(false),
    itemEvaluations: jsonb('item_evaluations').$type<
      AssessmentItemEvaluation[] | null
    >(),
    report: jsonb('report').$type<AssessmentEvaluationReport | null>(),
    evidenceIdsRecorded: jsonb('evidence_ids_recorded')
      .$type<string[]>()
      .notNull()
      .default([]),
    humanReviewId: text('human_review_id'),
    humanReviewStatus: text('human_review_status'),
    humanReviewDecision: text('human_review_decision'),
    humanReviewedAt: text('human_reviewed_at'),
    humanReviewedBy: text('human_reviewed_by'),
    resubmissionRequested: boolean('resubmission_requested').default(false),
    version: integer('version').notNull().default(1),
    processedRequestIds: jsonb('processed_request_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: text('created_at').notNull(),
    startedAt: text('started_at'),
    expiresAt: text('expires_at'),
    submittedAt: text('submitted_at'),
    completedAt: text('completed_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_adaptive_assessment_sessions_user_path').on(
      table.userId,
      table.learningPathId,
      table.updatedAt
    ),
    index('idx_adaptive_assessment_sessions_user_status').on(
      table.userId,
      table.status,
      table.updatedAt
    ),
  ]
);

export const humanReviews = pgTable(
  'human_reviews',
  {
    id: text('id').primaryKey(),
    assessmentSessionId: text('assessment_session_id')
      .notNull()
      .references(() => adaptiveAssessmentSessions.id, { onDelete: 'cascade' }),
    blueprintId: text('blueprint_id')
      .notNull()
      .references(() => assessmentBlueprints.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    learnerUserId: text('learner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    learnerEmail: text('learner_email'),
    learnerDisplayName: text('learner_display_name'),
    subject: text('subject').notNull(),
    assessmentType: text('assessment_type').notNull(),
    assessmentTitle: text('assessment_title').notNull(),
    competencies: jsonb('competencies')
      .$type<HumanReviewCompetencySummary[]>()
      .notNull()
      .default([]),
    reviewReason: text('review_reason').notNull(),
    itemsRequiringReview: jsonb('items_requiring_review')
      .$type<HumanReviewFlaggedItem[]>()
      .notNull()
      .default([]),
    status: text('status').notNull(),
    assignedReviewerId: text('assigned_reviewer_id'),
    assignedReviewerEmail: text('assigned_reviewer_email'),
    assignedReviewerDisplayName: text('assigned_reviewer_display_name'),
    decision: text('decision'),
    rationale: text('rationale'),
    itemAdjustments: jsonb('item_adjustments').$type<
      HumanReviewItemAdjustment[] | null
    >(),
    escalated: boolean('escalated').notNull().default(false),
    escalatedByReviewerId: text('escalated_by_reviewer_id'),
    escalationReason: text('escalation_reason'),
    resubmissionInstructions: text('resubmission_instructions'),
    evidenceIdsApplied: jsonb('evidence_ids_applied')
      .$type<string[]>()
      .notNull()
      .default([]),
    originalItemEvaluations: jsonb('original_item_evaluations')
      .$type<AssessmentItemEvaluation[]>()
      .notNull()
      .default([]),
    originalReport: jsonb('original_report').$type<AssessmentEvaluationReport | null>(),
    version: integer('version').notNull().default(1),
    processedRequestIds: jsonb('processed_request_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: text('created_at').notNull(),
    claimedAt: text('claimed_at'),
    reviewStartedAt: text('review_started_at'),
    escalatedAt: text('escalated_at'),
    resolvedAt: text('resolved_at'),
    dismissedAt: text('dismissed_at'),
    cancelledAt: text('cancelled_at'),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_human_reviews_assessment_session').on(table.assessmentSessionId),
    index('idx_human_reviews_status_updated').on(table.status, table.updatedAt),
    index('idx_human_reviews_learner_status').on(table.learnerUserId, table.status),
    index('idx_human_reviews_reviewer_status').on(
      table.assignedReviewerId,
      table.status
    ),
  ]
);

export const humanReviewAuditEvents = pgTable(
  'human_review_audit_events',
  {
    id: text('id').primaryKey(),
    reviewId: text('review_id')
      .notNull()
      .references(() => humanReviews.id, { onDelete: 'cascade' }),
    assessmentSessionId: text('assessment_session_id').notNull(),
    learnerUserId: text('learner_user_id').notNull(),
    actorUserId: text('actor_user_id').notNull(),
    actorEmail: text('actor_email'),
    actorRole: text('actor_role').notNull(),
    eventType: text('event_type').notNull(),
    fromStatus: text('from_status'),
    toStatus: text('to_status').notNull(),
    decision: text('decision'),
    rationale: text('rationale'),
    originalEvaluationsSnapshot: jsonb('original_evaluations_snapshot').$type<
      HumanReviewOriginalSnapshot | null
    >(),
    adjustmentDetails: jsonb('adjustment_details').$type<
      HumanReviewItemAdjustment[] | null
    >(),
    evidenceImpactSummary: text('evidence_impact_summary'),
    evidenceIdsApplied: jsonb('evidence_ids_applied')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_human_review_audit_events_review').on(table.reviewId, table.createdAt),
    index('idx_human_review_audit_events_session').on(
      table.assessmentSessionId,
      table.createdAt
    ),
  ]
);

export const retentionRevisionSessions = pgTable(
  'retention_revision_sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    learningPathTitle: text('learning_path_title').notNull(),
    subject: text('subject').notNull(),
    instructionalFormat: text('instructional_format').notNull(),
    title: text('title').notNull(),
    workflowMode: text('workflow_mode').notNull(),
    sessionCategory: text('session_category').notNull(),
    status: text('status').notNull(),
    currentSlotIndex: integer('current_slot_index').notNull().default(0),
    slots: jsonb('slots').$type<RetentionRevisionSlot[]>().notNull().default([]),
    attempts: jsonb('attempts')
      .$type<RetentionRevisionAttemptRecord[]>()
      .notNull()
      .default([]),
    recentFingerprints: jsonb('recent_fingerprints')
      .$type<string[]>()
      .notNull()
      .default([]),
    version: integer('version').notNull().default(1),
    processedRequestIds: jsonb('processed_request_ids')
      .$type<string[]>()
      .notNull()
      .default([]),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    completedAt: text('completed_at'),
  },
  (table) => [
    index('idx_retention_revision_sessions_user_path').on(
      table.userId,
      table.learningPathId
    ),
    index('idx_retention_revision_sessions_user_status').on(
      table.userId,
      table.status,
      table.updatedAt
    ),
  ]
);

export const aiUsageRecords = pgTable(
  'ai_usage_records',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    taskType: text('task_type').notNull(),
    status: text('status').notNull(),
    fundingSource: text('funding_source').notNull().default('unknown'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    totalTokens: integer('total_tokens'),
    tokenUsageReported: boolean('token_usage_reported').notNull().default(false),
    latencyMs: integer('latency_ms').notNull().default(0),
    estimatedCostUsd: doublePrecision('estimated_cost_usd'),
    actualCostUsd: doublePrecision('actual_cost_usd'),
    costSource: text('cost_source').notNull().default('unavailable'),
    errorCode: text('error_code'),
    errorSummary: text('error_summary'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_ai_usage_records_user_created').on(table.userId, table.createdAt),
    index('idx_ai_usage_records_user_provider').on(
      table.userId,
      table.provider,
      table.model
    ),
    index('idx_ai_usage_records_user_funding_created').on(
      table.userId,
      table.fundingSource,
      table.createdAt
    ),
  ]
);

export const aiUsageQuotas = pgTable('ai_usage_quotas', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  dailyRequestLimit: integer('daily_request_limit'),
  dailyTokenLimit: integer('daily_token_limit'),
  dailyEstimatedCostLimitUsd: doublePrecision('daily_estimated_cost_limit_usd'),
  maxConcurrentRequests: integer('max_concurrent_requests'),
  connectionTestsPerMinute: integer('connection_tests_per_minute'),
  adminPlatformDailyRequestLimit: integer('admin_platform_daily_request_limit'),
  adminPlatformDailyTokenLimit: integer('admin_platform_daily_token_limit'),
  adminPlatformDailyCostLimitUsd: doublePrecision('admin_platform_daily_cost_limit_usd'),
  adminPlatformMaxConcurrentRequests: integer('admin_platform_max_concurrent_requests'),
  adminPlatformConnectionTestsPerMinute: integer('admin_platform_connection_tests_per_minute'),
  adminPlatformByokDailyRequestCeiling: integer('admin_platform_byok_daily_request_ceiling'),
  updatedAt: text('updated_at').notNull(),
});

export const lessonEnrichmentJobs = pgTable(
  'lesson_enrichment_jobs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    learningPathId: text('learning_path_id')
      .notNull()
      .references(() => learningPaths.id, { onDelete: 'cascade' }),
    moduleId: text('module_id').notNull(),
    lessonId: text('lesson_id').notNull(),
    lessonTitle: text('lesson_title').notNull(),
    curriculumVersion: text('curriculum_version').notNull(),
    status: text('status').notNull(),
    priority: integer('priority').notNull().default(100),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    nextRetryAt: text('next_retry_at'),
    lastError: text('last_error'),
    lastErrorCode: text('last_error_code'),
    lastErrorCategory: text('last_error_category'),
    retryable: boolean('retryable').notNull().default(true),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    cancelledAt: text('cancelled_at'),
    workerId: text('worker_id'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }),
    leaseToken: text('lease_token'),
    forceRefresh: boolean('force_refresh').notNull().default(false),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    uniqueIndex('uq_lesson_enrichment_jobs_user_path_lesson').on(
      table.userId,
      table.learningPathId,
      table.lessonId
    ),
    index('idx_lesson_enrichment_jobs_user_path_status').on(
      table.userId,
      table.learningPathId,
      table.status
    ),
    index('idx_lesson_enrichment_jobs_learning_path').on(table.learningPathId),
    index('idx_lesson_enrichment_jobs_status_priority').on(
      table.status,
      table.priority,
      table.createdAt,
      table.id
    ),
    index('idx_lesson_enrichment_jobs_claimable').on(
      table.status,
      table.priority,
      table.createdAt
    ),
    index('idx_lesson_enrichment_jobs_lease_expiry').on(table.leaseExpiresAt),
    index('idx_lesson_enrichment_jobs_user_active_lease').on(
      table.userId,
      table.leaseExpiresAt
    ),
  ]
);

export const aiUsageReservations = pgTable(
  'ai_usage_reservations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fundingSource: text('funding_source').notNull(),
    priority: text('priority').notNull(),
    reservedRequests: integer('reserved_requests').notNull().default(1),
    reservedTokens: integer('reserved_tokens').notNull().default(0),
    reservedCostUsd: doublePrecision('reserved_cost_usd').notNull().default(0),
    ownerId: text('owner_id').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('idx_ai_usage_reservations_user_expires').on(
      table.userId,
      table.expiresAt
    ),
    index('idx_ai_usage_reservations_expires').on(table.expiresAt),
  ]
);

export const userAiProviders = pgTable(
  'user_ai_providers',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    baseUrl: text('base_url'),
    settings: jsonb('settings')
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    isActive: boolean('is_active').notNull().default(false),
    encryptedApiKey: jsonb('encrypted_api_key').$type<{
      alg: 'aes-256-gcm';
      keyVersion?: string;
      iv: string;
      tag: string;
      ciphertext: string;
    } | null>(),
    encryptionAlg: text('encryption_alg'),
    encryptionKeyVersion: text('encryption_key_version'),
    keyFingerprint: text('key_fingerprint').notNull().default(''),
    lastTestedAt: text('last_tested_at'),
    lastTestStatus: text('last_test_status'),
    lastTestMessage: text('last_test_message'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_user_ai_providers_user_created').on(
      table.userId,
      table.createdAt
    ),
    index('idx_user_ai_providers_user_active').on(table.userId, table.isActive),
  ]
);

export const userAiRouting = pgTable('user_ai_routing', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  defaultTarget: jsonb('default_target').$type<AIModelRouteTarget | null>(),
  taskOverrides: jsonb('task_overrides')
    .$type<Partial<Record<AITaskRouteKey, AIModelRouteTarget>>>()
    .notNull()
    .default({}),
  fallbackChain: jsonb('fallback_chain')
    .$type<AIFallbackChainConfig>()
    .notNull(),
  fallbackConsentAcknowledged: boolean('fallback_consent_acknowledged')
    .notNull()
    .default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});
