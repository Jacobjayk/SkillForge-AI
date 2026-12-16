import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Eye,
  HelpCircle,
  Info,
  Lightbulb,
  Loader2,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Send,
  Sparkles,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type {
  Competency,
  PracticeAttemptRecord,
  PracticeMode,
  PracticeSessionPublic,
  PracticeSubmissionPayload,
} from '../../../shared/types';
import {
  formatPracticeAssistanceLabel,
  formatPracticeFormatLabel,
  formatPracticeModeLabel,
  formatPracticeOutcomeLabel,
  formatPracticeSessionMetadata,
  formatVerificationMethodLabel,
  getPracticeActionState,
  isCodePracticeFormat,
  isObjectivePracticeFormat,
} from '../../utils/adaptivePracticeUi';
import { CodeBlock } from '../common/CodeBlock';
import { renderInline } from '../common/RichText';

export type PracticeBusyAction =
  | 'start'
  | 'submit'
  | 'hint'
  | 'worked_solution'
  | 'next'
  | 'status'
  | null;

interface AdaptivePracticePanelProps {
  lessonTitle: string;
  moduleCompetencies: Competency[];
  selectedCompetencyId?: string;
  onChangeCompetencyId?: (competencyId: string) => void;
  session: PracticeSessionPublic | null;
  availableSessions: PracticeSessionPublic[];
  initialLoading: boolean;
  busyAction: PracticeBusyAction;
  error: string | null;
  conflictError: boolean;
  onStartSession: (params: {
    preferredMode?: PracticeMode;
    forceNew?: boolean;
  }) => void;
  onSelectSession: (session: PracticeSessionPublic) => void;
  onSubmitAnswer: (payload: PracticeSubmissionPayload) => Promise<boolean>;
  onRequestHint: (requestWorkedSolution?: boolean) => void;
  onNextExercise: (preferredMode?: PracticeMode) => void;
  onUpdateStatus: (action: 'complete' | 'abandon' | 'resume') => void;
  onReloadSession: () => void;
  onDismissError: () => void;
}

const MODE_OPTIONS: { value: '' | PracticeMode; label: string }[] = [
  { value: '', label: 'Recommended Mode (Adaptive)' },
  { value: 'foundational', label: 'Foundational Prerequisite' },
  { value: 'guided', label: 'Guided Scaffolded' },
  { value: 'application', label: 'Applied Practice' },
  { value: 'misconception_targeted', label: 'Misconception Check' },
  { value: 'transfer', label: 'Novel Transfer' },
  { value: 'challenge', label: 'Advanced Challenge' },
  { value: 'retention', label: 'Retention Recall' },
];

export function AdaptivePracticePanel({
  lessonTitle,
  moduleCompetencies,
  selectedCompetencyId,
  onChangeCompetencyId,
  session,
  availableSessions,
  initialLoading,
  busyAction,
  error,
  conflictError,
  onStartSession,
  onSelectSession,
  onSubmitAnswer,
  onRequestHint,
  onNextExercise,
  onUpdateStatus,
  onReloadSession,
  onDismissError,
}: AdaptivePracticePanelProps) {
  const [preferredMode, setPreferredMode] = useState<'' | PracticeMode>('');
  const [selectedOptionIds, setSelectedOptionIds] = useState<string[]>([]);
  const [numericDraft, setNumericDraft] = useState('');
  const [textDraft, setTextDraft] = useState('');
  const [codeDraft, setCodeDraft] = useState('');
  const [commandDraft, setCommandDraft] = useState('');
  const [orderedItemIds, setOrderedItemIds] = useState<string[]>([]);
  const [selectedHistoryAttemptId, setSelectedHistoryAttemptId] = useState<
    string | null
  >(null);

  const exercise = session?.currentExercise ?? null;
  const actions = getPracticeActionState(session);
  const busy = busyAction !== null;
  const metadataParts = session ? formatPracticeSessionMetadata(session) : [];

  useEffect(() => {
    setSelectedOptionIds([]);
    setNumericDraft('');
    setTextDraft('');
    setCodeDraft(exercise?.starterCode ?? '');
    setCommandDraft(exercise?.starterCommand ?? '');
    setOrderedItemIds((exercise?.sequenceItems ?? []).map((i) => i.id));
    setSelectedHistoryAttemptId(null);
  }, [session?.id, exercise?.id]);

  const currentAttempt: PracticeAttemptRecord | null =
    session && exercise && session.currentExerciseSubmitted
      ? [...session.attempts]
          .reverse()
          .find((a) => a.exerciseId === exercise.id) ??
        session.attempts[session.attempts.length - 1] ??
        null
      : null;

  const viewedHistoryAttempt: PracticeAttemptRecord | null =
    session && selectedHistoryAttemptId
      ? session.attempts.find((a) => a.id === selectedHistoryAttemptId) ?? null
      : null;

  const activeFeedbackAttempt = viewedHistoryAttempt ?? currentAttempt;

  const canSubmitDraft = (() => {
    if (!exercise || !actions.canSubmit || busy) return false;
    if (isObjectivePracticeFormat(exercise.format)) {
      return selectedOptionIds.length > 0;
    }
    if (exercise.format === 'sequence') {
      return orderedItemIds.length === (exercise.sequenceItems?.length ?? 0) && orderedItemIds.length > 0;
    }
    if (exercise.format === 'terminal_command') {
      return commandDraft.trim().length > 0;
    }
    if (exercise.format === 'numerical') {
      return numericDraft.trim().length > 0;
    }
    if (isCodePracticeFormat(exercise.format)) {
      return codeDraft.trim().length > 0;
    }
    return textDraft.trim().length > 0;
  })();

  const handleToggleOption = (optionId: string) => {
    if (!exercise || !actions.canSubmit || busy) return;
    if (exercise.format === 'multiple_choice') {
      setSelectedOptionIds([optionId]);
      return;
    }
    setSelectedOptionIds((prev) =>
      prev.includes(optionId)
        ? prev.filter((id) => id !== optionId)
        : [...prev, optionId]
    );
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!exercise || !canSubmitDraft) return;

    const payload: PracticeSubmissionPayload = {};
    if (isObjectivePracticeFormat(exercise.format)) {
      payload.selectedOptionIds = selectedOptionIds;
      if (textDraft.trim().length > 0) {
        payload.textResponse = textDraft.trim();
      }
    } else if (exercise.format === 'sequence') {
      payload.orderedItemIds = orderedItemIds;
    } else if (exercise.format === 'terminal_command') {
      payload.commandResponse = commandDraft.trim();
    } else if (exercise.format === 'numerical') {
      payload.numericResponse = numericDraft.trim();
      if (textDraft.trim().length > 0) {
        payload.textResponse = textDraft.trim();
      }
    } else if (isCodePracticeFormat(exercise.format)) {
      payload.codeResponse = codeDraft;
      if (textDraft.trim().length > 0) {
        payload.textResponse = textDraft.trim();
      }
    } else {
      payload.textResponse = textDraft.trim();
    }

    await onSubmitAnswer(payload);
  };

  const renderOutcomeHeader = (attempt: PracticeAttemptRecord) => {
    const { outcome, scorePercent } = attempt.evaluation;
    const isGood = outcome === 'correct';
    const isPartial = outcome === 'partially_correct';
    const isAmbiguous = outcome === 'ambiguous';

    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          {isGood ? (
            <CheckCircle2
              className="w-4 h-4 text-emerald-400 shrink-0"
              aria-hidden="true"
            />
          ) : isPartial ? (
            <Info
              className="w-4 h-4 text-amber-400 shrink-0"
              aria-hidden="true"
            />
          ) : isAmbiguous ? (
            <HelpCircle
              className="w-4 h-4 text-blue-400 shrink-0"
              aria-hidden="true"
            />
          ) : (
            <XCircle
              className="w-4 h-4 text-red-400 shrink-0"
              aria-hidden="true"
            />
          )}
          <span
            className={
              isGood
                ? 'text-emerald-200'
                : isPartial
                  ? 'text-amber-200'
                  : isAmbiguous
                    ? 'text-blue-200'
                    : 'text-red-200'
            }
          >
            {formatPracticeOutcomeLabel(outcome)}
          </span>
          <span className="text-slate-500" aria-hidden="true">
            ·
          </span>
          <span className="font-mono tabular-nums text-white">
            {scorePercent}%
          </span>
        </div>

        <div className="text-xs text-slate-400">
          {formatVerificationMethodLabel(attempt.evaluation.verificationMethod)}
        </div>
      </div>
    );
  };

  const renderFeedbackCard = (attempt: PracticeAttemptRecord) => {
    const ev = attempt.evaluation;
    const borderTone =
      ev.outcome === 'correct'
        ? 'border-emerald-500/30'
        : ev.outcome === 'partially_correct'
          ? 'border-amber-500/30'
          : ev.outcome === 'ambiguous'
            ? 'border-blue-500/30'
            : 'border-red-500/30';

    return (
      <div
        aria-label="Practice evaluation feedback"
        className={`p-4 rounded-lg border ${borderTone} bg-[#0B0E14] space-y-4`}
      >
        {renderOutcomeHeader(attempt)}

        <p className="text-sm text-slate-200 leading-relaxed max-w-[68ch]">
          {renderInline(ev.feedbackSummary)}
        </p>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
          <span>
            Assistance: {formatPracticeAssistanceLabel(attempt.assistanceLevel)}
          </span>
          <span aria-hidden="true">·</span>
          <span>{attempt.evidenceReason}</span>
        </div>

        {ev.uncertaintyNote && (
          <div className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] flex items-start gap-2 text-xs text-amber-100">
            <AlertTriangle
              className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <span className="leading-relaxed">{ev.uncertaintyNote}</span>
          </div>
        )}

        {ev.sandboxSummary && (
          <div className="p-3.5 rounded-lg border border-white/10 bg-[#111622] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 font-medium text-slate-200">
                <Terminal
                  className="w-3.5 h-3.5 text-blue-400 shrink-0"
                  aria-hidden="true"
                />
                <span>
                  Sandbox Execution ({ev.sandboxSummary.language})
                </span>
              </div>
              <span className="font-mono tabular-nums text-slate-300">
                {ev.sandboxSummary.passedTests}/{ev.sandboxSummary.totalTests}{' '}
                tests passed · {ev.sandboxSummary.durationMs} ms
              </span>
            </div>
            <p className="text-xs text-slate-400">{ev.sandboxSummary.note}</p>
            {ev.sandboxSummary.stdout && (
              <pre className="p-2.5 rounded bg-[#0B0E14] border border-white/8 text-[11px] font-mono text-slate-300 overflow-x-auto whitespace-pre-wrap break-words">
                {ev.sandboxSummary.stdout}
              </pre>
            )}
            {ev.sandboxSummary.stderr && (
              <pre className="p-2.5 rounded bg-[#0B0E14] border border-red-500/20 text-[11px] font-mono text-red-200 overflow-x-auto whitespace-pre-wrap break-words">
                {ev.sandboxSummary.stderr}
              </pre>
            )}
          </div>
        )}

        {ev.criterionResults.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-200">
              Rubric Breakdown
            </div>
            <div className="divide-y divide-white/8 rounded-lg border border-white/8 bg-[#111622]">
              {ev.criterionResults.map((c) => (
                <div
                  key={c.criterionId}
                  className="p-3 flex flex-col sm:flex-row sm:items-start justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-medium text-slate-100">
                      {c.description}
                    </div>
                    <div className="text-slate-400 leading-relaxed">
                      {c.feedback}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono tabular-nums">
                    <span
                      className={
                        c.met === 'full'
                          ? 'text-emerald-300'
                          : c.met === 'partial'
                            ? 'text-amber-300'
                            : 'text-red-300'
                      }
                    >
                      {c.met === 'full'
                        ? 'Met'
                        : c.met === 'partial'
                          ? 'Partial'
                          : 'Missed'}
                    </span>
                    <span className="text-slate-400">{c.scorePercent}%</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {ev.reasoningGaps.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-amber-200">
              Reasoning Gaps to Close
            </div>
            <ul className="list-disc pl-5 space-y-1 text-xs text-slate-300 max-w-[68ch]">
              {ev.reasoningGaps.map((gap, idx) => (
                <li key={idx}>{renderInline(gap)}</li>
              ))}
            </ul>
          </div>
        )}

        {ev.detectedMisconceptions.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-amber-200">
              Detected Misconceptions
            </div>
            <ul className="list-disc pl-5 space-y-1 text-xs text-slate-300 max-w-[68ch]">
              {ev.detectedMisconceptions.map((m) => (
                <li key={m.label}>
                  <span className="font-medium text-slate-100">{m.label}:</span>{' '}
                  {m.description}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="pt-3 border-t border-white/10 space-y-3">
          <div className="space-y-1.5">
            <div className="text-xs font-semibold text-slate-200">
              Reference Solution
            </div>
            {isCodePracticeFormat(attempt.format) ? (
              <CodeBlock
                title="Reference Implementation"
                language={exercise?.codeLanguage ?? 'text'}
                code={ev.referenceSolution}
              />
            ) : (
              <div className="p-3 rounded-lg border border-white/8 bg-[#111622] text-xs text-slate-200 leading-relaxed whitespace-pre-wrap max-w-[68ch]">
                {ev.referenceSolution}
              </div>
            )}
          </div>

          <div className="space-y-1 max-w-[68ch]">
            <div className="text-xs font-semibold text-slate-200">
              Explanation
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              {renderInline(ev.explanation)}
            </p>
          </div>

          {ev.suggestedNextSteps.length > 0 && (
            <div className="space-y-1 max-w-[68ch]">
              <div className="text-xs font-semibold text-blue-300">
                Suggested Next Steps
              </div>
              <ul className="list-disc pl-5 space-y-1 text-xs text-slate-300">
                {ev.suggestedNextSteps.map((step, idx) => (
                  <li key={idx}>{renderInline(step)}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label="Adaptive Practice"
      className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <ClipboardCheck
              className="w-3.5 h-3.5 text-blue-400 shrink-0"
              aria-hidden="true"
            />
            <span className="font-semibold text-slate-100">
              Adaptive Practice Engine
            </span>
            {!session && moduleCompetencies.length === 1 && (
              <span>
                <span className="mr-2" aria-hidden="true">
                  ·
                </span>
                {moduleCompetencies[0].code} {moduleCompetencies[0].title}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 max-w-[74ch]">
            Targeted exercises for <span className="text-slate-200">{lessonTitle}</span> calibrated to your current mastery, misconceptions, and retention state.
          </p>
        </div>

        {session && (
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {actions.canComplete && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUpdateStatus('complete')}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-600/15 hover:bg-emerald-600/25 disabled:opacity-50 text-xs font-medium text-emerald-200 whitespace-nowrap shrink-0 transition-colors"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Complete Session</span>
              </button>
            )}
            {actions.canPause && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUpdateStatus('abandon')}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
              >
                <PauseCircle className="w-3.5 h-3.5 text-slate-400" />
                <span>Pause</span>
              </button>
            )}
            {actions.canResume && (
              <button
                type="button"
                disabled={busy}
                onClick={() => onUpdateStatus('resume')}
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
              >
                <PlayCircle className="w-3.5 h-3.5" />
                <span>Resume</span>
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onStartSession({
                  preferredMode: preferredMode || undefined,
                  forceNew: true,
                })
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5 text-slate-300" />
              <span>New Session</span>
            </button>
          </div>
        )}
      </div>

      {/* Initial Loading State */}
      {initialLoading && !session && (
        <div className="p-3.5 rounded-lg border border-white/10 bg-[#0B0E14] flex items-center gap-2.5 text-xs text-slate-300">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400 shrink-0" />
          <span>Loading adaptive practice sessions...</span>
        </div>
      )}

      {/* Error / Conflict Banner */}
      {error && (
        <div
          role="alert"
          className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-200"
        >
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-red-100">
              {conflictError
                ? 'Practice session changed in another request'
                : 'Adaptive practice request could not complete'}
            </div>
            <div className="break-words">{error}</div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {conflictError && (
              <button
                type="button"
                onClick={onReloadSession}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-400/30 hover:bg-red-500/15 text-xs font-medium text-red-100 whitespace-nowrap shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reload Latest</span>
              </button>
            )}
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss adaptive practice error"
              className="p-1.5 rounded hover:bg-red-500/15 text-red-200 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Start Practice View when no session is loaded */}
      {!session && !initialLoading && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-col sm:flex-row gap-2.5">
            {moduleCompetencies.length > 1 && onChangeCompetencyId && (
              <div className="sm:w-64 shrink-0">
                <label htmlFor="practice-competency-select" className="sr-only">
                  Target competency for adaptive practice
                </label>
                <select
                  id="practice-competency-select"
                  value={selectedCompetencyId ?? moduleCompetencies[0].id}
                  onChange={(e) => onChangeCompetencyId(e.target.value)}
                  disabled={busy}
                  className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
                >
                  {moduleCompetencies.map((comp) => (
                    <option key={comp.id} value={comp.id}>
                      {comp.code} — {comp.title}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex-1 min-w-0">
              <label htmlFor="practice-mode-select" className="sr-only">
                Practice mode preference
              </label>
              <select
                id="practice-mode-select"
                value={preferredMode}
                onChange={(e) =>
                  setPreferredMode(e.target.value as '' | PracticeMode)
                }
                disabled={busy}
                className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                {MODE_OPTIONS.map((opt) => (
                  <option key={opt.value || 'auto'} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onStartSession({
                  preferredMode: preferredMode || undefined,
                  forceNew: false,
                })
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
            >
              {busyAction === 'start' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>Start Adaptive Practice</span>
            </button>
          </div>

          {availableSessions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>Previous practice sessions:</span>
              {availableSessions.slice(0, 3).map((prev) => (
                <button
                  key={prev.id}
                  type="button"
                  onClick={() => onSelectSession(prev)}
                  className="px-2.5 py-1 rounded border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] text-xs text-slate-200 whitespace-nowrap"
                >
                  {prev.competencyCode} · {prev.status} · {prev.attempts.length}{' '}
                  attempt{prev.attempts.length === 1 ? '' : 's'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Active / Loaded Practice Session */}
      {session && (
        <div className="pt-4 border-t border-white/10 space-y-4">
          {/* Metadata Row & Session Switcher */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
              {metadataParts.map((part, idx) => (
                <span key={`${part}-${idx}`} className="inline-flex items-center gap-2">
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span
                    className={
                      idx === 1
                        ? 'font-semibold text-blue-300'
                        : idx === 0
                          ? 'font-medium text-slate-200'
                          : 'text-slate-400'
                    }
                  >
                    {part}
                  </span>
                </span>
              ))}
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-400 shrink-0">
              <span className="font-mono tabular-nums">
                {session.attempts.length} completed
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  session.currentAssistanceLevel === 'independent'
                    ? 'text-emerald-300'
                    : session.currentAssistanceLevel === 'worked_solution'
                      ? 'text-amber-300'
                      : 'text-blue-300'
                }
              >
                {formatPracticeAssistanceLabel(session.currentAssistanceLevel)}
              </span>
            </div>
          </div>

          {availableSessions.length > 1 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <label htmlFor="practice-history-session-select">Session:</label>
              <select
                id="practice-history-session-select"
                value={session.id}
                onChange={(e) => {
                  const picked = availableSessions.find(
                    (s) => s.id === e.target.value
                  );
                  if (picked) onSelectSession(picked);
                }}
                disabled={busy}
                className="rounded-lg bg-[#0B0E14] border border-white/12 px-2.5 py-1.5 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                {availableSessions.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.competencyCode} · {formatPracticeModeLabel(s.currentMode)}{' '}
                    · {s.status} ({s.attempts.length} attempts)
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Busy Status Banner */}
          {busy && (
            <div
              role="status"
              aria-live="polite"
              className="p-3.5 rounded-lg border border-blue-500/25 bg-blue-500/[0.06] flex items-center gap-2.5 text-xs text-blue-100"
            >
              <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
              <span>
                {busyAction === 'start' &&
                  'Selecting and generating a tailored practice exercise...'}
                {busyAction === 'submit' &&
                  'Evaluating your response and updating your practice record...'}
                {busyAction === 'hint' &&
                  'Revealing the next progressive hint...'}
                {busyAction === 'worked_solution' &&
                  'Revealing the full worked solution (formative review only)...'}
                {busyAction === 'next' &&
                  'Adapting difficulty and generating the next recommended exercise...'}
                {busyAction === 'status' && 'Updating practice session status...'}
              </span>
            </div>
          )}

          {/* Current Exercise Card */}
          {exercise && (
            <div className="p-4 rounded-lg border border-white/10 bg-[#0B0E14] space-y-4">
              <div className="space-y-1.5">
                <div className="text-xs text-slate-400">
                  Why this exercise: {exercise.selectionRationale}
                </div>
                <h3 className="font-display text-base font-semibold text-white">
                  {exercise.title}
                </h3>
                {exercise.noveltyNote && (
                  <div className="text-xs text-blue-300">
                    Transfer focus: {exercise.noveltyNote}
                  </div>
                )}
              </div>

              {exercise.scenarioContext && (
                <div className="p-3.5 rounded-lg border border-white/8 bg-[#111622] text-xs text-slate-300 leading-relaxed whitespace-pre-wrap max-w-[68ch]">
                  {exercise.scenarioContext}
                </div>
              )}

              <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap max-w-[68ch]">
                {renderInline(exercise.prompt)}
              </p>

              {exercise.instructions.length > 0 && (
                <ul className="list-disc pl-5 space-y-1 text-xs text-slate-300 max-w-[68ch]">
                  {exercise.instructions.map((inst, idx) => (
                    <li key={idx}>{renderInline(inst)}</li>
                  ))}
                </ul>
              )}

              {/* Revealed Progressive Hints */}
              {exercise.revealedHints.length > 0 && (
                <div className="space-y-2 pt-1">
                  <div className="text-xs font-semibold text-blue-200">
                    Progressive Hints ({exercise.revealedHints.length}/
                    {exercise.totalHintsAvailable})
                  </div>
                  {exercise.revealedHints.map((hint) => (
                    <div
                      key={hint.level}
                      className="p-3 rounded-lg border border-blue-500/25 bg-blue-500/[0.06] space-y-1 text-xs"
                    >
                      <div className="font-semibold text-blue-200">
                        Hint {hint.level} ·{' '}
                        {hint.assistanceLevel === 'small_hint'
                          ? 'Small hint'
                          : 'Substantial assistance (caps mastery credit)'}
                      </div>
                      <p className="text-slate-200 leading-relaxed">
                        {hint.guidance}
                      </p>
                      {hint.prompt && (
                        <p className="text-blue-200/90 italic">{hint.prompt}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Worked Solution Notice when revealed before submission */}
              {exercise.workedSolutionRevealed && exercise.workedSolution && (
                <div className="p-3.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] space-y-2.5 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-amber-200">
                    <Lightbulb
                      className="w-4 h-4 text-amber-400 shrink-0"
                      aria-hidden="true"
                    />
                    <span>
                      Worked Solution Revealed · Formative Only (No Mastery Credit)
                    </span>
                  </div>
                  {isCodePracticeFormat(exercise.format) ? (
                    <CodeBlock
                      title="Worked Solution"
                      language={exercise.codeLanguage ?? 'text'}
                      code={exercise.workedSolution.referenceSolution}
                    />
                  ) : (
                    <div className="p-3 rounded border border-white/10 bg-[#0B0E14] text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {exercise.workedSolution.referenceSolution}
                    </div>
                  )}
                  <p className="text-slate-300 leading-relaxed max-w-[68ch]">
                    {renderInline(exercise.workedSolution.explanation)}
                  </p>
                </div>
              )}

              {/* Learner Response Form */}
              {!session.currentExerciseSubmitted &&
                session.status === 'active' && (
                  <form onSubmit={handleFormSubmit} className="space-y-4 pt-2">
                    {/* MCQ / Multi-Select */}
                    {isObjectivePracticeFormat(exercise.format) &&
                      exercise.options && (
                        <fieldset className="space-y-2">
                          <legend className="text-xs font-medium text-slate-300 mb-2">
                            {exercise.format === 'multiple_choice'
                              ? 'Select the single best answer'
                              : 'Select all options that apply'}
                          </legend>
                          {exercise.options.map((opt) => {
                            const checked = selectedOptionIds.includes(opt.id);
                            return (
                              <label
                                key={opt.id}
                                className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                                  checked
                                    ? 'border-blue-500/50 bg-blue-500/10 text-white'
                                    : 'border-white/10 bg-[#111622] hover:border-white/20 text-slate-200'
                                }`}
                              >
                                <input
                                  type={
                                    exercise.format === 'multiple_choice'
                                      ? 'radio'
                                      : 'checkbox'
                                  }
                                  name={`practice-opt-${exercise.id}`}
                                  value={opt.id}
                                  checked={checked}
                                  disabled={busy}
                                  onChange={() => handleToggleOption(opt.id)}
                                  className="mt-0.5 accent-blue-500 shrink-0"
                                />
                                <span className="text-xs leading-relaxed">
                                  <span className="font-mono text-slate-400 mr-1.5">
                                    {opt.id}.
                                  </span>
                                  {opt.label}
                                </span>
                              </label>
                            );
                          })}
                        </fieldset>
                      )}

                    {/* Numerical Input */}
                    {exercise.format === 'numerical' && (
                      <div className="space-y-3">
                        <div>
                          <label
                            htmlFor="practice-numeric-input"
                            className="block text-xs font-medium text-slate-300 mb-1.5"
                          >
                            Numerical Answer
                            {exercise.numericUnit
                              ? ` (${exercise.numericUnit})`
                              : ''}
                          </label>
                          <div className="flex items-center gap-2 max-w-sm">
                            <input
                              id="practice-numeric-input"
                              type="text"
                              inputMode="decimal"
                              disabled={busy}
                              value={numericDraft}
                              onChange={(e) => setNumericDraft(e.target.value)}
                              placeholder="Enter numeric result (e.g., 42.5)"
                              className="w-full min-h-[40px] rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                            />
                            {exercise.numericUnit && (
                              <span className="text-xs font-mono text-slate-400 shrink-0">
                                {exercise.numericUnit}
                              </span>
                            )}
                          </div>
                        </div>

                        <div>
                          <label
                            htmlFor="practice-numeric-notes"
                            className="block text-xs font-medium text-slate-400 mb-1"
                          >
                            Optional calculation steps
                          </label>
                          <textarea
                            id="practice-numeric-notes"
                            rows={2}
                            maxLength={2000}
                            disabled={busy}
                            value={textDraft}
                            onChange={(e) => setTextDraft(e.target.value)}
                            placeholder="Optional: note your formula or intermediate steps..."
                            className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                          />
                        </div>
                      </div>
                    )}

                    {/* Code Writing / Debugging */}
                    {isCodePracticeFormat(exercise.format) && (
                      <div className="space-y-3">
                        <div>
                          <label
                            htmlFor="practice-code-editor"
                            className="flex items-center gap-1.5 text-xs font-medium text-slate-300 mb-1.5"
                          >
                            <Code2
                              className="w-3.5 h-3.5 text-blue-400"
                              aria-hidden="true"
                            />
                            <span>
                              Your Solution Code (
                              {exercise.codeLanguage ?? 'code'})
                            </span>
                          </label>
                          <textarea
                            id="practice-code-editor"
                            rows={10}
                            maxLength={12000}
                            spellCheck={false}
                            disabled={busy}
                            value={codeDraft}
                            onChange={(e) => setCodeDraft(e.target.value)}
                            placeholder="Write or debug the implementation here..."
                            className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2.5 text-xs font-mono leading-relaxed text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="practice-code-explanation"
                            className="block text-xs font-medium text-slate-400 mb-1"
                          >
                            Optional explanation of your approach or bug fix
                          </label>
                          <textarea
                            id="practice-code-explanation"
                            rows={2}
                            maxLength={2000}
                            disabled={busy}
                            value={textDraft}
                            onChange={(e) => setTextDraft(e.target.value)}
                            placeholder="Optional: explain edge cases or invariants handled..."
                            className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                          />
                        </div>
                      </div>
                    )}

                    {/* Terminal Command */}
                    {exercise.format === 'terminal_command' && (
                      <div>
                        <label
                          htmlFor="practice-terminal-input"
                          className="block text-xs font-medium text-slate-300 mb-1.5"
                        >
                          Terminal Command
                        </label>
                        <div className="flex items-center gap-2 rounded-lg bg-[#080B11] border border-white/12 px-3 py-2.5 font-mono text-xs">
                          <span className="text-emerald-400 select-none">
                            {exercise.terminalPrompt || '$'}
                          </span>
                          <input
                            id="practice-terminal-input"
                            type="text"
                            disabled={busy}
                            value={commandDraft}
                            onChange={(e) => setCommandDraft(e.target.value)}
                            placeholder="Enter command..."
                            className="flex-1 bg-transparent text-slate-100 placeholder:text-slate-600 focus:outline-none"
                          />
                        </div>
                      </div>
                    )}

                    {/* Sequence Ordering */}
                    {exercise.format === 'sequence' && exercise.sequenceItems && (
                      <div className="space-y-2">
                        <div className="text-xs font-medium text-slate-300">
                          Arrange Steps in Order
                        </div>
                        <ol className="space-y-1.5">
                          {orderedItemIds.map((id, idx) => {
                            const item = exercise.sequenceItems?.find((s) => s.id === id);
                            if (!item) return null;
                            return (
                              <li
                                key={item.id}
                                className="flex items-center justify-between gap-2 p-2.5 rounded-lg border border-white/10 bg-[#111622] text-xs text-slate-200"
                              >
                                <span>
                                  <span className="font-mono text-cyan-300 mr-2">
                                    {idx + 1}.
                                  </span>
                                  {item.label}
                                </span>
                                <span className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    disabled={busy || idx === 0}
                                    onClick={() =>
                                      setOrderedItemIds((prev) => {
                                        const next = [...prev];
                                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                        return next;
                                      })
                                    }
                                    className="px-2 py-0.5 rounded border border-white/10 bg-white/4 text-[11px]"
                                  >
                                    ↑
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy || idx === orderedItemIds.length - 1}
                                    onClick={() =>
                                      setOrderedItemIds((prev) => {
                                        const next = [...prev];
                                        [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                        return next;
                                      })
                                    }
                                    className="px-2 py-0.5 rounded border border-white/10 bg-white/4 text-[11px]"
                                  >
                                    ↓
                                  </button>
                                </span>
                              </li>
                            );
                          })}
                        </ol>
                      </div>
                    )}

                    {/* Written / Scenario / Derivation / Architecture / Configuration / Practical */}
                    {!isObjectivePracticeFormat(exercise.format) &&
                      exercise.format !== 'numerical' &&
                      exercise.format !== 'terminal_command' &&
                      exercise.format !== 'sequence' &&
                      !isCodePracticeFormat(exercise.format) && (
                        <div>
                          <label
                            htmlFor="practice-written-response"
                            className="block text-xs font-medium text-slate-300 mb-1.5"
                          >
                            Your Response (
                            {formatPracticeFormatLabel(exercise.format)})
                          </label>
                          <textarea
                            id="practice-written-response"
                            rows={5}
                            maxLength={8000}
                            disabled={busy}
                            value={textDraft}
                            onChange={(e) => setTextDraft(e.target.value)}
                            placeholder="Write a clear, structured response explaining your reasoning and key steps..."
                            className="w-full rounded-lg bg-[#111622] border border-white/12 px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                          />
                        </div>
                      )}

                    {/* Action Bar: Progressive Hints, Worked Solution, Submit */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || !actions.canRequestHint}
                          onClick={() => onRequestHint(false)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-white/12 bg-[#111622] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
                        >
                          <HelpCircle className="w-3.5 h-3.5 text-blue-400" />
                          <span>
                            {actions.remainingHints > 0
                              ? `Request Hint (${exercise.revealedHints.length + 1}/${exercise.totalHintsAvailable})`
                              : 'All Hints Revealed'}
                          </span>
                        </button>

                        <button
                          type="button"
                          disabled={busy || !actions.canRevealWorkedSolution}
                          onClick={() => onRequestHint(true)}
                          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-white/12 bg-[#111622] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
                        >
                          <Eye className="w-3.5 h-3.5 text-amber-400" />
                          <span>Show Worked Solution</span>
                        </button>
                      </div>

                      <button
                        type="submit"
                        disabled={!canSubmitDraft}
                        className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
                      >
                        <Send className="w-3.5 h-3.5" />
                        <span>Submit Answer</span>
                      </button>
                    </div>
                  </form>
                )}
            </div>
          )}

          {/* Evaluation Feedback Panel */}
          {activeFeedbackAttempt && renderFeedbackCard(activeFeedbackAttempt)}

          {/* Post-Submission Progression Control */}
          {actions.canRequestNext && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg border border-white/10 bg-[#0B0E14]">
              <p className="text-xs text-slate-300 max-w-[60ch]">
                Ready for the next step? SkillForge adapts difficulty and exercise format based on your latest attempt.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  onNextExercise(preferredMode || undefined)
                }
                className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
              >
                {busyAction === 'next' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ArrowRight className="w-3.5 h-3.5" />
                )}
                <span>Next Recommended Exercise</span>
              </button>
            </div>
          )}

          {/* Attempt History Strip */}
          {session.attempts.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="text-xs font-medium text-slate-400">
                Session Attempts
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {session.attempts.map((att, idx) => {
                  const selected = activeFeedbackAttempt?.id === att.id;
                  return (
                    <button
                      key={att.id}
                      type="button"
                      onClick={() => setSelectedHistoryAttemptId(att.id)}
                      className={`px-2.5 py-1.5 rounded-lg border text-xs font-mono tabular-nums whitespace-nowrap transition-colors ${
                        selected
                          ? 'border-blue-500/40 bg-blue-500/15 text-blue-200'
                          : 'border-white/10 bg-[#0B0E14] hover:bg-white/[0.05] text-slate-300'
                      }`}
                    >
                      #{idx + 1} · {att.difficulty} · {att.evaluation.scorePercent}%
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
