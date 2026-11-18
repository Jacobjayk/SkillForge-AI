import fs from 'fs';
import path from 'path';
import type {
  Competency,
  CompetencyEvidence,
  KnowledgeGap,
  LabSubmission,
  ReviewAttempt,
  ReviewPrompt,
  ReviewSchedule,
  WorkspaceSnapshot,
} from '../shared/types';

const BASE_URL = process.env.SKILLFORGE_API_URL || 'http://localhost:3000/api';
const OUT_DIR = path.resolve(process.cwd(), '.skillforge-data', 'eval-runs', 'phase3');

async function jsonFetch<T>(
  endpoint: string,
  init?: RequestInit
): Promise<{ status: number; data: T }> {
  const res = await fetch(`${BASE_URL}${endpoint}`, init);
  const text = await res.text();
  const parsed = text ? (JSON.parse(text) as T) : ({} as T);
  return { status: res.status, data: parsed };
}

interface LabRunResponse {
  submission: LabSubmission;
  evidence?: CompetencyEvidence;
  competency?: Competency;
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('=== 1. Health & Security Boundary Checks ===');
  const health = await jsonFetch<{
    ok: boolean;
    geminiConfigured: boolean;
    labRuntimes: Record<string, boolean>;
  }>('/health');
  if (!health.data.ok) throw new Error('Health endpoint failed');
  console.log('Health:', JSON.stringify(health.data));

  const badAuth = await jsonFetch<{ error: string }>('/workspace', {
    headers: { Authorization: 'Bearer invalid-token-value' },
  });
  if (badAuth.status !== 401) {
    throw new Error(`Expected 401 for invalid Bearer token, got ${badAuth.status}`);
  }
  console.log('Invalid Bearer token rejected:', badAuth.status);

  const spoofRes = await jsonFetch<{ error: string }>('/workspace?userId=spoof-other-user');
  if (spoofRes.status !== 403) {
    throw new Error(`Expected 403 for cross-tenant spoof, got ${spoofRes.status}`);
  }
  console.log('Cross-tenant query spoof rejected:', spoofRes.status);

  console.log('\n=== 2. Spaced Repetition Prompt + Submission + Transition Check ===');
  const snapRes = await jsonFetch<WorkspaceSnapshot>('/workspace');
  const firstSchedule = snapRes.data.reviewSchedules[0];
  if (!firstSchedule) throw new Error('No seeded review schedule found');

  const promptRes = await jsonFetch<ReviewPrompt>(
    `/reviews/${firstSchedule.id}/prompt`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'applied_scenario' }),
    }
  );
  if (promptRes.status !== 200 || !promptRes.data.prompt) {
    throw new Error(`Retention prompt generation failed: ${promptRes.status}`);
  }
  console.log(
    `Generated retention prompt (${promptRes.data.format}): ${promptRes.data.prompt.slice(0, 120)}...`
  );

  // Submit intentionally weak answer to verify honest failure + demotion
  const weakSubmit = await jsonFetch<{
    schedule: ReviewSchedule;
    attempt: ReviewAttempt;
    competency: Competency;
    evidence: CompetencyEvidence;
    gapCreated?: KnowledgeGap;
  }>(`/reviews/${firstSchedule.id}/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format: promptRes.data.format,
      prompt: promptRes.data.prompt,
      expectedCriteria: promptRes.data.expectedCriteria,
      rubric: promptRes.data.rubric,
      learnerAnswer: 'Just make everything singleton so there is only one instance everywhere.',
      assisted: false,
    }),
  });
  if (weakSubmit.status !== 200) {
    throw new Error(`Retention submit failed: ${weakSubmit.status}`);
  }
  console.log(
    `Retention weak answer graded: score=${weakSubmit.data.attempt.scorePercent}% passed=${weakSubmit.data.attempt.passed} nextIntervalDays=${weakSubmit.data.schedule.intervalDays} compStatus=${weakSubmit.data.competency.status} gapCreated=${Boolean(weakSubmit.data.gapCreated)}`
  );

  console.log('\n=== 3. Isolated Sandbox Execution + AI Advisory Review Check ===');
  const exRes = await jsonFetch<{
    exercises: Array<{ id: string; title: string; language: string; starterFiles: unknown[] }>;
    runtimes: Record<string, boolean>;
  }>('/labs/exercises');
  if (exRes.status !== 200 || exRes.data.exercises.length === 0) {
    throw new Error('Failed to load lab exercises');
  }

  const jsEx = exRes.data.exercises.find((e) => e.id === 'lab-js-token-bucket')!;
  const pyEx = exRes.data.exercises.find((e) => e.id === 'lab-py-lru-cache')!;
  const goEx = exRes.data.exercises.find((e) => e.id === 'lab-go-worker-pool')!;

  const jsRun = await jsonFetch<LabRunResponse>('/labs/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      exerciseId: jsEx.id,
      exerciseTitle: jsEx.title,
      language: 'javascript',
      files: jsEx.starterFiles,
    }),
  });
  const pyRun = await jsonFetch<LabRunResponse>('/labs/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      exerciseId: pyEx.id,
      exerciseTitle: pyEx.title,
      language: 'python',
      files: pyEx.starterFiles,
    }),
  });
  const secRun = await jsonFetch<LabRunResponse>('/labs/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      exerciseId: jsEx.id,
      exerciseTitle: jsEx.title,
      language: 'javascript',
      files: [
        {
          name: 'rateLimiter.js',
          language: 'javascript',
          content: `const fs = require('fs'); module.exports = { createTokenBucket: () => fs.readdirSync('/') };`,
        },
      ],
    }),
  });
  const goRun = await jsonFetch<LabRunResponse>('/labs/run', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      exerciseId: goEx.id,
      exerciseTitle: goEx.title,
      language: 'go',
      files: goEx.starterFiles,
    }),
  });

  if (jsRun.data.submission.executionResult.status !== 'passed') {
    throw new Error(`Expected JS lab pass, got ${jsRun.data.submission.executionResult.status}`);
  }
  if (pyRun.data.submission.executionResult.status !== 'passed') {
    throw new Error(`Expected Python lab pass, got ${pyRun.data.submission.executionResult.status}`);
  }
  if (secRun.data.submission.executionResult.status !== 'security_blocked') {
    throw new Error(`Expected security_blocked, got ${secRun.data.submission.executionResult.status}`);
  }
  if (goRun.data.submission.executionResult.status !== 'unavailable_runtime') {
    throw new Error(`Expected unavailable_runtime for Go, got ${goRun.data.submission.executionResult.status}`);
  }

  console.log(
    `JS sandbox=${jsRun.data.submission.executionResult.status} (${jsRun.data.submission.executionResult.passedTests}/${jsRun.data.submission.executionResult.totalTests}) | Py sandbox=${pyRun.data.submission.executionResult.status} (${pyRun.data.submission.executionResult.passedTests}/${pyRun.data.submission.executionResult.totalTests}) | SecGuard=${secRun.data.submission.executionResult.status} | Go=${goRun.data.submission.executionResult.status}`
  );

  const advReview = await jsonFetch<{ advisoryReview: string }>(
    `/labs/${jsRun.data.submission.id}/review`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
  );
  if (advReview.status !== 200 || !advReview.data.advisoryReview) {
    throw new Error(`Advisory lab review failed: ${advReview.status}`);
  }
  console.log(`Advisory AI review received (${advReview.data.advisoryReview.length} chars)`);

  const report = {
    executedAt: new Date().toISOString(),
    health: health.data,
    securityBoundaries: {
      invalidBearerStatus: badAuth.status,
      crossTenantSpoofStatus: spoofRes.status,
    },
    retentionReview: {
      scheduleId: firstSchedule.id,
      prompt: promptRes.data,
      weakSubmissionResult: weakSubmit.data,
    },
    sandboxRuns: {
      javascript: jsRun.data.submission.executionResult,
      python: pyRun.data.submission.executionResult,
      securityBlocked: secRun.data.submission.executionResult,
      goUnavailable: goRun.data.submission.executionResult,
      advisoryReviewLength: advReview.data.advisoryReview.length,
    },
  };

  fs.writeFileSync(
    path.join(OUT_DIR, '_phase3_live_api_checks.json'),
    JSON.stringify(report, null, 2),
    'utf-8'
  );

  await jsonFetch('/workspace/reset', { method: 'POST' });
  console.log(`\nSaved Phase 3 live API checks to ${OUT_DIR}/_phase3_live_api_checks.json and reset workspace.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
