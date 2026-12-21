import fs from 'fs';
import path from 'path';
import type {
  AdaptiveAssessmentSession,
  AdaptiveAssessmentStatus,
  AdaptiveAssessmentType,
  AIConversation,
  AIConversationMessage,
  AIUsageDailySummary,
  AIUsageFundingSource,
  AIUsageQuotaConfig,
  AIUsageRecord,
  Assessment,
  AssessmentBlueprint,
  AssessmentResult,
  Bookmark,
  Competency,
  CompetencyEvidence,
  EvidenceDimension,
  EvidenceScopeHint,
  HumanReviewActor,
  HumanReviewAuditEvent,
  HumanReviewDecision,
  HumanReviewFilter,
  HumanReviewItemAdjustment,
  HumanReviewRecord,
  HumanReviewTransitionAction,
  KnowledgeGap,
  LabExecutionResult,
  LabFile,
  LabLanguage,
  LabSubmission,
  LearnerProfile,
  LearnerProgressRecord,
  LearningGoal,
  LearningPath,
  LessonEnrichmentJob,
  LessonEnrichmentJobStatus,
  MisconceptionLifecycleStage,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PersonalByokSafetyLimits,
  PracticeSession,
  PracticeSessionStatus,
  ReferenceDocumentChunk,
  RetentionRevisionAttemptRecord,
  RetentionRevisionSession,
  RetentionRevisionSessionStatus,
  RetentionRevisionSessionMode,
  ReviewAttempt,
  ReviewFormat,
  ReviewSchedule,
  TeachingInteractionLog,
  TutoringSession,
  TutoringSessionStatus,
  User,
  WorkspaceSnapshot,
} from '../../shared/types';
import { sanitizePracticeSessionForClient } from '../adaptive/practiceSelector';
import {
  normalizeAIUsageFundingSource,
  normalizeAIUsageQuota,
  normalizePersonalByokSafetyLimits,
  normalizeUtcIsoTimestamp,
  summarizeDailyAIUsage,
  type PlatformAIUsageLimitOverride,
} from '../ai/usageGuardrails';
import { sanitizeAssessmentSessionForClient } from '../adaptive/assessmentLifecycle';
import {
  mapRevisionAttemptToEvidenceSpec,
  RetentionEngineError,
  sanitizeRetentionRevisionSessionForClient,
} from '../adaptive/retentionEngine';
import {
  buildHumanReviewFromAssessmentSession,
  HumanReviewError,
  normalizeHumanReviewRecord,
  prepareHumanReviewTransition,
} from '../adaptive/humanReviewService';
import { buildAdaptiveLearningOrchestrationPlan } from '../adaptive/learningOrchestrator';
import {
  appendBoundedTeachingInteractionInList,
  buildBoundedTeachingInteractionLog,
  buildPersistedKnowledgeNodeProjection,
  classifyAssessmentCompetencyProvenance,
  classifyLabEvidenceProvenance,
  classifyRetentionReviewProvenance,
  normalizeExplicitEvidenceProvenance,
  normalizePersistedMisconceptionRecord,
  ProjectionUpdateError,
  resolveCompetencyForEvidenceTarget,
  upsertPersistedKnowledgeNodeInList,
} from '../adaptive/knowledgeProjectionService';
import { transitionMisconceptionRecord } from '../adaptive/knowledgeModel';
import { findExerciseById } from '../labs/exercises';
import {
  buildRecommendations,
  evaluateCompetencyTransition,
} from '../../src/utils/progression';
import {
  buildInitialScheduleForCompetency,
  computeNextReviewSchedule,
} from '../../src/utils/retention';
import {
  createInitialWorkspaceState,
  createSeedState,
  type DatabaseState,
} from './seedData';

export interface HumanReviewActionResult {
  review: HumanReviewRecord;
  auditEvents: HumanReviewAuditEvent[];
  session: AdaptiveAssessmentSession;
  evidenceRecorded: CompetencyEvidence[];
  updatedKnowledgeNodes: PersistedKnowledgeNode[];
  idempotentReplay: boolean;
}

export interface LearningRepository {
  getSnapshot(): Promise<WorkspaceSnapshot>;
  updateProfile(patch: Partial<LearnerProfile>): Promise<LearnerProfile>;
  createGoal(goal: LearningGoal): Promise<LearningGoal>;
  saveLearningPath(
    path: LearningPath,
    competencies: Competency[],
    assessments: Assessment[]
  ): Promise<LearningPath>;
  updateLearningPath(
    pathId: string,
    updater: (existing: LearningPath) => LearningPath
  ): Promise<LearningPath>;
  deleteLearningPath(pathId: string): Promise<void>;
  saveGeneratedLesson(
    pathId: string,
    moduleId: string,
    lessonId: string,
    lessonData: LearningPath['milestones'][0]['modules'][0]['lessons'][0]
  ): Promise<void>;
  toggleLessonComplete(
    learningPathId: string,
    lessonId: string,
    completed: boolean,
    timeSpentMinutes?: number
  ): Promise<LearnerProgressRecord>;
  toggleBookmark(input: {
    learningPathId: string;
    moduleId: string;
    lessonId: string;
    lessonTitle: string;
    note?: string;
  }): Promise<{ bookmarked: boolean; bookmarks: Bookmark[] }>;
  saveAssessment(assessment: Assessment): Promise<Assessment>;
  recordAssessmentResult(
    result: AssessmentResult,
    newGaps: KnowledgeGap[],
    options?: { sessionId?: string }
  ): Promise<AssessmentResult>;
  resolveKnowledgeGap(gapId: string, resolved: boolean): Promise<KnowledgeGap[]>;
  addKnowledgeGap(gap: KnowledgeGap): Promise<KnowledgeGap>;
  appendConversationMessage(
    conversationMeta: {
      id?: string;
      contextType: AIConversation['contextType'];
      learningPathId?: string;
      moduleId?: string;
      lessonId?: string;
      title: string;
    },
    messages: Omit<AIConversationMessage, 'conversationId'>[]
  ): Promise<AIConversation>;
  ensureReviewSchedules(): Promise<ReviewSchedule[]>;
  recordRetentionReview(input: {
    scheduleId: string;
    format: ReviewFormat;
    prompt: string;
    learnerAnswer: string;
    scorePercent: number;
    passed: boolean;
    assisted: boolean;
    feedback: string;
    criteriaMet: string[];
    criteriaMissed: string[];
    dimensions: Partial<Record<EvidenceDimension, number>>;
    evidenceScope?: EvidenceScopeHint;
    verificationType?: CompetencyEvidence['verificationType'];
    sessionId?: string;
  }): Promise<{
    schedule: ReviewSchedule;
    attempt: ReviewAttempt;
    competency: Competency;
    evidence: CompetencyEvidence;
    gapCreated?: KnowledgeGap;
    knowledgeNode?: PersistedKnowledgeNode;
  }>;
  recordLabSubmission(input: {
    exerciseId: string;
    exerciseTitle: string;
    learningPathId?: string;
    competencyId?: string;
    language: LabLanguage;
    files: LabFile[];
    executionResult: LabExecutionResult;
    aiAdvisoryReview?: string;
    assisted?: boolean;
    sessionId?: string;
  }): Promise<{
    submission: LabSubmission;
    evidence?: CompetencyEvidence;
    competency?: Competency;
    knowledgeNode?: PersistedKnowledgeNode;
  }>;
  attachLabAdvisoryReview(
    submissionId: string,
    reviewText: string
  ): Promise<LabSubmission | undefined>;
  upsertReferenceChunks(
    chunks: ReferenceDocumentChunk[]
  ): Promise<ReferenceDocumentChunk[]>;
  searchReferenceChunks(params: {
    technology?: string;
    subject?: string;
    query: string;
    queryEmbedding?: number[];
    allowKeywordFallback?: boolean;
    limit?: number;
  }): Promise<ReferenceDocumentChunk[]>;
  getKnowledgeNode(competencyId: string): Promise<PersistedKnowledgeNode | null>;
  listKnowledgeNodes(filter?: {
    learningPathId?: string;
    subject?: string;
  }): Promise<PersistedKnowledgeNode[]>;
  saveKnowledgeNode(
    node: PersistedKnowledgeNode,
    options?: { expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode>;
  recomputeKnowledgeNode(
    competencyId: string,
    options?: { nowIso?: string; expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode>;
  getMisconception(
    misconceptionId: string
  ): Promise<PersistedMisconceptionRecord | null>;
  listMisconceptions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    includeResolved?: boolean;
  }): Promise<PersistedMisconceptionRecord[]>;
  saveMisconception(
    input: Omit<PersistedMisconceptionRecord, 'userId' | 'lifecycleStage'> & {
      userId?: string;
      lifecycleStage?: MisconceptionLifecycleStage;
      recomputeNode?: boolean;
    }
  ): Promise<PersistedMisconceptionRecord>;
  transitionMisconception(
    misconceptionId: string,
    action:
      | 'start_remediation'
      | 'submit_remediation'
      | 'verify_resolved'
      | 'fail_verification'
      | 're_detect',
    timestamp?: string
  ): Promise<PersistedMisconceptionRecord>;
  saveTeachingInteraction(
    entry: Omit<TeachingInteractionLog, 'id' | 'userId' | 'occurredAt'> & {
      id?: string;
      userId?: string;
      occurredAt?: string;
    }
  ): Promise<TeachingInteractionLog>;
  listTeachingInteractions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    limit?: number;
  }): Promise<TeachingInteractionLog[]>;
  recordCompetencyEvidence(input: {
    id?: string;
    competencyId?: string;
    objectiveId?: string;
    objectiveToCompetencyId?: ReadonlyMap<string, string>;
    sourceType: CompetencyEvidence['sourceType'];
    sourceId: string;
    verificationType: CompetencyEvidence['verificationType'];
    assisted: boolean;
    evidenceScope?: EvidenceScopeHint;
    dimension?: EvidenceDimension;
    score: number;
    passed?: boolean;
    summary: string;
    sessionId?: string;
    createdAt?: string;
  }): Promise<{
    evidence: CompetencyEvidence;
    competency: Competency;
    knowledgeNode: PersistedKnowledgeNode;
  }>;
  getTutoringSession(sessionId: string): Promise<TutoringSession | null>;
  listTutoringSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: TutoringSessionStatus;
    limit?: number;
  }): Promise<TutoringSession[]>;
  createTutoringSession(session: TutoringSession): Promise<TutoringSession>;
  updateTutoringSession(
    session: TutoringSession,
    options?: { expectedVersion?: number }
  ): Promise<TutoringSession>;
  getPracticeSession(sessionId: string): Promise<PracticeSession | null>;
  listPracticeSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: PracticeSessionStatus;
    limit?: number;
  }): Promise<PracticeSession[]>;
  createPracticeSession(session: PracticeSession): Promise<PracticeSession>;
  updatePracticeSession(
    session: PracticeSession,
    options?: { expectedVersion?: number }
  ): Promise<PracticeSession>;
  createAssessmentBlueprint(
    blueprint: AssessmentBlueprint
  ): Promise<AssessmentBlueprint>;
  getAssessmentBlueprint(blueprintId: string): Promise<AssessmentBlueprint | null>;
  listAssessmentBlueprints(filter?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<AssessmentBlueprint[]>;
  createAdaptiveAssessmentSession(
    session: AdaptiveAssessmentSession
  ): Promise<AdaptiveAssessmentSession>;
  getAdaptiveAssessmentSession(
    sessionId: string
  ): Promise<AdaptiveAssessmentSession | null>;
  listAdaptiveAssessmentSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    status?: AdaptiveAssessmentStatus;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<AdaptiveAssessmentSession[]>;
  updateAdaptiveAssessmentSession(
    session: AdaptiveAssessmentSession,
    options?: { expectedVersion?: number }
  ): Promise<AdaptiveAssessmentSession>;
  ensureReviewForAssessmentSession(input: {
    session: AdaptiveAssessmentSession;
    reviewReason?: string;
    learnerEmail?: string;
    learnerDisplayName?: string;
    nowIso?: string;
  }): Promise<{ review: HumanReviewRecord; created: boolean }>;
  getHumanReview(reviewId: string): Promise<HumanReviewRecord | null>;
  getHumanReviewBySessionId(
    sessionId: string
  ): Promise<HumanReviewRecord | null>;
  listHumanReviews(filter?: HumanReviewFilter): Promise<HumanReviewRecord[]>;
  listHumanReviewAuditEvents(
    reviewId: string
  ): Promise<HumanReviewAuditEvent[]>;
  getAdaptiveAssessmentSessionForReview(reviewId: string): Promise<{
    review: HumanReviewRecord;
    session: AdaptiveAssessmentSession;
  } | null>;
  applyHumanReviewTransition(input: {
    reviewId: string;
    actor: HumanReviewActor;
    action: HumanReviewTransitionAction;
    decision?: HumanReviewDecision;
    rationale?: string;
    itemAdjustments?: HumanReviewItemAdjustment[];
    resubmissionInstructions?: string;
    expectedVersion?: number;
    clientRequestId?: string;
    nowIso?: string;
  }): Promise<HumanReviewActionResult>;
  createRetentionRevisionSession(
    session: RetentionRevisionSession
  ): Promise<RetentionRevisionSession>;
  getRetentionRevisionSession(
    sessionId: string
  ): Promise<RetentionRevisionSession | null>;
  listRetentionRevisionSessions(filter?: {
    learningPathId?: string;
    workflowMode?: RetentionRevisionSessionMode;
    status?: RetentionRevisionSessionStatus;
    limit?: number;
  }): Promise<RetentionRevisionSession[]>;
  updateRetentionRevisionSession(
    session: RetentionRevisionSession,
    options?: { expectedVersion?: number }
  ): Promise<RetentionRevisionSession>;
  recordRevisionItemAttempt(input: {
    sessionId: string;
    slotIndex: number;
    submission: RetentionRevisionAttemptRecord['submission'];
    evaluation: RetentionRevisionAttemptRecord['evaluation'];
    assistanceLevel: 'independent' | 'small_hint' | 'substantial_assistance' | 'worked_solution';
    expectedVersion?: number;
    clientRequestId?: string;
    nowIso?: string;
  }): Promise<{
    session: RetentionRevisionSession;
    attempt?: RetentionRevisionAttemptRecord;
    schedule?: ReviewSchedule;
    competency?: Competency;
    evidence?: CompetencyEvidence;
    knowledgeNode?: PersistedKnowledgeNode;
    gapCreated?: KnowledgeGap;
    idempotentReplay: boolean;
  }>;
  recordAIUsage(
    record: Omit<AIUsageRecord, 'id' | 'userId' | 'createdAt'> & {
      id?: string;
      createdAt?: string;
    }
  ): Promise<AIUsageRecord>;
  listAIUsageRecords(filter?: {
    sinceIso?: string;
    limit?: number;
  }): Promise<AIUsageRecord[]>;
  getDailyAIUsageSummary(sinceIso: string): Promise<AIUsageDailySummary>;
  getAIUsageQuota(): Promise<AIUsageQuotaConfig>;
  updateAIUsageQuota(
    patch: Partial<Omit<AIUsageQuotaConfig, 'updatedAt'>>
  ): Promise<AIUsageQuotaConfig>;
  getPersonalByokSafetyLimits(): Promise<PersonalByokSafetyLimits>;
  updatePersonalByokSafetyLimits(
    patch: Partial<Omit<PersonalByokSafetyLimits, 'updatedAt'>>
  ): Promise<PersonalByokSafetyLimits>;
  getPlatformAIUsageOverride(): Promise<PlatformAIUsageLimitOverride | null>;
  updatePlatformAIUsageOverride(
    patch: PlatformAIUsageLimitOverride
  ): Promise<PlatformAIUsageLimitOverride>;
  listLessonEnrichmentJobs(filter?: {
    learningPathId?: string;
    lessonId?: string;
    statuses?: LessonEnrichmentJobStatus[];
  }): Promise<LessonEnrichmentJob[]>;
  upsertLessonEnrichmentJob(
    job: LessonEnrichmentJob
  ): Promise<LessonEnrichmentJob>;
  updateLessonEnrichmentJob(
    jobId: string,
    updater: (existing: LessonEnrichmentJob) => LessonEnrichmentJob
  ): Promise<LessonEnrichmentJob | null>;
  cancelLessonEnrichmentJobsForPath(
    learningPathId: string,
    reason?: string
  ): Promise<number>;
  listLeaderboardPeerStats?(
    limit?: number
  ): Promise<import('../gamification/gamificationService').LearnerGamificationStats[]>;
  resetToSeed(): Promise<WorkspaceSnapshot>;
}

export class ConcurrentSessionUpdateError extends Error {
  readonly statusCode = 409;
  readonly code = 'CONCURRENT_SESSION_UPDATE';
  constructor(message = 'Tutoring session was modified concurrently. Please reload and retry.') {
    super(message);
    this.name = 'ConcurrentSessionUpdateError';
  }
}

export const MAX_TUTORING_SESSIONS_IN_STATE = 50;
export const MAX_AI_USAGE_RECORDS_IN_STATE = 500;
export const MAX_TUTORING_TURNS = 40;
export const MAX_TUTORING_HINTS = 20;
export const MAX_TUTORING_RESPONSES = 25;
export const MAX_TUTORING_MISCONCEPTIONS = 20;
export const MAX_TUTORING_REQUEST_IDS = 30;

export function normalizeBoundedTutoringSession(
  session: TutoringSession,
  userIdOverride?: string
): TutoringSession {
  const uniqueMisconceptions = Array.from(
    new Set(
      (session.misconceptionsIdentified ?? [])
        .map((m) => String(m).trim().slice(0, 200))
        .filter(Boolean)
    )
  ).slice(-MAX_TUTORING_MISCONCEPTIONS);

  const uniqueReqIds = Array.from(
    new Set(
      (session.processedRequestIds ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-MAX_TUTORING_REQUEST_IDS);

  return {
    ...session,
    userId: userIdOverride ?? session.userId,
    currentQuestion: String(session.currentQuestion ?? '').slice(0, 2000),
    learnerResponses: (session.learnerResponses ?? [])
      .map((r) => String(r).slice(0, 4000))
      .slice(-MAX_TUTORING_RESPONSES),
    hintsProvided: (session.hintsProvided ?? []).slice(-MAX_TUTORING_HINTS),
    misconceptionsIdentified: uniqueMisconceptions,
    turns: (session.turns ?? []).slice(-MAX_TUTORING_TURNS),
    processedRequestIds: uniqueReqIds,
    version:
      typeof session.version === 'number' && Number.isFinite(session.version) && session.version >= 1
        ? Math.floor(session.version)
        : 1,
  };
}

export const MAX_PRACTICE_SESSIONS_IN_STATE = 50;
export const MAX_PRACTICE_ATTEMPTS = 30;
export const MAX_PRACTICE_FINGERPRINTS = 25;
export const MAX_PRACTICE_REQUEST_IDS = 40;

export function normalizeBoundedPracticeSession(
  session: PracticeSession,
  userIdOverride?: string
): PracticeSession {
  const uniqueFingerprints = Array.from(
    new Set(
      (session.recentFingerprints ?? [])
        .map((fp) => String(fp).trim().slice(0, 180))
        .filter(Boolean)
    )
  ).slice(-MAX_PRACTICE_FINGERPRINTS);

  const uniqueReqIds = Array.from(
    new Set(
      (session.processedRequestIds ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-MAX_PRACTICE_REQUEST_IDS);

  return {
    ...session,
    userId: userIdOverride ?? session.userId,
    attempts: (session.attempts ?? []).slice(-MAX_PRACTICE_ATTEMPTS),
    recentFingerprints: uniqueFingerprints,
    processedRequestIds: uniqueReqIds,
    version:
      typeof session.version === 'number' &&
      Number.isFinite(session.version) &&
      session.version >= 1
        ? Math.floor(session.version)
        : 1,
  };
}

export const MAX_ASSESSMENT_BLUEPRINTS_IN_STATE = 50;
export const MAX_ADAPTIVE_ASSESSMENT_SESSIONS_IN_STATE = 50;
export const MAX_ASSESSMENT_REQUEST_IDS = 50;

export function normalizeBoundedAssessmentBlueprint(
  blueprint: AssessmentBlueprint,
  userIdOverride?: string
): AssessmentBlueprint {
  return {
    ...blueprint,
    userId: userIdOverride ?? blueprint.userId,
    title: String(blueprint.title ?? '').trim().slice(0, 200),
    purpose: String(blueprint.purpose ?? '').trim().slice(0, 600),
    scopeSummary: String(blueprint.scopeSummary ?? '').trim().slice(0, 600),
    objectives: (blueprint.objectives ?? []).slice(0, 32),
  };
}

export function normalizeBoundedAdaptiveAssessmentSession(
  session: AdaptiveAssessmentSession,
  userIdOverride?: string
): AdaptiveAssessmentSession {
  const uniqueReqIds = Array.from(
    new Set(
      (session.processedRequestIds ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-MAX_ASSESSMENT_REQUEST_IDS);

  const uniqueEvidenceIds = Array.from(
    new Set(
      (session.evidenceIdsRecorded ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-40);

  return {
    ...session,
    userId: userIdOverride ?? session.userId,
    title: String(session.title ?? '').trim().slice(0, 200),
    blueprint: normalizeBoundedAssessmentBlueprint(
      session.blueprint,
      userIdOverride ?? session.userId
    ),
    items: (session.items ?? []).slice(0, 20),
    responses: session.responses ?? {},
    hintsUsedByItem: session.hintsUsedByItem ?? {},
    evidenceIdsRecorded: uniqueEvidenceIds,
    ...(session.itemEvaluations
      ? { itemEvaluations: session.itemEvaluations.slice(0, 20) }
      : {}),
    processedRequestIds: uniqueReqIds,
    version:
      typeof session.version === 'number' &&
      Number.isFinite(session.version) &&
      session.version >= 1
        ? Math.floor(session.version)
        : 1,
  };
}

export function resolveDefaultDataDir(
  env: NodeJS.ProcessEnv = process.env
): string {
  const custom = env.SKILLFORGE_DATA_DIR?.trim();
  return custom
    ? path.resolve(custom)
    : path.resolve(process.cwd(), '.skillforge-data');
}

const DEFAULT_DATA_DIR = resolveDefaultDataDir();
const DEFAULT_DB_FILE = path.join(DEFAULT_DATA_DIR, 'db.json');

const fileMutationQueues = new Map<string, Promise<void>>();

function enqueueFileMutation<T>(
  filePath: string,
  fn: () => Promise<T>
): Promise<T> {
  const resolved = path.resolve(filePath);
  const prev = fileMutationQueues.get(resolved) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  fileMutationQueues.set(
    resolved,
    next.then(
      () => undefined,
      () => undefined
    )
  );
  return next;
}

function sanitizeUidForFile(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

export const MAX_RETENTION_SESSIONS_IN_STATE = 50;
export const MAX_RETENTION_FINGERPRINTS = 40;
export const MAX_RETENTION_REQUEST_IDS = 50;

export function normalizeBoundedRetentionRevisionSession(
  session: RetentionRevisionSession,
  userIdOverride?: string
): RetentionRevisionSession {
  const uniqueFingerprints = Array.from(
    new Set(
      (session.recentFingerprints ?? [])
        .map((fp) => String(fp).trim().slice(0, 180))
        .filter(Boolean)
    )
  ).slice(-MAX_RETENTION_FINGERPRINTS);

  const uniqueReqIds = Array.from(
    new Set(
      (session.processedRequestIds ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-MAX_RETENTION_REQUEST_IDS);

  return {
    ...session,
    userId: userIdOverride ?? session.userId,
    title: String(session.title ?? '').trim().slice(0, 240),
    sessionCategory: 'ordinary_revision_exercise',
    slots: (session.slots ?? []).slice(0, 8),
    attempts: (session.attempts ?? []).slice(-24),
    recentFingerprints: uniqueFingerprints,
    processedRequestIds: uniqueReqIds,
    version:
      typeof session.version === 'number' &&
      Number.isFinite(session.version) &&
      session.version >= 1
        ? Math.floor(session.version)
        : 1,
  };
}

export function ensureAdaptiveStateCollections(db: DatabaseState): void {
  db.reviewSchedules ??= [];
  db.reviewAttempts ??= [];
  db.labSubmissions ??= [];
  db.referenceChunks ??= [];
  db.knowledgeNodes ??= [];
  db.misconceptions ??= [];
  db.teachingInteractions ??= [];
  db.tutoringSessions ??= [];
  db.practiceSessions ??= [];
  db.assessmentBlueprints ??= [];
  db.adaptiveAssessmentSessions ??= [];
  db.humanReviews ??= [];
  db.humanReviewAuditEvents ??= [];
  db.retentionRevisionSessions ??= [];
}

export function filterAndSortHumanReviews(
  reviews: readonly HumanReviewRecord[],
  filter?: HumanReviewFilter
): HumanReviewRecord[] {
  const filtered = reviews
    .filter(
      (r) =>
        (!filter?.status || r.status === filter.status) &&
        (!filter?.learnerUserId || r.learnerUserId === filter.learnerUserId) &&
        (!filter?.assignedReviewerId ||
          r.assignedReviewerId === filter.assignedReviewerId) &&
        (!filter?.learningPathId || r.learningPathId === filter.learningPathId) &&
        (!filter?.competencyId ||
          r.competencies.some((c) => c.competencyId === filter.competencyId)) &&
        (!filter?.assessmentSessionId ||
          r.assessmentSessionId === filter.assessmentSessionId) &&
        (typeof filter?.escalated !== 'boolean' ||
          r.escalated === filter.escalated)
    )
    .map(normalizeHumanReviewRecord)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return typeof filter?.limit === 'number'
    ? filtered.slice(0, Math.max(0, filter.limit))
    : filtered;
}

export function recordCompetencyEvidenceInState(
  db: DatabaseState,
  input: {
    id?: string;
    competencyId?: string;
    objectiveId?: string;
    objectiveToCompetencyId?: ReadonlyMap<string, string>;
    sourceType: CompetencyEvidence['sourceType'];
    sourceId: string;
    verificationType: CompetencyEvidence['verificationType'];
    assisted: boolean;
    evidenceScope?: EvidenceScopeHint;
    dimension?: EvidenceDimension;
    score: number;
    passed?: boolean;
    summary: string;
    sessionId?: string;
    createdAt?: string;
  }
): {
  evidence: CompetencyEvidence;
  competency: Competency;
  knowledgeNode: PersistedKnowledgeNode;
  interactionLog: TeachingInteractionLog;
} {
  ensureAdaptiveStateCollections(db);
  const comp = resolveCompetencyForEvidenceTarget(db.competencies, {
    competencyId: input.competencyId,
    objectiveId: input.objectiveId,
    objectiveToCompetencyId: input.objectiveToCompetencyId,
  });
  if (!comp) {
    throw new Error(
      `Target competency not found for competencyId=${input.competencyId ?? 'none'}, objectiveId=${input.objectiveId ?? 'none'}.`
    );
  }

  const now = input.createdAt || new Date().toISOString();
  const provenance = normalizeExplicitEvidenceProvenance({
    sourceType: input.sourceType,
    verificationType: input.verificationType,
    assisted: input.assisted,
    evidenceScope: input.evidenceScope,
    dimension: input.dimension,
  });
  const passed = input.passed ?? input.score >= 70;

  let resultingStatus = comp.status;
  let decisionReason =
    'Self-check formative evidence recorded without status promotion.';

  if (provenance.allowLegacyCompetencyPromotion) {
    const legacySourceType =
      provenance.sourceType === 'mentor_review'
        ? 'exercise'
        : provenance.sourceType;
    const decision = evaluateCompetencyTransition(comp, {
      sourceType: legacySourceType,
      score: input.score,
      assisted: provenance.assisted,
      passed,
      evidenceScope: provenance.evidenceScope,
      dimensions: {
        [provenance.dimension]: input.score,
      },
    });
    comp.status = decision.newStatus;
    comp.confidenceScore = decision.confidenceScore;
    comp.dimensionScores = decision.dimensionScores;
    comp.independentDemonstrationsCount = decision.independentDemonstrationsCount;
    comp.retentionFailureStreak = decision.retentionFailureStreak;
    comp.lastTransitionReason = decision.decisionReason;
    comp.lastEvaluatedAt = now;
    resultingStatus = decision.newStatus;
    decisionReason = decision.decisionReason;
  }

  const evidence: CompetencyEvidence = {
    id:
      input.id ||
      `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    userId: db.user.id,
    competencyId: comp.id,
    sourceType: provenance.sourceType,
    sourceId: input.sourceId,
    verificationType: provenance.verificationType,
    assisted: provenance.assisted,
    summary: input.summary,
    score: input.score,
    dimension: provenance.dimension,
    passed,
    resultingStatus,
    decisionReason,
    evidenceScope: provenance.evidenceScope,
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    createdAt: now,
  };
  db.competencyEvidence.unshift(evidence);
  ensureReviewSchedulesInState(db);

  const knowledgeNode = recomputeKnowledgeNodeInState(db, comp.id, {
    nowIso: now,
  });
  const interactionLog = buildBoundedTeachingInteractionLog({
    userId: db.user.id,
    competencyId: comp.id,
    learningPathId: comp.learningPathId,
    sessionId: input.sessionId,
    eventType: 'evidence_recorded',
    evidenceId: evidence.id,
    reasonSummary: evidence.summary,
    occurredAt: now,
  });
  db.teachingInteractions = appendBoundedTeachingInteractionInList(
    db.teachingInteractions!,
    interactionLog
  );

  return { evidence, competency: comp, knowledgeNode, interactionLog };
}

export function recomputeKnowledgeNodeInState(
  db: DatabaseState,
  competencyId: string,
  options?: { nowIso?: string; expectedVersion?: number }
): PersistedKnowledgeNode {
  ensureAdaptiveStateCollections(db);
  const comp = db.competencies.find((c) => c.id === competencyId);
  if (!comp) {
    throw new ProjectionUpdateError(
      `Competency ${competencyId} not found for knowledge node projection.`,
      false
    );
  }
  const parentPath = db.learningPaths.find((p) => p.id === comp.learningPathId);
  const existingNode = db.knowledgeNodes!.find(
    (n) => n.competencyId === competencyId
  );
  const projected = buildPersistedKnowledgeNodeProjection({
    userId: db.user.id,
    competency: comp,
    subject: parentPath?.subject,
    evidence: db.competencyEvidence,
    misconceptions: db.misconceptions,
    nowIso: options?.nowIso ?? new Date().toISOString(),
    existingNode,
  });
  const hasCompEvidence = db.competencyEvidence.some(
    (e) => e.competencyId === competencyId
  );
  const hasCompMisconceptions = (db.misconceptions ?? []).some(
    (m) => m.competencyId === competencyId
  );
  if (hasCompEvidence || hasCompMisconceptions || comp.status === 'mastered') {
    comp.status = projected.legacyStatusProjection;
    comp.confidenceScore = projected.confidenceScore;
    comp.retentionFailureStreak = projected.retentionFailureStreak;
    if (projected.lastEvaluatedAt) {
      comp.lastEvaluatedAt = projected.lastEvaluatedAt;
    }
  }
  return upsertPersistedKnowledgeNodeInList(
    db.knowledgeNodes!,
    projected,
    options?.expectedVersion !== undefined
      ? { expectedVersion: options.expectedVersion }
      : undefined
  );
}

export function ensureReviewSchedulesInState(db: DatabaseState): boolean {
  let changed = false;
  ensureAdaptiveStateCollections(db);

  const existingByComp = new Set(db.reviewSchedules.map((s) => s.competencyId));
  for (const comp of db.competencies) {
    if (
      comp.status !== 'not_started' &&
      comp.status !== 'attempted' &&
      !existingByComp.has(comp.id)
    ) {
      const parentPath = db.learningPaths.find((p) => p.id === comp.learningPathId);
      const moduleMatch = parentPath?.milestones
        .flatMap((ms) => ms.modules)
        .find((m) => m.competencyIds.includes(comp.id));

      db.reviewSchedules.push(
        buildInitialScheduleForCompetency({
          userId: db.user.id,
          competency: comp,
          moduleId: moduleMatch?.id,
        })
      );
      existingByComp.add(comp.id);
      changed = true;
    }
  }
  return changed;
}

export class FileLearningRepository implements LearningRepository {
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly dbFile: string;
  private readonly dataDir: string;
  private readonly overrideUser?: Partial<User>;

  constructor(dbFilePath = DEFAULT_DB_FILE, overrideUser?: Partial<User>) {
    this.dbFile = dbFilePath;
    this.dataDir = path.dirname(dbFilePath);
    this.overrideUser = overrideUser;
  }

  private isMultiUserFileMode(): boolean {
    return path.basename(this.dataDir) === 'users';
  }

  private seedOverrideForFile(filePath: string): Partial<User> | undefined {
    if (this.overrideUser && filePath === this.dbFile) {
      return this.overrideUser;
    }
    if (this.isMultiUserFileMode()) {
      const derivedUid = path.basename(filePath, '.json');
      if (derivedUid && derivedUid !== 'user-primary') {
        return { id: derivedUid };
      }
    }
    return undefined;
  }

  private sharedReviewStorePath(): string {
    const baseDir = this.isMultiUserFileMode()
      ? path.dirname(this.dataDir)
      : this.dataDir;
    return path.join(baseDir, 'human-reviews.json');
  }

  private learnerDbFilePath(learnerUserId: string): string {
    if (!this.isMultiUserFileMode()) {
      return this.dbFile;
    }
    const candidate = path.join(
      this.dataDir,
      `${sanitizeUidForFile(learnerUserId)}.json`
    );
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    return this.dbFile;
  }

  private readStateFromFile(filePath: string): DatabaseState {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const seedOverride = this.seedOverrideForFile(filePath);
    if (!fs.existsSync(filePath)) {
      const seed = createInitialWorkspaceState(seedOverride);
      fs.writeFileSync(filePath, JSON.stringify(seed, null, 2), 'utf-8');
      return seed;
    }
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as DatabaseState;
    const seed = createInitialWorkspaceState(seedOverride);

    // Non-destructive schema upgrade for existing local workspaces (preserves historical evidence as-is)
    parsed.reviewSchedules ??= seed.reviewSchedules;
    parsed.reviewAttempts ??= [];
    parsed.labSubmissions ??= [];
    parsed.referenceChunks ??= seed.referenceChunks;
    ensureReviewSchedulesInState(parsed);
    return parsed;
  }

  private ensureFile(): DatabaseState {
    return this.readStateFromFile(this.dbFile);
  }

  private readSharedReviewStore(): {
    humanReviews: HumanReviewRecord[];
    humanReviewAuditEvents: HumanReviewAuditEvent[];
  } {
    const storePath = this.sharedReviewStorePath();
    if (!fs.existsSync(storePath)) {
      return { humanReviews: [], humanReviewAuditEvents: [] };
    }
    const parsed = JSON.parse(fs.readFileSync(storePath, 'utf-8')) as {
      humanReviews?: HumanReviewRecord[];
      humanReviewAuditEvents?: HumanReviewAuditEvent[];
    };
    return {
      humanReviews: parsed.humanReviews ?? [],
      humanReviewAuditEvents: parsed.humanReviewAuditEvents ?? [],
    };
  }

  private writeSharedReviewStore(store: {
    humanReviews: HumanReviewRecord[];
    humanReviewAuditEvents: HumanReviewAuditEvent[];
  }): void {
    const storePath = this.sharedReviewStorePath();
    const dir = path.dirname(storePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${storePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf-8');
    fs.renameSync(tmp, storePath);
  }

  private async mutateSpecificFile<T>(
    filePath: string,
    fn: (db: DatabaseState) => T | Promise<T>
  ): Promise<T> {
    return enqueueFileMutation(filePath, async () => {
      const db = this.readStateFromFile(filePath);
      const result = await fn(db);
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8');
      fs.renameSync(tmp, filePath);
      return result;
    });
  }

  private async mutate<T>(fn: (db: DatabaseState) => T | Promise<T>): Promise<T> {
    return this.mutateSpecificFile(this.dbFile, fn);
  }

  async getSnapshot(): Promise<WorkspaceSnapshot> {
    const db = this.ensureFile();
    const recommendations = buildRecommendations({
      learningPaths: db.learningPaths,
      progressRecords: db.progressRecords,
      assessmentResults: db.assessmentResults,
      knowledgeGaps: db.knowledgeGaps,
      competencies: db.competencies,
      reviewSchedules: db.reviewSchedules,
    });

    const baseSnapshot: WorkspaceSnapshot = {
      user: db.user,
      profile: db.profile,
      learningPaths: db.learningPaths,
      competencies: db.competencies,
      competencyEvidence: db.competencyEvidence,
      assessments: db.assessments,
      assessmentResults: db.assessmentResults,
      progressRecords: db.progressRecords,
      knowledgeGaps: db.knowledgeGaps,
      bookmarks: db.bookmarks,
      conversations: db.conversations,
      reviewSchedules: db.reviewSchedules,
      reviewAttempts: db.reviewAttempts,
      labSubmissions: db.labSubmissions,
      knowledgeNodes: db.knowledgeNodes ?? [],
      misconceptions: db.misconceptions ?? [],
      teachingInteractions: db.teachingInteractions ?? [],
      tutoringSessions: db.tutoringSessions ?? [],
      practiceSessions: (db.practiceSessions ?? []).map(
        sanitizePracticeSessionForClient
      ),
      assessmentBlueprints: db.assessmentBlueprints ?? [],
      adaptiveAssessmentSessions: (db.adaptiveAssessmentSessions ?? []).map(
        sanitizeAssessmentSessionForClient
      ),
      retentionRevisionSessions: (db.retentionRevisionSessions ?? []).map(
        sanitizeRetentionRevisionSessionForClient
      ),
      recommendations,
      authMode: 'local_workspace',
      storageNotice: {
        engine: 'Local Persistent Workspace Repository',
        postgresqlReady: true,
        message:
          'Active local workspace repository. Normalized relational schema, Drizzle ORM, and pgvector migrations are also included; sign in with Google to use isolated cloud persistence.',
      },
    };

    baseSnapshot.orchestratorPlan = buildAdaptiveLearningOrchestrationPlan(
      baseSnapshot,
      {
        humanReviews: (db.humanReviews ?? []).filter(
          (r) => r.learnerUserId === db.user.id
        ),
      }
    );

    return baseSnapshot;
  }

  async updateProfile(patch: Partial<LearnerProfile>): Promise<LearnerProfile> {
    return this.mutate((db) => {
      db.profile = {
        ...db.profile,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      return db.profile;
    });
  }

  async createGoal(goal: LearningGoal): Promise<LearningGoal> {
    return this.mutate((db) => {
      db.goals.unshift(goal);
      return goal;
    });
  }

  async saveLearningPath(
    learningPath: LearningPath,
    competencies: Competency[],
    assessments: Assessment[]
  ): Promise<LearningPath> {
    return this.mutate((db) => {
      db.learningPaths.unshift(learningPath);
      db.competencies.push(...competencies);
      db.assessments.push(...assessments);
      return learningPath;
    });
  }

  async updateLearningPath(
    pathId: string,
    updater: (existing: LearningPath) => LearningPath
  ): Promise<LearningPath> {
    return this.mutate((db) => {
      const idx = db.learningPaths.findIndex((p) => p.id === pathId);
      if (idx === -1) {
        throw new Error(`Learning path ${pathId} not found`);
      }
      const updated = updater(db.learningPaths[idx]);
      updated.updatedAt = new Date().toISOString();
      db.learningPaths[idx] = updated;
      return updated;
    });
  }

  async deleteLearningPath(pathId: string): Promise<void> {
    await this.mutate((db) => {
      db.learningPaths = db.learningPaths.filter((p) => p.id !== pathId);
      const removedCompIds = new Set(
        db.competencies
          .filter((c) => c.learningPathId === pathId)
          .map((c) => c.id)
      );
      db.competencies = db.competencies.filter((c) => c.learningPathId !== pathId);
      db.competencyEvidence = db.competencyEvidence.filter(
        (e) => !removedCompIds.has(e.competencyId)
      );
      const removedAssessmentIds = new Set(
        db.assessments
          .filter((a) => a.learningPathId === pathId)
          .map((a) => a.id)
      );
      db.assessments = db.assessments.filter((a) => a.learningPathId !== pathId);
      db.assessmentResults = db.assessmentResults.filter(
        (r) => !removedAssessmentIds.has(r.assessmentId)
      );
      db.progressRecords = db.progressRecords.filter(
        (r) => r.learningPathId !== pathId
      );
      db.knowledgeGaps = db.knowledgeGaps.filter(
        (g) => g.learningPathId !== pathId
      );
      db.bookmarks = db.bookmarks.filter((b) => b.learningPathId !== pathId);
      db.conversations = db.conversations.filter(
        (c) => c.learningPathId !== pathId
      );
      db.reviewSchedules = db.reviewSchedules.filter(
        (s) => s.learningPathId !== pathId
      );
      db.reviewAttempts = db.reviewAttempts.filter(
        (a) => a.learningPathId !== pathId
      );
      db.knowledgeNodes = (db.knowledgeNodes ?? []).filter(
        (n) => n.learningPathId !== pathId && !removedCompIds.has(n.competencyId)
      );
      db.misconceptions = (db.misconceptions ?? []).filter(
        (m) => m.learningPathId !== pathId && !removedCompIds.has(m.competencyId)
      );
      db.teachingInteractions = (db.teachingInteractions ?? []).filter(
        (t) => t.learningPathId !== pathId && !removedCompIds.has(t.competencyId)
      );
      db.tutoringSessions = (db.tutoringSessions ?? []).filter(
        (s) => s.learningPathId !== pathId && !removedCompIds.has(s.competencyId)
      );
      db.practiceSessions = (db.practiceSessions ?? []).filter(
        (s) => s.learningPathId !== pathId && !removedCompIds.has(s.competencyId)
      );
      db.assessmentBlueprints = (db.assessmentBlueprints ?? []).filter(
        (b) => b.learningPathId !== pathId
      );
      db.adaptiveAssessmentSessions = (db.adaptiveAssessmentSessions ?? []).filter(
        (s) => s.learningPathId !== pathId
      );
      const removedReviewIds = new Set(
        (db.humanReviews ?? [])
          .filter((r) => r.learningPathId === pathId)
          .map((r) => r.id)
      );
      db.humanReviews = (db.humanReviews ?? []).filter(
        (r) => r.learningPathId !== pathId
      );
      db.humanReviewAuditEvents = (db.humanReviewAuditEvents ?? []).filter(
        (e) => !removedReviewIds.has(e.reviewId)
      );
      db.retentionRevisionSessions = (db.retentionRevisionSessions ?? []).filter(
        (s) => s.learningPathId !== pathId
      );
      db.lessonEnrichmentJobs = (db.lessonEnrichmentJobs ?? []).filter(
        (j) => j.learningPathId !== pathId
      );
    });

    if (this.isMultiUserFileMode()) {
      await enqueueFileMutation(this.sharedReviewStorePath(), async () => {
        const db = this.ensureFile();
        const store = this.readSharedReviewStore();
        const removedIds = new Set(
          store.humanReviews
            .filter(
              (r) =>
                r.learnerUserId === db.user.id && r.learningPathId === pathId
            )
            .map((r) => r.id)
        );
        if (removedIds.size > 0) {
          store.humanReviews = store.humanReviews.filter(
            (r) => !removedIds.has(r.id)
          );
          store.humanReviewAuditEvents = store.humanReviewAuditEvents.filter(
            (e) => !removedIds.has(e.reviewId)
          );
          this.writeSharedReviewStore(store);
        }
      });
    }
  }

  async saveGeneratedLesson(
    pathId: string,
    moduleId: string,
    lessonId: string,
    lessonData: LearningPath['milestones'][0]['modules'][0]['lessons'][0]
  ): Promise<void> {
    await this.mutate((db) => {
      const pathObj = db.learningPaths.find((p) => p.id === pathId);
      if (!pathObj) throw new Error('Learning path not found');
      for (const ms of pathObj.milestones) {
        const mod = ms.modules.find((m) => m.id === moduleId);
        if (mod) {
          const idx = mod.lessons.findIndex((l) => l.id === lessonId);
          if (idx !== -1) {
            mod.lessons[idx] = lessonData;
            pathObj.updatedAt = new Date().toISOString();
            return;
          }
        }
      }
      throw new Error('Lesson not found');
    });
  }

  async toggleLessonComplete(
    learningPathId: string,
    lessonId: string,
    completed: boolean,
    timeSpentMinutes = 25
  ): Promise<LearnerProgressRecord> {
    return this.mutate((db) => {
      const now = new Date().toISOString();
      const today = now.slice(0, 10);
      if (db.profile.lastActiveDate !== today) {
        db.profile.currentStreakDays += 1;
        db.profile.lastActiveDate = today;
        db.profile.updatedAt = now;
      }

      const existing = db.progressRecords.find(
        (r) => r.learningPathId === learningPathId && r.lessonId === lessonId
      );
      let record: LearnerProgressRecord;
      if (existing) {
        existing.completed = completed;
        existing.completedAt = completed ? now : null;
        existing.lastStudiedAt = now;
        existing.timeSpentMinutes = Math.max(
          existing.timeSpentMinutes,
          timeSpentMinutes
        );
        record = existing;
      } else {
        record = {
          id: `prog-${Date.now()}`,
          userId: db.user.id,
          learningPathId,
          lessonId,
          completed,
          completedAt: completed ? now : null,
          lastStudiedAt: now,
          timeSpentMinutes,
        };
        db.progressRecords.push(record);
      }

      if (completed) {
        const pathObj = db.learningPaths.find((p) => p.id === learningPathId);
        if (pathObj) {
          for (const ms of pathObj.milestones) {
            for (const mod of ms.modules) {
              if (mod.lessons.some((l) => l.id === lessonId)) {
                for (const compId of mod.competencyIds) {
                  const comp = db.competencies.find((c) => c.id === compId);
                  if (comp) {
                    const decision = evaluateCompetencyTransition(comp, {
                      sourceType: 'lesson_completed',
                      score: 40,
                      assisted: false,
                      passed: true,
                    });
                    comp.status = decision.newStatus;
                    comp.confidenceScore = decision.confidenceScore;
                    comp.dimensionScores = decision.dimensionScores;
                    comp.lastTransitionReason = decision.decisionReason;
                    comp.lastEvaluatedAt = now;
                  }
                }
              }
            }
          }
          ensureReviewSchedulesInState(db);
        }
      }

      return record;
    });
  }

  async toggleBookmark(input: {
    learningPathId: string;
    moduleId: string;
    lessonId: string;
    lessonTitle: string;
    note?: string;
  }): Promise<{ bookmarked: boolean; bookmarks: Bookmark[] }> {
    return this.mutate((db) => {
      const idx = db.bookmarks.findIndex((b) => b.lessonId === input.lessonId);
      let bookmarked = false;
      if (idx !== -1) {
        db.bookmarks.splice(idx, 1);
      } else {
        db.bookmarks.unshift({
          id: `bm-${Date.now()}`,
          userId: db.user.id,
          learningPathId: input.learningPathId,
          moduleId: input.moduleId,
          lessonId: input.lessonId,
          lessonTitle: input.lessonTitle,
          note: input.note ?? 'Bookmarked during classroom study',
          createdAt: new Date().toISOString(),
        });
        bookmarked = true;
      }
      return { bookmarked, bookmarks: db.bookmarks };
    });
  }

  async saveAssessment(assessment: Assessment): Promise<Assessment> {
    return this.mutate((db) => {
      const idx = db.assessments.findIndex((a) => a.id === assessment.id);
      if (idx !== -1) {
        db.assessments[idx] = assessment;
      } else {
        db.assessments.push(assessment);
      }
      return assessment;
    });
  }

  async recordAssessmentResult(
    result: AssessmentResult,
    newGaps: KnowledgeGap[],
    options?: { sessionId?: string }
  ): Promise<AssessmentResult> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      db.assessmentResults.unshift(result);

      const assessment = db.assessments.find((a) => a.id === result.assessmentId);
      const now = result.evaluatedAt;

      const verifiedHighCompIds = new Set<string>();
      const assessedTopics = new Set<string>();

      if (assessment) {
        for (const q of assessment.questions) {
          for (const crit of q.expectedCriteria) {
            assessedTopics.add(crit.toLowerCase());
          }
        }

        const competencyScores = new Map<
          string,
          { earned: number; max: number }
        >();
        for (const q of assessment.questions) {
          const evalItem = result.questionEvaluations.find(
            (e) => e.questionId === q.id
          );
          if (!evalItem) continue;
          const prev = competencyScores.get(q.competencyId) ?? {
            earned: 0,
            max: 0,
          };
          competencyScores.set(q.competencyId, {
            earned: prev.earned + evalItem.earnedPoints,
            max: prev.max + evalItem.maxPoints,
          });
        }

        for (const [compId, totals] of competencyScores.entries()) {
          const comp = db.competencies.find((c) => c.id === compId);
          if (!comp) continue;
          const pct =
            totals.max > 0 ? Math.round((totals.earned / totals.max) * 100) : 0;
          const compProvenance = classifyAssessmentCompetencyProvenance({
            assessment,
            result,
            competencyId: compId,
          });
          const compPassed = compProvenance.passed;

          if (pct >= 80 && compPassed && !result.assisted) {
            verifiedHighCompIds.add(compId);
          }

          const decision = evaluateCompetencyTransition(comp, {
            sourceType: 'assessment',
            score: pct,
            assisted: result.assisted,
            passed: compPassed,
            evidenceScope: compProvenance.evidenceScope,
            dimensions: {
              conceptual_understanding: result.conceptualUnderstandingScore,
              practical_implementation: result.practicalImplementationScore,
              explanation_reasoning: result.explanationClarityScore,
            },
          });

          comp.status = decision.newStatus;
          comp.confidenceScore = decision.confidenceScore;
          comp.dimensionScores = decision.dimensionScores;
          comp.independentDemonstrationsCount =
            decision.independentDemonstrationsCount;
          comp.retentionFailureStreak = decision.retentionFailureStreak;
          comp.lastTransitionReason = decision.decisionReason;
          comp.lastEvaluatedAt = now;

          const ev: CompetencyEvidence = {
            id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            userId: db.user.id,
            competencyId: compId,
            sourceType: 'assessment',
            sourceId: result.id,
            verificationType: compProvenance.verificationType,
            assisted: result.assisted,
            summary: `[${comp.code}] ${comp.title} — Assessment "${assessment.title}" scored ${pct}% (${compPassed ? 'Passed' : 'Needs remediation'}).`,
            score: pct,
            dimension: compProvenance.dimension,
            passed: compPassed,
            resultingStatus: decision.newStatus,
            decisionReason: decision.decisionReason,
            evidenceScope: compProvenance.evidenceScope,
            ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
            createdAt: now,
          };
          db.competencyEvidence.unshift(ev);

          recomputeKnowledgeNodeInState(db, compId, { nowIso: now });
          db.teachingInteractions = appendBoundedTeachingInteractionInList(
            db.teachingInteractions!,
            buildBoundedTeachingInteractionLog({
              userId: db.user.id,
              competencyId: compId,
              learningPathId: comp.learningPathId,
              sessionId: options?.sessionId,
              eventType: 'evidence_recorded',
              evidenceId: ev.id,
              reasonSummary: ev.summary,
              occurredAt: now,
            })
          );
        }

        ensureReviewSchedulesInState(db);
      }

      if (result.passed && result.scorePercent >= 80 && !result.assisted) {
        for (const gap of db.knowledgeGaps) {
          if (gap.learningPathId !== result.learningPathId || gap.resolved) {
            continue;
          }
          if (gap.competencyId && verifiedHighCompIds.has(gap.competencyId)) {
            gap.resolved = true;
          } else if (
            !gap.competencyId &&
            assessedTopics.has(gap.topic.toLowerCase())
          ) {
            gap.resolved = true;
          }
        }
      }

      for (const gap of newGaps) {
        if (
          !db.knowledgeGaps.some(
            (existing) =>
              !existing.resolved &&
              existing.topic.toLowerCase() === gap.topic.toLowerCase()
          )
        ) {
          db.knowledgeGaps.unshift(gap);
        }
      }

      return result;
    });
  }

  async resolveKnowledgeGap(
    gapId: string,
    resolved: boolean
  ): Promise<KnowledgeGap[]> {
    return this.mutate((db) => {
      const gap = db.knowledgeGaps.find((g) => g.id === gapId);
      if (gap) gap.resolved = resolved;
      return db.knowledgeGaps;
    });
  }

  async addKnowledgeGap(gap: KnowledgeGap): Promise<KnowledgeGap> {
    return this.mutate((db) => {
      db.knowledgeGaps.unshift(gap);
      return gap;
    });
  }

  async appendConversationMessage(
    conversationMeta: {
      id?: string;
      contextType: AIConversation['contextType'];
      learningPathId?: string;
      moduleId?: string;
      lessonId?: string;
      title: string;
    },
    messages: Omit<AIConversationMessage, 'conversationId'>[]
  ): Promise<AIConversation> {
    return this.mutate((db) => {
      const now = new Date().toISOString();
      let conv = conversationMeta.id
        ? db.conversations.find((c) => c.id === conversationMeta.id)
        : undefined;

      if (!conv) {
        conv = {
          id: conversationMeta.id ?? `conv-${Date.now()}`,
          userId: db.user.id,
          contextType: conversationMeta.contextType,
          learningPathId: conversationMeta.learningPathId,
          moduleId: conversationMeta.moduleId,
          lessonId: conversationMeta.lessonId,
          title: conversationMeta.title,
          messages: [],
          createdAt: now,
          updatedAt: now,
        };
        db.conversations.unshift(conv);
      }

      for (const msg of messages) {
        conv.messages.push({
          ...msg,
          conversationId: conv.id,
        });
      }
      conv.updatedAt = now;
      return conv;
    });
  }

  async ensureReviewSchedules(): Promise<ReviewSchedule[]> {
    return this.mutate((db) => {
      ensureReviewSchedulesInState(db);
      return db.reviewSchedules;
    });
  }

  async recordRetentionReview(input: {
    scheduleId: string;
    format: ReviewFormat;
    prompt: string;
    learnerAnswer: string;
    scorePercent: number;
    passed: boolean;
    assisted: boolean;
    feedback: string;
    criteriaMet: string[];
    criteriaMissed: string[];
    dimensions: Partial<Record<EvidenceDimension, number>>;
    evidenceScope?: EvidenceScopeHint;
    verificationType?: CompetencyEvidence['verificationType'];
    sessionId?: string;
  }): Promise<{
    schedule: ReviewSchedule;
    attempt: ReviewAttempt;
    competency: Competency;
    evidence: CompetencyEvidence;
    gapCreated?: KnowledgeGap;
    knowledgeNode?: PersistedKnowledgeNode;
  }> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const schedIdx = db.reviewSchedules.findIndex(
        (s) => s.id === input.scheduleId
      );
      if (schedIdx === -1) {
        throw new Error(`Review schedule ${input.scheduleId} not found`);
      }
      const schedule = db.reviewSchedules[schedIdx];
      const comp = db.competencies.find((c) => c.id === schedule.competencyId);
      if (!comp) {
        throw new Error(`Competency ${schedule.competencyId} not found`);
      }

      const now = new Date().toISOString();
      const provenance = classifyRetentionReviewProvenance({
        format: input.format,
        assisted: input.assisted,
        evidenceScope: input.evidenceScope,
        verificationType: input.verificationType,
      });

      const decision = evaluateCompetencyTransition(comp, {
        sourceType: 'retention_review',
        score: input.scorePercent,
        assisted: input.assisted,
        passed: input.passed,
        evidenceScope: provenance.evidenceScope,
        dimensions: {
          knowledge_retention: input.scorePercent,
          ...input.dimensions,
        },
      });

      comp.status = decision.newStatus;
      comp.confidenceScore = decision.confidenceScore;
      comp.dimensionScores = decision.dimensionScores;
      comp.independentDemonstrationsCount =
        decision.independentDemonstrationsCount;
      comp.retentionFailureStreak = decision.retentionFailureStreak;
      comp.lastTransitionReason = decision.decisionReason;
      comp.lastEvaluatedAt = now;

      const { nextSchedule } = computeNextReviewSchedule({
        schedule,
        competency: comp,
        scorePercent: input.scorePercent,
        passed: input.passed,
        assisted: input.assisted,
        nowIso: now,
      });
      db.reviewSchedules[schedIdx] = nextSchedule;

      const attempt: ReviewAttempt = {
        id: `revatt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        scheduleId: schedule.id,
        userId: db.user.id,
        competencyId: comp.id,
        learningPathId: comp.learningPathId,
        format: input.format,
        prompt: input.prompt,
        learnerAnswer: input.learnerAnswer,
        scorePercent: input.scorePercent,
        passed: input.passed,
        assisted: input.assisted,
        feedback: input.feedback,
        criteriaMet: input.criteriaMet,
        criteriaMissed: input.criteriaMissed,
        previousStatus: decision.previousStatus,
        newStatus: decision.newStatus,
        decisionReason: decision.decisionReason,
        nextIntervalDays: nextSchedule.intervalDays,
        nextDueAt: nextSchedule.nextDueAt,
        createdAt: now,
      };
      db.reviewAttempts.unshift(attempt);

      const evidence: CompetencyEvidence = {
        id: `ev-rev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        userId: db.user.id,
        competencyId: comp.id,
        sourceType: 'retention_review',
        sourceId: attempt.id,
        verificationType: provenance.verificationType,
        assisted: input.assisted,
        summary: `[${comp.code}] Spaced repetition (${input.format.replace(/_/g, ' ')}) scored ${input.scorePercent}% — ${decision.decisionReason}`,
        score: input.scorePercent,
        dimension: 'knowledge_retention',
        passed: input.passed,
        resultingStatus: decision.newStatus,
        decisionReason: decision.decisionReason,
        evidenceScope: provenance.evidenceScope,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        createdAt: now,
      };
      db.competencyEvidence.unshift(evidence);

      let gapCreated: KnowledgeGap | undefined;
      if (decision.flagKnowledgeGap) {
        gapCreated = {
          id: `gap-ret-${Date.now()}`,
          userId: db.user.id,
          learningPathId: comp.learningPathId,
          competencyId: comp.id,
          topic: `${comp.title} Retention Slippage`,
          description: decision.decisionReason,
          severity: comp.retentionFailureStreak && comp.retentionFailureStreak >= 2 ? 'high' : 'medium',
          recommendedAction: `Revisit core invariants for ${comp.title} and pass an applied retention check independently.`,
          resolved: false,
          createdAt: now,
        };
        if (
          !db.knowledgeGaps.some(
            (g) =>
              !g.resolved &&
              g.competencyId === comp.id &&
              g.topic.toLowerCase().includes('retention')
          )
        ) {
          db.knowledgeGaps.unshift(gapCreated);
        }
      }

      const knowledgeNode = recomputeKnowledgeNodeInState(db, comp.id, {
        nowIso: now,
      });
      db.teachingInteractions = appendBoundedTeachingInteractionInList(
        db.teachingInteractions!,
        buildBoundedTeachingInteractionLog({
          userId: db.user.id,
          competencyId: comp.id,
          learningPathId: comp.learningPathId,
          sessionId: input.sessionId,
          eventType: 'evidence_recorded',
          evidenceId: evidence.id,
          reasonSummary: evidence.summary,
          occurredAt: now,
        })
      );

      return {
        schedule: nextSchedule,
        attempt,
        competency: comp,
        evidence,
        gapCreated,
        knowledgeNode,
      };
    });
  }

  async recordLabSubmission(input: {
    exerciseId: string;
    exerciseTitle: string;
    learningPathId?: string;
    competencyId?: string;
    language: LabLanguage;
    files: LabFile[];
    executionResult: LabExecutionResult;
    aiAdvisoryReview?: string;
    assisted?: boolean;
    sessionId?: string;
  }): Promise<{
    submission: LabSubmission;
    evidence?: CompetencyEvidence;
    competency?: Competency;
    knowledgeNode?: PersistedKnowledgeNode;
  }> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const now = input.executionResult.executedAt || new Date().toISOString();
      const submission: LabSubmission = {
        id: input.executionResult.submissionId,
        userId: db.user.id,
        exerciseId: input.exerciseId,
        exerciseTitle: input.exerciseTitle,
        learningPathId: input.learningPathId,
        competencyId: input.competencyId,
        language: input.language,
        files: input.files,
        executionResult: input.executionResult,
        aiAdvisoryReview: input.aiAdvisoryReview,
        submittedAt: now,
      };

      let evidence: CompetencyEvidence | undefined;
      let knowledgeNode: PersistedKnowledgeNode | undefined;
      const targetComp = input.competencyId
        ? db.competencies.find((c) => c.id === input.competencyId)
        : undefined;

      const labProv = classifyLabEvidenceProvenance({
        exerciseId: input.exerciseId,
        isCuratedExercise: Boolean(findExerciseById(input.exerciseId)),
        competencyId: targetComp?.id,
        executionResult: input.executionResult,
        assisted: input.assisted,
      });

      if (targetComp && labProv.shouldRecordEvidence) {
        const testScore = Math.round(
          (input.executionResult.passedTests /
            input.executionResult.totalTests) *
            100
        );

        let resultingStatus = targetComp.status;
        let decisionReason =
          'Custom/uncurated lab smoke run recorded as self_check only; no mastery promotion.';

        if (labProv.allowLegacyCompetencyPromotion) {
          const decision = evaluateCompetencyTransition(targetComp, {
            sourceType: 'practical_lab',
            score: testScore,
            assisted: labProv.assisted,
            passed: input.executionResult.passed,
            evidenceScope: labProv.evidenceScope,
            dimensions: {
              practical_implementation: testScore,
              independent_problem_solving: testScore,
            },
          });

          targetComp.status = decision.newStatus;
          targetComp.confidenceScore = decision.confidenceScore;
          targetComp.dimensionScores = decision.dimensionScores;
          targetComp.independentDemonstrationsCount =
            decision.independentDemonstrationsCount;
          targetComp.retentionFailureStreak = decision.retentionFailureStreak;
          targetComp.lastTransitionReason = decision.decisionReason;
          targetComp.lastEvaluatedAt = now;
          resultingStatus = decision.newStatus;
          decisionReason = decision.decisionReason;
        }

        evidence = {
          id: `ev-lab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          userId: db.user.id,
          competencyId: targetComp.id,
          sourceType: labProv.sourceType,
          sourceId: submission.id,
          verificationType: labProv.verificationType,
          assisted: labProv.assisted,
          summary: `[${targetComp.code}] ${labProv.sourceType === 'practical_lab' ? 'Practical lab' : 'Custom lab self-check'} "${input.exerciseTitle}" (${input.language}${labProv.assisted ? ', assisted' : ''}): ${input.executionResult.passedTests}/${input.executionResult.totalTests} tests passed (${input.executionResult.status}).`,
          score: testScore,
          dimension: labProv.dimension,
          passed: labProv.allowLegacyCompetencyPromotion
            ? input.executionResult.passed
            : false,
          resultingStatus,
          decisionReason,
          evidenceScope: labProv.evidenceScope,
          ...(input.sessionId ? { sessionId: input.sessionId } : {}),
          createdAt: now,
        };
        submission.competencyEvidenceId = evidence.id;
        db.competencyEvidence.unshift(evidence);
        ensureReviewSchedulesInState(db);

        knowledgeNode = recomputeKnowledgeNodeInState(db, targetComp.id, {
          nowIso: now,
        });
        db.teachingInteractions = appendBoundedTeachingInteractionInList(
          db.teachingInteractions!,
          buildBoundedTeachingInteractionLog({
            userId: db.user.id,
            competencyId: targetComp.id,
            learningPathId: targetComp.learningPathId,
            sessionId: input.sessionId,
            eventType: 'evidence_recorded',
            evidenceId: evidence.id,
            reasonSummary: evidence.summary,
            occurredAt: now,
          })
        );
      }

      db.labSubmissions.unshift(submission);
      if (db.labSubmissions.length > 40) {
        db.labSubmissions = db.labSubmissions.slice(0, 40);
      }

      return { submission, evidence, competency: targetComp, knowledgeNode };
    });
  }

  async attachLabAdvisoryReview(
    submissionId: string,
    reviewText: string
  ): Promise<LabSubmission | undefined> {
    return this.mutate((db) => {
      const sub = db.labSubmissions.find((s) => s.id === submissionId);
      if (sub) {
        sub.aiAdvisoryReview = reviewText;
      }
      return sub;
    });
  }

  async upsertReferenceChunks(
    chunks: ReferenceDocumentChunk[]
  ): Promise<ReferenceDocumentChunk[]> {
    return this.mutate((db) => {
      db.referenceChunks ??= [];
      for (const ch of chunks) {
        const idx = db.referenceChunks.findIndex((c) => c.id === ch.id);
        if (idx !== -1) db.referenceChunks[idx] = ch;
        else db.referenceChunks.push(ch);
      }
      return db.referenceChunks;
    });
  }

  async searchReferenceChunks(params: {
    technology?: string;
    subject?: string;
    query: string;
    queryEmbedding?: number[];
    allowKeywordFallback?: boolean;
    limit?: number;
  }): Promise<ReferenceDocumentChunk[]> {
    const db = this.ensureFile();
    const terms = params.query
      .toLowerCase()
      .split(/\W+/)
      .filter((t) => t.length >= 3);

    return (db.referenceChunks ?? [])
      .filter(
        (c) =>
          (!params.technology ||
            c.technology.toLowerCase().includes(params.technology.toLowerCase())) &&
          (!params.subject ||
            (c.subject ?? `${c.technology} ${c.title}`)
              .toLowerCase()
              .includes(params.subject.toLowerCase()))
      )
      .map((chunk) => {
        const hay = `${chunk.title} ${chunk.section} ${chunk.content}`.toLowerCase();
        const hits = terms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0);
        return { chunk, hits };
      })
      .sort((a, b) => b.hits - a.hits)
      .slice(0, params.limit ?? 5)
      .map((x) => x.chunk);
  }

  async getKnowledgeNode(
    competencyId: string
  ): Promise<PersistedKnowledgeNode | null> {
    const db = this.ensureFile();
    return (
      (db.knowledgeNodes ?? []).find((n) => n.competencyId === competencyId) ??
      null
    );
  }

  async listKnowledgeNodes(filter?: {
    learningPathId?: string;
    subject?: string;
  }): Promise<PersistedKnowledgeNode[]> {
    const db = this.ensureFile();
    return (db.knowledgeNodes ?? []).filter(
      (n) =>
        (!filter?.learningPathId || n.learningPathId === filter.learningPathId) &&
        (!filter?.subject || n.subject === filter.subject)
    );
  }

  async saveKnowledgeNode(
    node: PersistedKnowledgeNode,
    options?: { expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      return upsertPersistedKnowledgeNodeInList(
        db.knowledgeNodes!,
        { ...node, userId: db.user.id },
        options
      );
    });
  }

  async recomputeKnowledgeNode(
    competencyId: string,
    options?: { nowIso?: string; expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode> {
    return this.mutate((db) =>
      recomputeKnowledgeNodeInState(db, competencyId, options)
    );
  }

  async getMisconception(
    misconceptionId: string
  ): Promise<PersistedMisconceptionRecord | null> {
    const db = this.ensureFile();
    return (
      (db.misconceptions ?? []).find((m) => m.id === misconceptionId) ?? null
    );
  }

  async listMisconceptions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    includeResolved?: boolean;
  }): Promise<PersistedMisconceptionRecord[]> {
    const db = this.ensureFile();
    const includeResolved = filter?.includeResolved ?? true;
    return (db.misconceptions ?? []).filter(
      (m) =>
        (!filter?.competencyId || m.competencyId === filter.competencyId) &&
        (!filter?.learningPathId || m.learningPathId === filter.learningPathId) &&
        (includeResolved || m.status !== 'resolved')
    );
  }

  async saveMisconception(
    input: Omit<PersistedMisconceptionRecord, 'userId' | 'lifecycleStage'> & {
      userId?: string;
      lifecycleStage?: MisconceptionLifecycleStage;
      recomputeNode?: boolean;
    }
  ): Promise<PersistedMisconceptionRecord> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const record = normalizePersistedMisconceptionRecord({
        ...input,
        userId: db.user.id,
      });
      const idx = db.misconceptions!.findIndex((m) => m.id === record.id);
      if (idx >= 0) {
        db.misconceptions![idx] = record;
      } else {
        db.misconceptions!.unshift(record);
      }

      if (input.recomputeNode !== false) {
        if (db.competencies.some((c) => c.id === record.competencyId)) {
          recomputeKnowledgeNodeInState(db, record.competencyId, {
            nowIso: record.lastUpdatedAt,
          });
        }
      }
      return record;
    });
  }

  async transitionMisconception(
    misconceptionId: string,
    action:
      | 'start_remediation'
      | 'submit_remediation'
      | 'verify_resolved'
      | 'fail_verification'
      | 're_detect',
    timestamp?: string
  ): Promise<PersistedMisconceptionRecord> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.misconceptions!.findIndex((m) => m.id === misconceptionId);
      if (idx === -1) {
        throw new Error(`Misconception ${misconceptionId} not found`);
      }
      const existing = db.misconceptions![idx];
      const now = timestamp || new Date().toISOString();
      const transitioned = transitionMisconceptionRecord(existing, action, now);
      const updated = normalizePersistedMisconceptionRecord({
        ...existing,
        ...transitioned,
        userId: db.user.id,
      });
      db.misconceptions![idx] = updated;

      if (db.competencies.some((c) => c.id === updated.competencyId)) {
        recomputeKnowledgeNodeInState(db, updated.competencyId, { nowIso: now });
      }
      db.teachingInteractions = appendBoundedTeachingInteractionInList(
        db.teachingInteractions!,
        buildBoundedTeachingInteractionLog({
          userId: db.user.id,
          competencyId: updated.competencyId,
          learningPathId: updated.learningPathId,
          eventType: 'misconception_transition',
          misconceptionId: updated.id,
          reasonSummary: `Misconception "${updated.label}" transitioned via ${action} to ${updated.status} (${updated.lifecycleStage}).`,
          occurredAt: now,
        })
      );

      return updated;
    });
  }

  async saveTeachingInteraction(
    entry: Omit<TeachingInteractionLog, 'id' | 'userId' | 'occurredAt'> & {
      id?: string;
      userId?: string;
      occurredAt?: string;
    }
  ): Promise<TeachingInteractionLog> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const log = buildBoundedTeachingInteractionLog({
        ...entry,
        userId: db.user.id,
      });
      db.teachingInteractions = appendBoundedTeachingInteractionInList(
        db.teachingInteractions!,
        log
      );
      return log;
    });
  }

  async listTeachingInteractions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    limit?: number;
  }): Promise<TeachingInteractionLog[]> {
    const db = this.ensureFile();
    const filtered = (db.teachingInteractions ?? []).filter(
      (t) =>
        (!filter?.competencyId || t.competencyId === filter.competencyId) &&
        (!filter?.learningPathId || t.learningPathId === filter.learningPathId)
    );
    return typeof filter?.limit === 'number'
      ? filtered.slice(0, Math.max(0, filter.limit))
      : filtered;
  }

  async recordCompetencyEvidence(input: {
    id?: string;
    competencyId?: string;
    objectiveId?: string;
    objectiveToCompetencyId?: ReadonlyMap<string, string>;
    sourceType: CompetencyEvidence['sourceType'];
    sourceId: string;
    verificationType: CompetencyEvidence['verificationType'];
    assisted: boolean;
    evidenceScope?: EvidenceScopeHint;
    dimension?: EvidenceDimension;
    score: number;
    passed?: boolean;
    summary: string;
    sessionId?: string;
    createdAt?: string;
  }): Promise<{
    evidence: CompetencyEvidence;
    competency: Competency;
    knowledgeNode: PersistedKnowledgeNode;
  }> {
    return this.mutate((db) => {
      const { evidence, competency, knowledgeNode } =
        recordCompetencyEvidenceInState(db, input);
      return { evidence, competency, knowledgeNode };
    });
  }

  async getTutoringSession(sessionId: string): Promise<TutoringSession | null> {
    const db = this.ensureFile();
    return (
      (db.tutoringSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === db.user.id
      ) ?? null
    );
  }

  async listTutoringSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: TutoringSessionStatus;
    limit?: number;
  }): Promise<TutoringSession[]> {
    const db = this.ensureFile();
    const filtered = (db.tutoringSessions ?? [])
      .filter(
        (s) =>
          s.userId === db.user.id &&
          (!filter?.learningPathId || s.learningPathId === filter.learningPathId) &&
          (!filter?.moduleId || s.moduleId === filter.moduleId) &&
          (!filter?.lessonId || s.lessonId === filter.lessonId) &&
          (!filter?.competencyId || s.competencyId === filter.competencyId) &&
          (!filter?.status || s.status === filter.status)
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return typeof filter?.limit === 'number'
      ? filtered.slice(0, Math.max(0, filter.limit))
      : filtered;
  }

  async createTutoringSession(session: TutoringSession): Promise<TutoringSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      if (!db.learningPaths.some((p) => p.id === session.learningPathId)) {
        throw new Error(`Learning path ${session.learningPathId} not found`);
      }
      if (!db.competencies.some((c) => c.id === session.competencyId)) {
        throw new Error(`Competency ${session.competencyId} not found`);
      }
      if (db.tutoringSessions!.some((s) => s.id === session.id)) {
        throw new ConcurrentSessionUpdateError(
          `Tutoring session ${session.id} already exists.`
        );
      }
      const normalized = normalizeBoundedTutoringSession(
        { ...session, version: 1 },
        db.user.id
      );
      db.tutoringSessions = [normalized, ...db.tutoringSessions!].slice(
        0,
        MAX_TUTORING_SESSIONS_IN_STATE
      );
      return normalized;
    });
  }

  async updateTutoringSession(
    session: TutoringSession,
    options?: { expectedVersion?: number }
  ): Promise<TutoringSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.tutoringSessions!.findIndex(
        (s) => s.id === session.id && s.userId === db.user.id
      );
      if (idx === -1) {
        throw new Error(`Tutoring session ${session.id} not found`);
      }
      const existing = db.tutoringSessions![idx];
      const expected = options?.expectedVersion ?? existing.version;
      if (existing.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Tutoring session ${session.id} version mismatch: expected ${expected}, found ${existing.version}.`
        );
      }
      const saved = normalizeBoundedTutoringSession(
        {
          ...session,
          version: existing.version + 1,
        },
        db.user.id
      );
      db.tutoringSessions![idx] = saved;
      db.tutoringSessions = [...db.tutoringSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_TUTORING_SESSIONS_IN_STATE);
      return saved;
    });
  }

  async getPracticeSession(sessionId: string): Promise<PracticeSession | null> {
    const db = this.ensureFile();
    return (
      (db.practiceSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === db.user.id
      ) ?? null
    );
  }

  async listPracticeSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: PracticeSessionStatus;
    limit?: number;
  }): Promise<PracticeSession[]> {
    const db = this.ensureFile();
    const filtered = (db.practiceSessions ?? [])
      .filter(
        (s) =>
          s.userId === db.user.id &&
          (!filter?.learningPathId || s.learningPathId === filter.learningPathId) &&
          (!filter?.moduleId || s.moduleId === filter.moduleId) &&
          (!filter?.lessonId || s.lessonId === filter.lessonId) &&
          (!filter?.competencyId || s.competencyId === filter.competencyId) &&
          (!filter?.status || s.status === filter.status)
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return typeof filter?.limit === 'number'
      ? filtered.slice(0, Math.max(0, filter.limit))
      : filtered;
  }

  async createPracticeSession(
    session: PracticeSession
  ): Promise<PracticeSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      if (!db.learningPaths.some((p) => p.id === session.learningPathId)) {
        throw new Error(`Learning path ${session.learningPathId} not found`);
      }
      if (!db.competencies.some((c) => c.id === session.competencyId)) {
        throw new Error(`Competency ${session.competencyId} not found`);
      }
      if (db.practiceSessions!.some((s) => s.id === session.id)) {
        throw new ConcurrentSessionUpdateError(
          `Practice session ${session.id} already exists.`
        );
      }
      const normalized = normalizeBoundedPracticeSession(
        { ...session, version: 1 },
        db.user.id
      );
      db.practiceSessions = [normalized, ...db.practiceSessions!].slice(
        0,
        MAX_PRACTICE_SESSIONS_IN_STATE
      );
      return normalized;
    });
  }

  async updatePracticeSession(
    session: PracticeSession,
    options?: { expectedVersion?: number }
  ): Promise<PracticeSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.practiceSessions!.findIndex(
        (s) => s.id === session.id && s.userId === db.user.id
      );
      if (idx === -1) {
        throw new Error(`Practice session ${session.id} not found`);
      }
      const existing = db.practiceSessions![idx];
      const expected = options?.expectedVersion ?? existing.version;
      if (existing.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Practice session ${session.id} version mismatch: expected ${expected}, found ${existing.version}.`
        );
      }
      const saved = normalizeBoundedPracticeSession(
        {
          ...session,
          version: existing.version + 1,
        },
        db.user.id
      );
      db.practiceSessions![idx] = saved;
      db.practiceSessions = [...db.practiceSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_PRACTICE_SESSIONS_IN_STATE);
      return saved;
    });
  }

  async createAssessmentBlueprint(
    blueprint: AssessmentBlueprint
  ): Promise<AssessmentBlueprint> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      if (!db.learningPaths.some((p) => p.id === blueprint.learningPathId)) {
        throw new Error(`Learning path ${blueprint.learningPathId} not found`);
      }
      const normalized = normalizeBoundedAssessmentBlueprint(blueprint, db.user.id);
      const existingIdx = db.assessmentBlueprints!.findIndex(
        (b) => b.id === normalized.id
      );
      if (existingIdx >= 0) {
        db.assessmentBlueprints![existingIdx] = normalized;
      } else {
        db.assessmentBlueprints = [normalized, ...db.assessmentBlueprints!].slice(
          0,
          MAX_ASSESSMENT_BLUEPRINTS_IN_STATE
        );
      }
      return normalized;
    });
  }

  async getAssessmentBlueprint(
    blueprintId: string
  ): Promise<AssessmentBlueprint | null> {
    const db = this.ensureFile();
    return (
      (db.assessmentBlueprints ?? []).find(
        (b) => b.id === blueprintId && b.userId === db.user.id
      ) ?? null
    );
  }

  async listAssessmentBlueprints(filter?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<AssessmentBlueprint[]> {
    const db = this.ensureFile();
    const filtered = (db.assessmentBlueprints ?? [])
      .filter(
        (b) =>
          b.userId === db.user.id &&
          (!filter?.learningPathId || b.learningPathId === filter.learningPathId) &&
          (!filter?.moduleId || b.moduleId === filter.moduleId) &&
          (!filter?.competencyId ||
            b.competencyId === filter.competencyId ||
            b.competencies.some((c) => c.competencyId === filter.competencyId)) &&
          (!filter?.assessmentType || b.assessmentType === filter.assessmentType)
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return typeof filter?.limit === 'number'
      ? filtered.slice(0, Math.max(0, filter.limit))
      : filtered;
  }

  async createAdaptiveAssessmentSession(
    session: AdaptiveAssessmentSession
  ): Promise<AdaptiveAssessmentSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      if (!db.learningPaths.some((p) => p.id === session.learningPathId)) {
        throw new Error(`Learning path ${session.learningPathId} not found`);
      }
      if (db.adaptiveAssessmentSessions!.some((s) => s.id === session.id)) {
        throw new ConcurrentSessionUpdateError(
          `Adaptive assessment session ${session.id} already exists.`
        );
      }
      const normalized = normalizeBoundedAdaptiveAssessmentSession(
        { ...session, version: 1 },
        db.user.id
      );
      db.adaptiveAssessmentSessions = [
        normalized,
        ...db.adaptiveAssessmentSessions!,
      ].slice(0, MAX_ADAPTIVE_ASSESSMENT_SESSIONS_IN_STATE);
      return normalized;
    });
  }

  async getAdaptiveAssessmentSession(
    sessionId: string
  ): Promise<AdaptiveAssessmentSession | null> {
    const db = this.ensureFile();
    return (
      (db.adaptiveAssessmentSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === db.user.id
      ) ?? null
    );
  }

  async listAdaptiveAssessmentSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    status?: AdaptiveAssessmentStatus;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<AdaptiveAssessmentSession[]> {
    const db = this.ensureFile();
    const filtered = (db.adaptiveAssessmentSessions ?? [])
      .filter(
        (s) =>
          s.userId === db.user.id &&
          (!filter?.learningPathId || s.learningPathId === filter.learningPathId) &&
          (!filter?.moduleId || s.moduleId === filter.moduleId) &&
          (!filter?.competencyId ||
            s.competencyId === filter.competencyId ||
            s.blueprint.competencies.some(
              (c) => c.competencyId === filter.competencyId
            )) &&
          (!filter?.status || s.status === filter.status) &&
          (!filter?.assessmentType || s.assessmentType === filter.assessmentType)
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return typeof filter?.limit === 'number'
      ? filtered.slice(0, Math.max(0, filter.limit))
      : filtered;
  }

  async updateAdaptiveAssessmentSession(
    session: AdaptiveAssessmentSession,
    options?: { expectedVersion?: number }
  ): Promise<AdaptiveAssessmentSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.adaptiveAssessmentSessions!.findIndex(
        (s) => s.id === session.id && s.userId === db.user.id
      );
      if (idx === -1) {
        throw new Error(`Adaptive assessment session ${session.id} not found`);
      }
      const existing = db.adaptiveAssessmentSessions![idx];
      const expected = options?.expectedVersion ?? existing.version;
      if (existing.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Adaptive assessment session ${session.id} version mismatch: expected ${expected}, found ${existing.version}.`
        );
      }
      const saved = normalizeBoundedAdaptiveAssessmentSession(
        {
          ...session,
          version: existing.version + 1,
        },
        db.user.id
      );
      db.adaptiveAssessmentSessions![idx] = saved;
      db.adaptiveAssessmentSessions = [...db.adaptiveAssessmentSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_ADAPTIVE_ASSESSMENT_SESSIONS_IN_STATE);
      return saved;
    });
  }

  async ensureReviewForAssessmentSession(input: {
    session: AdaptiveAssessmentSession;
    reviewReason?: string;
    learnerEmail?: string;
    learnerDisplayName?: string;
    nowIso?: string;
  }): Promise<{ review: HumanReviewRecord; created: boolean }> {
    const applyCreate = async (
      reviews: HumanReviewRecord[],
      events: HumanReviewAuditEvent[],
      learnerDb: DatabaseState
    ): Promise<{ review: HumanReviewRecord; created: boolean }> => {
      ensureAdaptiveStateCollections(learnerDb);
      const existing = reviews.find(
        (r) => r.assessmentSessionId === input.session.id
      );
      if (existing) {
        return { review: normalizeHumanReviewRecord(existing), created: false };
      }
      const { review, createdEvent } = buildHumanReviewFromAssessmentSession({
        session: input.session,
        learnerEmail: input.learnerEmail ?? learnerDb.user.email,
        learnerDisplayName:
          input.learnerDisplayName ?? learnerDb.user.displayName,
        reviewReason: input.reviewReason,
        nowIso: input.nowIso,
      });
      reviews.unshift(review);
      events.push(createdEvent);

      const sessIdx = (learnerDb.adaptiveAssessmentSessions ?? []).findIndex(
        (s) => s.id === input.session.id
      );
      if (sessIdx >= 0) {
        const cur = learnerDb.adaptiveAssessmentSessions![sessIdx];
        learnerDb.adaptiveAssessmentSessions![sessIdx] =
          normalizeBoundedAdaptiveAssessmentSession({
            ...cur,
            humanReviewId: review.id,
            humanReviewStatus: review.status,
          });
      }
      return { review, created: true };
    };

    if (!this.isMultiUserFileMode()) {
      return this.mutate((db) => {
        ensureAdaptiveStateCollections(db);
        return applyCreate(db.humanReviews!, db.humanReviewAuditEvents!, db);
      });
    }

    return enqueueFileMutation(this.sharedReviewStorePath(), async () => {
      const store = this.readSharedReviewStore();
      const learnerFile = this.learnerDbFilePath(input.session.userId);
      const result = await this.mutateSpecificFile(learnerFile, (learnerDb) =>
        applyCreate(store.humanReviews, store.humanReviewAuditEvents, learnerDb)
      );
      if (result.created) {
        this.writeSharedReviewStore(store);
      }
      return result;
    });
  }

  async getHumanReview(reviewId: string): Promise<HumanReviewRecord | null> {
    if (this.isMultiUserFileMode()) {
      const store = this.readSharedReviewStore();
      const match = store.humanReviews.find((r) => r.id === reviewId);
      return match ? normalizeHumanReviewRecord(match) : null;
    }
    const db = this.ensureFile();
    const match = (db.humanReviews ?? []).find((r) => r.id === reviewId);
    return match ? normalizeHumanReviewRecord(match) : null;
  }

  async getHumanReviewBySessionId(
    sessionId: string
  ): Promise<HumanReviewRecord | null> {
    if (this.isMultiUserFileMode()) {
      const store = this.readSharedReviewStore();
      const match = store.humanReviews.find(
        (r) => r.assessmentSessionId === sessionId
      );
      return match ? normalizeHumanReviewRecord(match) : null;
    }
    const db = this.ensureFile();
    const match = (db.humanReviews ?? []).find(
      (r) => r.assessmentSessionId === sessionId
    );
    return match ? normalizeHumanReviewRecord(match) : null;
  }

  async listHumanReviews(
    filter?: HumanReviewFilter
  ): Promise<HumanReviewRecord[]> {
    if (this.isMultiUserFileMode()) {
      const store = this.readSharedReviewStore();
      return filterAndSortHumanReviews(store.humanReviews, filter);
    }
    const db = this.ensureFile();
    return filterAndSortHumanReviews(db.humanReviews ?? [], filter);
  }

  async listHumanReviewAuditEvents(
    reviewId: string
  ): Promise<HumanReviewAuditEvent[]> {
    const events = this.isMultiUserFileMode()
      ? this.readSharedReviewStore().humanReviewAuditEvents
      : this.ensureFile().humanReviewAuditEvents ?? [];
    return events
      .filter((e) => e.reviewId === reviewId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getAdaptiveAssessmentSessionForReview(reviewId: string): Promise<{
    review: HumanReviewRecord;
    session: AdaptiveAssessmentSession;
  } | null> {
    const review = await this.getHumanReview(reviewId);
    if (!review) return null;
    const learnerFile = this.learnerDbFilePath(review.learnerUserId);
    const learnerDb = this.readStateFromFile(learnerFile);
    const session = (learnerDb.adaptiveAssessmentSessions ?? []).find(
      (s) =>
        s.id === review.assessmentSessionId &&
        s.userId === review.learnerUserId
    );
    if (!session) return null;
    return { review, session };
  }

  async applyHumanReviewTransition(input: {
    reviewId: string;
    actor: HumanReviewActor;
    action: HumanReviewTransitionAction;
    decision?: HumanReviewDecision;
    rationale?: string;
    itemAdjustments?: HumanReviewItemAdjustment[];
    resubmissionInstructions?: string;
    expectedVersion?: number;
    clientRequestId?: string;
    nowIso?: string;
  }): Promise<HumanReviewActionResult> {
    const applyOnStates = (
      reviews: HumanReviewRecord[],
      events: HumanReviewAuditEvent[],
      learnerDb: DatabaseState
    ): HumanReviewActionResult => {
      ensureAdaptiveStateCollections(learnerDb);
      const revIdx = reviews.findIndex((r) => r.id === input.reviewId);
      if (revIdx === -1) {
        throw new HumanReviewError(
          `Human review ${input.reviewId} not found.`,
          404,
          'REVIEW_NOT_FOUND'
        );
      }
      const review = normalizeHumanReviewRecord(reviews[revIdx]);
      const sessIdx = learnerDb.adaptiveAssessmentSessions!.findIndex(
        (s) =>
          s.id === review.assessmentSessionId &&
          s.userId === review.learnerUserId
      );
      if (sessIdx === -1) {
        throw new HumanReviewError(
          `Assessment session ${review.assessmentSessionId} not found for review ${review.id}.`,
          404,
          'ASSESSMENT_SESSION_NOT_FOUND'
        );
      }
      const session = learnerDb.adaptiveAssessmentSessions![sessIdx];
      const existingEvidenceForSession = learnerDb.competencyEvidence.filter(
        (ev) => ev.sourceId === session.id || ev.sessionId === session.id
      );

      const prepared = prepareHumanReviewTransition({
        review,
        session,
        existingEvidenceForSession,
        actor: input.actor,
        action: input.action,
        decision: input.decision,
        rationale: input.rationale,
        itemAdjustments: input.itemAdjustments,
        resubmissionInstructions: input.resubmissionInstructions,
        expectedVersion: input.expectedVersion,
        clientRequestId: input.clientRequestId,
        nowIso: input.nowIso,
      });

      if (prepared.idempotentReplay) {
        const auditEvents = events
          .filter((e) => e.reviewId === review.id)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return {
          review,
          auditEvents,
          session,
          evidenceRecorded: [],
          updatedKnowledgeNodes: [],
          idempotentReplay: true,
        };
      }

      const evidenceRecorded: CompetencyEvidence[] = [];
      const updatedKnowledgeNodes: PersistedKnowledgeNode[] = [];
      const evidenceIdsApplied: string[] = [];
      const nowIso = prepared.nextReview.updatedAt;

      for (const spec of prepared.evidenceSpecsToRecord) {
        if (!spec.shouldRecord) continue;
        const recorded = recordCompetencyEvidenceInState(learnerDb, {
          competencyId: spec.competencyId,
          sourceType: spec.sourceType,
          sourceId: session.id,
          verificationType: spec.verificationType,
          assisted: spec.assisted,
          evidenceScope: spec.evidenceScope,
          dimension: spec.dimension,
          score: spec.score,
          passed: spec.passed,
          summary: `${spec.summary} [Human reviewed: ${prepared.nextReview.decision}]`,
          sessionId: session.id,
          createdAt: nowIso,
        });
        evidenceRecorded.push(recorded.evidence);
        updatedKnowledgeNodes.push(recorded.knowledgeNode);
        evidenceIdsApplied.push(recorded.evidence.id);
      }

      const finalReview = normalizeHumanReviewRecord({
        ...prepared.nextReview,
        evidenceIdsApplied: Array.from(
          new Set([
            ...prepared.nextReview.evidenceIdsApplied,
            ...evidenceIdsApplied,
          ])
        ),
      });

      const finalSession = normalizeBoundedAdaptiveAssessmentSession(
        {
          ...prepared.nextSession,
          evidenceIdsRecorded: Array.from(
            new Set([
              ...prepared.nextSession.evidenceIdsRecorded,
              ...evidenceIdsApplied,
            ])
          ),
          version: session.version + 1,
        },
        learnerDb.user.id
      );

      reviews[revIdx] = finalReview;
      learnerDb.adaptiveAssessmentSessions![sessIdx] = finalSession;

      const auditEvent: HumanReviewAuditEvent = {
        ...prepared.auditEvent!,
        evidenceIdsApplied,
      };
      events.push(auditEvent);

      if (prepared.teachingInteractionSummary) {
        const primaryCompId =
          finalSession.competencyId ??
          finalSession.blueprint.competencies[0]?.competencyId ??
          '';
        if (primaryCompId) {
          learnerDb.teachingInteractions =
            appendBoundedTeachingInteractionInList(
              learnerDb.teachingInteractions!,
              buildBoundedTeachingInteractionLog({
                userId: learnerDb.user.id,
                competencyId: primaryCompId,
                learningPathId: finalSession.learningPathId,
                sessionId: finalSession.id,
                eventType: 'human_review',
                evidenceId: evidenceIdsApplied[0],
                reasonSummary: prepared.teachingInteractionSummary,
                occurredAt: nowIso,
              })
            );
        }
      }

      const auditEvents = events
        .filter((e) => e.reviewId === finalReview.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      return {
        review: finalReview,
        auditEvents,
        session: finalSession,
        evidenceRecorded,
        updatedKnowledgeNodes,
        idempotentReplay: false,
      };
    };

    if (!this.isMultiUserFileMode()) {
      return this.mutate((db) => {
        ensureAdaptiveStateCollections(db);
        return applyOnStates(db.humanReviews!, db.humanReviewAuditEvents!, db);
      });
    }

    return enqueueFileMutation(this.sharedReviewStorePath(), async () => {
      const store = this.readSharedReviewStore();
      const targetRev = store.humanReviews.find((r) => r.id === input.reviewId);
      if (!targetRev) {
        throw new HumanReviewError(
          `Human review ${input.reviewId} not found.`,
          404,
          'REVIEW_NOT_FOUND'
        );
      }
      const learnerFile = this.learnerDbFilePath(targetRev.learnerUserId);
      const outcome = await this.mutateSpecificFile(learnerFile, (learnerDb) =>
        applyOnStates(store.humanReviews, store.humanReviewAuditEvents, learnerDb)
      );
      if (!outcome.idempotentReplay) {
        this.writeSharedReviewStore(store);
      }
      return outcome;
    });
  }

  async createRetentionRevisionSession(
    session: RetentionRevisionSession
  ): Promise<RetentionRevisionSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      if (!db.learningPaths.some((p) => p.id === session.learningPathId)) {
        throw new RetentionEngineError(
          `Learning path ${session.learningPathId} not found`,
          404,
          'LEARNING_PATH_NOT_FOUND'
        );
      }
      if (db.retentionRevisionSessions!.some((s) => s.id === session.id)) {
        throw new ConcurrentSessionUpdateError(
          `Retention revision session ${session.id} already exists.`
        );
      }
      const normalized = normalizeBoundedRetentionRevisionSession(
        { ...session, version: 1 },
        db.user.id
      );
      db.retentionRevisionSessions = [
        normalized,
        ...db.retentionRevisionSessions!,
      ].slice(0, MAX_RETENTION_SESSIONS_IN_STATE);
      return normalized;
    });
  }

  async getRetentionRevisionSession(
    sessionId: string
  ): Promise<RetentionRevisionSession | null> {
    const db = this.ensureFile();
    return (
      (db.retentionRevisionSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === db.user.id
      ) ?? null
    );
  }

  async listRetentionRevisionSessions(filter?: {
    learningPathId?: string;
    workflowMode?: RetentionRevisionSessionMode;
    status?: RetentionRevisionSessionStatus;
    limit?: number;
  }): Promise<RetentionRevisionSession[]> {
    const db = this.ensureFile();
    const filtered = (db.retentionRevisionSessions ?? [])
      .filter(
        (s) =>
          s.userId === db.user.id &&
          (!filter?.learningPathId || s.learningPathId === filter.learningPathId) &&
          (!filter?.workflowMode || s.workflowMode === filter.workflowMode) &&
          (!filter?.status || s.status === filter.status)
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return typeof filter?.limit === 'number'
      ? filtered.slice(0, Math.max(0, filter.limit))
      : filtered;
  }

  async updateRetentionRevisionSession(
    session: RetentionRevisionSession,
    options?: { expectedVersion?: number }
  ): Promise<RetentionRevisionSession> {
    return this.mutate((db) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.retentionRevisionSessions!.findIndex(
        (s) => s.id === session.id && s.userId === db.user.id
      );
      if (idx === -1) {
        throw new RetentionEngineError(
          `Retention revision session ${session.id} not found.`,
          404,
          'RETENTION_SESSION_NOT_FOUND'
        );
      }
      const existing = db.retentionRevisionSessions![idx];
      const expected = options?.expectedVersion ?? existing.version;
      if (existing.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Retention revision session ${session.id} version mismatch: expected ${expected}, found ${existing.version}.`
        );
      }
      const saved = normalizeBoundedRetentionRevisionSession(
        {
          ...session,
          version: existing.version + 1,
        },
        db.user.id
      );
      db.retentionRevisionSessions![idx] = saved;
      db.retentionRevisionSessions = [...db.retentionRevisionSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_RETENTION_SESSIONS_IN_STATE);
      return saved;
    });
  }

  async recordRevisionItemAttempt(input: {
    sessionId: string;
    slotIndex: number;
    submission: RetentionRevisionAttemptRecord['submission'];
    evaluation: RetentionRevisionAttemptRecord['evaluation'];
    assistanceLevel:
      | 'independent'
      | 'small_hint'
      | 'substantial_assistance'
      | 'worked_solution';
    expectedVersion?: number;
    clientRequestId?: string;
    nowIso?: string;
  }): Promise<{
    session: RetentionRevisionSession;
    attempt?: RetentionRevisionAttemptRecord;
    schedule?: ReviewSchedule;
    competency?: Competency;
    evidence?: CompetencyEvidence;
    knowledgeNode?: PersistedKnowledgeNode;
    gapCreated?: KnowledgeGap;
    idempotentReplay: boolean;
  }> {
    return this.mutate((db) =>
      applyRevisionItemAttemptInState(db, input)
    );
  }

  async recordAIUsage(
    record: Omit<AIUsageRecord, 'id' | 'userId' | 'createdAt'> & {
      id?: string;
      createdAt?: string;
    }
  ): Promise<AIUsageRecord> {
    return this.mutate((db) => {
      db.aiUsageRecords ??= [];
      const saved: AIUsageRecord = {
        ...record,
        fundingSource: normalizeAIUsageFundingSource(record.fundingSource),
        id:
          record.id ||
          `ai-usage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        userId: db.user.id,
        createdAt: normalizeUtcIsoTimestamp(record.createdAt),
      };
      db.aiUsageRecords = [saved, ...db.aiUsageRecords]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_AI_USAGE_RECORDS_IN_STATE);
      return saved;
    });
  }

  async listAIUsageRecords(filter?: {
    sinceIso?: string;
    limit?: number;
  }): Promise<AIUsageRecord[]> {
    const db = this.readStateFromFile(this.dbFile);
    let records = (db.aiUsageRecords ?? []).map((r) => ({
      ...r,
      fundingSource: normalizeAIUsageFundingSource(r.fundingSource),
    }));
    if (filter?.sinceIso) {
      records = records.filter((r) => r.createdAt >= filter.sinceIso!);
    }
    records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (filter?.limit && filter.limit > 0) {
      records = records.slice(0, filter.limit);
    }
    return records;
  }

  async getDailyAIUsageSummary(sinceIso: string): Promise<AIUsageDailySummary> {
    const db = this.readStateFromFile(this.dbFile);
    return summarizeDailyAIUsage(
      db.aiUsageRecords ?? [],
      normalizeUtcIsoTimestamp(sinceIso)
    );
  }

  async getAIUsageQuota(): Promise<AIUsageQuotaConfig> {
    const db = this.readStateFromFile(this.dbFile);
    return normalizeAIUsageQuota(db.aiUsageQuota);
  }

  async updateAIUsageQuota(
    patch: Partial<Omit<AIUsageQuotaConfig, 'updatedAt'>>
  ): Promise<AIUsageQuotaConfig> {
    return this.mutate((db) => {
      const current = normalizeAIUsageQuota(db.aiUsageQuota);
      const next = normalizeAIUsageQuota({
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      });
      db.aiUsageQuota = next;
      db.personalByokLimits = normalizePersonalByokSafetyLimits(
        {
          ...(db.personalByokLimits ?? {}),
          ...patch,
          updatedAt: next.updatedAt,
        },
        next.updatedAt
      );
      return next;
    });
  }

  async getPersonalByokSafetyLimits(): Promise<PersonalByokSafetyLimits> {
    const db = this.readStateFromFile(this.dbFile);
    if (db.personalByokLimits) {
      return normalizePersonalByokSafetyLimits(db.personalByokLimits);
    }
    if (db.aiUsageQuota) {
      return normalizePersonalByokSafetyLimits(db.aiUsageQuota);
    }
    return normalizePersonalByokSafetyLimits(undefined);
  }

  async updatePersonalByokSafetyLimits(
    patch: Partial<Omit<PersonalByokSafetyLimits, 'updatedAt'>>
  ): Promise<PersonalByokSafetyLimits> {
    return this.mutate((db) => {
      const nowIso = new Date().toISOString();
      const current = db.personalByokLimits
        ? normalizePersonalByokSafetyLimits(db.personalByokLimits, nowIso)
        : db.aiUsageQuota
          ? normalizePersonalByokSafetyLimits(db.aiUsageQuota, nowIso)
          : normalizePersonalByokSafetyLimits(undefined, nowIso);
      const next = normalizePersonalByokSafetyLimits(
        {
          ...current,
          ...patch,
          updatedAt: nowIso,
        },
        nowIso
      );
      db.personalByokLimits = next;
      // Keep legacy aiUsageQuota mirror synchronized only when non-null values exist
      const prevLegacy = normalizeAIUsageQuota(db.aiUsageQuota, nowIso);
      db.aiUsageQuota = normalizeAIUsageQuota(
        {
          dailyRequestLimit:
            next.dailyRequestLimit ?? prevLegacy.dailyRequestLimit,
          dailyTokenLimit: next.dailyTokenLimit,
          dailyEstimatedCostLimitUsd: next.dailyEstimatedCostLimitUsd,
          maxConcurrentRequests:
            next.maxConcurrentRequests ?? prevLegacy.maxConcurrentRequests,
          connectionTestsPerMinute:
            next.connectionTestsPerMinute ??
            prevLegacy.connectionTestsPerMinute,
          updatedAt: nowIso,
        },
        nowIso
      );
      return next;
    });
  }

  async getPlatformAIUsageOverride(): Promise<PlatformAIUsageLimitOverride | null> {
    const db = this.readStateFromFile(this.dbFile);
    return db.platformAIUsageOverride ?? null;
  }

  async updatePlatformAIUsageOverride(
    patch: PlatformAIUsageLimitOverride
  ): Promise<PlatformAIUsageLimitOverride> {
    return this.mutate((db) => {
      const nowIso = new Date().toISOString();
      const next: PlatformAIUsageLimitOverride = {
        ...(db.platformAIUsageOverride ?? {}),
        ...patch,
        updatedAt: nowIso,
      };
      db.platformAIUsageOverride = next;
      return next;
    });
  }

  async listLessonEnrichmentJobs(filter?: {
    learningPathId?: string;
    lessonId?: string;
    statuses?: LessonEnrichmentJobStatus[];
  }): Promise<LessonEnrichmentJob[]> {
    const db = this.readStateFromFile(this.dbFile);
    let jobs = [...(db.lessonEnrichmentJobs ?? [])].filter(
      (j) => j.userId === db.user.id
    );
    if (filter?.learningPathId) {
      jobs = jobs.filter((j) => j.learningPathId === filter.learningPathId);
    }
    if (filter?.lessonId) {
      jobs = jobs.filter((j) => j.lessonId === filter.lessonId);
    }
    if (filter?.statuses && filter.statuses.length > 0) {
      const allowed = new Set(filter.statuses);
      jobs = jobs.filter((j) => allowed.has(j.status));
    }
    return jobs.sort(
      (a, b) =>
        b.priority - a.priority ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id)
    );
  }

  async upsertLessonEnrichmentJob(
    job: LessonEnrichmentJob
  ): Promise<LessonEnrichmentJob> {
    return this.mutate((db) => {
      db.lessonEnrichmentJobs ??= [];
      const idx = db.lessonEnrichmentJobs.findIndex(
        (j) =>
          j.userId === db.user.id &&
          (j.id === job.id ||
            (j.learningPathId === job.learningPathId &&
              j.lessonId === job.lessonId))
      );
      if (idx === -1) {
        const saved: LessonEnrichmentJob = {
          ...job,
          userId: db.user.id,
        };
        db.lessonEnrichmentJobs.push(saved);
        return saved;
      }
      const existing = db.lessonEnrichmentJobs[idx];
      const saved: LessonEnrichmentJob = {
        ...job,
        id: existing.id,
        userId: existing.userId,
        createdAt: existing.createdAt,
      };
      db.lessonEnrichmentJobs[idx] = saved;
      return saved;
    });
  }

  async updateLessonEnrichmentJob(
    jobId: string,
    updater: (existing: LessonEnrichmentJob) => LessonEnrichmentJob
  ): Promise<LessonEnrichmentJob | null> {
    return this.mutate((db) => {
      db.lessonEnrichmentJobs ??= [];
      const idx = db.lessonEnrichmentJobs.findIndex(
        (j) => j.id === jobId && j.userId === db.user.id
      );
      if (idx === -1) return null;
      const next = updater(db.lessonEnrichmentJobs[idx]);
      db.lessonEnrichmentJobs[idx] = next;
      return next;
    });
  }

  async cancelLessonEnrichmentJobsForPath(
    learningPathId: string,
    reason = 'Curriculum changed or removed.'
  ): Promise<number> {
    return this.mutate((db) => {
      db.lessonEnrichmentJobs ??= [];
      const now = new Date().toISOString();
      let count = 0;
      db.lessonEnrichmentJobs = db.lessonEnrichmentJobs.map((job) => {
        if (
          job.learningPathId === learningPathId &&
          (job.status === 'pending' || job.status === 'processing')
        ) {
          count += 1;
          return {
            ...job,
            status: 'cancelled',
            nextRetryAt: null,
            lastError: reason,
            cancelledAt: now,
            updatedAt: now,
          };
        }
        return job;
      });
      return count;
    });
  }

  async resetToSeed(): Promise<WorkspaceSnapshot> {
    let callerUid = 'user-primary';
    await this.mutate((db) => {
      callerUid = db.user.id;
      const seed = createInitialWorkspaceState(this.seedOverrideForFile(this.dbFile));
      Object.assign(db, seed);
      db.knowledgeNodes = [];
      db.misconceptions = [];
      db.teachingInteractions = [];
      db.tutoringSessions = [];
      db.practiceSessions = [];
      db.assessmentBlueprints = [];
      db.adaptiveAssessmentSessions = [];
      db.humanReviews = [];
      db.humanReviewAuditEvents = [];
      db.retentionRevisionSessions = [];
      db.aiUsageRecords = [];
      db.aiUsageQuota = undefined;
      db.personalByokLimits = undefined;
      db.platformAIUsageOverride = undefined;
      db.lessonEnrichmentJobs = [];
    });
    if (this.isMultiUserFileMode()) {
      await enqueueFileMutation(this.sharedReviewStorePath(), async () => {
        const store = this.readSharedReviewStore();
        const nextReviews = store.humanReviews.filter(
          (r) => r.learnerUserId !== callerUid
        );
        const nextEvents = store.humanReviewAuditEvents.filter(
          (e) => e.learnerUserId !== callerUid
        );
        if (
          nextReviews.length !== store.humanReviews.length ||
          nextEvents.length !== store.humanReviewAuditEvents.length
        ) {
          this.writeSharedReviewStore({
            humanReviews: nextReviews,
            humanReviewAuditEvents: nextEvents,
          });
        }
      });
    }
    return this.getSnapshot();
  }
}

export function applyRevisionItemAttemptInState(
  db: DatabaseState,
  input: {
    sessionId: string;
    slotIndex: number;
    submission: RetentionRevisionAttemptRecord['submission'];
    evaluation: RetentionRevisionAttemptRecord['evaluation'];
    assistanceLevel:
      | 'independent'
      | 'small_hint'
      | 'substantial_assistance'
      | 'worked_solution';
    expectedVersion?: number;
    clientRequestId?: string;
    nowIso?: string;
  }
): {
  session: RetentionRevisionSession;
  attempt?: RetentionRevisionAttemptRecord;
  schedule?: ReviewSchedule;
  competency?: Competency;
  evidence?: CompetencyEvidence;
  knowledgeNode?: PersistedKnowledgeNode;
  gapCreated?: KnowledgeGap;
  idempotentReplay: boolean;
} {
  ensureAdaptiveStateCollections(db);
  const idx = db.retentionRevisionSessions!.findIndex(
    (s) => s.id === input.sessionId && s.userId === db.user.id
  );
  if (idx === -1) {
    throw new RetentionEngineError(
      `Retention revision session ${input.sessionId} not found.`,
      404,
      'RETENTION_SESSION_NOT_FOUND'
    );
  }

  const existing = db.retentionRevisionSessions![idx];
  const reqId = input.clientRequestId?.trim();
  if (reqId && existing.processedRequestIds.includes(reqId)) {
    const prevAttempt = [...existing.attempts]
      .reverse()
      .find((a) => a.slotIndex === input.slotIndex);
    const comp = prevAttempt
      ? db.competencies.find((c) => c.id === prevAttempt.competencyId)
      : undefined;
    const sched = prevAttempt?.scheduleId
      ? db.reviewSchedules.find((s) => s.id === prevAttempt.scheduleId)
      : undefined;
    const node = comp
      ? db.knowledgeNodes?.find((n) => n.competencyId === comp.id)
      : undefined;
    return {
      session: existing,
      attempt: prevAttempt,
      schedule: sched,
      competency: comp,
      knowledgeNode: node,
      idempotentReplay: true,
    };
  }

  const expected = input.expectedVersion ?? existing.version;
  if (existing.version !== expected) {
    throw new ConcurrentSessionUpdateError(
      `Retention revision session ${existing.id} version mismatch: expected ${expected}, found ${existing.version}.`
    );
  }

  if (existing.status !== 'active') {
    throw new RetentionEngineError(
      `Cannot submit to revision session in status "${existing.status}".`,
      409,
      'RETENTION_SESSION_NOT_ACTIVE'
    );
  }

  const slot = existing.slots[input.slotIndex];
  if (!slot || !slot.exercise) {
    throw new RetentionEngineError(
      `Revision slot ${input.slotIndex} does not have an active exercise.`,
      400,
      'INVALID_RETENTION_SLOT'
    );
  }
  if (slot.submitted) {
    throw new RetentionEngineError(
      `Revision slot ${input.slotIndex} has already been submitted.`,
      409,
      'RETENTION_SLOT_ALREADY_SUBMITTED'
    );
  }

  const comp = db.competencies.find((c) => c.id === slot.competencyId);
  if (!comp) {
    throw new RetentionEngineError(
      `Competency ${slot.competencyId} not found.`,
      404,
      'COMPETENCY_NOT_FOUND'
    );
  }

  const now = input.nowIso ?? new Date().toISOString();
  const previousStatus = comp.status;
  const attemptId = `retatt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const evidenceSpec = mapRevisionAttemptToEvidenceSpec({
    slot,
    exercise: slot.exercise,
    evaluation: input.evaluation,
    assistanceLevel: input.assistanceLevel,
  });

  let evidence: CompetencyEvidence | undefined;
  let updatedComp = comp;
  let knowledgeNode: PersistedKnowledgeNode | undefined = db.knowledgeNodes?.find(
    (n) => n.competencyId === comp.id
  );

  if (evidenceSpec.shouldRecord) {
    const evOutcome = recordCompetencyEvidenceInState(db, {
      competencyId: slot.competencyId,
      sourceType: 'exercise',
      sourceId: attemptId,
      verificationType: evidenceSpec.verificationType,
      assisted: evidenceSpec.assisted,
      evidenceScope: evidenceSpec.evidenceScope,
      dimension: evidenceSpec.dimension,
      score: evidenceSpec.score,
      passed: evidenceSpec.passed,
      summary: evidenceSpec.summary,
      sessionId: existing.id,
      createdAt: now,
    });
    evidence = evOutcome.evidence;
    updatedComp = evOutcome.competency;
    knowledgeNode = evOutcome.knowledgeNode;
  } else {
    knowledgeNode = recomputeKnowledgeNodeInState(db, comp.id, { nowIso: now });
  }

  let nextSchedule: ReviewSchedule | undefined;
  if (evidenceSpec.shouldRecord) {
    const schedIdx = slot.scheduleId
      ? db.reviewSchedules.findIndex((s) => s.id === slot.scheduleId)
      : db.reviewSchedules.findIndex((s) => s.competencyId === comp.id);
    if (schedIdx >= 0) {
      const { nextSchedule: computed } = computeNextReviewSchedule({
        schedule: db.reviewSchedules[schedIdx],
        competency: updatedComp,
        scorePercent: input.evaluation.scorePercent,
        passed: input.evaluation.passed,
        assisted: evidenceSpec.assisted,
        nowIso: now,
      });
      db.reviewSchedules[schedIdx] = computed;
      nextSchedule = computed;
    }
  }

  let gapCreated: KnowledgeGap | undefined;
  if (evidenceSpec.shouldRecord && !input.evaluation.passed) {
    const hasOpenGap = db.knowledgeGaps.some(
      (g) => !g.resolved && g.competencyId === comp.id
    );
    if (!hasOpenGap) {
      gapCreated = {
        id: `gap-rev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        userId: db.user.id,
        learningPathId: existing.learningPathId,
        competencyId: comp.id,
        topic: `${comp.title} Retrieval Gap`,
        description:
          input.evaluation.reasoningGaps[0] || input.evaluation.feedbackSummary,
        severity:
          (updatedComp.retentionFailureStreak ?? 0) >= 2 ? 'high' : 'medium',
        recommendedAction: `Revisit ${comp.title} and complete a targeted retention reassessment once ready.`,
        resolved: false,
        createdAt: now,
      };
      db.knowledgeGaps.unshift(gapCreated);
    }
  }

  const attemptRecord: RetentionRevisionAttemptRecord = {
    id: attemptId,
    slotIndex: slot.slotIndex,
    competencyId: slot.competencyId,
    competencyCode: slot.competencyCode,
    competencyTitle: slot.competencyTitle,
    ...(nextSchedule?.id ?? slot.scheduleId
      ? { scheduleId: nextSchedule?.id ?? slot.scheduleId }
      : {}),
    format: slot.format,
    difficulty: slot.difficulty,
    retrievalFocus: slot.retrievalFocus,
    title: slot.exercise.title,
    prompt: slot.exercise.prompt,
    assisted: evidenceSpec.assisted,
    submission: input.submission,
    evaluation: input.evaluation,
    ...(evidence ? { evidenceId: evidence.id } : {}),
    evidenceRecorded: Boolean(evidence),
    evidenceNote: evidenceSpec.reason,
    previousStatus,
    newStatus: updatedComp.status,
    scheduleUpdated: Boolean(nextSchedule),
    ...(nextSchedule ? { nextIntervalDays: nextSchedule.intervalDays, nextDueAt: nextSchedule.nextDueAt } : {}),
    ...(gapCreated ? { gapCreatedId: gapCreated.id } : {}),
    submittedAt: now,
  };

  const nextSlots = existing.slots.map((s) =>
    s.slotIndex === slot.slotIndex ? { ...s, submitted: true } : s
  );
  const nextPendingIdx = nextSlots.findIndex((s) => !s.submitted);
  const allSubmitted = nextPendingIdx === -1;

  const savedSession = normalizeBoundedRetentionRevisionSession(
    {
      ...existing,
      status: allSubmitted ? 'completed' : 'active',
      currentSlotIndex: allSubmitted ? slot.slotIndex : nextPendingIdx,
      slots: nextSlots,
      attempts: [...existing.attempts, attemptRecord],
      processedRequestIds: reqId
        ? [...existing.processedRequestIds, reqId]
        : existing.processedRequestIds,
      version: existing.version + 1,
      updatedAt: now,
      ...(allSubmitted ? { completedAt: now } : {}),
    },
    db.user.id
  );

  db.retentionRevisionSessions![idx] = savedSession;
  db.retentionRevisionSessions = [...db.retentionRevisionSessions!]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_RETENTION_SESSIONS_IN_STATE);

  return {
    session: savedSession,
    attempt: attemptRecord,
    schedule: nextSchedule,
    competency: updatedComp,
    evidence,
    knowledgeNode,
    gapCreated,
    idempotentReplay: false,
  };
}

export const repository: LearningRepository = new FileLearningRepository();
