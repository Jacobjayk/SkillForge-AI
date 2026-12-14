import type { NavSection, WorkspaceSnapshot } from '../../shared/types';

export const NAV_STORAGE_KEY = 'skillforge:nav-state';

export interface AppNavigationState {
  section: NavSection;
  pathId: string | null;
  moduleId: string | null;
  lessonId: string | null;
}

const VALID_NAV_SECTIONS: ReadonlySet<NavSection> = new Set<NavSection>([
  'dashboard',
  'paths',
  'explore',
  'classroom',
  'labs',
  'assessments',
  'retention',
  'reviews',
  'progress',
  'achievements',
  'mentor',
  'settings',
]);

const DEFAULT_NAV_STATE: AppNavigationState = {
  section: 'dashboard',
  pathId: null,
  moduleId: null,
  lessonId: null,
};

function normalizeId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getDefaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function isValidNavSection(value: unknown): value is NavSection {
  return (
    typeof value === 'string' && VALID_NAV_SECTIONS.has(value as NavSection)
  );
}

/**
 * Parses section and active study target from URL query parameters.
 */
export function parseNavigationStateFromSearch(
  search: string
): AppNavigationState | null {
  const params = new URLSearchParams(search);
  const rawSection = params.get('section')?.trim() ?? '';
  const pathId = normalizeId(params.get('path'));
  const moduleId = normalizeId(params.get('module'));
  const lessonId = normalizeId(params.get('lesson'));

  if (isValidNavSection(rawSection)) {
    return {
      section: rawSection,
      pathId,
      moduleId,
      lessonId,
    };
  }

  if (pathId || lessonId) {
    return {
      section: 'classroom',
      pathId,
      moduleId,
      lessonId,
    };
  }

  return null;
}

/**
 * Serializes navigation state into a clean URL path + query string.
 */
export function buildNavigationUrl(
  state: AppNavigationState,
  pathname = '/'
): string {
  const params = new URLSearchParams();
  const isClassroom = state.section === 'classroom';
  const isAssessments = state.section === 'assessments';
  const hasScopedParams =
    (isClassroom && Boolean(state.pathId || state.moduleId || state.lessonId)) ||
    (isAssessments && Boolean(state.pathId || state.moduleId));

  if (state.section !== 'dashboard' || hasScopedParams) {
    params.set('section', state.section);
  }

  if (isClassroom) {
    if (state.pathId) params.set('path', state.pathId);
    if (state.moduleId) params.set('module', state.moduleId);
    if (state.lessonId) params.set('lesson', state.lessonId);
  } else if (isAssessments) {
    if (state.pathId) params.set('path', state.pathId);
    if (state.moduleId) params.set('module', state.moduleId);
  }

  const qs = params.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/**
 * Resolves initial navigation state, preferring URL search parameters over localStorage.
 */
export function loadInitialNavigationState(
  search?: string,
  storage: Pick<Storage, 'getItem'> | null = getDefaultStorage()
): AppNavigationState {
  const rawSearch =
    search !== undefined
      ? search
      : typeof window !== 'undefined'
        ? window.location.search
        : '';

  const fromUrl = parseNavigationStateFromSearch(rawSearch);
  if (fromUrl) {
    return fromUrl;
  }

  if (storage) {
    try {
      const raw = storage.getItem(NAV_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppNavigationState> | null;
        if (parsed && isValidNavSection(parsed.section)) {
          return {
            section: parsed.section,
            pathId: normalizeId(parsed.pathId),
            moduleId: normalizeId(parsed.moduleId),
            lessonId: normalizeId(parsed.lessonId),
          };
        }
      }
    } catch {
      // Ignore corrupted or blocked storage
    }
  }

  return { ...DEFAULT_NAV_STATE };
}

export function saveNavigationStateToStorage(
  state: AppNavigationState,
  storage: Pick<Storage, 'setItem'> | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(NAV_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota / privacy mode failures
  }
}

export function clearNavigationStateStorage(
  storage: Pick<Storage, 'removeItem'> | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(NAV_STORAGE_KEY);
  } catch {
    // Ignore storage failures
  }
}

/**
 * Clears path, module, or lesson IDs that no longer exist in the loaded workspace.
 */
export function sanitizeNavigationStateForWorkspace(
  state: AppNavigationState,
  workspace: Pick<WorkspaceSnapshot, 'learningPaths'>
): AppNavigationState {
  if (!state.pathId && !state.moduleId && !state.lessonId) {
    return state;
  }

  let nextPathId = state.pathId;
  let nextModuleId = state.moduleId;
  let nextLessonId = state.lessonId;

  const matchedPath = nextPathId
    ? workspace.learningPaths.find((p) => p.id === nextPathId)
    : undefined;

  if (nextPathId && !matchedPath) {
    nextPathId = null;
    nextModuleId = null;
    nextLessonId = null;
  }

  const modulePool = matchedPath
    ? matchedPath.milestones.flatMap((m) => m.modules)
    : workspace.learningPaths.flatMap((p) =>
        p.milestones.flatMap((m) => m.modules)
      );

  const matchedModule = nextModuleId
    ? modulePool.find((m) => m.id === nextModuleId)
    : undefined;

  if (nextModuleId && !matchedModule) {
    nextModuleId = null;
    nextLessonId = null;
  }

  if (nextLessonId) {
    const lessonPool = matchedModule
      ? matchedModule.lessons
      : modulePool.flatMap((m) => m.lessons);
    if (!lessonPool.some((l) => l.id === nextLessonId)) {
      nextLessonId = null;
    }
  }

  if (
    nextPathId === state.pathId &&
    nextModuleId === state.moduleId &&
    nextLessonId === state.lessonId
  ) {
    return state;
  }

  return {
    section: state.section,
    pathId: nextPathId,
    moduleId: nextModuleId,
    lessonId: nextLessonId,
  };
}
