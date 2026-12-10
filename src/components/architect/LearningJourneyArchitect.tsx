import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  Edit3,
  Loader2,
  Send,
  X,
} from 'lucide-react';
import type { DiagnosticTurnResponse, LearningPath } from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { validateGoalPrompt } from '../../utils/progression';

interface LearningJourneyArchitectProps {
  initialSubjectPrompt?: string;
  onClose: () => void;
  onPathApproved: (approvedPathId: string) => Promise<void>;
}

interface ChatItem {
  role: 'user' | 'assistant';
  content: string;
}

const STARTER_GOALS = [
  'Master production Kubernetes networking, scheduling, and cluster troubleshooting',
  'Learn Go systems programming, concurrency patterns, and HTTP microservices',
  'Build clean System Design mastery for distributed databases and high-throughput APIs',
  'Learn PostgreSQL internals, indexing, query planning, and transaction isolation',
];

export function LearningJourneyArchitect({
  initialSubjectPrompt = '',
  onClose,
  onPathApproved,
}: LearningJourneyArchitectProps) {
  const [step, setStep] = useState<'goal' | 'diagnostic' | 'review'>('goal');
  const [goalInput, setGoalInput] = useState(initialSubjectPrompt);
  const [rawGoalPrompt, setRawGoalPrompt] = useState('');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);

  const [history, setHistory] = useState<ChatItem[]>([]);
  const [followUpInput, setFollowUpInput] = useState('');
  const [diagnosticState, setDiagnosticState] =
    useState<DiagnosticTurnResponse | null>(null);
  const [loadingDiagnostic, setLoadingDiagnostic] = useState(false);
  const [generatingCurriculum, setGeneratingCurriculum] = useState(false);

  // Draft curriculum state for learner review & edits before approval
  const [draftPath, setDraftPath] = useState<LearningPath | null>(null);
  const [approving, setApproving] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const startDiagnostic = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const check = validateGoalPrompt(goalInput);
    if (!check.valid) {
      setValidationError(check.error ?? 'Please enter a valid learning goal.');
      return;
    }
    setValidationError(null);
    setApiError(null);

    const trimmed = goalInput.trim();
    setRawGoalPrompt(trimmed);
    const nextHistory: ChatItem[] = [{ role: 'user', content: trimmed }];
    setHistory(nextHistory);
    setStep('diagnostic');
    setLoadingDiagnostic(true);

    try {
      const resp = await apiClient.runDiagnosticTurn(nextHistory);
      setDiagnosticState(resp);
      setHistory((prev) => [
        ...prev,
        { role: 'assistant', content: resp.assistantReply },
      ]);
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Diagnostic request failed.'
      );
    } finally {
      setLoadingDiagnostic(false);
    }
  };

  const sendDiagnosticReply = async (replyText: string) => {
    const trimmed = replyText.trim();
    if (!trimmed || loadingDiagnostic) return;
    setApiError(null);

    const nextHistory: ChatItem[] = [
      ...history,
      { role: 'user', content: trimmed },
    ];
    setHistory(nextHistory);
    setFollowUpInput('');
    setLoadingDiagnostic(true);

    try {
      const resp = await apiClient.runDiagnosticTurn(nextHistory);
      setDiagnosticState(resp);
      setHistory((prev) => [
        ...prev,
        { role: 'assistant', content: resp.assistantReply },
      ]);
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Diagnostic reply failed.'
      );
    } finally {
      setLoadingDiagnostic(false);
    }
  };

  const handleGenerateCurriculum = async () => {
    if (!diagnosticState || generatingCurriculum) return;
    setApiError(null);
    setGeneratingCurriculum(true);

    try {
      const generated = await apiClient.generateCurriculum({
        diagnosticProfile: diagnosticState.collectedProfile,
        rawGoalPrompt: rawGoalPrompt || goalInput.trim(),
      });
      setDraftPath(generated.learningPath);
      setStep('review');
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed to generate curriculum.'
      );
    } finally {
      setGeneratingCurriculum(false);
    }
  };

  const updateDraftTitle = (title: string) => {
    if (!draftPath) return;
    setDraftPath({ ...draftPath, title });
  };

  const updateMilestoneTitle = (msIdx: number, title: string) => {
    if (!draftPath) return;
    const milestones = draftPath.milestones.map((m, idx) =>
      idx === msIdx ? { ...m, title } : m
    );
    setDraftPath({ ...draftPath, milestones });
  };

  const updateModuleTitle = (msIdx: number, modIdx: number, title: string) => {
    if (!draftPath) return;
    const milestones = draftPath.milestones.map((m, i) => {
      if (i !== msIdx) return m;
      return {
        ...m,
        modules: m.modules.map((mod, j) =>
          j === modIdx ? { ...mod, title } : mod
        ),
      };
    });
    setDraftPath({ ...draftPath, milestones });
  };

  const handleApprovePath = async () => {
    if (!draftPath || approving) return;
    setApproving(true);
    setApiError(null);
    try {
      await apiClient.updatePath(draftPath.id, {
        title: draftPath.title,
        overallObjective: draftPath.overallObjective,
        milestones: draftPath.milestones,
        approve: true,
      });
      await onPathApproved(draftPath.id);
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed to approve learning path.'
      );
    } finally {
      setApproving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="architect-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm"
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-[#111622] border border-white/12 rounded-xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-white/8 flex items-center justify-between gap-4">
          <div>
            <h2
              id="architect-modal-title"
              className="font-display text-lg font-semibold text-white"
            >
              AI Learning Path Architect
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {step === 'goal' && 'Step 1 of 3 · Define your technical learning objective'}
              {step === 'diagnostic' && 'Step 2 of 3 · Adaptive diagnostic calibration'}
              {step === 'review' && 'Step 3 of 3 · Review, customize, and approve curriculum'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Learning Path Architect"
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/8"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {apiError && (
            <div
              role="alert"
              className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm flex items-start gap-3"
            >
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <span>{apiError}</span>
            </div>
          )}

          {step === 'goal' && (
            <form onSubmit={startDiagnostic} className="space-y-6">
              <div>
                <label
                  htmlFor="learning-goal-input"
                  className="block text-sm font-medium text-slate-200 mb-2"
                >
                  What do you want to become capable of building or operating?
                </label>
                <textarea
                  id="learning-goal-input"
                  rows={4}
                  value={goalInput}
                  onChange={(e) => {
                    setGoalInput(e.target.value);
                    if (validationError) setValidationError(null);
                  }}
                  placeholder="Example: I want to learn TypeScript and distributed systems design from backend fundamentals to building resilient event-driven services."
                  className="w-full rounded-lg bg-[#0B0E14] border border-white/12 px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
                {validationError && (
                  <p className="mt-2 text-xs text-red-400" role="alert">
                    {validationError}
                  </p>
                )}
              </div>

              <div>
                <div className="text-xs font-medium text-slate-400 mb-2.5">
                  Example engineering objectives
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {STARTER_GOALS.map((sample) => (
                    <button
                      key={sample}
                      type="button"
                      onClick={() => {
                        setGoalInput(sample);
                        setValidationError(null);
                      }}
                      className="text-left p-3 rounded-lg border border-white/8 bg-[#0D111A] hover:border-blue-500/40 hover:bg-blue-500/[0.06] text-xs text-slate-300 transition-colors"
                    >
                      {sample}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg border border-white/10 text-sm font-medium text-slate-300 hover:text-white hover:bg-white/5 whitespace-nowrap"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors whitespace-nowrap"
                >
                  <span>Begin Diagnostic</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </form>
          )}

          {step === 'diagnostic' && (
            <div className="space-y-5">
              <div className="space-y-3">
                {history.map((msg, idx) => (
                  <div
                    key={idx}
                    className={`p-4 rounded-lg border text-sm leading-relaxed ${
                      msg.role === 'user'
                        ? 'bg-blue-600/10 border-blue-500/25 text-slate-100 ml-8'
                        : 'bg-[#0B0E14] border-white/8 text-slate-200 mr-8'
                    }`}
                  >
                    <div className="text-xs font-medium text-slate-400 mb-1">
                      {msg.role === 'user' ? 'You' : 'SkillForge Architect'}
                    </div>
                    <p className="whitespace-pre-line">{msg.content}</p>
                  </div>
                ))}

                {loadingDiagnostic && (
                  <div className="p-4 rounded-lg border border-white/8 bg-[#0B0E14] text-sm text-slate-400 flex items-center gap-2.5 mr-8">
                    <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                    <span>Analyzing your background and calibrating prerequisites...</span>
                  </div>
                )}
              </div>

              {diagnosticState && (
                <div className="p-4 rounded-lg border border-white/8 bg-[#0D111A] space-y-2">
                  <div className="text-xs font-medium text-slate-400">
                    Captured Diagnostic Profile
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
                    <div>
                      <span className="text-slate-400">Subject: </span>
                      <span className="text-slate-100 font-medium">
                        {diagnosticState.collectedProfile.subject}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <label
                        htmlFor="diagnostic-weekly-hours"
                        className="text-slate-400"
                      >
                        Weekly Pace:
                      </label>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          aria-label="Decrease weekly hours"
                          onClick={() =>
                            setDiagnosticState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    collectedProfile: {
                                      ...prev.collectedProfile,
                                      weeklyHours: Math.max(
                                        1,
                                        prev.collectedProfile.weeklyHours - 1
                                      ),
                                    },
                                  }
                                : prev
                            )
                          }
                          disabled={loadingDiagnostic || generatingCurriculum}
                          className="w-6 h-6 rounded border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] disabled:opacity-40 text-slate-200 flex items-center justify-center"
                        >
                          −
                        </button>
                        <input
                          id="diagnostic-weekly-hours"
                          type="number"
                          min={1}
                          max={60}
                          value={diagnosticState.collectedProfile.weeklyHours}
                          disabled={loadingDiagnostic || generatingCurriculum}
                          onChange={(e) => {
                            const parsed = Number(e.target.value);
                            if (!Number.isFinite(parsed)) return;
                            const clamped = Math.max(
                              1,
                              Math.min(60, Math.round(parsed))
                            );
                            setDiagnosticState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    collectedProfile: {
                                      ...prev.collectedProfile,
                                      weeklyHours: clamped,
                                    },
                                  }
                                : prev
                            );
                          }}
                          className="w-12 rounded border border-white/12 bg-[#0B0E14] px-1.5 py-0.5 text-center font-mono tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          aria-label="Increase weekly hours"
                          onClick={() =>
                            setDiagnosticState((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    collectedProfile: {
                                      ...prev.collectedProfile,
                                      weeklyHours: Math.min(
                                        60,
                                        prev.collectedProfile.weeklyHours + 1
                                      ),
                                    },
                                  }
                                : prev
                            )
                          }
                          disabled={loadingDiagnostic || generatingCurriculum}
                          className="w-6 h-6 rounded border border-white/12 bg-white/[0.04] hover:bg-white/[0.1] disabled:opacity-40 text-slate-200 flex items-center justify-center"
                        >
                          +
                        </button>
                        <span className="text-slate-400 ml-0.5">hrs/wk</span>
                      </div>
                    </div>
                    <div>
                      <span className="text-slate-400">Experience: </span>
                      <span className="text-slate-100">
                        {diagnosticState.collectedProfile.currentExperience
                          .replace(/_/g, ' ')
                          .replace(/^\w/, (c) => c.toUpperCase())}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400">Target: </span>
                      <span className="text-slate-100">
                        {diagnosticState.collectedProfile.desiredProficiency
                          .replace(/_/g, ' ')
                          .replace(/\b\w/g, (c) => c.toUpperCase())
                          .replace(/\bAi\b/g, 'AI')
                          .replace(/\bApi\b/g, 'API')}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {diagnosticState?.followUpSuggestions &&
                diagnosticState.followUpSuggestions.length > 0 &&
                !diagnosticState.readyToGenerateCurriculum &&
                !loadingDiagnostic &&
                !generatingCurriculum && (
                  <div className="flex flex-wrap gap-2">
                    {diagnosticState.followUpSuggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => sendDiagnosticReply(s)}
                        className="px-3 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-white/[0.08] text-xs text-slate-300 transition-colors text-left"
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                )}

              {diagnosticState?.readyToGenerateCurriculum &&
                !loadingDiagnostic &&
                !generatingCurriculum && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200 flex items-center justify-between gap-3">
                    <span>
                      Diagnostic profile calibrated. Click{' '}
                      <strong className="text-emerald-100">Generate Curriculum</strong>{' '}
                      to build your personalized learning path.
                    </span>
                  </div>
                )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendDiagnosticReply(followUpInput);
                  }}
                  className="flex-1 flex gap-2"
                >
                  <label htmlFor="diagnostic-reply-input" className="sr-only">
                    Reply to diagnostic question
                  </label>
                  <input
                    id="diagnostic-reply-input"
                    type="text"
                    value={followUpInput}
                    onChange={(e) => setFollowUpInput(e.target.value)}
                    placeholder="Answer follow-up or refine scope..."
                    disabled={loadingDiagnostic || generatingCurriculum}
                    className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={
                      !followUpInput.trim() ||
                      loadingDiagnostic ||
                      generatingCurriculum
                    }
                    aria-label="Send diagnostic reply"
                    className="px-3.5 py-2 rounded-lg border border-white/12 bg-white/[0.04] hover:bg-white/[0.08] disabled:opacity-40 text-slate-200"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>

                {diagnosticState && (
                  <button
                    type="button"
                    onClick={handleGenerateCurriculum}
                    disabled={loadingDiagnostic || generatingCurriculum}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    {generatingCurriculum ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Generating Curriculum...</span>
                      </>
                    ) : (
                      <>
                        <span>
                          {diagnosticState.readyToGenerateCurriculum
                            ? 'Generate Curriculum'
                            : 'Generate Curriculum Now'}
                        </span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          )}

          {step === 'review' && draftPath && (
            <div className="space-y-6">
              <div className="p-4 rounded-lg border border-blue-500/25 bg-blue-500/[0.06] text-xs text-slate-200">
                Draft curriculum saved for review. Edit the title, milestones, or
                module names below, then click <strong>Approve & Activate Path</strong>{' '}
                to begin studying.
              </div>

              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="draft-path-title"
                    className="block text-xs font-medium text-slate-400 mb-1.5"
                  >
                    Learning Path Title
                  </label>
                  <div className="flex items-center gap-2">
                    <Edit3 className="w-4 h-4 text-slate-500 shrink-0" />
                    <input
                      id="draft-path-title"
                      type="text"
                      value={draftPath.title}
                      onChange={(e) => updateDraftTitle(e.target.value)}
                      className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3.5 py-2 text-sm font-semibold text-white focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="text-sm text-slate-300 leading-relaxed">
                  {draftPath.overallObjective}
                </div>

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                  <span>Subject: {draftPath.subject}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    Estimated: {draftPath.suggestedDurationWeeks} weeks
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    Target:{' '}
                    {draftPath.desiredProficiency
                      .replace(/_/g, ' ')
                      .replace(/\b\w/g, (c) => c.toUpperCase())
                      .replace(/\bAi\b/g, 'AI')
                      .replace(/\bApi\b/g, 'API')}
                  </span>
                  {draftPath.expectedCoverage && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-emerald-400 tabular-nums">
                        Essential Topic Coverage:{' '}
                        {draftPath.expectedCoverage.coveragePercent}%
                      </span>
                    </>
                  )}
                </div>

                {draftPath.expectedCoverage && (
                  <div className="p-3.5 rounded-lg border border-white/10 bg-[#0B0E14] space-y-2 text-xs">
                    <div className="font-medium text-slate-200">
                      Topic Coverage Verification (
                      {draftPath.expectedCoverage.coveredEssentialTopics.length}/
                      {draftPath.expectedCoverage.essentialTopics.length}{' '}
                      essential topics)
                    </div>
                    {draftPath.expectedCoverage.coveredEssentialTopics.length >
                      0 && (
                      <div className="text-slate-400">
                        Covered:{' '}
                        <span className="text-slate-200">
                          {draftPath.expectedCoverage.coveredEssentialTopics.join(
                            ', '
                          )}
                        </span>
                      </div>
                    )}
                    {draftPath.expectedCoverage.missingEssentialTopics.length >
                      0 && (
                      <div className="text-amber-300">
                        Noted omissions:{' '}
                        {draftPath.expectedCoverage.missingEssentialTopics.join(
                          ', '
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="divide-y divide-white/8 rounded-xl border border-white/10 bg-[#0B0E14]">
                {draftPath.milestones.map((ms, msIdx) => (
                  <div key={ms.id} className="p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex-1">
                        <label
                          htmlFor={`ms-title-${ms.id}`}
                          className="sr-only"
                        >
                          Milestone {msIdx + 1} title
                        </label>
                        <input
                          id={`ms-title-${ms.id}`}
                          type="text"
                          value={ms.title}
                          onChange={(e) =>
                            updateMilestoneTitle(msIdx, e.target.value)
                          }
                          className="w-full bg-transparent border-b border-white/10 focus:border-blue-500 pb-1 text-sm font-semibold text-white focus:outline-none"
                        />
                      </div>
                      <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                        {ms.estimatedHours}h
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">
                      Outcome: {ms.outcome}
                    </p>

                    <div className="divide-y divide-white/6 pt-2 border-t border-white/6">
                      {ms.modules.map((mod, modIdx) => (
                        <div key={mod.id} className="py-2.5 first:pt-1 last:pb-0 space-y-1">
                          <div className="flex items-center justify-between gap-3">
                            <label
                              htmlFor={`mod-title-${mod.id}`}
                              className="sr-only"
                            >
                              Module title
                            </label>
                            <input
                              id={`mod-title-${mod.id}`}
                              type="text"
                              value={mod.title}
                              onChange={(e) =>
                                updateModuleTitle(msIdx, modIdx, e.target.value)
                              }
                              className="flex-1 bg-transparent border-b border-transparent focus:border-blue-500 text-xs font-semibold text-slate-100 focus:outline-none"
                            />
                            <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                              {mod.lessons.length} lessons · {mod.estimatedMinutes}m
                            </span>
                          </div>
                          <p className="text-xs text-slate-400">
                            {mod.rationale}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer for review step */}
        {step === 'review' && draftPath && (
          <div className="px-6 py-4 border-t border-white/8 bg-[#0E121B] flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-white/10 text-sm font-medium text-slate-300 hover:text-white hover:bg-white/5"
            >
              Keep as Draft
            </button>
            <button
              type="button"
              onClick={handleApprovePath}
              disabled={approving}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              {approving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Activating...</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>Approve & Activate Path</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
