import 'dotenv/config';
import { closePgPool, getPgPool, isPostgresConfigured } from './src/db/index.ts';
import { resolveAIProviderRepository } from './server/ai/providerRepository';
import { PostgresAIQuotaReservationStore } from './server/ai/quotaReservationStore';
import { PostgresEnrichmentJobStore } from './server/ai/enrichmentJobStore';
import { LessonEnrichmentWorker } from './server/ai/services/lessonEnrichmentWorker';
import { WorkerHealthServer } from './server/ai/services/workerHealthServer';
import { PostgresLearningRepository } from './server/data/postgresRepository';

async function main() {
  if (!isPostgresConfigured()) {
    console.error(
      '[EnrichmentWorker] FATAL: PostgreSQL is not configured. Set DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER.'
    );
    process.exit(1);
  }

  const jobStore = new PostgresEnrichmentJobStore();
  const worker = new LessonEnrichmentWorker({
    jobStore,
    repoFactory: (userId) => new PostgresLearningRepository(userId),
    providerRepository: resolveAIProviderRepository(),
    quotaReservationStore: new PostgresAIQuotaReservationStore(),
  });

  const healthDisabled = process.env.WORKER_HEALTH_PORT === '0';
  const healthServer = healthDisabled
    ? null
    : new WorkerHealthServer({
        workerId: worker.workerId,
        getStats: () => worker.getStats(),
        checkReady: async () => {
          await getPgPool().query('SELECT 1');
          return true;
        },
      });

  if (healthServer) {
    await healthServer.start();
    const addr = healthServer.getAddress();
    console.log(
      `[EnrichmentWorker:${worker.workerId}] Health probe listening on http://${addr?.host ?? '0.0.0.0'}:${addr?.port ?? 3001}`
    );
  }

  // Fail clearly before accepting any jobs if migrations 0011/0012 are missing.
  try {
    await worker.verifySchemaCompatibility();
  } catch (err) {
    healthServer?.setState('unhealthy');
    console.error(
      `[EnrichmentWorker:${worker.workerId}] FATAL: ${err instanceof Error ? err.message : String(err)}`
    );
    await healthServer?.close();
    await closePgPool().catch(() => undefined);
    process.exit(1);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    healthServer?.setState('stopping');
    console.log(`[EnrichmentWorker:${worker.workerId}] Received ${signal}, shutting down gracefully...`);
    try {
      await worker.stop({ graceful: true });
      healthServer?.setState('stopped');
      await healthServer?.close();
      await closePgPool();
      console.log('[EnrichmentWorker] Stats:', JSON.stringify(worker.getStats()));
      process.exit(0);
    } catch (err) {
      healthServer?.setState('unhealthy');
      console.error(
        '[EnrichmentWorker] Error during shutdown:',
        err instanceof Error ? err.message : String(err)
      );
      await healthServer?.close().catch(() => undefined);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  worker.start();
  healthServer?.setState('ready');
}

void main().catch((err) => {
  console.error(
    '[EnrichmentWorker] Fatal startup error:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
