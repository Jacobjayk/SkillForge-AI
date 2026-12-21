/**
 * Sequential background lesson enrichment queue manager.
 *
 * IMPORTANT — Multi-Instance Deployment Limitation:
 * The worker lock (`draining`), active-job tracking (`activeExecution`),
 * and per-user AI concurrency arbitration (`usageGuardrails.ts`) are
 * **process-local** to a single Node.js instance. Production deployments MUST
 * run a single Node instance until distributed job claiming
 * (e.g. PostgreSQL `SELECT ... FOR UPDATE SKIP LOCKED` + lease heartbeats) is added.
 */
import { createHash } from 'node:crypto';
import type {
  EnrichmentErrorCategory,
  LearningPath,
  Lesson,
  LessonEnrichmentJob,
  LessonEnrichmentStatusItem,
  LessonPreparationState,
  Module,
  PathEnrichmentStatusResponse,
} from '../../../shared/types';
import type { LearningRepository } from '../../data/repository';
import { enrichLessonContent } from './lessonService';
import { isPostgresConfigured } from '../../../src/db/index.ts';
import { isProductionEnvironment } from '../../middleware/auth';
import { AIProviderError, classifyEnrichmentError } from '../providers/errors';
export { classifyEnrichmentError };
import {
  getActiveAIProvider,
  getActiveAIUsageHooks,
  runWithActiveAIError,
  runWithActiveAIProvider,
  runWithActiveUsageHooks,
  type ActiveAIUsageHooks,
} from '../runtimeContext';
import {
  acquireGuardedAIExecutionSlot,
  assertDailyQuotaAvailable,
  getProviderRateLimitRemainingMs,
  getUtcDayStartIso,
  isInteractiveAIActive,
  recordProviderRateLimitBackoff,
  resolveEffectiveAIUsageLimits,
  resolvePlatformAIUsageLimits,
} from '../usageGuardrails';
import {
  resolveFallbackConfigsForTaskAsync,
  resolveProviderConfigForTaskAsync,
} from '../providerStore';
import type { AIProviderRepository } from '../providerRepository';
import { createProviderAdapter } from '../providers/registry';
import type { AIProviderAdapter } from '../providers/types';
import { FallbackChainAdapter } from '../fallbackChain';
import type { GeminiClientLike } from '../validation';

export const DEFAULT_ENRICHMENT_LOOKAHEAD = 3;
export const DEFAULT_JOB_SPACING_MS = 1_200;
export const DEFAULT_RETRY_BASE_MS = 2_500;
export const DEFAULT_RETRY_MAX_MS = 60_000;
export const DEFAULT_MAX_JOB_ATTEMPTS = 3;
export const DEFAULT_EXTERNAL_AWAIT_TIMEOUT_MS = 120_000;
export const DEFAULT_EXTERNAL_POLL_INTERVAL_MS = 500;

export function computeRetryBackoffMs(params: {
  attemptCount: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  retryAfterMs?: number;
}): number {
  const base = params.baseDelayMs ?? DEFAULT_RETRY_BASE_MS;
  const max = params.maxDelayMs ?? DEFAULT_RETRY_MAX_MS;
  const expDelay = base * Math.pow(2, Math.max(0, params.attemptCount - 1));
  return Math.min(max, Math.max(params.retryAfterMs ?? 0, expDelay));
}

export interface LessonEnrichmentQueueOptions {
  lookaheadCount?: number;
  jobSpacingMs?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  maxAttempts?: number;
  lessonEnrichAiClient?: GeminiClientLike;
  aiProviderFetch?: typeof fetch;
  providerRepository?: AIProviderRepository;
  now?: () => number;
  disableAutoWorker?: boolean;
  externalWorkerMode?: boolean;
  externalAwaitTimeoutMs?: number;
  externalPollIntervalMs?: number;
  requirePostgresInProduction?: boolean;
}

interface OrderedLessonEntry {
  index: number;
  moduleId: string;
  module: Module;
  lesson: Lesson;
}

interface PendingWaiter {
  resolve: (lesson: Lesson) => void;
  reject: (err: unknown) => void;
}

export class EnrichmentQueueCancelledError extends Error {
  readonly statusCode = 409;
  readonly code = 'ENRICHMENT_CANCELLED';
  readonly category: EnrichmentErrorCategory = 'server_error';
  constructor(message = 'Curriculum changed before lesson preparation finished.') {
    super(message);
    this.name = 'EnrichmentQueueCancelledError';
  }
}

export class BackgroundJobPreemptedError extends Error {
  readonly code = 'BACKGROUND_PREEMPTED';
  constructor(message = 'Background enrichment yielded and was preempted by an interactive AI request.') {
    super(message);
    this.name = 'BackgroundJobPreemptedError';
  }
}

export function isLessonAlreadyEnriched(lesson: Lesson): boolean {
  return lesson.generatedByModel !== 'outline_pending_expansion';
}

/**
 * Computes a deterministic structural fingerprint of the curriculum blueprint.
 * Excludes lesson bodies and timestamps so enriching Lesson N does NOT
 * invalidate queued jobs for Lesson N+1, while structural edits, refinements,
 * or status changes invalidate stale jobs.
 */
export function computeCurriculumVersionFingerprint(path: LearningPath): string {
  const payload = {
    id: path.id,
    status: path.status,
    activeDraftVersionId: path.activeDraftVersionId ?? '',
    approvedAt: path.approvedAt ?? '',
    title: path.title,
    subject: path.subject,
    milestones: path.milestones.map((ms) => ({
      id: ms.id,
      title: ms.title,
      modules: ms.modules.map((m) => ({
        id: m.id,
        title: m.title,
        lessons: m.lessons.map((l) => ({
          id: l.id,
          title: l.title,
          format: l.format,
          objectives: l.objectives.map((o) => `${o.id}:${o.statement}`),
        })),
      })),
    })),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

export function flattenOrderedLessons(path: LearningPath): OrderedLessonEntry[] {
  const result: OrderedLessonEntry[] = [];
  for (const ms of path.milestones) {
    for (const mod of ms.modules) {
      for (const lesson of mod.lessons) {
        result.push({
          index: result.length,
          moduleId: mod.id,
          module: mod,
          lesson,
        });
      }
    }
  }
  return result;
}

function makeJobId(learningPathId: string, lessonId: string): string {
  return `enrich-job-${learningPathId}-${lessonId}`;
}

export class LessonEnrichmentQueueManager {
  readonly lookaheadCount: number;
  readonly jobSpacingMs: number;
  readonly baseRetryDelayMs: number;
  readonly maxRetryDelayMs: number;
  readonly maxAttempts: number;

  private readonly lessonEnrichAiClient?: GeminiClientLike;
  private readonly aiProviderFetch?: typeof fetch;
  private readonly providerRepository?: AIProviderRepository;
  private readonly now: () => number;
  private readonly disableAutoWorker: boolean;
  private readonly externalWorkerMode: boolean;
  private readonly externalAwaitTimeoutMs: number;
  private readonly externalPollIntervalMs: number;
  private readonly requirePostgresInProduction: boolean;

  private readonly reposByUser = new Map<string, LearningRepository>();
  private readonly recoveredRepos = new Set<string>();
  private readonly waitersByKey = new Map<string, PendingWaiter[]>();
  private readonly manualRequestedByKey = new Map<string, boolean>();
  private readonly manualForceByKey = new Map<string, boolean>();
  private readonly pathCancelEpoch = new Map<string, number>();

  private stopped = false;
  private draining = false;
  private drainRequested = false;
  private lastJobFinishedAtMs = 0;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private activeExecution: {
    jobId: string;
    userId: string;
    learningPathId: string;
    lessonId: string;
    curriculumVersion: string;
  } | null = null;

  constructor(options: LessonEnrichmentQueueOptions = {}) {
    const envLookahead = Number(process.env.LESSON_ENRICHMENT_LOOKAHEAD || DEFAULT_ENRICHMENT_LOOKAHEAD);
    this.lookaheadCount = Math.max(
      1,
      Math.min(
        10,
        Math.floor(
          options.lookaheadCount ??
            (Number.isFinite(envLookahead) ? envLookahead : DEFAULT_ENRICHMENT_LOOKAHEAD)
        )
      )
    );
    const envSpacing = Number(
      process.env.LESSON_ENRICHMENT_JOB_SPACING_MS ?? DEFAULT_JOB_SPACING_MS
    );
    this.jobSpacingMs = Math.max(
      0,
      Math.floor(
        options.jobSpacingMs ??
          (Number.isFinite(envSpacing) ? envSpacing : DEFAULT_JOB_SPACING_MS)
      )
    );
    this.baseRetryDelayMs = Math.max(
      20,
      Math.floor(options.baseRetryDelayMs ?? DEFAULT_RETRY_BASE_MS)
    );
    this.maxRetryDelayMs = Math.max(
      this.baseRetryDelayMs,
      Math.floor(options.maxRetryDelayMs ?? DEFAULT_RETRY_MAX_MS)
    );
    this.maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_JOB_ATTEMPTS));
    this.lessonEnrichAiClient = options.lessonEnrichAiClient;
    this.aiProviderFetch = options.aiProviderFetch;
    this.providerRepository = options.providerRepository;
    this.now = options.now ?? (() => Date.now());
    this.externalWorkerMode =
      options.externalWorkerMode !== undefined
        ? Boolean(options.externalWorkerMode)
        : isProductionEnvironment() ||
          process.env.EXTERNAL_ENRICHMENT_WORKER === 'true';
    this.disableAutoWorker =
      Boolean(options.disableAutoWorker) || this.externalWorkerMode;
    this.externalAwaitTimeoutMs = Math.max(
      100,
      Math.floor(
        options.externalAwaitTimeoutMs ??
          (Number(process.env.LESSON_ENRICHMENT_AWAIT_TIMEOUT_MS) ||
            DEFAULT_EXTERNAL_AWAIT_TIMEOUT_MS)
      )
    );
    this.externalPollIntervalMs = Math.max(
      20,
      Math.floor(
        options.externalPollIntervalMs ??
          (Number(process.env.LESSON_ENRICHMENT_POLL_INTERVAL_MS) ||
            DEFAULT_EXTERNAL_POLL_INTERVAL_MS)
      )
    );
    this.requirePostgresInProduction =
      options.requirePostgresInProduction ?? true;
  }

  isExternalWorkerMode(): boolean {
    return this.externalWorkerMode;
  }

  private assertQueueAvailableForExternalMode(): void {
    if (
      this.requirePostgresInProduction &&
      isProductionEnvironment() &&
      !isPostgresConfigured()
    ) {
      throw new AIProviderError({
        statusCode: 503,
        code: 'ENRICHMENT_QUEUE_UNAVAILABLE',
        retryable: true,
        message:
          'PostgreSQL-backed lesson enrichment queue is unavailable in production.',
      });
    }
  }

  private waiterKey(userId: string, pathId: string, lessonId: string): string {
    return `${userId}::${pathId}::${lessonId}`;
  }

  registerRepository(userId: string, repo: LearningRepository): void {
    this.reposByUser.set(userId, repo);
  }

  stop(): void {
    this.stopped = true;
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    const abortErr = new EnrichmentQueueCancelledError('Enrichment worker stopped.');
    for (const waiters of this.waitersByKey.values()) {
      for (const w of waiters) {
        w.reject(abortErr);
      }
    }
    this.waitersByKey.clear();
  }

  /**
   * Recovers abandoned `processing` jobs and pending queue items after a server
   * restart, without resetting permanent failures or exhausting retry bounds.
   */
  async ensureRecovered(userId: string, repo: LearningRepository): Promise<void> {
    this.registerRepository(userId, repo);
    if (this.externalWorkerMode) return;
    const recoverKey = `${userId}`;
    if (this.recoveredRepos.has(recoverKey)) return;
    this.recoveredRepos.add(recoverKey);

    try {
      const jobs = await repo.listLessonEnrichmentJobs({
        statuses: ['pending', 'processing'],
      });
      if (jobs.length === 0) return;

      const snapshot = await repo.getSnapshot();
      const pathsById = new Map(snapshot.learningPaths.map((p) => [p.id, p]));
      const nowIso = new Date(this.now()).toISOString();

      for (const job of jobs) {
        if (this.activeExecution?.jobId === job.id) continue;
        const pathObj = pathsById.get(job.learningPathId);
        if (!pathObj || pathObj.status !== 'active') {
          await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
            ...cur,
            status: 'cancelled',
            nextRetryAt: null,
            cancelledAt: nowIso,
            lastError: 'Curriculum is no longer active.',
            updatedAt: nowIso,
          }));
          continue;
        }
        const cv = computeCurriculumVersionFingerprint(pathObj);
        const lesson = flattenOrderedLessons(pathObj).find(
          (e) => e.lesson.id === job.lessonId
        )?.lesson;
        if (!lesson || cv !== job.curriculumVersion) {
          await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
            ...cur,
            status: 'cancelled',
            nextRetryAt: null,
            cancelledAt: nowIso,
            lastError: 'Lesson removed or curriculum changed before recovery.',
            updatedAt: nowIso,
          }));
          continue;
        }
        if (isLessonAlreadyEnriched(lesson)) {
          await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
            ...cur,
            status: 'completed',
            nextRetryAt: null,
            completedAt: cur.completedAt ?? nowIso,
            updatedAt: nowIso,
          }));
          continue;
        }
        if (job.status === 'processing') {
          if (job.attemptCount >= job.maxAttempts) {
            await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
              ...cur,
              status: 'failed',
              nextRetryAt: null,
              retryable: false,
              lastError:
                cur.lastError ||
                'Preparation interrupted by server restart after reaching retry limit.',
              lastErrorCode: cur.lastErrorCode || 'SERVER_RESTART',
              lastErrorCategory: cur.lastErrorCategory || 'server_error',
              updatedAt: nowIso,
            }));
          } else {
            await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
              ...cur,
              status: 'pending',
              startedAt: null,
              nextRetryAt: null,
              updatedAt: nowIso,
            }));
          }
        }
      }

      if (!this.disableAutoWorker) {
        this.scheduleDrain(25);
      }
    } catch (err) {
      this.recoveredRepos.delete(recoverKey);
      console.error(
        '[LessonEnrichmentQueue] Failed startup recovery:',
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  async cancelForPath(
    repo: LearningRepository,
    userId: string,
    pathId: string,
    reason = 'Curriculum changed or removed.'
  ): Promise<number> {
    this.registerRepository(userId, repo);
    this.pathCancelEpoch.set(pathId, (this.pathCancelEpoch.get(pathId) ?? 0) + 1);
    const count = await repo.cancelLessonEnrichmentJobsForPath(pathId, reason);
    const cancelErr = new EnrichmentQueueCancelledError(reason);
    for (const [k, waiters] of this.waitersByKey.entries()) {
      if (k.startsWith(`${userId}::${pathId}::`)) {
        for (const w of waiters) w.reject(cancelErr);
        this.waitersByKey.delete(k);
        this.manualRequestedByKey.delete(k);
        this.manualForceByKey.delete(k);
      }
    }
    return count;
  }

  /**
   * Synchronizes the rolling N-lesson lookahead window (default 3) ahead of the
   * learner's current position, queuing unbuilt lessons idempotently without
   * cancelling an already-running job or auto-retrying permanently failed lessons.
   */
  async syncLookaheadForPath(
    repo: LearningRepository,
    userId: string,
    pathId: string,
    opts?: {
      anchorLessonId?: string;
      prioritizeAnchor?: boolean;
      forceRetryLessonId?: string;
    }
  ): Promise<PathEnrichmentStatusResponse> {
    this.registerRepository(userId, repo);
    this.assertQueueAvailableForExternalMode();

    const snapshot = await repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === pathId);
    if (!pathObj) {
      await repo.cancelLessonEnrichmentJobsForPath(pathId, 'Learning path not found.');
      return {
        learningPathId: pathId,
        lookaheadCount: this.lookaheadCount,
        activeJobId: null,
        counts: { ready: 0, processing: 0, queued: 0, failed: 0, notQueued: 0 },
        lessons: {},
      };
    }

    if (pathObj.status !== 'active') {
      await repo.cancelLessonEnrichmentJobsForPath(pathId, 'Curriculum is not active.');
      return this.getPathEnrichmentStatus(repo, userId, pathId);
    }

    const ordered = flattenOrderedLessons(pathObj);
    const cv = computeCurriculumVersionFingerprint(pathObj);
    const existingJobs = await repo.listLessonEnrichmentJobs({
      learningPathId: pathId,
    });
    const jobsByLessonId = new Map<string, LessonEnrichmentJob>();
    for (const j of existingJobs) {
      jobsByLessonId.set(j.lessonId, j);
    }

    const completedIds = new Set(
      snapshot.progressRecords
        .filter((r) => r.learningPathId === pathId && r.completed)
        .map((r) => r.lessonId)
    );
    const validLessonIds = new Set(ordered.map((o) => o.lesson.id));
    const nowIso = new Date(this.now()).toISOString();

    // Cancel stale jobs belonging to deleted lessons or older curriculum versions
    for (const job of existingJobs) {
      if (
        (job.status === 'pending' || job.status === 'processing') &&
        (!validLessonIds.has(job.lessonId) || job.curriculumVersion !== cv)
      ) {
        if (this.activeExecution?.jobId !== job.id) {
          await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
            ...cur,
            status: 'cancelled',
            nextRetryAt: null,
            cancelledAt: nowIso,
            lastError: 'Superseded by updated curriculum version.',
            updatedAt: nowIso,
          }));
        }
      }
    }

    // Determine learner's current anchor index
    let anchorIndex = -1;
    if (opts?.anchorLessonId) {
      anchorIndex = ordered.findIndex((o) => o.lesson.id === opts.anchorLessonId);
    }
    if (anchorIndex < 0) {
      anchorIndex = ordered.findIndex((o) => !completedIds.has(o.lesson.id));
    }
    if (anchorIndex < 0) {
      anchorIndex = Math.max(0, ordered.length - 1);
    }

    const targets: Array<{ entry: OrderedLessonEntry; isAnchor: boolean; offset: number }> = [];
    const anchorEntry = ordered[anchorIndex];
    if (anchorEntry && !isLessonAlreadyEnriched(anchorEntry.lesson)) {
      targets.push({ entry: anchorEntry, isAnchor: true, offset: 0 });
    }

    // Buffer the next `lookaheadCount` unenriched lessons AHEAD of the learner's current position
    let bufferedAhead = 0;
    for (let i = anchorIndex + 1; i < ordered.length && bufferedAhead < this.lookaheadCount; i++) {
      const candidate = ordered[i];
      if (!isLessonAlreadyEnriched(candidate.lesson)) {
        bufferedAhead += 1;
        targets.push({
          entry: candidate,
          isAnchor: false,
          offset: bufferedAhead,
        });
      }
    }

    let queuedAny = false;
    for (const { entry, isAnchor, offset } of targets) {
      const existing = jobsByLessonId.get(entry.lesson.id);
      const isForcedRetry = opts?.forceRetryLessonId === entry.lesson.id;
      const desiredPriority =
        isAnchor && opts?.prioritizeAnchor
          ? 1_000
          : isForcedRetry
            ? 1_100
            : Math.max(10, 100 - offset);

      if (existing && existing.curriculumVersion === cv) {
        if (existing.status === 'processing' || existing.status === 'completed') {
          continue;
        }
        if (existing.status === 'failed' && !isForcedRetry) {
          // Never auto-requeue permanently failed lessons on re-renders or syncs
          continue;
        }
        if (existing.status === 'pending' && !isForcedRetry) {
          if (desiredPriority > existing.priority) {
            await repo.updateLessonEnrichmentJob(existing.id, (cur) => ({
              ...cur,
              priority: desiredPriority,
              nextRetryAt: isAnchor && opts?.prioritizeAnchor ? null : cur.nextRetryAt,
              updatedAt: nowIso,
            }));
            queuedAny = true;
          }
          continue;
        }
      }

      const job: LessonEnrichmentJob = {
        id: makeJobId(pathId, entry.lesson.id),
        userId,
        learningPathId: pathId,
        moduleId: entry.moduleId,
        lessonId: entry.lesson.id,
        lessonTitle: entry.lesson.title,
        curriculumVersion: cv,
        status: 'pending',
        priority: desiredPriority,
        attemptCount: 0,
        maxAttempts: this.maxAttempts,
        nextRetryAt: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorCategory: null,
        retryable: true,
        startedAt: null,
        completedAt: null,
        cancelledAt: null,
        forceRefresh: false,
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      await repo.upsertLessonEnrichmentJob(job);
      queuedAny = true;
    }

    const hasAnyPendingForPath =
      queuedAny ||
      existingJobs.some(
        (j) => j.status === 'pending' && j.curriculumVersion === cv
      );
    if (hasAnyPendingForPath && !this.disableAutoWorker) {
      const quota = await repo.getAIUsageQuota();
      if (quota.maxConcurrentRequests >= 2 || opts?.prioritizeAnchor || opts?.forceRetryLessonId) {
        this.scheduleDrain(0);
      }
    }
    return this.getPathEnrichmentStatus(repo, userId, pathId);
  }

  async prioritizeLesson(
    repo: LearningRepository,
    userId: string,
    pathId: string,
    moduleId: string,
    lessonId: string
  ): Promise<{ status: PathEnrichmentStatusResponse; job: LessonEnrichmentJob | null }> {
    this.registerRepository(userId, repo);
    const snapshot = await repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === pathId);
    const mod = pathObj?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === moduleId);
    const lesson = mod?.lessons.find((l) => l.id === lessonId);
    if (!pathObj || !mod || !lesson) {
      const err = new Error('Lesson not found.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    // Sync lookahead anchored on this opened lesson (does NOT auto-requeue failed jobs)
    const status = await this.syncLookaheadForPath(repo, userId, pathId, {
      anchorLessonId: lessonId,
      prioritizeAnchor: true,
    });
    const jobs = await repo.listLessonEnrichmentJobs({
      learningPathId: pathId,
      lessonId,
    });
    return { status, job: jobs[0] ?? null };
  }

  async retryLesson(
    repo: LearningRepository,
    userId: string,
    pathId: string,
    moduleId: string,
    lessonId: string
  ): Promise<{ status: PathEnrichmentStatusResponse; job: LessonEnrichmentJob | null }> {
    this.registerRepository(userId, repo);
    const snapshot = await repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === pathId);
    const mod = pathObj?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === moduleId);
    const lesson = mod?.lessons.find((l) => l.id === lessonId);
    if (!pathObj || !mod || !lesson) {
      const err = new Error('Lesson not found.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    const jobs = await repo.listLessonEnrichmentJobs({
      learningPathId: pathId,
      lessonId,
    });
    const existing = jobs[0];
    if (existing && existing.status === 'processing') {
      const status = await this.getPathEnrichmentStatus(repo, userId, pathId);
      return { status, job: existing };
    }

    const status = await this.syncLookaheadForPath(repo, userId, pathId, {
      anchorLessonId: lessonId,
      prioritizeAnchor: true,
      forceRetryLessonId: lessonId,
    });
    const updatedJobs = await repo.listLessonEnrichmentJobs({
      learningPathId: pathId,
      lessonId,
    });
    return { status, job: updatedJobs[0] ?? null };
  }

  /**
   * Queues/prioritizes a standard lesson enrichment request and resolves when
   * that lesson finishes in the sequential worker. Guarantees zero duplicate
   * concurrent AI generation when combined with background lookahead jobs, and
   * never aborts an already-running job for another lesson.
   */
  async enqueueAndAwaitLesson(params: {
    repo: LearningRepository;
    userId: string;
    pathId: string;
    moduleId: string;
    lessonId: string;
    force?: boolean;
  }): Promise<Lesson> {
    this.registerRepository(params.userId, params.repo);
    this.assertQueueAvailableForExternalMode();
    const snapshot = await params.repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === params.pathId);
    const mod = pathObj?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === params.moduleId);
    const lesson = mod?.lessons.find((l) => l.id === params.lessonId);
    if (!pathObj || !mod || !lesson) {
      const err = new Error('Lesson not found.') as Error & { statusCode?: number };
      err.statusCode = 404;
      throw err;
    }

    const cv = computeCurriculumVersionFingerprint(pathObj);
    const nowIso = new Date(this.now()).toISOString();
    const jobs = await params.repo.listLessonEnrichmentJobs({
      learningPathId: params.pathId,
      lessonId: params.lessonId,
    });
    const existing = jobs[0];

    if (this.externalWorkerMode) {
      if (
        !params.force &&
        existing &&
        existing.curriculumVersion === cv &&
        existing.status === 'processing'
      ) {
        return this.pollExternalJobUntilSettled(
          params.repo,
          params.pathId,
          params.moduleId,
          params.lessonId,
          existing.id
        );
      }

      if (
        !params.force &&
        existing &&
        existing.curriculumVersion === cv &&
        existing.status === 'pending'
      ) {
        const nextPriority = Math.max(existing.priority, 1_000);
        if (nextPriority > existing.priority || existing.nextRetryAt !== null) {
          await params.repo.updateLessonEnrichmentJob(existing.id, (cur) => ({
            ...cur,
            priority: nextPriority,
            nextRetryAt: null,
            updatedAt: nowIso,
          }));
        }
        return this.pollExternalJobUntilSettled(
          params.repo,
          params.pathId,
          params.moduleId,
          params.lessonId,
          existing.id
        );
      }

      const upsertJob: LessonEnrichmentJob = {
        id: makeJobId(params.pathId, params.lessonId),
        userId: params.userId,
        learningPathId: params.pathId,
        moduleId: params.moduleId,
        lessonId: params.lessonId,
        lessonTitle: lesson.title,
        curriculumVersion: cv,
        status: 'pending',
        priority: params.force ? 1_100 : 1_000,
        attemptCount: 0,
        maxAttempts: this.maxAttempts,
        nextRetryAt: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorCategory: null,
        retryable: true,
        startedAt: null,
        completedAt: null,
        cancelledAt: null,
        forceRefresh: Boolean(params.force),
        createdAt: existing?.createdAt ?? nowIso,
        updatedAt: nowIso,
      };
      await params.repo.upsertLessonEnrichmentJob(upsertJob);
      return this.pollExternalJobUntilSettled(
        params.repo,
        params.pathId,
        params.moduleId,
        params.lessonId,
        upsertJob.id
      );
    }

    const key = this.waiterKey(params.userId, params.pathId, params.lessonId);
    const alreadyHasWaiters = (this.waitersByKey.get(key)?.length ?? 0) > 0;
    const promise = new Promise<Lesson>((resolve, reject) => {
      const list = this.waitersByKey.get(key) ?? [];
      list.push({ resolve, reject });
      this.waitersByKey.set(key, list);
    });

    if (
      !params.force &&
      existing &&
      existing.curriculumVersion === cv &&
      (existing.status === 'processing' ||
        (existing.status === 'pending' && alreadyHasWaiters))
    ) {
      return promise;
    }

    this.manualRequestedByKey.set(key, true);
    if (params.force) {
      this.manualForceByKey.set(key, true);
    }

    const upsertJob: LessonEnrichmentJob = {
      id: makeJobId(params.pathId, params.lessonId),
      userId: params.userId,
      learningPathId: params.pathId,
      moduleId: params.moduleId,
      lessonId: params.lessonId,
      lessonTitle: lesson.title,
      curriculumVersion: cv,
      status: 'pending',
      priority: params.force ? 1_100 : 1_000,
      attemptCount: 0,
      maxAttempts: this.maxAttempts,
      nextRetryAt: null,
      lastError: null,
      lastErrorCode: null,
      lastErrorCategory: null,
      retryable: true,
      startedAt: null,
      completedAt: null,
      cancelledAt: null,
      forceRefresh: Boolean(params.force),
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    await params.repo.upsertLessonEnrichmentJob(upsertJob);

    if (!this.disableAutoWorker) {
      this.scheduleDrain(0);
    }

    return promise;
  }

  private async pollExternalJobUntilSettled(
    repo: LearningRepository,
    pathId: string,
    moduleId: string,
    lessonId: string,
    jobId: string
  ): Promise<Lesson> {
    const deadline = this.now() + this.externalAwaitTimeoutMs;
    while (!this.stopped) {
      const jobs = await repo.listLessonEnrichmentJobs({
        learningPathId: pathId,
        lessonId,
      });
      const job = jobs.find((j) => j.id === jobId) ?? jobs[0];
      if (job?.status === 'completed') {
        const snap = await repo.getSnapshot();
        const lesson = snap.learningPaths
          .find((p) => p.id === pathId)
          ?.milestones.flatMap((m) => m.modules)
          .find((m) => m.id === moduleId)
          ?.lessons.find((l) => l.id === lessonId);
        if (lesson) return lesson;
        throw new AIProviderError({
          statusCode: 500,
          code: 'UPSTREAM_ERROR',
          retryable: false,
          message: 'Lesson enrichment completed but lesson record was not found.',
        });
      }
      if (job?.status === 'failed') {
        const statusCode =
          job.lastErrorCategory === 'rate_limit' ||
          job.lastErrorCode === 'QUOTA_EXCEEDED'
            ? 429
            : job.lastErrorCode === 'TIMEOUT'
              ? 504
              : job.lastErrorCategory === 'server_error'
                ? 500
                : 502;
        const errCode =
          job.lastErrorCode === 'QUOTA_EXCEEDED'
            ? 'QUOTA_EXCEEDED'
            : job.lastErrorCode === 'RATE_LIMITED'
              ? 'RATE_LIMITED'
              : job.lastErrorCode === 'CONCURRENT_LIMIT_REACHED'
                ? 'CONCURRENT_LIMIT_REACHED'
                : job.lastErrorCode === 'TIMEOUT'
                  ? 'TIMEOUT'
                  : job.lastErrorCode === 'INVALID_API_KEY'
                    ? 'INVALID_API_KEY'
                    : job.lastErrorCode === 'MISSING_API_KEY'
                      ? 'MISSING_API_KEY'
                      : job.lastErrorCode === 'INVALID_AI_OUTPUT'
                        ? 'INVALID_AI_OUTPUT'
                        : job.lastErrorCode === 'INVALID_JSON'
                          ? 'INVALID_JSON'
                          : job.lastErrorCode === 'PROVIDER_NOT_CONFIGURED'
                            ? 'PROVIDER_NOT_CONFIGURED'
                            : 'UPSTREAM_ERROR';
        throw new AIProviderError({
          statusCode,
          code: errCode,
          retryable: Boolean(job.retryable),
          message: job.lastError || 'Lesson enrichment failed.',
        });
      }
      if (job?.status === 'cancelled') {
        throw new EnrichmentQueueCancelledError(
          job.lastError || 'Curriculum changed before lesson preparation finished.'
        );
      }
      if (this.now() >= deadline) {
        throw new AIProviderError({
          statusCode: 504,
          code: 'TIMEOUT',
          retryable: true,
          message: `Timed out waiting for background worker to enrich lesson (${this.externalAwaitTimeoutMs}ms).`,
        });
      }
      await delayMsUnref(
        Math.min(this.externalPollIntervalMs, Math.max(10, deadline - this.now()))
      );
    }
    throw new EnrichmentQueueCancelledError('Enrichment queue waiter stopped.');
  }

  async getPathEnrichmentStatus(
    repo: LearningRepository,
    userId: string,
    pathId: string
  ): Promise<PathEnrichmentStatusResponse> {
    this.registerRepository(userId, repo);
    const snapshot = await repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === pathId);
    if (!pathObj) {
      const err = new Error('Learning path not found for active learner.') as Error & {
        statusCode?: number;
      };
      err.statusCode = 404;
      throw err;
    }

    const jobs = await repo.listLessonEnrichmentJobs({ learningPathId: pathId });
    const jobByLessonId = new Map(jobs.map((j) => [j.lessonId, j]));
    const ordered = flattenOrderedLessons(pathObj);

    const lessons: Record<string, LessonEnrichmentStatusItem> = {};
    let ready = 0;
    let processing = 0;
    let queued = 0;
    let failed = 0;
    let notQueued = 0;
    let activeJobId: string | null = null;

    for (const entry of ordered) {
      const les = entry.lesson;
      const job = jobByLessonId.get(les.id);
      let state: LessonPreparationState;

      if (isLessonAlreadyEnriched(les) && job?.status !== 'processing') {
        state = 'ready';
        ready += 1;
      } else if (job?.status === 'processing') {
        state = 'processing';
        processing += 1;
        activeJobId = job.id;
      } else if (job?.status === 'pending') {
        state = 'queued';
        queued += 1;
      } else if (job?.status === 'failed') {
        state = 'failed';
        failed += 1;
      } else {
        state = 'not_queued';
        notQueued += 1;
      }

      lessons[les.id] = {
        lessonId: les.id,
        moduleId: entry.moduleId,
        state,
        ...(job
          ? {
              jobId: job.id,
              priority: job.priority,
              attemptCount: job.attemptCount,
              maxAttempts: job.maxAttempts,
              nextRetryAt: job.nextRetryAt,
              errorMessage: job.lastError,
              errorCategory: job.lastErrorCategory,
              errorCode: job.lastErrorCode,
              retryable: job.retryable,
              updatedAt: job.updatedAt,
            }
          : {}),
      };
    }

    return {
      learningPathId: pathId,
      lookaheadCount: this.lookaheadCount,
      activeJobId,
      counts: {
        ready,
        processing,
        queued,
        failed,
        notQueued,
      },
      lessons,
    };
  }

  scheduleDrain(delayMs = 0): void {
    if (this.stopped || this.disableAutoWorker) return;
    if (this.draining) {
      this.drainRequested = true;
      return;
    }
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    const clampedDelay = Math.max(0, Math.round(delayMs));
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      void this.drainOnce();
    }, clampedDelay);
    this.wakeTimer.unref?.();
  }

  /**
   * Executes queued jobs strictly sequentially (max background concurrency = 1)
   * until no immediately runnable pending jobs remain, then schedules a wake
   * timer if any jobs are waiting on exponential retry backoff.
   */
  async drainOnce(): Promise<void> {
    if (this.stopped || this.draining) {
      this.drainRequested = true;
      return;
    }
    this.draining = true;
    try {
      while (!this.stopped) {
        this.drainRequested = false;
        const next = await this.pickNextRunnableJob();
        if (!next) {
          const nextDueMs = await this.findEarliestDeferredRetryMs();
          if (nextDueMs !== null && !this.stopped && !this.disableAutoWorker) {
            this.scheduleAfterDrain(Math.max(10, nextDueMs - this.now()));
          }
          break;
        }

        // Polite spacing between background jobs (bypassed when a learner explicitly
        // opened/retried a high-priority lesson).
        if (next.job.priority < 1_000 && this.lastJobFinishedAtMs > 0 && this.jobSpacingMs > 0) {
          const elapsed = this.now() - this.lastJobFinishedAtMs;
          if (elapsed < this.jobSpacingMs) {
            await delayMsUnref(this.jobSpacingMs - elapsed);
            if (this.stopped) break;
          }
        }

        // Respect any upstream provider rate-limit cooldown before dequeuing
        const rateLimitRem = getProviderRateLimitRemainingMs(next.userId, this.now());
        if (rateLimitRem > 0) {
          await delayMsUnref(rateLimitRem);
          if (this.stopped) break;
        }

        await this.executeJob(next.userId, next.repo, next.job);
        this.lastJobFinishedAtMs = this.now();
      }
    } finally {
      this.draining = false;
      if (this.drainRequested && !this.stopped && !this.disableAutoWorker) {
        this.drainRequested = false;
        this.scheduleDrain(0);
      }
    }
  }

  private scheduleAfterDrain(delayMs: number): void {
    if (this.stopped || this.disableAutoWorker) return;
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      void this.drainOnce();
    }, Math.max(10, Math.round(delayMs)));
    this.wakeTimer.unref?.();
  }

  private async pickNextRunnableJob(): Promise<{
    userId: string;
    repo: LearningRepository;
    job: LessonEnrichmentJob;
  } | null> {
    const nowMs = this.now();
    const candidates: Array<{
      userId: string;
      repo: LearningRepository;
      job: LessonEnrichmentJob;
    }> = [];

    for (const [userId, repo] of this.reposByUser.entries()) {
      const [personalLimits, platformOverride] = await Promise.all([
        repo.getPersonalByokSafetyLimits(),
        repo.getPlatformAIUsageOverride(),
      ]);
      const platformLimits = resolvePlatformAIUsageLimits(platformOverride);
      const effectiveMaxConcurrent = Math.min(
        personalLimits.maxConcurrentRequests ??
          platformLimits.maxConcurrentRequests,
        platformLimits.maxConcurrentRequests
      );
      const pending = await repo.listLessonEnrichmentJobs({ statuses: ['pending'] });
      for (const job of pending) {
        // When provider concurrency limit is 1, disable speculative background
        // lookahead jobs so the sole slot stays reserved for interactive AI features.
        // Explicit user-opened/retried lessons (priority >= 1000) still run.
        const isForeground =
          job.priority >= 1_000 ||
          Boolean(
            this.manualRequestedByKey.get(
              this.waiterKey(userId, job.learningPathId, job.lessonId)
            )
          );
        if (effectiveMaxConcurrent < 2 && !isForeground) {
          continue;
        }
        const dueAt = job.nextRetryAt ? Date.parse(job.nextRetryAt) : 0;
        if (!Number.isFinite(dueAt) || dueAt <= nowMs) {
          candidates.push({ userId, repo, job });
        }
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      // Strongly prefer jobs whose user is NOT currently running an interactive AI call
      const aInt = isInteractiveAIActive(a.userId) ? 1 : 0;
      const bInt = isInteractiveAIActive(b.userId) ? 1 : 0;
      if (aInt !== bInt) return aInt - bInt;
      if (b.job.priority !== a.job.priority) return b.job.priority - a.job.priority;
      return a.job.createdAt.localeCompare(b.job.createdAt);
    });
    return candidates[0];
  }

  private async findEarliestDeferredRetryMs(): Promise<number | null> {
    let earliest: number | null = null;
    for (const repo of this.reposByUser.values()) {
      const pending = await repo.listLessonEnrichmentJobs({ statuses: ['pending'] });
      for (const job of pending) {
        if (job.nextRetryAt) {
          const ts = Date.parse(job.nextRetryAt);
          if (Number.isFinite(ts) && (earliest === null || ts < earliest)) {
            earliest = ts;
          }
        }
      }
    }
    return earliest;
  }

  private resolveWaitersSuccess(
    userId: string,
    pathId: string,
    lessonId: string,
    lesson: Lesson
  ): void {
    const key = this.waiterKey(userId, pathId, lessonId);
    const waiters = this.waitersByKey.get(key);
    if (!waiters) return;
    this.waitersByKey.delete(key);
    for (const w of waiters) {
      w.resolve(lesson);
    }
  }

  private resolveWaitersError(
    userId: string,
    pathId: string,
    lessonId: string,
    err: unknown
  ): void {
    const key = this.waiterKey(userId, pathId, lessonId);
    const waiters = this.waitersByKey.get(key);
    if (!waiters) return;
    this.waitersByKey.delete(key);
    for (const w of waiters) {
      w.reject(err);
    }
  }

  private async executeJob(
    userId: string,
    repo: LearningRepository,
    job: LessonEnrichmentJob
  ): Promise<void> {
    // Resolve funding source early so quota enforcement matches the actual key used
    let preResolvedFundingSource: 'platform' | 'byok' = 'platform';
    if (!this.lessonEnrichAiClient) {
      try {
        const preResolved = await resolveProviderConfigForTaskAsync(
          userId,
          'lesson',
          { repository: this.providerRepository }
        );
        if (preResolved) {
          preResolvedFundingSource =
            preResolved.fundingSource ??
            (preResolved.configId ? 'byok' : 'platform');
        }
      } catch {
        preResolvedFundingSource = 'platform';
      }
    }

    // Yield cleanly if interactive AI requests or concurrency limits require waiting
    const [personalLimits, platformOverride, dailySummary] = await Promise.all([
      repo.getPersonalByokSafetyLimits(),
      repo.getPlatformAIUsageOverride(),
      repo.getDailyAIUsageSummary(getUtcDayStartIso()),
    ]);
    const platformLimits = resolvePlatformAIUsageLimits(platformOverride);
    const effectiveLimits = resolveEffectiveAIUsageLimits({
      platformLimits,
      personalLimits,
      fundingSource: preResolvedFundingSource,
    });
    try {
      assertDailyQuotaAvailable({ effectiveLimits, dailySummary });
    } catch (quotaErr) {
      const classified = classifyEnrichmentError(quotaErr);
      const failTime = new Date(this.now()).toISOString();
      await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
        ...cur,
        status: 'failed',
        nextRetryAt: null,
        lastError: classified.message,
        lastErrorCode: classified.code,
        lastErrorCategory: classified.category,
        retryable: false,
        updatedAt: failTime,
      }));
      this.resolveWaitersError(userId, job.learningPathId, job.lessonId, quotaErr);
      return;
    }

    const startTimeIso = new Date(this.now()).toISOString();
    const jobKey = this.waiterKey(userId, job.learningPathId, job.lessonId);
    const isManualRequest = Boolean(this.manualRequestedByKey.get(jobKey));
    const isForceRefresh = Boolean(this.manualForceByKey.get(jobKey));
    const startCancelEpoch = this.pathCancelEpoch.get(job.learningPathId) ?? 0;

    const snapshotBefore = await repo.getSnapshot();
    const pathBefore = snapshotBefore.learningPaths.find(
      (p) => p.id === job.learningPathId
    );
    const modBefore = pathBefore?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === job.moduleId);
    const lessonBefore = modBefore?.lessons.find((l) => l.id === job.lessonId);

    if (
      !pathBefore ||
      pathBefore.status !== 'active' ||
      !modBefore ||
      !lessonBefore ||
      computeCurriculumVersionFingerprint(pathBefore) !== job.curriculumVersion
    ) {
      await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
        ...cur,
        status: 'cancelled',
        nextRetryAt: null,
        cancelledAt: startTimeIso,
        lastError: 'Curriculum changed or removed before job started.',
        updatedAt: startTimeIso,
      }));
      this.manualRequestedByKey.delete(jobKey);
      this.manualForceByKey.delete(jobKey);
      this.resolveWaitersError(
        userId,
        job.learningPathId,
        job.lessonId,
        new EnrichmentQueueCancelledError()
      );
      return;
    }

    // If lesson was already enriched (e.g. out-of-band), complete idempotently without calling AI
    // unless this job came from an explicit manual POST /api/lessons/enrich call.
    if (isLessonAlreadyEnriched(lessonBefore) && !isManualRequest) {
      await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
        ...cur,
        status: 'completed',
        nextRetryAt: null,
        completedAt: startTimeIso,
        updatedAt: startTimeIso,
      }));
      this.manualRequestedByKey.delete(jobKey);
      this.manualForceByKey.delete(jobKey);
      this.resolveWaitersSuccess(userId, job.learningPathId, job.lessonId, lessonBefore);
      return;
    }

    const processingJob =
      (await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
        ...cur,
        status: 'processing',
        attemptCount: cur.attemptCount + 1,
        startedAt: startTimeIso,
        nextRetryAt: null,
        updatedAt: startTimeIso,
      }))) ?? {
        ...job,
        status: 'processing' as const,
        attemptCount: job.attemptCount + 1,
        startedAt: startTimeIso,
      };

    this.activeExecution = {
      jobId: processingJob.id,
      userId,
      learningPathId: processingJob.learningPathId,
      lessonId: processingJob.lessonId,
      curriculumVersion: processingJob.curriculumVersion,
    };

    const orderedLessons = pathBefore.milestones
      .flatMap((m) => m.modules)
      .flatMap((m) => m.lessons);
    const currentIdx = orderedLessons.findIndex((l) => l.id === job.lessonId);
    const previousLessonTitles =
      currentIdx > 0
        ? orderedLessons
            .slice(Math.max(0, currentIdx - 3), currentIdx)
            .map((l) => l.title)
        : [];
    const openKnowledgeGaps = snapshotBefore.knowledgeGaps
      .filter((g) => !g.resolved && g.learningPathId === job.learningPathId)
      .map((g) => g.topic);

    const runWithContext = async (): Promise<Lesson> => {
      const isForegroundPriority = isManualRequest || job.priority >= 1_000;
      const slotPriority = isForegroundPriority ? 'interactive' : 'background';
      const preemptController = new AbortController();
      const handlePreempt = () => {
        if (!preemptController.signal.aborted) {
          preemptController.abort(new BackgroundJobPreemptedError());
        }
      };

      const existingHooks = getActiveAIUsageHooks();
      const jobUsageHooks: ActiveAIUsageHooks = {
        taskType: 'lesson',
        fundingSource: preResolvedFundingSource,
        priority: slotPriority,
        acquireGuardrail: async () => {
          const [latestPersonal, latestOverride, latestSummary] =
            await Promise.all([
              repo.getPersonalByokSafetyLimits(),
              repo.getPlatformAIUsageOverride(),
              repo.getDailyAIUsageSummary(getUtcDayStartIso()),
            ]);
          const latestPlatform = resolvePlatformAIUsageLimits(latestOverride);
          const latestEffective = resolveEffectiveAIUsageLimits({
            platformLimits: latestPlatform,
            personalLimits: latestPersonal,
            fundingSource: preResolvedFundingSource,
          });
          return acquireGuardedAIExecutionSlot({
            userId,
            fundingSource: preResolvedFundingSource,
            effectiveLimits: latestEffective,
            dailySummary: latestSummary,
            getDailySummary: () =>
              repo.getDailyAIUsageSummary(getUtcDayStartIso()),
            priority: slotPriority,
            asyncWait: true,
            ...(slotPriority === 'background'
              ? { signal: preemptController.signal, onPreempt: handlePreempt }
              : {}),
          });
        },
        recordUsage:
          existingHooks?.recordUsage ??
          (async (entry) => {
            await repo
              .recordAIUsage({
                ...entry,
                fundingSource:
                  entry.fundingSource ?? preResolvedFundingSource,
              })
              .catch(() => undefined);
          }),
      };

      const raceWithPreempt = <T>(work: Promise<T>): Promise<T> => {
        if (slotPriority !== 'background') return work;
        if (preemptController.signal.aborted) {
          return Promise.reject(new BackgroundJobPreemptedError());
        }
        return new Promise<T>((resolve, reject) => {
          const onAbort = () => {
            reject(
              preemptController.signal.reason instanceof Error
                ? preemptController.signal.reason
                : new BackgroundJobPreemptedError()
            );
          };
          preemptController.signal.addEventListener('abort', onAbort, { once: true });
          work.then(
            (val) => {
              preemptController.signal.removeEventListener('abort', onAbort);
              resolve(val);
            },
            (err) => {
              preemptController.signal.removeEventListener('abort', onAbort);
              reject(err);
            }
          );
        });
      };

      const invokeEnrich = async () =>
        raceWithPreempt(
          enrichLessonContent({
            learningPath: pathBefore,
            module: modBefore,
            lesson: lessonBefore,
            previousLessonTitles,
            openKnowledgeGaps,
            client: this.lessonEnrichAiClient,
            transportMaxAttempts: 1,
          })
        );

      // When a mock AI client is injected for tests without a BYOK provider,
      // still acquire the concurrency guardrail so interactive priority,
      // single-concurrency preemption, and limit guarantees apply uniformly.
      if (this.lessonEnrichAiClient) {
        const activeAdapter = getActiveAIProvider();
        const runWithGuardedSlot = async () => {
          const release = await jobUsageHooks.acquireGuardrail();
          try {
            return await invokeEnrich();
          } finally {
            release();
          }
        };
        if (activeAdapter) {
          return runWithActiveAIProvider(
            activeAdapter,
            runWithGuardedSlot,
            userId,
            jobUsageHooks
          );
        }
        return runWithActiveUsageHooks(
          jobUsageHooks,
          runWithGuardedSlot,
          userId
        );
      }

      let activeAdapter: AIProviderAdapter | null = null;
      let configError: AIProviderError | null = null;
      try {
        const resolved = await resolveProviderConfigForTaskAsync(userId, 'lesson', {
          repository: this.providerRepository,
        });
        if (resolved) {
          const primaryAdapter = createProviderAdapter(resolved, {
            fetchImpl: this.aiProviderFetch,
          });
          const { fallbackChain, fallbackConfigs } =
            await resolveFallbackConfigsForTaskAsync({
              userId,
              primary: resolved,
              task: 'lesson',
              repository: this.providerRepository,
            });
          activeAdapter =
            fallbackChain.enabled && fallbackConfigs.length > 0
              ? new FallbackChainAdapter({
                  userId,
                  members: [
                    {
                      configKey: resolved.configId ?? `${resolved.provider}:${resolved.model}`,
                      adapter: primaryAdapter,
                      fundingSource:
                        resolved.fundingSource ??
                        (resolved.configId ? 'byok' : 'platform'),
                    },
                    ...fallbackConfigs.map((fb) => ({
                      configKey: fb.configId ?? `${fb.provider}:${fb.model}`,
                      adapter: createProviderAdapter(fb, {
                        fetchImpl: this.aiProviderFetch,
                      }),
                      fundingSource:
                        fb.fundingSource ?? (fb.configId ? 'byok' : 'platform'),
                    })),
                  ],
                  maxAttempts: fallbackChain.maxAttempts,
                  totalDeadlineMs: fallbackChain.totalDeadlineMs,
                  cooldownMs: fallbackChain.cooldownMs,
                })
              : primaryAdapter;
        }
      } catch (cfgErr) {
        configError =
          cfgErr instanceof AIProviderError
            ? cfgErr
            : new AIProviderError({
                statusCode: 500,
                code: 'PROVIDER_NOT_CONFIGURED',
                message:
                  cfgErr instanceof Error
                    ? `Active AI provider configuration failed: ${cfgErr.message}`
                    : 'Active AI provider configuration failed.',
              });
      }

      if (configError) {
        return runWithActiveAIError(configError, invokeEnrich, userId, jobUsageHooks);
      }
      if (activeAdapter) {
        return await runWithActiveAIProvider(
          activeAdapter,
          invokeEnrich,
          userId,
          jobUsageHooks
        );
      }

      return runWithActiveUsageHooks(jobUsageHooks, invokeEnrich, userId);
    };

    try {
      const enriched = await runWithContext();

      // Re-verify freshness before committing (stale-job & deletion protection)
      const freshSnap = await repo.getSnapshot();
      const freshPath = freshSnap.learningPaths.find(
        (p) => p.id === job.learningPathId
      );
      const freshLesson = freshPath?.milestones
        .flatMap((m) => m.modules)
        .flatMap((m) => m.lessons)
        .find((l) => l.id === job.lessonId);
      const finishIso = new Date(this.now()).toISOString();

      if (
        (this.pathCancelEpoch.get(job.learningPathId) ?? 0) !== startCancelEpoch ||
        !freshPath ||
        freshPath.status !== 'active' ||
        !freshLesson ||
        computeCurriculumVersionFingerprint(freshPath) !== job.curriculumVersion
      ) {
        await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
          ...cur,
          status: 'cancelled',
          nextRetryAt: null,
          cancelledAt: finishIso,
          lastError: 'Curriculum modified or deleted while job was running.',
          updatedAt: finishIso,
        }));
        this.resolveWaitersError(
          userId,
          job.learningPathId,
          job.lessonId,
          new EnrichmentQueueCancelledError()
        );
        return;
      }

      const mergedLesson =
        freshLesson.simplifiedVersion && !isForceRefresh
          ? { ...enriched, simplifiedVersion: freshLesson.simplifiedVersion }
          : enriched;

      await repo.saveGeneratedLesson(
        job.learningPathId,
        job.moduleId,
        job.lessonId,
        mergedLesson
      );

      // Abandon unsubmitted 0-attempt active practice sessions so fresh challenge loads cleanly
      const existingSessions = await repo.listPracticeSessions({
        learningPathId: job.learningPathId,
        moduleId: job.moduleId,
        lessonId: job.lessonId,
        status: 'active',
        limit: 10,
      });
      for (const s of existingSessions) {
        if (s.attempts.length === 0) {
          await repo
            .updatePracticeSession(
              {
                ...s,
                status: 'abandoned',
                updatedAt: finishIso,
              },
              { expectedVersion: s.version }
            )
            .catch(() => undefined);
        }
      }

      await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
        ...cur,
        status: 'completed',
        nextRetryAt: null,
        lastError: null,
        lastErrorCode: null,
        lastErrorCategory: null,
        completedAt: finishIso,
        updatedAt: finishIso,
      }));
      this.resolveWaitersSuccess(
        userId,
        job.learningPathId,
        job.lessonId,
        mergedLesson
      );
    } catch (err) {
      if (err instanceof BackgroundJobPreemptedError) {
        // Safely return preempted job to pending without marking completed,
        // without leaving it stuck in processing, and without burning retry attempts.
        const preemptIso = new Date(this.now()).toISOString();
        const nextRetryAt = new Date(this.now() + 250).toISOString();
        await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
          ...cur,
          status: 'pending',
          attemptCount: Math.max(0, cur.attemptCount - 1),
          startedAt: null,
          nextRetryAt,
          lastError: null,
          lastErrorCode: null,
          lastErrorCategory: null,
          retryable: true,
          updatedAt: preemptIso,
        }));
        return;
      }

      const classified = classifyEnrichmentError(err);
      const failIso = new Date(this.now()).toISOString();
      if (classified.category === 'rate_limit' && classified.retryable) {
        recordProviderRateLimitBackoff(
          userId,
          classified.retryAfterMs ?? this.baseRetryDelayMs,
          this.now()
        );
      }

      const canRetry =
        classified.retryable && processingJob.attemptCount < processingJob.maxAttempts;
      if (canRetry) {
        const waitMs = computeRetryBackoffMs({
          attemptCount: processingJob.attemptCount,
          baseDelayMs: this.baseRetryDelayMs,
          maxDelayMs: this.maxRetryDelayMs,
          retryAfterMs: classified.retryAfterMs,
        });
        const nextRetryAt = new Date(this.now() + waitMs).toISOString();
        await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
          ...cur,
          status: 'pending',
          nextRetryAt,
          lastError: classified.message,
          lastErrorCode: classified.code,
          lastErrorCategory: classified.category,
          retryable: true,
          updatedAt: failIso,
        }));
      } else {
        await repo.updateLessonEnrichmentJob(job.id, (cur) => ({
          ...cur,
          status: 'failed',
          nextRetryAt: null,
          lastError: classified.message,
          lastErrorCode: classified.code,
          lastErrorCategory: classified.category,
          retryable: classified.retryable,
          updatedAt: failIso,
        }));
        this.resolveWaitersError(userId, job.learningPathId, job.lessonId, err);
      }
    } finally {
      this.manualRequestedByKey.delete(jobKey);
      this.manualForceByKey.delete(jobKey);
      this.activeExecution = null;
    }
  }
}

function delayMsUnref(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, Math.max(1, Math.round(ms)));
    t.unref?.();
  });
}

let singletonQueueManager: LessonEnrichmentQueueManager | null = null;

export function getSharedLessonEnrichmentQueueManager(): LessonEnrichmentQueueManager {
  if (!singletonQueueManager) {
    singletonQueueManager = new LessonEnrichmentQueueManager();
  }
  return singletonQueueManager;
}
