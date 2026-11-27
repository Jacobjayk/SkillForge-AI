import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AssessmentItemEvaluation,
  HumanReviewLearnerStatusSummary,
  HumanReviewRecord,
} from '../../shared/types';
import {
  computeReviewQueueMetrics,
  describeLearnerReviewSummary,
  filterHumanReviewsForQueue,
  formatAuditEventLabel,
  formatReviewDecisionLabel,
  formatReviewStatusLabel,
  getItemAdjustmentEligibility,
  getReviewerActionCapabilities,
  projectAdjustedAssessmentScores,
  validateReviewSubmission,
} from './humanReviewUi';

function makeReview(overrides: Partial<HumanReviewRecord> = {}): HumanReviewRecord {
  return {
    id: 'rev-1',
    assessmentSessionId: 'sess-1',
    blueprintId: 'bp-1',
    learningPathId: 'path-1',
    learnerUserId: 'learner-alice',
    learnerEmail: 'alice@example.com',
    learnerDisplayName: 'Alice Learner',
    subject: 'Distributed Systems',
    assessmentType: 'module',
    assessmentTitle: 'Module 1 Consensus Check',
    competencies: [
      {
        competencyId: 'comp-1',
        competencyCode: 'DS-01',
        competencyTitle: 'Raft Consensus',
        scorePercent: 72,
        itemsRequiringReview: 1,
        objectiveOnly: false,
        assisted: false,
      },
    ],
    reviewReason: 'Ambiguous short-answer reasoning on leader election.',
    itemsRequiringReview: [
      {
        itemId: 'item-2',
        index: 1,
        title: 'Leader Election Safety',
        competencyId: 'comp-1',
        competencyCode: 'DS-01',
        reason: 'Low AI rubric confidence (0.48)',
      },
    ],
    status: 'pending',
    assignedReviewerId: null,
    decision: null,
    rationale: null,
    escalated: false,
    evidenceIdsApplied: [],
    originalItemEvaluations: [],
    version: 1,
    processedRequestIds: [],
    createdAt: '2026-11-25T05:00:00.000Z',
    updatedAt: '2026-11-25T05:00:00.000Z',
    ...overrides,
  };
}

function makeItemEval(
  overrides: Partial<AssessmentItemEvaluation> = {}
): AssessmentItemEvaluation {
  return {
    itemId: 'item-1',
    index: 0,
    sectionId: 'sec-1',
    competencyId: 'comp-1',
    competencyCode: 'DS-01',
    competencyTitle: 'Raft Consensus',
    objectiveId: 'obj-1',
    objectiveText: 'Explain leader election',
    format: 'short_written',
    difficulty: 'Intermediate',
    weight: 1,
    answered: true,
    outcome: 'ambiguous',
    passed: false,
    scorePercent: 55,
    maxWeight: 1,
    weightedScore: 0.55,
    verificationMethod: 'needs_review',
    evaluationConfidence: 'low',
    requiresReview: true,
    reviewReason: 'Low confidence',
    criterionResults: [],
    reasoningGaps: [],
    detectedMisconceptions: [],
    feedbackSummary: 'Partially captures term increment',
    explanation: 'Leader must verify log completeness',
    referenceSolution: 'Up-to-date log check + majority vote',
    evaluatedAt: '2026-11-25T05:00:00.000Z',
    ...overrides,
  };
}

test('queue metrics & filtering accurately group active, escalated, assignedToMe, and search', () => {
  const reviews: HumanReviewRecord[] = [
    makeReview({ id: 'r1', status: 'pending', updatedAt: '2026-11-25T01:00:00.000Z' }),
    makeReview({
      id: 'r2',
      status: 'claimed',
      assignedReviewerId: 'rev-user-1',
      learningPathId: 'path-2',
      assessmentTitle: 'TypeScript Generics Mastery',
      subject: 'TypeScript',
      updatedAt: '2026-11-25T02:00:00.000Z',
    }),
    makeReview({
      id: 'r3',
      status: 'in_review',
      escalated: true,
      assignedReviewerId: null,
      updatedAt: '2026-11-25T03:00:00.000Z',
    }),
    makeReview({
      id: 'r4',
      status: 'resolved',
      decision: 'accept_evaluation',
      assignedReviewerId: 'rev-user-1',
      updatedAt: '2026-11-25T04:00:00.000Z',
    }),
  ];

  const metrics = computeReviewQueueMetrics(reviews);
  assert.equal(metrics.total, 4);
  assert.equal(metrics.active, 3);
  assert.equal(metrics.pending, 1);
  assert.equal(metrics.claimed, 1);
  assert.equal(metrics.inReview, 1);
  assert.equal(metrics.escalatedActive, 1);
  assert.equal(metrics.resolved, 1);

  const active = filterHumanReviewsForQueue(reviews, {
    tab: 'active',
    assignedToMe: false,
    currentReviewerUid: 'rev-user-1',
    learningPathId: '',
    searchQuery: '',
  });
  assert.deepEqual(
    active.map((r) => r.id),
    ['r3', 'r1', 'r2']
  );

  const mine = filterHumanReviewsForQueue(reviews, {
    tab: 'all',
    assignedToMe: true,
    currentReviewerUid: 'rev-user-1',
    learningPathId: '',
    searchQuery: 'generics',
  });
  assert.deepEqual(
    mine.map((r) => r.id),
    ['r2']
  );
});

test('reviewer action capabilities block self-review, lock claimed reviews, and handle unassigned escalations', () => {
  const selfReview = getReviewerActionCapabilities(
    makeReview({ learnerUserId: 'rev-1', status: 'pending' }),
    'rev-1',
    true
  );
  assert.equal(selfReview.isSelfReview, true);
  assert.equal(selfReview.canClaim, false);
  assert.equal(selfReview.canDecide, false);
  assert.equal(selfReview.canCancel, false);

  const pendingCaps = getReviewerActionCapabilities(
    makeReview({ status: 'pending' }),
    'rev-1',
    false
  );
  assert.equal(pendingCaps.canClaim, true);
  assert.equal(pendingCaps.canStartReview, false);
  assert.equal(pendingCaps.canDecide, false);
  assert.equal(pendingCaps.canCancel, true);

  const claimedByOther = getReviewerActionCapabilities(
    makeReview({ status: 'claimed', assignedReviewerId: 'rev-2' }),
    'rev-1',
    false
  );
  assert.equal(claimedByOther.isClaimedByAnotherReviewer, true);
  assert.equal(claimedByOther.canClaim, false);
  assert.equal(claimedByOther.canDecide, false);
  assert.equal(claimedByOther.canDismiss, false);

  const escalatedUnassigned = getReviewerActionCapabilities(
    makeReview({ status: 'in_review', escalated: true, assignedReviewerId: null }),
    'rev-2',
    false
  );
  assert.equal(escalatedUnassigned.canClaim, true);
  assert.equal(escalatedUnassigned.canDecide, false);

  const claimedByMe = getReviewerActionCapabilities(
    makeReview({ status: 'claimed', assignedReviewerId: 'rev-2' }),
    'rev-2',
    false
  );
  assert.equal(claimedByMe.canStartReview, true);
  assert.equal(claimedByMe.canDecide, true);
  assert.equal(claimedByMe.canDismiss, true);
});

test('item adjustment eligibility and submission validation reject unanswered or security-blocked credit', () => {
  const unanswered = makeItemEval({ itemId: 'i1', answered: false, scorePercent: 0 });
  const blocked = makeItemEval({
    itemId: 'i2',
    answered: true,
    scorePercent: 0,
    verificationMethod: 'sandbox_execution',
    sandboxSummary: {
      language: 'javascript',
      executed: false,
      status: 'security_blocked',
      passedTests: 0,
      totalTests: 2,
      stdout: '',
      stderr: 'Security policy blocked execution',
      durationMs: 0,
      note: 'Blocked before execution',
    },
  });
  const eligible = makeItemEval({ itemId: 'i3', answered: true, scorePercent: 60 });

  assert.equal(getItemAdjustmentEligibility(unanswered).adjustable, false);
  assert.equal(getItemAdjustmentEligibility(blocked).adjustable, false);
  assert.equal(getItemAdjustmentEligibility(eligible).adjustable, true);

  const invalidBlocked = validateReviewSubmission({
    decision: 'adjust_evaluation',
    rationale: 'Attempt override',
    itemAdjustments: [{ itemId: 'i2', adjustedScorePercent: 90, adjustedPassed: true }],
    itemEvaluations: [unanswered, blocked, eligible],
  });
  assert.equal(invalidBlocked.valid, false);
  assert.match(invalidBlocked.errors[0], /Security-blocked/i);

  const invalidShortRationale = validateReviewSubmission({
    decision: 'accept_evaluation',
    rationale: 'ok',
  });
  assert.equal(invalidShortRationale.valid, false);

  const validAdjust = validateReviewSubmission({
    decision: 'adjust_evaluation',
    rationale: 'Learner explained majority quorum invariant accurately.',
    itemAdjustments: [{ itemId: 'i3', adjustedScorePercent: 85, adjustedPassed: true }],
    itemEvaluations: [unanswered, blocked, eligible],
  });
  assert.equal(validAdjust.valid, true);

  const projected = projectAdjustedAssessmentScores(
    [unanswered, eligible],
    {
      i1: { itemId: 'i1', adjustedScorePercent: 100 }, // ignored because unanswered
      i3: { itemId: 'i3', adjustedScorePercent: 90, adjustedPassed: true },
    },
    70
  );
  assert.equal(projected.originalScorePercent, 30);
  assert.equal(projected.projectedScorePercent, 45);
  assert.equal(projected.deltaPercent, 15);
  assert.equal(projected.projectedPassed, false);
});

test('learner review status presenter covers pending, resubmission requested, verified, and hides reviewer PII', () => {
  const pendingSummary: HumanReviewLearnerStatusSummary = {
    id: 'rev-1',
    assessmentSessionId: 'sess-1',
    status: 'claimed',
    reviewReason: 'Low confidence reasoning item',
    decision: null,
    rationale: null,
    escalated: false,
    evidenceIdsApplied: [],
    createdAt: '2026-11-25T05:00:00.000Z',
    claimedAt: '2026-11-25T05:05:00.000Z',
    updatedAt: '2026-11-25T05:05:00.000Z',
  };
  const pendingView = describeLearnerReviewSummary(pendingSummary);
  assert.equal(pendingView.isPending, true);
  assert.equal(pendingView.tone, 'amber');
  assert.equal(pendingView.additionalWorkNotice, null);

  const resubView = describeLearnerReviewSummary({
    ...pendingSummary,
    status: 'resolved',
    decision: 'request_resubmission',
    rationale: 'Clarify split-brain prevention steps.',
    resubmissionInstructions: 'Include term numbers and AppendEntries heartbeat example.',
  });
  assert.equal(resubView.isPending, false);
  assert.equal(resubView.isResubmissionRequested, true);
  assert.match(resubView.additionalWorkNotice ?? '', /AppendEntries/);

  const verifiedView = describeLearnerReviewSummary({
    ...pendingSummary,
    status: 'resolved',
    decision: 'accept_evaluation',
    rationale: 'Verified accurate reasoning.',
    evidenceIdsApplied: ['ev-1'],
  });
  assert.equal(verifiedView.tone, 'emerald');
  assert.equal(formatReviewStatusLabel('in_review', true), 'Escalated (In Review)');
  assert.equal(formatReviewDecisionLabel('adjust_evaluation'), 'Scores Adjusted');
  assert.equal(formatAuditEventLabel('decision_recorded'), 'Decision Recorded');
});
