import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  Code2,
  FileCheck2,
  HelpCircle,
  History,
  Lightbulb,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import {
  resolveChallengeEntryFileName,
  resolveChallengeInteractionType,
} from '../../../shared/challengeUtils';
import type {
  ExecutionProgressPhase,
  ExecutionTestCaseResult,
} from '../../../shared/executionContract';
import { routeChallengeExecution } from '../../../shared/runtimeRouting';
import type {
  ChallengeVisibleCheck,
  ConceptCheckAnswerItem,
  Exercise,
  LabLanguage,
  PracticeAttemptRecord,
  PracticeSessionPublic,
  PracticeSubmissionPayload,
  SandboxExecutionPolicyInfo,
} from '../../../shared/types';
import {
  buildSubmittedSandboxTestResults,
  extractStarterCodeAndCleanPrompt,
  findMissingTargetSymbol,
  formatInteractionTypeLabel,
  formatPracticeAssistanceLabel,
  formatPracticeFormatLabel,
  formatPracticeOutcomeLabel,
  formatReferenceCode,
  formatVerificationMethodLabel,
  getPracticeActionState,
  isCodePracticeFormat,
  isObjectivePracticeFormat,
  loadAutoAdvancePreference,
  resolveChallengeEditorState,
  saveAutoAdvancePreference,
  evaluatePassCelebrationTransition,
  shouldDiscardExecutionResult,
  shouldHideSpoilerCriteria,
  splitStructuredCriteria,
} from '../../utils/adaptivePracticeUi';
import {
  getSharedBrowserExecutionManager,
} from '../../execution/browserRuntimeManager';
import {
  executeChallengeInBestRuntime,
  inferPublicFastApiHttpFixtures,
} from '../../execution/challengeExecutionClient';
import { apiClient } from '../../services/apiClient';
import {
  CodeIdeEditor,
  type CodeRuntimeBadge,
  type CodeSubmissionBanner,
  type CodeTerminalOutput,
} from '../labs/CodeIdeEditor';
import { renderInline } from '../common/RichText';
import type { PracticeBusyAction } from './AdaptivePracticePanel';
import { ChallengeCompleteModal } from './ChallengeCompleteModal';

function stripBenignLauncherWarnings(stderr?: string): string {
  if (!stderr) return '';
  return stderr
    .replace(
      /^\[WARNING\]\s*Environment variable %AppData% was not found[\s\S]*?rely on them\.\s*/gim,
      ''
    )
    .trim();
}

interface LessonChallengeSectionProps {
  lessonId: string;
  lessonTitle: string;
  lessonExercise?: Exercise;
  session: PracticeSessionPublic | null;
  initialLoading: boolean;
  busyAction: PracticeBusyAction;
  error: string | null;
  conflictError: boolean;
  onStartLessonChallenge: () => void;
  onSubmitAnswer: (
    payload: PracticeSubmissionPayload
  ) => Promise<PracticeAttemptRecord | null>;
  onRequestHint: (requestWorkedSolution?: boolean) => void;
  onRetryChallenge: () => void;
  onNextAdaptiveChallenge: () => void;
  onReloadSession: () => void;
  onDismissError: () => void;
  onOpenMistakeTutor: () => void;
  lessonCompleted?: boolean;
  prevLesson?: { title: string } | null;
  nextLesson?: { title: string } | null;
  onNavigatePreviousLesson?: () => void;
  onNavigateNextLesson?: () => void;
  onOpenModuleQuiz?: () => void;
  /** Full-bleed Dometrain Studio mode: pure full-height IDE + bottom Test Cases/Results/Console */
  studioMode?: boolean;
}

function getDraftStorageKey(lessonId: string, exerciseId: string): string {
  return `skillforge:challenge-draft:${lessonId}:${exerciseId}`;
}

interface SavedDraft {
  text?: string;
  code?: string;
  numeric?: string;
  options?: string[];
  command?: string;
  orderedIds?: string[];
}

function loadDraft(key: string): SavedDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as SavedDraft;
  } catch {
    return null;
  }
}

function saveDraft(key: string, draft: SavedDraft): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(draft));
  } catch {
    // ignore storage quota errors
  }
}

function clearDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export function LessonChallengeSection({
  lessonId,
  lessonTitle,
  lessonExercise,
  session,
  initialLoading,
  busyAction,
  error,
  conflictError,
  onStartLessonChallenge,
  onSubmitAnswer,
  onRequestHint,
  onRetryChallenge,
  onNextAdaptiveChallenge,
  onReloadSession,
  onDismissError,
  onOpenMistakeTutor,
  lessonCompleted = false,
  prevLesson = null,
  nextLesson = null,
  onNavigatePreviousLesson,
  onNavigateNextLesson,
  onOpenModuleQuiz,
  studioMode = false,
}: LessonChallengeSectionProps) {
  const [selectedOptionIds, setSelectedOptionIds] = useState<string[]>([]);
  const [blankAnswers, setBlankAnswers] = useState<Record<string, string>>({});
  const [conceptAnswers, setConceptAnswers] = useState<Record<string, ConceptCheckAnswerItem>>({});
  const [numericDraft, setNumericDraft] = useState('');
  const [textDraft, setTextDraft] = useState('');
  const [codeDraft, setCodeDraft] = useState('');
  const [commandDraft, setCommandDraft] = useState('');
  const [orderedItemIds, setOrderedItemIds] = useState<string[]>([]);
  const [selectedHistoryId, setSelectedHistoryId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [preferCodeEditor, setPreferCodeEditor] = useState<boolean | null>(null);
  const [quickRunning, setQuickRunning] = useState(false);
  const [executionPhase, setExecutionPhase] = useState<ExecutionProgressPhase | null>(null);
  const [executionPhaseDetail, setExecutionPhaseDetail] = useState<string | null>(null);
  const [serverRuntimes, setServerRuntimes] = useState<
    Partial<Record<LabLanguage, boolean>> | undefined
  >(undefined);
  const [sandboxPolicy, setSandboxPolicy] = useState<
    SandboxExecutionPolicyInfo | undefined
  >(undefined);
  const [terminalOutput, setTerminalOutput] = useState<CodeTerminalOutput | null>(null);
  const [celebrateAttempt, setCelebrateAttempt] = useState<PracticeAttemptRecord | null>(null);
  const [autoAdvance, setAutoAdvance] = useState<boolean>(() => loadAutoAdvancePreference());
  const [hydratedDraftKey, setHydratedDraftKey] = useState<string | null>(null);
  const activeExecutionIdRef = useRef<string | null>(null);
  const executionSeqRef = useRef<number>(0);
  const submittedJustNowRef = useRef(false);
  const knownAttemptIdsRef = useRef<Set<string>>(new Set());

  const currentSessionId = session?.id ?? null;
  const latestSessionAttempt =
    session && session.attempts.length > 0
      ? session.attempts[session.attempts.length - 1]
      : null;

  useEffect(() => {
    knownAttemptIdsRef.current = new Set((session?.attempts ?? []).map((a) => a.id));
    submittedJustNowRef.current = false;
    setCelebrateAttempt(null);
    // Reset only when switching lesson or starting a distinct practice session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lessonId, currentSessionId]);

  useEffect(() => {
    const transition = evaluatePassCelebrationTransition({
      previousAttemptIds: knownAttemptIdsRef.current,
      latestAttempt: latestSessionAttempt,
      didJustSubmit: submittedJustNowRef.current,
    });
    if (transition.recordAttemptId) {
      knownAttemptIdsRef.current.add(transition.recordAttemptId);
    }
    if (transition.shouldClearPendingSubmit) {
      submittedJustNowRef.current = false;
    }
    if (transition.shouldCelebrate && latestSessionAttempt) {
      setCelebrateAttempt(latestSessionAttempt);
    }
  }, [latestSessionAttempt, session?.attempts.length]);

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getLabRuntimes()
      .then((res) => {
        if (!cancelled) {
          setServerRuntimes(res.runtimes);
          setSandboxPolicy(res.sandboxPolicy);
        }
      })
      .catch(() => {
        // Ignore transient server runtime capability lookup failures; browser routing still works.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const exercise = session?.currentExercise ?? null;
  const actions = getPracticeActionState(session);
  const busy = busyAction !== null;
  const draftKey = exercise ? getDraftStorageKey(lessonId, exercise.id) : null;

  const editorState = resolveChallengeEditorState({
    session,
    savedDraft: draftKey ? loadDraft(draftKey) : null,
    busy,
  });

  // Hydrate or restore draft/submitted answer across initial entry, submission,
  // Edit & Retry, browser refresh, and navigating away/returning.
  useEffect(() => {
    setSelectedHistoryId(null);
    setPreferCodeEditor(null);
    if (activeExecutionIdRef.current) {
      getSharedBrowserExecutionManager().cancel(activeExecutionIdRef.current);
      activeExecutionIdRef.current = null;
    }
    setQuickRunning(false);
    setExecutionPhase(null);
    setExecutionPhaseDetail(null);
    setTerminalOutput(null);
    if (!exercise || !draftKey) {
      setSelectedOptionIds([]);
      setBlankAnswers({});
      setConceptAnswers({});
      setNumericDraft('');
      setTextDraft('');
      setCodeDraft('');
      setCommandDraft('');
      setOrderedItemIds([]);
      setHydratedDraftKey(null);
      return;
    }
    const nextState = resolveChallengeEditorState({
      session,
      savedDraft: loadDraft(draftKey),
      busy: false,
    });
    setSelectedOptionIds(nextState.initialOptions);
    const lastAttemptForExercise =
      session && session.attempts.length > 0
        ? [...session.attempts].reverse().find((a) => a.exerciseId === exercise.id)
        : undefined;
    setBlankAnswers(
      lastAttemptForExercise?.submission.blankAnswers
        ? { ...lastAttemptForExercise.submission.blankAnswers }
        : {}
    );
    setConceptAnswers(
      lastAttemptForExercise?.submission.conceptAnswers
        ? { ...lastAttemptForExercise.submission.conceptAnswers }
        : {}
    );
    setNumericDraft(nextState.initialNumeric);
    setTextDraft(nextState.initialText);
    setCodeDraft(nextState.initialCode);
    setCommandDraft(nextState.initialCommand);
    setOrderedItemIds(nextState.initialOrderedIds);
    setHydratedDraftKey(draftKey);
  }, [
    draftKey,
    exercise?.id,
    exercise?.starterCode,
    session?.currentExerciseSubmitted,
    session?.status,
    session?.attempts.length,
  ]);

  // Persist draft automatically while editing (only after current draftKey is hydrated)
  useEffect(() => {
    if (!draftKey || !exercise || hydratedDraftKey !== draftKey) return;
    const defaultOrder = (exercise.sequenceItems ?? []).map((i) => i.id).join(',');
    const hasContent =
      selectedOptionIds.length > 0 ||
      numericDraft.trim().length > 0 ||
      textDraft.trim().length > 0 ||
      (commandDraft.trim().length > 0 &&
        commandDraft !== (exercise.starterCommand ?? '')) ||
      (orderedItemIds.length > 0 && orderedItemIds.join(',') !== defaultOrder) ||
      (codeDraft.trim().length > 0 && codeDraft !== (exercise.starterCode ?? ''));
    if (hasContent) {
      saveDraft(draftKey, {
        options: selectedOptionIds,
        numeric: numericDraft,
        text: textDraft,
        code: codeDraft,
        command: commandDraft,
        orderedIds: orderedItemIds,
      });
    }
  }, [
    draftKey,
    hydratedDraftKey,
    exercise,
    selectedOptionIds,
    numericDraft,
    textDraft,
    codeDraft,
    commandDraft,
    orderedItemIds,
  ]);

  const currentAttempt: PracticeAttemptRecord | null =
    session && exercise && session.currentExerciseSubmitted
      ? [...session.attempts]
          .reverse()
          .find((a) => a.exerciseId === exercise.id) ??
        session.attempts[session.attempts.length - 1] ??
        null
      : null;

  const viewedAttempt =
    (selectedHistoryId
      ? session?.attempts.find((a) => a.id === selectedHistoryId)
      : null) ?? currentAttempt;

  const activeInteractionType = exercise
    ? resolveChallengeInteractionType({
        interactionType: exercise.interactionType,
        format: exercise.format,
        options: exercise.options,
        blanks: exercise.blanks,
        conceptQuestions: exercise.conceptQuestions,
        sequenceItems: exercise.sequenceItems,
        starterCode: exercise.starterCode,
      })
    : null;

  const isRunnableCodeExercise = Boolean(
    exercise &&
      (activeInteractionType === 'code_editor' ||
        activeInteractionType === 'debugging' ||
        isCodePracticeFormat(exercise.format))
  );
  const useCodeEditorForText =
    preferCodeEditor !== null ? preferCodeEditor : false;

  const inferredEditorLanguage: LabLanguage = (() => {
    const rawLang = (exercise?.codeLanguage ?? lessonExercise?.language ?? '').toLowerCase();
    if (rawLang === 'typescript' || rawLang === 'ts') return 'typescript';
    if (rawLang === 'javascript' || rawLang === 'js') return 'javascript';
    if (rawLang === 'go' || rawLang === 'golang') return 'go';
    if (rawLang === 'csharp' || rawLang === 'c#') return 'csharp';
    if (rawLang === 'python' || rawLang === 'py') return 'python';
    const ctx = `${session?.subject ?? ''} ${lessonTitle} ${exercise?.prompt ?? ''}`.toLowerCase();
    if (/\b(typescript|tsx)\b/.test(ctx)) return 'typescript';
    if (/\b(javascript|node|react|express)\b/.test(ctx)) return 'javascript';
    return 'python';
  })();

  const activeEditorLanguage: LabLanguage = exercise
    ? isCodePracticeFormat(exercise.format)
      ? exercise.codeLanguage ?? inferredEditorLanguage
      : inferredEditorLanguage
    : 'python';
  const activeEditorCode = exercise
    ? isCodePracticeFormat(exercise.format)
      ? codeDraft
      : textDraft
    : '';
  const runtimeDecision = exercise
    ? routeChallengeExecution({
        language: activeEditorLanguage,
        sourceCode: activeEditorCode,
        declaredPackages: exercise.runtimeRequirements?.packages,
        targetSignature: exercise.targetSignature,
        browserWorkerAvailable: typeof Worker !== 'undefined',
        serverRuntimes,
      })
    : null;
  const runtimeBadge: CodeRuntimeBadge | null = runtimeDecision
    ? runtimeDecision.target === 'server_sandbox' && sandboxPolicy
      ? sandboxPolicy.selectedBackend === 'unavailable'
        ? {
            label: 'Server Sandbox Unavailable',
            supported: false,
            mode: 'server_authoritative',
            reason:
              sandboxPolicy.unavailableReason ||
              'Isolated server Python execution is unavailable in this runtime environment.',
          }
        : sandboxPolicy.selectedBackend === 'dev_subprocess'
          ? {
              label: `${runtimeDecision.runtimeLabel} (Dev Local)`,
              supported: runtimeDecision.supported,
              mode: 'server_authoritative',
              reason:
                sandboxPolicy.developmentWarning ||
                'Development-only host subprocess fallback (not production-safe; lacks container/OS isolation).',
            }
          : {
              label: `${runtimeDecision.runtimeLabel} (Container)`,
              supported: runtimeDecision.supported,
              mode: 'server_authoritative',
              reason: `Isolated via ${sandboxPolicy.containerRuntime ?? 'container sandbox'}`,
            }
      : {
          label: runtimeDecision.runtimeLabel,
          supported: runtimeDecision.supported,
          mode: runtimeDecision.mode,
          reason: runtimeDecision.reason,
        }
    : null;

  const activeEntryFileName = resolveChallengeEntryFileName({
    language: activeEditorLanguage,
    entryFileName: exercise?.entryFileName ?? lessonExercise?.entryFileName,
    targetSignature: exercise?.targetSignature ?? lessonExercise?.targetSignature,
    prompt: exercise?.prompt ?? lessonExercise?.prompt,
    visibleChecks: exercise?.visibleChecks ?? lessonExercise?.visibleChecks,
    publicExamples:
      exercise?.publicExamples ??
      exercise?.expectedExamples ??
      lessonExercise?.publicExamples ??
      lessonExercise?.expectedExamples,
  });

  const displayVisibleChecks: ChallengeVisibleCheck[] = (() => {
    if (!exercise) return [];
    const existing = exercise.visibleChecks ?? [];
    if (existing.some((vc) => Boolean(vc.input?.trim() || vc.expectedOutput?.trim()))) {
      return existing;
    }
    if (activeEditorLanguage === 'python') {
      const sourceForInference =
        activeEditorCode ||
        viewedAttempt?.submission.codeResponse ||
        exercise.starterCode ||
        '';
      const inferred = inferPublicFastApiHttpFixtures(exercise, sourceForInference);
      if (inferred.length > 0) {
        return inferred.map((fx) => ({
          id: fx.id,
          label: fx.name,
          ...(fx.input ? { input: fx.input } : {}),
          ...(fx.expectedOutput ? { expectedOutput: fx.expectedOutput } : {}),
        }));
      }
    }
    return existing;
  })();

  const submittedTestResults: ExecutionTestCaseResult[] =
    viewedAttempt?.evaluation.verificationMethod === 'sandbox_execution' &&
    viewedAttempt.evaluation.criterionResults.length > 0
      ? buildSubmittedSandboxTestResults({
          criterionResults: viewedAttempt.evaluation.criterionResults,
          visibleChecks: displayVisibleChecks,
          publicExamples: exercise?.publicExamples,
        })
      : [];

  const submittedTestSummary =
    viewedAttempt &&
    (submittedTestResults.length > 0 ||
      viewedAttempt.evaluation.sandboxSummary !== undefined)
      ? {
          passed: viewedAttempt.evaluation.outcome === 'correct',
          passedTests:
            viewedAttempt.evaluation.sandboxSummary?.passedTests ??
            submittedTestResults.filter((t) => t.passed).length,
          totalTests:
            viewedAttempt.evaluation.sandboxSummary?.totalTests ??
            submittedTestResults.length,
          durationMs: viewedAttempt.evaluation.sandboxSummary?.durationMs,
          scorePercent: viewedAttempt.evaluation.scorePercent,
          status: viewedAttempt.evaluation.sandboxSummary?.status,
          executed: viewedAttempt.evaluation.sandboxSummary?.executed,
          infrastructureFailure:
            viewedAttempt.evaluation.sandboxSummary?.infrastructureFailure,
          blockedSource: viewedAttempt.evaluation.sandboxSummary?.blockedSource,
          missingDependency:
            viewedAttempt.evaluation.sandboxSummary?.missingDependency,
          note: viewedAttempt.evaluation.sandboxSummary?.note,
          stderr: viewedAttempt.evaluation.sandboxSummary?.stderr,
        }
      : null;

  const canEditSession = Boolean(exercise && session?.status === 'active' && !busy);

  const canSubmit = (() => {
    if (!canEditSession || !exercise) return false;
    if (exercise.format === 'concept_check') {
      const qs = exercise.conceptQuestions ?? [];
      if (qs.length === 0) return false;
      return qs.every((q) => {
        const ans = conceptAnswers[q.id];
        if (q.type === 'fill_in_blank') {
          const blanks = q.blanks ?? [];
          return (
            blanks.length > 0 &&
            blanks.every((b) => Boolean(ans?.blankAnswers?.[b.id]?.trim()))
          );
        }
        return (ans?.selectedOptionIds?.length ?? 0) > 0;
      });
    }
    if (exercise.format === 'fill_in_blank') {
      const blanks = exercise.blanks ?? [];
      return (
        blanks.length > 0 &&
        blanks.every((b) => Boolean(blankAnswers[b.id]?.trim()))
      );
    }
    if (isObjectivePracticeFormat(exercise.format)) {
      return selectedOptionIds.length > 0;
    }
    if (exercise.format === 'sequence') {
      return (
        orderedItemIds.length > 0 &&
        orderedItemIds.length === (exercise.sequenceItems?.length ?? 0)
      );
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

  const moveSequenceItem = (index: number, delta: -1 | 1) => {
    if (!canEditSession) return;
    setOrderedItemIds((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const handleToggleOption = (optionId: string) => {
    if (!exercise || !canEditSession) return;
    if (exercise.format === 'multiple_choice') {
      setSelectedOptionIds([optionId]);
    } else {
      setSelectedOptionIds((prev) =>
        prev.includes(optionId)
          ? prev.filter((id) => id !== optionId)
          : [...prev, optionId]
      );
    }
  };

  const isSetupConfirmation = Boolean(
    exercise &&
      exercise.format === 'multiple_choice' &&
      exercise.options?.some((o) => o.id === 'setup_completed')
  );

  const isCodeEditorVisible =
    exercise !== null &&
    !isObjectivePracticeFormat(exercise.format) &&
    exercise.format !== 'concept_check' &&
    exercise.format !== 'fill_in_blank' &&
    exercise.format !== 'numerical' &&
    exercise.format !== 'terminal_command' &&
    exercise.format !== 'sequence' &&
    isCodePracticeFormat(exercise.format);

  const missingTargetSymbol =
    exercise && isCodeEditorVisible
      ? findMissingTargetSymbol({
          targetSignature: exercise.targetSignature,
          starterCode: exercise.starterCode,
          learnerCode: activeEditorCode,
        })
      : null;

  const renderMissingSymbolBanner = (
    onRestoreStarter: () => void,
    compact = false
  ) => {
    if (!missingTargetSymbol) return null;
    return (
      <div
        role="alert"
        data-testid="missing-target-symbol-banner"
        className={
          compact
            ? 'px-3.5 py-2 border-b border-amber-500/35 bg-amber-500/12 text-xs text-amber-100 flex items-center justify-between gap-3 shrink-0'
            : 'p-2.5 rounded-lg border border-amber-500/35 bg-amber-500/12 text-xs text-amber-100 flex items-center justify-between gap-3'
        }
      >
        <div className="flex items-center gap-2 min-w-0">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          <span>
            Your editor is missing{' '}
            <code className="px-1 py-0.5 rounded bg-black/30 font-mono text-amber-200">
              {missingTargetSymbol}
            </code>{' '}
            expected by this challenge&apos;s signature.
          </span>
        </div>
        <button
          type="button"
          data-testid="load-starter-code-btn"
          onClick={onRestoreStarter}
          className="px-2.5 py-1 rounded-md border border-amber-400/40 bg-amber-500/20 hover:bg-amber-500/30 text-[11px] font-semibold text-amber-100 whitespace-nowrap transition-colors"
        >
          Load Starter Code
        </button>
      </div>
    );
  };

  const handleCancelRun = () => {
    const currentId = activeExecutionIdRef.current;
    if (!currentId) return;
    getSharedBrowserExecutionManager().cancel(currentId);
    setQuickRunning(false);
    setExecutionPhase(null);
    setExecutionPhaseDetail(null);
  };

  const handleQuickRunCode = async () => {
    if (!exercise || quickRunning) return;
    const code = isCodePracticeFormat(exercise.format) ? codeDraft : textDraft;
    if (!code.trim()) return;
    const lang = isCodePracticeFormat(exercise.format)
      ? exercise.codeLanguage ?? inferredEditorLanguage
      : inferredEditorLanguage;

    if (activeExecutionIdRef.current) {
      getSharedBrowserExecutionManager().cancel(activeExecutionIdRef.current);
    }
    executionSeqRef.current += 1;
    const executionId = `exec-${lessonId}-${exercise.id}-${executionSeqRef.current}-${Date.now()}`;
    const scopeKey = `${lessonId}:${exercise.id}`;
    activeExecutionIdRef.current = executionId;

    setQuickRunning(true);
    setExecutionPhase('loading_runtime');
    setExecutionPhaseDetail('Preparing execution runtime...');
    try {
      const out = await executeChallengeInBestRuntime({
        exercise,
        sourceCode: code,
        language: lang,
        scopeKey,
        executionId,
        practiceSessionId: session?.id,
        serverRuntimes,
        onProgress: (evt) => {
          if (activeExecutionIdRef.current !== evt.executionId) return;
          setExecutionPhase(evt.phase);
          setExecutionPhaseDetail(evt.detail);
        },
      });
      if (
        shouldDiscardExecutionResult({
          stale: out.stale,
          mode: out.mode,
          runtimeId: out.runtimeId,
          activeExecutionId: activeExecutionIdRef.current,
          executionId,
          isBrowserScopeCurrent:
            typeof Worker === 'undefined' ||
            getSharedBrowserExecutionManager().isScopeCurrent(scopeKey, executionId),
        })
      ) {
        return;
      }
      setTerminalOutput(out);
    } catch (err) {
      if (activeExecutionIdRef.current !== executionId) return;
      setTerminalOutput({
        executionId,
        status: 'runtime_error',
        passed: false,
        executed: false,
        mode: 'browser_formative',
        runtimeId: 'unavailable',
        runtimeName: 'Execution Runtime',
        stdout: '',
        stderr: '',
        runtimeError:
          err instanceof Error ? err.message : 'Failed to execute code.',
        durationMs: 0,
      });
    } finally {
      if (activeExecutionIdRef.current === executionId) {
        setQuickRunning(false);
        setExecutionPhase(null);
        setExecutionPhaseDetail(null);
      }
    }
  };

  const handleSubmit = async () => {
    if (!exercise || !canSubmit) return;
    const payload: PracticeSubmissionPayload =
      exercise.format === 'concept_check'
        ? { conceptAnswers }
        : exercise.format === 'fill_in_blank'
          ? { blankAnswers }
          : isObjectivePracticeFormat(exercise.format)
            ? { selectedOptionIds }
            : exercise.format === 'sequence'
              ? { orderedItemIds }
              : exercise.format === 'terminal_command'
                ? { commandResponse: commandDraft.trim() }
                : exercise.format === 'numerical'
                  ? { numericResponse: numericDraft.trim() }
                  : isCodePracticeFormat(exercise.format)
                    ? { codeResponse: codeDraft }
                    : { textResponse: textDraft.trim() };

    knownAttemptIdsRef.current = new Set(
      (session?.attempts ?? []).map((a) => a.id)
    );
    submittedJustNowRef.current = true;
    const submittedAttempt = await onSubmitAnswer(payload);
    if (submittedAttempt) {
      setTerminalOutput(null);
      if (draftKey) {
        clearDraft(draftKey);
      }
      if (!knownAttemptIdsRef.current.has(submittedAttempt.id)) {
        knownAttemptIdsRef.current.add(submittedAttempt.id);
        submittedJustNowRef.current = false;
        if (submittedAttempt.evaluation.outcome === 'correct') {
          setCelebrateAttempt(submittedAttempt);
        }
      } else {
        submittedJustNowRef.current = false;
      }
    } else {
      submittedJustNowRef.current = false;
    }
  };

  const challengeStatus = (() => {
    if (!session || session.attempts.length === 0) return 'not_started';
    const hasPass = session.attempts.some(
      (a) => a.evaluation.outcome === 'correct'
    );
    if (hasPass) return 'passed';
    const hasPartial = session.attempts.some(
      (a) => a.evaluation.outcome === 'partially_correct'
    );
    return hasPartial ? 'in_progress' : 'attempted';
  })();

  const hasNavigationCallbacks = Boolean(
    onNavigatePreviousLesson || onNavigateNextLesson || onOpenModuleQuiz
  );
  const isNextLessonUnlocked =
    challengeStatus === 'passed' || Boolean(lessonCompleted);

  const renderLessonNavigationBar = (compact = false) => {
    if (!hasNavigationCallbacks) return null;
    return (
      <div
        data-testid="challenge-lesson-navigation"
        className={
          compact
            ? isNextLessonUnlocked
              ? 'px-3.5 py-2.5 border-t border-emerald-500/25 bg-emerald-500/8 flex flex-wrap items-center justify-between gap-2.5 shrink-0'
              : 'px-3.5 py-2 border-t border-white/10 bg-[#0B0F19] flex flex-wrap items-center justify-between gap-2.5 shrink-0'
            : isNextLessonUnlocked
              ? 'p-3.5 rounded-xl border border-emerald-500/25 bg-emerald-500/8 flex flex-wrap items-center justify-between gap-3'
              : 'p-3.5 rounded-xl border border-white/10 bg-[#0B0F19] flex flex-wrap items-center justify-between gap-3'
        }
      >
        <div
          className={`flex items-center gap-2 text-xs font-medium min-w-0 ${
            isNextLessonUnlocked ? 'text-emerald-200' : 'text-slate-400'
          }`}
        >
          {isNextLessonUnlocked ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          )}
          <span className="truncate">
            {lessonCompleted
              ? 'Lesson completed — continue navigating:'
              : challengeStatus === 'passed'
                ? 'Challenge passed — Next Lesson unlocked!'
                : 'Pass this challenge to activate Next Lesson'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="challenge-prev-lesson-btn"
            disabled={!prevLesson || !onNavigatePreviousLesson}
            onClick={() => onNavigatePreviousLesson?.()}
            title={prevLesson ? `Previous: ${prevLesson.title}` : 'At first lesson'}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 disabled:opacity-35 text-xs font-medium text-slate-100 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Previous Lesson</span>
          </button>
          {nextLesson && onNavigateNextLesson ? (
            <button
              type="button"
              data-testid="challenge-next-lesson-btn"
              disabled={!isNextLessonUnlocked}
              onClick={() => {
                if (isNextLessonUnlocked) onNavigateNextLesson();
              }}
              title={
                isNextLessonUnlocked
                  ? `Next: ${nextLesson.title}`
                  : 'Complete the challenge to unlock the next lesson'
              }
              className={
                isNextLessonUnlocked
                  ? 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors'
                  : 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-white/12 bg-white/5 text-xs font-semibold text-slate-400 opacity-60 cursor-not-allowed transition-colors'
              }
            >
              {!isNextLessonUnlocked && <Lock className="w-3.5 h-3.5" />}
              <span>Next Lesson</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          ) : onOpenModuleQuiz ? (
            <button
              type="button"
              data-testid="challenge-module-quiz-btn"
              disabled={!isNextLessonUnlocked}
              onClick={() => {
                if (isNextLessonUnlocked) onOpenModuleQuiz();
              }}
              className={
                isNextLessonUnlocked
                  ? 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors'
                  : 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-white/12 bg-white/5 text-xs font-semibold text-slate-400 opacity-60 cursor-not-allowed transition-colors'
              }
            >
              {!isNextLessonUnlocked && <Lock className="w-3.5 h-3.5" />}
              <FileCheck2 className="w-3.5 h-3.5" />
              <span>Take Module Quiz</span>
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderEvaluationFeedback = () =>
    viewedAttempt && exercise ? (
      <div
        data-testid="lesson-challenge-feedback"
        className={`p-3.5 rounded-lg border space-y-2.5 text-xs ${
          viewedAttempt.evaluation.outcome === 'correct'
            ? 'border-emerald-500/35 bg-emerald-500/7'
            : viewedAttempt.evaluation.outcome === 'partially_correct'
              ? 'border-amber-500/35 bg-amber-500/7'
              : viewedAttempt.evaluation.outcome === 'ambiguous'
                ? 'border-blue-500/35 bg-blue-500/7'
                : 'border-red-500/35 bg-red-500/7'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold text-sm">
            {viewedAttempt.evaluation.outcome === 'correct' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            ) : viewedAttempt.evaluation.outcome === 'partially_correct' ? (
              <AlertTriangle className="w-4 h-4 text-amber-400" />
            ) : viewedAttempt.evaluation.outcome === 'ambiguous' ? (
              <HelpCircle className="w-4 h-4 text-blue-400" />
            ) : (
              <XCircle className="w-4 h-4 text-red-400" />
            )}
            <span className="text-white">
              {(() => {
                const sb = viewedAttempt.evaluation.sandboxSummary;
                const isInfra = Boolean(
                  sb &&
                    (sb.infrastructureFailure ||
                      sb.status === 'unavailable_runtime' ||
                      sb.status === 'unsupported_challenge' ||
                      (sb.status === 'security_blocked' &&
                        sb.blockedSource === 'private_harness'))
                );
                if (isInfra && sb) {
                  return sb.missingDependency
                    ? `Runtime Dependency Missing (${sb.missingDependency})`
                    : sb.status === 'security_blocked'
                      ? 'Private Harness Infrastructure Error (Not Executed)'
                      : 'Execution Infrastructure Unavailable (Not Executed)';
                }
                if (sb?.status === 'security_blocked') {
                  return 'Security Policy Violation (Not Executed)';
                }
                if (
                  sb &&
                  sb.totalTests === 0 &&
                  viewedAttempt.evaluation.outcome !== 'correct'
                ) {
                  return sb.status === 'compile_error'
                    ? 'Compilation / Syntax Error (0 tests ran)'
                    : sb.status === 'timeout'
                      ? 'Execution Timed Out (0 tests ran)'
                      : 'Runtime Error (0 tests ran)';
                }
                return `${formatPracticeOutcomeLabel(viewedAttempt.evaluation.outcome)} (${Math.round(viewedAttempt.evaluation.scorePercent)}%)`;
              })()}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/30 text-slate-300">
              {viewedAttempt.evaluation.verificationMethod ===
              'sandbox_execution' ? (
                <Terminal className="w-3 h-3 text-emerald-400" />
              ) : (
                <ShieldCheck className="w-3 h-3 text-blue-400" />
              )}
              {formatVerificationMethodLabel(
                viewedAttempt.evaluation.verificationMethod
              )}
            </span>
            <span className="px-2 py-0.5 rounded bg-black/30 text-slate-300">
              {formatPracticeAssistanceLabel(viewedAttempt.assistanceLevel)}
            </span>
          </div>
        </div>

        <p className="text-slate-200 leading-relaxed">
          {viewedAttempt.evaluation.feedbackSummary}
        </p>

        {viewedAttempt.evaluation.reasoningGaps.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-amber-200">
              What to improve:
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
              {viewedAttempt.evaluation.reasoningGaps.map((gap, idx) => (
                <li key={idx}>{gap}</li>
              ))}
            </ul>
          </div>
        )}

        {viewedAttempt.evaluation.suggestedNextSteps.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-blue-200">
              Helpful tips:
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
              {viewedAttempt.evaluation.suggestedNextSteps.map((tip, idx) => (
                <li key={idx}>{tip}</li>
              ))}
            </ul>
          </div>
        )}

        {viewedAttempt.evaluation.sandboxSummary && (
          <div className="p-2.5 rounded bg-[#0B0E14] border border-white/10 text-[11px] font-mono text-slate-300 space-y-1">
            <div>
              {viewedAttempt.evaluation.sandboxSummary.infrastructureFailure ||
              viewedAttempt.evaluation.sandboxSummary.executed === false ||
              viewedAttempt.evaluation.sandboxSummary.totalTests === 0
                ? `Sandbox (${viewedAttempt.evaluation.sandboxSummary.language}) · ${viewedAttempt.evaluation.sandboxSummary.status}: ${viewedAttempt.evaluation.sandboxSummary.note}`
                : `Sandbox (${viewedAttempt.evaluation.sandboxSummary.language}): ${viewedAttempt.evaluation.sandboxSummary.passedTests}/${viewedAttempt.evaluation.sandboxSummary.totalTests} tests passed (${viewedAttempt.evaluation.sandboxSummary.durationMs}ms)`}
            </div>
            {viewedAttempt.evaluation.sandboxSummary.stdout && (
              <pre className="overflow-x-auto whitespace-pre-wrap text-slate-400">
                {viewedAttempt.evaluation.sandboxSummary.stdout}
              </pre>
            )}
            {stripBenignLauncherWarnings(
              viewedAttempt.evaluation.sandboxSummary.stderr
            ) && (
              <pre className="overflow-x-auto whitespace-pre-wrap text-red-300">
                {stripBenignLauncherWarnings(
                  viewedAttempt.evaluation.sandboxSummary.stderr
                )}
              </pre>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          {viewedAttempt.evaluation.outcome !== 'correct' && (
            <button
              type="button"
              onClick={onOpenMistakeTutor}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-300 hover:text-blue-200 underline"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                {isSetupConfirmation
                  ? 'Troubleshoot setup in AI Tutor'
                  : 'Help me understand my mistake in AI Tutor'}
              </span>
            </button>
          )}
          {studioMode && session?.currentExerciseSubmitted && (
            <button
              type="button"
              disabled={busy}
              onClick={onNextAdaptiveChallenge}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-300 hover:text-white underline"
            >
              Try Another Challenge
            </button>
          )}
        </div>

        {exercise.workedSolution &&
          Boolean(viewedAttempt.evaluation.referenceSolution?.trim()) && (
          <details className="pt-2 border-t border-white/10">
            <summary className="cursor-pointer text-xs font-medium text-slate-300 hover:text-white">
              View Reference Solution &amp; Explanation
            </summary>
            <div className="mt-2 space-y-2 text-xs text-slate-300">
              <pre className="p-2.5 rounded bg-[#0B0E14] border border-white/10 font-mono whitespace-pre-wrap overflow-x-auto">
                {formatReferenceCode(exercise.workedSolution.referenceSolution)}
              </pre>
              <p className="text-slate-400">
                {exercise.workedSolution.explanation}
              </p>
            </div>
          </details>
        )}
      </div>
    ) : null;

  const submissionBanner = null;

  const cleanCriteria = exercise
    ? splitStructuredCriteria(
        exercise.instructions.filter((i) => !/^partial credit:/i.test(i.trim()))
      )
    : [];

  // Dometrain Full-Height Studio Mode for Code Challenges:
  const celebrationModal = (
    <ChallengeCompleteModal
      open={celebrateAttempt !== null}
      lessonTitle={lessonTitle}
      scorePercent={celebrateAttempt?.evaluation.scorePercent ?? 100}
      passedTests={celebrateAttempt?.evaluation.sandboxSummary?.passedTests}
      totalTests={celebrateAttempt?.evaluation.sandboxSummary?.totalTests}
      durationMs={celebrateAttempt?.evaluation.sandboxSummary?.durationMs}
      verificationLabel={
        celebrateAttempt
          ? formatVerificationMethodLabel(
              celebrateAttempt.evaluation.verificationMethod
            )
          : 'Verified'
      }
      assistanceLabel={
        celebrateAttempt
          ? formatPracticeAssistanceLabel(celebrateAttempt.assistanceLevel)
          : 'Independent'
      }
      hasNextLesson={Boolean(nextLesson && onNavigateNextLesson)}
      hasModuleQuiz={Boolean(onOpenModuleQuiz)}
      autoAdvance={autoAdvance}
      onToggleAutoAdvance={(next) => {
        setAutoAdvance(next);
        saveAutoAdvancePreference(next);
      }}
      onReviewSolution={() => setCelebrateAttempt(null)}
      onContinue={() => {
        setCelebrateAttempt(null);
        if (nextLesson && onNavigateNextLesson) {
          onNavigateNextLesson();
        } else if (onOpenModuleQuiz) {
          onOpenModuleQuiz();
        }
      }}
    />
  );

  // Pure edge-to-edge Code IDE + Bottom Test Cases / Test Results / Problems
  if (studioMode && session && exercise && isCodeEditorVisible) {
    const activeLang = isCodePracticeFormat(exercise.format)
      ? exercise.codeLanguage ?? inferredEditorLanguage
      : inferredEditorLanguage;
    const activeValue = isCodePracticeFormat(exercise.format)
      ? codeDraft
      : textDraft;
    const setActiveValue = isCodePracticeFormat(exercise.format)
      ? setCodeDraft
      : setTextDraft;
    const resultBadge = (() => {
      if (!viewedAttempt) return null;
      const sb = viewedAttempt.evaluation.sandboxSummary;
      if (
        sb &&
        (sb.infrastructureFailure ||
          sb.status === 'unavailable_runtime' ||
          sb.status === 'unsupported_challenge' ||
          (sb.status === 'security_blocked' && sb.blockedSource === 'private_harness'))
      ) {
        return { label: 'Unavailable', tone: 'partial' as const };
      }
      if (sb?.status === 'security_blocked') {
        return { label: 'Blocked', tone: 'fail' as const };
      }
      if (sb && sb.totalTests === 0 && viewedAttempt.evaluation.outcome !== 'correct') {
        return {
          label:
            sb.status === 'compile_error'
              ? 'Syntax Error'
              : sb.status === 'timeout'
                ? 'Timeout'
                : 'Error',
          tone: 'fail' as const,
        };
      }
      return {
        label: `${Math.round(viewedAttempt.evaluation.scorePercent)}%`,
        tone:
          viewedAttempt.evaluation.outcome === 'correct'
            ? ('pass' as const)
            : viewedAttempt.evaluation.outcome === 'partially_correct'
              ? ('partial' as const)
              : ('fail' as const),
      };
    })();

    return (
      <section
        aria-label="Lesson Challenge"
        data-testid="lesson-challenge-section"
        className="h-full flex flex-col overflow-hidden bg-[#090C11]"
      >
        {error && (
          <div
            role="alert"
            className="px-3.5 py-2 border-b border-red-500/30 bg-red-500/10 text-xs text-red-200 flex items-center justify-between gap-3 shrink-0"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <span className="truncate">{error}</span>
              {conflictError && (
                <button
                  type="button"
                  onClick={onReloadSession}
                  className="underline text-red-100 hover:text-white shrink-0"
                >
                  Reload
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={onDismissError}
              aria-label="Dismiss challenge error"
              className="text-red-300 hover:text-white shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {exercise.revealedHints.length > 0 && (
          <div className="px-3.5 py-2 border-b border-amber-500/20 bg-amber-500/6 text-xs text-amber-100 space-y-1 max-h-24 overflow-y-auto shrink-0">
            {exercise.revealedHints.map((h) => (
              <div key={h.level}>
                <span className="font-semibold text-amber-300">
                  Hint {h.level}:{' '}
                </span>
                {h.guidance}
              </div>
            ))}
          </div>
        )}

        {renderMissingSymbolBanner(() => {
          const starter = exercise.starterCode ?? '';
          setActiveValue(starter);
          setTerminalOutput(null);
          if (draftKey) clearDraft(draftKey);
        }, true)}

        <div className="flex-1 min-h-0">
          <CodeIdeEditor
            id="lesson-challenge-code-editor"
            fullHeight
            fileName={activeEntryFileName}
            language={activeLang}
            value={activeValue}
            onChange={setActiveValue}
            onRunShortcut={() => {
              if (canSubmit) void handleSubmit();
            }}
            readOnly={editorState.isReadOnly}
            submissionBanner={submissionBanner}
            terminalOutput={isRunnableCodeExercise ? terminalOutput : null}
            runningCode={isRunnableCodeExercise ? quickRunning : false}
            executionPhase={isRunnableCodeExercise ? executionPhase : null}
            executionPhaseDetail={
              isRunnableCodeExercise ? executionPhaseDetail : null
            }
            onRunCode={
              isRunnableCodeExercise ? () => void handleQuickRunCode() : undefined
            }
            onCancelRun={isRunnableCodeExercise ? handleCancelRun : undefined}
            onClearTerminal={
              isRunnableCodeExercise ? () => setTerminalOutput(null) : undefined
            }
            runtimeBadge={isRunnableCodeExercise ? runtimeBadge : null}
            starterCode={exercise.starterCode}
            onResetStarter={() => {
              const starter = exercise.starterCode ?? '';
              setActiveValue(starter);
              setTerminalOutput(null);
              if (draftKey) clearDraft(draftKey);
            }}
            onSubmitCode={() => void handleSubmit()}
            submittingCode={busyAction === 'submit' || busyAction === 'next'}
            submitDisabled={!canSubmit || busy}
            submitLabel="Submit"
            testCriteria={cleanCriteria}
            visibleChecks={displayVisibleChecks}
            expectedExamples={exercise.publicExamples ?? exercise.expectedExamples}
            submittedTestResults={submittedTestResults}
            submittedTestSummary={submittedTestSummary}
            resultTabContent={renderEvaluationFeedback()}
            resultTabBadge={resultBadge}
            resultVersion={session.attempts.length}
            extraToolbarActions={
              <>
                {actions.canRequestHint && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRequestHint(false)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-white/10 bg-white/3 hover:bg-white/8 disabled:opacity-45 text-[11px] font-medium text-amber-300"
                    title="Reveal next hint"
                  >
                    <Lightbulb className="w-3 h-3" />
                    <span className="hidden sm:inline">
                      Hint ({exercise.revealedHints.length + 1}/
                      {exercise.totalHintsAvailable})
                    </span>
                  </button>
                )}
                {!isCodePracticeFormat(exercise.format) && (
                  <button
                    type="button"
                    onClick={() => setPreferCodeEditor(false)}
                    className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md border border-white/10 bg-white/3 hover:bg-white/8 text-[11px] text-slate-300"
                    title="Switch to plain text editor"
                  >
                    Plain Text
                  </button>
                )}
              </>
            }
          />
        </div>
        {renderLessonNavigationBar(true)}
        {celebrationModal}
      </section>
    );
  }

  return (
    <section
      aria-label="Lesson Challenge"
      data-testid="lesson-challenge-section"
      className={studioMode ? 'h-full overflow-y-auto p-6 space-y-5 bg-[#0A0E17]' : 'space-y-4'}
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="font-display text-base font-semibold text-white">
            Lesson Challenge
          </h2>
          {challengeStatus === 'passed' && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-medium text-emerald-300">
              <CheckCircle2 className="w-3 h-3" />
              Verified
            </span>
          )}
          {challengeStatus === 'in_progress' && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[11px] font-medium text-amber-300">
              Partial Credit
            </span>
          )}
          {exercise && (
            <span
              data-testid="challenge-interaction-badge"
              className="px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-[11px] text-slate-300"
            >
              {isSetupConfirmation
                ? 'Setup Check'
                : activeInteractionType
                  ? formatInteractionTypeLabel(activeInteractionType)
                  : formatPracticeFormatLabel(exercise.format)}
            </span>
          )}
        </div>

        {session && session.attempts.length > 0 && (
          <button
            type="button"
            onClick={() => setHistoryOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200"
          >
            <History className="w-3.5 h-3.5" />
            <span>
              Attempts ({session.attempts.length})
            </span>
          </button>
        )}
      </div>

      {/* Error Banner */}
      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-200 flex items-start justify-between gap-3"
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />
              <span>{error}</span>
            </div>
            {conflictError && (
              <button
                type="button"
                onClick={onReloadSession}
                className="inline-flex items-center gap-1 text-xs underline text-red-100 hover:text-white"
              >
                <RefreshCw className="w-3 h-3" />
                Reload latest session state
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={onDismissError}
            aria-label="Dismiss challenge error"
            className="text-red-300 hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Initial Loading State */}
      {initialLoading && !session ? (
        <div className="p-5 rounded-xl border border-white/10 bg-[#0D111A] flex items-center gap-2.5 text-xs text-slate-400">
          <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
          <span>Loading lesson challenge...</span>
        </div>
      ) : !session || !exercise ? (
        /* Pre-start Card showing lesson challenge preview + Start CTA */
        <div className="p-5 rounded-xl border border-white/10 bg-[#0D111A] space-y-4">
          <div className="space-y-1.5">
            <h3 className="text-sm font-semibold text-white">
              {lessonExercise?.title ?? `Apply ${lessonTitle}`}
            </h3>
            <p className="text-sm text-slate-300 leading-relaxed max-w-[68ch]">
              {lessonExercise
                ? renderInline(
                    extractStarterCodeAndCleanPrompt(
                      lessonExercise.prompt,
                      lessonExercise.starterCode
                    ).cleanPrompt
                  )
                : `Complete an interactive challenge on the platform to test your understanding of "${lessonTitle}".`}
            </p>
          </div>

          {lessonExercise && lessonExercise.acceptanceCriteria.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-slate-400 space-y-1">
              {splitStructuredCriteria(lessonExercise.acceptanceCriteria).map((ac, idx) => (
                <li key={idx}>{renderInline(ac)}</li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              disabled={busy}
              onClick={onStartLessonChallenge}
              data-testid="start-lesson-challenge-btn"
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white transition-colors"
            >
              {busyAction === 'start' ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Starting Challenge...</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Start Challenge</span>
                </>
              )}
            </button>
            <span className="text-[11px] text-slate-400">
              Complete on-platform to verify understanding and build mastery evidence.
            </span>
          </div>
        </div>
      ) : (
        /* Active Interactive Challenge */
        <div className="p-5 rounded-xl border border-white/10 bg-[#0D111A] space-y-5">
          {/* Prompt & Instructions */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                {exercise.title}
              </h3>
              {session.currentAssistanceLevel !== 'independent' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-[11px] text-amber-200">
                  <Lightbulb className="w-3 h-3" />
                  Assistance: {formatPracticeAssistanceLabel(session.currentAssistanceLevel)}
                </span>
              )}
            </div>

            <p className="text-sm text-slate-200 leading-relaxed max-w-[68ch]">
              {renderInline(
                extractStarterCodeAndCleanPrompt(
                  exercise.prompt,
                  exercise.starterCode
                ).cleanPrompt
              )}
            </p>

            {exercise.scenarioContext &&
              !/^Lesson challenge for "/.test(exercise.scenarioContext.trim()) && (
                <div
                  data-testid="challenge-scenario-context"
                  className="p-3 rounded-lg border border-cyan-500/25 bg-cyan-500/6 text-xs text-slate-200 leading-relaxed"
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-cyan-300 mb-1">
                    Scenario Context
                  </div>
                  {renderInline(exercise.scenarioContext)}
                </div>
              )}

            {cleanCriteria.length > 0 &&
              !shouldHideSpoilerCriteria(activeInteractionType, isSetupConfirmation) && (
              <div className="space-y-1">
                {isSetupConfirmation && (
                  <div className="text-[11px] font-medium uppercase tracking-wider text-cyan-300">
                    Checklist to confirm on your machine:
                  </div>
                )}
                <ul className="list-disc pl-5 text-xs text-slate-400 space-y-1">
                  {cleanCriteria.map((inst, idx) => (
                    <li key={idx}>{renderInline(inst)}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {session.status !== 'active' && !session.currentExerciseSubmitted && (
            <div
              data-testid="challenge-inactive-session-banner"
              className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100"
            >
              <span>
                This challenge session was paused or superseded by a lesson update.
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={onStartLessonChallenge}
                className="px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-[11px] font-semibold"
              >
                Start Fresh Session
              </button>
            </div>
          )}

          {/* Format-Specific Answer Editor */}
          <div className="space-y-3">
            {exercise.format === 'concept_check' && exercise.conceptQuestions ? (
              <div data-testid="challenge-concept-check" className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                  <span className="font-medium">
                    Concept Check · {exercise.conceptQuestions.length} Questions
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {
                      exercise.conceptQuestions.filter((q) => {
                        const ans = conceptAnswers[q.id];
                        if (q.type === 'fill_in_blank') {
                          const blanks = q.blanks ?? [];
                          return (
                            blanks.length > 0 &&
                            blanks.every((b) => Boolean(ans?.blankAnswers?.[b.id]?.trim()))
                          );
                        }
                        return (ans?.selectedOptionIds?.length ?? 0) > 0;
                      }).length
                    }{' '}
                    / {exercise.conceptQuestions.length} concepts answered
                  </span>
                </div>

                {exercise.conceptQuestions.map((q, qIdx) => {
                  const ans = conceptAnswers[q.id] ?? {};
                  const critResult = viewedAttempt?.evaluation.criterionResults.find(
                    (c) => c.criterionId === q.id
                  );
                  const cardBorder = critResult
                    ? critResult.met === 'full'
                      ? 'border-emerald-500/40 bg-emerald-500/5'
                      : critResult.met === 'partial'
                        ? 'border-amber-500/40 bg-amber-500/5'
                        : 'border-rose-500/40 bg-rose-500/5'
                    : 'border-white/10 bg-[#0F1420]';
                  const typeLabel =
                    q.type === 'multiple_select'
                      ? 'Multi-Select'
                      : q.type === 'fill_in_blank'
                        ? 'Fill in the Blank'
                        : 'Single Choice';

                  return (
                    <div
                      key={q.id}
                      data-testid={`concept-question-${q.id}`}
                      className={`p-3.5 rounded-xl border space-y-2.5 ${cardBorder}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-white/10 text-[10px] font-mono text-slate-200">
                            {qIdx + 1}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-blue-500/15 border border-blue-500/30 text-[10px] font-medium text-blue-200">
                            {q.conceptTag}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {typeLabel}
                          </span>
                        </div>
                        {critResult && (
                          <span
                            className={`text-[11px] font-medium ${
                              critResult.met === 'full'
                                ? 'text-emerald-300'
                                : critResult.met === 'partial'
                                  ? 'text-amber-300'
                                  : 'text-rose-300'
                            }`}
                          >
                            {critResult.met === 'full'
                              ? '✓ Correct'
                              : critResult.met === 'partial'
                                ? `~ Partial (${critResult.scorePercent}%)`
                                : '✕ Incorrect'}
                          </span>
                        )}
                      </div>

                      <p className="text-xs sm:text-sm text-slate-100 leading-relaxed whitespace-pre-wrap">
                        {q.prompt}
                      </p>

                      {q.type === 'fill_in_blank' && q.blanks ? (
                        <div className="space-y-2">
                          {q.blanks.map((b) => (
                            <div key={b.id} className="space-y-1">
                              {b.label && (
                                <label
                                  htmlFor={`cc-${q.id}-${b.id}`}
                                  className="block text-[11px] text-slate-400"
                                >
                                  {b.label}
                                </label>
                              )}
                              <input
                                id={`cc-${q.id}-${b.id}`}
                                type="text"
                                disabled={!canEditSession}
                                value={ans.blankAnswers?.[b.id] ?? ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setConceptAnswers((prev) => ({
                                    ...prev,
                                    [q.id]: {
                                      ...prev[q.id],
                                      blankAnswers: {
                                        ...(prev[q.id]?.blankAnswers ?? {}),
                                        [b.id]: val,
                                      },
                                    },
                                  }));
                                }}
                                placeholder={b.placeholder || 'Type your answer...'}
                                className="w-full rounded-lg bg-[#111622] border border-white/15 px-3 py-2 text-xs text-slate-100 font-mono placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-60"
                              />
                            </div>
                          ))}
                        </div>
                      ) : q.options ? (
                        <div
                          role={q.type === 'multiple_choice' ? 'radiogroup' : 'group'}
                          className="space-y-1.5"
                        >
                          {q.options.map((opt) => {
                            const selected = (ans.selectedOptionIds ?? []).includes(opt.id);
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                role={q.type === 'multiple_choice' ? 'radio' : 'checkbox'}
                                aria-checked={selected}
                                disabled={!canEditSession}
                                onClick={() => {
                                  setConceptAnswers((prev) => {
                                    const current = prev[q.id]?.selectedOptionIds ?? [];
                                    const nextIds =
                                      q.type === 'multiple_choice'
                                        ? [opt.id]
                                        : current.includes(opt.id)
                                          ? current.filter((id) => id !== opt.id)
                                          : [...current, opt.id];
                                    return {
                                      ...prev,
                                      [q.id]: {
                                        ...prev[q.id],
                                        selectedOptionIds: nextIds,
                                      },
                                    };
                                  });
                                }}
                                className={`w-full text-left p-2.5 rounded-lg border text-xs transition-colors flex items-start gap-2.5 ${
                                  selected
                                    ? 'border-blue-500/60 bg-blue-500/15 text-white'
                                    : 'border-white/10 bg-[#111622] hover:border-white/25 text-slate-200'
                                } disabled:opacity-60`}
                              >
                                <span
                                  className={`mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center border text-[10px] font-mono ${
                                    q.type === 'multiple_choice' ? 'rounded-full' : 'rounded'
                                  } ${
                                    selected
                                      ? 'border-blue-400 bg-blue-500 text-white'
                                      : 'border-white/25 text-slate-400'
                                  }`}
                                >
                                  {opt.id.toUpperCase()}
                                </span>
                                <span className="leading-relaxed">{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}

                      {critResult && (
                        <div className="pt-2 border-t border-white/10 space-y-1 text-[11px] text-slate-300">
                          {critResult.met !== 'full' && (
                            <p className="text-slate-200">
                              <span className="text-slate-400">Your answer:</span>{' '}
                              {critResult.actual ?? '(blank)'} ·{' '}
                              <span className="text-emerald-300">Expected:</span>{' '}
                              {critResult.expected ?? ''}
                            </p>
                          )}
                          <p className="text-slate-300">{critResult.feedback}</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : exercise.format === 'fill_in_blank' && exercise.blanks ? (
              <div data-testid="challenge-fill-in-blank" className="space-y-2.5">
                {exercise.blanks.map((b) => (
                  <div key={b.id} className="space-y-1">
                    <label
                      htmlFor={`fib-${b.id}`}
                      className="block text-xs text-slate-300"
                    >
                      {b.label || `Blank (${b.id})`}
                    </label>
                    <input
                      id={`fib-${b.id}`}
                      type="text"
                      disabled={!canEditSession}
                      value={blankAnswers[b.id] ?? ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setBlankAnswers((prev) => ({ ...prev, [b.id]: val }));
                      }}
                      placeholder={b.placeholder || 'Type your answer...'}
                      className="w-full rounded-lg bg-[#111622] border border-white/15 px-3.5 py-2.5 text-sm text-slate-100 font-mono placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-60"
                    />
                  </div>
                ))}
              </div>
            ) : isObjectivePracticeFormat(exercise.format) && exercise.options ? (
              <div className="space-y-2.5">
                <div
                  role={
                    exercise.format === 'multiple_choice' ? 'radiogroup' : 'group'
                  }
                  aria-label={
                    isSetupConfirmation
                      ? 'Setup confirmation options'
                      : 'Challenge answer options'
                  }
                  className="space-y-2"
                >
                  {exercise.options.map((opt) => {
                    const selected = selectedOptionIds.includes(opt.id);
                    const isSetupRadio = isSetupConfirmation || opt.id.length > 2;
                    const activeStyle = isSetupConfirmation
                      ? opt.id === 'setup_completed'
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-white'
                        : opt.id === 'setup_stuck'
                          ? 'border-amber-500/60 bg-amber-500/15 text-white'
                          : 'border-blue-500/50 bg-blue-500/12 text-white'
                      : 'border-blue-500/60 bg-blue-500/15 text-white';
                    const activeDotStyle = isSetupConfirmation
                      ? opt.id === 'setup_completed'
                        ? 'border-emerald-400 bg-emerald-500 text-white'
                        : opt.id === 'setup_stuck'
                          ? 'border-amber-400 bg-amber-500 text-white'
                          : 'border-blue-400 bg-blue-500 text-white'
                      : 'border-blue-400 bg-blue-500 text-white';

                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role={exercise.format === 'multiple_choice' ? 'radio' : 'checkbox'}
                        aria-checked={selected}
                        disabled={!canEditSession}
                        onClick={() => handleToggleOption(opt.id)}
                        className={`w-full text-left p-3 rounded-lg border text-xs transition-colors flex items-start gap-2.5 ${
                          selected
                            ? activeStyle
                            : 'border-white/10 bg-[#111622] hover:border-white/25 text-slate-200'
                        } disabled:opacity-60`}
                      >
                        <span
                          className={`mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center border text-[10px] font-mono ${
                            exercise.format === 'multiple_choice'
                              ? 'rounded-full'
                              : 'rounded'
                          } ${
                            selected ? activeDotStyle : 'border-white/25 text-slate-400'
                          }`}
                        >
                          {isSetupRadio ? (
                            selected ? (
                              <span className="w-1.5 h-1.5 rounded-full bg-white" />
                            ) : null
                          ) : (
                            opt.id.toUpperCase()
                          )}
                        </span>
                        <span className="leading-relaxed">{opt.label}</span>
                      </button>
                    );
                  })}
                </div>

                {isSetupConfirmation && selectedOptionIds.includes('setup_stuck') && (
                  <div className="p-3 rounded-lg border border-amber-500/30 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100">
                    <span>
                      Share your command output or error message with AI Tutor to get unstuck quickly.
                    </span>
                    <button
                      type="button"
                      onClick={onOpenMistakeTutor}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Troubleshoot setup in AI Tutor</span>
                    </button>
                  </div>
                )}
              </div>
            ) : exercise.format === 'terminal_command' ? (
              <div
                data-testid="challenge-terminal-simulator"
                className="rounded-xl border border-white/12 bg-[#080B11] overflow-hidden"
              >
                <div className="px-3.5 py-2 border-b border-white/8 bg-[#0D121C] flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                  <span className="inline-flex items-center gap-1.5 text-emerald-300">
                    <Terminal className="w-3.5 h-3.5" />
                    <span>bash · simulated terminal</span>
                  </span>
                  {commandDraft.trim().length > 0 && (
                    <button
                      type="button"
                      disabled={!canEditSession}
                      onClick={() => setCommandDraft('')}
                      className="text-slate-400 hover:text-white disabled:opacity-40"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <div className="p-3.5 space-y-2.5 font-mono text-xs">
                  <div className="flex items-center gap-2">
                    <span className="text-emerald-400 select-none shrink-0">
                      {exercise.terminalPrompt || '$'}
                    </span>
                    <label htmlFor="challenge-terminal-input" className="sr-only">
                      Terminal command input
                    </label>
                    <input
                      id="challenge-terminal-input"
                      data-testid="challenge-terminal-input"
                      type="text"
                      spellCheck={false}
                      autoCapitalize="off"
                      autoComplete="off"
                      autoCorrect="off"
                      value={commandDraft}
                      disabled={!canEditSession}
                      onChange={(e) => setCommandDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && canSubmit && !busy) {
                          e.preventDefault();
                          void handleSubmit();
                        }
                      }}
                      placeholder="Enter shell command (press Enter or click Submit)..."
                      className="flex-1 bg-transparent text-slate-100 placeholder:text-slate-600 focus:outline-none disabled:opacity-60"
                    />
                  </div>
                  {viewedAttempt?.submission.commandResponse && (
                    <div className="pt-2 border-t border-white/8 text-[11px] text-slate-400">
                      <span className="text-slate-500">Last run:</span>{' '}
                      <code className="text-slate-200">
                        {viewedAttempt.submission.commandResponse}
                      </code>
                    </div>
                  )}
                </div>
              </div>
            ) : exercise.format === 'sequence' && exercise.sequenceItems ? (
              <div
                data-testid="challenge-sequence-editor"
                className="space-y-2"
              >
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Arrange the steps in exact execution order (top to bottom):</span>
                  <button
                    type="button"
                    disabled={!canEditSession}
                    onClick={() =>
                      setOrderedItemIds(
                        (exercise.sequenceItems ?? []).map((item) => item.id)
                      )
                    }
                    className="text-[11px] text-slate-400 hover:text-white underline disabled:opacity-40"
                  >
                    Reset Order
                  </button>
                </div>
                <ol className="space-y-2">
                  {(orderedItemIds.length === exercise.sequenceItems.length
                    ? orderedItemIds
                    : exercise.sequenceItems.map((i) => i.id)
                  ).map((itemId, idx, arr) => {
                    const item = exercise.sequenceItems?.find(
                      (s) => s.id === itemId
                    );
                    if (!item) return null;
                    return (
                      <li
                        key={item.id}
                        className="p-3 rounded-lg border border-white/10 bg-[#111622] flex items-center justify-between gap-3 text-xs text-slate-200"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-5 h-5 rounded-full bg-cyan-500/15 border border-cyan-400/30 font-mono text-[11px] text-cyan-300 flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <span className="leading-relaxed">{item.label}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            aria-label={`Move step ${idx + 1} up`}
                            disabled={!canEditSession || idx === 0}
                            onClick={() => moveSequenceItem(idx, -1)}
                            className="p-1.5 rounded border border-white/10 bg-white/4 hover:bg-white/10 disabled:opacity-30 text-slate-200"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Move step ${idx + 1} down`}
                            disabled={!canEditSession || idx === arr.length - 1}
                            onClick={() => moveSequenceItem(idx, 1)}
                            className="p-1.5 rounded border border-white/10 bg-white/4 hover:bg-white/10 disabled:opacity-30 text-slate-200"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              </div>
            ) : exercise.format === 'numerical' ? (
              <div className="flex items-center gap-2 max-w-xs">
                <label htmlFor="challenge-numeric-input" className="sr-only">
                  Numerical answer
                </label>
                <input
                  id="challenge-numeric-input"
                  type="text"
                  inputMode="decimal"
                  value={numericDraft}
                  disabled={!canEditSession}
                  onChange={(e) => setNumericDraft(e.target.value)}
                  placeholder="Enter numerical value..."
                  className="flex-1 rounded-lg bg-[#111622] border border-white/12 px-3 py-2 text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-60"
                />
                {exercise.numericUnit && (
                  <span className="text-xs font-mono text-slate-400">
                    {exercise.numericUnit}
                  </span>
                )}
              </div>
            ) : isCodePracticeFormat(exercise.format) ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="inline-flex items-center gap-1.5">
                    <Code2 className="w-3.5 h-3.5 text-blue-400" />
                    Code Workbench ({exercise.codeLanguage ?? 'javascript'})
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Draft auto-saved
                  </span>
                </div>
                {renderMissingSymbolBanner(() => {
                  const starter = exercise.starterCode ?? '';
                  setCodeDraft(starter);
                  setTerminalOutput(null);
                  if (draftKey) clearDraft(draftKey);
                })}
                <CodeIdeEditor
                  id="lesson-challenge-code-editor"
                  fileName={activeEntryFileName}
                  language={exercise.codeLanguage ?? 'javascript'}
                  value={codeDraft}
                  onChange={setCodeDraft}
                  onRunShortcut={() => {
                    if (canSubmit) void handleSubmit();
                  }}
                  readOnly={editorState.isReadOnly}
                  submissionBanner={submissionBanner}
                  testCriteria={cleanCriteria}
                  visibleChecks={displayVisibleChecks}
                  expectedExamples={exercise.publicExamples ?? exercise.expectedExamples}
                  submittedTestResults={submittedTestResults}
                  submittedTestSummary={submittedTestSummary}
                  terminalOutput={terminalOutput}
                  runningCode={quickRunning}
                  executionPhase={executionPhase}
                  executionPhaseDetail={executionPhaseDetail}
                  onRunCode={() => void handleQuickRunCode()}
                  onCancelRun={handleCancelRun}
                  onClearTerminal={() => setTerminalOutput(null)}
                  runtimeBadge={runtimeBadge}
                  starterCode={exercise.starterCode}
                  onResetStarter={() => {
                    const starter = exercise.starterCode ?? '';
                    setCodeDraft(starter);
                    setTerminalOutput(null);
                    if (draftKey) clearDraft(draftKey);
                  }}
                  editorHeightClass="h-65"
                />
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                  <label htmlFor="lesson-challenge-text-input">
                    {activeInteractionType === 'short_text'
                      ? 'Short Answer'
                      : activeInteractionType === 'scenario'
                        ? 'Scenario Decision & Justification'
                        : 'Structured Response'}
                  </label>
                  <span className="text-[11px] text-slate-500">
                    Draft auto-saved
                  </span>
                </div>
                <textarea
                  id="lesson-challenge-text-input"
                  rows={
                    activeInteractionType === 'short_text'
                      ? 4
                      : 7
                  }
                  value={textDraft}
                  disabled={!canEditSession}
                  onChange={(e) => setTextDraft(e.target.value)}
                  placeholder={
                    exercise.format === 'configuration_analysis'
                      ? 'Write the commands, YAML/config, or analysis here...'
                      : activeInteractionType === 'scenario'
                        ? 'State your decision clearly and justify the trade-offs against the scenario constraints...'
                        : activeInteractionType === 'short_text'
                          ? 'Write a concise, accurate answer...'
                          : 'Complete each evaluation criterion clearly...'
                  }
                  className={`w-full rounded-lg bg-[#111622] border border-white/12 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-60 ${
                    exercise.format === 'configuration_analysis'
                      ? 'font-mono text-xs'
                      : ''
                  }`}
                />
              </div>
            )}
          </div>

          {/* Progressive Hints */}
          {exercise.revealedHints.length > 0 && (
            <div className="space-y-2">
              {exercise.revealedHints.map((h) => (
                <div
                  key={h.level}
                  className="p-3 rounded-lg border border-amber-500/25 bg-amber-500/6 text-xs text-amber-100"
                >
                  <span className="font-medium text-amber-300">
                    Hint {h.level}:{' '}
                  </span>
                  {h.guidance}
                </div>
              ))}
            </div>
          )}

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              {session.status === 'active' && (
                <button
                  type="button"
                  disabled={!canSubmit || busy}
                  onClick={() => void handleSubmit()}
                  data-testid="submit-lesson-challenge-btn"
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-45 text-xs font-medium text-white transition-colors"
                >
                  {busyAction === 'submit' || busyAction === 'next' ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Evaluating...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>{isSetupConfirmation ? 'Confirm Status' : 'Submit'}</span>
                    </>
                  )}
                </button>
              )}

              {actions.canRequestHint && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onRequestHint(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 bg-white/3 hover:bg-white/7 disabled:opacity-45 text-xs font-medium text-slate-200"
                >
                  {busyAction === 'hint' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span>
                    Hint ({exercise.revealedHints.length + 1}/
                    {exercise.totalHintsAvailable})
                  </span>
                </button>
              )}

              {session.currentExerciseSubmitted && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={onNextAdaptiveChallenge}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/12 bg-white/3 hover:bg-white/7 disabled:opacity-45 text-xs font-medium text-slate-200"
                >
                  <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                  <span>Try Another Challenge</span>
                </button>
              )}
            </div>
          </div>

          {/* Evaluation Feedback */}
          {viewedAttempt && (
            <div
              data-testid="lesson-challenge-feedback"
              className={`p-4 rounded-xl border space-y-3 text-xs ${
                viewedAttempt.evaluation.outcome === 'correct'
                  ? 'border-emerald-500/35 bg-emerald-500/7'
                  : viewedAttempt.evaluation.outcome === 'partially_correct'
                    ? 'border-amber-500/35 bg-amber-500/7'
                    : viewedAttempt.evaluation.outcome === 'ambiguous'
                      ? 'border-blue-500/35 bg-blue-500/7'
                      : 'border-red-500/35 bg-red-500/7'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  {viewedAttempt.evaluation.outcome === 'correct' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : viewedAttempt.evaluation.outcome === 'partially_correct' ? (
                    <AlertTriangle className="w-4 h-4 text-amber-400" />
                  ) : viewedAttempt.evaluation.outcome === 'ambiguous' ? (
                    <HelpCircle className="w-4 h-4 text-blue-400" />
                  ) : (
                    <XCircle className="w-4 h-4 text-red-400" />
                  )}
                  <span className="text-white">
                    {(() => {
                      const sb = viewedAttempt.evaluation.sandboxSummary;
                      const isInfra = Boolean(
                        sb &&
                          (sb.infrastructureFailure ||
                            sb.status === 'unavailable_runtime' ||
                            sb.status === 'unsupported_challenge' ||
                            (sb.status === 'security_blocked' &&
                              sb.blockedSource === 'private_harness'))
                      );
                      if (isInfra && sb) {
                        return sb.missingDependency
                          ? `Runtime Dependency Missing (${sb.missingDependency})`
                          : sb.status === 'security_blocked'
                            ? 'Private Harness Infrastructure Error (Not Executed)'
                            : 'Execution Infrastructure Unavailable (Not Executed)';
                      }
                      if (sb?.status === 'security_blocked') {
                        return 'Security Policy Violation (Not Executed)';
                      }
                      if (
                        sb &&
                        sb.totalTests === 0 &&
                        viewedAttempt.evaluation.outcome !== 'correct'
                      ) {
                        return sb.status === 'compile_error'
                          ? 'Compilation / Syntax Error (0 tests ran)'
                          : sb.status === 'timeout'
                            ? 'Execution Timed Out (0 tests ran)'
                            : 'Runtime Error (0 tests ran)';
                      }
                      return `${formatPracticeOutcomeLabel(viewedAttempt.evaluation.outcome)} (${Math.round(viewedAttempt.evaluation.scorePercent)}%)`;
                    })()}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/30 text-slate-300">
                    {viewedAttempt.evaluation.verificationMethod ===
                    'sandbox_execution' ? (
                      <Terminal className="w-3 h-3 text-emerald-400" />
                    ) : (
                      <ShieldCheck className="w-3 h-3 text-blue-400" />
                    )}
                    {formatVerificationMethodLabel(
                      viewedAttempt.evaluation.verificationMethod
                    )}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-black/30 text-slate-300">
                    {formatPracticeAssistanceLabel(
                      viewedAttempt.assistanceLevel
                    )}
                  </span>
                </div>
              </div>

              <p className="text-slate-200 leading-relaxed">
                {viewedAttempt.evaluation.feedbackSummary}
              </p>

              {viewedAttempt.evaluation.reasoningGaps.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-amber-200">
                    What to improve:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                    {viewedAttempt.evaluation.reasoningGaps.map((gap, idx) => (
                      <li key={idx}>{gap}</li>
                    ))}
                  </ul>
                </div>
              )}

              {viewedAttempt.evaluation.suggestedNextSteps.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-blue-200">
                    Helpful tips:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 text-slate-300">
                    {viewedAttempt.evaluation.suggestedNextSteps.map(
                      (tip, idx) => (
                        <li key={idx}>{tip}</li>
                      )
                    )}
                  </ul>
                </div>
              )}

              {viewedAttempt.evaluation.verificationMethod ===
                'ai_advisory_unexecuted' && (
                <div className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-md px-2.5 py-1.5">
                  Static AI review only — code was not executed in a runtime sandbox.
                </div>
              )}

              {viewedAttempt.evaluation.outcome === 'ambiguous' && (
                <div className="text-[11px] text-blue-200 bg-blue-500/10 border border-blue-500/25 rounded-md px-2.5 py-1.5">
                  This response was flagged as uncertain and routed for human review before mastery credit is applied.
                </div>
              )}

              {viewedAttempt.evaluation.sandboxSummary && (
                <div className="p-2.5 rounded-lg bg-[#0B0E14] border border-white/10 text-[11px] font-mono text-slate-300 space-y-1">
                  <div>
                    {viewedAttempt.evaluation.sandboxSummary.infrastructureFailure ||
                    viewedAttempt.evaluation.sandboxSummary.executed === false ||
                    viewedAttempt.evaluation.sandboxSummary.totalTests === 0
                      ? `Sandbox (${viewedAttempt.evaluation.sandboxSummary.language}) · ${viewedAttempt.evaluation.sandboxSummary.status}: ${viewedAttempt.evaluation.sandboxSummary.note}`
                      : `Sandbox (${viewedAttempt.evaluation.sandboxSummary.language}): ${viewedAttempt.evaluation.sandboxSummary.passedTests}/${viewedAttempt.evaluation.sandboxSummary.totalTests} tests passed (${viewedAttempt.evaluation.sandboxSummary.durationMs}ms)`}
                  </div>
                  {viewedAttempt.evaluation.sandboxSummary.stdout && (
                    <pre className="overflow-x-auto whitespace-pre-wrap text-slate-400">
                      {viewedAttempt.evaluation.sandboxSummary.stdout}
                    </pre>
                  )}
                  {stripBenignLauncherWarnings(
                    viewedAttempt.evaluation.sandboxSummary.stderr
                  ) && (
                    <pre className="overflow-x-auto whitespace-pre-wrap text-red-300">
                      {stripBenignLauncherWarnings(
                        viewedAttempt.evaluation.sandboxSummary.stderr
                      )}
                    </pre>
                  )}
                </div>
              )}

              {viewedAttempt.evaluation.outcome !== 'correct' && (
                <button
                  type="button"
                  onClick={onOpenMistakeTutor}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-300 hover:text-blue-200 underline"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {isSetupConfirmation
                      ? 'Troubleshoot setup in AI Tutor'
                      : 'Help me understand my mistake in AI Tutor'}
                  </span>
                </button>
              )}

              {exercise.workedSolution &&
          Boolean(viewedAttempt.evaluation.referenceSolution?.trim()) && (
                <details className="pt-2 border-t border-white/10">
                  <summary className="cursor-pointer text-xs font-medium text-slate-300 hover:text-white">
                    View Reference Solution &amp; Explanation
                  </summary>
                  <div className="mt-2 space-y-2 text-xs text-slate-300">
                    <pre className="p-2.5 rounded-lg bg-[#0B0E14] border border-white/10 font-mono whitespace-pre-wrap overflow-x-auto">
                      {formatReferenceCode(exercise.workedSolution.referenceSolution)}
                    </pre>
                    <p className="text-slate-400">
                      {exercise.workedSolution.explanation}
                    </p>
                  </div>
                </details>
              )}
            </div>
          )}

          {renderLessonNavigationBar(false)}

          {/* Previous Attempt History */}
          {historyOpen && session.attempts.length > 0 && (
            <div className="pt-3 border-t border-white/10 space-y-2">
              <div className="text-xs font-medium text-slate-400">
                Attempt History
              </div>
              <div className="space-y-1.5">
                {[...session.attempts].reverse().map((att, idx) => (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => setSelectedHistoryId(att.id)}
                    className={`w-full text-left px-3 py-2 rounded-lg border text-xs flex items-center justify-between gap-2 transition-colors ${
                      viewedAttempt?.id === att.id
                        ? 'border-blue-500/40 bg-blue-500/10 text-white'
                        : 'border-white/8 bg-[#111622] hover:bg-white/4 text-slate-300'
                    }`}
                  >
                    <span className="truncate">
                      Attempt #{session.attempts.length - idx} ·{' '}
                      {formatPracticeOutcomeLabel(att.evaluation.outcome)} (
                      {Math.round(att.evaluation.scorePercent)}%)
                    </span>
                    <span className="text-[11px] text-slate-400 shrink-0">
                      {formatPracticeAssistanceLabel(att.assistanceLevel)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {celebrationModal}
    </section>
  );
}
