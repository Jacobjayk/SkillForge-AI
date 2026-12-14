import test from 'node:test';
import assert from 'node:assert/strict';
import type { LearningPath } from '../../shared/types';
import {
  buildNavigationUrl,
  clearNavigationStateStorage,
  loadInitialNavigationState,
  NAV_STORAGE_KEY,
  parseNavigationStateFromSearch,
  sanitizeNavigationStateForWorkspace,
  saveNavigationStateToStorage,
} from './navigationState';

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

test('parseNavigationStateFromSearch parses section and classroom targets', () => {
  assert.deepEqual(parseNavigationStateFromSearch('?section=paths'), {
    section: 'paths',
    pathId: null,
    moduleId: null,
    lessonId: null,
  });

  assert.deepEqual(
    parseNavigationStateFromSearch(
      '?section=classroom&path=path-1&module=mod-2&lesson=les-3'
    ),
    {
      section: 'classroom',
      pathId: 'path-1',
      moduleId: 'mod-2',
      lessonId: 'les-3',
    }
  );

  // If only lesson or path is supplied without section, default to classroom
  assert.deepEqual(parseNavigationStateFromSearch('?path=path-1&lesson=les-9'), {
    section: 'classroom',
    pathId: 'path-1',
    moduleId: null,
    lessonId: 'les-9',
  });

  // Invalid section with no path/lesson falls back to null
  assert.equal(parseNavigationStateFromSearch('?section=unknown_tab'), null);
  assert.equal(parseNavigationStateFromSearch(''), null);
});

test('buildNavigationUrl formats dashboard, tabs, classroom, and assessments cleanly', () => {
  assert.equal(
    buildNavigationUrl({
      section: 'dashboard',
      pathId: null,
      moduleId: null,
      lessonId: null,
    }),
    '/'
  );

  assert.equal(
    buildNavigationUrl({
      section: 'paths',
      pathId: 'path-1',
      moduleId: 'mod-2',
      lessonId: 'les-3',
    }),
    '/?section=paths'
  );

  assert.equal(
    buildNavigationUrl({
      section: 'classroom',
      pathId: 'path-1',
      moduleId: 'mod-2',
      lessonId: 'les-3',
    }),
    '/?section=classroom&path=path-1&module=mod-2&lesson=les-3'
  );

  assert.equal(
    buildNavigationUrl({
      section: 'assessments',
      pathId: null,
      moduleId: 'mod-2',
      lessonId: 'les-3',
    }),
    '/?section=assessments&module=mod-2'
  );
});

test('loadInitialNavigationState prefers URL over localStorage and falls back safely', () => {
  const storage = makeMemoryStorage();
  saveNavigationStateToStorage(
    {
      section: 'achievements',
      pathId: null,
      moduleId: null,
      lessonId: null,
    },
    storage
  );

  // URL search overrides localStorage
  assert.deepEqual(
    loadInitialNavigationState(
      '?section=classroom&path=p1&module=m1&lesson=l1',
      storage
    ),
    {
      section: 'classroom',
      pathId: 'p1',
      moduleId: 'm1',
      lessonId: 'l1',
    }
  );

  // Empty URL falls back to localStorage
  assert.deepEqual(loadInitialNavigationState('', storage), {
    section: 'achievements',
    pathId: null,
    moduleId: null,
    lessonId: null,
  });

  // Corrupted JSON in localStorage falls back to dashboard
  storage.setItem(NAV_STORAGE_KEY, '{not-json');
  assert.deepEqual(loadInitialNavigationState('', storage), {
    section: 'dashboard',
    pathId: null,
    moduleId: null,
    lessonId: null,
  });

  clearNavigationStateStorage(storage);
  assert.equal(storage.getItem(NAV_STORAGE_KEY), null);
});

test('sanitizeNavigationStateForWorkspace clears deleted path, module, or lesson IDs', () => {
  const workspace = {
    learningPaths: [
      {
        id: 'path-1',
        milestones: [
          {
            id: 'ms-1',
            modules: [
              {
                id: 'mod-1',
                lessons: [{ id: 'les-1' }, { id: 'les-2' }],
              },
            ],
          },
        ],
      },
    ] as unknown as LearningPath[],
  };

  const valid = {
    section: 'classroom' as const,
    pathId: 'path-1',
    moduleId: 'mod-1',
    lessonId: 'les-2',
  };
  // Same object reference preserved when valid
  assert.equal(sanitizeNavigationStateForWorkspace(valid, workspace), valid);

  // Missing lesson cleared while module & path preserved
  assert.deepEqual(
    sanitizeNavigationStateForWorkspace(
      { ...valid, lessonId: 'les-deleted' },
      workspace
    ),
    {
      section: 'classroom',
      pathId: 'path-1',
      moduleId: 'mod-1',
      lessonId: null,
    }
  );

  // Missing module clears both module & lesson
  assert.deepEqual(
    sanitizeNavigationStateForWorkspace(
      { ...valid, moduleId: 'mod-deleted' },
      workspace
    ),
    {
      section: 'classroom',
      pathId: 'path-1',
      moduleId: null,
      lessonId: null,
    }
  );

  // Missing path clears path, module, & lesson
  assert.deepEqual(
    sanitizeNavigationStateForWorkspace(
      { ...valid, pathId: 'path-deleted' },
      workspace
    ),
    {
      section: 'classroom',
      pathId: null,
      moduleId: null,
      lessonId: null,
    }
  );
});
