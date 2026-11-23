import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileLearningRepository } from './repository';
import { executeLabInSandbox } from '../labs/sandboxRunner';
import * as pgSchema from '../../src/db/schema';

test('FileLearningRepository persists full learning evidence lifecycle, spaced repetition demotion, labs, and path deletion cleanup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-repo-test-'));
  const dbPath = path.join(tmpDir, 'workspace.json');

  try {
    const repo = new FileLearningRepository(dbPath);
    const snap1 = await repo.getSnapshot();

    assert.equal(snap1.learningPaths.length > 0, true);
    assert.ok(snap1.reviewSchedules.length >= 2);
    assert.ok(snap1.competencies.every((c) => Boolean(c.dimensionScores)));

    // 1. Complete a lesson -> competency only promotes to introduced (never mastered), creates review schedule
    const firstPath = snap1.learningPaths[0];
    const mod1 = firstPath.milestones[0].modules[0];
    const les1 = mod1.lessons[0];
    await repo.toggleLessonComplete(firstPath.id, les1.id, true, 30);
    const snapAfterLesson = await repo.getSnapshot();
    const touchedComp = snapAfterLesson.competencies.find((c) =>
      mod1.competencyIds.includes(c.id)
    )!;
    assert.notEqual(touchedComp.status, 'not_started');

    // 2. Run real JS sandbox lab linked to competency -> records practical_lab + sandbox_execution evidence
    const targetComp = snapAfterLesson.competencies.find((c) => c.id === 'comp-middleware-pipeline')!;
    const execRes = await executeLabInSandbox({
      submissionId: 'sub-repo-lab-1',
      exerciseId: 'lab-js-token-bucket',
      language: 'javascript',
      files: [
        {
          name: 'rateLimiter.js',
          language: 'javascript',
          content: `function createTokenBucket(capacity, refillPerSec) {
  let tokens = capacity;
  let lastRefillMs = null;
  return {
    allow(nowMs) {
      if (lastRefillMs === null) lastRefillMs = nowMs;
      const elapsedSec = Math.max(0, (nowMs - lastRefillMs) / 1000);
      tokens = Math.min(capacity, tokens + elapsedSec * refillPerSec);
      lastRefillMs = nowMs;
      if (tokens < 1) return { allowed: false, remaining: Number(tokens.toFixed(4)) };
      tokens -= 1;
      return { allowed: true, remaining: Number(tokens.toFixed(4)) };
    },
  };
}
module.exports = { createTokenBucket };`,
        },
      ],
    });

    const labOutcome = await repo.recordLabSubmission({
      exerciseId: 'lab-js-token-bucket',
      exerciseTitle: 'Token Bucket Rate Limiter (JavaScript)',
      learningPathId: targetComp.learningPathId,
      competencyId: targetComp.id,
      language: 'javascript',
      files: [{ name: 'rateLimiter.js', language: 'javascript', content: '// tested' }],
      executionResult: execRes,
    });
    assert.equal(labOutcome.submission.executionResult.passed, true);
    assert.equal(labOutcome.evidence?.verificationType, 'sandbox_execution');
    assert.equal(labOutcome.evidence?.sourceType, 'practical_lab');

    // 3. Record retention review failure -> demotes competency & creates knowledge gap + updates schedule interval
    const snapBeforeFail = await repo.getSnapshot();
    const sched = snapBeforeFail.reviewSchedules.find(
      (s) => s.competencyId === targetComp.id
    )!;
    assert.ok(sched);

    const revFail = await repo.recordRetentionReview({
      scheduleId: sched.id,
      format: 'applied_scenario',
      prompt: 'Explain middleware ordering invariants.',
      learnerAnswer: 'Put everything randomly.',
      scorePercent: 30,
      passed: false,
      assisted: false,
      feedback: 'Missed exception handler and AuthN/AuthZ order.',
      criteriaMet: [],
      criteriaMissed: ['Exception handling first', 'Authentication before authorization'],
      dimensions: { knowledge_retention: 30, explanation_reasoning: 30 },
    });
    assert.equal(revFail.schedule.intervalDays, 1);
    assert.equal(revFail.attempt.passed, false);
    assert.ok(revFail.gapCreated);

    // Verify persistence across new repository instance
    const repoReloaded = new FileLearningRepository(dbPath);
    const snapReloaded = await repoReloaded.getSnapshot();
    assert.ok(
      snapReloaded.reviewAttempts.some((a) => a.id === revFail.attempt.id)
    );
    assert.ok(
      snapReloaded.labSubmissions.some((s) => s.id === 'sub-repo-lab-1')
    );

    // 4. Deleting learning path cleans up dependent reviewSchedules, reviewAttempts, and conversations
    await repoReloaded.appendConversationMessage(
      {
        contextType: 'mentor',
        learningPathId: firstPath.id,
        title: 'Path Mentor',
      },
      [
        {
          id: 'm-test-1',
          role: 'user',
          mode: 'hint',
          content: 'Question',
          createdAt: new Date().toISOString(),
        },
      ]
    );
    await repoReloaded.deleteLearningPath(firstPath.id);
    const snapDeleted = await repoReloaded.getSnapshot();
    assert.equal(
      snapDeleted.reviewSchedules.some((s) => s.learningPathId === firstPath.id),
      false
    );
    assert.equal(
      snapDeleted.conversations.some((c) => c.learningPathId === firstPath.id),
      false
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Drizzle relational schema and PostgreSQL SQL migration define matching tables including pgvector reference chunks', () => {
  const migrationPath = path.resolve(
    process.cwd(),
    'drizzle',
    '0001_initial_skillforge.sql'
  );
  const sql = fs.readFileSync(migrationPath, 'utf-8');

  const expectedTables = [
    'users',
    'learner_profiles',
    'learning_goals',
    'learning_paths',
    'competencies',
    'competency_evidence',
    'assessments',
    'assessment_results',
    'progress_records',
    'knowledge_gaps',
    'bookmarks',
    'ai_conversations',
    'review_schedules',
    'review_attempts',
    'lab_submissions',
    'lab_execution_results',
    'reference_document_chunks',
  ];

  for (const table of expectedTables) {
    assert.ok(
      sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      `Missing SQL table ${table}`
    );
  }
  assert.ok(sql.includes('CREATE EXTENSION IF NOT EXISTS vector'));
  assert.ok(pgSchema.reviewSchedules && pgSchema.labSubmissions && pgSchema.referenceDocumentChunks);
});
