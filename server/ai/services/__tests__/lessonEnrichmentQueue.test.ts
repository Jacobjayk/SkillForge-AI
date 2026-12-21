import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {
  Competency,
  Lesson,
  LearningPath,
  PathEnrichmentStatusResponse,
  WorkspaceSnapshot,
} from '../../../../shared/types';
import { createApiRouter } from '../../../routes/api';
import { createIsolatedTestDataDir } from '../../../routes/testDataDir';
import { FileLearningRepository } from '../../../data/repository';
import { AIProviderError } from '../../providers/errors';
import { createUserAIProviderConfig } from '../../providerStore';
import { resetFallbackCircuitBreakersForTests } from '../../fallbackChain';
import { runWithActiveAIProvider } from '../../runtimeContext';
import {
  acquireUserAIConcurrencySlot,
  acquireUserAIConcurrencySlotAsync,
  getActiveBackgroundRequests,
  getActiveConcurrentRequests,
  getActiveInteractiveRequests,
  resetInMemoryUsageGuardrailsForTests,
} from '../../usageGuardrails';
import { EnrichedLessonSchema, enrichLessonContent } from '../lessonService';
import { LessonEnrichmentQueueManager } from '../lessonEnrichmentQueue';
import { executeWithZodValidation } from '../../validation';

function buildValidEnrichedLessonPayload(label: string, tag = 'norm') {
  return {
    motivation: `Real motivation explaining why ${label} matters (${tag}).`,
    problemSolved: `Solves common errors around ${label}.`,
    relationToPrevious: `Builds on the previous lesson to extend ${label}.`,
    conceptualExplanation: `Here is how ${label} works step by step in JavaScript.\n\n- **formatValue**: transforms the input clearly.`,
    internalMechanics: `1. Parse input.\n2. Apply rule for ${label}.\n3. Return formatted string.`,
    whenToUse: `Use ${label} whenever normalizing incoming values.`,
    commonMistakes: [`Forgetting to trim whitespace inside ${label}.`],
    practicalApplications: [`Validating API fields in ${label}.`],
    tradeoffsAndAlternatives: [
      {
        approach: 'Pure helper function',
        pros: 'Deterministic and easy to unit test',
        cons: 'Caller must handle edge inputs',
        whenToUse: 'Domain formatting helpers',
      },
    ],
    diagram: {
      title: `${label} Flow`,
      nodes: [
        { id: 'n1', label: 'Input', role: 'Raw value' },
        { id: 'n2', label: 'Output', role: 'Formatted value' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'transform' }],
    },
    codeExamples: [
      {
        title: `Helper example for ${label}`,
        language: 'javascript',
        code: `function sampleHelper(val) {\n  return String(val).trim().toUpperCase();\n}`,
        explanation: 'Normalizes whitespace and casing cleanly.',
        engineeringContext: 'JavaScript fundamentals',
      },
    ],
    practicalDemonstration: `Call formatLabel("${label}") to inspect output.`,
    exercises: [
      {
        title: `Practice ${label}`,
        type: 'guided',
        interactionType: 'code_editor',
        prompt: `Write formatLabel(text) for ${label} so it trims spaces and returns uppercase text.`,
        starterCode: `function formatLabel(text) {\n  // TODO: trim whitespace and return uppercase text\n  return "";\n}\n`,
        language: 'javascript',
        targetSignature: 'function formatLabel(text)',
        expectedExamples: [{ input: 'formatLabel("  api ")', output: '"API"' }],
        acceptanceCriteria: [
          'Trims surrounding whitespace from text',
          'Returns uppercase string output',
        ],
        hints: ['Call text.trim().toUpperCase().'],
        referenceSolution:
          '/* SECRET_REF_SOL */\nfunction formatLabel(text) {\n  return String(text).trim().toUpperCase();\n}\nif (typeof module !== "undefined") module.exports = { formatLabel };\n',
        sandboxTestCode:
          '/* SECRET_SANDBOX_TEST */\nconst { formatLabel } = require("./solution.js");\nconst tests = [{ name: "trims and uppercases", fn: () => { const got = formatLabel("  api "); if (got !== "API") throw new Error("Expected API, got " + got); } }];\n',
      },
    ],
    summary: `Key takeaway for ${label}: trim inputs cleanly and test edge cases.`,
    acceptanceCriteria: [`Can implement formatLabel for ${label}`],
  };
}

function makeStubLesson(id: string, moduleId: string, title: string, orderIndex: number, enriched = false): Lesson {
  return {
    id,
    moduleId,
    title,
    orderIndex,
    estimatedMinutes: 10,
    format: 'coding_and_debugging',
    objectives: [
      {
        id: `obj-${id}`,
        statement: `Implement and verify ${title}`,
        measurableCriteria: 'Function passes formatting assertions',
      },
    ],
    prerequisites: [],
    motivation: enriched ? 'Ready lesson motivation' : '',
    problemSolved: enriched ? 'Solved' : '',
    relationToPrevious: enriched ? 'Builds cleanly' : '',
    conceptualExplanation: enriched ? 'Ready explanation' : '',
    internalMechanics: enriched ? 'Ready mechanics' : '',
    whenToUse: enriched ? 'Always' : '',
    commonMistakes: enriched ? ['None'] : [],
    practicalApplications: enriched ? ['API'] : [],
    tradeoffsAndAlternatives: [],
    diagram: { title: 'Flow', nodes: [{ id: 'a', label: 'A', role: 'start' }], edges: [] },
    codeExamples: [],
    practicalDemonstration: '',
    exercises: [],
    summary: enriched ? 'Ready summary' : '',
    acceptanceCriteria: ['Complete'],
    resources: [],
    generatedByModel: enriched ? 'initial-model' : 'outline_pending_expansion',
  };
}

function makeDraftLearningPath(pathId: string, lessonCount = 8, status: LearningPath['status'] = 'draft'): {
  path: LearningPath;
  competencies: Competency[];
} {
  const now = new Date().toISOString();
  const modId = `${pathId}-mod-1`;
  const compId = `${pathId}-comp-1`;
  const lessons: Lesson[] = [];
  for (let i = 0; i < lessonCount; i++) {
    lessons.push(
      makeStubLesson(`${pathId}-les-${i + 1}`, modId, `Lesson ${i + 1}`, i, i === 0)
    );
  }
  return {
    path: {
      id: pathId,
      userId: 'user-primary',
      goalId: 'goal-1',
      title: `JavaScript Helpers (${pathId})`,
      subject: 'JavaScript Programming',
      overallObjective: 'Master small helper functions',
      startingProficiency: 'beginner',
      desiredProficiency: 'intermediate',
      suggestedDurationWeeks: 2,
      status,
      approvedAt: status === 'active' ? now : null,
      prerequisites: [],
      completionCriteria: ['Complete modules'],
      milestones: [
        {
          id: `${pathId}-ms-1`,
          learningPathId: pathId,
          title: 'Milestone 1',
          orderIndex: 0,
          estimatedHours: 4,
          outcome: 'Working JS helpers',
          completionCriteria: ['Complete module lessons'],
          modules: [
            {
              id: modId,
              milestoneId: `${pathId}-ms-1`,
              title: 'Module 1',
              rationale: 'Learn sequentially',
              orderIndex: 0,
              estimatedMinutes: 30,
              format: 'coding_and_debugging',
              practicalAssignment: {
                id: `${modId}-assign`,
                title: 'Helper Module Assignment',
                scenario: 'Build formatting helpers cleanly.',
                deliverables: ['formatLabel function'],
                acceptanceCriteria: ['Passes assertions'],
              },
              competencyIds: [compId],
              lessons,
            },
          ],
        },
      ],
      projects: [],
      createdAt: now,
      updatedAt: now,
    },
    competencies: [
      {
        id: compId,
        learningPathId: pathId,
        code: 'JS-101',
        title: 'String Formatting',
        description: 'Format strings cleanly',
        status: 'not_started',
        confidenceScore: 0,
        lastEvaluatedAt: null,
        dimensionScores: {
          conceptual_understanding: 0,
          practical_implementation: 0,
          independent_problem_solving: 0,
          explanation_reasoning: 0,
          knowledge_retention: 0,
          transfer_unfamiliar: 0,
        },
        independentDemonstrationsCount: 0,
        retentionFailureStreak: 0,
      },
    ],
  };
}

async function reqJson<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 35_000,
  stepMs = 15
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

async function withQueueApiServer(
  run: (ctx: {
    baseUrl: string;
    repo: FileLearningRepository;
    queue: LessonEnrichmentQueueManager;
    dataDir: string;
  }) => Promise<void>,
  opts: {
    aiGenerate: (params: Record<string, unknown>) => Promise<{ text?: string }>;
    queueOptions?: ConstructorParameters<typeof LessonEnrichmentQueueManager>[0];
  }
): Promise<void> {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-');
  resetInMemoryUsageGuardrailsForTests();
  resetFallbackCircuitBreakersForTests();
  let queueRef: LessonEnrichmentQueueManager | undefined;
  let server: http.Server | null = null;

  try {
    const repo = new FileLearningRepository(path.join(dataDir, 'db.json'));
    const app = express();
    app.use(express.json());
    app.use(
      '/api',
      createApiRouter({
        lessonEnrichAiClient: { models: { generateContent: opts.aiGenerate } },
        enrichmentQueueOptions: {
          jobSpacingMs: 0,
          baseRetryDelayMs: 30,
          maxRetryDelayMs: 120,
          ...opts.queueOptions,
        },
        onEnrichmentQueueCreated: (q) => {
          queueRef = q;
        },
      })
    );
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr !== 'string');
    const baseUrl = `http://127.0.0.1:${addr.port}/api`;
    if (!queueRef) {
      throw new Error('Expected onEnrichmentQueueCreated callback to set queueRef');
    }
    await run({ baseUrl, repo, queue: queueRef, dataDir });
  } finally {
    queueRef?.stop();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    resetInMemoryUsageGuardrailsForTests();
    resetFallbackCircuitBreakersForTests();
    cleanup();
  }
}

test('Scenarios 1-5: approval creates persistent queue, enforces concurrency=1, 3-lesson lookahead, progress replenishment, and priority next-job without aborting active job', async () => {
  const executionOrder: string[] = [];
  let inFlight = 0;
  let maxObservedConcurrent = 0;
  let gateLesson2Resolve: (() => void) | null = null;
  const lesson2Started = new Promise<void>((resolve) => {
    gateLesson2Resolve = resolve;
  });
  let releaseLesson2: (() => void) | null = null;
  const lesson2Hold = new Promise<void>((resolve) => {
    releaseLesson2 = resolve;
  });

  await withQueueApiServer(
    async ({ baseUrl, repo }) => {
      const { path: lp, competencies } = makeDraftLearningPath('path-q1', 8, 'draft');
      await repo.saveLearningPath(lp, competencies, []);

      // 1. Curriculum approval queues exactly the next 3 unbuilt lessons (Lessons 2, 3, 4)
      const approveRes = await reqJson<LearningPath & { enrichmentStatus: PathEnrichmentStatusResponse }>(
        baseUrl,
        `/paths/${lp.id}`,
        { method: 'PUT', body: JSON.stringify({ approve: true }) }
      );
      assert.equal(approveRes.status, 200);
      assert.equal(approveRes.body.status, 'active');

      // Wait until Lesson 2 starts processing and is held
      await lesson2Started;

      const statusDuringL2 = await reqJson<PathEnrichmentStatusResponse>(
        baseUrl,
        `/paths/${lp.id}/enrichment-status`
      );
      assert.equal(statusDuringL2.status, 200);
      assert.equal(statusDuringL2.body.lessons['path-q1-les-1'].state, 'ready');
      assert.equal(statusDuringL2.body.lessons['path-q1-les-2'].state, 'processing');
      assert.equal(statusDuringL2.body.lessons['path-q1-les-3'].state, 'queued');
      assert.equal(statusDuringL2.body.lessons['path-q1-les-4'].state, 'queued');
      //Rolling 3-lesson lookahead: Lessons 5..8 must still be not_queued!
      assert.equal(statusDuringL2.body.lessons['path-q1-les-5'].state, 'not_queued');
      assert.equal(statusDuringL2.body.lessons['path-q1-les-8'].state, 'not_queued');

      // 5. While Lesson 2 is running, learner opens Lesson 6 -> prioritize NEXT without aborting Lesson 2
      const prioRes = await reqJson<{ status: PathEnrichmentStatusResponse }>(
        baseUrl,
        `/paths/${lp.id}/enrichment-queue/prioritize`,
        {
          method: 'POST',
          body: JSON.stringify({ moduleId: 'path-q1-mod-1', lessonId: 'path-q1-les-6' }),
        }
      );
      assert.equal(prioRes.status, 200);
      assert.equal(prioRes.body.status.lessons['path-q1-les-2'].state, 'processing');
      assert.equal(prioRes.body.status.lessons['path-q1-les-6'].state, 'queued');

      // Release Lesson 2 and wait until queued work drains
      releaseLesson2?.();
      await waitUntil(async () => {
        const s = await reqJson<PathEnrichmentStatusResponse>(
          baseUrl,
          `/paths/${lp.id}/enrichment-status`
        );
        return s.body.counts.processing === 0 && s.body.counts.queued === 0;
      });

      // Strictly sequential execution (never > 1 concurrent background generation)
      assert.equal(maxObservedConcurrent, 1);
      // Lesson 2 finished cleanly (was not interrupted), and Lesson 6 ran IMMEDIATELY next before Lesson 3 & 4!
      assert.equal(executionOrder[0], 'Lesson 2');
      assert.equal(executionOrder[1], 'Lesson 6');
      assert.ok(executionOrder.includes('Lesson 3'));
      assert.ok(executionOrder.includes('Lesson 4'));

      // 4. Rolling buffer replenishment when learner marks Lesson 1 and Lesson 2 complete
      const progRes = await reqJson(baseUrl, '/lessons/progress', {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: lp.id,
          lessonId: 'path-q1-les-2',
          completed: true,
        }),
      });
      assert.equal(progRes.status, 200);

      await waitUntil(async () => {
        const s = await reqJson<PathEnrichmentStatusResponse>(
          baseUrl,
          `/paths/${lp.id}/enrichment-status`
        );
        return (
          s.body.lessons['path-q1-les-5'].state === 'ready' &&
          s.body.counts.processing === 0 &&
          s.body.counts.queued === 0
        );
      });
      assert.ok(executionOrder.includes('Lesson 5'));
      assert.equal(maxObservedConcurrent, 1);
    },
    {
      aiGenerate: async (params) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          return { candidates: [] };
        }
        inFlight += 1;
        maxObservedConcurrent = Math.max(maxObservedConcurrent, inFlight);
        try {
          const text = String(params.contents ?? '');
          const match = /Lesson Title:\s*(.+)/i.exec(text);
          const title = match?.[1]?.trim() || 'Lesson';
          executionOrder.push(title);
          if (title === 'Lesson 2') {
            gateLesson2Resolve?.();
            await lesson2Hold;
          } else {
            await new Promise((r) => setTimeout(r, 15));
          }
          return { text: JSON.stringify(buildValidEnrichedLessonPayload(title)) };
        } finally {
          inFlight -= 1;
        }
      },
    }
  );
});

test('Scenarios 6-7: Interactive AI requests yield priority over background enrichment and combined concurrency never exceeds maxConcurrentRequests', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-prio-');
  resetInMemoryUsageGuardrailsForTests();
  const repo = new FileLearningRepository(path.join(dataDir, 'db.json'));
  let queue: LessonEnrichmentQueueManager | null = null;

  try {
    // Limit user concurrency to 2 (background must leave >= 1 slot free for interactive,
    // and interactive wakes immediately whenever slots clear).
    await repo.updateAIUsageQuota({ maxConcurrentRequests: 2 });
    const { path: lp, competencies } = makeDraftLearningPath('path-prio', 5, 'draft');
    lp.status = 'active';
    lp.approvedAt = new Date().toISOString();
    await repo.saveLearningPath(lp, competencies, []);

    const timeline: string[] = [];
    let interactiveCalls = 0;
    let maxObservedTotalConcurrent = 0;

    queue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      lessonEnrichAiClient: {
        models: {
          generateContent: async (params) => {
            const cfg = (params.config ?? {}) as { tools?: unknown[] };
            if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
              return { candidates: [] };
            }
            const total = getActiveConcurrentRequests('user-primary');
            maxObservedTotalConcurrent = Math.max(maxObservedTotalConcurrent, total);
            const match = /Lesson Title:\s*(.+)/i.exec(String(params.contents ?? ''));
            const title = match?.[1]?.trim() || 'Lesson';
            timeline.push(`bg-start:${title}`);
            await new Promise((r) => setTimeout(r, 40));
            timeline.push(`bg-end:${title}`);
            return { text: JSON.stringify(buildValidEnrichedLessonPayload(title)) };
          },
        },
      },
    });

    // Hold an interactive slot upfront and trigger queue lookahead: background MUST WAIT while interactive is active!
    const releaseInteractive = await acquireUserAIConcurrencySlotAsync(
      'user-primary',
      2,
      'interactive'
    );
    assert.equal(getActiveInteractiveRequests('user-primary'), 1);
    assert.equal(getActiveBackgroundRequests('user-primary'), 0);

    await queue.syncLookaheadForPath(repo, 'user-primary', lp.id);
    // Give event loop a chance; background MUST NOT start while interactive slot is held!
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(timeline.length, 0);
    assert.equal(getActiveBackgroundRequests('user-primary'), 0);

    // Release interactive -> background starts sequentially
    timeline.push('interactive-released');
    releaseInteractive();

    await waitUntil(() => timeline.some((e) => e.startsWith('bg-start:')));

    // Acquire another interactive slot while background job is mid-flight -> NEVER rejected with 429!
    const releaseInteractiveDuringBg = await acquireUserAIConcurrencySlotAsync(
      'user-primary',
      2,
      'interactive'
    );
    interactiveCalls += 1;
    assert.equal(interactiveCalls, 1);
    assert.ok(getActiveConcurrentRequests('user-primary') <= 2);
    releaseInteractiveDuringBg();

    await waitUntil(async () => {
      const s = await queue!.getPathEnrichmentStatus(repo, 'user-primary', lp.id);
      return s.counts.processing === 0 && s.counts.queued === 0;
    });

    assert.equal(timeline[0], 'interactive-released');
    assert.ok(maxObservedTotalConcurrent <= 2);
  } finally {
    queue?.stop();
    resetInMemoryUsageGuardrailsForTests();
    cleanup();
  }
});

test('Scenario 8: Idempotency and duplicate protection between concurrent POST /lessons/enrich and background jobs', async () => {
  let aiCallCountForL2 = 0;
  let releaseL2: (() => void) | null = null;
  const l2Hold = new Promise<void>((r) => {
    releaseL2 = r;
  });
  let l2StartedResolve: (() => void) | null = null;
  const l2Started = new Promise<void>((r) => {
    l2StartedResolve = r;
  });

  await withQueueApiServer(
    async ({ baseUrl, repo }) => {
      const { path: lp, competencies } = makeDraftLearningPath('path-dup', 4, 'draft');
      await repo.saveLearningPath(lp, competencies, []);

      // Approve twice rapidly -> idempotent
      const [a1, a2] = await Promise.all([
        reqJson(baseUrl, `/paths/${lp.id}`, {
          method: 'PUT',
          body: JSON.stringify({ approve: true }),
        }),
        reqJson(baseUrl, `/paths/${lp.id}`, {
          method: 'PUT',
          body: JSON.stringify({ approve: true }),
        }),
      ]);
      assert.equal(a1.status, 200);
      assert.equal(a2.status, 200);

      await l2Started;

      // Two concurrent manual POST /lessons/enrich requests while L2 background job is ALREADY processing
      const payload = JSON.stringify({
        pathId: lp.id,
        moduleId: 'path-dup-mod-1',
        lessonId: 'path-dup-les-2',
        mode: 'standard',
      });
      const p1 = reqJson<Lesson>(baseUrl, '/lessons/enrich', { method: 'POST', body: payload });
      const p2 = reqJson<Lesson>(baseUrl, '/lessons/enrich', { method: 'POST', body: payload });

      releaseL2?.();
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(aiCallCountForL2, 1, 'Background + 2 concurrent POSTs must execute L2 AI once');
    },
    {
      aiGenerate: async (params) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          return { candidates: [] };
        }
        const match = /Lesson Title:\s*(.+)/i.exec(String(params.contents ?? ''));
        const title = match?.[1]?.trim() || 'Lesson';
        if (title === 'Lesson 2') {
          aiCallCountForL2 += 1;
          l2StartedResolve?.();
          await l2Hold;
        }
        return { text: JSON.stringify(buildValidEnrichedLessonPayload(title)) };
      },
    }
  );
});

test('Scenario 9: Server restart recovery resets interrupted processing jobs, fails exhausted jobs, and finishes pending jobs', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-restart-');
  resetInMemoryUsageGuardrailsForTests();
  const dbFile = path.join(dataDir, 'db.json');
  const repoBeforeRestart = new FileLearningRepository(dbFile);
  let queueAfterRestart: LessonEnrichmentQueueManager | null = null;

  try {
    const { path: lp, competencies } = makeDraftLearningPath('path-restart', 4, 'active');
    await repoBeforeRestart.saveLearningPath(lp, competencies, []);
    const { computeCurriculumVersionFingerprint } = await import('../lessonEnrichmentQueue');
    const cv = computeCurriculumVersionFingerprint(lp);
    const now = new Date().toISOString();

    // Job 2: abandoned mid-processing on previous server crash (attempt 1 of 3)
    await repoBeforeRestart.upsertLessonEnrichmentJob({
      id: 'enrich-job-path-restart-path-restart-les-2',
      userId: 'user-primary',
      learningPathId: lp.id,
      moduleId: 'path-restart-mod-1',
      lessonId: 'path-restart-les-2',
      lessonTitle: 'Lesson 2',
      curriculumVersion: cv,
      status: 'processing',
      priority: 100,
      attemptCount: 1,
      maxAttempts: 3,
      nextRetryAt: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorCategory: null,
      retryable: true,
      startedAt: now,
      completedAt: null,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
    });

    // Job 3: abandoned mid-processing already at attemptCount === maxAttempts (must transition to failed)
    await repoBeforeRestart.upsertLessonEnrichmentJob({
      id: 'enrich-job-path-restart-path-restart-les-3',
      userId: 'user-primary',
      learningPathId: lp.id,
      moduleId: 'path-restart-mod-1',
      lessonId: 'path-restart-les-3',
      lessonTitle: 'Lesson 3',
      curriculumVersion: cv,
      status: 'processing',
      priority: 99,
      attemptCount: 3,
      maxAttempts: 3,
      nextRetryAt: null,
      lastError: 'Previous crash',
      lastErrorCode: 'UPSTREAM_ERROR',
      lastErrorCategory: 'provider_error',
      retryable: true,
      startedAt: now,
      completedAt: null,
      cancelledAt: null,
      createdAt: now,
      updatedAt: now,
    });

    // New server process repository + queue manager instance reading the persisted db.json
    const repoAfterRestart = new FileLearningRepository(dbFile);
    queueAfterRestart = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      lessonEnrichAiClient: {
        models: {
          generateContent: async () => ({
            text: JSON.stringify(buildValidEnrichedLessonPayload('Lesson 2', 'recovered')),
          }),
        },
      },
    });

    await queueAfterRestart.ensureRecovered('user-primary', repoAfterRestart);

    await waitUntil(async () => {
      const s = await queueAfterRestart!.getPathEnrichmentStatus(
        repoAfterRestart,
        'user-primary',
        lp.id
      );
      return (
        s.lessons['path-restart-les-2'].state === 'ready' &&
        s.lessons['path-restart-les-3'].state === 'failed'
      );
    });

    const jobs = await repoAfterRestart.listLessonEnrichmentJobs({ learningPathId: lp.id });
    const j2 = jobs.find((j) => j.lessonId === 'path-restart-les-2');
    const j3 = jobs.find((j) => j.lessonId === 'path-restart-les-3');
    assert.equal(j2?.status, 'completed');
    assert.equal(j3?.status, 'failed');
  } finally {
    queueAfterRestart?.stop();
    resetInMemoryUsageGuardrailsForTests();
    cleanup();
  }
});

test('Scenario 10: Retry limits, exponential backoff / Retry-After, and permanent vs transient classification', async () => {
  const attemptsByTitle = new Map<string, number>();
  let allowLesson4Success = false;

  await withQueueApiServer(
    async ({ baseUrl, repo }) => {
      const { path: lp, competencies } = makeDraftLearningPath('path-retry', 4, 'draft');
      await repo.saveLearningPath(lp, competencies, []);

      await reqJson(baseUrl, `/paths/${lp.id}`, {
        method: 'PUT',
        body: JSON.stringify({ approve: true }),
      });

      await waitUntil(async () => {
        const s = await reqJson<PathEnrichmentStatusResponse>(
          baseUrl,
          `/paths/${lp.id}/enrichment-status`
        );
        return s.body.counts.processing === 0 && s.body.counts.queued === 0;
      });

      const status = await reqJson<PathEnrichmentStatusResponse>(
        baseUrl,
        `/paths/${lp.id}/enrichment-status`
      );
      // Lesson 2 gets 1 transient 429 rate-limit then succeeds on retry #2
      assert.equal(status.body.lessons['path-retry-les-2'].state, 'ready');
      assert.equal(attemptsByTitle.get('Lesson 2'), 2);

      // Lesson 3 gets permanent INVALID_API_KEY (401): must NOT retry repeatedly at queue level!
      assert.equal(status.body.lessons['path-retry-les-3'].state, 'failed');
      assert.equal(status.body.lessons['path-retry-les-3'].errorCategory, 'provider_error');
      assert.equal(status.body.lessons['path-retry-les-3'].attemptCount, 1);
      assert.equal(attemptsByTitle.get('Lesson 3'), 1);

      // Lesson 4 gets persistent 502 UPSTREAM_ERROR: retries up to maxAttempts=2 then stops cleanly
      assert.equal(status.body.lessons['path-retry-les-4'].state, 'failed');
      assert.equal(status.body.lessons['path-retry-les-4'].errorCategory, 'provider_error');
      assert.equal(status.body.lessons['path-retry-les-4'].attemptCount, 2);

      // Explicit retry endpoint resets failed lesson and succeeds when provider recovers
      allowLesson4Success = true;
      const retryRes = await reqJson<{ status: PathEnrichmentStatusResponse }>(
        baseUrl,
        `/paths/${lp.id}/enrichment-queue/retry`,
        {
          method: 'POST',
          body: JSON.stringify({ moduleId: 'path-retry-mod-1', lessonId: 'path-retry-les-4' }),
        }
      );
      assert.equal(retryRes.status, 200);
      await waitUntil(async () => {
        const s = await reqJson<PathEnrichmentStatusResponse>(
          baseUrl,
          `/paths/${lp.id}/enrichment-status`
        );
        return s.body.lessons['path-retry-les-4'].state === 'ready';
      });
    },
    {
      queueOptions: {
        maxAttempts: 2,
        baseRetryDelayMs: 25,
        maxRetryDelayMs: 60,
        jobSpacingMs: 0,
      },
      aiGenerate: async (params) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          return { candidates: [] };
        }
        const match = /Lesson Title:\s*(.+)/i.exec(String(params.contents ?? ''));
        const title = match?.[1]?.trim() || 'Lesson';
        const n = (attemptsByTitle.get(title) ?? 0) + 1;
        attemptsByTitle.set(title, n);

        if (title === 'Lesson 2' && n === 1) {
          throw new AIProviderError({
            provider: 'openai_compatible',
            statusCode: 429,
            code: 'RATE_LIMITED',
            retryable: true,
            retryAfterMs: 30,
            message: 'Simulated transient 429 rate limit',
          });
        }
        if (title === 'Lesson 3') {
          throw new AIProviderError({
            provider: 'openai_compatible',
            statusCode: 401,
            code: 'INVALID_API_KEY',
            retryable: false,
            message: 'Simulated invalid API key',
          });
        }
        if (title === 'Lesson 4' && !allowLesson4Success) {
          throw new AIProviderError({
            provider: 'openai_compatible',
            statusCode: 502,
            code: 'UPSTREAM_ERROR',
            retryable: true,
            message: 'Simulated upstream error',
          });
        }
        return { text: JSON.stringify(buildValidEnrichedLessonPayload(title)) };
      },
    }
  );
});

test('Scenario 11: Curriculum deletion and curriculum replacement cancel pending jobs and block stale completions', async () => {
  let releaseStaleL2: (() => void) | null = null;
  const staleHold = new Promise<void>((r) => {
    releaseStaleL2 = r;
  });
  let startedResolve: (() => void) | null = null;
  const started = new Promise<void>((r) => {
    startedResolve = r;
  });

  await withQueueApiServer(
    async ({ baseUrl, repo }) => {
      const { path: lp, competencies } = makeDraftLearningPath('path-cancel', 5, 'draft');
      await repo.saveLearningPath(lp, competencies, []);

      await reqJson(baseUrl, `/paths/${lp.id}`, {
        method: 'PUT',
        body: JSON.stringify({ approve: true }),
      });

      await started;

      // Delete curriculum while Lesson 2 is still in-flight!
      const delRes = await reqJson<{ deleted: boolean }>(baseUrl, `/paths/${lp.id}`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      assert.equal(delRes.body.deleted, true);

      // Now let the stale in-flight AI generation resolve
      releaseStaleL2?.();
      await new Promise((r) => setTimeout(r, 60));

      const snap = await repo.getSnapshot();
      assert.equal(snap.learningPaths.some((p) => p.id === lp.id), false);
      const jobs = await repo.listLessonEnrichmentJobs({ learningPathId: lp.id });
      assert.equal(jobs.length, 0);

      // Second check: Curriculum replacement (PATCH/PUT milestones) invalidates stale in-flight job
      const { path: lp2, competencies: c2 } = makeDraftLearningPath('path-replace', 4, 'draft');
      await repo.saveLearningPath(lp2, c2, []);
      await reqJson(baseUrl, `/paths/${lp2.id}`, {
        method: 'PUT',
        body: JSON.stringify({ approve: true }),
      });

      // Wait briefly then update milestone title -> structural version changes -> cancels old pending jobs and queues new version cleanly
      const updatedMilestones = lp2.milestones.map((ms) => ({
        ...ms,
        title: 'Replaced Milestone Title',
      }));
      const updRes = await reqJson<LearningPath & { enrichmentStatus: PathEnrichmentStatusResponse }>(
        baseUrl,
        `/paths/${lp2.id}`,
        {
          method: 'PUT',
          body: JSON.stringify({ milestones: updatedMilestones }),
        }
      );
      assert.equal(updRes.status, 200);

      await waitUntil(async () => {
        const s = await reqJson<PathEnrichmentStatusResponse>(
          baseUrl,
          `/paths/${lp2.id}/enrichment-status`
        );
        return s.body.counts.processing === 0 && s.body.counts.queued === 0;
      });
      const finalJobs = await repo.listLessonEnrichmentJobs({ learningPathId: lp2.id });
      assert.ok(finalJobs.every((j) => j.status === 'completed'));
    },
    {
      aiGenerate: async (params) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          return { candidates: [] };
        }
        const text = String(params.contents ?? '');
        const pathMatch = /Path:\s*[^(]*\(([^)]+)\)/.exec(text);
        const match = /Lesson Title:\s*(.+)/i.exec(text);
        const title = match?.[1]?.trim() || 'Lesson';
        if (text.includes('path-cancel') && title === 'Lesson 2') {
          startedResolve?.();
          await staleHold;
          return { text: JSON.stringify(buildValidEnrichedLessonPayload(title, 'stale')) };
        }
        void pathMatch;
        return { text: JSON.stringify(buildValidEnrichedLessonPayload(title)) };
      },
    }
  );
});

test('Scenario 12: Background enrichment never mutates mastery/evidence/progress and never exposes private assessment fields', async () => {
  const SECRET_MARKERS = ['SECRET_REF_SOL', 'SECRET_SANDBOX_TEST'];
  const FORBIDDEN_KEYS = new Set([
    'referenceSolution',
    'sandboxTestCode',
    'privateTestCases',
    'correctOptionIds',
  ]);

  function findLeaks(obj: unknown, loc = 'root'): string[] {
    const leaks: string[] = [];
    if (typeof obj === 'string') {
      for (const m of SECRET_MARKERS) {
        if (obj.includes(m)) leaks.push(`${loc}: marker ${m}`);
      }
      return leaks;
    }
    if (!obj || typeof obj !== 'object') return leaks;
    if (Array.isArray(obj)) {
      obj.forEach((v, i) => leaks.push(...findLeaks(v, `${loc}[${i}]`)));
      return leaks;
    }
    for (const [k, v] of Object.entries(obj)) {
      if (FORBIDDEN_KEYS.has(k)) leaks.push(`${loc}.${k}`);
      leaks.push(...findLeaks(v, `${loc}.${k}`));
    }
    return leaks;
  }

  await withQueueApiServer(
    async ({ baseUrl, repo }) => {
      const { path: lp, competencies } = makeDraftLearningPath('path-sec', 4, 'draft');
      await repo.saveLearningPath(lp, competencies, []);

      await reqJson(baseUrl, `/paths/${lp.id}`, {
        method: 'PUT',
        body: JSON.stringify({ approve: true }),
      });

      await waitUntil(async () => {
        const s = await reqJson<PathEnrichmentStatusResponse>(
          baseUrl,
          `/paths/${lp.id}/enrichment-status`
        );
        return (
          s.body.lessons['path-sec-les-2'].state === 'ready' &&
          s.body.lessons['path-sec-les-3'].state === 'ready' &&
          s.body.lessons['path-sec-les-4'].state === 'ready'
        );
      });

      const snap = await repo.getSnapshot();
      const comp = snap.competencies.find((c) => c.learningPathId === lp.id);
      assert.equal(comp?.status, 'not_started');
      assert.equal(comp?.confidenceScore, 0);
      assert.equal(comp?.independentDemonstrationsCount, 0);
      assert.equal(snap.competencyEvidence.filter((e) => e.competencyId === comp?.id).length, 0);
      assert.equal(snap.progressRecords.filter((r) => r.learningPathId === lp.id).length, 0);
      assert.equal((snap.knowledgeNodes ?? []).filter((n) => n.learningPathId === lp.id).length, 0);

      // Client-facing endpoints must strip all private solution/test fields
      const ws = await reqJson<WorkspaceSnapshot>(baseUrl, '/workspace');
      const status = await reqJson<PathEnrichmentStatusResponse>(
        baseUrl,
        `/paths/${lp.id}/enrichment-status`
      );
      const enrichRes = await reqJson<Lesson>(baseUrl, '/lessons/enrich', {
        method: 'POST',
        body: JSON.stringify({
          pathId: lp.id,
          moduleId: 'path-sec-mod-1',
          lessonId: 'path-sec-les-2',
        }),
      });
      assert.deepEqual(findLeaks(ws.body, 'GET /workspace'), []);
      assert.deepEqual(findLeaks(status.body, 'GET /enrichment-status'), []);
      assert.deepEqual(findLeaks(enrichRes.body, 'POST /lessons/enrich'), []);
    },
    {
      aiGenerate: async () => ({
        text: JSON.stringify(buildValidEnrichedLessonPayload('Security Check')),
      }),
    }
  );
});

test('Scenario 13: Strict single-object array recovery without weakening Zod AND LessonDocsGrounding capability gating', async () => {
  // 13a. Valid single-object array [{ ... }] succeeds strictly
  const validObj = buildValidEnrichedLessonPayload('Single Array');
  const recovered = await executeWithZodValidation({
    operationName: 'EnrichLessonStructured',
    schema: EnrichedLessonSchema,
    generate: async () => ({ text: JSON.stringify([validObj]) }),
    maxAttempts: 1,
  });
  assert.equal(recovered.motivation, validObj.motivation);

  // 13b. Multi-item array [{...}, {...}] MUST be strictly rejected
  await assert.rejects(
    executeWithZodValidation({
      operationName: 'EnrichLessonStructured',
      schema: EnrichedLessonSchema,
      generate: async () => ({ text: JSON.stringify([validObj, validObj]) }),
      maxAttempts: 1,
    }),
    (err: unknown) => err instanceof Error && err.message.includes('INVALID') || String(err).includes('invalid structured output')
  );

  // 13c. Empty array [] and incomplete single-object array MUST be strictly rejected (Zod NOT weakened)
  await assert.rejects(
    executeWithZodValidation({
      operationName: 'EnrichLessonStructured',
      schema: EnrichedLessonSchema,
      generate: async () => ({ text: '[]' }),
      maxAttempts: 1,
    })
  );
  await assert.rejects(
    executeWithZodValidation({
      operationName: 'EnrichLessonStructured',
      schema: EnrichedLessonSchema,
      generate: async () => ({ text: JSON.stringify([{ motivation: 'Missing required fields' }]) }),
      maxAttempts: 1,
    })
  );

  // 13d. LessonDocsGrounding skipped when provider has webSearchGrounding: false, and invoked when true
  const { path: lp } = makeDraftLearningPath('path-grounding', 2, 'active');
  const mod = lp.milestones[0].modules[0];
  const les = mod.lessons[1];

  let groundingCallsUnsupported = 0;
  const unsupportedClient = {
    capabilities: { webSearchGrounding: false },
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          groundingCallsUnsupported += 1;
          throw new AIProviderError({
            provider: 'openai_compatible',
            statusCode: 400,
            code: 'UNSUPPORTED_CAPABILITY',
            message: 'Must not be called',
          });
        }
        return { text: JSON.stringify(buildValidEnrichedLessonPayload('No Grounding')) };
      },
    },
  };
  await enrichLessonContent({
    learningPath: lp,
    module: mod,
    lesson: les,
    client: unsupportedClient,
  });
  assert.equal(groundingCallsUnsupported, 0, 'Must NEVER invoke LessonDocsGrounding when unsupported');

  // Verify via runWithActiveAIProvider too (real OpenAICompatible-style capabilities)
  let adapterGroundingCalls = 0;
  await runWithActiveAIProvider(
    {
      provider: 'openai_compatible',
      model: 'mock-model',
      getCapabilities: () => ({
        structuredOutputs: true,
        toolCalling: false,
        webSearchGrounding: false,
        imageInputs: false,
        streaming: false,
        reasoning: false,
        reasoningControl: false,
      }),
      testConnection: async () => ({
        ok: true,
        provider: 'openai_compatible',
        model: 'mock-model',
        latencyMs: 1,
        message: 'Connected',
        capabilities: {
          structuredOutputs: true,
          toolCalling: false,
          webSearchGrounding: false,
          imageInputs: false,
          streaming: false,
          reasoning: false,
          reasoningControl: false,
        },
      }),
      generate: async (req) => {
        if (req.enableWebSearch) adapterGroundingCalls += 1;
        return {
          provider: 'openai_compatible',
          model: 'mock-model',
          text: JSON.stringify(buildValidEnrichedLessonPayload('Adapter Capability')),
        };
      },
    },
    async () => {
      await enrichLessonContent({ learningPath: lp, module: mod, lesson: les });
    },
    'user-primary'
  );
  assert.equal(adapterGroundingCalls, 0);

  // And when webSearchGrounding: true, grounding IS invoked sequentially after structured gen!
  let groundingCallsSupported = 0;
  let structuredDone = false;
  let groundingRanAfterStructured = false;
  const supportedClient = {
    capabilities: { webSearchGrounding: true },
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        const cfg = (params.config ?? {}) as { tools?: unknown[] };
        if (Array.isArray(cfg.tools) && cfg.tools.length > 0) {
          groundingCallsSupported += 1;
          groundingRanAfterStructured = structuredDone;
          return {
            candidates: [
              {
                groundingMetadata: {
                  groundingChunks: [
                    { web: { uri: 'https://developer.mozilla.org/en-US/', title: 'MDN Docs' } },
                  ],
                },
              },
            ],
          };
        }
        structuredDone = true;
        return { text: JSON.stringify(buildValidEnrichedLessonPayload('With Grounding')) };
      },
    },
  };
  const enrichedSupported = await enrichLessonContent({
    learningPath: lp,
    module: mod,
    lesson: les,
    client: supportedClient,
  });
  assert.equal(groundingCallsSupported, 1);
  assert.equal(groundingRanAfterStructured, true, 'Grounding must run sequentially after structured gen');
  assert.ok(enrichedSupported.resources.some((r) => r.url === 'https://developer.mozilla.org/en-US/'));
});

test('Single-concurrency (maxConcurrentRequests=1): disables speculative lookahead, safely preempts mid-flight background job via AbortController, and never leaks slots or marks interrupted job completed', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-c1-');
  resetInMemoryUsageGuardrailsForTests();
  const repo = new FileLearningRepository(path.join(dataDir, 'db.json'));
  let queue: LessonEnrichmentQueueManager | null = null;

  try {
    // Part A: At maxConcurrentRequests=1, speculative lookahead MUST stay pending (slot reserved for interactive AI)
    await repo.updateAIUsageQuota({ maxConcurrentRequests: 1 });
    const { path: lp, competencies } = makeDraftLearningPath('path-c1', 4, 'active');
    await repo.saveLearningPath(lp, competencies, []);

    let aiCallsAtLimit1 = 0;
    queue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      lessonEnrichAiClient: {
        models: {
          generateContent: async (params) => {
            const cfg = (params.config ?? {}) as { tools?: unknown[] };
            if (Array.isArray(cfg.tools) && cfg.tools.length > 0) return { candidates: [] };
            aiCallsAtLimit1 += 1;
            return { text: JSON.stringify(buildValidEnrichedLessonPayload('Limit1')) };
          },
        },
      },
    });

    await queue.syncLookaheadForPath(repo, 'user-primary', lp.id);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(aiCallsAtLimit1, 0, 'Speculative background lookahead must NOT consume the sole slot at limit=1');
    const releaseSoloInteractive = await acquireUserAIConcurrencySlotAsync('user-primary', 1, 'interactive');
    assert.equal(getActiveInteractiveRequests('user-primary'), 1);
    assert.equal(getActiveBackgroundRequests('user-primary'), 0);
    releaseSoloInteractive();
    queue.stop();

    // Part B: Mid-flight preemption — start background job at limit=2, drop quota to 1, fire interactive request immediately
    await repo.updateAIUsageQuota({ maxConcurrentRequests: 2 });
    let bgStartedResolve: (() => void) | null = null;
    const bgStarted = new Promise<void>((r) => {
      bgStartedResolve = r;
    });
    let releaseBgAi: (() => void) | null = null;
    const bgHold = new Promise<void>((r) => {
      releaseBgAi = r;
    });

    queue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      lessonEnrichAiClient: {
        models: {
          generateContent: async (params) => {
            const cfg = (params.config ?? {}) as { tools?: unknown[] };
            if (Array.isArray(cfg.tools) && cfg.tools.length > 0) return { candidates: [] };
            bgStartedResolve?.();
            await bgHold;
            return { text: JSON.stringify(buildValidEnrichedLessonPayload('Interrupted')) };
          },
        },
      },
    });

    await queue.syncLookaheadForPath(repo, 'user-primary', lp.id);
    // Keep the event loop referenced while the queue's unref'd wake timer fires.
    let bgStartTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        bgStarted,
        new Promise<never>((_res, rej) => {
          bgStartTimer = setTimeout(
            () => rej(new Error('Timed out waiting for background job to start')),
            5_000
          );
        }),
      ]);
    } finally {
      if (bgStartTimer) clearTimeout(bgStartTimer);
    }
    assert.equal(getActiveBackgroundRequests('user-primary'), 1);

    // Lower concurrency limit to 1 while background job is STILL mid-flight, then request interactive slot immediately
    await repo.updateAIUsageQuota({ maxConcurrentRequests: 1 });
    const t0 = Date.now();
    const releaseIntAfterPreempt = await acquireUserAIConcurrencySlotAsync(
      'user-primary',
      1,
      'interactive',
      { maxWaitMs: 3000 }
    );
    const waitElapsedMs = Date.now() - t0;
    assert.ok(waitElapsedMs < 1500, `Interactive request waited too long (${waitElapsedMs}ms) instead of preempting`);
    assert.equal(getActiveInteractiveRequests('user-primary'), 1);
    assert.equal(getActiveBackgroundRequests('user-primary'), 0, 'Preempted background job MUST release its slot immediately');
    releaseIntAfterPreempt();

    // Even if the orphaned mock AI promise resolves later, the preempted job MUST stay pending (NOT completed, NOT processing)
    (releaseBgAi as (() => void) | null)?.();
    await new Promise((r) => setTimeout(r, 80));

    const jobsAfter = await repo.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: 'path-c1-les-2' });
    assert.equal(jobsAfter[0]?.status, 'pending', 'Preempted job must return to pending, never completed or stuck processing');
    assert.equal(jobsAfter[0]?.attemptCount, 0, 'Preemption must not consume failure retry attempts');

    const snapAfter = await repo.getSnapshot();
    const les2 = snapAfter.learningPaths[0]?.milestones[0].modules[0].lessons.find((l) => l.id === 'path-c1-les-2');
    assert.equal(les2?.generatedByModel, 'outline_pending_expansion', 'Preempted job must NOT mutate lesson content');
    assert.equal(getActiveConcurrentRequests('user-primary'), 0, 'Zero leaked concurrency slots');
  } finally {
    queue?.stop();
    resetInMemoryUsageGuardrailsForTests();
    cleanup();
  }
});

test('Concurrency limits 2 and 4 reserve interactive headroom, run at most 1 background job, and yield immediately to interactive requests', async () => {
  const userId = 'user-conc-limits';
  resetInMemoryUsageGuardrailsForTests(userId);
  try {
    // Limit = 2: background takes 1 slot, leaving 1 slot immediately open for interactive
    const relBg2 = await acquireUserAIConcurrencySlotAsync(userId, 2, 'background');
    assert.equal(getActiveBackgroundRequests(userId), 1);
    // 2nd background call MUST be rejected (max background concurrency = 1)
    assert.throws(() => acquireUserAIConcurrencySlot(userId, 2, 'background'));
    // Interactive slot #1 succeeds immediately without waiting or preempting!
    const relInt2 = await acquireUserAIConcurrencySlotAsync(userId, 2, 'interactive');
    assert.equal(getActiveInteractiveRequests(userId), 1);
    assert.equal(getActiveConcurrentRequests(userId), 2);
    relInt2();
    relBg2();

    // Limit = 4: background takes 1 slot, leaving 3 slots immediately available for interactive bursts
    let preempted = false;
    const relBg4 = await acquireUserAIConcurrencySlotAsync(userId, 4, 'background', {
      onPreempt: () => {
        preempted = true;
      },
    });
    const relInt4a = await acquireUserAIConcurrencySlotAsync(userId, 4, 'interactive');
    const relInt4b = await acquireUserAIConcurrencySlotAsync(userId, 4, 'interactive');
    const relInt4c = await acquireUserAIConcurrencySlotAsync(userId, 4, 'interactive');
    assert.equal(getActiveInteractiveRequests(userId), 3);
    assert.equal(getActiveBackgroundRequests(userId), 1);
    assert.equal(getActiveConcurrentRequests(userId), 4);
    assert.equal(preempted, false, 'When interactive slots are already available, background does not need preemption');
    relInt4a();
    relInt4b();
    relInt4c();
    relBg4();
    assert.equal(getActiveConcurrentRequests(userId), 0);
  } finally {
    resetInMemoryUsageGuardrailsForTests(userId);
  }
});

test('Repository consistency: FileLearningRepository and FirestoreLearningRepository match on duplicate upsert, sorting, cancellation, and path deletion', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-repo-parity-');
  const { FirestoreLearningRepository } = await import('../../../data/firestoreRepository');

  function makeMockFirestore() {
    const store = new Map<string, Record<string, unknown>>();
    const makeDocRef = (docPath: string): any => ({
      path: docPath,
      id: docPath.split('/').pop(),
      get: async () => ({
        exists: store.has(docPath),
        id: docPath.split('/').pop(),
        data: () => (store.has(docPath) ? structuredClone(store.get(docPath)) : undefined),
      }),
      set: async (data: Record<string, unknown>) => {
        store.set(docPath, structuredClone(data));
      },
      delete: async () => {
        store.delete(docPath);
      },
      collection: (name: string) => makeCollection(`${docPath}/${name}`),
    });
    const makeCollection = (colPath: string): any => ({
      doc: (id: string) => makeDocRef(`${colPath}/${id}`),
      get: async () => ({
        docs: Array.from(store.entries())
          .filter(([k]) => k.startsWith(`${colPath}/`) && !k.slice(colPath.length + 1).includes('/'))
          .map(([k, v]) => ({
            exists: true,
            id: k.split('/').pop(),
            ref: makeDocRef(k),
            data: () => structuredClone(v),
          })),
      }),
    });
    return {
      collection: (name: string) => makeCollection(name),
      runTransaction: async <T>(fn: (tx: any) => Promise<T>) =>
        fn({
          get: async (ref: any) => ref.get(),
          set: (ref: any, data: Record<string, unknown>) => {
            store.set(ref.path, structuredClone(data));
          },
          delete: (ref: any) => {
            store.delete(ref.path);
          },
        }),
    };
  }

  try {
    const fileRepo = new FileLearningRepository(path.join(dataDir, 'db.json'), {
      id: 'parity-user',
      email: 'parity@skillforge.local',
      displayName: 'Parity User',
    });
    const fsRepo = new FirestoreLearningRepository(
      'parity-user',
      'parity@skillforge.local',
      'Parity User',
      makeMockFirestore() as never
    );

    const { path: lp, competencies } = makeDraftLearningPath('path-parity', 4, 'active');

    for (const [label, r] of [
      ['File', fileRepo],
      ['Firestore', fsRepo],
    ] as const) {
      await r.saveLearningPath(lp, competencies, []);
      const j1 = await r.upsertLessonEnrichmentJob({
        id: 'job-original-a',
        userId: 'parity-user',
        learningPathId: lp.id,
        moduleId: 'path-parity-mod-1',
        lessonId: 'path-parity-les-2',
        lessonTitle: 'Lesson 2',
        curriculumVersion: 'cv-1',
        status: 'pending',
        priority: 100,
        attemptCount: 0,
        maxAttempts: 3,
        nextRetryAt: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorCategory: null,
        retryable: true,
        startedAt: null,
        completedAt: null,
        cancelledAt: null,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
      // Duplicate upsert for same (learningPathId, lessonId) with new id & createdAt MUST preserve original id & createdAt
      const dup = await r.upsertLessonEnrichmentJob({
        ...j1,
        id: 'job-duplicate-ignored',
        priority: 1000,
        createdAt: '2026-12-12T00:00:00.000Z',
        updatedAt: '2026-12-12T00:00:00.000Z',
      });
      assert.equal(dup.id, 'job-original-a', `${label}: must preserve existing id on conflict`);
      assert.equal(dup.createdAt, '2026-01-01T00:00:00.000Z', `${label}: must preserve createdAt on conflict`);
      assert.equal(dup.priority, 1000, `${label}: must update priority`);

      await r.upsertLessonEnrichmentJob({
        ...j1,
        id: 'job-completed-b',
        lessonId: 'path-parity-les-3',
        lessonTitle: 'Lesson 3',
        status: 'completed',
        priority: 50,
      });
      await r.upsertLessonEnrichmentJob({
        ...j1,
        id: 'job-processing-c',
        lessonId: 'path-parity-les-4',
        lessonTitle: 'Lesson 4',
        status: 'processing',
        priority: 50,
        createdAt: '2026-01-02T00:00:00.000Z',
      });

      const listed = await r.listLessonEnrichmentJobs({ learningPathId: lp.id });
      assert.equal(listed.length, 3, `${label}: must not duplicate rows`);
      assert.equal(listed[0].id, 'job-original-a', `${label}: priority DESC sort`);
      assert.equal(listed[1].id, 'job-completed-b', `${label}: createdAt ASC tie-breaker`);

      const cancelledCount = await r.cancelLessonEnrichmentJobsForPath(lp.id, 'Test cancel');
      assert.equal(cancelledCount, 2, `${label}: only pending & processing cancelled`);
      const afterCancel = await r.listLessonEnrichmentJobs({ learningPathId: lp.id });
      assert.equal(
        afterCancel.find((x) => x.id === 'job-completed-b')?.status,
        'completed',
        `${label}: completed job must remain completed`
      );
      assert.equal(
        afterCancel.find((x) => x.id === 'job-processing-c')?.status,
        'cancelled',
        `${label}: processing job must be cancelled`
      );

      await r.deleteLearningPath(lp.id);
      const afterDelete = await r.listLessonEnrichmentJobs({ learningPathId: lp.id });
      assert.equal(afterDelete.length, 0, `${label}: deleteLearningPath must remove associated jobs`);
    }
  } finally {
    cleanup();
  }
});

test('Regression: BYOK runtime failures (GeminiServiceError & HTTP 504) are never misclassified as PROVIDER_NOT_CONFIGURED', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-byok-err-');
  const userId = 'user-byok-err';
  const repo = new FileLearningRepository(path.join(dataDir, 'db.json'));

  try {
    createUserAIProviderConfig({
      userId,
      provider: 'openai',
      label: 'Mock OpenAI',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test-byok-err-key-1234',
      isActive: true,
    });

    const { path: lp, competencies } = makeDraftLearningPath('path-byok-err', 3, 'active');
    await repo.saveLearningPath(lp, competencies, []);

    // Part A: Provider returns malformed JSON -> executeWithZodValidation throws GeminiServiceError
    // (NOT AIProviderError). Must NOT be caught as PROVIDER_NOT_CONFIGURED.
    const invalidJsonQueue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      baseRetryDelayMs: 50,
      maxAttempts: 2,
      disableAutoWorker: true,
      aiProviderFetch: async () =>
        new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: 'totally not json {{{' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });

    const targetLesson = lp.milestones[0].modules[0].lessons[1];
    await invalidJsonQueue.prioritizeLesson(repo, userId, lp.id, targetLesson.moduleId, targetLesson.id);
    await invalidJsonQueue.drainOnce();

    const afterAttempt1 = (await repo.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: targetLesson.id }))[0];
    assert.ok(afterAttempt1);
    assert.notEqual(afterAttempt1.lastErrorCode, 'PROVIDER_NOT_CONFIGURED');
    assert.equal(afterAttempt1.status, 'failed');
    assert.equal(afterAttempt1.retryable, false);
    assert.equal(afterAttempt1.lastErrorCode, 'INVALID_JSON');
    assert.equal(afterAttempt1.lastErrorCategory, 'invalid_structured_output');
    invalidJsonQueue.stop();

    // Part B: Provider returns HTTP 504 timeout -> stays retryable provider_error, never PROVIDER_NOT_CONFIGURED
    const { path: lp2, competencies: comp2 } = makeDraftLearningPath('path-byok-504', 2, 'active');
    await repo.saveLearningPath(lp2, comp2, []);
    const targetLesson2 = lp2.milestones[0].modules[0].lessons[1];
    const timeoutQueue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      baseRetryDelayMs: 50,
      maxAttempts: 2,
      disableAutoWorker: true,
      aiProviderFetch: async () =>
        new Response(
          JSON.stringify({ error: { message: 'Gateway timeout' } }),
          { status: 504, headers: { 'Content-Type': 'application/json' } }
        ),
    });

    await timeoutQueue.prioritizeLesson(repo, userId, lp2.id, targetLesson2.moduleId, targetLesson2.id);
    await timeoutQueue.drainOnce();

    const after504 = (await repo.listLessonEnrichmentJobs({ learningPathId: lp2.id, lessonId: targetLesson2.id }))[0];
    assert.ok(after504);
    assert.equal(after504.status, 'pending');
    assert.notEqual(after504.lastErrorCode, 'PROVIDER_NOT_CONFIGURED');
    assert.equal(after504.lastErrorCategory, 'provider_error');
    assert.equal(after504.retryable, true);
    timeoutQueue.stop();
  } finally {
    cleanup();
  }
});

test('Audit: exact provider call counts, no retry multiplication, backoff, and config errors in LessonEnrichmentQueueManager', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-audit-');

  const runScenario = async (opts: {
    userId: string;
    pathId: string;
    maxAttempts?: number;
    now?: () => number;
    fetchImpl: typeof fetch;
    corruptProviderFile?: boolean;
  }) => {
    const repo = new FileLearningRepository(path.join(dataDir, `${opts.userId}-db.json`));
    let calls = 0;
    if (opts.corruptProviderFile) {
      const pDir = path.join(dataDir, 'ai-providers');
      fs.mkdirSync(pDir, { recursive: true });
      fs.writeFileSync(path.join(pDir, `${opts.userId}.json`), '{invalid json', 'utf-8');
    } else {
      createUserAIProviderConfig({
        userId: opts.userId,
        provider: 'openai',
        label: 'Audit OpenAI',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test-audit-key-1234',
        isActive: true,
      });
    }

    const { path: lp, competencies } = makeDraftLearningPath(opts.pathId, 2, 'active');
    await repo.saveLearningPath(lp, competencies, []);
    const target = lp.milestones[0].modules[0].lessons[1];

    const queue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 5_000,
      maxAttempts: opts.maxAttempts ?? 2,
      disableAutoWorker: true,
      now: opts.now,
      aiProviderFetch: async (input, init) => {
        calls += 1;
        return opts.fetchImpl(input, init);
      },
    });

    await queue.prioritizeLesson(repo, opts.userId, lp.id, target.moduleId, target.id);
    await queue.drainOnce();
    const job = (await repo.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: target.id }))[0];
    return {
      calls,
      job,
      queue,
      lp,
      target,
      repo,
    };
  };

  try {
    // 1. Valid structured output -> 1 call, completed
    const ok = await runScenario({
      userId: 'audit-ok',
      pathId: 'audit-path-ok',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: JSON.stringify(buildValidEnrichedLessonPayload('Audit Valid')) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(ok.calls, 1, 'Valid output must take exactly 1 provider call');
    assert.equal(ok.job.status, 'completed');
    ok.queue.stop();

    // 2. Malformed JSON -> 2 calls (1 initial + 1 Zod correction), failed non-retryable INVALID_JSON
    const badJson = await runScenario({
      userId: 'audit-json',
      pathId: 'audit-path-json',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: 'not valid json {{{' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(badJson.calls, 2, 'Malformed JSON must take exactly 2 calls (no transport retry multiplication)');
    assert.equal(badJson.job.status, 'failed');
    assert.equal(badJson.job.retryable, false);
    assert.equal(badJson.job.lastErrorCode, 'INVALID_JSON');
    assert.equal(badJson.job.lastErrorCategory, 'invalid_structured_output');
    badJson.queue.stop();

    // 3. Schema validation failure -> 2 calls, failed non-retryable INVALID_AI_OUTPUT
    const badSchema = await runScenario({
      userId: 'audit-schema',
      pathId: 'audit-path-schema',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            model: 'gpt-4o-mini',
            choices: [{ message: { content: JSON.stringify({ motivation: 'Missing required fields' }) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(badSchema.calls, 2, 'Schema failure must take exactly 2 calls');
    assert.equal(badSchema.job.status, 'failed');
    assert.equal(badSchema.job.retryable, false);
    assert.equal(badSchema.job.lastErrorCode, 'INVALID_AI_OUTPUT');
    assert.equal(badSchema.job.lastErrorCategory, 'invalid_structured_output');
    badSchema.queue.stop();

    // 4. Provider timeout (AbortError) -> 1 call per queue attempt; 2 total after maxAttempts=2
    let clock = 1_700_000_000_000;
    const timeoutRes = await runScenario({
      userId: 'audit-timeout',
      pathId: 'audit-path-timeout',
      maxAttempts: 2,
      now: () => clock,
      fetchImpl: async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      },
    });
    assert.equal(timeoutRes.calls, 1, 'Timeout attempt 1 must make exactly 1 provider call (no stacked withGeminiRetry)');
    assert.equal(timeoutRes.job.status, 'pending');
    assert.equal(timeoutRes.job.retryable, true);
    assert.equal(timeoutRes.job.lastErrorCode, 'TIMEOUT');
    assert.equal(timeoutRes.job.lastErrorCategory, 'provider_error');
    assert.ok(timeoutRes.job.nextRetryAt && Date.parse(timeoutRes.job.nextRetryAt) >= clock + 500);
    // Advance past backoff and drain attempt 2
    clock += 1_000;
    await timeoutRes.queue.drainOnce();
    const timeoutAfter2 = (await timeoutRes.repo.listLessonEnrichmentJobs({ learningPathId: timeoutRes.lp.id, lessonId: timeoutRes.target.id }))[0];
    assert.equal(timeoutAfter2.status, 'failed');
    assert.equal(timeoutAfter2.attemptCount, 2);
    assert.equal(timeoutAfter2.lastErrorCode, 'TIMEOUT');
    timeoutRes.queue.stop();

    // Re-verify exact total timeout calls across 2 queue attempts with live counter
    let liveTimeoutCalls = 0;
    let clock2 = 1_700_000_010_000;
    const tRepo = new FileLearningRepository(path.join(dataDir, 'audit-timeout-2-db.json'));
    createUserAIProviderConfig({
      userId: 'audit-timeout-2',
      provider: 'openai',
      label: 'Audit Timeout 2',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test-audit-key-5678',
      isActive: true,
    });
    const { path: lpT, competencies: cT } = makeDraftLearningPath('audit-path-t2', 2, 'active');
    await tRepo.saveLearningPath(lpT, cT, []);
    const targetT = lpT.milestones[0].modules[0].lessons[1];
    const tQueue = new LessonEnrichmentQueueManager({
      jobSpacingMs: 0,
      baseRetryDelayMs: 500,
      maxAttempts: 2,
      disableAutoWorker: true,
      now: () => clock2,
      aiProviderFetch: async () => {
        liveTimeoutCalls += 1;
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      },
    });
    await tQueue.prioritizeLesson(tRepo, 'audit-timeout-2', lpT.id, targetT.moduleId, targetT.id);
    await tQueue.drainOnce();
    assert.equal(liveTimeoutCalls, 1);
    clock2 += 1_000;
    await tQueue.drainOnce();
    assert.equal(liveTimeoutCalls, 2, 'Two queue attempts on timeout must total exactly 2 calls (not 4 or 6)');
    tQueue.stop();

    // 5. HTTP 429 with Retry-After -> 1 call, pending with Retry-After backoff, rate_limit
    const clock429 = 1_700_000_020_000;
    const rl = await runScenario({
      userId: 'audit-429',
      pathId: 'audit-path-429',
      now: () => clock429,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ error: { message: 'Rate limit exceeded' } }),
          { status: 429, headers: { 'Content-Type': 'application/json', 'retry-after': '3' } }
        ),
    });
    assert.equal(rl.calls, 1, 'HTTP 429 must make exactly 1 provider call on attempt 1');
    assert.equal(rl.job.status, 'pending');
    assert.equal(rl.job.retryable, true);
    assert.equal(rl.job.lastErrorCode, 'RATE_LIMITED');
    assert.equal(rl.job.lastErrorCategory, 'rate_limit');
    assert.ok(rl.job.nextRetryAt && Date.parse(rl.job.nextRetryAt) >= clock429 + 3_000);
    rl.queue.stop();

    // 6. HTTP 504 -> 1 call, pending with backoff, provider_error
    const clock504 = 1_700_000_030_000;
    const gw = await runScenario({
      userId: 'audit-504',
      pathId: 'audit-path-504',
      now: () => clock504,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ error: { message: 'Gateway timeout' } }),
          { status: 504, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(gw.calls, 1, 'HTTP 504 must make exactly 1 provider call on attempt 1');
    assert.equal(gw.job.status, 'pending');
    assert.equal(gw.job.retryable, true);
    assert.equal(gw.job.lastErrorCategory, 'provider_error');
    assert.ok(gw.job.nextRetryAt && Date.parse(gw.job.nextRetryAt) >= clock504 + 500);
    gw.queue.stop();

    // 7a. Non-retryable HTTP 401 -> 1 call, failed immediately
    const authFail = await runScenario({
      userId: 'audit-401',
      pathId: 'audit-path-401',
      maxAttempts: 3,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ error: { message: 'Incorrect API key' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(authFail.calls, 1, 'HTTP 401 must make exactly 1 call and stop');
    assert.equal(authFail.job.status, 'failed');
    assert.equal(authFail.job.retryable, false);
    assert.equal(authFail.job.lastErrorCode, 'INVALID_API_KEY');
    assert.equal(authFail.job.lastErrorCategory, 'provider_error');
    authFail.queue.stop();

    // 7b. Corrupted/unresolvable provider config -> 0 calls, failed immediately (non-retryable provider_error)
    const cfgFail = await runScenario({
      userId: 'audit-cfg-corrupt',
      pathId: 'audit-path-cfg-corrupt',
      maxAttempts: 3,
      corruptProviderFile: true,
      fetchImpl: async () => {
        throw new Error('Must never call fetch for corrupt config');
      },
    });
    assert.equal(cfgFail.calls, 0, 'Corrupt config must make 0 provider calls');
    assert.equal(cfgFail.job.status, 'failed');
    assert.equal(cfgFail.job.retryable, false);
    assert.equal(cfgFail.job.lastErrorCode, 'MISSING_API_KEY');
    assert.equal(cfgFail.job.lastErrorCategory, 'provider_error');
    cfgFail.queue.stop();
  } finally {
    cleanup();
  }
});

test('Part C Audit: failed jobs never auto-requeue or reset attempts on navigation, prepared lessons are not re-enriched, and completed jobs survive restart', async () => {
  const { dataDir, cleanup } = createIsolatedTestDataDir('skillforge-queue-partc-');
  const dbPath = path.join(dataDir, 'db.json');
  const userId = 'user-partc';
  const repo1 = new FileLearningRepository(dbPath);

  try {
    const { path: lp, competencies } = makeDraftLearningPath('path-partc', 4, 'active');
    // Lesson 1 is already enriched (prepared); Lessons 2, 3, 4 are outline stubs
    await repo1.saveLearningPath(lp, competencies, []);
    const l1 = lp.milestones[0].modules[0].lessons[0];
    const l2 = lp.milestones[0].modules[0].lessons[1];

    let shouldFailL2 = true;
    const callsByLesson = new Map<string, number>();
    const makeQueue = () =>
      new LessonEnrichmentQueueManager({
        jobSpacingMs: 0,
        baseRetryDelayMs: 25,
        maxAttempts: 1,
        disableAutoWorker: true,
        lessonEnrichAiClient: {
          models: {
            generateContent: async (params) => {
              const cfg = (params.config ?? {}) as { tools?: unknown[] };
              if (Array.isArray(cfg.tools) && cfg.tools.length > 0) return { candidates: [] };
              const title = /Lesson Title:\s*(.+)/i.exec(String(params.contents ?? ''))?.[1]?.trim() || '';
              callsByLesson.set(title, (callsByLesson.get(title) ?? 0) + 1);
              if (title === l2.title && shouldFailL2) {
                throw new AIProviderError({
                  provider: 'openai',
                  statusCode: 502,
                  code: 'UPSTREAM_ERROR',
                  retryable: false,
                  message: 'Permanent test failure',
                });
              }
              return { text: JSON.stringify(buildValidEnrichedLessonPayload(title)) };
            },
          },
        },
      });

    const q1 = makeQueue();
    // Navigating to prepared Lesson 1 must never re-enrich it
    await q1.prioritizeLesson(repo1, userId, lp.id, l1.moduleId, l1.id);
    await q1.drainOnce();
    assert.equal(callsByLesson.get(l1.title) ?? 0, 0, 'Prepared Lesson 1 must never be re-enriched');

    // Lesson 2 fails permanently (attemptCount = 1, status = failed)
    const afterFail = (await repo1.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: l2.id }))[0];
    assert.equal(afterFail.status, 'failed');
    assert.equal(afterFail.attemptCount, 1);

    // Navigating away and revisiting Lesson 2 multiple times must NOT requeue or reset attemptCount
    await q1.syncLookaheadForPath(repo1, userId, lp.id, { anchorLessonId: l1.id });
    await q1.prioritizeLesson(repo1, userId, lp.id, l2.moduleId, l2.id);
    await q1.drainOnce();
    const afterRevisit = (await repo1.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: l2.id }))[0];
    assert.equal(afterRevisit.status, 'failed');
    assert.equal(afterRevisit.attemptCount, 1);
    assert.equal(callsByLesson.get(l2.title), 1);

    // Explicit Retry starts a fresh attempt and completes
    shouldFailL2 = false;
    await q1.retryLesson(repo1, userId, lp.id, l2.moduleId, l2.id);
    await q1.drainOnce();
    const afterRetry = (await repo1.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: l2.id }))[0];
    assert.equal(afterRetry.status, 'completed');
    assert.equal(callsByLesson.get(l2.title), 2);
    q1.stop();

    // Simulate server restart / browser refresh: completed job remains completed/ready
    const repo2 = new FileLearningRepository(dbPath);
    const q2 = makeQueue();
    await q2.ensureRecovered(userId, repo2);
    await q2.drainOnce();
    const statusAfterRestart = await q2.getPathEnrichmentStatus(repo2, userId, lp.id);
    assert.equal(statusAfterRestart.lessons[l2.id].state, 'ready');
    assert.equal(
      (await repo2.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: l2.id }))[0].status,
      'completed'
    );
    q2.stop();
  } finally {
    cleanup();
  }
});
