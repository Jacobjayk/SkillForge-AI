import test from 'node:test';
import assert from 'node:assert/strict';
import type { Lesson, PathEnrichmentStatusResponse } from '../../../shared/types';
import {
  formatEnrichmentAttemptDetail,
  formatEnrichmentFailureBanner,
  resolveChallengePanelState,
  shouldAutoPrioritizeLesson,
  shouldPollEnrichmentStatus,
} from '../classroomEnrichment';

function makeOutlineLesson(id: string, enriched = false): Lesson {
  return {
    id,
    moduleId: 'mod-1',
    title: `Lesson ${id}`,
    orderIndex: 0,
    estimatedMinutes: 10,
    format: 'coding_and_debugging',
    objectives: [],
    prerequisites: [],
    motivation: '',
    problemSolved: '',
    relationToPrevious: '',
    conceptualExplanation: '',
    internalMechanics: '',
    whenToUse: '',
    commonMistakes: [],
    practicalApplications: [],
    tradeoffsAndAlternatives: [],
    diagram: { title: 'Flow', nodes: [], edges: [] },
    codeExamples: [],
    practicalDemonstration: '',
    exercises: [],
    summary: '',
    acceptanceCriteria: [],
    resources: [],
    ...(enriched ? { generatedByModel: 'mock-model' } : { generatedByModel: 'outline_pending_expansion' }),
  };
}

test('shouldAutoPrioritizeLesson prevents endless auto-retry loops on failed lessons and across renders', () => {
  const les = makeOutlineLesson('les-fail');
  const attempted = new Set<string>();
  const localFailed = new Set<string>();

  // Before status loads, wait cleanly (do not fire speculative request)
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: false,
      statusItem: undefined,
      alreadyAttemptedIds: attempted,
      localFailedLessonIds: localFailed,
    }),
    false
  );

  // First open when not_queued -> allowed once
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: true,
      statusItem: { lessonId: 'les-fail', moduleId: 'mod-1', state: 'not_queued' },
      alreadyAttemptedIds: attempted,
      localFailedLessonIds: localFailed,
    }),
    true
  );

  // Mark attempted before fetch: subsequent renders MUST NOT auto-retry
  attempted.add('les-fail');
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: true,
      statusItem: { lessonId: 'les-fail', moduleId: 'mod-1', state: 'not_queued' },
      alreadyAttemptedIds: attempted,
      localFailedLessonIds: localFailed,
    }),
    false
  );

  // After workspace refresh, server reports failed state -> NEVER auto-retry even with fresh Set
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: true,
      statusItem: {
        lessonId: 'les-fail',
        moduleId: 'mod-1',
        state: 'failed',
        errorCategory: 'invalid_structured_output',
        errorMessage: 'Malformed JSON',
      },
      alreadyAttemptedIds: new Set<string>(),
      localFailedLessonIds: new Set<string>(),
    }),
    false
  );

  // Low-priority queued lesson triggers prioritize ONCE when explicitly opened
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: true,
      statusItem: { lessonId: 'les-fail', moduleId: 'mod-1', state: 'queued', priority: 98 },
      alreadyAttemptedIds: new Set<string>(),
    }),
    true
  );
  // Already high-priority queued or processing -> do not re-trigger prioritize
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: true,
      statusItem: { lessonId: 'les-fail', moduleId: 'mod-1', state: 'queued', priority: 1000 },
      alreadyAttemptedIds: new Set<string>(),
    }),
    false
  );
  assert.equal(
    shouldAutoPrioritizeLesson({
      lesson: les,
      statusLoadedForPath: true,
      statusItem: { lessonId: 'les-fail', moduleId: 'mod-1', state: 'processing' },
      alreadyAttemptedIds: new Set<string>(),
    }),
    false
  );
});

test('shouldPollEnrichmentStatus polls only while processing or queued work remains', () => {
  const mkStatus = (processing: number, queued: number): PathEnrichmentStatusResponse => ({
    learningPathId: 'path-1',
    lookaheadCount: 3,
    activeJobId: processing > 0 ? 'job-1' : null,
    counts: { ready: 2, processing, queued, failed: 1, notQueued: 2 },
    lessons: {},
  });

  assert.equal(shouldPollEnrichmentStatus(null), false);
  assert.equal(shouldPollEnrichmentStatus(mkStatus(0, 0)), false);
  assert.equal(shouldPollEnrichmentStatus(mkStatus(1, 0)), true);
  assert.equal(shouldPollEnrichmentStatus(mkStatus(0, 2)), true);
});

test('formatEnrichmentFailureBanner distinguishes rate limits, invalid output, provider errors, and server errors', () => {
  assert.equal(
    formatEnrichmentFailureBanner({ errorCategory: 'rate_limit', errorMessage: 'HTTP 429' }).badge,
    'Rate Limited'
  );
  assert.equal(
    formatEnrichmentFailureBanner({
      errorCategory: 'invalid_structured_output',
      errorMessage: 'Schema invalid',
    }).badge,
    'Invalid Output'
  );
  assert.equal(
    formatEnrichmentFailureBanner({ errorCategory: 'provider_error', errorMessage: 'Bad key' })
      .badge,
    'Provider Error'
  );
  assert.equal(
    formatEnrichmentFailureBanner({ errorCategory: 'server_error', errorMessage: 'Crash' }).badge,
    'Server Error'
  );
});

test('formatEnrichmentAttemptDetail displays retry attempt counts and truncated prior error only while active', () => {
  assert.equal(formatEnrichmentAttemptDetail(undefined), null);
  assert.equal(
    formatEnrichmentAttemptDetail({
      lessonId: 'l1',
      moduleId: 'm1',
      state: 'processing',
      attemptCount: 1,
      maxAttempts: 3,
      errorMessage: null,
    }),
    null
  );
  assert.equal(
    formatEnrichmentAttemptDetail({
      lessonId: 'l1',
      moduleId: 'm1',
      state: 'failed',
      attemptCount: 3,
      maxAttempts: 3,
      errorMessage: 'Timeout',
    }),
    null
  );
  assert.equal(
    formatEnrichmentAttemptDetail({
      lessonId: 'l1',
      moduleId: 'm1',
      state: 'ready',
      attemptCount: 2,
      maxAttempts: 3,
      errorMessage: 'Previous timeout',
    }),
    null
  );
  const longError = 'x'.repeat(200);
  const detail = formatEnrichmentAttemptDetail({
    lessonId: 'l1',
    moduleId: 'm1',
    state: 'queued',
    attemptCount: 2,
    maxAttempts: 3,
    errorMessage: longError,
  });
  assert.ok(detail);
  assert.ok(detail.startsWith('Attempt 2/3 · Previous attempt: '));
  assert.ok(detail.endsWith('…'));
  assert.ok(detail.length < 180);
  assert.equal(
    formatEnrichmentAttemptDetail({
      lessonId: 'l1',
      moduleId: 'm1',
      state: 'processing',
      attemptCount: 2,
      maxAttempts: 3,
      errorMessage: null,
    }),
    'Attempt 2/3'
  );
});

test('resolveChallengePanelState returns exact non-spinning state for ready, preparing, queued, and failed lessons', () => {
  assert.equal(
    resolveChallengePanelState({ isPendingOutline: false, prepState: 'failed' }),
    'ready'
  );
  assert.equal(
    resolveChallengePanelState({ isPendingOutline: true, prepState: 'processing' }),
    'preparing'
  );
  assert.equal(
    resolveChallengePanelState({ isPendingOutline: true, prepState: 'queued' }),
    'queued'
  );
  assert.equal(
    resolveChallengePanelState({ isPendingOutline: true, prepState: 'failed' }),
    'failed'
  );
  assert.equal(
    resolveChallengePanelState({ isPendingOutline: true, prepState: 'not_queued', hasLocalFailure: true }),
    'failed'
  );
});
