import { and, desc, eq } from 'drizzle-orm';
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
  formatVectorLiteral,
  getPgDb,
  getPgPool,
  schema,
  VECTOR_DIMENSIONS,
} from '../../src/db/index.ts';
import {
  buildRecommendations,
  evaluateCompetencyTransition,
} from '../../src/utils/progression';
import {
  buildInitialScheduleForCompetency,
  computeNextReviewSchedule,
} from '../../src/utils/retention';
import type { LearningRepository } from './repository';
import { createSeedState } from './seedData';

/**
 * PostgreSQL + Drizzle ORM Repository implementation with transaction support,
 * strict per-user ownership scoping (`WHERE user_id = this.userId`), and
 * pgvector-ready reference chunk storage & retrieval.
 */
export class PostgresLearningRepository implements LearningRepository {
  constructor(private readonly userId: string) {}

  private async ensureSeededForUser(): Promise<void> {
    const db = getPgDb();
    const existingUsers = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, this.userId))
      .limit(1);

    if (existingUsers.length > 0) return;

    const seed = createSeedState({ id: this.userId });
    await db.transaction(async (tx) => {
      await tx.insert(schema.users).values({
        id: seed.user.id,
        email: seed.user.email,
        displayName: seed.user.displayName,
      });
      await tx.insert(schema.learnerProfiles).values({
        id: `${this.userId}_${seed.profile.id}`,
        userId: this.userId,
        experienceLevel: seed.profile.experienceLevel,
        primaryRole: seed.profile.primaryRole,
        weeklyHoursAvailable: seed.profile.weeklyHoursAvailable,
        preferredApproach: seed.profile.preferredApproach,
        currentStreakDays: seed.profile.currentStreakDays,
        lastActiveDate: seed.profile.lastActiveDate,
      });

      const compIdMap = new Map<string, string>();
      for (const comp of seed.competencies) {
        compIdMap.set(comp.id, `${this.userId}_${comp.id}`);
      }
      const pathIdMap = new Map<string, string>();
      for (const lp of seed.learningPaths) {
        pathIdMap.set(lp.id, `${this.userId}_${lp.id}`);
      }

      for (const lp of seed.learningPaths) {
        const mappedMilestones = lp.milestones.map((ms) => ({
          ...ms,
          modules: ms.modules.map((mod) => ({
            ...mod,
            competencyIds: mod.competencyIds.map(
              (cid) => compIdMap.get(cid) ?? `${this.userId}_${cid}`
            ),
          })),
        }));
        await tx.insert(schema.learningPaths).values({
          id: pathIdMap.get(lp.id)!,
          userId: this.userId,
          goalId: `${this.userId}_${lp.goalId}`,
          title: lp.title,
          subject: lp.subject,
          overallObjective: lp.overallObjective,
          startingProficiency: lp.startingProficiency,
          desiredProficiency: lp.desiredProficiency,
          suggestedDurationWeeks: lp.suggestedDurationWeeks,
          status: lp.status,
          approvedAt: lp.approvedAt,
          prerequisites: lp.prerequisites,
          completionCriteria: lp.completionCriteria,
          milestones: mappedMilestones,
          projects: lp.projects,
          expectedCoverage: lp.expectedCoverage ?? null,
        });
      }
      for (const comp of seed.competencies) {
        await tx.insert(schema.competencies).values({
          id: compIdMap.get(comp.id)!,
          userId: this.userId,
          learningPathId: pathIdMap.get(comp.learningPathId) ?? `${this.userId}_${comp.learningPathId}`,
          code: comp.code,
          title: comp.title,
          description: comp.description,
          status: comp.status,
          confidenceScore: comp.confidenceScore,
          lastEvaluatedAt: comp.lastEvaluatedAt,
          dimensionScores: comp.dimensionScores ?? null,
          independentDemonstrationsCount:
            comp.independentDemonstrationsCount ?? 0,
          retentionFailureStreak: comp.retentionFailureStreak ?? 0,
          lastTransitionReason: comp.lastTransitionReason ?? null,
        });
      }
      for (const assess of seed.assessments) {
        await tx.insert(schema.assessments).values({
          id: `${this.userId}_${assess.id}`,
          userId: this.userId,
          learningPathId: pathIdMap.get(assess.learningPathId) ?? `${this.userId}_${assess.learningPathId}`,
          moduleId: assess.moduleId,
          title: assess.title,
          learningObjectives: assess.learningObjectives,
          passThresholdPercent: assess.passThresholdPercent,
          questions: assess.questions.map((q) => ({
            ...q,
            competencyId: compIdMap.get(q.competencyId) ?? `${this.userId}_${q.competencyId}`,
          })),
        });
      }
      for (const sched of seed.reviewSchedules) {
        await tx.insert(schema.reviewSchedules).values({
          ...sched,
          id: `${this.userId}_${sched.id}`,
          userId: this.userId,
          learningPathId: pathIdMap.get(sched.learningPathId) ?? `${this.userId}_${sched.learningPathId}`,
          competencyId: compIdMap.get(sched.competencyId) ?? `${this.userId}_${sched.competencyId}`,
          easeFactor: String(sched.easeFactor),
          moduleId: sched.moduleId ?? null,
        });
      }
    });
  }

  async getSnapshot(): Promise<WorkspaceSnapshot> {
    await this.ensureSeededForUser();
    const db = getPgDb();

    const [
      userRows,
      profileRows,
      pathRows,
      compRows,
      evRows,
      assessRows,
      resRows,
      progRows,
      gapRows,
      bmRows,
      convRows,
      schedRows,
      attemptRows,
      labRows,
    ] = await Promise.all([
      db.select().from(schema.users).where(eq(schema.users.id, this.userId)),
      db
        .select()
        .from(schema.learnerProfiles)
        .where(eq(schema.learnerProfiles.userId, this.userId)),
      db
        .select()
        .from(schema.learningPaths)
        .where(eq(schema.learningPaths.userId, this.userId))
        .orderBy(desc(schema.learningPaths.createdAt)),
      db
        .select()
        .from(schema.competencies)
        .where(eq(schema.competencies.userId, this.userId)),
      db
        .select()
        .from(schema.competencyEvidence)
        .where(eq(schema.competencyEvidence.userId, this.userId))
        .orderBy(desc(schema.competencyEvidence.createdAt)),
      db
        .select()
        .from(schema.assessments)
        .where(eq(schema.assessments.userId, this.userId)),
      db
        .select()
        .from(schema.assessmentResults)
        .where(eq(schema.assessmentResults.userId, this.userId)),
      db
        .select()
        .from(schema.progressRecords)
        .where(eq(schema.progressRecords.userId, this.userId)),
      db
        .select()
        .from(schema.knowledgeGaps)
        .where(eq(schema.knowledgeGaps.userId, this.userId)),
      db
        .select()
        .from(schema.bookmarks)
        .where(eq(schema.bookmarks.userId, this.userId)),
      db
        .select()
        .from(schema.aiConversations)
        .where(eq(schema.aiConversations.userId, this.userId)),
      db
        .select()
        .from(schema.reviewSchedules)
        .where(eq(schema.reviewSchedules.userId, this.userId)),
      db
        .select()
        .from(schema.reviewAttempts)
        .where(eq(schema.reviewAttempts.userId, this.userId)),
      db
        .select()
        .from(schema.labSubmissions)
        .where(eq(schema.labSubmissions.userId, this.userId)),
    ]);

    const userRow = userRows[0];
    const profileRow = profileRows[0];

    const learningPaths: LearningPath[] = pathRows.map((p) => ({
      id: p.id,
      userId: p.userId,
      goalId: p.goalId,
      title: p.title,
      subject: p.subject,
      overallObjective: p.overallObjective,
      startingProficiency: p.startingProficiency,
      desiredProficiency: p.desiredProficiency,
      suggestedDurationWeeks: p.suggestedDurationWeeks,
      status: p.status as LearningPath['status'],
      approvedAt: p.approvedAt,
      prerequisites: p.prerequisites as LearningPath['prerequisites'],
      completionCriteria: p.completionCriteria as string[],
      milestones: p.milestones as LearningPath['milestones'],
      projects: p.projects as LearningPath['projects'],
      expectedCoverage:
        (p.expectedCoverage as LearningPath['expectedCoverage']) ?? undefined,
      createdAt: p.createdAt.toISOString(),
      updatedAt: p.updatedAt.toISOString(),
    }));

    const competencies: Competency[] = compRows.map((c) => ({
      id: c.id,
      learningPathId: c.learningPathId,
      code: c.code,
      title: c.title,
      description: c.description,
      status: c.status as Competency['status'],
      confidenceScore: c.confidenceScore,
      lastEvaluatedAt: c.lastEvaluatedAt,
      dimensionScores:
        (c.dimensionScores as Competency['dimensionScores']) ?? undefined,
      independentDemonstrationsCount: c.independentDemonstrationsCount,
      retentionFailureStreak: c.retentionFailureStreak,
      lastTransitionReason: c.lastTransitionReason ?? undefined,
    }));

    const competencyEvidence: CompetencyEvidence[] = evRows.map((e) => ({
      id: e.id,
      userId: e.userId,
      competencyId: e.competencyId,
      sourceType: e.sourceType as CompetencyEvidence['sourceType'],
      sourceId: e.sourceId,
      verificationType:
        e.verificationType as CompetencyEvidence['verificationType'],
      assisted: e.assisted,
      summary: e.summary,
      score: e.score,
      dimension: (e.dimension as EvidenceDimension) ?? undefined,
      passed: e.passed ?? undefined,
      resultingStatus: (e.resultingStatus as Competency['status']) ?? undefined,
      decisionReason: e.decisionReason ?? undefined,
      createdAt: e.createdAt.toISOString(),
    }));

    const assessments: Assessment[] = assessRows.map((a) => ({
      id: a.id,
      learningPathId: a.learningPathId,
      moduleId: a.moduleId,
      title: a.title,
      learningObjectives: a.learningObjectives,
      passThresholdPercent: a.passThresholdPercent,
      questions: a.questions as Assessment['questions'],
      createdAt: a.createdAt.toISOString(),
    }));

    const assessmentResults: AssessmentResult[] = resRows.map((r) => ({
      id: r.id,
      attemptId: r.attemptId,
      userId: r.userId,
      assessmentId: r.assessmentId,
      learningPathId: r.learningPathId,
      moduleId: r.moduleId,
      scorePercent: r.scorePercent,
      passed: r.passed,
      assisted: r.assisted,
      questionEvaluations:
        r.questionEvaluations as AssessmentResult['questionEvaluations'],
      conceptualUnderstandingScore: r.conceptualUnderstandingScore,
      practicalImplementationScore: r.practicalImplementationScore,
      explanationClarityScore: r.explanationClarityScore,
      remediationRecommendations: r.remediationRecommendations as string[],
      knowledgeGapsIdentified: r.knowledgeGapsIdentified as string[],
      evaluatedAt: r.evaluatedAt,
    }));

    const progressRecords: LearnerProgressRecord[] = progRows.map((r) => ({
      id: r.id,
      userId: r.userId,
      learningPathId: r.learningPathId,
      lessonId: r.lessonId,
      completed: r.completed,
      completedAt: r.completedAt,
      lastStudiedAt: r.lastStudiedAt,
      timeSpentMinutes: r.timeSpentMinutes,
    }));

    const knowledgeGaps: KnowledgeGap[] = gapRows.map((g) => ({
      id: g.id,
      userId: g.userId,
      learningPathId: g.learningPathId,
      competencyId: g.competencyId ?? undefined,
      topic: g.topic,
      description: g.description,
      severity: g.severity as KnowledgeGap['severity'],
      recommendedAction: g.recommendedAction,
      resolved: g.resolved,
      createdAt: g.createdAt,
    }));

    const bookmarks: Bookmark[] = bmRows.map((b) => ({
      id: b.id,
      userId: b.userId,
      learningPathId: b.learningPathId,
      moduleId: b.moduleId,
      lessonId: b.lessonId,
      lessonTitle: b.lessonTitle,
      note: b.note,
      createdAt: b.createdAt,
    }));

    const conversations: AIConversation[] = convRows.map((c) => ({
      id: c.id,
      userId: c.userId,
      contextType: c.contextType as AIConversation['contextType'],
      learningPathId: c.learningPathId ?? undefined,
      moduleId: c.moduleId ?? undefined,
      lessonId: c.lessonId ?? undefined,
      title: c.title,
      messages: c.messages as AIConversationMessage[],
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }));

    const reviewSchedules: ReviewSchedule[] = schedRows.map((s) => ({
      id: s.id,
      userId: s.userId,
      learningPathId: s.learningPathId,
      moduleId: s.moduleId ?? undefined,
      competencyId: s.competencyId,
      competencyCode: s.competencyCode,
      competencyTitle: s.competencyTitle,
      intervalDays: s.intervalDays,
      easeFactor: Number(s.easeFactor),
      repetitions: s.repetitions,
      retentionFailureCount: s.retentionFailureCount,
      lastReviewedAt: s.lastReviewedAt,
      nextDueAt: s.nextDueAt,
      lastScore: s.lastScore,
      preferredFormat: s.preferredFormat as ReviewFormat,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    }));

    const reviewAttempts: ReviewAttempt[] = attemptRows.map((a) => ({
      id: a.id,
      scheduleId: a.scheduleId,
      userId: a.userId,
      competencyId: a.competencyId,
      learningPathId: a.learningPathId,
      format: a.format as ReviewFormat,
      prompt: a.prompt,
      learnerAnswer: a.learnerAnswer,
      scorePercent: a.scorePercent,
      passed: a.passed,
      assisted: a.assisted,
      feedback: a.feedback,
      criteriaMet: a.criteriaMet,
      criteriaMissed: a.criteriaMissed,
      previousStatus: a.previousStatus as Competency['status'],
      newStatus: a.newStatus as Competency['status'],
      decisionReason: a.decisionReason,
      nextIntervalDays: a.nextIntervalDays,
      nextDueAt: a.nextDueAt,
      createdAt: a.createdAt,
    }));

    const labSubmissions: LabSubmission[] = labRows.map((s) => ({
      id: s.id,
      userId: s.userId,
      exerciseId: s.exerciseId,
      exerciseTitle: s.exerciseTitle,
      learningPathId: s.learningPathId ?? undefined,
      competencyId: s.competencyId ?? undefined,
      language: s.language as LabLanguage,
      files: s.files as LabFile[],
      executionResult: s.executionResult as LabExecutionResult,
      aiAdvisoryReview: s.aiAdvisoryReview ?? undefined,
      competencyEvidenceId: s.competencyEvidenceId ?? undefined,
      submittedAt: s.submittedAt,
    }));

    const recommendations = buildRecommendations({
      learningPaths,
      progressRecords,
      assessmentResults,
      knowledgeGaps,
      competencies,
      reviewSchedules,
    });

    return {
      user: {
        id: userRow.id,
        email: userRow.email,
        displayName: userRow.displayName,
        createdAt: userRow.createdAt.toISOString(),
        updatedAt: userRow.updatedAt.toISOString(),
      },
      profile: {
        id: profileRow.id,
        userId: profileRow.userId,
        experienceLevel:
          profileRow.experienceLevel as LearnerProfile['experienceLevel'],
        primaryRole: profileRow.primaryRole,
        weeklyHoursAvailable: profileRow.weeklyHoursAvailable,
        preferredApproach:
          profileRow.preferredApproach as LearnerProfile['preferredApproach'],
        currentStreakDays: profileRow.currentStreakDays,
        lastActiveDate: profileRow.lastActiveDate,
        createdAt: profileRow.createdAt.toISOString(),
        updatedAt: profileRow.updatedAt.toISOString(),
      },
      learningPaths,
      competencies,
      competencyEvidence,
      assessments,
      assessmentResults,
      progressRecords,
      knowledgeGaps,
      bookmarks,
      conversations,
      reviewSchedules,
      reviewAttempts,
      labSubmissions,
      recommendations,
      storageNotice: {
        engine: 'PostgreSQL + Drizzle ORM',
        postgresqlReady: true,
        message: 'PostgreSQL relational persistence active.',
      },
    };
  }

  async updateProfile(patch: Partial<LearnerProfile>): Promise<LearnerProfile> {
    const db = getPgDb();
    const now = new Date();
    const [updated] = await db
      .update(schema.learnerProfiles)
      .set({
        ...(patch.experienceLevel ? { experienceLevel: patch.experienceLevel } : {}),
        ...(patch.primaryRole ? { primaryRole: patch.primaryRole } : {}),
        ...(typeof patch.weeklyHoursAvailable === 'number'
          ? { weeklyHoursAvailable: patch.weeklyHoursAvailable }
          : {}),
        ...(patch.preferredApproach
          ? { preferredApproach: patch.preferredApproach }
          : {}),
        updatedAt: now,
      })
      .where(eq(schema.learnerProfiles.userId, this.userId))
      .returning();

    return {
      id: updated.id,
      userId: updated.userId,
      experienceLevel:
        updated.experienceLevel as LearnerProfile['experienceLevel'],
      primaryRole: updated.primaryRole,
      weeklyHoursAvailable: updated.weeklyHoursAvailable,
      preferredApproach:
        updated.preferredApproach as LearnerProfile['preferredApproach'],
      currentStreakDays: updated.currentStreakDays,
      lastActiveDate: updated.lastActiveDate,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async createGoal(goal: LearningGoal): Promise<LearningGoal> {
    const db = getPgDb();
    await db.insert(schema.learningGoals).values({
      id: goal.id,
      userId: this.userId,
      subject: goal.subject,
      rawGoalPrompt: goal.rawGoalPrompt,
      targetProficiency: goal.targetProficiency,
      existingKnowledge: goal.existingKnowledge,
      practicalOutcomes: goal.practicalOutcomes,
      weeklyHours: goal.weeklyHours,
    });
    return { ...goal, userId: this.userId };
  }

  async saveLearningPath(
    learningPath: LearningPath,
    competencies: Competency[],
    assessments: Assessment[]
  ): Promise<LearningPath> {
    const db = getPgDb();
    await db.transaction(async (tx) => {
      await tx.insert(schema.learningPaths).values({
        id: learningPath.id,
        userId: this.userId,
        goalId: learningPath.goalId,
        title: learningPath.title,
        subject: learningPath.subject,
        overallObjective: learningPath.overallObjective,
        startingProficiency: learningPath.startingProficiency,
        desiredProficiency: learningPath.desiredProficiency,
        suggestedDurationWeeks: learningPath.suggestedDurationWeeks,
        status: learningPath.status,
        approvedAt: learningPath.approvedAt,
        prerequisites: learningPath.prerequisites,
        completionCriteria: learningPath.completionCriteria,
        milestones: learningPath.milestones,
        projects: learningPath.projects,
        expectedCoverage: learningPath.expectedCoverage ?? null,
      });

      if (competencies.length > 0) {
        await tx.insert(schema.competencies).values(
          competencies.map((c) => ({
            id: c.id,
            userId: this.userId,
            learningPathId: learningPath.id,
            code: c.code,
            title: c.title,
            description: c.description,
            status: c.status,
            confidenceScore: c.confidenceScore,
            lastEvaluatedAt: c.lastEvaluatedAt,
            dimensionScores: c.dimensionScores ?? null,
            independentDemonstrationsCount:
              c.independentDemonstrationsCount ?? 0,
            retentionFailureStreak: c.retentionFailureStreak ?? 0,
            lastTransitionReason: c.lastTransitionReason ?? null,
          }))
        );
      }

      if (assessments.length > 0) {
        await tx.insert(schema.assessments).values(
          assessments.map((a) => ({
            id: a.id,
            userId: this.userId,
            learningPathId: a.learningPathId,
            moduleId: a.moduleId,
            title: a.title,
            learningObjectives: a.learningObjectives,
            passThresholdPercent: a.passThresholdPercent,
            questions: a.questions,
          }))
        );
      }
    });
    return { ...learningPath, userId: this.userId };
  }

  async updateLearningPath(
    pathId: string,
    updater: (existing: LearningPath) => LearningPath
  ): Promise<LearningPath> {
    const db = getPgDb();
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.learningPaths)
        .where(
          and(
            eq(schema.learningPaths.id, pathId),
            eq(schema.learningPaths.userId, this.userId)
          )
        )
        .limit(1);
      if (!row) throw new Error(`Learning path ${pathId} not found`);

      const current: LearningPath = {
        id: row.id,
        userId: row.userId,
        goalId: row.goalId,
        title: row.title,
        subject: row.subject,
        overallObjective: row.overallObjective,
        startingProficiency: row.startingProficiency,
        desiredProficiency: row.desiredProficiency,
        suggestedDurationWeeks: row.suggestedDurationWeeks,
        status: row.status as LearningPath['status'],
        approvedAt: row.approvedAt,
        prerequisites: row.prerequisites as LearningPath['prerequisites'],
        completionCriteria: row.completionCriteria as string[],
        milestones: row.milestones as LearningPath['milestones'],
        projects: row.projects as LearningPath['projects'],
        expectedCoverage:
          (row.expectedCoverage as LearningPath['expectedCoverage']) ??
          undefined,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      };
      const updated = updater(current);
      const now = new Date();
      await tx
        .update(schema.learningPaths)
        .set({
          title: updated.title,
          overallObjective: updated.overallObjective,
          milestones: updated.milestones,
          status: updated.status,
          approvedAt: updated.approvedAt,
          updatedAt: now,
        })
        .where(
          and(
            eq(schema.learningPaths.id, pathId),
            eq(schema.learningPaths.userId, this.userId)
          )
        );
      return { ...updated, updatedAt: now.toISOString() };
    });
  }

  async deleteLearningPath(pathId: string): Promise<void> {
    const db = getPgDb();
    await db
      .delete(schema.learningPaths)
      .where(
        and(
          eq(schema.learningPaths.id, pathId),
          eq(schema.learningPaths.userId, this.userId)
        )
      );
  }

  async saveGeneratedLesson(
    pathId: string,
    moduleId: string,
    lessonId: string,
    lessonData: LearningPath['milestones'][0]['modules'][0]['lessons'][0]
  ): Promise<void> {
    await this.updateLearningPath(pathId, (existing) => ({
      ...existing,
      milestones: existing.milestones.map((ms) => ({
        ...ms,
        modules: ms.modules.map((m) =>
          m.id === moduleId
            ? {
                ...m,
                lessons: m.lessons.map((l) =>
                  l.id === lessonId ? lessonData : l
                ),
              }
            : m
        ),
      })),
    }));
  }

  async toggleLessonComplete(
    learningPathId: string,
    lessonId: string,
    completed: boolean,
    timeSpentMinutes = 25
  ): Promise<LearnerProgressRecord> {
    const db = getPgDb();
    const now = new Date().toISOString();
    const record: LearnerProgressRecord = {
      id: `prog-${this.userId}-${lessonId}`,
      userId: this.userId,
      learningPathId,
      lessonId,
      completed,
      completedAt: completed ? now : null,
      lastStudiedAt: now,
      timeSpentMinutes,
    };

    await db
      .insert(schema.progressRecords)
      .values(record)
      .onConflictDoUpdate({
        target: schema.progressRecords.id,
        set: {
          completed,
          completedAt: completed ? now : null,
          lastStudiedAt: now,
          timeSpentMinutes,
        },
      });

    if (completed) {
      const [lpRow] = await db
        .select()
        .from(schema.learningPaths)
        .where(
          and(
            eq(schema.learningPaths.id, learningPathId),
            eq(schema.learningPaths.userId, this.userId)
          )
        )
        .limit(1);
      if (lpRow) {
        const milestones = lpRow.milestones as LearningPath['milestones'];
        const touchedCompIds = new Set<string>();
        for (const ms of milestones) {
          for (const mod of ms.modules) {
            if (mod.lessons.some((l) => l.id === lessonId)) {
              for (const cid of mod.competencyIds) touchedCompIds.add(cid);
            }
          }
        }
        for (const cid of touchedCompIds) {
          const [compRow] = await db
            .select()
            .from(schema.competencies)
            .where(
              and(
                eq(schema.competencies.id, cid),
                eq(schema.competencies.userId, this.userId)
              )
            )
            .limit(1);
          if (compRow) {
            const compObj: Competency = {
              id: compRow.id,
              learningPathId: compRow.learningPathId,
              code: compRow.code,
              title: compRow.title,
              description: compRow.description,
              status: compRow.status as Competency['status'],
              confidenceScore: compRow.confidenceScore,
              lastEvaluatedAt: compRow.lastEvaluatedAt,
              dimensionScores:
                (compRow.dimensionScores as Competency['dimensionScores']) ??
                undefined,
              independentDemonstrationsCount:
                compRow.independentDemonstrationsCount,
              retentionFailureStreak: compRow.retentionFailureStreak,
            };
            const decision = evaluateCompetencyTransition(compObj, {
              sourceType: 'lesson_completed',
              score: 40,
              assisted: false,
              passed: true,
            });
            await db
              .update(schema.competencies)
              .set({
                status: decision.newStatus,
                confidenceScore: decision.confidenceScore,
                dimensionScores: decision.dimensionScores,
                lastTransitionReason: decision.decisionReason,
                lastEvaluatedAt: now,
              })
              .where(eq(schema.competencies.id, cid));
          }
        }
        await this.ensureReviewSchedules();
      }
    }
    return record;
  }

  async toggleBookmark(input: {
    learningPathId: string;
    moduleId: string;
    lessonId: string;
    lessonTitle: string;
    note?: string;
  }): Promise<{ bookmarked: boolean; bookmarks: Bookmark[] }> {
    const db = getPgDb();
    const existing = await db
      .select()
      .from(schema.bookmarks)
      .where(
        and(
          eq(schema.bookmarks.userId, this.userId),
          eq(schema.bookmarks.lessonId, input.lessonId)
        )
      );

    let bookmarked = false;
    if (existing.length > 0) {
      await db
        .delete(schema.bookmarks)
        .where(
          and(
            eq(schema.bookmarks.userId, this.userId),
            eq(schema.bookmarks.lessonId, input.lessonId)
          )
        );
    } else {
      await db.insert(schema.bookmarks).values({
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

    const all = await db
      .select()
      .from(schema.bookmarks)
      .where(eq(schema.bookmarks.userId, this.userId));
    return {
      bookmarked,
      bookmarks: all.map((b) => ({ ...b })),
    };
  }

  async saveAssessment(assessment: Assessment): Promise<Assessment> {
    const db = getPgDb();
    await db
      .insert(schema.assessments)
      .values({
        id: assessment.id,
        userId: this.userId,
        learningPathId: assessment.learningPathId,
        moduleId: assessment.moduleId,
        title: assessment.title,
        learningObjectives: assessment.learningObjectives,
        passThresholdPercent: assessment.passThresholdPercent,
        questions: assessment.questions,
      })
      .onConflictDoUpdate({
        target: schema.assessments.id,
        set: {
          title: assessment.title,
          questions: assessment.questions,
        },
      });
    return assessment;
  }

  async recordAssessmentResult(
    result: AssessmentResult,
    newGaps: KnowledgeGap[]
  ): Promise<AssessmentResult> {
    const db = getPgDb();
    await db.transaction(async (tx) => {
      await tx.insert(schema.assessmentResults).values({
        id: result.id,
        attemptId: result.attemptId,
        userId: this.userId,
        assessmentId: result.assessmentId,
        learningPathId: result.learningPathId,
        moduleId: result.moduleId,
        scorePercent: result.scorePercent,
        passed: result.passed,
        assisted: result.assisted,
        questionEvaluations: result.questionEvaluations,
        conceptualUnderstandingScore: result.conceptualUnderstandingScore,
        practicalImplementationScore: result.practicalImplementationScore,
        explanationClarityScore: result.explanationClarityScore,
        remediationRecommendations: result.remediationRecommendations,
        knowledgeGapsIdentified: result.knowledgeGapsIdentified,
        evaluatedAt: result.evaluatedAt,
      });

      for (const gap of newGaps) {
        await tx.insert(schema.knowledgeGaps).values({
          id: gap.id,
          userId: this.userId,
          learningPathId: gap.learningPathId,
          competencyId: gap.competencyId ?? null,
          topic: gap.topic,
          description: gap.description,
          severity: gap.severity,
          recommendedAction: gap.recommendedAction,
          resolved: gap.resolved,
          createdAt: gap.createdAt,
        });
      }
    });
    return { ...result, userId: this.userId };
  }

  async resolveKnowledgeGap(
    gapId: string,
    resolved: boolean
  ): Promise<KnowledgeGap[]> {
    const db = getPgDb();
    await db
      .update(schema.knowledgeGaps)
      .set({ resolved })
      .where(
        and(
          eq(schema.knowledgeGaps.id, gapId),
          eq(schema.knowledgeGaps.userId, this.userId)
        )
      );
    const rows = await db
      .select()
      .from(schema.knowledgeGaps)
      .where(eq(schema.knowledgeGaps.userId, this.userId));
    return rows.map((g) => ({
      id: g.id,
      userId: g.userId,
      learningPathId: g.learningPathId,
      competencyId: g.competencyId ?? undefined,
      topic: g.topic,
      description: g.description,
      severity: g.severity as KnowledgeGap['severity'],
      recommendedAction: g.recommendedAction,
      resolved: g.resolved,
      createdAt: g.createdAt,
    }));
  }

  async addKnowledgeGap(gap: KnowledgeGap): Promise<KnowledgeGap> {
    const db = getPgDb();
    await db.insert(schema.knowledgeGaps).values({
      id: gap.id,
      userId: this.userId,
      learningPathId: gap.learningPathId,
      competencyId: gap.competencyId ?? null,
      topic: gap.topic,
      description: gap.description,
      severity: gap.severity,
      recommendedAction: gap.recommendedAction,
      resolved: gap.resolved,
      createdAt: gap.createdAt,
    });
    return { ...gap, userId: this.userId };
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
    const db = getPgDb();
    const now = new Date().toISOString();
    const convId = conversationMeta.id ?? `conv-${Date.now()}`;
    const existing = conversationMeta.id
      ? await db
          .select()
          .from(schema.aiConversations)
          .where(
            and(
              eq(schema.aiConversations.id, conversationMeta.id),
              eq(schema.aiConversations.userId, this.userId)
            )
          )
      : [];

    const prevMsgs =
      (existing[0]?.messages as AIConversationMessage[] | undefined) ?? [];
    const nextMsgs: AIConversationMessage[] = [
      ...prevMsgs,
      ...messages.map((m) => ({ ...m, conversationId: convId })),
    ];

    if (existing.length === 0) {
      await db.insert(schema.aiConversations).values({
        id: convId,
        userId: this.userId,
        contextType: conversationMeta.contextType,
        learningPathId: conversationMeta.learningPathId ?? null,
        moduleId: conversationMeta.moduleId ?? null,
        lessonId: conversationMeta.lessonId ?? null,
        title: conversationMeta.title,
        messages: nextMsgs,
        createdAt: now,
        updatedAt: now,
      });
    } else {
      await db
        .update(schema.aiConversations)
        .set({ messages: nextMsgs, updatedAt: now })
        .where(
          and(
            eq(schema.aiConversations.id, convId),
            eq(schema.aiConversations.userId, this.userId)
          )
        );
    }

    return {
      id: convId,
      userId: this.userId,
      contextType: conversationMeta.contextType,
      learningPathId: conversationMeta.learningPathId,
      moduleId: conversationMeta.moduleId,
      lessonId: conversationMeta.lessonId,
      title: conversationMeta.title,
      messages: nextMsgs,
      createdAt: existing[0]?.createdAt ?? now,
      updatedAt: now,
    };
  }

  async ensureReviewSchedules(): Promise<ReviewSchedule[]> {
    const db = getPgDb();
    const [comps, existing] = await Promise.all([
      db
        .select()
        .from(schema.competencies)
        .where(eq(schema.competencies.userId, this.userId)),
      db
        .select()
        .from(schema.reviewSchedules)
        .where(eq(schema.reviewSchedules.userId, this.userId)),
    ]);

    const existingSet = new Set(existing.map((s) => s.competencyId));
    for (const c of comps) {
      if (
        c.status !== 'not_started' &&
        c.status !== 'attempted' &&
        !existingSet.has(c.id)
      ) {
        const sched = buildInitialScheduleForCompetency({
          userId: this.userId,
          competency: {
            id: c.id,
            learningPathId: c.learningPathId,
            code: c.code,
            title: c.title,
            description: c.description,
            status: c.status as Competency['status'],
            confidenceScore: c.confidenceScore,
            lastEvaluatedAt: c.lastEvaluatedAt,
          },
        });
        await db.insert(schema.reviewSchedules).values({
          ...sched,
          easeFactor: String(sched.easeFactor),
          moduleId: sched.moduleId ?? null,
        });
      }
    }

    const updated = await db
      .select()
      .from(schema.reviewSchedules)
      .where(eq(schema.reviewSchedules.userId, this.userId));
    return updated.map((s) => ({
      ...s,
      moduleId: s.moduleId ?? undefined,
      easeFactor: Number(s.easeFactor),
      preferredFormat: s.preferredFormat as ReviewFormat,
    }));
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
    const db = getPgDb();
    return db.transaction(async (tx) => {
      const [schedRow] = await tx
        .select()
        .from(schema.reviewSchedules)
        .where(
          and(
            eq(schema.reviewSchedules.id, input.scheduleId),
            eq(schema.reviewSchedules.userId, this.userId)
          )
        )
        .limit(1);
      if (!schedRow) {
        throw new Error(`Review schedule ${input.scheduleId} not found`);
      }

      const [compRow] = await tx
        .select()
        .from(schema.competencies)
        .where(
          and(
            eq(schema.competencies.id, schedRow.competencyId),
            eq(schema.competencies.userId, this.userId)
          )
        )
        .limit(1);
      if (!compRow) {
        throw new Error(`Competency ${schedRow.competencyId} not found`);
      }

      const competency: Competency = {
        id: compRow.id,
        learningPathId: compRow.learningPathId,
        code: compRow.code,
        title: compRow.title,
        description: compRow.description,
        status: compRow.status as Competency['status'],
        confidenceScore: compRow.confidenceScore,
        lastEvaluatedAt: compRow.lastEvaluatedAt,
        dimensionScores:
          (compRow.dimensionScores as Competency['dimensionScores']) ?? undefined,
        independentDemonstrationsCount: compRow.independentDemonstrationsCount,
        retentionFailureStreak: compRow.retentionFailureStreak,
      };

      const schedule: ReviewSchedule = {
        id: schedRow.id,
        userId: schedRow.userId,
        learningPathId: schedRow.learningPathId,
        moduleId: schedRow.moduleId ?? undefined,
        competencyId: schedRow.competencyId,
        competencyCode: schedRow.competencyCode,
        competencyTitle: schedRow.competencyTitle,
        intervalDays: schedRow.intervalDays,
        easeFactor: Number(schedRow.easeFactor),
        repetitions: schedRow.repetitions,
        retentionFailureCount: schedRow.retentionFailureCount,
        lastReviewedAt: schedRow.lastReviewedAt,
        nextDueAt: schedRow.nextDueAt,
        lastScore: schedRow.lastScore,
        preferredFormat: schedRow.preferredFormat as ReviewFormat,
        createdAt: schedRow.createdAt,
        updatedAt: schedRow.updatedAt,
      };

      const now = new Date().toISOString();
      const decision = evaluateCompetencyTransition(competency, {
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

      competency.status = decision.newStatus;
      competency.confidenceScore = decision.confidenceScore;
      competency.dimensionScores = decision.dimensionScores;
      competency.independentDemonstrationsCount =
        decision.independentDemonstrationsCount;
      competency.retentionFailureStreak = decision.retentionFailureStreak;
      competency.lastTransitionReason = decision.decisionReason;
      competency.lastEvaluatedAt = now;

      await tx
        .update(schema.competencies)
        .set({
          status: competency.status,
          confidenceScore: competency.confidenceScore,
          dimensionScores: competency.dimensionScores,
          independentDemonstrationsCount:
            competency.independentDemonstrationsCount ?? 0,
          retentionFailureStreak: competency.retentionFailureStreak ?? 0,
          lastTransitionReason: competency.lastTransitionReason,
          lastEvaluatedAt: now,
        })
        .where(eq(schema.competencies.id, competency.id));

      const { nextSchedule } = computeNextReviewSchedule({
        schedule,
        competency,
        scorePercent: input.scorePercent,
        passed: input.passed,
        assisted: input.assisted,
        nowIso: now,
      });

      await tx
        .update(schema.reviewSchedules)
        .set({
          intervalDays: nextSchedule.intervalDays,
          easeFactor: String(nextSchedule.easeFactor),
          repetitions: nextSchedule.repetitions,
          retentionFailureCount: nextSchedule.retentionFailureCount,
          lastReviewedAt: nextSchedule.lastReviewedAt,
          nextDueAt: nextSchedule.nextDueAt,
          lastScore: nextSchedule.lastScore,
          preferredFormat: nextSchedule.preferredFormat,
          updatedAt: now,
        })
        .where(eq(schema.reviewSchedules.id, schedule.id));

      const attempt: ReviewAttempt = {
        id: `revatt-${Date.now()}`,
        scheduleId: schedule.id,
        userId: this.userId,
        competencyId: competency.id,
        learningPathId: competency.learningPathId,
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
      await tx.insert(schema.reviewAttempts).values(attempt);

      const evidence: CompetencyEvidence = {
        id: `ev-rev-${Date.now()}`,
        userId: this.userId,
        competencyId: competency.id,
        sourceType: 'retention_review',
        sourceId: attempt.id,
        verificationType: 'ai_rubric',
        assisted: input.assisted,
        summary: `[${competency.code}] Spaced repetition scored ${input.scorePercent}%`,
        score: input.scorePercent,
        dimension: 'knowledge_retention',
        passed: input.passed,
        resultingStatus: decision.newStatus,
        decisionReason: decision.decisionReason,
        createdAt: now,
      };
      await tx.insert(schema.competencyEvidence).values({
        id: evidence.id,
        userId: this.userId,
        competencyId: competency.id,
        sourceType: evidence.sourceType,
        sourceId: evidence.sourceId,
        verificationType: evidence.verificationType,
        assisted: evidence.assisted,
        summary: evidence.summary,
        score: evidence.score,
        dimension: evidence.dimension ?? null,
        passed: evidence.passed ?? null,
        resultingStatus: evidence.resultingStatus ?? null,
        decisionReason: evidence.decisionReason ?? null,
      });

      let gapCreated: KnowledgeGap | undefined;
      if (decision.flagKnowledgeGap) {
        gapCreated = {
          id: `gap-ret-${Date.now()}`,
          userId: this.userId,
          learningPathId: competency.learningPathId,
          competencyId: competency.id,
          topic: `${competency.title} Retention Slippage`,
          description: decision.decisionReason,
          severity:
            competency.retentionFailureStreak &&
            competency.retentionFailureStreak >= 2
              ? 'high'
              : 'medium',
          recommendedAction: `Revisit core invariants for ${competency.title} and pass an applied retention check independently.`,
          resolved: false,
          createdAt: now,
        };
        await tx.insert(schema.knowledgeGaps).values({
          id: gapCreated.id,
          userId: this.userId,
          learningPathId: gapCreated.learningPathId,
          competencyId: gapCreated.competencyId ?? null,
          topic: gapCreated.topic,
          description: gapCreated.description,
          severity: gapCreated.severity,
          recommendedAction: gapCreated.recommendedAction,
          resolved: false,
          createdAt: now,
        });
      }

      return { schedule: nextSchedule, attempt, competency, evidence, gapCreated };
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
    const db = getPgDb();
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
    let updatedComp: Competency | undefined;

    await db.transaction(async (tx) => {
      if (
        input.competencyId &&
        input.executionResult.status !== 'unavailable_runtime' &&
        input.executionResult.totalTests > 0
      ) {
        const [compRow] = await tx
          .select()
          .from(schema.competencies)
          .where(
            and(
              eq(schema.competencies.id, input.competencyId),
              eq(schema.competencies.userId, this.userId)
            )
          )
          .limit(1);
        if (compRow) {
          const targetComp: Competency = {
            id: compRow.id,
            learningPathId: compRow.learningPathId,
            code: compRow.code,
            title: compRow.title,
            description: compRow.description,
            status: compRow.status as Competency['status'],
            confidenceScore: compRow.confidenceScore,
            lastEvaluatedAt: compRow.lastEvaluatedAt,
            dimensionScores:
              (compRow.dimensionScores as Competency['dimensionScores']) ??
              undefined,
            independentDemonstrationsCount:
              compRow.independentDemonstrationsCount,
            retentionFailureStreak: compRow.retentionFailureStreak,
          };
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
          updatedComp = targetComp;

          await tx
            .update(schema.competencies)
            .set({
              status: targetComp.status,
              confidenceScore: targetComp.confidenceScore,
              dimensionScores: targetComp.dimensionScores,
              independentDemonstrationsCount:
                targetComp.independentDemonstrationsCount ?? 0,
              retentionFailureStreak: targetComp.retentionFailureStreak ?? 0,
              lastTransitionReason: targetComp.lastTransitionReason,
              lastEvaluatedAt: now,
            })
            .where(eq(schema.competencies.id, targetComp.id));

          evidence = {
            id: `ev-lab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            userId: this.userId,
            competencyId: targetComp.id,
            sourceType: 'practical_lab',
            sourceId: submission.id,
            verificationType: 'sandbox_execution',
            assisted: false,
            summary: `[${targetComp.code}] Practical lab "${input.exerciseTitle}" (${input.language}): ${input.executionResult.passedTests}/${input.executionResult.totalTests} tests passed (${input.executionResult.status}).`,
            score: testScore,
            dimension: 'practical_implementation',
            passed: input.executionResult.passed,
            resultingStatus: decision.newStatus,
            decisionReason: decision.decisionReason,
            createdAt: now,
          };
          submission.competencyEvidenceId = evidence.id;

          await tx.insert(schema.competencyEvidence).values({
            id: evidence.id,
            userId: this.userId,
            competencyId: targetComp.id,
            sourceType: evidence.sourceType,
            sourceId: evidence.sourceId,
            verificationType: evidence.verificationType,
            assisted: evidence.assisted,
            summary: evidence.summary,
            score: evidence.score,
            dimension: evidence.dimension ?? null,
            passed: evidence.passed ?? null,
            resultingStatus: evidence.resultingStatus ?? null,
            decisionReason: evidence.decisionReason ?? null,
          });
        }
      }

      await tx.insert(schema.labSubmissions).values({
        id: submission.id,
        userId: this.userId,
        exerciseId: submission.exerciseId,
        exerciseTitle: submission.exerciseTitle,
        learningPathId: submission.learningPathId ?? null,
        competencyId: submission.competencyId ?? null,
        language: submission.language,
        files: submission.files,
        executionResult: submission.executionResult,
        aiAdvisoryReview: submission.aiAdvisoryReview ?? null,
        competencyEvidenceId: submission.competencyEvidenceId ?? null,
        submittedAt: now,
      });

      await tx.insert(schema.labExecutionResults).values({
        id: input.executionResult.id,
        submissionId: submission.id,
        userId: this.userId,
        language: input.executionResult.language,
        status: input.executionResult.status,
        passed: input.executionResult.passed,
        passedTests: input.executionResult.passedTests,
        totalTests: input.executionResult.totalTests,
        testResults: input.executionResult.testResults,
        stdout: input.executionResult.stdout,
        stderr: input.executionResult.stderr,
        durationMs: input.executionResult.durationMs,
        timedOut: input.executionResult.timedOut,
        blockedReason: input.executionResult.blockedReason ?? null,
        sandboxIsolation: input.executionResult.sandboxIsolation,
        executedAt: now,
      });
    });

    if (updatedComp) {
      await this.ensureReviewSchedules();
    }

    return { submission, evidence, competency: updatedComp };
  }

  async attachLabAdvisoryReview(submissionId: string, reviewText: string) {
    const db = getPgDb();
    const [updated] = await db
      .update(schema.labSubmissions)
      .set({ aiAdvisoryReview: reviewText })
      .where(
        and(
          eq(schema.labSubmissions.id, submissionId),
          eq(schema.labSubmissions.userId, this.userId)
        )
      )
      .returning();
    if (!updated) return undefined;
    return {
      id: updated.id,
      userId: updated.userId,
      exerciseId: updated.exerciseId,
      exerciseTitle: updated.exerciseTitle,
      learningPathId: updated.learningPathId ?? undefined,
      competencyId: updated.competencyId ?? undefined,
      language: updated.language as LabLanguage,
      files: updated.files as LabFile[],
      executionResult: updated.executionResult as LabExecutionResult,
      aiAdvisoryReview: updated.aiAdvisoryReview ?? undefined,
      submittedAt: updated.submittedAt,
    };
  }

  async upsertReferenceChunks(
    chunks: ReferenceDocumentChunk[]
  ): Promise<ReferenceDocumentChunk[]> {
    const db = getPgDb();
    for (const ch of chunks) {
      const validVector =
        Array.isArray(ch.embeddingVector) &&
        ch.embeddingVector.length === VECTOR_DIMENSIONS &&
        ch.embeddingVector.every((v) => typeof v === 'number' && Number.isFinite(v))
          ? ch.embeddingVector
          : null;

      await db
        .insert(schema.referenceDocumentChunks)
        .values({
          id: ch.id,
          technology: ch.technology,
          subject: ch.subject ?? null,
          title: ch.title,
          section: ch.section,
          sourceUrl: ch.sourceUrl,
          versionOrDate: ch.versionOrDate,
          content: ch.content,
          embeddingModel: ch.embeddingModel ?? null,
          embeddingDimensions:
            ch.embeddingDimensions ?? (validVector ? VECTOR_DIMENSIONS : null),
          embeddingVector: validVector,
          embedding: validVector,
        })
        .onConflictDoUpdate({
          target: schema.referenceDocumentChunks.id,
          set: {
            technology: ch.technology,
            subject: ch.subject ?? null,
            title: ch.title,
            section: ch.section,
            content: ch.content,
            embeddingModel: ch.embeddingModel ?? null,
            embeddingDimensions:
              ch.embeddingDimensions ?? (validVector ? VECTOR_DIMENSIONS : null),
            embeddingVector: validVector,
            embedding: validVector,
          },
        });
    }
    return chunks;
  }

  async searchReferenceChunksDetailed(params: {
    technology?: string;
    subject?: string;
    query: string;
    queryEmbedding?: number[];
    allowKeywordFallback?: boolean;
    limit?: number;
  }): Promise<{
    mode: 'pgvector_cosine' | 'sql_lexical_fallback' | 'unavailable_embedding';
    chunks: ReferenceDocumentChunk[];
  }> {
    const pool = getPgPool();

    if (params.queryEmbedding && params.queryEmbedding.length > 0) {
      const spec = buildVectorSearchQuerySpec({
        queryEmbedding: params.queryEmbedding,
        technology: params.technology,
        subject: params.subject,
        limit: params.limit,
      });
      const res = await pool.query<PgReferenceChunkRow>(spec.sql, spec.params);
      return {
        mode: 'pgvector_cosine',
        chunks: res.rows.map(mapPgChunkRow),
      };
    }

    const useFallback =
      params.allowKeywordFallback ??
      process.env.ALLOW_KEYWORD_FALLBACK === 'true';
    if (useFallback) {
      const spec = buildLexicalFallbackQuerySpec({
        query: params.query,
        technology: params.technology,
        subject: params.subject,
        limit: params.limit,
      });
      const res = await pool.query<PgReferenceChunkRow>(spec.sql, spec.params);
      return {
        mode: 'sql_lexical_fallback',
        chunks: res.rows.map(mapPgChunkRow),
      };
    }

    return {
      mode: 'unavailable_embedding',
      chunks: [],
    };
  }

  async searchReferenceChunks(params: {
    technology?: string;
    subject?: string;
    query: string;
    queryEmbedding?: number[];
    allowKeywordFallback?: boolean;
    limit?: number;
  }): Promise<ReferenceDocumentChunk[]> {
    const res = await this.searchReferenceChunksDetailed(params);
    return res.chunks;
  }

  async resetToSeed(): Promise<WorkspaceSnapshot> {
    const db = getPgDb();
    await db.delete(schema.users).where(eq(schema.users.id, this.userId));
    await this.ensureSeededForUser();
    return this.getSnapshot();
  }
}

export interface PgReferenceChunkRow {
  id: string;
  technology: string;
  subject: string | null;
  title: string;
  section: string;
  source_url: string;
  version_or_date: string;
  content: string;
  embedding_model: string | null;
  embedding_dimensions: number | null;
  embedding_vector: number[] | null;
  created_at: Date | string;
  similarity_score?: number | string | null;
}

function mapPgChunkRow(r: PgReferenceChunkRow): ReferenceDocumentChunk {
  return {
    id: r.id,
    technology: r.technology,
    subject: r.subject ?? undefined,
    title: r.title,
    section: r.section,
    sourceUrl: r.source_url,
    versionOrDate: r.version_or_date,
    content: r.content,
    embeddingModel: r.embedding_model,
    embeddingDimensions: r.embedding_dimensions,
    embeddingVector: r.embedding_vector,
    similarityScore:
      r.similarity_score !== undefined && r.similarity_score !== null
        ? Number(r.similarity_score)
        : undefined,
    createdAt:
      r.created_at instanceof Date
        ? r.created_at.toISOString()
        : String(r.created_at),
  };
}

/**
 * Builds a strictly parameterized PostgreSQL + pgvector cosine distance query
 * using `<=>` ordering and optional technology / subject predicates.
 */
export function buildVectorSearchQuerySpec(params: {
  queryEmbedding: number[];
  technology?: string;
  subject?: string;
  limit?: number;
}): { sql: string; params: unknown[] } {
  const vectorLiteral = formatVectorLiteral(
    params.queryEmbedding,
    VECTOR_DIMENSIONS
  );
  const queryParams: unknown[] = [vectorLiteral];
  const conditions: string[] = ['embedding IS NOT NULL'];

  if (params.technology?.trim()) {
    queryParams.push(params.technology.trim());
    conditions.push(`LOWER(technology) = LOWER($${queryParams.length})`);
  }
  if (params.subject?.trim()) {
    const sub = params.subject.trim();
    queryParams.push(sub);
    const exactIdx = queryParams.length;
    queryParams.push(`%${sub}%`);
    const likeIdx = queryParams.length;
    conditions.push(
      `(LOWER(COALESCE(subject, '')) = LOWER($${exactIdx}) OR title ILIKE $${likeIdx})`
    );
  }

  const limit = Math.max(1, Math.min(50, Math.floor(params.limit ?? 5)));
  queryParams.push(limit);
  const limitIdx = queryParams.length;

  const sql = `
SELECT
  id,
  technology,
  subject,
  title,
  section,
  source_url,
  version_or_date,
  content,
  embedding_model,
  embedding_dimensions,
  embedding_vector,
  created_at,
  1 - (embedding <=> $1::vector) AS similarity_score
FROM reference_document_chunks
WHERE ${conditions.join('\n  AND ')}
ORDER BY embedding <=> $1::vector ASC
LIMIT $${limitIdx};
`.trim();

  return { sql, params: queryParams };
}

/**
 * Explicit parameterized SQL lexical fallback used ONLY when embeddings are unavailable
 * and ALLOW_KEYWORD_FALLBACK is explicitly enabled. Never runs a full-table JS scan.
 */
export function buildLexicalFallbackQuerySpec(params: {
  query: string;
  technology?: string;
  subject?: string;
  limit?: number;
}): { sql: string; params: unknown[] } {
  const queryParams: unknown[] = [];
  const conditions: string[] = [];

  if (params.technology?.trim()) {
    queryParams.push(params.technology.trim());
    conditions.push(`LOWER(technology) = LOWER($${queryParams.length})`);
  }
  if (params.subject?.trim()) {
    const sub = params.subject.trim();
    queryParams.push(sub);
    const exactIdx = queryParams.length;
    queryParams.push(`%${sub}%`);
    const likeIdx = queryParams.length;
    conditions.push(
      `(LOWER(COALESCE(subject, '')) = LOWER($${exactIdx}) OR title ILIKE $${likeIdx})`
    );
  }

  const terms = params.query
    .toLowerCase()
    .split(/\W+/)
    .filter((t) => t.length >= 3)
    .slice(0, 8);

  if (terms.length > 0) {
    const termClauses = terms.map((term) => {
      queryParams.push(`%${term}%`);
      const idx = queryParams.length;
      return `(title ILIKE $${idx} OR section ILIKE $${idx} OR content ILIKE $${idx})`;
    });
    conditions.push(`(${termClauses.join(' OR ')})`);
  }

  const limit = Math.max(1, Math.min(50, Math.floor(params.limit ?? 5)));
  queryParams.push(limit);
  const limitIdx = queryParams.length;

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join('\n  AND ')}` : '';

  const sql = `
SELECT
  id,
  technology,
  subject,
  title,
  section,
  source_url,
  version_or_date,
  content,
  embedding_model,
  embedding_dimensions,
  embedding_vector,
  created_at,
  NULL::double precision AS similarity_score
FROM reference_document_chunks
${whereClause}
ORDER BY created_at DESC
LIMIT $${limitIdx};
`.trim();

  return { sql, params: queryParams };
}
