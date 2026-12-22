import type {
  ChallengeExpectedExample,
  ChallengeInteractionType,
  ChallengeVisibleCheck,
  PracticeAssistanceLevel,
  PracticeAttemptRecord,
  PracticeCriterionEvaluation,
  PracticeExerciseFormat,
  PracticeMode,
  PracticeOutcome,
  PracticeSessionPublic,
  PracticeVerificationMethod,
} from '../../shared/types';
import type { ExecutionTestCaseResult } from '../../shared/executionContract';
import {
  extractStarterCodeAndCleanPrompt,
  splitStructuredCriteria,
} from '../../shared/challengeUtils';

export function formatPracticeModeLabel(mode: PracticeMode): string {
  switch (mode) {
    case 'foundational':
      return 'Foundational Prerequisite';
    case 'guided':
      return 'Guided Scaffolded';
    case 'application':
      return 'Applied Practice';
    case 'misconception_targeted':
      return 'Misconception Check';
    case 'transfer':
      return 'Novel Transfer';
    case 'challenge':
      return 'Advanced Challenge';
    case 'retention':
      return 'Retention Recall';
  }
}

export function formatPracticeFormatLabel(format: PracticeExerciseFormat): string {
  switch (format) {
    case 'multiple_choice':
      return 'Multiple Choice';
    case 'multiple_select':
      return 'Multi-Select';
    case 'fill_in_blank':
      return 'Fill in the Blank';
    case 'concept_check':
      return 'Concept Check';
    case 'short_written':
      return 'Short Written';
    case 'extended_written':
      return 'Extended Analysis';
    case 'numerical':
      return 'Numerical Calculation';
    case 'mathematical_derivation':
      return 'Derivation';
    case 'terminal_command':
      return 'Terminal Command';
    case 'sequence':
      return 'Step Sequence';
    case 'scenario':
      return 'Scenario Analysis';
    case 'error_identification':
      return 'Error Identification';
    case 'code_writing':
      return 'Code Implementation';
    case 'debugging':
      return 'Debugging Task';
    case 'architecture_decision':
      return 'Architecture Decision';
    case 'configuration_analysis':
      return 'Configuration Analysis';
    case 'practical_task':
      return 'Practical Task';
  }
}

export function formatPracticeAssistanceLabel(
  level: PracticeAssistanceLevel
): string {
  switch (level) {
    case 'independent':
      return 'Independent';
    case 'small_hint':
      return 'Small Hint Used';
    case 'substantial_assistance':
      return 'Substantial Assistance';
    case 'worked_solution':
      return 'Worked Solution Viewed (Formative Only)';
  }
}

export function formatVerificationMethodLabel(
  method: PracticeVerificationMethod
): string {
  switch (method) {
    case 'deterministic':
      return 'Deterministic Check';
    case 'numeric_tolerance':
      return 'Numeric Tolerance Verification';
    case 'sandbox_execution':
      return 'Verified via Sandboxed Test Execution';
    case 'ai_rubric':
      return 'AI Rubric Evaluation';
    case 'ai_advisory_unexecuted':
      return 'AI Advisory Review (Code Not Executed)';
  }
}

export function formatPracticeOutcomeLabel(outcome: PracticeOutcome): string {
  switch (outcome) {
    case 'correct':
      return 'Correct';
    case 'partially_correct':
      return 'Partially Correct';
    case 'incorrect':
      return 'Needs Revision';
    case 'ambiguous':
      return 'Ambiguous Response';
  }
}

export function formatInteractionTypeLabel(
  interactionType: ChallengeInteractionType
): string {
  switch (interactionType) {
    case 'code_editor':
      return 'Code Editor';
    case 'debugging':
      return 'Debugging';
    case 'multiple_choice':
      return 'Multiple Choice';
    case 'multiple_select':
      return 'Multi-Select';
    case 'fill_in_blank':
      return 'Fill in the Blank';
    case 'concept_check':
      return 'Concept Check';
    case 'short_text':
      return 'Short Text';
    case 'numerical':
      return 'Numerical';
    case 'terminal_command':
      return 'Terminal Command';
    case 'sequence':
      return 'Step Sequence';
    case 'scenario':
      return 'Scenario Decision';
    case 'structured_response':
      return 'Structured Response';
  }
}

export function isCodePracticeFormat(format: PracticeExerciseFormat): boolean {
  return format === 'code_writing' || format === 'debugging';
}

export function isObjectivePracticeFormat(
  format: PracticeExerciseFormat
): boolean {
  return format === 'multiple_choice' || format === 'multiple_select';
}

export function pickPreferredPracticeSession(
  sessions: PracticeSessionPublic[],
  preferredCompetencyId?: string
): PracticeSessionPublic | null {
  const usable = sessions.filter(
    (s) => !(s.status === 'abandoned' && s.attempts.length === 0)
  );
  if (usable.length === 0) return null;

  const sorted = [...usable].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  );

  if (preferredCompetencyId) {
    const activeForComp = sorted.find(
      (s) => s.competencyId === preferredCompetencyId && s.status === 'active'
    );
    if (activeForComp) return activeForComp;

    const latestForComp = sorted.find(
      (s) => s.competencyId === preferredCompetencyId
    );
    if (latestForComp) return latestForComp;
  }

  return sorted.find((s) => s.status === 'active') ?? sorted[0];
}

export function makePracticeClientRequestId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`;
}

export interface PracticeActionState {
  canSubmit: boolean;
  canRequestHint: boolean;
  canRevealWorkedSolution: boolean;
  canRequestNext: boolean;
  canComplete: boolean;
  canPause: boolean;
  canResume: boolean;
  remainingHints: number;
}

export function getPracticeActionState(
  session: PracticeSessionPublic | null
): PracticeActionState {
  if (!session) {
    return {
      canSubmit: false,
      canRequestHint: false,
      canRevealWorkedSolution: false,
      canRequestNext: false,
      canComplete: false,
      canPause: false,
      canResume: false,
      remainingHints: 0,
    };
  }

  const isActive = session.status === 'active';
  const exercise = session.currentExercise;
  const remainingHints = exercise
    ? Math.max(0, exercise.totalHintsAvailable - exercise.revealedHints.length)
    : 0;
  const awaitingSubmission =
    isActive && exercise !== null && !session.currentExerciseSubmitted;

  return {
    canSubmit: awaitingSubmission,
    canRequestHint:
      awaitingSubmission &&
      !session.workedSolutionRevealedForCurrent &&
      remainingHints > 0,
    canRevealWorkedSolution:
      awaitingSubmission && !session.workedSolutionRevealedForCurrent,
    canRequestNext:
      isActive && (exercise === null || session.currentExerciseSubmitted),
    canComplete: isActive && session.attempts.length > 0,
    canPause: isActive,
    canResume: session.status === 'abandoned',
    remainingHints,
  };
}

export function formatPracticeSessionMetadata(
  session: PracticeSessionPublic
): string[] {
  const parts: string[] = [
    `${session.competencyCode} ${session.competencyTitle}`,
    formatPracticeModeLabel(session.currentMode),
    session.currentDifficulty,
  ];

  if (session.currentExercise) {
    parts.push(formatPracticeFormatLabel(session.currentExercise.format));
    parts.push(`~${session.currentExercise.estimatedMinutes} min`);
  }

  if (session.status !== 'active') {
    parts.push(session.status === 'completed' ? 'Completed' : 'Paused');
  }

  return parts;
}

export interface ChallengeDraftValues {
  code?: string;
  text?: string;
  numeric?: string;
  options?: string[];
  command?: string;
  orderedIds?: string[];
}

export interface ResolvedChallengeEditorState {
  isLockedSubmitted: boolean;
  isReadOnly: boolean;
  initialCode: string;
  initialText: string;
  initialNumeric: string;
  initialOptions: string[];
  initialCommand: string;
  initialOrderedIds: string[];
  attemptNumber: number;
  latestOutcome: PracticeOutcome | null;
  primaryActionLabel: 'Submit';
}

/**
 * Resolves the authoritative editor lock, initial draft content, and action label
 * for a lesson challenge across initial entry, resubmission edits,
 * browser refresh, and navigating away/returning.
 * Submitted challenges remain directly editable without requiring an Edit & Retry unlock click.
 */
export function resolveChallengeEditorState(params: {
  session: PracticeSessionPublic | null;
  savedDraft: ChallengeDraftValues | null;
  busy: boolean;
}): ResolvedChallengeEditorState {
  const { session, savedDraft, busy } = params;
  const exercise = session?.currentExercise ?? null;

  if (!session || !exercise) {
    return {
      isLockedSubmitted: false,
      isReadOnly: busy,
      initialCode: '',
      initialText: '',
      initialNumeric: '',
      initialOptions: [],
      initialCommand: '',
      initialOrderedIds: [],
      attemptNumber: 0,
      latestOutcome: null,
      primaryActionLabel: 'Submit',
    };
  }

  const baseExerciseId = exercise.id.replace(/-retry-\d+$/, '');
  const matchingAttempts = session.attempts.filter(
    (a) =>
      a.exerciseId === exercise.id ||
      a.exerciseId.replace(/-retry-\d+$/, '') === baseExerciseId
  );
  const exactAttempt = [...session.attempts]
    .reverse()
    .find((a) => a.exerciseId === exercise.id);
  const latestSameChallengeAttempt =
    exactAttempt ??
    matchingAttempts[matchingAttempts.length - 1] ??
    null;

  const isLockedSubmitted = false;
  const isReadOnly = busy;
  const hasSubmittedAttempt = Boolean(
    session.currentExerciseSubmitted || latestSameChallengeAttempt
  );

  const starter = exercise.starterCode ?? '';

  const restoredCode =
    savedDraft?.code && savedDraft.code.trim().length > 0
      ? savedDraft.code
      : hasSubmittedAttempt && latestSameChallengeAttempt?.submission.codeResponse
        ? latestSameChallengeAttempt.submission.codeResponse
        : starter;

  const restoredText =
    savedDraft?.text && savedDraft.text.trim().length > 0
      ? savedDraft.text
      : hasSubmittedAttempt && latestSameChallengeAttempt?.submission.textResponse
        ? latestSameChallengeAttempt.submission.textResponse
        : '';

  const restoredNumeric =
    savedDraft?.numeric && savedDraft.numeric.trim().length > 0
      ? savedDraft.numeric
      : hasSubmittedAttempt &&
          latestSameChallengeAttempt?.submission.numericResponse
        ? latestSameChallengeAttempt.submission.numericResponse
        : '';

  const restoredOptions =
    savedDraft?.options && savedDraft.options.length > 0
      ? savedDraft.options
      : hasSubmittedAttempt &&
          latestSameChallengeAttempt?.submission.selectedOptionIds
        ? latestSameChallengeAttempt.submission.selectedOptionIds
        : [];

  const restoredCommand =
    savedDraft?.command && savedDraft.command.trim().length > 0
      ? savedDraft.command
      : hasSubmittedAttempt &&
          (latestSameChallengeAttempt?.submission.commandResponse ??
            latestSameChallengeAttempt?.submission.textResponse)
        ? (latestSameChallengeAttempt.submission.commandResponse ??
            latestSameChallengeAttempt.submission.textResponse ??
            '')
        : exercise.starterCommand ?? '';

  const defaultSeqIds = (exercise.sequenceItems ?? []).map((it) => it.id);
  const validSeqIdSet = new Set(defaultSeqIds);
  const candidateOrdered =
    savedDraft?.orderedIds &&
    savedDraft.orderedIds.length === defaultSeqIds.length &&
    savedDraft.orderedIds.every((id) => validSeqIdSet.has(id))
      ? savedDraft.orderedIds
      : hasSubmittedAttempt &&
          latestSameChallengeAttempt?.submission.orderedItemIds &&
          latestSameChallengeAttempt.submission.orderedItemIds.length ===
            defaultSeqIds.length &&
          latestSameChallengeAttempt.submission.orderedItemIds.every((id) =>
            validSeqIdSet.has(id)
          )
        ? latestSameChallengeAttempt.submission.orderedItemIds
        : defaultSeqIds;

  return {
    isLockedSubmitted,
    isReadOnly,
    initialCode: restoredCode,
    initialText: restoredText,
    initialNumeric: restoredNumeric,
    initialOptions: restoredOptions,
    initialCommand: restoredCommand,
    initialOrderedIds: candidateOrdered,
    attemptNumber: matchingAttempts.length,
    latestOutcome: latestSameChallengeAttempt?.evaluation.outcome ?? null,
    primaryActionLabel: 'Submit',
  };
}

interface PublicRefCheck {
  label: string;
  input?: string;
  expectedOutput?: string;
}

const GENERIC_CHECK_TOKENS = new Set([
  'test',
  'get',
  'post',
  'put',
  'delete',
  'patch',
  'check',
  'case',
  'returns',
  'return',
  'endpoint',
  'route',
  'function',
  'valid',
  'invalid',
  'with',
  'for',
  'the',
  'and',
  'should',
  'pass',
  'passes',
  'passed',
  'status',
  'response',
  'http',
  'json',
  'call',
]);

function extractDistinctiveTokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9_]+/g) ?? []).filter(
    (tok) => tok.length >= 2 && !GENERIC_CHECK_TOKENS.has(tok)
  );
}

function parseActualAndExpectedFromFeedback(feedback: string): {
  actual?: string;
  expected?: string;
} {
  const trimmed = feedback.trim();
  if (!trimmed) return {};

  const expectedGot = trimmed.match(
    /expected\s+(.+?)(?:,\s*|\s+but\s+)got\s+(.+?)(?:\.?$)/i
  );
  if (expectedGot) {
    return {
      expected: expectedGot[1]?.trim() || undefined,
      actual: expectedGot[2]?.trim() || undefined,
    };
  }

  const assertionNeq = trimmed.match(
    /AssertionError:\s*(.+?)\s*!=\s*(.+?)(?:\.?$)/i
  );
  if (assertionNeq) {
    return {
      actual: assertionNeq[1]?.trim() || undefined,
      expected: assertionNeq[2]?.trim() || undefined,
    };
  }

  const gotOnly = trimmed.match(/\b(?:got|actual)\s*[:=]?\s*(.+?)(?:\.?$)/i);
  if (gotOnly) {
    return {
      actual: gotOnly[1]?.trim() || undefined,
    };
  }

  return {};
}

/**
 * Maps persisted sandbox criterion evaluations onto `ExecutionTestCaseResult`
 * cards, cross-linking missing `input`, `expected`, and `actual` fields against
 * learner-visible checks/examples without ever touching private assertions.
 */
export function buildSubmittedSandboxTestResults(params: {
  criterionResults: PracticeCriterionEvaluation[];
  visibleChecks?: ChallengeVisibleCheck[];
  publicExamples?: ChallengeExpectedExample[];
}): ExecutionTestCaseResult[] {
  const { criterionResults, visibleChecks = [], publicExamples = [] } = params;
  if (criterionResults.length === 0) return [];

  const fromVisible: PublicRefCheck[] = visibleChecks
    .filter((vc) => Boolean(vc.input?.trim() || vc.expectedOutput?.trim()))
    .map((vc) => ({
      label: vc.label?.trim() || vc.input?.trim() || '',
      input: vc.input?.trim() || undefined,
      expectedOutput: vc.expectedOutput?.trim() || undefined,
    }));

  const refChecks: PublicRefCheck[] =
    fromVisible.length > 0
      ? fromVisible
      : publicExamples
          .filter((ex) => Boolean(ex.input?.trim() || ex.output?.trim()))
          .map((ex) => ({
            label: ex.input?.trim() || ex.output?.trim() || '',
            input: ex.input?.trim() || undefined,
            expectedOutput: ex.output?.trim() || undefined,
          }));

  const usedRefIndices = new Set<number>();

  return criterionResults.map((cr, idx) => {
    const msMatch = cr.feedback.match(/\b(\d+)\s*ms\b/i);
    const passed = cr.met === 'full';
    const descNorm = cr.description.trim().toLowerCase();
    const descTokens = new Set(extractDistinctiveTokens(cr.description));

    let matchedIdx = -1;

    // Priority 1: exact normalized label/input match
    if (descNorm.length > 0) {
      matchedIdx = refChecks.findIndex((ref, rIdx) => {
        if (usedRefIndices.has(rIdx)) return false;
        const labelNorm = ref.label.trim().toLowerCase();
        const inputNorm = (ref.input ?? '').trim().toLowerCase();
        return descNorm === labelNorm || (inputNorm.length > 0 && descNorm === inputNorm);
      });
    }

    // Priority 2: highest distinctive-token overlap (e.g. "Greet Alice" <-> "GET /greet/Alice")
    if (matchedIdx === -1 && descTokens.size > 0) {
      let bestScore = 0;
      refChecks.forEach((ref, rIdx) => {
        if (usedRefIndices.has(rIdx)) return;
        const refTokens = new Set(
          extractDistinctiveTokens(
            `${ref.label} ${ref.input ?? ''} ${ref.expectedOutput ?? ''}`
          )
        );
        let overlap = 0;
        descTokens.forEach((tok) => {
          if (refTokens.has(tok)) overlap += 1;
        });
        if (overlap > bestScore) {
          bestScore = overlap;
          matchedIdx = rIdx;
        }
      });
    }

    // Priority 3: 1:1 positional match when counts align
    if (
      matchedIdx === -1 &&
      criterionResults.length === refChecks.length &&
      !usedRefIndices.has(idx)
    ) {
      matchedIdx = idx;
    }

    if (matchedIdx >= 0) {
      usedRefIndices.add(matchedIdx);
    }
    const matchedRef = matchedIdx >= 0 ? refChecks[matchedIdx] : undefined;

    const feedbackIo = !passed
      ? parseActualAndExpectedFromFeedback(cr.feedback)
      : {};

    const input = cr.input?.trim() || matchedRef?.input || undefined;
    const expected =
      cr.expected?.trim() ||
      matchedRef?.expectedOutput ||
      feedbackIo.expected ||
      undefined;
    const actual =
      cr.actual?.trim() ||
      feedbackIo.actual ||
      (passed && expected !== undefined ? expected : undefined);

    return {
      id: cr.criterionId,
      name: cr.description,
      passed,
      status: passed ? 'passed' : 'failed',
      ...(input !== undefined ? { input } : {}),
      ...(expected !== undefined ? { expected } : {}),
      ...(actual !== undefined ? { actual } : {}),
      ...(cr.feedback ? { message: cr.feedback } : {}),
      durationMs: msMatch ? Number(msMatch[1]) : 0,
    };
  });
}

export function formatReferenceCode(raw: string): string {
  const trimmed = raw ?? '';
  if (!trimmed.includes('\n') && (trimmed.includes('\\n') || trimmed.includes('\\r\\n'))) {
    return trimmed
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\t/g, '    ');
  }
  return trimmed;
}

export function shouldDiscardExecutionResult(params: {
  stale?: boolean;
  mode?: 'browser_formative' | 'server_authoritative';
  runtimeId?: string;
  activeExecutionId: string | null;
  executionId: string;
  isBrowserScopeCurrent: boolean;
}): boolean {
  if (params.stale === true) return true;
  if (params.activeExecutionId !== params.executionId) return true;
  if (
    params.mode === 'browser_formative' &&
    params.runtimeId !== 'unavailable' &&
    params.runtimeId !== 'server_sandbox' &&
    !params.isBrowserScopeCurrent
  ) {
    return true;
  }
  return false;
}

export const AUTO_ADVANCE_STORAGE_KEY = 'skillforge_auto_advance_next_lesson';

export function loadAutoAdvancePreference(): boolean {
  try {
    return typeof localStorage !== 'undefined' &&
      localStorage.getItem(AUTO_ADVANCE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoAdvancePreference(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(AUTO_ADVANCE_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage quota / privacy mode failures
  }
}

export function evaluatePassCelebrationTransition(params: {
  previousAttemptIds: ReadonlySet<string>;
  latestAttempt: PracticeAttemptRecord | null | undefined;
  didJustSubmit: boolean;
}): {
  shouldCelebrate: boolean;
  shouldClearPendingSubmit: boolean;
  recordAttemptId: string | null;
} {
  if (!params.didJustSubmit || !params.latestAttempt) {
    return {
      shouldCelebrate: false,
      shouldClearPendingSubmit: false,
      recordAttemptId: null,
    };
  }
  if (params.previousAttemptIds.has(params.latestAttempt.id)) {
    // An intermediate session update (such as retry unlock) still shows a prior attempt.
    // Keep the pending submit flag active until the new attempt actually arrives.
    return {
      shouldCelebrate: false,
      shouldClearPendingSubmit: false,
      recordAttemptId: null,
    };
  }
  return {
    shouldCelebrate: params.latestAttempt.evaluation.outcome === 'correct',
    shouldClearPendingSubmit: true,
    recordAttemptId: params.latestAttempt.id,
  };
}

export function shouldTriggerPassCelebration(params: {
  previousAttemptIds: ReadonlySet<string>;
  latestAttempt: PracticeAttemptRecord | null | undefined;
  didJustSubmit: boolean;
}): boolean {
  return evaluatePassCelebrationTransition(params).shouldCelebrate;
}

export function findMissingTargetSymbol(params: {
  targetSignature?: string;
  starterCode?: string;
  learnerCode: string;
}): string | null {
  const sig = params.targetSignature?.trim();
  const starter = params.starterCode?.trim() ?? '';
  const learner = params.learnerCode;
  if (!sig || !starter || !learner.trim()) return null;

  const patterns = [
    /\b(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
    /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/,
    /\b(?:export\s+)?(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/,
    /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
    /\b(?:public|private|internal|protected)\s+(?:static\s+)?(?:async\s+)?[\w<>[\]?,\s]+\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/,
    /\bclass\s+([A-Za-z_][A-Za-z0-9_]*)\b/,
  ];

  let symbol: string | null = null;
  for (const rx of patterns) {
    const m = sig.match(rx);
    if (m?.[1]) {
      symbol = m[1];
      break;
    }
  }
  if (!symbol) return null;

  const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRx = new RegExp(`\\b${escaped}\\b`);
  if (!wordRx.test(starter)) return null;
  if (wordRx.test(learner)) return null;
  return symbol;
}

const OBJECTIVE_SPOILER_TYPES = new Set<string>([
  'multiple_choice',
  'multiple_select',
  'numerical',
  'terminal_command',
  'sequence',
  'concept_check',
  'fill_in_blank',
]);

export function shouldHideSpoilerCriteria(
  interactionType: ChallengeInteractionType | string | null | undefined,
  isSetupCheck = false
): boolean {
  if (isSetupCheck || !interactionType) return false;
  return OBJECTIVE_SPOILER_TYPES.has(String(interactionType).trim().toLowerCase());
}

export function buildYourTaskBriefing(params: {
  lessonTitle: string;
  interactionType: ChallengeInteractionType | string | null | undefined;
  isSetupCheck?: boolean;
  rawPrompt: string;
}): { useBriefing: boolean; text: string } {
  const key = String(params.interactionType ?? '').trim().toLowerCase();
  if (
    params.isSetupCheck ||
    !key ||
    key === 'code_editor' ||
    key === 'debugging'
  ) {
    return { useBriefing: false, text: params.rawPrompt };
  }
  switch (key) {
    case 'multiple_choice':
    case 'multiple_select':
    case 'concept_check':
    case 'fill_in_blank':
      return {
        useBriefing: true,
        text: `Answer the question(s) in the Lesson Challenge panel to demonstrate your understanding of "${params.lessonTitle}".`,
      };
    case 'numerical':
      return {
        useBriefing: true,
        text: `Solve the calculation in the Lesson Challenge panel to demonstrate your understanding of "${params.lessonTitle}".`,
      };
    case 'terminal_command':
      return {
        useBriefing: true,
        text: `Enter the command in the simulated terminal in the Lesson Challenge panel to demonstrate your understanding of "${params.lessonTitle}".`,
      };
    case 'sequence':
      return {
        useBriefing: true,
        text: `Arrange the steps in the correct order in the Lesson Challenge panel to demonstrate your understanding of "${params.lessonTitle}".`,
      };
    default:
      return {
        useBriefing: true,
        text: `Complete the challenge in the Lesson Challenge panel to demonstrate your understanding of "${params.lessonTitle}".`,
      };
  }
}

export { extractStarterCodeAndCleanPrompt, splitStructuredCriteria };
