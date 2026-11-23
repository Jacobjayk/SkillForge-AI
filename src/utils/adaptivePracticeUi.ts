import type {
  PracticeAssistanceLevel,
  PracticeExerciseFormat,
  PracticeMode,
  PracticeOutcome,
  PracticeSessionPublic,
  PracticeVerificationMethod,
} from '../../shared/types';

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
  if (sessions.length === 0) return null;

  const sorted = [...sessions].sort(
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
