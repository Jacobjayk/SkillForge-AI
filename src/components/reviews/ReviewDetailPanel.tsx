import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lock,
  Play,
  RefreshCw,
  ShieldAlert,
  Terminal,
  UserCheck,
  XCircle,
} from 'lucide-react';
import type {
  AssessmentItemEvaluation,
  AssessmentItemFull,
  AssessmentResponseRecord,
  HumanReviewDecision,
  HumanReviewDetailResponse,
  HumanReviewItemAdjustment,
} from '../../../shared/types';
import {
  ADAPTIVE_ASSESSMENT_TYPE_META,
  formatExerciseFormatLabel,
  formatVerificationMethodLabel,
} from '../../utils/adaptiveAssessmentUi';
import {
  formatReviewDecisionLabel,
  formatReviewStatusLabel,
  getItemAdjustmentEligibility,
  getReviewerActionCapabilities,
  getReviewStatusToneClass,
  projectAdjustedAssessmentScores,
  validateReviewSubmission,
} from '../../utils/humanReviewUi';
import { CodeBlock } from '../common/CodeBlock';
import { ReviewAuditTimeline } from './ReviewAuditTimeline';

interface ReviewDetailPanelProps {
  detail: HumanReviewDetailResponse;
  currentReviewerUid: string | null;
  isAdmin: boolean;
  busyAction: string | null;
  errorMessage: string | null;
  conflictNotice: string | null;
  onReloadDetail: () => Promise<void>;
  onRefreshHistory: () => Promise<void>;
  onClaim: () => Promise<void>;
  onStartReview: () => Promise<void>;
  onSubmitDecision: (payload: {
    decision: HumanReviewDecision;
    rationale: string;
    itemAdjustments?: HumanReviewItemAdjustment[];
    resubmissionInstructions?: string;
  }) => Promise<void>;
  onDismiss: (rationale: string) => Promise<void>;
  onCancel: (rationale: string) => Promise<void>;
}

interface DraftAdjustmentState {
  enabled: boolean;
  scorePercent: string;
  passedMode: 'auto' | 'pass' | 'fail';
  note: string;
}

const DECISION_OPTIONS: {
  id: HumanReviewDecision;
  label: string;
  description: string;
}[] = [
  {
    id: 'accept_evaluation',
    label: 'Accept Evaluation',
    description:
      'Confirm the automated evaluation and record eligible Phase 4.0 evidence.',
  },
  {
    id: 'adjust_evaluation',
    label: 'Adjust Scores',
    description:
      'Override eligible item scores/outcomes while preserving original evaluations.',
  },
  {
    id: 'reject_evidence',
    label: 'Reject Evidence',
    description:
      'Complete review with zero competency mastery or confidence credit applied.',
  },
  {
    id: 'request_resubmission',
    label: 'Request Resubmission',
    description:
      'Pause credit and send learner actionable guidance for a fresh attempt.',
  },
  {
    id: 'escalate',
    label: 'Escalate',
    description:
      'Release claim to the escalated review queue for secondary verification.',
  },
];

function renderLearnerResponseSummary(
  item: AssessmentItemFull | undefined,
  response: AssessmentResponseRecord | undefined
) {
  if (!response || !response.answered) {
    return (
      <div className="text-xs text-slate-400 italic">
        No response submitted by learner.
      </div>
    );
  }

  const sub = response.submission;
  if (
    item &&
    (item.format === 'multiple_choice' || item.format === 'multiple_select') &&
    item.options &&
    item.options.length > 0
  ) {
    const selected = new Set(sub.selectedOptionIds ?? []);
    const correctIds = new Set(item.correctOptionIds ?? []);
    return (
      <ul className="space-y-1.5 text-xs">
        {item.options.map((opt) => {
          const isChosen = selected.has(opt.id);
          const isCorrect = correctIds.has(opt.id);
          return (
            <li
              key={opt.id}
              className={`rounded-lg border px-3 py-2 flex items-start justify-between gap-3 ${
                isChosen
                  ? 'border-blue-500/40 bg-blue-500/10 text-slate-100'
                  : 'border-white/8 bg-[#0B0E14] text-slate-400'
              }`}
            >
              <span>
                <span className="font-mono text-[11px] mr-2">
                  [{isChosen ? 'Selected' : 'Not selected'}]
                </span>
                {opt.label}
              </span>
              {isCorrect && (
                <span className="text-[11px] font-medium text-emerald-400 shrink-0">
                  Correct option
                </span>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  if (item?.format === 'numerical' && sub.numericResponse !== undefined) {
    return (
      <div className="rounded-lg border border-white/8 bg-[#0B0E14] px-3 py-2 font-mono text-xs text-slate-100">
        {sub.numericResponse}
      </div>
    );
  }

  if (
    (item?.format === 'code_writing' || item?.format === 'debugging') &&
    sub.codeResponse
  ) {
    return (
      <CodeBlock
        code={sub.codeResponse}
        language={item.codeLanguage ?? 'typescript'}
        title="Learner Code Submission"
      />
    );
  }

  return (
    <div className="rounded-lg border border-white/8 bg-[#0B0E14] p-3 text-xs text-slate-100 whitespace-pre-wrap leading-relaxed">
      {sub.textResponse || sub.codeResponse || sub.numericResponse || '—'}
    </div>
  );
}

export function ReviewDetailPanel({
  detail,
  currentReviewerUid,
  isAdmin,
  busyAction,
  errorMessage,
  conflictNotice,
  onReloadDetail,
  onRefreshHistory,
  onClaim,
  onStartReview,
  onSubmitDecision,
  onDismiss,
  onCancel,
}: ReviewDetailPanelProps) {
  const { review, assessment, auditEvents } = detail;
  const capabilities = useMemo(
    () =>
      getReviewerActionCapabilities(review, currentReviewerUid, isAdmin),
    [review, currentReviewerUid, isAdmin]
  );

  const [decision, setDecision] =
    useState<HumanReviewDecision>('accept_evaluation');
  const [rationale, setRationale] = useState('');
  const [resubmissionInstructions, setResubmissionInstructions] = useState('');
  const [itemAdjustmentsDraft, setItemAdjustmentsDraft] = useState<
    Record<string, DraftAdjustmentState>
  >({});
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>(
    {}
  );
  const [secondaryAction, setSecondaryAction] = useState<
    'none' | 'dismiss' | 'cancel'
  >('none');
  const [secondaryRationale, setSecondaryRationale] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const itemEvaluations: AssessmentItemEvaluation[] = useMemo(
    () =>
      assessment?.itemEvaluations?.length
        ? assessment.itemEvaluations
        : review.originalItemEvaluations ?? [],
    [assessment?.itemEvaluations, review.originalItemEvaluations]
  );

  // Reset per-review draft controls cleanly when viewing a different review
  useEffect(() => {
    setDecision(review.decision ?? 'accept_evaluation');
    setRationale('');
    setResubmissionInstructions('');
    setSecondaryAction('none');
    setSecondaryRationale('');
    setFormError(null);

    const nextExpanded: Record<string, boolean> = {};
    const nextAdj: Record<string, DraftAdjustmentState> = {};
    const existingAdjMap = new Map(
      (review.itemAdjustments ?? []).map((a) => [a.itemId, a])
    );

    for (const ev of itemEvaluations) {
      if (ev.requiresReview || !ev.passed) {
        nextExpanded[ev.itemId] = true;
      }
      const prevAdj = existingAdjMap.get(ev.itemId);
      nextAdj[ev.itemId] = {
        enabled: Boolean(prevAdj),
        scorePercent: String(
          prevAdj ? prevAdj.adjustedScorePercent : ev.scorePercent
        ),
        passedMode:
          prevAdj && typeof prevAdj.adjustedPassed === 'boolean'
            ? prevAdj.adjustedPassed
              ? 'pass'
              : 'fail'
            : 'auto',
        note: prevAdj?.adjustmentNote ?? '',
      };
    }

    setExpandedItems(nextExpanded);
    setItemAdjustmentsDraft(nextAdj);
  }, [review.id, review.version, review.decision, review.itemAdjustments, itemEvaluations]);

  const builtItemAdjustments: HumanReviewItemAdjustment[] = useMemo(() => {
    if (decision !== 'adjust_evaluation') return [];
    const list: HumanReviewItemAdjustment[] = [];
    for (const ev of itemEvaluations) {
      const draft = itemAdjustmentsDraft[ev.itemId];
      if (!draft?.enabled) continue;
      const parsed = Number(draft.scorePercent);
      list.push({
        itemId: ev.itemId,
        adjustedScorePercent: Number.isFinite(parsed) ? parsed : -1,
        ...(draft.passedMode !== 'auto'
          ? { adjustedPassed: draft.passedMode === 'pass' }
          : {}),
        ...(draft.note.trim() ? { adjustmentNote: draft.note.trim() } : {}),
      });
    }
    return list;
  }, [decision, itemAdjustmentsDraft, itemEvaluations]);

  const adjustmentPreviewMap = useMemo(() => {
    const map: Record<string, HumanReviewItemAdjustment | undefined> = {};
    for (const adj of builtItemAdjustments) {
      map[adj.itemId] = adj;
    }
    return map;
  }, [builtItemAdjustments]);

  const passThreshold = 70;
  const projectedScores = useMemo(
    () =>
      projectAdjustedAssessmentScores(
        itemEvaluations,
        adjustmentPreviewMap,
        passThreshold
      ),
    [itemEvaluations, adjustmentPreviewMap, passThreshold]
  );

  const assistanceSummary = useMemo(() => {
    const hintsMap = assessment?.hintsUsedByItem ?? {};
    const totalHints = Object.values(hintsMap).reduce(
      (sum, count) => sum + (Number.isFinite(count) ? count : 0),
      0
    );
    const responsesList = Object.values(assessment?.responses ?? {});
    const referenceViews = responsesList.filter(
      (r) => r.referenceMaterialViewed
    ).length;
    return {
      selfReportedAssisted: Boolean(assessment?.selfReportedAssisted),
      totalHints,
      referenceViews,
      hintsMap,
    };
  }, [assessment]);

  const updateItemDraft = (
    itemId: string,
    patch: Partial<DraftAdjustmentState>
  ) => {
    setFormError(null);
    setItemAdjustmentsDraft((prev) => ({
      ...prev,
      [itemId]: {
        ...(prev[itemId] ?? {
          enabled: false,
          scorePercent: '0',
          passedMode: 'auto',
          note: '',
        }),
        ...patch,
      },
    }));
  };

  const handleDecisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    const validation = validateReviewSubmission({
      decision,
      rationale,
      resubmissionInstructions,
      itemAdjustments: builtItemAdjustments,
      itemEvaluations,
    });
    if (!validation.valid) {
      setFormError(validation.errors[0]);
      return;
    }
    setFormError(null);
    await onSubmitDecision({
      decision,
      rationale: rationale.trim(),
      ...(decision === 'adjust_evaluation'
        ? { itemAdjustments: builtItemAdjustments }
        : {}),
      ...(decision === 'request_resubmission' &&
      resubmissionInstructions.trim()
        ? { resubmissionInstructions: resubmissionInstructions.trim() }
        : {}),
    });
  };

  const handleSecondarySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busyAction) return;
    if (secondaryRationale.trim().length < 3) {
      setFormError('Please enter a rationale of at least 3 characters.');
      return;
    }
    setFormError(null);
    if (secondaryAction === 'dismiss') {
      await onDismiss(secondaryRationale.trim());
    } else if (secondaryAction === 'cancel') {
      await onCancel(secondaryRationale.trim());
    }
  };

  const originalReport =
    review.originalReport ?? assessment?.report ?? null;

  return (
    <div
      data-testid="review-detail-panel"
      className="space-y-6"
    >
      {/* Concurrency Conflict Banner */}
      {conflictNotice && (
        <div
          role="alert"
          data-testid="review-conflict-banner"
          className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-0.5">
              <div className="font-semibold text-amber-300">
                Review Updated Concurrently
              </div>
              <p className="leading-relaxed">{conflictNotice}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onReloadDetail()}
            className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/30 text-amber-100 font-medium whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Reload Latest Review</span>
          </button>
        </div>
      )}

      {/* General Error Banner */}
      {(errorMessage || formError) && (
        <div
          role="alert"
          data-testid="review-error-banner"
          className="rounded-xl border border-red-500/35 bg-red-500/10 p-4 flex items-start gap-2.5 text-xs text-red-200"
        >
          <AlertCircle
            className="w-4 h-4 text-red-400 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <span>{formError || errorMessage}</span>
        </div>
      )}

      {/* Header & Lifecycle Bar */}
      <section className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8">
        <div className="p-5 sm:p-6 flex flex-col lg:flex-row lg:items-start justify-between gap-4">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <span
                className={`font-semibold ${getReviewStatusToneClass(
                  review.status,
                  review.escalated
                )}`}
              >
                {formatReviewStatusLabel(review.status, review.escalated)}
              </span>
              <span className="text-slate-600" aria-hidden="true">
                ·
              </span>
              <span className="text-blue-400 font-medium">
                {ADAPTIVE_ASSESSMENT_TYPE_META[review.assessmentType].label}
              </span>
              <span className="text-slate-600" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-slate-400">
                v{review.version}
              </span>
            </div>

            <h2 className="font-display text-xl font-bold text-white">
              {review.assessmentTitle}
            </h2>

            <div className="text-xs text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span>
                Learner:{' '}
                <strong className="font-medium text-white">
                  {review.learnerDisplayName || review.learnerUserId}
                </strong>
                {review.learnerEmail ? ` (${review.learnerEmail})` : ''}
              </span>
              <span className="text-slate-600" aria-hidden="true">
                ·
              </span>
              <span>Subject: {review.subject}</span>
            </div>
          </div>

          {/* Lifecycle Action Buttons */}
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void onReloadDetail()}
              disabled={Boolean(busyAction)}
              aria-label="Refresh review details"
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg border border-white/10 hover:bg-white/[0.04] text-xs font-medium text-slate-300 disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </button>

            {capabilities.canClaim && (
              <button
                type="button"
                data-testid="claim-review-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void onClaim()}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium disabled:opacity-50"
              >
                <UserCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {busyAction === 'claim' ? 'Claiming...' : 'Claim Review'}
                </span>
              </button>
            )}

            {capabilities.canStartReview && (
              <button
                type="button"
                data-testid="start-review-btn"
                disabled={Boolean(busyAction)}
                onClick={() => void onStartReview()}
                className="inline-flex items-center gap-1.5 min-h-[40px] px-4 rounded-lg border border-blue-500/40 bg-blue-600/15 hover:bg-blue-600/25 text-blue-200 text-xs font-medium disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  {busyAction === 'start_review'
                    ? 'Starting...'
                    : 'Start Review'}
                </span>
              </button>
            )}

            {capabilities.canDismiss && (
              <button
                type="button"
                data-testid="toggle-dismiss-btn"
                disabled={Boolean(busyAction)}
                onClick={() =>
                  setSecondaryAction((prev) =>
                    prev === 'dismiss' ? 'none' : 'dismiss'
                  )
                }
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg border border-white/12 hover:bg-white/[0.04] text-xs font-medium text-slate-300 disabled:opacity-50"
              >
                <span>Dismiss</span>
              </button>
            )}

            {capabilities.canCancel && (
              <button
                type="button"
                data-testid="toggle-cancel-btn"
                disabled={Boolean(busyAction)}
                onClick={() =>
                  setSecondaryAction((prev) =>
                    prev === 'cancel' ? 'none' : 'cancel'
                  )
                }
                className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg border border-white/12 hover:bg-white/[0.04] text-xs font-medium text-slate-400 hover:text-slate-200 disabled:opacity-50"
              >
                <span>Cancel</span>
              </button>
            )}
          </div>
        </div>

        {/* Review Reason & Assignment Metadata */}
        <div className="px-5 sm:px-6 py-4 bg-[#0E121B] space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-300">
            <span>
              Assigned Reviewer:{' '}
              <strong className="font-medium text-white">
                {review.assignedReviewerId
                  ? review.assignedReviewerDisplayName ||
                    review.assignedReviewerEmail ||
                    review.assignedReviewerId
                  : 'Unassigned'}
              </strong>
            </span>
            {review.decision && (
              <span>
                Decision:{' '}
                <strong className="font-medium text-emerald-300">
                  {formatReviewDecisionLabel(review.decision)}
                </strong>
              </span>
            )}
          </div>
          <p className="text-slate-300 leading-relaxed max-w-[76ch]">
            <span className="text-amber-300 font-medium">Review trigger:</span>{' '}
            {review.reviewReason}
          </p>
          {review.escalated && review.escalationReason && (
            <p className="text-rose-200 leading-relaxed max-w-[76ch]">
              <span className="text-rose-300 font-medium">
                Escalation note:
              </span>{' '}
              {review.escalationReason}
            </p>
          )}
          {capabilities.blockReason && (
            <div className="pt-1 flex items-center gap-2 text-slate-400">
              <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span>{capabilities.blockReason}</span>
            </div>
          )}
        </div>

        {/* Secondary Dismiss / Cancel Inline Form */}
        {secondaryAction !== 'none' && (
          <form
            onSubmit={handleSecondarySubmit}
            className="p-5 sm:p-6 bg-[#0E121B] space-y-3"
          >
            <div className="text-xs font-semibold text-white">
              {secondaryAction === 'dismiss'
                ? 'Dismiss Review Without Mastery Credit'
                : 'Cancel Human Review Request'}
            </div>
            <p className="text-xs text-slate-400">
              {secondaryAction === 'dismiss'
                ? 'Closes this review and transitions the assessment session out of awaiting review without promoting competency evidence.'
                : 'Cancels the review record and records an audit event without modifying competency evidence.'}
            </p>
            <div className="space-y-1">
              <label
                htmlFor="secondary-review-rationale"
                className="block text-xs text-slate-300"
              >
                Rationale (required, min 3 characters)
              </label>
              <textarea
                id="secondary-review-rationale"
                rows={2}
                value={secondaryRationale}
                onChange={(e) => setSecondaryRationale(e.target.value)}
                placeholder="Explain why this review is being closed..."
                className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={Boolean(busyAction)}
                data-testid="confirm-secondary-action-btn"
                className="min-h-[40px] px-4 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-medium disabled:opacity-50"
              >
                {busyAction === secondaryAction
                  ? 'Submitting...'
                  : secondaryAction === 'dismiss'
                    ? 'Confirm Dismiss'
                    : 'Confirm Cancel'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSecondaryAction('none');
                  setSecondaryRationale('');
                }}
                className="min-h-[40px] px-3 rounded-lg border border-white/10 text-xs text-slate-300 hover:bg-white/[0.04]"
              >
                Keep Open
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Automated Evaluation, Assistance Disclosures & Competency Impact */}
      <section className="rounded-xl border border-white/10 bg-[#111622] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/8 pb-4">
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Original AI Evaluation &amp; Assistance Disclosures
            </h3>
            <p className="text-xs text-slate-400">
              {originalReport?.evidenceQualitySummary ??
                'Preserved automated evaluation metrics and independence disclosures.'}
            </p>
          </div>
          {originalReport && (
            <div className="sm:text-right shrink-0">
              <div className="font-mono text-2xl font-bold tabular-nums text-white">
                {originalReport.overallScorePercent}%
              </div>
              <div className="text-[11px] text-slate-400">
                Confidence: {originalReport.overallEvaluationConfidence} ·{' '}
                {originalReport.passingCriteriaMet
                  ? 'Passing criteria met'
                  : 'Criteria not met'}
              </div>
            </div>
          )}
        </div>

        {/* Assistance Disclosure Metrics */}
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <dt className="text-slate-400">Independence</dt>
            <dd
              className={`font-medium mt-0.5 ${
                assistanceSummary.selfReportedAssisted ||
                assistanceSummary.totalHints > 0
                  ? 'text-amber-300'
                  : 'text-emerald-300'
              }`}
            >
              {assistanceSummary.selfReportedAssisted
                ? 'Self-reported assisted'
                : assistanceSummary.totalHints > 0
                  ? 'Hints used during session'
                  : 'Independent attempt'}
            </dd>
          </div>
          <div>
            <dt className="text-slate-400">Hints Requested</dt>
            <dd className="font-mono tabular-nums text-slate-100 mt-0.5">
              {assistanceSummary.totalHints}
            </dd>
          </div>
          <div>
            <dt className="text-slate-400">Reference Material</dt>
            <dd className="font-mono tabular-nums text-slate-100 mt-0.5">
              {assistanceSummary.referenceViews} item
              {assistanceSummary.referenceViews === 1 ? '' : 's'} viewed
            </dd>
          </div>
          <div>
            <dt className="text-slate-400">Flagged Items</dt>
            <dd className="font-mono tabular-nums text-amber-300 mt-0.5">
              {review.itemsRequiringReview.length} / {itemEvaluations.length}
            </dd>
          </div>
        </dl>

        {/* Proposed Competency Updates */}
        <div className="space-y-2 pt-2 border-t border-white/8">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Evidence Provenance &amp; Proposed Competency Updates
          </h4>
          <div className="divide-y divide-white/8 rounded-lg border border-white/8 bg-[#0E121B]">
            {review.competencies.map((comp) => {
              const reportComp = originalReport?.competencyResults.find(
                (r) => r.competencyId === comp.competencyId
              );
              return (
                <div
                  key={comp.competencyId}
                  className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-medium text-white">
                      <span className="font-mono text-blue-300 mr-2">
                        {comp.competencyCode}
                      </span>
                      {comp.competencyTitle}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {comp.itemsRequiringReview} flagged ·{' '}
                      {comp.assisted ? 'Assisted' : 'Unaided'} ·{' '}
                      {comp.objectiveOnly
                        ? 'Objective-only (Phase 4.0 capped)'
                        : 'Substantive / execution evidence'}
                    </div>
                    {reportComp?.evidenceReason && (
                      <div className="text-[11px] text-slate-400">
                        {reportComp.evidenceReason}
                      </div>
                    )}
                  </div>

                  <div className="sm:text-right shrink-0 space-y-0.5">
                    <div className="font-mono font-semibold tabular-nums text-white">
                      {comp.scorePercent}%
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {reportComp?.resultingProficiency
                        ? `${reportComp.resultingProficiency} (${reportComp.resultingConfidence ?? 0}% conf)`
                        : review.evidenceIdsApplied.length > 0
                          ? 'Evidence applied'
                          : 'Held pending verification'}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Item-by-Item Learner Responses, AI Rubric & Score Overrides */}
      <section className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8">
        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Item Responses &amp; Automated Rubric ({itemEvaluations.length})
          </h3>
          {decision === 'adjust_evaluation' && capabilities.canDecide && (
            <span className="text-xs font-mono tabular-nums text-blue-300">
              Projected Overall: {projectedScores.originalScorePercent}% {'->'}{' '}
              {projectedScores.projectedScorePercent}% (
              {projectedScores.deltaPercent >= 0 ? '+' : ''}
              {projectedScores.deltaPercent}%)
            </span>
          )}
        </div>

        {itemEvaluations.map((ev) => {
          const item = assessment?.items.find((i) => i.id === ev.itemId);
          const response = assessment?.responses?.[ev.itemId];
          const isOpen = Boolean(expandedItems[ev.itemId]);
          const hintsForItem = assistanceSummary.hintsMap[ev.itemId] ?? 0;
          const adjEligibility = getItemAdjustmentEligibility(ev);
          const adjDraft = itemAdjustmentsDraft[ev.itemId];

          return (
            <div key={ev.itemId} className="p-5 space-y-3">
              <button
                type="button"
                onClick={() =>
                  setExpandedItems((prev) => ({
                    ...prev,
                    [ev.itemId]: !prev[ev.itemId],
                  }))
                }
                className="w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {ev.requiresReview ? (
                    <ShieldAlert
                      className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  ) : ev.passed ? (
                    <CheckCircle2
                      className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  ) : (
                    <XCircle
                      className="w-4 h-4 text-slate-400 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white">
                      Item {ev.index + 1}: {item?.title ?? ev.objectiveText}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5">
                      <span className="font-mono text-blue-300">
                        {ev.competencyCode}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatExerciseFormatLabel(ev.format)}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {formatVerificationMethodLabel(ev.verificationMethod)}
                      </span>
                      {hintsForItem > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-300 tabular-nums">
                            {hintsForItem} hint{hintsForItem === 1 ? '' : 's'}
                          </span>
                        </>
                      )}
                      {response?.referenceMaterialViewed && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-300">
                            Reference viewed
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0 self-end sm:self-center">
                  <span className="font-mono text-sm font-semibold tabular-nums text-white">
                    {ev.scorePercent}%
                  </span>
                  {isOpen ? (
                    <ChevronUp className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  )}
                </div>
              </button>

              {isOpen && (
                <div className="pt-3 border-t border-white/8 space-y-4 text-xs">
                  {ev.reviewReason && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200">
                      Flag reason: {ev.reviewReason}
                    </div>
                  )}

                  {item?.prompt && (
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-400">
                        Assessment Prompt
                      </div>
                      <p className="text-slate-200 leading-relaxed whitespace-pre-wrap">
                        {item.prompt}
                      </p>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <div className="font-semibold text-slate-400">
                      Learner Response
                    </div>
                    {renderLearnerResponseSummary(item, response)}
                  </div>

                  {ev.verificationMethod === 'sandbox_execution' &&
                    ev.sandboxSummary && (
                      <div className="rounded-lg border border-white/10 bg-[#0B0E14] p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-slate-300 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <Terminal
                              className="w-3.5 h-3.5 text-cyan-400"
                              aria-hidden="true"
                            />
                            <span>
                              Sandbox ({ev.sandboxSummary.language}) ·{' '}
                              {ev.sandboxSummary.status}
                            </span>
                          </span>
                          <span className="font-mono tabular-nums">
                            {ev.sandboxSummary.passedTests}/
                            {ev.sandboxSummary.totalTests} tests passed
                          </span>
                        </div>
                        {ev.sandboxSummary.stderr && (
                          <pre className="text-[11px] text-amber-300 overflow-x-auto whitespace-pre-wrap">
                            {ev.sandboxSummary.stderr}
                          </pre>
                        )}
                      </div>
                    )}

                  <div className="space-y-1">
                    <div className="font-semibold text-slate-400">
                      Automated Evaluation Feedback
                    </div>
                    <p className="text-slate-200 leading-relaxed">
                      {ev.feedbackSummary}
                    </p>
                  </div>

                  {ev.criterionResults.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-semibold text-slate-400">
                        Rubric Criteria
                      </div>
                      <div className="divide-y divide-white/6 rounded-lg border border-white/8 bg-[#0E121B]">
                        {ev.criterionResults.map((crit) => (
                          <div
                            key={crit.criterionId}
                            className="p-2.5 flex items-start justify-between gap-3"
                          >
                            <div className="space-y-0.5 min-w-0">
                              <div className="text-slate-200">
                                {crit.description}
                              </div>
                              <div className="text-slate-400">
                                {crit.feedback}
                              </div>
                            </div>
                            <span
                              className={`font-mono tabular-nums shrink-0 ${
                                crit.met === 'full'
                                  ? 'text-emerald-400'
                                  : crit.met === 'partial'
                                    ? 'text-amber-400'
                                    : 'text-red-400'
                              }`}
                            >
                              {crit.scorePercent}%
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Per-Item Adjustment Controls when Adjust Scores is selected */}
                  {decision === 'adjust_evaluation' &&
                    capabilities.canDecide && (
                      <div className="rounded-lg border border-blue-500/30 bg-blue-500/[0.06] p-3.5 space-y-3">
                        {!adjEligibility.adjustable ? (
                          <div className="flex items-center gap-2 text-amber-300">
                            <Lock className="w-3.5 h-3.5 shrink-0" />
                            <span>{adjEligibility.reason}</span>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <label className="inline-flex items-center gap-2 text-xs font-medium text-white cursor-pointer">
                                <input
                                  type="checkbox"
                                  data-testid={`adjust-toggle-${ev.itemId}`}
                                  checked={Boolean(adjDraft?.enabled)}
                                  onChange={(e) =>
                                    updateItemDraft(ev.itemId, {
                                      enabled: e.target.checked,
                                    })
                                  }
                                  className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
                                />
                                <span>Adjust this item&apos;s score</span>
                              </label>
                              <span className="font-mono text-[11px] tabular-nums text-slate-400">
                                Original: {ev.scorePercent}%
                              </span>
                            </div>

                            {adjDraft?.enabled && (
                              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div className="space-y-1">
                                  <label
                                    htmlFor={`adj-score-${ev.itemId}`}
                                    className="block text-[11px] text-slate-300"
                                  >
                                    Adjusted Score (0–100)
                                  </label>
                                  <input
                                    id={`adj-score-${ev.itemId}`}
                                    data-testid={`adjust-score-${ev.itemId}`}
                                    type="number"
                                    min={0}
                                    max={100}
                                    value={adjDraft.scorePercent}
                                    onChange={(e) =>
                                      updateItemDraft(ev.itemId, {
                                        scorePercent: e.target.value,
                                      })
                                    }
                                    className="w-full rounded-lg bg-[#0B0E14] border border-white/15 px-2.5 py-2 text-xs font-mono tabular-nums text-white focus:border-blue-500 focus:outline-none"
                                  />
                                </div>

                                <div className="space-y-1">
                                  <label
                                    htmlFor={`adj-pass-${ev.itemId}`}
                                    className="block text-[11px] text-slate-300"
                                  >
                                    Item Outcome
                                  </label>
                                  <select
                                    id={`adj-pass-${ev.itemId}`}
                                    value={adjDraft.passedMode}
                                    onChange={(e) =>
                                      updateItemDraft(ev.itemId, {
                                        passedMode: e.target.value as
                                          | 'auto'
                                          | 'pass'
                                          | 'fail',
                                      })
                                    }
                                    className="w-full rounded-lg bg-[#0B0E14] border border-white/15 px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                                  >
                                    <option value="auto">
                                      Threshold default (&gt;= 70%)
                                    </option>
                                    <option value="pass">
                                      Mark Passed (requires &gt;= 60%)
                                    </option>
                                    <option value="fail">Mark Not Passed</option>
                                  </select>
                                </div>

                                <div className="space-y-1">
                                  <label
                                    htmlFor={`adj-note-${ev.itemId}`}
                                    className="block text-[11px] text-slate-300"
                                  >
                                    Item Adjustment Note
                                  </label>
                                  <input
                                    id={`adj-note-${ev.itemId}`}
                                    type="text"
                                    value={adjDraft.note}
                                    onChange={(e) =>
                                      updateItemDraft(ev.itemId, {
                                        note: e.target.value,
                                      })
                                    }
                                    placeholder="Optional item note"
                                    className="w-full rounded-lg bg-[#0B0E14] border border-white/15 px-2.5 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                                  />
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                </div>
              )}
            </div>
          );
        })}
      </section>

      {/* Reviewer Decision Console */}
      {capabilities.canDecide && (
        <section
          aria-label="Reviewer decision controls"
          data-testid="review-decision-form"
          className="rounded-xl border border-white/10 bg-[#111622] p-5 sm:p-6 space-y-5"
        >
          <div className="space-y-1">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Record Human Review Decision
            </h3>
            <p className="text-xs text-slate-400">
              Decisions preserve Phase 4.0 independence caps, evidence maturity rules, and original automated evaluation records.
            </p>
          </div>

          <form onSubmit={handleDecisionSubmit} className="space-y-4">
            {/* Decision Selection Grid */}
            <div
              role="radiogroup"
              aria-label="Select review decision"
              className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-2.5"
            >
              {DECISION_OPTIONS.map((opt) => {
                const active = decision === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`decision-option-${opt.id}`}
                    onClick={() => {
                      setDecision(opt.id);
                      setFormError(null);
                    }}
                    className={`text-left p-3 rounded-lg border transition-colors min-h-[44px] flex flex-col justify-between gap-1 ${
                      active
                        ? 'border-blue-500 bg-blue-600/15 text-white'
                        : 'border-white/10 bg-[#0E121B] text-slate-300 hover:border-white/20'
                    }`}
                  >
                    <div className="text-xs font-semibold">{opt.label}</div>
                    <div className="text-[11px] text-slate-400 leading-snug">
                      {opt.description}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Live Adjusted Score Preview */}
            {decision === 'adjust_evaluation' && (
              <div className="rounded-lg border border-white/10 bg-[#0E121B] p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-slate-300">
                  Adjusted Item Count:{' '}
                  <strong className="font-mono tabular-nums text-white">
                    {builtItemAdjustments.length}
                  </strong>{' '}
                  · Projected Passed Items:{' '}
                  <strong className="font-mono tabular-nums text-white">
                    {projectedScores.itemsPassedCount}/
                    {projectedScores.totalItemsCount}
                  </strong>
                </div>
                <div className="font-mono tabular-nums text-white">
                  {projectedScores.originalScorePercent}% {'->'}{' '}
                  <span className="text-blue-300 font-semibold">
                    {projectedScores.projectedScorePercent}%
                  </span>
                </div>
              </div>
            )}

            {/* Required Reviewer Rationale */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="reviewer-decision-rationale"
                  className="text-xs font-medium text-slate-200"
                >
                  Reviewer Rationale (required)
                </label>
                <span className="font-mono text-[11px] tabular-nums text-slate-400">
                  {rationale.trim().length}/2000
                </span>
              </div>
              <textarea
                id="reviewer-decision-rationale"
                data-testid="reviewer-rationale-input"
                rows={3}
                value={rationale}
                onChange={(e) => {
                  setRationale(e.target.value);
                  setFormError(null);
                }}
                placeholder="Document specific rubric evidence, reasoning quality, or justification for this decision..."
                className="w-full rounded-lg bg-[#0B0E14] border border-white/15 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            {/* Learner-Facing Resubmission Guidance */}
            {decision === 'request_resubmission' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="resubmission-instructions-input"
                  className="block text-xs font-medium text-slate-200"
                >
                  Additional Work / Resubmission Guidance for Learner
                </label>
                <textarea
                  id="resubmission-instructions-input"
                  data-testid="resubmission-instructions-input"
                  rows={3}
                  value={resubmissionInstructions}
                  onChange={(e) => {
                    setResubmissionInstructions(e.target.value);
                    setFormError(null);
                  }}
                  placeholder="Specify what concepts, steps, or independent verification work the learner should complete before retaking..."
                  className="w-full rounded-lg bg-[#0B0E14] border border-white/15 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
                <p className="text-[11px] text-slate-400">
                  Visible to the learner in Assessments Studio without revealing reviewer identity.
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="text-[11px] text-slate-400">
                {decision === 'escalate'
                  ? 'Escalating releases your assignment lock so another reviewer can claim it.'
                  : 'Submitting records an immutable audit event and updates session state.'}
              </div>
              <button
                type="submit"
                data-testid="submit-review-decision-btn"
                disabled={Boolean(busyAction)}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs sm:text-sm font-medium transition-colors"
              >
                {decision === 'escalate' && (
                  <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  {busyAction === 'submit_decision'
                    ? 'Submitting Decision...'
                    : `Submit: ${DECISION_OPTIONS.find((d) => d.id === decision)?.label}`}
                </span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Audit History Timeline */}
      <ReviewAuditTimeline
        auditEvents={auditEvents}
        onRefreshHistory={onRefreshHistory}
        refreshing={busyAction === 'refresh_history'}
      />
    </div>
  );
}
