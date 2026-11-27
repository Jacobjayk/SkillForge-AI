import type {
  AdaptiveAssessmentSession,
  AdaptiveAssessmentSessionPublic,
  Competency,
  HumanReviewRecord,
  KnowledgeGap,
  LearnerOrchestrationPlan,
  LearningPath,
  Module,
  OrchestratorActionType,
  OrchestratorLessonContextGuidance,
  OrchestratorPriorityTier,
  OrchestratorRecommendation,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeMode,
  ProgressionGate,
  RetentionCompetencyPlanItem,
  RetentionPlanResponse,
  TeachingInteractionLog,
  TutoringSession,
  WorkspaceSnapshot,
} from '../../shared/types';
import {
  getProficiencyRank,
  meetsProficiencyThreshold,
} from '../../src/utils/progression';
import { computeConfidenceScore } from './freshness';
import {
  evaluatePrerequisiteHealth,
  isMisconceptionActive,
} from './knowledgeModel';
import { buildPersistedKnowledgeNodeProjection } from './knowledgeProjectionService';
import {
  buildRetentionPlan,
  resolveSubjectAdapter,
  SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE,
} from './retentionEngine';
import { parseAdaptiveStrategyFromInteractionLog } from './learnerContextBuilder';

type AnyAssessmentSession = AdaptiveAssessmentSession | AdaptiveAssessmentSessionPublic;

export interface BuildOrchestrationPlanOptions {
  nowIso?: string;
  learningPathId?: string;
  moduleId?: string;
  lessonId?: string;
  competencyId?: string;
  humanReviews?: readonly HumanReviewRecord[];
  retentionPlan?: RetentionPlanResponse;
}

interface CompetencyLocation {
  path: LearningPath;
  module: Module;
  primaryLessonId?: string;
  primaryLessonTitle?: string;
  nextUncompletedLessonId?: string;
  nextUncompletedLessonTitle?: string;
}

interface ModuleStatusInfo {
  path: LearningPath;
  module: Module;
  allLessonsCompleted: boolean;
  firstUncompletedLesson?: Module['lessons'][number];
  firstLesson?: Module['lessons'][number];
  hasFormalAssessment: boolean;
  formalAssessmentPassed: boolean;
  prerequisiteModuleIds: string[];
  prerequisiteHealthOk: boolean;
  unhealthyPrerequisiteCompetencyIds: string[];
  unhealthyPrerequisiteReasons: string[];
  blockingReviewIds: string[];
}

function parseMs(iso?: string | null): number {
  if (!iso) return NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : NaN;
}

function isPriorityHigher(
  a: OrchestratorRecommendation,
  b: OrchestratorRecommendation
): number {
  if (b.priorityScore !== a.priorityScore) {
    return b.priorityScore - a.priorityScore;
  }
  const tierRank: Record<OrchestratorPriorityTier, number> = {
    critical: 4,
    high: 3,
    normal: 2,
    low: 1,
  };
  if (tierRank[b.priorityTier] !== tierRank[a.priorityTier]) {
    return tierRank[b.priorityTier] - tierRank[a.priorityTier];
  }
  return a.id.localeCompare(b.id);
}

function buildLiveNodeForCompetency(params: {
  userId: string;
  competency: Competency;
  subject: string;
  existingNode?: PersistedKnowledgeNode;
  evidence: WorkspaceSnapshot['competencyEvidence'];
  misconceptions: readonly PersistedMisconceptionRecord[];
  nowIso: string;
}): PersistedKnowledgeNode {
  const {
    userId,
    competency,
    subject,
    existingNode,
    evidence,
    misconceptions,
    nowIso,
  } = params;

  const compEvidence = evidence.filter((e) => e.competencyId === competency.id);
  const compMisconceptions = misconceptions.filter(
    (m) => m.competencyId === competency.id
  );
  const activeMisconceptions = compMisconceptions.filter(isMisconceptionActive);

  // If raw evidence exists, project deterministically and apply live time decay against nowIso.
  if (compEvidence.length > 0) {
    const projected = buildPersistedKnowledgeNodeProjection({
      userId,
      competency,
      subject,
      evidence: compEvidence,
      misconceptions: compMisconceptions,
      nowIso,
    });
    const liveConf = computeConfidenceScore(compEvidence, {
      targetCompetencyId: competency.id,
      nowIso,
      initialProficiency:
        competency.status === 'introduced' ? 'introduced' : 'not_started',
    });

    const mergedActiveMisconceptionIds = Array.from(
      new Set([
        ...projected.activeMisconceptionIds,
        ...(existingNode?.activeMisconceptionIds ?? []).filter((id) => {
          const rec = compMisconceptions.find((m) => m.id === id);
          return !rec || isMisconceptionActive(rec);
        }),
      ])
    );

    return {
      ...projected,
      freshnessScale: Number(liveConf.freshnessScale.toFixed(4)),
      freshnessStatus: liveConf.freshnessStatus,
      confidenceScore: Math.min(
        projected.appliedConfidenceCap,
        liveConf.confidenceScore
      ),
      activeMisconceptionIds: mergedActiveMisconceptionIds,
    };
  }

  // If no raw evidence rows exist (e.g. direct persisted node state or seed introduced competency)
  if (existingNode) {
    const mergedActiveMisconceptionIds = Array.from(
      new Set([
        ...existingNode.activeMisconceptionIds.filter((id) => {
          const rec = compMisconceptions.find((m) => m.id === id);
          return !rec || isMisconceptionActive(rec);
        }),
        ...activeMisconceptions.map((m) => m.id),
      ])
    );
    return {
      ...existingNode,
      activeMisconceptionIds: mergedActiveMisconceptionIds,
    };
  }

  return buildPersistedKnowledgeNodeProjection({
    userId,
    competency,
    subject,
    evidence: [],
    misconceptions: compMisconceptions,
    nowIso,
  });
}

function getLatestEvidenceTimestampMs(
  evidence: WorkspaceSnapshot['competencyEvidence'],
  competencyId: string,
  passingOnly = false
): number {
  let latest = 0;
  for (const ev of evidence) {
    if (ev.competencyId !== competencyId) continue;
    if (passingOnly && !(ev.passed === true || (ev.passed !== false && ev.score >= 70))) {
      continue;
    }
    const ms = parseMs(ev.createdAt);
    if (Number.isFinite(ms) && ms > latest) {
      latest = ms;
    }
  }
  return latest;
}

function hasPassedModuleAssessment(params: {
  moduleId: string;
  assessmentResults: WorkspaceSnapshot['assessmentResults'];
  adaptiveSessions: readonly AnyAssessmentSession[];
}): boolean {
  const { moduleId, assessmentResults, adaptiveSessions } = params;
  if (assessmentResults.some((r) => r.moduleId === moduleId && r.passed)) {
    return true;
  }
  return adaptiveSessions.some(
    (s) =>
      s.moduleId === moduleId &&
      s.status === 'completed' &&
      Boolean(s.report?.passed) &&
      !s.resubmissionRequested &&
      s.humanReviewDecision !== 'reject_evidence' &&
      s.humanReviewDecision !== 'request_resubmission'
  );
}

function hasPassedFinalMasteryAssessment(params: {
  learningPathId: string;
  adaptiveSessions: readonly AnyAssessmentSession[];
}): boolean {
  return params.adaptiveSessions.some(
    (s) =>
      s.learningPathId === params.learningPathId &&
      s.assessmentType === 'final_mastery' &&
      s.status === 'completed' &&
      Boolean(s.report?.passed) &&
      !s.resubmissionRequested &&
      s.humanReviewDecision !== 'reject_evidence' &&
      s.humanReviewDecision !== 'request_resubmission'
  );
}

function isSessionExpiredAt(session: AnyAssessmentSession, nowIso: string): boolean {
  if (session.status !== 'created' && session.status !== 'in_progress') {
    return false;
  }
  if (!session.expiresAt) return false;
  const exp = parseMs(session.expiresAt);
  const now = parseMs(nowIso);
  return Number.isFinite(exp) && Number.isFinite(now) && now > exp;
}

function isBlockingHumanReviewSession(params: {
  session: AnyAssessmentSession;
  reviewRecord?: HumanReviewRecord;
  allSessionsForPath: readonly AnyAssessmentSession[];
}): {
  blocking: boolean;
  kind: 'resubmission' | 'awaiting_review' | null;
  statusLabel: string;
} {
  const { session, reviewRecord, allSessionsForPath } = params;

  if (
    reviewRecord &&
    (reviewRecord.status === 'dismissed' || reviewRecord.status === 'cancelled')
  ) {
    return { blocking: false, kind: null, statusLabel: reviewRecord.status };
  }

  const effectiveDecision = reviewRecord?.decision ?? session.humanReviewDecision;
  const effectiveStatus = reviewRecord?.status ?? session.humanReviewStatus;
  const isResubmission =
    Boolean(session.resubmissionRequested) ||
    effectiveDecision === 'request_resubmission' ||
    effectiveDecision === 'reject_evidence';

  if (isResubmission) {
    const reviewedMs = parseMs(
      reviewRecord?.resolvedAt ??
        reviewRecord?.updatedAt ??
        session.humanReviewedAt ??
        session.updatedAt
    );
    const supersededByNewPass = allSessionsForPath.some((other) => {
      if (other.id === session.id) return false;
      if (other.status !== 'completed' || !other.report?.passed) return false;
      if (other.resubmissionRequested) return false;
      if (
        other.humanReviewDecision === 'reject_evidence' ||
        other.humanReviewDecision === 'request_resubmission'
      ) {
        return false;
      }
      const sameModule =
        Boolean(session.moduleId) && other.moduleId === session.moduleId;
      const sameComp =
        Boolean(session.competencyId) &&
        other.competencyId === session.competencyId;
      const sameType = other.assessmentType === session.assessmentType;
      if (!sameModule && !sameComp && !sameType) return false;
      const otherMs = parseMs(other.completedAt ?? other.updatedAt);
      return Number.isFinite(otherMs) && (!Number.isFinite(reviewedMs) || otherMs > reviewedMs);
    });

    if (supersededByNewPass) {
      return { blocking: false, kind: null, statusLabel: 'superseded' };
    }

    return {
      blocking: true,
      kind: 'resubmission',
      statusLabel:
        effectiveDecision === 'reject_evidence'
          ? 'Evidence rejected — resubmission required'
          : 'Resubmission requested by reviewer',
    };
  }

  if (
    session.status === 'awaiting_review' ||
    effectiveStatus === 'pending' ||
    effectiveStatus === 'claimed' ||
    effectiveStatus === 'in_review'
  ) {
    return {
      blocking: true,
      kind: 'awaiting_review',
      statusLabel:
        effectiveStatus === 'in_review'
          ? 'Human review in progress'
          : effectiveStatus === 'claimed'
            ? 'Claimed by reviewer'
            : 'Awaiting human review',
    };
  }

  return { blocking: false, kind: null, statusLabel: 'resolved' };
}

function getUnsuccessfulExplanationCountSincePass(params: {
  interactions: readonly TeachingInteractionLog[];
  competencyId: string;
  lastPassMs: number;
}): { count: number; markedUnsuccessful: boolean; latestReason?: string } {
  let count = 0;
  let markedUnsuccessful = false;
  let latestReason: string | undefined;

  for (const log of params.interactions) {
    if (log.competencyId !== params.competencyId) continue;
    const ms = parseMs(log.occurredAt);
    if (Number.isFinite(ms) && params.lastPassMs > 0 && ms <= params.lastPassMs) {
      continue;
    }
    if (log.eventType === 'adaptive_explanation') {
      count += 1;
      const parsed = parseAdaptiveStrategyFromInteractionLog(log);
      if (parsed.unsuccessful || /mode=explain_differently/i.test(log.reasonSummary)) {
        markedUnsuccessful = true;
        latestReason = log.reasonSummary;
      }
    }
  }

  return { count, markedUnsuccessful, latestReason };
}

function countRecentFailedPracticeAttempts(params: {
  practiceSessions: WorkspaceSnapshot['practiceSessions'];
  competencyId: string;
  lastPassMs: number;
}): { consecutiveFailures: number; totalFailuresAfterPass: number } {
  const attempts: { passed: boolean; ms: number }[] = [];
  for (const sess of params.practiceSessions ?? []) {
    if (sess.competencyId !== params.competencyId) continue;
    for (const att of sess.attempts ?? []) {
      const ms = parseMs(att.submittedAt);
      if (Number.isFinite(ms) && params.lastPassMs > 0 && ms <= params.lastPassMs) {
        continue;
      }
      attempts.push({ passed: att.evaluation.passed, ms });
    }
  }
  attempts.sort((a, b) => a.ms - b.ms);
  let consecutiveFailures = 0;
  let totalFailuresAfterPass = 0;
  for (const att of attempts) {
    if (att.passed) {
      consecutiveFailures = 0;
    } else {
      consecutiveFailures += 1;
      totalFailuresAfterPass += 1;
    }
  }
  return { consecutiveFailures, totalFailuresAfterPass };
}

function mapPracticeModeToActionType(
  mode: PracticeMode
): OrchestratorActionType {
  if (mode === 'transfer') return 'transfer_assessment';
  if (mode === 'retention') return 'retention_revision';
  if (mode === 'foundational' || mode === 'guided' || mode === 'misconception_targeted') {
    return 'guided_practice';
  }
  return 'independent_practice';
}

function makeEvidenceIntegrityNote(node: PersistedKnowledgeNode): string | undefined {
  if (node.appliedConfidenceCap < 100 && !node.hasVerifiedRichUnaidedPass) {
    return `Confidence is currently capped at ${node.appliedConfidenceCap}% until you complete an unaided practical or open-response verification.`;
  }
  if (node.evidenceMaturity === 'single_demonstration') {
    return 'Only one independent demonstration recorded so far; spaced verification (>= 18h apart) is required for repeated mastery.';
  }
  return undefined;
}

/**
 * Phase 4.7 — Central Deterministic Adaptive Learning Orchestrator.
 *
 * Inspects persisted learner evidence, live freshness, confidence caps, prerequisites,
 * misconceptions, assistance/explanation history, active sessions, human reviews, and
 * Phase 4.6 retention schedules to synthesize a prioritized, non-contradictory plan.
 */
export function buildAdaptiveLearningOrchestrationPlan(
  snapshot: WorkspaceSnapshot,
  options?: BuildOrchestrationPlanOptions
): LearnerOrchestrationPlan {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const activePathsAll = snapshot.learningPaths.filter((p) => p.status === 'active');
  const scopedPaths = options?.learningPathId
    ? snapshot.learningPaths.filter((p) => p.id === options.learningPathId)
    : activePathsAll;

  if (scopedPaths.length === 0) {
    return {
      generatedAt: nowIso,
      learningPathId: options?.learningPathId,
      primaryRecommendation: null,
      recommendations: [],
      progressionGates: [],
      summary: {
        totalActivePaths: activePathsAll.length,
        blockedScopesCount: 0,
        dueRetentionCount: 0,
        pendingReviewsCount: 0,
        readyToAdvanceCount: 0,
        activeMisconceptionsCount: 0,
      },
    };
  }

  const retentionPlan =
    options?.retentionPlan ??
    buildRetentionPlan(snapshot, {
      nowIso,
      learningPathId: options?.learningPathId,
    });

  const completedLessonIds = new Set(
    snapshot.progressRecords.filter((r) => r.completed).map((r) => r.lessonId)
  );
  const existingNodeMap = new Map(
    (snapshot.knowledgeNodes ?? []).map((n) => [n.competencyId, n])
  );
  const allMisconceptions = snapshot.misconceptions ?? [];
  const allInteractions = snapshot.teachingInteractions ?? [];
  const allTutoringSessions = snapshot.tutoringSessions ?? [];
  const allPracticeSessions = snapshot.practiceSessions ?? [];
  const allAdaptiveSessions = snapshot.adaptiveAssessmentSessions ?? [];
  const reviewById = new Map(
    (options?.humanReviews ?? []).map((r) => [r.id, r])
  );
  const reviewBySessionId = new Map(
    (options?.humanReviews ?? []).map((r) => [r.assessmentSessionId, r])
  );
  const retentionItemByCompId = new Map<string, RetentionCompetencyPlanItem>(
    retentionPlan.items.map((item) => [item.competencyId, item])
  );
  const scheduleByCompId = new Map(
    (snapshot.reviewSchedules ?? []).map((s) => [s.competencyId, s])
  );

  const liveNodeByCompId = new Map<string, PersistedKnowledgeNode>();
  for (const comp of snapshot.competencies) {
    const path = snapshot.learningPaths.find((p) => p.id === comp.learningPathId);
    liveNodeByCompId.set(
      comp.id,
      buildLiveNodeForCompetency({
        userId: snapshot.user.id,
        competency: comp,
        subject: path?.subject ?? 'General Study',
        existingNode: existingNodeMap.get(comp.id),
        evidence: snapshot.competencyEvidence,
        misconceptions: allMisconceptions,
        nowIso,
      })
    );
  }

  const progressionGates: ProgressionGate[] = [];
  const candidates: OrchestratorRecommendation[] = [];
  let pendingReviewsCount = 0;

  for (const path of scopedPaths) {
    const adapter = resolveSubjectAdapter(path.subject, path.title);
    const pathModules = path.milestones.flatMap((ms) => ms.modules);
    const moduleById = new Map(pathModules.map((m) => [m.id, m]));
    const pathCompMap = new Map(
      snapshot.competencies
        .filter((c) => c.learningPathId === path.id)
        .map((c) => [c.id, c])
    );
    const pathAdaptiveSessions = allAdaptiveSessions.filter(
      (s) => s.learningPathId === path.id
    );

    const compLocationMap = new Map<string, CompetencyLocation>();
    for (const mod of pathModules) {
      const firstUncompleted = mod.lessons.find(
        (l) => !completedLessonIds.has(l.id)
      );
      const primaryLesson = firstUncompleted ?? mod.lessons[0];
      for (const compId of mod.competencyIds) {
        if (!compLocationMap.has(compId)) {
          compLocationMap.set(compId, {
            path,
            module: mod,
            primaryLessonId: primaryLesson?.id,
            primaryLessonTitle: primaryLesson?.title,
            nextUncompletedLessonId: firstUncompleted?.id,
            nextUncompletedLessonTitle: firstUncompleted?.title,
          });
        }
      }
    }

    // Track human reviews first so prerequisite checks and module gating are review-aware
    const blockedByReviewCompIds = new Set<string>();
    const blockedByReviewModuleIds = new Set<string>();
    const resubmissionBlockedCompIds = new Set<string>();
    const awaitingReviewCompIds = new Set<string>();

    for (const session of pathAdaptiveSessions) {
      const reviewRecord =
        (session.humanReviewId
          ? reviewById.get(session.humanReviewId)
          : undefined) ?? reviewBySessionId.get(session.id);

      const reviewCheck = isBlockingHumanReviewSession({
        session,
        reviewRecord,
        allSessionsForPath: pathAdaptiveSessions,
      });

      if (!reviewCheck.blocking || !reviewCheck.kind) continue;
      pendingReviewsCount += 1;

      const affectedCompIds = new Set<string>();
      if (session.competencyId) affectedCompIds.add(session.competencyId);
      for (const cr of session.report?.competencyResults ?? []) {
        affectedCompIds.add(cr.competencyId);
      }
      if (affectedCompIds.size === 0 && session.moduleId) {
        for (const cid of moduleById.get(session.moduleId)?.competencyIds ?? []) {
          affectedCompIds.add(cid);
        }
      }

      const primaryCompId = Array.from(affectedCompIds)[0];
      const primaryComp = primaryCompId ? pathCompMap.get(primaryCompId) : undefined;
      const loc = primaryCompId ? compLocationMap.get(primaryCompId) : undefined;
      const targetMod = session.moduleId
        ? moduleById.get(session.moduleId)
        : loc?.module;

      for (const cid of affectedCompIds) {
        blockedByReviewCompIds.add(cid);
        if (reviewCheck.kind === 'resubmission') {
          resubmissionBlockedCompIds.add(cid);
        } else {
          awaitingReviewCompIds.add(cid);
        }
      }
      if (targetMod) {
        blockedByReviewModuleIds.add(targetMod.id);
      }

      const reviewId = reviewRecord?.id ?? session.humanReviewId;
      const reviewStatus =
        reviewCheck.kind === 'resubmission'
          ? 'resubmission_requested'
          : (reviewRecord?.status ?? session.humanReviewStatus ?? 'pending');

      const instructions =
        reviewRecord?.resubmissionInstructions ??
        (reviewCheck.kind === 'resubmission'
          ? 'Review the evaluator feedback and complete a clean unaided reassessment.'
          : undefined);

      progressionGates.push({
        scopeType: targetMod ? 'module' : 'learning_path',
        scopeId: targetMod?.id ?? path.id,
        scopeTitle: targetMod?.title ?? path.title,
        blockedAction: 'progress_next_objective',
        blockingType: 'human_review',
        reason:
          reviewCheck.kind === 'resubmission'
            ? `Advancement is locked until resubmission is completed for "${session.title}".`
            : `Advancement is paused while "${session.title}" awaits human review verification.`,
        blockingCompetencyIds: Array.from(affectedCompIds),
        blockingReviewIds: reviewId ? [reviewId] : undefined,
      });

      candidates.push({
        id: `rec-hrev-${session.id}`,
        actionType: 'human_review_followup',
        priorityTier: reviewCheck.kind === 'resubmission' ? 'critical' : 'high',
        priorityScore: reviewCheck.kind === 'resubmission' ? 960 : 865,
        ruleId:
          reviewCheck.kind === 'resubmission'
            ? 'ORCH-HREV-RESUBMIT'
            : 'ORCH-HREV-AWAITING',
        title:
          reviewCheck.kind === 'resubmission'
            ? `Resubmission Required: ${session.title}`
            : `Human Review Pending: ${session.title}`,
        summary:
          reviewCheck.kind === 'resubmission'
            ? instructions ?? 'Reviewer requested additional evidence before unlocking progression.'
            : 'Your assessment submission is queued for human verification; inspect status or review weak spots while awaiting sign-off.',
        rationale:
          reviewCheck.kind === 'resubmission'
            ? `Assessment "${session.title}" requires learner resubmission (${reviewCheck.statusLabel}). Progression past this objective remains locked.`
            : `Assessment "${session.title}" is currently "${reviewCheck.statusLabel}". Unverified work cannot establish mastery or unlock downstream advancement.`,
        explanationFactors: [
          `Review status: ${reviewCheck.statusLabel}`,
          ...(primaryComp ? [`Competency: ${primaryComp.code} — ${primaryComp.title}`] : []),
          ...(instructions ? [`Guidance: ${instructions}`] : []),
          'Phase 4.0/4.5 rule: Human review cannot be bypassed for progression',
        ],
        learningPathId: path.id,
        learningPathTitle: path.title,
        subject: path.subject,
        milestoneId: targetMod?.milestoneId,
        moduleId: targetMod?.id,
        moduleTitle: targetMod?.title,
        lessonId: loc?.primaryLessonId,
        lessonTitle: loc?.primaryLessonTitle,
        competencyId: primaryComp?.id,
        competencyCode: primaryComp?.code,
        competencyTitle: primaryComp?.title,
        actionTarget: {
          learningPathId: path.id,
          moduleId: targetMod?.id,
          competencyId: primaryComp?.id,
          assessmentType: session.assessmentType,
          assessmentSessionId: session.id,
          humanReviewId: reviewId,
          humanReviewStatus: reviewStatus,
        },
        evidenceIntegrityNote:
          'Mastery and progression updates remain held until human verification concludes.',
        estimatedMinutes: 15,
      });
    }

    // Evaluate module statuses & prerequisite health
    const moduleStatusById = new Map<string, ModuleStatusInfo>();
    const blockedModuleIds = new Set<string>();
    const blockedCompetencyIds = new Set<string>(blockedByReviewCompIds);

    for (const mod of pathModules) {
      const firstUncompleted = mod.lessons.find(
        (l) => !completedLessonIds.has(l.id)
      );
      const allLessonsCompleted = !firstUncompleted;
      const hasFormalAssessment = snapshot.assessments.some(
        (a) => a.moduleId === mod.id
      );
      const formalAssessmentPassed = hasPassedModuleAssessment({
        moduleId: mod.id,
        assessmentResults: snapshot.assessmentResults,
        adaptiveSessions: pathAdaptiveSessions,
      });

      const prereqIds = mod.prerequisiteModuleIds ?? [];
      const prereqRequirements = prereqIds.flatMap((pid) => {
        const prereqMod = moduleById.get(pid);
        if (!prereqMod) return [];
        return prereqMod.competencyIds.map((cid) => ({ competencyId: cid }));
      });

      const prereqHealth = evaluatePrerequisiteHealth(
        prereqRequirements,
        liveNodeByCompId,
        adapter.prerequisitePolicy
      );

      const unhealthyIds = prereqHealth.unhealthyPrerequisites.map(
        (u) => u.competencyId
      );
      const unhealthyReasons = prereqHealth.unhealthyPrerequisites.map(
        (u) => u.reason
      );
      const blockingReviewIds: string[] = [];

      // Also verify prerequisite modules with no competencies OR with blocking human reviews
      for (const pid of prereqIds) {
        const prereqMod = moduleById.get(pid);
        if (!prereqMod) continue;
        if (blockedByReviewModuleIds.has(pid)) {
          unhealthyReasons.push(
            `Prerequisite module "${prereqMod.title}" has an unresolved human review.`
          );
          for (const cid of prereqMod.competencyIds) {
            if (!unhealthyIds.includes(cid)) unhealthyIds.push(cid);
          }
        }
        if (prereqMod.competencyIds.length === 0) {
          const prereqDone = prereqMod.lessons.every((l) =>
            completedLessonIds.has(l.id)
          );
          const prereqPassed =
            !snapshot.assessments.some((a) => a.moduleId === prereqMod.id) ||
            hasPassedModuleAssessment({
              moduleId: prereqMod.id,
              assessmentResults: snapshot.assessmentResults,
              adaptiveSessions: pathAdaptiveSessions,
            });
          if (!prereqDone || !prereqPassed) {
            unhealthyReasons.push(
              `Prerequisite module "${prereqMod.title}" must be completed and passed first.`
            );
          }
        }
      }

      const prereqOk =
        prereqHealth.allHealthy && unhealthyReasons.length === 0;

      moduleStatusById.set(mod.id, {
        path,
        module: mod,
        allLessonsCompleted,
        firstUncompletedLesson: firstUncompleted,
        firstLesson: mod.lessons[0],
        hasFormalAssessment,
        formalAssessmentPassed,
        prerequisiteModuleIds: prereqIds,
        prerequisiteHealthOk: prereqOk,
        unhealthyPrerequisiteCompetencyIds: unhealthyIds,
        unhealthyPrerequisiteReasons: unhealthyReasons,
        blockingReviewIds,
      });

      if (!prereqOk) {
        blockedModuleIds.add(mod.id);
        for (const cid of mod.competencyIds) {
          blockedCompetencyIds.add(cid);
        }

        progressionGates.push({
          scopeType: 'module',
          scopeId: mod.id,
          scopeTitle: mod.title,
          blockedAction: 'formal_assessment',
          blockingType: 'prerequisite',
          reason:
            unhealthyReasons[0] ??
            `Prerequisites for "${mod.title}" must be strengthened before advancing.`,
          blockingCompetencyIds: unhealthyIds,
        });

        const repairCompId = unhealthyIds[0];
        const repairComp = repairCompId ? pathCompMap.get(repairCompId) : undefined;
        const repairLoc = repairCompId ? compLocationMap.get(repairCompId) : undefined;
        const repairNode = repairCompId
          ? liveNodeByCompId.get(repairCompId)
          : undefined;
        const repairSchedule = repairCompId
          ? scheduleByCompId.get(repairCompId)
          : undefined;
        const repairRetentionItem = repairCompId
          ? retentionItemByCompId.get(repairCompId)
          : undefined;
        const stalePrereq = prereqHealth.unhealthyPrerequisites.find(
          (u) => u.competencyId === repairCompId && u.status === 'stale'
        );

        const targetModuleForRepair =
          repairLoc?.module ??
          moduleById.get(prereqIds[0]) ??
          mod;
        const targetLessonForRepair =
          targetModuleForRepair.lessons.find(
            (l) => !completedLessonIds.has(l.id)
          ) ?? targetModuleForRepair.lessons[0];

        candidates.push({
          id: `rec-prereq-${mod.id}-${repairCompId ?? targetModuleForRepair.id}`,
          actionType: 'revisit_prerequisite',
          priorityTier: 'high',
          priorityScore: 905,
          ruleId: 'ORCH-PREREQ-GATE',
          title: repairComp
            ? `Revisit Prerequisite: ${repairComp.code} (${repairComp.title})`
            : `Complete Prerequisite: ${targetModuleForRepair.title}`,
          summary: stalePrereq
            ? `Refresh aging prerequisite "${repairComp?.title ?? targetModuleForRepair.title}" before starting "${mod.title}".`
            : `Strengthen prerequisite "${repairComp?.title ?? targetModuleForRepair.title}" to unlock "${mod.title}".`,
          rationale:
            unhealthyReasons[0] ??
            `Module "${mod.title}" requires verified readiness in "${targetModuleForRepair.title}".`,
          explanationFactors: [
            `Blocked module: ${mod.title}`,
            ...unhealthyReasons.slice(0, 2),
            ...(repairNode
              ? [
                  `Prerequisite state: ${repairNode.proficiency} (${repairNode.confidenceScore}% confidence, freshness ${Math.round(repairNode.freshnessScale * 100)}%)`,
                ]
              : []),
            `Subject policy (${adapter.label}): min ${adapter.prerequisitePolicy.minPrerequisiteProficiency} at >= ${adapter.prerequisitePolicy.minPrerequisiteConfidence}% confidence`,
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: targetModuleForRepair.milestoneId,
          moduleId: targetModuleForRepair.id,
          moduleTitle: targetModuleForRepair.title,
          lessonId: targetLessonForRepair?.id,
          lessonTitle: targetLessonForRepair?.title,
          competencyId: repairComp?.id,
          competencyCode: repairComp?.code,
          competencyTitle: repairComp?.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: targetModuleForRepair.id,
            lessonId: targetLessonForRepair?.id,
            competencyId: repairComp?.id,
            ...(repairRetentionItem?.requiresFormalReassessment
              ? {
                  scheduleId: repairRetentionItem.scheduleId,
                  assessmentType: 'retention',
                }
              : stalePrereq && repairSchedule
                ? {
                    scheduleId: repairSchedule.id,
                    retentionWorkflowMode: 'overdue_review',
                  }
                : { practiceMode: 'foundational' }),
          },
          blockedBy: [mod.id],
          estimatedMinutes: targetLessonForRepair?.estimatedMinutes ?? 20,
        });
      }
    }

    // Active resumable adaptive assessment sessions (non-expired)
    for (const session of pathAdaptiveSessions) {
      if (
        (session.status === 'in_progress' || session.status === 'created') &&
        !isSessionExpiredAt(session, nowIso)
      ) {
        const mod = session.moduleId ? moduleById.get(session.moduleId) : undefined;
        if (mod && blockedModuleIds.has(mod.id)) continue;

        const actionType: OrchestratorActionType =
          session.assessmentType === 'transfer'
            ? 'transfer_assessment'
            : session.assessmentType === 'retention'
              ? 'retention_revision'
              : 'formal_assessment';
        const comp = session.competencyId
          ? pathCompMap.get(session.competencyId)
          : undefined;
        const loc = session.competencyId
          ? compLocationMap.get(session.competencyId)
          : undefined;

        candidates.push({
          id: `rec-resume-assess-${session.id}`,
          actionType,
          priorityTier: 'high',
          priorityScore: 795,
          ruleId: 'ORCH-RESUME-ASSESSMENT',
          title: `Resume Assessment: ${session.title}`,
          summary: `Continue your in-progress ${session.assessmentType.replace('_', ' ')} assessment (${Object.values(session.responses).filter((r) => r.answered).length}/${session.items.length} answered).`,
          rationale:
            'An active assessment session is already underway; completing it avoids duplicate attempts and records verified evidence.',
          explanationFactors: [
            `Session status: ${session.status}`,
            `Progress: ${Object.values(session.responses).filter((r) => r.answered).length}/${session.items.length} items answered`,
            ...(comp ? [`Competency: ${comp.code} — ${comp.title}`] : []),
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId ?? loc?.module.milestoneId,
          moduleId: mod?.id ?? loc?.module.id,
          moduleTitle: mod?.title ?? loc?.module.title,
          lessonId: loc?.primaryLessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp?.id,
          competencyCode: comp?.code,
          competencyTitle: comp?.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod?.id,
            competencyId: comp?.id,
            assessmentType: session.assessmentType,
            assessmentSessionId: session.id,
          },
          isResumable: true,
          estimatedMinutes: 15,
        });
      }
    }

    // Per-competency deterministic triage
    for (const comp of pathCompMap.values()) {
      const node = liveNodeByCompId.get(comp.id);
      if (!node) continue;
      const loc = compLocationMap.get(comp.id);
      const mod = loc?.module;
      const moduleBlocked = mod ? blockedModuleIds.has(mod.id) : false;
      const reviewBlocked = blockedByReviewCompIds.has(comp.id);

      const compMisconceptions = allMisconceptions.filter(
        (m) => m.competencyId === comp.id
      );
      const activeMisconceptions = compMisconceptions.filter(isMisconceptionActive);
      const highMisconceptions = activeMisconceptions.filter(
        (m) => m.severity === 'high'
      );
      const openGaps = snapshot.knowledgeGaps.filter(
        (g) => !g.resolved && g.competencyId === comp.id
      );
      const retentionItem = retentionItemByCompId.get(comp.id);
      const lastPassMs = getLatestEvidenceTimestampMs(
        snapshot.competencyEvidence,
        comp.id,
        true
      );
      const explSignals = getUnsuccessfulExplanationCountSincePass({
        interactions: allInteractions,
        competencyId: comp.id,
        lastPassMs,
      });
      const practiceSignals = countRecentFailedPracticeAttempts({
        practiceSessions: allPracticeSessions,
        competencyId: comp.id,
        lastPassMs,
      });
      const activeTutoring = allTutoringSessions.find(
        (t) => t.competencyId === comp.id && t.status === 'active'
      );
      const activePractice = allPracticeSessions.find(
        (p) => p.competencyId === comp.id && p.status === 'active'
      );

      // 1. Retention / stale knowledge triage (unless review-blocked or prerequisite-blocked)
      if (
        !reviewBlocked &&
        !moduleBlocked &&
        retentionItem &&
        (retentionItem.requiresFormalReassessment ||
          retentionItem.dueStatus === 'overdue' ||
          retentionItem.dueStatus === 'due' ||
          retentionItem.freshnessStatus === 'stale')
      ) {
        if (retentionItem.requiresFormalReassessment) {
          progressionGates.push({
            scopeType: 'competency',
            scopeId: comp.id,
            scopeTitle: `${comp.code}: ${comp.title}`,
            blockedAction: 'progress_next_objective',
            blockingType: 'retention_overdue',
            reason: `${comp.code} evidence freshness has decayed (${Math.round(retentionItem.freshnessScale * 100)}%) or lapsed repeatedly; formal retention reassessment is required before advancing.`,
            blockingCompetencyIds: [comp.id],
          });

          candidates.push({
            id: `rec-retention-reassess-${comp.id}`,
            actionType: 'retention_revision',
            priorityTier: 'high',
            priorityScore: 835,
            ruleId: 'ORCH-RETENTION-REASSESS',
            title: `Formal Retention Reassessment: ${comp.code}`,
            summary: `Re-verify ${comp.title} with a closed-book retention assessment to restore decayed confidence.`,
            rationale:
              retentionItem.recommendationReasons[0] ??
              `Evidence freshness dropped to ${Math.round(retentionItem.freshnessScale * 100)}% (${retentionItem.freshnessStatus}).`,
            explanationFactors: [
              ...retentionItem.recommendationReasons,
              `Recommended formats: ${retentionItem.recommendedFormats.slice(0, 2).join(', ')}`,
            ],
            learningPathId: path.id,
            learningPathTitle: path.title,
            subject: path.subject,
            milestoneId: mod?.milestoneId,
            moduleId: mod?.id,
            moduleTitle: mod?.title,
            lessonId: loc?.primaryLessonId,
            lessonTitle: loc?.primaryLessonTitle,
            competencyId: comp.id,
            competencyCode: comp.code,
            competencyTitle: comp.title,
            actionTarget: {
              learningPathId: path.id,
              moduleId: mod?.id,
              competencyId: comp.id,
              scheduleId: retentionItem.scheduleId,
              assessmentType: 'retention',
            },
            evidenceIntegrityNote: SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE,
            estimatedMinutes: 12,
          });
        } else {
          const isOverdueOrStale =
            retentionItem.dueStatus === 'overdue' ||
            retentionItem.freshnessStatus === 'stale';
          candidates.push({
            id: `rec-retention-rev-${comp.id}`,
            actionType: 'retention_revision',
            priorityTier: isOverdueOrStale ? 'high' : 'normal',
            priorityScore: isOverdueOrStale ? 775 : 645,
            ruleId: isOverdueOrStale
              ? 'ORCH-RETENTION-OVERDUE'
              : 'ORCH-RETENTION-DUE',
            title: isOverdueOrStale
              ? `Overdue Revision: ${comp.code} (${comp.title})`
              : `Spaced Retrieval Due: ${comp.code}`,
            summary: `Run an unaided retrieval exercise for ${comp.title} to reinforce long-term memory.`,
            rationale:
              retentionItem.recommendationReasons[0] ??
              'Spaced repetition schedule is due for active recall.',
            explanationFactors: [
              ...retentionItem.recommendationReasons,
              `Current confidence: ${retentionItem.confidenceScore}% (freshness ${Math.round(retentionItem.freshnessScale * 100)}%)`,
            ],
            learningPathId: path.id,
            learningPathTitle: path.title,
            subject: path.subject,
            milestoneId: mod?.milestoneId,
            moduleId: mod?.id,
            moduleTitle: mod?.title,
            lessonId: loc?.primaryLessonId,
            lessonTitle: loc?.primaryLessonTitle,
            competencyId: comp.id,
            competencyCode: comp.code,
            competencyTitle: comp.title,
            actionTarget: {
              learningPathId: path.id,
              moduleId: mod?.id,
              competencyId: comp.id,
              scheduleId: retentionItem.scheduleId,
              retentionWorkflowMode:
                retentionItem.dueStatus === 'overdue'
                  ? 'overdue_review'
                  : 'spaced_practice',
            },
            evidenceIntegrityNote: SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE,
            estimatedMinutes: 8,
          });
        }
      }

      if (moduleBlocked || reviewBlocked) {
        continue;
      }

      // 2. Alternative explanation when learner signaled current framing didn't click
      if (
        explSignals.markedUnsuccessful ||
        (explSignals.count >= 2 &&
          getProficiencyRank(node.proficiency) <
            getProficiencyRank('demonstrated_independently'))
      ) {
        candidates.push({
          id: `rec-alt-explain-${comp.id}`,
          actionType: 'alternative_explanation',
          priorityTier: 'high',
          priorityScore: 790,
          ruleId: 'ORCH-ALT-EXPLANATION',
          title: `Try an Alternative Explanation: ${comp.code}`,
          summary: `Switch teaching angle for "${comp.title}" using a different mental model and worked trace.`,
          rationale: explSignals.markedUnsuccessful
            ? 'Previous explanation was marked unhelpful; switching to a contrasting strategy before more practice prevents frustration.'
            : 'Multiple explanation requests without passing verification suggest trying a different teaching strategy.',
          explanationFactors: [
            ...(explSignals.latestReason
              ? [`Prior signal: ${explSignals.latestReason}`]
              : []),
            `Current proficiency: ${node.proficiency} (${node.confidenceScore}% confidence)`,
            `Subject strategy adapter: ${adapter.label}`,
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: mod?.id,
          moduleTitle: mod?.title,
          lessonId: loc?.primaryLessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod?.id,
            lessonId: loc?.primaryLessonId,
            competencyId: comp.id,
            explanationMode: 'explain_differently',
          },
          estimatedMinutes: 8,
        });
      }

      // 3. Socratic tutoring for active misconceptions, high-severity gaps, or active tutoring sessions
      if (
        activeTutoring ||
        activeMisconceptions.length > 0 ||
        openGaps.some((g) => g.severity === 'high')
      ) {
        if (highMisconceptions.length > 0 || activeMisconceptions.length > 0) {
          progressionGates.push({
            scopeType: 'competency',
            scopeId: comp.id,
            scopeTitle: `${comp.code}: ${comp.title}`,
            blockedAction: 'progress_next_objective',
            blockingType: 'misconception',
            reason: `${activeMisconceptions.length} active misconception(s) on ${comp.code} must be resolved and verified independently before advancing.`,
            blockingCompetencyIds: [comp.id],
          });
        }

        const primaryMisc = highMisconceptions[0] ?? activeMisconceptions[0];
        const primaryHighGap = openGaps.find((g) => g.severity === 'high');

        candidates.push({
          id: `rec-tutor-${comp.id}`,
          actionType: 'socratic_tutoring',
          priorityTier: 'high',
          priorityScore: activeTutoring ? 815 : 800,
          ruleId: activeTutoring
            ? 'ORCH-RESUME-TUTOR'
            : 'ORCH-SOCRATIC-MISCONCEPTION',
          title: activeTutoring
            ? `Continue Socratic Tutoring: ${comp.code}`
            : `Resolve Misconception with Socratic Tutor: ${comp.code}`,
          summary: primaryMisc
            ? `Address "${primaryMisc.label}" through guided questioning and verification.`
            : primaryHighGap
              ? `Work through high-severity gap "${primaryHighGap.topic}" step by step.`
              : `Continue your active Socratic dialogue on ${comp.title}.`,
          rationale: activeTutoring
            ? `Active Socratic session is in stage "${activeTutoring.stage.replace(/_/g, ' ')}" and should be completed with independent verification.`
            : primaryMisc
              ? `Active misconception (${primaryMisc.status}, severity ${primaryMisc.severity}) blocks independent mastery until verified resolved.`
              : `Unresolved high-severity gap "${primaryHighGap?.topic}" requires guided diagnostic reasoning.`,
          explanationFactors: [
            ...(primaryMisc
              ? [`Misconception: ${primaryMisc.label} (${primaryMisc.status})`]
              : []),
            ...(primaryHighGap
              ? [`Open high-severity gap: ${primaryHighGap.topic}`]
              : []),
            ...(activeTutoring
              ? [
                  `Session stage: ${activeTutoring.stage.replace(/_/g, ' ')}`,
                  ...(activeTutoring.substantialAssistanceUsed
                    ? ['Substantial assistance used — independent verification still needed']
                    : []),
                ]
              : []),
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: mod?.id,
          moduleTitle: mod?.title,
          lessonId: activeTutoring?.lessonId ?? loc?.primaryLessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: activeTutoring?.moduleId ?? mod?.id,
            lessonId: activeTutoring?.lessonId ?? loc?.primaryLessonId,
            competencyId: comp.id,
            tutoringSessionId: activeTutoring?.id,
          },
          isResumable: Boolean(activeTutoring),
          estimatedMinutes: 12,
        });
      }

      // 4. Active practice session continuity OR step-back / scaffolded practice
      if (activePractice) {
        const mappedAction = mapPracticeModeToActionType(
          activePractice.currentMode
        );
        candidates.push({
          id: `rec-active-practice-${comp.id}`,
          actionType:
            mappedAction === 'transfer_assessment' ||
            mappedAction === 'retention_revision'
              ? 'independent_practice'
              : mappedAction,
          priorityTier: 'high',
          priorityScore: 760,
          ruleId: 'ORCH-RESUME-PRACTICE',
          title: `Continue Practice (${activePractice.currentMode.replace('_', ' ')}): ${comp.code}`,
          summary: `Resume your active practice session on ${comp.title}.`,
          rationale:
            'Resuming your active practice session preserves attempt history and assistance provenance accurately.',
          explanationFactors: [
            `Practice mode: ${activePractice.currentMode}`,
            `Difficulty: ${activePractice.currentDifficulty}`,
            `Attempts completed: ${activePractice.attempts.length}`,
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: activePractice.moduleId,
          moduleTitle: mod?.title,
          lessonId: activePractice.lessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: activePractice.moduleId,
            lessonId: activePractice.lessonId,
            competencyId: comp.id,
            practiceMode: activePractice.currentMode,
            practiceSessionId: activePractice.id,
          },
          isResumable: true,
          evidenceIntegrityNote: makeEvidenceIntegrityNote(node),
          estimatedMinutes: 10,
        });
        continue;
      }

      // 5. Unstudied lesson -> learn_new_concept (only if lesson is NOT completed!)
      if (
        loc?.nextUncompletedLessonId &&
        (node.proficiency === 'not_started' || node.proficiency === 'introduced')
      ) {
        const isFirstModule = mod?.id === pathModules[0]?.id;
        candidates.push({
          id: `rec-learn-${comp.id}-${loc.nextUncompletedLessonId}`,
          actionType: 'learn_new_concept',
          priorityTier: 'normal',
          priorityScore: isFirstModule ? 720 : 655,
          ruleId: 'ORCH-LEARN-CONCEPT',
          title: `Learn Concept: ${loc.nextUncompletedLessonTitle}`,
          summary: `Study "${loc.nextUncompletedLessonTitle}" to build conceptual foundations for ${comp.code}.`,
          rationale: `Lesson "${loc.nextUncompletedLessonTitle}" is uncompleted and its prerequisites are satisfied (${node.proficiency}).`,
          explanationFactors: [
            `Competency: ${comp.code} — ${comp.title}`,
            `Current proficiency: ${node.proficiency}`,
            `Module: ${mod?.title ?? path.title}`,
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: mod?.id,
          moduleTitle: mod?.title,
          lessonId: loc.nextUncompletedLessonId,
          lessonTitle: loc.nextUncompletedLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod?.id,
            lessonId: loc.nextUncompletedLessonId,
            competencyId: comp.id,
          },
          estimatedMinutes:
            mod?.lessons.find((l) => l.id === loc.nextUncompletedLessonId)
              ?.estimatedMinutes ?? 25,
        });
      }

      // 6. Guided practice vs Independent practice based on Phase 4.0 proficiency & assistance/scope caps
      if (
        practiceSignals.consecutiveFailures >= 2 ||
        getProficiencyRank(node.proficiency) <
          getProficiencyRank('demonstrated_with_guidance')
      ) {
        const shouldPreferGuided =
          practiceSignals.consecutiveFailures >= 2 ||
          node.proficiency === 'attempted' ||
          node.proficiency === 'introduced' ||
          (node.proficiency === 'practising' && !node.hasVerifiedRichUnaidedPass);

        if (
          shouldPreferGuided &&
          (loc?.nextUncompletedLessonId === undefined ||
            node.proficiency === 'attempted' ||
            practiceSignals.consecutiveFailures >= 2)
        ) {
          const isStepBack = practiceSignals.consecutiveFailures >= 2;
          candidates.push({
            id: `rec-guided-practice-${comp.id}`,
            actionType: 'guided_practice',
            priorityTier: isStepBack ? 'high' : 'normal',
            priorityScore: isStepBack ? 750 : 690,
            ruleId: isStepBack ? 'ORCH-STEP-BACK-GUIDED' : 'ORCH-GUIDED-PRACTICE',
            title: isStepBack
              ? `Scaffolded Guided Practice: ${comp.code}`
              : `Guided Practice: ${comp.title}`,
            summary: isStepBack
              ? `Step back to scaffolded exercises for ${comp.title} after recent failed attempts.`
              : `Build structured fluency in ${comp.title} with step-by-step hints available.`,
            rationale: isStepBack
              ? `${practiceSignals.consecutiveFailures} consecutive practice failures detected; scaffolded guidance prevents reinforcing errors.`
              : `Proficiency is "${node.proficiency}"; guided practical application strengthens execution before unaided verification.`,
            explanationFactors: [
              `Proficiency: ${node.proficiency} (${node.confidenceScore}% confidence)`,
              ...(isStepBack
                ? [`Recent consecutive failures: ${practiceSignals.consecutiveFailures}`]
                : []),
              ...(openGaps[0] ? [`Open gap: ${openGaps[0].topic}`] : []),
            ],
            learningPathId: path.id,
            learningPathTitle: path.title,
            subject: path.subject,
            milestoneId: mod?.milestoneId,
            moduleId: mod?.id,
            moduleTitle: mod?.title,
            lessonId: loc?.primaryLessonId,
            lessonTitle: loc?.primaryLessonTitle,
            competencyId: comp.id,
            competencyCode: comp.code,
            competencyTitle: comp.title,
            actionTarget: {
              learningPathId: path.id,
              moduleId: mod?.id,
              lessonId: loc?.primaryLessonId,
              competencyId: comp.id,
              practiceMode: 'guided',
            },
            evidenceIntegrityNote: makeEvidenceIntegrityNote(node),
            estimatedMinutes: 12,
          });
        }
      }

      // If learner has assisted/guided/objective-only evidence or open gap -> require unaided rich independent practice
      if (
        (node.proficiency === 'demonstrated_with_guidance' ||
          node.proficiency === 'demonstrated_with_assistance' ||
          (node.proficiency === 'practising' &&
            (node.appliedConfidenceCap < 100 || !node.hasVerifiedRichUnaidedPass))) &&
        practiceSignals.consecutiveFailures < 2
      ) {
        candidates.push({
          id: `rec-indep-practice-${comp.id}`,
          actionType: 'independent_practice',
          priorityTier: 'normal',
          priorityScore: 710,
          ruleId: 'ORCH-INDEPENDENT-PRACTICE',
          title: `Independent Practice: ${comp.code} (${comp.title})`,
          summary: `Demonstrate ${comp.title} without hints or worked solutions to lift your evidence cap.`,
          rationale:
            node.appliedConfidenceCap < 100
              ? `Prior passing evidence is assisted or objective-only (confidence capped at ${node.appliedConfidenceCap}%); an unaided rich demonstration is needed.`
              : `Proficiency (${node.proficiency}) relies on guided support; complete an unaided exercise next.`,
          explanationFactors: [
            `Proficiency: ${node.proficiency} (${node.confidenceScore}% confidence)`,
            ...(node.appliedConfidenceCap < 100
              ? [`Active confidence cap: ${node.appliedConfidenceCap}%`]
              : []),
            ...(openGaps[0] ? [`Addresses gap: ${openGaps[0].topic}`] : []),
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: mod?.id,
          moduleTitle: mod?.title,
          lessonId: loc?.primaryLessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod?.id,
            lessonId: loc?.primaryLessonId,
            competencyId: comp.id,
            practiceMode: 'application',
          },
          evidenceIntegrityNote: makeEvidenceIntegrityNote(node),
          estimatedMinutes: 15,
        });
      }

      // 7. Transfer assessment for independently demonstrated competencies lacking established transfer
      if (
        meetsProficiencyThreshold(node.proficiency, 'demonstrated_independently') &&
        node.transferStatus !== 'transfer_established' &&
        activeMisconceptions.length === 0 &&
        node.freshnessStatus !== 'needs_reassessment'
      ) {
        candidates.push({
          id: `rec-transfer-${comp.id}`,
          actionType: 'transfer_assessment',
          priorityTier: 'normal',
          priorityScore: node.transferStatus === 'transfer_failing' ? 685 : 665,
          ruleId: 'ORCH-TRANSFER-ASSESS',
          title: `Transfer Challenge: ${comp.code} (${comp.title})`,
          summary: `Apply ${comp.title} to an unfamiliar scenario without cues to establish transfer mastery.`,
          rationale:
            node.transferStatus === 'transfer_failing'
              ? `Previous transfer attempt did not pass; verify flexible application in an unfamiliar context.`
              : `Independent demonstration is recorded, but transfer status is "${node.transferStatus.replace(/_/g, ' ')}".`,
          explanationFactors: [
            `Proficiency: ${node.proficiency} (${node.confidenceScore}% confidence)`,
            `Transfer status: ${node.transferStatus}`,
            `Evidence maturity: ${node.evidenceMaturity}`,
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: mod?.id,
          moduleTitle: mod?.title,
          lessonId: loc?.primaryLessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod?.id,
            competencyId: comp.id,
            assessmentType: 'transfer',
          },
          estimatedMinutes: 15,
        });
      } else if (
        meetsProficiencyThreshold(node.proficiency, 'demonstrated_independently') &&
        node.evidenceMaturity === 'single_demonstration' &&
        node.transferStatus === 'transfer_established' &&
        activeMisconceptions.length === 0
      ) {
        candidates.push({
          id: `rec-spaced-formal-${comp.id}`,
          actionType: 'formal_assessment',
          priorityTier: 'normal',
          priorityScore: 650,
          ruleId: 'ORCH-SPACED-FORMAL-VERIFY',
          title: `Spaced Verification Check: ${comp.code}`,
          summary: `Complete a second unaided check (>= 18h apart) to confirm repeated mastery of ${comp.title}.`,
          rationale:
            'Only a single rich unaided demonstration is on record; Phase 4.0 anti-cramming rules require spaced verification across distinct sessions.',
          explanationFactors: [
            `Evidence maturity: ${node.evidenceMaturity}`,
            `Transfer status: ${node.transferStatus}`,
            `Confidence: ${node.confidenceScore}%`,
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod?.milestoneId,
          moduleId: mod?.id,
          moduleTitle: mod?.title,
          lessonId: loc?.primaryLessonId,
          lessonTitle: loc?.primaryLessonTitle,
          competencyId: comp.id,
          competencyCode: comp.code,
          competencyTitle: comp.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod?.id,
            competencyId: comp.id,
            assessmentType: 'competency',
          },
          evidenceIntegrityNote:
            'Demonstrations must occur in distinct sessions >= 18 hours apart to count toward repeated mastery.',
          estimatedMinutes: 15,
        });
      }
    }

    // Module-level formal assessment & objective progression checks
    for (let mIdx = 0; mIdx < pathModules.length; mIdx += 1) {
      const mod = pathModules[mIdx];
      const modStatus = moduleStatusById.get(mod.id);
      if (!modStatus) continue;

      if (blockedModuleIds.has(mod.id) || blockedByReviewModuleIds.has(mod.id)) {
        continue;
      }

      const modNodes = mod.competencyIds
        .map((cid) => liveNodeByCompId.get(cid))
        .filter((n): n is PersistedKnowledgeNode => Boolean(n));

      const modHasActiveHighMisconception = modNodes.some((n) =>
        n.activeMisconceptionIds.some((mid) => {
          const rec = allMisconceptions.find((m) => m.id === mid);
          return rec ? rec.severity === 'high' && isMisconceptionActive(rec) : true;
        })
      );

      const modHasStaleReassessment = mod.competencyIds.some(
        (cid) => retentionItemByCompId.get(cid)?.requiresFormalReassessment
      );

      if (
        modStatus.allLessonsCompleted &&
        !modStatus.formalAssessmentPassed &&
        !modHasActiveHighMisconception &&
        !modHasStaleReassessment &&
        (modStatus.hasFormalAssessment || modNodes.length > 0)
      ) {
        const primaryComp = mod.competencyIds[0]
          ? pathCompMap.get(mod.competencyIds[0])
          : undefined;
        candidates.push({
          id: `rec-module-assess-${mod.id}`,
          actionType: 'formal_assessment',
          priorityTier: 'normal',
          priorityScore: 700,
          ruleId: 'ORCH-MODULE-FORMAL-ASSESS',
          title: `Module Assessment: ${mod.title}`,
          summary: `Verify your independent mastery across "${mod.title}" with a formal module assessment.`,
          rationale: `All ${mod.lessons.length} lesson(s) in "${mod.title}" are completed, prerequisites are healthy, and no passing module assessment is recorded yet.`,
          explanationFactors: [
            `Lessons completed: ${mod.lessons.length}/${mod.lessons.length}`,
            'Prerequisites: all healthy',
            'Formal module assessment: not yet passed',
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod.milestoneId,
          moduleId: mod.id,
          moduleTitle: mod.title,
          competencyId: primaryComp?.id,
          competencyCode: primaryComp?.code,
          competencyTitle: primaryComp?.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod.id,
            competencyId: primaryComp?.id,
            assessmentType: 'module',
          },
          estimatedMinutes: 20,
        });
      }

      // Check readiness to progress to the next unblocked objective
      const modCompetenciesReadyToAdvance =
        modNodes.length > 0 &&
        modNodes.every(
          (n) =>
            meetsProficiencyThreshold(n.proficiency, 'demonstrated_repeatedly') &&
            n.transferStatus === 'transfer_established' &&
            n.activeMisconceptionIds.length === 0 &&
            n.retentionFailureStreak === 0 &&
            n.freshnessStatus !== 'needs_reassessment'
        );

      const modReadyForNextObjective =
        modStatus.allLessonsCompleted &&
        (modStatus.formalAssessmentPassed || modCompetenciesReadyToAdvance) &&
        !modHasActiveHighMisconception &&
        !modHasStaleReassessment;

      if (modReadyForNextObjective) {
        // Find next module with uncompleted lessons or unpassed assessment whose prerequisites are healthy
        const nextModule = pathModules.slice(mIdx + 1).find((candidateMod) => {
          const st = moduleStatusById.get(candidateMod.id);
          if (!st || !st.prerequisiteHealthOk) return false;
          if (blockedByReviewModuleIds.has(candidateMod.id)) return false;
          return !st.allLessonsCompleted || !st.formalAssessmentPassed;
        });

        if (nextModule) {
          const nextStatus = moduleStatusById.get(nextModule.id);
          const nextLesson =
            nextStatus?.firstUncompletedLesson ?? nextModule.lessons[0];
          const nextComp = nextModule.competencyIds[0]
            ? pathCompMap.get(nextModule.competencyIds[0])
            : undefined;

          if (nextLesson) {
            candidates.push({
              id: `rec-progress-next-${mod.id}-to-${nextModule.id}`,
              actionType: 'progress_next_objective',
              priorityTier: 'normal',
              priorityScore: 635,
              ruleId: 'ORCH-PROGRESS-NEXT-MODULE',
              title: `Advance to Next Objective: ${nextLesson.title}`,
              summary: `Module "${mod.title}" is verified; move forward to "${nextModule.title}".`,
              rationale: `All requirements for "${mod.title}" are met with healthy prerequisites and zero unresolved reviews or misconceptions.`,
              explanationFactors: [
                `Completed module: ${mod.title}`,
                `Next objective: ${nextModule.title} — ${nextLesson.title}`,
                'No blocking prerequisites, reviews, or stale knowledge remain',
              ],
              learningPathId: path.id,
              learningPathTitle: path.title,
              subject: path.subject,
              milestoneId: nextModule.milestoneId,
              moduleId: nextModule.id,
              moduleTitle: nextModule.title,
              lessonId: nextLesson.id,
              lessonTitle: nextLesson.title,
              competencyId: nextComp?.id,
              competencyCode: nextComp?.code,
              competencyTitle: nextComp?.title,
              actionTarget: {
                learningPathId: path.id,
                moduleId: nextModule.id,
                lessonId: nextLesson.id,
                competencyId: nextComp?.id,
              },
              estimatedMinutes: nextLesson.estimatedMinutes,
            });
          }
        } else if (mIdx === pathModules.length - 1) {
          // Check capstone / final mastery readiness across the entire path
          const allPathModulesReady = pathModules.every((pm) => {
            const st = moduleStatusById.get(pm.id);
            return (
              st &&
              st.allLessonsCompleted &&
              st.prerequisiteHealthOk &&
              !blockedByReviewModuleIds.has(pm.id) &&
              (st.formalAssessmentPassed ||
                (pm.competencyIds.length > 0 &&
                  pm.competencyIds.every((cid) => {
                    const n = liveNodeByCompId.get(cid);
                    return (
                      n &&
                      meetsProficiencyThreshold(
                        n.proficiency,
                        'demonstrated_repeatedly'
                      ) &&
                      n.transferStatus === 'transfer_established' &&
                      n.activeMisconceptionIds.length === 0
                    );
                  })))
            );
          });

          const allPathCompsClean = Array.from(pathCompMap.keys()).every((cid) => {
            const n = liveNodeByCompId.get(cid);
            if (!n) return false;
            return (
              n.activeMisconceptionIds.length === 0 &&
              n.retentionFailureStreak === 0 &&
              !blockedByReviewCompIds.has(cid) &&
              !retentionItemByCompId.get(cid)?.requiresFormalReassessment
            );
          });

          const finalMasteryPassed = hasPassedFinalMasteryAssessment({
            learningPathId: path.id,
            adaptiveSessions: pathAdaptiveSessions,
          });

          if (allPathModulesReady && allPathCompsClean && !finalMasteryPassed) {
            const openProject = path.projects.find(
              (pr) => pr.status !== 'verified'
            );
            candidates.push({
              id: `rec-progress-final-${path.id}`,
              actionType: 'progress_next_objective',
              priorityTier: 'normal',
              priorityScore: 625,
              ruleId: 'ORCH-PROGRESS-FINAL-MASTERY',
              title: openProject
                ? `Advance to Capstone & Final Mastery: ${openProject.title}`
                : `Advance to Final Mastery Assessment: ${path.title}`,
              summary:
                'Every module is completed and verified cleanly. Complete the final mastery verification to close out this learning path.',
              rationale:
                'All modules, prerequisites, misconceptions, retention checks, and human reviews on this path are clean.',
              explanationFactors: [
                `Modules verified: ${pathModules.length}/${pathModules.length}`,
                ...(openProject ? [`Open capstone: ${openProject.title}`] : []),
                'Zero blocking prerequisites, reviews, or active misconceptions',
              ],
              learningPathId: path.id,
              learningPathTitle: path.title,
              subject: path.subject,
              actionTarget: {
                learningPathId: path.id,
                assessmentType: 'final_mastery',
                projectId: openProject?.id,
              },
              estimatedMinutes: 30,
            });
          }
        }
      }
    }
  }

  // ============================================================================
  // Anti-Contradiction & Deduplication Pass
  // ============================================================================
  const blockedModulesSet = new Set(
    progressionGates
      .filter((g) => g.scopeType === 'module')
      .map((g) => g.scopeId)
  );
  const blockedCompsSet = new Set(
    progressionGates.flatMap((g) => g.blockingCompetencyIds ?? [])
  );

  // Filter out any progression/advance recommendations touching a blocked module or competency,
  // and filter out already-completed lessons or passed module assessments.
  const filteredCandidates = candidates.filter((rec) => {
    if (
      rec.actionType === 'learn_new_concept' &&
      rec.lessonId &&
      completedLessonIds.has(rec.lessonId)
    ) {
      return false;
    }
    if (rec.actionType === 'progress_next_objective') {
      if (rec.lessonId && completedLessonIds.has(rec.lessonId)) {
        return false;
      }
      if (rec.moduleId && blockedModulesSet.has(rec.moduleId)) {
        return false;
      }
      if (rec.competencyId && blockedCompsSet.has(rec.competencyId)) {
        return false;
      }
      // If any progression gate exists on the path for final_mastery, suppress final mastery advance
      if (
        rec.ruleId === 'ORCH-PROGRESS-FINAL-MASTERY' &&
        progressionGates.some(
          (g) =>
            g.blockingType === 'human_review' ||
            g.blockingType === 'prerequisite' ||
            g.blockingType === 'misconception' ||
            g.blockingType === 'retention_overdue'
        )
      ) {
        return false;
      }
    }
    return true;
  });

  // Sort deterministically by priorityScore desc -> priorityTier -> id
  filteredCandidates.sort(isPriorityHigher);

  // Deduplicate: keep at most one primary non-contradictory recommendation per target key,
  // and prevent emitting both a pedagogical repair/prereq AND a conflicting advance on the same competency.
  const deduped: OrchestratorRecommendation[] = [];
  const seenTargetKeys = new Set<string>();
  const primaryActionByCompetency = new Map<string, OrchestratorActionType>();

  for (const rec of filteredCandidates) {
    const dedupKey = `${rec.actionType}:${rec.learningPathId}:${rec.moduleId ?? ''}:${rec.lessonId ?? ''}:${rec.competencyId ?? ''}`;
    if (seenTargetKeys.has(dedupKey)) continue;

    if (rec.competencyId) {
      const existingAction = primaryActionByCompetency.get(rec.competencyId);
      if (existingAction) {
        // Avoid contradictory/duplicate guidance for the exact same competency in the main queue
        continue;
      }
      primaryActionByCompetency.set(rec.competencyId, rec.actionType);
    }

    seenTargetKeys.add(dedupKey);
    deduped.push(rec);
  }

  // Deduplicate progression gates cleanly
  const uniqueGates: ProgressionGate[] = [];
  const seenGateKeys = new Set<string>();
  for (const gate of progressionGates) {
    const key = `${gate.scopeType}:${gate.scopeId}:${gate.blockingType}:${gate.blockedAction}`;
    if (seenGateKeys.has(key)) continue;
    seenGateKeys.add(key);
    uniqueGates.push(gate);
  }

  // Optional Lesson-Scoped Guidance for ClassroomView
  let lessonGuidance: OrchestratorLessonContextGuidance | undefined;
  if (options?.learningPathId && options?.moduleId && options?.lessonId) {
    lessonGuidance = buildLessonContextGuidance({
      snapshot,
      learningPathId: options.learningPathId,
      moduleId: options.moduleId,
      lessonId: options.lessonId,
      competencyId: options.competencyId,
      recommendations: deduped,
      allCandidates: filteredCandidates,
      progressionGates: uniqueGates,
      completedLessonIds,
      liveNodeByCompId,
    });
  }

  const activeMisconceptionsCount = allMisconceptions.filter(isMisconceptionActive).length;
  const dueRetentionCount = retentionPlan.items.filter(
    (item) => item.dueStatus === 'overdue' || item.dueStatus === 'due'
  ).length;
  const readyToAdvanceCount = deduped.filter(
    (r) => r.actionType === 'progress_next_objective'
  ).length;

  return {
    generatedAt: nowIso,
    learningPathId: options?.learningPathId,
    primaryRecommendation: deduped[0] ?? null,
    recommendations: deduped,
    progressionGates: uniqueGates,
    ...(lessonGuidance ? { lessonGuidance } : {}),
    summary: {
      totalActivePaths: activePathsAll.length,
      blockedScopesCount: uniqueGates.length,
      dueRetentionCount,
      pendingReviewsCount,
      readyToAdvanceCount,
      activeMisconceptionsCount,
    },
  };
}

function buildLessonContextGuidance(params: {
  snapshot: WorkspaceSnapshot;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  recommendations: readonly OrchestratorRecommendation[];
  allCandidates: readonly OrchestratorRecommendation[];
  progressionGates: readonly ProgressionGate[];
  completedLessonIds: ReadonlySet<string>;
  liveNodeByCompId: ReadonlyMap<string, PersistedKnowledgeNode>;
}): OrchestratorLessonContextGuidance | undefined {
  const path = params.snapshot.learningPaths.find(
    (p) => p.id === params.learningPathId
  );
  const mod = path?.milestones
    .flatMap((m) => m.modules)
    .find((m) => m.id === params.moduleId);
  const lesson = mod?.lessons.find((l) => l.id === params.lessonId);
  if (!path || !mod || !lesson) return undefined;

  const targetCompId = params.competencyId ?? mod.competencyIds[0];
  const targetComp = targetCompId
    ? params.snapshot.competencies.find((c) => c.id === targetCompId)
    : undefined;
  const activeGate =
    params.progressionGates.find(
      (g) => g.scopeType === 'module' && g.scopeId === mod.id
    ) ??
    (targetCompId
      ? params.progressionGates.find(
          (g) => g.scopeType === 'competency' && g.scopeId === targetCompId
        )
      : undefined);

  // Find candidates specifically relevant to this lesson/module/competency (or blocking prereq)
  const relevant = params.allCandidates.filter((rec) => {
    if (rec.lessonId === lesson.id) return true;
    if (targetCompId && rec.competencyId === targetCompId) return true;
    if (rec.moduleId === mod.id) return true;
    if (rec.blockedBy?.includes(mod.id)) return true;
    return false;
  });

  relevant.sort(isPriorityHigher);

  let primary = relevant[0];

  // If this lesson is NOT completed and prerequisites are NOT blocking this module,
  // prioritize learning or reinforcing this lesson unless a critical/high intervention exists.
  const isLessonDone = params.completedLessonIds.has(lesson.id);
  const moduleIsPrereqBlocked = params.progressionGates.some(
    (g) =>
      g.scopeType === 'module' &&
      g.scopeId === mod.id &&
      g.blockingType === 'prerequisite'
  );

  if (!primary) {
    const node = targetCompId ? params.liveNodeByCompId.get(targetCompId) : undefined;
    if (!isLessonDone && !moduleIsPrereqBlocked) {
      primary = {
        id: `rec-lesson-ctx-learn-${lesson.id}`,
        actionType: 'learn_new_concept',
        priorityTier: 'normal',
        priorityScore: 700,
        ruleId: 'ORCH-LESSON-LEARN',
        title: `Study Lesson: ${lesson.title}`,
        summary: `Work through the concept explanation and worked examples for "${lesson.title}", then test your understanding with adaptive practice.`,
        rationale:
          'This lesson has not been marked completed yet and has no prerequisite blockers.',
        explanationFactors: [
          `Lesson status: not yet completed`,
          ...(targetComp && node
            ? [`Competency ${targetComp.code}: ${node.proficiency} (${node.confidenceScore}%)`]
            : []),
        ],
        learningPathId: path.id,
        learningPathTitle: path.title,
        subject: path.subject,
        milestoneId: mod.milestoneId,
        moduleId: mod.id,
        moduleTitle: mod.title,
        lessonId: lesson.id,
        lessonTitle: lesson.title,
        competencyId: targetComp?.id,
        competencyCode: targetComp?.code,
        competencyTitle: targetComp?.title,
        actionTarget: {
          learningPathId: path.id,
          moduleId: mod.id,
          lessonId: lesson.id,
          competencyId: targetComp?.id,
        },
        estimatedMinutes: lesson.estimatedMinutes,
      };
    } else {
      // Completed lesson with mastered or healthy node and no remaining tasks -> pick path-level next recommendation or practice
      const pathNext = params.recommendations.find(
        (r) => r.learningPathId === path.id && r.lessonId !== lesson.id
      );
      primary =
        pathNext ?? {
          id: `rec-lesson-ctx-practice-${lesson.id}`,
          actionType: 'independent_practice',
          priorityTier: 'normal',
          priorityScore: 610,
          ruleId: 'ORCH-LESSON-REINFORCE',
          title: `Practice Application: ${targetComp?.title ?? lesson.title}`,
          summary:
            'Strengthen independent recall with an unaided practice challenge on this lesson.',
          rationale:
            'Lesson reading is complete; unaided practice verifies lasting retention.',
          explanationFactors: [
            'Lesson reading completed',
            ...(targetComp && node
              ? [`Competency ${targetComp.code}: ${node.proficiency} (${node.confidenceScore}%)`]
              : []),
          ],
          learningPathId: path.id,
          learningPathTitle: path.title,
          subject: path.subject,
          milestoneId: mod.milestoneId,
          moduleId: mod.id,
          moduleTitle: mod.title,
          lessonId: lesson.id,
          lessonTitle: lesson.title,
          competencyId: targetComp?.id,
          competencyCode: targetComp?.code,
          competencyTitle: targetComp?.title,
          actionTarget: {
            learningPathId: path.id,
            moduleId: mod.id,
            lessonId: lesson.id,
            competencyId: targetComp?.id,
            practiceMode: 'application',
          },
          estimatedMinutes: 10,
        };
    }
  }

  const secondary: OrchestratorRecommendation[] = [];
  for (const cand of [...relevant, ...params.recommendations]) {
    if (cand.id === primary.id) continue;
    if (cand.actionType === primary.actionType && cand.competencyId === primary.competencyId) {
      continue;
    }
    if (
      activeGate &&
      cand.actionType === 'progress_next_objective' &&
      (cand.moduleId === mod.id || cand.competencyId === targetCompId)
    ) {
      continue;
    }
    if (!secondary.some((s) => s.id === cand.id)) {
      secondary.push(cand);
    }
    if (secondary.length >= 2) break;
  }

  return {
    learningPathId: path.id,
    moduleId: mod.id,
    lessonId: lesson.id,
    competencyId: targetCompId,
    primaryRecommendation: primary,
    secondaryRecommendations: secondary,
    ...(activeGate ? { activeGate } : {}),
  };
}
