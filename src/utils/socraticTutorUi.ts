import type {
  HintLevel,
  TutoringSession,
  TutoringStage,
  TutoringTurnEntry,
} from '../../shared/types';

export function formatTutoringStageLabel(stage: TutoringStage): string {
  switch (stage) {
    case 'initializing':
      return 'Preparing';
    case 'questioning':
      return 'Socratic Questioning';
    case 'evaluating_response':
      return 'Evaluating Reasoning';
    case 'hinting':
      return 'Progressive Hinting';
    case 'guided_practice':
      return 'Guided Practice';
    case 'worked_solution':
      return 'Worked Explanation';
    case 'independent_verification':
      return 'Independent Verification';
    case 'completed':
      return 'Completed';
    case 'abandoned':
      return 'Paused';
    default:
      return stage;
  }
}

export function formatHintLevelLabel(level: HintLevel): string {
  switch (level) {
    case 0:
      return 'Hint Level 0 · Socratic Question';
    case 1:
      return 'Hint Level 1 · Directional Hint';
    case 2:
      return 'Hint Level 2 · Conceptual Hint';
    case 3:
      return 'Hint Level 3 · Specific Hint';
    case 4:
      return 'Hint Level 4 · Partial Walkthrough';
    case 5:
      return 'Hint Level 5 · Worked Solution';
    default:
      return `Hint Level ${level}`;
  }
}

export function formatTutoringTurnKindLabel(
  kind: TutoringTurnEntry['kind'],
  hintLevel: HintLevel
): string {
  switch (kind) {
    case 'socratic_question':
      return 'Socratic Question';
    case 'clarifying_question':
      return 'Clarifying Check';
    case 'learner_response':
      return 'Your Response';
    case 'evaluation_feedback':
      return 'Tutor Evaluation';
    case 'hint':
      return formatHintLevelLabel(hintLevel);
    case 'guided_step':
      return `Guided Practice · Level ${hintLevel}`;
    case 'worked_solution':
      return 'Worked Explanation · Level 5';
    case 'verification_prompt':
      return 'Independent Verification Scenario';
    case 'verification_submission':
      return 'Verification Answer';
    case 'system_note':
      return 'Session Update';
    default:
      return kind;
  }
}

export function formatTutoringSessionMetadata(
  session: TutoringSession
): string[] {
  return [
    `${session.competencyCode} ${session.competencyTitle}`,
    formatTutoringStageLabel(session.stage),
    `Assistance Level ${session.currentHintLevel}/5`,
    session.substantialAssistanceUsed
      ? 'Substantial assistance active'
      : 'Unaided mastery track',
  ];
}

export interface TutoringActionAvailability {
  canSubmitResponse: boolean;
  canRequestHint: boolean;
  canRequestExplanation: boolean;
  canStartVerification: boolean;
  canPause: boolean;
  canResume: boolean;
}

export function getTutoringActionAvailability(
  session: TutoringSession | null
): TutoringActionAvailability {
  if (!session) {
    return {
      canSubmitResponse: false,
      canRequestHint: false,
      canRequestExplanation: false,
      canStartVerification: false,
      canPause: false,
      canResume: false,
    };
  }

  const isActive = session.status === 'active';
  const isInteractiveStage =
    isActive &&
    session.stage !== 'worked_solution' &&
    session.stage !== 'completed' &&
    session.stage !== 'abandoned' &&
    session.stage !== 'initializing';

  return {
    canSubmitResponse: isInteractiveStage,
    canRequestHint: isInteractiveStage,
    canRequestExplanation: isInteractiveStage,
    canStartVerification: isActive && session.stage === 'worked_solution',
    canPause: isActive && session.stage !== 'completed',
    canResume: session.status === 'abandoned',
  };
}

export function pickRelevantTutoringSession(
  sessions: TutoringSession[],
  competencyId?: string
): TutoringSession | null {
  const pool = competencyId
    ? sessions.filter((s) => s.competencyId === competencyId)
    : sessions;
  if (pool.length === 0) return null;

  const sorted = [...pool].sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
  return (
    sorted.find((s) => s.status === 'active') ??
    sorted.find((s) => s.status === 'abandoned') ??
    sorted[0] ??
    null
  );
}

export function makeTutoringClientRequestId(prefix = 'tut'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}
