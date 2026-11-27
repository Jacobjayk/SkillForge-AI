import type { Request } from 'express';
import path from 'path';
import { isPostgresConfigured } from '../../src/db/index.ts';
import { FirestoreLearningRepository } from './firestoreRepository';
import { PostgresLearningRepository } from './postgresRepository';
import {
  FileLearningRepository,
  repository as defaultFileRepo,
  type LearningRepository,
} from './repository';

import { isProductionEnvironment } from '../middleware/auth';

const userFileRepos = new Map<string, LearningRepository>();

function sanitizeUid(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

/**
 * Selects the appropriate persistence repository for the request:
 * 1. In production (`NODE_ENV === 'production'`), rejects unauthenticated requests
 *    and forbids local FileLearningRepository fallback (`USE_LOCAL_UID_FALLBACK` or demo workspace).
 * 2. PostgreSQL + Drizzle ORM when configured via DATABASE_URL or SQL_HOST / SQL_DB_NAME / SQL_ADMIN_USER.
 * 3. Cloud Firestore multi-user repository when authenticated via Firebase Auth.
 * 4. Single-user local JSON repository (.skillforge-data/db.json) ONLY in local dev/test mode.
 */
export function resolveRepositoryForLearner(
  learner: Request['learner'],
  env: NodeJS.ProcessEnv = process.env
): LearningRepository {
  const isProd = isProductionEnvironment(env);

  if (isProd) {
    if (!learner || learner.authMode !== 'firebase_authenticated') {
      throw new Error(
        'Production security violation: authenticated learner identity is required (local workspace fallback is disabled in production).'
      );
    }
    if (env.USE_LOCAL_UID_FALLBACK === 'true') {
      throw new Error(
        'Production configuration error: USE_LOCAL_UID_FALLBACK is only permitted in local development/test environments.'
      );
    }
  }

  const effectiveLearner = learner ?? {
    uid: 'user-primary',
    email: 'learner@skillforge.local',
    displayName: 'Alex Rivera',
    authMode: 'local_workspace' as const,
  };

  if (isPostgresConfigured(env)) {
    return new PostgresLearningRepository(effectiveLearner.uid);
  }

  if (effectiveLearner.authMode === 'firebase_authenticated') {
    if (!isProd && env.USE_LOCAL_UID_FALLBACK === 'true') {
      const safe = sanitizeUid(effectiveLearner.uid);
      let repo = userFileRepos.get(safe);
      if (!repo) {
        repo = new FileLearningRepository(
          path.resolve(process.cwd(), '.skillforge-data', 'users', `${safe}.json`),
          {
            id: effectiveLearner.uid,
            email: effectiveLearner.email,
            displayName: effectiveLearner.displayName,
          }
        );
        userFileRepos.set(safe, repo);
      }
      return repo;
    }
    return new FirestoreLearningRepository(
      effectiveLearner.uid,
      effectiveLearner.email,
      effectiveLearner.displayName
    );
  }

  if (isProd) {
    throw new Error(
      'Production persistence error: no local JSON repository fallback allowed in production.'
    );
  }

  return defaultFileRepo;
}

export function getRepositoryForRequest(req: Request): LearningRepository {
  return resolveRepositoryForLearner(req.learner, process.env);
}
