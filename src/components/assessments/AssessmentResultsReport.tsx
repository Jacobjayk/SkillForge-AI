import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import type {
  AdaptiveAssessmentSessionPublic,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  AssessmentRemediationRecommendation,
  HumanReviewLearnerStatusSummary,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import {
  ADAPTIVE_ASSESSMENT_TYPE_META,
  formatAssessmentStatus,
  formatDurationClock,
  formatExerciseFormatLabel,
  formatVerificationMethodLabel,
  getRemediationActionLabel,
} from '../../utils/adaptiveAssessmentUi';
import { describeLearnerReviewSummary } from '../../utils/humanReviewUi';

interface AssessmentResultsReportProps {
  session: AdaptiveAssessmentSessionPublic;
  report: AssessmentEvaluationReport;
  itemEvaluations: AssessmentItemEvaluation[];
  onExecuteRemediation: (rec: AssessmentRemediationRecommendation) => void;
  onStartNewAssessment: () => void;
}

export function AssessmentResultsReport({
  session,
  report,
  itemEvaluations,
  onExecuteRemediation,
  onStartNewAssessment,
}: AssessmentResultsReportProps) {
  const [expandedItemIds, setExpandedItemIds] = useState<Record<string, boolean>>(
    () => {
      const initial: Record<string, boolean> = {};
      for (const ev of itemEvaluations) {
        if (!ev.passed || ev.requiresReview) {
          initial[ev.itemId] = true;
        }
      }
      return initial;
    }
  );

  const shouldCheckHumanReview =
    session.status === 'awaiting_review' ||
    Boolean(session.humanReviewId) ||
    Boolean(session.resubmissionRequested) ||
    Boolean(report.requiresReview);

  const [reviewSummary, setReviewSummary] =
    useState<HumanReviewLearnerStatusSummary | null>(null);
  const [reviewLoading, setReviewLoading] = useState(shouldCheckHumanReview);
  const [reviewError, setReviewError] = useState<string | null>(null);

  const loadReviewStatus = useCallback(async () => {
    if (!shouldCheckHumanReview) {
      setReviewSummary(null);
      setReviewError(null);
      setReviewLoading(false);
      return;
    }
    setReviewLoading(true);
    setReviewError(null);
    try {
      const resp = await apiClient.getAssessmentSessionReview(session.id);
      setReviewSummary(resp.humanReview);
    } catch (err) {
      setReviewError(
        err instanceof Error
          ? err.message
          : 'Unable to load human review status.'
      );
    } finally {
      setReviewLoading(false);
    }
  }, [session.id, shouldCheckHumanReview]);

  useEffect(() => {
    void loadReviewStatus();
  }, [loadReviewStatus]);

  const toggleItem = (itemId: string) => {
    setExpandedItemIds((prev) => ({ ...prev, [itemId]: !prev[itemId] }));
  };

  const cc = report.completionConditions;
  const learnerReview = reviewSummary
    ? describeLearnerReviewSummary(reviewSummary)
    : null;

  return (
    <section
      aria-label="Adaptive assessment evaluation report"
      data-testid="adaptive-assessment-results"
      className="space-y-6"
    >
      {/* Top Score & Criteria Card */}
      <div className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8">
        <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="text-xs font-medium text-blue-400">
              {ADAPTIVE_ASSESSMENT_TYPE_META[session.assessmentType].label} ·{' '}
              {formatAssessmentStatus(session.status)}
            </div>
            <h2 className="font-display text-xl font-bold text-white">
              {session.title}
            </h2>
            <p className="text-xs text-slate-400 max-w-[68ch]">
              {report.evidenceQualitySummary}
            </p>
          </div>

          <div className="sm:text-right shrink-0">
            <div
              className={`font-mono text-3xl font-bold tabular-nums ${
                learnerReview?.tone === 'emerald'
                  ? 'text-emerald-400'
                  : report.requiresReview || learnerReview?.isPending
                    ? 'text-amber-400'
                    : report.passed
                      ? 'text-emerald-400'
                      : 'text-amber-400'
              }`}
            >
              {report.overallScorePercent}%
            </div>
            <div className="text-xs text-slate-300 mt-0.5">
              {learnerReview
                ? learnerReview.isPending
                  ? 'Awaiting Review'
                  : learnerReview.stageLabel
                : report.requiresReview && session.status === 'awaiting_review'
                  ? 'Awaiting Review'
                  : report.passingCriteriaMet
                    ? 'Passing Criteria Met'
                    : 'Criteria Not Yet Met'}
            </div>
            <div className="text-[11px] text-slate-400">
              Evaluation confidence: {report.overallEvaluationConfidence}
            </div>
          </div>
        </div>

        {/* Learner-Facing Human Review Status */}
        {shouldCheckHumanReview && (
          <div
            data-testid="learner-human-review-status"
            data-review-loaded={reviewLoading ? 'false' : 'true'}
            className={`px-5 py-4 space-y-3 text-xs ${
              learnerReview?.tone === 'emerald'
                ? 'bg-emerald-500/[0.08] text-emerald-100'
                : learnerReview?.tone === 'slate'
                  ? 'bg-[#0E121B] text-slate-200'
                  : 'bg-amber-500/10 text-amber-100'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-start gap-2.5">
                {reviewLoading && !learnerReview ? (
                  <Loader2 className="w-4 h-4 animate-spin text-amber-400 shrink-0 mt-0.5" />
                ) : learnerReview?.tone === 'emerald' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                )}
                <div className="space-y-1">
                  <div className="font-semibold text-white">
                    {reviewLoading && !learnerReview
                      ? 'Checking Human Review Status...'
                      : learnerReview
                        ? learnerReview.headline
                        : 'Uncertain Evaluation — Review Required'}
                  </div>
                  <div className="text-[11px] text-slate-300">
                    Stage:{' '}
                    <span className="font-medium text-white">
                      {reviewLoading && !learnerReview
                        ? 'Loading'
                        : learnerReview
                          ? learnerReview.stageLabel
                          : 'Awaiting Review'}
                    </span>
                    {reviewSummary?.resolvedAt && (
                      <>
                        {' · '}
                        <span className="font-mono tabular-nums text-slate-400">
                          Updated{' '}
                          {new Date(reviewSummary.resolvedAt).toLocaleDateString()}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void loadReviewStatus()}
                disabled={reviewLoading}
                className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-white/15 bg-black/20 hover:bg-black/35 text-[11px] font-medium text-slate-100 disabled:opacity-50 self-start sm:self-auto shrink-0"
              >
                <RefreshCw
                  className={`w-3 h-3 ${reviewLoading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>Check Review Status</span>
              </button>
            </div>

            {reviewError ? (
              <p className="text-red-200">{reviewError}</p>
            ) : learnerReview ? (
              <div className="space-y-2.5 pl-6">
                <p className="leading-relaxed text-slate-200 max-w-[74ch]">
                  {learnerReview.description}
                </p>

                {reviewSummary?.reviewReason && (
                  <p className="text-[11px] text-slate-400">
                    Flagged reason: {reviewSummary.reviewReason}
                  </p>
                )}

                {learnerReview.isResubmissionRequested &&
                  learnerReview.additionalWorkNotice && (
                    <div
                      data-testid="learner-resubmission-notice"
                      className="rounded-lg border border-amber-400/35 bg-[#0B0E14] p-3.5 space-y-2"
                    >
                      <div className="font-semibold text-amber-300">
                        Requested Additional Work
                      </div>
                      <p className="text-slate-100 leading-relaxed whitespace-pre-wrap">
                        {learnerReview.additionalWorkNotice}
                      </p>
                      <button
                        type="button"
                        onClick={onStartNewAssessment}
                        className="inline-flex items-center gap-1.5 min-h-[36px] px-3.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                      >
                        <span>Prepare New Assessment Attempt</span>
                        <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}
              </div>
            ) : (
              <p className="leading-relaxed pl-6">
                {report.itemsRequiringReview.length} item
                {report.itemsRequiringReview.length === 1 ? '' : 's'} had low
                automated evaluation confidence or ambiguity. Mastery promotion
                is paused for affected competencies until verified.
              </p>
            )}
          </div>
        )}

        {/* Passing Criteria Breakdown */}
        <div className="p-5 sm:p-6 grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Passing Criteria Check
            </h3>
            <ul className="space-y-1.5 text-xs text-slate-300">
              {report.passingCriteriaDetails.map((line, i) => (
                <li key={i} className="flex items-start gap-2">
                  <ShieldCheck className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Completion &amp; Verification Conditions
            </h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              <div>
                <dt className="text-slate-400">Completion</dt>
                <dd className="text-slate-100 font-medium">
                  {cc.independentCompletion ? 'Independent' : 'Assisted'}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Time Elapsed</dt>
                <dd className="font-mono tabular-nums text-slate-100">
                  {formatDurationClock(cc.timeElapsedSeconds)}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Answered</dt>
                <dd className="font-mono tabular-nums text-slate-100">
                  {cc.answeredItemCount} / {cc.totalItemCount}
                </dd>
              </div>
              <div>
                <dt className="text-slate-400">Hints Used</dt>
                <dd className="font-mono tabular-nums text-slate-100">
                  {cc.hintsUsedCount}
                </dd>
              </div>
              <div className="col-span-2 pt-1 text-[11px] text-slate-400 leading-relaxed">
                Verification mix: {cc.objectivelyVerifiedItemCount} objective ·{' '}
                {cc.sandboxExecutedItemCount} sandbox-executed ·{' '}
                {cc.aiEvaluatedItemCount} AI-rubric
                {cc.aiUnexecutedCodeItemCount > 0
                  ? ` (${cc.aiUnexecutedCodeItemCount} static unexecuted code)`
                  : ''}
                {cc.itemsRequiringReviewCount > 0
                  ? ` · ${cc.itemsRequiringReviewCount} awaiting review`
                  : ''}
                .
              </div>
            </dl>
          </div>
        </div>

        {/* Integrity Disclosure */}
        <div className="px-5 py-3 bg-[#0E121B] flex items-start gap-2 text-[11px] text-slate-400">
          <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-slate-500" />
          <span>{cc.integrityDisclosure}</span>
        </div>
      </div>

      {/* Competency Results & Phase 4.0 Evidence Impact */}
      <div className="rounded-xl border border-white/10 bg-[#111622] p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Competency Breakdown &amp; Knowledge Model Impact
          </h3>
          <span className="text-xs font-mono tabular-nums text-slate-400">
            Objectives passed: {report.objectiveCoverage.passedObjectives} /{' '}
            {report.objectiveCoverage.coveredObjectives}
          </span>
        </div>

        {/* Mobile stacked breakdown (< sm) */}
        <div className="sm:hidden divide-y divide-white/8">
          {report.competencyResults.map((comp) => (
            <div key={comp.competencyId} className="py-3 first:pt-0 last:pb-0 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono text-blue-300">{comp.competencyCode}</div>
                  <div className="text-slate-100 font-medium mt-0.5">{comp.competencyTitle}</div>
                  <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                    Weight {comp.blueprintWeightPercent}% · {comp.itemsPassed}/{comp.itemsTotal} items passed
                  </div>
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums text-white shrink-0">
                  {comp.scorePercent}%
                </div>
              </div>
              <div className="text-slate-300 space-y-1">
                <div>
                  {comp.independent ? 'Independent' : 'Assisted'} ·{' '}
                  {comp.objectiveOnly
                    ? 'Objective-only (capped <= 65)'
                    : comp.practicalOrExecutionVerified
                      ? 'Execution / practical verified'
                      : 'Substantive reasoning'}
                </div>
                <div className="text-[11px] text-slate-400">{comp.evidenceReason}</div>
              </div>
              {comp.resultingProficiency && (
                <div className="pt-1 border-t border-white/6 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                  <span className="font-medium text-white">{comp.resultingProficiency}</span>
                  <span className="font-mono tabular-nums text-slate-200">
                    Confidence {comp.resultingConfidence ?? 0}%
                  </span>
                </div>
              )}
            </div>
          ))}
        </div>

        {/* Desktop table (>= sm) */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-white/10 text-slate-400">
                <th className="py-2 pr-3 font-medium">Competency</th>
                <th className="py-2 px-3 font-medium text-right">Score</th>
                <th className="py-2 px-3 font-medium">Evidence Signals</th>
                <th className="py-2 pl-3 font-medium">Updated Phase 4.0 State</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/6">
              {report.competencyResults.map((comp) => (
                <tr key={comp.competencyId}>
                  <td className="py-3 pr-3 align-top">
                    <div className="font-mono text-blue-300">
                      {comp.competencyCode}
                    </div>
                    <div className="text-slate-100 font-medium mt-0.5">
                      {comp.competencyTitle}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                      Weight {comp.blueprintWeightPercent}% · {comp.itemsPassed}/
                      {comp.itemsTotal} items passed
                    </div>
                  </td>
                  <td className="py-3 px-3 text-right align-top font-mono text-sm font-semibold tabular-nums text-white">
                    {comp.scorePercent}%
                  </td>
                  <td className="py-3 px-3 align-top text-slate-300 space-y-1">
                    <div>
                      {comp.independent ? 'Independent' : 'Assisted'} ·{' '}
                      {comp.objectiveOnly
                        ? 'Objective-only (capped <= 65)'
                        : comp.practicalOrExecutionVerified
                          ? 'Execution / practical verified'
                          : 'Substantive reasoning'}
                    </div>
                    {comp.supportsTransfer && (
                      <div className="text-cyan-300">
                        Transfer evidence contributed
                      </div>
                    )}
                    <div className="text-[11px] text-slate-400">
                      {comp.evidenceReason}
                    </div>
                  </td>
                  <td className="py-3 pl-3 align-top text-slate-300">
                    {comp.resultingProficiency ? (
                      <div className="space-y-0.5">
                        <div className="font-medium text-white">
                          {comp.resultingProficiency}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {comp.resultingEvidenceMaturity?.replace(/_/g, ' ')} ·
                          Confidence{' '}
                          <span className="font-mono tabular-nums text-slate-200">
                            {comp.resultingConfidence ?? 0}%
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Transfer:{' '}
                          {comp.resultingTransferStatus?.replace(/_/g, ' ')}
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">
                        {comp.evidenceRecorded
                          ? 'Evidence recorded'
                          : 'Held (no automatic promotion)'}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Misconceptions & Weak Objectives */}
      {(report.identifiedMisconceptions.length > 0 ||
        report.objectiveCoverage.weakObjectives.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {report.identifiedMisconceptions.length > 0 && (
            <div className="rounded-xl border border-amber-500/25 bg-[#111622] p-5 space-y-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
                <AlertTriangle className="w-4 h-4" />
                <span>Identified Misconceptions</span>
              </div>
              <div className="divide-y divide-white/8">
                {report.identifiedMisconceptions.map((m, idx) => (
                  <div key={idx} className="py-2.5 first:pt-0 last:pb-0 space-y-1">
                    <div className="text-xs font-medium text-white">
                      <span className="font-mono text-amber-300 mr-1.5">
                        {m.competencyCode}
                      </span>
                      {m.label}
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      {m.description}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {report.objectiveCoverage.weakObjectives.length > 0 && (
            <div className="rounded-xl border border-white/10 bg-[#111622] p-5 space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Objectives Needing Reinforcement
              </h3>
              <div className="divide-y divide-white/8">
                {report.objectiveCoverage.weakObjectives.map((obj, idx) => (
                  <div
                    key={`${obj.objectiveId}-${idx}`}
                    className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-3 text-xs"
                  >
                    <div className="text-slate-200 leading-relaxed">
                      <span className="font-mono text-blue-300 mr-1.5">
                        {obj.competencyCode}
                      </span>
                      {obj.text}
                    </div>
                    <span className="font-mono tabular-nums text-amber-400 shrink-0">
                      {obj.scorePercent}%
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Remediation Recommendations */}
      {report.remediationRecommendations.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-[#111622] p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Recommended Next Steps
            </h3>
            <button
              type="button"
              onClick={onStartNewAssessment}
              className="text-xs font-medium text-blue-400 hover:text-blue-300"
            >
              Configure Another Assessment
            </button>
          </div>
          <div className="divide-y divide-white/8">
            {report.remediationRecommendations.map((rec) => (
              <div
                key={rec.id}
                className="py-3.5 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="text-sm font-medium text-white">
                    <span className="font-mono text-xs text-blue-300 mr-2">
                      {rec.competencyCode}
                    </span>
                    {rec.title}
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed max-w-[68ch]">
                    {rec.rationale}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onExecuteRemediation(rec)}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-blue-500/40 bg-blue-600/15 hover:bg-blue-600/25 text-xs font-medium text-blue-200 whitespace-nowrap shrink-0 transition-colors"
                >
                  <span>{getRemediationActionLabel(rec.actionType)}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Item-by-Item Detailed Evaluations */}
      <div className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8">
        <div className="px-5 py-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Item-by-Item Evaluation ({itemEvaluations.length})
          </h3>
        </div>

        {itemEvaluations.map((ev) => {
          const isOpen = Boolean(expandedItemIds[ev.itemId]);
          const itemMeta = session.items.find((i) => i.id === ev.itemId);
          return (
            <div key={ev.itemId} className="p-5 space-y-3">
              <button
                type="button"
                onClick={() => toggleItem(ev.itemId)}
                className="w-full text-left flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {ev.requiresReview ? (
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  ) : ev.passed ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <XCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-white">
                      Item {ev.index + 1}: {itemMeta?.title ?? ev.objectiveText}
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">
                      {ev.competencyCode} · {formatExerciseFormatLabel(ev.format)} ·{' '}
                      {formatVerificationMethodLabel(ev.verificationMethod)}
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
                <div className="pt-2 space-y-4 text-xs border-t border-white/6">
                  <p className="text-slate-200 leading-relaxed max-w-[72ch]">
                    {ev.feedbackSummary}
                  </p>

                  {ev.requiresReview && ev.reviewReason && (
                    <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-200">
                      Review trigger: {ev.reviewReason}
                    </div>
                  )}

                  {ev.verificationMethod === 'sandbox_execution' &&
                    ev.sandboxSummary &&
                    ev.sandboxSummary.totalTests > 0 && (
                      <div className="p-3 rounded-lg border border-white/10 bg-[#0B0E14] space-y-1.5">
                        <div className="flex items-center justify-between text-slate-300 font-medium">
                          <span className="inline-flex items-center gap-1.5">
                            <Terminal className="w-3.5 h-3.5 text-cyan-400" />
                            <span>
                              Sandbox Execution ({ev.sandboxSummary.language})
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

                  {ev.verificationMethod === 'ai_advisory_unexecuted' && (
                    <div className="p-2.5 rounded-lg border border-white/8 bg-[#0B0E14] flex items-center gap-2 text-[11px] text-slate-400">
                      <Info className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                      <span>
                        Evaluated via AI static rubric review — no runtime code execution occurred for this language.
                      </span>
                    </div>
                  )}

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
                              <div className="text-slate-400">{crit.feedback}</div>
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

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-white/6">
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-400">
                        Explanation
                      </div>
                      <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">
                        {ev.explanation}
                      </p>
                    </div>
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-400">
                        Reference Solution
                      </div>
                      <pre className="p-3 rounded-lg bg-[#0B0E14] border border-white/8 text-slate-200 overflow-x-auto whitespace-pre-wrap font-mono text-[11px]">
                        {ev.referenceSolution}
                      </pre>
                    </div>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
