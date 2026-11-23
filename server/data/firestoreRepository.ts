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
  classifyAssessmentCompetencyProvenance,
  classifyLabEvidenceProvenance,
  classifyRetentionReviewProvenance,
  MAX_TEACHING_INTERACTIONS,
  normalizeExplicitEvidenceProvenance,
  normalizePersistedMisconceptionRecord,
  resolveCompetencyForEvidenceTarget,
  upsertPersistedKnowledgeNodeInList,
} from '../adaptive/knowledgeProjectionService';
import { transitionMisconceptionRecord } from '../adaptive/knowledgeModel';
import { findExerciseById } from '../labs/exercises';
import {
  buildRecommendations,
  evaluateCompetencyTransition,
} from '../../src/utils/progression';
import { computeNextReviewSchedule } from '../../src/utils/retention';
import { getAdminFirestore } from '../lib/firebaseAdmin';
import {
  ConcurrentSessionUpdateError,
  ensureAdaptiveStateCollections,
  ensureReviewSchedulesInState,
  MAX_ADAPTIVE_ASSESSMENT_SESSIONS_IN_STATE,
  MAX_ASSESSMENT_BLUEPRINTS_IN_STATE,
  MAX_PRACTICE_SESSIONS_IN_STATE,
  MAX_TUTORING_SESSIONS_IN_STATE,
  normalizeBoundedAdaptiveAssessmentSession,
  normalizeBoundedAssessmentBlueprint,
  normalizeBoundedPracticeSession,
  normalizeBoundedTutoringSession,
  recomputeKnowledgeNodeInState,
  type LearningRepository,
} from './repository';
import { createSeedState, type DatabaseState } from './seedData';

export interface FirestoreDocSnapLike {
  exists: boolean;
  id?: string;
  ref?: FirestoreDocRefLike;
  data(): unknown;
}

export interface FirestoreQuerySnapLike {
  docs: FirestoreDocSnapLike[];
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = stripUndefinedDeep(v);
    }
  }
  return out as T;
}

export interface FirestoreDocRefLike {
  id: string;
  get(): Promise<FirestoreDocSnapLike>;
  set(data: unknown): Promise<unknown>;
  delete?(): Promise<unknown>;
}

export interface FirestoreCollectionRefLike {
  doc(id: string): FirestoreDocRefLike;
  get(): Promise<FirestoreQuerySnapLike>;
}

export interface FirestoreTransactionLike {
  get(ref: FirestoreDocRefLike): Promise<FirestoreDocSnapLike>;
  set(ref: FirestoreDocRefLike, data: unknown): unknown;
  delete?(ref: FirestoreDocRefLike): unknown;
}

export interface FirestoreLike {
  collection(name: string): {
    doc(id: string): {
      collection(sub: string): FirestoreCollectionRefLike;
    };
  };
  runTransaction<T>(fn: (tx: FirestoreTransactionLike) => Promise<T>): Promise<T>;
}

/**
 * Multi-user isolated Firestore repository backed by `users/{uid}/workspace/state`
 * and normalized owner-scoped subcollections for knowledgeNodes, misconceptions,
 * and teachingInteractions. Every operation is strictly scoped by `this.userId`.
 */
export class FirestoreLearningRepository implements LearningRepository {
  constructor(
    private readonly userId: string,
    private readonly email: string,
    private readonly displayName: string,
    private readonly firestoreClient?: FirestoreLike
  ) {}

  private db(): FirestoreLike {
    return (
      this.firestoreClient ??
      (getAdminFirestore() as unknown as FirestoreLike)
    );
  }

  private userDoc() {
    return this.db().collection('users').doc(this.userId);
  }

  private workspaceDocRef(): FirestoreDocRefLike {
    return this.userDoc().collection('workspace').doc('state');
  }

  private knowledgeNodesCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('knowledgeNodes');
  }

  private misconceptionsCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('misconceptions');
  }

  private teachingInteractionsCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('teachingInteractions');
  }

  private tutoringSessionsCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('tutoringSessions');
  }

  private practiceSessionsCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('practiceSessions');
  }

  private assessmentBlueprintsCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('assessmentBlueprints');
  }

  private adaptiveAssessmentSessionsCollection(): FirestoreCollectionRefLike {
    return this.userDoc().collection('adaptiveAssessmentSessions');
  }

  private async ensureState(): Promise<DatabaseState> {
    const ref = this.workspaceDocRef();
    const snap = await ref.get();
    if (!snap.exists) {
      const seed = createSeedState({
        id: this.userId,
        email: this.email,
        displayName: this.displayName,
      });
      ensureAdaptiveStateCollections(seed);
      const cleanSeed = stripUndefinedDeep(seed);
      await ref.set(cleanSeed);
      return cleanSeed;
    }
    const data = snap.data() as DatabaseState;
    ensureReviewSchedulesInState(data);
    return data;
  }

  private async mutate<T>(
    fn: (
      db: DatabaseState,
      tx: FirestoreTransactionLike
    ) => T | Promise<T>
  ): Promise<T> {
    const firestore = this.db();
    const ref = this.workspaceDocRef();

    return firestore.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const db: DatabaseState = snap.exists
        ? (snap.data() as DatabaseState)
        : createSeedState({
            id: this.userId,
            email: this.email,
            displayName: this.displayName,
          });
      ensureReviewSchedulesInState(db);
      const result = await fn(db, tx);
      tx.set(ref, stripUndefinedDeep(db));
      return result;
    });
  }

  private writeKnowledgeNodeInTx(
    tx: FirestoreTransactionLike,
    node: PersistedKnowledgeNode
  ): void {
    tx.set(
      this.knowledgeNodesCollection().doc(node.competencyId),
      stripUndefinedDeep(node)
    );
  }

  private writeMisconceptionInTx(
    tx: FirestoreTransactionLike,
    record: PersistedMisconceptionRecord
  ): void {
    tx.set(
      this.misconceptionsCollection().doc(record.id),
      stripUndefinedDeep(record)
    );
  }

  private writeTeachingInteractionInTx(
    tx: FirestoreTransactionLike,
    entry: TeachingInteractionLog
  ): void {
    tx.set(
      this.teachingInteractionsCollection().doc(entry.id),
      stripUndefinedDeep(entry)
    );
  }

  private writeTutoringSessionInTx(
    tx: FirestoreTransactionLike,
    session: TutoringSession
  ): void {
    tx.set(
      this.tutoringSessionsCollection().doc(session.id),
      stripUndefinedDeep(session)
    );
  }

  private writePracticeSessionInTx(
    tx: FirestoreTransactionLike,
    session: PracticeSession
  ): void {
    tx.set(
      this.practiceSessionsCollection().doc(session.id),
      stripUndefinedDeep(session)
    );
  }

  private writeAssessmentBlueprintInTx(
    tx: FirestoreTransactionLike,
    blueprint: AssessmentBlueprint
  ): void {
    tx.set(
      this.assessmentBlueprintsCollection().doc(blueprint.id),
      stripUndefinedDeep(blueprint)
    );
  }

  private writeAdaptiveAssessmentSessionInTx(
    tx: FirestoreTransactionLike,
    session: AdaptiveAssessmentSession
  ): void {
    tx.set(
      this.adaptiveAssessmentSessionsCollection().doc(session.id),
      stripUndefinedDeep(session)
    );
  }

  private appendTeachingInteractionInTx(
    db: DatabaseState,
    tx: FirestoreTransactionLike,
    entry: TeachingInteractionLog
  ): void {
    const prevIds = new Set((db.teachingInteractions ?? []).map((l) => l.id));
    const bounded = appendBoundedTeachingInteractionInList(
      db.teachingInteractions ?? [],
      entry,
      MAX_TEACHING_INTERACTIONS
    );
    const keptIds = new Set(bounded.map((l) => l.id));
    db.teachingInteractions = bounded;
    this.writeTeachingInteractionInTx(tx, entry);
    if (tx.delete) {
      for (const prevId of prevIds) {
        if (!keptIds.has(prevId)) {
          tx.delete(this.teachingInteractionsCollection().doc(prevId));
        }
      }
    }
  }

  async getSnapshot(): Promise<WorkspaceSnapshot> {
    const db = await this.ensureState();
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
      authMode: 'firebase_authenticated',
      storageNotice: {
        engine: 'Cloud Firestore Multi-User Repository',
        postgresqlReady: true,
        message: `Signed-in user workspace isolated under users/${this.userId}.`,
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
      const scoped = { ...goal, userId: this.userId };
      db.goals.unshift(scoped);
      return scoped;
    });
  }

  async saveLearningPath(
    learningPath: LearningPath,
    competencies: Competency[],
    assessments: Assessment[]
  ): Promise<LearningPath> {
    return this.mutate((db) => {
      const scopedPath = { ...learningPath, userId: this.userId };
      db.learningPaths.unshift(scopedPath);
      db.competencies.push(...competencies);
      db.assessments.push(...assessments);
      return scopedPath;
    });
  }

  async updateLearningPath(
    pathId: string,
    updater: (existing: LearningPath) => LearningPath
  ): Promise<LearningPath> {
    return this.mutate((db) => {
      const idx = db.learningPaths.findIndex((p) => p.id === pathId);
      if (idx === -1) throw new Error(`Learning path ${pathId} not found`);
      const updated = updater(db.learningPaths[idx]);
      updated.updatedAt = new Date().toISOString();
      db.learningPaths[idx] = updated;
      return updated;
    });
  }

  async deleteLearningPath(pathId: string): Promise<void> {
    await this.mutate((db, tx) => {
      db.learningPaths = db.learningPaths.filter((p) => p.id !== pathId);
      const removedCompIds = new Set(
        db.competencies
          .filter((c) => c.learningPathId === pathId)
          .map((c) => c.id)
      );
      const removedAssessmentIds = new Set(
        db.assessments
          .filter((a) => a.learningPathId === pathId)
          .map((a) => a.id)
      );
      const removedMisconceptionIds = (db.misconceptions ?? [])
        .filter(
          (m) => m.learningPathId === pathId || removedCompIds.has(m.competencyId)
        )
        .map((m) => m.id);
      const removedNodeCompIds = (db.knowledgeNodes ?? [])
        .filter(
          (n) => n.learningPathId === pathId || removedCompIds.has(n.competencyId)
        )
        .map((n) => n.competencyId);
      const removedInteractionIds = (db.teachingInteractions ?? [])
        .filter(
          (t) => t.learningPathId === pathId || removedCompIds.has(t.competencyId)
        )
        .map((t) => t.id);
      const removedTutoringSessionIds = (db.tutoringSessions ?? [])
        .filter(
          (s) => s.learningPathId === pathId || removedCompIds.has(s.competencyId)
        )
        .map((s) => s.id);
      const removedPracticeSessionIds = (db.practiceSessions ?? [])
        .filter(
          (s) => s.learningPathId === pathId || removedCompIds.has(s.competencyId)
        )
        .map((s) => s.id);
      const removedBlueprintIds = (db.assessmentBlueprints ?? [])
        .filter((b) => b.learningPathId === pathId)
        .map((b) => b.id);
      const removedAdaptiveAssessmentIds = (db.adaptiveAssessmentSessions ?? [])
        .filter((s) => s.learningPathId === pathId)
        .map((s) => s.id);

      db.competencies = db.competencies.filter((c) => c.learningPathId !== pathId);
      db.competencyEvidence = db.competencyEvidence.filter(
        (e) => !removedCompIds.has(e.competencyId)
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

      if (tx.delete) {
        for (const compId of removedNodeCompIds) {
          tx.delete(this.knowledgeNodesCollection().doc(compId));
        }
        for (const misId of removedMisconceptionIds) {
          tx.delete(this.misconceptionsCollection().doc(misId));
        }
        for (const logId of removedInteractionIds) {
          tx.delete(this.teachingInteractionsCollection().doc(logId));
        }
        for (const sessId of removedTutoringSessionIds) {
          tx.delete(this.tutoringSessionsCollection().doc(sessId));
        }
        for (const pracId of removedPracticeSessionIds) {
          tx.delete(this.practiceSessionsCollection().doc(pracId));
        }
        for (const bpId of removedBlueprintIds) {
          tx.delete(this.assessmentBlueprintsCollection().doc(bpId));
        }
        for (const assessSessId of removedAdaptiveAssessmentIds) {
          tx.delete(this.adaptiveAssessmentSessionsCollection().doc(assessSessId));
        }
      }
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
          userId: this.userId,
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
        for (const ms of pathObj?.milestones ?? []) {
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
      if (idx !== -1) db.bookmarks.splice(idx, 1);
      else {
        db.bookmarks.unshift({
          id: `bm-${Date.now()}`,
          userId: this.userId,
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
      if (idx !== -1) db.assessments[idx] = assessment;
      else db.assessments.push(assessment);
      return assessment;
    });
  }

  async recordAssessmentResult(
    result: AssessmentResult,
    newGaps: KnowledgeGap[],
    options?: { sessionId?: string }
  ): Promise<AssessmentResult> {
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const scopedResult = { ...result, userId: this.userId };
      db.assessmentResults.unshift(scopedResult);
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

        const compTotals = new Map<string, { earned: number; max: number }>();
        for (const q of assessment.questions) {
          const ev = result.questionEvaluations.find(
            (e) => e.questionId === q.id
          );
          if (!ev) continue;
          const prev = compTotals.get(q.competencyId) ?? { earned: 0, max: 0 };
          compTotals.set(q.competencyId, {
            earned: prev.earned + ev.earnedPoints,
            max: prev.max + ev.maxPoints,
          });
        }
        for (const [compId, totals] of compTotals.entries()) {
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
            userId: this.userId,
            competencyId: compId,
            sourceType: 'assessment',
            sourceId: result.id,
            verificationType: compProvenance.verificationType,
            assisted: result.assisted,
            summary: `[${comp.code}] Assessment "${assessment.title}" scored ${pct}%`,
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

          const node = recomputeKnowledgeNodeInState(db, compId, { nowIso: now });
          this.writeKnowledgeNodeInTx(tx, node);

          const log = buildBoundedTeachingInteractionLog({
            userId: this.userId,
            competencyId: compId,
            learningPathId: comp.learningPathId,
            sessionId: options?.sessionId,
            eventType: 'evidence_recorded',
            evidenceId: ev.id,
            reasonSummary: ev.summary,
            occurredAt: now,
          });
          this.appendTeachingInteractionInTx(db, tx, log);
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
        db.knowledgeGaps.unshift({ ...gap, userId: this.userId });
      }
      return scopedResult;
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
      const scoped = { ...gap, userId: this.userId };
      db.knowledgeGaps.unshift(scoped);
      return scoped;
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
          userId: this.userId,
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
      for (const m of messages) {
        conv.messages.push({ ...m, conversationId: conv.id });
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
  }) {
    return this.mutate((db, tx) => {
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
        userId: this.userId,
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
        userId: this.userId,
        competencyId: comp.id,
        sourceType: 'retention_review',
        sourceId: attempt.id,
        verificationType: provenance.verificationType,
        assisted: input.assisted,
        summary: `[${comp.code}] Spaced repetition scored ${input.scorePercent}% — ${decision.decisionReason}`,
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
          userId: this.userId,
          learningPathId: comp.learningPathId,
          competencyId: comp.id,
          topic: `${comp.title} Retention Slippage`,
          description: decision.decisionReason,
          severity:
            comp.retentionFailureStreak && comp.retentionFailureStreak >= 2
              ? 'high'
              : 'medium',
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
      this.writeKnowledgeNodeInTx(tx, knowledgeNode);

      const log = buildBoundedTeachingInteractionLog({
        userId: this.userId,
        competencyId: comp.id,
        learningPathId: comp.learningPathId,
        sessionId: input.sessionId,
        eventType: 'evidence_recorded',
        evidenceId: evidence.id,
        reasonSummary: evidence.summary,
        occurredAt: now,
      });
      this.appendTeachingInteractionInTx(db, tx, log);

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
  }) {
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const now = input.executionResult.executedAt || new Date().toISOString();
      const submission: LabSubmission = {
        id: input.executionResult.submissionId,
        userId: this.userId,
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
          userId: this.userId,
          competencyId: targetComp.id,
          sourceType: labProv.sourceType,
          sourceId: submission.id,
          verificationType: labProv.verificationType,
          assisted: false,
          summary: `[${targetComp.code}] ${labProv.sourceType === 'practical_lab' ? 'Lab' : 'Custom lab self-check'} "${input.exerciseTitle}": ${input.executionResult.passedTests}/${input.executionResult.totalTests} passed.`,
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
        this.writeKnowledgeNodeInTx(tx, knowledgeNode);

        const log = buildBoundedTeachingInteractionLog({
          userId: this.userId,
          competencyId: targetComp.id,
          learningPathId: targetComp.learningPathId,
          sessionId: input.sessionId,
          eventType: 'evidence_recorded',
          evidenceId: evidence.id,
          reasonSummary: evidence.summary,
          occurredAt: now,
        });
        this.appendTeachingInteractionInTx(db, tx, log);
      }
      db.labSubmissions.unshift(submission);
      if (db.labSubmissions.length > 40) {
        db.labSubmissions = db.labSubmissions.slice(0, 40);
      }
      return { submission, evidence, competency: targetComp, knowledgeNode };
    });
  }

  async attachLabAdvisoryReview(submissionId: string, reviewText: string) {
    return this.mutate((db) => {
      const sub = db.labSubmissions.find((s) => s.id === submissionId);
      if (sub) sub.aiAdvisoryReview = reviewText;
      return sub;
    });
  }

  async upsertReferenceChunks(chunks: ReferenceDocumentChunk[]) {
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
  }) {
    const db = await this.ensureState();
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
    const subSnap = await this.knowledgeNodesCollection().doc(competencyId).get();
    if (subSnap.exists) {
      return subSnap.data() as PersistedKnowledgeNode;
    }
    const db = await this.ensureState();
    return (
      (db.knowledgeNodes ?? []).find((n) => n.competencyId === competencyId) ??
      null
    );
  }

  async listKnowledgeNodes(filter?: {
    learningPathId?: string;
    subject?: string;
  }): Promise<PersistedKnowledgeNode[]> {
    const subSnap = await this.knowledgeNodesCollection().get();
    let items = subSnap.docs.map((d) => d.data() as PersistedKnowledgeNode);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.knowledgeNodes ?? [];
    }
    return items.filter(
      (n) =>
        (!filter?.learningPathId || n.learningPathId === filter.learningPathId) &&
        (!filter?.subject || n.subject === filter.subject)
    );
  }

  async saveKnowledgeNode(
    node: PersistedKnowledgeNode,
    options?: { expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode> {
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const saved = upsertPersistedKnowledgeNodeInList(
        db.knowledgeNodes!,
        { ...node, userId: this.userId },
        options
      );
      this.writeKnowledgeNodeInTx(tx, saved);
      return saved;
    });
  }

  async recomputeKnowledgeNode(
    competencyId: string,
    options?: { nowIso?: string; expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode> {
    return this.mutate((db, tx) => {
      const saved = recomputeKnowledgeNodeInState(db, competencyId, options);
      this.writeKnowledgeNodeInTx(tx, saved);
      return saved;
    });
  }

  async getMisconception(
    misconceptionId: string
  ): Promise<PersistedMisconceptionRecord | null> {
    const subSnap = await this.misconceptionsCollection()
      .doc(misconceptionId)
      .get();
    if (subSnap.exists) {
      return subSnap.data() as PersistedMisconceptionRecord;
    }
    const db = await this.ensureState();
    return (
      (db.misconceptions ?? []).find((m) => m.id === misconceptionId) ?? null
    );
  }

  async listMisconceptions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    includeResolved?: boolean;
  }): Promise<PersistedMisconceptionRecord[]> {
    const subSnap = await this.misconceptionsCollection().get();
    let items = subSnap.docs.map((d) => d.data() as PersistedMisconceptionRecord);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.misconceptions ?? [];
    }
    const includeResolved = filter?.includeResolved ?? true;
    return items.filter(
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
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const record = normalizePersistedMisconceptionRecord({
        ...input,
        userId: this.userId,
      });
      const idx = db.misconceptions!.findIndex((m) => m.id === record.id);
      if (idx >= 0) db.misconceptions![idx] = record;
      else db.misconceptions!.unshift(record);
      this.writeMisconceptionInTx(tx, record);

      if (
        input.recomputeNode !== false &&
        db.competencies.some((c) => c.id === record.competencyId)
      ) {
        const node = recomputeKnowledgeNodeInState(db, record.competencyId, {
          nowIso: record.lastUpdatedAt,
        });
        this.writeKnowledgeNodeInTx(tx, node);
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
    return this.mutate((db, tx) => {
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
        userId: this.userId,
      });
      db.misconceptions![idx] = updated;
      this.writeMisconceptionInTx(tx, updated);

      if (db.competencies.some((c) => c.id === updated.competencyId)) {
        const node = recomputeKnowledgeNodeInState(db, updated.competencyId, {
          nowIso: now,
        });
        this.writeKnowledgeNodeInTx(tx, node);
      }

      const log = buildBoundedTeachingInteractionLog({
        userId: this.userId,
        competencyId: updated.competencyId,
        learningPathId: updated.learningPathId,
        eventType: 'misconception_transition',
        misconceptionId: updated.id,
        reasonSummary: `Misconception "${updated.label}" transitioned via ${action} to ${updated.status} (${updated.lifecycleStage}).`,
        occurredAt: now,
      });
      this.appendTeachingInteractionInTx(db, tx, log);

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
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const log = buildBoundedTeachingInteractionLog({
        ...entry,
        userId: this.userId,
      });
      this.appendTeachingInteractionInTx(db, tx, log);
      return log;
    });
  }

  async listTeachingInteractions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    limit?: number;
  }): Promise<TeachingInteractionLog[]> {
    const subSnap = await this.teachingInteractionsCollection().get();
    let items = subSnap.docs.map((d) => d.data() as TeachingInteractionLog);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.teachingInteractions ?? [];
    }
    const filtered = items
      .filter(
        (t) =>
          (!filter?.competencyId || t.competencyId === filter.competencyId) &&
          (!filter?.learningPathId || t.learningPathId === filter.learningPathId)
      )
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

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
    return this.mutate((db, tx) => {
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
        userId: this.userId,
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
      this.writeKnowledgeNodeInTx(tx, knowledgeNode);

      const log = buildBoundedTeachingInteractionLog({
        userId: this.userId,
        competencyId: comp.id,
        learningPathId: comp.learningPathId,
        sessionId: input.sessionId,
        eventType: 'evidence_recorded',
        evidenceId: evidence.id,
        reasonSummary: evidence.summary,
        occurredAt: now,
      });
      this.appendTeachingInteractionInTx(db, tx, log);

      return { evidence, competency: comp, knowledgeNode };
    });
  }

  async getTutoringSession(sessionId: string): Promise<TutoringSession | null> {
    const docSnap = await this.tutoringSessionsCollection().doc(sessionId).get();
    if (docSnap.exists) {
      const data = docSnap.data() as TutoringSession;
      return data.userId === this.userId ? data : null;
    }
    const db = await this.ensureState();
    return (
      (db.tutoringSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === this.userId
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
    const subSnap = await this.tutoringSessionsCollection().get();
    let items = subSnap.docs.map((d) => d.data() as TutoringSession);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.tutoringSessions ?? [];
    }
    const filtered = items
      .filter(
        (s) =>
          s.userId === this.userId &&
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
    return this.mutate((db, tx) => {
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
        this.userId
      );
      db.tutoringSessions = [normalized, ...db.tutoringSessions!].slice(
        0,
        MAX_TUTORING_SESSIONS_IN_STATE
      );
      this.writeTutoringSessionInTx(tx, normalized);
      return normalized;
    });
  }

  async updateTutoringSession(
    session: TutoringSession,
    options?: { expectedVersion?: number }
  ): Promise<TutoringSession> {
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.tutoringSessions!.findIndex(
        (s) => s.id === session.id && s.userId === this.userId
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
        this.userId
      );
      db.tutoringSessions![idx] = saved;
      db.tutoringSessions = [...db.tutoringSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_TUTORING_SESSIONS_IN_STATE);
      this.writeTutoringSessionInTx(tx, saved);
      return saved;
    });
  }

  async getPracticeSession(sessionId: string): Promise<PracticeSession | null> {
    const docSnap = await this.practiceSessionsCollection().doc(sessionId).get();
    if (docSnap.exists) {
      const data = docSnap.data() as PracticeSession;
      return data.userId === this.userId ? data : null;
    }
    const db = await this.ensureState();
    return (
      (db.practiceSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === this.userId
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
    const subSnap = await this.practiceSessionsCollection().get();
    let items = subSnap.docs.map((d) => d.data() as PracticeSession);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.practiceSessions ?? [];
    }
    const filtered = items
      .filter(
        (s) =>
          s.userId === this.userId &&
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
    return this.mutate((db, tx) => {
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
        this.userId
      );
      db.practiceSessions = [normalized, ...db.practiceSessions!].slice(
        0,
        MAX_PRACTICE_SESSIONS_IN_STATE
      );
      this.writePracticeSessionInTx(tx, normalized);
      return normalized;
    });
  }

  async updatePracticeSession(
    session: PracticeSession,
    options?: { expectedVersion?: number }
  ): Promise<PracticeSession> {
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.practiceSessions!.findIndex(
        (s) => s.id === session.id && s.userId === this.userId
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
        this.userId
      );
      db.practiceSessions![idx] = saved;
      db.practiceSessions = [...db.practiceSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_PRACTICE_SESSIONS_IN_STATE);
      this.writePracticeSessionInTx(tx, saved);
      return saved;
    });
  }

  async createAssessmentBlueprint(
    blueprint: AssessmentBlueprint
  ): Promise<AssessmentBlueprint> {
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      if (!db.learningPaths.some((p) => p.id === blueprint.learningPathId)) {
        throw new Error(`Learning path ${blueprint.learningPathId} not found`);
      }
      const normalized = normalizeBoundedAssessmentBlueprint(
        blueprint,
        this.userId
      );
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
      this.writeAssessmentBlueprintInTx(tx, normalized);
      return normalized;
    });
  }

  async getAssessmentBlueprint(
    blueprintId: string
  ): Promise<AssessmentBlueprint | null> {
    const docSnap = await this.assessmentBlueprintsCollection()
      .doc(blueprintId)
      .get();
    if (docSnap.exists) {
      const data = docSnap.data() as AssessmentBlueprint;
      return data.userId === this.userId ? data : null;
    }
    const db = await this.ensureState();
    return (
      (db.assessmentBlueprints ?? []).find(
        (b) => b.id === blueprintId && b.userId === this.userId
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
    const subSnap = await this.assessmentBlueprintsCollection().get();
    let items = subSnap.docs.map((d) => d.data() as AssessmentBlueprint);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.assessmentBlueprints ?? [];
    }
    const filtered = items
      .filter(
        (b) =>
          b.userId === this.userId &&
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
    return this.mutate((db, tx) => {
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
        this.userId
      );
      db.adaptiveAssessmentSessions = [
        normalized,
        ...db.adaptiveAssessmentSessions!,
      ].slice(0, MAX_ADAPTIVE_ASSESSMENT_SESSIONS_IN_STATE);
      this.writeAdaptiveAssessmentSessionInTx(tx, normalized);
      return normalized;
    });
  }

  async getAdaptiveAssessmentSession(
    sessionId: string
  ): Promise<AdaptiveAssessmentSession | null> {
    const docSnap = await this.adaptiveAssessmentSessionsCollection()
      .doc(sessionId)
      .get();
    if (docSnap.exists) {
      const data = docSnap.data() as AdaptiveAssessmentSession;
      return data.userId === this.userId ? data : null;
    }
    const db = await this.ensureState();
    return (
      (db.adaptiveAssessmentSessions ?? []).find(
        (s) => s.id === sessionId && s.userId === this.userId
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
    const subSnap = await this.adaptiveAssessmentSessionsCollection().get();
    let items = subSnap.docs.map((d) => d.data() as AdaptiveAssessmentSession);
    if (items.length === 0) {
      const db = await this.ensureState();
      items = db.adaptiveAssessmentSessions ?? [];
    }
    const filtered = items
      .filter(
        (s) =>
          s.userId === this.userId &&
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
    return this.mutate((db, tx) => {
      ensureAdaptiveStateCollections(db);
      const idx = db.adaptiveAssessmentSessions!.findIndex(
        (s) => s.id === session.id && s.userId === this.userId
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
        this.userId
      );
      db.adaptiveAssessmentSessions![idx] = saved;
      db.adaptiveAssessmentSessions = [...db.adaptiveAssessmentSessions!]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_ADAPTIVE_ASSESSMENT_SESSIONS_IN_STATE);
      this.writeAdaptiveAssessmentSessionInTx(tx, saved);
      return saved;
    });
  }

  async resetToSeed(): Promise<WorkspaceSnapshot> {
    const seed = createSeedState({
      id: this.userId,
      email: this.email,
      displayName: this.displayName,
    });
    ensureAdaptiveStateCollections(seed);
    const cleanSeed = stripUndefinedDeep(seed);

    const [
      nodeSnap,
      misSnap,
      logSnap,
      tutorSnap,
      practiceSnap,
      blueprintSnap,
      adaptiveAssessSnap,
    ] = await Promise.all([
      this.knowledgeNodesCollection().get(),
      this.misconceptionsCollection().get(),
      this.teachingInteractionsCollection().get(),
      this.tutoringSessionsCollection().get(),
      this.practiceSessionsCollection().get(),
      this.assessmentBlueprintsCollection().get(),
      this.adaptiveAssessmentSessionsCollection().get(),
    ]);

    const ref = this.workspaceDocRef();
    await this.db().runTransaction(async (tx) => {
      // Strictly read before any writes to preserve Cloud Firestore transaction ordering.
      await tx.get(ref);
      tx.set(ref, cleanSeed);

      if (tx.delete) {
        for (const doc of nodeSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<PersistedKnowledgeNode>)?.competencyId;
          if (docId) {
            tx.delete(doc.ref ?? this.knowledgeNodesCollection().doc(docId));
          }
        }
        for (const doc of misSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<PersistedMisconceptionRecord>)?.id;
          if (docId) {
            tx.delete(doc.ref ?? this.misconceptionsCollection().doc(docId));
          }
        }
        for (const doc of logSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<TeachingInteractionLog>)?.id;
          if (docId) {
            tx.delete(
              doc.ref ?? this.teachingInteractionsCollection().doc(docId)
            );
          }
        }
        for (const doc of tutorSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<TutoringSession>)?.id;
          if (docId) {
            tx.delete(doc.ref ?? this.tutoringSessionsCollection().doc(docId));
          }
        }
        for (const doc of practiceSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<PracticeSession>)?.id;
          if (docId) {
            tx.delete(doc.ref ?? this.practiceSessionsCollection().doc(docId));
          }
        }
        for (const doc of blueprintSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<AssessmentBlueprint>)?.id;
          if (docId) {
            tx.delete(
              doc.ref ?? this.assessmentBlueprintsCollection().doc(docId)
            );
          }
        }
        for (const doc of adaptiveAssessSnap.docs) {
          const docId =
            doc.id ?? (doc.data() as Partial<AdaptiveAssessmentSession>)?.id;
          if (docId) {
            tx.delete(
              doc.ref ?? this.adaptiveAssessmentSessionsCollection().doc(docId)
            );
          }
        }
      }
    });

    return this.getSnapshot();
  }
}
