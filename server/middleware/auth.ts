import type { NextFunction, Request, Response } from 'express';
import { getAdminAuth } from '../lib/firebaseAdmin';

export interface AuthenticatedLearner {
  uid: string;
  email: string;
  displayName: string;
  authMode: 'firebase_authenticated' | 'local_workspace';
}

export interface DecodedTokenPayload {
  uid: string;
  email?: string;
  name?: string;
}

declare global {
  namespace Express {
    interface Request {
      learner?: AuthenticatedLearner;
    }
  }
}

export interface AuthMiddlewareOptions {
  verifyIdToken?: (token: string) => Promise<DecodedTokenPayload>;
  requireAuth?: () => boolean;
}

export function isProductionEnvironment(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return env.NODE_ENV === 'production';
}

export function shouldRequireAuthentication(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (isProductionEnvironment(env)) {
    return true;
  }
  return env.REQUIRE_AUTH === 'true';
}

/**
 * Verifies incoming Firebase ID token (Authorization: Bearer <idToken>).
 * - In production (`NODE_ENV === 'production'`), authentication is ALWAYS required;
 *   local workspace fallback is strictly disabled.
 * - In local/dev preview without `REQUIRE_AUTH=true`, unauthenticated requests
 *   map to the local demo workspace (`user-primary`).
 * - Any invalid, expired, malformed, or missing-uid Bearer token is always rejected with 401.
 */
export function createAuthMiddleware(options?: AuthMiddlewareOptions) {
  const verifyToken =
    options?.verifyIdToken ??
    ((token: string) => getAdminAuth().verifyIdToken(token));
  const shouldRequireAuth =
    options?.requireAuth ?? (() => shouldRequireAuthentication());

  return async function resolveLearnerIdentityMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    if (req.path === '/health' && req.method === 'GET') {
      next();
      return;
    }

    const authHeader = req.headers.authorization;
    if (authHeader !== undefined) {
      if (!authHeader.startsWith('Bearer ')) {
        res.status(401).json({
          error: 'Malformed Authorization header: expected Bearer <idToken>.',
        });
        return;
      }
      const token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        res.status(401).json({ error: 'Empty Bearer token.' });
        return;
      }
      try {
        const decoded = await verifyToken(token);
        if (!decoded || typeof decoded.uid !== 'string' || !decoded.uid.trim()) {
          res.status(401).json({
            error: 'Invalid authentication token: missing learner UID.',
          });
          return;
        }
        req.learner = {
          uid: decoded.uid.trim(),
          email: decoded.email || `${decoded.uid.trim()}@skillforge.user`,
          displayName:
            (typeof decoded.name === 'string' && decoded.name.trim()) ||
            decoded.email?.split('@')[0] ||
            'Learner',
          authMode: 'firebase_authenticated',
        };
        next();
        return;
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : '';
        const isExpired =
          rawMsg.toLowerCase().includes('expired') ||
          (typeof (err as { code?: unknown })?.code === 'string' &&
            String((err as { code: string }).code).includes('id-token-expired'));
        res.status(401).json({
          error: isExpired
            ? 'Authentication token expired. Please sign in again.'
            : rawMsg
              ? `Invalid authentication token: ${rawMsg}`
              : 'Invalid authentication token.',
        });
        return;
      }
    }

    if (shouldRequireAuth()) {
      res.status(401).json({
        error: 'Authentication required: provide a valid Firebase Bearer token.',
      });
      return;
    }

    req.learner = {
      uid: 'user-primary',
      email: 'learner@skillforge.local',
      displayName: 'Alex Rivera',
      authMode: 'local_workspace',
    };
    next();
  };
}

export const resolveLearnerIdentity = createAuthMiddleware();
