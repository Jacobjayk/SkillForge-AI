import { useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  History,
  RefreshCw,
} from 'lucide-react';
import type { HumanReviewAuditEvent } from '../../../shared/types';
import {
  formatAuditEventLabel,
  formatReviewDecisionLabel,
  formatReviewStatusLabel,
} from '../../utils/humanReviewUi';

interface ReviewAuditTimelineProps {
  auditEvents: HumanReviewAuditEvent[];
  onRefreshHistory?: () => Promise<void>;
  refreshing?: boolean;
}

function formatIsoTimestamp(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ReviewAuditTimeline({
  auditEvents,
  onRefreshHistory,
  refreshing = false,
}: ReviewAuditTimelineProps) {
  const [expandedSnapshots, setExpandedSnapshots] = useState<
    Record<string, boolean>
  >({});

  const toggleSnapshot = (eventId: string) => {
    setExpandedSnapshots((prev) => ({
      ...prev,
      [eventId]: !prev[eventId],
    }));
  };

  return (
    <section
      aria-label="Review audit history"
      data-testid="review-audit-timeline"
      className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8"
    >
      <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <History className="w-4 h-4 text-blue-400" aria-hidden="true" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Review Audit History ({auditEvents.length})
          </h3>
        </div>
        {onRefreshHistory && (
          <button
            type="button"
            onClick={() => void onRefreshHistory()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-white/10 hover:bg-white/[0.04] text-xs font-medium text-slate-300 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Refresh History</span>
          </button>
        )}
      </div>

      {auditEvents.length === 0 ? (
        <div className="p-5 text-xs text-slate-400">
          No audit events recorded for this review yet.
        </div>
      ) : (
        <ol className="divide-y divide-white/8">
          {auditEvents.map((ev) => {
            const snapshotOpen = Boolean(expandedSnapshots[ev.id]);
            return (
              <li key={ev.id} className="p-5 space-y-2.5 text-xs">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-semibold text-white">
                      {formatAuditEventLabel(ev.eventType)}
                    </span>
                    <span className="text-slate-500" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono text-slate-300">
                      {ev.fromStatus
                        ? `${formatReviewStatusLabel(ev.fromStatus)} -> ${formatReviewStatusLabel(ev.toStatus)}`
                        : formatReviewStatusLabel(ev.toStatus)}
                    </span>
                    {ev.decision && (
                      <>
                        <span className="text-slate-500" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-blue-300 font-medium">
                          {formatReviewDecisionLabel(ev.decision)}
                        </span>
                      </>
                    )}
                  </div>
                  <time
                    dateTime={ev.createdAt}
                    className="font-mono text-[11px] tabular-nums text-slate-400 shrink-0"
                  >
                    {formatIsoTimestamp(ev.createdAt)}
                  </time>
                </div>

                <div className="text-[11px] text-slate-400">
                  Actor:{' '}
                  <span className="text-slate-200 font-medium">
                    {ev.actorEmail || ev.actorUserId}
                  </span>{' '}
                  · Role:{' '}
                  <span className="font-mono text-slate-300">{ev.actorRole}</span>
                </div>

                {ev.rationale && (
                  <p className="text-slate-200 leading-relaxed max-w-[75ch]">
                    {ev.rationale}
                  </p>
                )}

                {ev.evidenceImpactSummary && (
                  <div className="text-[11px] text-slate-400 leading-relaxed">
                    Evidence impact: {ev.evidenceImpactSummary}
                  </div>
                )}

                {ev.evidenceIdsApplied.length > 0 && (
                  <div className="text-[11px] font-mono tabular-nums text-emerald-300">
                    Evidence records applied ({ev.evidenceIdsApplied.length}):{' '}
                    {ev.evidenceIdsApplied.join(', ')}
                  </div>
                )}

                {ev.adjustmentDetails && ev.adjustmentDetails.length > 0 && (
                  <div className="rounded-lg border border-white/8 bg-[#0E121B] p-3 space-y-1.5">
                    <div className="text-[11px] font-semibold text-slate-300">
                      Recorded Item Adjustments ({ev.adjustmentDetails.length})
                    </div>
                    <div className="divide-y divide-white/6">
                      {ev.adjustmentDetails.map((adj) => (
                        <div
                          key={adj.itemId}
                          className="py-1.5 first:pt-0 last:pb-0 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        >
                          <span className="font-mono text-slate-300">
                            {adj.itemId}
                            {adj.adjustmentNote ? ` — ${adj.adjustmentNote}` : ''}
                          </span>
                          <span className="font-mono tabular-nums text-blue-300">
                            {adj.adjustedScorePercent}%
                            {typeof adj.adjustedPassed === 'boolean'
                              ? adj.adjustedPassed
                                ? ' (Passed)'
                                : ' (Not Passed)'
                              : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {ev.originalEvaluationsSnapshot && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => toggleSnapshot(ev.id)}
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium text-blue-400 hover:text-blue-300"
                    >
                      {snapshotOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      <span>
                        {snapshotOpen
                          ? 'Hide Original Evaluation Snapshot'
                          : 'View Original Evaluation Snapshot'}
                      </span>
                    </button>

                    {snapshotOpen && (
                      <div className="mt-2 rounded-lg border border-white/10 bg-[#0B0E14] p-3 space-y-2 text-[11px]">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
                          <span>
                            Preserved Overall Score:{' '}
                            <span className="font-mono tabular-nums font-semibold text-white">
                              {ev.originalEvaluationsSnapshot.overallScorePercent}%
                            </span>
                          </span>
                          <span className="text-slate-400">
                            Passing Criteria Met:{' '}
                            {ev.originalEvaluationsSnapshot.passingCriteriaMet
                              ? 'Yes'
                              : 'No'}
                          </span>
                        </div>
                        <div className="divide-y divide-white/6">
                          {ev.originalEvaluationsSnapshot.itemEvaluations.map(
                            (orig) => (
                              <div
                                key={orig.itemId}
                                className="py-1.5 first:pt-0 last:pb-0 flex items-center justify-between gap-2"
                              >
                                <span className="text-slate-300">
                                  Item {orig.index + 1} ({orig.competencyCode}) ·{' '}
                                  {orig.verificationMethod}
                                </span>
                                <span className="font-mono tabular-nums text-slate-200">
                                  {orig.scorePercent}%
                                </span>
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
