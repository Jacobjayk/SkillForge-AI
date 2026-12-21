import test from 'node:test';
import assert from 'node:assert/strict';
import type { PracticeSessionPublic } from '../../../shared/types';
import {
  createClassroomChallengeLoader,
  makePracticeCacheKey,
  shouldReplaceCachedPracticeSession,
  type ChallengeLoadState,
} from '../classroomChallengeLoader';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSession(
  id: string,
  lessonId: string,
  version: number,
  submitted = false
): PracticeSessionPublic {
  return {
    id,
    userId: 'user-test',
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId,
    competencyId: 'comp-1',
    source: 'lesson_challenge',
    status: 'active',
    version,
    currentExerciseSubmitted: submitted,
    attempts: [],
    currentExercise: {
      id: `ex-${id}`,
      title: `Challenge ${lessonId}`,
      prompt: `Solve ${lessonId}`,
      interactionType: 'multiple_choice',
      format: 'conceptual_recall',
      difficulty: 'foundational',
      instructions: ['Pick the right answer'],
      options: [
        { id: 'a', label: 'Option A' },
        { id: 'b', label: 'Option B' },
      ],
      revealedHints: [],
      totalHintsAvailable: 0,
      workedSolutionRevealed: false,
      mode: 'guided',
    },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as PracticeSessionPublic;
}

test('Challenge loader: initial load, instant cache hit on revisit (no spinner flash), and silent revalidation', async () => {
  const loader = createClassroomChallengeLoader();
  const keyA = makePracticeCacheKey('path-1', 'mod-1', 'les-a', 'gpt-4o-mini');
  const keyB = makePracticeCacheKey('path-1', 'mod-1', 'les-b', 'gpt-4o-mini');
  const sessionA = makeSession('sess-a', 'les-a', 1);
  const sessionB = makeSession('sess-b', 'les-b', 1);

  let fetchCallsA = 0;
  let startCalls = 0;
  const statesA: ChallengeLoadState[] = [];
  await loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: async () => {
      fetchCallsA += 1;
      return { sessions: [sessionA] };
    },
    startSession: async () => {
      startCalls += 1;
      return { session: sessionA };
    },
    onState: (s) => statesA.push(s),
  });
  assert.equal(statesA[0].initialLoading, true);
  assert.equal(statesA[0].session, null);
  assert.equal(statesA[1].initialLoading, false);
  assert.equal(statesA[1].session?.id, 'sess-a');
  assert.equal(startCalls, 0, 'Existing preferred session must never trigger startSession regeneration');

  // Switch to Lesson B
  await loader.loadLesson({
    key: keyB,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-b',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionB] }),
    startSession: async () => {
      startCalls += 1;
      return { session: sessionB };
    },
    onState: () => {},
  });

  // Return to Lesson A: MUST emit cached session immediately with initialLoading: false
  const revisitDeferred = createDeferred<{ sessions: PracticeSessionPublic[] }>();
  const revisitStates: ChallengeLoadState[] = [];
  const revisitPromise = loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: () => {
      fetchCallsA += 1;
      return revisitDeferred.promise;
    },
    startSession: async () => {
      startCalls += 1;
      return { session: sessionA };
    },
    onState: (s) => revisitStates.push(s),
  });

  assert.equal(revisitStates.length, 1);
  assert.equal(revisitStates[0].initialLoading, false, 'Cache hit MUST NOT flash spinner');
  assert.equal(revisitStates[0].session?.id, 'sess-a');

  revisitDeferred.resolve({ sessions: [makeSession('sess-a', 'les-a', 2)] });
  await revisitPromise;

  assert.equal(fetchCallsA, 2);
  assert.equal(startCalls, 0);
  assert.equal(revisitStates[revisitStates.length - 1].session?.version, 2);
});

test('Challenge loader: background revalidation failure keeps cached challenge visible', async () => {
  const loader = createClassroomChallengeLoader();
  const keyA = makePracticeCacheKey('path-1', 'mod-1', 'les-a', 'gpt-4o-mini');
  const sessionA = makeSession('sess-a', 'les-a', 3, true);

  await loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionA] }),
    startSession: async () => ({ session: sessionA }),
    onState: () => {},
  });

  const states: ChallengeLoadState[] = [];
  await loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: async () => {
      throw new Error('Transient network failure');
    },
    startSession: async () => ({ session: sessionA }),
    onState: (s) => states.push(s),
  });

  assert.ok(states.every((s) => s.initialLoading === false));
  assert.ok(states.every((s) => s.session?.id === 'sess-a' && s.session?.version === 3));
});

test('Challenge loader: stale deferred response from Lesson A cannot overwrite Lesson B', async () => {
  const loader = createClassroomChallengeLoader();
  const keyA = makePracticeCacheKey('path-1', 'mod-1', 'les-a', 'gpt-4o-mini');
  const keyB = makePracticeCacheKey('path-1', 'mod-1', 'les-b', 'gpt-4o-mini');
  const deferredA = createDeferred<{ sessions: PracticeSessionPublic[] }>();
  const sessionA = makeSession('sess-a', 'les-a', 1);
  const sessionB = makeSession('sess-b', 'les-b', 1);

  const displayed: Array<string | null> = [];
  const pA = loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: () => deferredA.promise,
    startSession: async () => ({ session: sessionA }),
    onState: (s) => displayed.push(s.session?.id ?? null),
  });

  await loader.loadLesson({
    key: keyB,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-b',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionB] }),
    startSession: async () => ({ session: sessionB }),
    onState: (s) => displayed.push(s.session?.id ?? null),
  });

  assert.equal(displayed[displayed.length - 1], 'sess-b');

  // Now Lesson A resolves late: must NOT overwrite Lesson B's displayed state,
  // but MUST warm A's cache for when the learner returns.
  deferredA.resolve({ sessions: [sessionA] });
  await pA;

  assert.equal(displayed[displayed.length - 1], 'sess-b', 'Stale Lesson A must not overwrite Lesson B');
  assert.equal(loader.getCached(keyA)?.id, 'sess-a');
});

test('Challenge loader: deduplicates concurrent requests and rapid A -> B -> A switches', async () => {
  const loader = createClassroomChallengeLoader();
  const keyA = makePracticeCacheKey('path-1', 'mod-1', 'les-a', 'gpt-4o-mini');
  const keyB = makePracticeCacheKey('path-1', 'mod-1', 'les-b', 'gpt-4o-mini');
  const deferredA = createDeferred<{ sessions: PracticeSessionPublic[] }>();
  const sessionA = makeSession('sess-a', 'les-a', 1);
  const sessionB = makeSession('sess-b', 'les-b', 1);

  let fetchCallsA = 0;
  let startCallsA = 0;
  const fetchA = () => {
    fetchCallsA += 1;
    return deferredA.promise;
  };
  const startA = async () => {
    startCallsA += 1;
    return { session: sessionA };
  };

  const p1 = loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: fetchA,
    startSession: startA,
    onState: () => {},
  });

  // Switch to B then immediately back to A while A is still in-flight
  await loader.loadLesson({
    key: keyB,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-b',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionB] }),
    startSession: async () => ({ session: sessionB }),
    onState: () => {},
  });

  const p2States: ChallengeLoadState[] = [];
  const p2 = loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: fetchA,
    startSession: startA,
    onState: (s) => p2States.push(s),
  });

  deferredA.resolve({ sessions: [] });
  await Promise.all([p1, p2]);

  assert.equal(fetchCallsA, 1, 'In-flight fetchSessions for A must be deduplicated');
  assert.equal(startCallsA, 1, 'In-flight startSession for A must be deduplicated');
  assert.equal(p2States[p2States.length - 1].session?.id, 'sess-a');
  assert.equal(p2States[p2States.length - 1].initialLoading, false);
});

test('Challenge loader: late mutation on Lesson A updates A cache without overwriting B, and monotonic version guard blocks downgrades', async () => {
  const loader = createClassroomChallengeLoader();
  const keyA = makePracticeCacheKey('path-1', 'mod-1', 'les-a', 'gpt-4o-mini');
  const keyB = makePracticeCacheKey('path-1', 'mod-1', 'les-b', 'gpt-4o-mini');
  const sessionAv1 = makeSession('sess-a', 'les-a', 1, false);
  const sessionAv2 = makeSession('sess-a', 'les-a', 2, true);
  const sessionB = makeSession('sess-b', 'les-b', 1, false);

  await loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionAv1] }),
    startSession: async () => ({ session: sessionAv1 }),
    onState: () => {},
  });

  // Switch to Lesson B
  let currentDisplayed = '';
  await loader.loadLesson({
    key: keyB,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-b',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionB] }),
    startSession: async () => ({ session: sessionB }),
    onState: (s) => {
      currentDisplayed = s.session?.id ?? '';
    },
  });

  // Late submission mutation for Lesson A finishes while B is active
  let mutCalledOnState = false;
  loader.recordMutation({
    key: keyA,
    session: sessionAv2,
    onState: () => {
      mutCalledOnState = true;
    },
  });
  assert.equal(mutCalledOnState, false, 'Late mutation for A must NOT overwrite displayed B');
  assert.equal(currentDisplayed, 'sess-b');
  assert.equal(loader.getCached(keyA)?.version, 2);
  assert.equal(loader.getCached(keyA)?.currentExerciseSubmitted, true);

  // Monotonic version guard: older v1 server revalidation must NOT downgrade cached v2
  assert.equal(shouldReplaceCachedPracticeSession(sessionAv2, sessionAv1), false);
  const revisitStates: ChallengeLoadState[] = [];
  await loader.loadLesson({
    key: keyA,
    learningPathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-a',
    hasExercises: true,
    fetchSessions: async () => ({ sessions: [sessionAv1] }),
    startSession: async () => ({ session: sessionAv1 }),
    onState: (s) => revisitStates.push(s),
  });
  assert.equal(revisitStates[0].initialLoading, false);
  assert.equal(revisitStates[0].session?.version, 2);
  assert.equal(revisitStates[revisitStates.length - 1].session?.version, 2);
  assert.equal(revisitStates[revisitStates.length - 1].session?.currentExerciseSubmitted, true);
});
