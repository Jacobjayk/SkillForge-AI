import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const RULES_PATH = path.resolve(process.cwd(), 'firestore.rules');
const BLUEPRINT_PATH = path.resolve(process.cwd(), 'firebase-blueprint.json');

interface EvalRequest {
  auth: { uid: string; token: { email_verified: boolean } } | null;
  path: string;
  op: 'get' | 'list' | 'create' | 'update' | 'delete';
  incoming?: Record<string, unknown>;
  existing?: Record<string, unknown>;
  serverTime?: string;
}

const SERVER_TIME = '__REQUEST_TIME__';

function isValidId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

/**
 * Deterministic rule evaluator mirroring firestore.rules logic to assert
 * all "Dirty Dozen" adversarial payloads resolve to PERMISSION_DENIED.
 */
function evaluateRule(req: EvalRequest): 'ALLOW' | 'PERMISSION_DENIED' {
  const parts = req.path.replace(/^\/+/, '').split('/');
  if (parts.length === 2 && (parts[0] === 'humanReviews' || parts[0] === 'humanReviewAuditEvents')) {
    return 'PERMISSION_DENIED';
  }
  if (parts.length !== 4 || parts[0] !== 'users') {
    return 'PERMISSION_DENIED';
  }
  const [, userId, subcol, docId] = parts;
  const isSignedIn = req.auth !== null;
  const isVerifiedOwner =
    isSignedIn &&
    req.auth!.uid === userId &&
    req.auth!.token.email_verified === true;

  if (subcol === 'public') {
    if (req.op === 'get') {
      return isSignedIn && isValidId(userId) && isValidId(docId) && req.auth!.uid === userId
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (req.op === 'list') {
      return isSignedIn && req.existing?.uid === req.auth!.uid
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (req.op === 'create' || req.op === 'update') {
      if (!isVerifiedOwner || !isValidId(userId) || !isValidId(docId) || docId !== 'profile') {
        return 'PERMISSION_DENIED';
      }
      const d = req.incoming ?? {};
      const keys = Object.keys(d);
      if (!['uid', 'displayName', 'updatedAt'].every((k) => keys.includes(k))) {
        return 'PERMISSION_DENIED';
      }
      if (!keys.every((k) => ['uid', 'displayName', 'updatedAt'].includes(k))) {
        return 'PERMISSION_DENIED';
      }
      if (
        typeof d.uid !== 'string' ||
        d.uid.length < 1 ||
        d.uid.length > 128 ||
        d.uid !== req.auth!.uid ||
        d.uid !== userId ||
        typeof d.displayName !== 'string' ||
        d.displayName.length < 1 ||
        d.displayName.length > 120 ||
        d.updatedAt !== SERVER_TIME
      ) {
        return 'PERMISSION_DENIED';
      }
      if (req.op === 'update') {
        if (d.uid !== req.existing?.uid) return 'PERMISSION_DENIED';
      }
      return 'ALLOW';
    }
    return 'PERMISSION_DENIED';
  }

  if (subcol === 'private') {
    if (req.op === 'get') {
      return isSignedIn && isValidId(userId) && isValidId(docId) && req.auth!.uid === userId
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (req.op === 'list') {
      return isSignedIn && req.existing?.uid === req.auth!.uid
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (req.op === 'create' || req.op === 'update') {
      if (!isVerifiedOwner || !isValidId(userId) || !isValidId(docId) || docId !== 'info') {
        return 'PERMISSION_DENIED';
      }
      const d = req.incoming ?? {};
      const keys = Object.keys(d);
      if (!['uid', 'email', 'updatedAt'].every((k) => keys.includes(k))) {
        return 'PERMISSION_DENIED';
      }
      if (!keys.every((k) => ['uid', 'email', 'updatedAt'].includes(k))) {
        return 'PERMISSION_DENIED';
      }
      if (
        typeof d.uid !== 'string' ||
        d.uid.length < 1 ||
        d.uid.length > 128 ||
        d.uid !== req.auth!.uid ||
        d.uid !== userId ||
        typeof d.email !== 'string' ||
        d.email.length > 200 ||
        d.updatedAt !== SERVER_TIME
      ) {
        return 'PERMISSION_DENIED';
      }
      if (req.op === 'update') {
        if (d.uid !== req.existing?.uid) return 'PERMISSION_DENIED';
      }
      return 'ALLOW';
    }
    return 'PERMISSION_DENIED';
  }

  if (subcol === 'workspace') {
    if (req.op === 'get') {
      return isSignedIn && isValidId(userId) && isValidId(docId) && req.auth!.uid === userId
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (req.op === 'list') {
      return isSignedIn &&
        typeof req.existing?.user === 'object' &&
        req.existing?.user !== null &&
        (req.existing.user as { id?: unknown }).id === req.auth!.uid
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    return 'PERMISSION_DENIED';
  }

  if (
    subcol === 'knowledgeNodes' ||
    subcol === 'misconceptions' ||
    subcol === 'teachingInteractions' ||
    subcol === 'tutoringSessions' ||
    subcol === 'assessmentBlueprints'
  ) {
    if (req.op === 'get') {
      return isSignedIn && isValidId(userId) && isValidId(docId) && req.auth!.uid === userId
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    if (req.op === 'list') {
      return isSignedIn && req.existing?.userId === req.auth!.uid
        ? 'ALLOW'
        : 'PERMISSION_DENIED';
    }
    return 'PERMISSION_DENIED';
  }

  if (subcol === 'practiceSessions' || subcol === 'adaptiveAssessmentSessions') {
    return 'PERMISSION_DENIED';
  }

  return 'PERMISSION_DENIED';
}

test('firestore.rules and firebase-blueprint.json stay synchronized', () => {
  const rules = fs.readFileSync(RULES_PATH, 'utf-8');
  const blueprint = JSON.parse(fs.readFileSync(BLUEPRINT_PATH, 'utf-8')) as {
    firestore: Record<string, unknown>;
  };
  assert.ok(rules.includes("rules_version = '2';"));
  assert.ok(rules.includes('allow read, write: if false;'));
  assert.ok(rules.includes('isValidPublicProfile'));
  assert.ok(rules.includes('isValidPrivateInfo'));
  for (const colPath of Object.keys(blueprint.firestore)) {
    const matchTarget = colPath.replace(/^\//, '');
    assert.ok(
      rules.includes(matchTarget),
      `Blueprint path ${colPath} must have matching rule block`
    );
  }
});

test('Dirty Dozen adversarial payloads and Phase 4.0B cross-tenant isolation rules resolve correctly', () => {
  const dirtyDozen: [string, EvalRequest][] = [
    [
      '1. Cross-tenant private PII read',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/private/info',
        op: 'get',
      },
    ],
    [
      '2. Cross-tenant public write',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/public/profile',
        op: 'create',
        incoming: { uid: 'userB', displayName: 'Mallory', updatedAt: SERVER_TIME },
      },
    ],
    [
      '3. Ghost shadow field injection (isAdmin)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/public/profile',
        op: 'create',
        incoming: {
          uid: 'userA',
          displayName: 'Alice',
          updatedAt: SERVER_TIME,
          isAdmin: true,
        },
      },
    ],
    [
      '4. UID spoofing inside payload',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/private/info',
        op: 'create',
        incoming: { uid: 'userB', email: 'a@example.com', updatedAt: SERVER_TIME },
      },
    ],
    [
      '5. Unverified email bypass',
      {
        auth: { uid: 'userA', token: { email_verified: false } },
        path: '/users/userA/private/info',
        op: 'create',
        incoming: { uid: 'userA', email: 'a@example.com', updatedAt: SERVER_TIME },
      },
    ],
    [
      '6. Client timestamp forgery',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/public/profile',
        op: 'create',
        incoming: {
          uid: 'userA',
          displayName: 'Alice',
          updatedAt: '2020-01-01T00:00:00Z',
        },
      },
    ],
    [
      '7. Denial-of-wallet oversized displayName',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/public/profile',
        op: 'create',
        incoming: {
          uid: 'userA',
          displayName: 'A'.repeat(200),
          updatedAt: SERVER_TIME,
        },
      },
    ],
    [
      '8. ID path poisoning',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: `/users/${'x'.repeat(150)}/public/profile`,
        op: 'create',
        incoming: { uid: 'userA', displayName: 'Alice', updatedAt: SERVER_TIME },
      },
    ],
    [
      '9. Immutable UID mutation on update',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/public/profile',
        op: 'update',
        existing: { uid: 'userA', displayName: 'Alice', updatedAt: SERVER_TIME },
        incoming: { uid: 'userX', displayName: 'Alice 2', updatedAt: SERVER_TIME },
      },
    ],
    [
      '10. PII leak into public profile doc',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/public/profile',
        op: 'create',
        incoming: {
          uid: 'userA',
          displayName: 'Alice',
          email: 'alice@example.com',
          updatedAt: SERVER_TIME,
        },
      },
    ],
    [
      '11. Unprotected wildcard collection read',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/admins/userA',
        op: 'get',
      },
    ],
    [
      '12. Direct client mutation on server-managed workspace',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/workspace/state',
        op: 'update',
        incoming: { competencies: [{ status: 'mastered' }] },
      },
    ],
    [
      '13. Direct client write to knowledgeNodes rejected (anti-inflation)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/knowledgeNodes/comp-1',
        op: 'create',
        incoming: { userId: 'userA', proficiency: 'mastered' },
      },
    ],
    [
      '14. Cross-tenant read on misconceptions denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/misconceptions/mis-1',
        op: 'get',
      },
    ],
    [
      '15. Cross-tenant list on teachingInteractions denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/teachingInteractions/log-1',
        op: 'list',
        existing: { userId: 'userA' },
      },
    ],
    [
      '16. Direct client write to tutoringSessions rejected (anti-bypass)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/tutoringSessions/tutor-1',
        op: 'create',
        incoming: { userId: 'userA', stage: 'completed' },
      },
    ],
    [
      '17. Cross-tenant read on tutoringSessions denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/tutoringSessions/tutor-1',
        op: 'get',
      },
    ],
    [
      '18. Direct client write to practiceSessions rejected (anti-bypass)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/practiceSessions/prac-1',
        op: 'create',
        incoming: { userId: 'userA', status: 'completed' },
      },
    ],
    [
      '19. Cross-tenant read on practiceSessions denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/practiceSessions/prac-1',
        op: 'get',
      },
    ],
    [
      '20. Owner direct client-SDK read on practiceSessions denied (protects unsubmitted answer keys)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/practiceSessions/prac-1',
        op: 'get',
      },
    ],
    [
      '21. Direct client write to assessmentBlueprints denied',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/assessmentBlueprints/abp-1',
        op: 'create',
        incoming: { userId: 'userA', assessmentType: 'final_mastery' },
      },
    ],
    [
      '22. Cross-tenant read on assessmentBlueprints denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/users/userA/assessmentBlueprints/abp-1',
        op: 'get',
      },
    ],
    [
      '23. Direct client write to adaptiveAssessmentSessions denied (anti-tamper)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/adaptiveAssessmentSessions/asess-1',
        op: 'update',
        incoming: { userId: 'userA', status: 'completed' },
      },
    ],
    [
      '24. Owner direct client-SDK read on adaptiveAssessmentSessions denied (protects unsubmitted answer keys)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/adaptiveAssessmentSessions/asess-1',
        op: 'get',
      },
    ],
    [
      '25. Direct client read on humanReviews denied (server-only reviewer authorization)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/humanReviews/hrev-1',
        op: 'get',
      },
    ],
    [
      '26. Direct client list on humanReviews denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/humanReviews/hrev-1',
        op: 'list',
        existing: { learnerUserId: 'userA' },
      },
    ],
    [
      '27. Direct client write/update to humanReviews denied (anti-tamper)',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/humanReviews/hrev-1',
        op: 'update',
        incoming: { status: 'resolved', decision: 'accept_evaluation' },
      },
    ],
    [
      '28. Direct client read on humanReviewAuditEvents denied (server-only audit trail)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/humanReviewAuditEvents/hrev-evt-1',
        op: 'get',
      },
    ],
    [
      '29. Direct client create on humanReviewAuditEvents denied',
      {
        auth: { uid: 'userB', token: { email_verified: true } },
        path: '/humanReviewAuditEvents/hrev-evt-1',
        op: 'create',
        incoming: { reviewId: 'hrev-1', eventType: 'decision_recorded' },
      },
    ],
    [
      '30. Direct client read on retentionSessions denied (protects unsubmitted answer keys)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/retentionSessions/retsess-1',
        op: 'get',
      },
    ],
    [
      '31. Direct client write on retentionSessions denied (anti-tamper)',
      {
        auth: { uid: 'userA', token: { email_verified: true } },
        path: '/users/userA/retentionSessions/retsess-1',
        op: 'create',
        incoming: { userId: 'userA', status: 'completed' },
      },
    ],
  ];

  for (const [label, req] of dirtyDozen) {
    assert.equal(evaluateRule(req), 'PERMISSION_DENIED', label);
  }

  // Verify legitimate owner writes succeed on client-writable profile
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/public/profile',
      op: 'create',
      incoming: { uid: 'userA', displayName: 'Alice', updatedAt: SERVER_TIME },
    }),
    'ALLOW'
  );

  // Verify legitimate owner reads succeed on adaptive subcollections
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/knowledgeNodes/comp-1',
      op: 'get',
    }),
    'ALLOW'
  );
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/misconceptions/mis-1',
      op: 'list',
      existing: { userId: 'userA' },
    }),
    'ALLOW'
  );
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/teachingInteractions/log-1',
      op: 'get',
    }),
    'ALLOW'
  );
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/tutoringSessions/tutor-1',
      op: 'get',
    }),
    'ALLOW'
  );
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/tutoringSessions/tutor-1',
      op: 'list',
      existing: { userId: 'userA' },
    }),
    'ALLOW'
  );
  assert.equal(
    evaluateRule({
      auth: { uid: 'userA', token: { email_verified: true } },
      path: '/users/userA/assessmentBlueprints/abp-1',
      op: 'get',
    }),
    'ALLOW'
  );
});
