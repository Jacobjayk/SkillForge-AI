import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react';
import type {
  HumanReviewDecision,
  HumanReviewDetailResponse,
  HumanReviewItemAdjustment,
  HumanReviewRecord,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { ApiRequestError, apiClient } from '../../services/apiClient';
import {
  computeReviewQueueMetrics,
  filterHumanReviewsForQueue,
  formatReviewDecisionLabel,
  formatReviewStatusLabel,
  getReviewStatusToneClass,
  type HumanReviewQueueTab,
} from '../../utils/humanReviewUi';
import { ReviewDetailPanel } from '../reviews/ReviewDetailPanel';

interface HumanReviewsViewProps {
  workspace: WorkspaceSnapshot;
  onWorkspaceRefresh: () => Promise<void>;
}

const QUEUE_TABS: { id: HumanReviewQueueTab; label: string }[] = [
  { id: 'active', label: 'Active Queue' },
  { id: 'pending', label: 'Pending' },
  { id: 'claimed', label: 'Claimed' },
  { id: 'in_review', label: 'In Review' },
  { id: 'escalated', label: 'Escalated' },
  { id: 'resolved', label: 'Resolved' },
  { id: 'dismissed', label: 'Dismissed' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
];

function createRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function HumanReviewsView({
  workspace,
  onWorkspaceRefresh,
}: HumanReviewsViewProps) {
  const currentReviewerUid = workspace.user.id;
  const isAdmin = Boolean(workspace.capabilities?.isAdmin);

  const [reviews, setReviews] = useState<HumanReviewRecord[]>([]);
  const [loadingQueue, setLoadingQueue] = useState(true);
  const [queueError, setQueueError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<HumanReviewQueueTab>('active');
  const [assignedToMeOnly, setAssignedToMeOnly] = useState(false);
  const [learningPathFilter, setLearningPathFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  const [detail, setDetail] = useState<HumanReviewDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Maintain a stable request ID per logical in-flight submission to prevent duplicates
  const inflightRequestRef = useRef<{ key: string; id: string } | null>(null);

  const getOrCreateRequestId = (key: string): string => {
    if (inflightRequestRef.current?.key === key) {
      return inflightRequestRef.current.id;
    }
    const id = createRequestId(key);
    inflightRequestRef.current = { key, id };
    return id;
  };

  const loadQueue = useCallback(async () => {
    setQueueError(null);
    try {
      const resp = await apiClient.listHumanReviews({ limit: 100 });
      setReviews(resp.reviews);
      setSelectedReviewId((prev) => {
        if (prev && resp.reviews.some((r) => r.id === prev)) {
          return prev;
        }
        return resp.reviews[0]?.id ?? null;
      });
    } catch (err) {
      setQueueError(
        err instanceof Error ? err.message : 'Failed to load human review queue.'
      );
    } finally {
      setLoadingQueue(false);
    }
  }, []);

  const loadDetail = useCallback(async (reviewId: string) => {
    setLoadingDetail(true);
    setDetailError(null);
    setConflictNotice(null);
    try {
      const resp = await apiClient.getHumanReviewDetail(reviewId);
      setDetail(resp);
      setReviews((prev) =>
        prev.map((r) => (r.id === resp.review.id ? resp.review : r))
      );
    } catch (err) {
      setDetailError(
        err instanceof Error
          ? err.message
          : 'Failed to load review inspection detail.'
      );
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!selectedReviewId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedReviewId);
  }, [selectedReviewId, loadDetail]);

  const metrics = useMemo(() => computeReviewQueueMetrics(reviews), [reviews]);

  const filteredReviews = useMemo(
    () =>
      filterHumanReviewsForQueue(reviews, {
        tab: activeTab,
        assignedToMe: assignedToMeOnly,
        currentReviewerUid,
        learningPathId: learningPathFilter,
        searchQuery,
      }),
    [
      reviews,
      activeTab,
      assignedToMeOnly,
      currentReviewerUid,
      learningPathFilter,
      searchQuery,
    ]
  );

  // Keep selection synced if filtered list changes and current selection isn't visible
  useEffect(() => {
    if (filteredReviews.length === 0) return;
    if (
      !selectedReviewId ||
      !filteredReviews.some((r) => r.id === selectedReviewId)
    ) {
      setSelectedReviewId(filteredReviews[0].id);
    }
  }, [filteredReviews, selectedReviewId]);

  const pathOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const r of reviews) {
      if (!seen.has(r.learningPathId)) {
        seen.set(r.learningPathId, r.subject || r.learningPathId);
      }
    }
    return Array.from(seen.entries()).map(([id, label]) => ({ id, label }));
  }, [reviews]);

  const runAction = async (
    actionKey: string,
    executor: (clientRequestId: string) => Promise<{
      review: HumanReviewRecord;
      auditEvents: HumanReviewDetailResponse['auditEvents'];
    }>
  ) => {
    if (!detail || busyAction) return;
    const reqKey = `${detail.review.id}:${actionKey}:${detail.review.version}`;
    const clientRequestId = getOrCreateRequestId(reqKey);

    setBusyAction(actionKey);
    setDetailError(null);
    setConflictNotice(null);

    try {
      const resp = await executor(clientRequestId);
      inflightRequestRef.current = null;
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              review: resp.review,
              auditEvents: resp.auditEvents,
            }
          : prev
      );
      setReviews((prev) =>
        prev.map((r) => (r.id === resp.review.id ? resp.review : r))
      );
      // Reload full assessment/review detail so updated evaluations or session statuses reflect immediately
      await Promise.all([
        loadDetail(resp.review.id),
        loadQueue(),
        onWorkspaceRefresh(),
      ]);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setConflictNotice(err.message);
        void loadQueue();
      } else {
        setDetailError(
          err instanceof Error ? err.message : 'Review action failed.'
        );
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleClaim = async () => {
    if (!detail) return;
    await runAction('claim', (clientRequestId) =>
      apiClient.claimHumanReview(detail.review.id, {
        expectedVersion: detail.review.version,
        clientRequestId,
      })
    );
  };

  const handleStartReview = async () => {
    if (!detail) return;
    await runAction('start_review', (clientRequestId) =>
      apiClient.startHumanReview(detail.review.id, {
        expectedVersion: detail.review.version,
        clientRequestId,
      })
    );
  };

  const handleSubmitDecision = async (payload: {
    decision: HumanReviewDecision;
    rationale: string;
    itemAdjustments?: HumanReviewItemAdjustment[];
    resubmissionInstructions?: string;
  }) => {
    if (!detail) return;
    await runAction('submit_decision', (clientRequestId) => {
      if (payload.decision === 'request_resubmission') {
        return apiClient.requestHumanReviewResubmission(detail.review.id, {
          rationale: payload.rationale,
          resubmissionInstructions: payload.resubmissionInstructions,
          expectedVersion: detail.review.version,
          clientRequestId,
        });
      }
      if (payload.decision === 'escalate') {
        return apiClient.escalateHumanReview(detail.review.id, {
          rationale: payload.rationale,
          expectedVersion: detail.review.version,
          clientRequestId,
        });
      }
      return apiClient.resolveHumanReview(detail.review.id, {
        decision: payload.decision,
        rationale: payload.rationale,
        itemAdjustments: payload.itemAdjustments,
        expectedVersion: detail.review.version,
        clientRequestId,
      });
    });
  };

  const handleDismiss = async (rationale: string) => {
    if (!detail) return;
    await runAction('dismiss', (clientRequestId) =>
      apiClient.dismissHumanReview(detail.review.id, {
        rationale,
        expectedVersion: detail.review.version,
        clientRequestId,
      })
    );
  };

  const handleCancel = async (rationale: string) => {
    if (!detail) return;
    await runAction('cancel', (clientRequestId) =>
      apiClient.cancelHumanReview(detail.review.id, {
        rationale,
        expectedVersion: detail.review.version,
        clientRequestId,
      })
    );
  };

  const handleRefreshHistory = async () => {
    if (!detail || busyAction) return;
    setBusyAction('refresh_history');
    try {
      const hist = await apiClient.getHumanReviewHistory(detail.review.id);
      setDetail((prev) =>
        prev ? { ...prev, auditEvents: hist.auditEvents } : prev
      );
    } catch (err) {
      setDetailError(
        err instanceof Error ? err.message : 'Failed to refresh review history.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleSelectReview = (reviewId: string) => {
    setSelectedReviewId(reviewId);
    setMobileDetailOpen(true);
  };

  return (
    <div data-testid="human-reviews-view" className="space-y-6">
      {/* Page Header & KPI Strip */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Human Review Queue
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-[70ch]">
            Inspect flagged adaptive assessments, verify learner reasoning against automated rubrics, and finalize Phase 4.0 evidence without bypassing mastery safeguards.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadQueue()}
          disabled={loadingQueue}
          data-testid="refresh-review-queue-btn"
          className="inline-flex items-center justify-center gap-2 min-h-[40px] px-3.5 rounded-lg border border-white/12 bg-[#111622] hover:bg-white/[0.04] text-xs font-medium text-slate-200 disabled:opacity-50 self-start sm:self-auto shrink-0"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${loadingQueue ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>Refresh Queue</span>
        </button>
      </div>

      {/* KPI Metrics Row */}
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="rounded-xl border border-white/10 bg-[#111622] p-4">
          <dt className="text-[11px] font-medium text-slate-400">
            Active Queue
          </dt>
          <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-white">
            {metrics.active}
          </dd>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111622] p-4">
          <dt className="text-[11px] font-medium text-slate-400">Pending</dt>
          <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-amber-300">
            {metrics.pending}
          </dd>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111622] p-4">
          <dt className="text-[11px] font-medium text-slate-400">
            Claimed / In Review
          </dt>
          <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-blue-300">
            {metrics.claimed + metrics.inReview}
          </dd>
        </div>
        <div className="rounded-xl border border-white/10 bg-[#111622] p-4">
          <dt className="text-[11px] font-medium text-slate-400">Escalated</dt>
          <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-rose-300">
            {metrics.escalatedActive}
          </dd>
        </div>
        <div className="col-span-2 sm:col-span-1 rounded-xl border border-white/10 bg-[#111622] p-4">
          <dt className="text-[11px] font-medium text-slate-400">Resolved</dt>
          <dd className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-300">
            {metrics.resolved}
          </dd>
        </div>
      </dl>

      {/* Filter Bar */}
      <div className="rounded-xl border border-white/10 bg-[#111622] p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Review queue status filter">
          {QUEUE_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`queue-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[36px] px-3 rounded-lg text-xs font-medium transition-colors ${
                  active
                    ? 'bg-blue-600 text-white'
                    : 'bg-[#0E121B] text-slate-300 hover:text-white border border-white/8'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-center">
          <div className="sm:col-span-6 relative">
            <Search
              className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Search reviews"
              data-testid="review-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search learner, competency, subject, or reason..."
              className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-3">
            <select
              aria-label="Filter by subject or learning path"
              value={learningPathFilter}
              onChange={(e) => setLearningPathFilter(e.target.value)}
              className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="">All Subjects / Paths</option>
              {pathOptions.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3 flex items-center justify-start sm:justify-end">
            <label className="inline-flex items-center gap-2 min-h-[40px] px-3 rounded-lg border border-white/10 bg-[#0E121B] text-xs text-slate-200 cursor-pointer w-full sm:w-auto justify-center">
              <input
                type="checkbox"
                data-testid="assigned-to-me-toggle"
                checked={assignedToMeOnly}
                onChange={(e) => setAssignedToMeOnly(e.target.checked)}
                className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
              />
              <span>Assigned to me</span>
            </label>
          </div>
        </div>
      </div>

      {queueError && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/35 bg-red-500/10 p-4 flex items-center justify-between gap-3 text-xs text-red-200"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{queueError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadQueue()}
            className="px-3 py-1.5 rounded border border-red-400/30 hover:bg-red-500/20 text-xs font-medium shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Master-Detail Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Queue List Column */}
        <aside
          className={`lg:col-span-4 rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden ${
            mobileDetailOpen ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="px-4 py-3 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-400">
            <span>Matching Reviews ({filteredReviews.length})</span>
          </div>

          {loadingQueue ? (
            <div className="p-6 flex items-center gap-2.5 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
              <span>Loading review queue...</span>
            </div>
          ) : filteredReviews.length === 0 ? (
            <div className="p-6 text-xs text-slate-400 space-y-2">
              <div className="font-medium text-slate-200">
                No reviews match these filters
              </div>
              <p className="leading-relaxed">
                Switch tabs or clear your search query to inspect other assessment reviews.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/8">
              {filteredReviews.map((item) => {
                const isSelected = selectedReviewId === item.id;
                const isMine =
                  Boolean(currentReviewerUid) &&
                  item.assignedReviewerId === currentReviewerUid;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`review-queue-item-${item.id}`}
                    onClick={() => handleSelectReview(item.id)}
                    className={`w-full text-left p-4 space-y-2 transition-colors ${
                      isSelected
                        ? 'bg-blue-600/12'
                        : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 text-xs">
                      <span
                        className={`font-semibold inline-flex items-center gap-1.5 ${getReviewStatusToneClass(
                          item.status,
                          item.escalated
                        )}`}
                      >
                        {item.escalated ? (
                          <ShieldAlert
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        ) : item.status === 'resolved' ? (
                          <CheckCircle2
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        ) : (
                          <ClipboardCheck
                            className="w-3.5 h-3.5 shrink-0"
                            aria-hidden="true"
                          />
                        )}
                        <span>
                          {formatReviewStatusLabel(item.status, item.escalated)}
                        </span>
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-slate-400 shrink-0">
                        {item.itemsRequiringReview.length} flagged
                      </span>
                    </div>

                    <div className="text-sm font-medium text-white line-clamp-1">
                      {item.assessmentTitle}
                    </div>

                    <div className="text-xs text-slate-300 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span>
                        {item.learnerDisplayName ||
                          item.learnerEmail ||
                          item.learnerUserId}
                      </span>
                      <span className="text-slate-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-slate-400">{item.subject}</span>
                    </div>

                    <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed">
                      {item.reviewReason}
                    </p>

                    <div className="text-[11px] text-slate-400 flex items-center justify-between gap-2 pt-0.5">
                      <span>
                        {item.assignedReviewerId
                          ? isMine
                            ? 'Assigned to you'
                            : `Claimed by ${
                                item.assignedReviewerDisplayName ||
                                item.assignedReviewerEmail ||
                                'reviewer'
                              }`
                          : 'Unassigned'}
                      </span>
                      {item.decision && (
                        <span className="text-slate-300 font-medium">
                          {formatReviewDecisionLabel(item.decision)}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        {/* Detail Column */}
        <div
          className={`lg:col-span-8 space-y-4 min-w-0 ${
            mobileDetailOpen ? 'block' : 'hidden lg:block'
          }`}
        >
          {mobileDetailOpen && (
            <button
              type="button"
              onClick={() => setMobileDetailOpen(false)}
              className="lg:hidden inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg border border-white/12 bg-[#111622] text-xs font-medium text-slate-200"
            >
              <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Back to Review Queue</span>
            </button>
          )}

          {loadingDetail && !detail ? (
            <div className="rounded-xl border border-white/10 bg-[#111622] p-10 flex items-center justify-center gap-2.5 text-xs text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
              <span>Loading assessment responses and audit trail...</span>
            </div>
          ) : detail ? (
            <ReviewDetailPanel
              detail={detail}
              currentReviewerUid={currentReviewerUid}
              isAdmin={isAdmin}
              busyAction={busyAction}
              errorMessage={detailError}
              conflictNotice={conflictNotice}
              onReloadDetail={() => loadDetail(detail.review.id)}
              onRefreshHistory={handleRefreshHistory}
              onClaim={handleClaim}
              onStartReview={handleStartReview}
              onSubmitDecision={handleSubmitDecision}
              onDismiss={handleDismiss}
              onCancel={handleCancel}
            />
          ) : detailError ? (
            <div
              role="alert"
              className="rounded-xl border border-red-500/35 bg-red-500/10 p-6 text-xs text-red-200 space-y-2"
            >
              <div className="font-semibold">Unable to Load Review Detail</div>
              <p>{detailError}</p>
            </div>
          ) : (
            <div className="rounded-xl border border-white/10 bg-[#111622] p-10 text-center space-y-2">
              <ClipboardCheck
                className="w-8 h-8 text-slate-500 mx-auto"
                aria-hidden="true"
              />
              <div className="text-sm font-medium text-white">
                Select a Review Item
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Choose an assessment review from the queue to inspect learner answers, automated rubric evaluations, assistance disclosures, and audit history.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
