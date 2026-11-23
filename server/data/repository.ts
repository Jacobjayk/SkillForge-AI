import fs from 'fs';
import path from 'path';
import type {
  AdaptiveAssessmentSession,
  AdaptiveAssessmentStatus,
  AdaptiveAssessmentType,
  AIConversation,
  AIConversationMessage,
  Assessment,
  AssessmentBlueprint,
  AssessmentResult,
  Bookmark,
  Competency,
  CompetencyEvidence,
  EvidenceDimension,
  EvidenceScopeHint,
  KnowledgeGap,
  LabExecutionResult,
  LabFile,
  LabLanguage,
  LabSubmission,
  LearnerProfile,
  LearnerProgressRecord,
  LearningGoal,
  LearningPath,
  MisconceptionLifecycleStage,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeSession,
  PracticeSessionStatus,
  ReferenceDocumentChunk,
  ReviewAttempt,
  ReviewFormat,
  ReviewSchedule,
  TeachingInteractionLog,
  TutoringSession,
  TutoringSessionStatus,
  WorkspaceSnapshot,
} from '../../shared/types';
import { sanitizePracticeSessionForClient } from '../adaptive/practiceSelector';
import { sanitizeAssessmentSessionForClient } from '../adaptive/assessmentLifecycle';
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
import { createSeedState, type DatabaseState } from './seedData';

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

const DEFAULT_DATA_DIR = path.resolve(process.cwd(), '.skillforge-data');
const DEFAULT_DB_FILE = path.join(DEFAULT_DATA_DIR, 'db.json');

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

  constructor(dbFilePath = DEFAULT_DB_FILE) {
    this.dbFile = dbFilePath;
    this.dataDir = path.dirname(dbFilePath);
  }

  private ensureFile(): DatabaseState {
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }
    if (!fs.existsSync(this.dbFile)) {
      const seed = createSeedState();
      fs.writeFileSync(this.dbFile, JSON.stringify(seed, null, 2), 'utf-8');
      return seed;
    }
    const raw = fs.readFileSync(this.dbFile, 'utf-8');
    const parsed = JSON.parse(raw) as DatabaseState;
    const seed = createSeedState();

    // Non-destructive schema upgrade for existing local workspaces (preserves historical evidence as-is)
    parsed.reviewSchedules ??= seed.reviewSchedules;
    parsed.reviewAttempts ??= [];
    parsed.labSubmissions ??= [];
    parsed.referenceChunks ??= seed.referenceChunks;
    ensureReviewSchedulesInState(parsed);
    return parsed;
  }

  private async mutate<T>(fn: (db: DatabaseState) => T | Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      const db = this.ensureFile();
      const result = await fn(db);
      const tmp = `${this.dbFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf-8');
      fs.renameSync(tmp, this.dbFile);
      return result;
    };

    const next = this.writeQueue.then(run, run);
    this.writeQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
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

    return {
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
      recommendations,
      authMode: 'local_workspace',
      storageNotice: {
        engine: 'Local Persistent Workspace Repository',
        postgresqlReady: true,
        message:
          'Active local workspace repository. Normalized relational schema, Drizzle ORM, and pgvector migrations are also included; sign in with Google to use isolated cloud persistence.',
      },
    };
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
    });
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

          if (pct >= 80 && result.passed && !result.assisted) {
            verifiedHighCompIds.add(compId);
          }

          const decision = evaluateCompetencyTransition(comp, {
            sourceType: 'assessment',
            score: pct,
            assisted: result.assisted,
            passed: result.passed,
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
            summary: `[${comp.code}] ${comp.title} — Assessment "${assessment.title}" scored ${pct}% (${result.passed ? 'Passed' : 'Needs remediation'}).`,
            score: pct,
            dimension: compProvenance.dimension,
            passed: result.passed,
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
            assisted: false,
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
          assisted: false,
          summary: `[${targetComp.code}] ${labProv.sourceType === 'practical_lab' ? 'Practical lab' : 'Custom lab self-check'} "${input.exerciseTitle}" (${input.language}): ${input.executionResult.passedTests}/${input.executionResult.totalTests} tests passed (${input.executionResult.status}).`,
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
      let decisionReason = 'Self-check formative evidence recorded without status promotion.';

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
        comp.independentDemonstrationsCount =
          decision.independentDemonstrationsCount;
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

      return { evidence, competency: comp, knowledgeNode };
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

  async resetToSeed(): Promise<WorkspaceSnapshot> {
    await this.mutate((db) => {
      const seed = createSeedState();
      Object.assign(db, seed);
      db.knowledgeNodes = [];
      db.misconceptions = [];
      db.teachingInteractions = [];
      db.tutoringSessions = [];
      db.practiceSessions = [];
      db.assessmentBlueprints = [];
      db.adaptiveAssessmentSessions = [];
    });
    return this.getSnapshot();
  }
}

export const repository: LearningRepository = new FileLearningRepository();
