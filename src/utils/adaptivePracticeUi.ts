import type {
  ChallengeExpectedExample,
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
    case 'short_written':
      return 'Short Written';
    case 'extended_written':
      return 'Extended Analysis';
    case 'numerical':
      return 'Numerical Calculation';
    case 'mathematical_derivation':
      return 'Derivation';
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
}

export interface ResolvedChallengeEditorState {
  isLockedSubmitted: boolean;
  isReadOnly: boolean;
  initialCode: string;
  initialText: string;
  initialNumeric: string;
  initialOptions: string[];
  attemptNumber: number;
  latestOutcome: PracticeOutcome | null;
  primaryActionLabel: 'Submit' | 'Edit & Retry';
}

/**
 * Resolves the authoritative editor lock, initial draft content, and action label
 * for a lesson challenge across initial entry, submission lock, Edit & Retry,
 * browser refresh, and navigating away/returning.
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

  const isLockedSubmitted = Boolean(session.currentExerciseSubmitted);
  const isReadOnly = isLockedSubmitted || busy;
  const isRetryAttempt = /-retry-\d+$/.test(exercise.id);

  const starter = exercise.starterCode ?? '';

  if (isLockedSubmitted) {
    return {
      isLockedSubmitted: true,
      isReadOnly,
      initialCode:
        latestSameChallengeAttempt?.submission.codeResponse ??
        (savedDraft?.code && savedDraft.code.trim().length > 0
          ? savedDraft.code
          : starter),
      initialText:
        latestSameChallengeAttempt?.submission.textResponse ??
        savedDraft?.text ??
        '',
      initialNumeric:
        latestSameChallengeAttempt?.submission.numericResponse ??
        savedDraft?.numeric ??
        '',
      initialOptions:
        latestSameChallengeAttempt?.submission.selectedOptionIds ??
        savedDraft?.options ??
        [],
      attemptNumber: Math.max(1, matchingAttempts.length || session.attempts.length),
      latestOutcome: latestSameChallengeAttempt?.evaluation.outcome ?? null,
      primaryActionLabel: 'Edit & Retry',
    };
  }

  const restoredCode =
    savedDraft?.code && savedDraft.code.trim().length > 0
      ? savedDraft.code
      : isRetryAttempt && latestSameChallengeAttempt?.submission.codeResponse
        ? latestSameChallengeAttempt.submission.codeResponse
        : starter;

  const restoredText =
    savedDraft?.text && savedDraft.text.trim().length > 0
      ? savedDraft.text
      : isRetryAttempt && latestSameChallengeAttempt?.submission.textResponse
        ? latestSameChallengeAttempt.submission.textResponse
        : '';

  const restoredNumeric =
    savedDraft?.numeric && savedDraft.numeric.trim().length > 0
      ? savedDraft.numeric
      : isRetryAttempt && latestSameChallengeAttempt?.submission.numericResponse
        ? latestSameChallengeAttempt.submission.numericResponse
        : '';

  const restoredOptions =
    savedDraft?.options && savedDraft.options.length > 0
      ? savedDraft.options
      : isRetryAttempt &&
          latestSameChallengeAttempt?.submission.selectedOptionIds
        ? latestSameChallengeAttempt.submission.selectedOptionIds
        : [];

  return {
    isLockedSubmitted: false,
    isReadOnly,
    initialCode: restoredCode,
    initialText: restoredText,
    initialNumeric: restoredNumeric,
    initialOptions: restoredOptions,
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

export function shouldTriggerPassCelebration(params: {
  previousAttemptIds: ReadonlySet<string>;
  latestAttempt: PracticeAttemptRecord | null | undefined;
  didJustSubmit: boolean;
}): boolean {
  if (!params.didJustSubmit || !params.latestAttempt) return false;
  if (params.latestAttempt.evaluation.outcome !== 'correct') return false;
  return !params.previousAttemptIds.has(params.latestAttempt.id);
}

export { extractStarterCodeAndCleanPrompt, splitStructuredCriteria };
