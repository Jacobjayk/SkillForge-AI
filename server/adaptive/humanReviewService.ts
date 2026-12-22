import type {
  AdaptiveAssessmentSession,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  CompetencyEvidence,
  HumanReviewActor,
  HumanReviewAssessmentDetail,
  HumanReviewAuditEvent,
  HumanReviewAuditEventType,
  HumanReviewCompetencySummary,
  HumanReviewDecision,
  HumanReviewFlaggedItem,
  HumanReviewItemAdjustment,
  HumanReviewLearnerStatusSummary,
  HumanReviewOriginalSnapshot,
  HumanReviewRecord,
  HumanReviewStatus,
  HumanReviewTransitionAction,
  PracticeExerciseFormat,
} from '../../shared/types';
import { hasNonEmptySubmission } from './assessmentLifecycle';
import {
  mapAssessmentCompetencyToEvidenceSpec,
  type AssessmentEvidenceSpec,
} from './assessmentEvaluator';

export const MAX_HUMAN_REVIEW_REQUEST_IDS = 50;
export const MAX_HUMAN_REVIEW_RATIONALE_CHARS = 2000;

const OBJECTIVE_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'multiple_choice',
  'multiple_select',
  'fill_in_blank',
  'concept_check',
  'numerical',
  'sequence',
  'terminal_command',
]);

export class HumanReviewError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    statusCode = 400,
    code = 'HUMAN_REVIEW_ERROR'
  ) {
    super(message);
    this.name = 'HumanReviewError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

const ALLOWED_REVIEW_STATUS_TRANSITIONS: Record<
  HumanReviewStatus,
  readonly HumanReviewStatus[]
> = {
  pending: ['claimed', 'cancelled'],
  claimed: ['in_review', 'resolved', 'dismissed', 'cancelled'],
  in_review: ['claimed', 'in_review', 'resolved', 'dismissed', 'cancelled'],
  resolved: [],
  dismissed: [],
  cancelled: [],
};

export function isHumanReviewTerminalStatus(status: HumanReviewStatus): boolean {
  return (
    status === 'resolved' || status === 'dismissed' || status === 'cancelled'
  );
}

export function isValidHumanReviewTransition(
  from: HumanReviewStatus,
  to: HumanReviewStatus,
  options?: { escalatedUnassigned?: boolean; isEscalateAction?: boolean }
): boolean {
  if (!ALLOWED_REVIEW_STATUS_TRANSITIONS[from].includes(to)) {
    return false;
  }
  if (from === 'in_review' && to === 'claimed') {
    return options?.escalatedUnassigned === true;
  }
  if (from === 'in_review' && to === 'in_review') {
    return options?.isEscalateAction === true;
  }
  return true;
}

export function assertValidHumanReviewTransition(
  from: HumanReviewStatus,
  to: HumanReviewStatus,
  options?: { escalatedUnassigned?: boolean; isEscalateAction?: boolean }
): void {
  if (!isValidHumanReviewTransition(from, to, options)) {
    throw new HumanReviewError(
      `Invalid human review transition from "${from}" to "${to}".`,
      409,
      'INVALID_REVIEW_TRANSITION'
    );
  }
}

export function appendHumanReviewRequestId(
  existingIds: readonly string[] | undefined,
  requestId?: string
): string[] {
  const cleaned = (existingIds ?? [])
    .map((s) => String(s).trim().slice(0, 128))
    .filter(Boolean);
  if (requestId && requestId.trim()) {
    const trimmed = requestId.trim().slice(0, 128);
    if (!cleaned.includes(trimmed)) {
      cleaned.push(trimmed);
    }
  }
  return cleaned.slice(-MAX_HUMAN_REVIEW_REQUEST_IDS);
}

export function normalizeHumanReviewRecord(
  review: HumanReviewRecord
): HumanReviewRecord {
  const uniqueReqIds = Array.from(
    new Set(
      (review.processedRequestIds ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-MAX_HUMAN_REVIEW_REQUEST_IDS);

  const uniqueEvidenceIds = Array.from(
    new Set(
      (review.evidenceIdsApplied ?? [])
        .map((id) => String(id).trim().slice(0, 128))
        .filter(Boolean)
    )
  ).slice(-40);

  return {
    ...review,
    reviewReason: String(review.reviewReason ?? '').trim().slice(0, 1000),
    rationale:
      review.rationale !== null && review.rationale !== undefined
        ? String(review.rationale).trim().slice(0, MAX_HUMAN_REVIEW_RATIONALE_CHARS)
        : null,
    evidenceIdsApplied: uniqueEvidenceIds,
    processedRequestIds: uniqueReqIds,
    version:
      typeof review.version === 'number' &&
      Number.isFinite(review.version) &&
      review.version >= 1
        ? Math.floor(review.version)
        : 1,
  };
}

export function buildAssessmentReviewReason(
  report: AssessmentEvaluationReport | undefined
): string {
  if (!report || !Array.isArray(report.itemsRequiringReview)) {
    return 'Assessment flagged for human review due to uncertain evaluation confidence.';
  }
  if (report.itemsRequiringReview.length === 0) {
    return 'Assessment flagged for human verification.';
  }
  const first = report.itemsRequiringReview[0];
  if (report.itemsRequiringReview.length === 1) {
    return `Item ${first.index + 1} (${first.competencyCode}): ${first.reason}`.slice(
      0,
      500
    );
  }
  return `${report.itemsRequiringReview.length} items require human verification (starting with Item ${first.index + 1} ${first.competencyCode}: ${first.reason})`.slice(
    0,
    500
  );
}

export function buildHumanReviewFromAssessmentSession(params: {
  session: AdaptiveAssessmentSession;
  learnerEmail?: string;
  learnerDisplayName?: string;
  reviewReason?: string;
  nowIso?: string;
}): {
  review: HumanReviewRecord;
  createdEvent: HumanReviewAuditEvent;
} {
  const { session } = params;
  if (session.status !== 'awaiting_review') {
    throw new HumanReviewError(
      `Cannot create human review for session "${session.id}" in status "${session.status}". Session must be "awaiting_review".`,
      409,
      'SESSION_NOT_AWAITING_REVIEW'
    );
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  const reviewId = `hrev-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 7)}`;

  const originalItemEvaluations = structuredClone(
    session.itemEvaluations ?? []
  );
  const originalReport = session.report ? structuredClone(session.report) : null;
  const originalResponses = structuredClone(session.responses ?? {});

  const competencies: HumanReviewCompetencySummary[] = (
    originalReport?.competencyResults ?? []
  ).map((cr) => ({
    competencyId: cr.competencyId,
    competencyCode: cr.competencyCode,
    competencyTitle: cr.competencyTitle,
    scorePercent: cr.scorePercent,
    itemsRequiringReview: cr.itemsRequiringReview,
    objectiveOnly: cr.objectiveOnly,
    assisted: cr.assisted,
  }));

  if (competencies.length === 0) {
    for (const bpComp of session.blueprint.competencies) {
      competencies.push({
        competencyId: bpComp.competencyId,
        competencyCode: bpComp.code,
        competencyTitle: bpComp.title,
        scorePercent: originalReport?.overallScorePercent ?? 0,
        itemsRequiringReview: originalItemEvaluations.filter(
          (ev) => ev.competencyId === bpComp.competencyId && ev.requiresReview
        ).length,
        objectiveOnly: session.items
          .filter((it) => it.competencyId === bpComp.competencyId)
          .every((it) => OBJECTIVE_ONLY_FORMATS.has(it.format)),
        assisted: Boolean(session.selfReportedAssisted),
      });
    }
  }

  const itemsRequiringReview: HumanReviewFlaggedItem[] = originalItemEvaluations
    .filter((ev) => ev.requiresReview)
    .map((ev) => ({
      itemId: ev.itemId,
      index: ev.index,
      title:
        session.items.find((it) => it.id === ev.itemId)?.title ??
        `Item ${ev.index + 1}`,
      competencyId: ev.competencyId,
      competencyCode: ev.competencyCode,
      reason: ev.reviewReason ?? 'Low evaluation confidence; requires review.',
    }));

  const reason =
    params.reviewReason?.trim() ||
    buildAssessmentReviewReason(originalReport ?? undefined);

  const review = normalizeHumanReviewRecord({
    id: reviewId,
    assessmentSessionId: session.id,
    blueprintId: session.blueprintId,
    learningPathId: session.learningPathId,
    learnerUserId: session.userId,
    ...(params.learnerEmail ? { learnerEmail: params.learnerEmail } : {}),
    ...(params.learnerDisplayName
      ? { learnerDisplayName: params.learnerDisplayName }
      : {}),
    subject: session.subject,
    assessmentType: session.assessmentType,
    assessmentTitle: session.title,
    competencies,
    reviewReason: reason,
    itemsRequiringReview,
    status: 'pending',
    assignedReviewerId: null,
    assignedReviewerEmail: null,
    assignedReviewerDisplayName: null,
    decision: null,
    rationale: null,
    itemAdjustments: null,
    escalated: false,
    escalatedByReviewerId: null,
    escalationReason: null,
    resubmissionInstructions: null,
    evidenceIdsApplied: [],
    originalItemEvaluations,
    originalReport,
    version: 1,
    processedRequestIds: [],
    createdAt: nowIso,
    claimedAt: null,
    reviewStartedAt: null,
    escalatedAt: null,
    resolvedAt: null,
    dismissedAt: null,
    cancelledAt: null,
    updatedAt: nowIso,
  });

  const snapshot: HumanReviewOriginalSnapshot = {
    overallScorePercent: originalReport?.overallScorePercent ?? 0,
    passingCriteriaMet: originalReport?.passingCriteriaMet ?? false,
    itemEvaluations: structuredClone(originalItemEvaluations),
    ...(originalReport ? { report: structuredClone(originalReport) } : {}),
    responses: originalResponses,
    capturedAt: nowIso,
  };

  const createdEvent: HumanReviewAuditEvent = {
    id: `hrev-evt-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 7)}`,
    reviewId: review.id,
    assessmentSessionId: session.id,
    learnerUserId: session.userId,
    actorUserId: 'system',
    actorRole: 'system',
    eventType: 'created',
    fromStatus: null,
    toStatus: 'pending',
    decision: null,
    rationale: reason,
    originalEvaluationsSnapshot: snapshot,
    adjustmentDetails: null,
    evidenceImpactSummary:
      'Assessment entered awaiting_review; original responses and evaluations preserved pending human review.',
    evidenceIdsApplied: [],
    createdAt: nowIso,
  };

  return { review, createdEvent };
}

export function sanitizeHumanReviewForLearner(
  review: HumanReviewRecord
): HumanReviewLearnerStatusSummary {
  return {
    id: review.id,
    assessmentSessionId: review.assessmentSessionId,
    status: review.status,
    reviewReason: review.reviewReason,
    decision: review.decision,
    rationale: review.rationale,
    ...(review.resubmissionInstructions
      ? { resubmissionInstructions: review.resubmissionInstructions }
      : {}),
    escalated: review.escalated,
    evidenceIdsApplied: [...review.evidenceIdsApplied],
    createdAt: review.createdAt,
    ...(review.claimedAt ? { claimedAt: review.claimedAt } : {}),
    ...(review.reviewStartedAt ? { reviewStartedAt: review.reviewStartedAt } : {}),
    ...(review.resolvedAt ? { resolvedAt: review.resolvedAt } : {}),
    ...(review.dismissedAt ? { dismissedAt: review.dismissedAt } : {}),
    ...(review.cancelledAt ? { cancelledAt: review.cancelledAt } : {}),
    updatedAt: review.updatedAt,
  };
}

export function buildHumanReviewAssessmentDetail(
  session: AdaptiveAssessmentSession | null | undefined
): HumanReviewAssessmentDetail | null {
  if (!session) return null;
  return {
    id: session.id,
    userId: session.userId,
    learningPathId: session.learningPathId,
    subject: session.subject,
    assessmentType: session.assessmentType,
    title: session.title,
    status: session.status,
    items: structuredClone(session.items),
    responses: structuredClone(session.responses),
    itemEvaluations: structuredClone(session.itemEvaluations ?? []),
    ...(session.report ? { report: structuredClone(session.report) } : {}),
    hintsUsedByItem: { ...(session.hintsUsedByItem ?? {}) },
    selfReportedAssisted: session.selfReportedAssisted,
    ...(session.submittedAt ? { submittedAt: session.submittedAt } : {}),
    ...(session.completedAt ? { completedAt: session.completedAt } : {}),
  };
}

export interface PrepareHumanReviewTransitionInput {
  review: HumanReviewRecord;
  session: AdaptiveAssessmentSession;
  existingEvidenceForSession?: readonly CompetencyEvidence[];
  actor: HumanReviewActor;
  action: HumanReviewTransitionAction;
  decision?: HumanReviewDecision;
  rationale?: string;
  itemAdjustments?: HumanReviewItemAdjustment[];
  resubmissionInstructions?: string;
  expectedVersion?: number;
  clientRequestId?: string;
  nowIso?: string;
}

export interface PreparedHumanReviewTransition {
  idempotentReplay: boolean;
  nextReview: HumanReviewRecord;
  auditEvent?: HumanReviewAuditEvent;
  nextSession: AdaptiveAssessmentSession;
  evidenceSpecsToRecord: AssessmentEvidenceSpec[];
  teachingInteractionSummary?: string;
}

function buildEffectiveItemEvaluations(params: {
  session: AdaptiveAssessmentSession;
  decision: 'accept_evaluation' | 'adjust_evaluation';
  itemAdjustments: readonly HumanReviewItemAdjustment[];
  nowIso: string;
}): AssessmentItemEvaluation[] {
  const { session, decision, itemAdjustments, nowIso } = params;
  const passThreshold = session.blueprint.scoringRules.passThresholdPercent;
  const baseEvals = structuredClone(session.itemEvaluations ?? []);
  const adjustmentByItem = new Map(itemAdjustments.map((a) => [a.itemId, a]));

  // Validate all itemAdjustments before computing effective evaluations
  if (decision === 'adjust_evaluation') {
    if (itemAdjustments.length === 0) {
      throw new HumanReviewError(
        'adjust_evaluation requires at least one item adjustment in itemAdjustments.',
        400,
        'MISSING_ITEM_ADJUSTMENTS'
      );
    }
    const seen = new Set<string>();
    for (const adj of itemAdjustments) {
      if (seen.has(adj.itemId)) {
        throw new HumanReviewError(
          `Duplicate adjustment for item "${adj.itemId}".`,
          400,
          'DUPLICATE_ITEM_ADJUSTMENT'
        );
      }
      seen.add(adj.itemId);

      const item = session.items.find((it) => it.id === adj.itemId);
      if (!item) {
        throw new HumanReviewError(
          `Adjusted item "${adj.itemId}" does not exist in assessment session "${session.id}".`,
          400,
          'UNKNOWN_ADJUSTMENT_ITEM'
        );
      }

      if (
        typeof adj.adjustedScorePercent !== 'number' ||
        !Number.isFinite(adj.adjustedScorePercent) ||
        adj.adjustedScorePercent < 0 ||
        adj.adjustedScorePercent > 100
      ) {
        throw new HumanReviewError(
          `adjustedScorePercent for item "${adj.itemId}" must be a number between 0 and 100.`,
          400,
          'INVALID_ADJUSTED_SCORE'
        );
      }

      const origEval = baseEvals.find((e) => e.itemId === adj.itemId);
      const response = session.responses[adj.itemId];
      const actuallyAnswered =
        Boolean(origEval?.answered) &&
        hasNonEmptySubmission(item.format, response?.submission);

      if (!actuallyAnswered && adj.adjustedScorePercent > 0) {
        throw new HumanReviewError(
          `Cannot award credit for unanswered item "${adj.itemId}".`,
          400,
          'CANNOT_ADJUST_UNANSWERED_ITEM'
        );
      }
      if (!actuallyAnswered && adj.adjustedPassed === true) {
        throw new HumanReviewError(
          `Cannot mark unanswered item "${adj.itemId}" as passed.`,
          400,
          'CANNOT_ADJUST_UNANSWERED_ITEM'
        );
      }

      const isSecurityBlocked =
        origEval?.verificationMethod === 'sandbox_execution' &&
        (origEval.sandboxSummary?.status === 'security_blocked' ||
          origEval.sandboxSummary?.executed === false);
      if (isSecurityBlocked && (adj.adjustedScorePercent > 0 || adj.adjustedPassed === true)) {
        throw new HumanReviewError(
          `Cannot award passing credit for security-blocked coding item "${adj.itemId}".`,
          400,
          'CANNOT_BYPASS_SECURITY_BLOCKED_ITEM'
        );
      }
    }
  }

  return baseEvals.map((ev) => {
    const item = session.items.find((it) => it.id === ev.itemId);
    const isSecurityBlocked =
      ev.verificationMethod === 'sandbox_execution' &&
      (ev.sandboxSummary?.status === 'security_blocked' ||
        ev.sandboxSummary?.executed === false);
    const adj = adjustmentByItem.get(ev.itemId);

    if (!ev.answered || isSecurityBlocked) {
      return {
        ...ev,
        requiresReview: false,
      };
    }

    const nextScore = adj
      ? Math.round(adj.adjustedScorePercent)
      : ev.scorePercent;
    const nextWeightedScore = Number(
      ((nextScore / 100) * ev.maxWeight).toFixed(2)
    );
    const resolvedMethod =
      ev.verificationMethod === 'needs_review'
        ? item && OBJECTIVE_ONLY_FORMATS.has(item.format)
          ? 'deterministic'
          : 'ai_rubric'
        : ev.verificationMethod;

    const nextPassed = adj
      ? typeof adj.adjustedPassed === 'boolean'
        ? adj.adjustedPassed && nextScore >= 60
        : nextScore >= passThreshold
      : ev.requiresReview
        ? nextScore >= passThreshold
        : ev.passed;

    return {
      ...ev,
      scorePercent: nextScore,
      weightedScore: nextWeightedScore,
      passed: nextPassed,
      requiresReview: false,
      verificationMethod: resolvedMethod,
      evaluatedAt: ev.evaluatedAt || nowIso,
    };
  });
}

function computeEvidenceSpecsForReviewedSession(params: {
  session: AdaptiveAssessmentSession;
  effectiveItemEvaluations: AssessmentItemEvaluation[];
  existingEvidenceForSession: readonly CompetencyEvidence[];
}): AssessmentEvidenceSpec[] {
  const { session, effectiveItemEvaluations, existingEvidenceForSession } = params;
  const recordedCompetenciesForSession = new Set(
    existingEvidenceForSession
      .filter((ev) => ev.sourceId === session.id || ev.sessionId === session.id)
      .map((ev) => ev.competencyId)
  );

  const evalsByComp = new Map<string, AssessmentItemEvaluation[]>();
  for (const ev of effectiveItemEvaluations) {
    const list = evalsByComp.get(ev.competencyId) ?? [];
    list.push(ev);
    evalsByComp.set(ev.competencyId, list);
  }

  const specs: AssessmentEvidenceSpec[] = [];
  for (const target of session.blueprint.competencies) {
    if (recordedCompetenciesForSession.has(target.competencyId)) {
      continue;
    }
    const compEvals = evalsByComp.get(target.competencyId) ?? [];
    if (compEvals.length === 0) continue;

    const mapped = mapAssessmentCompetencyToEvidenceSpec({
      session,
      competencyId: target.competencyId,
      competencyCode: target.code,
      competencyTitle: target.title,
      itemEvals: compEvals,
      responses: session.responses,
      passThresholdPercent: session.blueprint.scoringRules.passThresholdPercent,
    });
    if (mapped.evidenceSpec.shouldRecord) {
      specs.push(mapped.evidenceSpec);
    }
  }

  return specs;
}

/**
 * Pure deterministic human-review transition validator and Phase 4.0 evidence-spec
 * calculator shared across File JSON, PostgreSQL, and Firestore repositories.
 */
export function prepareHumanReviewTransition(
  input: PrepareHumanReviewTransitionInput
): PreparedHumanReviewTransition {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const { review, session, actor, action } = input;

  // 1. Idempotency check BEFORE version check / state mutation
  if (
    input.clientRequestId &&
    review.processedRequestIds.includes(input.clientRequestId.trim())
  ) {
    return {
      idempotentReplay: true,
      nextReview: review,
      nextSession: session,
      evidenceSpecsToRecord: [],
    };
  }

  // 2. Server-side authorization checks
  if (actor.role !== 'system') {
    if (actor.role !== 'reviewer' && actor.role !== 'admin') {
      throw new HumanReviewError(
        'Reviewer authorization required.',
        403,
        'REVIEWER_REQUIRED'
      );
    }
    if (actor.uid === review.learnerUserId) {
      throw new HumanReviewError(
        'Learners cannot review, claim, or decide their own assessments.',
        403,
        'SELF_REVIEW_FORBIDDEN'
      );
    }
  }

  // 3. Optimistic concurrency check
  if (
    typeof input.expectedVersion === 'number' &&
    input.expectedVersion !== review.version
  ) {
    throw new HumanReviewError(
      `Human review ${review.id} version mismatch: expected ${input.expectedVersion}, found ${review.version}.`,
      409,
      'CONCURRENT_SESSION_UPDATE'
    );
  }

  if (isHumanReviewTerminalStatus(review.status)) {
    throw new HumanReviewError(
      `Human review ${review.id} is already in terminal status "${review.status}".`,
      409,
      'INVALID_REVIEW_TRANSITION'
    );
  }

  const trimmedRationale = (input.rationale ?? '').trim().slice(0, MAX_HUMAN_REVIEW_RATIONALE_CHARS);
  const trimmedResubmission = (input.resubmissionInstructions ?? '')
    .trim()
    .slice(0, MAX_HUMAN_REVIEW_RATIONALE_CHARS);

  // Normalize effective action & decision
  let effectiveDecision: HumanReviewDecision | null = input.decision ?? null;
  if (action === 'request_resubmission') {
    if (effectiveDecision && effectiveDecision !== 'request_resubmission') {
      throw new HumanReviewError(
        'request_resubmission endpoint cannot be called with a different decision.',
        400,
        'INVALID_REVIEW_DECISION'
      );
    }
    effectiveDecision = 'request_resubmission';
  } else if (action === 'escalate') {
    if (effectiveDecision && effectiveDecision !== 'escalate') {
      throw new HumanReviewError(
        'escalate action requires decision "escalate".',
        400,
        'INVALID_REVIEW_DECISION'
      );
    }
    effectiveDecision = 'escalate';
  } else if (action === 'resolve') {
    if (!effectiveDecision) {
      throw new HumanReviewError(
        'A valid decision is required when resolving a review.',
        400,
        'MISSING_REVIEW_DECISION'
      );
    }
  }

  let toStatus: HumanReviewStatus;
  let eventType: HumanReviewAuditEventType;
  let nextAssignedReviewerId = review.assignedReviewerId;
  let nextAssignedReviewerEmail = review.assignedReviewerEmail ?? null;
  let nextAssignedReviewerDisplayName = review.assignedReviewerDisplayName ?? null;
  let nextEscalated = review.escalated;
  let nextEscalatedByReviewerId = review.escalatedByReviewerId ?? null;
  let nextEscalationReason = review.escalationReason ?? null;
  let nextItemAdjustments = review.itemAdjustments ?? null;
  let nextResubmissionInstructions = review.resubmissionInstructions ?? null;
  let evidenceSpecsToRecord: AssessmentEvidenceSpec[] = [];
  let evidenceImpactSummary = 'No competency evidence recorded.';
  let nextSessionStatus = session.status;
  let nextResubmissionRequested = session.resubmissionRequested;

  if (action === 'claim') {
    if (
      review.status === 'claimed' ||
      (review.status === 'in_review' && (!review.escalated || review.assignedReviewerId !== null))
    ) {
      throw new HumanReviewError(
        `Human review ${review.id} is already claimed by "${review.assignedReviewerId}".`,
        409,
        'REVIEW_ALREADY_CLAIMED'
      );
    }
    toStatus = 'claimed';
    assertValidHumanReviewTransition(review.status, toStatus, {
      escalatedUnassigned: review.escalated && review.assignedReviewerId === null,
    });
    eventType = 'claimed';
    nextAssignedReviewerId = actor.uid;
    nextAssignedReviewerEmail = actor.email;
    nextAssignedReviewerDisplayName = actor.displayName;
    evidenceImpactSummary = `Review claimed by reviewer ${actor.uid}; assessment remains awaiting_review.`;
  } else if (action === 'start_review') {
    if (!review.assignedReviewerId) {
      throw new HumanReviewError(
        'Review must be claimed before starting review.',
        409,
        'REVIEW_CLAIM_REQUIRED'
      );
    }
    if (review.assignedReviewerId !== actor.uid) {
      throw new HumanReviewError(
        'Only the assigned reviewer can start this review.',
        403,
        'REVIEW_ASSIGNED_TO_OTHER_REVIEWER'
      );
    }
    toStatus = 'in_review';
    assertValidHumanReviewTransition(review.status, toStatus);
    eventType = 'review_started';
    evidenceImpactSummary = `Reviewer ${actor.uid} moved review to in_review.`;
  } else if (action === 'cancel') {
    if (
      review.assignedReviewerId &&
      review.assignedReviewerId !== actor.uid &&
      actor.role !== 'admin' &&
      actor.role !== 'system'
    ) {
      throw new HumanReviewError(
        'Only the assigned reviewer or an admin can cancel a claimed review.',
        403,
        'REVIEW_ASSIGNED_TO_OTHER_REVIEWER'
      );
    }
    if (trimmedRationale.length < 3) {
      throw new HumanReviewError(
        'A rationale (at least 3 characters) is required when cancelling a review.',
        400,
        'MISSING_REVIEW_RATIONALE'
      );
    }
    toStatus = 'cancelled';
    assertValidHumanReviewTransition(review.status, toStatus);
    eventType = 'cancelled';
    evidenceImpactSummary = 'Review cancelled without modifying or promoting competency evidence.';
  } else if (action === 'dismiss') {
    if (!review.assignedReviewerId) {
      throw new HumanReviewError(
        'Review must be claimed before it can be dismissed.',
        409,
        'REVIEW_CLAIM_REQUIRED'
      );
    }
    if (review.assignedReviewerId !== actor.uid && actor.role !== 'admin') {
      throw new HumanReviewError(
        'Only the assigned reviewer or an admin can dismiss this review.',
        403,
        'REVIEW_ASSIGNED_TO_OTHER_REVIEWER'
      );
    }
    if (trimmedRationale.length < 3) {
      throw new HumanReviewError(
        'A rationale (at least 3 characters) is required when dismissing a review.',
        400,
        'MISSING_REVIEW_RATIONALE'
      );
    }
    toStatus = 'dismissed';
    assertValidHumanReviewTransition(review.status, toStatus);
    eventType = 'dismissed';
    if (session.status === 'awaiting_review') {
      nextSessionStatus = 'completed';
    }
    evidenceImpactSummary =
      'Review dismissed without granting competency mastery credit; original responses and evaluations preserved.';
  } else {
    // resolve / request_resubmission / escalate
    if (!review.assignedReviewerId) {
      throw new HumanReviewError(
        'Review must be claimed by an authorized reviewer before recording a decision.',
        409,
        'REVIEW_CLAIM_REQUIRED'
      );
    }
    if (review.assignedReviewerId !== actor.uid) {
      throw new HumanReviewError(
        'Only the assigned reviewer can submit a decision for this review.',
        403,
        'REVIEW_ASSIGNED_TO_OTHER_REVIEWER'
      );
    }
    if (trimmedRationale.length < 3) {
      throw new HumanReviewError(
        'A rationale (at least 3 characters) is required for every review decision.',
        400,
        'MISSING_REVIEW_RATIONALE'
      );
    }
    if (!effectiveDecision) {
      throw new HumanReviewError(
        'A valid decision is required.',
        400,
        'MISSING_REVIEW_DECISION'
      );
    }

    if (effectiveDecision === 'escalate') {
      toStatus = 'in_review';
      assertValidHumanReviewTransition(review.status, toStatus, {
        isEscalateAction: true,
      });
      eventType = 'escalated';
      nextEscalated = true;
      nextEscalatedByReviewerId = actor.uid;
      nextEscalationReason = trimmedRationale;
      // Release current lock so a second/senior reviewer can claim and resolve
      nextAssignedReviewerId = null;
      nextAssignedReviewerEmail = null;
      nextAssignedReviewerDisplayName = null;
      evidenceImpactSummary =
        'Review escalated to senior review queue (in_review); assessment remains awaiting_review with no evidence promoted.';
    } else if (effectiveDecision === 'request_resubmission') {
      toStatus = 'resolved';
      assertValidHumanReviewTransition(review.status, toStatus);
      eventType = 'resubmission_requested';
      nextResubmissionInstructions = trimmedResubmission || trimmedRationale;
      if (session.status === 'awaiting_review') {
        nextSessionStatus = 'completed';
      }
      nextResubmissionRequested = true;
      evidenceImpactSummary =
        'Resubmission requested; original responses and evaluations preserved without promoting competency evidence.';
    } else if (effectiveDecision === 'reject_evidence') {
      toStatus = 'resolved';
      assertValidHumanReviewTransition(review.status, toStatus);
      eventType = 'decision_recorded';
      if (session.status === 'awaiting_review') {
        nextSessionStatus = 'completed';
      }
      evidenceImpactSummary =
        'Evidence rejected by human reviewer; zero mastery or confidence credit applied.';
    } else if (
      effectiveDecision === 'accept_evaluation' ||
      effectiveDecision === 'adjust_evaluation'
    ) {
      toStatus = 'resolved';
      assertValidHumanReviewTransition(review.status, toStatus);
      eventType = 'decision_recorded';

      const adjustments =
        effectiveDecision === 'adjust_evaluation'
          ? input.itemAdjustments ?? []
          : [];
      const effectiveItemEvaluations = buildEffectiveItemEvaluations({
        session,
        decision: effectiveDecision,
        itemAdjustments: adjustments,
        nowIso,
      });

      if (effectiveDecision === 'adjust_evaluation') {
        nextItemAdjustments = adjustments.map((a) => ({
          itemId: a.itemId,
          adjustedScorePercent: Math.round(a.adjustedScorePercent),
          ...(typeof a.adjustedPassed === 'boolean'
            ? { adjustedPassed: a.adjustedPassed }
            : {}),
          ...(a.adjustmentNote?.trim()
            ? { adjustmentNote: a.adjustmentNote.trim().slice(0, 500) }
            : {}),
        }));
      }

      evidenceSpecsToRecord = computeEvidenceSpecsForReviewedSession({
        session,
        effectiveItemEvaluations,
        existingEvidenceForSession: input.existingEvidenceForSession ?? [],
      });

      if (session.status === 'awaiting_review') {
        nextSessionStatus = 'completed';
      }

      evidenceImpactSummary =
        evidenceSpecsToRecord.length > 0
          ? `${effectiveDecision}: queued ${evidenceSpecsToRecord.length} Phase 4.0 competency evidence projection(s) while preserving original item evaluations.`
          : `${effectiveDecision}: completed review with no new Phase 4.0 evidence eligible (unanswered, blocked, or already recorded).`;
    } else {
      throw new HumanReviewError(
        `Unsupported review decision "${String(effectiveDecision)}".`,
        400,
        'INVALID_REVIEW_DECISION'
      );
    }
  }

  const nextReview = normalizeHumanReviewRecord({
    ...review,
    status: toStatus,
    assignedReviewerId: nextAssignedReviewerId,
    assignedReviewerEmail: nextAssignedReviewerEmail,
    assignedReviewerDisplayName: nextAssignedReviewerDisplayName,
    decision:
      action === 'claim' || action === 'start_review'
        ? review.decision
        : effectiveDecision ?? review.decision,
    rationale:
      action === 'claim' || action === 'start_review'
        ? review.rationale
        : trimmedRationale || review.rationale,
    itemAdjustments: nextItemAdjustments,
    escalated: nextEscalated,
    escalatedByReviewerId: nextEscalatedByReviewerId,
    escalationReason: nextEscalationReason,
    resubmissionInstructions: nextResubmissionInstructions,
    claimedAt:
      action === 'claim'
        ? review.claimedAt ?? nowIso
        : review.claimedAt ?? null,
    reviewStartedAt:
      action === 'start_review' || toStatus === 'in_review'
        ? review.reviewStartedAt ?? nowIso
        : review.reviewStartedAt ?? null,
    escalatedAt:
      effectiveDecision === 'escalate' ? nowIso : review.escalatedAt ?? null,
    resolvedAt: toStatus === 'resolved' ? nowIso : review.resolvedAt ?? null,
    dismissedAt: toStatus === 'dismissed' ? nowIso : review.dismissedAt ?? null,
    cancelledAt: toStatus === 'cancelled' ? nowIso : review.cancelledAt ?? null,
    version: review.version + 1,
    processedRequestIds: appendHumanReviewRequestId(
      review.processedRequestIds,
      input.clientRequestId
    ),
    updatedAt: nowIso,
  });

  // Preserve original responses, itemEvaluations, and report untouched on nextSession
  const nextSession: AdaptiveAssessmentSession = {
    ...session,
    status: nextSessionStatus,
    humanReviewId: nextReview.id,
    humanReviewStatus: nextReview.status,
    ...(nextReview.decision ? { humanReviewDecision: nextReview.decision } : {}),
    ...(isHumanReviewTerminalStatus(nextReview.status)
      ? {
          humanReviewedAt: nowIso,
          humanReviewedBy: actor.uid,
        }
      : {}),
    ...(nextResubmissionRequested !== undefined
      ? { resubmissionRequested: nextResubmissionRequested }
      : {}),
    ...(nextSessionStatus === 'completed' && !session.completedAt
      ? { completedAt: nowIso }
      : {}),
    updatedAt: nowIso,
  };

  const auditEvent: HumanReviewAuditEvent = {
    id: `hrev-evt-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 7)}`,
    reviewId: nextReview.id,
    assessmentSessionId: session.id,
    learnerUserId: review.learnerUserId,
    actorUserId: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    eventType,
    fromStatus: review.status,
    toStatus,
    decision:
      action === 'claim' || action === 'start_review'
        ? null
        : effectiveDecision ?? null,
    rationale: trimmedRationale || null,
    originalEvaluationsSnapshot: null,
    adjustmentDetails:
      effectiveDecision === 'adjust_evaluation' ? nextItemAdjustments : null,
    evidenceImpactSummary,
    evidenceIdsApplied: [],
    createdAt: nowIso,
  };

  const teachingInteractionSummary =
    action === 'claim' || action === 'start_review'
      ? undefined
      : `Human review ${nextReview.status}${effectiveDecision ? ` (${effectiveDecision})` : ''}: ${evidenceImpactSummary}`;

  return {
    idempotentReplay: false,
    nextReview,
    auditEvent,
    nextSession,
    evidenceSpecsToRecord,
    teachingInteractionSummary,
  };
}
