import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Compass,
  HelpCircle,
  Lightbulb,
  Loader2,
  MessageSquare,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AdaptiveExplanationResponse,
  Competency,
  ExplanationRequestMode,
  PracticeAttemptRecord,
  PracticeSessionPublic,
  TutoringSession,
} from '../../../shared/types';
import { RichText } from '../common/RichText';
import { SocraticTutorPanel } from './SocraticTutorPanel';

export type TutorDrawerTab = 'explain' | 'socratic' | 'hints';

export interface TutorExplanationEntry {
  id: string;
  mode: ExplanationRequestMode;
  modeLabel: string;
  learnerQuestion?: string;
  response: AdaptiveExplanationResponse;
  createdAt: string;
}

interface AITutorDrawerProps {
  open: boolean;
  onClose: () => void;
  initialTab?: TutorDrawerTab;
  lessonTitle: string;
  moduleCompetencies: Competency[];
  selectedCompetencyId?: string;
  onChangeCompetencyId: (competencyId: string) => void;
  // Explanations
  explanationHistory: TutorExplanationEntry[];
  explanationLoading: boolean;
  activeExplanationMode: ExplanationRequestMode | null;
  explanationError: string | null;
  onRequestExplanation: (
    mode: ExplanationRequestMode,
    questionOverride?: string
  ) => Promise<void> | void;
  onDismissExplanationError: () => void;
  // Socratic Tutor (existing persisted sessions)
  tutorSession: TutoringSession | null;
  availableTutorSessions: TutoringSession[];
  tutorInitialLoading: boolean;
  tutorBusyAction:
    | 'start'
    | 'respond'
    | 'hint'
    | 'explain'
    | 'verify'
    | 'status'
    | null;
  tutorError: string | null;
  tutorConflictError: boolean;
  onStartTutorSession: (params: {
    learnerQuestion?: string;
    forceNew?: boolean;
  }) => void;
  onSelectTutorSession: (session: TutoringSession) => void;
  onSubmitTutorResponse: (learnerResponse: string) => Promise<boolean>;
  onRequestTutorHint: () => void;
  onRequestTutorExplanation: () => void;
  onStartTutorVerification: () => void;
  onToggleTutorPause: (action: 'abandon' | 'resume') => void;
  onReloadTutorSession: () => void;
  onDismissTutorError: () => void;
  // Challenge hint & mistake context (reuses active PracticeSessionPublic)
  practiceSession: PracticeSessionPublic | null;
  practiceBusy: boolean;
  onRequestChallengeHint: () => void;
}

export function AITutorDrawer({
  open,
  onClose,
  initialTab = 'explain',
  lessonTitle,
  moduleCompetencies,
  selectedCompetencyId,
  onChangeCompetencyId,
  explanationHistory,
  explanationLoading,
  activeExplanationMode,
  explanationError,
  onRequestExplanation,
  onDismissExplanationError,
  tutorSession,
  availableTutorSessions,
  tutorInitialLoading,
  tutorBusyAction,
  tutorError,
  tutorConflictError,
  onStartTutorSession,
  onSelectTutorSession,
  onSubmitTutorResponse,
  onRequestTutorHint,
  onRequestTutorExplanation,
  onStartTutorVerification,
  onToggleTutorPause,
  onReloadTutorSession,
  onDismissTutorError,
  practiceSession,
  practiceBusy,
  onRequestChallengeHint,
}: AITutorDrawerProps) {
  const [activeTab, setActiveTab] = useState<TutorDrawerTab>(initialTab);
  const [questionDraft, setQuestionDraft] = useState('');
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
      closeButtonRef.current?.focus();
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const latestMistakeAttempt: PracticeAttemptRecord | null = practiceSession
    ? [...practiceSession.attempts]
        .reverse()
        .find(
          (a) =>
            a.evaluation.outcome === 'incorrect' ||
            a.evaluation.outcome === 'partially_correct' ||
            a.evaluation.outcome === 'ambiguous'
        ) ?? null
    : null;

  const activeChallenge = practiceSession?.currentExercise ?? null;
  const canRequestChallengeHint = Boolean(
    practiceSession &&
      practiceSession.status === 'active' &&
      activeChallenge &&
      !practiceSession.currentExerciseSubmitted &&
      activeChallenge.revealedHints.length < activeChallenge.totalHintsAvailable
  );

  const handleUnderstandMistake = () => {
    setActiveTab('explain');
    const contextPrompt = latestMistakeAttempt
      ? `Help me understand my mistake on "${latestMistakeAttempt.exerciseTitle}" (outcome: ${latestMistakeAttempt.evaluation.outcome}). Feedback received: ${latestMistakeAttempt.evaluation.feedbackSummary}${
          questionDraft.trim() ? ` My specific question: ${questionDraft.trim()}` : ''
        }`
      : questionDraft.trim() ||
        `What are the most common mistakes learners make on "${lessonTitle}" and how can I avoid them?`;
    void onRequestExplanation('understand_mistake', contextPrompt);
    setQuestionDraft('');
  };

  const handleProgressiveHintAction = () => {
    setActiveTab('hints');
    if (canRequestChallengeHint) {
      onRequestChallengeHint();
    } else if (tutorSession && tutorSession.status === 'active') {
      setActiveTab('socratic');
      onRequestTutorHint();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="AI Tutor"
        data-testid="ai-tutor-drawer"
        className="w-full max-w-xl h-full bg-[#0F1420] border-l border-white/12 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/10 flex items-start justify-between gap-3 bg-[#111622]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-blue-400 shrink-0" />
              <h2 className="font-display text-base font-semibold text-white">
                AI Tutor
              </h2>
            </div>
            <p className="text-xs text-slate-400 truncate mt-0.5">
              Context: {lessonTitle}
            </p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="Close AI Tutor"
            className="p-1.5 rounded-lg hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Competency Context Selector (when module has multiple competencies) */}
        {moduleCompetencies.length > 1 && (
          <div className="px-5 py-2.5 border-b border-white/8 bg-[#0D111A] flex items-center gap-2 text-xs">
            <label
              htmlFor="ai-tutor-competency"
              className="text-slate-400 shrink-0"
            >
              Focus:
            </label>
            <select
              id="ai-tutor-competency"
              value={selectedCompetencyId ?? moduleCompetencies[0]?.id ?? ''}
              onChange={(e) => onChangeCompetencyId(e.target.value)}
              className="flex-1 rounded-md bg-[#111622] border border-white/12 px-2.5 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              {moduleCompetencies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.title}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Quick Action Mode Bar (All 6 Distinct Interaction Modes) */}
        <div className="px-5 py-3 border-b border-white/10 bg-[#0D111A] space-y-2.5">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            <button
              type="button"
              disabled={explanationLoading}
              onClick={() => {
                setActiveTab('explain');
                void onRequestExplanation(
                  'explain_differently',
                  questionDraft.trim() || undefined
                );
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-blue-500/15 hover:border-blue-500/35 text-[11px] font-medium text-slate-200 transition-colors text-left disabled:opacity-50"
            >
              <Compass className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>Explain differently</span>
            </button>

            <button
              type="button"
              disabled={explanationLoading}
              onClick={() => {
                setActiveTab('explain');
                void onRequestExplanation(
                  'practical_example',
                  questionDraft.trim() || undefined
                );
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-blue-500/15 hover:border-blue-500/35 text-[11px] font-medium text-slate-200 transition-colors text-left disabled:opacity-50"
            >
              <Wrench className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
              <span>Give another example</span>
            </button>

            <button
              type="button"
              disabled={explanationLoading}
              onClick={() => {
                setActiveTab('explain');
                void onRequestExplanation(
                  'simplify_concept',
                  questionDraft.trim() || undefined
                );
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-blue-500/15 hover:border-blue-500/35 text-[11px] font-medium text-slate-200 transition-colors text-left disabled:opacity-50"
            >
              <BookOpen className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
              <span>Simplify this concept</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActiveTab('socratic');
                if (!tutorSession || tutorSession.status !== 'active') {
                  onStartTutorSession({
                    learnerQuestion: questionDraft.trim() || undefined,
                  });
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-emerald-500/15 hover:border-emerald-500/35 text-[11px] font-medium text-slate-200 transition-colors text-left"
            >
              <MessageSquare className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>Ask me questions</span>
            </button>

            <button
              type="button"
              disabled={practiceBusy}
              onClick={handleProgressiveHintAction}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-amber-500/15 hover:border-amber-500/35 text-[11px] font-medium text-slate-200 transition-colors text-left disabled:opacity-50"
            >
              <Lightbulb className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>Give a progressive hint</span>
            </button>

            <button
              type="button"
              disabled={explanationLoading}
              onClick={handleUnderstandMistake}
              className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-rose-500/15 hover:border-rose-500/35 text-[11px] font-medium text-slate-200 transition-colors text-left disabled:opacity-50"
            >
              <HelpCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              <span>Understand my mistake</span>
            </button>
          </div>

          {/* Section Switcher Tabs */}
          <div
            role="tablist"
            aria-label="AI Tutor views"
            className="flex items-center gap-1 pt-1"
          >
            {(
              [
                { id: 'explain', label: `Explanations (${explanationHistory.length})` },
                {
                  id: 'socratic',
                  label: `Socratic Tutor${tutorSession?.status === 'active' ? ' • Active' : ''}`,
                },
                {
                  id: 'hints',
                  label: `Hints (${activeChallenge?.revealedHints.length ?? 0}/${activeChallenge?.totalHintsAvailable ?? 0})`,
                },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={activeTab === t.id}
                onClick={() => setActiveTab(t.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
                  activeTab === t.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.05]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Main Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {activeTab === 'explain' && (
            <div className="space-y-4">
              <div className="space-y-2">
                <label
                  htmlFor="ai-tutor-question"
                  className="block text-xs text-slate-400"
                >
                  Optional: tell the tutor what feels confusing before clicking a mode above
                </label>
                <div className="flex gap-2">
                  <input
                    id="ai-tutor-question"
                    type="text"
                    value={questionDraft}
                    onChange={(e) => setQuestionDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && questionDraft.trim() && !explanationLoading) {
                        e.preventDefault();
                        void onRequestExplanation(
                          'help_understand',
                          questionDraft.trim()
                        );
                        setQuestionDraft('');
                      }
                    }}
                    placeholder="e.g. Why does this step fail if the config is missing?"
                    className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!questionDraft.trim() || explanationLoading}
                    onClick={() => {
                      if (!questionDraft.trim()) return;
                      void onRequestExplanation(
                        'help_understand',
                        questionDraft.trim()
                      );
                      setQuestionDraft('');
                    }}
                    className="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-xs font-medium text-white shrink-0"
                  >
                    Ask
                  </button>
                </div>
              </div>

              {explanationError && (
                <div
                  role="alert"
                  className="p-3 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-200 flex items-start justify-between gap-2"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
                    <span>{explanationError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={onDismissExplanationError}
                    className="text-red-300 hover:text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {explanationLoading && (
                <div className="p-4 rounded-xl border border-blue-500/25 bg-blue-500/[0.06] flex items-center gap-2.5 text-xs text-blue-200">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400 shrink-0" />
                  <span>
                    Generating{' '}
                    {activeExplanationMode?.replace(/_/g, ' ') ?? 'adaptive explanation'}
                    ...
                  </span>
                </div>
              )}

              {explanationHistory.length === 0 && !explanationLoading ? (
                <div className="p-5 rounded-xl border border-white/8 bg-[#111622] text-center space-y-2">
                  <p className="text-xs text-slate-300 font-medium">
                    Choose any tutoring mode above to get tailored help.
                  </p>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Explanations adapt to your current lesson and knowledge profile without spoiling challenge answers.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {explanationHistory.map((entry) => (
                    <article
                      key={entry.id}
                      className="p-4 rounded-xl border border-white/10 bg-[#111622] space-y-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[11px] font-medium text-blue-200">
                          Explanation · {entry.modeLabel}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {entry.response.strategyDecision.strategyLabel}
                        </span>
                      </div>

                      {entry.learnerQuestion && (
                        <div className="text-xs text-slate-400 italic border-l-2 border-white/15 pl-2.5">
                          “{entry.learnerQuestion}”
                        </div>
                      )}

                      <div className="space-y-2 text-xs text-slate-200 leading-relaxed">
                        <h3 className="font-display text-sm font-semibold text-white">
                          {entry.response.explanation.teachingObjective}
                        </h3>
                        <RichText text={entry.response.explanation.opening} />
                        {entry.response.explanation.coreExplanation && (
                          <RichText
                            text={entry.response.explanation.coreExplanation}
                          />
                        )}
                        {entry.response.explanation.concreteExample && (
                          <div className="p-3 rounded-lg bg-[#0B0E14] border border-white/8 space-y-1">
                            <div className="text-[11px] font-medium text-cyan-300">
                              {entry.response.explanation.concreteExample.title}
                            </div>
                            <RichText
                              text={entry.response.explanation.concreteExample.content}
                            />
                            {entry.response.explanation.concreteExample.walkthrough && (
                              <p className="text-[11px] text-slate-400 pt-1">
                                {entry.response.explanation.concreteExample.walkthrough}
                              </p>
                            )}
                          </div>
                        )}
                        {entry.response.explanation.commonMisunderstanding && (
                          <div className="p-3 rounded-lg bg-amber-500/[0.06] border border-amber-500/25 space-y-1">
                            <div className="text-[11px] font-medium text-amber-300">
                              Watch Out For:{' '}
                              {
                                entry.response.explanation.commonMisunderstanding
                                  .misconceptionLabel
                              }
                            </div>
                            <RichText
                              text={
                                entry.response.explanation.commonMisunderstanding
                                  .correction
                              }
                            />
                          </div>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === 'socratic' && (
            <div className="space-y-3">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-medium text-emerald-200">
                Socratic Guidance · Step-by-step questioning
              </div>
              <SocraticTutorPanel
                lessonTitle={lessonTitle}
                moduleCompetencies={moduleCompetencies}
                selectedCompetencyId={selectedCompetencyId}
                onChangeCompetencyId={onChangeCompetencyId}
                session={tutorSession}
                availableSessions={availableTutorSessions}
                initialLoading={tutorInitialLoading}
                busyAction={tutorBusyAction}
                error={tutorError}
                conflictError={tutorConflictError}
                onStartSession={onStartTutorSession}
                onSelectSession={onSelectTutorSession}
                onSubmitResponse={onSubmitTutorResponse}
                onRequestHint={onRequestTutorHint}
                onRequestExplanation={onRequestTutorExplanation}
                onStartVerification={onStartTutorVerification}
                onTogglePause={onToggleTutorPause}
                onReloadSession={onReloadTutorSession}
                onDismissError={onDismissTutorError}
              />
            </div>
          )}

          {activeTab === 'hints' && (
            <div className="space-y-4">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-500/15 border border-amber-500/30 text-[11px] font-medium text-amber-200">
                Progressive Hints · Challenge assistance is recorded
              </div>

              {!activeChallenge ? (
                <div className="p-4 rounded-xl border border-white/10 bg-[#111622] text-xs text-slate-300 space-y-2">
                  <p>
                    Start the interactive Lesson Challenge at the bottom of this lesson to unlock progressive hints tied to your attempt.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl border border-white/10 bg-[#111622] space-y-1">
                    <div className="text-xs font-medium text-white">
                      {activeChallenge.title}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Revealed {activeChallenge.revealedHints.length} of{' '}
                      {activeChallenge.totalHintsAvailable} progressive hints.
                      Using hints marks your attempt as assisted so mastery evidence remains accurate.
                    </div>
                  </div>

                  {activeChallenge.revealedHints.map((h) => (
                    <div
                      key={h.level}
                      className="p-3.5 rounded-xl border border-amber-500/25 bg-amber-500/[0.06] space-y-1 text-xs"
                    >
                      <div className="font-medium text-amber-200">
                        Hint {h.level} ({h.assistanceLevel.replace(/_/g, ' ')})
                      </div>
                      <p className="text-slate-200 leading-relaxed">
                        {h.guidance}
                      </p>
                    </div>
                  ))}

                  {canRequestChallengeHint ? (
                    <button
                      type="button"
                      disabled={practiceBusy}
                      onClick={onRequestChallengeHint}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/35 text-xs font-medium text-amber-200 disabled:opacity-50"
                    >
                      {practiceBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Lightbulb className="w-3.5 h-3.5" />
                      )}
                      <span>
                        Reveal Next Hint (
                        {activeChallenge.revealedHints.length + 1}/
                        {activeChallenge.totalHintsAvailable})
                      </span>
                    </button>
                  ) : (
                    <p className="text-xs text-slate-400">
                      {practiceSession?.currentExerciseSubmitted
                        ? 'This attempt has already been submitted. Review feedback in the Lesson Challenge or retry to practice again.'
                        : 'All progressive hints for this challenge have been revealed.'}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer — Honest Phase 4.0 Governance Note */}
        <div className="px-5 py-3 border-t border-white/10 bg-[#111622] text-[11px] text-slate-400">
          Tutor explanations and hints support learning and never grant competency mastery on their own.
        </div>
      </aside>
    </div>
  );
}
