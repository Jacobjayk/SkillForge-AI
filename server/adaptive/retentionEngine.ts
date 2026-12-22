import type {
  Competency,
  CompetencyEvidence,
  EvidenceDimension,
  EvidenceScopeHint,
  FreshnessStatus,
  InterleavedRevisionPlan,
  KnowledgeGap,
  LearningPath,
  Module,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeAssistanceLevel,
  PracticeDifficulty,
  PracticeEvaluationResult,
  PracticeExerciseFormat,
  PracticeExerciseFull,
  RetentionCompetencyPlanItem,
  RetentionCompetencyUrgency,
  RetentionPlanResponse,
  RetentionPlanSummary,
  RetentionRetrievalFocus,
  RetentionRevisionSession,
  RetentionRevisionSessionMode,
  RetentionRevisionSessionPublic,
  RetentionRevisionSlot,
  RetentionRevisionSlotPublic,
  RetentionSessionCategory,
  RetentionWorkflowMode,
  ReviewSchedule,
  ReviewScheduleStatus,
  SubjectAdapter,
  WorkspaceSnapshot,
} from '../../shared/types';
import { classifyScheduleStatus } from '../../src/utils/retention';
import { computeConfidenceScore } from './freshness';
import { isMisconceptionActive } from './knowledgeModel';
import { buildPersistedKnowledgeNodeProjection } from './knowledgeProjectionService';
import { sanitizeExerciseForLearner } from './practiceSelector';
import { defaultSubjectAdapterRegistry } from './subjectAdapters';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE =
  'Phase 4.0 rule: A single successful recall updates your schedule and confidence but never grants mastery automatically.';

const PROGRAMMING_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'code_writing',
  'debugging',
]);

const OBJECTIVE_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'multiple_choice',
  'multiple_select',
  'fill_in_blank',
  'concept_check',
  'numerical',
]);

export class RetentionEngineError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    statusCode = 400,
    code = 'INVALID_RETENTION_REQUEST'
  ) {
    super(message);
    this.name = 'RetentionEngineError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function getModulesMap(learningPaths: readonly LearningPath[]): Map<string, Module> {
  const map = new Map<string, Module>();
  for (const path of learningPaths) {
    for (const ms of path.milestones) {
      for (const mod of ms.modules) {
        map.set(mod.id, mod);
      }
    }
  }
  return map;
}

function computeDaysOverdue(nextDueAtIso: string, nowIso: string): number {
  const dueMs = Date.parse(nextDueAtIso);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) return 0;
  if (nowMs <= dueMs) return 0;
  return Number(((nowMs - dueMs) / MS_PER_DAY).toFixed(1));
}

function resolveDifficultyForRetention(
  proficiency: Competency['status'],
  freshnessStatus: FreshnessStatus,
  retentionFailureStreak: number
): PracticeDifficulty {
  if (
    freshnessStatus === 'needs_reassessment' ||
    retentionFailureStreak >= 2 ||
    proficiency === 'not_started' ||
    proficiency === 'attempted' ||
    proficiency === 'introduced'
  ) {
    return 'Developing';
  }
  if (
    proficiency === 'practising' ||
    proficiency === 'demonstrated_with_guidance' ||
    proficiency === 'demonstrated_with_assistance'
  ) {
    return 'Intermediate';
  }
  if (proficiency === 'demonstrated_independently') {
    return freshnessStatus === 'stale' ? 'Intermediate' : 'Advanced';
  }
  return 'Advanced';
}

export function resolveSubjectAdapter(
  subject: string,
  title = ''
): SubjectAdapter {
  const subjectLower = `${subject} ${title}`.toLowerCase();
  const inferredFormat = /(c#|typescript|javascript|python|go\b|golang|java\b|rust|asp\.net|react|node|sql|algorithm|programming|coding|software|api|backend|frontend)/i.test(
    subjectLower
  )
    ? 'coding_and_debugging'
    : /(architect|system design|distributed|microservice)/i.test(subjectLower)
      ? 'architecture_and_design'
      : /(aws|azure|gcp|kubernetes|docker|devops|cloud|linux|networking|sre)/i.test(
            subjectLower
          )
        ? 'cloud_and_operations'
        : /(troubleshoot|diagnostic|cli|bash|shell|incident|observability|telemetry)/i.test(
              subjectLower
            )
          ? 'troubleshooting_and_cli'
          : /(math|calculus|algebra|statistics|probability|physics|chemistry|logic|proof|economics|econometrics|finance)/i.test(
                subjectLower
              )
            ? 'conceptual_and_mathematical'
            : /(writing|communication|design|ux|product|leadership|marketing|storytelling)/i.test(
                  subjectLower
                )
              ? 'creative_and_communication'
              : 'applied_case_and_analysis';
  return defaultSubjectAdapterRegistry.getAdapter(inferredFormat);
}

export function selectRetentionFormatsForSubject(params: {
  adapter: SubjectAdapter;
  preferredFormats?: readonly PracticeExerciseFormat[];
  recentFormats?: readonly PracticeExerciseFormat[];
  count?: number;
}): PracticeExerciseFormat[] {
  const count = Math.max(1, Math.min(6, params.count ?? 3));
  const pool: PracticeExerciseFormat[] = [];

  const pushUnique = (fmt: PracticeExerciseFormat | undefined) => {
    if (!fmt) return;
    if (!params.adapter.isProgrammingDomain && PROGRAMMING_ONLY_FORMATS.has(fmt)) {
      return;
    }
    if (!pool.includes(fmt)) {
      pool.push(fmt);
    }
  };

  for (const fmt of params.preferredFormats ?? []) {
    pushUnique(fmt);
  }

  let domainFormats: PracticeExerciseFormat[];
  if (params.adapter.isProgrammingDomain) {
    domainFormats = [
      'scenario',
      'error_identification',
      'short_written',
      'debugging',
      'architecture_decision',
      'multiple_choice',
      'code_writing',
      'configuration_analysis',
    ];
  } else if (params.adapter.format === 'conceptual_and_mathematical') {
    domainFormats = [
      'short_written',
      'mathematical_derivation',
      'numerical',
      'scenario',
      'error_identification',
      'multiple_choice',
      'multiple_select',
      'extended_written',
    ];
  } else if (
    params.adapter.format === 'architecture_and_design' ||
    params.adapter.format === 'cloud_and_operations' ||
    params.adapter.format === 'troubleshooting_and_cli'
  ) {
    domainFormats = [
      'scenario',
      'architecture_decision',
      'configuration_analysis',
      'error_identification',
      'short_written',
      'multiple_choice',
      'multiple_select',
      'practical_task',
    ];
  } else {
    domainFormats = [
      'short_written',
      'scenario',
      'error_identification',
      'multiple_choice',
      'extended_written',
      'multiple_select',
      'practical_task',
    ];
  }

  for (const fmt of domainFormats) {
    pushUnique(fmt);
  }

  if (pool.length === 0) {
    pool.push('short_written', 'scenario', 'multiple_choice');
  }

  // Rotate away from immediately repeated recent format if alternatives exist
  if (params.recentFormats && params.recentFormats.length > 0 && pool.length > 1) {
    const lastFmt = params.recentFormats[0];
    if (pool[0] === lastFmt) {
      const idx = pool.findIndex((f) => f !== lastFmt);
      if (idx > 0) {
        const [moved] = pool.splice(idx, 1);
        pool.unshift(moved);
      }
    }
  }

  return pool.slice(0, count);
}

function buildItemRecommendationReasons(params: {
  dueStatus: ReviewScheduleStatus;
  daysOverdue: number;
  freshnessStatus: FreshnessStatus;
  freshnessScale: number;
  retentionFailureStreak: number;
  openGapsCount: number;
  activeMisconceptionsCount: number;
  confidenceScore: number;
  appliedConfidenceCap: number;
  lastScore: number | null;
}): string[] {
  const reasons: string[] = [];

  if (params.dueStatus === 'overdue') {
    reasons.push(
      `Overdue by ${Math.max(0.5, params.daysOverdue)} day(s) past scheduled review.`
    );
  } else if (params.dueStatus === 'due') {
    reasons.push('Scheduled spaced-repetition check is due now.');
  }

  if (params.freshnessStatus === 'needs_reassessment') {
    reasons.push(
      `Evidence freshness has decayed critically (scale ${Math.round(params.freshnessScale * 100)}%); formal retention reassessment recommended.`
    );
  } else if (params.freshnessStatus === 'stale') {
    reasons.push(
      `Evidence freshness is aging (scale ${Math.round(params.freshnessScale * 100)}%).`
    );
  }

  if (params.retentionFailureStreak >= 2) {
    reasons.push(
      `Retention failure streak of ${params.retentionFailureStreak} requires formal independent verification.`
    );
  } else if (params.retentionFailureStreak === 1) {
    reasons.push('Previous retention check missed passing threshold.');
  }

  if (params.activeMisconceptionsCount > 0) {
    reasons.push(
      `${params.activeMisconceptionsCount} active misconception(s) remain unverified.`
    );
  }

  if (params.openGapsCount > 0) {
    reasons.push(`${params.openGapsCount} open knowledge gap(s) linked.`);
  }

  if (params.lastScore !== null && params.lastScore < 70) {
    reasons.push(`Prior recall scored ${params.lastScore}%, below 70% retention target.`);
  }

  if (params.appliedConfidenceCap < 100) {
    reasons.push(
      `Confidence currently capped at ${params.appliedConfidenceCap}% pending unaided rich evidence.`
    );
  } else if (params.confidenceScore < 65) {
    reasons.push(`Current confidence is ${params.confidenceScore}%.`);
  }

  if (reasons.length === 0) {
    reasons.push('Scheduled interval is healthy; optional interleaved warm-up available.');
  }

  return reasons;
}

/**
 * Pure deterministic Phase 4.6 Retention Triage & Interleaving Planner.
 * Combines existing SM-2 ReviewSchedules, Phase 4.0 KnowledgeNode freshness/confidence,
 * previous performance, active misconceptions, and unresolved KnowledgeGaps.
 */
export function buildRetentionPlan(
  snapshot: WorkspaceSnapshot,
  options?: {
    nowIso?: string;
    learningPathId?: string;
  }
): RetentionPlanResponse {
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const pathMap = new Map(snapshot.learningPaths.map((p) => [p.id, p]));
  const compMap = new Map(snapshot.competencies.map((c) => [c.id, c]));
  const nodeMap = new Map(
    (snapshot.knowledgeNodes ?? []).map((n) => [n.competencyId, n])
  );
  const modulesMap = getModulesMap(snapshot.learningPaths);

  const schedules = (snapshot.reviewSchedules ?? []).filter((s) =>
    options?.learningPathId ? s.learningPathId === options.learningPathId : true
  );

  const items: RetentionCompetencyPlanItem[] = [];

  for (const schedule of schedules) {
    const competency = compMap.get(schedule.competencyId);
    const path = pathMap.get(schedule.learningPathId);
    if (!competency || !path) continue;

    const subject = path.subject || 'General Study';
    const adapter = resolveSubjectAdapter(subject, path.title);
    const compEvidence = snapshot.competencyEvidence.filter(
      (e) => e.competencyId === competency.id
    );
    const compMisconceptions = (snapshot.misconceptions ?? []).filter(
      (m) => m.competencyId === competency.id
    );
    const activeMisconceptions = compMisconceptions.filter(isMisconceptionActive);
    const openGaps = snapshot.knowledgeGaps.filter(
      (g) => !g.resolved && g.competencyId === competency.id
    );

    const existingNode = nodeMap.get(competency.id);
    const projectedNode: PersistedKnowledgeNode =
      existingNode ??
      buildPersistedKnowledgeNodeProjection({
        userId: snapshot.user.id,
        competency,
        subject,
        evidence: compEvidence,
        misconceptions: compMisconceptions,
        nowIso,
      });

    // Always compute live freshness against `nowIso` using canonical Phase 4.0 formula
    const liveConfidence = computeConfidenceScore(compEvidence, {
      targetCompetencyId: competency.id,
      nowIso,
      initialProficiency: competency.status,
    });

    const freshnessStatus: FreshnessStatus =
      compEvidence.length > 0
        ? liveConfidence.freshnessStatus
        : projectedNode.freshnessStatus;
    const freshnessScale =
      compEvidence.length > 0
        ? Number(liveConfidence.freshnessScale.toFixed(4))
        : projectedNode.freshnessScale;
    const confidenceScore =
      compEvidence.length > 0
        ? Math.min(projectedNode.appliedConfidenceCap, liveConfidence.confidenceScore)
        : projectedNode.confidenceScore;
    const retentionFailureStreak = Math.max(
      competency.retentionFailureStreak ?? 0,
      liveConfidence.retentionFailureStreak
    );

    const dueStatus = classifyScheduleStatus(schedule, nowIso);
    const daysOverdue = computeDaysOverdue(schedule.nextDueAt, nowIso);

    const requiresFormalReassessment =
      freshnessStatus === 'needs_reassessment' ||
      retentionFailureStreak >= 2 ||
      (schedule.retentionFailureCount >= 2 && confidenceScore < 65) ||
      (openGaps.length > 0 && freshnessStatus === 'stale' && confidenceScore < 60);

    let priorityScore = 0;
    if (freshnessStatus === 'needs_reassessment') priorityScore += 40;
    else if (freshnessStatus === 'stale') priorityScore += 22;

    if (dueStatus === 'overdue') {
      priorityScore += Math.min(30, Math.round(12 + daysOverdue * 3));
    } else if (dueStatus === 'due') {
      priorityScore += 16;
    }

    priorityScore += Math.min(25, retentionFailureStreak * 12);
    priorityScore += Math.min(20, activeMisconceptions.length * 10);
    priorityScore += Math.min(15, openGaps.length * 8);
    priorityScore += Math.round((100 - confidenceScore) * 0.2);
    if (schedule.lastScore !== null && schedule.lastScore < 70) {
      priorityScore += 12;
    }

    let urgency: RetentionCompetencyUrgency = 'healthy';
    if (
      requiresFormalReassessment ||
      priorityScore >= 75 ||
      (dueStatus === 'overdue' && daysOverdue >= 7)
    ) {
      urgency = 'critical';
    } else if (
      dueStatus === 'overdue' ||
      freshnessStatus === 'stale' ||
      activeMisconceptions.length > 0 ||
      openGaps.length > 0 ||
      priorityScore >= 45
    ) {
      urgency = 'high';
    } else if (dueStatus === 'due' || priorityScore >= 25) {
      urgency = 'moderate';
    }

    let recommendedWorkflow: RetentionWorkflowMode = 'spaced_practice';
    let recommendedKind: RetentionSessionCategory = 'ordinary_revision_exercise';

    if (requiresFormalReassessment) {
      recommendedWorkflow = 'targeted_reassessment';
      recommendedKind = 'formal_retention_assessment';
    } else if (dueStatus === 'overdue') {
      recommendedWorkflow = 'overdue_review';
      recommendedKind = 'ordinary_revision_exercise';
    } else {
      recommendedWorkflow = 'spaced_practice';
      recommendedKind = 'ordinary_revision_exercise';
    }

    const recommendedFormats = selectRetentionFormatsForSubject({
      adapter,
      preferredFormats:
        schedule.preferredFormat === 'applied_scenario'
          ? ['scenario', 'error_identification', 'short_written']
          : ['short_written', 'multiple_choice', 'scenario'],
      count: 3,
    });

    const mod = schedule.moduleId ? modulesMap.get(schedule.moduleId) : undefined;

    items.push({
      scheduleId: schedule.id,
      competencyId: competency.id,
      competencyCode: competency.code,
      competencyTitle: competency.title,
      learningPathId: path.id,
      learningPathTitle: path.title,
      subject,
      ...(schedule.moduleId ? { moduleId: schedule.moduleId } : {}),
      ...(mod ? { moduleTitle: mod.title } : {}),
      proficiency: projectedNode.proficiency,
      evidenceMaturity: projectedNode.evidenceMaturity,
      transferStatus: projectedNode.transferStatus,
      confidenceScore,
      appliedConfidenceCap: projectedNode.appliedConfidenceCap,
      freshnessScale,
      freshnessStatus,
      retentionFailureStreak,
      dueStatus,
      intervalDays: schedule.intervalDays,
      easeFactor: schedule.easeFactor,
      repetitions: schedule.repetitions,
      lastReviewedAt: schedule.lastReviewedAt,
      nextDueAt: schedule.nextDueAt,
      lastScore: schedule.lastScore,
      daysOverdue,
      openGapsCount: openGaps.length,
      activeMisconceptionsCount: activeMisconceptions.length,
      activeMisconceptionLabels: activeMisconceptions.map((m) => m.label),
      priorityScore,
      urgency,
      recommendedWorkflow,
      recommendedKind,
      recommendedFormats,
      recommendationReasons: buildItemRecommendationReasons({
        dueStatus,
        daysOverdue,
        freshnessStatus,
        freshnessScale,
        retentionFailureStreak,
        openGapsCount: openGaps.length,
        activeMisconceptionsCount: activeMisconceptions.length,
        confidenceScore,
        appliedConfidenceCap: projectedNode.appliedConfidenceCap,
        lastScore: schedule.lastScore,
      }),
      requiresFormalReassessment,
      singleRecallCannotGrantMasteryNote: SINGLE_RECALL_CANNOT_GRANT_MASTERY_NOTE,
    });
  }

  items.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) {
      return b.priorityScore - a.priorityScore;
    }
    if (b.daysOverdue !== a.daysOverdue) {
      return b.daysOverdue - a.daysOverdue;
    }
    return a.nextDueAt.localeCompare(b.nextDueAt);
  });

  const overdueItems = items.filter((item) => item.dueStatus === 'overdue');
  const targetedReassessmentItems = items.filter(
    (item) => item.requiresFormalReassessment
  );
  const spacedPracticeItems = items.filter(
    (item) =>
      item.dueStatus === 'due' ||
      item.freshnessStatus === 'stale' ||
      item.openGapsCount > 0 ||
      item.activeMisconceptionsCount > 0
  );

  // Build Interleaved Revision Plans per Learning Path with >= 2 distinct competencies
  const itemsByPath = new Map<string, RetentionCompetencyPlanItem[]>();
  for (const item of items) {
    const list = itemsByPath.get(item.learningPathId) ?? [];
    list.push(item);
    itemsByPath.set(item.learningPathId, list);
  }

  const interleavedPlans: InterleavedRevisionPlan[] = [];
  for (const [learningPathId, pathItems] of itemsByPath.entries()) {
    // Deduplicate by competencyId while keeping highest priority order
    const distinctByComp: RetentionCompetencyPlanItem[] = [];
    const seenComps = new Set<string>();
    for (const item of pathItems) {
      if (!seenComps.has(item.competencyId)) {
        seenComps.add(item.competencyId);
        distinctByComp.push(item);
      }
    }
    if (distinctByComp.length < 2) continue;

    // Order across different modules where possible so consecutive concepts contrast
    const chosen = interleaveCompetencyOrder(distinctByComp).slice(0, 4);
    const adapter = resolveSubjectAdapter(chosen[0].subject, chosen[0].learningPathTitle);
    const recommendedFormats = selectRetentionFormatsForSubject({
      adapter,
      count: Math.min(4, chosen.length + 1),
    });

    const urgentCount = chosen.filter((c) => c.urgency !== 'healthy').length;
    interleavedPlans.push({
      id: `interleave-${learningPathId}`,
      learningPathId,
      learningPathTitle: chosen[0].learningPathTitle,
      subject: chosen[0].subject,
      title: `Interleaved ${chosen[0].subject} Retrieval Set`,
      rationale:
        urgentCount > 0
          ? `Mixes ${chosen.length} distinct skills (${urgentCount} overdue or aging) and switches formats to build discriminative recall without single-topic priming.`
          : `Mixes ${chosen.length} distinct skills across modules to strengthen long-term discrimination and transfer.`,
      competencyIds: chosen.map((c) => c.competencyId),
      competencyCodes: chosen.map((c) => c.competencyCode),
      scheduleIds: chosen.map((c) => c.scheduleId),
      recommendedFormats,
      estimatedMinutes: chosen.length * 4,
    });
  }

  const openRetentionGapsCount = snapshot.knowledgeGaps.filter(
    (g) =>
      !g.resolved &&
      (!options?.learningPathId || g.learningPathId === options.learningPathId) &&
      (g.topic.toLowerCase().includes('retention') ||
        items.some((item) => item.competencyId === g.competencyId))
  ).length;

  const summary: RetentionPlanSummary = {
    totalScheduled: items.length,
    dueCount: items.filter((i) => i.dueStatus !== 'scheduled').length,
    overdueCount: overdueItems.length,
    staleCount: items.filter((i) => i.freshnessStatus === 'stale').length,
    needsReassessmentCount: items.filter(
      (i) => i.freshnessStatus === 'needs_reassessment'
    ).length,
    openRetentionGapsCount,
    interleavedReadyCount: interleavedPlans.length,
    healthyCount: items.filter((i) => i.urgency === 'healthy').length,
  };

  const revisionSessions = (snapshot.retentionRevisionSessions ?? []).filter((s) =>
    options?.learningPathId ? s.learningPathId === options.learningPathId : true
  );

  return {
    generatedAt: nowIso,
    summary,
    items,
    spacedPracticeItems,
    overdueItems,
    targetedReassessmentItems,
    interleavedPlans,
    revisionSessions,
  };
}

/**
 * Reorders items so adjacent slots differ by moduleId when possible, preventing
 * single-topic priming in interleaved revision sessions.
 */
export function interleaveCompetencyOrder(
  candidates: readonly RetentionCompetencyPlanItem[]
): RetentionCompetencyPlanItem[] {
  if (candidates.length <= 2) return [...candidates];
  const remaining = [...candidates];
  const ordered: RetentionCompetencyPlanItem[] = [remaining.shift()!];

  while (remaining.length > 0) {
    const prev = ordered[ordered.length - 1];
    const diffModIdx = remaining.findIndex(
      (c) =>
        c.competencyId !== prev.competencyId &&
        (prev.moduleId ? c.moduleId !== prev.moduleId : true)
    );
    const pickIdx = diffModIdx >= 0 ? diffModIdx : 0;
    ordered.push(remaining.splice(pickIdx, 1)[0]);
  }
  return ordered;
}

/**
 * Plans concrete multi-slot retrieval slots for an ordinary revision session
 * (spaced_practice, interleaved_revision, or overdue_review).
 */
export function buildRevisionSessionSlots(params: {
  snapshot: WorkspaceSnapshot;
  learningPathId: string;
  workflowMode: RetentionRevisionSessionMode;
  competencyIds?: readonly string[];
  scheduleIds?: readonly string[];
  targetItemCount?: number;
  preferredFormats?: readonly PracticeExerciseFormat[];
  nowIso?: string;
}): {
  learningPath: LearningPath;
  adapter: SubjectAdapter;
  title: string;
  slots: RetentionRevisionSlot[];
} {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const learningPath = params.snapshot.learningPaths.find(
    (p) => p.id === params.learningPathId
  );
  if (!learningPath) {
    throw new RetentionEngineError(
      `Learning path ${params.learningPathId} was not found.`,
      404,
      'LEARNING_PATH_NOT_FOUND'
    );
  }

  const adapter = resolveSubjectAdapter(learningPath.subject, learningPath.title);
  const plan = buildRetentionPlan(params.snapshot, {
    nowIso,
    learningPathId: params.learningPathId,
  });

  const requestedCompSet = new Set(
    (params.competencyIds ?? []).filter((id) => id.trim().length > 0)
  );
  const requestedSchedSet = new Set(
    (params.scheduleIds ?? []).filter((id) => id.trim().length > 0)
  );

  // Verify any explicitly requested competency belongs to this learning path
  const pathCompetencies = params.snapshot.competencies.filter(
    (c) => c.learningPathId === learningPath.id
  );
  const pathCompMap = new Map(pathCompetencies.map((c) => [c.id, c]));
  for (const cid of requestedCompSet) {
    if (!pathCompMap.has(cid)) {
      throw new RetentionEngineError(
        `Competency ${cid} does not belong to learning path ${learningPath.id}.`,
        400,
        'COMPETENCY_OUT_OF_PATH'
      );
    }
  }

  let selectedPlanItems: RetentionCompetencyPlanItem[] = [];
  if (requestedSchedSet.size > 0) {
    selectedPlanItems = plan.items.filter((i) =>
      requestedSchedSet.has(i.scheduleId)
    );
    if (selectedPlanItems.length === 0) {
      throw new RetentionEngineError(
        'None of the requested review schedules belong to this learning path.',
        400,
        'SCHEDULE_OUT_OF_PATH'
      );
    }
  } else if (requestedCompSet.size > 0) {
    selectedPlanItems = plan.items.filter((i) =>
      requestedCompSet.has(i.competencyId)
    );
  } else if (params.workflowMode === 'overdue_review') {
    selectedPlanItems =
      plan.overdueItems.length > 0 ? plan.overdueItems : plan.items;
  } else if (params.workflowMode === 'interleaved_revision') {
    selectedPlanItems = interleaveCompetencyOrder(plan.items);
  } else {
    selectedPlanItems =
      plan.spacedPracticeItems.length > 0 ? plan.spacedPracticeItems : plan.items;
  }

  // Fallback to path competencies if schedules were missing for explicit competencyIds or empty plan
  const fallbackPool: Array<{
    competency: Competency;
    planItem?: RetentionCompetencyPlanItem;
  }> = [];

  if (selectedPlanItems.length > 0) {
    for (const item of selectedPlanItems) {
      const comp = pathCompMap.get(item.competencyId);
      if (comp) {
        fallbackPool.push({ competency: comp, planItem: item });
      }
    }
  } else {
    const candidateComps =
      requestedCompSet.size > 0
        ? pathCompetencies.filter((c) => requestedCompSet.has(c.id))
        : pathCompetencies;
    for (const comp of candidateComps) {
      fallbackPool.push({
        competency: comp,
        planItem: plan.items.find((i) => i.competencyId === comp.id),
      });
    }
  }

  if (fallbackPool.length === 0) {
    throw new RetentionEngineError(
      'No competencies or review schedules are available in this learning path yet.',
      400,
      'NO_RETENTION_TARGETS'
    );
  }

  const desiredCount = Math.max(
    1,
    Math.min(
      6,
      params.targetItemCount ??
        (params.workflowMode === 'interleaved_revision'
          ? Math.min(4, Math.max(2, fallbackPool.length))
          : Math.min(3, fallbackPool.length))
    )
  );

  // Deduplicate by competency first for interleaved coverage, then repeat only if user requested more items than unique competencies
  const distinctTargets: typeof fallbackPool = [];
  const seenCompIds = new Set<string>();
  for (const entry of fallbackPool) {
    if (!seenCompIds.has(entry.competency.id)) {
      seenCompIds.add(entry.competency.id);
      distinctTargets.push(entry);
    }
  }

  const chosenTargets: typeof fallbackPool = [];
  for (let i = 0; i < desiredCount; i += 1) {
    const sourcePool =
      i < distinctTargets.length ? distinctTargets : fallbackPool;
    chosenTargets.push(sourcePool[i % sourcePool.length]);
  }

  const formatPool = selectRetentionFormatsForSubject({
    adapter,
    preferredFormats: params.preferredFormats,
    count: Math.max(3, chosenTargets.length),
  });

  const openGaps = params.snapshot.knowledgeGaps.filter((g) => !g.resolved);
  const activeMisconceptions = (params.snapshot.misconceptions ?? []).filter(
    isMisconceptionActive
  );

  const slots: RetentionRevisionSlot[] = chosenTargets.map((target, idx) => {
    const prevFormat = idx > 0 ? formatPool[(idx - 1) % formatPool.length] : undefined;
    let format = formatPool[idx % formatPool.length];
    if (prevFormat && format === prevFormat && formatPool.length > 1) {
      const alt = formatPool.find((f) => f !== prevFormat);
      if (alt) format = alt;
    }

    const planItem = target.planItem;
    const compMisconception = activeMisconceptions.find(
      (m) => m.competencyId === target.competency.id
    );
    const compGap = openGaps.find((g) => g.competencyId === target.competency.id);

    let retrievalFocus: RetentionRetrievalFocus = 'spaced_recall';
    if (params.workflowMode === 'overdue_review' || planItem?.dueStatus === 'overdue') {
      retrievalFocus = 'overdue_recovery';
    } else if (compMisconception) {
      retrievalFocus = 'misconception_guard';
    } else if (params.workflowMode === 'interleaved_revision') {
      retrievalFocus = 'interleaved_mix';
    }

    const difficulty = resolveDifficultyForRetention(
      planItem?.proficiency ?? target.competency.status,
      planItem?.freshnessStatus ?? 'stale',
      planItem?.retentionFailureStreak ?? target.competency.retentionFailureStreak ?? 0
    );

    return {
      slotIndex: idx,
      competencyId: target.competency.id,
      competencyCode: target.competency.code,
      competencyTitle: target.competency.title,
      ...(planItem?.scheduleId ? { scheduleId: planItem.scheduleId } : {}),
      ...(planItem?.moduleId ? { moduleId: planItem.moduleId } : {}),
      ...(planItem?.moduleTitle ? { moduleTitle: planItem.moduleTitle } : {}),
      format,
      difficulty,
      retrievalFocus,
      ...(compGap ? { targetGapTopic: compGap.topic } : {}),
      ...(compMisconception
        ? { targetMisconceptionLabel: compMisconception.label }
        : {}),
      exercise: null,
      hintsRevealedCount: 0,
      workedSolutionRevealed: false,
      submitted: false,
    };
  });

  const modeLabel =
    params.workflowMode === 'interleaved_revision'
      ? 'Interleaved Revision'
      : params.workflowMode === 'overdue_review'
        ? 'Overdue Review'
        : 'Spaced Practice';

  const title = `${learningPath.subject}: ${modeLabel} (${slots.length} items)`;

  return {
    learningPath,
    adapter,
    title,
    slots,
  };
}

/**
 * Maps an ordinary revision exercise attempt into Phase 4.0 competency evidence.
 *
 * CRITICAL INTEGRITY RULES:
 * - Always records `sourceType: 'exercise'` (formative retrieval practice), NEVER
 *   `'retention_review'`, so a single revision recall cannot reset a multi-failure
 *   retention streak or masquerade as a formal retention assessment.
 * - Preserves objective-only (`deterministic`, `objective_only`, capped at 65) vs
 *   rich open/practical (`ai_rubric`/`sandbox_execution`, `mixed_or_practical`) provenance.
 * - Preserves assisted disclosure whenever hints/solution/assistance was used.
 */
export function mapRevisionAttemptToEvidenceSpec(params: {
  slot: RetentionRevisionSlot;
  exercise: PracticeExerciseFull;
  evaluation: PracticeEvaluationResult;
  assistanceLevel: PracticeAssistanceLevel;
}): {
  shouldRecord: boolean;
  reason: string;
  competencyId: string;
  sourceType: CompetencyEvidence['sourceType'];
  verificationType: CompetencyEvidence['verificationType'];
  assisted: boolean;
  evidenceScope: EvidenceScopeHint;
  dimension: EvidenceDimension;
  score: number;
  passed: boolean;
  summary: string;
} {
  const assisted = params.assistanceLevel !== 'independent';
  const isObjectiveFormat = OBJECTIVE_ONLY_FORMATS.has(params.exercise.format);

  if (
    params.evaluation.verificationMethod === 'sandbox_execution' &&
    (params.evaluation.sandboxSummary?.status === 'security_blocked' ||
      params.evaluation.sandboxSummary?.executed === false)
  ) {
    return {
      shouldRecord: false,
      reason:
        'Sandbox blocked or did not execute the submitted code; no competency evidence was recorded.',
      competencyId: params.slot.competencyId,
      sourceType: 'exercise',
      verificationType: 'sandbox_execution',
      assisted,
      evidenceScope: 'mixed_or_practical',
      dimension: 'knowledge_retention',
      score: params.evaluation.scorePercent,
      passed: false,
      summary: `[${params.slot.competencyCode}] Revision sandbox run did not execute for "${params.exercise.title}".`,
    };
  }

  let verificationType: CompetencyEvidence['verificationType'] = 'ai_rubric';
  let evidenceScope: EvidenceScopeHint = 'mixed_or_practical';

  if (params.evaluation.verificationMethod === 'sandbox_execution') {
    verificationType = 'sandbox_execution';
    evidenceScope = 'mixed_or_practical';
  } else if (isObjectiveFormat) {
    verificationType = 'deterministic';
    evidenceScope = 'objective_only';
  } else {
    verificationType = 'ai_rubric';
    evidenceScope = 'mixed_or_practical';
  }

  const dimension: EvidenceDimension =
    params.slot.retrievalFocus === 'interleaved_mix' && !assisted
      ? 'transfer_unfamiliar'
      : 'knowledge_retention';

  const focusLabel = params.slot.retrievalFocus.replace(/_/g, ' ');
  return {
    shouldRecord: true,
    reason: assisted
      ? `Formative revision evidence recorded (${focusLabel}, assisted); cannot establish mastery or clear formal reassessment.`
      : isObjectiveFormat
        ? `Formative objective-only revision evidence recorded (${focusLabel}, capped at 65 confidence); a single recall never grants mastery.`
        : `Formative retrieval evidence recorded (${focusLabel}, ${verificationType}); a single recall never grants mastery.`,
    competencyId: params.slot.competencyId,
    sourceType: 'exercise',
    verificationType,
    assisted,
    evidenceScope,
    dimension,
    score: params.evaluation.scorePercent,
    passed: params.evaluation.passed,
    summary: `[${params.slot.competencyCode}] Revision exercise "${params.exercise.title}" (${focusLabel}, ${params.exercise.format.replace(/_/g, ' ')})${assisted ? ' (assisted)' : ' (unaided)'}: ${params.evaluation.scorePercent}%.`,
  };
}

/**
 * Strips all server-only answer keys, rubrics, and test harnesses from a
 * RetentionRevisionSlot before sending to the learner browser.
 */
export function sanitizeRetentionSlotForLearner(
  slot: RetentionRevisionSlot
): RetentionRevisionSlotPublic {
  return {
    slotIndex: slot.slotIndex,
    competencyId: slot.competencyId,
    competencyCode: slot.competencyCode,
    competencyTitle: slot.competencyTitle,
    ...(slot.scheduleId ? { scheduleId: slot.scheduleId } : {}),
    ...(slot.moduleId ? { moduleId: slot.moduleId } : {}),
    ...(slot.moduleTitle ? { moduleTitle: slot.moduleTitle } : {}),
    format: slot.format,
    difficulty: slot.difficulty,
    retrievalFocus: slot.retrievalFocus,
    ...(slot.targetGapTopic ? { targetGapTopic: slot.targetGapTopic } : {}),
    ...(slot.targetMisconceptionLabel
      ? { targetMisconceptionLabel: slot.targetMisconceptionLabel }
      : {}),
    exercise: sanitizeExerciseForLearner(slot.exercise, {
      currentHintIndex: slot.hintsRevealedCount,
      workedSolutionRevealed: slot.workedSolutionRevealed,
      submitted: slot.submitted,
    }),
    hintsRevealedCount: slot.hintsRevealedCount,
    workedSolutionRevealed: slot.workedSolutionRevealed,
    submitted: slot.submitted,
  };
}

/**
 * Projects a persisted RetentionRevisionSession into a strictly learner-safe API payload.
 */
export function sanitizeRetentionRevisionSessionForClient(
  session: RetentionRevisionSession
): RetentionRevisionSessionPublic {
  return {
    id: session.id,
    userId: session.userId,
    learningPathId: session.learningPathId,
    learningPathTitle: session.learningPathTitle,
    subject: session.subject,
    instructionalFormat: session.instructionalFormat,
    title: session.title,
    workflowMode: session.workflowMode,
    sessionCategory: session.sessionCategory,
    status: session.status,
    currentSlotIndex: session.currentSlotIndex,
    slots: session.slots.map(sanitizeRetentionSlotForLearner),
    attempts: session.attempts,
    version: session.version,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.completedAt ? { completedAt: session.completedAt } : {}),
  };
}
