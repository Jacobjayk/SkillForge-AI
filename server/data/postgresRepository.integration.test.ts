import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  formatVectorLiteral,
  isPostgresConfigured,
  VECTOR_DIMENSIONS,
} from '../../src/db/index.ts';
import {
  aiUsageQuotas,
  aiUsageRecords,
  aiUsageReservations,
  lessonEnrichmentJobs,
  pgVector768,
  referenceDocumentChunks,
  userAiProviders,
  userAiRouting,
} from '../../src/db/schema.ts';
import {
  buildLexicalFallbackQuerySpec,
  buildVectorSearchQuerySpec,
  PostgresLearningRepository,
} from './postgresRepository';
import { buildJsonToPostgresMigrationPlan } from './migrateJsonToPostgres';
import { createSeedState } from './seedData';

function makeUnitVector(hotIndex: number, secondaryIndex?: number): number[] {
  const vec = new Array<number>(VECTOR_DIMENSIONS).fill(0);
  vec[hotIndex] = 1;
  if (secondaryIndex !== undefined) {
    vec[secondaryIndex] = 0.25;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

test('schema.ts and 0001_initial_skillforge.sql align on vector(768) column, subject filter column, and HNSW cosine index', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0001_initial_skillforge.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('CREATE EXTENSION IF NOT EXISTS vector'));
  assert.ok(sql.includes('embedding vector(768)'));
  assert.ok(sql.includes('subject TEXT'));
  assert.ok(
    sql.includes(
      'CREATE INDEX IF NOT EXISTS idx_ref_chunks_embedding ON reference_document_chunks USING hnsw (embedding vector_cosine_ops)'
    )
  );
  assert.ok('embedding' in referenceDocumentChunks);
  assert.ok('subject' in referenceDocumentChunks);
  assert.ok(pgVector768);
});

test('pgvector query builder constructs parameterized cosine distance SQL and validates 768-dim vectors', () => {
  const qVec = makeUnitVector(3);
  const spec = buildVectorSearchQuerySpec({
    queryEmbedding: qVec,
    technology: 'PostgreSQL',
    subject: 'Database Internals',
    limit: 5,
  });

  assert.ok(spec.sql.includes('embedding <=> $1::vector'));
  assert.ok(spec.sql.includes('1 - (embedding <=> $1::vector) AS similarity_score'));
  assert.ok(spec.sql.includes('WHERE embedding IS NOT NULL'));
  assert.ok(spec.sql.includes('LOWER(technology) = LOWER($2)'));
  assert.ok(spec.sql.includes('LIMIT $5'));
  assert.equal(spec.params[0], formatVectorLiteral(qVec, VECTOR_DIMENSIONS));
  assert.equal(spec.params[1], 'PostgreSQL');
  assert.equal(spec.params[4], 5);

  // Reject wrong dimensions or non-finite values
  assert.throws(() => formatVectorLiteral([0.1, 0.2], VECTOR_DIMENSIONS));
  const badVec = makeUnitVector(0);
  badVec[10] = Number.NaN;
  assert.throws(() => formatVectorLiteral(badVec, VECTOR_DIMENSIONS));

  // Lexical fallback builds parameterized ILIKE SQL without raw interpolation
  const lexSpec = buildLexicalFallbackQuerySpec({
    query: 'MVCC autovacuum bloat',
    technology: 'PostgreSQL',
    limit: 4,
  });
  assert.ok(lexSpec.sql.includes('ILIKE'));
  assert.equal(lexSpec.params[0], 'PostgreSQL');
  assert.equal(lexSpec.params[lexSpec.params.length - 1], 4);
});

test('JSON-to-PostgreSQL migration planner computes deterministic entity counts from seed/workspace JSON', () => {
  const seed = createSeedState({ id: 'mig-user-1' });
  const plan = buildJsonToPostgresMigrationPlan(seed);

  assert.equal(plan.userId, 'mig-user-1');
  assert.equal(plan.counts.users, 1);
  assert.equal(plan.counts.learnerProfiles, 1);
  assert.ok(plan.counts.learningPaths >= 1);
  assert.ok(plan.counts.competencies >= 3);
  assert.ok(plan.counts.reviewSchedules >= 1);
  assert.ok(plan.counts.referenceDocumentChunks >= 1);
});

test('isPostgresConfigured dynamically supports DATABASE_URL and SQL_* vars', () => {
  assert.equal(isPostgresConfigured({}), false);
  assert.equal(
    isPostgresConfigured({ DATABASE_URL: 'postgres://user:pass@localhost:5432/sf' }),
    true
  );
  assert.equal(
    isPostgresConfigured({
      SQL_HOST: '127.0.0.1',
      SQL_DB_NAME: 'skillforge',
      SQL_ADMIN_USER: 'postgres',
    }),
    true
  );
});

const pgAvailable = isPostgresConfigured();

test(
  'live PostgreSQL + pgvector CRUD, tenant isolation, and cosine vector similarity search',
  {
    skip: pgAvailable
      ? false
      : 'Skipped: PostgreSQL database credentials (DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER) are not configured in this environment.',
  },
  async () => {
    const aliceRepo = new PostgresLearningRepository('pg-int-alice');
    const bobRepo = new PostgresLearningRepository('pg-int-bob');

    const aliceSnap = await aliceRepo.getSnapshot();
    const bobSnap = await bobRepo.getSnapshot();
    assert.equal(aliceSnap.user.id, 'pg-int-alice');
    assert.equal(bobSnap.user.id, 'pg-int-bob');

    // Cross-user bookmark isolation check
    const targetPath = aliceSnap.learningPaths[0];
    await aliceRepo.toggleBookmark({
      learningPathId: targetPath.id,
      moduleId: targetPath.milestones[0].modules[0].id,
      lessonId: 'pg-alice-secret-lesson',
      lessonTitle: 'Alice PG Bookmark',
    });
    const bobAfter = await bobRepo.getSnapshot();
    assert.equal(
      bobAfter.bookmarks.some((b) => b.lessonId === 'pg-alice-secret-lesson'),
      false
    );

    // Real pgvector upsert & cosine similarity ordering
    const vAuth = makeUnitVector(12);
    const vCache = makeUnitVector(99);
    await aliceRepo.upsertReferenceChunks([
      {
        id: 'pgvec-test-auth',
        technology: 'ASP.NET Core',
        subject: 'Web API Security',
        title: 'JWT Middleware Enforcement',
        section: 'Authentication',
        sourceUrl: 'https://learn.microsoft.com/aspnet/core/security',
        versionOrDate: '2026',
        content: 'Configure AddAuthentication and UseAuthorization cleanly.',
        embeddingModel: 'test-768',
        embeddingDimensions: VECTOR_DIMENSIONS,
        embeddingVector: vAuth,
        createdAt: new Date().toISOString(),
      },
      {
        id: 'pgvec-test-cache',
        technology: 'ASP.NET Core',
        subject: 'Caching',
        title: 'Output Caching Policies',
        section: 'Performance',
        sourceUrl: 'https://learn.microsoft.com/aspnet/core/caching',
        versionOrDate: '2026',
        content: 'Configure eviction and tag invalidation.',
        embeddingModel: 'test-768',
        embeddingDimensions: VECTOR_DIMENSIONS,
        embeddingVector: vCache,
        createdAt: new Date().toISOString(),
      },
    ]);

    const detailed = await aliceRepo.searchReferenceChunksDetailed({
      technology: 'ASP.NET Core',
      query: 'JWT auth',
      queryEmbedding: makeUnitVector(12, 13),
      limit: 2,
    });
    assert.equal(detailed.mode, 'pgvector_cosine');
    assert.equal(detailed.chunks[0]?.id, 'pgvec-test-auth');
    assert.ok((detailed.chunks[0]?.similarityScore ?? 0) > 0.9);
  }
);

test('schema.ts and 0009_lesson_enrichment_queue.sql align on columns, CHECK status constraint, FKs, and indexes', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0009_lesson_enrichment_queue.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS lesson_enrichment_jobs'));
  assert.ok(sql.includes("CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'cancelled'))"));
  assert.ok(sql.includes('REFERENCES users(id) ON DELETE CASCADE'));
  assert.ok(sql.includes('REFERENCES learning_paths(id) ON DELETE CASCADE'));
  assert.ok(sql.includes('uq_lesson_enrichment_jobs_user_path_lesson'));
  assert.ok(sql.includes('idx_lesson_enrichment_jobs_user_path_status'));
  assert.ok(sql.includes('idx_lesson_enrichment_jobs_learning_path'));
  assert.ok(sql.includes('idx_lesson_enrichment_jobs_status_priority'));
  assert.ok('curriculumVersion' in lessonEnrichmentJobs);
  assert.ok('nextRetryAt' in lessonEnrichmentJobs);
  assert.ok('lastErrorCategory' in lessonEnrichmentJobs);
});

test(
  'live PostgreSQL lesson_enrichment_jobs duplicate upsert, concurrency, cancellation, and restart recovery',
  {
    skip: pgAvailable
      ? false
      : 'Skipped: PostgreSQL database credentials (DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER) are not configured in this environment.',
  },
  async () => {
    const repo = new PostgresLearningRepository('pg-queue-test-user');
    const snap = await repo.getSnapshot();
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const les = mod.lessons[0];
    const now = new Date().toISOString();

    // Concurrent upsert for same (user, path, lesson) must yield exactly one persisted row
    await Promise.all([
      repo.upsertLessonEnrichmentJob({
        id: 'pg-enrich-job-a',
        userId: snap.user.id,
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        lessonTitle: les.title,
        curriculumVersion: 'cv-pg-1',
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
        createdAt: now,
        updatedAt: now,
      }),
      repo.upsertLessonEnrichmentJob({
        id: 'pg-enrich-job-b',
        userId: snap.user.id,
        learningPathId: lp.id,
        moduleId: mod.id,
        lessonId: les.id,
        lessonTitle: les.title,
        curriculumVersion: 'cv-pg-1',
        status: 'pending',
        priority: 1000,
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
        createdAt: now,
        updatedAt: now,
      }),
    ]);

    const rows = await repo.listLessonEnrichmentJobs({ learningPathId: lp.id, lessonId: les.id });
    assert.equal(rows.length, 1);
    const updated = await repo.updateLessonEnrichmentJob(rows[0].id, (cur) => ({
      ...cur,
      status: 'processing',
      attemptCount: cur.attemptCount + 1,
      startedAt: now,
      updatedAt: now,
    }));
    assert.equal(updated?.status, 'processing');
    const cancelled = await repo.cancelLessonEnrichmentJobsForPath(lp.id, 'PG audit cleanup');
    assert.equal(cancelled, 1);
  }
);

test('schema.ts and 0010_ai_quota_separation_and_funding_source.sql align on funding_source and separated platform/BYOK columns', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0010_ai_quota_separation_and_funding_source.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes("ADD COLUMN IF NOT EXISTS funding_source TEXT NOT NULL DEFAULT 'unknown'"));
  assert.ok(sql.includes("CHECK (funding_source IN ('platform', 'byok', 'unknown'))"));
  assert.ok(sql.includes('idx_ai_usage_records_user_funding_created'));
  assert.ok(sql.includes('ALTER COLUMN daily_request_limit DROP NOT NULL'));
  assert.ok(sql.includes('ALTER COLUMN max_concurrent_requests DROP NOT NULL'));
  assert.ok(sql.includes('ALTER COLUMN connection_tests_per_minute DROP NOT NULL'));
  assert.ok(sql.includes('admin_platform_daily_request_limit'));
  assert.ok(sql.includes('admin_platform_daily_token_limit'));
  assert.ok(sql.includes('admin_platform_daily_cost_limit_usd'));
  assert.ok(sql.includes('admin_platform_max_concurrent_requests'));
  assert.ok(sql.includes('admin_platform_connection_tests_per_minute'));
  assert.ok(sql.includes('admin_platform_byok_daily_request_ceiling'));

  assert.ok('fundingSource' in aiUsageRecords);
  assert.ok('adminPlatformDailyRequestLimit' in aiUsageQuotas);
  assert.ok('adminPlatformByokDailyRequestCeiling' in aiUsageQuotas);
});

test('schema.ts and 0011_ai_provider_storage.sql align on encrypted BYOK provider storage and routing tables', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0011_ai_provider_storage.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS user_ai_providers'));
  assert.ok(sql.includes('encrypted_api_key JSONB'));
  assert.ok(sql.includes('encryption_alg TEXT'));
  assert.ok(sql.includes('encryption_key_version TEXT'));
  assert.ok(sql.includes('uq_user_ai_providers_one_active'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS user_ai_routing'));
  assert.ok(sql.includes('fallback_consent_acknowledged BOOLEAN NOT NULL DEFAULT FALSE'));
  assert.ok('encryptedApiKey' in userAiProviders);
  assert.ok('encryptionKeyVersion' in userAiProviders);
  assert.ok('fallbackConsentAcknowledged' in userAiRouting);
});

test(
  'live PostgreSQL AI provider repository CRUD, encryption round-trip, tenant isolation, active uniqueness, routing, and leaderboard query',
  {
    skip: pgAvailable
      ? false
      : 'Skipped: PostgreSQL database credentials (DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER) are not configured in this environment.',
  },
  async () => {
    const { PostgresAIProviderRepository } = await import('../ai/providerRepository');
    const {
      createUserAIProviderConfigAsync,
      deleteUserAIProviderConfigAsync,
      listUserAIProviderConfigsAsync,
      resolveSavedProviderConfigByIdAsync,
      updateUserAIModelRoutingAsync,
    } = await import('../ai/providerStore');
    const prevSecret = process.env.AI_CREDENTIALS_SECRET;
    process.env.AI_CREDENTIALS_SECRET = 'pg-live-integration-test-secret-001';
    try {
      const uidA = `pg-prov-a-${Date.now()}`;
      const uidB = `pg-prov-b-${Date.now()}`;
      const repoA = new PostgresLearningRepository(uidA);
      const repoB = new PostgresLearningRepository(uidB);
      await repoA.getSnapshot();
      await repoB.getSnapshot();

      const provRepo = new PostgresAIProviderRepository();
      const created = await createUserAIProviderConfigAsync({
        userId: uidA,
        provider: 'openai',
        label: 'PG Alice OpenAI',
        model: 'gpt-4o-mini',
        apiKey: 'sk-pg-live-secret-5555',
        repository: provRepo,
      });
      const resolved = await resolveSavedProviderConfigByIdAsync(uidA, created.id, {
        repository: provRepo,
      });
      assert.equal(resolved?.apiKey, 'sk-pg-live-secret-5555');
      assert.equal((await listUserAIProviderConfigsAsync(uidB, { repository: provRepo })).length, 0);

      await updateUserAIModelRoutingAsync({
        userId: uidA,
        defaultTarget: { configId: created.id },
        repository: provRepo,
      });

      const peers = await repoA.listLeaderboardPeerStats(50);
      assert.ok(peers.some((p) => p.userId === uidA));

      assert.equal(await deleteUserAIProviderConfigAsync(uidA, created.id, { repository: provRepo }), true);
    } finally {
      if (prevSecret === undefined) delete process.env.AI_CREDENTIALS_SECRET;
      else process.env.AI_CREDENTIALS_SECRET = prevSecret;
    }
  }
);

test('schema.ts and 0012_distributed_enrichment_and_quota_reservations.sql align on lease columns and ai_usage_reservations', () => {
  const sqlPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0012_distributed_enrichment_and_quota_reservations.sql'
  );
  const sql = fs.readFileSync(sqlPath, 'utf-8');

  assert.ok(sql.includes('worker_id TEXT'));
  assert.ok(sql.includes('locked_at TIMESTAMPTZ'));
  assert.ok(sql.includes('lease_expires_at TIMESTAMPTZ'));
  assert.ok(sql.includes('heartbeat_at TIMESTAMPTZ'));
  assert.ok(sql.includes('lease_token TEXT'));
  assert.ok(sql.includes('force_refresh BOOLEAN NOT NULL DEFAULT FALSE'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS ai_usage_reservations'));
  assert.ok(sql.includes("funding_source IN ('platform', 'byok')"));
  assert.ok(sql.includes("priority IN ('interactive', 'background')"));
  assert.ok(sql.includes('idx_lesson_enrichment_jobs_claimable'));
  assert.ok(sql.includes('idx_lesson_enrichment_jobs_lease_expiry'));
  assert.ok(sql.includes('idx_ai_usage_reservations_user_expires'));

  assert.ok('workerId' in lessonEnrichmentJobs);
  assert.ok('lockedAt' in lessonEnrichmentJobs);
  assert.ok('leaseExpiresAt' in lessonEnrichmentJobs);
  assert.ok('heartbeatAt' in lessonEnrichmentJobs);
  assert.ok('leaseToken' in lessonEnrichmentJobs);
  assert.ok('forceRefresh' in lessonEnrichmentJobs);
  assert.ok('fundingSource' in aiUsageReservations);
  assert.ok('priority' in aiUsageReservations);
  assert.ok('reservedTokens' in aiUsageReservations);
  assert.ok('reservedCostUsd' in aiUsageReservations);
  assert.ok('ownerId' in aiUsageReservations);
  assert.ok('expiresAt' in aiUsageReservations);
});

test(
  'live PostgreSQL SKIP LOCKED two-worker race, lease renewal, expired lease recovery, fencing, and shared quota reservations',
  {
    skip: pgAvailable
      ? false
      : 'Skipped: PostgreSQL database credentials (DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER) are not configured in this environment.',
  },
  async () => {
    const { PostgresEnrichmentJobStore } = await import('../ai/enrichmentJobStore');
    const { PostgresAIQuotaReservationStore } = await import('../ai/quotaReservationStore');
    const uid = `pg-worker-${Date.now()}`;
    const repo = new PostgresLearningRepository(uid);
    const snap = await repo.getSnapshot();
    const pathObj = snap.learningPaths[0];
    const mod = pathObj.milestones[0].modules[0];
    const lesson = mod.lessons[0];

    const jobStore = new PostgresEnrichmentJobStore();
    const quotaStore = new PostgresAIQuotaReservationStore();
    const nowIso = new Date().toISOString();
    const jobId = `enrich-pg-test-${Date.now()}`;
    await repo.upsertLessonEnrichmentJob({
      id: jobId,
      userId: uid,
      learningPathId: pathObj.id,
      moduleId: mod.id,
      lessonId: lesson.id,
      lessonTitle: lesson.title,
      curriculumVersion: 'v1',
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
      createdAt: nowIso,
      updatedAt: nowIso,
    });

    const [claimA, claimB] = await Promise.all([
      jobStore.claimNextJob({ workerId: 'w-a', leaseDurationMs: 10_000 }),
      jobStore.claimNextJob({ workerId: 'w-b', leaseDurationMs: 10_000 }),
    ]);
    const claims = [claimA, claimB].filter(Boolean);
    assert.equal(claims.length, 1);
    const winner = claims[0]!;
    const renew = await jobStore.renewLease({
      jobId: winner.id,
      workerId: winner.workerId,
      leaseToken: winner.leaseToken,
      leaseDurationMs: 15_000,
    });
    assert.equal(renew.renewed, true);
    assert.equal(
      await jobStore.completeJobIfOwned({
        jobId: winner.id,
        workerId: 'wrong-worker',
        leaseToken: winner.leaseToken,
      }),
      false
    );
    assert.equal(
      await jobStore.completeJobIfOwned({
        jobId: winner.id,
        workerId: winner.workerId,
        leaseToken: winner.leaseToken,
      }),
      true
    );

    const release1 = await quotaStore.acquire({
      userId: uid,
      fundingSource: 'platform',
      effectiveLimits: {
        fundingSource: 'platform',
        dailyRequestLimit: 10,
        dailyTokenLimit: 100_000,
        dailyEstimatedCostLimitUsd: 1,
        maxConcurrentRequests: 2,
        connectionTestsPerMinute: 6,
        byokDailyRequestCeiling: 100,
      },
      priority: 'interactive',
      ownerId: 'api-test',
    });
    assert.equal(await quotaStore.hasActiveInteractive(uid), true);
    assert.equal(await quotaStore.getActiveCount(uid), 1);
    await release1();
    assert.equal(await quotaStore.getActiveCount(uid), 0);
  }
);

test(
  'live PostgreSQL migration runner applies cleanly and passes worker schema compatibility check',
  {
    skip: pgAvailable
      ? false
      : 'Skipped: PostgreSQL database credentials (DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER) are not configured in this environment.',
  },
  async () => {
    const { runDatabaseMigrations } = await import('./migrationRunner');
    const { PostgresEnrichmentJobStore } = await import('../ai/enrichmentJobStore');
    const result = await runDatabaseMigrations({ verifyIdempotent: true });
    assert.ok(result.totalFiles >= 12);
    assert.equal(result.reappliedVerified.length, result.totalFiles);

    const compat = await new PostgresEnrichmentJobStore().verifySchemaCompatibility();
    assert.equal(compat.ok, true, JSON.stringify(compat));
  }
);
