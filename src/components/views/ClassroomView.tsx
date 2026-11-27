import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  Brain,
  CheckCircle2,
  ChevronDown,
  Circle,
  ExternalLink,
  FileCheck2,
  HelpCircle,
  List,
  Loader2,
  Lock,
  MessageSquare,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type {
  AIConversationMessage,
  AdaptiveExplanationResponse,
  ExplanationRequestMode,
  Lesson,
  MentorMode,
  OrchestratorLessonContextGuidance,
  OrchestratorRecommendation,
  PracticeMode,
  PracticeSessionPublic,
  PracticeSubmissionPayload,
  TutoringSession,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { ApiRequestError, apiClient } from '../../services/apiClient';
import { buildAdaptiveExplanationRequest } from '../../utils/adaptiveExplanationUi';
import {
  makePracticeClientRequestId,
  pickPreferredPracticeSession,
} from '../../utils/adaptivePracticeUi';
import { getClassroomPresentation } from '../../utils/lessonLayout';
import {
  type ClassroomOrchestratorIntent,
  getOrchestratorCtaLabel,
  getPriorityTierLabel,
  ORCHESTRATOR_ACTION_META,
} from '../../utils/orchestratorUi';
import { classifyScheduleStatus } from '../../utils/retention';
import {
  makeTutoringClientRequestId,
  pickRelevantTutoringSession,
} from '../../utils/socraticTutorUi';
import { AdaptiveExplanationPanel } from '../classroom/AdaptiveExplanationPanel';
import {
  AdaptivePracticePanel,
  type PracticeBusyAction,
} from '../classroom/AdaptivePracticePanel';
import { SocraticTutorPanel } from '../classroom/SocraticTutorPanel';
import { CodeBlock } from '../common/CodeBlock';
import { renderInline, RichText } from '../common/RichText';

interface ClassroomViewProps {
  workspace: WorkspaceSnapshot;
  selectedPathId: string | null;
  selectedModuleId: string | null;
  selectedLessonId: string | null;
  onSelectLesson: (pathId: string, moduleId: string, lessonId: string) => void;
  onWorkspaceRefresh: () => Promise<void>;
  onOpenAssessment: (moduleId: string) => void;
  onOpenRetentionReview: (scheduleId?: string) => void;
  onExecuteRecommendation?: (rec: OrchestratorRecommendation) => void;
  orchestratorIntent?: ClassroomOrchestratorIntent | null;
  onConsumeOrchestratorIntent?: () => void;
}

type LessonTab = 'concept' | 'examples' | 'practice';

export function ClassroomView({
  workspace,
  selectedPathId,
  selectedModuleId,
  selectedLessonId,
  onSelectLesson,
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
  const [deepDiveOpen, setDeepDiveOpen] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [togglingComplete, setTogglingComplete] = useState(false);
  const [revealedHints, setRevealedHints] = useState<Record<string, number>>({});
  const [qaOpen, setQaOpen] = useState(false);
  const [qaMode, setQaMode] = useState<MentorMode>('hint');
  const [qaInput, setQaInput] = useState('');
  const [qaSending, setQaSending] = useState(false);
  const [qaConvId, setQaConvId] = useState<string | undefined>(undefined);
  const [qaMessages, setQaMessages] = useState<AIConversationMessage[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [adaptiveCompId, setAdaptiveCompId] = useState<string | undefined>(undefined);
  const [adaptiveQuestion, setAdaptiveQuestion] = useState('');
  const [adaptiveLoading, setAdaptiveLoading] = useState(false);
  const [adaptiveRequestMode, setAdaptiveRequestMode] =
    useState<ExplanationRequestMode | null>(null);
  const [adaptiveError, setAdaptiveError] = useState<string | null>(null);
  const [adaptiveResponse, setAdaptiveResponse] =
    useState<AdaptiveExplanationResponse | null>(null);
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
  const [practiceSessionsForLesson, setPracticeSessionsForLesson] = useState<
    PracticeSessionPublic[]
  >([]);
  const [practiceLoadingList, setPracticeLoadingList] = useState(false);
  const [practiceBusyAction, setPracticeBusyAction] =
    useState<PracticeBusyAction>(null);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const [practiceConflictError, setPracticeConflictError] = useState(false);
  const [lessonGuidance, setLessonGuidance] =
    useState<OrchestratorLessonContextGuidance | null>(null);
  const [guidanceLoading, setGuidanceLoading] = useState(false);
  const explanationSectionRef = useRef<HTMLDivElement | null>(null);
  const tutorSectionRef = useRef<HTMLDivElement | null>(null);
  const practiceSectionRef = useRef<HTMLDivElement | null>(null);
  const lastIntentKeyRef = useRef<number | null>(null);

  useEffect(() => {
    setErrorMsg(null);
    setLessonTab('concept');
    setDeepDiveOpen(false);
    if (activeLesson) {
      const existing = workspace.conversations.find(
        (c) => c.lessonId === activeLesson.id
      );
      setQaConvId(existing?.id);
      setQaMessages(existing?.messages ?? []);
    }
  }, [activeLesson?.id, workspace.conversations]);

  useEffect(() => {
    setAdaptiveCompId(activeMod?.competencyIds[0]);
    setAdaptiveQuestion('');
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
  }, [activePath?.id, activeMod?.id, activeLesson?.id, adaptiveCompId]);

  useEffect(() => {
    if (!activePath?.id || !activeMod?.id || !activeLesson?.id) {
      setPracticeSession(null);
      setPracticeSessionsForLesson([]);
      return;
    }

    let cancelled = false;
    setPracticeLoadingList(true);
    apiClient
      .listPracticeSessions({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
      })
      .then(({ sessions }) => {
        if (cancelled) return;
        setPracticeSessionsForLesson(sessions);
        const preferred = pickPreferredPracticeSession(
          sessions,
          adaptiveCompId ?? activeMod.competencyIds[0]
        );
        setPracticeSession(preferred);
      })
      .catch(() => {
        if (!cancelled) {
          setPracticeSessionsForLesson([]);
          setPracticeSession(null);
        }
      })
      .finally(() => {
        if (!cancelled) setPracticeLoadingList(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activePath?.id, activeMod?.id, activeLesson?.id, adaptiveCompId]);

  useEffect(() => {
    if (!activePath?.id || !activeMod?.id || !activeLesson?.id) {
      setLessonGuidance(null);
      return;
    }
    let cancelled = false;
    setGuidanceLoading(true);
    apiClient
      .getOrchestratorPlan({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        competencyId: adaptiveCompId ?? activeMod.competencyIds[0],
      })
      .then(({ plan }) => {
        if (!cancelled) {
          setLessonGuidance(plan.lessonGuidance ?? null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLessonGuidance(null);
        }
      })
      .finally(() => {
        if (!cancelled) setGuidanceLoading(false);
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
      explanationSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
      void handleRequestAdaptiveExplanation(
        orchestratorIntent.explanationMode ?? 'explain_differently'
      );
    } else if (orchestratorIntent.kind === 'tutor') {
      tutorSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
      if (!tutorSession || tutorSession.status !== 'active') {
        void handleStartTutorSession({});
      }
    } else if (orchestratorIntent.kind === 'practice') {
      practiceSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
      if (!practiceSession || practiceSession.status !== 'active') {
        void handleStartPracticeSession({
          preferredMode: orchestratorIntent.practiceMode,
        });
      }
    }

    onConsumeOrchestratorIntent?.();
  }, [orchestratorIntent, activePath?.id, activeMod?.id, activeLesson?.id]);

  if (!activePath || !activeMod || !activeLesson) {
    return (
      <div className="p-8 rounded-xl border border-white/10 bg-[#111622] text-center space-y-2">
        <h1 className="font-display text-2xl font-bold text-white">
          Classroom Ready
        </h1>
        <p className="text-sm text-slate-400">
          Approve or create a learning path first to begin studying lessons.
        </p>
      </div>
    );
  }

  const presentation = getClassroomPresentation(activeLesson);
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

  const handleEnrichLesson = async () => {
    setEnriching(true);
    setErrorMsg(null);
    try {
      await apiClient.enrichLesson({
        pathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
      });
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not expand lesson content.'
      );
    } finally {
      setEnriching(false);
    }
  };

  const sendLessonQuestion = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || qaSending) return;
    setQaSending(true);
    setErrorMsg(null);

    try {
      const resp = await apiClient.sendMentorMessage({
        conversationId: qaConvId,
        contextType: 'lesson_qa',
        mode: qaMode,
        message: trimmed,
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
      });
      setQaConvId(resp.conversation.id);
      setQaMessages(resp.conversation.messages);
      setQaInput('');
      await onWorkspaceRefresh();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Mentor response failed.'
      );
    } finally {
      setQaSending(false);
    }
  };

  const handleSendQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    await sendLessonQuestion(qaInput);
  };

  const moduleCompetencies = workspace.competencies.filter(
    (c) =>
      c.learningPathId === activePath.id &&
      activeMod.competencyIds.includes(c.id)
  );

  const handleRequestAdaptiveExplanation = async (
    mode: ExplanationRequestMode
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
        learnerQuestion: adaptiveQuestion,
        currentResponse: adaptiveResponse,
      });
      const result = await apiClient.explainLesson(payload);
      setAdaptiveResponse(result);
      await onWorkspaceRefresh().catch(() => undefined);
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

  const upsertPracticeSessionState = (updated: PracticeSessionPublic) => {
    setPracticeSession(updated);
    setPracticeSessionsForLesson((prev) => [
      updated,
      ...prev.filter((s) => s.id !== updated.id),
    ]);
  };

  const handleStartPracticeSession = async (params: {
    preferredMode?: PracticeMode;
    forceNew?: boolean;
  }) => {
    if (practiceBusyAction) return;
    setPracticeBusyAction('start');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.startPracticeSession({
        learningPathId: activePath.id,
        moduleId: activeMod.id,
        lessonId: activeLesson.id,
        competencyId: adaptiveCompId ?? moduleCompetencies[0]?.id,
        ...(params.preferredMode ? { preferredMode: params.preferredMode } : {}),
        forceNew: Boolean(params.forceNew),
        clientRequestId: makePracticeClientRequestId('pstart'),
      });
      upsertPracticeSessionState(result.session);
    } catch (err) {
      applyPracticeMutationError(
        err,
        'Failed to start adaptive practice session.'
      );
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleSubmitPracticeAnswer = async (
    submission: PracticeSubmissionPayload
  ): Promise<boolean> => {
    if (!practiceSession || practiceBusyAction) return false;
    setPracticeBusyAction('submit');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.submitPracticeAnswer(practiceSession.id, {
        submission,
        expectedVersion: practiceSession.version,
        clientRequestId: makePracticeClientRequestId('psubmit'),
      });
      upsertPracticeSessionState(result.session);
      if (result.evidenceRecorded || result.updatedKnowledgeNode) {
        await onWorkspaceRefresh().catch(() => undefined);
      }
      return true;
    } catch (err) {
      applyPracticeMutationError(
        err,
        'Failed to evaluate your practice submission.'
      );
      return false;
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleRequestPracticeHint = async (requestWorkedSolution = false) => {
    if (!practiceSession || practiceBusyAction) return;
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
      upsertPracticeSessionState(result.session);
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

  const handleNextPracticeExercise = async (preferredMode?: PracticeMode) => {
    if (!practiceSession || practiceBusyAction) return;
    setPracticeBusyAction('next');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const result = await apiClient.nextPracticeExercise(practiceSession.id, {
        ...(preferredMode ? { preferredMode } : {}),
        expectedVersion: practiceSession.version,
        clientRequestId: makePracticeClientRequestId('pnext'),
      });
      upsertPracticeSessionState(result.session);
    } catch (err) {
      applyPracticeMutationError(
        err,
        'Could not generate the next adaptive practice exercise.'
      );
    } finally {
      setPracticeBusyAction(null);
    }
  };

  const handleUpdatePracticeStatus = async (
    action: 'complete' | 'abandon' | 'resume'
  ) => {
    if (!practiceSession || practiceBusyAction) return;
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
      upsertPracticeSessionState(result.session);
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
    setPracticeBusyAction('status');
    setPracticeError(null);
    setPracticeConflictError(false);
    try {
      const { session: latest } = await apiClient.getPracticeSession(
        practiceSession.id
      );
      upsertPracticeSessionState(latest);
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

  const showSyllabus = syllabusOpen && !qaOpen;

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

  const renderConceptContent = () => (
    <div className="space-y-6">
      <div className="space-y-2 max-w-[68ch]">
        <h2 className="font-display text-base font-semibold text-white">
          Why This Matters
        </h2>
        <RichText text={activeLesson.motivation} />
      </div>

      <div className="pt-5 border-t border-white/8 space-y-2 max-w-[68ch]">
        <h2 className="font-display text-base font-semibold text-white">
          Core Concept
        </h2>
        <RichText text={activeLesson.conceptualExplanation} />
      </div>

      {presentation.hasDeepDiveContent && (
        <div className="pt-5 border-t border-white/8 space-y-4">
          <button
            type="button"
            aria-expanded={deepDiveOpen}
            onClick={() => setDeepDiveOpen((v) => !v)}
            className="inline-flex items-center gap-2 text-sm font-medium text-blue-400 hover:text-blue-300"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform ${
                deepDiveOpen ? 'rotate-180' : ''
              }`}
            />
            <span>
              {deepDiveOpen
                ? 'Hide Deep Dive & Common Pitfalls'
                : 'Read Deep Dive & Common Pitfalls'}
            </span>
          </button>

          {deepDiveOpen && (
            <div className="space-y-5 pt-2 max-w-[68ch]">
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

              {activeLesson.internalMechanics && (
                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-white">
                    How It Works
                  </h3>
                  <RichText text={activeLesson.internalMechanics} />
                </div>
              )}

              {activeLesson.whenToUse && (
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-blue-300">
                    When to Apply This
                  </h3>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    {activeLesson.whenToUse}
                  </p>
                </div>
              )}

              {(activeLesson.commonMistakes?.length ?? 0) > 0 && (
                <div className="space-y-1.5">
                  <h3 className="text-sm font-semibold text-amber-300">
                    Common Pitfalls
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
            </div>
          )}
        </div>
      )}
    </div>
  );

  const renderExamplesAndFlow = () => (
    <div className="space-y-6">
      {presentation.hasCodeExamples && (
        <div className="space-y-5">
          <h2 className="font-display text-base font-semibold text-white">
            Worked Examples
          </h2>
          {activeLesson.codeExamples.map((ex) => (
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

  const renderPracticeAndSummary = () => (
    <div className="space-y-6">
      {activeLesson.exercises.length > 0 && (
        <div className="space-y-4">
          <h2 className="font-display text-base font-semibold text-white">
            Guided Practice
          </h2>
          <div className="divide-y divide-white/8">
            {activeLesson.exercises.map((exe) => {
              const shownHintCount = revealedHints[exe.id] ?? 0;
              return (
                <div key={exe.id} className="py-4 first:pt-0 last:pb-0 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-white">
                      {exe.title}
                    </h3>
                    <span className="text-xs text-slate-400 capitalize shrink-0">
                      {exe.type}
                    </span>
                  </div>
                  <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
                    {renderInline(exe.prompt)}
                  </p>
                  {exe.starterCode && (
                    <CodeBlock
                      language={exe.language || 'text'}
                      code={exe.starterCode}
                    />
                  )}
                  <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
                    {exe.acceptanceCriteria.map((ac, idx) => (
                      <li key={idx}>{renderInline(ac)}</li>
                    ))}
                  </ul>

                  {exe.hints.length > 0 && (
                    <div className="pt-1 space-y-2">
                      {exe.hints.slice(0, shownHintCount).map((hint, hIdx) => (
                        <div
                          key={hIdx}
                          className="p-2.5 rounded-lg border border-blue-500/20 bg-blue-500/[0.06] text-xs text-blue-100"
                        >
                          Hint {hIdx + 1}: {hint}
                        </div>
                      ))}
                      {shownHintCount < exe.hints.length && (
                        <button
                          type="button"
                          onClick={() =>
                            setRevealedHints((prev) => ({
                              ...prev,
                              [exe.id]: shownHintCount + 1,
                            }))
                          }
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
                        >
                          <HelpCircle className="w-3.5 h-3.5" />
                          <span>
                            Reveal Hint ({shownHintCount + 1}/{exe.hints.length})
                          </span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div
        className={`${
          activeLesson.exercises.length > 0 ? 'pt-5 border-t border-white/8' : ''
        } space-y-2 max-w-[68ch]`}
      >
        <h2 className="font-display text-base font-semibold text-white">
          Key Takeaway
        </h2>
        <p className="text-sm text-slate-300 leading-relaxed">
          {activeLesson.summary}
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

  return (
    <div className="space-y-4">
      {/* Compact Classroom Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (qaOpen) setQaOpen(false);
              setSyllabusOpen((v) => !v);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 bg-[#111622] hover:bg-white/[0.05] text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <List className="w-3.5 h-3.5 text-slate-400" />
            <span>{showSyllabus ? 'Hide Outline' : 'Show Outline'}</span>
          </button>

          <div className="hidden sm:flex items-center gap-2.5 text-xs text-slate-400">
            <span className="tabular-nums">
              Lesson {currentIndex + 1} of {flattenedLessons.length}
            </span>
            <div
              className="w-20 h-1.5 rounded-full bg-white/8 overflow-hidden"
              aria-hidden="true"
            >
              <div
                className="h-full bg-blue-500 transition-all"
                style={{ width: `${pathCompletionPercent}%` }}
              />
            </div>
            <span className="font-mono tabular-nums text-slate-300">
              {pathCompletionPercent}%
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleToggleBookmark}
            aria-label={isBookmarked ? 'Remove bookmark' : 'Bookmark lesson'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 hover:bg-white/5 text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            {isBookmarked ? (
              <BookmarkCheck className="w-3.5 h-3.5 text-blue-400" />
            ) : (
              <Bookmark className="w-3.5 h-3.5" />
            )}
            <span>{isBookmarked ? 'Saved' : 'Save'}</span>
          </button>

          {retentionPool.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onOpenRetentionReview((dueRetention ?? retentionPool[0])?.id)
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 hover:bg-white/5 text-xs font-medium text-slate-200 whitespace-nowrap"
            >
              <Brain className="w-3.5 h-3.5 text-amber-400" />
              <span>Quick Review</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setQaOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium whitespace-nowrap transition-colors ${
              qaOpen
                ? 'bg-blue-600/20 border-blue-500/40 text-blue-200'
                : 'border-white/10 hover:bg-white/5 text-slate-200'
            }`}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Ask Mentor</span>
          </button>

          <button
            type="button"
            onClick={handleToggleComplete}
            disabled={togglingComplete}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
              isCompleted
                ? 'bg-emerald-600/20 border border-emerald-500/40 text-emerald-200'
                : 'bg-blue-600 hover:bg-blue-500 text-white'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{isCompleted ? 'Completed' : 'Mark Complete'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left Collapsible Outline */}
        {showSyllabus && (
          <aside
            aria-label="Course outline"
            className="xl:col-span-3 rounded-xl border border-white/10 bg-[#111622] p-4 space-y-4"
          >
            <div>
              <div className="text-xs text-slate-400">{activePath.subject}</div>
              <h2 className="font-display text-sm font-semibold text-white mt-0.5">
                {activePath.title}
              </h2>
            </div>

            <div className="space-y-4">
              {activePath.milestones.map((ms) => (
                <div key={ms.id} className="space-y-2">
                  <div className="text-xs font-medium text-slate-400">
                    {ms.title}
                  </div>
                  {ms.modules.map((mod) => (
                    <div key={mod.id} className="space-y-1">
                      <div className="text-xs font-medium text-slate-300 px-2 py-1">
                        {mod.title}
                      </div>
                      {mod.lessons.map((les) => {
                        const active = les.id === activeLesson.id;
                        const done = workspace.progressRecords.some(
                          (r) => r.lessonId === les.id && r.completed
                        );
                        return (
                          <button
                            key={les.id}
                            type="button"
                            onClick={() =>
                              onSelectLesson(activePath.id, mod.id, les.id)
                            }
                            aria-current={active ? 'step' : undefined}
                            className={`w-full text-left flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                              active
                                ? 'bg-blue-600/15 text-blue-300 border border-blue-500/25'
                                : 'text-slate-300 hover:bg-white/[0.04] border border-transparent'
                            }`}
                          >
                            {done ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <Circle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            )}
                            <span className="truncate">{les.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </aside>
        )}

        {/* Main Lesson Canvas */}
        <article
          className={`${
            qaOpen
              ? 'xl:col-span-8'
              : showSyllabus
                ? 'xl:col-span-9'
                : 'xl:col-span-12 max-w-4xl mx-auto w-full'
          } space-y-5 min-w-0`}
        >
          {errorMsg && (
            <div
              role="alert"
              className="p-4 rounded-lg border border-red-500/30 bg-red-500/10 text-red-200 text-sm"
            >
              {errorMsg}
            </div>
          )}

          {/* Lesson Header */}
          <header className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-400">
                <span>{activeMod.title}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span>{presentation.formatLabel}</span>
                <span className="mx-1.5" aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {activeLesson.estimatedMinutes} min
                </span>
              </div>

              <button
                type="button"
                onClick={handleEnrichLesson}
                disabled={enriching}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300 disabled:opacity-50"
              >
                {enriching ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Expanding...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Expand Lesson with AI</span>
                  </>
                )}
              </button>
            </div>

            <h1 className="font-display text-2xl font-bold text-white">
              {activeLesson.title}
            </h1>

            {activeLesson.objectives.length > 0 && (
              <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
                <span className="font-medium text-slate-200">Goal: </span>
                {activeLesson.objectives[0].statement}
              </p>
            )}

            {/* Subject-Adaptive Navigation: Show 3-Step Tabs for Technical Artifact Lessons, Continuous Reading Otherwise */}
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
                  className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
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
                  className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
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
                  className={`px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                    lessonTab === 'practice'
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  Practice ({activeLesson.exercises.length})
                </button>
              </div>
            )}
          </header>

          {/* Phase 4.7 Classroom Orchestrator Guidance */}
          {(lessonGuidance || guidanceLoading) && (
            <section
              aria-label="Adaptive next step"
              data-testid="classroom-orchestrator-guidance"
              className="p-4 rounded-xl border border-white/10 bg-[#111622] space-y-3"
            >
              {guidanceLoading && !lessonGuidance ? (
                <div className="flex items-center gap-2 text-xs text-slate-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                  <span>Evaluating adaptive next step...</span>
                </div>
              ) : (
                lessonGuidance && (
                  <>
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                          <span
                            className={`font-medium ${
                              ORCHESTRATOR_ACTION_META[
                                lessonGuidance.primaryRecommendation.actionType
                              ].tone === 'critical'
                                ? 'text-red-300'
                                : ORCHESTRATOR_ACTION_META[
                                      lessonGuidance.primaryRecommendation
                                        .actionType
                                    ].tone === 'amber'
                                  ? 'text-amber-300'
                                  : ORCHESTRATOR_ACTION_META[
                                        lessonGuidance.primaryRecommendation
                                          .actionType
                                      ].tone === 'emerald'
                                    ? 'text-emerald-300'
                                    : 'text-blue-300'
                            }`}
                          >
                            {
                              ORCHESTRATOR_ACTION_META[
                                lessonGuidance.primaryRecommendation.actionType
                              ].label
                            }
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {getPriorityTierLabel(
                              lessonGuidance.primaryRecommendation.priorityTier
                            )}
                          </span>
                          {lessonGuidance.primaryRecommendation.competencyCode && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-slate-300">
                                {
                                  lessonGuidance.primaryRecommendation
                                    .competencyCode
                                }
                              </span>
                            </>
                          )}
                        </div>

                        <h2 className="font-display text-sm font-semibold text-white">
                          {lessonGuidance.primaryRecommendation.title}
                        </h2>

                        <p className="text-xs text-slate-300 leading-relaxed">
                          <span className="font-medium text-slate-100">
                            Why this step:{' '}
                          </span>
                          {lessonGuidance.primaryRecommendation.rationale}
                        </p>

                        {lessonGuidance.primaryRecommendation
                          .explanationFactors.length > 0 && (
                          <div className="text-[11px] text-slate-400">
                            {lessonGuidance.primaryRecommendation.explanationFactors
                              .slice(0, 2)
                              .join(' · ')}
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        data-testid="classroom-orchestrator-cta"
                        onClick={() => {
                          const rec = lessonGuidance.primaryRecommendation;
                          if (
                            rec.actionType === 'alternative_explanation' &&
                            rec.lessonId === activeLesson.id
                          ) {
                            explanationSectionRef.current?.scrollIntoView({
                              behavior: 'smooth',
                              block: 'start',
                            });
                            void handleRequestAdaptiveExplanation(
                              rec.actionTarget.explanationMode ??
                                'explain_differently'
                            );
                            return;
                          }
                          if (
                            rec.actionType === 'socratic_tutoring' &&
                            rec.lessonId === activeLesson.id
                          ) {
                            tutorSectionRef.current?.scrollIntoView({
                              behavior: 'smooth',
                              block: 'start',
                            });
                            if (!tutorSession || tutorSession.status !== 'active') {
                              void handleStartTutorSession({});
                            }
                            return;
                          }
                          if (
                            (rec.actionType === 'guided_practice' ||
                              rec.actionType === 'independent_practice') &&
                            rec.lessonId === activeLesson.id
                          ) {
                            practiceSectionRef.current?.scrollIntoView({
                              behavior: 'smooth',
                              block: 'start',
                            });
                            if (
                              !practiceSession ||
                              practiceSession.status !== 'active'
                            ) {
                              void handleStartPracticeSession({
                                preferredMode:
                                  rec.actionTarget.practiceMode ??
                                  (rec.actionType === 'guided_practice'
                                    ? 'guided'
                                    : 'application'),
                              });
                            }
                            return;
                          }
                          onExecuteRecommendation?.(rec);
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap shrink-0"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>
                          {getOrchestratorCtaLabel(
                            lessonGuidance.primaryRecommendation
                          )}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {lessonGuidance.activeGate && (
                      <div className="pt-2.5 border-t border-white/8 flex items-start gap-2 text-xs text-amber-200">
                        <Lock className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
                        <span>{lessonGuidance.activeGate.reason}</span>
                      </div>
                    )}
                  </>
                )
              )}
            </section>
          )}

          <div ref={explanationSectionRef}>
            <AdaptiveExplanationPanel
              lessonTitle={activeLesson.title}
              moduleCompetencies={moduleCompetencies}
              selectedCompetencyId={adaptiveCompId ?? moduleCompetencies[0]?.id}
              onChangeCompetencyId={setAdaptiveCompId}
              questionDraft={adaptiveQuestion}
              onChangeQuestionDraft={setAdaptiveQuestion}
              loading={adaptiveLoading}
              activeRequestMode={adaptiveRequestMode}
              error={adaptiveError}
              response={adaptiveResponse}
              onRequestExplanation={handleRequestAdaptiveExplanation}
              onDismissError={() => setAdaptiveError(null)}
              onDismissExplanation={() => setAdaptiveResponse(null)}
            />
          </div>

          <div ref={tutorSectionRef}>
            <SocraticTutorPanel
              lessonTitle={activeLesson.title}
              moduleCompetencies={moduleCompetencies}
              selectedCompetencyId={adaptiveCompId ?? moduleCompetencies[0]?.id}
              onChangeCompetencyId={setAdaptiveCompId}
              session={tutorSession}
              availableSessions={tutorSessionsForLesson}
              initialLoading={tutorLoadingList}
              busyAction={tutorBusyAction}
              error={tutorError}
              conflictError={tutorConflictError}
              onStartSession={handleStartTutorSession}
              onSelectSession={(picked) => {
                setTutorError(null);
                setTutorConflictError(false);
                setTutorSession(picked);
              }}
              onSubmitResponse={handleSubmitTutorResponse}
              onRequestHint={handleRequestTutorHint}
              onRequestExplanation={handleRequestTutorExplanation}
              onStartVerification={handleStartTutorVerification}
              onTogglePause={handleToggleTutorPause}
              onReloadSession={handleReloadTutorSession}
              onDismissError={() => {
                setTutorError(null);
                setTutorConflictError(false);
              }}
            />
          </div>

          <div ref={practiceSectionRef}>
            <AdaptivePracticePanel
              lessonTitle={activeLesson.title}
              moduleCompetencies={moduleCompetencies}
              selectedCompetencyId={adaptiveCompId ?? moduleCompetencies[0]?.id}
              onChangeCompetencyId={setAdaptiveCompId}
              session={practiceSession}
              availableSessions={practiceSessionsForLesson}
              initialLoading={practiceLoadingList}
              busyAction={practiceBusyAction}
              error={practiceError}
              conflictError={practiceConflictError}
              onStartSession={handleStartPracticeSession}
              onSelectSession={(picked) => {
                setPracticeError(null);
                setPracticeConflictError(false);
                setPracticeSession(picked);
              }}
              onSubmitAnswer={handleSubmitPracticeAnswer}
              onRequestHint={handleRequestPracticeHint}
              onNextExercise={handleNextPracticeExercise}
              onUpdateStatus={handleUpdatePracticeStatus}
              onReloadSession={handleReloadPracticeSession}
              onDismissError={() => {
                setPracticeError(null);
                setPracticeConflictError(false);
              }}
            />
          </div>

          {/* Body: Either Continuous Reading Flow OR Focused 3-Tab Sections */}
          {presentation.layoutMode === 'continuous' ? (
            <section className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-8">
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
            </section>
          ) : (
            <>
              {lessonTab === 'concept' && (
                <section className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-6">
                  {renderConceptContent()}
                  <div className="pt-4 border-t border-white/8 flex items-center justify-between gap-4">
                    <span className="text-xs text-slate-400">
                      Continue to worked examples and visual flow.
                    </span>
                    <button
                      type="button"
                      onClick={() => setLessonTab('examples')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-100 whitespace-nowrap"
                    >
                      <span>Next: {presentation.examplesTabLabel}</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </section>
              )}

              {lessonTab === 'examples' && (
                <section className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-6">
                  {renderExamplesAndFlow()}
                  <div className="pt-4 border-t border-white/8 flex items-center justify-between gap-4">
                    <span className="text-xs text-slate-400">
                      Apply what you read in guided exercises.
                    </span>
                    <button
                      type="button"
                      onClick={() => setLessonTab('practice')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white whitespace-nowrap"
                    >
                      <span>Next: Practice</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </section>
              )}

              {lessonTab === 'practice' && (
                <section className="p-6 rounded-xl border border-white/10 bg-[#111622] space-y-6">
                  {renderPracticeAndSummary()}
                </section>
              )}
            </>
          )}

          {/* Bottom Completion & Next Lesson Progression Card */}
          <footer className="p-5 rounded-xl border border-white/10 bg-[#111622] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              {prevEntry && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectLesson(
                      activePath.id,
                      prevEntry.moduleId,
                      prevEntry.lesson.id
                    )
                  }
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/10 hover:bg-white/[0.05] text-xs font-medium text-slate-200 max-w-[200px] truncate"
                >
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{prevEntry.lesson.title}</span>
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 sm:justify-end">
              <button
                type="button"
                onClick={handleToggleComplete}
                disabled={togglingComplete}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                  isCompleted
                    ? 'bg-emerald-600/20 border border-emerald-500/40 text-emerald-200'
                    : 'border border-white/12 hover:bg-white/5 text-slate-200'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>
                  {isCompleted ? 'Lesson Completed' : 'Mark Lesson Complete'}
                </span>
              </button>

              {(isLastLessonInModule || !nextEntry) && (
                <button
                  type="button"
                  onClick={() => onOpenAssessment(activeMod.id)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
                >
                  <FileCheck2 className="w-3.5 h-3.5" />
                  <span>Take Module Quiz</span>
                </button>
              )}

              {nextEntry && (
                <button
                  type="button"
                  onClick={() =>
                    onSelectLesson(
                      activePath.id,
                      nextEntry.moduleId,
                      nextEntry.lesson.id
                    )
                  }
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium max-w-[240px] truncate ${
                    isLastLessonInModule
                      ? 'border border-white/12 hover:bg-white/5 text-slate-200'
                      : 'bg-blue-600 hover:bg-blue-500 text-white'
                  }`}
                >
                  <span className="truncate">Next: {nextEntry.lesson.title}</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                </button>
              )}
            </div>
          </footer>
        </article>

        {/* Contextual Lesson Mentor Drawer */}
        {qaOpen && (
          <aside
            aria-label="Lesson AI Mentor"
            className="xl:col-span-4 rounded-xl border border-white/12 bg-[#111622] flex flex-col xl:sticky xl:top-20 max-h-[calc(100vh-7rem)] overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-white/8 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-display text-sm font-semibold text-white truncate">
                  Lesson Mentor
                </h3>
                <div className="text-[11px] text-slate-400 truncate">
                  {activeLesson.title}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQaOpen(false)}
                aria-label="Close Lesson Mentor"
                className="p-1.5 rounded hover:bg-white/8 text-slate-400 hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 py-2.5 border-b border-white/8 flex flex-wrap gap-1.5">
              {(['hint', 'explain', 'debug', 'review'] as MentorMode[]).map(
                (m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setQaMode(m)}
                    className={`px-2.5 py-1 rounded text-xs font-medium capitalize transition-colors ${
                      qaMode === m
                        ? 'bg-blue-600 text-white'
                        : 'bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    {m}
                  </button>
                )
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {qaMessages.length === 0 ? (
                <div className="space-y-3">
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Ask a question about this lesson or start with one below:
                  </p>
                  <div className="space-y-1.5">
                    {[
                      `Explain the key idea behind "${activeLesson.title}" simply.`,
                      'What mistake should I watch out for first?',
                      'Give me a small check question to test my understanding.',
                    ].map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => sendLessonQuestion(suggestion)}
                        className="w-full text-left p-2.5 rounded-lg border border-white/8 bg-[#0B0E14] hover:border-blue-500/40 text-xs text-slate-300 hover:text-white transition-colors"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                qaMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`p-3 rounded-lg text-xs ${
                      msg.role === 'user'
                        ? 'bg-blue-600/12 border border-blue-500/25 text-slate-100 ml-6'
                        : 'bg-[#0B0E14] border border-white/8 text-slate-200 mr-4'
                    }`}
                  >
                    <RichText text={msg.content} />
                  </div>
                ))
              )}
              {qaSending && (
                <div className="p-3 rounded-lg border border-white/8 bg-[#0B0E14] text-xs text-slate-400 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                  <span>Thinking...</span>
                </div>
              )}
            </div>

            <form
              onSubmit={handleSendQuestion}
              className="p-3 border-t border-white/8 flex gap-2"
            >
              <label htmlFor="lesson-mentor-input" className="sr-only">
                Ask the lesson mentor
              </label>
              <input
                id="lesson-mentor-input"
                type="text"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                placeholder={`Ask (${qaMode})...`}
                className="flex-1 rounded-lg bg-[#0B0E14] border border-white/12 px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!qaInput.trim() || qaSending}
                aria-label="Send question to lesson mentor"
                className="px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white"
              >
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </aside>
        )}
      </div>
    </div>
  );
}
