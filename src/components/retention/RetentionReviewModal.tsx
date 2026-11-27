import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Brain,
  CalendarClock,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  Competency,
  CompetencyEvidence,
  KnowledgeGap,
  ReviewAttempt,
  ReviewFormat,
  ReviewPrompt,
  ReviewSchedule,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { COMPETENCY_LABELS } from '../../utils/progression';
import { classifyScheduleStatus } from '../../utils/retention';

interface RetentionReviewModalProps {
  open: boolean;
  schedules: ReviewSchedule[];
  initialScheduleId?: string | null;
  onClose: () => void;
  onWorkspaceRefresh: () => Promise<void>;
  onOpenRetentionStudio?: () => void;
}

interface SubmissionOutcome {
  schedule: ReviewSchedule;
  attempt: ReviewAttempt;
  competency: Competency;
  evidence: CompetencyEvidence;
  gapCreated?: KnowledgeGap;
}

export function RetentionReviewModal({
  open,
  schedules,
  initialScheduleId,
  onClose,
  onWorkspaceRefresh,
  onOpenRetentionStudio,
}: RetentionReviewModalProps) {
  const [selectedScheduleId, setSelectedScheduleId] = useState<string>('');
  const [format, setFormat] = useState<ReviewFormat>('applied_scenario');
  const [promptData, setPromptData] = useState<ReviewPrompt | null>(null);
  const [loadingPrompt, setLoadingPrompt] = useState(false);
  const [learnerAnswer, setLearnerAnswer] = useState('');
  const [assisted, setAssisted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<SubmissionOutcome | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sortedSchedules = [...schedules].sort((a, b) =>
    a.nextDueAt.localeCompare(b.nextDueAt)
  );

  useEffect(() => {
    if (!open) return;
    const defaultSchedule =
      sortedSchedules.find((s) => s.id === initialScheduleId) ??
      sortedSchedules[0];
    if (defaultSchedule) {
      setSelectedScheduleId(defaultSchedule.id);
      setFormat(defaultSchedule.preferredFormat);
    } else {
      setSelectedScheduleId('');
    }
    setPromptData(null);
    setLearnerAnswer('');
    setAssisted(false);
    setOutcome(null);
    setErrorMsg(null);
  }, [open, initialScheduleId, schedules.length]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || !selectedScheduleId) return;
    let cancelled = false;

    const loadPrompt = async () => {
      setLoadingPrompt(true);
      setErrorMsg(null);
      setOutcome(null);
      try {
        const res = await apiClient.generateReviewPrompt(
          selectedScheduleId,
          format
        );
        if (!cancelled) {
          setPromptData(res);
          setLearnerAnswer('');
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Failed to generate retention recall challenge.'
          );
        }
      } finally {
        if (!cancelled) setLoadingPrompt(false);
      }
    };

    loadPrompt();
    return () => {
      cancelled = true;
    };
  }, [open, selectedScheduleId, format]);

  if (!open) return null;

  const activeSchedule = sortedSchedules.find(
    (s) => s.id === selectedScheduleId
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptData || !learnerAnswer.trim() || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      const result = await apiClient.submitReviewAttempt(promptData.scheduleId, {
        format: promptData.format,
        prompt: promptData.prompt,
        expectedCriteria: promptData.expectedCriteria,
        rubric: promptData.rubric,
        learnerAnswer: learnerAnswer.trim(),
        assisted,
      });
      setOutcome(result);
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to evaluate retention check.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="retention-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
    >
      <div className="w-full max-w-2xl max-h-[90vh] rounded-xl border border-white/12 bg-[#111622] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Brain className="w-5 h-5 text-blue-400 shrink-0" />
            <div className="min-w-0">
              <h2
                id="retention-modal-title"
                className="font-display text-base font-semibold text-white truncate"
              >
                Spaced Repetition & Retention Check
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Fresh transfer recall without leaving your current study context
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close retention check"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/8"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {sortedSchedules.length === 0 ? (
            <div className="p-6 rounded-lg border border-white/8 bg-[#0B0E14] text-center space-y-2">
              <p className="text-sm text-slate-300">
                No competencies scheduled for retention review yet.
              </p>
              <p className="text-xs text-slate-400">
                Mark a lesson studied or pass a module assessment to initialize
                your spaced repetition schedule.
              </p>
            </div>
          ) : (
            <>
              {/* Selector + Format Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
                <div className="sm:col-span-7">
                  <label
                    htmlFor="retention-schedule-select"
                    className="block text-xs text-slate-400 mb-1.5"
                  >
                    Scheduled Competency
                  </label>
                  <select
                    id="retention-schedule-select"
                    value={selectedScheduleId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedScheduleId(nextId);
                      const sched = sortedSchedules.find((s) => s.id === nextId);
                      if (sched) setFormat(sched.preferredFormat);
                    }}
                    className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    {sortedSchedules.map((sched) => {
                      const status = classifyScheduleStatus(sched);
                      const tag =
                        status === 'overdue'
                          ? 'Overdue'
                          : status === 'due'
                            ? 'Due'
                            : 'Scheduled';
                      return (
                        <option key={sched.id} value={sched.id}>
                          [{tag}] {sched.competencyCode}: {sched.competencyTitle}
                        </option>
                      );
                    })}
                  </select>
                </div>

                <div className="sm:col-span-5">
                  <div className="text-xs text-slate-400 mb-1.5">
                    Review Mode
                  </div>
                  <div
                    role="tablist"
                    aria-label="Review mode"
                    className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0B0E14] border border-white/10"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={format === 'quick_recall'}
                      onClick={() => setFormat('quick_recall')}
                      className={`px-2 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                        format === 'quick_recall'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Quick Recall
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={format === 'applied_scenario'}
                      onClick={() => setFormat('applied_scenario')}
                      className={`px-2 py-1.5 rounded text-xs font-medium transition-colors whitespace-nowrap ${
                        format === 'applied_scenario'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      Applied Scenario
                    </button>
                  </div>
                </div>
              </div>

              {activeSchedule && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400 px-3 py-2 rounded-lg bg-[#0B0E14] border border-white/8">
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-blue-400" />
                    <span>
                      Interval:{' '}
                      <strong className="text-slate-200 font-mono">
                        {activeSchedule.intervalDays}d
                      </strong>
                    </span>
                  </span>
                  <span>
                    Ease:{' '}
                    <strong className="text-slate-200 font-mono">
                      {activeSchedule.easeFactor.toFixed(2)}
                    </strong>
                  </span>
                  <span>
                    Repetitions:{' '}
                    <strong className="text-slate-200 font-mono">
                      {activeSchedule.repetitions}
                    </strong>
                  </span>
                  {activeSchedule.retentionFailureCount > 0 && (
                    <span className="text-amber-400">
                      Prior lapses: {activeSchedule.retentionFailureCount}
                    </span>
                  )}
                </div>
              )}

              {errorMsg && (
                <div
                  role="alert"
                  className="p-3.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-xs flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              {loadingPrompt ? (
                <div className="p-6 rounded-lg border border-white/8 bg-[#0B0E14] text-xs text-slate-300 flex items-center gap-2.5">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                  <span>Synthesizing fresh non-trivial recall challenge...</span>
                </div>
              ) : (
                promptData && (
                  <div className="space-y-4">
                    <div className="p-4 rounded-lg border border-white/10 bg-[#0B0E14] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-blue-300">
                          {promptData.format === 'applied_scenario'
                            ? 'Applied Transfer Challenge'
                            : 'Active Recall Prompt'}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            setLoadingPrompt(true);
                            setOutcome(null);
                            try {
                              const fresh = await apiClient.generateReviewPrompt(
                                promptData.scheduleId,
                                format
                              );
                              setPromptData(fresh);
                              setLearnerAnswer('');
                            } finally {
                              setLoadingPrompt(false);
                            }
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-white"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>New Prompt</span>
                        </button>
                      </div>

                      {promptData.scenarioContext && (
                        <p className="text-xs text-slate-300 leading-relaxed pb-2 border-b border-white/8">
                          {promptData.scenarioContext}
                        </p>
                      )}

                      <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-line">
                        {promptData.prompt}
                      </p>

                      <div className="text-[11px] text-slate-400 pt-1">
                        {promptData.antiParrotNote}
                      </div>
                    </div>

                    {!outcome ? (
                      <form onSubmit={handleSubmit} className="space-y-4">
                        <div>
                          <label
                            htmlFor="retention-answer-input"
                            className="block text-xs text-slate-300 mb-1.5"
                          >
                            Your explanation &amp; reasoning from memory
                          </label>
                          <textarea
                            id="retention-answer-input"
                            rows={5}
                            value={learnerAnswer}
                            onChange={(e) => setLearnerAnswer(e.target.value)}
                            placeholder="Explain the mechanism, failure mode, or concrete fix in your own words..."
                            className="w-full rounded-lg bg-[#0B0E14] border border-white/12 p-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                          />
                        </div>

                        <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={assisted}
                            onChange={(e) => setAssisted(e.target.checked)}
                            className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
                          />
                          <span>
                            I referenced notes or documentation during recall
                            (limits promotion &amp; caps interval)
                          </span>
                        </label>

                        <div className="flex items-center justify-end gap-3">
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg border border-white/10 text-xs font-medium text-slate-300 hover:text-white"
                          >
                            Return to Study
                          </button>
                          <button
                            type="submit"
                            disabled={!learnerAnswer.trim() || submitting}
                            className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-medium"
                          >
                            {submitting ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>Evaluating Recall...</span>
                              </>
                            ) : (
                              <span>Submit Recall Check</span>
                            )}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="p-4 rounded-lg border border-white/12 bg-[#0D111A] space-y-3">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {outcome.attempt.passed ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                            ) : (
                              <ShieldAlert className="w-4 h-4 text-amber-400" />
                            )}
                            <span
                              className={`text-sm font-semibold ${
                                outcome.attempt.passed
                                  ? 'text-emerald-300'
                                  : 'text-amber-300'
                              }`}
                            >
                              {outcome.attempt.passed
                                ? 'Retention Verified'
                                : 'Needs Reinforcement'}
                            </span>
                          </div>
                          <span className="font-mono text-sm font-semibold text-white tabular-nums">
                            {outcome.attempt.scorePercent}%
                          </span>
                        </div>

                        <p className="text-xs text-slate-200 leading-relaxed">
                          {outcome.attempt.feedback}
                        </p>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-1">
                          {outcome.attempt.criteriaMet.length > 0 && (
                            <div className="p-2.5 rounded border border-emerald-500/20 bg-emerald-500/[0.04]">
                              <div className="font-medium text-emerald-300 mb-1">
                                Criteria Met
                              </div>
                              <ul className="list-disc pl-4 text-slate-300 space-y-0.5">
                                {outcome.attempt.criteriaMet.map((c, idx) => (
                                  <li key={idx}>{c}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {outcome.attempt.criteriaMissed.length > 0 && (
                            <div className="p-2.5 rounded border border-amber-500/20 bg-amber-500/[0.04]">
                              <div className="font-medium text-amber-300 mb-1">
                                Gaps Identified
                              </div>
                              <ul className="list-disc pl-4 text-slate-300 space-y-0.5">
                                {outcome.attempt.criteriaMissed.map((c, idx) => (
                                  <li key={idx}>{c}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>

                        <div className="p-3 rounded border border-white/8 bg-[#0B0E14] text-xs space-y-1">
                          <div className="text-slate-300">
                            Competency transition:{' '}
                            <strong className="text-white">
                              {COMPETENCY_LABELS[outcome.attempt.previousStatus]}
                            </strong>{' '}
                            -&gt;{' '}
                            <strong className="text-blue-300">
                              {COMPETENCY_LABELS[outcome.attempt.newStatus]}
                            </strong>
                          </div>
                          <div className="text-slate-400">
                            {outcome.attempt.decisionReason}
                          </div>
                          <div className="text-slate-400 pt-1">
                            Next spaced review scheduled in{' '}
                            <strong className="text-slate-200 font-mono">
                              {outcome.attempt.nextIntervalDays} day(s)
                            </strong>
                            . Ordinary recall updates schedule and formative
                            confidence without granting mastery on a single recall.
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                          {onOpenRetentionStudio && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenRetentionStudio();
                              }}
                              className="px-3.5 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-slate-200 text-xs font-medium"
                            >
                              Open Retention Studio
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                          >
                            Done
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
