import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPgDb, isPostgresConfigured, schema, VECTOR_DIMENSIONS } from '../../src/db/index.ts';
import type { DatabaseState } from './seedData';

export interface MigrationCounts {
  users: number;
  learnerProfiles: number;
  learningGoals: number;
  learningPaths: number;
  competencies: number;
  competencyEvidence: number;
  assessments: number;
  assessmentResults: number;
  progressRecords: number;
  knowledgeGaps: number;
  bookmarks: number;
  aiConversations: number;
  reviewSchedules: number;
  reviewAttempts: number;
  labSubmissions: number;
  labExecutionResults: number;
  referenceDocumentChunks: number;
  learnerKnowledgeNodes: number;
  misconceptionRecords: number;
  teachingInteractionLogs: number;
}

export interface JsonToPostgresMigrationPlan {
  userId: string;
  counts: MigrationCounts;
  validVectorChunksCount: number;
  state: DatabaseState;
}

/**
 * Builds a deterministic, validation-checked migration plan from a legacy JSON
 * DatabaseState file before executing transactional PostgreSQL inserts.
 */
export function buildJsonToPostgresMigrationPlan(
  state: DatabaseState
): JsonToPostgresMigrationPlan {
  if (!state?.user?.id || !state?.profile?.id) {
    throw new Error('Invalid JSON workspace state: missing user.id or profile.id.');
  }

  const userId = state.user.id;
  const referenceChunks = state.referenceChunks ?? [];
  const validVectorChunksCount = referenceChunks.filter(
    (c) =>
      Array.isArray(c.embeddingVector) &&
      c.embeddingVector.length === VECTOR_DIMENSIONS
  ).length;

  return {
    userId,
    validVectorChunksCount,
    state,
    counts: {
      users: 1,
      learnerProfiles: 1,
      learningGoals: state.goals?.length ?? 0,
      learningPaths: state.learningPaths?.length ?? 0,
      competencies: state.competencies?.length ?? 0,
      competencyEvidence: state.competencyEvidence?.length ?? 0,
      assessments: state.assessments?.length ?? 0,
      assessmentResults: state.assessmentResults?.length ?? 0,
      progressRecords: state.progressRecords?.length ?? 0,
      knowledgeGaps: state.knowledgeGaps?.length ?? 0,
      bookmarks: state.bookmarks?.length ?? 0,
      aiConversations: state.conversations?.length ?? 0,
      reviewSchedules: state.reviewSchedules?.length ?? 0,
      reviewAttempts: state.reviewAttempts?.length ?? 0,
      labSubmissions: state.labSubmissions?.length ?? 0,
      labExecutionResults: state.labSubmissions?.length ?? 0,
      referenceDocumentChunks: referenceChunks.length,
      learnerKnowledgeNodes: state.knowledgeNodes?.length ?? 0,
      misconceptionRecords: state.misconceptions?.length ?? 0,
      teachingInteractionLogs: state.teachingInteractions?.length ?? 0,
    },
  };
}

/**
 * Migrates a JSON workspace state into PostgreSQL inside a single ACID transaction.
 * Uses `onConflictDoNothing()` so repeated runs are idempotent.
 */
export async function migrateJsonStateToPostgres(
  state: DatabaseState
): Promise<JsonToPostgresMigrationPlan> {
  if (!isPostgresConfigured()) {
    throw new Error(
      'Cannot migrate JSON workspace: PostgreSQL connection env vars (DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER) are not configured.'
    );
  }

  const plan = buildJsonToPostgresMigrationPlan(state);
  const db = getPgDb();
  const userId = plan.userId;

  await db.transaction(async (tx) => {
    await tx
      .insert(schema.users)
      .values({
        id: state.user.id,
        email: state.user.email,
        displayName: state.user.displayName,
      })
      .onConflictDoNothing();

    await tx
      .insert(schema.learnerProfiles)
      .values({
        id: state.profile.id,
        userId,
        experienceLevel: state.profile.experienceLevel,
        primaryRole: state.profile.primaryRole,
        weeklyHoursAvailable: state.profile.weeklyHoursAvailable,
        preferredApproach: state.profile.preferredApproach,
        currentStreakDays: state.profile.currentStreakDays,
        lastActiveDate: state.profile.lastActiveDate,
      })
      .onConflictDoNothing();

    for (const g of state.goals ?? []) {
      await tx
        .insert(schema.learningGoals)
        .values({
          id: g.id,
          userId,
          subject: g.subject,
          rawGoalPrompt: g.rawGoalPrompt,
          targetProficiency: g.targetProficiency,
          existingKnowledge: g.existingKnowledge,
          practicalOutcomes: g.practicalOutcomes,
          weeklyHours: g.weeklyHours,
        })
        .onConflictDoNothing();
    }

    for (const lp of state.learningPaths ?? []) {
      await tx
        .insert(schema.learningPaths)
        .values({
          id: lp.id,
          userId,
          goalId: lp.goalId,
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
          milestones: lp.milestones,
          projects: lp.projects,
          expectedCoverage: lp.expectedCoverage ?? null,
        })
        .onConflictDoNothing();
    }

    for (const c of state.competencies ?? []) {
      await tx
        .insert(schema.competencies)
        .values({
          id: c.id,
          userId,
          learningPathId: c.learningPathId,
          code: c.code,
          title: c.title,
          description: c.description,
          status: c.status,
          confidenceScore: c.confidenceScore,
          lastEvaluatedAt: c.lastEvaluatedAt,
          dimensionScores: c.dimensionScores ?? null,
          independentDemonstrationsCount: c.independentDemonstrationsCount ?? 0,
          retentionFailureStreak: c.retentionFailureStreak ?? 0,
          lastTransitionReason: c.lastTransitionReason ?? null,
        })
        .onConflictDoNothing();
    }

    for (const ev of state.competencyEvidence ?? []) {
      const parsedCreatedAtMs = ev.createdAt ? Date.parse(ev.createdAt) : Number.NaN;
      await tx
        .insert(schema.competencyEvidence)
        .values({
          id: ev.id,
          userId,
          competencyId: ev.competencyId,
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
          ...(Number.isFinite(parsedCreatedAtMs)
            ? { createdAt: new Date(parsedCreatedAtMs) }
            : {}),
        })
        .onConflictDoNothing();
    }

    for (const a of state.assessments ?? []) {
      await tx
        .insert(schema.assessments)
        .values({
          id: a.id,
          userId,
          learningPathId: a.learningPathId,
          moduleId: a.moduleId,
          title: a.title,
          learningObjectives: a.learningObjectives,
          passThresholdPercent: a.passThresholdPercent,
          questions: a.questions,
        })
        .onConflictDoNothing();
    }

    for (const r of state.assessmentResults ?? []) {
      await tx
        .insert(schema.assessmentResults)
        .values({
          id: r.id,
          attemptId: r.attemptId,
          userId,
          assessmentId: r.assessmentId,
          learningPathId: r.learningPathId,
          moduleId: r.moduleId,
          scorePercent: r.scorePercent,
          passed: r.passed,
          assisted: r.assisted,
          questionEvaluations: r.questionEvaluations,
          conceptualUnderstandingScore: r.conceptualUnderstandingScore,
          practicalImplementationScore: r.practicalImplementationScore,
          explanationClarityScore: r.explanationClarityScore,
          remediationRecommendations: r.remediationRecommendations,
          knowledgeGapsIdentified: r.knowledgeGapsIdentified,
          evaluatedAt: r.evaluatedAt,
        })
        .onConflictDoNothing();
    }

    for (const p of state.progressRecords ?? []) {
      await tx
        .insert(schema.progressRecords)
        .values({
          id: p.id,
          userId,
          learningPathId: p.learningPathId,
          lessonId: p.lessonId,
          completed: p.completed,
          completedAt: p.completedAt,
          lastStudiedAt: p.lastStudiedAt,
          timeSpentMinutes: p.timeSpentMinutes,
        })
        .onConflictDoNothing();
    }

    for (const g of state.knowledgeGaps ?? []) {
      await tx
        .insert(schema.knowledgeGaps)
        .values({
          id: g.id,
          userId,
          learningPathId: g.learningPathId,
          competencyId: g.competencyId ?? null,
          topic: g.topic,
          description: g.description,
          severity: g.severity,
          recommendedAction: g.recommendedAction,
          resolved: g.resolved,
          createdAt: g.createdAt,
        })
        .onConflictDoNothing();
    }

    for (const b of state.bookmarks ?? []) {
      await tx
        .insert(schema.bookmarks)
        .values({
          id: b.id,
          userId,
          learningPathId: b.learningPathId,
          moduleId: b.moduleId,
          lessonId: b.lessonId,
          lessonTitle: b.lessonTitle,
          note: b.note,
          createdAt: b.createdAt,
        })
        .onConflictDoNothing();
    }

    for (const c of state.conversations ?? []) {
      await tx
        .insert(schema.aiConversations)
        .values({
          id: c.id,
          userId,
          contextType: c.contextType,
          learningPathId: c.learningPathId ?? null,
          moduleId: c.moduleId ?? null,
          lessonId: c.lessonId ?? null,
          title: c.title,
          messages: c.messages,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
        })
        .onConflictDoNothing();
    }

    for (const s of state.reviewSchedules ?? []) {
      await tx
        .insert(schema.reviewSchedules)
        .values({
          id: s.id,
          userId,
          learningPathId: s.learningPathId,
          moduleId: s.moduleId ?? null,
          competencyId: s.competencyId,
          competencyCode: s.competencyCode,
          competencyTitle: s.competencyTitle,
          intervalDays: s.intervalDays,
          easeFactor: String(s.easeFactor),
          repetitions: s.repetitions,
          retentionFailureCount: s.retentionFailureCount,
          lastReviewedAt: s.lastReviewedAt,
          nextDueAt: s.nextDueAt,
          lastScore: s.lastScore,
          preferredFormat: s.preferredFormat,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
        })
        .onConflictDoNothing();
    }

    for (const att of state.reviewAttempts ?? []) {
      await tx
        .insert(schema.reviewAttempts)
        .values({
          id: att.id,
          scheduleId: att.scheduleId,
          userId,
          competencyId: att.competencyId,
          learningPathId: att.learningPathId,
          format: att.format,
          prompt: att.prompt,
          learnerAnswer: att.learnerAnswer,
          scorePercent: att.scorePercent,
          passed: att.passed,
          assisted: att.assisted,
          feedback: att.feedback,
          criteriaMet: att.criteriaMet,
          criteriaMissed: att.criteriaMissed,
          previousStatus: att.previousStatus,
          newStatus: att.newStatus,
          decisionReason: att.decisionReason,
          nextIntervalDays: att.nextIntervalDays,
          nextDueAt: att.nextDueAt,
          createdAt: att.createdAt,
        })
        .onConflictDoNothing();
    }

    for (const sub of state.labSubmissions ?? []) {
      await tx
        .insert(schema.labSubmissions)
        .values({
          id: sub.id,
          userId,
          exerciseId: sub.exerciseId,
          exerciseTitle: sub.exerciseTitle,
          learningPathId: sub.learningPathId ?? null,
          competencyId: sub.competencyId ?? null,
          language: sub.language,
          files: sub.files,
          executionResult: sub.executionResult,
          aiAdvisoryReview: sub.aiAdvisoryReview ?? null,
          competencyEvidenceId: sub.competencyEvidenceId ?? null,
          submittedAt: sub.submittedAt,
        })
        .onConflictDoNothing();

      await tx
        .insert(schema.labExecutionResults)
        .values({
          id: sub.executionResult.id,
          submissionId: sub.id,
          userId,
          language: sub.executionResult.language,
          status: sub.executionResult.status,
          passed: sub.executionResult.passed,
          passedTests: sub.executionResult.passedTests,
          totalTests: sub.executionResult.totalTests,
          testResults: sub.executionResult.testResults,
          stdout: sub.executionResult.stdout,
          stderr: sub.executionResult.stderr,
          durationMs: sub.executionResult.durationMs,
          timedOut: sub.executionResult.timedOut,
          blockedReason: sub.executionResult.blockedReason ?? null,
          sandboxIsolation: sub.executionResult.sandboxIsolation,
          executedAt: sub.executionResult.executedAt,
        })
        .onConflictDoNothing();
    }

    for (const ch of state.referenceChunks ?? []) {
      const validVec =
        Array.isArray(ch.embeddingVector) &&
        ch.embeddingVector.length === VECTOR_DIMENSIONS &&
        ch.embeddingVector.every((v) => typeof v === 'number' && Number.isFinite(v))
          ? ch.embeddingVector
          : null;

      await tx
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
            ch.embeddingDimensions ?? (validVec ? VECTOR_DIMENSIONS : null),
          embeddingVector: validVec,
          embedding: validVec,
        })
        .onConflictDoNothing();
    }

    for (const node of state.knowledgeNodes ?? []) {
      await tx
        .insert(schema.learnerKnowledgeNodes)
        .values({
          id: node.id,
          userId,
          competencyId: node.competencyId,
          learningPathId: node.learningPathId,
          subject: node.subject ?? null,
          code: node.code,
          title: node.title,
          proficiency: node.proficiency,
          evidenceMaturity: node.evidenceMaturity,
          transferStatus: node.transferStatus,
          confidenceScore: node.confidenceScore,
          freshnessScale: node.freshnessScale,
          freshnessStatus: node.freshnessStatus,
          retentionFailureStreak: node.retentionFailureStreak,
          distinctRichUnaidedSessions: node.distinctRichUnaidedSessions,
          activeMisconceptionIds: node.activeMisconceptionIds,
          activeMisconceptionSummaries: node.activeMisconceptionSummaries,
          hasVerifiedRichUnaidedPass: node.hasVerifiedRichUnaidedPass,
          appliedConfidenceCap: node.appliedConfidenceCap,
          lastEvaluatedAt: node.lastEvaluatedAt,
          lastDemonstratedAt: node.lastDemonstratedAt,
          legacyStatusProjection: node.legacyStatusProjection,
          projectionVersion: node.projectionVersion,
          lastInputTimestamp: node.lastInputTimestamp,
          projectedAt: node.projectedAt,
          updatedAt: node.updatedAt,
        })
        .onConflictDoNothing();
    }

    for (const mis of state.misconceptions ?? []) {
      await tx
        .insert(schema.misconceptionRecords)
        .values({
          id: mis.id,
          userId,
          competencyId: mis.competencyId,
          learningPathId: mis.learningPathId ?? null,
          subject: mis.subject ?? null,
          label: mis.label,
          description: mis.description,
          severity: mis.severity,
          status: mis.status,
          lifecycleStage: mis.lifecycleStage,
          occurrenceCount: mis.occurrenceCount,
          sourceEvidenceId: mis.sourceEvidenceId ?? null,
          detectedAt: mis.detectedAt,
          lastUpdatedAt: mis.lastUpdatedAt,
          resolvedAt: mis.resolvedAt ?? null,
        })
        .onConflictDoNothing();
    }

    for (const log of state.teachingInteractions ?? []) {
      await tx
        .insert(schema.teachingInteractionLogs)
        .values({
          id: log.id,
          userId,
          competencyId: log.competencyId,
          learningPathId: log.learningPathId ?? null,
          sessionId: log.sessionId ?? null,
          eventType: log.eventType,
          activeTaskKind: log.activeTaskKind ?? null,
          postRemediationState: log.postRemediationState ?? null,
          ruleId: log.ruleId ?? null,
          action: log.action ?? null,
          misconceptionId: log.misconceptionId ?? null,
          evidenceId: log.evidenceId ?? null,
          reasonSummary: log.reasonSummary,
          occurredAt: log.occurredAt,
        })
        .onConflictDoNothing();
    }
  });

  return plan;
}

export async function migrateJsonFileToPostgres(
  jsonFilePath: string,
  options?: { dryRun?: boolean }
): Promise<JsonToPostgresMigrationPlan> {
  const absPath = path.resolve(jsonFilePath);
  const raw = fs.readFileSync(absPath, 'utf-8');
  const parsed = JSON.parse(raw) as DatabaseState;
  if (options?.dryRun) {
    return buildJsonToPostgresMigrationPlan(parsed);
  }
  return migrateJsonStateToPostgres(parsed);
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const dryRun = process.argv.includes('--dry-run');
  const fileArg = process.argv.find(
    (a, idx) => idx >= 2 && !a.startsWith('--')
  );
  const targetFile =
    fileArg || path.resolve(process.cwd(), '.skillforge-data', 'db.json');

  migrateJsonFileToPostgres(targetFile, { dryRun })
    .then((plan) => {
      console.log(
        JSON.stringify(
          {
            mode: dryRun ? 'dry_run' : 'migrated',
            userId: plan.userId,
            counts: plan.counts,
            validVectorChunksCount: plan.validVectorChunksCount,
          },
          null,
          2
        )
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error(
        'Migration failed:',
        err instanceof Error ? err.message : String(err)
      );
      process.exit(1);
    });
}
