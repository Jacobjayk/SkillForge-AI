import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Brain,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  History,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
} from 'lucide-react';
import type {
  InterleavedRevisionPlan,
  RetentionCompetencyPlanItem,
  RetentionPlanResponse,
  RetentionRevisionSessionMode,
  RetentionRevisionSessionPublic,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { formatExerciseFormatLabel } from '../../utils/adaptiveAssessmentUi';
import { COMPETENCY_LABELS } from '../../utils/progression';
import { InterleavedRevisionRunner } from '../retention/InterleavedRevisionRunner';

interface RetentionViewProps {
  workspace: WorkspaceSnapshot;
  onWorkspaceRefresh: () => Promise<void>;
  onOpenRetentionReviewModal: (scheduleId?: string) => void;
  onLaunchFormalRetentionAssessment: (
    learningPathId: string,
    competencyId?: string
  ) => void;
}

type RetentionFilterTab =
  | 'all'
  | 'overdue'
  | 'spaced'
  | 'reassessment'
  | 'history';

const WORKFLOW_DISPLAY: Record<RetentionRevisionSessionMode, string> = {
  spaced_practice: 'Spaced Practice',
  interleaved_revision: 'Interleaved Revision',
  overdue_review: 'Overdue Recovery',
};

export function RetentionView({
  workspace,
  onWorkspaceRefresh,
  onOpenRetentionReviewModal,
  onLaunchFormalRetentionAssessment,
}: RetentionViewProps) {
  const [selectedPathId, setSelectedPathId] = useState<string>('');
  const [activeTab, setActiveTab] = useState<RetentionFilterTab>('all');
  const [plan, setPlan] = useState<RetentionPlanResponse | null>(null);
  const [loadingPlan, setLoadingPlan] = useState<boolean>(true);
  const [planError, setPlanError] = useState<string | null>(null);
  const [startingActionKey, setStartingActionKey] = useState<string | null>(null);
  const [activeSession, setActiveSession] =
    useState<RetentionRevisionSessionPublic | null>(null);

  const loadPlan = useCallback(async (pathId?: string) => {
    setLoadingPlan(true);
    setPlanError(null);
    try {
      const data = await apiClient.getRetentionPlan(pathId || undefined);
      setPlan(data);
    } catch (err) {
      setPlanError(
        err instanceof Error
          ? err.message
          : 'Failed to load retention schedule and freshness plan.'
      );
    } finally {
      setLoadingPlan(false);
    }
  }, []);

  useEffect(() => {
    void loadPlan(selectedPathId || undefined);
  }, [loadPlan, selectedPathId, workspace.reviewSchedules.length]);

  const handleStartSingleCompetencyRevision = async (
    item: RetentionCompetencyPlanItem
  ) => {
    if (startingActionKey) return;
    const mode: RetentionRevisionSessionMode =
      item.dueStatus === 'overdue' ? 'overdue_review' : 'spaced_practice';
    const actionKey = `item-${item.competencyId}`;
    setStartingActionKey(actionKey);
    setPlanError(null);
    try {
      const resp = await apiClient.createRetentionRevisionSession({
        learningPathId: item.learningPathId,
        workflowMode: mode,
        competencyIds: [item.competencyId],
        scheduleIds: [item.scheduleId],
        targetItemCount: 1,
        clientRequestId: `ret-start-${item.competencyId}-${Date.now()}`,
      });
      setActiveSession(resp.session);
      await loadPlan(selectedPathId || undefined);
    } catch (err) {
      setPlanError(
        err instanceof Error
          ? err.message
          : 'Failed to generate retention retrieval exercise.'
      );
    } finally {
      setStartingActionKey(null);
    }
  };

  const handleStartInterleavedPlan = async (
    interleaved: InterleavedRevisionPlan
  ) => {
    if (startingActionKey) return;
    const actionKey = `interleaved-${interleaved.id}`;
    setStartingActionKey(actionKey);
    setPlanError(null);
    try {
      const resp = await apiClient.createRetentionRevisionSession({
        learningPathId: interleaved.learningPathId,
        workflowMode: 'interleaved_revision',
        competencyIds: interleaved.competencyIds,
        scheduleIds: interleaved.scheduleIds,
        targetItemCount: Math.min(4, Math.max(2, interleaved.competencyIds.length)),
        preferredFormats: interleaved.recommendedFormats,
        title: interleaved.title,
        clientRequestId: `ret-inter-${interleaved.id}-${Date.now()}`,
      });
      setActiveSession(resp.session);
      await loadPlan(selectedPathId || undefined);
    } catch (err) {
      setPlanError(
        err instanceof Error
          ? err.message
          : 'Failed to launch interleaved revision session.'
      );
    } finally {
      setStartingActionKey(null);
    }
  };

  const handleOpenRevisionSession = async (
    sess: RetentionRevisionSessionPublic
  ) => {
    setPlanError(null);
    try {
      if (sess.status === 'abandoned') {
        const resumed = await apiClient.updateRetentionRevisionSessionStatus(
          sess.id,
          {
            action: 'resume',
            expectedVersion: sess.version,
            clientRequestId: `ret-resume-${Date.now()}`,
          }
        );
        setActiveSession(resumed.session);
      } else {
        const fetched = await apiClient.getRetentionRevisionSession(sess.id);
        setActiveSession(fetched.session);
      }
    } catch (err) {
      setPlanError(
        err instanceof Error
          ? err.message
          : 'Unable to open revision session.'
      );
    }
  };

  const filteredItems = useMemo(() => {
    if (!plan) return [];
    if (activeTab === 'overdue') return plan.overdueItems;
    if (activeTab === 'spaced') return plan.spacedPracticeItems;
    if (activeTab === 'reassessment') return plan.targetedReassessmentItems;
    return plan.items;
  }, [plan, activeTab]);

  if (activeSession) {
    return (
      <div className="space-y-6">
        <InterleavedRevisionRunner
          session={activeSession}
          onSessionUpdated={(updated) => setActiveSession(updated)}
          onWorkspaceRefresh={async () => {
            await onWorkspaceRefresh();
            await loadPlan(selectedPathId || undefined);
          }}
          onCloseRunner={() => {
            setActiveSession(null);
            void loadPlan(selectedPathId || undefined);
          }}
          onLaunchFormalReassessment={(pathId, compId) => {
            setActiveSession(null);
            onLaunchFormalRetentionAssessment(pathId, compId);
          }}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Long-Term Retention &amp; Reassessment
          </h1>
          <p className="text-sm text-slate-400 mt-1 max-w-[72ch]">
            Prioritized revision queue combining spaced-repetition intervals, evidence freshness decay, active misconceptions, and formal retention assessments.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {workspace.learningPaths.length > 1 && (
            <select
              aria-label="Filter retention plan by learning path"
              value={selectedPathId}
              onChange={(e) => setSelectedPathId(e.target.value)}
              className="rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
            >
              <option value="">All Learning Paths</option>
              {workspace.learningPaths.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void loadPlan(selectedPathId || undefined)}
            disabled={loadingPlan}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loadingPlan ? 'animate-spin' : ''}`}
            />
            <span>Refresh Queue</span>
          </button>
        </div>
      </div>

      {/* Explicit Separation Callout: Revision Exercises vs Formal Retention Assessment */}
      <section
        aria-label="Retention workflow policy"
        className="p-4 sm:p-5 rounded-xl border border-white/10 bg-[#111622] grid grid-cols-1 md:grid-cols-2 gap-4 text-xs"
      >
        <div className="space-y-1">
          <div className="font-semibold text-blue-300">
            Ordinary Revision Exercises (Spaced · Interleaved · Overdue)
          </div>
          <p className="text-slate-400 leading-relaxed">
            Retrieves subject-appropriate exercises to refresh recall, extend SM-2 intervals, and resolve gaps. Updates confidence via formative practice evidence — a single recall never grants mastery.
          </p>
        </div>
        <div className="space-y-1 md:border-l md:border-white/8 md:pl-4">
          <div className="font-semibold text-emerald-300">
            Formal Retention Assessments (Phase 4.4 Verification)
          </div>
          <p className="text-slate-400 leading-relaxed">
            Structured, timed assessment blueprints used when evidence becomes critically stale or after repeated lapses. Produces authoritative formal retention verification evidence.
          </p>
        </div>
      </section>

      {planError && (
        <div
          role="alert"
          className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
          <span>{planError}</span>
        </div>
      )}

      {loadingPlan && !plan ? (
        <div className="p-8 rounded-xl border border-white/10 bg-[#111622] flex items-center gap-3 text-sm text-slate-300">
          <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
          <span>Analyzing evidence freshness and retention schedules...</span>
        </div>
      ) : (
        plan && (
          <>
            {/* Summary Strip */}
            <section
              aria-label="Retention summary metrics"
              className="grid grid-cols-2 lg:grid-cols-4 gap-4"
            >
              <div className="p-4 rounded-xl border border-white/10 bg-[#111622]">
                <div className="text-xs text-slate-400">Due &amp; Overdue</div>
                <div className="font-mono text-2xl font-bold text-white tabular-nums mt-1">
                  {plan.summary.dueCount}
                </div>
                <div className="text-xs text-amber-400 mt-1 tabular-nums">
                  {plan.summary.overdueCount} overdue
                </div>
              </div>
              <div className="p-4 rounded-xl border border-white/10 bg-[#111622]">
                <div className="text-xs text-slate-400">Aging Evidence</div>
                <div className="font-mono text-2xl font-bold text-white tabular-nums mt-1">
                  {plan.summary.staleCount}
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  Freshness decayed
                </div>
              </div>
              <div className="p-4 rounded-xl border border-white/10 bg-[#111622]">
                <div className="text-xs text-slate-400">
                  Needs Formal Reassessment
                </div>
                <div className="font-mono text-2xl font-bold text-white tabular-nums mt-1">
                  {plan.targetedReassessmentItems.length}
                </div>
                <div className="text-xs text-slate-400 mt-1 tabular-nums">
                  {plan.summary.needsReassessmentCount} critically stale ·{' '}
                  {plan.summary.openRetentionGapsCount} open gaps
                </div>
              </div>
              <div className="p-4 rounded-xl border border-white/10 bg-[#111622]">
                <div className="text-xs text-slate-400">Interleaved Sets</div>
                <div className="font-mono text-2xl font-bold text-white tabular-nums mt-1">
                  {plan.interleavedPlans.length}
                </div>
                <div className="text-xs text-emerald-400 mt-1 tabular-nums">
                  {plan.summary.healthyCount} healthy
                </div>
              </div>
            </section>

            {/* Interleaved Revision Quick Sets */}
            {plan.interleavedPlans.length > 0 && (
              <section
                aria-label="Recommended interleaved revision sets"
                className="space-y-3"
              >
                <div className="flex items-center gap-2">
                  <Layers className="w-4 h-4 text-blue-400" />
                  <h2 className="font-display text-base font-semibold text-white">
                    Interleaved Revision Sets
                  </h2>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {plan.interleavedPlans.map((setPlan) => {
                    const isStarting =
                      startingActionKey === `interleaved-${setPlan.id}`;
                    return (
                      <div
                        key={setPlan.id}
                        className="p-5 rounded-xl border border-white/10 bg-[#111622] flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-2">
                          <div className="text-xs text-slate-400">
                            {setPlan.subject} · {setPlan.competencyCodes.join(', ')} · ~
                            {setPlan.estimatedMinutes} min
                          </div>
                          <h3 className="font-display text-base font-semibold text-white">
                            {setPlan.title}
                          </h3>
                          <p className="text-xs text-slate-300 leading-relaxed">
                            {setPlan.rationale}
                          </p>
                          <div className="text-xs text-slate-400">
                            Formats:{' '}
                            {setPlan.recommendedFormats
                              .map((f) => formatExerciseFormatLabel(f))
                              .join(' · ')}
                          </div>
                        </div>
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            disabled={Boolean(startingActionKey)}
                            onClick={() => handleStartInterleavedPlan(setPlan)}
                            data-testid={`start-interleaved-${setPlan.id}`}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
                          >
                            {isStarting ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Generating Set...</span>
                              </>
                            ) : (
                              <>
                                <Play className="w-3.5 h-3.5" />
                                <span>Start Interleaved Revision</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Filter Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div
                role="tablist"
                aria-label="Retention queue views"
                className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/10"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'all'}
                  onClick={() => setActiveTab('all')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    activeTab === 'all'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  All Prioritized ({plan.items.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'overdue'}
                  onClick={() => setActiveTab('overdue')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    activeTab === 'overdue'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  Overdue ({plan.overdueItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'spaced'}
                  onClick={() => setActiveTab('spaced')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    activeTab === 'spaced'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  Spaced Practice ({plan.spacedPracticeItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'reassessment'}
                  onClick={() => setActiveTab('reassessment')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    activeTab === 'reassessment'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  Formal Reassessment ({plan.targetedReassessmentItems.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'history'}
                  onClick={() => setActiveTab('history')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap inline-flex items-center gap-1.5 ${
                    activeTab === 'history'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <History className="w-3.5 h-3.5" />
                  <span>Revision History ({plan.revisionSessions.length})</span>
                </button>
              </div>
            </div>

            {/* Tab Content: Queue vs History */}
            {activeTab === 'history' ? (
              <section
                aria-label="Revision session history"
                className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden"
              >
                {plan.revisionSessions.length === 0 ? (
                  <div className="p-8 text-center text-sm text-slate-400">
                    No retention revision sessions recorded yet. Start a spaced
                    practice or interleaved revision set above.
                  </div>
                ) : (
                  plan.revisionSessions.map((sess) => {
                    const doneCount = sess.slots.filter((s) => s.submitted).length;
                    return (
                      <div
                        key={sess.id}
                        className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="text-xs text-slate-400">
                            {WORKFLOW_DISPLAY[sess.workflowMode]} ·{' '}
                            {sess.subject} ·{' '}
                            <span
                              className={
                                sess.status === 'completed'
                                  ? 'text-emerald-400'
                                  : sess.status === 'active'
                                    ? 'text-blue-300'
                                    : 'text-amber-400'
                              }
                            >
                              {sess.status}
                            </span>
                          </div>
                          <div className="font-semibold text-white text-sm truncate">
                            {sess.title}
                          </div>
                          <div className="text-xs text-slate-400 tabular-nums">
                            {doneCount}/{sess.slots.length} items completed ·
                            Updated {new Date(sess.updatedAt).toLocaleString()}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleOpenRevisionSession(sess)}
                          className="px-3.5 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-100 whitespace-nowrap shrink-0"
                        >
                          {sess.status === 'active'
                            ? 'Continue Revision'
                            : sess.status === 'abandoned'
                              ? 'Resume Session'
                              : 'Inspect Attempts'}
                        </button>
                      </div>
                    );
                  })
                )}
              </section>
            ) : (
              <section
                aria-label="Prioritized competency retention queue"
                className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden"
              >
                {filteredItems.length === 0 ? (
                  <div className="p-8 text-center space-y-2">
                    <Brain className="w-6 h-6 text-slate-500 mx-auto" />
                    <p className="text-sm text-slate-300">
                      No competencies currently match this retention filter.
                    </p>
                    <p className="text-xs text-slate-400">
                      Study lessons or complete assessments to populate
                      spaced-repetition schedules.
                    </p>
                  </div>
                ) : (
                  filteredItems.map((item) => {
                    const isStarting =
                      startingActionKey === `item-${item.competencyId}`;
                    const freshnessPct = Math.round(item.freshnessScale * 100);
                    return (
                      <div
                        key={item.scheduleId}
                        data-testid={`retention-item-${item.competencyCode}`}
                        className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-5"
                      >
                        <div className="space-y-2 min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono text-slate-300 font-medium">
                              {item.competencyCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span
                              className={
                                item.urgency === 'critical'
                                  ? 'text-red-400 font-medium'
                                  : item.urgency === 'high'
                                    ? 'text-amber-400 font-medium'
                                    : item.urgency === 'moderate'
                                      ? 'text-blue-300 font-medium'
                                      : 'text-emerald-400 font-medium'
                              }
                            >
                              {item.dueStatus === 'overdue'
                                ? `Overdue ${item.daysOverdue}d`
                                : item.dueStatus === 'due'
                                  ? 'Due Today'
                                  : 'Scheduled'}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-400">
                              {COMPETENCY_LABELS[item.proficiency]}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1 text-slate-400 tabular-nums">
                              <CalendarClock className="w-3.5 h-3.5" />
                              <span>Interval {item.intervalDays}d</span>
                            </span>
                          </div>

                          <h3 className="font-display text-base font-semibold text-white">
                            {item.competencyTitle}
                          </h3>

                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400 tabular-nums">
                            <span>
                              Freshness:{' '}
                              <strong
                                className={
                                  item.freshnessStatus === 'fresh'
                                    ? 'text-emerald-300'
                                    : item.freshnessStatus === 'stale'
                                      ? 'text-amber-300'
                                      : 'text-red-300'
                                }
                              >
                                {freshnessPct}% ({item.freshnessStatus.replace('_', ' ')})
                              </strong>
                            </span>
                            <span>
                              Confidence:{' '}
                              <strong className="text-slate-200 font-mono">
                                {item.confidenceScore}%
                              </strong>
                              {item.appliedConfidenceCap < 100 && (
                                <span className="text-amber-300">
                                  {' '}
                                  (cap {item.appliedConfidenceCap}%)
                                </span>
                              )}
                            </span>
                            {item.retentionFailureStreak > 0 && (
                              <span className="text-amber-400 inline-flex items-center gap-1">
                                <ShieldAlert className="w-3.5 h-3.5" />
                                Streak: {item.retentionFailureStreak} lapse(s)
                              </span>
                            )}
                            {item.activeMisconceptionsCount > 0 && (
                              <span className="text-amber-300">
                                {item.activeMisconceptionsCount} active misconception(s)
                              </span>
                            )}
                          </div>

                          <ul className="text-xs text-slate-300 space-y-0.5 list-disc pl-4">
                            {item.recommendationReasons.map((reason, idx) => (
                              <li key={idx}>{reason}</li>
                            ))}
                          </ul>
                        </div>

                        <div className="flex flex-wrap lg:flex-col items-stretch sm:items-center lg:items-end gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={Boolean(startingActionKey)}
                            onClick={() =>
                              handleStartSingleCompetencyRevision(item)
                            }
                            data-testid={`start-revision-${item.competencyCode}`}
                            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium whitespace-nowrap"
                          >
                            {isStarting ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Generating...</span>
                              </>
                            ) : (
                              <>
                                <Play className="w-3.5 h-3.5" />
                                <span>
                                  {item.dueStatus === 'overdue'
                                    ? 'Start Overdue Drill'
                                    : 'Start Spaced Revision'}
                                </span>
                              </>
                            )}
                          </button>

                          {item.requiresFormalReassessment ? (
                            <button
                              type="button"
                              onClick={() =>
                                onLaunchFormalRetentionAssessment(
                                  item.learningPathId,
                                  item.competencyId
                                )
                              }
                              data-testid={`launch-formal-reassessment-${item.competencyCode}`}
                              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200 text-xs font-medium whitespace-nowrap"
                            >
                              <ClipboardCheck className="w-3.5 h-3.5" />
                              <span>Start Formal Reassessment</span>
                            </button>
                          ) : (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  onLaunchFormalRetentionAssessment(
                                    item.learningPathId,
                                    item.competencyId
                                  )
                                }
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs text-slate-300 whitespace-nowrap"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                                <span>Formal Retention Test</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onOpenRetentionReviewModal(item.scheduleId)
                                }
                                className="px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs text-slate-400 hover:text-slate-200 whitespace-nowrap"
                              >
                                Quick Check
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </section>
            )}
          </>
        )
      )}
    </div>
  );
}
