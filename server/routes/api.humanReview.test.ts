import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type {
  AdaptiveAssessmentActionResponse,
  AdaptiveAssessmentSessionPublic,
  HumanReviewActionResponse,
  HumanReviewDetailResponse,
  HumanReviewRecord,
  WorkspaceSnapshot,
} from '../../shared/types';
import type { PracticeGeminiClientLike } from '../ai/services/adaptivePracticeService';
import { createApiRouter } from './api';

function createHumanReviewTestAi(): PracticeGeminiClientLike {
  let callIndex = 0;
  const scenarioBank = [
    {
      domain: 'E-Commerce Checkout Microservice',
      detail: 'resolves per-cart pricing pipelines inside a long-lived worker pool under peak holiday traffic',
    },
    {
      domain: 'Aviation Telemetry Ingestion',
      detail: 'aggregates flight transponder bursts across long-running background daemon partitions',
    },
    {
      domain: 'Hospital Claims Reconciliation',
      detail: 'exports encrypted insurance settlement batches without leaking patient tenant state',
    },
    {
      domain: 'Maritime Container Routing',
      detail: 'computes berth schedules while refreshing customs tariff snapshots per vessel arrival',
    },
    {
      domain: 'Energy Substation Telemetry',
      detail: 'monitors transformer harmonics across regional feeders without exhausting socket pools',
    },
    {
      domain: 'FinTech Ledger Settlement',
      detail: 'reconciles intraday clearing entries with strict per-transaction isolation boundaries',
    },
    {
      domain: 'Airport Baggage Dispatch',
      detail: 'routes conveyor diverter events across terminal zones with ephemeral tracking contexts',
    },
    {
      domain: 'Cloud CDN Edge Purger',
      detail: 'invalidates regional cache manifests while respecting per-request tenant credentials',
    },
    {
      domain: 'Rail Signaling Diagnostics',
      detail: 'evaluates interlocking telemetry frames across distributed wayside relay controllers',
    },
    {
      domain: 'Genome Sequencing Pipeline',
      detail: 'schedules short-lived alignment workers from a shared cluster orchestrator process',
    },
    {
      domain: 'Autonomous Drone Fleet Hub',
      detail: 'processes waypoint telemetry packets while isolating per-sortie flight recorders',
    },
    {
      domain: 'Streaming Ad Auction Engine',
      detail: 'evaluates real-time bid modifiers across multi-region campaign budgets',
    },
    {
      domain: 'Smart Warehouse Robotics',
      detail: 'coordinates aisle picking trajectories with transient inventory lock scopes',
    },
    {
      domain: 'Satellite Ground Station',
      detail: 'decodes orbital pass payloads across concurrent antenna downlink streams',
    },
    {
      domain: 'Municipal Water Grid Monitor',
      detail: 'tracks reservoir valve pressure anomalies across distributed sensor gateways',
    },
    {
      domain: 'Digital Music Royalty Ledger',
      detail: 'aggregates micro-payout streams per licensing territory with strict scope isolation',
    },
  ];
  return {
    models: {
      generateContent: async (args) => {
        const contents = String(args.contents ?? '');

        if (contents.includes('REQUIRED SLOTS')) {
          callIndex += 1;
          const slotLines = contents
            .split('\n')
            .filter((line) => line.trim().startsWith('{"slotIndex":'));
          const slots = slotLines.map((line) => JSON.parse(line));

          const items = slots.map((slot: any, idx: number) => {
            const picked =
              scenarioBank[(idx + (callIndex - 1) * 3) % scenarioBank.length];
            const base: Record<string, unknown> = {
              slotIndex: slot.slotIndex,
              title: `${picked.domain} Assessment Task #${callIndex}.${slot.slotIndex + 1}`,
              prompt: `In the ${picked.domain} platform, an engineering team ${picked.detail} (audit cycle ${callIndex}, item ${slot.slotIndex + 1}). Evaluate "${slot.objectiveText}" for "${slot.competencyTitle}" using format ${slot.format}.`,
              scenarioContext: `${picked.domain} production run ${callIndex}.`,
              instructions: ['Identify the core mechanism and safeguard cleanly.'],
              estimatedMinutes: 6,
              expectedAnswer: 'Use IServiceScopeFactory for per-operation scopes.',
              rubricCriteria: [
                {
                  id: `c1-${slot.slotIndex}`,
                  description: 'Identifies lifetime boundary risk accurately',
                  weight: 100,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance:
                'Award partial credit when lifetime mismatch is noted without factory code.',
              hints: [
                {
                  level: 1,
                  prompt: 'Compare outer vs inner service lifetime.',
                  guidance: 'Scoped cannot safely outlive its originating scope.',
                },
              ],
              referenceSolution:
                'Create and dispose an explicit scope per request/job via IServiceScopeFactory.',
              explanation:
                'Prevents captive dependency state leakage across concurrent requests.',
            };

            if (slot.format === 'multiple_choice') {
              base.options = [
                { id: 'A', label: 'Use static singleton field' },
                { id: 'B', label: 'Use IServiceScopeFactory per operation' },
                { id: 'C', label: 'Ignore lifetime rules' },
              ];
              base.correctOptionIds = ['B'];
            } else if (slot.format === 'multiple_select') {
              base.options = [
                { id: 'A', label: 'Create scope per unit of work' },
                { id: 'B', label: 'Dispose scope when work finishes' },
                { id: 'C', label: 'Cache DbContext in static list' },
              ];
              base.correctOptionIds = ['A', 'B'];
            } else if (slot.format === 'numerical') {
              base.expectedNumericValue = 25;
              base.numericTolerance = 0.5;
              base.numericUnit = 'ms';
            } else if (
              slot.format === 'code_writing' ||
              slot.format === 'debugging'
            ) {
              base.codeLanguage = 'javascript';
              base.starterCode =
                'function computeScopeWeight(n) {\n  return n;\n}\nmodule.exports = { computeScopeWeight };';
              base.sandboxTestCode =
                "const assert = require('assert');\nconst { computeScopeWeight } = require('./solution.js');\nconst tests = [{ name: 'doubles', fn: () => assert.strictEqual(computeScopeWeight(3), 6) }];";
            }

            return base;
          });

          return { text: JSON.stringify({ items }) };
        }

        const submissionMatch = contents.match(
          /LEARNER SUBMISSION\n([\s\S]*?)\n\nGRADING RULES/
        );
        const submissionText = (submissionMatch?.[1] ?? '').trim().toLowerCase();

        if (submissionText.includes('ambiguous_trigger')) {
          return {
            text: JSON.stringify({
              outcome: 'ambiguous',
              scorePercent: 58,
              feedbackSummary: 'Borderline written answer; flagged for human review.',
              criterionResults: [
                {
                  criterionId: 'c1-0',
                  description: 'Identifies lifetime boundary risk',
                  met: 'partial',
                  scorePercent: 58,
                  feedback: 'Needs human review.',
                },
              ],
              reasoningGaps: ['Clarify per-operation scope disposal.'],
              detectedMisconceptions: [],
              suggestedNextSteps: ['Wait for human verification.'],
              uncertaintyNote: 'Ambiguous wording requires human verification.',
            }),
          };
        }

        return {
          text: JSON.stringify({
            outcome: 'correct',
            scorePercent: 90,
            feedbackSummary: 'Solid explanation.',
            criterionResults: [
              {
                criterionId: 'c1-0',
                description: 'Identifies lifetime boundary risk',
                met: 'full',
                scorePercent: 90,
                feedback: 'Clear and accurate.',
              },
            ],
            reasoningGaps: [],
            detectedMisconceptions: [],
            suggestedNextSteps: [],
          }),
        };
      },
    },
  };
}

async function startHumanReviewTestServer() {
  const runTag = `${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
  const aliceUid = `hr-alice-${runTag}`;
  const bobUid = `hr-bob-${runTag}`;
  const rev1Uid = `hr-rev1-${runTag}`;
  const rev2Uid = `hr-rev2-${runTag}`;
  const adminUid = `hr-admin-${runTag}`;
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      adaptiveAssessmentAiClient: createHumanReviewTestAi(),
      adaptiveAssessmentSandboxRunner: async ({
        submissionId,
        language,
        learnerCode,
      }) => {
        const blocked = learnerCode.includes('require("fs")');
        const passed = !blocked && learnerCode.includes('return n * 2');
        return {
          id: `exec-${submissionId}`,
          submissionId,
          language,
          status: blocked ? 'security_blocked' : passed ? 'passed' : 'failed',
          passed,
          totalTests: 1,
          passedTests: passed ? 1 : 0,
          durationMs: 12,
          timedOut: false,
          stdout: passed ? 'PASS' : '',
          stderr: blocked ? 'Blocked fs access' : passed ? '' : 'FAIL',
          testResults: [
            {
              name: 'doubles',
              passed,
              durationMs: 2,
            },
          ],
          sandboxIsolation: {
            mode: 'dev_subprocess',
            productionMultiTenantSafe: false,
            separateProcess: true,
            strippedEnv: true,
            ephemeralWorkspaceCleaned: true,
            networkGuardApplied: false,
            timeoutMs: 5000,
            maxOutputBytes: 65536,
          },
          executedAt: new Date().toISOString(),
        };
      },
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return { uid: aliceUid, email: 'alice@test.io', name: 'Alice' };
        }
        if (token === 'token-alice-reviewer-claim') {
          return {
            uid: aliceUid,
            email: 'alice@test.io',
            name: 'Alice',
            reviewer: true,
          };
        }
        if (token === 'token-bob') {
          return { uid: bobUid, email: 'bob@test.io', name: 'Bob' };
        }
        if (token === 'token-rev1') {
          return {
            uid: rev1Uid,
            email: 'rev1@test.io',
            name: 'Reviewer One',
            role: 'reviewer',
          };
        }
        if (token === 'token-rev2') {
          return {
            uid: rev2Uid,
            email: 'rev2@test.io',
            name: 'Reviewer Two',
            reviewer: true,
          };
        }
        if (token === 'token-admin') {
          return {
            uid: adminUid,
            email: 'admin@test.io',
            name: 'Admin One',
            admin: true,
          };
        }
        throw new Error('Invalid token');
      },
    })
  );

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  const testUids = new Set([aliceUid, bobUid, rev1Uid, rev2Uid, adminUid]);

  return {
    baseUrl,
    aliceUid,
    bobUid,
    rev1Uid,
    rev2Uid,
    adminUid,
    close: async () => {
      if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
      else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
      await new Promise<void>((res) => server.close(() => res()));

      const usersDir = path.resolve(process.cwd(), '.skillforge-data', 'users');
      for (const uid of testUids) {
        const f = path.join(usersDir, `${uid}.json`);
        if (fs.existsSync(f)) fs.rmSync(f, { force: true });
      }
      const sharedStoreFile = path.resolve(
        process.cwd(),
        '.skillforge-data',
        'human-reviews.json'
      );
      if (fs.existsSync(sharedStoreFile)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(sharedStoreFile, 'utf-8'));
          parsed.humanReviews = (parsed.humanReviews ?? []).filter(
            (r: { learnerUserId?: string }) => !testUids.has(r.learnerUserId ?? '')
          );
          parsed.humanReviewAuditEvents = (
            parsed.humanReviewAuditEvents ?? []
          ).filter(
            (e: { learnerUserId?: string }) => !testUids.has(e.learnerUserId ?? '')
          );
          fs.writeFileSync(sharedStoreFile, JSON.stringify(parsed, null, 2), 'utf-8');
        } catch {
          // ignore cleanup parse issues
        }
      }
    },
  };
}

function buildMixedSubmissionForItem(
  item: AdaptiveAssessmentSessionPublic['items'][number],
  options: { ambiguousWritten?: boolean; blockCode?: boolean } = {}
) {
  if (item.format === 'multiple_choice') {
    return { selectedOptionIds: ['B'] };
  }
  if (item.format === 'multiple_select') {
    return { selectedOptionIds: ['A', 'B'] };
  }
  if (item.format === 'numerical') {
    return { numericResponse: '25' };
  }
  if (item.format === 'code_writing' || item.format === 'debugging') {
    return {
      codeResponse: options.blockCode
        ? 'require("fs").readFileSync("/etc/passwd");'
        : 'function computeScopeWeight(n) {\n  return n * 2;\n}\nmodule.exports = { computeScopeWeight };',
    };
  }
  return {
    textResponse: options.ambiguousWritten
      ? 'ambiguous_trigger singleton holds scoped instance'
      : 'Inject IServiceScopeFactory and dispose per-operation scopes cleanly.',
  };
}

async function apiJson<T>(
  baseUrl: string,
  route: string,
  token: string,
  init?: RequestInit
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

test('Human Review API enforces server-side auth, self-review block, anti-spoofing, escalation, concurrency, idempotency, and audit integrity', async () => {
  const srv = await startHumanReviewTestServer();
  try {
    // 1. Alice starts an assessment and submits an ambiguous written answer -> awaiting_review
    const snapRes = await apiJson<WorkspaceSnapshot>(
      srv.baseUrl,
      '/workspace',
      'token-alice'
    );
    assert.equal(snapRes.status, 200);
    const lp = snapRes.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];

    const startRes = await apiJson<AdaptiveAssessmentActionResponse>(
      srv.baseUrl,
      '/adaptive-assessments/sessions',
      'token-alice',
      {
        method: 'POST',
        body: JSON.stringify({
          learningPathId: lp.id,
          assessmentType: 'module',
          moduleId: mod.id,
          targetItemCount: 3,
        }),
      }
    );
    assert.equal(startRes.status, 201);
    const session = startRes.body.session;

    const inlineResponses: Record<string, unknown> = {};
    for (const item of session.items) {
      inlineResponses[item.id] = buildMixedSubmissionForItem(item, {
        ambiguousWritten: true,
      });
    }

    const submitRes = await apiJson<AdaptiveAssessmentActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/sessions/${session.id}/submit`,
      'token-alice',
      {
        method: 'POST',
        body: JSON.stringify({
          responses: inlineResponses,
          expectedVersion: session.version,
          clientRequestId: 'alice-submit-1',
        }),
      }
    );
    assert.equal(submitRes.status, 200);
    assert.equal(submitRes.body.session.status, 'awaiting_review');
    assert.ok(submitRes.body.humanReview);
    const reviewId = submitRes.body.humanReview!.id;

    // 2. Learner-safe session review endpoint works for Alice (and not Bob)
    const aliceReviewStatus = await apiJson<{
      sessionId: string;
      status: string;
      humanReview: { id: string; status: string };
    }>(
      srv.baseUrl,
      `/adaptive-assessments/sessions/${session.id}/review`,
      'token-alice'
    );
    assert.equal(aliceReviewStatus.status, 200);
    assert.equal(aliceReviewStatus.body.humanReview.id, reviewId);
    assert.equal(
      JSON.stringify(aliceReviewStatus.body).includes('assignedReviewerEmail'),
      false
    );

    const bobSessionReview = await apiJson<{ error: string }>(
      srv.baseUrl,
      `/adaptive-assessments/sessions/${session.id}/review`,
      'token-bob'
    );
    assert.equal(bobSessionReview.status, 404);

    // 3. Non-reviewer Bob is rejected with 403 REVIEWER_REQUIRED
    const bobList = await apiJson<{ code: string }>(
      srv.baseUrl,
      '/adaptive-assessments/reviews',
      'token-bob'
    );
    assert.equal(bobList.status, 403);
    assert.equal(bobList.body.code, 'REVIEWER_REQUIRED');

    const bobClaim = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-bob',
      { method: 'POST', body: JSON.stringify({}) }
    );
    assert.equal(bobClaim.status, 403);
    assert.equal(bobClaim.body.code, 'REVIEWER_REQUIRED');

    // 4. Spoofed reviewer headers and body fields are rejected with 403 SPOOFED_REVIEWER_IDENTITY_FORBIDDEN
    const spoofHeaderRes = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-bob',
      {
        method: 'POST',
        headers: { 'x-reviewer-role': 'admin' },
        body: JSON.stringify({}),
      }
    );
    assert.equal(spoofHeaderRes.status, 403);
    assert.equal(spoofHeaderRes.body.code, 'SPOOFED_REVIEWER_IDENTITY_FORBIDDEN');

    const spoofBodyRes = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({ assignedReviewerId: srv.rev2Uid }),
      }
    );
    assert.equal(spoofBodyRes.status, 403);
    assert.equal(spoofBodyRes.body.code, 'SPOOFED_REVIEWER_IDENTITY_FORBIDDEN');

    // 5. Self-review is forbidden even if Alice has a reviewer token claim!
    const aliceSelfQueue = await apiJson<{ reviews: HumanReviewRecord[] }>(
      srv.baseUrl,
      '/adaptive-assessments/reviews',
      'token-alice-reviewer-claim'
    );
    assert.equal(aliceSelfQueue.status, 200);
    assert.equal(
      aliceSelfQueue.body.reviews.some((r) => r.id === reviewId),
      false
    );

    const aliceSelfDetail = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}`,
      'token-alice-reviewer-claim'
    );
    assert.equal(aliceSelfDetail.status, 403);
    assert.equal(aliceSelfDetail.body.code, 'SELF_REVIEW_FORBIDDEN');

    const aliceSelfClaim = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-alice-reviewer-claim',
      { method: 'POST', body: JSON.stringify({}) }
    );
    assert.equal(aliceSelfClaim.status, 403);
    assert.equal(aliceSelfClaim.body.code, 'SELF_REVIEW_FORBIDDEN');

    // 6. Reviewer 1 lists queue, retrieves full detail, claims, starts review, escalates
    const rev1Queue = await apiJson<{ reviews: HumanReviewRecord[] }>(
      srv.baseUrl,
      '/adaptive-assessments/reviews?status=pending',
      'token-rev1'
    );
    assert.equal(rev1Queue.status, 200);
    assert.equal(rev1Queue.body.reviews.some((r) => r.id === reviewId), true);

    const detailRes = await apiJson<HumanReviewDetailResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}`,
      'token-rev1'
    );
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.review.id, reviewId);
    assert.ok(detailRes.body.assessment);
    assert.equal(detailRes.body.auditEvents.length, 1);
    assert.equal(detailRes.body.auditEvents[0].eventType, 'created');
    assert.ok(detailRes.body.auditEvents[0].originalEvaluationsSnapshot);

    const claim1 = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: 1, clientRequestId: 'c-1' }),
      }
    );
    assert.equal(claim1.status, 200);
    assert.equal(claim1.body.review.status, 'claimed');
    assert.equal(claim1.body.review.assignedReviewerId, srv.rev1Uid);

    // Concurrent claim by Reviewer 2 fails with 409
    const rev2ClaimConflict = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-rev2',
      { method: 'POST', body: JSON.stringify({}) }
    );
    assert.equal(rev2ClaimConflict.status, 409);
    assert.equal(rev2ClaimConflict.body.code, 'REVIEW_ALREADY_CLAIMED');

    const startRev1 = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/start-review`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: 2, clientRequestId: 's-1' }),
      }
    );
    assert.equal(startRev1.status, 200);
    assert.equal(startRev1.body.review.status, 'in_review');

    const escalateRev1 = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/escalate`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({
          rationale: 'Escalating to senior domain reviewer.',
          expectedVersion: 3,
          clientRequestId: 'esc-1',
        }),
      }
    );
    assert.equal(escalateRev1.status, 200);
    assert.equal(escalateRev1.body.review.status, 'in_review');
    assert.equal(escalateRev1.body.review.escalated, true);
    assert.equal(escalateRev1.body.review.assignedReviewerId, null);

    // 7. Reviewer 2 claims escalated review, adjusts ambiguous item, resolves
    const claimEsc = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/claim`,
      'token-rev2',
      {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: 4, clientRequestId: 'c-esc-2' }),
      }
    );
    assert.equal(claimEsc.status, 200);
    assert.equal(claimEsc.body.review.assignedReviewerId, srv.rev2Uid);

    const flaggedItemId = claimEsc.body.review.itemsRequiringReview[0].itemId;
    const origScore =
      detailRes.body.assessment!.itemEvaluations.find(
        (e) => e.itemId === flaggedItemId
      )!.scorePercent;

    const resolveRes = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/resolve`,
      'token-rev2',
      {
        method: 'POST',
        body: JSON.stringify({
          decision: 'adjust_evaluation',
          rationale: 'Learner response demonstrates sound scope lifetime understanding.',
          itemAdjustments: [
            {
              itemId: flaggedItemId,
              adjustedScorePercent: 86,
              adjustedPassed: true,
              adjustmentNote: 'Verified conceptually sound.',
            },
          ],
          expectedVersion: 5,
          clientRequestId: 'res-2',
        }),
      }
    );
    assert.equal(resolveRes.status, 200);
    assert.equal(resolveRes.body.review.status, 'resolved');
    assert.equal(resolveRes.body.session!.status, 'completed');
    assert.equal(resolveRes.body.evidenceRecorded!.length >= 1, true);
    // Original itemEvaluations on session and review remain preserved!
    assert.equal(
      resolveRes.body.review.originalItemEvaluations.find(
        (e) => e.itemId === flaggedItemId
      )!.scorePercent,
      origScore
    );
    assert.equal(
      resolveRes.body.session!.itemEvaluations!.find(
        (e) => e.itemId === flaggedItemId
      )!.scorePercent,
      origScore
    );
    // Phase 4.0 single-session mastery restriction preserved
    assert.notEqual(
      resolveRes.body.updatedKnowledgeNodes![0].proficiency,
      'mastered'
    );

    // Duplicate clientRequestId replays without error or extra evidence
    const replayRes = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/resolve`,
      'token-rev2',
      {
        method: 'POST',
        body: JSON.stringify({
          decision: 'adjust_evaluation',
          rationale: 'Retry',
          itemAdjustments: [
            { itemId: flaggedItemId, adjustedScorePercent: 86, adjustedPassed: true },
          ],
          clientRequestId: 'res-2',
        }),
      }
    );
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body.idempotentReplay, true);
    assert.equal(replayRes.body.evidenceRecorded!.length, 0);

    // Audit history endpoint contains complete trail
    const historyRes = await apiJson<{
      reviewId: string;
      status: string;
      auditEvents: Array<{ eventType: string; actorUserId: string }>;
    }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${reviewId}/history`,
      'token-rev2'
    );
    assert.equal(historyRes.status, 200);
    assert.deepEqual(
      historyRes.body.auditEvents.map((e) => e.eventType),
      [
        'created',
        'claimed',
        'review_started',
        'escalated',
        'claimed',
        'decision_recorded',
      ]
    );
  } finally {
    await srv.close();
  }
});

test('Human Review API enforces Phase 4.0 caps (assisted <= 70), security-blocked guard, reject_evidence, request_resubmission, dismiss, and cancel', async () => {
  const srv = await startHumanReviewTestServer();
  try {
    const snapRes = await apiJson<WorkspaceSnapshot>(
      srv.baseUrl,
      '/workspace',
      'token-alice'
    );
    const lp = snapRes.body.learningPaths[0];
    const mod = lp.milestones[0].modules[0];

    // Helper to create & submit an awaiting_review assessment for Alice
    const submitForReview = async (opts: {
      assisted?: boolean;
      blockCode?: boolean;
    }) => {
      const start = await apiJson<AdaptiveAssessmentActionResponse>(
        srv.baseUrl,
        '/adaptive-assessments/sessions',
        'token-alice',
        {
          method: 'POST',
          body: JSON.stringify({
            learningPathId: lp.id,
            assessmentType: 'competency',
            moduleId: mod.id,
            competencyId: mod.competencyIds[0],
            targetItemCount: 3,
          }),
        }
      );
      assert.equal(start.status, 201);
      const responses: Record<string, unknown> = {};
      for (const item of start.body.session.items) {
        responses[item.id] = buildMixedSubmissionForItem(item, {
          ambiguousWritten: true,
          blockCode: opts.blockCode,
        });
      }
      const sub = await apiJson<AdaptiveAssessmentActionResponse>(
        srv.baseUrl,
        `/adaptive-assessments/sessions/${start.body.session.id}/submit`,
        'token-alice',
        {
          method: 'POST',
          body: JSON.stringify({
            selfReportedAssisted: Boolean(opts.assisted),
            responses,
            expectedVersion: start.body.session.version,
          }),
        }
      );
      assert.equal(sub.status, 200);
      assert.equal(sub.body.session.status, 'awaiting_review');
      return {
        session: sub.body.session,
        reviewId: sub.body.humanReview!.id,
      };
    };

    // Case A: Assisted assessment accepted -> confidence stays capped <= 70
    const caseA = await submitForReview({ assisted: true });
    await apiJson(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseA.reviewId}/claim`,
      'token-rev1',
      { method: 'POST', body: JSON.stringify({}) }
    );
    const acceptA = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseA.reviewId}/resolve`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({
          decision: 'accept_evaluation',
          rationale: 'Accepting assisted assessment evaluation.',
        }),
      }
    );
    assert.equal(acceptA.status, 200);
    assert.equal(acceptA.body.evidenceRecorded![0].assisted, true);
    assert.equal(acceptA.body.updatedKnowledgeNodes![0].confidenceScore <= 70, true);

    // Case B: Security-blocked coding item cannot be overridden via adjust_evaluation; then reject_evidence promotes zero evidence
    const caseB = await submitForReview({ blockCode: true });
    await apiJson(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseB.reviewId}/claim`,
      'token-rev1',
      { method: 'POST', body: JSON.stringify({}) }
    );
    const blockedCodeItem = caseB.session.items.find(
      (i) => i.format === 'code_writing' || i.format === 'debugging'
    );
    if (blockedCodeItem) {
      const bypassAttempt = await apiJson<{ code: string }>(
        srv.baseUrl,
        `/adaptive-assessments/reviews/${caseB.reviewId}/resolve`,
        'token-rev1',
        {
          method: 'POST',
          body: JSON.stringify({
            decision: 'adjust_evaluation',
            rationale: 'Attempting to pass blocked code item.',
            itemAdjustments: [
              {
                itemId: blockedCodeItem.id,
                adjustedScorePercent: 100,
                adjustedPassed: true,
              },
            ],
          }),
        }
      );
      assert.equal(bypassAttempt.status, 400);
      assert.equal(bypassAttempt.body.code, 'CANNOT_BYPASS_SECURITY_BLOCKED_ITEM');
    }

    const rejectB = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseB.reviewId}/resolve`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({
          decision: 'reject_evidence',
          rationale: 'Sandbox security violation invalidates assessment attempt.',
        }),
      }
    );
    assert.equal(rejectB.status, 200);
    assert.equal(rejectB.body.review.decision, 'reject_evidence');
    assert.equal(rejectB.body.evidenceRecorded!.length, 0);

    // Case C: request_resubmission promotes zero evidence & sets resubmissionRequested
    const caseC = await submitForReview({});
    await apiJson(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseC.reviewId}/claim`,
      'token-rev1',
      { method: 'POST', body: JSON.stringify({}) }
    );
    const resubC = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseC.reviewId}/request-resubmission`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({
          rationale: 'Please provide concrete code snippet.',
          resubmissionInstructions: 'Include IServiceScopeFactory disposal.',
        }),
      }
    );
    assert.equal(resubC.status, 200);
    assert.equal(resubC.body.review.status, 'resolved');
    assert.equal(resubC.body.session!.resubmissionRequested, true);
    assert.equal(resubC.body.evidenceRecorded!.length, 0);

    // Terminal state rejects subsequent mutations
    const afterTerminal = await apiJson<{ code: string }>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseC.reviewId}/dismiss`,
      'token-admin',
      {
        method: 'POST',
        body: JSON.stringify({ rationale: 'Too late.' }),
      }
    );
    assert.equal(afterTerminal.status, 409);
    assert.equal(afterTerminal.body.code, 'INVALID_REVIEW_TRANSITION');

    // Case D: dismiss and cancel flows
    const caseD = await submitForReview({});
    const cancelD = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseD.reviewId}/cancel`,
      'token-admin',
      {
        method: 'POST',
        body: JSON.stringify({ rationale: 'Cancelled pending queue cleanup.' }),
      }
    );
    assert.equal(cancelD.status, 200);
    assert.equal(cancelD.body.review.status, 'cancelled');
    assert.equal(cancelD.body.evidenceRecorded!.length, 0);

    const caseE = await submitForReview({});
    await apiJson(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseE.reviewId}/claim`,
      'token-rev1',
      { method: 'POST', body: JSON.stringify({}) }
    );
    const dismissE = await apiJson<HumanReviewActionResponse>(
      srv.baseUrl,
      `/adaptive-assessments/reviews/${caseE.reviewId}/dismiss`,
      'token-rev1',
      {
        method: 'POST',
        body: JSON.stringify({ rationale: 'Dismissed without mastery promotion.' }),
      }
    );
    assert.equal(dismissE.status, 200);
    assert.equal(dismissE.body.review.status, 'dismissed');
    assert.equal(dismissE.body.evidenceRecorded!.length, 0);
  } finally {
    await srv.close();
  }
});
