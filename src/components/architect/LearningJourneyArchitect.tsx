import { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  History,
  Loader2,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  DiagnosticTurnResponse,
  DraftCurriculumVersion,
  DraftRefineMessage,
  LearningPath,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';
import { validateGoalPrompt } from '../../utils/progression';

interface LearningJourneyArchitectProps {
  initialSubjectPrompt?: string;
  initialDraftPath?: LearningPath | null;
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

function normalizeTechAcronyms(text: string): string {
  return text
    .replace(/\bFastapi\b/gi, 'FastAPI')
    .replace(/\bAi\b/gi, 'AI')
    .replace(/\bApi\b/gi, 'API')
    .replace(/\bApis\b/gi, 'APIs')
    .replace(/\bLlm\b/gi, 'LLM')
    .replace(/\bLlms\b/gi, 'LLMs')
    .replace(/\bRag\b/gi, 'RAG')
    .replace(/\bSql\b/gi, 'SQL')
    .replace(/\bCli\b/gi, 'CLI')
    .replace(/\bHttp\b/gi, 'HTTP')
    .replace(/\bJson\b/gi, 'JSON')
    .replace(/\bSse\b/gi, 'SSE');
}

function formatTargetProficiency(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Practical readiness';
  if (!trimmed.includes(' ') || trimmed.includes('_')) {
    const titleCased = trimmed
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (c) => c.toUpperCase());
    return normalizeTechAcronyms(titleCased);
  }
  const sentenceCased = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return normalizeTechAcronyms(sentenceCased);
}

function formatLessonModeLabel(format: string): string {
  switch (format) {
    case 'coding_and_debugging':
      return 'Hands-on Code';
    case 'troubleshooting_and_cli':
      return 'CLI Lab';
    case 'cloud_and_operations':
      return 'Cloud / Ops Lab';
    case 'architecture_and_design':
      return 'Architecture Lab';
    case 'conceptual_and_mathematical':
      return 'Concept';
    default:
      return 'Hands-on';
  }
}

const DRAFT_VERSIONS_STORAGE_PREFIX = 'skillforge:draft-versions:';

function loadVersionsLocal(pathId: string): DraftCurriculumVersion[] {
  try {
    const raw = window.localStorage.getItem(`${DRAFT_VERSIONS_STORAGE_PREFIX}${pathId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DraftCurriculumVersion[]) : [];
  } catch {
    return [];
  }
}

function saveVersionsLocal(pathId: string, versions: DraftCurriculumVersion[]): void {
  try {
    window.localStorage.setItem(
      `${DRAFT_VERSIONS_STORAGE_PREFIX}${pathId}`,
      JSON.stringify(versions)
    );
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function buildFallbackV1(path: LearningPath): DraftCurriculumVersion {
  const milestones = structuredClone(path.milestones);
  const moduleCount = milestones.reduce((s, ms) => s + ms.modules.length, 0);
  const lessonCount = milestones.reduce(
    (s, ms) => s + ms.modules.reduce((mS, m) => mS + m.lessons.length, 0),
    0
  );
  const totalMinutes = milestones.reduce(
    (s, ms) =>
      s +
      ms.modules.reduce(
        (mS, m) => mS + m.lessons.reduce((lS, l) => lS + l.estimatedMinutes, 0),
        0
      ),
    0
  );
  return {
    id: `ver-1-${path.id}`,
    versionNumber: 1,
    label: 'Initial draft',
    summary: 'AI-generated curriculum blueprint',
    createdAt: path.createdAt || new Date().toISOString(),
    title: path.title,
    overallObjective: path.overallObjective,
    suggestedDurationWeeks: path.suggestedDurationWeeks,
    milestones,
    lessonCount,
    moduleCount,
    totalMinutes,
  };
}

function resolveInitialVersions(path: LearningPath): {
  versions: DraftCurriculumVersion[];
  activeId: string;
} {
  const remote = Array.isArray(path.draftVersions) ? path.draftVersions : [];
  const local = loadVersionsLocal(path.id);
  const byId = new Map<string, DraftCurriculumVersion>();
  for (const v of [...remote, ...local]) {
    if (v && typeof v.id === 'string') {
      byId.set(v.id, v);
    }
  }
  const merged = Array.from(byId.values()).sort(
    (a, b) => a.versionNumber - b.versionNumber
  );
  const versions = merged.length > 0 ? merged : [buildFallbackV1(path)];
  const activeId =
    (path.activeDraftVersionId &&
    versions.some((v) => v.id === path.activeDraftVersionId)
      ? path.activeDraftVersionId
      : versions[versions.length - 1].id);
  return { versions, activeId };
}

function computeInitialExpandedModules(
  path: LearningPath,
  forceExpandModuleIds?: string[]
): Record<string, boolean> {
  const totalModCount = path.milestones.reduce(
    (sum, ms) => sum + ms.modules.length,
    0
  );
  const forceSet = new Set(forceExpandModuleIds ?? []);
  const result: Record<string, boolean> = {};
  path.milestones.forEach((ms, msIdx) => {
    ms.modules.forEach((mod) => {
      result[mod.id] =
        forceSet.has(mod.id) || totalModCount <= 6 || msIdx === 0;
    });
  });
  return result;
}

export function LearningJourneyArchitect({
  initialSubjectPrompt = '',
  initialDraftPath = null,
  onClose,
  onPathApproved,
}: LearningJourneyArchitectProps) {
  const initialVersionMeta = initialDraftPath
    ? resolveInitialVersions(initialDraftPath)
    : null;

  const [step, setStep] = useState<'goal' | 'diagnostic' | 'review'>(
    initialDraftPath ? 'review' : 'goal'
  );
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

  // Draft curriculum state for learner review, version comparison, & AI refinement before approval
  const [draftPath, setDraftPath] = useState<LearningPath | null>(
    initialDraftPath
  );
  const [draftVersions, setDraftVersions] = useState<DraftCurriculumVersion[]>(
    initialVersionMeta?.versions ?? []
  );
  const [activeVersionId, setActiveVersionId] = useState<string | null>(
    initialVersionMeta?.activeId ?? null
  );
  const [refineHistory, setRefineHistory] = useState<DraftRefineMessage[]>([]);
  const [refineInput, setRefineInput] = useState('');
  const [refiningDraft, setRefiningDraft] = useState(false);
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>(
    initialDraftPath ? computeInitialExpandedModules(initialDraftPath) : {}
  );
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
      const { versions, activeId } = resolveInitialVersions(generated.learningPath);
      setDraftVersions(versions);
      setActiveVersionId(activeId);
      saveVersionsLocal(generated.learningPath.id, versions);
      setRefineHistory([]);
      setExpandedModules(computeInitialExpandedModules(generated.learningPath));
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

  const toggleModuleExpanded = (moduleId: string) => {
    setExpandedModules((prev) => ({
      ...prev,
      [moduleId]: !prev[moduleId],
    }));
  };

  const setAllModulesExpanded = (expanded: boolean) => {
    if (!draftPath) return;
    const next: Record<string, boolean> = {};
    for (const ms of draftPath.milestones) {
      for (const mod of ms.modules) {
        next[mod.id] = expanded;
      }
    }
    setExpandedModules(next);
  };

  const handleSelectVersion = (versionId: string) => {
    if (!draftPath) return;
    const target = draftVersions.find((v) => v.id === versionId);
    if (!target) return;
    const nextPath: LearningPath = {
      ...draftPath,
      title: target.title,
      overallObjective: target.overallObjective,
      suggestedDurationWeeks: target.suggestedDurationWeeks,
      milestones: structuredClone(target.milestones),
      activeDraftVersionId: target.id,
    };
    setDraftPath(nextPath);
    setActiveVersionId(target.id);
    if (target.changedModuleIds && target.changedModuleIds.length > 0) {
      setExpandedModules((prev) => {
        const merged = { ...prev };
        for (const modId of target.changedModuleIds ?? []) {
          merged[modId] = true;
        }
        return merged;
      });
    }
  };

  const handleRefineSubmit = async (promptOverride?: string) => {
    if (!draftPath || refiningDraft) return;
    const message = (promptOverride ?? refineInput).trim();
    if (!message) return;

    setApiError(null);
    if (!promptOverride) setRefineInput('');
    const nextChatHistory = refineHistory.map((m) => ({
      role: m.role,
      content: m.content,
    }));
    setRefineHistory((prev) => [...prev, { role: 'user', content: message }]);
    setRefiningDraft(true);

    try {
      const resp = await apiClient.refineCurriculumDraft(draftPath.id, {
        message,
        history: nextChatHistory,
        baseVersionId: activeVersionId ?? undefined,
        baseDraft: {
          title: draftPath.title,
          overallObjective: draftPath.overallObjective,
          suggestedDurationWeeks: draftPath.suggestedDurationWeeks,
          milestones: draftPath.milestones,
        },
      });

      if (resp.mode === 'patch' && resp.version) {
        const incoming = resp.version;
        const fromPath = Array.isArray(resp.learningPath.draftVersions)
          ? resp.learningPath.draftVersions
          : [];
        const byId = new Map<string, DraftCurriculumVersion>();
        for (const v of [...draftVersions, ...fromPath, incoming]) {
          byId.set(v.id, v);
        }
        const mergedVersions = Array.from(byId.values()).sort(
          (a, b) => a.versionNumber - b.versionNumber
        );
        setDraftVersions(mergedVersions);
        setActiveVersionId(incoming.id);
        saveVersionsLocal(draftPath.id, mergedVersions);
        setDraftPath({
          ...resp.learningPath,
          draftVersions: mergedVersions,
          activeDraftVersionId: incoming.id,
        });
        if (resp.changedModuleIds.length > 0) {
          setExpandedModules((prev) => {
            const next = { ...prev };
            for (const mId of resp.changedModuleIds) next[mId] = true;
            return next;
          });
        }
        setRefineHistory((prev) => [
          ...prev,
          {
            role: 'assistant',
            content: resp.assistantReply,
            versionId: incoming.id,
            changeSummary: resp.changeSummary,
          },
        ]);
      } else {
        setRefineHistory((prev) => [
          ...prev,
          { role: 'assistant', content: resp.assistantReply },
        ]);
      }
    } catch (err) {
      setApiError(
        err instanceof Error ? err.message : 'Failed to refine curriculum draft.'
      );
    } finally {
      setRefiningDraft(false);
    }
  };

  const handleApprovePath = async () => {
    if (!draftPath || approving) return;
    setApproving(true);
    setApiError(null);
    try {
      await apiClient.updatePath(draftPath.id, {
        title: draftPath.title,
        overallObjective: draftPath.overallObjective,
        suggestedDurationWeeks: draftPath.suggestedDurationWeeks,
        milestones: draftPath.milestones,
        draftVersions,
        ...(activeVersionId ? { activeDraftVersionId: activeVersionId } : {}),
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
      <div
        className={`w-full ${
          step === 'review' ? 'max-w-6xl' : 'max-w-4xl'
        } max-h-[90vh] bg-[#111622] border border-white/12 rounded-xl flex flex-col overflow-hidden transition-[max-width] duration-200`}
      >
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

          {step === 'review' && draftPath && (() => {
            const totalModules = draftPath.milestones.reduce(
              (sum, ms) => sum + ms.modules.length,
              0
            );
            const totalLessons = draftPath.milestones.reduce(
              (sum, ms) =>
                sum + ms.modules.reduce((mSum, m) => mSum + m.lessons.length, 0),
              0
            );
            const totalMinutes = draftPath.milestones.reduce(
              (sum, ms) =>
                sum +
                ms.modules.reduce(
                  (mSum, m) =>
                    mSum +
                    m.lessons.reduce((lSum, l) => lSum + l.estimatedMinutes, 0),
                  0
                ),
              0
            );
            const totalHoursRounded = Math.max(
              1,
              Math.round((totalMinutes / 60) * 10) / 10
            );
            const allExpanded =
              totalModules > 0 &&
              draftPath.milestones.every((ms) =>
                ms.modules.every((mod) => Boolean(expandedModules[mod.id]))
              );

            const activeVersion =
              draftVersions.find((v) => v.id === activeVersionId) ??
              draftVersions[draftVersions.length - 1];
            const changedLessonSet = new Set(activeVersion?.changedLessonIds ?? []);
            const changedModuleSet = new Set(activeVersion?.changedModuleIds ?? []);
            const baselineLessonCount = draftVersions[0]?.lessonCount ?? totalLessons;

            const refineSuggestions = [
              'Explain why the milestones are ordered this way',
              'Add a missing real-world topic or workflow',
              'Add more hands-on depth & edge-case testing',
              'Trim to core essentials for faster completion',
            ];

            return (
              <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_350px] gap-6 items-start">
                {/* Left pane: Syllabus + Version Switcher */}
                <div className="space-y-5 min-w-0">
                  <div className="p-3.5 rounded-lg border border-blue-500/25 bg-blue-500/[0.06] text-xs text-slate-200 leading-relaxed">
                    Inspect the micro-lessons below, edit titles directly, or use the{' '}
                    <strong>Ask or Refine Draft</strong> panel to question or customize
                    your syllabus. Lesson 1 is ready immediately; remaining micro-lessons
                    auto-build on first open and are saved permanently.
                  </div>

                  {/* Draft Version Switcher */}
                  {draftVersions.length > 0 && (
                    <div className="rounded-lg border border-white/10 bg-[#0B0E14] p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 font-medium text-slate-200">
                          <History className="w-3.5 h-3.5 text-cyan-400" />
                          <span>Draft Versions ({draftVersions.length})</span>
                        </div>
                        {activeVersion && draftVersions.length > 1 && (
                          <span className="text-[11px] text-slate-400 truncate">
                            Viewing v{activeVersion.versionNumber}: {activeVersion.label}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {draftVersions.map((ver) => {
                          const isCurrent = ver.id === activeVersion?.id;
                          const deltaVsV1 = ver.lessonCount - baselineLessonCount;
                          return (
                            <button
                              key={ver.id}
                              type="button"
                              onClick={() => handleSelectVersion(ver.id)}
                              title={`${ver.label} — ${ver.summary} (${new Date(ver.createdAt).toLocaleTimeString()})`}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border text-xs transition-colors ${
                                isCurrent
                                  ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-100 font-medium'
                                  : 'border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.07] hover:text-white'
                              }`}
                            >
                              <span className="font-mono text-[11px] font-semibold">
                                v{ver.versionNumber}
                              </span>
                              <span className="truncate max-w-[140px]">{ver.label}</span>
                              <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                                · {ver.lessonCount}l
                                {ver.versionNumber > 1 && deltaVsV1 !== 0
                                  ? ` (${deltaVsV1 > 0 ? `+${deltaVsV1}` : deltaVsV1})`
                                  : ''}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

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

                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                      <span className="px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10">
                        Subject: {draftPath.subject}
                      </span>
                      <span className="px-2.5 py-1 rounded-md bg-cyan-500/10 border border-cyan-500/25 text-cyan-200 font-mono tabular-nums">
                        {totalLessons} {totalLessons === 1 ? 'micro-lesson' : 'micro-lessons'} ·{' '}
                        {totalModules} {totalModules === 1 ? 'module' : 'modules'}
                      </span>
                      <span className="px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10 font-mono tabular-nums">
                        ~{totalHoursRounded}h total · {draftPath.suggestedDurationWeeks} weeks
                      </span>
                      <span className="px-2.5 py-1 rounded-md bg-white/[0.04] border border-white/10">
                        Target: {formatTargetProficiency(draftPath.desiredProficiency)}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-400">
                        Curriculum Syllabus
                      </span>
                      <button
                        type="button"
                        onClick={() => setAllModulesExpanded(!allExpanded)}
                        className="text-xs text-cyan-400 hover:text-cyan-300 transition-colors"
                      >
                        {allExpanded ? 'Collapse all' : 'Expand all'}
                      </button>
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
                            {ms.modules.map((mod, modIdx) => {
                              const isExpanded = Boolean(expandedModules[mod.id]);
                              const modChanged = changedModuleSet.has(mod.id);
                              return (
                                <div
                                  key={mod.id}
                                  className={`py-2.5 first:pt-1 last:pb-0 space-y-2 ${
                                    modChanged ? 'pl-2 border-l-2 border-cyan-400/70' : ''
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <button
                                      type="button"
                                      onClick={() => toggleModuleExpanded(mod.id)}
                                      aria-expanded={isExpanded}
                                      aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${mod.title}`}
                                      className="p-1 -ml-1 rounded text-slate-400 hover:text-white hover:bg-white/5 shrink-0"
                                    >
                                      {isExpanded ? (
                                        <ChevronDown className="w-3.5 h-3.5" />
                                      ) : (
                                        <ChevronRight className="w-3.5 h-3.5" />
                                      )}
                                    </button>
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
                                      {mod.lessons.length}{' '}
                                      {mod.lessons.length === 1 ? 'lesson' : 'lessons'} ·{' '}
                                      {mod.estimatedMinutes}m
                                    </span>
                                  </div>
                                  <p className="text-xs text-slate-400 pl-6">
                                    {mod.rationale}
                                  </p>

                                  {isExpanded && mod.lessons.length > 0 && (
                                    <ol className="pl-6 pt-1 space-y-1">
                                      {mod.lessons.map((les, lesIdx) => {
                                        const isReadyNow =
                                          les.generatedByModel !== 'outline_pending_expansion';
                                        const lesChanged = changedLessonSet.has(les.id);
                                        return (
                                          <li
                                            key={les.id}
                                            className={`flex items-center justify-between gap-3 py-1 px-2.5 rounded-md border text-xs ${
                                              lesChanged
                                                ? 'bg-cyan-500/[0.08] border-cyan-500/35'
                                                : 'bg-white/[0.025] border-white/6'
                                            }`}
                                          >
                                            <div className="flex items-center gap-2 min-w-0">
                                              <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                                                {String(lesIdx + 1).padStart(2, '0')}
                                              </span>
                                              <span className="text-slate-200 truncate">
                                                {les.title}
                                              </span>
                                            </div>
                                            <div className="flex items-center gap-2 shrink-0">
                                              {lesChanged && (
                                                <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 text-[10px] font-medium text-cyan-200">
                                                  Updated
                                                </span>
                                              )}
                                              <span className="px-1.5 py-0.5 rounded bg-white/[0.05] text-[10px] text-slate-300">
                                                {formatLessonModeLabel(les.format)}
                                              </span>
                                              {isReadyNow ? (
                                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-[10px] font-medium text-emerald-300">
                                                  Ready
                                                </span>
                                              ) : (
                                                <span className="px-1.5 py-0.5 rounded bg-white/[0.04] text-[10px] text-slate-400">
                                                  On-demand
                                                </span>
                                              )}
                                              <span className="font-mono text-[11px] text-slate-400 tabular-nums w-8 text-right">
                                                {les.estimatedMinutes}m
                                              </span>
                                            </div>
                                          </li>
                                        );
                                      })}
                                    </ol>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Right sticky pane: Ask or Refine Draft AI Copilot */}
                <aside className="rounded-xl border border-white/10 bg-[#0B0E14] flex flex-col lg:sticky lg:top-0 max-h-[68vh] overflow-hidden">
                  <div className="px-4 py-3 border-b border-white/8 flex items-start gap-2.5">
                    <Sparkles className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                    <div>
                      <h3 className="text-xs font-semibold text-white">
                        Ask or Refine Draft
                      </h3>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Ask questions or request additions, removals, or reordering. Every edit saves a new version.
                      </p>
                    </div>
                  </div>

                  <div className="flex-1 overflow-y-auto p-3.5 space-y-3 text-xs">
                    {refineHistory.length === 0 ? (
                      <div className="space-y-2.5">
                        <p className="text-slate-400 leading-relaxed">
                          Try asking about this syllabus or requesting targeted edits from{' '}
                          <span className="font-mono text-slate-200">
                            v{activeVersion?.versionNumber ?? 1}
                          </span>
                          :
                        </p>
                        <div className="space-y-1.5">
                          {refineSuggestions.map((suggestion) => (
                            <button
                              key={suggestion}
                              type="button"
                              disabled={refiningDraft}
                              onClick={() => handleRefineSubmit(suggestion)}
                              className="w-full text-left px-3 py-2 rounded-lg border border-white/8 bg-white/[0.02] hover:bg-white/[0.06] hover:border-cyan-500/35 text-slate-200 transition-colors disabled:opacity-50"
                            >
                              {suggestion}
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : (
                      refineHistory.map((item, idx) => {
                        const linkedVersion = item.versionId
                          ? draftVersions.find((v) => v.id === item.versionId)
                          : undefined;
                        return (
                          <div
                            key={idx}
                            className={`rounded-lg p-3 space-y-1.5 ${
                              item.role === 'user'
                                ? 'bg-blue-600/15 border border-blue-500/25 text-slate-100 ml-4'
                                : 'bg-[#111622] border border-white/8 text-slate-200 mr-2'
                            }`}
                          >
                            <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">
                              {item.role === 'user' ? 'You' : 'Curriculum Copilot'}
                            </div>
                            <div className="leading-relaxed whitespace-pre-wrap">
                              {item.content}
                            </div>
                            {linkedVersion && (
                              <div className="pt-1 flex items-center justify-between gap-2 border-t border-white/8">
                                <span className="text-[11px] font-mono text-cyan-300 truncate">
                                  Created v{linkedVersion.versionNumber}
                                  {item.changeSummary ? ` · ${item.changeSummary}` : ''}
                                </span>
                                {linkedVersion.id !== activeVersion?.id && (
                                  <button
                                    type="button"
                                    onClick={() => handleSelectVersion(linkedVersion.id)}
                                    className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 shrink-0 underline"
                                  >
                                    View v{linkedVersion.versionNumber}
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}

                    {refiningDraft && (
                      <div className="flex items-center gap-2 text-slate-400 p-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-400" />
                        <span>Analyzing draft & applying changes...</span>
                      </div>
                    )}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleRefineSubmit();
                    }}
                    className="p-3 border-t border-white/8 flex items-center gap-2 bg-[#0E121B]"
                  >
                    <input
                      type="text"
                      value={refineInput}
                      onChange={(e) => setRefineInput(e.target.value)}
                      disabled={refiningDraft}
                      placeholder={`Ask or edit v${activeVersion?.versionNumber ?? 1}...`}
                      className="flex-1 min-w-0 rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none disabled:opacity-50"
                    />
                    <button
                      type="submit"
                      disabled={refiningDraft || !refineInput.trim()}
                      aria-label="Send refinement request"
                      className="p-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white transition-colors shrink-0"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </form>
                </aside>
              </div>
            );
          })()}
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
                  <span>
                    Approve &amp; Activate
                    {(() => {
                      const cur =
                        draftVersions.find((v) => v.id === activeVersionId) ??
                        draftVersions[draftVersions.length - 1];
                      return cur && draftVersions.length > 1
                        ? ` v${cur.versionNumber}`
                        : ' Path';
                    })()}
                  </span>
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
