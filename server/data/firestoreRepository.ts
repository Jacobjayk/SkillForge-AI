import type {
  AIConversation,
  AIConversationMessage,
  Assessment,
  AssessmentResult,
  Bookmark,
  Competency,
  CompetencyEvidence,
  EvidenceDimension,
  KnowledgeGap,
  LabExecutionResult,
  LabFile,
  LabLanguage,
  LabSubmission,
  LearnerProfile,
  LearnerProgressRecord,
  LearningGoal,
  LearningPath,
  ReferenceDocumentChunk,
  ReviewAttempt,
  ReviewFormat,
  ReviewSchedule,
  WorkspaceSnapshot,
} from '../../shared/types';
import {
  buildRecommendations,
  evaluateCompetencyTransition,
} from '../../src/utils/progression';
import { computeNextReviewSchedule } from '../../src/utils/retention';
import { getAdminFirestore } from '../lib/firebaseAdmin';
import { ensureReviewSchedulesInState, type LearningRepository } from './repository';
import { createSeedState, type DatabaseState } from './seedData';

/**
 * Multi-user isolated Firestore repository backed by `users/{uid}/workspace/state`
 * and normalized subcollections for paths, competencies, and review schedules.
 * Every operation is strictly scoped by `this.userId`.
 */
export class FirestoreLearningRepository implements LearningRepository {
  constructor(
    private readonly userId: string,
    private readonly email: string,
    private readonly displayName: string
  ) {}

  private workspaceDocRef() {
    return getAdminFirestore()
      .collection('users')
      .doc(this.userId)
      .collection('workspace')
      .doc('state');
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
      await ref.set(seed);
      return seed;
    }
    const data = snap.data() as DatabaseState;
    ensureReviewSchedulesInState(data);
    return data;
  }

  private async mutate<T>(fn: (db: DatabaseState) => T | Promise<T>): Promise<T> {
    const firestore = getAdminFirestore();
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
      const result = await fn(db);
      tx.set(ref, db);
      return result;
    });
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
    await this.mutate((db) => {
      db.learningPaths = db.learningPaths.filter((p) => p.id !== pathId);
      const removed = new Set(
        db.competencies
          .filter((c) => c.learningPathId === pathId)
          .map((c) => c.id)
      );
      db.competencies = db.competencies.filter((c) => c.learningPathId !== pathId);
      db.competencyEvidence = db.competencyEvidence.filter(
        (e) => !removed.has(e.competencyId)
      );
      db.assessments = db.assessments.filter((a) => a.learningPathId !== pathId);
      db.progressRecords = db.progressRecords.filter(
        (r) => r.learningPathId !== pathId
      );
      db.knowledgeGaps = db.knowledgeGaps.filter(
        (g) => g.learningPathId !== pathId
      );
      db.bookmarks = db.bookmarks.filter((b) => b.learningPathId !== pathId);
      db.reviewSchedules = db.reviewSchedules.filter(
        (s) => s.learningPathId !== pathId
      );
      db.reviewAttempts = db.reviewAttempts.filter(
        (a) => a.learningPathId !== pathId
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
    newGaps: KnowledgeGap[]
  ): Promise<AssessmentResult> {
    return this.mutate((db) => {
      const scopedResult = { ...result, userId: this.userId };
      db.assessmentResults.unshift(scopedResult);
      const assessment = db.assessments.find((a) => a.id === result.assessmentId);
      const now = result.evaluatedAt;
      if (assessment) {
        const hasRubric = result.questionEvaluations.some(
          (q) => q.verificationMethod === 'ai_rubric'
        );
        const scope =
          hasRubric && result.questionEvaluations.length >= 2
            ? 'mixed_or_practical'
            : 'objective_only';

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
          const decision = evaluateCompetencyTransition(comp, {
            sourceType: 'assessment',
            score: pct,
            assisted: result.assisted,
            passed: result.passed,
            evidenceScope: scope,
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

          db.competencyEvidence.unshift({
            id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            userId: this.userId,
            competencyId: compId,
            sourceType: 'assessment',
            sourceId: result.id,
            verificationType: result.questionEvaluations.every(
              (q) => q.verificationMethod === 'deterministic'
            )
              ? 'deterministic'
              : 'ai_rubric',
            assisted: result.assisted,
            summary: `[${comp.code}] Assessment "${assessment.title}" scored ${pct}%`,
            score: pct,
            passed: result.passed,
            resultingStatus: decision.newStatus,
            decisionReason: decision.decisionReason,
            createdAt: now,
          });
        }
        ensureReviewSchedulesInState(db);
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
  }) {
    return this.mutate((db) => {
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
      const decision = evaluateCompetencyTransition(comp, {
        sourceType: 'retention_review',
        score: input.scorePercent,
        assisted: input.assisted,
        passed: input.passed,
        evidenceScope: 'mixed_or_practical',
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
        id: `revatt-${Date.now()}`,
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
        id: `ev-rev-${Date.now()}`,
        userId: this.userId,
        competencyId: comp.id,
        sourceType: 'retention_review',
        sourceId: attempt.id,
        verificationType: 'ai_rubric',
        assisted: input.assisted,
        summary: `[${comp.code}] Spaced repetition scored ${input.scorePercent}% — ${decision.decisionReason}`,
        score: input.scorePercent,
        dimension: 'knowledge_retention',
        passed: input.passed,
        resultingStatus: decision.newStatus,
        decisionReason: decision.decisionReason,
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

      return { schedule: nextSchedule, attempt, competency: comp, evidence, gapCreated };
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
  }) {
    return this.mutate((db) => {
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
      const targetComp = input.competencyId
        ? db.competencies.find((c) => c.id === input.competencyId)
        : undefined;
      if (
        targetComp &&
        input.executionResult.status !== 'unavailable_runtime' &&
        input.executionResult.totalTests > 0
      ) {
        const testScore = Math.round(
          (input.executionResult.passedTests /
            input.executionResult.totalTests) *
            100
        );
        const decision = evaluateCompetencyTransition(targetComp, {
          sourceType: 'practical_lab',
          score: testScore,
          assisted: false,
          passed: input.executionResult.passed,
          evidenceScope: 'mixed_or_practical',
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

        evidence = {
          id: `ev-lab-${Date.now()}`,
          userId: this.userId,
          competencyId: targetComp.id,
          sourceType: 'practical_lab',
          sourceId: submission.id,
          verificationType: 'sandbox_execution',
          assisted: false,
          summary: `[${targetComp.code}] Lab "${input.exerciseTitle}": ${input.executionResult.passedTests}/${input.executionResult.totalTests} passed.`,
          score: testScore,
          dimension: 'practical_implementation',
          passed: input.executionResult.passed,
          resultingStatus: decision.newStatus,
          decisionReason: decision.decisionReason,
          createdAt: now,
        };
        submission.competencyEvidenceId = evidence.id;
        db.competencyEvidence.unshift(evidence);
        ensureReviewSchedulesInState(db);
      }
      db.labSubmissions.unshift(submission);
      return { submission, evidence, competency: targetComp };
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

  async resetToSeed(): Promise<WorkspaceSnapshot> {
    const seed = createSeedState({
      id: this.userId,
      email: this.email,
      displayName: this.displayName,
    });
    await this.workspaceDocRef().set(seed);
    return this.getSnapshot();
  }
}
