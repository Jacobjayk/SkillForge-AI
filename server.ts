import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import 'dotenv/config';
import express from 'express';
import path from 'path';
import { getSharedLessonEnrichmentQueueManager } from './server/ai/services/lessonEnrichmentQueue';
import { resolveRepositoryForLearner } from './server/data/repositoryFactory';
import { closePgPool } from './src/db/index.ts';
import { isProductionEnvironment } from './server/middleware/auth';
import { apiRouter } from './server/routes/api';

function resolvePort(): number {
  const idx = process.argv.indexOf('--port');
  if (idx !== -1 && process.argv[idx + 1]) {
    const cliPort = Number(process.argv[idx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const eqArg = process.argv.find((a) => a.startsWith('--port='));
  if (eqArg) {
    const cliPort = Number(eqArg.split('=')[1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const envPort = Number(process.env.PORT || 3000);
  if (process.env.NGINX_PORT && String(envPort) === process.env.NGINX_PORT) {
    return Number(process.env.DEFAULT_APP_PORT || 3000);
  }
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
}

const PORT = resolvePort();
const IS_PROD = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  if (process.env.NODE_ENV !== 'test') {
    app.use('/api', (req, res, next) => {
      const startedAt = Date.now();
      res.on('finish', () => {
        const durationMs = Date.now() - startedAt;
        console.log(
          `[API] ${req.method} ${req.originalUrl.split('?')[0]} ${res.statusCode} (${durationMs}ms)`
        );
      });
      next();
    });
  }

  app.use('/api', apiRouter);

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`SkillForge AI server listening on http://localhost:${PORT}`);
    // Recover persisted background lesson enrichment jobs on startup only when
    // running the embedded local worker (production uses standalone worker.ts).
    const queue = getSharedLessonEnrichmentQueueManager();
    if (!isProductionEnvironment(process.env) && !queue.isExternalWorkerMode()) {
      try {
        const defaultRepo = resolveRepositoryForLearner(undefined, process.env);
        void defaultRepo
          .getSnapshot()
          .then((snap) =>
            queue.ensureRecovered(
              snap.user.id || 'user-primary',
              defaultRepo
            )
          )
          .catch(() => undefined);
      } catch {
        // Ignore if production persistence rejects unauthenticated default repo
      }
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[API] Received ${signal}, shutting down gracefully...`);
    const forceTimer = setTimeout(() => {
      console.warn('[API] Forced exit after graceful shutdown timeout.');
      process.exit(1);
    }, Number(process.env.API_SHUTDOWN_TIMEOUT_MS || 20_000));
    forceTimer.unref?.();

    httpServer.close((err) => {
      void (async () => {
        if (err) {
          console.error('[API] Error closing HTTP server:', err.message);
        }
        await closePgPool().catch(() => undefined);
        clearTimeout(forceTimer);
        process.exit(err ? 1 : 0);
      })();
    });
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start SkillForge AI server:', err);
  process.exit(1);
});
