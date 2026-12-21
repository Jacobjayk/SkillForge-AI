import type { PracticeSessionPublic } from '../../shared/types';
import { pickPreferredPracticeSession } from './adaptivePracticeUi';

export function makePracticeCacheKey(
  pathId: string,
  moduleId: string,
  lessonId: string,
  generatedByModel?: string
): string {
  return `${pathId}:${moduleId}:${lessonId}:${generatedByModel ?? ''}`;
}

export function shouldReplaceCachedPracticeSession(
  current: PracticeSessionPublic | null | undefined,
  incoming: PracticeSessionPublic
): boolean {
  if (!current) return true;
  if (current.id === incoming.id && incoming.version < current.version) {
    return false;
  }
  return true;
}

export interface ChallengeLoadState {
  session: PracticeSessionPublic | null;
  initialLoading: boolean;
}

export interface LoadLessonChallengeParams {
  key: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  hasExercises: boolean;
  fetchSessions: (params: {
    learningPathId: string;
    moduleId: string;
    lessonId: string;
  }) => Promise<{ sessions: PracticeSessionPublic[] }>;
  startSession: (params: {
    learningPathId: string;
    moduleId: string;
    lessonId: string;
    competencyId?: string;
  }) => Promise<{ session: PracticeSessionPublic }>;
  onState: (next: ChallengeLoadState) => void;
}

export interface ClassroomChallengeLoader {
  readonly cache: Map<string, PracticeSessionPublic>;
  readonly inFlight: Map<string, Promise<PracticeSessionPublic | null>>;
  getCached: (key: string) => PracticeSessionPublic | null;
  setActiveKey: (key: string | null) => void;
  loadLesson: (params: LoadLessonChallengeParams) => Promise<PracticeSessionPublic | null>;
  recordMutation: (params: {
    key: string;
    session: PracticeSessionPublic;
    onState: (session: PracticeSessionPublic) => void;
  }) => void;
}

/**
 * Coordinates per-lesson PracticeSessionPublic caching, silent background
 * revalidation, duplicate in-flight request deduplication, monotonic version
 * guards, and stale-response / stale-mutation protection during rapid lesson
 * switching.
 */
export function createClassroomChallengeLoader(): ClassroomChallengeLoader {
  const cache = new Map<string, PracticeSessionPublic>();
  const inFlight = new Map<string, Promise<PracticeSessionPublic | null>>();
  let activeKey: string | null = null;
  let activeSeq = 0;

  const getCached = (key: string): PracticeSessionPublic | null =>
    cache.get(key) ?? null;

  const setActiveKey = (key: string | null): void => {
    activeKey = key;
    activeSeq += 1;
  };

  const applyToCache = (
    key: string,
    incoming: PracticeSessionPublic
  ): PracticeSessionPublic => {
    const existing = cache.get(key);
    if (shouldReplaceCachedPracticeSession(existing, incoming)) {
      cache.set(key, incoming);
      return incoming;
    }
    return existing!;
  };

  const loadLesson = async (
    params: LoadLessonChallengeParams
  ): Promise<PracticeSessionPublic | null> => {
    activeKey = params.key;
    const seq = ++activeSeq;
    const cached = cache.get(params.key) ?? null;

    // Emit cached content immediately with zero spinner flash.
    params.onState({
      session: cached,
      initialLoading: !cached,
    });

    let promise = inFlight.get(params.key);
    if (!promise) {
      promise = (async () => {
        const { sessions } = await params.fetchSessions({
          learningPathId: params.learningPathId,
          moduleId: params.moduleId,
          lessonId: params.lessonId,
        });
        const preferred = pickPreferredPracticeSession(
          sessions,
          params.competencyId
        );
        if (
          preferred &&
          !(preferred.status === 'abandoned' && preferred.attempts.length === 0)
        ) {
          return applyToCache(params.key, preferred);
        }
        if (params.hasExercises) {
          const started = await params.startSession({
            learningPathId: params.learningPathId,
            moduleId: params.moduleId,
            lessonId: params.lessonId,
            competencyId: params.competencyId,
          });
          return applyToCache(params.key, started.session);
        }
        cache.delete(params.key);
        return null;
      })().finally(() => {
        inFlight.delete(params.key);
      });
      inFlight.set(params.key, promise);
    }

    try {
      const resolved = await promise;
      if (seq === activeSeq && params.key === activeKey) {
        const effective = resolved ? cache.get(params.key) ?? resolved : null;
        params.onState({
          session: effective,
          initialLoading: false,
        });
      }
      return resolved;
    } catch {
      const fallbackCached = cache.get(params.key) ?? null;
      if (seq === activeSeq && params.key === activeKey) {
        params.onState({
          session: fallbackCached,
          initialLoading: false,
        });
      }
      return fallbackCached;
    }
  };

  const recordMutation = (params: {
    key: string;
    session: PracticeSessionPublic;
    onState: (session: PracticeSessionPublic) => void;
  }): void => {
    const stored = applyToCache(params.key, params.session);
    if (params.key === activeKey) {
      activeSeq += 1;
      params.onState(stored);
    }
  };

  return {
    cache,
    inFlight,
    getCached,
    setActiveKey,
    loadLesson,
    recordMutation,
  };
}
