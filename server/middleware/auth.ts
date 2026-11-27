import type { NextFunction, Request, Response } from 'express';
import { getAdminAuth } from '../lib/firebaseAdmin';

export interface AuthenticatedLearner {
  uid: string;
  email: string;
  displayName: string;
  authMode: 'firebase_authenticated' | 'local_workspace';
  emailVerified?: boolean;
  isReviewer?: boolean;
  isAdmin?: boolean;
}

export interface DecodedTokenPayload {
  uid: string;
  email?: string;
  name?: string;
  email_verified?: boolean;
  role?: string;
  roles?: string[];
  reviewer?: boolean;
  admin?: boolean;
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

function parseAllowlist(raw?: string): Set<string> {
  if (!raw || typeof raw !== 'string') return new Set();
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

/**
 * Resolves reviewer/admin privileges strictly from server-verified token claims
 * and server-configured allowlists (`REVIEWER_USER_IDS`, `REVIEWER_EMAILS`,
 * `ADMIN_USER_IDS`, `ADMIN_EMAILS`). Never inspects client headers or request body.
 */
export function resolveServerPrivileges(
  decoded: DecodedTokenPayload,
  env: NodeJS.ProcessEnv = process.env
): { isReviewer: boolean; isAdmin: boolean; emailVerified: boolean } {
  const uid = decoded.uid.trim();
  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  const emailVerified = decoded.email_verified === true;
  const isProd = isProductionEnvironment(env);

  const normalizedRoles = new Set<string>(
    Array.isArray(decoded.roles)
      ? decoded.roles
          .filter((r): r is string => typeof r === 'string')
          .map((r) => r.trim().toLowerCase())
      : []
  );
  if (typeof decoded.role === 'string' && decoded.role.trim()) {
    normalizedRoles.add(decoded.role.trim().toLowerCase());
  }

  const adminIds = parseAllowlist(env.ADMIN_USER_IDS);
  const adminEmails = new Set(
    [...parseAllowlist(env.ADMIN_EMAILS)].map((e) => e.toLowerCase())
  );
  const reviewerIds = parseAllowlist(env.REVIEWER_USER_IDS);
  const reviewerEmails = new Set(
    [...parseAllowlist(env.REVIEWER_EMAILS)].map((e) => e.toLowerCase())
  );

  // Email-based allowlist matching requires verified email in production (or when email_verified is explicitly false, reject).
  const canMatchEmail =
    Boolean(email) && (isProd ? emailVerified : decoded.email_verified !== false);

  const isAdmin =
    decoded.admin === true ||
    normalizedRoles.has('admin') ||
    adminIds.has(uid) ||
    (canMatchEmail && adminEmails.has(email));

  const isReviewer =
    isAdmin ||
    decoded.reviewer === true ||
    normalizedRoles.has('reviewer') ||
    reviewerIds.has(uid) ||
    (canMatchEmail && reviewerEmails.has(email));

  return { isReviewer, isAdmin, emailVerified };
}

/**
 * Verifies incoming Firebase ID token (Authorization: Bearer <idToken>).
 * - In production (`NODE_ENV === 'production'`), authentication is ALWAYS required;
 *   local workspace fallback is strictly disabled.
 * - In local/dev preview without `REQUIRE_AUTH=true`, unauthenticated requests
 *   map to the local demo workspace (`user-primary`) with NO reviewer privileges.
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
        const privileges = resolveServerPrivileges(decoded);
        req.learner = {
          uid: decoded.uid.trim(),
          email: decoded.email || `${decoded.uid.trim()}@skillforge.user`,
          displayName:
            (typeof decoded.name === 'string' && decoded.name.trim()) ||
            decoded.email?.split('@')[0] ||
            'Learner',
          authMode: 'firebase_authenticated',
          emailVerified: privileges.emailVerified,
          isReviewer: privileges.isReviewer,
          isAdmin: privileges.isAdmin,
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
      emailVerified: false,
      isReviewer: false,
      isAdmin: false,
    };
    next();
  };
}

export const resolveLearnerIdentity = createAuthMiddleware();
