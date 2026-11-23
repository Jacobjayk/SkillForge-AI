# SkillForge AI — Firestore Security Specification (Phase 0 TDD)

## 1. Core Data Invariants
1. **Strict Multi-Tenant Isolation**: Every document under `/users/{userId}/...` belongs strictly to `request.auth.uid == userId`. Cross-user reads, lists, writes, or deletes are denied unconditionally.
2. **PII Split-Collection Isolation**: Sensitive PII (`email`) resides strictly inside `/users/{userId}/private/info` and is readable/writable only by verified owner `request.auth.uid == userId` (`email_verified == true`). Display names live separately in `/users/{userId}/public/profile`.
3. **Zero Client-Only Privilege or Role Fields**: Clients cannot inject arbitrary role flags (`isAdmin`, `role`, `verified`, `masteredOverride`) via shadow fields — enforced by strict `keys().hasAll(...) && keys().hasOnly(...)` and `affectedKeys().hasOnly(...)`.
4. **Immutable Ownership & Temporal Integrity**: `uid` cannot change on update (`incoming().uid == existing().uid`) and `updatedAt` must equal `request.time`.
5. **Path Variable Hardening & Resource Sizing**: Every `{userId}` and `{docId}` path variable must satisfy `isValidId(id)` (`^[a-zA-Z0-9_-]+$`, `<= 128` chars), and string fields enforce explicit `.size()` bounds.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Cross-Tenant Read**: User B attempts `get` on `/users/userA/private/info`. -> `PERMISSION_DENIED`
2. **Cross-Tenant Write**: User B attempts `set` on `/users/userA/public/profile` with User B's `uid`. -> `PERMISSION_DENIED`
3. **Ghost Shadow Field Injection**: User A attempts `create` on `/users/userA/public/profile` with `{ uid: 'userA', displayName: 'Alice', updatedAt: serverTimestamp(), isAdmin: true }`. -> `PERMISSION_DENIED`
4. **UID Spoofing**: User A attempts `create` on `/users/userA/private/info` with `{ uid: 'userB', email: 'a@b.com', updatedAt: serverTimestamp() }`. -> `PERMISSION_DENIED`
5. **Unverified Email Bypass**: Unauthenticated or `email_verified: false` user attempts `write` to `/users/userA/private/info`. -> `PERMISSION_DENIED`
6. **Client Timestamp Forgery**: User A sends `updatedAt: "2020-01-01T00:00:00Z"` instead of `request.time` (`serverTimestamp()`). -> `PERMISSION_DENIED`
7. **Denial-of-Wallet Oversized DisplayName**: User A sends `displayName` of 5,000 characters on `/users/userA/public/profile`. -> `PERMISSION_DENIED`
8. **ID Path Poisoning**: Request targets doc ID containing 300 chars or slashes/special characters (`userA$bad`). -> `PERMISSION_DENIED`
9. **Immutable UID Mutation on Update**: User A attempts update changing `uid` on `/users/userA/public/profile`. -> `PERMISSION_DENIED`
10. **PII Leak into Public Doc**: User A attempts to store `email` field in `/users/userA/public/profile`. -> `PERMISSION_DENIED`
11. **Wildcard Collection Scraping**: User A queries `/users` or unknown top-level collection `/admin` via `list`. -> `PERMISSION_DENIED`
12. **Client Direct Mutation of Server-Managed Workspace**: Client SDK attempts `create`/`update`/`delete` on `/users/userA/workspace/state` bypassing server anti-inflation / verification gates. -> `PERMISSION_DENIED` (server uses Admin SDK).
13. **Client Tampering with Server-Managed Tutoring Sessions**: Client SDK attempts direct `create`/`update`/`delete` on `/users/userA/tutoringSessions/{sessionId}` (e.g., forging `stage: 'completed'` or `verificationTask.passed: true`), or User B attempts `get`/`list` on User A's tutoring sessions. -> `PERMISSION_DENIED`.
14. **Client Tampering or Answer Extraction on Server-Managed Practice Sessions**: Client SDK attempts direct `create`/`update`/`delete` on `/users/userA/practiceSessions/{sessionId}` (e.g., forging `attempts` or `scorePercent: 100`), or User B attempts `get`/`list` on User A's practice sessions, or even owner attempts direct client-SDK `get`/`list` to inspect unsubmitted server-held expected answers (`expectedAnswer`, `correctOptionIds`, `rubricCriteria`). -> `PERMISSION_DENIED` (practiceSessions are strictly server-only via Admin SDK so client SDK can never read unsubmitted answer keys).
15. **Client Tampering or Answer Extraction on Adaptive Assessment Blueprints & Sessions**: Client SDK attempts direct `create`/`update`/`delete` on `/users/userA/assessmentBlueprints/{blueprintId}` or `/users/userA/adaptiveAssessmentSessions/{sessionId}` (e.g., forging `status: 'completed'`, `passed: true`, or altering `expiresAt`), or User B attempts `get`/`list` on User A's blueprints/sessions, or even owner attempts direct client-SDK `get`/`list` on `adaptiveAssessmentSessions` to inspect unsubmitted answer keys (`correctOptionIds`, `expectedAnswer`, `expectedNumericValue`, `rubricCriteria`, `sandboxTestCode`). -> `PERMISSION_DENIED` (`assessmentBlueprints` allow owner-only reads and deny all client writes; `adaptiveAssessmentSessions` are strictly server-only via Admin SDK).



