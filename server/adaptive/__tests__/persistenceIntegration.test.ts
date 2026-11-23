import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getTableName, is, Param, SQL } from 'drizzle-orm';
import { PgColumn } from 'drizzle-orm/pg-core';
import type {
  Assessment,
  AssessmentResult,
  Competency,
} from '../../../shared/types';
import * as pgSchema from '../../../src/db/schema';
import { FileLearningRepository } from '../../data/repository';
import {
  FirestoreLearningRepository,
  type FirestoreCollectionRefLike,
  type FirestoreDocRefLike,
  type FirestoreDocSnapLike,
  type FirestoreLike,
  type FirestoreTransactionLike,
} from '../../data/firestoreRepository';
import {
  PostgresLearningRepository,
  type PgDbClient,
  type PgDbExecutor,
} from '../../data/postgresRepository';
import { buildJsonToPostgresMigrationPlan } from '../../data/migrateJsonToPostgres';
import { createSeedState } from '../../data/seedData';
import {
  buildPersistedKnowledgeNodeProjection,
  classifyAssessmentCompetencyProvenance,
  classifyLabEvidenceProvenance,
  classifyRetentionReviewProvenance,
  MAX_TEACHING_INTERACTIONS,
  StaleKnowledgeNodeError,
} from '../knowledgeProjectionService';
import { classifyEvidenceProvenance, computeConfidenceScore } from '../freshness';

// ============================================================================
// Transactional In-Memory Test Doubles (Firestore & Drizzle/PostgreSQL)
// ============================================================================

function assertNoFirestoreUndefined(value: unknown, fieldPath = 'root'): void {
  if (value === undefined) {
    throw new Error(
      `Value for argument "data" is not a valid Firestore document. Cannot use "undefined" as a Firestore value (found in field "${fieldPath}").`
    );
  }
  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoFirestoreUndefined(value[i], `${fieldPath}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) {
      throw new Error(
        `Value for argument "data" is not a valid Firestore document. Cannot use "undefined" as a Firestore value (found in field "${fieldPath}.${k}").`
      );
    }
    assertNoFirestoreUndefined(v, `${fieldPath}.${k}`);
  }
}

function createInMemoryFirestore(): {
  client: FirestoreLike;
  store: Map<string, unknown>;
  dumpPaths(): string[];
} {
  const store = new Map<string, unknown>();
  const clone = <T>(val: T): T => JSON.parse(JSON.stringify(val)) as T;
  const pathByRef = new WeakMap<FirestoreDocRefLike, string>();

  const makeDocRef = (
    docPath: string,
    id: string,
    backing: Map<string, unknown>
  ): FirestoreDocRefLike => {
    const ref: FirestoreDocRefLike = {
      id,
      async get(): Promise<FirestoreDocSnapLike> {
        const hit = backing.get(docPath);
        return {
          exists: hit !== undefined,
          id,
          ref,
          data: () => (hit === undefined ? undefined : clone(hit)),
        };
      },
      async set(data: unknown) {
        assertNoFirestoreUndefined(data);
        backing.set(docPath, clone(data));
      },
      async delete() {
        backing.delete(docPath);
      },
    };
    pathByRef.set(ref, docPath);
    return ref;
  };

  const makeCollectionRef = (
    colPrefix: string,
    backing: Map<string, unknown>
  ): FirestoreCollectionRefLike => ({
    doc(id: string) {
      return makeDocRef(`${colPrefix}/${id}`, id, backing);
    },
    async get() {
      const prefix = `${colPrefix}/`;
      const docs: FirestoreDocSnapLike[] = [];
      for (const [k, v] of backing.entries()) {
        if (k.startsWith(prefix) && !k.slice(prefix.length).includes('/')) {
          const id = k.slice(prefix.length);
          docs.push({
            exists: true,
            id,
            ref: makeDocRef(k, id, backing),
            data: () => clone(v),
          });
        }
      }
      return { docs };
    },
  });

  const client: FirestoreLike = {
    collection(name: string) {
      return {
        doc(id: string) {
          return {
            collection(sub: string) {
              return makeCollectionRef(`${name}/${id}/${sub}`, store);
            },
          };
        },
      };
    },
    async runTransaction<T>(
      fn: (tx: FirestoreTransactionLike) => Promise<T>
    ): Promise<T> {
      const staged = new Map<string, unknown>();
      for (const [k, v] of store.entries()) {
        staged.set(k, clone(v));
      }
      const deleted = new Set<string>();
      let hasWritten = false;

      const tx: FirestoreTransactionLike = {
        async get(ref) {
          if (hasWritten) {
            throw new Error(
              'Firestore transactions require all reads to be executed before all writes.'
            );
          }
          const p = pathByRef.get(ref);
          if (!p) throw new Error(`Unknown Firestore ref ${ref.id}`);
          const hit = deleted.has(p) ? undefined : staged.get(p);
          return {
            exists: hit !== undefined,
            id: ref.id,
            ref,
            data: () => (hit === undefined ? undefined : clone(hit)),
          };
        },
        set(ref, data) {
          hasWritten = true;
          assertNoFirestoreUndefined(data);
          const p = pathByRef.get(ref);
          if (!p) throw new Error(`Unknown Firestore ref ${ref.id}`);
          deleted.delete(p);
          staged.set(p, clone(data));
        },
        delete(ref) {
          hasWritten = true;
          const p = pathByRef.get(ref);
          if (!p) throw new Error(`Unknown Firestore ref ${ref.id}`);
          staged.delete(p);
          deleted.add(p);
        },
      };

      const res = await fn(tx);
      for (const d of deleted) {
        store.delete(d);
      }
      for (const [k, v] of staged.entries()) {
        store.set(k, v);
      }
      return res;
    },
  };

  return {
    client,
    store,
    dumpPaths: () => [...store.keys()].sort(),
  };
}

const TABLES_WITH_CREATED_DATE = new Set([
  'users',
  'learner_profiles',
  'learning_goals',
  'learning_paths',
  'competency_evidence',
  'assessments',
  'reference_document_chunks',
]);

const TABLES_WITH_UPDATED_DATE = new Set([
  'users',
  'learner_profiles',
  'learning_paths',
]);

function cloneRow<T>(row: T): T {
  if (row === null || typeof row !== 'object') return row;
  if (row instanceof Date) return new Date(row.getTime()) as unknown as T;
  if (Array.isArray(row)) return row.map(cloneRow) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    out[k] = cloneRow(v);
  }
  return out as T;
}

/**
 * Lightweight transactional Drizzle PgDbClient test double supporting
 * `eq`, `and`, `inArray` SQL expressions via Drizzle's AST queryChunks.
 */
function createInMemoryPgDb(): {
  client: PgDbClient;
  tables: Map<string, Record<string, unknown>[]>;
} {
  const tables = new Map<string, Record<string, unknown>[]>();

  const getRows = (
    backing: Map<string, Record<string, unknown>[]>,
    table: unknown
  ): Record<string, unknown>[] => {
    const tName = getTableName(table as Parameters<typeof getTableName>[0]);
    let arr = backing.get(tName);
    if (!arr) {
      arr = [];
      backing.set(tName, arr);
    }
    return arr;
  };

  const toCamelKey = (tableObj: object, col: PgColumn): string => {
    for (const [prop, val] of Object.entries(
      tableObj as Record<string, unknown>
    )) {
      if (val === col) return prop;
    }
    return col.name;
  };

  const matchesSql = (
    row: Record<string, unknown>,
    tableObj: object,
    expr: unknown
  ): boolean => {
    if (!expr) return true;
    if (!(expr instanceof SQL)) return true;

    const chunks = (expr as unknown as { queryChunks: unknown[] }).queryChunks;
    const subSqls = chunks.filter((c) => c instanceof SQL);
    const hasAndJoin = chunks.some(
      (c) =>
        typeof c === 'object' &&
        c !== null &&
        'value' in c &&
        Array.isArray((c as { value?: unknown }).value) &&
        (c as { value: string[] }).value.some((s) => s.includes(' and '))
    );
    const hasOrJoin = chunks.some(
      (c) =>
        typeof c === 'object' &&
        c !== null &&
        'value' in c &&
        Array.isArray((c as { value?: unknown }).value) &&
        (c as { value: string[] }).value.some((s) => s.includes(' or '))
    );
    if (hasAndJoin && subSqls.length > 0) {
      return subSqls.every((sub) => matchesSql(row, tableObj, sub));
    }
    if (hasOrJoin && subSqls.length > 0) {
      return subSqls.some((sub) => matchesSql(row, tableObj, sub));
    }

    let targetCol: PgColumn | null = null;
    const params: unknown[] = [];
    let isInClause = false;

    for (const c of chunks) {
      if (is(c, PgColumn)) {
        targetCol = c;
      } else if (is(c, Param)) {
        params.push(c.value);
      } else if (Array.isArray(c)) {
        for (const item of c) {
          params.push(is(item, Param) ? item.value : item);
        }
      } else if (
        typeof c === 'object' &&
        c !== null &&
        'value' in c &&
        Array.isArray((c as { value?: unknown }).value) &&
        (c as { value: string[] }).value.some((s) => s.includes(' in '))
      ) {
        isInClause = true;
      }
    }

    if (targetCol) {
      const propKey = toCamelKey(tableObj, targetCol);
      const rowVal = row[propKey];
      if (isInClause || (params.length === 1 && Array.isArray(params[0]))) {
        const list = Array.isArray(params[0]) ? (params[0] as unknown[]) : params;
        return list.includes(rowVal);
      }
      if (params.length === 1) {
        return rowVal === params[0];
      }
      if (params.length > 1) {
        return params.includes(rowVal);
      }
    }

    if (subSqls.length > 0) {
      return subSqls.every((sub) => matchesSql(row, tableObj, sub));
    }
    return true;
  };

  const makeExecutor = (
    backing: Map<string, Record<string, unknown>[]>
  ): PgDbExecutor => {
    const execImpl = {
      select(_fields?: unknown) {
        return {
          from(table: object) {
            let whereExpr: unknown;
            let limitCount: number | undefined;
            const run = () => {
              const rows = getRows(backing, table)
                .filter((r) => matchesSql(r, table, whereExpr))
                .map((r) => cloneRow(r));
              return typeof limitCount === 'number'
                ? rows.slice(0, limitCount)
                : rows;
            };
            const chain = {
              where(expr: unknown) {
                whereExpr = expr;
                return chain;
              },
              orderBy() {
                return chain;
              },
              limit(n: number) {
                limitCount = n;
                return chain;
              },
              then<TResult1 = Record<string, unknown>[], TResult2 = never>(
                onfulfilled?:
                  | ((
                      value: Record<string, unknown>[]
                    ) => TResult1 | PromiseLike<TResult1>)
                  | null,
                onrejected?:
                  | ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
                  | null
              ) {
                return Promise.resolve(run()).then(onfulfilled, onrejected);
              },
            };
            return chain;
          },
        };
      },
      insert(table: object) {
        return {
          values(vals: Record<string, unknown> | Record<string, unknown>[]) {
            const list = Array.isArray(vals) ? vals : [vals];
            let conflictMode: 'none' | 'nothing' | 'update' = 'none';
            let conflictTargets: PgColumn[] = [];
            let updateSet: Record<string, unknown> = {};

            const applyInsert = () => {
              const rows = getRows(backing, table);
              const tName = getTableName(
                table as Parameters<typeof getTableName>[0]
              );
              const nowDate = new Date();
              for (const rawItem of list) {
                const item = cloneRow(rawItem);
                if (TABLES_WITH_CREATED_DATE.has(tName) && !item.createdAt) {
                  item.createdAt = nowDate;
                }
                if (TABLES_WITH_UPDATED_DATE.has(tName) && !item.updatedAt) {
                  item.updatedAt = nowDate;
                }
                if (conflictMode === 'nothing') {
                  const dup = rows.some((r) => r.id === item.id);
                  if (!dup) rows.push(item);
                } else if (conflictMode === 'update') {
                  const targetKeys =
                    conflictTargets.length > 0
                      ? conflictTargets.map((c) => toCamelKey(table, c))
                      : ['id'];
                  const idx = rows.findIndex((r) =>
                    targetKeys.every((k) => r[k] === item[k])
                  );
                  if (idx >= 0) {
                    rows[idx] = { ...rows[idx], ...cloneRow(updateSet) };
                  } else {
                    rows.push(item);
                  }
                } else {
                  rows.push(item);
                }
              }
            };

            const chain = {
              onConflictDoNothing() {
                conflictMode = 'nothing';
                return chain;
              },
              onConflictDoUpdate(cfg: {
                target: PgColumn | PgColumn[];
                set: Record<string, unknown>;
              }) {
                conflictMode = 'update';
                conflictTargets = Array.isArray(cfg.target)
                  ? cfg.target
                  : [cfg.target];
                updateSet = cfg.set;
                return chain;
              },
              then<TResult1 = void, TResult2 = never>(
                onfulfilled?: (() => TResult1 | PromiseLike<TResult1>) | null,
                onrejected?:
                  | ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
                  | null
              ) {
                applyInsert();
                return Promise.resolve().then(onfulfilled, onrejected);
              },
            };
            return chain;
          },
        };
      },
      update(table: object) {
        return {
          set(patch: Record<string, unknown>) {
            let whereExpr: unknown;
            let wantReturning = false;
            const applyUpdate = () => {
              const rows = getRows(backing, table);
              const updatedRows: Record<string, unknown>[] = [];
              for (let i = 0; i < rows.length; i += 1) {
                if (matchesSql(rows[i], table, whereExpr)) {
                  rows[i] = { ...rows[i], ...cloneRow(patch) };
                  updatedRows.push(cloneRow(rows[i]));
                }
              }
              return wantReturning ? updatedRows : undefined;
            };
            const chain = {
              where(expr: unknown) {
                whereExpr = expr;
                return chain;
              },
              returning() {
                wantReturning = true;
                return chain;
              },
              then<TResult1 = unknown, TResult2 = never>(
                onfulfilled?:
                  | ((v: unknown) => TResult1 | PromiseLike<TResult1>)
                  | null,
                onrejected?:
                  | ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
                  | null
              ) {
                const res = applyUpdate();
                return Promise.resolve(res).then(onfulfilled, onrejected);
              },
            };
            return chain;
          },
        };
      },
      delete(table: object) {
        let whereExpr: unknown;
        const applyDelete = () => {
          const rows = getRows(backing, table);
          const kept = rows.filter((r) => !matchesSql(r, table, whereExpr));
          backing.set(
            getTableName(table as Parameters<typeof getTableName>[0]),
            kept
          );
        };
        const chain = {
          where(expr: unknown) {
            whereExpr = expr;
            return chain;
          },
          then<TResult1 = void, TResult2 = never>(
            onfulfilled?: (() => TResult1 | PromiseLike<TResult1>) | null,
            onrejected?:
              | ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
              | null
          ) {
            applyDelete();
            return Promise.resolve().then(onfulfilled, onrejected);
          },
        };
        return chain;
      },
    };
    return execImpl as unknown as PgDbExecutor;
  };

  const baseExec = makeExecutor(tables);
  const client: PgDbClient = {
    ...baseExec,
    async transaction<T>(fn: (tx: PgDbExecutor) => Promise<T>): Promise<T> {
      const staged = new Map<string, Record<string, unknown>[]>();
      for (const [k, v] of tables.entries()) {
        staged.set(
          k,
          v.map((r) => cloneRow(r))
        );
      }
      const res = await fn(makeExecutor(staged));
      tables.clear();
      for (const [k, v] of staged.entries()) {
        tables.set(k, v);
      }
      return res;
    },
  };

  return { client, tables };
}

function makeSampleComp(id: string, lpId = 'lp-1'): Competency {
  return {
    id,
    learningPathId: lpId,
    code: id.toUpperCase(),
    title: `Competency ${id}`,
    description: `Description for ${id}`,
    status: 'not_started',
    confidenceScore: 0,
    lastEvaluatedAt: null,
  };
}

// ============================================================================
// 1. Evidence Provenance Persistence (No Inflation, Honest Separation)
// ============================================================================

test('Provenance classifiers separate objective-only vs mixed/practical per competency, retention format, and lab curation', async () => {
  const assessment: Assessment = {
    id: 'asm-mixed-1',
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    title: 'Mixed Verification Check',
    learningObjectives: ['Objective A', 'Objective B'],
    passThresholdPercent: 70,
    createdAt: '2026-11-18T12:00:00.000Z',
    questions: [
      {
        id: 'q1',
        assessmentId: 'asm-mixed-1',
        orderIndex: 0,
        difficulty: 'applied',
        competencyId: 'comp-a',
        type: 'debugging',
        prompt: 'Fix the race condition',
        rubric: 'Must avoid stale closure',
        expectedCriteria: ['Uses atomic state updater'],
        maxPoints: 50,
      },
      {
        id: 'q2',
        assessmentId: 'asm-mixed-1',
        orderIndex: 1,
        difficulty: 'foundational',
        competencyId: 'comp-b',
        type: 'multiple_choice',
        prompt: 'Pick HTTP idempotent verb',
        options: [
          { id: 'POST', text: 'POST' },
          { id: 'PUT', text: 'PUT' },
          { id: 'PATCH', text: 'PATCH' },
        ],
        correctOptionIds: ['PUT'],
        rubric: 'Exact choice',
        expectedCriteria: ['Selects PUT'],
        maxPoints: 50,
      },
    ],
  };

  const result: AssessmentResult = {
    id: 'res-1',
    attemptId: 'att-1',
    userId: 'u1',
    assessmentId: 'asm-mixed-1',
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    scorePercent: 100,
    passed: true,
    assisted: false,
    questionEvaluations: [
      {
        questionId: 'q1',
        earnedPoints: 50,
        maxPoints: 50,
        verificationMethod: 'ai_rubric',
        isCorrect: true,
        feedback: 'Clean',
      },
      {
        questionId: 'q2',
        earnedPoints: 50,
        maxPoints: 50,
        verificationMethod: 'deterministic',
        isCorrect: true,
        feedback: 'Exact',
      },
    ],
    conceptualUnderstandingScore: 100,
    practicalImplementationScore: 100,
    explanationClarityScore: 100,
    remediationRecommendations: [],
    knowledgeGapsIdentified: [],
    evaluatedAt: '2026-11-18T12:00:00.000Z',
  };

  const provA = classifyAssessmentCompetencyProvenance({
    assessment,
    result,
    competencyId: 'comp-a',
  });
  assert.equal(provA.verificationType, 'ai_rubric');
  assert.equal(provA.evidenceScope, 'mixed_or_practical');

  // Comp B only had multiple_choice -> must remain deterministic + objective_only!
  const provB = classifyAssessmentCompetencyProvenance({
    assessment,
    result,
    competencyId: 'comp-b',
  });
  assert.equal(provB.verificationType, 'deterministic');
  assert.equal(provB.evidenceScope, 'objective_only');

  // Retention formats
  assert.equal(
    classifyRetentionReviewProvenance({
      format: 'quick_recall',
      assisted: false,
    }).evidenceScope,
    'objective_only'
  );
  assert.equal(
    classifyRetentionReviewProvenance({
      format: 'applied_scenario',
      assisted: false,
    }).evidenceScope,
    'mixed_or_practical'
  );
  assert.equal(
    classifyRetentionReviewProvenance({
      format: 'applied_scenario',
      assisted: false,
      verificationType: 'deterministic',
    }).evidenceScope,
    'objective_only'
  );

  // Curated lab vs custom/uncurated lab
  const curatedLab = classifyLabEvidenceProvenance({
    exerciseId: 'lab-js-token-bucket',
    isCuratedExercise: true,
    competencyId: 'comp-a',
    executionResult: {
      id: 'exec-1',
      submissionId: 'sub-1',
      language: 'javascript',
      status: 'passed',
      passed: true,
      passedTests: 4,
      totalTests: 4,
      testResults: [],
      stdout: '',
      stderr: '',
      durationMs: 12,
      timedOut: false,
      sandboxIsolation: {
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 5000,
        maxOutputBytes: 8192,
      },
      executedAt: '2026-11-18T12:00:00.000Z',
    },
  });
  assert.equal(curatedLab.shouldRecordEvidence, true);
  assert.equal(curatedLab.sourceType, 'practical_lab');
  assert.equal(curatedLab.verificationType, 'sandbox_execution');
  assert.equal(curatedLab.evidenceScope, 'mixed_or_practical');

  const customLab = classifyLabEvidenceProvenance({
    exerciseId: 'custom-lab',
    isCuratedExercise: false,
    competencyId: 'comp-a',
    executionResult: {
      id: 'exec-2',
      submissionId: 'sub-2',
      language: 'javascript',
      status: 'passed',
      passed: true,
      passedTests: 1,
      totalTests: 1,
      testResults: [],
      stdout: '',
      stderr: '',
      durationMs: 10,
      timedOut: false,
      sandboxIsolation: {
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 5000,
        maxOutputBytes: 8192,
      },
      executedAt: '2026-11-18T12:00:00.000Z',
    },
  });
  assert.equal(customLab.shouldRecordEvidence, true);
  assert.equal(customLab.sourceType, 'exercise');
  assert.equal(customLab.verificationType, 'self_check');
  assert.equal(customLab.evidenceScope, 'objective_only');
  assert.equal(customLab.allowLegacyCompetencyPromotion, false);
});

test('FileLearningRepository persists objective-only ceiling, mixed assessment slices, custom vs curated labs, explicit evidence, objectiveId mapping, and untouched legacy rows', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-4b-file-'));
  const dbPath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(dbPath);
    const snap = await repo.getSnapshot();

    const historicalIdsWithoutScope = snap.competencyEvidence
      .filter((e) => e.evidenceScope === undefined)
      .map((e) => e.id);
    assert.ok(historicalIdsWithoutScope.length > 0);
    for (const ev of snap.competencyEvidence) {
      if (ev.evidenceScope === undefined) {
        assert.equal(
          classifyEvidenceProvenance(ev, ev.competencyId).richness,
          'ambiguous_legacy'
        );
      }
    }

    const lpId = 'lp-4b-test';
    const compObjOnly = makeSampleComp('comp-4b-obj', lpId);
    const compMixed = makeSampleComp('comp-4b-mixed', lpId);
    const assessmentObjOnly: Assessment = {
      id: 'asm-obj-only',
      learningPathId: lpId,
      moduleId: 'mod-4b',
      title: 'Objective Only Quiz',
      learningObjectives: ['Concept Check'],
      passThresholdPercent: 70,
      createdAt: '2026-11-18T12:00:00.000Z',
      questions: [
        {
          id: 'q-obj-1',
          assessmentId: 'asm-obj-only',
          orderIndex: 0,
          difficulty: 'foundational',
          competencyId: compObjOnly.id,
          type: 'multiple_choice',
          prompt: 'Q1',
          options: [
            { id: 'A', text: 'A' },
            { id: 'B', text: 'B' },
          ],
          correctOptionIds: ['A'],
          rubric: 'Exact',
          expectedCriteria: ['A'],
          maxPoints: 50,
        },
        {
          id: 'q-obj-2',
          assessmentId: 'asm-obj-only',
          orderIndex: 1,
          difficulty: 'foundational',
          competencyId: compObjOnly.id,
          type: 'multiple_select',
          prompt: 'Q2',
          options: [
            { id: 'A', text: 'A' },
            { id: 'B', text: 'B' },
            { id: 'C', text: 'C' },
          ],
          correctOptionIds: ['A', 'B'],
          rubric: 'Exact',
          expectedCriteria: ['A', 'B'],
          maxPoints: 50,
        },
      ],
    };

    const ts = new Date().toISOString();
    await repo.saveLearningPath(
      {
        id: lpId,
        userId: snap.user.id,
        goalId: 'goal-1',
        title: 'Adaptive 4B Test Path',
        subject: 'Distributed Systems',
        overallObjective: 'Verify adaptive persistence',
        startingProficiency: 'beginner',
        desiredProficiency: 'intermediate',
        suggestedDurationWeeks: 2,
        status: 'active',
        approvedAt: ts,
        prerequisites: [],
        completionCriteria: [],
        milestones: [],
        projects: [],
        createdAt: ts,
        updatedAt: ts,
      },
      [compObjOnly, compMixed],
      [assessmentObjOnly]
    );

    const now = new Date().toISOString();
    await repo.recordAssessmentResult(
      {
        id: 'res-obj-1',
        attemptId: 'att-obj-1',
        userId: snap.user.id,
        assessmentId: 'asm-obj-only',
        learningPathId: lpId,
        moduleId: 'mod-4b',
        scorePercent: 100,
        passed: true,
        assisted: false,
        questionEvaluations: [
          {
            questionId: 'q-obj-1',
            earnedPoints: 50,
            maxPoints: 50,
            verificationMethod: 'deterministic',
            isCorrect: true,
            feedback: 'ok',
          },
          {
            questionId: 'q-obj-2',
            earnedPoints: 50,
            maxPoints: 50,
            verificationMethod: 'deterministic',
            isCorrect: true,
            feedback: 'ok',
          },
        ],
        conceptualUnderstandingScore: 100,
        practicalImplementationScore: 0,
        explanationClarityScore: 0,
        remediationRecommendations: [],
        knowledgeGapsIdentified: [],
        evaluatedAt: now,
      },
      [],
      { sessionId: 'sess-obj-1' }
    );

    const objNode = await repo.getKnowledgeNode(compObjOnly.id);
    assert.ok(objNode);
    assert.ok(objNode.confidenceScore <= 65);
    assert.equal(objNode.appliedConfidenceCap, 65);
    assert.equal(objNode.hasVerifiedRichUnaidedPass, false);
    assert.notEqual(objNode.proficiency, 'mastered');
    assert.notEqual(objNode.proficiency, 'demonstrated_independently');

    const objSnap = await repo.getSnapshot();
    const objEv = objSnap.competencyEvidence.find(
      (e) => e.competencyId === compObjOnly.id
    )!;
    assert.equal(objEv.verificationType, 'deterministic');
    assert.equal(objEv.evidenceScope, 'objective_only');
    assert.equal(objEv.sessionId, 'sess-obj-1');

    // Legacy evidence rows remain untouched (still undefined evidenceScope)
    for (const hid of historicalIdsWithoutScope) {
      const preserved = objSnap.competencyEvidence.find((e) => e.id === hid);
      assert.ok(preserved);
      assert.equal(preserved.evidenceScope, undefined);
    }

    // Custom lab smoke run downgrades to self_check & does NOT promote compMixed
    const customOutcome = await repo.recordLabSubmission({
      exerciseId: 'custom-lab',
      exerciseTitle: 'Custom Scratchpad',
      learningPathId: lpId,
      competencyId: compMixed.id,
      language: 'javascript',
      files: [
        { name: 'scratch.js', language: 'javascript', content: 'console.log(1)' },
      ],
      executionResult: {
        id: 'exec-custom-1',
        submissionId: 'sub-custom-1',
        language: 'javascript',
        status: 'passed',
        passed: true,
        passedTests: 1,
        totalTests: 1,
        testResults: [],
        stdout: '1',
        stderr: '',
        durationMs: 5,
        timedOut: false,
        sandboxIsolation: {
          separateProcess: true,
          strippedEnv: true,
          ephemeralWorkspaceCleaned: true,
          networkGuardApplied: true,
          timeoutMs: 5000,
          maxOutputBytes: 8192,
        },
        executedAt: now,
      },
      sessionId: 'sess-custom-1',
    });
    assert.equal(customOutcome.evidence?.sourceType, 'exercise');
    assert.equal(customOutcome.evidence?.verificationType, 'self_check');
    assert.equal(customOutcome.evidence?.evidenceScope, 'objective_only');
    assert.equal(customOutcome.competency?.status, 'not_started');
    assert.equal(customOutcome.knowledgeNode?.hasVerifiedRichUnaidedPass, false);

    // Explicit project evidence via objectiveToCompetencyId mapping
    const objMap = new Map<string, string>([['obj-dist-1', compMixed.id]]);
    const projWrite = await repo.recordCompetencyEvidence({
      objectiveId: 'obj-dist-1',
      objectiveToCompetencyId: objMap,
      sourceType: 'project',
      sourceId: 'proj-1',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 94,
      summary: 'Implemented distributed lock service project',
      sessionId: 'sess-proj-1',
      createdAt: new Date(Date.now() + 1000).toISOString(),
    });
    assert.equal(projWrite.evidence.competencyId, compMixed.id);
    assert.equal(projWrite.evidence.evidenceScope, 'mixed_or_practical');
    assert.equal(projWrite.knowledgeNode.hasVerifiedRichUnaidedPass, true);

    // Unmapped objectiveId is rejected instead of polluting competencyId namespace
    await assert.rejects(
      () =>
        repo.recordCompetencyEvidence({
          objectiveId: 'obj-unknown-999',
          objectiveToCompetencyId: objMap,
          sourceType: 'exercise',
          sourceId: 'ex-1',
          verificationType: 'ai_rubric',
          assisted: false,
          score: 90,
          summary: 'Should fail cleanly',
        }),
      /Target competency not found/
    );

    // Mentor review forces assisted: true and objective_only scope
    const mentorWrite = await repo.recordCompetencyEvidence({
      competencyId: compMixed.id,
      sourceType: 'mentor_review',
      sourceId: 'mr-1',
      verificationType: 'ai_rubric',
      assisted: false,
      score: 95,
      summary: 'Mentor walkthrough feedback',
      sessionId: 'sess-mr-1',
      createdAt: new Date(Date.now() + 2000).toISOString(),
    });
    assert.equal(mentorWrite.evidence.assisted, true);
    assert.equal(mentorWrite.evidence.evidenceScope, 'objective_only');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 2. Knowledge Node Projection Lifecycle, Anti-Cramming & Concurrency Guards
// ============================================================================

test('Knowledge node projection is idempotent, enforces >=18h session gap & version/timestamp guards', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-4b-node-'));
  const dbPath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(dbPath);
    const snap = await repo.getSnapshot();
    const lpId = 'lp-node-life';
    const comp = makeSampleComp('comp-node-life', lpId);

    await repo.saveLearningPath(
      {
        id: lpId,
        userId: snap.user.id,
        goalId: 'goal-node',
        title: 'Node Lifecycle Path',
        subject: 'Systems Programming',
        overallObjective: 'Verify projection version & timestamp guards',
        startingProficiency: 'beginner',
        desiredProficiency: 'advanced',
        suggestedDurationWeeks: 2,
        status: 'active',
        approvedAt: '2026-11-01T00:00:00.000Z',
        prerequisites: [],
        completionCriteria: [],
        milestones: [],
        projects: [],
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      [comp],
      []
    );

    const t1 = '2026-11-18T10:00:00.000Z';
    const tSameWindow = '2026-11-18T12:00:00.000Z'; // only 2h later (< 18h anti-cramming gate)
    const tDistinctSession = '2026-11-19T06:00:00.000Z'; // 20h later (>= 18h gap)
    const tOlder = '2026-11-18T09:00:00.000Z';

    const first = await repo.recordCompetencyEvidence({
      competencyId: comp.id,
      sourceType: 'practical_lab',
      sourceId: 'lab-1',
      verificationType: 'sandbox_execution',
      assisted: false,
      evidenceScope: 'mixed_or_practical',
      score: 88,
      summary: 'First lab pass',
      sessionId: 'sess-1',
      createdAt: t1,
    });
    assert.equal(first.knowledgeNode.projectionVersion, 1);
    assert.equal(first.knowledgeNode.lastDemonstratedAt, t1);
    assert.equal(first.knowledgeNode.distinctRichUnaidedSessions, 1);

    // Same-window cramming check: 2h later does NOT increment distinctRichUnaidedSessions
    const crammed = await repo.recordCompetencyEvidence({
      competencyId: comp.id,
      sourceType: 'practical_lab',
      sourceId: 'lab-1b',
      verificationType: 'sandbox_execution',
      assisted: false,
      evidenceScope: 'mixed_or_practical',
      score: 90,
      summary: 'Same-window retry',
      sessionId: 'sess-1b',
      createdAt: tSameWindow,
    });
    assert.equal(crammed.knowledgeNode.projectionVersion, 2);
    assert.equal(crammed.knowledgeNode.distinctRichUnaidedSessions, 1);
    assert.equal(crammed.knowledgeNode.evidenceMaturity, 'single_demonstration');

    // Distinct session >= 18h later promotes evidenceMaturity to repeatedly_demonstrated
    const second = await repo.recordCompetencyEvidence({
      competencyId: comp.id,
      sourceType: 'practical_lab',
      sourceId: 'lab-2',
      verificationType: 'sandbox_execution',
      assisted: false,
      evidenceScope: 'mixed_or_practical',
      score: 92,
      summary: 'Spaced second lab pass',
      sessionId: 'sess-2',
      createdAt: tDistinctSession,
    });
    assert.equal(second.knowledgeNode.projectionVersion, 3);
    assert.equal(second.knowledgeNode.distinctRichUnaidedSessions, 2);
    assert.equal(
      second.knowledgeNode.evidenceMaturity,
      'repeatedly_demonstrated'
    );

    // Repeat idempotent recompute at same nowIso preserves semantic fields and prevents duplicates
    const recomputed = await repo.recomputeKnowledgeNode(comp.id, {
      nowIso: tDistinctSession,
    });
    assert.equal(
      recomputed.confidenceScore,
      second.knowledgeNode.confidenceScore
    );
    assert.equal(recomputed.proficiency, second.knowledgeNode.proficiency);
    assert.equal(
      recomputed.evidenceMaturity,
      second.knowledgeNode.evidenceMaturity
    );
    assert.equal(
      (await repo.listKnowledgeNodes({ learningPathId: lpId })).length,
      1
    );

    // Stale expectedVersion rejected cleanly
    await assert.rejects(
      () =>
        repo.saveKnowledgeNode(recomputed, {
          expectedVersion: recomputed.projectionVersion - 1,
        }),
      (err: unknown) => err instanceof StaleKnowledgeNodeError
    );

    // Stale older lastInputTimestamp rejected cleanly
    await assert.rejects(
      () =>
        repo.saveKnowledgeNode({
          ...recomputed,
          lastInputTimestamp: tOlder,
        }),
      (err: unknown) => err instanceof StaleKnowledgeNodeError
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 3. Misconception Lifecycle & Bounded Teaching Interaction Logs
// ============================================================================

test('Misconception lifecycle syncs onto persisted knowledgeNode & teachingInteractionLogs stay bounded', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-4b-mis-'));
  const dbPath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(dbPath);
    const snap = await repo.getSnapshot();
    const lpId = 'lp-mis-test';
    const comp = makeSampleComp('comp-mis-1', lpId);

    await repo.saveLearningPath(
      {
        id: lpId,
        userId: snap.user.id,
        goalId: 'g-mis',
        title: 'Misconception Lifecycle Path',
        subject: 'TypeScript',
        overallObjective: 'Track misconceptions cleanly',
        startingProficiency: 'beginner',
        desiredProficiency: 'intermediate',
        suggestedDurationWeeks: 2,
        status: 'active',
        approvedAt: '2026-11-01T00:00:00.000Z',
        prerequisites: [],
        completionCriteria: [],
        milestones: [],
        projects: [],
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
      [comp],
      []
    );

    const now = '2026-11-19T08:00:00.000Z';
    await repo.recordCompetencyEvidence({
      competencyId: comp.id,
      sourceType: 'practical_lab',
      sourceId: 'lab-m1',
      verificationType: 'sandbox_execution',
      assisted: false,
      evidenceScope: 'mixed_or_practical',
      score: 95,
      summary: 'Lab pass 1',
      sessionId: 'sess-m1',
      createdAt: '2026-11-18T10:00:00.000Z',
    });
    await repo.recordCompetencyEvidence({
      competencyId: comp.id,
      sourceType: 'practical_lab',
      sourceId: 'lab-m2',
      verificationType: 'sandbox_execution',
      assisted: false,
      evidenceScope: 'mixed_or_practical',
      score: 95,
      summary: 'Lab pass 2 spaced >18h',
      sessionId: 'sess-m2',
      createdAt: '2026-11-19T07:00:00.000Z',
    });

    // Save high-severity open misconception -> blocks demonstrated_repeatedly & populates node summaries
    const savedMis = await repo.saveMisconception({
      id: 'mis-1',
      competencyId: comp.id,
      learningPathId: lpId,
      subject: 'TypeScript',
      label: 'Unsafe type assertion bypasses runtime guard',
      description: 'Uses `as Foo` instead of narrowing unknown payloads.',
      severity: 'high',
      status: 'open',
      occurrenceCount: 1,
      detectedAt: now,
      lastUpdatedAt: now,
      resolvedAt: null,
    });
    assert.equal(savedMis.lifecycleStage, 'active');

    let node = await repo.getKnowledgeNode(comp.id);
    assert.ok(node);
    assert.deepEqual(node.activeMisconceptionIds, ['mis-1']);
    assert.equal(node.activeMisconceptionSummaries[0]?.lifecycleStage, 'active');
    assert.notEqual(node.proficiency, 'demonstrated_repeatedly');
    assert.notEqual(node.proficiency, 'mastered');

    // start_remediation -> addressing
    const remediating = await repo.transitionMisconception(
      'mis-1',
      'start_remediation',
      '2026-11-19T08:10:00.000Z'
    );
    assert.equal(remediating.status, 'remediating');
    assert.equal(remediating.lifecycleStage, 'addressing');

    // submit_remediation -> pending_verification (still addressing)
    const pending = await repo.transitionMisconception(
      'mis-1',
      'submit_remediation',
      '2026-11-19T08:20:00.000Z'
    );
    assert.equal(pending.status, 'pending_verification');
    assert.equal(pending.lifecycleStage, 'addressing');

    // verify_resolved -> resolved (clears activeMisconceptionIds & allows demonstrated_repeatedly)
    const resolved = await repo.transitionMisconception(
      'mis-1',
      'verify_resolved',
      '2026-11-19T08:30:00.000Z'
    );
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.lifecycleStage, 'resolved');
    node = await repo.getKnowledgeNode(comp.id);
    assert.equal(node?.activeMisconceptionIds.length, 0);
    assert.equal(node?.proficiency, 'demonstrated_repeatedly');

    // re_detect -> recurred (reactivates blocking!)
    const recurred = await repo.transitionMisconception(
      'mis-1',
      're_detect',
      '2026-11-19T08:40:00.000Z'
    );
    assert.equal(recurred.status, 'recurred');
    assert.equal(recurred.lifecycleStage, 'recurred');
    assert.equal(recurred.occurrenceCount, 2);
    node = await repo.getKnowledgeNode(comp.id);
    assert.deepEqual(node?.activeMisconceptionIds, ['mis-1']);
    assert.notEqual(node?.proficiency, 'demonstrated_repeatedly');

    // Verify bounded teaching interaction logs + summary truncation
    const longReason = 'R'.repeat(700);
    const savedLog = await repo.saveTeachingInteraction({
      competencyId: comp.id,
      learningPathId: lpId,
      eventType: 'orchestrator_decision',
      ruleId: 'RULE-1',
      action: 'remediate_misconception',
      reasonSummary: longReason,
    });
    assert.ok(savedLog.reasonSummary.length <= 480);

    for (let i = 0; i < MAX_TEACHING_INTERACTIONS + 15; i += 1) {
      await repo.saveTeachingInteraction({
        id: `tlog-cap-${i}`,
        competencyId: comp.id,
        learningPathId: lpId,
        eventType: 'node_recomputed',
        reasonSummary: `Tick ${i}`,
      });
    }
    const allLogs = await repo.listTeachingInteractions();
    assert.equal(allLogs.length, MAX_TEACHING_INTERACTIONS);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. Three-Provider Parity (File JSON + Firestore + PostgreSQL) & Rollback/Isolation
// ============================================================================

test('FirestoreLearningRepository syncs workspace + subcollections transactionally, isolates users, and rolls back on failure', async () => {
  const { client, dumpPaths } = createInMemoryFirestore();
  const aliceRepo = new FirestoreLearningRepository(
    'fs-alice',
    'alice@example.com',
    'Alice',
    client
  );
  const bobRepo = new FirestoreLearningRepository(
    'fs-bob',
    'bob@example.com',
    'Bob',
    client
  );

  const aliceSnap = await aliceRepo.getSnapshot();
  const bobSnap = await bobRepo.getSnapshot();
  assert.equal(aliceSnap.user.id, 'fs-alice');
  assert.equal(bobSnap.user.id, 'fs-bob');

  const comp = aliceSnap.competencies[0];
  const t1 = new Date().toISOString();

  const recorded = await aliceRepo.recordCompetencyEvidence({
    competencyId: comp.id,
    sourceType: 'practical_lab',
    sourceId: 'fs-lab-1',
    verificationType: 'sandbox_execution',
    assisted: false,
    evidenceScope: 'mixed_or_practical',
    score: 90,
    summary: 'Firestore lab pass',
    sessionId: 'fs-sess-1',
    createdAt: t1,
  });

  await aliceRepo.saveMisconception({
    id: 'fs-mis-1',
    competencyId: comp.id,
    learningPathId: comp.learningPathId,
    label: 'Missing await in transaction',
    description: 'Forgets to await async DB operation inside transaction callback.',
    severity: 'high',
    status: 'open',
    occurrenceCount: 1,
    detectedAt: t1,
    lastUpdatedAt: t1,
    resolvedAt: null,
  });

  // Normalized owner-scoped subcollections exist alongside workspace/state
  const paths = dumpPaths();
  assert.ok(paths.includes('users/fs-alice/workspace/state'));
  assert.ok(paths.includes(`users/fs-alice/knowledgeNodes/${comp.id}`));
  assert.ok(paths.includes('users/fs-alice/misconceptions/fs-mis-1'));
  assert.ok(
    paths.some((p) => p.startsWith('users/fs-alice/teachingInteractions/'))
  );

  // Strict cross-tenant isolation
  const bobNodes = await bobRepo.listKnowledgeNodes();
  assert.equal(
    bobNodes.some((n) => n.competencyId === comp.id),
    false
  );
  const bobMis = await bobRepo.listMisconceptions();
  assert.equal(
    bobMis.some((m) => m.id === 'fs-mis-1'),
    false
  );

  // Stale timestamp write rolls back atomically (nothing persisted)
  const beforeVersion = recorded.knowledgeNode.projectionVersion;
  await assert.rejects(
    () =>
      aliceRepo.saveKnowledgeNode({
        ...recorded.knowledgeNode,
        lastInputTimestamp: '2020-01-01T00:00:00.000Z',
      }),
    (err: unknown) => err instanceof StaleKnowledgeNodeError
  );
  const afterAliceNode = await aliceRepo.getKnowledgeNode(comp.id);
  assert.equal(afterAliceNode?.projectionVersion, beforeVersion + 1);
});

test('PostgresLearningRepository achieves full 4.0B parity (assessment evidence, retention, lab, misconceptions, isolation, rollback) + schema/migration consistency', async () => {
  const sql0002 = fs.readFileSync(
    path.resolve(process.cwd(), 'drizzle', '0002_phase4b_adaptive_persistence.sql'),
    'utf-8'
  );
  assert.ok(sql0002.includes('ADD COLUMN IF NOT EXISTS evidence_scope TEXT'));
  assert.ok(sql0002.includes('ADD COLUMN IF NOT EXISTS session_id TEXT'));
  assert.ok(
    sql0002.includes('CREATE TABLE IF NOT EXISTS learner_knowledge_nodes')
  );
  assert.ok(
    sql0002.includes('CREATE TABLE IF NOT EXISTS misconception_records')
  );
  assert.ok(
    sql0002.includes('CREATE TABLE IF NOT EXISTS teaching_interaction_logs')
  );
  assert.ok(
    sql0002.includes('CREATE UNIQUE INDEX IF NOT EXISTS uq_knowledge_nodes_user_comp')
  );
  assert.ok(
    pgSchema.learnerKnowledgeNodes &&
      pgSchema.misconceptionRecords &&
      pgSchema.teachingInteractionLogs
  );

  const seed = createSeedState({ id: 'mig-4b-user' });
  const nodeSample = buildPersistedKnowledgeNodeProjection({
    userId: 'mig-4b-user',
    competency: seed.competencies[0],
    evidence: seed.competencyEvidence,
    nowIso: '2026-11-18T12:00:00.000Z',
  });
  seed.knowledgeNodes = [nodeSample];
  seed.misconceptions = [];
  seed.teachingInteractions = [];
  const plan = buildJsonToPostgresMigrationPlan(seed);
  assert.equal(plan.counts.learnerKnowledgeNodes, 1);
  assert.equal(plan.counts.misconceptionRecords, 0);
  assert.equal(plan.counts.teachingInteractionLogs, 0);

  const { client: pgClient, tables } = createInMemoryPgDb();
  const alicePg = new PostgresLearningRepository('pg-alice', pgClient);
  const bobPg = new PostgresLearningRepository('pg-bob', pgClient);

  const aliceSnap = await alicePg.getSnapshot();
  const bobSnap = await bobPg.getSnapshot();
  assert.equal(aliceSnap.user.id, 'pg-alice');
  assert.equal(bobSnap.user.id, 'pg-bob');

  const aliceLp = aliceSnap.learningPaths[0];
  const targetComp = aliceSnap.competencies.find(
    (c) => c.learningPathId === aliceLp.id
  )!;
  const aliceAsm: Assessment = {
    id: 'pg-asm-1',
    learningPathId: aliceLp.id,
    moduleId: aliceLp.milestones[0].modules[0].id,
    title: 'PG Mixed Assessment',
    learningObjectives: ['Explain invariants'],
    passThresholdPercent: 70,
    createdAt: '2026-11-18T12:00:00.000Z',
    questions: [
      {
        id: 'pq1',
        assessmentId: 'pg-asm-1',
        orderIndex: 0,
        difficulty: 'applied',
        competencyId: targetComp.id,
        type: 'debugging',
        prompt: 'Debug bug',
        rubric: 'Accurate',
        expectedCriteria: ['Fix bug'],
        maxPoints: 50,
      },
      {
        id: 'pq2',
        assessmentId: 'pg-asm-1',
        orderIndex: 1,
        difficulty: 'foundational',
        competencyId: targetComp.id,
        type: 'multiple_choice',
        prompt: 'Pick one',
        options: [
          { id: 'A', text: 'A' },
          { id: 'B', text: 'B' },
        ],
        correctOptionIds: ['A'],
        rubric: 'Exact',
        expectedCriteria: ['A'],
        maxPoints: 50,
      },
    ],
  };
  await alicePg.saveAssessment(aliceAsm);

  await alicePg.recordAssessmentResult(
    {
      id: 'pg-res-1',
      attemptId: 'pg-att-1',
      userId: 'pg-alice',
      assessmentId: aliceAsm.id,
      learningPathId: aliceLp.id,
      moduleId: aliceAsm.moduleId,
      scorePercent: 90,
      passed: true,
      assisted: false,
      questionEvaluations: [
        {
          questionId: 'pq1',
          earnedPoints: 45,
          maxPoints: 50,
          verificationMethod: 'ai_rubric',
          isCorrect: true,
          feedback: 'Good',
        },
        {
          questionId: 'pq2',
          earnedPoints: 45,
          maxPoints: 50,
          verificationMethod: 'deterministic',
          isCorrect: true,
          feedback: 'Good',
        },
      ],
      conceptualUnderstandingScore: 90,
      practicalImplementationScore: 90,
      explanationClarityScore: 90,
      remediationRecommendations: [],
      knowledgeGapsIdentified: [],
      evaluatedAt: '2026-11-18T13:00:00.000Z',
    },
    [],
    { sessionId: 'pg-sess-1' }
  );

  const aliceNode = await alicePg.getKnowledgeNode(targetComp.id);
  assert.ok(aliceNode);
  assert.ok(
    (tables.get('competency_evidence') ?? []).some(
      (r) =>
        r.userId === 'pg-alice' &&
        r.competencyId === targetComp.id &&
        r.evidenceScope === 'mixed_or_practical' &&
        r.sessionId === 'pg-sess-1'
    )
  );
  assert.ok(
    (tables.get('teaching_interaction_logs') ?? []).some(
      (r) => r.userId === 'pg-alice' && r.competencyId === targetComp.id
    )
  );

  const sched = (await alicePg.ensureReviewSchedules()).find(
    (s) => s.competencyId === targetComp.id
  )!;
  const retOutcome = await alicePg.recordRetentionReview({
    scheduleId: sched.id,
    format: 'quick_recall',
    prompt: 'Quick invariant check',
    learnerAnswer: 'Answer',
    scorePercent: 90,
    passed: true,
    assisted: false,
    feedback: 'Good',
    criteriaMet: ['Core'],
    criteriaMissed: [],
    dimensions: { knowledge_retention: 90 },
    sessionId: 'pg-ret-sess-1',
  });
  assert.equal(retOutcome.evidence.evidenceScope, 'objective_only');
  assert.equal(retOutcome.evidence.sessionId, 'pg-ret-sess-1');

  await alicePg.saveMisconception({
    id: 'pg-mis-1',
    competencyId: targetComp.id,
    learningPathId: aliceLp.id,
    label: 'Unhandled promise rejection',
    description: 'Missing error boundary',
    severity: 'high',
    status: 'open',
    occurrenceCount: 1,
    detectedAt: '2026-11-18T14:00:00.000Z',
    lastUpdatedAt: '2026-11-18T14:00:00.000Z',
    resolvedAt: null,
  });
  const pgTransitioned = await alicePg.transitionMisconception(
    'pg-mis-1',
    'verify_resolved',
    '2026-11-18T14:05:00.000Z'
  );
  assert.equal(pgTransitioned.lifecycleStage, 'resolved');

  // Bob sees zero of Alice's knowledgeNodes, misconceptions, or interactions
  assert.equal((await bobPg.listKnowledgeNodes()).length, 0);
  assert.equal((await bobPg.listMisconceptions()).length, 0);
  assert.equal((await bobPg.listTeachingInteractions()).length, 0);

  // Stale timestamp rollback inside transaction preserves version
  const currentAliceNode = await alicePg.getKnowledgeNode(targetComp.id);
  assert.ok(currentAliceNode);
  const prevVersion = currentAliceNode.projectionVersion;
  await assert.rejects(
    () =>
      alicePg.saveKnowledgeNode({
        ...currentAliceNode,
        lastInputTimestamp: '2019-01-01T00:00:00.000Z',
      }),
    (err: unknown) => err instanceof StaleKnowledgeNodeError
  );
  assert.equal(
    (await alicePg.getKnowledgeNode(targetComp.id))?.projectionVersion,
    prevVersion
  );

  // Direct confidence helper consistency check
  const directProjection = computeConfidenceScore(
    [
      {
        id: 'p1',
        competencyId: 'c1',
        sourceType: 'practical_lab',
        verificationType: 'sandbox_execution',
        evidenceScope: 'mixed_or_practical',
        assisted: false,
        score: 90,
        passed: true,
        sessionId: 's1',
        createdAt: '2026-11-18T12:00:00.000Z',
      },
    ],
    { targetCompetencyId: 'c1', nowIso: '2026-11-18T12:00:00.000Z' }
  );
  assert.ok(directProjection.confidenceScore > 0);
});

test('FileLearningRepository rolls back db.json atomically if projection mutation fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-4b-rollback-'));
  const dbPath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(dbPath);
    const snap = await repo.getSnapshot();
    const comp = snap.competencies[0];
    const beforeEvCount = snap.competencyEvidence.length;
    const rawBefore = fs.readFileSync(dbPath, 'utf-8');

    await repo.recomputeKnowledgeNode(comp.id);
    const node = (await repo.getKnowledgeNode(comp.id))!;
    const rawAfterInit = fs.readFileSync(dbPath, 'utf-8');

    await assert.rejects(
      () =>
        repo.saveKnowledgeNode(node, {
          expectedVersion: node.projectionVersion + 99,
        }),
      (err: unknown) => err instanceof StaleKnowledgeNodeError
    );

    const rawAfterFailure = fs.readFileSync(dbPath, 'utf-8');
    assert.equal(rawAfterFailure, rawAfterInit);
    assert.notEqual(rawBefore, rawAfterInit);
    assert.equal((await repo.getSnapshot()).competencyEvidence.length, beforeEvCount);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 5. Phase 4.0B Provider-Verification Regression Tests (Firestore & PG)
// ============================================================================

test('FirestoreLearningRepository strips undefined fields, bounds teachingInteractions subcollection, and clears subcollections in resetToSeed()', async () => {
  const { client, dumpPaths } = createInMemoryFirestore();
  const repo = new FirestoreLearningRepository(
    'fs-reg-1',
    'reg@example.com',
    'Reg Tester',
    client
  );

  const snap = await repo.getSnapshot();
  const comp = snap.competencies[0];

  // 1. Optional undefined fields (aiAdvisoryReview, learningPathId, subject) must not fail strict Firestore undefined check
  const customLabOutcome = await repo.recordLabSubmission({
    exerciseId: 'custom-lab',
    exerciseTitle: 'Custom Sandbox Undefined Check',
    competencyId: comp.id,
    language: 'javascript',
    files: [{ name: 'index.js', language: 'javascript', content: 'console.log(1)' }],
    executionResult: {
      id: 'exec-fs-undef',
      submissionId: 'sub-fs-undef',
      language: 'javascript',
      status: 'passed',
      passed: true,
      passedTests: 1,
      totalTests: 1,
      testResults: [],
      stdout: '1',
      stderr: '',
      durationMs: 4,
      timedOut: false,
      sandboxIsolation: {
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 5000,
        maxOutputBytes: 8192,
      },
      executedAt: '2026-11-18T10:00:00.000Z',
    },
  });
  assert.ok(customLabOutcome.knowledgeNode);
  // buildPersistedKnowledgeNodeProjection without subject omits undefined property
  const noSubjectNode = buildPersistedKnowledgeNodeProjection({
    userId: 'fs-reg-1',
    competency: comp,
    evidence: [],
    nowIso: '2026-11-18T10:00:00.000Z',
  });
  assert.equal('subject' in noSubjectNode, false);

  await repo.saveMisconception({
    id: 'fs-reg-mis-1',
    competencyId: comp.id,
    label: 'Undefined-safe misconception',
    description: 'Verifies optional fields omitted rather than written as undefined.',
    severity: 'medium',
    status: 'open',
    occurrenceCount: 1,
    detectedAt: '2026-11-18T10:05:00.000Z',
    lastUpdatedAt: '2026-11-18T10:05:00.000Z',
    resolvedAt: null,
  });

  // 2. Overflow teachingInteractions > MAX_TEACHING_INTERACTIONS -> subcollection docs stay bounded too
  for (let i = 0; i < MAX_TEACHING_INTERACTIONS + 10; i += 1) {
    await repo.saveTeachingInteraction({
      id: `fs-reg-tlog-${i}`,
      competencyId: comp.id,
      eventType: 'node_recomputed',
      reasonSummary: `Log ${i}`,
      occurredAt: new Date(Date.UTC(2026, 10, 18, 12, 0, i)).toISOString(),
    });
  }
  const interactionSubDocs = dumpPaths().filter((p) =>
    p.startsWith('users/fs-reg-1/teachingInteractions/')
  );
  assert.equal(interactionSubDocs.length, MAX_TEACHING_INTERACTIONS);

  // 3. resetToSeed() wipes stale subcollections atomically so zombie nodes/misconceptions/logs never return
  await repo.resetToSeed();
  const postResetNodes = await repo.listKnowledgeNodes();
  const postResetMis = await repo.listMisconceptions();
  const postResetLogs = await repo.listTeachingInteractions();
  assert.equal(postResetNodes.length, 0);
  assert.equal(postResetMis.length, 0);
  assert.equal(postResetLogs.length, 0);
  assert.equal(await repo.getKnowledgeNode(comp.id), null);
  assert.equal(
    dumpPaths().some(
      (p) =>
        p.startsWith('users/fs-reg-1/knowledgeNodes/') ||
        p.startsWith('users/fs-reg-1/misconceptions/') ||
        p.startsWith('users/fs-reg-1/teachingInteractions/')
    ),
    false
  );
});

test('PostgresLearningRepository preserves evidence createdAt timestamps across spaced sessions, rolls back mid-tx errors atomically, and cleans up logs on deleteLearningPath()', async () => {
  const { client, tables } = createInMemoryPgDb();
  const repo = new PostgresLearningRepository('pg-reg-user', client);

  const snap = await repo.getSnapshot();
  const lpId = 'pg-reg-lp';
  const comp = makeSampleComp('pg-reg-comp', lpId);
  await repo.saveLearningPath(
    {
      id: lpId,
      userId: 'pg-reg-user',
      goalId: 'pg-reg-goal',
      title: 'PG Timestamp & Cleanup Path',
      subject: 'Databases',
      overallObjective: 'Verify real-timestamp & tx rollback behavior',
      startingProficiency: 'beginner',
      desiredProficiency: 'advanced',
      suggestedDurationWeeks: 2,
      status: 'active',
      approvedAt: '2026-11-01T00:00:00.000Z',
      prerequisites: [],
      completionCriteria: [],
      milestones: [],
      projects: [],
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
    [comp],
    []
  );

  // 1. Two explicit spaced sessions >= 18h apart must preserve explicit createdAt in competency_evidence table
  const t1 = '2026-11-10T08:00:00.000Z';
  const t2Same = '2026-11-10T10:00:00.000Z'; // +2h (< 18h gate)
  const t3Spaced = '2026-11-11T04:00:00.000Z'; // +20h (>= 18h gate)

  await repo.recordCompetencyEvidence({
    id: 'pg-ev-t1',
    competencyId: comp.id,
    sourceType: 'practical_lab',
    sourceId: 'lab-pg-1',
    verificationType: 'sandbox_execution',
    assisted: false,
    evidenceScope: 'mixed_or_practical',
    score: 90,
    summary: 'Spaced lab 1',
    sessionId: 'pg-s1',
    createdAt: t1,
  });

  await repo.recordCompetencyEvidence({
    id: 'pg-ev-t2',
    competencyId: comp.id,
    sourceType: 'practical_lab',
    sourceId: 'lab-pg-2',
    verificationType: 'sandbox_execution',
    assisted: false,
    evidenceScope: 'mixed_or_practical',
    score: 92,
    summary: 'Same-window lab 2',
    sessionId: 'pg-s2',
    createdAt: t2Same,
  });

  const spacedOutcome = await repo.recordCompetencyEvidence({
    id: 'pg-ev-t3',
    competencyId: comp.id,
    sourceType: 'practical_lab',
    sourceId: 'lab-pg-3',
    verificationType: 'sandbox_execution',
    assisted: false,
    evidenceScope: 'mixed_or_practical',
    score: 95,
    summary: 'Distinct spaced lab 3',
    sessionId: 'pg-s3',
    createdAt: t3Spaced,
  });

  const storedEv = (tables.get('competency_evidence') ?? []).filter(
    (r) => r.competencyId === comp.id
  );
  assert.equal(storedEv.length, 3);
  const storedT1 = storedEv.find((r) => r.id === 'pg-ev-t1')?.createdAt;
  assert.ok(storedT1 instanceof Date);
  assert.equal((storedT1 as Date).toISOString(), t1);
  assert.equal(spacedOutcome.knowledgeNode.distinctRichUnaidedSessions, 2);
  assert.equal(
    spacedOutcome.knowledgeNode.evidenceMaturity,
    'repeatedly_demonstrated'
  );

  // 2. Mid-transaction rollback after competency_evidence insert leaves zero partial state
  const countBeforeFail = (tables.get('competency_evidence') ?? []).length;
  const nodeBeforeFail = await repo.getKnowledgeNode(comp.id);
  const failingClient: PgDbClient = {
    ...client,
    async transaction<T>(fn: (tx: PgDbExecutor) => Promise<T>): Promise<T> {
      return client.transaction(async (tx) => {
        const wrappedTx: PgDbExecutor = {
          ...tx,
          insert: ((table: Parameters<PgDbExecutor['insert']>[0]) => {
            if (
              getTableName(table as Parameters<typeof getTableName>[0]) ===
              'teaching_interaction_logs'
            ) {
              throw new Error('Simulated PG constraint/IO failure mid-transaction');
            }
            return tx.insert(table);
          }) as PgDbExecutor['insert'],
        };
        return fn(wrappedTx);
      });
    },
  };
  const failingRepo = new PostgresLearningRepository('pg-reg-user', failingClient);
  await assert.rejects(
    () =>
      failingRepo.recordCompetencyEvidence({
        id: 'pg-ev-rollback',
        competencyId: comp.id,
        sourceType: 'practical_lab',
        sourceId: 'lab-rollback',
        verificationType: 'sandbox_execution',
        assisted: false,
        evidenceScope: 'mixed_or_practical',
        score: 99,
        summary: 'Must roll back cleanly',
        sessionId: 'pg-s-rollback',
        createdAt: '2026-11-12T10:00:00.000Z',
      }),
    /Simulated PG constraint/
  );
  assert.equal((tables.get('competency_evidence') ?? []).length, countBeforeFail);
  assert.equal(
    (await repo.getKnowledgeNode(comp.id))?.projectionVersion,
    nodeBeforeFail?.projectionVersion
  );

  // 3. Teaching interaction without learningPathId is still deleted when deleteLearningPath() runs
  await repo.saveTeachingInteraction({
    id: 'pg-orphan-log-1',
    competencyId: comp.id,
    eventType: 'orchestrator_decision',
    reasonSummary: 'Log without explicit learningPathId',
  });
  await repo.deleteLearningPath(lpId);
  const remainingLogsForComp = (
    tables.get('teaching_interaction_logs') ?? []
  ).filter((r) => r.competencyId === comp.id);
  assert.equal(remainingLogsForComp.length, 0);
  // Existing default seeded snapshot intact
  assert.ok(snap.learningPaths.length > 0);
});
