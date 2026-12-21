import { and, desc, eq, gte, inArray, or } from 'drizzle-orm';
import type {
  ActiveMisconceptionSummary,
  AdaptiveAssessmentSession,
  AdaptiveAssessmentStatus,
  AdaptiveAssessmentType,
  AIConversation,
  AIConversationMessage,
  AICostSource,
  AIProviderType,
  AIUsageDailySummary,
  AIUsageFundingSource,
  AIUsageQuotaConfig,
  AIUsageRecord,
  AIUsageStatus,
  AIUsageTaskType,
  PersonalByokSafetyLimits,
  Assessment,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  AssessmentItemFull,
  AssessmentResponseRecord,
  AssessmentResult,
  Bookmark,
  Competency,
  CompetencyEvidence,
  EnrichmentErrorCategory,
  EvidenceDimension,
  EvidenceMaturityLevel,
  EvidenceScopeHint,
  FreshnessStatus,
  HumanReviewActor,
  HumanReviewAuditEvent,
  HumanReviewAuditEventType,
  HumanReviewCompetencySummary,
  HumanReviewDecision,
  HumanReviewFilter,
  HumanReviewFlaggedItem,
  HumanReviewItemAdjustment,
  HumanReviewOriginalSnapshot,
  HumanReviewRecord,
  HumanReviewStatus,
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
  MisconceptionLifecycleStatus,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeAssistanceLevel,
  PracticeAttemptRecord,
  PracticeDifficulty,
  PracticeExerciseFull,
  PracticeMode,
  PracticeSession,
  PracticeSessionStatus,
  ProficiencyLevel,
  ReferenceDocumentChunk,
  RetentionRevisionAttemptRecord,
  RetentionRevisionSession,
  RetentionRevisionSessionMode,
  RetentionRevisionSessionStatus,
  RetentionRevisionSlot,
  ReviewAttempt,
  ReviewFormat,
  ReviewSchedule,
  TeachingActionType,
  TeachingInteractionEventType,
  TeachingInteractionLog,
  TransferStatus,
  WorkspaceSnapshot,
  ActiveTaskKind,
  AdaptiveSubjectFormat,
  HintLevel,
  PostRemediationVerificationState,
  TeachingStrategyId,
  TutoringHintEntry,
  TutoringSession,
  TutoringSessionStatus,
  TutoringStage,
  TutoringTurnEntry,
  TutoringVerificationTask,
  TutoringWorkedSolution,
} from '../../shared/types';
import { getPgDb, getPgPool, schema, VECTOR_DIMENSIONS, formatVectorLiteral } from '../../src/db/index.ts';
import {
  normalizeAIUsageFundingSource,
  normalizeAIUsageQuota,
  normalizePersonalByokSafetyLimits,
  normalizeUtcIsoTimestamp,
  resolvePlatformAIUsageLimits,
  type PlatformAIUsageLimitOverride,
} from '../ai/usageGuardrails';
import {
  buildBoundedTeachingInteractionLog,
  buildPersistedKnowledgeNodeProjection,
  checkProjectionWriteGuard,
  classifyAssessmentCompetencyProvenance,
  classifyLabEvidenceProvenance,
  classifyRetentionReviewProvenance,
  normalizeExplicitEvidenceProvenance,
  normalizePersistedMisconceptionRecord,
  ProjectionUpdateError,
  resolveCompetencyForEvidenceTarget,
  StaleKnowledgeNodeError,
} from '../adaptive/knowledgeProjectionService';
import { transitionMisconceptionRecord } from '../adaptive/knowledgeModel';
import { sanitizePracticeSessionForClient } from '../adaptive/practiceSelector';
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
import { findExerciseById } from '../labs/exercises';
import {
  computeLearnerGamification,
  type LearnerGamificationStats,
} from '../gamification/gamificationService';
import {
  buildRecommendations,
  evaluateCompetencyTransition,
} from '../../src/utils/progression';
import {
  buildInitialScheduleForCompetency,
  computeNextReviewSchedule,
} from '../../src/utils/retention';
import {
  ConcurrentSessionUpdateError,
  filterAndSortHumanReviews,
  normalizeBoundedAdaptiveAssessmentSession,
  normalizeBoundedAssessmentBlueprint,
  normalizeBoundedPracticeSession,
  normalizeBoundedRetentionRevisionSession,
  normalizeBoundedTutoringSession,
  type HumanReviewActionResult,
  type LearningRepository,
} from './repository';
import { createInitialWorkspaceState } from './seedData';

function parsePgTimestamp(iso?: string): Date {
  if (!iso) return new Date();
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms) : new Date();
}

function mapPgKnowledgeNodeRow(
  r: typeof schema.learnerKnowledgeNodes.$inferSelect
): PersistedKnowledgeNode {
  return {
    id: r.id,
    userId: r.userId,
    competencyId: r.competencyId,
    learningPathId: r.learningPathId,
    subject: r.subject ?? undefined,
    code: r.code,
    title: r.title,
    proficiency: r.proficiency as ProficiencyLevel,
    evidenceMaturity: r.evidenceMaturity as EvidenceMaturityLevel,
    transferStatus: r.transferStatus as TransferStatus,
    confidenceScore: r.confidenceScore,
    freshnessScale: Number(r.freshnessScale),
    freshnessStatus: r.freshnessStatus as FreshnessStatus,
    retentionFailureStreak: r.retentionFailureStreak,
    distinctRichUnaidedSessions: r.distinctRichUnaidedSessions,
    activeMisconceptionIds: r.activeMisconceptionIds ?? [],
    activeMisconceptionSummaries:
      (r.activeMisconceptionSummaries as ActiveMisconceptionSummary[]) ?? [],
    hasVerifiedRichUnaidedPass: r.hasVerifiedRichUnaidedPass,
    appliedConfidenceCap: r.appliedConfidenceCap,
    lastEvaluatedAt: r.lastEvaluatedAt,
    lastDemonstratedAt: r.lastDemonstratedAt,
    legacyStatusProjection: r.legacyStatusProjection as Competency['status'],
    projectionVersion: r.projectionVersion,
    lastInputTimestamp: r.lastInputTimestamp,
    projectedAt: r.projectedAt,
    updatedAt: r.updatedAt,
  };
}

function mapPgMisconceptionRow(
  r: typeof schema.misconceptionRecords.$inferSelect
): PersistedMisconceptionRecord {
  return normalizePersistedMisconceptionRecord({
    id: r.id,
    userId: r.userId,
    competencyId: r.competencyId,
    learningPathId: r.learningPathId ?? undefined,
    subject: r.subject ?? undefined,
    label: r.label,
    description: r.description,
    severity: r.severity as PersistedMisconceptionRecord['severity'],
    status: r.status as MisconceptionLifecycleStatus,
    lifecycleStage: r.lifecycleStage as MisconceptionLifecycleStage,
    occurrenceCount: r.occurrenceCount,
    sourceEvidenceId: r.sourceEvidenceId ?? null,
    detectedAt: r.detectedAt,
    lastUpdatedAt: r.lastUpdatedAt,
    resolvedAt: r.resolvedAt ?? null,
  });
}

function mapPgTeachingInteractionRow(
  r: typeof schema.teachingInteractionLogs.$inferSelect
): TeachingInteractionLog {
  return {
    id: r.id,
    userId: r.userId,
    competencyId: r.competencyId,
    learningPathId: r.learningPathId ?? undefined,
    sessionId: r.sessionId ?? undefined,
    eventType: r.eventType as TeachingInteractionEventType,
    activeTaskKind: (r.activeTaskKind as ActiveTaskKind) ?? undefined,
    postRemediationState:
      (r.postRemediationState as PostRemediationVerificationState) ?? undefined,
    ruleId: r.ruleId ?? undefined,
    action: (r.action as TeachingActionType) ?? undefined,
    misconceptionId: r.misconceptionId ?? undefined,
    evidenceId: r.evidenceId ?? undefined,
    reasonSummary: r.reasonSummary,
    occurredAt: r.occurredAt,
  };
}

function mapPgPracticeSessionRow(
  r: typeof schema.practiceSessions.$inferSelect
): PracticeSession {
  return {
    id: r.id,
    userId: r.userId,
    learningPathId: r.learningPathId,
    moduleId: r.moduleId,
    lessonId: r.lessonId,
    competencyId: r.competencyId,
    competencyCode: r.competencyCode,
    competencyTitle: r.competencyTitle,
    subject: r.subject,
    instructionalFormat: r.instructionalFormat as AdaptiveSubjectFormat,
    status: r.status as PracticeSessionStatus,
    currentMode: r.currentMode as PracticeMode,
    currentDifficulty: r.currentDifficulty as PracticeDifficulty,
    currentAssistanceLevel: r.currentAssistanceLevel as PracticeAssistanceLevel,
    currentHintIndex: r.currentHintIndex,
    workedSolutionRevealedForCurrent: r.workedSolutionRevealedForCurrent,
    currentExerciseSubmitted: r.currentExerciseSubmitted,
    currentExercise: (r.currentExercise as PracticeExerciseFull | null) ?? null,
    attempts: (r.attempts as PracticeAttemptRecord[]) ?? [],
    recentFingerprints: (r.recentFingerprints as string[]) ?? [],
    version: r.version,
    processedRequestIds: (r.processedRequestIds as string[]) ?? [],
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...(r.completedAt ? { completedAt: r.completedAt } : {}),
  };
}

function mapPgRetentionRevisionSessionRow(
  r: typeof schema.retentionRevisionSessions.$inferSelect
): RetentionRevisionSession {
  return normalizeBoundedRetentionRevisionSession({
    id: r.id,
    userId: r.userId,
    learningPathId: r.learningPathId,
    learningPathTitle: r.learningPathTitle,
    subject: r.subject,
    instructionalFormat: r.instructionalFormat as AdaptiveSubjectFormat,
    title: r.title,
    workflowMode: r.workflowMode as RetentionRevisionSessionMode,
    sessionCategory: 'ordinary_revision_exercise',
    status: r.status as RetentionRevisionSessionStatus,
    currentSlotIndex: r.currentSlotIndex,
    slots: (r.slots as RetentionRevisionSlot[]) ?? [],
    attempts: (r.attempts as RetentionRevisionAttemptRecord[]) ?? [],
    recentFingerprints: (r.recentFingerprints as string[]) ?? [],
    version: r.version,
    processedRequestIds: (r.processedRequestIds as string[]) ?? [],
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    ...(r.completedAt ? { completedAt: r.completedAt } : {}),
  });
}

function mapPgTutoringSessionRow(
  r: typeof schema.tutoringSessions.$inferSelect
): TutoringSession {
  return normalizeBoundedTutoringSession({
    id: r.id,
    userId: r.userId,
    learningPathId: r.learningPathId,
    moduleId: r.moduleId,
    lessonId: r.lessonId,
    competencyId: r.competencyId,
    competencyCode: r.competencyCode,
    competencyTitle: r.competencyTitle,
    learningObjective: r.learningObjective,
    subject: r.subject,
    instructionalFormat: r.instructionalFormat as AdaptiveSubjectFormat,
    selectedStrategyId: r.selectedStrategyId as TeachingStrategyId,
    stage: r.stage as TutoringStage,
    status: r.status as TutoringSessionStatus,
    currentHintLevel: r.currentHintLevel as HintLevel,
    maxHintLevelReached: r.maxHintLevelReached as HintLevel,
    substantialAssistanceUsed: r.substantialAssistanceUsed,
    currentQuestion: r.currentQuestion,
    learnerResponses: (r.learnerResponses as string[]) ?? [],
    hintsProvided: (r.hintsProvided as TutoringHintEntry[]) ?? [],
    misconceptionsIdentified: (r.misconceptionsIdentified as string[]) ?? [],
    turns: (r.turns as TutoringTurnEntry[]) ?? [],
    workedSolution: (r.workedSolution as TutoringWorkedSolution | null) ?? undefined,
    verificationTask: (r.verificationTask as TutoringVerificationTask | null) ?? undefined,
    attemptCount: r.attemptCount,
    maxAttemptsBeforeWorkedSolution: r.maxAttemptsBeforeWorkedSolution,
    verificationAttemptsCount: r.verificationAttemptsCount,
    version: r.version,
    processedRequestIds: (r.processedRequestIds as string[]) ?? [],
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    completedAt: r.completedAt ?? undefined,
  });
}

function mapPgAssessmentBlueprintRow(
  r: typeof schema.assessmentBlueprints.$inferSelect
): AssessmentBlueprint {
  const payload = r.blueprintPayload;
  return normalizeBoundedAssessmentBlueprint({
    ...payload,
    id: r.id,
    userId: r.userId,
    learningPathId: r.learningPathId,
    moduleId: r.moduleId ?? payload.moduleId,
    competencyId: r.competencyId ?? payload.competencyId,
    subject: r.subject,
    instructionalFormat: r.instructionalFormat as AdaptiveSubjectFormat,
    isProgrammingDomain: r.isProgrammingDomain,
    assessmentType: r.assessmentType as AdaptiveAssessmentType,
    title: r.title,
    purpose: r.purpose,
    scopeSummary: r.scopeSummary,
    totalItems: r.totalItems,
    estimatedMinutes: r.estimatedMinutes,
    createdAt: r.createdAt,
    validatedAt: r.validatedAt,
  });
}

function mapPgAdaptiveAssessmentSessionRow(
  r: typeof schema.adaptiveAssessmentSessions.$inferSelect
): AdaptiveAssessmentSession {
  return normalizeBoundedAdaptiveAssessmentSession({
    id: r.id,
    userId: r.userId,
    blueprintId: r.blueprintId,
    learningPathId: r.learningPathId,
    moduleId: r.moduleId ?? undefined,
    competencyId: r.competencyId ?? undefined,
    subject: r.subject,
    assessmentType: r.assessmentType as AdaptiveAssessmentType,
    title: r.title,
    status: r.status as AdaptiveAssessmentStatus,
    blueprint: r.blueprint,
    items: (r.items as AssessmentItemFull[]) ?? [],
    responses: (r.responses as Record<string, AssessmentResponseRecord>) ?? {},
    currentItemIndex: r.currentItemIndex,
    hintsUsedByItem: (r.hintsUsedByItem as Record<string, number>) ?? {},
    selfReportedAssisted: r.selfReportedAssisted,
    itemEvaluations:
      (r.itemEvaluations as AssessmentItemEvaluation[] | null) ?? undefined,
    report: (r.report as AssessmentEvaluationReport | null) ?? undefined,
    evidenceIdsRecorded: (r.evidenceIdsRecorded as string[]) ?? [],
    humanReviewId: r.humanReviewId ?? undefined,
    humanReviewStatus:
      (r.humanReviewStatus as HumanReviewStatus | null) ?? undefined,
    humanReviewDecision:
      (r.humanReviewDecision as HumanReviewDecision | null) ?? undefined,
    humanReviewedAt: r.humanReviewedAt ?? undefined,
    humanReviewedBy: r.humanReviewedBy ?? undefined,
    resubmissionRequested: r.resubmissionRequested ?? undefined,
    version: r.version,
    processedRequestIds: (r.processedRequestIds as string[]) ?? [],
    createdAt: r.createdAt,
    startedAt: r.startedAt ?? undefined,
    expiresAt: r.expiresAt ?? undefined,
    submittedAt: r.submittedAt ?? undefined,
    completedAt: r.completedAt ?? undefined,
    updatedAt: r.updatedAt,
  });
}

function mapPgHumanReviewRow(
  r: typeof schema.humanReviews.$inferSelect
): HumanReviewRecord {
  return normalizeHumanReviewRecord({
    id: r.id,
    assessmentSessionId: r.assessmentSessionId,
    blueprintId: r.blueprintId,
    learningPathId: r.learningPathId,
    learnerUserId: r.learnerUserId,
    learnerEmail: r.learnerEmail ?? undefined,
    learnerDisplayName: r.learnerDisplayName ?? undefined,
    subject: r.subject,
    assessmentType: r.assessmentType as AdaptiveAssessmentType,
    assessmentTitle: r.assessmentTitle,
    competencies: (r.competencies as HumanReviewCompetencySummary[]) ?? [],
    reviewReason: r.reviewReason,
    itemsRequiringReview:
      (r.itemsRequiringReview as HumanReviewFlaggedItem[]) ?? [],
    status: r.status as HumanReviewStatus,
    assignedReviewerId: r.assignedReviewerId ?? null,
    assignedReviewerEmail: r.assignedReviewerEmail ?? null,
    assignedReviewerDisplayName: r.assignedReviewerDisplayName ?? null,
    decision: (r.decision as HumanReviewDecision | null) ?? null,
    rationale: r.rationale ?? null,
    itemAdjustments:
      (r.itemAdjustments as HumanReviewItemAdjustment[] | null) ?? null,
    escalated: Boolean(r.escalated),
    escalatedByReviewerId: r.escalatedByReviewerId ?? null,
    escalationReason: r.escalationReason ?? null,
    resubmissionInstructions: r.resubmissionInstructions ?? null,
    evidenceIdsApplied: (r.evidenceIdsApplied as string[]) ?? [],
    originalItemEvaluations:
      (r.originalItemEvaluations as AssessmentItemEvaluation[]) ?? [],
    originalReport:
      (r.originalReport as AssessmentEvaluationReport | null) ?? null,
    version: r.version,
    processedRequestIds: (r.processedRequestIds as string[]) ?? [],
    createdAt: r.createdAt,
    claimedAt: r.claimedAt ?? null,
    reviewStartedAt: r.reviewStartedAt ?? null,
    escalatedAt: r.escalatedAt ?? null,
    resolvedAt: r.resolvedAt ?? null,
    dismissedAt: r.dismissedAt ?? null,
    cancelledAt: r.cancelledAt ?? null,
    updatedAt: r.updatedAt,
  });
}

function mapPgHumanReviewAuditEventRow(
  r: typeof schema.humanReviewAuditEvents.$inferSelect
): HumanReviewAuditEvent {
  return {
    id: r.id,
    reviewId: r.reviewId,
    assessmentSessionId: r.assessmentSessionId,
    learnerUserId: r.learnerUserId,
    actorUserId: r.actorUserId,
    actorEmail: r.actorEmail ?? undefined,
    actorRole: r.actorRole as HumanReviewAuditEvent['actorRole'],
    eventType: r.eventType as HumanReviewAuditEventType,
    fromStatus: (r.fromStatus as HumanReviewStatus | null) ?? null,
    toStatus: r.toStatus as HumanReviewStatus,
    decision: (r.decision as HumanReviewDecision | null) ?? null,
    rationale: r.rationale ?? null,
    originalEvaluationsSnapshot:
      (r.originalEvaluationsSnapshot as HumanReviewOriginalSnapshot | null) ??
      null,
    adjustmentDetails:
      (r.adjustmentDetails as HumanReviewItemAdjustment[] | null) ?? null,
    evidenceImpactSummary: r.evidenceImpactSummary ?? null,
    evidenceIdsApplied: (r.evidenceIdsApplied as string[]) ?? [],
    createdAt: r.createdAt,
  };
}

export type PgDbExecutor = Pick<
  ReturnType<typeof getPgDb>,
  'select' | 'insert' | 'update' | 'delete'
>;

export type PgDbClient = PgDbExecutor & {
  transaction<T>(fn: (tx: PgDbExecutor) => Promise<T>): Promise<T>;
};

/**
 * PostgreSQL + Drizzle ORM Repository implementation with transaction support,
 * strict per-user ownership scoping (`WHERE user_id = this.userId`), and
 * pgvector-ready reference chunk storage & retrieval.
 */
export class PostgresLearningRepository implements LearningRepository {
  constructor(
    private readonly userId: string,
    private readonly dbOverride?: PgDbClient
  ) {}

  private dbClient(): PgDbClient {
    return this.dbOverride ?? getPgDb();
  }

  private async ensureSeededForUser(): Promise<void> {
    const db = this.dbClient();
    const existingUsers = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, this.userId))
      .limit(1);

    if (existingUsers.length > 0) return;

    const seed = createInitialWorkspaceState({ id: this.userId });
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
    const db = this.dbClient();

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
      nodeRows,
      misconceptionRows,
      interactionRows,
      tutoringSessionRows,
      practiceSessionRows,
      assessmentBlueprintRows,
      adaptiveAssessmentSessionRows,
      retentionRevisionSessionRows,
      humanReviewRows,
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
      db
        .select()
        .from(schema.learnerKnowledgeNodes)
        .where(eq(schema.learnerKnowledgeNodes.userId, this.userId)),
      db
        .select()
        .from(schema.misconceptionRecords)
        .where(eq(schema.misconceptionRecords.userId, this.userId)),
      db
        .select()
        .from(schema.teachingInteractionLogs)
        .where(eq(schema.teachingInteractionLogs.userId, this.userId))
        .orderBy(desc(schema.teachingInteractionLogs.occurredAt))
        .limit(100),
      db
        .select()
        .from(schema.tutoringSessions)
        .where(eq(schema.tutoringSessions.userId, this.userId))
        .orderBy(desc(schema.tutoringSessions.updatedAt))
        .limit(30),
      db
        .select()
        .from(schema.practiceSessions)
        .where(eq(schema.practiceSessions.userId, this.userId))
        .orderBy(desc(schema.practiceSessions.updatedAt))
        .limit(30),
      db
        .select()
        .from(schema.assessmentBlueprints)
        .where(eq(schema.assessmentBlueprints.userId, this.userId))
        .orderBy(desc(schema.assessmentBlueprints.createdAt))
        .limit(30),
      db
        .select()
        .from(schema.adaptiveAssessmentSessions)
        .where(eq(schema.adaptiveAssessmentSessions.userId, this.userId))
        .orderBy(desc(schema.adaptiveAssessmentSessions.updatedAt))
        .limit(30),
      db
        .select()
        .from(schema.retentionRevisionSessions)
        .where(eq(schema.retentionRevisionSessions.userId, this.userId))
        .orderBy(desc(schema.retentionRevisionSessions.updatedAt))
        .limit(30),
      db
        .select()
        .from(schema.humanReviews)
        .where(eq(schema.humanReviews.learnerUserId, this.userId))
        .orderBy(desc(schema.humanReviews.updatedAt))
        .limit(30),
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
      evidenceScope: (e.evidenceScope as EvidenceScopeHint) ?? undefined,
      sessionId: e.sessionId ?? undefined,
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

    const baseSnapshot: WorkspaceSnapshot = {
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
      knowledgeNodes: nodeRows.map(mapPgKnowledgeNodeRow),
      misconceptions: misconceptionRows.map(mapPgMisconceptionRow),
      teachingInteractions: interactionRows.map(mapPgTeachingInteractionRow),
      tutoringSessions: tutoringSessionRows.map(mapPgTutoringSessionRow),
      practiceSessions: practiceSessionRows
        .map(mapPgPracticeSessionRow)
        .map(sanitizePracticeSessionForClient),
      assessmentBlueprints: assessmentBlueprintRows.map(
        mapPgAssessmentBlueprintRow
      ),
      adaptiveAssessmentSessions: adaptiveAssessmentSessionRows
        .map(mapPgAdaptiveAssessmentSessionRow)
        .map(sanitizeAssessmentSessionForClient),
      retentionRevisionSessions: retentionRevisionSessionRows
        .map(mapPgRetentionRevisionSessionRow)
        .map(sanitizeRetentionRevisionSessionForClient),
      recommendations,
      storageNotice: {
        engine: 'PostgreSQL + Drizzle ORM',
        postgresqlReady: true,
        message: 'PostgreSQL relational persistence active.',
      },
    };

    baseSnapshot.orchestratorPlan = buildAdaptiveLearningOrchestrationPlan(
      baseSnapshot,
      {
        humanReviews: humanReviewRows.map(mapPgHumanReviewRow),
      }
    );

    return baseSnapshot;
  }

  async updateProfile(patch: Partial<LearnerProfile>): Promise<LearnerProfile> {
    const db = this.dbClient();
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
    const db = this.dbClient();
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
    const db = this.dbClient();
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
    const db = this.dbClient();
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
    const db = this.dbClient();
    await db.transaction(async (tx) => {
      const compRows = await tx
        .select({ id: schema.competencies.id })
        .from(schema.competencies)
        .where(
          and(
            eq(schema.competencies.learningPathId, pathId),
            eq(schema.competencies.userId, this.userId)
          )
        );
      const removedCompIds = compRows.map((c) => c.id);

      await tx
        .delete(schema.assessmentResults)
        .where(
          and(
            eq(schema.assessmentResults.learningPathId, pathId),
            eq(schema.assessmentResults.userId, this.userId)
          )
        );
      await tx
        .delete(schema.knowledgeGaps)
        .where(
          and(
            eq(schema.knowledgeGaps.learningPathId, pathId),
            eq(schema.knowledgeGaps.userId, this.userId)
          )
        );
      await tx
        .delete(schema.bookmarks)
        .where(
          and(
            eq(schema.bookmarks.learningPathId, pathId),
            eq(schema.bookmarks.userId, this.userId)
          )
        );
      await tx
        .delete(schema.aiConversations)
        .where(
          and(
            eq(schema.aiConversations.learningPathId, pathId),
            eq(schema.aiConversations.userId, this.userId)
          )
        );
      await tx
        .delete(schema.reviewAttempts)
        .where(
          and(
            eq(schema.reviewAttempts.learningPathId, pathId),
            eq(schema.reviewAttempts.userId, this.userId)
          )
        );
      await tx
        .delete(schema.teachingInteractionLogs)
        .where(
          and(
            eq(schema.teachingInteractionLogs.userId, this.userId),
            removedCompIds.length > 0
              ? or(
                  eq(schema.teachingInteractionLogs.learningPathId, pathId),
                  inArray(
                    schema.teachingInteractionLogs.competencyId,
                    removedCompIds
                  )
                )
              : eq(schema.teachingInteractionLogs.learningPathId, pathId)
          )
        );
      await tx
        .delete(schema.tutoringSessions)
        .where(
          and(
            eq(schema.tutoringSessions.learningPathId, pathId),
            eq(schema.tutoringSessions.userId, this.userId)
          )
        );
      await tx
        .delete(schema.practiceSessions)
        .where(
          and(
            eq(schema.practiceSessions.learningPathId, pathId),
            eq(schema.practiceSessions.userId, this.userId)
          )
        );
      await tx
        .delete(schema.retentionRevisionSessions)
        .where(
          and(
            eq(schema.retentionRevisionSessions.learningPathId, pathId),
            eq(schema.retentionRevisionSessions.userId, this.userId)
          )
        );
      await tx
        .delete(schema.learningPaths)
        .where(
          and(
            eq(schema.learningPaths.id, pathId),
            eq(schema.learningPaths.userId, this.userId)
          )
        );
    });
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
    const db = this.dbClient();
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
    const db = this.dbClient();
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
    const db = this.dbClient();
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
    newGaps: KnowledgeGap[],
    options?: { sessionId?: string }
  ): Promise<AssessmentResult> {
    const db = this.dbClient();
    const now = result.evaluatedAt || new Date().toISOString();
    let updatedAnyComp = false;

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

      const [assessRow] = await tx
        .select()
        .from(schema.assessments)
        .where(
          and(
            eq(schema.assessments.id, result.assessmentId),
            eq(schema.assessments.userId, this.userId)
          )
        )
        .limit(1);

      const verifiedHighCompIds = new Set<string>();
      const assessedTopics = new Set<string>();

      if (assessRow) {
        const assessment: Assessment = {
          id: assessRow.id,
          learningPathId: assessRow.learningPathId,
          moduleId: assessRow.moduleId,
          title: assessRow.title,
          learningObjectives: assessRow.learningObjectives,
          passThresholdPercent: assessRow.passThresholdPercent,
          questions: assessRow.questions as Assessment['questions'],
          createdAt: assessRow.createdAt.toISOString(),
        };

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

        const compIds = [...compTotals.keys()];
        const compRows =
          compIds.length > 0
            ? await tx
                .select()
                .from(schema.competencies)
                .where(
                  and(
                    eq(schema.competencies.userId, this.userId),
                    inArray(schema.competencies.id, compIds)
                  )
                )
            : [];

        for (const [compId, totals] of compTotals.entries()) {
          const compRow = compRows.find((c) => c.id === compId);
          if (!compRow) continue;
          const comp: Competency = {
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
          updatedAnyComp = true;

          await tx
            .update(schema.competencies)
            .set({
              status: comp.status,
              confidenceScore: comp.confidenceScore,
              dimensionScores: comp.dimensionScores,
              independentDemonstrationsCount:
                comp.independentDemonstrationsCount ?? 0,
              retentionFailureStreak: comp.retentionFailureStreak ?? 0,
              lastTransitionReason: comp.lastTransitionReason,
              lastEvaluatedAt: now,
            })
            .where(eq(schema.competencies.id, comp.id));

          const ev: CompetencyEvidence = {
            id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            userId: this.userId,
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

          await tx.insert(schema.competencyEvidence).values({
            id: ev.id,
            userId: this.userId,
            competencyId: compId,
            sourceType: ev.sourceType,
            sourceId: ev.sourceId,
            verificationType: ev.verificationType,
            assisted: ev.assisted,
            summary: ev.summary,
            score: ev.score,
            dimension: ev.dimension ?? null,
            passed: ev.passed ?? null,
            resultingStatus: ev.resultingStatus ?? null,
            decisionReason: ev.decisionReason ?? null,
            evidenceScope: ev.evidenceScope ?? null,
            sessionId: ev.sessionId ?? null,
            createdAt: parsePgTimestamp(now),
          });

          await this.recomputeKnowledgeNodeInTx(tx, comp, { nowIso: now });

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
          await this.insertTeachingInteractionInTx(tx, log);
        }
      }

      if (result.passed && result.scorePercent >= 80 && !result.assisted) {
        const gapRows = await tx
          .select()
          .from(schema.knowledgeGaps)
          .where(
            and(
              eq(schema.knowledgeGaps.userId, this.userId),
              eq(schema.knowledgeGaps.learningPathId, result.learningPathId),
              eq(schema.knowledgeGaps.resolved, false)
            )
          );
        for (const gap of gapRows) {
          const shouldResolve =
            (gap.competencyId && verifiedHighCompIds.has(gap.competencyId)) ||
            (!gap.competencyId && assessedTopics.has(gap.topic.toLowerCase()));
          if (shouldResolve) {
            await tx
              .update(schema.knowledgeGaps)
              .set({ resolved: true })
              .where(eq(schema.knowledgeGaps.id, gap.id));
          }
        }
      }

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

      if (updatedAnyComp) {
        await this.ensureReviewSchedulesInTx(tx);
      }
    });

    return { ...result, userId: this.userId };
  }

  async resolveKnowledgeGap(
    gapId: string,
    resolved: boolean
  ): Promise<KnowledgeGap[]> {
    const db = this.dbClient();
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
    const db = this.dbClient();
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
    const db = this.dbClient();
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

  private async ensureReviewSchedulesInTx(
    db: PgDbExecutor,
    userIdOverride?: string
  ): Promise<ReviewSchedule[]> {
    const targetUserId = userIdOverride ?? this.userId;
    const comps = await db
      .select()
      .from(schema.competencies)
      .where(eq(schema.competencies.userId, targetUserId));
    const existing = await db
      .select()
      .from(schema.reviewSchedules)
      .where(eq(schema.reviewSchedules.userId, targetUserId));

    const existingSet = new Set(existing.map((s) => s.competencyId));
    for (const c of comps) {
      if (
        c.status !== 'not_started' &&
        c.status !== 'attempted' &&
        !existingSet.has(c.id)
      ) {
        const sched = buildInitialScheduleForCompetency({
          userId: targetUserId,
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
      .where(eq(schema.reviewSchedules.userId, targetUserId));
    return updated.map((s) => ({
      ...s,
      moduleId: s.moduleId ?? undefined,
      easeFactor: Number(s.easeFactor),
      preferredFormat: s.preferredFormat as ReviewFormat,
    }));
  }

  async ensureReviewSchedules(): Promise<ReviewSchedule[]> {
    return this.ensureReviewSchedulesInTx(this.dbClient());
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
    const db = this.dbClient();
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
      const provenance = classifyRetentionReviewProvenance({
        format: input.format,
        assisted: input.assisted,
        evidenceScope: input.evidenceScope,
        verificationType: input.verificationType,
      });

      const decision = evaluateCompetencyTransition(competency, {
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
        id: `revatt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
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
        id: `ev-rev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        userId: this.userId,
        competencyId: competency.id,
        sourceType: 'retention_review',
        sourceId: attempt.id,
        verificationType: provenance.verificationType,
        assisted: input.assisted,
        summary: `[${competency.code}] Spaced repetition scored ${input.scorePercent}%`,
        score: input.scorePercent,
        dimension: 'knowledge_retention',
        passed: input.passed,
        resultingStatus: decision.newStatus,
        decisionReason: decision.decisionReason,
        evidenceScope: provenance.evidenceScope,
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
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
        evidenceScope: evidence.evidenceScope ?? null,
        sessionId: evidence.sessionId ?? null,
        createdAt: parsePgTimestamp(now),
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

      const knowledgeNode = await this.recomputeKnowledgeNodeInTx(
        tx,
        competency,
        { nowIso: now }
      );
      await this.insertTeachingInteractionInTx(
        tx,
        buildBoundedTeachingInteractionLog({
          userId: this.userId,
          competencyId: competency.id,
          learningPathId: competency.learningPathId,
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
        competency,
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
  }) {
    const db = this.dbClient();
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
    let knowledgeNode: PersistedKnowledgeNode | undefined;

    await db.transaction(async (tx) => {
      const labProv = classifyLabEvidenceProvenance({
        exerciseId: input.exerciseId,
        isCuratedExercise: Boolean(findExerciseById(input.exerciseId)),
        competencyId: input.competencyId,
        executionResult: input.executionResult,
        assisted: input.assisted,
      });

      if (input.competencyId && labProv.shouldRecordEvidence) {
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
          }

          updatedComp = targetComp;

          evidence = {
            id: `ev-lab-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            userId: this.userId,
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
            evidenceScope: evidence.evidenceScope ?? null,
            sessionId: evidence.sessionId ?? null,
            createdAt: parsePgTimestamp(now),
          });

          knowledgeNode = await this.recomputeKnowledgeNodeInTx(
            tx,
            targetComp,
            { nowIso: now }
          );
          await this.insertTeachingInteractionInTx(
            tx,
            buildBoundedTeachingInteractionLog({
              userId: this.userId,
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

      if (updatedComp) {
        await this.ensureReviewSchedulesInTx(tx);
      }
    });

    return { submission, evidence, competency: updatedComp, knowledgeNode };
  }

  async attachLabAdvisoryReview(submissionId: string, reviewText: string) {
    const db = this.dbClient();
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
    const db = this.dbClient();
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

  private async upsertKnowledgeNodeInTx(
    tx: PgDbExecutor,
    node: PersistedKnowledgeNode,
    options?: { expectedVersion?: number; userIdOverride?: string }
  ): Promise<PersistedKnowledgeNode> {
    const targetUserId = options?.userIdOverride ?? this.userId;
    const [existingRow] = await tx
      .select()
      .from(schema.learnerKnowledgeNodes)
      .where(
        and(
          eq(schema.learnerKnowledgeNodes.userId, targetUserId),
          eq(schema.learnerKnowledgeNodes.competencyId, node.competencyId)
        )
      )
      .limit(1);

    const existing = existingRow ? mapPgKnowledgeNodeRow(existingRow) : null;
    const guard = checkProjectionWriteGuard(
      existing,
      node,
      options?.expectedVersion
    );
    if (!guard.allowed) {
      throw new StaleKnowledgeNodeError(guard.reason);
    }

    const nextVersion =
      existing && node.projectionVersion <= existing.projectionVersion
        ? existing.projectionVersion + 1
        : node.projectionVersion;
    const saved: PersistedKnowledgeNode = {
      ...node,
      userId: targetUserId,
      projectionVersion: nextVersion,
    };

    await tx
      .insert(schema.learnerKnowledgeNodes)
      .values({
        id: existing?.id ?? saved.id,
        userId: targetUserId,
        competencyId: saved.competencyId,
        learningPathId: saved.learningPathId,
        subject: saved.subject ?? null,
        code: saved.code,
        title: saved.title,
        proficiency: saved.proficiency,
        evidenceMaturity: saved.evidenceMaturity,
        transferStatus: saved.transferStatus,
        confidenceScore: saved.confidenceScore,
        freshnessScale: saved.freshnessScale,
        freshnessStatus: saved.freshnessStatus,
        retentionFailureStreak: saved.retentionFailureStreak,
        distinctRichUnaidedSessions: saved.distinctRichUnaidedSessions,
        activeMisconceptionIds: saved.activeMisconceptionIds,
        activeMisconceptionSummaries: saved.activeMisconceptionSummaries,
        hasVerifiedRichUnaidedPass: saved.hasVerifiedRichUnaidedPass,
        appliedConfidenceCap: saved.appliedConfidenceCap,
        lastEvaluatedAt: saved.lastEvaluatedAt,
        lastDemonstratedAt: saved.lastDemonstratedAt,
        legacyStatusProjection: saved.legacyStatusProjection,
        projectionVersion: saved.projectionVersion,
        lastInputTimestamp: saved.lastInputTimestamp,
        projectedAt: saved.projectedAt,
        updatedAt: saved.updatedAt,
      })
      .onConflictDoUpdate({
        target: [
          schema.learnerKnowledgeNodes.userId,
          schema.learnerKnowledgeNodes.competencyId,
        ],
        set: {
          subject: saved.subject ?? null,
          proficiency: saved.proficiency,
          evidenceMaturity: saved.evidenceMaturity,
          transferStatus: saved.transferStatus,
          confidenceScore: saved.confidenceScore,
          freshnessScale: saved.freshnessScale,
          freshnessStatus: saved.freshnessStatus,
          retentionFailureStreak: saved.retentionFailureStreak,
          distinctRichUnaidedSessions: saved.distinctRichUnaidedSessions,
          activeMisconceptionIds: saved.activeMisconceptionIds,
          activeMisconceptionSummaries: saved.activeMisconceptionSummaries,
          hasVerifiedRichUnaidedPass: saved.hasVerifiedRichUnaidedPass,
          appliedConfidenceCap: saved.appliedConfidenceCap,
          lastEvaluatedAt: saved.lastEvaluatedAt,
          lastDemonstratedAt: saved.lastDemonstratedAt,
          legacyStatusProjection: saved.legacyStatusProjection,
          projectionVersion: saved.projectionVersion,
          lastInputTimestamp: saved.lastInputTimestamp,
          projectedAt: saved.projectedAt,
          updatedAt: saved.updatedAt,
        },
      });

    return saved;
  }

  private async recomputeKnowledgeNodeInTx(
    tx: PgDbExecutor,
    competency: Competency,
    options?: { nowIso?: string; expectedVersion?: number; userIdOverride?: string }
  ): Promise<PersistedKnowledgeNode> {
    const targetUserId = options?.userIdOverride ?? this.userId;
    const evRows = await tx
      .select()
      .from(schema.competencyEvidence)
      .where(
        and(
          eq(schema.competencyEvidence.userId, targetUserId),
          eq(schema.competencyEvidence.competencyId, competency.id)
        )
      );
    const misRows = await tx
      .select()
      .from(schema.misconceptionRecords)
      .where(
        and(
          eq(schema.misconceptionRecords.userId, targetUserId),
          eq(schema.misconceptionRecords.competencyId, competency.id)
        )
      );
    const existingRows = await tx
      .select()
      .from(schema.learnerKnowledgeNodes)
      .where(
        and(
          eq(schema.learnerKnowledgeNodes.userId, targetUserId),
          eq(schema.learnerKnowledgeNodes.competencyId, competency.id)
        )
      )
      .limit(1);
    const pathRows = await tx
      .select({ subject: schema.learningPaths.subject })
      .from(schema.learningPaths)
      .where(
        and(
          eq(schema.learningPaths.id, competency.learningPathId),
          eq(schema.learningPaths.userId, targetUserId)
        )
      )
      .limit(1);

    const evidence: CompetencyEvidence[] = evRows.map((e) => ({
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
      evidenceScope: (e.evidenceScope as EvidenceScopeHint) ?? undefined,
      sessionId: e.sessionId ?? undefined,
      createdAt:
        e.createdAt instanceof Date
          ? e.createdAt.toISOString()
          : String(e.createdAt),
    }));

    const existingNode = existingRows[0]
      ? mapPgKnowledgeNodeRow(existingRows[0])
      : null;

    const projected = buildPersistedKnowledgeNodeProjection({
      userId: targetUserId,
      competency,
      subject: pathRows[0]?.subject,
      evidence,
      misconceptions: misRows.map(mapPgMisconceptionRow),
      nowIso: options?.nowIso ?? new Date().toISOString(),
      existingNode,
    });

    if (
      evidence.length > 0 ||
      misRows.length > 0 ||
      competency.status === 'mastered'
    ) {
      await tx
        .update(schema.competencies)
        .set({
          status: projected.legacyStatusProjection,
          confidenceScore: projected.confidenceScore,
          retentionFailureStreak: projected.retentionFailureStreak,
          ...(projected.lastEvaluatedAt
            ? { lastEvaluatedAt: projected.lastEvaluatedAt }
            : {}),
        })
        .where(
          and(
            eq(schema.competencies.id, competency.id),
            eq(schema.competencies.userId, targetUserId)
          )
        );
    }

    return this.upsertKnowledgeNodeInTx(tx, projected, options);
  }

  private async insertTeachingInteractionInTx(
    tx: PgDbExecutor,
    entry: TeachingInteractionLog,
    userIdOverride?: string
  ): Promise<void> {
    const targetUserId = userIdOverride ?? this.userId;
    await tx.insert(schema.teachingInteractionLogs).values({
      id: entry.id,
      userId: targetUserId,
      competencyId: entry.competencyId,
      learningPathId: entry.learningPathId ?? null,
      sessionId: entry.sessionId ?? null,
      eventType: entry.eventType,
      activeTaskKind: entry.activeTaskKind ?? null,
      postRemediationState: entry.postRemediationState ?? null,
      ruleId: entry.ruleId ?? null,
      action: entry.action ?? null,
      misconceptionId: entry.misconceptionId ?? null,
      evidenceId: entry.evidenceId ?? null,
      reasonSummary: entry.reasonSummary,
      occurredAt: entry.occurredAt,
    });
  }

  async getKnowledgeNode(
    competencyId: string
  ): Promise<PersistedKnowledgeNode | null> {
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.learnerKnowledgeNodes)
      .where(
        and(
          eq(schema.learnerKnowledgeNodes.userId, this.userId),
          eq(schema.learnerKnowledgeNodes.competencyId, competencyId)
        )
      )
      .limit(1);
    return rows[0] ? mapPgKnowledgeNodeRow(rows[0]) : null;
  }

  async listKnowledgeNodes(filter?: {
    learningPathId?: string;
    subject?: string;
  }): Promise<PersistedKnowledgeNode[]> {
    const db = this.dbClient();
    const conds = [eq(schema.learnerKnowledgeNodes.userId, this.userId)];
    if (filter?.learningPathId) {
      conds.push(
        eq(schema.learnerKnowledgeNodes.learningPathId, filter.learningPathId)
      );
    }
    if (filter?.subject) {
      conds.push(eq(schema.learnerKnowledgeNodes.subject, filter.subject));
    }
    const rows = await db
      .select()
      .from(schema.learnerKnowledgeNodes)
      .where(and(...conds));
    return rows.map(mapPgKnowledgeNodeRow);
  }

  async saveKnowledgeNode(
    node: PersistedKnowledgeNode,
    options?: { expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode> {
    const db = this.dbClient();
    return db.transaction((tx) =>
      this.upsertKnowledgeNodeInTx(tx, node, options)
    );
  }

  async recomputeKnowledgeNode(
    competencyId: string,
    options?: { nowIso?: string; expectedVersion?: number }
  ): Promise<PersistedKnowledgeNode> {
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [compRow] = await tx
        .select()
        .from(schema.competencies)
        .where(
          and(
            eq(schema.competencies.id, competencyId),
            eq(schema.competencies.userId, this.userId)
          )
        )
        .limit(1);
      if (!compRow) {
        throw new ProjectionUpdateError(
          `Competency ${competencyId} not found for knowledge node projection.`,
          false
        );
      }
      const comp: Competency = {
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
      return this.recomputeKnowledgeNodeInTx(tx, comp, options);
    });
  }

  async getMisconception(
    misconceptionId: string
  ): Promise<PersistedMisconceptionRecord | null> {
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.misconceptionRecords)
      .where(
        and(
          eq(schema.misconceptionRecords.id, misconceptionId),
          eq(schema.misconceptionRecords.userId, this.userId)
        )
      )
      .limit(1);
    return rows[0] ? mapPgMisconceptionRow(rows[0]) : null;
  }

  async listMisconceptions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    includeResolved?: boolean;
  }): Promise<PersistedMisconceptionRecord[]> {
    const db = this.dbClient();
    const conds = [eq(schema.misconceptionRecords.userId, this.userId)];
    if (filter?.competencyId) {
      conds.push(
        eq(schema.misconceptionRecords.competencyId, filter.competencyId)
      );
    }
    if (filter?.learningPathId) {
      conds.push(
        eq(schema.misconceptionRecords.learningPathId, filter.learningPathId)
      );
    }
    const rows = await db
      .select()
      .from(schema.misconceptionRecords)
      .where(and(...conds));
    const includeResolved = filter?.includeResolved ?? true;
    return rows
      .map(mapPgMisconceptionRow)
      .filter((m) => includeResolved || m.status !== 'resolved');
  }

  async saveMisconception(
    input: Omit<PersistedMisconceptionRecord, 'userId' | 'lifecycleStage'> & {
      userId?: string;
      lifecycleStage?: MisconceptionLifecycleStage;
      recomputeNode?: boolean;
    }
  ): Promise<PersistedMisconceptionRecord> {
    const db = this.dbClient();
    const record = normalizePersistedMisconceptionRecord({
      ...input,
      userId: this.userId,
    });
    return db.transaction(async (tx) => {
      await tx
        .insert(schema.misconceptionRecords)
        .values({
          id: record.id,
          userId: this.userId,
          competencyId: record.competencyId,
          learningPathId: record.learningPathId ?? null,
          subject: record.subject ?? null,
          label: record.label,
          description: record.description,
          severity: record.severity,
          status: record.status,
          lifecycleStage: record.lifecycleStage,
          occurrenceCount: record.occurrenceCount,
          sourceEvidenceId: record.sourceEvidenceId ?? null,
          detectedAt: record.detectedAt,
          lastUpdatedAt: record.lastUpdatedAt,
          resolvedAt: record.resolvedAt ?? null,
        })
        .onConflictDoUpdate({
          target: schema.misconceptionRecords.id,
          set: {
            severity: record.severity,
            status: record.status,
            lifecycleStage: record.lifecycleStage,
            occurrenceCount: record.occurrenceCount,
            sourceEvidenceId: record.sourceEvidenceId ?? null,
            lastUpdatedAt: record.lastUpdatedAt,
            resolvedAt: record.resolvedAt ?? null,
          },
        });

      if (input.recomputeNode !== false) {
        const [compRow] = await tx
          .select()
          .from(schema.competencies)
          .where(
            and(
              eq(schema.competencies.id, record.competencyId),
              eq(schema.competencies.userId, this.userId)
            )
          )
          .limit(1);
        if (compRow) {
          await this.recomputeKnowledgeNodeInTx(
            tx,
            {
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
            },
            { nowIso: record.lastUpdatedAt }
          );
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
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.misconceptionRecords)
        .where(
          and(
            eq(schema.misconceptionRecords.id, misconceptionId),
            eq(schema.misconceptionRecords.userId, this.userId)
          )
        )
        .limit(1);
      if (!row) {
        throw new Error(`Misconception ${misconceptionId} not found`);
      }
      const existing = mapPgMisconceptionRow(row);
      const now = timestamp || new Date().toISOString();
      const transitioned = transitionMisconceptionRecord(existing, action, now);
      const updated = normalizePersistedMisconceptionRecord({
        ...existing,
        ...transitioned,
        userId: this.userId,
      });

      await tx
        .update(schema.misconceptionRecords)
        .set({
          status: updated.status,
          lifecycleStage: updated.lifecycleStage,
          occurrenceCount: updated.occurrenceCount,
          lastUpdatedAt: updated.lastUpdatedAt,
          resolvedAt: updated.resolvedAt ?? null,
        })
        .where(eq(schema.misconceptionRecords.id, updated.id));

      const [compRow] = await tx
        .select()
        .from(schema.competencies)
        .where(
          and(
            eq(schema.competencies.id, updated.competencyId),
            eq(schema.competencies.userId, this.userId)
          )
        )
        .limit(1);
      if (compRow) {
        await this.recomputeKnowledgeNodeInTx(
          tx,
          {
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
          },
          { nowIso: now }
        );
      }

      await this.insertTeachingInteractionInTx(
        tx,
        buildBoundedTeachingInteractionLog({
          userId: this.userId,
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
    const db = this.dbClient();
    const log = buildBoundedTeachingInteractionLog({
      ...entry,
      userId: this.userId,
    });
    await this.insertTeachingInteractionInTx(db, log);
    return log;
  }

  async listTeachingInteractions(filter?: {
    competencyId?: string;
    learningPathId?: string;
    limit?: number;
  }): Promise<TeachingInteractionLog[]> {
    const db = this.dbClient();
    const conds = [eq(schema.teachingInteractionLogs.userId, this.userId)];
    if (filter?.competencyId) {
      conds.push(
        eq(schema.teachingInteractionLogs.competencyId, filter.competencyId)
      );
    }
    if (filter?.learningPathId) {
      conds.push(
        eq(schema.teachingInteractionLogs.learningPathId, filter.learningPathId)
      );
    }
    const rows = await db
      .select()
      .from(schema.teachingInteractionLogs)
      .where(and(...conds))
      .orderBy(desc(schema.teachingInteractionLogs.occurredAt))
      .limit(filter?.limit ?? 100);
    return rows.map(mapPgTeachingInteractionRow);
  }

  private async recordCompetencyEvidenceInTx(
    tx: PgDbExecutor,
    targetUserId: string,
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
  ): Promise<{
    evidence: CompetencyEvidence;
    competency: Competency;
    knowledgeNode: PersistedKnowledgeNode;
  }> {
    const allCompsRows = await tx
      .select()
      .from(schema.competencies)
      .where(eq(schema.competencies.userId, targetUserId));
    const allComps: Competency[] = allCompsRows.map((c) => ({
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
    }));

    const comp = resolveCompetencyForEvidenceTarget(allComps, {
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

      await tx
        .update(schema.competencies)
        .set({
          status: comp.status,
          confidenceScore: comp.confidenceScore,
          dimensionScores: comp.dimensionScores,
          independentDemonstrationsCount:
            comp.independentDemonstrationsCount ?? 0,
          retentionFailureStreak: comp.retentionFailureStreak ?? 0,
          lastTransitionReason: comp.lastTransitionReason,
          lastEvaluatedAt: now,
        })
        .where(eq(schema.competencies.id, comp.id));
    }

    const evidence: CompetencyEvidence = {
      id:
        input.id ||
        `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId: targetUserId,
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

    await tx.insert(schema.competencyEvidence).values({
      id: evidence.id,
      userId: targetUserId,
      competencyId: comp.id,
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
      evidenceScope: evidence.evidenceScope ?? null,
      sessionId: evidence.sessionId ?? null,
      createdAt: parsePgTimestamp(now),
    });

    const knowledgeNode = await this.recomputeKnowledgeNodeInTx(tx, comp, {
      nowIso: now,
      userIdOverride: targetUserId,
    });
    await this.insertTeachingInteractionInTx(
      tx,
      buildBoundedTeachingInteractionLog({
        userId: targetUserId,
        competencyId: comp.id,
        learningPathId: comp.learningPathId,
        sessionId: input.sessionId,
        eventType: 'evidence_recorded',
        evidenceId: evidence.id,
        reasonSummary: evidence.summary,
        occurredAt: now,
      }),
      targetUserId
    );

    await this.ensureReviewSchedulesInTx(tx, targetUserId);
    return { evidence, competency: comp, knowledgeNode };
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
    const db = this.dbClient();
    return db.transaction((tx) =>
      this.recordCompetencyEvidenceInTx(tx, this.userId, input)
    );
  }

  async getTutoringSession(sessionId: string): Promise<TutoringSession | null> {
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.tutoringSessions)
      .where(
        and(
          eq(schema.tutoringSessions.id, sessionId),
          eq(schema.tutoringSessions.userId, this.userId)
        )
      )
      .limit(1);
    return rows[0] ? mapPgTutoringSessionRow(rows[0]) : null;
  }

  async listTutoringSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: TutoringSessionStatus;
    limit?: number;
  }): Promise<TutoringSession[]> {
    const db = this.dbClient();
    const conds = [eq(schema.tutoringSessions.userId, this.userId)];
    if (filter?.learningPathId) {
      conds.push(eq(schema.tutoringSessions.learningPathId, filter.learningPathId));
    }
    if (filter?.moduleId) {
      conds.push(eq(schema.tutoringSessions.moduleId, filter.moduleId));
    }
    if (filter?.lessonId) {
      conds.push(eq(schema.tutoringSessions.lessonId, filter.lessonId));
    }
    if (filter?.competencyId) {
      conds.push(eq(schema.tutoringSessions.competencyId, filter.competencyId));
    }
    if (filter?.status) {
      conds.push(eq(schema.tutoringSessions.status, filter.status));
    }
    const rows = await db
      .select()
      .from(schema.tutoringSessions)
      .where(and(...conds))
      .orderBy(desc(schema.tutoringSessions.updatedAt))
      .limit(filter?.limit ?? 30);
    return rows.map(mapPgTutoringSessionRow);
  }

  async createTutoringSession(session: TutoringSession): Promise<TutoringSession> {
    const db = this.dbClient();
    const normalized = normalizeBoundedTutoringSession(
      { ...session, version: 1 },
      this.userId
    );
    await db.transaction(async (tx) => {
      const [pathRow] = await tx
        .select({ id: schema.learningPaths.id })
        .from(schema.learningPaths)
        .where(
          and(
            eq(schema.learningPaths.id, normalized.learningPathId),
            eq(schema.learningPaths.userId, this.userId)
          )
        )
        .limit(1);
      if (!pathRow) {
        throw new Error(`Learning path ${normalized.learningPathId} not found`);
      }
      const [compRow] = await tx
        .select({ id: schema.competencies.id })
        .from(schema.competencies)
        .where(
          and(
            eq(schema.competencies.id, normalized.competencyId),
            eq(schema.competencies.userId, this.userId)
          )
        )
        .limit(1);
      if (!compRow) {
        throw new Error(`Competency ${normalized.competencyId} not found`);
      }

      await tx.insert(schema.tutoringSessions).values({
        id: normalized.id,
        userId: this.userId,
        learningPathId: normalized.learningPathId,
        moduleId: normalized.moduleId,
        lessonId: normalized.lessonId,
        competencyId: normalized.competencyId,
        competencyCode: normalized.competencyCode,
        competencyTitle: normalized.competencyTitle,
        learningObjective: normalized.learningObjective,
        subject: normalized.subject,
        instructionalFormat: normalized.instructionalFormat,
        selectedStrategyId: normalized.selectedStrategyId,
        stage: normalized.stage,
        status: normalized.status,
        currentHintLevel: normalized.currentHintLevel,
        maxHintLevelReached: normalized.maxHintLevelReached,
        substantialAssistanceUsed: normalized.substantialAssistanceUsed,
        currentQuestion: normalized.currentQuestion,
        learnerResponses: normalized.learnerResponses,
        hintsProvided: normalized.hintsProvided,
        misconceptionsIdentified: normalized.misconceptionsIdentified,
        turns: normalized.turns,
        workedSolution: normalized.workedSolution ?? null,
        verificationTask: normalized.verificationTask ?? null,
        attemptCount: normalized.attemptCount,
        maxAttemptsBeforeWorkedSolution: normalized.maxAttemptsBeforeWorkedSolution,
        verificationAttemptsCount: normalized.verificationAttemptsCount,
        version: normalized.version,
        processedRequestIds: normalized.processedRequestIds,
        createdAt: normalized.createdAt,
        updatedAt: normalized.updatedAt,
        completedAt: normalized.completedAt ?? null,
      });
    });
    return normalized;
  }

  async updateTutoringSession(
    session: TutoringSession,
    options?: { expectedVersion?: number }
  ): Promise<TutoringSession> {
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [existingRow] = await tx
        .select()
        .from(schema.tutoringSessions)
        .where(
          and(
            eq(schema.tutoringSessions.id, session.id),
            eq(schema.tutoringSessions.userId, this.userId)
          )
        )
        .limit(1);

      if (!existingRow) {
        throw new Error(`Tutoring session ${session.id} not found`);
      }

      const expected = options?.expectedVersion ?? existingRow.version;
      if (existingRow.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Tutoring session ${session.id} version mismatch: expected ${expected}, found ${existingRow.version}.`
        );
      }

      const saved = normalizeBoundedTutoringSession(
        {
          ...session,
          version: existingRow.version + 1,
        },
        this.userId
      );

      const updatedRows = await tx
        .update(schema.tutoringSessions)
        .set({
          stage: saved.stage,
          status: saved.status,
          selectedStrategyId: saved.selectedStrategyId,
          currentHintLevel: saved.currentHintLevel,
          maxHintLevelReached: saved.maxHintLevelReached,
          substantialAssistanceUsed: saved.substantialAssistanceUsed,
          currentQuestion: saved.currentQuestion,
          learnerResponses: saved.learnerResponses,
          hintsProvided: saved.hintsProvided,
          misconceptionsIdentified: saved.misconceptionsIdentified,
          turns: saved.turns,
          workedSolution: saved.workedSolution ?? null,
          verificationTask: saved.verificationTask ?? null,
          attemptCount: saved.attemptCount,
          verificationAttemptsCount: saved.verificationAttemptsCount,
          version: saved.version,
          processedRequestIds: saved.processedRequestIds,
          updatedAt: saved.updatedAt,
          completedAt: saved.completedAt ?? null,
        })
        .where(
          and(
            eq(schema.tutoringSessions.id, saved.id),
            eq(schema.tutoringSessions.userId, this.userId),
            eq(schema.tutoringSessions.version, expected)
          )
        )
        .returning();

      if (updatedRows.length === 0) {
        throw new ConcurrentSessionUpdateError(
          `Tutoring session ${saved.id} was updated by another request.`
        );
      }

      return saved;
    });
  }

  async getPracticeSession(sessionId: string): Promise<PracticeSession | null> {
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.practiceSessions)
      .where(
        and(
          eq(schema.practiceSessions.id, sessionId),
          eq(schema.practiceSessions.userId, this.userId)
        )
      )
      .limit(1);
    return row ? mapPgPracticeSessionRow(row) : null;
  }

  async listPracticeSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: PracticeSessionStatus;
    limit?: number;
  }): Promise<PracticeSession[]> {
    const db = this.dbClient();
    const conditions = [eq(schema.practiceSessions.userId, this.userId)];
    if (filter?.learningPathId) {
      conditions.push(
        eq(schema.practiceSessions.learningPathId, filter.learningPathId)
      );
    }
    if (filter?.moduleId) {
      conditions.push(eq(schema.practiceSessions.moduleId, filter.moduleId));
    }
    if (filter?.lessonId) {
      conditions.push(eq(schema.practiceSessions.lessonId, filter.lessonId));
    }
    if (filter?.competencyId) {
      conditions.push(
        eq(schema.practiceSessions.competencyId, filter.competencyId)
      );
    }
    if (filter?.status) {
      conditions.push(eq(schema.practiceSessions.status, filter.status));
    }

    const baseQuery = db
      .select()
      .from(schema.practiceSessions)
      .where(and(...conditions))
      .orderBy(desc(schema.practiceSessions.updatedAt));

    const rows =
      typeof filter?.limit === 'number'
        ? await baseQuery.limit(Math.max(0, filter.limit))
        : await baseQuery;

    return rows.map(mapPgPracticeSessionRow);
  }

  async createPracticeSession(
    session: PracticeSession
  ): Promise<PracticeSession> {
    const db = this.dbClient();
    const normalized = normalizeBoundedPracticeSession(
      { ...session, version: 1 },
      this.userId
    );
    await db.insert(schema.practiceSessions).values({
      id: normalized.id,
      userId: this.userId,
      learningPathId: normalized.learningPathId,
      moduleId: normalized.moduleId,
      lessonId: normalized.lessonId,
      competencyId: normalized.competencyId,
      competencyCode: normalized.competencyCode,
      competencyTitle: normalized.competencyTitle,
      subject: normalized.subject,
      instructionalFormat: normalized.instructionalFormat,
      status: normalized.status,
      currentMode: normalized.currentMode,
      currentDifficulty: normalized.currentDifficulty,
      currentAssistanceLevel: normalized.currentAssistanceLevel,
      currentHintIndex: normalized.currentHintIndex,
      workedSolutionRevealedForCurrent:
        normalized.workedSolutionRevealedForCurrent,
      currentExerciseSubmitted: normalized.currentExerciseSubmitted,
      currentExercise: normalized.currentExercise ?? null,
      attempts: normalized.attempts,
      recentFingerprints: normalized.recentFingerprints,
      version: normalized.version,
      processedRequestIds: normalized.processedRequestIds,
      createdAt: normalized.createdAt,
      updatedAt: normalized.updatedAt,
      completedAt: normalized.completedAt ?? null,
    });
    return normalized;
  }

  async updatePracticeSession(
    session: PracticeSession,
    options?: { expectedVersion?: number }
  ): Promise<PracticeSession> {
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [existingRow] = await tx
        .select()
        .from(schema.practiceSessions)
        .where(
          and(
            eq(schema.practiceSessions.id, session.id),
            eq(schema.practiceSessions.userId, this.userId)
          )
        )
        .limit(1);

      if (!existingRow) {
        throw new Error(`Practice session ${session.id} not found`);
      }

      const expected = options?.expectedVersion ?? existingRow.version;
      if (existingRow.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Practice session ${session.id} version mismatch: expected ${expected}, found ${existingRow.version}.`
        );
      }

      const saved = normalizeBoundedPracticeSession(
        {
          ...session,
          version: existingRow.version + 1,
        },
        this.userId
      );

      const updatedRows = await tx
        .update(schema.practiceSessions)
        .set({
          status: saved.status,
          currentMode: saved.currentMode,
          currentDifficulty: saved.currentDifficulty,
          currentAssistanceLevel: saved.currentAssistanceLevel,
          currentHintIndex: saved.currentHintIndex,
          workedSolutionRevealedForCurrent:
            saved.workedSolutionRevealedForCurrent,
          currentExerciseSubmitted: saved.currentExerciseSubmitted,
          currentExercise: saved.currentExercise ?? null,
          attempts: saved.attempts,
          recentFingerprints: saved.recentFingerprints,
          version: saved.version,
          processedRequestIds: saved.processedRequestIds,
          updatedAt: saved.updatedAt,
          completedAt: saved.completedAt ?? null,
        })
        .where(
          and(
            eq(schema.practiceSessions.id, saved.id),
            eq(schema.practiceSessions.userId, this.userId),
            eq(schema.practiceSessions.version, expected)
          )
        )
        .returning();

      if (updatedRows.length === 0) {
        throw new ConcurrentSessionUpdateError(
          `Practice session ${saved.id} was updated by another request.`
        );
      }

      return saved;
    });
  }

  async createAssessmentBlueprint(
    blueprint: AssessmentBlueprint
  ): Promise<AssessmentBlueprint> {
    const db = this.dbClient();
    const normalized = normalizeBoundedAssessmentBlueprint(
      blueprint,
      this.userId
    );
    await db.insert(schema.assessmentBlueprints).values({
      id: normalized.id,
      userId: this.userId,
      learningPathId: normalized.learningPathId,
      moduleId: normalized.moduleId ?? null,
      competencyId: normalized.competencyId ?? null,
      subject: normalized.subject,
      instructionalFormat: normalized.instructionalFormat,
      isProgrammingDomain: normalized.isProgrammingDomain,
      assessmentType: normalized.assessmentType,
      title: normalized.title,
      purpose: normalized.purpose,
      scopeSummary: normalized.scopeSummary,
      blueprintPayload: normalized,
      totalItems: normalized.totalItems,
      estimatedMinutes: normalized.estimatedMinutes,
      createdAt: normalized.createdAt,
      validatedAt: normalized.validatedAt,
    });
    return normalized;
  }

  async getAssessmentBlueprint(
    blueprintId: string
  ): Promise<AssessmentBlueprint | null> {
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.assessmentBlueprints)
      .where(
        and(
          eq(schema.assessmentBlueprints.id, blueprintId),
          eq(schema.assessmentBlueprints.userId, this.userId)
        )
      )
      .limit(1);
    return row ? mapPgAssessmentBlueprintRow(row) : null;
  }

  async listAssessmentBlueprints(filter?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<AssessmentBlueprint[]> {
    const db = this.dbClient();
    const conditions = [eq(schema.assessmentBlueprints.userId, this.userId)];
    if (filter?.learningPathId) {
      conditions.push(
        eq(schema.assessmentBlueprints.learningPathId, filter.learningPathId)
      );
    }
    if (filter?.moduleId) {
      conditions.push(eq(schema.assessmentBlueprints.moduleId, filter.moduleId));
    }
    if (filter?.assessmentType) {
      conditions.push(
        eq(schema.assessmentBlueprints.assessmentType, filter.assessmentType)
      );
    }

    const rows = await db
      .select()
      .from(schema.assessmentBlueprints)
      .where(and(...conditions))
      .orderBy(desc(schema.assessmentBlueprints.createdAt));

    const mapped = rows
      .map(mapPgAssessmentBlueprintRow)
      .filter(
        (b) =>
          !filter?.competencyId ||
          b.competencyId === filter.competencyId ||
          b.competencies.some((c) => c.competencyId === filter.competencyId)
      );

    return typeof filter?.limit === 'number'
      ? mapped.slice(0, Math.max(0, filter.limit))
      : mapped;
  }

  async createAdaptiveAssessmentSession(
    session: AdaptiveAssessmentSession
  ): Promise<AdaptiveAssessmentSession> {
    const db = this.dbClient();
    const normalized = normalizeBoundedAdaptiveAssessmentSession(
      { ...session, version: 1 },
      this.userId
    );
    await db.insert(schema.adaptiveAssessmentSessions).values({
      id: normalized.id,
      userId: this.userId,
      blueprintId: normalized.blueprintId,
      learningPathId: normalized.learningPathId,
      moduleId: normalized.moduleId ?? null,
      competencyId: normalized.competencyId ?? null,
      subject: normalized.subject,
      assessmentType: normalized.assessmentType,
      title: normalized.title,
      status: normalized.status,
      blueprint: normalized.blueprint,
      items: normalized.items,
      responses: normalized.responses,
      currentItemIndex: normalized.currentItemIndex,
      hintsUsedByItem: normalized.hintsUsedByItem,
      selfReportedAssisted: normalized.selfReportedAssisted,
      itemEvaluations: normalized.itemEvaluations ?? null,
      report: normalized.report ?? null,
      evidenceIdsRecorded: normalized.evidenceIdsRecorded,
      humanReviewId: normalized.humanReviewId ?? null,
      humanReviewStatus: normalized.humanReviewStatus ?? null,
      humanReviewDecision: normalized.humanReviewDecision ?? null,
      humanReviewedAt: normalized.humanReviewedAt ?? null,
      humanReviewedBy: normalized.humanReviewedBy ?? null,
      resubmissionRequested: normalized.resubmissionRequested ?? false,
      version: normalized.version,
      processedRequestIds: normalized.processedRequestIds,
      createdAt: normalized.createdAt,
      startedAt: normalized.startedAt ?? null,
      expiresAt: normalized.expiresAt ?? null,
      submittedAt: normalized.submittedAt ?? null,
      completedAt: normalized.completedAt ?? null,
      updatedAt: normalized.updatedAt,
    });
    return normalized;
  }

  async getAdaptiveAssessmentSession(
    sessionId: string
  ): Promise<AdaptiveAssessmentSession | null> {
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.adaptiveAssessmentSessions)
      .where(
        and(
          eq(schema.adaptiveAssessmentSessions.id, sessionId),
          eq(schema.adaptiveAssessmentSessions.userId, this.userId)
        )
      )
      .limit(1);
    return row ? mapPgAdaptiveAssessmentSessionRow(row) : null;
  }

  async listAdaptiveAssessmentSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    status?: AdaptiveAssessmentStatus;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<AdaptiveAssessmentSession[]> {
    const db = this.dbClient();
    const conditions = [
      eq(schema.adaptiveAssessmentSessions.userId, this.userId),
    ];
    if (filter?.learningPathId) {
      conditions.push(
        eq(schema.adaptiveAssessmentSessions.learningPathId, filter.learningPathId)
      );
    }
    if (filter?.moduleId) {
      conditions.push(
        eq(schema.adaptiveAssessmentSessions.moduleId, filter.moduleId)
      );
    }
    if (filter?.status) {
      conditions.push(
        eq(schema.adaptiveAssessmentSessions.status, filter.status)
      );
    }
    if (filter?.assessmentType) {
      conditions.push(
        eq(
          schema.adaptiveAssessmentSessions.assessmentType,
          filter.assessmentType
        )
      );
    }

    const rows = await db
      .select()
      .from(schema.adaptiveAssessmentSessions)
      .where(and(...conditions))
      .orderBy(desc(schema.adaptiveAssessmentSessions.updatedAt));

    const mapped = rows
      .map(mapPgAdaptiveAssessmentSessionRow)
      .filter(
        (s) =>
          !filter?.competencyId ||
          s.competencyId === filter.competencyId ||
          s.blueprint.competencies.some(
            (c) => c.competencyId === filter.competencyId
          )
      );

    return typeof filter?.limit === 'number'
      ? mapped.slice(0, Math.max(0, filter.limit))
      : mapped;
  }

  async updateAdaptiveAssessmentSession(
    session: AdaptiveAssessmentSession,
    options?: { expectedVersion?: number }
  ): Promise<AdaptiveAssessmentSession> {
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [existingRow] = await tx
        .select()
        .from(schema.adaptiveAssessmentSessions)
        .where(
          and(
            eq(schema.adaptiveAssessmentSessions.id, session.id),
            eq(schema.adaptiveAssessmentSessions.userId, this.userId)
          )
        )
        .limit(1);

      if (!existingRow) {
        throw new Error(`Adaptive assessment session ${session.id} not found`);
      }

      const expected = options?.expectedVersion ?? existingRow.version;
      if (existingRow.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Adaptive assessment session ${session.id} version mismatch: expected ${expected}, found ${existingRow.version}.`
        );
      }

      const saved = normalizeBoundedAdaptiveAssessmentSession(
        {
          ...session,
          version: existingRow.version + 1,
        },
        this.userId
      );

      const updatedRows = await tx
        .update(schema.adaptiveAssessmentSessions)
        .set({
          status: saved.status,
          responses: saved.responses,
          currentItemIndex: saved.currentItemIndex,
          hintsUsedByItem: saved.hintsUsedByItem,
          selfReportedAssisted: saved.selfReportedAssisted,
          itemEvaluations: saved.itemEvaluations ?? null,
          report: saved.report ?? null,
          evidenceIdsRecorded: saved.evidenceIdsRecorded,
          humanReviewId: saved.humanReviewId ?? null,
          humanReviewStatus: saved.humanReviewStatus ?? null,
          humanReviewDecision: saved.humanReviewDecision ?? null,
          humanReviewedAt: saved.humanReviewedAt ?? null,
          humanReviewedBy: saved.humanReviewedBy ?? null,
          resubmissionRequested: saved.resubmissionRequested ?? false,
          startedAt: saved.startedAt ?? null,
          expiresAt: saved.expiresAt ?? null,
          submittedAt: saved.submittedAt ?? null,
          completedAt: saved.completedAt ?? null,
          version: saved.version,
          processedRequestIds: saved.processedRequestIds,
          updatedAt: saved.updatedAt,
        })
        .where(
          and(
            eq(schema.adaptiveAssessmentSessions.id, saved.id),
            eq(schema.adaptiveAssessmentSessions.userId, this.userId),
            eq(schema.adaptiveAssessmentSessions.version, expected)
          )
        )
        .returning();

      if (updatedRows.length === 0) {
        throw new ConcurrentSessionUpdateError(
          `Adaptive assessment session ${saved.id} was updated by another request.`
        );
      }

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
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [existingRow] = await tx
        .select()
        .from(schema.humanReviews)
        .where(eq(schema.humanReviews.assessmentSessionId, input.session.id))
        .limit(1);
      if (existingRow) {
        return {
          review: mapPgHumanReviewRow(existingRow),
          created: false,
        };
      }

      let resolvedEmail = input.learnerEmail;
      let resolvedDisplayName = input.learnerDisplayName;
      if (!resolvedEmail || !resolvedDisplayName) {
        const [userRow] = await tx
          .select()
          .from(schema.users)
          .where(eq(schema.users.id, input.session.userId))
          .limit(1);
        resolvedEmail = resolvedEmail ?? userRow?.email;
        resolvedDisplayName = resolvedDisplayName ?? userRow?.displayName;
      }

      const { review, createdEvent } = buildHumanReviewFromAssessmentSession({
        session: input.session,
        learnerEmail: resolvedEmail,
        learnerDisplayName: resolvedDisplayName,
        reviewReason: input.reviewReason,
        nowIso: input.nowIso,
      });

      await tx.insert(schema.humanReviews).values({
        id: review.id,
        assessmentSessionId: review.assessmentSessionId,
        blueprintId: review.blueprintId,
        learningPathId: review.learningPathId,
        learnerUserId: review.learnerUserId,
        learnerEmail: review.learnerEmail ?? null,
        learnerDisplayName: review.learnerDisplayName ?? null,
        subject: review.subject,
        assessmentType: review.assessmentType,
        assessmentTitle: review.assessmentTitle,
        competencies: review.competencies,
        reviewReason: review.reviewReason,
        itemsRequiringReview: review.itemsRequiringReview,
        status: review.status,
        assignedReviewerId: review.assignedReviewerId ?? null,
        assignedReviewerEmail: review.assignedReviewerEmail ?? null,
        assignedReviewerDisplayName: review.assignedReviewerDisplayName ?? null,
        decision: review.decision ?? null,
        rationale: review.rationale ?? null,
        itemAdjustments: review.itemAdjustments ?? null,
        escalated: review.escalated,
        escalatedByReviewerId: review.escalatedByReviewerId ?? null,
        escalationReason: review.escalationReason ?? null,
        resubmissionInstructions: review.resubmissionInstructions ?? null,
        evidenceIdsApplied: review.evidenceIdsApplied,
        originalItemEvaluations: review.originalItemEvaluations,
        originalReport: review.originalReport ?? null,
        version: review.version,
        processedRequestIds: review.processedRequestIds,
        createdAt: review.createdAt,
        claimedAt: review.claimedAt ?? null,
        reviewStartedAt: review.reviewStartedAt ?? null,
        escalatedAt: review.escalatedAt ?? null,
        resolvedAt: review.resolvedAt ?? null,
        dismissedAt: review.dismissedAt ?? null,
        cancelledAt: review.cancelledAt ?? null,
        updatedAt: review.updatedAt,
      });

      await tx.insert(schema.humanReviewAuditEvents).values({
        id: createdEvent.id,
        reviewId: createdEvent.reviewId,
        assessmentSessionId: createdEvent.assessmentSessionId,
        learnerUserId: createdEvent.learnerUserId,
        actorUserId: createdEvent.actorUserId,
        actorEmail: createdEvent.actorEmail ?? null,
        actorRole: createdEvent.actorRole,
        eventType: createdEvent.eventType,
        fromStatus: createdEvent.fromStatus ?? null,
        toStatus: createdEvent.toStatus,
        decision: createdEvent.decision ?? null,
        rationale: createdEvent.rationale ?? null,
        originalEvaluationsSnapshot:
          createdEvent.originalEvaluationsSnapshot ?? null,
        adjustmentDetails: createdEvent.adjustmentDetails ?? null,
        evidenceImpactSummary: createdEvent.evidenceImpactSummary ?? null,
        evidenceIdsApplied: createdEvent.evidenceIdsApplied,
        createdAt: createdEvent.createdAt,
      });

      await tx
        .update(schema.adaptiveAssessmentSessions)
        .set({
          humanReviewId: review.id,
          humanReviewStatus: review.status,
        })
        .where(
          and(
            eq(schema.adaptiveAssessmentSessions.id, input.session.id),
            eq(schema.adaptiveAssessmentSessions.userId, input.session.userId)
          )
        );

      return { review, created: true };
    });
  }

  async getHumanReview(reviewId: string): Promise<HumanReviewRecord | null> {
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.humanReviews)
      .where(eq(schema.humanReviews.id, reviewId))
      .limit(1);
    return row ? mapPgHumanReviewRow(row) : null;
  }

  async getHumanReviewBySessionId(
    sessionId: string
  ): Promise<HumanReviewRecord | null> {
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.humanReviews)
      .where(eq(schema.humanReviews.assessmentSessionId, sessionId))
      .limit(1);
    return row ? mapPgHumanReviewRow(row) : null;
  }

  async listHumanReviews(
    filter?: HumanReviewFilter
  ): Promise<HumanReviewRecord[]> {
    const db = this.dbClient();
    const conditions = [];
    if (filter?.status) {
      conditions.push(eq(schema.humanReviews.status, filter.status));
    }
    if (filter?.learnerUserId) {
      conditions.push(
        eq(schema.humanReviews.learnerUserId, filter.learnerUserId)
      );
    }
    if (filter?.assignedReviewerId) {
      conditions.push(
        eq(schema.humanReviews.assignedReviewerId, filter.assignedReviewerId)
      );
    }
    if (filter?.learningPathId) {
      conditions.push(
        eq(schema.humanReviews.learningPathId, filter.learningPathId)
      );
    }
    if (filter?.assessmentSessionId) {
      conditions.push(
        eq(schema.humanReviews.assessmentSessionId, filter.assessmentSessionId)
      );
    }
    if (typeof filter?.escalated === 'boolean') {
      conditions.push(eq(schema.humanReviews.escalated, filter.escalated));
    }

    const baseQuery = db.select().from(schema.humanReviews);
    const filteredQuery =
      conditions.length > 0 ? baseQuery.where(and(...conditions)) : baseQuery;
    const rows = await filteredQuery.orderBy(desc(schema.humanReviews.updatedAt));
    return filterAndSortHumanReviews(rows.map(mapPgHumanReviewRow), filter);
  }

  async listHumanReviewAuditEvents(
    reviewId: string
  ): Promise<HumanReviewAuditEvent[]> {
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.humanReviewAuditEvents)
      .where(eq(schema.humanReviewAuditEvents.reviewId, reviewId));
    return rows
      .map(mapPgHumanReviewAuditEventRow)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getAdaptiveAssessmentSessionForReview(reviewId: string): Promise<{
    review: HumanReviewRecord;
    session: AdaptiveAssessmentSession;
  } | null> {
    const review = await this.getHumanReview(reviewId);
    if (!review) return null;
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.adaptiveAssessmentSessions)
      .where(
        and(
          eq(schema.adaptiveAssessmentSessions.id, review.assessmentSessionId),
          eq(schema.adaptiveAssessmentSessions.userId, review.learnerUserId)
        )
      )
      .limit(1);
    if (!row) return null;
    return {
      review,
      session: mapPgAdaptiveAssessmentSessionRow(row),
    };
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
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [reviewRow] = await tx
        .select()
        .from(schema.humanReviews)
        .where(eq(schema.humanReviews.id, input.reviewId))
        .limit(1);

      if (!reviewRow) {
        throw new HumanReviewError(
          `Human review ${input.reviewId} not found.`,
          404,
          'REVIEW_NOT_FOUND'
        );
      }

      const review = mapPgHumanReviewRow(reviewRow);
      const learnerUserId = review.learnerUserId;

      const [sessionRow] = await tx
        .select()
        .from(schema.adaptiveAssessmentSessions)
        .where(
          and(
            eq(schema.adaptiveAssessmentSessions.id, review.assessmentSessionId),
            eq(schema.adaptiveAssessmentSessions.userId, learnerUserId)
          )
        )
        .limit(1);

      if (!sessionRow) {
        throw new HumanReviewError(
          `Assessment session ${review.assessmentSessionId} not found for review ${review.id}.`,
          404,
          'ASSESSMENT_SESSION_NOT_FOUND'
        );
      }

      const session = mapPgAdaptiveAssessmentSessionRow(sessionRow);

      const existingEvRows = await tx
        .select()
        .from(schema.competencyEvidence)
        .where(
          and(
            eq(schema.competencyEvidence.userId, learnerUserId),
            or(
              eq(schema.competencyEvidence.sourceId, session.id),
              eq(schema.competencyEvidence.sessionId, session.id)
            )
          )
        );
      const existingEvidenceForSession: CompetencyEvidence[] = existingEvRows.map(
        (e) => ({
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
          resultingStatus:
            (e.resultingStatus as Competency['status']) ?? undefined,
          decisionReason: e.decisionReason ?? undefined,
          evidenceScope: (e.evidenceScope as EvidenceScopeHint) ?? undefined,
          sessionId: e.sessionId ?? undefined,
          createdAt:
            e.createdAt instanceof Date
              ? e.createdAt.toISOString()
              : String(e.createdAt),
        })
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
        const auditRows = await tx
          .select()
          .from(schema.humanReviewAuditEvents)
          .where(eq(schema.humanReviewAuditEvents.reviewId, review.id));
        return {
          review,
          auditEvents: auditRows
            .map(mapPgHumanReviewAuditEventRow)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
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
        const recorded = await this.recordCompetencyEvidenceInTx(
          tx,
          learnerUserId,
          {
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
          }
        );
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
        learnerUserId
      );

      const updatedReviewRows = await tx
        .update(schema.humanReviews)
        .set({
          status: finalReview.status,
          assignedReviewerId: finalReview.assignedReviewerId ?? null,
          assignedReviewerEmail: finalReview.assignedReviewerEmail ?? null,
          assignedReviewerDisplayName:
            finalReview.assignedReviewerDisplayName ?? null,
          decision: finalReview.decision ?? null,
          rationale: finalReview.rationale ?? null,
          itemAdjustments: finalReview.itemAdjustments ?? null,
          escalated: finalReview.escalated,
          escalatedByReviewerId: finalReview.escalatedByReviewerId ?? null,
          escalationReason: finalReview.escalationReason ?? null,
          resubmissionInstructions: finalReview.resubmissionInstructions ?? null,
          evidenceIdsApplied: finalReview.evidenceIdsApplied,
          version: finalReview.version,
          processedRequestIds: finalReview.processedRequestIds,
          claimedAt: finalReview.claimedAt ?? null,
          reviewStartedAt: finalReview.reviewStartedAt ?? null,
          escalatedAt: finalReview.escalatedAt ?? null,
          resolvedAt: finalReview.resolvedAt ?? null,
          dismissedAt: finalReview.dismissedAt ?? null,
          cancelledAt: finalReview.cancelledAt ?? null,
          updatedAt: finalReview.updatedAt,
        })
        .where(
          and(
            eq(schema.humanReviews.id, finalReview.id),
            eq(schema.humanReviews.version, review.version)
          )
        )
        .returning();

      if (updatedReviewRows.length === 0) {
        throw new HumanReviewError(
          `Human review ${finalReview.id} was updated concurrently.`,
          409,
          'CONCURRENT_SESSION_UPDATE'
        );
      }

      await tx
        .update(schema.adaptiveAssessmentSessions)
        .set({
          status: finalSession.status,
          evidenceIdsRecorded: finalSession.evidenceIdsRecorded,
          humanReviewId: finalSession.humanReviewId ?? null,
          humanReviewStatus: finalSession.humanReviewStatus ?? null,
          humanReviewDecision: finalSession.humanReviewDecision ?? null,
          humanReviewedAt: finalSession.humanReviewedAt ?? null,
          humanReviewedBy: finalSession.humanReviewedBy ?? null,
          resubmissionRequested: finalSession.resubmissionRequested ?? false,
          completedAt: finalSession.completedAt ?? null,
          version: finalSession.version,
          updatedAt: finalSession.updatedAt,
        })
        .where(
          and(
            eq(schema.adaptiveAssessmentSessions.id, finalSession.id),
            eq(schema.adaptiveAssessmentSessions.userId, learnerUserId)
          )
        );

      const auditEvent: HumanReviewAuditEvent = {
        ...prepared.auditEvent!,
        evidenceIdsApplied,
      };
      await tx.insert(schema.humanReviewAuditEvents).values({
        id: auditEvent.id,
        reviewId: auditEvent.reviewId,
        assessmentSessionId: auditEvent.assessmentSessionId,
        learnerUserId: auditEvent.learnerUserId,
        actorUserId: auditEvent.actorUserId,
        actorEmail: auditEvent.actorEmail ?? null,
        actorRole: auditEvent.actorRole,
        eventType: auditEvent.eventType,
        fromStatus: auditEvent.fromStatus ?? null,
        toStatus: auditEvent.toStatus,
        decision: auditEvent.decision ?? null,
        rationale: auditEvent.rationale ?? null,
        originalEvaluationsSnapshot:
          auditEvent.originalEvaluationsSnapshot ?? null,
        adjustmentDetails: auditEvent.adjustmentDetails ?? null,
        evidenceImpactSummary: auditEvent.evidenceImpactSummary ?? null,
        evidenceIdsApplied: auditEvent.evidenceIdsApplied,
        createdAt: auditEvent.createdAt,
      });

      if (prepared.teachingInteractionSummary) {
        const primaryCompId =
          finalSession.competencyId ??
          finalSession.blueprint.competencies[0]?.competencyId ??
          '';
        if (primaryCompId) {
          await this.insertTeachingInteractionInTx(
            tx,
            buildBoundedTeachingInteractionLog({
              userId: learnerUserId,
              competencyId: primaryCompId,
              learningPathId: finalSession.learningPathId,
              sessionId: finalSession.id,
              eventType: 'human_review',
              evidenceId: evidenceIdsApplied[0],
              reasonSummary: prepared.teachingInteractionSummary,
              occurredAt: nowIso,
            }),
            learnerUserId
          );
        }
      }

      const auditRows = await tx
        .select()
        .from(schema.humanReviewAuditEvents)
        .where(eq(schema.humanReviewAuditEvents.reviewId, finalReview.id));

      return {
        review: finalReview,
        auditEvents: auditRows
          .map(mapPgHumanReviewAuditEventRow)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
        session: finalSession,
        evidenceRecorded,
        updatedKnowledgeNodes,
        idempotentReplay: false,
      };
    });
  }

  async createRetentionRevisionSession(
    session: RetentionRevisionSession
  ): Promise<RetentionRevisionSession> {
    const db = this.dbClient();
    const normalized = normalizeBoundedRetentionRevisionSession(
      { ...session, version: 1 },
      this.userId
    );
    await db.insert(schema.retentionRevisionSessions).values({
      id: normalized.id,
      userId: this.userId,
      learningPathId: normalized.learningPathId,
      learningPathTitle: normalized.learningPathTitle,
      subject: normalized.subject,
      instructionalFormat: normalized.instructionalFormat,
      title: normalized.title,
      workflowMode: normalized.workflowMode,
      sessionCategory: normalized.sessionCategory,
      status: normalized.status,
      currentSlotIndex: normalized.currentSlotIndex,
      slots: normalized.slots,
      attempts: normalized.attempts,
      recentFingerprints: normalized.recentFingerprints,
      version: normalized.version,
      processedRequestIds: normalized.processedRequestIds,
      createdAt: normalized.createdAt,
      updatedAt: normalized.updatedAt,
      completedAt: normalized.completedAt ?? null,
    });
    return normalized;
  }

  async getRetentionRevisionSession(
    sessionId: string
  ): Promise<RetentionRevisionSession | null> {
    const db = this.dbClient();
    const [row] = await db
      .select()
      .from(schema.retentionRevisionSessions)
      .where(
        and(
          eq(schema.retentionRevisionSessions.id, sessionId),
          eq(schema.retentionRevisionSessions.userId, this.userId)
        )
      )
      .limit(1);
    return row ? mapPgRetentionRevisionSessionRow(row) : null;
  }

  async listRetentionRevisionSessions(filter?: {
    learningPathId?: string;
    workflowMode?: RetentionRevisionSessionMode;
    status?: RetentionRevisionSessionStatus;
    limit?: number;
  }): Promise<RetentionRevisionSession[]> {
    const db = this.dbClient();
    const conditions = [
      eq(schema.retentionRevisionSessions.userId, this.userId),
    ];
    if (filter?.learningPathId) {
      conditions.push(
        eq(
          schema.retentionRevisionSessions.learningPathId,
          filter.learningPathId
        )
      );
    }
    if (filter?.workflowMode) {
      conditions.push(
        eq(schema.retentionRevisionSessions.workflowMode, filter.workflowMode)
      );
    }
    if (filter?.status) {
      conditions.push(
        eq(schema.retentionRevisionSessions.status, filter.status)
      );
    }
    const baseQuery = db
      .select()
      .from(schema.retentionRevisionSessions)
      .where(and(...conditions))
      .orderBy(desc(schema.retentionRevisionSessions.updatedAt));
    const rows =
      typeof filter?.limit === 'number'
        ? await baseQuery.limit(Math.max(0, filter.limit))
        : await baseQuery;
    return rows.map(mapPgRetentionRevisionSessionRow);
  }

  async updateRetentionRevisionSession(
    session: RetentionRevisionSession,
    options?: { expectedVersion?: number }
  ): Promise<RetentionRevisionSession> {
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [existingRow] = await tx
        .select()
        .from(schema.retentionRevisionSessions)
        .where(
          and(
            eq(schema.retentionRevisionSessions.id, session.id),
            eq(schema.retentionRevisionSessions.userId, this.userId)
          )
        )
        .limit(1);
      if (!existingRow) {
        throw new RetentionEngineError(
          `Retention revision session ${session.id} not found.`,
          404,
          'RETENTION_SESSION_NOT_FOUND'
        );
      }
      const expected = options?.expectedVersion ?? existingRow.version;
      if (existingRow.version !== expected) {
        throw new ConcurrentSessionUpdateError(
          `Retention revision session ${session.id} version mismatch: expected ${expected}, found ${existingRow.version}.`
        );
      }
      const saved = normalizeBoundedRetentionRevisionSession(
        {
          ...session,
          version: existingRow.version + 1,
        },
        this.userId
      );
      await tx
        .update(schema.retentionRevisionSessions)
        .set({
          status: saved.status,
          currentSlotIndex: saved.currentSlotIndex,
          slots: saved.slots,
          attempts: saved.attempts,
          recentFingerprints: saved.recentFingerprints,
          version: saved.version,
          processedRequestIds: saved.processedRequestIds,
          updatedAt: saved.updatedAt,
          completedAt: saved.completedAt ?? null,
        })
        .where(
          and(
            eq(schema.retentionRevisionSessions.id, session.id),
            eq(schema.retentionRevisionSessions.userId, this.userId),
            eq(schema.retentionRevisionSessions.version, existingRow.version)
          )
        );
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
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const [existingRow] = await tx
        .select()
        .from(schema.retentionRevisionSessions)
        .where(
          and(
            eq(schema.retentionRevisionSessions.id, input.sessionId),
            eq(schema.retentionRevisionSessions.userId, this.userId)
          )
        )
        .limit(1);
      if (!existingRow) {
        throw new RetentionEngineError(
          `Retention revision session ${input.sessionId} not found.`,
          404,
          'RETENTION_SESSION_NOT_FOUND'
        );
      }
      const existing = mapPgRetentionRevisionSessionRow(existingRow);
      const reqId = input.clientRequestId?.trim();
      if (reqId && existing.processedRequestIds.includes(reqId)) {
        const prevAttempt = [...existing.attempts]
          .reverse()
          .find((a) => a.slotIndex === input.slotIndex);
        return {
          session: existing,
          attempt: prevAttempt,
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

      const [compRow] = await tx
        .select()
        .from(schema.competencies)
        .where(
          and(
            eq(schema.competencies.id, slot.competencyId),
            eq(schema.competencies.userId, this.userId)
          )
        )
        .limit(1);
      if (!compRow) {
        throw new RetentionEngineError(
          `Competency ${slot.competencyId} not found.`,
          404,
          'COMPETENCY_NOT_FOUND'
        );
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
        lastTransitionReason: compRow.lastTransitionReason ?? undefined,
      };

      const now = input.nowIso ?? new Date().toISOString();
      const previousStatus = competency.status;
      const attemptId = `retatt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const evidenceSpec = mapRevisionAttemptToEvidenceSpec({
        slot,
        exercise: slot.exercise,
        evaluation: input.evaluation,
        assistanceLevel: input.assistanceLevel,
      });

      let evidence: CompetencyEvidence | undefined;
      if (evidenceSpec.shouldRecord) {
        const decision = evaluateCompetencyTransition(competency, {
          sourceType: 'exercise',
          score: evidenceSpec.score,
          assisted: evidenceSpec.assisted,
          passed: evidenceSpec.passed,
          evidenceScope: evidenceSpec.evidenceScope,
          dimensions: {
            [evidenceSpec.dimension]: evidenceSpec.score,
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

        evidence = {
          id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          userId: this.userId,
          competencyId: competency.id,
          sourceType: 'exercise',
          sourceId: attemptId,
          verificationType: evidenceSpec.verificationType,
          assisted: evidenceSpec.assisted,
          summary: evidenceSpec.summary,
          score: evidenceSpec.score,
          dimension: evidenceSpec.dimension,
          passed: evidenceSpec.passed,
          resultingStatus: decision.newStatus,
          decisionReason: decision.decisionReason,
          evidenceScope: evidenceSpec.evidenceScope,
          sessionId: existing.id,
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
          evidenceScope: evidence.evidenceScope ?? null,
          sessionId: evidence.sessionId ?? null,
          createdAt: parsePgTimestamp(now),
        });
      }

      const knowledgeNode = await this.recomputeKnowledgeNodeInTx(
        tx,
        competency,
        { nowIso: now }
      );
      if (evidence) {
        await this.insertTeachingInteractionInTx(
          tx,
          buildBoundedTeachingInteractionLog({
            userId: this.userId,
            competencyId: competency.id,
            learningPathId: existing.learningPathId,
            sessionId: existing.id,
            eventType: 'evidence_recorded',
            evidenceId: evidence.id,
            reasonSummary: evidence.summary,
            occurredAt: now,
          })
        );
      }

      let nextSchedule: ReviewSchedule | undefined;
      if (evidenceSpec.shouldRecord) {
        const [schedRow] = await tx
          .select()
          .from(schema.reviewSchedules)
          .where(
            slot.scheduleId
              ? and(
                  eq(schema.reviewSchedules.id, slot.scheduleId),
                  eq(schema.reviewSchedules.userId, this.userId)
                )
              : and(
                  eq(schema.reviewSchedules.competencyId, competency.id),
                  eq(schema.reviewSchedules.userId, this.userId)
                )
          )
          .limit(1);
        if (schedRow) {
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
          const { nextSchedule: computed } = computeNextReviewSchedule({
            schedule,
            competency,
            scorePercent: input.evaluation.scorePercent,
            passed: input.evaluation.passed,
            assisted: evidenceSpec.assisted,
            nowIso: now,
          });
          await tx
            .update(schema.reviewSchedules)
            .set({
              intervalDays: computed.intervalDays,
              easeFactor: String(computed.easeFactor),
              repetitions: computed.repetitions,
              retentionFailureCount: computed.retentionFailureCount,
              lastReviewedAt: computed.lastReviewedAt,
              nextDueAt: computed.nextDueAt,
              lastScore: computed.lastScore,
              preferredFormat: computed.preferredFormat,
              updatedAt: now,
            })
            .where(eq(schema.reviewSchedules.id, computed.id));
          nextSchedule = computed;
        }
      }

      let gapCreated: KnowledgeGap | undefined;
      if (evidenceSpec.shouldRecord && !input.evaluation.passed) {
        const existingGaps = await tx
          .select()
          .from(schema.knowledgeGaps)
          .where(
            and(
              eq(schema.knowledgeGaps.competencyId, competency.id),
              eq(schema.knowledgeGaps.userId, this.userId),
              eq(schema.knowledgeGaps.resolved, false)
            )
          )
          .limit(1);
        if (existingGaps.length === 0) {
          gapCreated = {
            id: `gap-rev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            userId: this.userId,
            learningPathId: existing.learningPathId,
            competencyId: competency.id,
            topic: `${competency.title} Retrieval Gap`,
            description:
              input.evaluation.reasoningGaps[0] ||
              input.evaluation.feedbackSummary,
            severity:
              (competency.retentionFailureStreak ?? 0) >= 2
                ? 'high'
                : 'medium',
            recommendedAction: `Revisit ${competency.title} and complete a targeted retention reassessment once ready.`,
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
        newStatus: competency.status,
        scheduleUpdated: Boolean(nextSchedule),
        ...(nextSchedule
          ? {
              nextIntervalDays: nextSchedule.intervalDays,
              nextDueAt: nextSchedule.nextDueAt,
            }
          : {}),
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
        this.userId
      );

      await tx
        .update(schema.retentionRevisionSessions)
        .set({
          status: savedSession.status,
          currentSlotIndex: savedSession.currentSlotIndex,
          slots: savedSession.slots,
          attempts: savedSession.attempts,
          recentFingerprints: savedSession.recentFingerprints,
          version: savedSession.version,
          processedRequestIds: savedSession.processedRequestIds,
          updatedAt: savedSession.updatedAt,
          completedAt: savedSession.completedAt ?? null,
        })
        .where(
          and(
            eq(schema.retentionRevisionSessions.id, existing.id),
            eq(schema.retentionRevisionSessions.userId, this.userId),
            eq(schema.retentionRevisionSessions.version, existing.version)
          )
        );

      return {
        session: savedSession,
        attempt: attemptRecord,
        schedule: nextSchedule,
        competency,
        evidence,
        knowledgeNode,
        gapCreated,
        idempotentReplay: false,
      };
    });
  }

  async recordAIUsage(
    record: Omit<AIUsageRecord, 'id' | 'userId' | 'createdAt'> & {
      id?: string;
      createdAt?: string;
    }
  ): Promise<AIUsageRecord> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const saved: AIUsageRecord = {
      ...record,
      fundingSource: normalizeAIUsageFundingSource(record.fundingSource),
      id:
        record.id ||
        `ai-usage-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      userId: this.userId,
      createdAt: normalizeUtcIsoTimestamp(record.createdAt),
    };
    await db.insert(schema.aiUsageRecords).values({
      id: saved.id,
      userId: saved.userId,
      provider: saved.provider,
      model: saved.model,
      taskType: saved.taskType,
      status: saved.status,
      fundingSource: saved.fundingSource ?? 'unknown',
      inputTokens: saved.inputTokens,
      outputTokens: saved.outputTokens,
      totalTokens: saved.totalTokens,
      tokenUsageReported: saved.tokenUsageReported,
      latencyMs: saved.latencyMs,
      estimatedCostUsd: saved.estimatedCostUsd,
      actualCostUsd: saved.actualCostUsd,
      costSource: saved.costSource,
      errorCode: saved.errorCode ?? null,
      errorSummary: saved.errorSummary ?? null,
      createdAt: saved.createdAt,
    });
    return saved;
  }

  async listAIUsageRecords(filter?: {
    sinceIso?: string;
    limit?: number;
  }): Promise<AIUsageRecord[]> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const whereClause = filter?.sinceIso
      ? and(
          eq(schema.aiUsageRecords.userId, this.userId),
          gte(schema.aiUsageRecords.createdAt, filter.sinceIso)
        )
      : eq(schema.aiUsageRecords.userId, this.userId);

    const limit = Math.max(1, Math.min(500, Math.floor(filter?.limit ?? 200)));
    const rows = await db
      .select()
      .from(schema.aiUsageRecords)
      .where(whereClause)
      .orderBy(desc(schema.aiUsageRecords.createdAt))
      .limit(limit);

    return rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      provider: row.provider as AIProviderType,
      model: row.model,
      taskType: row.taskType as AIUsageTaskType,
      status: row.status as AIUsageStatus,
      fundingSource: normalizeAIUsageFundingSource(row.fundingSource),
      inputTokens: row.inputTokens ?? null,
      outputTokens: row.outputTokens ?? null,
      totalTokens: row.totalTokens ?? null,
      tokenUsageReported: Boolean(row.tokenUsageReported),
      latencyMs: Number(row.latencyMs ?? 0),
      estimatedCostUsd:
        row.estimatedCostUsd !== null && row.estimatedCostUsd !== undefined
          ? Number(row.estimatedCostUsd)
          : null,
      actualCostUsd:
        row.actualCostUsd !== null && row.actualCostUsd !== undefined
          ? Number(row.actualCostUsd)
          : null,
      costSource: (row.costSource || 'unavailable') as AICostSource,
      errorCode: row.errorCode ?? null,
      errorSummary: row.errorSummary ?? null,
      createdAt: row.createdAt,
    }));
  }

  async getDailyAIUsageSummary(sinceIso: string): Promise<AIUsageDailySummary> {
    await this.ensureSeededForUser();
    const pool = getPgPool();
    const res = await pool.query<{
      funding_source: string;
      req_count: number | string;
      total_tokens: number | string;
      total_cost: number | string;
    }>(
      `SELECT
         COALESCE(funding_source, 'unknown') AS funding_source,
         COUNT(*)::int AS req_count,
         COALESCE(SUM(COALESCE(total_tokens, 0)), 0)::bigint AS total_tokens,
         COALESCE(SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0)), 0)::double precision AS total_cost
       FROM ai_usage_records
       WHERE user_id = $1
         AND created_at >= $2
         AND status <> 'quota_exceeded'
       GROUP BY COALESCE(funding_source, 'unknown')`,
      [this.userId, normalizeUtcIsoTimestamp(sinceIso)]
    );

    const summary: AIUsageDailySummary = {
      totalCountedRequests: 0,
      platformRequestCount: 0,
      platformTotalTokens: 0,
      platformTotalCostUsd: 0,
      byokRequestCount: 0,
      byokTotalTokens: 0,
      byokTotalCostUsd: 0,
      unknownRequestCount: 0,
      unknownTotalTokens: 0,
      unknownTotalCostUsd: 0,
    };

    for (const row of res.rows) {
      const count = Number(row.req_count ?? 0);
      const tokens = Number(row.total_tokens ?? 0);
      const cost = Number(row.total_cost ?? 0);
      const src = normalizeAIUsageFundingSource(row.funding_source);
      summary.totalCountedRequests += count;
      if (src === 'platform') {
        summary.platformRequestCount += count;
        summary.platformTotalTokens += tokens;
        summary.platformTotalCostUsd += cost;
      } else if (src === 'byok') {
        summary.byokRequestCount += count;
        summary.byokTotalTokens += tokens;
        summary.byokTotalCostUsd += cost;
      } else {
        summary.unknownRequestCount += count;
        summary.unknownTotalTokens += tokens;
        summary.unknownTotalCostUsd += cost;
      }
    }

    summary.platformTotalCostUsd = Number(summary.platformTotalCostUsd.toFixed(6));
    summary.byokTotalCostUsd = Number(summary.byokTotalCostUsd.toFixed(6));
    summary.unknownTotalCostUsd = Number(summary.unknownTotalCostUsd.toFixed(6));
    return summary;
  }

  async getAIUsageQuota(): Promise<AIUsageQuotaConfig> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.aiUsageQuotas)
      .where(eq(schema.aiUsageQuotas.userId, this.userId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return normalizeAIUsageQuota(undefined);
    }
    return normalizeAIUsageQuota({
      dailyRequestLimit: row.dailyRequestLimit ?? undefined,
      dailyTokenLimit: row.dailyTokenLimit ?? null,
      dailyEstimatedCostLimitUsd:
        row.dailyEstimatedCostLimitUsd !== null &&
        row.dailyEstimatedCostLimitUsd !== undefined
          ? Number(row.dailyEstimatedCostLimitUsd)
          : null,
      maxConcurrentRequests: row.maxConcurrentRequests ?? undefined,
      connectionTestsPerMinute: row.connectionTestsPerMinute ?? undefined,
      updatedAt: row.updatedAt,
    });
  }

  async updateAIUsageQuota(
    patch: Partial<Omit<AIUsageQuotaConfig, 'updatedAt'>>
  ): Promise<AIUsageQuotaConfig> {
    await this.ensureSeededForUser();
    const current = await this.getAIUsageQuota();
    const next = normalizeAIUsageQuota({
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    const db = this.dbClient();
    await db
      .insert(schema.aiUsageQuotas)
      .values({
        userId: this.userId,
        dailyRequestLimit: next.dailyRequestLimit,
        dailyTokenLimit: next.dailyTokenLimit,
        dailyEstimatedCostLimitUsd: next.dailyEstimatedCostLimitUsd,
        maxConcurrentRequests: next.maxConcurrentRequests,
        connectionTestsPerMinute: next.connectionTestsPerMinute,
        updatedAt: next.updatedAt,
      })
      .onConflictDoUpdate({
        target: schema.aiUsageQuotas.userId,
        set: {
          dailyRequestLimit: next.dailyRequestLimit,
          dailyTokenLimit: next.dailyTokenLimit,
          dailyEstimatedCostLimitUsd: next.dailyEstimatedCostLimitUsd,
          maxConcurrentRequests: next.maxConcurrentRequests,
          connectionTestsPerMinute: next.connectionTestsPerMinute,
          updatedAt: next.updatedAt,
        },
      });
    return next;
  }

  async getPersonalByokSafetyLimits(): Promise<PersonalByokSafetyLimits> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.aiUsageQuotas)
      .where(eq(schema.aiUsageQuotas.userId, this.userId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return normalizePersonalByokSafetyLimits(undefined);
    }
    return normalizePersonalByokSafetyLimits({
      dailyRequestLimit: row.dailyRequestLimit ?? null,
      dailyTokenLimit: row.dailyTokenLimit ?? null,
      dailyEstimatedCostLimitUsd:
        row.dailyEstimatedCostLimitUsd !== null &&
        row.dailyEstimatedCostLimitUsd !== undefined
          ? Number(row.dailyEstimatedCostLimitUsd)
          : null,
      maxConcurrentRequests: row.maxConcurrentRequests ?? null,
      connectionTestsPerMinute: row.connectionTestsPerMinute ?? null,
      updatedAt: row.updatedAt,
    });
  }

  async updatePersonalByokSafetyLimits(
    patch: Partial<Omit<PersonalByokSafetyLimits, 'updatedAt'>>
  ): Promise<PersonalByokSafetyLimits> {
    await this.ensureSeededForUser();
    const nowIso = new Date().toISOString();
    const current = await this.getPersonalByokSafetyLimits();
    const next = normalizePersonalByokSafetyLimits(
      {
        ...current,
        ...patch,
        updatedAt: nowIso,
      },
      nowIso
    );
    const db = this.dbClient();
    // Explicitly ONLY updates personal BYOK columns — never touches adminPlatform* columns
    await db
      .insert(schema.aiUsageQuotas)
      .values({
        userId: this.userId,
        dailyRequestLimit: next.dailyRequestLimit,
        dailyTokenLimit: next.dailyTokenLimit,
        dailyEstimatedCostLimitUsd: next.dailyEstimatedCostLimitUsd,
        maxConcurrentRequests: next.maxConcurrentRequests,
        connectionTestsPerMinute: next.connectionTestsPerMinute,
        updatedAt: next.updatedAt,
      })
      .onConflictDoUpdate({
        target: schema.aiUsageQuotas.userId,
        set: {
          dailyRequestLimit: next.dailyRequestLimit,
          dailyTokenLimit: next.dailyTokenLimit,
          dailyEstimatedCostLimitUsd: next.dailyEstimatedCostLimitUsd,
          maxConcurrentRequests: next.maxConcurrentRequests,
          connectionTestsPerMinute: next.connectionTestsPerMinute,
          updatedAt: next.updatedAt,
        },
      });
    return next;
  }

  async getPlatformAIUsageOverride(): Promise<PlatformAIUsageLimitOverride | null> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const rows = await db
      .select()
      .from(schema.aiUsageQuotas)
      .where(eq(schema.aiUsageQuotas.userId, this.userId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const hasAny =
      row.adminPlatformDailyRequestLimit !== null ||
      row.adminPlatformDailyTokenLimit !== null ||
      row.adminPlatformDailyCostLimitUsd !== null ||
      row.adminPlatformMaxConcurrentRequests !== null ||
      row.adminPlatformConnectionTestsPerMinute !== null ||
      row.adminPlatformByokDailyRequestCeiling !== null;
    if (!hasAny) return null;
    return {
      ...(row.adminPlatformDailyRequestLimit !== null
        ? { dailyRequestLimit: row.adminPlatformDailyRequestLimit }
        : {}),
      ...(row.adminPlatformDailyTokenLimit !== null
        ? { dailyTokenLimit: row.adminPlatformDailyTokenLimit }
        : {}),
      ...(row.adminPlatformDailyCostLimitUsd !== null
        ? { dailyEstimatedCostLimitUsd: Number(row.adminPlatformDailyCostLimitUsd) }
        : {}),
      ...(row.adminPlatformMaxConcurrentRequests !== null
        ? { maxConcurrentRequests: row.adminPlatformMaxConcurrentRequests }
        : {}),
      ...(row.adminPlatformConnectionTestsPerMinute !== null
        ? { connectionTestsPerMinute: row.adminPlatformConnectionTestsPerMinute }
        : {}),
      ...(row.adminPlatformByokDailyRequestCeiling !== null
        ? { byokDailyRequestCeiling: row.adminPlatformByokDailyRequestCeiling }
        : {}),
      updatedAt: row.updatedAt,
    };
  }

  async updatePlatformAIUsageOverride(
    patch: PlatformAIUsageLimitOverride
  ): Promise<PlatformAIUsageLimitOverride> {
    await this.ensureSeededForUser();
    const nowIso = new Date().toISOString();
    const current = (await this.getPlatformAIUsageOverride()) ?? {};
    const merged: PlatformAIUsageLimitOverride = {
      ...current,
      ...patch,
      updatedAt: nowIso,
    };
    const resolved = resolvePlatformAIUsageLimits(merged, nowIso);
    const db = this.dbClient();
    await db
      .insert(schema.aiUsageQuotas)
      .values({
        userId: this.userId,
        adminPlatformDailyRequestLimit: resolved.dailyRequestLimit,
        adminPlatformDailyTokenLimit: resolved.dailyTokenLimit,
        adminPlatformDailyCostLimitUsd: resolved.dailyEstimatedCostLimitUsd,
        adminPlatformMaxConcurrentRequests: resolved.maxConcurrentRequests,
        adminPlatformConnectionTestsPerMinute: resolved.connectionTestsPerMinute,
        adminPlatformByokDailyRequestCeiling: resolved.byokDailyRequestCeiling,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: schema.aiUsageQuotas.userId,
        set: {
          adminPlatformDailyRequestLimit: resolved.dailyRequestLimit,
          adminPlatformDailyTokenLimit: resolved.dailyTokenLimit,
          adminPlatformDailyCostLimitUsd: resolved.dailyEstimatedCostLimitUsd,
          adminPlatformMaxConcurrentRequests: resolved.maxConcurrentRequests,
          adminPlatformConnectionTestsPerMinute: resolved.connectionTestsPerMinute,
          adminPlatformByokDailyRequestCeiling: resolved.byokDailyRequestCeiling,
          updatedAt: nowIso,
        },
      });
    return {
      dailyRequestLimit: resolved.dailyRequestLimit,
      dailyTokenLimit: resolved.dailyTokenLimit,
      dailyEstimatedCostLimitUsd: resolved.dailyEstimatedCostLimitUsd,
      maxConcurrentRequests: resolved.maxConcurrentRequests,
      connectionTestsPerMinute: resolved.connectionTestsPerMinute,
      byokDailyRequestCeiling: resolved.byokDailyRequestCeiling,
      updatedAt: nowIso,
    };
  }

  async listLeaderboardPeerStats(
    limit = 100
  ): Promise<LearnerGamificationStats[]> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const userRows = await db
      .select()
      .from(schema.users)
      .limit(safeLimit);
    if (userRows.length === 0) return [];

    const userIds = userRows.map((u) => u.id);
    const [
      profileRows,
      pathRows,
      compRows,
      progRows,
      assessRows,
      attemptRows,
      labRows,
      practiceRows,
      nodeRows,
    ] = await Promise.all([
      db
        .select()
        .from(schema.learnerProfiles)
        .where(inArray(schema.learnerProfiles.userId, userIds)),
      db
        .select({
          userId: schema.learningPaths.userId,
          status: schema.learningPaths.status,
        })
        .from(schema.learningPaths)
        .where(inArray(schema.learningPaths.userId, userIds)),
      db
        .select({
          userId: schema.competencies.userId,
          status: schema.competencies.status,
        })
        .from(schema.competencies)
        .where(inArray(schema.competencies.userId, userIds)),
      db
        .select({
          userId: schema.progressRecords.userId,
          completed: schema.progressRecords.completed,
        })
        .from(schema.progressRecords)
        .where(inArray(schema.progressRecords.userId, userIds)),
      db
        .select({
          userId: schema.assessmentResults.userId,
          passed: schema.assessmentResults.passed,
        })
        .from(schema.assessmentResults)
        .where(inArray(schema.assessmentResults.userId, userIds)),
      db
        .select({
          userId: schema.reviewAttempts.userId,
          passed: schema.reviewAttempts.passed,
        })
        .from(schema.reviewAttempts)
        .where(inArray(schema.reviewAttempts.userId, userIds)),
      db
        .select({
          userId: schema.labSubmissions.userId,
          executionResult: schema.labSubmissions.executionResult,
        })
        .from(schema.labSubmissions)
        .where(inArray(schema.labSubmissions.userId, userIds)),
      db
        .select({
          userId: schema.practiceSessions.userId,
          attempts: schema.practiceSessions.attempts,
        })
        .from(schema.practiceSessions)
        .where(inArray(schema.practiceSessions.userId, userIds)),
      db
        .select({
          userId: schema.learnerKnowledgeNodes.userId,
          proficiency: schema.learnerKnowledgeNodes.proficiency,
        })
        .from(schema.learnerKnowledgeNodes)
        .where(inArray(schema.learnerKnowledgeNodes.userId, userIds)),
    ]);

    const profileByUser = new Map(profileRows.map((p) => [p.userId, p]));
    return userRows.map((u) => {
      const prof = profileByUser.get(u.id);
      const userCreatedIso =
        u.createdAt instanceof Date ? u.createdAt.toISOString() : String(u.createdAt);
      const userUpdatedIso =
        u.updatedAt instanceof Date ? u.updatedAt.toISOString() : userCreatedIso;
      const profCreatedIso =
        prof?.createdAt instanceof Date
          ? prof.createdAt.toISOString()
          : prof?.createdAt
            ? String(prof.createdAt)
            : userCreatedIso;
      const profUpdatedIso =
        prof?.updatedAt instanceof Date
          ? prof.updatedAt.toISOString()
          : prof?.updatedAt
            ? String(prof.updatedAt)
            : userUpdatedIso;
      return computeLearnerGamification({
        user: {
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          createdAt: userCreatedIso,
          updatedAt: userUpdatedIso,
        },
        profile: {
          id: prof?.id ?? `prof-${u.id}`,
          userId: u.id,
          experienceLevel: (prof?.experienceLevel ?? 'beginner') as LearnerProfile['experienceLevel'],
          primaryRole: prof?.primaryRole ?? 'Learner',
          weeklyHoursAvailable: prof?.weeklyHoursAvailable ?? 6,
          preferredApproach: (prof?.preferredApproach ?? 'hands_on_first') as LearnerProfile['preferredApproach'],
          currentStreakDays: prof?.currentStreakDays ?? 0,
          lastActiveDate: prof?.lastActiveDate ?? userCreatedIso.slice(0, 10),
          createdAt: profCreatedIso,
          updatedAt: profUpdatedIso,
        },
        learningPaths: pathRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ status: r.status } as LearningPath)),
        competencies: compRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ status: r.status } as Competency)),
        progressRecords: progRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ completed: r.completed } as LearnerProgressRecord)),
        assessmentResults: assessRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ passed: r.passed } as AssessmentResult)),
        reviewAttempts: attemptRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ passed: r.passed } as ReviewAttempt)),
        labSubmissions: labRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ executionResult: r.executionResult } as LabSubmission)),
        practiceSessions: practiceRows
          .filter((r) => r.userId === u.id)
          .map(
            (r) =>
              ({
                attempts: r.attempts ?? [],
              }) as unknown as NonNullable<
                WorkspaceSnapshot['practiceSessions']
              >[number]
          ),
        knowledgeNodes: nodeRows
          .filter((r) => r.userId === u.id)
          .map((r) => ({ proficiency: r.proficiency } as PersistedKnowledgeNode)),
      });
    });
  }

  async resetToSeed(): Promise<WorkspaceSnapshot> {
    const db = this.dbClient();
    await db.delete(schema.users).where(eq(schema.users.id, this.userId));
    await this.ensureSeededForUser();
    return this.getSnapshot();
  }

  private mapPgEnrichmentJobRow(
    r: typeof schema.lessonEnrichmentJobs.$inferSelect
  ): LessonEnrichmentJob {
    return {
      id: r.id,
      userId: r.userId,
      learningPathId: r.learningPathId,
      moduleId: r.moduleId,
      lessonId: r.lessonId,
      lessonTitle: r.lessonTitle,
      curriculumVersion: r.curriculumVersion,
      status: r.status as LessonEnrichmentJobStatus,
      priority: r.priority,
      attemptCount: r.attemptCount,
      maxAttempts: r.maxAttempts,
      nextRetryAt: r.nextRetryAt ?? null,
      lastError: r.lastError ?? null,
      lastErrorCode: r.lastErrorCode ?? null,
      lastErrorCategory: (r.lastErrorCategory as EnrichmentErrorCategory | null) ?? null,
      retryable: Boolean(r.retryable),
      startedAt: r.startedAt ?? null,
      completedAt: r.completedAt ?? null,
      cancelledAt: r.cancelledAt ?? null,
      workerId: r.workerId ?? null,
      lockedAt: r.lockedAt ? r.lockedAt.toISOString() : null,
      leaseExpiresAt: r.leaseExpiresAt ? r.leaseExpiresAt.toISOString() : null,
      heartbeatAt: r.heartbeatAt ? r.heartbeatAt.toISOString() : null,
      leaseToken: r.leaseToken ?? null,
      forceRefresh: Boolean(r.forceRefresh),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  }

  async listLessonEnrichmentJobs(filter?: {
    learningPathId?: string;
    lessonId?: string;
    statuses?: LessonEnrichmentJobStatus[];
  }): Promise<LessonEnrichmentJob[]> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const conds = [eq(schema.lessonEnrichmentJobs.userId, this.userId)];
    if (filter?.learningPathId) {
      conds.push(eq(schema.lessonEnrichmentJobs.learningPathId, filter.learningPathId));
    }
    if (filter?.lessonId) {
      conds.push(eq(schema.lessonEnrichmentJobs.lessonId, filter.lessonId));
    }
    if (filter?.statuses && filter.statuses.length > 0) {
      conds.push(inArray(schema.lessonEnrichmentJobs.status, filter.statuses));
    }
    const rows = await db
      .select()
      .from(schema.lessonEnrichmentJobs)
      .where(and(...conds))
      .orderBy(
        desc(schema.lessonEnrichmentJobs.priority),
        schema.lessonEnrichmentJobs.createdAt,
        schema.lessonEnrichmentJobs.id
      );
    return rows.map((r) => this.mapPgEnrichmentJobRow(r));
  }

  async upsertLessonEnrichmentJob(
    job: LessonEnrichmentJob
  ): Promise<LessonEnrichmentJob> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const saved: LessonEnrichmentJob = { ...job, userId: this.userId };
    const rows = await db
      .insert(schema.lessonEnrichmentJobs)
      .values({
        id: saved.id,
        userId: saved.userId,
        learningPathId: saved.learningPathId,
        moduleId: saved.moduleId,
        lessonId: saved.lessonId,
        lessonTitle: saved.lessonTitle,
        curriculumVersion: saved.curriculumVersion,
        status: saved.status,
        priority: saved.priority,
        attemptCount: saved.attemptCount,
        maxAttempts: saved.maxAttempts,
        nextRetryAt: saved.nextRetryAt,
        lastError: saved.lastError,
        lastErrorCode: saved.lastErrorCode,
        lastErrorCategory: saved.lastErrorCategory,
        retryable: saved.retryable,
        startedAt: saved.startedAt,
        completedAt: saved.completedAt,
        cancelledAt: saved.cancelledAt,
        workerId: saved.workerId ?? null,
        lockedAt: saved.lockedAt ? new Date(saved.lockedAt) : null,
        leaseExpiresAt: saved.leaseExpiresAt ? new Date(saved.leaseExpiresAt) : null,
        heartbeatAt: saved.heartbeatAt ? new Date(saved.heartbeatAt) : null,
        leaseToken: saved.leaseToken ?? null,
        forceRefresh: Boolean(saved.forceRefresh),
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
      })
      .onConflictDoUpdate({
        target: [
          schema.lessonEnrichmentJobs.userId,
          schema.lessonEnrichmentJobs.learningPathId,
          schema.lessonEnrichmentJobs.lessonId,
        ],
        set: {
          moduleId: saved.moduleId,
          lessonTitle: saved.lessonTitle,
          curriculumVersion: saved.curriculumVersion,
          status: saved.status,
          priority: saved.priority,
          attemptCount: saved.attemptCount,
          maxAttempts: saved.maxAttempts,
          nextRetryAt: saved.nextRetryAt,
          lastError: saved.lastError,
          lastErrorCode: saved.lastErrorCode,
          lastErrorCategory: saved.lastErrorCategory,
          retryable: saved.retryable,
          startedAt: saved.startedAt,
          completedAt: saved.completedAt,
          cancelledAt: saved.cancelledAt,
          workerId: saved.status === 'processing' ? (saved.workerId ?? null) : null,
          lockedAt: saved.status === 'processing' && saved.lockedAt ? new Date(saved.lockedAt) : null,
          leaseExpiresAt: saved.status === 'processing' && saved.leaseExpiresAt ? new Date(saved.leaseExpiresAt) : null,
          heartbeatAt: saved.status === 'processing' && saved.heartbeatAt ? new Date(saved.heartbeatAt) : null,
          leaseToken: saved.status === 'processing' ? (saved.leaseToken ?? null) : null,
          forceRefresh: Boolean(saved.forceRefresh),
          updatedAt: saved.updatedAt,
        },
      })
      .returning();
    return rows[0] ? this.mapPgEnrichmentJobRow(rows[0]) : saved;
  }

  async updateLessonEnrichmentJob(
    jobId: string,
    updater: (existing: LessonEnrichmentJob) => LessonEnrichmentJob
  ): Promise<LessonEnrichmentJob | null> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    return db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(schema.lessonEnrichmentJobs)
        .where(
          and(
            eq(schema.lessonEnrichmentJobs.userId, this.userId),
            eq(schema.lessonEnrichmentJobs.id, jobId)
          )
        )
        .limit(1)
        .for('update');
      if (!rows[0]) return null;
      const next = updater(this.mapPgEnrichmentJobRow(rows[0]));
      await tx
        .update(schema.lessonEnrichmentJobs)
        .set({
          moduleId: next.moduleId,
          lessonTitle: next.lessonTitle,
          curriculumVersion: next.curriculumVersion,
          status: next.status,
          priority: next.priority,
          attemptCount: next.attemptCount,
          maxAttempts: next.maxAttempts,
          nextRetryAt: next.nextRetryAt,
          lastError: next.lastError,
          lastErrorCode: next.lastErrorCode,
          lastErrorCategory: next.lastErrorCategory,
          retryable: next.retryable,
          startedAt: next.startedAt,
          completedAt: next.completedAt,
          cancelledAt: next.cancelledAt,
          workerId: next.status === 'processing' ? (next.workerId ?? null) : null,
          lockedAt: next.status === 'processing' && next.lockedAt ? new Date(next.lockedAt) : null,
          leaseExpiresAt: next.status === 'processing' && next.leaseExpiresAt ? new Date(next.leaseExpiresAt) : null,
          heartbeatAt: next.status === 'processing' && next.heartbeatAt ? new Date(next.heartbeatAt) : null,
          leaseToken: next.status === 'processing' ? (next.leaseToken ?? null) : null,
          forceRefresh: Boolean(next.forceRefresh),
          updatedAt: next.updatedAt,
        })
        .where(
          and(
            eq(schema.lessonEnrichmentJobs.userId, this.userId),
            eq(schema.lessonEnrichmentJobs.id, jobId)
          )
        );
      return next;
    });
  }

  async cancelLessonEnrichmentJobsForPath(
    learningPathId: string,
    reason = 'Curriculum changed or removed.'
  ): Promise<number> {
    await this.ensureSeededForUser();
    const db = this.dbClient();
    const now = new Date().toISOString();
    const updatedRows = await db
      .update(schema.lessonEnrichmentJobs)
      .set({
        status: 'cancelled',
        nextRetryAt: null,
        lastError: reason,
        cancelledAt: now,
        workerId: null,
        lockedAt: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
        leaseToken: null,
        forceRefresh: false,
        updatedAt: now,
      })
      .where(
        and(
          eq(schema.lessonEnrichmentJobs.userId, this.userId),
          eq(schema.lessonEnrichmentJobs.learningPathId, learningPathId),
          inArray(schema.lessonEnrichmentJobs.status, ['pending', 'processing'])
        )
      )
      .returning({ id: schema.lessonEnrichmentJobs.id });
    return updatedRows.length;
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
