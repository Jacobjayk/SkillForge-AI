import test from 'node:test';
import assert from 'node:assert/strict';
import type { TutoringSession } from '../../shared/types';
import {
  formatHintLevelLabel,
  formatTutoringSessionMetadata,
  formatTutoringStageLabel,
  formatTutoringTurnKindLabel,
  getTutoringActionAvailability,
  pickRelevantTutoringSession,
} from './socraticTutorUi';

function makeSession(overrides: Partial<TutoringSession> = {}): TutoringSession {
  return {
    id: 'tut-ui-1',
    userId: 'u-1',
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    lessonId: 'les-1',
    competencyId: 'comp-1',
    competencyCode: 'C1',
    competencyTitle: 'Lifetimes',
    learningObjective: 'Distinguish lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    selectedStrategyId: 'conceptual_explanation',
    stage: 'questioning',
    status: 'active',
    currentHintLevel: 0,
    maxHintLevelReached: 0,
    substantialAssistanceUsed: false,
    currentQuestion: 'Why does captive dependency fail?',
    learnerResponses: [],
    hintsProvided: [],
    misconceptionsIdentified: [],
    turns: [],
    attemptCount: 0,
    maxAttemptsBeforeWorkedSolution: 3,
    verificationAttemptsCount: 0,
    version: 1,
    processedRequestIds: [],
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    ...overrides,
  };
}

test('Socratic Tutor UI formatters produce clear labels and zero-pill metadata segments', () => {
  assert.equal(formatTutoringStageLabel('independent_verification'), 'Independent Verification');
  assert.equal(formatHintLevelLabel(2), 'Hint Level 2 · Conceptual Hint');
  assert.equal(formatTutoringTurnKindLabel('verification_prompt', 0), 'Independent Verification Scenario');

  const meta = formatTutoringSessionMetadata(
    makeSession({ currentHintLevel: 2, substantialAssistanceUsed: true })
  );
  assert.deepEqual(meta, [
    'C1 Lifetimes',
    'Socratic Questioning',
    'Assistance Level 2/5',
    'Substantial assistance active',
  ]);
});

test('getTutoringActionAvailability and pickRelevantTutoringSession enforce clean stage gates', () => {
  assert.deepEqual(getTutoringActionAvailability(null), {
    canSubmitResponse: false,
    canRequestHint: false,
    canRequestExplanation: false,
    canStartVerification: false,
    canPause: false,
    canResume: false,
  });

  const worked = getTutoringActionAvailability(
    makeSession({ stage: 'worked_solution', status: 'active' })
  );
  assert.equal(worked.canSubmitResponse, false);
  assert.equal(worked.canRequestHint, false);
  assert.equal(worked.canStartVerification, true);
  assert.equal(worked.canPause, true);

  const abandoned = getTutoringActionAvailability(
    makeSession({ stage: 'abandoned', status: 'abandoned' })
  );
  assert.equal(abandoned.canResume, true);
  assert.equal(abandoned.canSubmitResponse, false);

  const picked = pickRelevantTutoringSession(
    [
      makeSession({ id: 'done', status: 'completed', stage: 'completed', updatedAt: '2026-03-02T12:00:00.000Z' }),
      makeSession({ id: 'active', status: 'active', stage: 'hinting', updatedAt: '2026-03-01T12:00:00.000Z' }),
    ],
    'comp-1'
  );
  assert.equal(picked?.id, 'active');
});
