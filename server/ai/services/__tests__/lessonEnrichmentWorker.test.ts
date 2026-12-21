import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  EffectiveAIUsageLimits,
  LearningPath,
  Lesson,
  LessonEnrichmentJob,
} from '../../../../shared/types';
import { FileLearningRepository } from '../../../data/repository';
import {
  checkSchemaCompatibilityFromMetadata,
  REQUIRED_SCHEMA_CHECKS,
  type ClaimedEnrichmentJob,
  type ClaimNextJobParams,
  type DistributedEnrichmentJobStore,
  type FailJobIfOwnedParams,
  type LeaseIdentityParams,
  type ReleaseJobOnShutdownParams,
  type RenewLeaseParams,
  type RetryJobIfOwnedParams,
  type CancelJobIfOwnedParams,
  type SchemaCompatibilityResult,
} from '../../enrichmentJobStore';
import { WorkerHealthServer } from '../workerHealthServer';
import type {
  AcquireSharedQuotaParams,
  AIQuotaReservationStore,
} from '../../quotaReservationStore';
import { AIProviderError } from '../../providers/errors';
import {
  computeCurriculumVersionFingerprint,
  LessonEnrichmentQueueManager,
} from '../lessonEnrichmentQueue';
import { LessonEnrichmentWorker } from '../lessonEnrichmentWorker';

function makeTempRepo(userId = 'worker-test-user'): {
  dir: string;
  repo: FileLearningRepository;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-worker-test-'));
  const filePath = path.join(dir, 'db.json');
  const repo = new FileLearningRepository(filePath, { id: userId });
  return {
    dir,
    repo,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function makeUnenrichedLesson(id: string, title: string, moduleId = 'mod-default'): Lesson {
  return {
    id,
    moduleId,
    title,
    orderIndex: 0,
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
    motivation: '',
    problemSolved: '',
    relationToPrevious: '',
    conceptualExplanation: '',
    internalMechanics: '',
    whenToUse: '',
    commonMistakes: [],
    practicalApplications: [],
    tradeoffsAndAlternatives: [],
    diagram: { title: 'Flow', nodes: [{ id: 'a', label: 'A', role: 'start' }], edges: [] },
    codeExamples: [],
    practicalDemonstration: '',
    exercises: [],
    summary: '',
    acceptanceCriteria: [`Can explain ${title}.`],
    resources: [],
    generatedByModel: 'outline_pending_expansion',
  };
}

function makeTestPath(id: string, lessons: Lesson[], userId = 'worker-test-user'): LearningPath {
  const modId = `mod-${id}`;
  const normalizedLessons = lessons.map((les, idx) => ({
    ...les,
    moduleId: modId,
    orderIndex: idx,
  }));
  return {
    id,
    userId,
    goalId: 'goal-1',
    title: 'Distributed Worker Test Path',
    subject: 'JavaScript Programming',
    overallObjective: 'Verify distributed enrichment worker.',
    startingProficiency: 'beginner',
    desiredProficiency: 'intermediate',
    suggestedDurationWeeks: 1,
    status: 'active',
    approvedAt: '2026-01-01T00:00:00.000Z',
    prerequisites: [],
    completionCriteria: ['Finish lessons.'],
    milestones: [
      {
        id: `ms-${id}`,
        learningPathId: id,
        title: 'Milestone 1',
        orderIndex: 0,
        estimatedHours: 2,
        outcome: 'Finish lessons.',
        completionCriteria: ['Complete module lessons.'],
        modules: [
          {
            id: modId,
            milestoneId: `ms-${id}`,
            title: 'Module 1',
            rationale: 'Core concepts.',
            orderIndex: 0,
            estimatedMinutes: 30,
            format: 'coding_and_debugging',
            practicalAssignment: {
              id: `${modId}-assign`,
              title: 'Module Assignment',
              scenario: 'Verify helpers cleanly.',
              deliverables: ['formatLabel function'],
              acceptanceCriteria: ['Passes assertions'],
            },
            competencyIds: [],
            lessons: normalizedLessons,
          },
        ],
      },
    ],
    projects: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeValidLessonJson(title: string): string {
  return JSON.stringify({
    motivation: `Real motivation explaining why ${title} matters.`,
    problemSolved: `Solves common errors around ${title}.`,
    relationToPrevious: `Builds on the previous lesson to extend ${title}.`,
    conceptualExplanation: `Here is how ${title} works step by step in JavaScript.`,
    internalMechanics: `1. Parse input.\n2. Apply rule for ${title}.\n3. Return formatted string.`,
    whenToUse: `Use ${title} whenever normalizing incoming values.`,
    commonMistakes: [`Forgetting to trim whitespace inside ${title}.`],
    practicalApplications: [`Validating API fields in ${title}.`],
    tradeoffsAndAlternatives: [
      {
        approach: 'Pure helper function',
        pros: 'Deterministic and easy to unit test',
        cons: 'Caller must handle edge inputs',
        whenToUse: 'Domain formatting helpers',
      },
    ],
    diagram: {
      title: `${title} Flow`,
      nodes: [
        { id: 'n1', label: 'Input', role: 'Raw value' },
        { id: 'n2', label: 'Output', role: 'Formatted value' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'transform' }],
    },
    codeExamples: [
      {
        title: `Helper example for ${title}`,
        language: 'javascript',
        code: 'function sampleHelper(val) {\n  return String(val).trim().toUpperCase();\n}',
        explanation: 'Normalizes whitespace and casing cleanly.',
        engineeringContext: 'JavaScript fundamentals',
      },
    ],
    practicalDemonstration: `Call formatLabel("${title}") to inspect output.`,
    exercises: [
      {
        title: `Practice ${title}`,
        type: 'guided',
        interactionType: 'code_editor',
        prompt: `Write formatLabel(text) for ${title} so it trims spaces and returns uppercase text.`,
        starterCode: 'function formatLabel(text) {\n  // TODO: trim whitespace and return uppercase text\n  return "";\n}\n',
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
    summary: `Key takeaway for ${title}: trim inputs cleanly and test edge cases.`,
    acceptanceCriteria: [`Can implement formatLabel for ${title}`],
  });
}

/**
 * In-memory simulation of PostgreSQL `lesson_enrichment_jobs` with strict
 * lease clocks, atomic single-winner claiming (`FOR UPDATE SKIP LOCKED`),
 * and exact fencing token enforcement.
 */
class InMemoryDistributedJobStore implements DistributedEnrichmentJobStore {
  jobs = new Map<string, LessonEnrichmentJob>();
  nowMs: () => number;
  interactiveUsers = new Set<string>();
  renewCount = 0;

  constructor(nowMs: () => number = () => Date.now()) {
    this.nowMs = nowMs;
  }

  seed(job: LessonEnrichmentJob): void {
    this.jobs.set(job.id, { ...job });
  }

  private isExpired(job: LessonEnrichmentJob): boolean {
    if (job.status !== 'processing' || !job.leaseExpiresAt) return false;
    return Date.parse(job.leaseExpiresAt) <= this.nowMs();
  }

  private isOwnedActive(params: LeaseIdentityParams): LessonEnrichmentJob | null {
    const job = this.jobs.get(params.jobId);
    if (!job) return null;
    if (
      job.status !== 'processing' ||
      job.workerId !== params.workerId ||
      job.leaseToken !== params.leaseToken ||
      !job.leaseExpiresAt ||
      Date.parse(job.leaseExpiresAt) <= this.nowMs()
    ) {
      return null;
    }
    return job;
  }

  schemaCompatibility: SchemaCompatibilityResult = {
    ok: true,
    missingMigrations: [],
    missingItems: [],
  };

  async verifySchemaCompatibility(): Promise<SchemaCompatibilityResult> {
    return this.schemaCompatibility;
  }

  async reclaimExhaustedExpiredLeases(): Promise<number> {
    let count = 0;
    const nowIso = new Date(this.nowMs()).toISOString();
    for (const [id, job] of this.jobs.entries()) {
      if (this.isExpired(job) && job.attemptCount >= job.maxAttempts) {
        this.jobs.set(id, {
          ...job,
          status: 'failed',
          nextRetryAt: null,
          lastError: 'Worker lease expired after maximum enrichment attempts.',
          lastErrorCode: 'LEASE_EXPIRED_MAX_ATTEMPTS',
          lastErrorCategory: 'server_error',
          retryable: false,
          workerId: null,
          lockedAt: null,
          leaseExpiresAt: null,
          heartbeatAt: null,
          leaseToken: null,
          updatedAt: nowIso,
        });
        count += 1;
      }
    }
    return count;
  }

  async claimNextJob(
    params: ClaimNextJobParams
  ): Promise<ClaimedEnrichmentJob | null> {
    await this.reclaimExhaustedExpiredLeases();
    const now = this.nowMs();
    const excluded = new Set(params.excludeUserIds ?? []);

    const activeUsers = new Set<string>();
    for (const j of this.jobs.values()) {
      if (
        j.status === 'processing' &&
        j.leaseExpiresAt &&
        Date.parse(j.leaseExpiresAt) > now
      ) {
        activeUsers.add(j.userId);
      }
    }

    const eligible = Array.from(this.jobs.values()).filter((j) => {
      if (excluded.has(j.userId)) return false;
      if (activeUsers.has(j.userId)) return false;
      if (j.status === 'pending') {
        if (!j.nextRetryAt) return true;
        return Date.parse(j.nextRetryAt) <= now;
      }
      if (this.isExpired(j) && j.attemptCount < j.maxAttempts) {
        return true;
      }
      return false;
    });

    eligible.sort((a, b) => {
      const aInt = this.interactiveUsers.has(a.userId) ? 1 : 0;
      const bInt = this.interactiveUsers.has(b.userId) ? 1 : 0;
      if (aInt !== bInt) return aInt - bInt;
      if (b.priority !== a.priority) return b.priority - a.priority;
      return a.createdAt.localeCompare(b.createdAt);
    });

    const chosen = eligible[0];
    if (!chosen) return null;

    const leaseToken = params.leaseToken || crypto.randomUUID();
    const nowIso = new Date(now).toISOString();
    const expiresIso = new Date(now + params.leaseDurationMs).toISOString();
    const claimed: ClaimedEnrichmentJob = {
      ...chosen,
      status: 'processing',
      workerId: params.workerId,
      leaseToken,
      lockedAt: nowIso,
      heartbeatAt: nowIso,
      leaseExpiresAt: expiresIso,
      attemptCount: chosen.attemptCount + 1,
      nextRetryAt: null,
      startedAt: nowIso,
      updatedAt: nowIso,
    };
    this.jobs.set(chosen.id, claimed);
    return { ...claimed };
  }

  async renewLease(
    params: RenewLeaseParams
  ): Promise<{ renewed: boolean; leaseExpiresAt?: string }> {
    const owned = this.isOwnedActive(params);
    if (!owned) return { renewed: false };
    this.renewCount += 1;
    const now = this.nowMs();
    const expiresIso = new Date(now + params.leaseDurationMs).toISOString();
    this.jobs.set(owned.id, {
      ...owned,
      heartbeatAt: new Date(now).toISOString(),
      leaseExpiresAt: expiresIso,
      updatedAt: new Date(now).toISOString(),
    });
    return { renewed: true, leaseExpiresAt: expiresIso };
  }

  async verifyLeaseOwnership(params: LeaseIdentityParams): Promise<boolean> {
    return Boolean(this.isOwnedActive(params));
  }

  async completeJobIfOwned(params: LeaseIdentityParams): Promise<boolean> {
    const owned = this.isOwnedActive(params);
    if (!owned) return false;
    const nowIso = new Date(this.nowMs()).toISOString();
    this.jobs.set(owned.id, {
      ...owned,
      status: 'completed',
      nextRetryAt: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorCategory: null,
      retryable: false,
      completedAt: nowIso,
      workerId: null,
      lockedAt: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      leaseToken: null,
      forceRefresh: false,
      updatedAt: nowIso,
    });
    return true;
  }

  async retryJobIfOwned(params: RetryJobIfOwnedParams): Promise<boolean> {
    const owned = this.isOwnedActive(params);
    if (!owned) return false;
    const now = this.nowMs();
    this.jobs.set(owned.id, {
      ...owned,
      status: 'pending',
      attemptCount: params.preserveAttemptCount
        ? Math.max(0, owned.attemptCount - 1)
        : owned.attemptCount,
      nextRetryAt: new Date(now + params.backoffMs).toISOString(),
      lastError: params.error,
      lastErrorCode: params.errorCode,
      lastErrorCategory: params.errorCategory,
      retryable: true,
      workerId: null,
      lockedAt: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      leaseToken: null,
      updatedAt: new Date(now).toISOString(),
    });
    return true;
  }

  async failJobIfOwned(params: FailJobIfOwnedParams): Promise<boolean> {
    const owned = this.isOwnedActive(params);
    if (!owned) return false;
    const nowIso = new Date(this.nowMs()).toISOString();
    this.jobs.set(owned.id, {
      ...owned,
      status: 'failed',
      nextRetryAt: null,
      lastError: params.error,
      lastErrorCode: params.errorCode,
      lastErrorCategory: params.errorCategory,
      retryable: false,
      workerId: null,
      lockedAt: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      leaseToken: null,
      forceRefresh: false,
      updatedAt: nowIso,
    });
    return true;
  }

  async cancelJobIfOwned(params: CancelJobIfOwnedParams): Promise<boolean> {
    const owned = this.isOwnedActive(params);
    if (!owned) return false;
    const nowIso = new Date(this.nowMs()).toISOString();
    this.jobs.set(owned.id, {
      ...owned,
      status: 'cancelled',
      nextRetryAt: null,
      lastError: params.reason,
      cancelledAt: nowIso,
      workerId: null,
      lockedAt: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      leaseToken: null,
      forceRefresh: false,
      updatedAt: nowIso,
    });
    return true;
  }

  async releaseJobOnShutdownIfOwned(
    params: ReleaseJobOnShutdownParams
  ): Promise<boolean> {
    const owned = this.isOwnedActive(params);
    if (!owned) return false;
    const nowIso = new Date(this.nowMs()).toISOString();
    this.jobs.set(owned.id, {
      ...owned,
      status: 'pending',
      attemptCount: Math.max(0, owned.attemptCount - 1),
      nextRetryAt: null,
      lastError: params.reason ?? 'Shutdown release',
      retryable: true,
      workerId: null,
      lockedAt: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      leaseToken: null,
      updatedAt: nowIso,
    });
    return true;
  }
}

class InMemorySharedQuotaStore implements AIQuotaReservationStore {
  rows = new Map<
    string,
    {
      userId: string;
      fundingSource: 'platform' | 'byok';
      priority: 'interactive' | 'background';
      expiresAt: number;
    }
  >();
  dailyUsed = new Map<string, number>();
  nowMs: () => number;

  constructor(nowMs: () => number = () => Date.now()) {
    this.nowMs = nowMs;
  }

  private prune(userId: string): void {
    const now = this.nowMs();
    for (const [id, row] of this.rows.entries()) {
      if (row.userId === userId && row.expiresAt <= now) {
        this.rows.delete(id);
      }
    }
  }

  async acquire(params: AcquireSharedQuotaParams): Promise<() => Promise<void>> {
    this.prune(params.userId);
    const active = Array.from(this.rows.values()).filter(
      (r) => r.userId === params.userId
    );
    const activeInt = active.filter((r) => r.priority === 'interactive').length;
    const activeBg = active.filter((r) => r.priority === 'background').length;
    const total = activeInt + activeBg;

    if (params.priority === 'background') {
      if (
        params.effectiveLimits.maxConcurrentRequests < 2 ||
        activeInt > 0 ||
        activeBg >= 1 ||
        total + 1 >= params.effectiveLimits.maxConcurrentRequests
      ) {
        throw new AIProviderError({
          statusCode: 429,
          code: 'CONCURRENT_LIMIT_REACHED',
          retryable: true,
          message: 'Background yielded to interactive capacity.',
        });
      }
    } else if (total >= params.effectiveLimits.maxConcurrentRequests) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'CONCURRENT_LIMIT_REACHED',
        retryable: true,
        message: 'Concurrent limit reached.',
      });
    }

    const used = this.dailyUsed.get(params.userId) ?? 0;
    const reservedSameFunding = active.filter(
      (r) => r.fundingSource === params.fundingSource
    ).length;
    if (used + reservedSameFunding >= params.effectiveLimits.dailyRequestLimit) {
      throw new AIProviderError({
        statusCode: 429,
        code: 'QUOTA_EXCEEDED',
        retryable: false,
        message: 'Daily quota exceeded across instances.',
      });
    }

    const id = `r-${crypto.randomUUID()}`;
    this.rows.set(id, {
      userId: params.userId,
      fundingSource: params.fundingSource,
      priority: params.priority,
      expiresAt: this.nowMs() + (params.ttlMs ?? 60_000),
    });

    return async () => {
      this.rows.delete(id);
    };
  }

  async getActiveCount(userId: string): Promise<number> {
    this.prune(userId);
    return Array.from(this.rows.values()).filter((r) => r.userId === userId)
      .length;
  }

  async hasActiveInteractive(userId: string): Promise<boolean> {
    this.prune(userId);
    return Array.from(this.rows.values()).some(
      (r) => r.userId === userId && r.priority === 'interactive'
    );
  }
}

test('two concurrent workers racing for one job claim atomically with zero duplicate enrichment', async () => {
  const { repo, cleanup } = makeTempRepo('race-user');
  try {
    const lesson = makeUnenrichedLesson('les-1', 'Asyncio Basics');
    const lp = makeTestPath('path-1', [lesson]);
    await repo.saveLearningPath(lp, [], []);
    const cv = computeCurriculumVersionFingerprint(lp);

    const store = new InMemoryDistributedJobStore();
    store.seed({
      id: 'job-race-1',
      userId: 'race-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      curriculumVersion: cv,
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
      forceRefresh: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });

    let enrichCalls = 0;
    const client = {
      models: {
        generateContent: async (req?: { contents?: string }) => {
          const promptText = String(req?.contents ?? '');
          if (promptText.includes('Find official documentation')) {
            return { text: 'Docs summary.' };
          }
          enrichCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return { text: makeValidLessonJson(lesson.title) };
        },
      },
    };
    const quota = new InMemorySharedQuotaStore();

    const w1 = new LessonEnrichmentWorker({
      workerId: 'w-1',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: quota,
      lessonEnrichAiClient: client,
      jobSpacingMs: 0,
    });
    const w2 = new LessonEnrichmentWorker({
      workerId: 'w-2',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: quota,
      lessonEnrichAiClient: client,
      jobSpacingMs: 0,
    });

    const [r1, r2] = await Promise.all([w1.runOnce(), w2.runOnce()]);
    assert.equal(Number(r1) + Number(r2), 1);
    assert.equal(w1.getStats().claimedCount + w2.getStats().claimedCount, 1);
    assert.equal(enrichCalls, 1);
    assert.equal(
      store.jobs.get('job-race-1')?.status,
      'completed',
      JSON.stringify(store.jobs.get('job-race-1'))
    );
  } finally {
    cleanup();
  }
});

test('lease heartbeat renews ownership during slow job, expired lease recovers, and exhausted lease fails', async () => {
  let clock = 1_000_000;
  const store = new InMemoryDistributedJobStore(() => clock);
  const { repo, cleanup } = makeTempRepo('lease-user');
  try {
    const lesson = makeUnenrichedLesson('les-2', 'Lease Recovery');
    const lp = makeTestPath('path-2', [lesson]);
    await repo.saveLearningPath(lp, [], []);
    const cv = computeCurriculumVersionFingerprint(lp);

    store.seed({
      id: 'job-lease',
      userId: 'lease-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      curriculumVersion: cv,
      status: 'pending',
      priority: 100,
      attemptCount: 0,
      maxAttempts: 2,
      nextRetryAt: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorCategory: null,
      retryable: true,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      forceRefresh: false,
      createdAt: new Date(clock).toISOString(),
      updatedAt: new Date(clock).toISOString(),
    });

    // Simulate Worker A claiming and crashing (no completion, clock advances past lease)
    const claimA = await store.claimNextJob({
      workerId: 'w-crash',
      leaseDurationMs: 5_000,
    });
    assert.ok(claimA);
    assert.equal(claimA.attemptCount, 1);

    clock += 6_000; // lease expired!

    // Worker B reclaims and completes cleanly
    const workerB = new LessonEnrichmentWorker({
      workerId: 'w-recover',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: new InMemorySharedQuotaStore(() => clock),
      lessonEnrichAiClient: {
        models: {
          generateContent: async () => {
            await new Promise((r) => setTimeout(r, 90));
            return { text: makeValidLessonJson(lesson.title) };
          },
        },
      },
      leaseDurationMs: 10_000,
      heartbeatIntervalMs: 25,
      now: () => clock,
      jobSpacingMs: 0,
    });
    assert.equal(await workerB.runOnce(), true);
    assert.ok(store.renewCount >= 1, `Expected lease heartbeat renewal to fire, got renewCount=${store.renewCount}`);
    assert.equal(
      store.jobs.get('job-lease')?.status,
      'completed',
      JSON.stringify(store.jobs.get('job-lease'))
    );

    // Exhausted expired lease transitions to failed with LEASE_EXPIRED_MAX_ATTEMPTS
    store.seed({
      id: 'job-exhausted',
      userId: 'lease-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: 'les-ex',
      lessonTitle: 'Exhausted',
      curriculumVersion: cv,
      status: 'processing',
      priority: 100,
      attemptCount: 2,
      maxAttempts: 2,
      nextRetryAt: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorCategory: null,
      retryable: true,
      workerId: 'w-dead',
      leaseToken: 'tok-dead',
      lockedAt: new Date(clock - 10_000).toISOString(),
      heartbeatAt: new Date(clock - 10_000).toISOString(),
      leaseExpiresAt: new Date(clock - 1_000).toISOString(),
      startedAt: new Date(clock - 10_000).toISOString(),
      completedAt: null,
      cancelledAt: null,
      createdAt: new Date(clock - 20_000).toISOString(),
      updatedAt: new Date(clock - 10_000).toISOString(),
    });
    const reclaimed = await store.reclaimExhaustedExpiredLeases();
    assert.equal(reclaimed, 1);
    const exhausted = store.jobs.get('job-exhausted')!;
    assert.equal(exhausted.status, 'failed');
    assert.equal(exhausted.lastErrorCode, 'LEASE_EXPIRED_MAX_ATTEMPTS');
    assert.equal(exhausted.retryable, false);
  } finally {
    cleanup();
  }
});

test('lost-lease fencing prevents stale worker from overwriting lesson or marking job completed', async () => {
  let clock = 2_000_000;
  const store = new InMemoryDistributedJobStore(() => clock);
  const { repo, cleanup } = makeTempRepo('fence-user');
  try {
    const lesson = makeUnenrichedLesson('les-fence', 'Fencing Token Safety');
    const lp = makeTestPath('path-fence', [lesson]);
    await repo.saveLearningPath(lp, [], []);
    const cv = computeCurriculumVersionFingerprint(lp);

    store.seed({
      id: 'job-fence',
      userId: 'fence-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      curriculumVersion: cv,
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
      forceRefresh: false,
      createdAt: new Date(clock).toISOString(),
      updatedAt: new Date(clock).toISOString(),
    });

    const staleWorker = new LessonEnrichmentWorker({
      workerId: 'w-stale',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: new InMemorySharedQuotaStore(() => clock),
      lessonEnrichAiClient: {
        models: {
          generateContent: async () => {
            // Simulate lease expiration + Worker B taking over mid-flight
            clock += 20_000;
            const takeOver = await store.claimNextJob({
              workerId: 'w-new-owner',
              leaseDurationMs: 30_000,
            });
            assert.equal(takeOver?.workerId, 'w-new-owner');
            return { text: makeValidLessonJson('STALE WRITE') };
          },
        },
      },
      leaseDurationMs: 5_000,
      heartbeatIntervalMs: 5_000,
      now: () => clock,
      jobSpacingMs: 0,
    });

    await staleWorker.runOnce();
    assert.equal(staleWorker.getStats().leaseLostCount, 1);
    assert.equal(staleWorker.getStats().completedCount, 0);

    // Lesson must NOT be overwritten by stale worker, and job stays owned by w-new-owner
    const snap = await repo.getSnapshot();
    const persistedLesson = snap.learningPaths[0].milestones[0].modules[0].lessons[0];
    assert.equal(persistedLesson.generatedByModel, 'outline_pending_expansion');
    assert.equal(store.jobs.get('job-fence')?.workerId, 'w-new-owner');
    assert.equal(store.jobs.get('job-fence')?.status, 'processing');
  } finally {
    cleanup();
  }
});

test('graceful shutdown releases slow active job back to pending without losing retry attempt', async () => {
  const store = new InMemoryDistributedJobStore();
  const { repo, cleanup } = makeTempRepo('shutdown-user');
  try {
    const lesson = makeUnenrichedLesson('les-sd', 'Graceful Shutdown');
    const lp = makeTestPath('path-sd', [lesson]);
    await repo.saveLearningPath(lp, [], []);
    const cv = computeCurriculumVersionFingerprint(lp);

    store.seed({
      id: 'job-sd',
      userId: 'shutdown-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      curriculumVersion: cv,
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
      forceRefresh: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    let startedResolve!: () => void;
    const started = new Promise<void>((r) => (startedResolve = r));

    const worker = new LessonEnrichmentWorker({
      workerId: 'w-sd',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: new InMemorySharedQuotaStore(),
      lessonEnrichAiClient: {
        models: {
          generateContent: async () => {
            startedResolve();
            await new Promise((r) => setTimeout(r, 2_000));
            return { text: makeValidLessonJson(lesson.title) };
          },
        },
      },
      pollIntervalMs: 30,
      shutdownTimeoutMs: 120,
      jobSpacingMs: 0,
    });

    worker.start();
    // Keep the event loop referenced while the worker's unref'd poll timer fires.
    let startTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        started,
        new Promise<never>((_res, rej) => {
          startTimer = setTimeout(
            () => rej(new Error('Timed out waiting for worker job to start')),
            5_000
          );
        }),
      ]);
    } finally {
      if (startTimer) clearTimeout(startTimer);
    }
    await worker.stop({ graceful: true });

    const job = store.jobs.get('job-sd')!;
    assert.equal(job.status, 'pending');
    assert.equal(job.attemptCount, 0);
    assert.equal(job.workerId, null);
    assert.ok(worker.getStats().releasedOnShutdownCount >= 1);
  } finally {
    cleanup();
  }
});

test('retryable error reschedules with backoff while non-retryable error marks job failed immediately', async () => {
  const store = new InMemoryDistributedJobStore();
  const { repo, cleanup } = makeTempRepo('retry-user');
  try {
    const lesRetry = makeUnenrichedLesson('les-r', 'Transient Error');
    const lesPerm = makeUnenrichedLesson('les-p', 'Permanent Error');
    const lp = makeTestPath('path-r', [lesRetry, lesPerm]);
    await repo.saveLearningPath(lp, [], []);
    const cv = computeCurriculumVersionFingerprint(lp);

    store.seed({
      id: 'job-r',
      userId: 'retry-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesRetry.id,
      lessonTitle: lesRetry.title,
      curriculumVersion: cv,
      status: 'pending',
      priority: 200,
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
    store.seed({
      id: 'job-p',
      userId: 'retry-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesPerm.id,
      lessonTitle: lesPerm.title,
      curriculumVersion: cv,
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
      createdAt: '2026-01-01T00:00:01.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z',
    });

    let call = 0;
    const worker = new LessonEnrichmentWorker({
      workerId: 'w-err',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: new InMemorySharedQuotaStore(),
      lessonEnrichAiClient: {
        models: {
          generateContent: async () => {
            call += 1;
            if (call === 1) {
              throw new AIProviderError({
                statusCode: 504,
                code: 'TIMEOUT',
                retryable: true,
                message: 'Upstream timed out.',
              });
            }
            throw new AIProviderError({
              statusCode: 401,
              code: 'INVALID_API_KEY',
              retryable: false,
              message: 'Invalid API key.',
            });
          },
        },
      },
      baseRetryDelayMs: 5_000,
      jobSpacingMs: 0,
    });

    await worker.runOnce();
    const rJob = store.jobs.get('job-r')!;
    assert.equal(rJob.status, 'pending');
    assert.equal(rJob.attemptCount, 1);
    assert.ok(rJob.nextRetryAt);

    await worker.runOnce();
    const pJob = store.jobs.get('job-p')!;
    assert.equal(pJob.status, 'failed');
    assert.equal(pJob.retryable, false);
    assert.equal(pJob.lastErrorCode, 'INVALID_API_KEY');
    assert.equal(call, 2);
  } finally {
    cleanup();
  }
});

test('shared quota reservation store coordinates interactive API vs background worker and enforces cross-user isolation', async () => {
  let clock = 5_000_000;
  const quota = new InMemorySharedQuotaStore(() => clock);
  const limits: EffectiveAIUsageLimits = {
    fundingSource: 'platform',
    dailyRequestLimit: 2,
    dailyTokenLimit: 100_000,
    dailyEstimatedCostLimitUsd: 1,
    maxConcurrentRequests: 2,
    connectionTestsPerMinute: 6,
    byokDailyRequestCeiling: 100,
  };

  // Interactive API request holds slot for user-a
  const releaseApi = await quota.acquire({
    userId: 'user-a',
    fundingSource: 'platform',
    effectiveLimits: limits,
    priority: 'interactive',
  });
  assert.equal(await quota.hasActiveInteractive('user-a'), true);

  // Worker background job for user-a yields cleanly
  await assert.rejects(
    () =>
      quota.acquire({
        userId: 'user-a',
        fundingSource: 'platform',
        effectiveLimits: limits,
        priority: 'background',
      }),
    (err: unknown) => err instanceof AIProviderError && err.code === 'CONCURRENT_LIMIT_REACHED'
  );

  // User-b is completely isolated and unaffected
  const releaseB = await quota.acquire({
    userId: 'user-b',
    fundingSource: 'platform',
    effectiveLimits: { ...limits, maxConcurrentRequests: 3 },
    priority: 'background',
  });
  assert.equal(await quota.getActiveCount('user-b'), 1);

  // Expired reservation from a crashed process is reclaimed automatically
  clock += 65_000;
  assert.equal(await quota.getActiveCount('user-a'), 0);
  await releaseApi();
  await releaseB();
});

test('curriculum version change mid-processing cancels stale job without saving old content', async () => {
  const store = new InMemoryDistributedJobStore();
  const { repo, cleanup } = makeTempRepo('cv-user');
  try {
    const lesson = makeUnenrichedLesson('les-cv', 'Original Title');
    const lp = makeTestPath('path-cv', [lesson]);
    await repo.saveLearningPath(lp, [], []);
    const oldCv = computeCurriculumVersionFingerprint(lp);

    store.seed({
      id: 'job-cv',
      userId: 'cv-user',
      learningPathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      curriculumVersion: oldCv,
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

    const worker = new LessonEnrichmentWorker({
      workerId: 'w-cv',
      jobStore: store,
      repoFactory: () => repo,
      quotaReservationStore: new InMemorySharedQuotaStore(),
      lessonEnrichAiClient: {
        models: {
          generateContent: async () => {
            // Mutate curriculum title mid-flight
            await repo.saveLearningPath({ ...lp, title: 'Updated Curriculum Title' }, [], []);
            return { text: makeValidLessonJson(lesson.title) };
          },
        },
      },
      jobSpacingMs: 0,
    });

    await worker.runOnce();
    assert.equal(
      store.jobs.get('job-cv')?.status,
      'cancelled',
      JSON.stringify(store.jobs.get('job-cv'))
    );
    const snap = await repo.getSnapshot();
    assert.equal(
      snap.learningPaths[0].milestones[0].modules[0].lessons[0].generatedByModel,
      'outline_pending_expansion'
    );
  } finally {
    cleanup();
  }
});

test('externalWorkerMode API queue does not run embedded worker and resolves when worker finishes', async () => {
  const { repo, cleanup } = makeTempRepo('ext-user');
  try {
    const lesson = makeUnenrichedLesson('les-ext', 'External Worker Lesson');
    const lp = makeTestPath('path-ext', [lesson]);
    await repo.saveLearningPath(lp, [], []);

    const apiQueue = new LessonEnrichmentQueueManager({
      externalWorkerMode: true,
      externalPollIntervalMs: 30,
      externalAwaitTimeoutMs: 2_000,
    });
    assert.equal(apiQueue.isExternalWorkerMode(), true);

    const awaitPromise = apiQueue.enqueueAndAwaitLesson({
      repo,
      userId: 'ext-user',
      pathId: lp.id,
      moduleId: lp.milestones[0].modules[0].id,
      lessonId: lesson.id,
    });

    // Simulate separate worker process picking up job and completing it in repo
    setTimeout(() => {
      void (async () => {
        const jobs = await repo.listLessonEnrichmentJobs({
          learningPathId: lp.id,
          lessonId: lesson.id,
        });
        assert.equal(jobs.length, 1);
        assert.equal(jobs[0].priority, 1_000);
        const enriched = {
          ...lesson,
          summary: 'Enriched by standalone worker!',
          generatedByModel: 'mock-worker-model',
        };
        await repo.saveGeneratedLesson(
          lp.id,
          lp.milestones[0].modules[0].id,
          lesson.id,
          enriched
        );
        await repo.updateLessonEnrichmentJob(jobs[0].id, (cur) => ({
          ...cur,
          status: 'completed',
          completedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }));
      })();
    }, 60);

    const result = await awaitPromise;
    assert.equal(result.generatedByModel, 'mock-worker-model');
    assert.equal(result.summary, 'Enriched by standalone worker!');
  } finally {
    cleanup();
  }
});

test('externalWorkerMode fails closed in production when PostgreSQL is not configured', async () => {
  const { repo, cleanup } = makeTempRepo('prod-fc-user');
  const prevNodeEnv = process.env.NODE_ENV;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevHost = process.env.SQL_HOST;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.DATABASE_URL;
    delete process.env.SQL_HOST;
    const lp = makeTestPath('path-fc', [
      makeUnenrichedLesson('les-fc', 'Fail Closed Lesson'),
    ]);
    await repo.saveLearningPath(lp, [], []);

    const apiQueue = new LessonEnrichmentQueueManager({
      externalWorkerMode: true,
    });
    await assert.rejects(
      () => apiQueue.syncLookaheadForPath(repo, 'prod-fc-user', lp.id),
      (err: unknown) =>
        err instanceof AIProviderError &&
        err.statusCode === 503 &&
        err.code === 'ENRICHMENT_QUEUE_UNAVAILABLE'
    );
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    if (prevHost === undefined) delete process.env.SQL_HOST;
    else process.env.SQL_HOST = prevHost;
    cleanup();
  }
});

test('worker verifies migrations 0011 and 0012 compatibility before accepting jobs', async () => {
  const fullMetadata = new Map<string, Set<string>>();
  for (const check of REQUIRED_SCHEMA_CHECKS) {
    fullMetadata.set(check.table, new Set(check.columns));
  }
  assert.deepEqual(checkSchemaCompatibilityFromMetadata(fullMetadata), {
    ok: true,
    missingMigrations: [],
    missingItems: [],
  });

  // Missing 0011 table and 0012 lease columns
  const partialMetadata = new Map<string, Set<string>>(fullMetadata);
  partialMetadata.delete('user_ai_providers');
  partialMetadata.set('lesson_enrichment_jobs', new Set(['worker_id']));
  const missing = checkSchemaCompatibilityFromMetadata(partialMetadata);
  assert.equal(missing.ok, false);
  assert.ok(missing.missingMigrations.includes('0011_ai_provider_storage.sql'));
  assert.ok(
    missing.missingMigrations.includes(
      '0012_distributed_enrichment_and_quota_reservations.sql'
    )
  );
  assert.ok(missing.missingItems.includes('table user_ai_providers'));
  assert.ok(
    missing.missingItems.includes('column lesson_enrichment_jobs.lease_token')
  );

  // Missing ai_usage_reservations table only
  const missing0012 = new Map<string, Set<string>>(fullMetadata);
  missing0012.delete('ai_usage_reservations');
  const store = new InMemoryDistributedJobStore();
  store.schemaCompatibility = checkSchemaCompatibilityFromMetadata(missing0012);
  const { repo, cleanup } = makeTempRepo('compat-user');
  try {
    const worker = new LessonEnrichmentWorker({
      workerId: 'w-compat',
      jobStore: store,
      repoFactory: () => repo,
    });
    await assert.rejects(
      () => worker.verifySchemaCompatibility(),
      /0012_distributed_enrichment_and_quota_reservations\.sql/
    );
  } finally {
    cleanup();
  }
});

test('WorkerHealthServer exposes /healthz and /readyz transitions through starting, ready, stopping, and unhealthy', async () => {
  let dbReady = true;
  const server = new WorkerHealthServer({
    port: 0,
    host: '127.0.0.1',
    workerId: 'w-health-test',
    checkReady: async () => dbReady,
  });

  await server.start();
  const addr = server.getAddress();
  assert.ok(addr);
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // starting: alive (200), not ready (503)
    const hStart = await fetch(`${baseUrl}/healthz`);
    const rStart = await fetch(`${baseUrl}/readyz`);
    assert.equal(hStart.status, 200);
    assert.equal(rStart.status, 503);
    assert.equal(((await rStart.json()) as { state: string }).state, 'starting');

    // ready: alive (200), ready (200)
    server.setState('ready');
    const rReady = await fetch(`${baseUrl}/readyz`);
    assert.equal(rReady.status, 200);
    assert.equal(((await rReady.json()) as { ready: boolean }).ready, true);

    // DB probe failure while ready flips /readyz to 503
    dbReady = false;
    const rDbDown = await fetch(`${baseUrl}/readyz`);
    assert.equal(rDbDown.status, 503);
    dbReady = true;

    // stopping: alive (200), not ready (503)
    server.setState('stopping');
    const hStop = await fetch(`${baseUrl}/healthz`);
    const rStop = await fetch(`${baseUrl}/readyz`);
    assert.equal(hStop.status, 200);
    assert.equal(rStop.status, 503);

    // unhealthy: /healthz and /readyz both 503
    server.setState('unhealthy');
    assert.equal((await fetch(`${baseUrl}/healthz`)).status, 503);
    assert.equal((await fetch(`${baseUrl}/readyz`)).status, 503);
  } finally {
    await server.close();
  }
});
