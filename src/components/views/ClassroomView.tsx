import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bookmark,
  BookmarkCheck,
  Brain,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  Code2,
  Columns2,
  ExternalLink,
  FileCheck2,
  Lightbulb,
  List,
  Loader2,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AdaptiveExplanationResponse,
  EnrichmentErrorCategory,
  ExplanationRequestMode,
  Lesson,
  OrchestratorRecommendation,
  PathEnrichmentStatusResponse,
  PracticeAttemptRecord,
  PracticeMode,
  PracticeSessionPublic,
  PracticeSubmissionPayload,
  ProgressionGate,
  TutoringSession,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { ApiRequestError, apiClient } from '../../services/apiClient';
import {
  formatEnrichmentAttemptDetail,
  formatEnrichmentFailureBanner,
  resolveChallengePanelState,
  shouldAutoPrioritizeLesson,
  shouldPollEnrichmentStatus,
} from '../../utils/classroomEnrichment';
import {
  createClassroomChallengeLoader,
  makePracticeCacheKey,
} from '../../utils/classroomChallengeLoader';
import { buildAdaptiveExplanationRequest } from '../../utils/adaptiveExplanationUi';
import {
  buildYourTaskBriefing,
  extractStarterCodeAndCleanPrompt,
  formatInteractionTypeLabel,
  getPracticeActionState,
  makePracticeClientRequestId,
  pickPreferredPracticeSession,
  shouldHideSpoilerCriteria,
  splitStructuredCriteria,
} from '../../utils/adaptivePracticeUi';
import { resolveChallengeInteractionType } from '../../../shared/challengeUtils';
import {
  getClassroomPresentation,
  type LessonExplanationMode,
  resolveDisplayedLessonContent,
} from '../../utils/lessonLayout';
import { type ClassroomOrchestratorIntent } from '../../utils/orchestratorUi';
import { classifyScheduleStatus } from '../../utils/retention';
import {
  makeTutoringClientRequestId,
  pickRelevantTutoringSession,
} from '../../utils/socraticTutorUi';
import { type PracticeBusyAction } from '../classroom/AdaptivePracticePanel';
import {
  AITutorDrawer,
  type TutorDrawerTab,
  type TutorExplanationEntry,
} from '../classroom/AITutorDrawer';
import { LessonChallengeSection } from '../classroom/LessonChallengeSection';
import { CodeBlock } from '../common/CodeBlock';
import {
  expandInlineNumberedSteps,
  renderInline,
  RichText,
} from '../common/RichText';

interface ClassroomViewProps {
  workspace: WorkspaceSnapshot;
  selectedPathId: string | null;
  selectedModuleId: string | null;
  selectedLessonId: string | null;
  onSelectLesson: (pathId: string, moduleId: string, lessonId: string) => void;
  onExitClassroom?: () => void;
  onWorkspaceRefresh: () => Promise<void>;
  onOpenAssessment: (moduleId: string) => void;
  onOpenRetentionReview: (scheduleId?: string) => void;
  onExecuteRecommendation?: (rec: OrchestratorRecommendation) => void;
  orchestratorIntent?: ClassroomOrchestratorIntent | null;
  onConsumeOrchestratorIntent?: () => void;
}

type LessonTab = 'concept' | 'examples' | 'practice';

const inFlightLessonEnrichments = new Map<string, Promise<unknown>>();

export function ClassroomView({
  workspace,
  selectedPathId,
  selectedModuleId,
  selectedLessonId,
  onSelectLesson,
  onExitClassroom,
  onWorkspaceRefresh,
  onOpenAssessment,
  onOpenRetentionReview,
  onExecuteRecommendation,
  orchestratorIntent,
  onConsumeOrchestratorIntent,
}: ClassroomViewProps) {
  const activePath =
    workspace.learningPaths.find((p) => p.id === selectedPathId) ??
    workspace.learningPaths.find((p) => p.status === 'active') ??
    workspace.learningPaths[0];

  const firstMod = activePath?.milestones[0]?.modules[0];
  const activeMod =
    activePath?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === selectedModuleId) ?? firstMod;

  const activeLesson: Lesson | undefined =
    activeMod?.lessons.find((l) => l.id === selectedLessonId) ??
    activeMod?.lessons[0];

  const [lessonTab, setLessonTab] = useState<LessonTab>('concept');
  const [syllabusOpen, setSyllabusOpen] = useState(true);
  const [splitStudio, setSplitStudio] = useState(true);
  const [ideCollapsed, setIdeCollapsed] = useState(false);
  const [ideWidthPercent, setIdeWidthPercent] = useState<number>(() => {
    try {
      const stored = Number(window.localStorage.getItem('skillforge:ide-width-pct'));
      if (Number.isFinite(stored) && stored >= 26 && stored <= 72) return stored;
    } catch {
      // ignore storage errors
    }
    return 54;
  });
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [readProgress, setReadProgress] = useState(0);
  const [preparingLesson, setPreparingLesson] = useState(false);
  const [enrichmentStatus, setEnrichmentStatus] =
    useState<PathEnrichmentStatusResponse | null>(null);
  const [enrichmentFailuresByLesson, setEnrichmentFailuresByLesson] = useState<
    Record<
      string,
      {
        message: string;
        category?: EnrichmentErrorCategory | null;
        code?: string | null;
      }
    >
  >({});
  const [retryingLessonId, setRetryingLessonId] = useState<string | null>(null);
  const [simplifyingLesson, setSimplifyingLesson] = useState(false);
  const [explanationMode, setExplanationMode] = useState<LessonExplanationMode>('original');
  const [togglingComplete, setTogglingComplete] = useState(false);
  const [tutorDrawerOpen, setTutorDrawerOpen] = useState(false);
  const [tutorDrawerTab, setTutorDrawerTab] = useState<TutorDrawerTab>('explain');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [adaptiveCompId, setAdaptiveCompId] = useState<string | undefined>(undefined);
  const [adaptiveLoading, setAdaptiveLoading] = useState(false);
  const [adaptiveRequestMode, setAdaptiveRequestMode] =
    useState<ExplanationRequestMode | null>(null);
  const [adaptiveError, setAdaptiveError] = useState<string | null>(null);
  const [adaptiveResponse, setAdaptiveResponse] =
    useState<AdaptiveExplanationResponse | null>(null);
  const [explanationHistoryByLesson, setExplanationHistoryByLesson] = useState<
    Record<string, TutorExplanationEntry[]>
  >({});
  const [tutorSession, setTutorSession] = useState<TutoringSession | null>(null);
  const [tutorSessionsForLesson, setTutorSessionsForLesson] = useState<
    TutoringSession[]
  >([]);
  const [tutorLoadingList, setTutorLoadingList] = useState(false);
  const [tutorBusyAction, setTutorBusyAction] = useState<
    'start' | 'respond' | 'hint' | 'explain' | 'verify' | 'status' | null
  >(null);
  const [tutorError, setTutorError] = useState<string | null>(null);
  const [tutorConflictError, setTutorConflictError] = useState(false);
  const [practiceSession, setPracticeSession] =
    useState<PracticeSessionPublic | null>(null);
  const [practiceLoadingList, setPracticeLoadingList] = useState(false);
  const [practiceBusyAction, setPracticeBusyAction] =
    useState<PracticeBusyAction>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const [practiceConflictError, setPracticeConflictError] = useState(false);
  const [practiceReloadTick, setPracticeReloadTick] = useState(0);
  const [moreContextOpen, setMoreContextOpen] = useState(false);
  const [hintsOpen, setHintsOpen] = useState(false);
  const [progressionGates, setProgressionGates] = useState<ProgressionGate[]>(
    []
  );
  const [lockedModuleNotice, setLockedModuleNotice] = useState<{
    moduleTitle: string;
    reason: string;
  } | null>(null);
  const practiceSectionRef = useRef<HTMLDivElement | null>(null);
  const instructionsScrollRef = useRef<HTMLDivElement | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const lastIntentKeyRef = useRef<number | null>(null);
  const autoExpandedLessonIdsRef = useRef<Set<string>>(new Set());
  const localFailedLessonIdsRef = useRef<Set<string>>(new Set());
  const refreshedReadyIdsRef = useRef<Set<string>>(new Set());
  const challengeLoaderRef = useRef(createClassroomChallengeLoader());
  const effectiveCompetencyId =
    adaptiveCompId && activeMod?.competencyIds.includes(adaptiveCompId)
      ? adaptiveCompId
      : activeMod?.competencyIds[0];

  useEffect(() => {
    setExplanationMode('original');
  }, [activeLesson?.id]);

  // Seed already-enriched lessons into refreshedReadyIdsRef so opening Classroom doesn't extra-refresh
  useEffect(() => {
    if (!activePath?.id) {
      setEnrichmentStatus(null);
      return;
    }
    for (const ms of activePath.milestones) {
      for (const m of ms.modules) {
        for (const l of m.lessons) {
          if (l.generatedByModel !== 'outline_pending_expansion') {
            refreshedReadyIdsRef.current.add(l.id);
          }
        }
      }
    }
  }, [activePath?.id, activePath?.updatedAt]);

  // Fetch queue preparation status for the active path & poll only while background jobs remain active
  useEffect(() => {
    if (!activePath?.id) return;
    const pathId = activePath.id;
    let cancelled = false;

    const refreshQueueStatus = async () => {
      try {
        const nextStatus = await apiClient.getPathEnrichmentStatus(pathId);
        if (cancelled) return;
        setEnrichmentStatus(nextStatus);

        const activeLesId = activeLesson?.id;
        const activeIsPending =
          activeLesson?.generatedByModel === 'outline_pending_expansion';
        let anyNewReady = false;
        let activeJustReady = false;
        for (const [lid, item] of Object.entries(nextStatus.lessons)) {
          if (item.state === 'ready' && !refreshedReadyIdsRef.current.has(lid)) {
            refreshedReadyIdsRef.current.add(lid);
            anyNewReady = true;
            if (lid === activeLesId && activeIsPending) {
              activeJustReady = true;
            }
          }
          if (item.state === 'failed') {
            localFailedLessonIdsRef.current.add(lid);
          }
        }

        if (anyNewReady) {
          await onWorkspaceRefresh();
          if (!cancelled && activeJustReady) {
            setPracticeReloadTick((t) => t + 1);
          }
        }
      } catch {
        // Status polling must never break active Classroom reading/editing
      }
    };

    void refreshQueueStatus();
    const shouldPoll =
      shouldPollEnrichmentStatus(enrichmentStatus) ||
      activeLesson?.generatedByModel === 'outline_pending_expansion';
    if (!shouldPoll) {
      return () => {
        cancelled = true;
      };
    }

    const timer = window.setInterval(() => {
      void refreshQueueStatus();
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    activePath?.id,
    activeLesson?.id,
    activeLesson?.generatedByModel,
    enrichmentStatus?.counts.processing,
    enrichmentStatus?.counts.queued,
    onWorkspaceRefresh,
  ]);

  // Prioritize an opened outline-only lesson ONCE (never auto-retry on failure or re-render)
  useEffect(() => {
    const statusLoadedForPath = Boolean(
      activePath?.id && enrichmentStatus?.learningPathId === activePath.id
    );
    const statusItem = activeLesson?.id
      ? enrichmentStatus?.lessons[activeLesson.id]
      : undefined;

    if (
      !activePath?.id ||
      !activeMod?.id ||
      !activeLesson?.id ||
      !shouldAutoPrioritizeLesson({
        lesson: activeLesson,
        statusLoadedForPath,
        statusItem,
        alreadyAttemptedIds: autoExpandedLessonIdsRef.current,
        localFailedLessonIds: localFailedLessonIdsRef.current,
      })
    ) {
      return;
    }

    let cancelled = false;
    const targetPathId = activePath.id;
    const targetModId = activeMod.id;
    const targetLessonId = activeLesson.id;
    const enrichKey = `${targetPathId}:${targetModId}:${targetLessonId}:prioritize`;

    // Record attempt BEFORE issuing the request so failures never loop on re-render/refresh
    autoExpandedLessonIdsRef.current.add(targetLessonId);
    setPreparingLesson(true);
    setErrorMsg(null);

    let reqPromise = inFlightLessonEnrichments.get(enrichKey);
    if (!reqPromise) {
      reqPromise = apiClient
        .prioritizeLessonEnrichment(targetPathId, {
          moduleId: targetModId,
          lessonId: targetLessonId,
        })
        .finally(() => {
          inFlightLessonEnrichments.delete(enrichKey);
        });
      inFlightLessonEnrichments.set(enrichKey, reqPromise);
    }

    reqPromise
      .then((res) => {
        if (cancelled) return;
        const typed = res as { status: PathEnrichmentStatusResponse };
        if (typed?.status) {
          setEnrichmentStatus(typed.status);
          const item = typed.status.lessons[targetLessonId];
          if (item?.state === 'failed') {
            localFailedLessonIdsRef.current.add(targetLessonId);
            setEnrichmentFailuresByLesson((prev) => ({
              ...prev,
              [targetLessonId]: {
                message:
                  item.errorMessage || 'Could not prepare lesson content.',
                category: item.errorCategory,
                code: item.errorCode,
              },
            }));
          }
        }
      })
      .catch((err) => {
        if (cancelled) return;
        localFailedLessonIdsRef.current.add(targetLessonId);
        const apiErr = err instanceof ApiRequestError ? err : null;
        setEnrichmentFailuresByLesson((prev) => ({
          ...prev,
          [targetLessonId]: {
            message:
              err instanceof Error ? err.message : 'Could not prepare lesson content.',
            category: apiErr?.errorCategory ?? null,
            code: apiErr?.code ?? null,
          },
        }));
      })
      .finally(() => {
        if (!cancelled) {
          setPreparingLesson(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    activePath?.id,
    activeMod?.id,
    activeLesson,
    enrichmentStatus,
  ]);

  const handleExplicitRetryEnrichment = useCallback(async () => {
    if (!activePath?.id || !activeMod?.id || !activeLesson?.id) return;
    const targetLessonId = activeLesson.id;
    setRetryingLessonId(targetLessonId);
    setErrorMsg(null);
    localFailedLessonIdsRef.current.delete(targetLessonId);
    setEnrichmentFailuresByLesson((prev) => {
      const next = { ...prev };
      delete next[targetLessonId];
      return next;
    });
    try {
      const res = await apiClient.retryLessonEnrichment(activePath.id, {
        moduleId: activeMod.id,
        lessonId: targetLessonId,
      });
      setEnrichmentStatus(res.status);
      if (res.status.lessons[targetLessonId]?.state === 'ready') {
        await onWorkspaceRefresh();
        setPracticeReloadTick((t) => t + 1);
      }
    } catch (err) {
      localFailedLessonIdsRef.current.add(targetLessonId);
      const apiErr = err instanceof ApiRequestError ? err : null;
      setEnrichmentFailuresByLesson((prev) => ({
        ...prev,
        [targetLessonId]: {
          message:
            err instanceof Error ? err.message : 'Retry request failed.',
          category: apiErr?.errorCategory ?? null,
          code: apiErr?.code ?? null,
        },
      }));
    } finally {
      setRetryingLessonId(null);
    }
  }, [activePath?.id, activeMod?.id, activeLesson?.id, onWorkspaceRefresh]);

  useEffect(() => {
    setErrorMsg(null);
    setLessonTab('concept');
    setLockedModuleNotice(null);
    setReadProgress(0);
    if (instructionsScrollRef.current) {
      instructionsScrollRef.current.scrollTop = 0;
    }
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [activeLesson?.id]);

  // Smooth drag-to-resize splitter between Instructions and IDE panel
  useEffect(() => {
    if (!isDraggingSplit) return;
    const handlePointerMove = (e: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const rightPx = rect.right - e.clientX;
      const nextPct = Math.round(
        Math.min(72, Math.max(26, (rightPx / rect.width) * 100))
      );
      setIdeWidthPercent(nextPct);
    };
    const handlePointerUp = () => {
      setIsDraggingSplit(false);
      try {
        window.localStorage.setItem(
          'skillforge:ide-width-pct',
          String(ideWidthPercent)
        );
      } catch {
        // ignore
      }
    };
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };
  }, [isDraggingSplit, ideWidthPercent]);

  useEffect(() => {
    setAdaptiveCompId(activeMod?.competencyIds[0]);
    setAdaptiveError(null);
    setAdaptiveResponse(null);
    setAdaptiveRequestMode(null);
    setTutorError(null);
    setTutorConflictError(false);
    setPracticeError(null);
    setPracticeConflictError(false);
  }, [activeLesson?.id, activeMod?.id]);

  useEffect(() => {
    if (!activePath?.id || !activeMod?.id || !activeLesson?.id) {
      setTutorSession(null);
      setTutorSessionsForLesson([]);
      return;
    }

    let cancelled = false;
    setTutorLoadingList(true);
    apiClient
      .listTutoringSessions({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
      })
      .then(({ sessions }) => {
        if (cancelled) return;
        setTutorSessionsForLesson(sessions);
        const preferred = pickRelevantTutoringSession(
          sessions,
          adaptiveCompId ?? activeMod.competencyIds[0]
        );
        setTutorSession(preferred);
      })
      .catch(() => {
        if (!cancelled) {
          setTutorSessionsForLesson([]);
          setTutorSession(null);
        }
      })
      .finally(() => {
        if (!cancelled) setTutorLoadingList(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    activePath?.id,
    activeMod?.id,
    activeLesson?.id,
    activeLesson?.generatedByModel,
    adaptiveCompId,
    practiceReloadTick,
  ]);

  useEffect(() => {
    setMoreContextOpen(false);
    setHintsOpen(false);
    if (!activePath?.id || !activeMod?.id || !activeLesson?.id) {
      challengeLoaderRef.current.setActiveKey(null);
      setPracticeSession(null);
      setPracticeLoadingList(false);
      return;
    }

    if (activeLesson.generatedByModel === 'outline_pending_expansion') {
      challengeLoaderRef.current.setActiveKey(null);
      setPracticeSession(null);
      setPracticeLoadingList(false);
      return;
    }

    const cacheKey = makePracticeCacheKey(
      activePath.id,
      activeMod.id,
      activeLesson.id,
      activeLesson.generatedByModel
    );
    let cancelled = false;
    void challengeLoaderRef.current.loadLesson({
      key: cacheKey,
      learningPathId: activePath.id,
      moduleId: activeMod.id,
      lessonId: activeLesson.id,
      competencyId: effectiveCompetencyId,
      hasExercises: activeLesson.exercises.length > 0,
      fetchSessions: (q) => apiClient.listPracticeSessions(q),
      startSession: (q) =>
        apiClient.startPracticeSession({
          ...q,
          source: 'lesson_challenge',
          clientRequestId: makePracticeClientRequestId('autostart'),
        }),
      onState: (next) => {
        if (cancelled) return;
        setPracticeSession(next.session);
        setPracticeLoadingList(next.initialLoading);
      },
    });

    return () => {
      cancelled = true;
    };
  }, [
    activePath?.id,
    activeMod?.id,
    activeLesson?.id,
    activeLesson?.generatedByModel,
    activeLesson?.exercises.length,
    effectiveCompetencyId,
    practiceReloadTick,
  ]);

  useEffect(() => {
    if (!activePath?.id || !activeMod?.id || !activeLesson?.id) {
      setProgressionGates([]);
      return;
    }
    let cancelled = false;
    apiClient
      .getOrchestratorPlan({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        competencyId: adaptiveCompId ?? activeMod.competencyIds[0],
      })
      .then(({ plan }) => {
        if (!cancelled) {
          setProgressionGates(plan.progressionGates ?? []);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProgressionGates([]);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activePath?.id, activeMod?.id, activeLesson?.id, adaptiveCompId, workspace]);

  useEffect(() => {
    if (
      !orchestratorIntent ||
      lastIntentKeyRef.current === orchestratorIntent.requestKey ||
      !activePath?.id ||
      !activeMod?.id ||
      !activeLesson?.id
    ) {
      return;
    }
    if (
      orchestratorIntent.learningPathId !== activePath.id ||
      orchestratorIntent.moduleId !== activeMod.id ||
      orchestratorIntent.lessonId !== activeLesson.id
    ) {
      return;
    }

    lastIntentKeyRef.current = orchestratorIntent.requestKey;
    if (orchestratorIntent.competencyId) {
      setAdaptiveCompId(orchestratorIntent.competencyId);
    }

    if (orchestratorIntent.kind === 'explain') {
      setTutorDrawerTab('explain');
      setTutorDrawerOpen(true);
      void handleRequestAdaptiveExplanation(
        orchestratorIntent.explanationMode ?? 'explain_differently'
      );
    } else if (orchestratorIntent.kind === 'tutor') {
      setTutorDrawerTab('socratic');
      setTutorDrawerOpen(true);
      if (!tutorSession || tutorSession.status !== 'active') {
        void handleStartTutorSession({});
      }
    } else if (orchestratorIntent.kind === 'practice') {
      setLessonTab('practice');
      setTimeout(() => {
        practiceSectionRef.current?.scrollIntoView({
          behavior: 'smooth',
          block: 'start',
        });
      }, 60);
      if (!practiceSession || practiceSession.status !== 'active') {
        void handleStartPracticeSession({
          preferredMode: orchestratorIntent.practiceMode,
          source: 'lesson_challenge',
        });
      }
    }

    onConsumeOrchestratorIntent?.();
  }, [orchestratorIntent, activePath?.id, activeMod?.id, activeLesson?.id]);

  if (!activePath || !activeMod || !activeLesson) {
    return (
      <div className="h-full flex items-center justify-center p-8 bg-[#0B0E14]">
        <div className="max-w-md w-full p-8 rounded-xl border border-white/10 bg-[#111622] text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-white">
            Classroom Ready
          </h1>
          <p className="text-sm text-slate-400">
            Approve or create a learning path first to begin studying lessons.
          </p>
          {onExitClassroom && (
            <button
              type="button"
              onClick={onExitClassroom}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Back to My Paths</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const displayedLesson = resolveDisplayedLessonContent(activeLesson, explanationMode);
  const presentation = getClassroomPresentation(displayedLesson);
  const flattenedLessons = activePath.milestones.flatMap((ms) =>
    ms.modules.flatMap((mod) =>
      mod.lessons.map((les) => ({ moduleId: mod.id, lesson: les }))
    )
  );
  const currentIndex = flattenedLessons.findIndex(
    (entry) => entry.lesson.id === activeLesson.id
  );
  const prevEntry = currentIndex > 0 ? flattenedLessons[currentIndex - 1] : null;
  const nextEntry =
    currentIndex >= 0 && currentIndex < flattenedLessons.length - 1
      ? flattenedLessons[currentIndex + 1]
      : null;

  const completedInPath = flattenedLessons.filter(({ lesson }) =>
    workspace.progressRecords.some((r) => r.lessonId === lesson.id && r.completed)
  ).length;
  const pathCompletionPercent =
    flattenedLessons.length > 0
      ? Math.round((completedInPath / flattenedLessons.length) * 100)
      : 0;

  const isCompleted = workspace.progressRecords.some(
    (r) => r.lessonId === activeLesson.id && r.completed
  );
  const challengePassed = Boolean(
    practiceSession?.attempts.some((a) => a.evaluation.outcome === 'correct')
  );
  const isBookmarked = workspace.bookmarks.some(
    (b) => b.lessonId === activeLesson.id
  );

  const isLastLessonInModule =
    activeMod.lessons[activeMod.lessons.length - 1]?.id === activeLesson.id;

  const handleToggleComplete = async () => {
    setTogglingComplete(true);
    setErrorMsg(null);
    try {
      await apiClient.toggleLessonProgress({
        learningPathId: activePath.id,
        lessonId: activeLesson.id,
        completed: !isCompleted,
        timeSpentMinutes: activeLesson.estimatedMinutes,
      });
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update progress.');
    } finally {
      setTogglingComplete(false);
    }
  };

  const handleToggleBookmark = async () => {
    setErrorMsg(null);
    try {
      await apiClient.toggleBookmark({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        lessonTitle: activeLesson.title,
      });
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update bookmark.');
    }
  };

  const handleSimplifyLesson = async () => {
    if (activeLesson.simplifiedVersion) {
      setExplanationMode('simplified');
      return;
    }
    setSimplifyingLesson(true);
    setErrorMsg(null);
    try {
      await apiClient.enrichLesson({
        pathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        mode: 'simplified',
      });
      await onWorkspaceRefresh();
      setExplanationMode('simplified');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not generate simplified explanation.'
      );
    } finally {
      setSimplifyingLesson(false);
    }
  };

  const renderExplanationModeControl = () => {
    const activeStatusItem = enrichmentStatus?.lessons[activeLesson.id];
    const activeFailure =
      activeStatusItem?.state === 'failed'
        ? {
            message: activeStatusItem.errorMessage,
            category: activeStatusItem.errorCategory,
            code: activeStatusItem.errorCode,
          }
        : enrichmentFailuresByLesson[activeLesson.id];

    if (
      activeLesson.generatedByModel === 'outline_pending_expansion' &&
      activeFailure
    ) {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-red-400/30 bg-red-500/10 text-[11px] font-medium text-red-200 whitespace-nowrap">
          <AlertTriangle className="w-3 h-3" />
          <span>Preparation failed</span>
        </span>
      );
    }

    const isStubPending =
      preparingLesson || activeLesson.generatedByModel === 'outline_pending_expansion';
    if (isStubPending) {
      const queueLabel =
        activeStatusItem?.state === 'queued'
          ? 'Waiting in queue...'
          : 'Being prepared...';
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-cyan-400/20 bg-cyan-500/8 text-[11px] font-medium text-cyan-200 whitespace-nowrap">
          {activeStatusItem?.state === 'queued' ? (
            <Clock className="w-3 h-3 text-amber-300" />
          ) : (
            <Loader2 className="w-3 h-3 animate-spin" />
          )}
          <span>{queueLabel}</span>
        </span>
      );
    }

    if (activeLesson.simplifiedVersion) {
      return (
        <div
          role="group"
          aria-label="Explanation style"
          data-testid="lesson-explanation-toggle"
          className="inline-flex items-center rounded-full border border-white/12 bg-[#0B0E14] p-0.5 text-[11px] font-medium shrink-0"
        >
          <button
            type="button"
            aria-pressed={explanationMode === 'original'}
            onClick={() => setExplanationMode('original')}
            className={`px-2.5 py-0.5 rounded-full transition-colors whitespace-nowrap ${
              explanationMode === 'original'
                ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Original
          </button>
          <button
            type="button"
            aria-pressed={explanationMode === 'simplified'}
            onClick={() => setExplanationMode('simplified')}
            className={`px-2.5 py-0.5 rounded-full transition-colors whitespace-nowrap inline-flex items-center gap-1 ${
              explanationMode === 'simplified'
                ? 'bg-emerald-500/20 text-emerald-200 border border-emerald-400/35'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-2.5 h-2.5" />
            <span>Simplified</span>
          </button>
        </div>
      );
    }

    return (
      <button
        type="button"
        data-testid="lesson-simplify-btn"
        onClick={handleSimplifyLesson}
        disabled={simplifyingLesson}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-cyan-400/25 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] font-medium text-cyan-300 disabled:opacity-50 whitespace-nowrap"
        title="Generate a plain-English version with everyday analogies (you can switch back anytime)"
      >
        {simplifyingLesson ? (
          <>
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>Simplifying...</span>
          </>
        ) : (
          <>
            <Sparkles className="w-3 h-3" />
            <span>Simplify</span>
          </>
        )}
      </button>
    );
  };

  const moduleCompetencies = workspace.competencies.filter(
    (c) =>
      c.learningPathId === activePath.id &&
      activeMod.competencyIds.includes(c.id)
  );

  const EXPLANATION_MODE_LABELS: Record<ExplanationRequestMode, string> = {
    help_understand: 'Clarification',
    explain_differently: 'Explain Differently',
    practical_example: 'Another Example',
    simplify_concept: 'Simplified',
    understand_mistake: 'Understand Mistake',
  };

  const handleRequestAdaptiveExplanation = async (
    mode: ExplanationRequestMode,
    questionOverride?: string
  ) => {
    if (adaptiveLoading) return;
    setAdaptiveLoading(true);
    setAdaptiveRequestMode(mode);
    setAdaptiveError(null);

    try {
      const payload = buildAdaptiveExplanationRequest({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        competencyId: adaptiveCompId ?? moduleCompetencies[0]?.id,
        requestMode: mode,
        learnerQuestion: questionOverride ?? '',
        currentResponse: adaptiveResponse,
      });
      const result = await apiClient.explainLesson(payload);
      setAdaptiveResponse(result);
      const entry: TutorExplanationEntry = {
        id: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        mode,
        modeLabel: EXPLANATION_MODE_LABELS[mode] ?? mode,
        ...(questionOverride?.trim()
          ? { learnerQuestion: questionOverride.trim() }
          : {}),
        response: result,
        createdAt: new Date().toISOString(),
      };
      setExplanationHistoryByLesson((prev) => ({
        ...prev,
        [activeLesson.id]: [entry, ...(prev[activeLesson.id] ?? [])],
      }));
    } catch (err) {
      setAdaptiveError(
        err instanceof Error
          ? err.message
          : 'Failed to generate adaptive explanation.'
      );
    } finally {
      setAdaptiveLoading(false);
    }
  };

  const applyTutorMutationError = (err: unknown, fallback: string) => {
    const isConflict =
      err instanceof ApiRequestError &&
      (err.status === 409 || err.code === 'CONCURRENT_SESSION_UPDATE');
    setTutorConflictError(isConflict);
    setTutorError(err instanceof Error ? err.message : fallback);
  };

  const upsertTutorSessionState = (updated: TutoringSession) => {
    setTutorSession(updated);
    setTutorSessionsForLesson((prev) => [
      updated,
      ...prev.filter((s) => s.id !== updated.id),
    ]);
  };

  const handleStartTutorSession = async (params: {
    learnerQuestion?: string;
    forceNew?: boolean;
  }) => {
    if (tutorBusyAction) return;
    setTutorBusyAction('start');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const result = await apiClient.startTutoringSession({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        competencyId: adaptiveCompId ?? moduleCompetencies[0]?.id,
        ...(params.learnerQuestion?.trim()
          ? { learnerQuestion: params.learnerQuestion.trim() }
          : {}),
        forceNew: Boolean(params.forceNew),
        clientRequestId: makeTutoringClientRequestId('start'),
      });
      upsertTutorSessionState(result.session);
    } catch (err) {
      applyTutorMutationError(err, 'Failed to start Socratic tutoring session.');
    } finally {
      setTutorBusyAction(null);
    }
  };

  const handleSubmitTutorResponse = async (
    learnerResponse: string
  ): Promise<boolean> => {
    if (!tutorSession || tutorBusyAction) return false;
    setTutorBusyAction('respond');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const result = await apiClient.respondTutoringSession(tutorSession.id, {
        learnerResponse,
        expectedVersion: tutorSession.version,
        clientRequestId: makeTutoringClientRequestId('resp'),
      });
      upsertTutorSessionState(result.session);
      if (
        result.evidenceRecorded ||
        result.updatedKnowledgeNode ||
        result.session.status === 'completed'
      ) {
        await onWorkspaceRefresh().catch(() => undefined);
      }
      return true;
    } catch (err) {
      applyTutorMutationError(err, 'Failed to evaluate your response.');
      return false;
    } finally {
      setTutorBusyAction(null);
    }
  };

  const handleRequestTutorHint = async () => {
    if (!tutorSession || tutorBusyAction) return;
    setTutorBusyAction('hint');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const result = await apiClient.requestTutoringHint(tutorSession.id, {
        expectedVersion: tutorSession.version,
        clientRequestId: makeTutoringClientRequestId('hint'),
      });
      upsertTutorSessionState(result.session);
    } catch (err) {
      applyTutorMutationError(err, 'Could not generate next progressive hint.');
    } finally {
      setTutorBusyAction(null);
    }
  };

  const handleRequestTutorExplanation = async () => {
    if (!tutorSession || tutorBusyAction) return;
    setTutorBusyAction('explain');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const result = await apiClient.requestTutoringWorkedExplanation(
        tutorSession.id,
        {
          expectedVersion: tutorSession.version,
          clientRequestId: makeTutoringClientRequestId('explain'),
        }
      );
      upsertTutorSessionState(result.session);
    } catch (err) {
      applyTutorMutationError(err, 'Could not generate worked explanation.');
    } finally {
      setTutorBusyAction(null);
    }
  };

  const handleStartTutorVerification = async () => {
    if (!tutorSession || tutorBusyAction) return;
    setTutorBusyAction('verify');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const result = await apiClient.startTutoringVerification(tutorSession.id, {
        expectedVersion: tutorSession.version,
        clientRequestId: makeTutoringClientRequestId('verify'),
      });
      upsertTutorSessionState(result.session);
    } catch (err) {
      applyTutorMutationError(
        err,
        'Could not launch independent verification challenge.'
      );
    } finally {
      setTutorBusyAction(null);
    }
  };

  const handleToggleTutorPause = async (action: 'abandon' | 'resume') => {
    if (!tutorSession || tutorBusyAction) return;
    setTutorBusyAction('status');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const result = await apiClient.updateTutoringSessionStatus(
        tutorSession.id,
        {
          action,
          expectedVersion: tutorSession.version,
          clientRequestId: makeTutoringClientRequestId('status'),
        }
      );
      upsertTutorSessionState(result.session);
    } catch (err) {
      applyTutorMutationError(err, 'Could not update session status.');
    } finally {
      setTutorBusyAction(null);
    }
  };

  const handleReloadTutorSession = async () => {
    if (!tutorSession) return;
    setTutorBusyAction('status');
    setTutorError(null);
    setTutorConflictError(false);
    try {
      const { session: latest } = await apiClient.getTutoringSession(
        tutorSession.id
      );
      upsertTutorSessionState(latest);
    } catch (err) {
      applyTutorMutationError(err, 'Could not reload latest tutoring session.');
    } finally {
      setTutorBusyAction(null);
    }
  };

  const applyPracticeMutationError = (err: unknown, fallback: string) => {
    const isConflict =
      err instanceof ApiRequestError &&
      (err.status === 409 ||
        err.code === 'CONCURRENT_SESSION_UPDATE' ||
        err.code === 'EXERCISE_ALREADY_SUBMITTED');
    setPracticeConflictError(isConflict);
    setPracticeError(err instanceof Error ? err.message : fallback);
  };

  const currentPracticeCacheKey = () =>
    activePath?.id && activeMod?.id && activeLesson?.id
      ? makePracticeCacheKey(
          activePath.id,
          activeMod.id,
          activeLesson.id,
          activeLesson.generatedByModel
        )
      : null;

  const upsertPracticeSessionState = (
    updated: PracticeSessionPublic,
    targetKey?: string | null
  ) => {
    const resolvedKey = targetKey ?? currentPracticeCacheKey();
    if (!resolvedKey) {
      setPracticeSession(updated);
      return;
    }
    challengeLoaderRef.current.recordMutation({
      key: resolvedKey,
      session: updated,
      onState: setPracticeSession,
    });
  };

  const handleStartPracticeSession = async (params: {
    preferredMode?: PracticeMode;
    source?: 'lesson_challenge' | 'adaptive';
    forceNew?: boolean;
  }) => {
    if (practiceBusyAction) return;
    const mutationKey = currentPracticeCacheKey();
    setPracticeBusyAction('start');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.startPracticeSession({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        competencyId: effectiveCompetencyId ?? moduleCompetencies[0]?.id,
        ...(params.preferredMode ? { preferredMode: params.preferredMode } : {}),
        ...(params.source ? { source: params.source } : {}),
        forceNew: Boolean(params.forceNew),
        clientRequestId: makePracticeClientRequestId('pstart'),
      });
      upsertPracticeSessionState(result.session, mutationKey);
    } catch (err) {
      applyPracticeMutationError(
        err,
        'Failed to start lesson challenge.'
      );
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleSubmitPracticeAnswer = async (
    submission: PracticeSubmissionPayload
  ): Promise<PracticeAttemptRecord | null> => {
    if (!practiceSession || practiceBusyAction) return null;
    const mutationKey = currentPracticeCacheKey();
    setPracticeBusyAction('submit');
    setPracticeError(null);
    setPracticeConflictError(false);
    let unlockedSession: PracticeSessionPublic | null = null;
    try {
      let targetSession = practiceSession;
      if (targetSession.currentExerciseSubmitted) {
        const unlocked = await apiClient.nextPracticeExercise(targetSession.id, {
          retryCurrent: true,
          expectedVersion: targetSession.version,
          clientRequestId: makePracticeClientRequestId('pretry'),
        });
        targetSession = unlocked.session;
        unlockedSession = targetSession;
      }

      const result = await apiClient.submitPracticeAnswer(targetSession.id, {
        submission,
        expectedVersion: targetSession.version,
        clientRequestId: makePracticeClientRequestId('psubmit'),
      });
      upsertPracticeSessionState(result.session, mutationKey);
      const latestAttempt =
        result.session.attempts[result.session.attempts.length - 1] ?? null;
      const passedNow = latestAttempt?.evaluation.outcome === 'correct';
      if (passedNow && !isCompleted) {
        await apiClient
          .toggleLessonProgress({
            learningPathId: activePath.id,
            lessonId: activeLesson.id,
            completed: true,
            timeSpentMinutes: activeLesson.estimatedMinutes,
          })
          .catch(() => undefined);
      }
      if (passedNow || result.evidenceRecorded || result.updatedKnowledgeNode) {
        await onWorkspaceRefresh().catch(() => undefined);
      }
      return latestAttempt;
    } catch (err) {
      if (unlockedSession) {
        upsertPracticeSessionState(unlockedSession, mutationKey);
      }
      applyPracticeMutationError(
        err,
        'Failed to evaluate your practice submission.'
      );
      return null;
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleRequestPracticeHint = async (requestWorkedSolution = false) => {
    if (!practiceSession || practiceBusyAction) return;
    const mutationKey = currentPracticeCacheKey();
    setPracticeBusyAction(requestWorkedSolution ? 'worked_solution' : 'hint');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.requestPracticeHint(practiceSession.id, {
        requestWorkedSolution,
        expectedVersion: practiceSession.version,
        clientRequestId: makePracticeClientRequestId(
          requestWorkedSolution ? 'psol' : 'phint'
        ),
      });
      upsertPracticeSessionState(result.session, mutationKey);
    } catch (err) {
      applyPracticeMutationError(
        err,
        requestWorkedSolution
          ? 'Could not reveal worked solution.'
          : 'Could not reveal the next hint.'
      );
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleNextPracticeExercise = async (
    preferredMode?: PracticeMode,
    retryCurrent = false
  ) => {
    if (!practiceSession || practiceBusyAction) return;
    const mutationKey = currentPracticeCacheKey();
    setPracticeBusyAction('next');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.nextPracticeExercise(practiceSession.id, {
        ...(preferredMode ? { preferredMode } : {}),
        ...(retryCurrent ? { retryCurrent: true } : {}),
        expectedVersion: practiceSession.version,
        clientRequestId: makePracticeClientRequestId(
          retryCurrent ? 'pretry' : 'pnext'
        ),
      });
      upsertPracticeSessionState(result.session, mutationKey);
    } catch (err) {
      applyPracticeMutationError(
        err,
        retryCurrent
          ? 'Could not reset challenge for retry.'
          : 'Could not generate the next challenge.'
      );
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleUpdatePracticeStatus = async (
    action: 'complete' | 'abandon' | 'resume'
  ) => {
    if (!practiceSession || practiceBusyAction) return;
    const mutationKey = currentPracticeCacheKey();
    setPracticeBusyAction('status');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.updatePracticeSessionStatus(
        practiceSession.id,
        {
          action,
          expectedVersion: practiceSession.version,
          clientRequestId: makePracticeClientRequestId('pstatus'),
        }
      );
      upsertPracticeSessionState(result.session, mutationKey);
      if (action === 'complete') {
        await onWorkspaceRefresh().catch(() => undefined);
      }
    } catch (err) {
      applyPracticeMutationError(err, 'Could not update practice session status.');
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleReloadPracticeSession = async () => {
    if (!practiceSession) return;
    const mutationKey = currentPracticeCacheKey();
    setPracticeBusyAction('status');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const { session: latest } = await apiClient.getPracticeSession(
        practiceSession.id
      );
      upsertPracticeSessionState(latest, mutationKey);
    } catch (err) {
      applyPracticeMutationError(
        err,
        'Could not reload latest practice session.'
      );
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const pathSchedules = (workspace.reviewSchedules ?? []).filter(
    (s) => s.learningPathId === activePath.id
  );
  const retentionPool =
    pathSchedules.length > 0 ? pathSchedules : (workspace.reviewSchedules ?? []);
  const dueRetention = retentionPool.find((s) => {
    const st = classifyScheduleStatus(s);
    return st === 'overdue' || st === 'due';
  });

  const showSyllabus = syllabusOpen;
  const lockedModuleGateById = new Map(
    progressionGates
      .filter((g) => g.scopeType === 'module')
      .map((g) => [g.scopeId, g])
  );
  const activeModuleGate = lockedModuleGateById.get(activeMod.id) ?? null;

  const renderDiagram = () => {
    if (!activeLesson.diagram || activeLesson.diagram.nodes.length === 0) {
      return null;
    }
    const { title, nodes, edges } = activeLesson.diagram;
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    return (
      <div className="space-y-4">
        <h2 className="font-display text-base font-semibold text-white">
          {title}
        </h2>

        {edges && edges.length > 0 && (
          <div className="p-4 rounded-lg bg-[#0B0E14] border border-white/8 space-y-2.5">
            <div className="text-xs font-medium text-slate-400">
              Flow Sequence
            </div>
            <ol className="space-y-2">
              {edges.map((edge, idx) => {
                const fromNode = nodeById.get(edge.from);
                const toNode = nodeById.get(edge.to);
                return (
                  <li
                    key={`${edge.from}-${edge.to}-${idx}`}
                    className="flex flex-wrap items-center gap-2 text-xs text-slate-200"
                  >
                    <span className="font-mono text-slate-400 tabular-nums w-4">
                      {idx + 1}.
                    </span>
                    <span className="font-medium text-blue-300">
                      {fromNode?.label || edge.from}
                    </span>
                    <ArrowRight
                      className="w-3.5 h-3.5 text-slate-500 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="text-slate-400 italic">{edge.label}</span>
                    <ArrowRight
                      className="w-3.5 h-3.5 text-slate-500 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="font-medium text-slate-100">
                      {toNode?.label || edge.to}
                    </span>
                  </li>
                );
              })}
            </ol>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {nodes.map((node) => (
            <div
              key={node.id}
              className="p-3.5 rounded-lg bg-[#0D111A] border border-white/6 space-y-1"
            >
              <div className="text-xs font-mono text-blue-300">{node.label}</div>
              <div className="text-xs text-slate-300 leading-relaxed">
                {node.role}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderDeepDiveSections = (includeDiagram: boolean) => {
    if (!presentation.hasDeepDiveContent && !(includeDiagram && presentation.hasDiagram)) {
      return null;
    }
    return (
      <div className="pt-5 border-t border-white/8 space-y-5">
        {activeLesson.problemSolved && (
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-white">
              Problem This Solves
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              {activeLesson.problemSolved}
            </p>
          </div>
        )}

        {displayedLesson.internalMechanics && (
          <div className="space-y-2">
            <h3 className="text-sm font-semibold text-white">
              How It Works Step-by-Step
            </h3>
            <RichText text={displayedLesson.internalMechanics} />
          </div>
        )}

        {activeLesson.whenToUse && (
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-blue-300">
              When to Use This
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              {activeLesson.whenToUse}
            </p>
          </div>
        )}

        {(activeLesson.commonMistakes?.length ?? 0) > 0 && (
          <div className="space-y-1.5">
            <h3 className="text-sm font-semibold text-amber-300">
              Common Pitfalls to Avoid
            </h3>
            <ul className="list-disc pl-5 text-sm text-slate-300 space-y-1.5">
              {activeLesson.commonMistakes!.map((m, i) => (
                <li key={i}>{renderInline(m)}</li>
              ))}
            </ul>
          </div>
        )}

        {activeLesson.relationToPrevious && (
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-200">
              Connection to Prior Concepts
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed">
              {activeLesson.relationToPrevious}
            </p>
          </div>
        )}

        {includeDiagram && presentation.hasDiagram && (
          <div className="pt-3 border-t border-white/8">{renderDiagram()}</div>
        )}
      </div>
    );
  };

  const renderConceptContent = () => (
    <div className="space-y-6">
      <div className="space-y-2 max-w-[68ch]">
        <h2 className="font-display text-base font-semibold text-white">
          Why This Matters
        </h2>
        <RichText text={displayedLesson.motivation} />
      </div>

      <div className="pt-5 border-t border-white/8 space-y-2 max-w-[68ch]">
        <h2 className="font-display text-base font-semibold text-white">
          Core Concept
        </h2>
        <RichText text={displayedLesson.conceptualExplanation} />
      </div>

      <div className="max-w-[68ch]">{renderDeepDiveSections(false)}</div>
    </div>
  );

  const renderExamplesAndFlow = () => (
    <div className="space-y-6">
      {presentation.hasCodeExamples && (
        <div className="space-y-5">
          <h2 className="font-display text-base font-semibold text-white">
            Worked Examples
          </h2>
          {displayedLesson.codeExamples.map((ex) => (
            <div key={ex.id} className="space-y-2.5">
              <CodeBlock
                title={ex.title}
                language={ex.language}
                code={ex.code}
              />
              <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
                {ex.explanation}
              </p>
            </div>
          ))}
        </div>
      )}

      {presentation.hasDiagram && (
        <div
          className={
            presentation.hasCodeExamples ? 'pt-5 border-t border-white/8' : ''
          }
        >
          {renderDiagram()}
        </div>
      )}

      {presentation.hasTradeoffs && (
        <div className="pt-5 border-t border-white/8 space-y-3">
          <h2 className="font-display text-base font-semibold text-white">
            Trade-offs &amp; Alternatives
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-slate-400">
                  <th className="py-2 pr-4 font-medium">Approach</th>
                  <th className="py-2 pr-4 font-medium">Strengths</th>
                  <th className="py-2 pr-4 font-medium">Limitations</th>
                  <th className="py-2 font-medium">Best Used When</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/6 text-slate-300">
                {activeLesson.tradeoffsAndAlternatives.map((row, idx) => (
                  <tr key={idx}>
                    <td className="py-2.5 pr-4 font-medium text-white align-top">
                      {row.approach}
                    </td>
                    <td className="py-2.5 pr-4 align-top">{row.pros}</td>
                    <td className="py-2.5 pr-4 align-top">{row.cons}</td>
                    <td className="py-2.5 align-top">{row.whenToUse}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );

  const activeChallengePanelState = resolveChallengePanelState({
    isPendingOutline: activeLesson.generatedByModel === 'outline_pending_expansion',
    prepState: enrichmentStatus?.lessons[activeLesson.id]?.state,
    hasLocalFailure: Boolean(enrichmentFailuresByLesson[activeLesson.id]),
  });

  const renderNonReadyChallengePanel = (
    panelState: 'preparing' | 'queued' | 'failed',
    compact = false
  ) => {
    const pad = compact ? 'p-4' : 'p-6';
    if (panelState === 'failed') {
      return (
        <div className={`${pad} space-y-3`} data-testid="challenge-panel-failed">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>Lesson Challenge</span>
          </div>
          <div className="p-4 rounded-xl border border-red-500/25 bg-red-500/8 text-xs text-red-100/90 leading-relaxed">
            Challenge unavailable while lesson preparation is failed. Click Retry in the Lesson Guide to try again.
          </div>
        </div>
      );
    }
    if (panelState === 'queued') {
      return (
        <div className={`${pad} space-y-3`} data-testid="challenge-panel-queued">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Clock className="w-4 h-4 text-amber-300 shrink-0" />
            <span>Lesson Challenge</span>
          </div>
          <div className="p-4 rounded-xl border border-amber-400/25 bg-amber-500/8 text-xs text-amber-100/90 leading-relaxed">
            Waiting in queue — challenge will load automatically once this lesson finishes preparing.
          </div>
        </div>
      );
    }
    return (
      <div className={`${pad} space-y-3`} data-testid="challenge-panel-preparing">
        <div className="flex items-center gap-2 text-sm font-semibold text-white">
          <span>Lesson Challenge</span>
        </div>
        <div className="p-4 rounded-xl border border-cyan-400/25 bg-cyan-500/8 flex items-center gap-2.5 text-xs text-cyan-100">
          <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />
          <span>Preparing lesson challenge...</span>
        </div>
      </div>
    );
  };

  const activePracticeKey =
    activePath?.id && activeMod?.id && activeLesson?.id
      ? makePracticeCacheKey(
          activePath.id,
          activeMod.id,
          activeLesson.id,
          activeLesson.generatedByModel
        )
      : null;
  const displayedPracticeSession =
    activePracticeKey && practiceSession?.lessonId === activeLesson.id
      ? practiceSession
      : activePracticeKey
        ? challengeLoaderRef.current.getCached(activePracticeKey)
        : null;
  const displayedPracticeLoading =
    activePracticeKey && displayedPracticeSession ? false : practiceLoadingList;

  const renderPracticeAndSummary = () => (
    <div className="space-y-6">
      <div ref={practiceSectionRef}>
        {activeChallengePanelState !== 'ready' ? (
          renderNonReadyChallengePanel(activeChallengePanelState, true)
        ) : (
        <LessonChallengeSection
          lessonId={activeLesson.id}
          lessonTitle={activeLesson.title}
          lessonExercise={activeLesson.exercises[0]}
          session={displayedPracticeSession}
          initialLoading={displayedPracticeLoading}
          busyAction={practiceBusyAction}
          error={practiceError}
          conflictError={practiceConflictError}
          lessonCompleted={isCompleted}
          prevLesson={prevEntry ? { title: prevEntry.lesson.title } : null}
          nextLesson={nextEntry ? { title: nextEntry.lesson.title } : null}
          onNavigatePreviousLesson={
            prevEntry
              ? () =>
                  onSelectLesson(
                    activePath.id,
                    prevEntry.moduleId,
                    prevEntry.lesson.id
                  )
              : undefined
          }
          onNavigateNextLesson={
            nextEntry
              ? () =>
                  onSelectLesson(
                    activePath.id,
                    nextEntry.moduleId,
                    nextEntry.lesson.id
                  )
              : undefined
          }
          onOpenModuleQuiz={() => onOpenAssessment(activeMod.id)}
          onStartLessonChallenge={() =>
            void handleStartPracticeSession({
              source: 'lesson_challenge',
            })
          }
          onSubmitAnswer={handleSubmitPracticeAnswer}
          onRequestHint={handleRequestPracticeHint}
          onRetryChallenge={() => void handleNextPracticeExercise(undefined, true)}
          onNextAdaptiveChallenge={() =>
            void handleNextPracticeExercise(undefined, false)
          }
          onReloadSession={handleReloadPracticeSession}
          onDismissError={() => {
            setPracticeError(null);
            setPracticeConflictError(false);
          }}
          onOpenMistakeTutor={() => {
            setTutorDrawerTab('explain');
            setTutorDrawerOpen(true);
            const latestErr = practiceSession
              ? [...practiceSession.attempts]
                  .reverse()
                  .find((a) => a.evaluation.outcome !== 'correct')
              : null;
            const mistakePrompt = latestErr
              ? `Help me understand my mistake on "${latestErr.exerciseTitle}" (${latestErr.evaluation.outcome}). Feedback: ${latestErr.evaluation.feedbackSummary}`
              : `Help me understand common mistakes on "${activeLesson.title}".`;
            void handleRequestAdaptiveExplanation(
              'understand_mistake',
              mistakePrompt
            );
          }}
        />
        )}
      </div>

      <div className="pt-5 border-t border-white/8 space-y-2 max-w-[68ch]">
        <h2 className="font-display text-base font-semibold text-white">
          Key Takeaway
        </h2>
        <p className="text-sm text-slate-300 leading-relaxed">
          {renderInline(displayedLesson.summary)}
        </p>
      </div>

      {activeLesson.resources.length > 0 && (
        <div className="pt-4 border-t border-white/8 space-y-2">
          <div className="text-xs font-medium text-slate-400">
            Further Reading
          </div>
          <ul className="space-y-1.5">
            {activeLesson.resources.map((res) => (
              <li key={res.id} className="text-xs">
                <a
                  href={res.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-blue-400 hover:text-blue-300 font-medium"
                >
                  <span>{res.title}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  const renderActiveEnrichmentFailureCard = () => {
    const activeStatusItem = enrichmentStatus?.lessons[activeLesson.id];
    const activeFailure =
      activeStatusItem?.state === 'failed'
        ? {
            message: activeStatusItem.errorMessage,
            category: activeStatusItem.errorCategory,
            code: activeStatusItem.errorCode,
          }
        : enrichmentFailuresByLesson[activeLesson.id];
    if (
      activeLesson.generatedByModel !== 'outline_pending_expansion' ||
      !activeFailure
    ) {
      return null;
    }
    const failureInfo = formatEnrichmentFailureBanner({
      errorMessage: activeFailure.message,
      errorCategory: activeFailure.category,
      errorCode: activeFailure.code,
    });
    const isRetrying = retryingLessonId === activeLesson.id;
    return (
      <div
        data-testid="lesson-enrichment-failed"
        role="alert"
        className="p-4 rounded-xl border border-red-500/30 bg-red-500/8 space-y-3"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              <span className="text-sm font-semibold text-red-100">
                {failureInfo.title}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-red-500/20 border border-red-400/30 text-[10px] font-medium text-red-200">
                {failureInfo.badge}
              </span>
            </div>
            <p className="text-xs text-red-200/90 leading-relaxed">
              {failureInfo.detail}
            </p>
          </div>
          <button
            type="button"
            data-testid="retry-lesson-enrichment-btn"
            onClick={() => void handleExplicitRetryEnrichment()}
            disabled={isRetrying}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 text-xs font-medium text-red-100 transition-colors shrink-0 disabled:opacity-50"
          >
            {isRetrying ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RotateCcw className="w-3.5 h-3.5" />
            )}
            <span>{isRetrying ? 'Retrying...' : 'Retry'}</span>
          </button>
        </div>
        <p className="text-[11px] text-slate-400">
          You can continue reading other lessons, practicing completed lessons, or asking AI Tutor without waiting.
        </p>
      </div>
    );
  };

  const renderDometrainInstructions = () => {
    const lessonExercise0 = activeLesson.exercises[0];
    const activeExercise = practiceSession?.currentExercise ?? null;
    const activeChallengeTitle = activeExercise?.title ?? lessonExercise0?.title;
    const rawChallengePrompt = activeExercise?.prompt ?? lessonExercise0?.prompt ?? '';
    const activeChallengePrompt = rawChallengePrompt
      ? extractStarterCodeAndCleanPrompt(
          rawChallengePrompt,
          activeExercise?.starterCode ?? lessonExercise0?.starterCode
        ).cleanPrompt
      : undefined;
    const activeChallengeCriteria = splitStructuredCriteria(
      (activeExercise?.instructions ?? lessonExercise0?.acceptanceCriteria ?? []).filter(
        (item) => !/^partial credit:/i.test(item.trim())
      )
    );
    const activeInteraction =
      activeExercise || lessonExercise0
        ? resolveChallengeInteractionType({
            interactionType:
              activeExercise?.interactionType ?? lessonExercise0?.interactionType,
            format: activeExercise?.format,
            responseFormat: lessonExercise0?.responseFormat,
            options: activeExercise?.options ?? lessonExercise0?.options,
            sequenceItems:
              activeExercise?.sequenceItems ?? lessonExercise0?.sequenceItems,
            starterCode:
              activeExercise?.starterCode ?? lessonExercise0?.starterCode,
            type: lessonExercise0?.type,
          })
        : null;
    const isCodeTask =
      activeInteraction === 'code_editor' || activeInteraction === 'debugging';
    const activeTargetSignature = isCodeTask
      ? activeExercise?.targetSignature ?? lessonExercise0?.targetSignature
      : undefined;
    const activeExpectedExamples =
      activeExercise?.expectedExamples ?? lessonExercise0?.expectedExamples ?? [];
    const isSetupCheck = Boolean(
      activeExercise?.options?.some((o) => o.id === 'setup_completed')
    );
    const practiceActions = getPracticeActionState(practiceSession);
    const revealedHints = activeExercise?.revealedHints ?? [];
    const totalHintsAvailable =
      activeExercise?.totalHintsAvailable ?? lessonExercise0?.hints.length ?? 0;

    const leadMotivation = displayedLesson.motivation?.trim();
    const introParagraph =
      leadMotivation && leadMotivation.length > 0
        ? leadMotivation
        : displayedLesson.objectives[0]?.statement;

    const hasMoreContext =
      presentation.hasTradeoffs ||
      presentation.hasDeepDiveContent ||
      presentation.hasDiagram;

    const contextLabels: string[] = [
      ...(presentation.hasTradeoffs ? ['Comparison & Trade-offs'] : []),
      ...(displayedLesson.internalMechanics?.trim() ? ['Step-by-Step'] : []),
      ...((displayedLesson.commonMistakes?.length ?? 0) > 0 ? ['Common Pitfalls'] : []),
      ...(presentation.hasDiagram ? ['Flow Diagram'] : []),
    ];

    const activeStatusItem = enrichmentStatus?.lessons[activeLesson.id];
    const activeFailure =
      activeStatusItem?.state === 'failed'
        ? {
            message: activeStatusItem.errorMessage,
            category: activeStatusItem.errorCategory,
            code: activeStatusItem.errorCode,
          }
        : enrichmentFailuresByLesson[activeLesson.id];

    if (activeLesson.generatedByModel === 'outline_pending_expansion') {
      const failureCard = renderActiveEnrichmentFailureCard();
      if (failureCard) {
        return failureCard;
      }

      const prepMessage =
        activeStatusItem?.state === 'queued'
          ? 'Waiting in queue — prioritized next once the current lesson finishes preparing...'
          : 'Being prepared — generating lesson guide, progressive examples, and challenge...';
      const retryDetail = formatEnrichmentAttemptDetail(activeStatusItem);

      return (
        <div className="space-y-5 animate-pulse" data-testid="lesson-preparing-skeleton">
          <div className="p-3.5 rounded-lg border border-cyan-400/25 bg-cyan-500/8 flex items-start gap-2.5 text-xs text-cyan-100">
            {activeStatusItem?.state === 'queued' ? (
              <Clock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            ) : (
              <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0 mt-0.5" />
            )}
            <div className="space-y-1 min-w-0">
              <div>{prepMessage}</div>
              {retryDetail && (
                <div className="text-[11px] text-cyan-200/75 leading-snug">
                  {retryDetail}
                </div>
              )}
            </div>
          </div>
          <div className="space-y-3">
            <div className="h-6 w-2/3 rounded bg-white/8" />
            <div className="h-4 w-full rounded bg-white/5" />
            <div className="h-4 w-5/6 rounded bg-white/5" />
          </div>
          <div className="h-28 w-full rounded-xl border border-white/8 bg-[#0A0E17]" />
          <div className="h-28 w-full rounded-xl border border-white/8 bg-[#0A0E17]" />
        </div>
      );
    }

    return (
      <div className="space-y-7">
        {/* 1. Concise Introduction (1-2 sentences + structured explanation) */}
        <div className="space-y-2.5">
          <h2 className="font-display text-lg font-bold text-white tracking-tight">
            {displayedLesson.title}
          </h2>
          {introParagraph && (
            <div className="text-sm text-slate-300 leading-relaxed">
              <RichText text={introParagraph} />
            </div>
          )}
          {displayedLesson.conceptualExplanation?.trim() && (
            <div className="pt-1">
              <RichText text={displayedLesson.conceptualExplanation} />
            </div>
          )}
        </div>

        {/* 2. Progressive Examples (2-4 examples, subject-neutral) */}
        {presentation.hasCodeExamples ? (
          <div className="space-y-6 pt-1">
            {displayedLesson.codeExamples.slice(0, 4).map((ex, idx) => (
              <div key={ex.id ?? idx} className="space-y-2">
                <div className="flex items-center gap-2.5">
                  <span className="px-1.5 py-0.5 rounded bg-cyan-500/12 border border-cyan-400/25 font-mono text-[10px] font-semibold text-cyan-300 shrink-0">
                    {String(idx + 1).padStart(2, '0')}
                  </span>
                  <h3 className="font-display text-base font-semibold text-white">
                    {ex.title}
                  </h3>
                </div>
                {ex.explanation && (
                  <p className="text-sm text-slate-300 leading-relaxed">
                    {renderInline(ex.explanation)}
                  </p>
                )}
                <CodeBlock
                  compact
                  title={ex.title}
                  language={ex.language}
                  code={ex.code}
                />
              </div>
            ))}
          </div>
        ) : (
          displayedLesson.practicalDemonstration?.trim() && (
            <div className="rounded-xl border border-white/10 bg-[#0C1018] p-4 space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
                Worked Walkthrough
              </div>
              <RichText text={displayedLesson.practicalDemonstration} />
            </div>
          )
        )}

        {/* 3. Clear Transition into Your Task + Numbered Steps + Signature + Expected I/O + Collapsible Hints */}
        {activeChallengePrompt && (() => {
          const taskBriefing = buildYourTaskBriefing({
            lessonTitle: activeLesson.title,
            interactionType: activeInteraction,
            isSetupCheck,
            rawPrompt: activeChallengePrompt,
          });
          const hideSpoilerCriteria = shouldHideSpoilerCriteria(
            activeInteraction,
            isSetupCheck
          );
          const objectiveList = activeLesson.objectives
            .map((o) => o.statement?.trim())
            .filter((s): s is string => Boolean(s));

          return (
          <div
            data-testid="lesson-your-task"
            className="pt-5 border-t border-white/10 space-y-4"
          >
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-400/30 text-[10px] font-semibold uppercase tracking-wider text-cyan-300">
                  {isSetupCheck ? 'Setup Check' : 'Your Task'}
                </span>
                {!isSetupCheck && activeInteraction && (
                  <span
                    data-testid="lesson-task-interaction-type"
                    className="px-2 py-0.5 rounded-full bg-white/6 border border-white/10 text-[10px] font-mono text-slate-300"
                  >
                    {formatInteractionTypeLabel(activeInteraction)}
                  </span>
                )}
                {activeChallengeTitle && (
                  <h3 className="font-display text-base font-semibold text-white">
                    {activeChallengeTitle}
                  </h3>
                )}
              </div>
              {taskBriefing.useBriefing ? (
                <p className="text-sm text-slate-200 leading-relaxed">
                  {taskBriefing.text}
                </p>
              ) : (
                <RichText compact text={expandInlineNumberedSteps(activeChallengePrompt)} />
              )}
            </div>

            {hideSpoilerCriteria ? (
              objectiveList.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Concepts to demonstrate
                  </div>
                  <ol className="space-y-2 text-sm text-slate-200 list-none pl-0">
                    {objectiveList.map((objText, idx) => (
                      <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                        <span className="mt-0.5 w-5 h-5 rounded-full bg-white/6 border border-white/12 flex items-center justify-center text-[11px] font-mono text-cyan-300 shrink-0">
                          {idx + 1}
                        </span>
                        <span>{renderInline(objText)}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )
            ) : (
              activeChallengeCriteria.length > 0 && (
                <ol className="space-y-2 text-sm text-slate-200 list-none pl-0">
                  {activeChallengeCriteria.map((criterion, idx) => (
                    <li key={idx} className="flex items-start gap-2.5 leading-relaxed">
                      <span className="mt-0.5 w-5 h-5 rounded-full bg-white/6 border border-white/12 flex items-center justify-center text-[11px] font-mono text-cyan-300 shrink-0">
                        {idx + 1}
                      </span>
                      <span>{renderInline(criterion)}</span>
                    </li>
                  ))}
                </ol>
              )
            )}

            {!isSetupCheck && activeTargetSignature && (
              <div className="space-y-1.5" data-testid="lesson-target-signature">
                <div className="text-xs font-semibold text-slate-300">
                  Target Signature
                </div>
                <pre className="p-3 rounded-lg bg-[#0B0F17] border border-white/10 font-mono text-xs text-cyan-200 overflow-x-auto">
                  {activeTargetSignature}
                </pre>
              </div>
            )}

            {!isSetupCheck && activeExpectedExamples.length > 0 && (
              <div className="space-y-1.5" data-testid="lesson-expected-results">
                <div className="text-xs font-semibold text-slate-300">
                  Expected Results
                </div>
                <div className="p-3 rounded-lg bg-[#0B0F17] border border-white/10 font-mono text-xs space-y-1.5 overflow-x-auto">
                  {activeExpectedExamples.map((ex, idx) => (
                    <div key={idx} className="flex flex-wrap items-baseline gap-2">
                      <span className="text-cyan-300">{ex.input}</span>
                      <span className="text-slate-500">-&gt;</span>
                      <span className="text-emerald-300">{renderInline(ex.output)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {totalHintsAvailable > 0 && (
              <div
                data-testid="lesson-task-hints"
                className="rounded-lg border border-white/10 bg-[#0C1018] overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => setHintsOpen((v) => !v)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-medium text-slate-200 hover:bg-white/3 transition-colors"
                >
                  <span className="inline-flex items-center gap-2">
                    <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                    <span>Hints</span>
                    <span className="px-1.5 py-0.5 rounded bg-white/6 text-[10px] font-mono text-slate-300">
                      {revealedHints.length}/{totalHintsAvailable}
                    </span>
                  </span>
                  <ChevronDown
                    className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                      hintsOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>
                {hintsOpen && (
                  <div className="px-3.5 pb-3 pt-1 border-t border-white/8 space-y-2.5 text-xs">
                    {revealedHints.length > 0 ? (
                      revealedHints.map((h) => (
                        <div
                          key={h.level}
                          className="p-2.5 rounded-md border border-amber-500/20 bg-amber-500/6 text-amber-100 leading-relaxed"
                        >
                          <span className="font-semibold text-amber-300">
                            Hint {h.level}:{' '}
                          </span>
                          {renderInline(h.guidance)}
                        </div>
                      ))
                    ) : (
                      <p className="text-slate-400">
                        Need a nudge? Reveal progressive hints one step at a time. Using a hint is recorded in attempt provenance.
                      </p>
                    )}
                    {practiceActions.canRequestHint && (
                      <button
                        type="button"
                        disabled={practiceBusyAction !== null}
                        onClick={() => void handleRequestPracticeHint(false)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-400/30 bg-amber-500/10 hover:bg-amber-500/20 disabled:opacity-50 text-amber-200 font-medium"
                      >
                        <Lightbulb className="w-3 h-3" />
                        <span>
                          {practiceBusyAction === 'hint'
                            ? 'Revealing Hint...'
                            : `Reveal Hint ${revealedHints.length + 1} of ${totalHintsAvailable}`}
                        </span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
          );
        })()}

        {/* 4. Key Takeaway */}
        <div className="pt-5 border-t border-white/8 space-y-1.5">
          <h3 className="font-display text-sm font-semibold text-white">
            Key Takeaway
          </h3>
          <p className="text-sm text-slate-300 leading-relaxed">
            {renderInline(displayedLesson.summary)}
          </p>
        </div>

        {/* 5. Supplementary Educational Content inside Optional More Context Accordion */}
        {hasMoreContext && (
          <div
            data-testid="lesson-more-context"
            className="rounded-xl border border-white/10 bg-[#0A0E17] overflow-hidden"
          >
            <button
              type="button"
              aria-expanded={moreContextOpen}
              onClick={() => setMoreContextOpen((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/3 transition-colors"
            >
              <div className="space-y-0.5 min-w-0">
                <div className="text-xs font-semibold text-slate-200">
                  More Context
                </div>
                {contextLabels.length > 0 && (
                  <div className="text-[11px] text-slate-400 truncate">
                    {contextLabels.join(' · ')}
                  </div>
                )}
              </div>
              <ChevronDown
                className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${
                  moreContextOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            {moreContextOpen && (
              <div className="px-4 pb-5 pt-2 border-t border-white/8 space-y-6">
                {presentation.hasTradeoffs && (
                  <div className="space-y-3">
                    <h3 className="font-display text-sm font-semibold text-white">
                      Comparison &amp; Trade-offs
                    </h3>
                    <div className="rounded-lg border border-white/10 overflow-hidden bg-[#080B12]">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead>
                          <tr className="bg-white/4 border-b border-white/10 text-slate-300">
                            <th className="py-2.5 px-3 font-semibold">Approach</th>
                            <th className="py-2.5 px-3 font-semibold">Strengths</th>
                            <th className="py-2.5 px-3 font-semibold">Best Used When</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/8 text-slate-300">
                          {activeLesson.tradeoffsAndAlternatives.map((row, idx) => (
                            <tr key={idx}>
                              <td className="py-2.5 px-3 font-medium text-white align-top">
                                {row.approach}
                              </td>
                              <td className="py-2.5 px-3 align-top leading-relaxed">
                                {row.pros}
                              </td>
                              <td className="py-2.5 px-3 align-top leading-relaxed">
                                {row.whenToUse}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {renderDeepDiveSections(true)}
              </div>
            )}
          </div>
        )}

        {activeLesson.resources.length > 0 && (
          <div className="pt-4 border-t border-white/8 space-y-2">
            <div className="text-xs font-medium text-slate-400">
              Further Reading
            </div>
            <ul className="space-y-1.5">
              {activeLesson.resources.map((res) => (
                <li key={res.id} className="text-xs">
                  <a
                    href={res.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-blue-400 hover:text-blue-300 font-medium"
                  >
                    <span>{res.title}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  };

  const useSplitStudio = splitStudio && activeLesson.exercises.length > 0;

  return (
    <div className="h-full w-full flex overflow-hidden bg-[#080A0F] text-slate-100">
      {/* Pane 1: Left Collapsible Course Outline */}
      {showSyllabus && (
        <aside
          aria-label="Course outline"
          className="relative z-10 hidden md:flex flex-col w-62 shrink-0 h-full border-r border-white/8 bg-[#0A0D14]"
        >
          <div className="h-13 shrink-0 px-3.5 border-b border-white/10 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => onExitClassroom?.()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-white transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>My Paths</span>
            </button>
            <button
              type="button"
              onClick={() => setSyllabusOpen(false)}
              aria-label="Collapse course outline"
              title="Hide outline (Zen mode)"
              className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-white/6"
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="px-4 py-3.5 border-b border-white/8 space-y-2 shrink-0">
            <div className="text-[11px] font-medium text-blue-400 truncate">
              {activePath.subject}
            </div>
            <h2 className="font-display text-sm font-semibold text-white leading-snug line-clamp-2">
              {activePath.title}
            </h2>
            <div className="space-y-1 pt-0.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                <span>
                  {completedInPath}/{flattenedLessons.length} lessons
                </span>
                <span className="font-mono text-slate-300">
                  {pathCompletionPercent}%
                </span>
              </div>
              <div
                className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden"
                aria-hidden="true"
              >
                <div
                  className="h-full bg-blue-500 transition-all"
                  style={{ width: `${pathCompletionPercent}%` }}
                />
              </div>
            </div>
          </div>

          <nav
            aria-label="Course lessons"
            className="flex-1 overflow-y-auto px-2.5 py-3 space-y-3"
          >
            {activePath.milestones.map((ms) => (
              <div key={ms.id} className="space-y-2">
                {activePath.milestones.length > 1 && (
                  <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    {ms.title}
                  </div>
                )}
                {ms.modules.map((mod) => {
                  const modGate = lockedModuleGateById.get(mod.id);
                  const modDoneCount = mod.lessons.filter((l) =>
                    workspace.progressRecords.some(
                      (r) => r.lessonId === l.id && r.completed
                    )
                  ).length;
                  return (
                    <div
                      key={mod.id}
                      className="rounded-lg border border-white/6 bg-white/1.5 p-1.5 space-y-0.5"
                    >
                      <div className="text-[11px] font-semibold text-slate-200 px-2 py-1.5 flex items-center justify-between gap-1.5">
                        <span className="truncate">{mod.title}</span>
                        <span className="inline-flex items-center gap-1 shrink-0 text-[10px] font-mono text-slate-400">
                          {modGate ? (
                            <Lock
                              className="w-3 h-3 text-amber-400/80"
                              aria-label="Module locked by prerequisite"
                            />
                          ) : (
                            <span>
                              {modDoneCount}/{mod.lessons.length}
                            </span>
                          )}
                        </span>
                      </div>
                      {mod.lessons.map((les) => {
                        const active = les.id === activeLesson.id;
                        const done = workspace.progressRecords.some(
                          (r) => r.lessonId === les.id && r.completed
                        );
                        const prepItem = enrichmentStatus?.lessons[les.id];
                        const prepState =
                          les.generatedByModel !== 'outline_pending_expansion'
                            ? 'ready'
                            : enrichmentFailuresByLesson[les.id]
                              ? 'failed'
                              : prepItem?.state ?? 'not_queued';
                        return (
                          <button
                            key={les.id}
                            type="button"
                            onClick={() => {
                              if (modGate && mod.id !== activeMod.id) {
                                setLockedModuleNotice({
                                  moduleTitle: mod.title,
                                  reason: modGate.reason,
                                });
                                return;
                              }
                              setLockedModuleNotice(null);
                              onSelectLesson(activePath.id, mod.id, les.id);
                            }}
                            aria-current={active ? 'step' : undefined}
                            className={`w-full text-left flex items-center gap-2 px-2 py-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                              active
                                ? 'bg-blue-600/20 text-white border border-blue-500/35 font-medium'
                                : modGate
                                  ? 'text-slate-500 hover:bg-white/3 border border-transparent'
                                  : 'text-slate-300 hover:bg-white/5 hover:text-white border border-transparent'
                            }`}
                          >
                            {done ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : modGate ? (
                              <Lock className="w-3 h-3 text-amber-400/70 shrink-0" />
                            ) : (
                              <Circle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            )}
                            <span className="truncate flex-1">{les.title}</span>
                            {!done && !modGate && prepState === 'processing' && (
                              <span
                                data-testid="outline-status-processing"
                                title="Being prepared"
                                className="inline-flex items-center gap-1 text-[10px] text-cyan-300 shrink-0"
                              >
                                <Loader2 className="w-3 h-3 animate-spin" />
                              </span>
                            )}
                            {!done && !modGate && prepState === 'queued' && (
                              <span
                                data-testid="outline-status-queued"
                                title="Waiting in queue"
                                className="inline-flex items-center gap-1 text-[10px] text-slate-400 shrink-0"
                              >
                                <Clock className="w-3 h-3 text-amber-300/80" />
                              </span>
                            )}
                            {!done && !modGate && prepState === 'failed' && (
                              <span
                                data-testid="outline-status-failed"
                                title="Preparation failed — click to retry"
                                className="inline-flex items-center gap-1 text-[10px] text-red-400 shrink-0"
                              >
                                <AlertTriangle className="w-3 h-3" />
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ))}
          </nav>

          {/* Pinned Previous / Next Lesson Bar (Dometrain bottom-left) */}
          <div className="p-3 border-t border-white/10 grid grid-cols-2 gap-2 shrink-0 bg-[#0B0F19]">
            <button
              type="button"
              disabled={!prevEntry}
              onClick={() => {
                if (prevEntry) {
                  onSelectLesson(
                    activePath.id,
                    prevEntry.moduleId,
                    prevEntry.lesson.id
                  );
                }
              }}
              className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg border border-white/10 bg-white/3 hover:bg-white/7 disabled:opacity-35 text-xs font-medium text-slate-200 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            {nextEntry ? (
              <button
                type="button"
                onClick={() =>
                  onSelectLesson(
                    activePath.id,
                    nextEntry.moduleId,
                    nextEntry.lesson.id
                  )
                }
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors"
              >
                <span>Next</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenAssessment(activeMod.id)}
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white transition-colors"
              >
                <FileCheck2 className="w-3.5 h-3.5" />
                <span>Quiz</span>
              </button>
            )}
          </div>
        </aside>
      )}

      {/* Main Studio Area (SkillForge Obsidian Forge Top Bar + Resizable Dual Panes) */}
      <div className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        <div
          className="h-0.5 w-full shrink-0 bg-linear-to-r from-cyan-400/70 via-blue-500/40 to-transparent"
          aria-hidden="true"
        />
        {/* Slim Studio Top Bar */}
        <header className="h-12 shrink-0 px-4 border-b border-white/8 bg-[#0A0D14] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {!showSyllabus && (
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onExitClassroom?.()}
                  aria-label="Back to paths"
                  title="Back to My Paths"
                  className="p-1.5 rounded-full border border-white/10 bg-white/3 hover:bg-white/7 text-slate-300 hover:text-white"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setSyllabusOpen(true)}
                  aria-label="Show course outline"
                  title="Show outline"
                  className="p-1.5 rounded-full border border-white/10 bg-white/3 hover:bg-white/7 text-slate-300 hover:text-white"
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            <div className="min-w-0">
              <h1 className="font-display text-sm font-semibold text-white truncate leading-tight">
                {activeLesson.title}
              </h1>
              <div className="text-[10px] font-medium uppercase tracking-wider text-cyan-400/80 truncate">
                {activeMod.title}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {useSplitStudio && (
              <button
                type="button"
                onClick={() => setIdeCollapsed((v) => !v)}
                className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border border-white/10 bg-white/3 hover:bg-white/8 text-xs font-medium text-slate-200 transition-colors"
                title={ideCollapsed ? 'Expand IDE panel' : 'Shrink IDE panel'}
              >
                {ideCollapsed ? (
                  <>
                    <PanelRightOpen className="w-3.5 h-3.5 text-cyan-400" />
                    <span className="hidden xl:inline">Expand IDE</span>
                  </>
                ) : (
                  <>
                    <PanelRightClose className="w-3.5 h-3.5 text-slate-400" />
                    <span className="hidden xl:inline">Shrink IDE</span>
                  </>
                )}
              </button>
            )}

            {activeLesson.exercises.length > 0 && (
              <button
                type="button"
                onClick={() => setSplitStudio((v) => !v)}
                className="hidden lg:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border border-white/10 bg-white/3 hover:bg-white/7 text-xs font-medium text-slate-300"
                title="Switch between Split Studio and Single Column"
              >
                {splitStudio ? (
                  <Columns2 className="w-3.5 h-3.5 text-cyan-400" />
                ) : (
                  <BookOpen className="w-3.5 h-3.5 text-slate-400" />
                )}
                <span className="hidden xl:inline">
                  {splitStudio ? 'Split' : 'Reader'}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleBookmark}
              aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark lesson'}
              title={isBookmarked ? 'Saved' : 'Save lesson'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border border-white/10 bg-white/3 hover:bg-white/7 text-xs text-slate-300"
            >
              {isBookmarked ? (
                <BookmarkCheck className="w-3.5 h-3.5 text-cyan-400" />
              ) : (
                <Bookmark className="w-3.5 h-3.5" />
              )}
            </button>

            {retentionPool.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  onOpenRetentionReview((dueRetention ?? retentionPool[0])?.id)
                }
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border border-white/10 bg-white/3 hover:bg-white/7 text-xs font-medium text-slate-200"
              >
                <Brain className="w-3.5 h-3.5 text-amber-400" />
                <span className="hidden xl:inline">Review</span>
              </button>
            )}

            <button
              type="button"
              data-testid="open-ai-tutor-btn"
              onClick={() => {
                setTutorDrawerTab('explain');
                setTutorDrawerOpen((v) => !v);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-medium transition-colors ${
                tutorDrawerOpen
                  ? 'bg-cyan-500/15 border-cyan-400/40 text-cyan-200'
                  : 'border-white/10 bg-white/3 hover:bg-white/7 text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
              <span>AI Tutor</span>
            </button>

            <button
              type="button"
              onClick={handleToggleComplete}
              disabled={togglingComplete}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap transition-colors ${
                isCompleted
                  ? 'bg-emerald-500/15 border border-emerald-400/40 text-emerald-200'
                  : 'bg-cyan-600 hover:bg-cyan-500 text-white'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{isCompleted ? 'Completed' : 'Complete'}</span>
            </button>
          </div>
        </header>

        {/* Studio Body: Resizable Dual Split Panes (Instructions | Draggable Handle | Shrinkable IDE) */}
        {useSplitStudio ? (
          <div
            ref={splitContainerRef}
            className={`flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden ${
              isDraggingSplit ? 'select-none cursor-col-resize' : ''
            }`}
          >
            {/* Pane 2: Center Instructions (auto-expands when IDE is shrunk) */}
            <section
              aria-label="Lesson instructions"
              style={
                !ideCollapsed
                  ? ({ flexBasis: `${100 - ideWidthPercent}%` } as const)
                  : undefined
              }
              className={`${
                ideCollapsed ? 'flex-1' : 'lg:flex-none lg:min-w-70'
              } h-1/2 lg:h-full flex flex-col border-b lg:border-b-0 border-white/8 bg-[#0C0F17] min-w-0`}
            >
              <div className="h-11 shrink-0 px-5 border-b border-white/8 bg-[#0A0D14] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <BookOpen className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                  <span className="text-xs font-semibold text-slate-100">
                    Lesson Guide
                  </span>
                  <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full bg-white/4 border border-white/10 text-[10px] font-medium text-slate-300">
                    {presentation.formatLabel}
                  </span>
                </div>

                {renderExplanationModeControl()}
              </div>

              {/* Subtle SkillForge Reading Progress Hairline */}
              <div className="h-0.5 w-full bg-white/4 shrink-0 overflow-hidden">
                <div
                  className="h-full bg-linear-to-r from-cyan-400 to-emerald-400 transition-[width] duration-150"
                  style={{ width: `${readProgress}%` }}
                />
              </div>

              <div
                ref={instructionsScrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const maxScroll = el.scrollHeight - el.clientHeight;
                  setReadProgress(
                    maxScroll > 0
                      ? Math.min(100, Math.round((el.scrollTop / maxScroll) * 100))
                      : 0
                  );
                }}
                className="flex-1 overflow-y-auto px-6 py-6 space-y-5"
              >
                {errorMsg && (
                  <div
                    role="alert"
                    className="p-3.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-xs"
                  >
                    {errorMsg}
                  </div>
                )}

                {(activeModuleGate || lockedModuleNotice) && (
                  <div
                    role="status"
                    aria-label="Module prerequisite gate"
                    data-testid="locked-module-gate-notice"
                    className="p-3.5 rounded-lg border border-amber-500/30 bg-amber-500/7 flex items-start justify-between gap-3 text-xs text-amber-100"
                  >
                    <div className="flex items-start gap-2">
                      <Lock className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                      <div className="space-y-0.5">
                        <div className="font-semibold text-amber-200">
                          {lockedModuleNotice
                            ? `Module Locked: ${lockedModuleNotice.moduleTitle}`
                            : `Prerequisite Required for ${activeMod.title}`}
                        </div>
                        <p className="text-amber-100/90 leading-relaxed">
                          {lockedModuleNotice?.reason ?? activeModuleGate?.reason}
                        </p>
                      </div>
                    </div>
                    {lockedModuleNotice && (
                      <button
                        type="button"
                        onClick={() => setLockedModuleNotice(null)}
                        aria-label="Dismiss locked module notice"
                        className="p-1 rounded hover:bg-white/10 text-amber-200 shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                {renderDometrainInstructions()}

                {(isCompleted || challengePassed) && (
                  <div
                    data-testid="lesson-complete-navigation"
                    className="p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-500/8 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-200">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>
                        {isCompleted ? 'Lesson completed' : 'Challenge passed'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!prevEntry}
                        onClick={() => {
                          if (prevEntry) {
                            onSelectLesson(
                              activePath.id,
                              prevEntry.moduleId,
                              prevEntry.lesson.id
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 disabled:opacity-35 text-xs font-medium text-slate-100 transition-colors"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Previous Lesson</span>
                      </button>
                      {nextEntry ? (
                        <button
                          type="button"
                          onClick={() =>
                            onSelectLesson(
                              activePath.id,
                              nextEntry.moduleId,
                              nextEntry.lesson.id
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
                        >
                          <span>Next Lesson</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenAssessment(activeMod.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
                        >
                          <FileCheck2 className="w-3.5 h-3.5" />
                          <span>Take Module Quiz</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {(isLastLessonInModule || !nextEntry) && (
                  <div className="pt-4 border-t border-white/8 flex items-center justify-between gap-3">
                    <span className="text-xs text-slate-400">
                      Finished this module?
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenAssessment(activeMod.id)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
                    >
                      <FileCheck2 className="w-3.5 h-3.5" />
                      <span>Take Module Quiz</span>
                    </button>
                  </div>
                )}
              </div>
            </section>

            {/* Interactive Drag Splitter Handle (drag to resize IDE, double-click to reset) */}
            {!ideCollapsed && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize IDE panel"
                title="Drag to resize IDE panel (double-click to reset)"
                onPointerDown={() => setIsDraggingSplit(true)}
                onDoubleClick={() => {
                  setIdeWidthPercent(54);
                  try {
                    window.localStorage.setItem('skillforge:ide-width-pct', '54');
                  } catch {
                    // ignore
                  }
                }}
                className="hidden lg:flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-white/4 hover:bg-cyan-400/40 active:bg-cyan-400/70 transition-colors group"
              >
                <div className="w-0.5 h-8 rounded-full bg-white/20 group-hover:bg-cyan-300 transition-colors" />
              </div>
            )}

            {/* Pane 3: Right Resizable / Shrinkable Code & Challenge Workbench */}
            {ideCollapsed ? (
              <aside
                aria-label="Collapsed IDE rail"
                className="hidden lg:flex w-11 shrink-0 h-full flex-col items-center py-3 gap-3 border-l border-white/8 bg-[#090C12]"
              >
                <button
                  type="button"
                  onClick={() => setIdeCollapsed(false)}
                  aria-label="Expand IDE workbench"
                  title="Expand IDE workbench"
                  className="p-2 rounded-lg border border-cyan-400/30 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 transition-colors"
                >
                  <PanelRightOpen className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIdeCollapsed(false)}
                  className="flex flex-col items-center gap-2 text-[10px] font-mono uppercase tracking-widest text-slate-400 hover:text-cyan-300 transition-colors"
                  style={{ writingMode: 'vertical-rl' }}
                >
                  <Code2 className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Workbench</span>
                </button>
              </aside>
            ) : (
              <section
                aria-label="Interactive challenge workbench"
                ref={practiceSectionRef}
                style={{ flexBasis: `${ideWidthPercent}%` }}
                className="lg:flex-none lg:min-w-70 h-1/2 lg:h-full flex flex-col bg-[#07090E] min-w-0 overflow-hidden"
              >
              {activeChallengePanelState !== 'ready' ? (
                renderNonReadyChallengePanel(activeChallengePanelState)
              ) : (
              <LessonChallengeSection
                studioMode
                lessonId={activeLesson.id}
                lessonTitle={activeLesson.title}
                lessonExercise={activeLesson.exercises[0]}
                session={displayedPracticeSession}
                initialLoading={displayedPracticeLoading}
                busyAction={practiceBusyAction}
                error={practiceError}
                conflictError={practiceConflictError}
                lessonCompleted={isCompleted}
                prevLesson={prevEntry ? { title: prevEntry.lesson.title } : null}
                nextLesson={nextEntry ? { title: nextEntry.lesson.title } : null}
                onNavigatePreviousLesson={
                  prevEntry
                    ? () =>
                        onSelectLesson(
                          activePath.id,
                          prevEntry.moduleId,
                          prevEntry.lesson.id
                        )
                    : undefined
                }
                onNavigateNextLesson={
                  nextEntry
                    ? () =>
                        onSelectLesson(
                          activePath.id,
                          nextEntry.moduleId,
                          nextEntry.lesson.id
                        )
                    : undefined
                }
                onOpenModuleQuiz={() => onOpenAssessment(activeMod.id)}
                onStartLessonChallenge={() =>
                  void handleStartPracticeSession({
                    source: 'lesson_challenge',
                  })
                }
                onSubmitAnswer={handleSubmitPracticeAnswer}
                onRequestHint={handleRequestPracticeHint}
                onRetryChallenge={() =>
                  void handleNextPracticeExercise(undefined, true)
                }
                onNextAdaptiveChallenge={() =>
                  void handleNextPracticeExercise(undefined, false)
                }
                onReloadSession={handleReloadPracticeSession}
                onDismissError={() => {
                  setPracticeError(null);
                  setPracticeConflictError(false);
                }}
                onOpenMistakeTutor={() => {
                  setTutorDrawerTab('explain');
                  setTutorDrawerOpen(true);
                  const latestErr = practiceSession
                    ? [...practiceSession.attempts]
                        .reverse()
                        .find((a) => a.evaluation.outcome !== 'correct')
                    : null;
                  const mistakePrompt = latestErr
                    ? `Help me understand my mistake on "${latestErr.exerciseTitle}" (${latestErr.evaluation.outcome}). Feedback: ${latestErr.evaluation.feedbackSummary}`
                    : `Help me understand common mistakes on "${activeLesson.title}".`;
                  void handleRequestAdaptiveExplanation(
                    'understand_mistake',
                    mistakePrompt
                  );
                }}
              />
              )}
              </section>
            )}
          </div>
        ) : (
          /* Single-Column Reader Mode (when Split toggled off or lesson has no exercises) */
          <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
            <article className="max-w-3xl mx-auto space-y-6">
              {errorMsg && (
                <div
                  role="alert"
                  className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm"
                >
                  {errorMsg}
                </div>
              )}

              {renderActiveEnrichmentFailureCard()}

              {activeLesson.generatedByModel === 'outline_pending_expansion' &&
                !enrichmentFailuresByLesson[activeLesson.id] &&
                enrichmentStatus?.lessons[activeLesson.id]?.state !== 'failed' && (
                  <div
                    role="status"
                    className="p-3.5 rounded-lg border border-cyan-400/25 bg-cyan-500/8 flex items-center gap-2.5 text-xs text-cyan-100"
                  >
                    {enrichmentStatus?.lessons[activeLesson.id]?.state === 'queued' ? (
                      <Clock className="w-4 h-4 text-amber-300 shrink-0" />
                    ) : (
                      <Loader2 className="w-4 h-4 animate-spin text-cyan-400 shrink-0" />
                    )}
                    <span>
                      {enrichmentStatus?.lessons[activeLesson.id]?.state === 'queued'
                        ? 'Waiting in queue — prioritized next once the current lesson finishes preparing...'
                        : 'Being prepared — generating lesson guide, progressive examples, and challenge...'}
                    </span>
                  </div>
                )}

              <section className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-6">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/8">
                  <span className="text-xs font-medium text-slate-400">
                    {presentation.formatLabel} · {activeLesson.estimatedMinutes} min
                  </span>
                  {renderExplanationModeControl()}
                </div>

                {presentation.layoutMode === 'tabbed' && (
                  <div
                    role="tablist"
                    aria-label="Lesson sections"
                    className="inline-flex flex-wrap max-w-full items-center gap-1 p-1 rounded-lg bg-[#0B0E14] border border-white/8"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lessonTab === 'concept'}
                      onClick={() => setLessonTab('concept')}
                      className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                        lessonTab === 'concept'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      Concept
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lessonTab === 'examples'}
                      onClick={() => setLessonTab('examples')}
                      className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                        lessonTab === 'examples'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      {presentation.examplesTabLabel}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lessonTab === 'practice'}
                      onClick={() => setLessonTab('practice')}
                      className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
                        lessonTab === 'practice'
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-slate-100'
                      }`}
                    >
                      Practice ({activeLesson.exercises.length})
                    </button>
                  </div>
                )}

                {presentation.layoutMode === 'continuous' ? (
                  <>
                    {renderConceptContent()}
                    {(presentation.hasCodeExamples ||
                      presentation.hasDiagram ||
                      presentation.hasTradeoffs) && (
                      <div className="pt-6 border-t border-white/8">
                        {renderExamplesAndFlow()}
                      </div>
                    )}
                    <div className="pt-6 border-t border-white/8">
                      {renderPracticeAndSummary()}
                    </div>
                  </>
                ) : lessonTab === 'concept' ? (
                  renderConceptContent()
                ) : lessonTab === 'examples' ? (
                  renderExamplesAndFlow()
                ) : (
                  renderPracticeAndSummary()
                )}

                {(isCompleted || challengePassed) && (
                  <div
                    data-testid="lesson-complete-navigation"
                    className="p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-500/8 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-medium text-emerald-200">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>
                        {isCompleted ? 'Lesson completed' : 'Challenge passed'}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!prevEntry}
                        onClick={() => {
                          if (prevEntry) {
                            onSelectLesson(
                              activePath.id,
                              prevEntry.moduleId,
                              prevEntry.lesson.id
                            );
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 disabled:opacity-35 text-xs font-medium text-slate-100 transition-colors"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Previous Lesson</span>
                      </button>
                      {nextEntry ? (
                        <button
                          type="button"
                          onClick={() =>
                            onSelectLesson(
                              activePath.id,
                              nextEntry.moduleId,
                              nextEntry.lesson.id
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
                        >
                          <span>Next Lesson</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenAssessment(activeMod.id)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
                        >
                          <FileCheck2 className="w-3.5 h-3.5" />
                          <span>Take Module Quiz</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </article>
          </div>
        )}
      </div>

      {/* Unified On-Demand AI Tutor Drawer */}
      <AITutorDrawer
        open={tutorDrawerOpen}
        onClose={() => setTutorDrawerOpen(false)}
        initialTab={tutorDrawerTab}
        lessonTitle={activeLesson.title}
        moduleCompetencies={moduleCompetencies}
        selectedCompetencyId={adaptiveCompId ?? moduleCompetencies[0]?.id}
        onChangeCompetencyId={setAdaptiveCompId}
        explanationHistory={explanationHistoryByLesson[activeLesson.id] ?? []}
        explanationLoading={adaptiveLoading}
        activeExplanationMode={adaptiveRequestMode}
        explanationError={adaptiveError}
        onRequestExplanation={handleRequestAdaptiveExplanation}
        onDismissExplanationError={() => setAdaptiveError(null)}
        tutorSession={tutorSession}
        availableTutorSessions={tutorSessionsForLesson}
        tutorInitialLoading={tutorLoadingList}
        tutorBusyAction={tutorBusyAction}
        tutorError={tutorError}
        tutorConflictError={tutorConflictError}
        onStartTutorSession={handleStartTutorSession}
        onSelectTutorSession={(picked) => {
          setTutorError(null);
          setTutorConflictError(false);
          setTutorSession(picked);
        }}
        onSubmitTutorResponse={handleSubmitTutorResponse}
        onRequestTutorHint={handleRequestTutorHint}
        onRequestTutorExplanation={handleRequestTutorExplanation}
        onStartTutorVerification={handleStartTutorVerification}
        onToggleTutorPause={handleToggleTutorPause}
        onReloadTutorSession={handleReloadTutorSession}
        onDismissTutorError={() => {
          setTutorError(null);
          setTutorConflictError(false);
        }}
        practiceSession={practiceSession}
        practiceBusy={practiceBusyAction !== null}
        onRequestChallengeHint={() => void handleRequestPracticeHint(false)}
      />
    </div>
  );
}
