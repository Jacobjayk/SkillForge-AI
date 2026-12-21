import crypto from 'node:crypto';
import type { Lesson } from '../../../shared/types';
import type { LearningRepository } from '../../data/repository';
import {
  PostgresEnrichmentJobStore,
  type ClaimedEnrichmentJob,
  type DistributedEnrichmentJobStore,
} from '../enrichmentJobStore';
import { FallbackChainAdapter } from '../fallbackChain';
import type { AIProviderRepository } from '../providerRepository';
import {
  resolveFallbackConfigsForTaskAsync,
  resolveProviderConfigForTaskAsync,
} from '../providerStore';
import { AIProviderError, classifyEnrichmentError } from '../providers/errors';
import { createProviderAdapter } from '../providers/registry';
import type { AIProviderAdapter } from '../providers/types';
import {
  resolveSharedAIQuotaReservationStore,
  type AIQuotaReservationStore,
} from '../quotaReservationStore';
import {
  runWithActiveAIError,
  runWithActiveAIProvider,
  runWithActiveUsageHooks,
  type ActiveAIUsageHooks,
} from '../runtimeContext';
import {
  acquireGuardedAIExecutionSlot,
  getProviderRateLimitRemainingMs,
  getUtcDayStartIso,
  recordProviderRateLimitBackoff,
  resolveEffectiveAIUsageLimits,
  resolvePlatformAIUsageLimits,
} from '../usageGuardrails';
import type { GeminiClientLike } from '../validation';
import {
  computeCurriculumVersionFingerprint,
  computeRetryBackoffMs,
  DEFAULT_ENRICHMENT_LOOKAHEAD,
  DEFAULT_JOB_SPACING_MS,
  DEFAULT_MAX_JOB_ATTEMPTS,
  DEFAULT_RETRY_BASE_MS,
  DEFAULT_RETRY_MAX_MS,
  flattenOrderedLessons,
  isLessonAlreadyEnriched,
  LessonEnrichmentQueueManager,
} from './lessonEnrichmentQueue';
import { enrichLessonContent } from './lessonService';

export const DEFAULT_WORKER_CONCURRENCY = 1;
export const DEFAULT_WORKER_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_WORKER_LEASE_DURATION_MS = 60_000;
export const DEFAULT_WORKER_HEARTBEAT_INTERVAL_MS = 15_000;
export const DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS = 30_000;

export interface LessonEnrichmentWorkerOptions {
  workerId?: string;
  jobStore?: DistributedEnrichmentJobStore;
  repoFactory: (userId: string) => LearningRepository;
  providerRepository?: AIProviderRepository;
  quotaReservationStore?: AIQuotaReservationStore | null;
  lessonEnrichAiClient?: GeminiClientLike;
  aiProviderFetch?: typeof fetch;
  concurrency?: number;
  pollIntervalMs?: number;
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
  shutdownTimeoutMs?: number;
  jobSpacingMs?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  maxAttempts?: number;
  lookaheadCount?: number;
  now?: () => number;
  onLog?: (level: 'info' | 'warn' | 'error', msg: string) => void;
}

export interface LessonEnrichmentWorkerStats {
  workerId: string;
  running: boolean;
  stopping: boolean;
  activeJobs: number;
  claimedCount: number;
  completedCount: number;
  retriedCount: number;
  failedCount: number;
  cancelledCount: number;
  leaseLostCount: number;
  releasedOnShutdownCount: number;
}

class LeaseLostError extends Error {
  constructor(message = 'Worker lost lease ownership for enrichment job.') {
    super(message);
    this.name = 'LeaseLostError';
  }
}

class WorkerShutdownError extends Error {
  constructor(message = 'Worker shutting down gracefully.') {
    super(message);
    this.name = 'WorkerShutdownError';
  }
}

interface ActiveJobTracker {
  job: ClaimedEnrichmentJob;
  abortController: AbortController;
  leaseLost: boolean;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  promise: Promise<void>;
}

function defaultWorkerId(): string {
  return process.env.WORKER_ID?.trim() || `enrichment-worker-${process.pid}-${crypto.randomBytes(3).toString('hex')}`;
}

function sleepUnref(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, Math.max(1, Math.floor(ms)));
    t.unref?.();
  });
}

export class LessonEnrichmentWorker {
  readonly workerId: string;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  readonly leaseDurationMs: number;
  readonly heartbeatIntervalMs: number;
  readonly shutdownTimeoutMs: number;
  readonly jobSpacingMs: number;
  readonly baseRetryDelayMs: number;
  readonly maxRetryDelayMs: number;
  readonly maxAttempts: number;
  readonly lookaheadCount: number;

  private readonly jobStore: DistributedEnrichmentJobStore;
  private readonly repoFactory: (userId: string) => LearningRepository;
  private readonly providerRepository?: AIProviderRepository;
  private readonly quotaReservationStore?: AIQuotaReservationStore | null;
  private readonly lessonEnrichAiClient?: GeminiClientLike;
  private readonly aiProviderFetch?: typeof fetch;
  private readonly now: () => number;
  private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void;
  private readonly lookaheadHelper: LessonEnrichmentQueueManager;

  private running = false;
  private stopping = false;
  private loopPromises: Promise<void>[] = [];
  private readonly activeTrackers = new Map<string, ActiveJobTracker>();
  private lastJobFinishedAtMs = 0;

  private claimedCount = 0;
  private completedCount = 0;
  private retriedCount = 0;
  private failedCount = 0;
  private cancelledCount = 0;
  private leaseLostCount = 0;
  private releasedOnShutdownCount = 0;

  constructor(options: LessonEnrichmentWorkerOptions) {
    this.workerId = options.workerId?.trim() || defaultWorkerId();
    this.jobStore = options.jobStore ?? new PostgresEnrichmentJobStore();
    this.repoFactory = options.repoFactory;
    this.providerRepository = options.providerRepository;
    this.quotaReservationStore = options.quotaReservationStore;
    this.lessonEnrichAiClient = options.lessonEnrichAiClient;
    this.aiProviderFetch = options.aiProviderFetch;

    const envConc = Number(
      process.env.LESSON_ENRICHMENT_WORKER_CONCURRENCY || DEFAULT_WORKER_CONCURRENCY
    );
    this.concurrency = Math.max(
      1,
      Math.min(8, Math.floor(options.concurrency ?? (Number.isFinite(envConc) ? envConc : DEFAULT_WORKER_CONCURRENCY)))
    );
    const envPoll = Number(
      process.env.LESSON_ENRICHMENT_POLL_INTERVAL_MS || DEFAULT_WORKER_POLL_INTERVAL_MS
    );
    this.pollIntervalMs = Math.max(
      20,
      Math.floor(options.pollIntervalMs ?? (Number.isFinite(envPoll) ? envPoll : DEFAULT_WORKER_POLL_INTERVAL_MS))
    );
    const envLease = Number(
      process.env.LESSON_ENRICHMENT_LEASE_DURATION_MS || DEFAULT_WORKER_LEASE_DURATION_MS
    );
    this.leaseDurationMs = Math.max(
      1_000,
      Math.floor(options.leaseDurationMs ?? (Number.isFinite(envLease) ? envLease : DEFAULT_WORKER_LEASE_DURATION_MS))
    );
    const envHeartbeat = Number(
      process.env.LESSON_ENRICHMENT_HEARTBEAT_INTERVAL_MS || DEFAULT_WORKER_HEARTBEAT_INTERVAL_MS
    );
    this.heartbeatIntervalMs = Math.max(
      20,
      Math.min(
        Math.floor(this.leaseDurationMs / 2),
        Math.floor(options.heartbeatIntervalMs ?? (Number.isFinite(envHeartbeat) ? envHeartbeat : DEFAULT_WORKER_HEARTBEAT_INTERVAL_MS))
      )
    );
    const envShutdown = Number(
      process.env.LESSON_ENRICHMENT_SHUTDOWN_TIMEOUT_MS || DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS
    );
    this.shutdownTimeoutMs = Math.max(
      50,
      Math.floor(options.shutdownTimeoutMs ?? (Number.isFinite(envShutdown) ? envShutdown : DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS))
    );
    const envSpacing = Number(
      process.env.LESSON_ENRICHMENT_JOB_SPACING_MS ?? DEFAULT_JOB_SPACING_MS
    );
    this.jobSpacingMs = Math.max(
      0,
      Math.floor(options.jobSpacingMs ?? (Number.isFinite(envSpacing) ? envSpacing : DEFAULT_JOB_SPACING_MS))
    );
    this.baseRetryDelayMs = Math.max(
      20,
      Math.floor(options.baseRetryDelayMs ?? DEFAULT_RETRY_BASE_MS)
    );
    this.maxRetryDelayMs = Math.max(
      this.baseRetryDelayMs,
      Math.floor(options.maxRetryDelayMs ?? DEFAULT_RETRY_MAX_MS)
    );
    this.maxAttempts = Math.max(
      1,
      Math.floor(options.maxAttempts ?? DEFAULT_MAX_JOB_ATTEMPTS)
    );
    this.lookaheadCount = Math.max(
      1,
      Math.min(10, Math.floor(options.lookaheadCount ?? DEFAULT_ENRICHMENT_LOOKAHEAD))
    );
    this.now = options.now ?? (() => Date.now());
    this.log =
      options.onLog ??
      ((level, msg) => {
        const line = `[EnrichmentWorker:${this.workerId}] ${msg}`;
        if (level === 'error') console.error(line);
        else if (level === 'warn') console.warn(line);
        else console.log(line);
      });

    this.lookaheadHelper = new LessonEnrichmentQueueManager({
      externalWorkerMode: true,
      requirePostgresInProduction: false,
      lookaheadCount: this.lookaheadCount,
      maxAttempts: this.maxAttempts,
    });
  }

  getStats(): LessonEnrichmentWorkerStats {
    return {
      workerId: this.workerId,
      running: this.running,
      stopping: this.stopping,
      activeJobs: this.activeTrackers.size,
      claimedCount: this.claimedCount,
      completedCount: this.completedCount,
      retriedCount: this.retriedCount,
      failedCount: this.failedCount,
      cancelledCount: this.cancelledCount,
      leaseLostCount: this.leaseLostCount,
      releasedOnShutdownCount: this.releasedOnShutdownCount,
    };
  }

  async verifySchemaCompatibility(): Promise<void> {
    const result = await this.jobStore.verifySchemaCompatibility();
    if (!result.ok) {
      throw new Error(
        `Database schema is missing required migration(s): ${result.missingMigrations.join(', ')}. Missing: ${result.missingItems.join(', ')}. Run migrations before starting the enrichment worker.`
      );
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopping = false;
    this.log('info', `Started with concurrency=${this.concurrency}, lease=${this.leaseDurationMs}ms, heartbeat=${this.heartbeatIntervalMs}ms.`);
    for (let i = 0; i < this.concurrency; i++) {
      this.loopPromises.push(this.runLoop());
    }
  }

  async stop(options?: { graceful?: boolean }): Promise<void> {
    if (!this.running && this.activeTrackers.size === 0) return;
    this.stopping = true;
    const graceful = options?.graceful ?? true;
    this.log('info', `Stopping (graceful=${graceful}, activeJobs=${this.activeTrackers.size})...`);

    if (!graceful) {
      for (const tracker of this.activeTrackers.values()) {
        tracker.abortController.abort(new WorkerShutdownError());
      }
    }

    const activePromises = Array.from(this.activeTrackers.values()).map(
      (t) => t.promise
    );

    if (activePromises.length > 0 && graceful) {
      let timedOut = false;
      await Promise.race([
        Promise.allSettled(activePromises),
        sleepUnref(this.shutdownTimeoutMs).then(() => {
          timedOut = true;
        }),
      ]);

      if (timedOut && this.activeTrackers.size > 0) {
        this.log(
          'warn',
          `Graceful shutdown timeout (${this.shutdownTimeoutMs}ms) reached with ${this.activeTrackers.size} active job(s); releasing leases for recovery.`
        );
        for (const tracker of Array.from(this.activeTrackers.values())) {
          this.stopHeartbeat(tracker);
          tracker.abortController.abort(new WorkerShutdownError());
          const released = await this.jobStore
            .releaseJobOnShutdownIfOwned({
              jobId: tracker.job.id,
              workerId: this.workerId,
              leaseToken: tracker.job.leaseToken,
              reason: 'Worker shutdown timed out before job completed.',
            })
            .catch(() => false);
          if (released) {
            this.releasedOnShutdownCount += 1;
          }
        }
      }
    }

    await Promise.allSettled(this.loopPromises);
    this.loopPromises = [];
    this.running = false;
    this.log('info', 'Stopped cleanly.');
  }

  /**
   * Reclaims exhausted expired leases, attempts to claim 1 eligible job, and
   * executes it to completion with lease renewal and fencing. Returns `true`
   * if a job was claimed and processed.
   */
  async runOnce(): Promise<boolean> {
    if (this.stopping) return false;

    try {
      const reclaimed = await this.jobStore.reclaimExhaustedExpiredLeases();
      if (reclaimed > 0) {
        this.log('warn', `Marked ${reclaimed} exhausted expired-lease job(s) as failed.`);
      }
    } catch (err) {
      this.log(
        'error',
        `Failed to reclaim exhausted expired leases: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    const excludeUserIds = Array.from(this.activeTrackers.values()).map(
      (t) => t.job.userId
    );
    const claimed = await this.jobStore.claimNextJob({
      workerId: this.workerId,
      leaseDurationMs: this.leaseDurationMs,
      excludeUserIds,
    });
    if (!claimed) {
      return false;
    }

    this.claimedCount += 1;
    await this.trackAndExecuteClaimedJob(claimed);
    return true;
  }

  private async runLoop(): Promise<void> {
    while (!this.stopping) {
      try {
        const worked = await this.runOnce();
        if (this.stopping) break;
        if (!worked) {
          await sleepUnref(this.pollIntervalMs);
        } else if (this.jobSpacingMs > 0) {
          const elapsed = this.now() - this.lastJobFinishedAtMs;
          if (elapsed < this.jobSpacingMs) {
            await sleepUnref(this.jobSpacingMs - elapsed);
          }
        }
      } catch (err) {
        this.log(
          'error',
          `Worker loop error: ${err instanceof Error ? err.message : String(err)}`
        );
        if (!this.stopping) {
          await sleepUnref(Math.max(250, this.pollIntervalMs));
        }
      }
    }
  }

  private stopHeartbeat(tracker: ActiveJobTracker): void {
    if (tracker.heartbeatTimer) {
      clearInterval(tracker.heartbeatTimer);
      tracker.heartbeatTimer = null;
    }
  }

  private startHeartbeat(tracker: ActiveJobTracker): void {
    tracker.heartbeatTimer = setInterval(() => {
      if (tracker.leaseLost || this.stopping) return;
      void this.jobStore
        .renewLease({
          jobId: tracker.job.id,
          workerId: this.workerId,
          leaseToken: tracker.job.leaseToken,
          leaseDurationMs: this.leaseDurationMs,
        })
        .then((res) => {
          if (!res.renewed && !tracker.leaseLost) {
            tracker.leaseLost = true;
            this.leaseLostCount += 1;
            this.log(
              'warn',
              `Lost lease ownership for job ${tracker.job.id} (token=${tracker.job.leaseToken}); aborting commit.`
            );
            tracker.abortController.abort(new LeaseLostError());
          }
        })
        .catch((err) => {
          this.log(
            'warn',
            `Lease renewal error for job ${tracker.job.id}: ${err instanceof Error ? err.message : String(err)}`
          );
        });
    }, this.heartbeatIntervalMs);
    tracker.heartbeatTimer.unref?.();
  }

  private async trackAndExecuteClaimedJob(
    job: ClaimedEnrichmentJob
  ): Promise<void> {
    const abortController = new AbortController();
    let resolveDone!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const tracker: ActiveJobTracker = {
      job,
      abortController,
      leaseLost: false,
      heartbeatTimer: null,
      promise,
    };
    this.activeTrackers.set(job.id, tracker);
    this.startHeartbeat(tracker);

    try {
      await this.executeClaimedJob(tracker);
      this.lastJobFinishedAtMs = this.now();
    } finally {
      this.stopHeartbeat(tracker);
      this.activeTrackers.delete(job.id);
      resolveDone();
    }
  }

  private async executeClaimedJob(tracker: ActiveJobTracker): Promise<void> {
    const { job } = tracker;
    const leaseIdentity = {
      jobId: job.id,
      workerId: this.workerId,
      leaseToken: job.leaseToken,
    };
    const repo = this.repoFactory(job.userId);
    const isForeground = job.priority >= 1_000;
    const isForceRefresh = Boolean(job.forceRefresh);
    const slotPriority = isForeground ? 'interactive' : 'background';

    // Respect per-user upstream rate-limit backoff cleanly without wasting an attempt
    const rateLimitRem = getProviderRateLimitRemainingMs(job.userId, this.now());
    if (rateLimitRem > 0) {
      const retried = await this.jobStore.retryJobIfOwned({
        ...leaseIdentity,
        backoffMs: rateLimitRem,
        error: 'Waiting for upstream provider rate-limit cooldown.',
        errorCode: 'RATE_LIMITED',
        errorCategory: 'rate_limit',
        preserveAttemptCount: true,
      });
      if (retried) this.retriedCount += 1;
      return;
    }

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
      const cancelled = await this.jobStore.cancelJobIfOwned({
        ...leaseIdentity,
        reason: 'Curriculum changed or removed before job started.',
      });
      if (cancelled) this.cancelledCount += 1;
      return;
    }

    // Complete idempotently if already enriched out-of-band (unless forceRefresh requested).
    if (isLessonAlreadyEnriched(lessonBefore) && !isForceRefresh) {
      const completed = await this.jobStore.completeJobIfOwned(leaseIdentity);
      if (completed) {
        this.completedCount += 1;
        await this.lookaheadHelper
          .syncLookaheadForPath(repo, job.userId, job.learningPathId)
          .catch(() => undefined);
      }
      return;
    }

    let preResolvedFundingSource: 'platform' | 'byok' = 'platform';
    if (!this.lessonEnrichAiClient) {
      try {
        const preResolved = await resolveProviderConfigForTaskAsync(
          job.userId,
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

    const [personalLimits, platformOverride] = await Promise.all([
      repo.getPersonalByokSafetyLimits(),
      repo.getPlatformAIUsageOverride(),
    ]);
    const platformLimits = resolvePlatformAIUsageLimits(platformOverride);
    const effectiveLimits = resolveEffectiveAIUsageLimits({
      platformLimits,
      personalLimits,
      fundingSource: preResolvedFundingSource,
    });

    // When provider concurrency limit is 1, yield speculative background jobs
    // without consuming retry attempts so interactive requests stay responsive.
    if (effectiveLimits.maxConcurrentRequests < 2 && !isForeground) {
      const retried = await this.jobStore.retryJobIfOwned({
        ...leaseIdentity,
        backoffMs: Math.max(2_000, this.pollIntervalMs),
        error: 'Deferred speculative background job while concurrency limit is 1.',
        errorCode: 'CONCURRENT_LIMIT_REACHED',
        errorCategory: 'rate_limit',
        preserveAttemptCount: true,
      });
      if (retried) this.retriedCount += 1;
      return;
    }

    const reservationStore =
      this.quotaReservationStore !== undefined
        ? this.quotaReservationStore
        : resolveSharedAIQuotaReservationStore();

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
          userId: job.userId,
          fundingSource: preResolvedFundingSource,
          effectiveLimits: latestEffective,
          dailySummary: latestSummary,
          getDailySummary: () =>
            repo.getDailyAIUsageSummary(getUtcDayStartIso()),
          priority: slotPriority,
          asyncWait: isForeground,
          signal: tracker.abortController.signal,
          reservationStore,
        });
      },
      recordUsage: async (entry) => {
        await repo
          .recordAIUsage({
            ...entry,
            fundingSource: entry.fundingSource ?? preResolvedFundingSource,
          })
          .catch(() => undefined);
      },
    };

    const orderedLessons = flattenOrderedLessons(pathBefore).map(
      (entry) => entry.lesson
    );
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

    const raceWithAbort = <T>(work: Promise<T>): Promise<T> => {
      if (tracker.abortController.signal.aborted) {
        return Promise.reject(
          tracker.abortController.signal.reason ?? new LeaseLostError()
        );
      }
      return new Promise<T>((resolve, reject) => {
        const onAbort = () => {
          reject(
            tracker.abortController.signal.reason ?? new LeaseLostError()
          );
        };
        tracker.abortController.signal.addEventListener('abort', onAbort, {
          once: true,
        });
        work.then(
          (v) => {
            tracker.abortController.signal.removeEventListener('abort', onAbort);
            resolve(v);
          },
          (e) => {
            tracker.abortController.signal.removeEventListener('abort', onAbort);
            reject(e);
          }
        );
      });
    };

    const invokeEnrich = async (): Promise<Lesson> =>
      raceWithAbort(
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

    try {
      let enriched: Lesson;
      if (this.lessonEnrichAiClient) {
        const runWithGuardedSlot = async () => {
          const release = await jobUsageHooks.acquireGuardrail();
          try {
            return await invokeEnrich();
          } finally {
            await Promise.resolve(release()).catch(() => undefined);
          }
        };
        enriched = await runWithActiveUsageHooks(
          jobUsageHooks,
          runWithGuardedSlot,
          job.userId
        );
      } else {
        let activeAdapter: AIProviderAdapter | null = null;
        let configError: AIProviderError | null = null;
        try {
          const resolved = await resolveProviderConfigForTaskAsync(
            job.userId,
            'lesson',
            { repository: this.providerRepository }
          );
          if (resolved) {
            const primaryAdapter = createProviderAdapter(resolved, {
              fetchImpl: this.aiProviderFetch,
            });
            const { fallbackChain, fallbackConfigs } =
              await resolveFallbackConfigsForTaskAsync({
                userId: job.userId,
                primary: resolved,
                task: 'lesson',
                repository: this.providerRepository,
              });
            activeAdapter =
              fallbackChain.enabled && fallbackConfigs.length > 0
                ? new FallbackChainAdapter({
                    userId: job.userId,
                    members: [
                      {
                        configKey:
                          resolved.configId ??
                          `${resolved.provider}:${resolved.model}`,
                        adapter: primaryAdapter,
                        fundingSource:
                          resolved.fundingSource ??
                          (resolved.configId ? 'byok' : 'platform'),
                      },
                      ...fallbackConfigs.map((fb) => ({
                        configKey:
                          fb.configId ?? `${fb.provider}:${fb.model}`,
                        adapter: createProviderAdapter(fb, {
                          fetchImpl: this.aiProviderFetch,
                        }),
                        fundingSource:
                          fb.fundingSource ??
                          (fb.configId ? 'byok' : 'platform'),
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
          enriched = await runWithActiveAIError(
            configError,
            invokeEnrich,
            job.userId,
            jobUsageHooks
          );
        } else if (activeAdapter) {
          enriched = await runWithActiveAIProvider(
            activeAdapter,
            invokeEnrich,
            job.userId,
            jobUsageHooks
          );
        } else {
          enriched = await runWithActiveUsageHooks(
            jobUsageHooks,
            invokeEnrich,
            job.userId
          );
        }
      }

      // FENCING CHECK 1: verify lease still held in DB before writing lesson.
      if (tracker.leaseLost) {
        throw new LeaseLostError();
      }
      const stillOwnedBeforeSave =
        await this.jobStore.verifyLeaseOwnership(leaseIdentity);
      if (!stillOwnedBeforeSave) {
        tracker.leaseLost = true;
        this.leaseLostCount += 1;
        this.log(
          'warn',
          `Aborting lesson save for job ${job.id}: lease ownership lost before commit.`
        );
        return;
      }

      // Re-verify curriculum version freshness before committing.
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
        !freshPath ||
        freshPath.status !== 'active' ||
        !freshLesson ||
        computeCurriculumVersionFingerprint(freshPath) !== job.curriculumVersion
      ) {
        const cancelled = await this.jobStore.cancelJobIfOwned({
          ...leaseIdentity,
          reason: 'Curriculum modified or deleted while job was running.',
        });
        if (cancelled) this.cancelledCount += 1;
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

      // Abandon unsubmitted 0-attempt active practice sessions so fresh challenge loads cleanly.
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
              { ...s, status: 'abandoned', updatedAt: finishIso },
              { expectedVersion: s.version }
            )
            .catch(() => undefined);
        }
      }

      // FENCING CHECK 2: atomically mark completed only if this worker still owns the lease.
      const completed = await this.jobStore.completeJobIfOwned(leaseIdentity);
      if (completed) {
        this.completedCount += 1;
        await this.lookaheadHelper
          .syncLookaheadForPath(repo, job.userId, job.learningPathId)
          .catch(() => undefined);
      } else {
        tracker.leaseLost = true;
        this.leaseLostCount += 1;
      }
    } catch (err) {
      if (tracker.leaseLost || err instanceof LeaseLostError) {
        return;
      }
      if (err instanceof WorkerShutdownError) {
        const released = await this.jobStore
          .releaseJobOnShutdownIfOwned({
            ...leaseIdentity,
            reason: 'Worker shut down gracefully before job completed.',
          })
          .catch(() => false);
        if (released) this.releasedOnShutdownCount += 1;
        return;
      }

      if (
        err instanceof AIProviderError &&
        err.code === 'CONCURRENT_LIMIT_REACHED'
      ) {
        const retried = await this.jobStore.retryJobIfOwned({
          ...leaseIdentity,
          backoffMs: 1_000,
          error: err.message,
          errorCode: err.code,
          errorCategory: 'rate_limit',
          preserveAttemptCount: true,
        });
        if (retried) this.retriedCount += 1;
        return;
      }

      const classified = classifyEnrichmentError(err);
      if (classified.category === 'rate_limit' && classified.retryable) {
        recordProviderRateLimitBackoff(
          job.userId,
          classified.retryAfterMs ?? this.baseRetryDelayMs,
          this.now()
        );
      }

      const canRetry =
        classified.retryable && job.attemptCount < job.maxAttempts;
      if (canRetry) {
        const waitMs = computeRetryBackoffMs({
          attemptCount: job.attemptCount,
          baseDelayMs: this.baseRetryDelayMs,
          maxDelayMs: this.maxRetryDelayMs,
          retryAfterMs: classified.retryAfterMs,
        });
        const retried = await this.jobStore.retryJobIfOwned({
          ...leaseIdentity,
          backoffMs: waitMs,
          error: classified.message,
          errorCode: classified.code,
          errorCategory: classified.category,
        });
        if (retried) this.retriedCount += 1;
      } else {
        const failed = await this.jobStore.failJobIfOwned({
          ...leaseIdentity,
          error: classified.message,
          errorCode: classified.code,
          errorCategory: classified.category,
        });
        if (failed) this.failedCount += 1;
      }
    }
  }
}
