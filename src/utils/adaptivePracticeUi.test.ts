import test from 'node:test';
import assert from 'node:assert/strict';
import type { PracticeSessionPublic } from '../../shared/types';
import {
  formatPracticeAssistanceLabel,
  formatPracticeFormatLabel,
  formatPracticeModeLabel,
  formatPracticeOutcomeLabel,
  formatPracticeSessionMetadata,
  formatVerificationMethodLabel,
  getPracticeActionState,
  isCodePracticeFormat,
  isObjectivePracticeFormat,
  makePracticeClientRequestId,
  pickPreferredPracticeSession,
} from './adaptivePracticeUi';

function makePublicSession(
  overrides: Partial<PracticeSessionPublic> = {}
): PracticeSessionPublic {
  return {
    id: 'psess-ui-1',
    userId: 'u1',
    learningPathId: 'lp1',
    moduleId: 'm1',
    lessonId: 'l1',
    competencyId: 'c1',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    status: 'active',
    currentMode: 'application',
    currentDifficulty: 'Intermediate',
    currentAssistanceLevel: 'independent',
    currentHintIndex: 0,
    workedSolutionRevealedForCurrent: false,
    currentExerciseSubmitted: false,
    currentExercise: {
      id: 'pex-1',
      mode: 'application',
      difficulty: 'Intermediate',
      format: 'short_written',
      title: 'Test Exercise',
      prompt: 'Explain lifetimes.',
      instructions: ['Be concise.'],
      estimatedMinutes: 5,
      targetCompetencyId: 'c1',
      targetCompetencyCode: 'ASP-DI-01',
      targetCompetencyTitle: 'DI Lifetimes',
      selectionRationale: 'Check understanding',
      totalHintsAvailable: 2,
      revealedHints: [],
      workedSolutionRevealed: false,
      generatedAt: '2026-04-01T10:00:00.000Z',
    },
    attempts: [],
    version: 1,
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

test('adaptivePracticeUi formatting helpers return clear, honest learner-facing labels', () => {
  assert.equal(formatPracticeModeLabel('misconception_targeted'), 'Misconception Check');
  assert.equal(formatPracticeModeLabel('transfer'), 'Novel Transfer');
  assert.equal(formatPracticeFormatLabel('configuration_analysis'), 'Configuration Analysis');
  assert.equal(formatPracticeAssistanceLabel('worked_solution'), 'Worked Solution Viewed (Formative Only)');
  assert.equal(
    formatVerificationMethodLabel('ai_advisory_unexecuted'),
    'AI Advisory Review (Code Not Executed)'
  );
  assert.equal(
    formatVerificationMethodLabel('sandbox_execution'),
    'Verified via Sandboxed Test Execution'
  );
  assert.equal(formatPracticeOutcomeLabel('partially_correct'), 'Partially Correct');
  assert.equal(isCodePracticeFormat('debugging'), true);
  assert.equal(isCodePracticeFormat('scenario'), false);
  assert.equal(isObjectivePracticeFormat('multiple_select'), true);
  assert.equal(isObjectivePracticeFormat('numerical'), false);
});

test('pickPreferredPracticeSession prioritizes active session for preferred competency, then most recently updated', () => {
  const sOldCompleted = makePublicSession({
    id: 's-old',
    competencyId: 'c1',
    status: 'completed',
    updatedAt: '2026-04-01T08:00:00.000Z',
  });
  const sActiveOther = makePublicSession({
    id: 's-other',
    competencyId: 'c2',
    status: 'active',
    updatedAt: '2026-04-01T12:00:00.000Z',
  });
  const sActiveC1 = makePublicSession({
    id: 's-c1',
    competencyId: 'c1',
    status: 'active',
    updatedAt: '2026-04-01T11:00:00.000Z',
  });

  assert.equal(
    pickPreferredPracticeSession([sOldCompleted, sActiveOther, sActiveC1], 'c1')?.id,
    's-c1'
  );
  assert.equal(
    pickPreferredPracticeSession([sOldCompleted, sActiveOther], 'c3')?.id,
    's-other'
  );
  assert.equal(pickPreferredPracticeSession([], 'c1'), null);
});

test('getPracticeActionState enforces valid submit, hint, worked solution, next, pause/resume transitions', () => {
  const activeUnsent = makePublicSession();
  const st1 = getPracticeActionState(activeUnsent);
  assert.equal(st1.canSubmit, true);
  assert.equal(st1.canRequestHint, true);
  assert.equal(st1.canRevealWorkedSolution, true);
  assert.equal(st1.canRequestNext, false);
  assert.equal(st1.canComplete, false);
  assert.equal(st1.remainingHints, 2);

  const submittedWithAttempt = makePublicSession({
    currentExerciseSubmitted: true,
    attempts: [
      {
        id: 'att-1',
        exerciseId: 'pex-1',
        exerciseTitle: 'Test',
        mode: 'application',
        difficulty: 'Intermediate',
        format: 'short_written',
        targetCompetencyId: 'c1',
        promptSummary: 'Prompt',
        patternFingerprint: 'fp',
        submission: { textResponse: 'Answer' },
        assistanceLevel: 'independent',
        hintsUsedCount: 0,
        workedSolutionViewedBeforeSubmit: false,
        evaluation: {
          outcome: 'correct',
          scorePercent: 90,
          passed: true,
          verificationMethod: 'ai_rubric',
          feedbackSummary: 'Great',
          criterionResults: [],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: [],
          explanation: 'Exp',
          referenceSolution: 'Ref',
          evaluatedAt: '2026-04-01T10:05:00.000Z',
        },
        evidenceRecorded: true,
        evidenceReason: 'Recorded',
        misconceptionIdsRecorded: [],
        submittedAt: '2026-04-01T10:05:00.000Z',
      },
    ],
  });
  const st2 = getPracticeActionState(submittedWithAttempt);
  assert.equal(st2.canSubmit, false);
  assert.equal(st2.canRequestHint, false);
  assert.equal(st2.canRequestNext, true);
  assert.equal(st2.canComplete, true);

  const paused = makePublicSession({ status: 'abandoned' });
  const st3 = getPracticeActionState(paused);
  assert.equal(st3.canSubmit, false);
  assert.equal(st3.canResume, true);
  assert.equal(st3.canPause, false);

  const meta = formatPracticeSessionMetadata(activeUnsent);
  assert.ok(meta.includes('Applied Practice'));
  assert.ok(meta.includes('Intermediate'));
  assert.ok(makePracticeClientRequestId('p').startsWith('p-'));
});
