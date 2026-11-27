import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  Lightbulb,
  Loader2,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  PracticeSubmissionPayload,
  RetentionRevisionActionResponse,
  RetentionRevisionAttemptRecord,
  RetentionRevisionSessionPublic,
} from '../../../shared/types';
import { ApiRequestError, apiClient } from '../../services/apiClient';
import { formatExerciseFormatLabel } from '../../utils/adaptiveAssessmentUi';
import { COMPETENCY_LABELS } from '../../utils/progression';

interface InterleavedRevisionRunnerProps {
  session: RetentionRevisionSessionPublic;
  onSessionUpdated: (session: RetentionRevisionSessionPublic) => void;
  onWorkspaceRefresh: () => Promise<void>;
  onCloseRunner: () => void;
  onLaunchFormalReassessment: (
    learningPathId: string,
    competencyId?: string
  ) => void;
}

const WORKFLOW_LABELS: Record<
  RetentionRevisionSessionPublic['workflowMode'],
  string
> = {
  spaced_practice: 'Spaced Practice Revision',
  interleaved_revision: 'Interleaved Revision Set',
  overdue_review: 'Overdue Recovery Drill',
};

const FOCUS_LABELS: Record<string, string> = {
  spaced_recall: 'Spaced Recall',
  overdue_recovery: 'Overdue Recovery',
  interleaved_mix: 'Interleaved Transfer Mix',
  misconception_guard: 'Misconception Check',
};

export function InterleavedRevisionRunner({
  session,
  onSessionUpdated,
  onWorkspaceRefresh,
  onCloseRunner,
  onLaunchFormalReassessment,
}: InterleavedRevisionRunnerProps) {
  const [activeSlotIndex, setActiveSlotIndex] = useState<number>(
    Math.min(
      session.currentSlotIndex ?? 0,
      Math.max(0, session.slots.length - 1)
    )
  );
  const [drafts, setDrafts] = useState<
    Record<number, PracticeSubmissionPayload>
  >({});
  const [assisted, setAssisted] = useState(false);
  const [busyHint, setBusyHint] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [latestOutcome, setLatestOutcome] = useState<{
    attempt: RetentionRevisionAttemptRecord;
    requiresFormalReassessment: boolean;
  } | null>(null);

  useEffect(() => {
    setActiveSlotIndex(
      Math.min(
        session.currentSlotIndex ?? 0,
        Math.max(0, session.slots.length - 1)
      )
    );
  }, [session.id]);

  const activeSlot = session.slots[activeSlotIndex] ?? session.slots[0];
  if (!activeSlot || !activeSlot.exercise) {
    return (
      <div className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-4">
        <p className="text-sm text-slate-300">
          No revision items were found in this session.
        </p>
        <button
          type="button"
          onClick={onCloseRunner}
          className="px-4 py-2 rounded-lg border border-white/12 text-xs font-medium text-slate-200 hover:bg-white/5"
        >
          Back to Retention Studio
        </button>
      </div>
    );
  }

  const exercise = activeSlot.exercise;
  const isEditableCodeFormat =
    exercise.format === 'code_writing' || exercise.format === 'debugging';
  const draft =
    drafts[activeSlot.slotIndex] ??
    (isEditableCodeFormat
      ? { codeResponse: exercise.starterCode ?? '' }
      : {});
  const slotAttempt =
    latestOutcome && latestOutcome.attempt.slotIndex === activeSlot.slotIndex
      ? latestOutcome.attempt
      : [...session.attempts]
          .reverse()
          .find((a) => a.slotIndex === activeSlot.slotIndex) ?? null;
  const completedSlotsCount = session.slots.filter((s) => s.submitted).length;
  const nextUnsubmittedSlot = session.slots.find((s) => !s.submitted);

  const handleToggleOption = (optionId: string, multi: boolean) => {
    if (!multi) {
      setDrafts((prev) => ({
        ...prev,
        [activeSlot.slotIndex]: { ...draft, selectedOptionIds: [optionId] },
      }));
      return;
    }
    const existing = draft.selectedOptionIds ?? [];
    const next = existing.includes(optionId)
      ? existing.filter((id) => id !== optionId)
      : [...existing, optionId];
    setDrafts((prev) => ({
      ...prev,
      [activeSlot.slotIndex]: { ...draft, selectedOptionIds: next },
    }));
  };

  const handleRequestHint = async (requestWorkedSolution = false) => {
    if (busyHint || submitting || activeSlot.submitted) return;
    setBusyHint(true);
    setErrorMsg(null);
    try {
      const resp: RetentionRevisionActionResponse =
        await apiClient.requestRetentionRevisionHint(session.id, {
          slotIndex: activeSlot.slotIndex,
          requestWorkedSolution,
          expectedVersion: session.version,
          clientRequestId: `ret-hint-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        });
      onSessionUpdated(resp.session);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        const latest = await apiClient
          .getRetentionRevisionSession(session.id)
          .catch(() => null);
        if (latest) onSessionUpdated(latest.session);
      }
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to reveal hint.'
      );
    } finally {
      setBusyHint(false);
    }
  };

  const handleSubmitSlot = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || activeSlot.submitted) return;
    setSubmitting(true);
    setErrorMsg(null);
    const cleanSubmission: PracticeSubmissionPayload =
      exercise.format === 'multiple_choice' ||
      exercise.format === 'multiple_select'
        ? { selectedOptionIds: draft.selectedOptionIds ?? [] }
        : exercise.format === 'numerical'
          ? { numericResponse: draft.numericResponse ?? '' }
          : isEditableCodeFormat
            ? {
                codeResponse: draft.codeResponse ?? '',
                ...(draft.textResponse?.trim()
                  ? { textResponse: draft.textResponse }
                  : {}),
              }
            : { textResponse: draft.textResponse ?? '' };
    try {
      const resp = await apiClient.submitRetentionRevisionAttempt(session.id, {
        slotIndex: activeSlot.slotIndex,
        submission: cleanSubmission,
        assisted,
        expectedVersion: session.version,
        clientRequestId: `ret-sub-${activeSlot.slotIndex}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      });
      onSessionUpdated(resp.session);
      if (resp.attempt) {
        setLatestOutcome({
          attempt: resp.attempt,
          requiresFormalReassessment: Boolean(resp.requiresFormalReassessment),
        });
      }
      setAssisted(false);
      await onWorkspaceRefresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        const latest = await apiClient
          .getRetentionRevisionSession(session.id)
          .catch(() => null);
        if (latest) onSessionUpdated(latest.session);
      }
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to evaluate revision item.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handlePauseSession = async () => {
    if (updatingStatus) return;
    setUpdatingStatus(true);
    setErrorMsg(null);
    try {
      if (session.status === 'active') {
        const resp = await apiClient.updateRetentionRevisionSessionStatus(
          session.id,
          {
            action: 'abandon',
            expectedVersion: session.version,
            clientRequestId: `ret-pause-${Date.now()}`,
          }
        );
        onSessionUpdated(resp.session);
        await onWorkspaceRefresh();
      }
      onCloseRunner();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to pause revision session.'
      );
    } finally {
      setUpdatingStatus(false);
    }
  };

  const hasAnswer =
    Boolean(draft.textResponse?.trim()) ||
    Boolean(draft.numericResponse?.trim()) ||
    Boolean(draft.codeResponse?.trim()) ||
    Boolean(draft.selectedOptionIds && draft.selectedOptionIds.length > 0);

  return (
    <section
      aria-label="Active retention revision runner"
      data-testid="retention-revision-runner"
      className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden"
    >
      {/* Runner Header */}
      <div className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#0E121B]">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="text-blue-300 font-medium">
              Ordinary Revision Exercise
            </span>
            <span aria-hidden="true">·</span>
            <span>{WORKFLOW_LABELS[session.workflowMode]}</span>
            <span aria-hidden="true">·</span>
            <span>{session.subject}</span>
          </div>
          <h2 className="font-display text-lg font-bold text-white truncate">
            {session.title}
          </h2>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-xs font-mono tabular-nums text-slate-300">
            Completed {completedSlotsCount} / {session.slots.length}
          </div>
          <button
            type="button"
            disabled={updatingStatus}
            onClick={handlePauseSession}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{session.status === 'active' ? 'Pause & Exit' : 'Back'}</span>
          </button>
        </div>
      </div>

      {/* Provenance & Mastery Safeguard Notice */}
      <div className="px-5 py-3 bg-[#0B0E14]/70 text-xs text-slate-400 flex flex-wrap items-center justify-between gap-2">
        <span>
          Formative retrieval practice (practice evidence): strengthens retention intervals and updates confidence, without automatically awarding mastery on a single recall.
        </span>
      </div>

      {/* Slot Stepper */}
      <div className="px-5 py-3 flex flex-wrap items-center gap-2 bg-[#0B0E14]/40">
        {session.slots.map((slot) => {
          const isCurrent = slot.slotIndex === activeSlot.slotIndex;
          return (
            <button
              key={slot.slotIndex}
              type="button"
              onClick={() => {
                setActiveSlotIndex(slot.slotIndex);
                setErrorMsg(null);
              }}
              aria-current={isCurrent ? 'step' : undefined}
              className={`h-9 px-3 rounded-lg border text-xs inline-flex items-center gap-2 transition-colors ${
                isCurrent
                  ? 'border-blue-500 bg-blue-600/20 text-white font-semibold'
                  : slot.submitted
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                    : 'border-white/10 bg-[#111622] text-slate-300 hover:border-white/20'
              }`}
            >
              <span className="font-mono tabular-nums">{slot.slotIndex + 1}.</span>
              <span className="font-mono">{slot.competencyCode}</span>
              <span className="text-slate-400 hidden sm:inline">
                {formatExerciseFormatLabel(slot.format)}
              </span>
              {slot.submitted && <Check className="w-3.5 h-3.5" />}
            </button>
          );
        })}
      </div>

      {/* Active Slot Prompt & Controls */}
      <div className="p-5 sm:p-6 space-y-5">
        {errorMsg && (
          <div
            role="alert"
            className="p-3.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-xs flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-blue-300 font-medium">
              {activeSlot.competencyCode}
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-slate-200">{activeSlot.competencyTitle}</span>
            <span aria-hidden="true">·</span>
            <span>{formatExerciseFormatLabel(activeSlot.format)}</span>
            <span aria-hidden="true">·</span>
            <span>{activeSlot.difficulty}</span>
          </div>
          <span className="text-slate-400">
            {FOCUS_LABELS[activeSlot.retrievalFocus] ?? activeSlot.retrievalFocus}
          </span>
        </div>

        {(activeSlot.targetMisconceptionLabel || activeSlot.targetGapTopic) && (
          <div className="text-xs text-amber-300/90">
            Targeted focus:{' '}
            {activeSlot.targetMisconceptionLabel ?? activeSlot.targetGapTopic}
          </div>
        )}

        <div className="space-y-3">
          <h3 className="font-display text-lg font-semibold text-white">
            {exercise.title}
          </h3>

          {exercise.scenarioContext && (
            <div className="p-4 rounded-lg border border-white/8 bg-[#0B0E14] text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
              {exercise.scenarioContext}
            </div>
          )}

          <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap max-w-[72ch]">
            {exercise.prompt}
          </p>

          {!isEditableCodeFormat && exercise.starterCode && (
            <pre className="p-4 rounded-lg border border-white/10 bg-[#0B0E14] text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
              <code>{exercise.starterCode}</code>
            </pre>
          )}

          {exercise.instructions.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
              {exercise.instructions.map((inst, idx) => (
                <li key={idx}>{inst}</li>
              ))}
            </ul>
          )}

          {exercise.noveltyNote && (
            <p className="text-xs text-slate-400">{exercise.noveltyNote}</p>
          )}
        </div>

        {/* Submission Form (when unsubmitted) */}
        {!slotAttempt ? (
          <form onSubmit={handleSubmitSlot} className="space-y-5">
            {(exercise.format === 'multiple_choice' ||
              exercise.format === 'multiple_select') &&
              exercise.options && (
                <fieldset className="space-y-2">
                  <legend className="text-xs text-slate-400 mb-1">
                    {exercise.format === 'multiple_select'
                      ? 'Select all options that apply:'
                      : 'Select the best answer from memory:'}
                  </legend>
                  <div className="divide-y divide-white/8 rounded-lg border border-white/10 overflow-hidden">
                    {exercise.options.map((opt) => {
                      const selected = (draft.selectedOptionIds ?? []).includes(
                        opt.id
                      );
                      return (
                        <label
                          key={opt.id}
                          className={`flex items-start gap-3 p-3.5 cursor-pointer text-sm transition-colors ${
                            selected
                              ? 'bg-blue-600/15 text-white'
                              : 'bg-[#0B0E14] text-slate-200 hover:bg-white/[0.03]'
                          }`}
                        >
                          <input
                            type={
                              exercise.format === 'multiple_select'
                                ? 'checkbox'
                                : 'radio'
                            }
                            name={`rev-slot-${activeSlot.slotIndex}`}
                            value={opt.id}
                            checked={selected}
                            onChange={() =>
                              handleToggleOption(
                                opt.id,
                                exercise.format === 'multiple_select'
                              )
                            }
                            className="mt-1 accent-blue-500"
                          />
                          <span className="min-w-0">
                            <span className="font-mono text-xs text-slate-400 mr-2">
                              {opt.id}.
                            </span>
                            <span>{opt.label}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              )}

            {exercise.format === 'numerical' && (
              <div className="space-y-1.5 max-w-sm">
                <label
                  htmlFor={`rev-num-${activeSlot.slotIndex}`}
                  className="block text-xs text-slate-400"
                >
                  Numeric answer
                  {exercise.numericUnit ? ` (${exercise.numericUnit})` : ''}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id={`rev-num-${activeSlot.slotIndex}`}
                    type="text"
                    inputMode="decimal"
                    value={draft.numericResponse ?? ''}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [activeSlot.slotIndex]: {
                          ...draft,
                          numericResponse: e.target.value,
                        },
                      }))
                    }
                    placeholder="Enter numeric value..."
                    className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2.5 text-sm font-mono tabular-nums text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                  {exercise.numericUnit && (
                    <span className="text-xs font-mono text-slate-400 shrink-0">
                      {exercise.numericUnit}
                    </span>
                  )}
                </div>
              </div>
            )}

            {(exercise.format === 'code_writing' ||
              exercise.format === 'debugging') && (
              <div className="space-y-1.5">
                <label
                  htmlFor={`rev-code-${activeSlot.slotIndex}`}
                  className="block text-xs text-slate-400"
                >
                  Code Solution ({exercise.codeLanguage ?? 'code'})
                </label>
                <textarea
                  id={`rev-code-${activeSlot.slotIndex}`}
                  rows={8}
                  spellCheck={false}
                  value={draft.codeResponse ?? ''}
                  onChange={(e) =>
                    setDrafts((prev) => ({
                      ...prev,
                      [activeSlot.slotIndex]: {
                        ...draft,
                        codeResponse: e.target.value,
                      },
                    }))
                  }
                  placeholder="Write or repair your solution from memory..."
                  className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-3 text-xs sm:text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none leading-relaxed"
                />
              </div>
            )}

            {exercise.format !== 'multiple_choice' &&
              exercise.format !== 'multiple_select' &&
              exercise.format !== 'numerical' &&
              exercise.format !== 'code_writing' &&
              exercise.format !== 'debugging' && (
                <div className="space-y-1.5">
                  <label
                    htmlFor={`rev-text-${activeSlot.slotIndex}`}
                    className="block text-xs text-slate-400"
                  >
                    Your recall response (explain the mechanism and edge cases)
                  </label>
                  <textarea
                    id={`rev-text-${activeSlot.slotIndex}`}
                    rows={5}
                    value={draft.textResponse ?? ''}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [activeSlot.slotIndex]: {
                          ...draft,
                          textResponse: e.target.value,
                        },
                      }))
                    }
                    placeholder="Recall the core concept, trade-off, or solution steps in your own words..."
                    className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none leading-relaxed"
                  />
                </div>
              )}

            {/* Progressive Hints & Worked Solution Controls */}
            <div className="pt-3 border-t border-white/8 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-400 tabular-nums">
                  Hints revealed: {exercise.revealedHints.length} /{' '}
                  {exercise.totalHintsAvailable} (revealing hints marks attempt assisted)
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {exercise.revealedHints.length <
                    exercise.totalHintsAvailable && (
                    <button
                      type="button"
                      disabled={busyHint || submitting}
                      onClick={() => handleRequestHint(false)}
                      data-testid="retention-reveal-hint-btn"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/35 hover:bg-amber-500/10 text-xs font-medium text-amber-300 disabled:opacity-40"
                    >
                      <Lightbulb className="w-3.5 h-3.5" />
                      <span>Reveal Hint</span>
                    </button>
                  )}
                  {!exercise.workedSolutionRevealed && (
                    <button
                      type="button"
                      disabled={busyHint || submitting}
                      onClick={() => handleRequestHint(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-300 disabled:opacity-40"
                    >
                      <BookOpen className="w-3.5 h-3.5" />
                      <span>Reveal Worked Solution</span>
                    </button>
                  )}
                </div>
              </div>

              {exercise.revealedHints.length > 0 && (
                <div className="space-y-2">
                  {exercise.revealedHints.map((hint) => (
                    <div
                      key={hint.level}
                      className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/5 text-xs space-y-1"
                    >
                      <div className="font-medium text-amber-300">
                        Hint {hint.level}: {hint.prompt}
                      </div>
                      <p className="text-slate-300">{hint.guidance}</p>
                    </div>
                  ))}
                </div>
              )}

              {exercise.workedSolutionRevealed && exercise.workedSolution && (
                <div className="p-3.5 rounded-lg border border-white/12 bg-[#0B0E14] text-xs space-y-1.5">
                  <div className="font-semibold text-slate-200">
                    Worked Reference Solution (caps confidence if submitted now)
                  </div>
                  <p className="text-slate-300 whitespace-pre-wrap">
                    {exercise.workedSolution.referenceSolution}
                  </p>
                  <p className="text-slate-400">
                    {exercise.workedSolution.explanation}
                  </p>
                </div>
              )}
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={assisted}
                  onChange={(e) => setAssisted(e.target.checked)}
                  className="rounded border-white/20 bg-[#0B0E14] text-blue-600 focus:ring-blue-500"
                />
                <span>I checked notes or external references during recall</span>
              </label>

              <button
                type="submit"
                disabled={!hasAnswer || submitting || session.status !== 'active'}
                data-testid="submit-retention-slot-btn"
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs sm:text-sm font-medium whitespace-nowrap"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Evaluating Recall...</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="w-4 h-4" />
                    <span>Submit Revision Item</span>
                  </>
                )}
              </button>
            </div>
          </form>
        ) : (
          /* Evaluation Feedback View */
          <div
            data-testid="retention-slot-feedback"
            className="p-5 rounded-xl border border-white/10 bg-[#0B0E14] space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                {slotAttempt.evaluation.passed ? (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                ) : (
                  <ShieldAlert className="w-5 h-5 text-amber-400" />
                )}
                <span
                  className={`text-base font-semibold ${
                    slotAttempt.evaluation.passed
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                  }`}
                >
                  {slotAttempt.evaluation.passed
                    ? 'Recall Verified'
                    : 'Needs Further Reinforcement'}
                </span>
                <span className="text-xs text-slate-400">
                  · {slotAttempt.assisted ? 'Assisted' : 'Independent'}
                </span>
              </div>

              <span className="font-mono text-lg font-bold text-white tabular-nums">
                {slotAttempt.evaluation.scorePercent}%
              </span>
            </div>

            <p className="text-sm text-slate-200 leading-relaxed">
              {slotAttempt.evaluation.feedbackSummary}
            </p>

            {slotAttempt.evaluation.criterionResults.length > 0 && (
              <div className="space-y-1.5 text-xs">
                <div className="font-medium text-slate-300">Rubric Breakdown</div>
                <div className="divide-y divide-white/8 rounded-lg border border-white/8 overflow-hidden">
                  {slotAttempt.evaluation.criterionResults.map((crit) => (
                    <div
                      key={crit.criterionId}
                      className="p-2.5 flex items-start justify-between gap-3 bg-[#111622]"
                    >
                      <div className="space-y-0.5">
                        <div className="text-slate-200">{crit.description}</div>
                        <div className="text-slate-400">{crit.feedback}</div>
                      </div>
                      <span
                        className={`font-mono tabular-nums shrink-0 ${
                          crit.met === 'full'
                            ? 'text-emerald-400'
                            : crit.met === 'partial'
                              ? 'text-blue-300'
                              : 'text-amber-400'
                        }`}
                      >
                        {crit.scorePercent}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="p-3.5 rounded-lg border border-white/8 bg-[#111622] text-xs space-y-1.5">
              <div className="text-slate-200">
                Competency status:{' '}
                <strong className="text-white">
                  {COMPETENCY_LABELS[slotAttempt.previousStatus]}
                </strong>{' '}
                -&gt;{' '}
                <strong className="text-blue-300">
                  {COMPETENCY_LABELS[slotAttempt.newStatus]}
                </strong>
              </div>
              <div className="text-slate-400">{slotAttempt.evidenceNote}</div>
              {slotAttempt.scheduleUpdated &&
                typeof slotAttempt.nextIntervalDays === 'number' && (
                  <div className="text-slate-300 tabular-nums">
                    Next spaced review interval:{' '}
                    <strong className="font-mono text-white">
                      {slotAttempt.nextIntervalDays} day(s)
                    </strong>
                  </div>
                )}
              <div className="text-slate-400">
                Single recall safeguard: A single successful recall cannot grant
                mastery automatically without repeated independent and transfer
                verification.
              </div>
            </div>

            {latestOutcome?.requiresFormalReassessment && (
              <div className="p-3.5 rounded-lg border border-amber-500/30 bg-amber-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="text-amber-100">
                  This competency still needs formal retention reassessment to
                  clear stale or multi-lapse evidence.
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onLaunchFormalReassessment(
                      session.learningPathId,
                      activeSlot.competencyId
                    )
                  }
                  className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium whitespace-nowrap shrink-0"
                >
                  Launch Formal Reassessment
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
              {nextUnsubmittedSlot ? (
                <button
                  type="button"
                  onClick={() => {
                    setActiveSlotIndex(nextUnsubmittedSlot.slotIndex);
                    setLatestOutcome(null);
                  }}
                  data-testid="next-retention-slot-btn"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                >
                  <span>
                    Next Slot ({nextUnsubmittedSlot.competencyCode})
                  </span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onCloseRunner}
                  data-testid="finish-retention-session-btn"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Complete &amp; Return to Retention Studio</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
