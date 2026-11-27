import type {
  AssessmentItemEvaluation,
  HumanReviewAuditEventType,
  HumanReviewDecision,
  HumanReviewItemAdjustment,
  HumanReviewLearnerStatusSummary,
  HumanReviewRecord,
  HumanReviewStatus,
} from '../../shared/types';

export type HumanReviewQueueTab =
  | 'active'
  | 'all'
  | 'pending'
  | 'claimed'
  | 'in_review'
  | 'escalated'
  | 'resolved'
  | 'dismissed'
  | 'cancelled';

export interface ReviewQueueFilterOptions {
  tab: HumanReviewQueueTab;
  assignedToMe: boolean;
  currentReviewerUid: string | null;
  learningPathId: string;
  searchQuery: string;
}

export interface ReviewQueueMetrics {
  total: number;
  active: number;
  pending: number;
  claimed: number;
  inReview: number;
  escalatedActive: number;
  resolved: number;
}

export interface ReviewerActionCapabilities {
  isSelfReview: boolean;
  isTerminal: boolean;
  isAssignedToCurrentReviewer: boolean;
  isClaimedByAnotherReviewer: boolean;
  canClaim: boolean;
  canStartReview: boolean;
  canDecide: boolean;
  canDismiss: boolean;
  canCancel: boolean;
  blockReason: string | null;
}

export interface ItemAdjustmentEligibility {
  adjustable: boolean;
  reason?: string;
}

export interface ProjectedAssessmentScores {
  originalScorePercent: number;
  projectedScorePercent: number;
  deltaPercent: number;
  projectedPassed: boolean;
  itemsPassedCount: number;
  totalItemsCount: number;
}

export interface LearnerReviewPresentation {
  stageLabel: string;
  headline: string;
  description: string;
  tone: 'amber' | 'emerald' | 'blue' | 'slate';
  isPending: boolean;
  isResubmissionRequested: boolean;
  additionalWorkNotice: string | null;
}

export function isTerminalReviewStatus(status: HumanReviewStatus): boolean {
  return (
    status === 'resolved' || status === 'dismissed' || status === 'cancelled'
  );
}

export function formatReviewStatusLabel(
  status: HumanReviewStatus,
  escalated?: boolean
): string {
  switch (status) {
    case 'pending':
      return 'Pending Review';
    case 'claimed':
      return 'Claimed';
    case 'in_review':
      return escalated ? 'Escalated (In Review)' : 'In Review';
    case 'resolved':
      return 'Resolved';
    case 'dismissed':
      return 'Dismissed';
    case 'cancelled':
      return 'Cancelled';
  }
}

export function formatReviewDecisionLabel(
  decision: HumanReviewDecision | null | undefined
): string {
  if (!decision) return 'Pending Decision';
  switch (decision) {
    case 'accept_evaluation':
      return 'Evaluation Accepted';
    case 'adjust_evaluation':
      return 'Scores Adjusted';
    case 'reject_evidence':
      return 'Evidence Rejected';
    case 'request_resubmission':
      return 'Resubmission Requested';
    case 'escalate':
      return 'Escalated';
  }
}

export function formatAuditEventLabel(
  eventType: HumanReviewAuditEventType
): string {
  switch (eventType) {
    case 'created':
      return 'Review Queued';
    case 'claimed':
      return 'Review Claimed';
    case 'review_started':
      return 'Review Started';
    case 'decision_recorded':
      return 'Decision Recorded';
    case 'resubmission_requested':
      return 'Resubmission Requested';
    case 'escalated':
      return 'Escalated';
    case 'dismissed':
      return 'Review Dismissed';
    case 'cancelled':
      return 'Review Cancelled';
  }
}

export function getReviewStatusToneClass(
  status: HumanReviewStatus,
  escalated?: boolean
): string {
  if (status === 'resolved') return 'text-emerald-300';
  if (status === 'dismissed' || status === 'cancelled') return 'text-slate-400';
  if (escalated) return 'text-rose-300';
  if (status === 'pending') return 'text-amber-300';
  return 'text-blue-300';
}

export function computeReviewQueueMetrics(
  reviews: readonly HumanReviewRecord[]
): ReviewQueueMetrics {
  let active = 0;
  let pending = 0;
  let claimed = 0;
  let inReview = 0;
  let escalatedActive = 0;
  let resolved = 0;

  for (const r of reviews) {
    if (r.status === 'pending') {
      pending += 1;
      active += 1;
    } else if (r.status === 'claimed') {
      claimed += 1;
      active += 1;
    } else if (r.status === 'in_review') {
      inReview += 1;
      active += 1;
    } else if (r.status === 'resolved') {
      resolved += 1;
    }
    if (
      r.escalated &&
      (r.status === 'pending' || r.status === 'claimed' || r.status === 'in_review')
    ) {
      escalatedActive += 1;
    }
  }

  return {
    total: reviews.length,
    active,
    pending,
    claimed,
    inReview,
    escalatedActive,
    resolved,
  };
}

export function filterHumanReviewsForQueue(
  reviews: readonly HumanReviewRecord[],
  options: ReviewQueueFilterOptions
): HumanReviewRecord[] {
  const q = options.searchQuery.trim().toLowerCase();

  const filtered = reviews.filter((r) => {
    if (options.tab === 'active') {
      if (
        r.status !== 'pending' &&
        r.status !== 'claimed' &&
        r.status !== 'in_review'
      ) {
        return false;
      }
    } else if (options.tab === 'escalated') {
      if (!r.escalated) return false;
    } else if (options.tab !== 'all') {
      if (r.status !== options.tab) return false;
    }

    if (options.assignedToMe) {
      if (!options.currentReviewerUid || r.assignedReviewerId !== options.currentReviewerUid) {
        return false;
      }
    }

    if (options.learningPathId && r.learningPathId !== options.learningPathId) {
      return false;
    }

    if (q) {
      const haystack = [
        r.assessmentTitle,
        r.subject,
        r.reviewReason,
        r.learnerDisplayName ?? '',
        r.learnerEmail ?? '',
        r.learnerUserId,
        ...r.competencies.flatMap((c) => [c.competencyCode, c.competencyTitle]),
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  const priorityRank = (r: HumanReviewRecord): number => {
    if (r.escalated && !isTerminalReviewStatus(r.status)) return 0;
    if (r.status === 'pending') return 1;
    if (r.status === 'claimed') return 2;
    if (r.status === 'in_review') return 3;
    return 4;
  };

  return [...filtered].sort((a, b) => {
    const rankDiff = priorityRank(a) - priorityRank(b);
    if (rankDiff !== 0) return rankDiff;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });
}

export function getReviewerActionCapabilities(
  review: HumanReviewRecord,
  currentReviewerUid: string | null,
  isAdmin = false
): ReviewerActionCapabilities {
  const isTerminal = isTerminalReviewStatus(review.status);
  const isSelfReview = Boolean(
    currentReviewerUid && review.learnerUserId === currentReviewerUid
  );
  const isAssignedToCurrentReviewer = Boolean(
    currentReviewerUid && review.assignedReviewerId === currentReviewerUid
  );
  const isClaimedByAnotherReviewer = Boolean(
    review.assignedReviewerId &&
      (!currentReviewerUid || review.assignedReviewerId !== currentReviewerUid)
  );

  if (isSelfReview) {
    return {
      isSelfReview: true,
      isTerminal,
      isAssignedToCurrentReviewer: false,
      isClaimedByAnotherReviewer,
      canClaim: false,
      canStartReview: false,
      canDecide: false,
      canDismiss: false,
      canCancel: false,
      blockReason: 'Learners cannot claim or review their own assessments.',
    };
  }

  if (isTerminal) {
    return {
      isSelfReview: false,
      isTerminal: true,
      isAssignedToCurrentReviewer,
      isClaimedByAnotherReviewer,
      canClaim: false,
      canStartReview: false,
      canDecide: false,
      canDismiss: false,
      canCancel: false,
      blockReason: `This review is ${review.status} and cannot be modified.`,
    };
  }

  const isEscalatedUnassigned =
    review.status === 'in_review' &&
    review.escalated &&
    review.assignedReviewerId === null;

  const canClaim = review.status === 'pending' || isEscalatedUnassigned;
  const canStartReview =
    review.status === 'claimed' && isAssignedToCurrentReviewer;
  const canDecide =
    (review.status === 'claimed' || review.status === 'in_review') &&
    isAssignedToCurrentReviewer;
  const canDismiss =
    (review.status === 'claimed' || review.status === 'in_review') &&
    Boolean(review.assignedReviewerId) &&
    (isAssignedToCurrentReviewer || isAdmin);
  const canCancel =
    !review.assignedReviewerId || isAssignedToCurrentReviewer || isAdmin;

  let blockReason: string | null = null;
  if (isClaimedByAnotherReviewer) {
    blockReason =
      'Claimed by another reviewer. Decisions are locked to the assigned reviewer.';
  } else if (isEscalatedUnassigned) {
    blockReason =
      'Escalated review awaiting claim by a reviewer before recording a final decision.';
  } else if (review.status === 'pending') {
    blockReason = 'Claim this review first to start evaluation or record a decision.';
  }

  return {
    isSelfReview: false,
    isTerminal: false,
    isAssignedToCurrentReviewer,
    isClaimedByAnotherReviewer,
    canClaim,
    canStartReview,
    canDecide,
    canDismiss,
    canCancel,
    blockReason,
  };
}

export function isItemSecurityBlocked(ev: AssessmentItemEvaluation): boolean {
  return (
    ev.verificationMethod === 'sandbox_execution' &&
    (ev.sandboxSummary?.status === 'security_blocked' ||
      ev.sandboxSummary?.executed === false)
  );
}

export function getItemAdjustmentEligibility(
  ev: AssessmentItemEvaluation
): ItemAdjustmentEligibility {
  if (!ev.answered) {
    return {
      adjustable: false,
      reason: 'Unanswered items cannot be awarded credit.',
    };
  }
  if (isItemSecurityBlocked(ev)) {
    return {
      adjustable: false,
      reason: 'Security-blocked code submissions cannot be awarded passing credit.',
    };
  }
  return { adjustable: true };
}

export function projectAdjustedAssessmentScores(
  itemEvaluations: readonly AssessmentItemEvaluation[],
  adjustmentsByItemId: Record<string, HumanReviewItemAdjustment | undefined>,
  passThresholdPercent = 70
): ProjectedAssessmentScores {
  if (itemEvaluations.length === 0) {
    return {
      originalScorePercent: 0,
      projectedScorePercent: 0,
      deltaPercent: 0,
      projectedPassed: false,
      itemsPassedCount: 0,
      totalItemsCount: 0,
    };
  }

  let origWeighted = 0;
  let projWeighted = 0;
  let maxWeight = 0;
  let itemsPassedCount = 0;

  for (const ev of itemEvaluations) {
    const weight = ev.maxWeight > 0 ? ev.maxWeight : 1;
    maxWeight += weight;
    origWeighted += (ev.scorePercent / 100) * weight;

    const eligibility = getItemAdjustmentEligibility(ev);
    const adj = eligibility.adjustable ? adjustmentsByItemId[ev.itemId] : undefined;
    const effectiveScore = adj
      ? Math.max(0, Math.min(100, Math.round(adj.adjustedScorePercent)))
      : ev.scorePercent;

    projWeighted += (effectiveScore / 100) * weight;

    const passed = adj
      ? typeof adj.adjustedPassed === 'boolean'
        ? adj.adjustedPassed && effectiveScore >= 60
        : effectiveScore >= passThresholdPercent
      : ev.passed;

    if (passed) itemsPassedCount += 1;
  }

  const safeDenominator = maxWeight > 0 ? maxWeight : itemEvaluations.length;
  const originalScorePercent = Math.round((origWeighted / safeDenominator) * 100);
  const projectedScorePercent = Math.round((projWeighted / safeDenominator) * 100);

  return {
    originalScorePercent,
    projectedScorePercent,
    deltaPercent: projectedScorePercent - originalScorePercent,
    projectedPassed: projectedScorePercent >= passThresholdPercent,
    itemsPassedCount,
    totalItemsCount: itemEvaluations.length,
  };
}

export function validateReviewSubmission(input: {
  decision: HumanReviewDecision;
  rationale: string;
  resubmissionInstructions?: string;
  itemAdjustments?: readonly HumanReviewItemAdjustment[];
  itemEvaluations?: readonly AssessmentItemEvaluation[];
}): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  const trimmedRationale = input.rationale.trim();
  if (trimmedRationale.length < 3) {
    errors.push('Reviewer rationale must be at least 3 characters.');
  } else if (trimmedRationale.length > 2000) {
    errors.push('Reviewer rationale must not exceed 2000 characters.');
  }

  if (input.decision === 'adjust_evaluation') {
    const adjustments = input.itemAdjustments ?? [];
    if (adjustments.length === 0) {
      errors.push(
        'Adjust evaluation requires at least one modified item score.'
      );
    }

    const seen = new Set<string>();
    const evalMap = new Map(
      (input.itemEvaluations ?? []).map((ev) => [ev.itemId, ev])
    );

    for (const adj of adjustments) {
      if (seen.has(adj.itemId)) {
        errors.push(`Duplicate adjustment specified for item ${adj.itemId}.`);
        continue;
      }
      seen.add(adj.itemId);

      if (
        typeof adj.adjustedScorePercent !== 'number' ||
        !Number.isFinite(adj.adjustedScorePercent) ||
        adj.adjustedScorePercent < 0 ||
        adj.adjustedScorePercent > 100
      ) {
        errors.push(
          `Adjusted score for item ${adj.itemId} must be between 0 and 100.`
        );
      }

      const ev = evalMap.get(adj.itemId);
      if (ev) {
        const elig = getItemAdjustmentEligibility(ev);
        if (
          !elig.adjustable &&
          (adj.adjustedScorePercent > 0 || adj.adjustedPassed === true)
        ) {
          errors.push(elig.reason ?? `Item ${adj.itemId} cannot receive credit.`);
        }
      }
    }
  }

  if (
    input.decision === 'request_resubmission' &&
    input.resubmissionInstructions &&
    input.resubmissionInstructions.trim().length > 2000
  ) {
    errors.push('Resubmission guidance must not exceed 2000 characters.');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

export function describeLearnerReviewSummary(
  summary: HumanReviewLearnerStatusSummary
): LearnerReviewPresentation {
  if (
    summary.status === 'pending' ||
    summary.status === 'claimed' ||
    summary.status === 'in_review'
  ) {
    const stageLabel = summary.escalated
      ? 'Escalated for Secondary Review'
      : summary.status === 'in_review'
        ? 'Under Active Review'
        : summary.status === 'claimed'
          ? 'Assigned for Review'
          : 'Queued for Review';

    return {
      stageLabel,
      headline: summary.escalated
        ? 'Assessment Escalated for Secondary Verification'
        : 'Assessment Awaiting Human Verification',
      description:
        summary.escalated
          ? 'An automated flag prompted a secondary review of ambiguous or low-confidence items. Competency mastery updates remain paused until verification finishes.'
          : 'An evaluator will verify the flagged responses before any competency mastery promotion is finalized.',
      tone: 'amber',
      isPending: true,
      isResubmissionRequested: false,
      additionalWorkNotice: null,
    };
  }

  if (summary.status === 'resolved') {
    if (summary.decision === 'request_resubmission') {
      const guidance =
        summary.resubmissionInstructions?.trim() ||
        summary.rationale?.trim() ||
        'Review the feedback on flagged items and complete a fresh assessment attempt when ready.';
      return {
        stageLabel: 'Additional Work Requested',
        headline: 'Resubmission Requested Before Mastery Credit',
        description:
          summary.rationale?.trim() ||
          'Flagged responses did not provide enough independent evidence for promotion. Complete the requested follow-up work and start a new attempt.',
        tone: 'amber',
        isPending: false,
        isResubmissionRequested: true,
        additionalWorkNotice: guidance,
      };
    }

    if (summary.decision === 'reject_evidence') {
      return {
        stageLabel: 'Evidence Not Credited',
        headline: 'Review Completed — Mastery Credit Not Applied',
        description:
          summary.rationale?.trim() ||
          'Submitted responses were insufficient to grant competency credit. Practice the flagged objectives and retake the assessment.',
        tone: 'slate',
        isPending: false,
        isResubmissionRequested: false,
        additionalWorkNotice: null,
      };
    }

    const acceptedLabel =
      summary.decision === 'adjust_evaluation'
        ? 'Review Completed — Scores Finalized'
        : 'Review Completed — Evaluation Verified';

    return {
      stageLabel:
        summary.decision === 'adjust_evaluation'
          ? 'Verified (Adjusted)'
          : 'Verified',
      headline: acceptedLabel,
      description:
        summary.rationale?.trim() ||
        'Human verification has concluded and eligible evidence has been applied to your Phase 4.0 knowledge profile.',
      tone: 'emerald',
      isPending: false,
      isResubmissionRequested: false,
      additionalWorkNotice: null,
    };
  }

  if (summary.status === 'dismissed') {
    return {
      stageLabel: 'Review Dismissed',
      headline: 'Review Closed Without Competency Promotion',
      description:
        summary.rationale?.trim() ||
        'This review was closed without modifying competency mastery status.',
      tone: 'slate',
      isPending: false,
      isResubmissionRequested: false,
      additionalWorkNotice: null,
    };
  }

  return {
    stageLabel: 'Review Cancelled',
    headline: 'Human Review Cancelled',
    description:
      summary.rationale?.trim() ||
      'This verification request was cancelled without updating competency mastery.',
    tone: 'slate',
    isPending: false,
    isResubmissionRequested: false,
    additionalWorkNotice: null,
  };
}
