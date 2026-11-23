import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Lightbulb,
  Loader2,
  PauseCircle,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import type {
  AdaptiveAssessmentSessionPublic,
  PracticeSubmissionPayload,
} from '../../../shared/types';
import {
  ADAPTIVE_ASSESSMENT_TYPE_META,
  computeElapsedSeconds,
  computeRemainingSeconds,
  countAnsweredItemsInDrafts,
  formatDurationClock,
  formatExerciseFormatLabel,
  isDraftSubmissionNonEmpty,
} from '../../utils/adaptiveAssessmentUi';

interface AssessmentRunnerProps {
  session: AdaptiveAssessmentSessionPublic;
  drafts: Record<string, PracticeSubmissionPayload>;
  currentIndex: number;
  selfReportedAssisted: boolean;
  saving: boolean;
  submitting: boolean;
  conflictNotice: string | null;
  lastSavedAt: string | null;
  onChangeDraft: (itemId: string, next: PracticeSubmissionPayload) => void;
  onChangeIndex: (nextIndex: number) => void;
  onChangeSelfReportedAssisted: (value: boolean) => void;
  onSaveProgress: (options?: {
    requestHint?: boolean;
    referenceMaterialViewed?: boolean;
  }) => Promise<void>;
  onSubmitAssessment: () => Promise<void>;
  onAbandonSession: () => Promise<void>;
  onReloadSession: () => Promise<void>;
}

export function AssessmentRunner({
  session,
  drafts,
  currentIndex,
  selfReportedAssisted,
  saving,
  submitting,
  conflictNotice,
  lastSavedAt,
  onChangeDraft,
  onChangeIndex,
  onChangeSelfReportedAssisted,
  onSaveProgress,
  onSubmitAssessment,
  onAbandonSession,
  onReloadSession,
}: AssessmentRunnerProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [showReference, setShowReference] = useState(false);
  const [confirmSubmitUnanswered, setConfirmSubmitUnanswered] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setShowReference(false);
    setConfirmSubmitUnanswered(false);
  }, [currentIndex, session.id]);

  const item = session.items[currentIndex] ?? session.items[0];
  if (!item) {
    return (
      <div className="p-6 rounded-xl border border-white/10 bg-[#111622] text-sm text-slate-400">
        No assessment items found in this session.
      </div>
    );
  }

  const draft = drafts[item.id] ?? {};
  const answeredCount = countAnsweredItemsInDrafts(session, drafts);
  const totalItems = session.items.length;
  const unansweredCount = totalItems - answeredCount;
  const remainingSeconds = computeRemainingSeconds(session.expiresAt, nowMs);
  const elapsedSeconds = computeElapsedSeconds(session.startedAt, nowMs);
  const isTimed = remainingSeconds !== null;
  const isExpiredLocally = isTimed && remainingSeconds <= 0;

  const canNavigateBack =
    session.blueprint.conditions.allowNavigation && currentIndex > 0;
  const canNavigateForward = currentIndex < totalItems - 1;
  const canRequestHint =
    session.blueprint.conditions.hintsPermitted &&
    item.revealedHints.length < item.totalHintsAvailable;

  const handleToggleOption = (optionId: string, multi: boolean) => {
    if (!multi) {
      onChangeDraft(item.id, { ...draft, selectedOptionIds: [optionId] });
      return;
    }
    const existing = draft.selectedOptionIds ?? [];
    const next = existing.includes(optionId)
      ? existing.filter((id) => id !== optionId)
      : [...existing, optionId];
    onChangeDraft(item.id, { ...draft, selectedOptionIds: next });
  };

  const handleSubmitClick = async () => {
    if (unansweredCount > 0 && !confirmSubmitUnanswered) {
      setConfirmSubmitUnanswered(true);
      return;
    }
    setConfirmSubmitUnanswered(false);
    await onSubmitAssessment();
  };

  return (
    <section
      aria-label="Active adaptive assessment"
      data-testid="adaptive-assessment-runner"
      className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8"
    >
      {/* Top Status Bar */}
      <div className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[#0E121B]">
        <div className="min-w-0">
          <div className="text-xs text-blue-400 font-medium">
            {ADAPTIVE_ASSESSMENT_TYPE_META[session.assessmentType].label} ·{' '}
            {session.subject}
          </div>
          <h2 className="font-display text-lg font-bold text-white truncate mt-0.5">
            {session.title}
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs shrink-0">
          <div className="font-mono tabular-nums text-slate-300">
            Answered <span className="text-white font-semibold">{answeredCount}</span> /{' '}
            {totalItems}
          </div>
          <div
            className={`inline-flex items-center gap-1.5 font-mono tabular-nums ${
              isTimed && remainingSeconds !== null && remainingSeconds <= 180
                ? 'text-amber-400'
                : 'text-slate-300'
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>
              {isTimed && remainingSeconds !== null
                ? `${formatDurationClock(remainingSeconds)} left`
                : `${formatDurationClock(elapsedSeconds)} elapsed`}
            </span>
          </div>
        </div>
      </div>

      {/* Conflict Banner */}
      {conflictNotice && (
        <div
          role="alert"
          className="px-5 py-3.5 bg-amber-500/10 border-b border-amber-500/30 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-200"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{conflictNotice}</span>
          </div>
          <button
            type="button"
            onClick={onReloadSession}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-400/40 hover:bg-amber-500/15 text-amber-100 font-medium"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reload Session</span>
          </button>
        </div>
      )}

      {/* Item Stepper */}
      <div className="px-4 sm:px-5 py-3 flex flex-wrap items-center gap-2 bg-[#0B0E14]/60">
        {session.items.map((it, idx) => {
          const isCurrent = idx === currentIndex;
          const isAnswered = isDraftSubmissionNonEmpty(
            it,
            drafts[it.id] ?? session.responses[it.id]?.submission,
            { persistedAnswered: Boolean(session.responses[it.id]?.answered) }
          );
          const lockedBackward =
            !session.blueprint.conditions.allowNavigation && idx < currentIndex;
          return (
            <button
              key={it.id}
              type="button"
              disabled={lockedBackward}
              onClick={() => onChangeIndex(idx)}
              aria-current={isCurrent ? 'step' : undefined}
              className={`h-8 min-w-[2.25rem] px-2.5 rounded-md text-xs font-mono tabular-nums inline-flex items-center justify-center gap-1 border transition-colors ${
                isCurrent
                  ? 'border-blue-500 bg-blue-600/20 text-white font-semibold'
                  : isAnswered
                    ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/15'
                    : 'border-white/10 bg-[#111622] text-slate-400 hover:text-slate-200 hover:border-white/20'
              } disabled:opacity-35 disabled:cursor-not-allowed`}
            >
              <span>{idx + 1}</span>
              {isAnswered && !isCurrent && <Check className="w-3 h-3" />}
            </button>
          );
        })}
      </div>

      {/* Active Item Body */}
      <div className="p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-slate-200 font-medium tabular-nums">
              Item {currentIndex + 1} of {totalItems}
            </span>
            <span>·</span>
            <span>{formatExerciseFormatLabel(item.format)}</span>
            <span>·</span>
            <span>{item.difficulty}</span>
            <span>·</span>
            <span className="font-mono text-blue-300">{item.competencyCode}</span>
          </div>
          <span className="font-mono tabular-nums text-slate-400">
            Weight {item.weight}%
          </span>
        </div>

        <div className="space-y-3">
          <h3 className="font-display text-lg font-semibold text-white">
            {item.title}
          </h3>

          <div className="text-xs text-slate-400">
            Objective: <span className="text-slate-300">{item.objectiveText}</span>
          </div>

          {item.scenarioContext && (
            <div className="p-4 rounded-lg border border-white/8 bg-[#0B0E14] text-sm text-slate-300 leading-relaxed whitespace-pre-wrap">
              {item.scenarioContext}
            </div>
          )}

          <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap max-w-[72ch]">
            {item.prompt}
          </p>

          {item.instructions.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
              {item.instructions.map((inst, i) => (
                <li key={i}>{inst}</li>
              ))}
            </ul>
          )}

          {item.requiresTransferNovelty && item.noveltyNote && (
            <div className="text-xs text-cyan-300/90 border-t border-white/6 pt-2">
              Transfer focus: {item.noveltyNote}
            </div>
          )}
        </div>

        {/* Optional Reference Material */}
        {session.blueprint.conditions.referenceMaterialsPermitted &&
          item.referenceMaterial && (
            <div className="rounded-lg border border-white/10 bg-[#0E121B]">
              <button
                type="button"
                onClick={() => {
                  const next = !showReference;
                  setShowReference(next);
                  if (next) {
                    void onSaveProgress({ referenceMaterialViewed: true });
                  }
                }}
                className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-medium text-slate-200 hover:bg-white/[0.03]"
              >
                <span className="inline-flex items-center gap-2">
                  <BookOpen className="w-3.5 h-3.5 text-blue-400" />
                  <span>Reference Material</span>
                </span>
                <span className="text-slate-400">
                  {showReference ? 'Hide' : 'View'}
                </span>
              </button>
              {showReference && (
                <div className="px-4 pb-4 pt-1 text-xs text-slate-300 whitespace-pre-wrap leading-relaxed border-t border-white/8">
                  {item.referenceMaterial}
                </div>
              )}
            </div>
          )}

        {/* Format-Specific Input */}
        <div className="space-y-2">
          {(item.format === 'multiple_choice' ||
            item.format === 'multiple_select') &&
            item.options && (
              <fieldset className="space-y-2">
                <legend className="text-xs text-slate-400 mb-1">
                  {item.format === 'multiple_select'
                    ? 'Select all options that apply:'
                    : 'Select the best option:'}
                </legend>
                <div className="divide-y divide-white/8 rounded-lg border border-white/10 overflow-hidden">
                  {item.options.map((opt) => {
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
                            item.format === 'multiple_select'
                              ? 'checkbox'
                              : 'radio'
                          }
                          name={`item-${item.id}`}
                          value={opt.id}
                          checked={selected}
                          onChange={() =>
                            handleToggleOption(
                              opt.id,
                              item.format === 'multiple_select'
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

          {item.format === 'numerical' && (
            <div className="space-y-1.5 max-w-sm">
              <label
                htmlFor={`numeric-${item.id}`}
                className="block text-xs text-slate-400"
              >
                Numeric answer{item.numericUnit ? ` (${item.numericUnit})` : ''}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={`numeric-${item.id}`}
                  type="text"
                  inputMode="decimal"
                  value={draft.numericResponse ?? ''}
                  onChange={(e) =>
                    onChangeDraft(item.id, {
                      ...draft,
                      numericResponse: e.target.value,
                    })
                  }
                  placeholder="Enter numeric value..."
                  className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2.5 text-sm font-mono tabular-nums text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
                {item.numericUnit && (
                  <span className="text-xs font-mono text-slate-400 shrink-0">
                    {item.numericUnit}
                  </span>
                )}
              </div>
            </div>
          )}

          {(item.format === 'code_writing' || item.format === 'debugging') && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <label htmlFor={`code-${item.id}`}>
                  Code Solution ({item.codeLanguage ?? 'code'})
                </label>
                <span>
                  {item.codeLanguage === 'javascript' ||
                  item.codeLanguage === 'typescript' ||
                  item.codeLanguage === 'python'
                    ? 'Executed in sandbox if tests exist; otherwise statically reviewed'
                    : 'Statically evaluated (not executed)'}
                </span>
              </div>
              <textarea
                id={`code-${item.id}`}
                rows={10}
                spellCheck={false}
                value={draft.codeResponse ?? ''}
                onChange={(e) =>
                  onChangeDraft(item.id, {
                    ...draft,
                    codeResponse: e.target.value,
                  })
                }
                placeholder="Write or repair your solution here..."
                className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-3 text-xs sm:text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none leading-relaxed"
              />
            </div>
          )}

          {item.format !== 'multiple_choice' &&
            item.format !== 'multiple_select' &&
            item.format !== 'numerical' &&
            item.format !== 'code_writing' &&
            item.format !== 'debugging' && (
              <div className="space-y-1.5">
                <label
                  htmlFor={`written-${item.id}`}
                  className="block text-xs text-slate-400"
                >
                  Your response (show reasoning, invariants, and trade-offs)
                </label>
                <textarea
                  id={`written-${item.id}`}
                  rows={6}
                  value={draft.textResponse ?? ''}
                  onChange={(e) =>
                    onChangeDraft(item.id, {
                      ...draft,
                      textResponse: e.target.value,
                    })
                  }
                  placeholder="Write a clear, structured response..."
                  className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none leading-relaxed"
                />
              </div>
            )}
        </div>

        {/* Permitted Hints Panel */}
        {session.blueprint.conditions.hintsPermitted &&
          item.totalHintsAvailable > 0 && (
            <div className="space-y-2 pt-2 border-t border-white/8">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-slate-400">
                  Hints revealed: {item.revealedHints.length} /{' '}
                  {item.totalHintsAvailable} (using hints marks item as assisted)
                </span>
                {canRequestHint && (
                  <button
                    type="button"
                    disabled={saving || submitting}
                    onClick={() => onSaveProgress({ requestHint: true })}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/35 hover:bg-amber-500/10 text-xs font-medium text-amber-300 disabled:opacity-40"
                  >
                    <Lightbulb className="w-3.5 h-3.5" />
                    <span>Reveal Hint</span>
                  </button>
                )}
              </div>
              {item.revealedHints.length > 0 && (
                <div className="space-y-2">
                  {item.revealedHints.map((hint) => (
                    <div
                      key={hint.level}
                      className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/5 text-xs space-y-1"
                    >
                      <div className="font-medium text-amber-300">
                        Hint {hint.level}: {hint.prompt}
                      </div>
                      <p className="text-slate-300 leading-relaxed">
                        {hint.guidance}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
      </div>

      {/* Inline Unanswered Confirmation */}
      {confirmSubmitUnanswered && (
        <div className="px-5 py-3.5 bg-amber-500/10 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-100">
          <span>
            {unansweredCount} item{unansweredCount === 1 ? '' : 's'} remain
            unanswered and will score 0. Submit anyway?
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmSubmitUnanswered(false)}
              className="px-3 py-1.5 rounded-lg border border-white/15 hover:bg-white/5 text-slate-200"
            >
              Keep Working
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmitClick}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium"
            >
              Confirm Submit
            </button>
          </div>
        </div>
      )}

      {/* Footer Actions */}
      <div className="p-4 sm:p-5 space-y-4 bg-[#0E121B]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={selfReportedAssisted}
              onChange={(e) => onChangeSelfReportedAssisted(e.target.checked)}
              className="accent-blue-500"
            />
            <span>I used external notes or assistance</span>
          </label>

          {lastSavedAt && (
            <span className="text-xs text-slate-400">
              Saved at {new Date(lastSavedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canNavigateBack}
              onClick={() => onChangeIndex(currentIndex - 1)}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-white/12 hover:bg-white/5 disabled:opacity-35 text-xs font-medium text-slate-200"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={!canNavigateForward}
              onClick={() => onChangeIndex(currentIndex + 1)}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-white/12 hover:bg-white/5 disabled:opacity-35 text-xs font-medium text-slate-200"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving || submitting}
              onClick={onAbandonSession}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 hover:bg-white/5 disabled:opacity-40 text-xs font-medium text-slate-300"
            >
              <PauseCircle className="w-3.5 h-3.5" />
              <span>Pause / Exit</span>
            </button>

            <button
              type="button"
              disabled={saving || submitting || isExpiredLocally}
              onClick={() => onSaveProgress()}
              data-testid="save-assessment-progress-btn"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/15 hover:bg-white/5 disabled:opacity-40 text-xs font-medium text-slate-100"
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Save className="w-3.5 h-3.5" />
              )}
              <span>Save Progress</span>
            </button>

            <button
              type="button"
              disabled={submitting || saving || isExpiredLocally}
              onClick={handleSubmitClick}
              data-testid="submit-adaptive-assessment-btn"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs sm:text-sm font-medium whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Evaluating...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Submit Assessment</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
