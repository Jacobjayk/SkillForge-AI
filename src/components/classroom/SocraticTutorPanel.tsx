import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  HelpCircle,
  Lightbulb,
  Loader2,
  MessageSquare,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { Competency, TutoringSession } from '../../../shared/types';
import {
  formatExampleKindLabel,
} from '../../utils/adaptiveExplanationUi';
import {
  formatHintLevelLabel,
  formatTutoringSessionMetadata,
  formatTutoringTurnKindLabel,
  getTutoringActionAvailability,
} from '../../utils/socraticTutorUi';
import { CodeBlock } from '../common/CodeBlock';
import { renderInline } from '../common/RichText';

interface SocraticTutorPanelProps {
  lessonTitle: string;
  moduleCompetencies: Competency[];
  selectedCompetencyId?: string;
  onChangeCompetencyId?: (competencyId: string) => void;
  session: TutoringSession | null;
  availableSessions: TutoringSession[];
  initialLoading: boolean;
  busyAction:
    | 'start'
    | 'respond'
    | 'hint'
    | 'explain'
    | 'verify'
    | 'status'
    | null;
  error: string | null;
  conflictError: boolean;
  onStartSession: (params: {
    learnerQuestion?: string;
    forceNew?: boolean;
  }) => void;
  onSelectSession: (session: TutoringSession) => void;
  onSubmitResponse: (learnerResponse: string) => Promise<boolean>;
  onRequestHint: () => void;
  onRequestExplanation: () => void;
  onStartVerification: () => void;
  onTogglePause: (action: 'abandon' | 'resume') => void;
  onReloadSession: () => void;
  onDismissError: () => void;
}

export function SocraticTutorPanel({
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
  onSubmitResponse,
  onRequestHint,
  onRequestExplanation,
  onStartVerification,
  onTogglePause,
  onReloadSession,
  onDismissError,
}: SocraticTutorPanelProps) {
  const [starterPrompt, setStarterPrompt] = useState('');
  const [responseDraft, setResponseDraft] = useState('');

  const actions = getTutoringActionAvailability(session);
  const busy = busyAction !== null;
  const metadataParts = session ? formatTutoringSessionMetadata(session) : [];
  const nextHintTarget = session
    ? session.currentHintLevel >= 4
      ? session.stage === 'independent_verification'
        ? 4
        : 5
      : ((session.currentHintLevel + 1) as 1 | 2 | 3 | 4)
    : 1;

  const handleSubmitDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = responseDraft.trim();
    if (!trimmed || busy || !actions.canSubmitResponse) return;
    const ok = await onSubmitResponse(trimmed);
    if (ok) {
      setResponseDraft('');
    }
  };

  const renderDomainContent = (
    format:
      | 'code'
      | 'diagram_text'
      | 'scenario'
      | 'cli'
      | 'derivation'
      | 'case_analysis',
    content: string,
    title: string
  ) => {
    if (format === 'code') {
      return <CodeBlock title={title} language="text" code={content} />;
    }
    return (
      <div className="p-3.5 rounded-lg border border-white/10 bg-[#0B0E14] overflow-x-auto">
        <pre className="text-xs leading-relaxed font-mono text-slate-200 whitespace-pre-wrap break-words">
          {content}
        </pre>
      </div>
    );
  };

  return (
    <section
      aria-label="Socratic Tutor"
      className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4"
    >
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <MessageSquare
              className="w-3.5 h-3.5 text-emerald-400 shrink-0"
              aria-hidden="true"
            />
            <span className="font-semibold text-slate-100">
              Interactive Socratic Tutor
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
            Practice reasoning through <span className="text-slate-200">{lessonTitle}</span> step by step with progressive hints and independent checks before mastery updates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {session && actions.canPause && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onTogglePause('abandon')}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
            >
              <PauseCircle className="w-3.5 h-3.5 text-slate-400" />
              <span>Pause Session</span>
            </button>
          )}
          {session && actions.canResume && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onTogglePause('resume')}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
            >
              <PlayCircle className="w-3.5 h-3.5" />
              <span>Resume Session</span>
            </button>
          )}
          {session && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onStartSession({ learnerQuestion: starterPrompt, forceNew: true })
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5 text-slate-300" />
              <span>New Session</span>
            </button>
          )}
        </div>
      </div>

      {/* Initial Load Spinner */}
      {initialLoading && !session && (
        <div className="p-3.5 rounded-lg border border-white/10 bg-[#0B0E14] flex items-center gap-2.5 text-xs text-slate-300">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400 shrink-0" />
          <span>Checking for active tutoring sessions...</span>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-red-200"
        >
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-red-100">
              {conflictError
                ? 'Tutoring session updated in another tab or request'
                : 'Socratic tutor request could not complete'}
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
              aria-label="Dismiss Socratic tutor error"
              className="p-1.5 rounded hover:bg-red-500/15 text-red-200 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Start Session Form when no session loaded yet */}
      {!session && !initialLoading && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-col sm:flex-row gap-2.5">
            {moduleCompetencies.length > 1 && onChangeCompetencyId && (
              <div className="sm:w-64 shrink-0">
                <label htmlFor="socratic-competency-select" className="sr-only">
                  Target competency for tutoring
                </label>
                <select
                  id="socratic-competency-select"
                  value={selectedCompetencyId ?? moduleCompetencies[0].id}
                  onChange={(e) => onChangeCompetencyId(e.target.value)}
                  disabled={busy}
                  className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-200 focus:border-emerald-500 focus:outline-none"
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
              <label htmlFor="socratic-starter-input" className="sr-only">
                Optional question or concept you want to work through
              </label>
              <input
                id="socratic-starter-input"
                type="text"
                maxLength={500}
                value={starterPrompt}
                onChange={(e) => setStarterPrompt(e.target.value)}
                disabled={busy}
                placeholder="Optional: tell the tutor what step feels tricky or ask a why/how question..."
                className="w-full min-h-[40px] rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                onStartSession({ learnerQuestion: starterPrompt, forceNew: false })
              }
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
            >
              {busyAction === 'start' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              <span>Start Socratic Tutor</span>
            </button>
          </div>

          {availableSessions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span>Previous sessions for this lesson:</span>
              {availableSessions.slice(0, 3).map((prev) => (
                <button
                  key={prev.id}
                  type="button"
                  onClick={() => onSelectSession(prev)}
                  className="px-2.5 py-1 rounded border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] text-xs text-slate-200 whitespace-nowrap"
                >
                  {prev.competencyCode} · {prev.status} · L{prev.currentHintLevel}/5
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Active / Loaded Tutoring Session */}
      {session && (
        <div className="pt-4 border-t border-white/10 space-y-4">
          {/* Metadata & Hint Assistance Ladder */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
              {metadataParts.map((part, idx) => (
                <span key={part} className="inline-flex items-center gap-2">
                  {idx > 0 && <span aria-hidden="true">·</span>}
                  <span
                    className={
                      idx === 1
                        ? 'font-semibold text-emerald-300'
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

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                Hint Ladder {session.currentHintLevel}/5
              </span>
              <div
                className="flex items-center gap-1"
                aria-label={`Hint level ${session.currentHintLevel} of 5`}
              >
                {[1, 2, 3, 4, 5].map((lvl) => (
                  <span
                    key={lvl}
                    className={`h-1.5 w-3.5 rounded-sm ${
                      session.currentHintLevel >= lvl
                        ? lvl >= 5
                          ? 'bg-amber-400'
                          : 'bg-emerald-400'
                        : 'bg-white/10'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Substantial Assistance Notice */}
          {session.substantialAssistanceUsed && (
            <div className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] flex items-start gap-2.5 text-xs text-amber-100">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div className="leading-relaxed">
                Substantial guidance ({formatHintLevelLabel(session.maxHintLevelReached)}) was used in this session. Assisted tutoring steps do not count as independent mastery—complete the fresh unaided verification check below to record independent progress.
              </div>
            </div>
          )}

          {/* Conversation Turns */}
          <div
            aria-label="Tutoring dialogue history"
            className="space-y-3"
          >
            {session.turns.map((turn) => {
              const isLearner = turn.role === 'learner';
              return (
                <div
                  key={turn.id}
                  className={`p-4 rounded-lg border space-y-2 ${
                    isLearner
                      ? 'border-blue-500/25 bg-blue-500/[0.06]'
                      : turn.kind === 'hint' || turn.kind === 'guided_step'
                        ? 'border-emerald-500/25 bg-[#0B0E14]'
                        : turn.kind === 'worked_solution'
                          ? 'border-amber-500/25 bg-[#0B0E14]'
                          : 'border-white/10 bg-[#0B0E14]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span
                      className={`font-semibold ${
                        isLearner
                          ? 'text-blue-200'
                          : turn.kind === 'hint' || turn.kind === 'guided_step'
                            ? 'text-emerald-300'
                            : 'text-slate-200'
                      }`}
                    >
                      {formatTutoringTurnKindLabel(turn.kind, turn.hintLevel)}
                    </span>
                    <span className="font-mono tabular-nums">
                      {new Date(turn.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>

                  <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-wrap max-w-[68ch]">
                    {renderInline(turn.content)}
                  </p>

                  {turn.evaluation && (
                    <div className="pt-2 border-t border-white/8 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400">
                        <span className="font-medium text-slate-200 capitalize">
                          Assessment: {turn.evaluation.outcome.replace('_', ' ')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">
                          Reasoning: {turn.evaluation.reasoningQuality}
                        </span>
                      </div>
                      <p className="text-slate-300 leading-relaxed">
                        <span className="font-medium text-emerald-300">
                          What you grasped:{' '}
                        </span>
                        {turn.evaluation.whatUnderstood}
                      </p>
                      {turn.evaluation.outcome !== 'correct' && (
                        <p className="text-slate-300 leading-relaxed">
                          <span className="font-medium text-amber-300">
                            Gap to address:{' '}
                          </span>
                          {turn.evaluation.whatMisunderstood}
                        </p>
                      )}
                      {turn.evaluation.identifiedMisconceptions.length > 0 && (
                        <div className="space-y-1 pt-1">
                          <div className="font-medium text-amber-200">
                            Identified misconceptions:
                          </div>
                          <ul className="space-y-1 text-slate-300 list-disc pl-4">
                            {turn.evaluation.identifiedMisconceptions.map((m) => (
                              <li key={m.label}>
                                <span className="font-medium text-slate-100">
                                  {m.label}:
                                </span>{' '}
                                {m.description}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Structured Level 5 Worked Solution Card */}
          {session.workedSolution && (
            <div className="p-4 rounded-lg border border-amber-500/30 bg-[#0B0E14] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-200">
                  <Lightbulb className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Full Worked Explanation (Level 5)</span>
                </div>
                <span className="text-[11px] text-slate-400">
                  {formatExampleKindLabel(
                    session.workedSolution.domainExampleFormat
                  )}
                </span>
              </div>

              <p className="text-sm text-slate-100 leading-relaxed max-w-[68ch]">
                {renderInline(session.workedSolution.summary)}
              </p>

              <ol className="space-y-1.5 text-xs text-slate-200 list-decimal pl-4 max-w-[68ch]">
                {session.workedSolution.stepByStepWalkthrough.map((step, i) => (
                  <li key={i} className="leading-relaxed">
                    {renderInline(step)}
                  </li>
                ))}
              </ol>

              {renderDomainContent(
                session.workedSolution.domainExampleFormat,
                session.workedSolution.domainExampleContent,
                'Worked Walkthrough Example'
              )}

              <div className="p-3 rounded-lg border border-white/8 bg-[#111622] text-xs text-slate-200">
                <span className="font-semibold text-amber-300">
                  Core Invariant:{' '}
                </span>
                {session.workedSolution.keyInvariant}
              </div>

              {actions.canStartVerification && (
                <div className="pt-2 border-t border-white/10 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="text-xs text-slate-300 max-w-[60ch]">
                    {session.workedSolution.transitionToVerificationPrompt}
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={onStartVerification}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
                  >
                    {busyAction === 'verify' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ArrowRight className="w-3.5 h-3.5" />
                    )}
                    <span>Start Independent Verification</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Independent Verification Card */}
          {session.verificationTask && (
            <div className="p-4 rounded-lg border border-blue-500/30 bg-blue-500/[0.06] space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-200">
                  <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0" />
                  <span>Independent Verification Check</span>
                </div>
                <span className="text-[11px] text-slate-400">
                  {session.verificationTask.verificationHintsUsed > 0
                    ? `Hints used during check: ${session.verificationTask.verificationHintsUsed} (assisted)`
                    : 'Unaided verification attempt'}
                </span>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed max-w-[68ch]">
                {session.verificationTask.scenarioContext}
              </p>

              <p className="text-sm font-medium text-white leading-relaxed max-w-[68ch]">
                {session.verificationTask.prompt}
              </p>

              {session.verificationTask.completedAt && (
                <div className="pt-2 border-t border-white/10 flex flex-wrap items-center gap-2 text-xs text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span>
                    Verification recorded · Score {session.verificationTask.score ?? '--'}% ·{' '}
                    {session.verificationTask.assisted
                      ? 'Assisted verification (independent mastery requires an unaided check later)'
                      : 'Unaided verification evidence recorded for knowledge progression'}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Active Loading Indicator */}
          {busy && busyAction !== 'start' && (
            <div
              role="status"
              aria-live="polite"
              className="p-3.5 rounded-lg border border-emerald-500/25 bg-emerald-500/[0.06] flex items-center gap-2.5 text-xs text-emerald-100"
            >
              <Loader2 className="w-4 h-4 animate-spin text-emerald-400 shrink-0" />
              <span>
                {busyAction === 'respond' &&
                  'Evaluating your reasoning carefully and updating your session...'}
                {busyAction === 'hint' &&
                  'Preparing the next progressive hint without spoiling the answer...'}
                {busyAction === 'explain' &&
                  'Building a structured worked explanation for this concept...'}
                {busyAction === 'verify' &&
                  'Creating a fresh independent verification scenario...'}
                {busyAction === 'status' && 'Updating session status...'}
              </span>
            </div>
          )}

          {/* Learner Composer & Progressive Hint Controls */}
          {actions.canSubmitResponse && (
            <form onSubmit={handleSubmitDraft} className="space-y-3">
              <div>
                <label
                  htmlFor="socratic-response-textarea"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  {session.stage === 'independent_verification'
                    ? 'Your Independent Verification Reasoning'
                    : 'Explain your reasoning in your own words'}
                </label>
                <textarea
                  id="socratic-response-textarea"
                  rows={3}
                  maxLength={4000}
                  disabled={busy}
                  value={responseDraft}
                  onChange={(e) => setResponseDraft(e.target.value)}
                  placeholder={
                    session.stage === 'independent_verification'
                      ? 'Explain how and why the invariant applies to this new scenario...'
                      : 'Walk through what you think happens and why...'
                  }
                  className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busy || !actions.canRequestHint}
                    onClick={onRequestHint}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-emerald-400" />
                    <span>
                      {nextHintTarget >= 5
                        ? 'Escalate to Worked Solution'
                        : `Request Hint (Level ${nextHintTarget}/5)`}
                    </span>
                  </button>

                  {session.stage !== 'independent_verification' && (
                    <button
                      type="button"
                      disabled={busy || !actions.canRequestExplanation}
                      onClick={onRequestExplanation}
                      className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3.5 py-2 rounded-lg border border-white/12 bg-[#0B0E14] hover:bg-white/[0.06] disabled:opacity-50 text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 transition-colors"
                    >
                      <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                      <span>Full Explanation</span>
                    </button>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={busy || responseDraft.trim().length === 0}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Submit Reasoning</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
