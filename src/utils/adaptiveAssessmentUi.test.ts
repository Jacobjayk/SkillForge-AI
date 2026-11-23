import test from 'node:test';
import assert from 'node:assert/strict';
import type { AdaptiveAssessmentSessionPublic } from '../../shared/types';
import {
  ADAPTIVE_ASSESSMENT_TYPE_META,
  buildInitialDraftsFromSession,
  computeElapsedSeconds,
  computeRemainingSeconds,
  countAnsweredItemsInDrafts,
  formatAssessmentStatus,
  formatDurationClock,
  formatExerciseFormatLabel,
  formatVerificationMethodLabel,
  getRemediationActionLabel,
  isDraftSubmissionNonEmpty,
} from './adaptiveAssessmentUi';

test('adaptiveAssessmentUi formats assessment types, statuses, verification labels, and durations cleanly', () => {
  assert.equal(ADAPTIVE_ASSESSMENT_TYPE_META.final_mastery.shortLabel, 'Final Mastery');
  assert.equal(ADAPTIVE_ASSESSMENT_TYPE_META.transfer.shortLabel, 'Transfer');
  assert.equal(formatAssessmentStatus('awaiting_review'), 'Awaiting Review');
  assert.equal(formatAssessmentStatus('in_progress'), 'In Progress');
  assert.equal(
    formatVerificationMethodLabel('ai_advisory_unexecuted'),
    'AI Static Review (Not Executed)'
  );
  assert.equal(
    formatVerificationMethodLabel('sandbox_execution'),
    'Sandbox Executed'
  );
  assert.equal(formatExerciseFormatLabel('architecture_decision'), 'Architecture Decision');
  assert.equal(formatDurationClock(0), '00:00');
  assert.equal(formatDurationClock(125), '02:05');
  assert.equal(formatDurationClock(3661), '1:01:01');
  assert.equal(getRemediationActionLabel('socratic_tutoring'), 'Start Socratic Tutoring');
  assert.equal(getRemediationActionLabel('retention_practice'), 'Open Retention Review');
});

test('adaptiveAssessmentUi computes remaining and elapsed timers safely', () => {
  const nowMs = Date.parse('2026-04-02T12:10:00.000Z');
  assert.equal(
    computeRemainingSeconds('2026-04-02T12:15:30.000Z', nowMs),
    330
  );
  assert.equal(
    computeRemainingSeconds('2026-04-02T12:00:00.000Z', nowMs),
    0
  );
  assert.equal(computeRemainingSeconds(undefined, nowMs), null);
  assert.equal(computeRemainingSeconds('invalid-date', nowMs), null);
  assert.equal(
    computeElapsedSeconds('2026-04-02T12:08:15.000Z', nowMs),
    105
  );
  assert.equal(computeElapsedSeconds(undefined, nowMs), 0);
});

test('adaptiveAssessmentUi validates draft submissions, hydrates starterCode, and counts answered items accurately', () => {
  assert.equal(
    isDraftSubmissionNonEmpty({ format: 'multiple_choice' }, { selectedOptionIds: ['B'] }),
    true
  );
  assert.equal(
    isDraftSubmissionNonEmpty({ format: 'multiple_choice' }, { selectedOptionIds: [] }),
    false
  );
  assert.equal(
    isDraftSubmissionNonEmpty({ format: 'numerical' }, { numericResponse: '42.5' }),
    true
  );
  assert.equal(
    isDraftSubmissionNonEmpty({ format: 'code_writing' }, { codeResponse: '   ' }),
    false
  );
  assert.equal(
    isDraftSubmissionNonEmpty({ format: 'short_written' }, { textResponse: 'Scope factory' }),
    true
  );

  const mockSession = {
    items: [
      { id: 'i1', format: 'multiple_choice' },
      { id: 'i2', format: 'code_writing', starterCode: 'function solve() {}' },
      { id: 'i3', format: 'short_written' },
    ],
    responses: {
      i1: {
        itemId: 'i1',
        submission: { selectedOptionIds: ['A'] },
        hintsUsedCount: 0,
        savedAt: '2026-04-02T12:00:00.000Z',
      },
    },
  } as unknown as AdaptiveAssessmentSessionPublic;

  const initialDrafts = buildInitialDraftsFromSession(mockSession);
  assert.deepEqual(initialDrafts.i1.selectedOptionIds, ['A']);
  assert.equal(initialDrafts.i2.codeResponse, 'function solve() {}');
  assert.deepEqual(initialDrafts.i3, {});

  // i1 has saved answer, i2 only has unmodified starterCode (not yet answered), i3 is empty
  assert.equal(countAnsweredItemsInDrafts(mockSession, initialDrafts), 1);

  // Once learner edits i2 starterCode, answered count becomes 2
  const editedDrafts = {
    ...initialDrafts,
    i2: { codeResponse: 'function solve() { return 42; }' },
  };
  assert.equal(countAnsweredItemsInDrafts(mockSession, editedDrafts), 2);
});
