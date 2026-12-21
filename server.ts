import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');

import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { getSharedLessonEnrichmentQueueManager } from './server/ai/services/lessonEnrichmentQueue';
import { resolveRepositoryForLearner } from './server/data/repositoryFactory';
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

  app.listen(PORT, '0.0.0.0', () => {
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
}

startServer().catch((err) => {
  console.error('Failed to start SkillForge AI server:', err);
  process.exit(1);
});
