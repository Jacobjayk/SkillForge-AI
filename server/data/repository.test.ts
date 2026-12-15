import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileLearningRepository } from './repository';
import { evaluatePrerequisiteHealth } from '../adaptive/knowledgeModel';
import { DEFAULT_SUBJECT_ADAPTERS } from '../adaptive/subjectAdapters';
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

test('Phase 4.0 knowledge projection is authoritative for Competency.status across cramming, assisted projects, objective-only, failed transfer, active misconceptions, and legitimate mastery', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-mastery-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const repo = new FileLearningRepository(dbPath);

  try {
    const snap0 = await repo.getSnapshot();
    const targetComp = snap0.competencies[0];
    assert.ok(targetComp);
    const compId = targetComp.id;

    // 1. Assisted high-scoring project -> never mastered
    const assistedRes = await repo.recordCompetencyEvidence({
      competencyId: compId,
      sourceType: 'project',
      sourceId: 'proj-assisted-1',
      verificationType: 'ai_rubric',
      assisted: true,
      summary: 'Assisted project submission',
      score: 98,
      evidenceScope: 'mixed_or_practical',
      sessionId: 'sess-assisted-1',
    });
    assert.notEqual(assistedRes.competency.status, 'mastered');
    assert.equal(
      assistedRes.competency.status,
      assistedRes.knowledgeNode.legacyStatusProjection
    );

    // 2. Objective-only 100% evidence -> never mastered
    const objRes = await repo.recordCompetencyEvidence({
      competencyId: compId,
      sourceType: 'assessment',
      sourceId: 'obj-1',
      verificationType: 'deterministic',
      assisted: false,
      summary: 'Objective-only quiz',
      score: 100,
      evidenceScope: 'objective_only',
      sessionId: 'sess-obj-1',
    });
    assert.notEqual(objRes.competency.status, 'mastered');
    assert.equal(
      objRes.competency.status,
      objRes.knowledgeNode.legacyStatusProjection
    );

    // 3. Crammed assessments (< 18h apart) -> never mastered
    const cram1 = await repo.recordCompetencyEvidence({
      competencyId: compId,
      sourceType: 'assessment',
      sourceId: 'cram-1',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'First independent assessment',
      score: 96,
      evidenceScope: 'mixed_or_practical',
      dimension: 'practical_implementation',
      sessionId: 'sess-cram-1',
    });
    const cram2 = await repo.recordCompetencyEvidence({
      competencyId: compId,
      sourceType: 'assessment',
      sourceId: 'cram-2',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'Crammed second assessment immediately after',
      score: 97,
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      sessionId: 'sess-cram-2',
    });
    assert.notEqual(cram1.competency.status, 'mastered');
    assert.notEqual(cram2.competency.status, 'mastered');
    assert.equal(cram2.competency.status, cram2.knowledgeNode.legacyStatusProjection);

    // 4. Failed transfer -> blocks mastery and syncs Competency.status
    const failedTransfer = await repo.recordCompetencyEvidence({
      competencyId: compId,
      sourceType: 'assessment',
      sourceId: 'transfer-fail-1',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'Failed transfer scenario',
      score: 40,
      passed: false,
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      sessionId: 'sess-transfer-fail',
    });
    assert.equal(failedTransfer.knowledgeNode.transferStatus, 'transfer_failing');
    assert.notEqual(failedTransfer.competency.status, 'mastered');
    assert.equal(
      failedTransfer.competency.status,
      failedTransfer.knowledgeNode.legacyStatusProjection
    );

    // 5. Spaced >= 18h independent rich evidence + transfer_established, BUT active misconception -> blocks mastery
    const now = Date.now();
    const t20hLater = new Date(now + 20 * 60 * 60 * 1000).toISOString();
    const t21hLater = new Date(now + 21 * 60 * 60 * 1000).toISOString();

    const misc = await repo.saveMisconception({
      id: 'misc-test-1',
      competencyId: compId,
      learningPathId: targetComp.learningPathId,
      label: 'Confuses at-least-once with exactly-once',
      description: 'Assumed idempotency key is optional under retries.',
      severity: 'high',
      status: 'open',
      occurrenceCount: 1,
      detectedAt: new Date(now).toISOString(),
      lastUpdatedAt: new Date(now).toISOString(),
      resolvedAt: null,
      sourceEvidenceId: 'transfer-fail-1',
    });
    assert.equal(misc.status, 'open');

    await repo.recordCompetencyEvidence({
      competencyId: compId,
      sourceType: 'assessment',
      sourceId: 'transfer-pass-1',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'Spaced transfer pass',
      score: 95,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      sessionId: 'sess-spaced-transfer',
    });
    // Backdate cram-1 to 24h ago so sess-spaced-transfer is >= 18h after cram-1
    const rawDb = JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
    const cram1Ev = rawDb.competencyEvidence.find(
      (e: { sourceId: string }) => e.sourceId === 'cram-1'
    );
    cram1Ev.createdAt = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const transferPassEv = rawDb.competencyEvidence.find(
      (e: { sourceId: string }) => e.sourceId === 'transfer-pass-1'
    );
    transferPassEv.createdAt = t20hLater;
    fs.writeFileSync(dbPath, JSON.stringify(rawDb, null, 2), 'utf-8');

    const withActiveMisc = await repo.recomputeKnowledgeNode(compId, {
      nowIso: t21hLater,
    });
    const snapWithMisc = await repo.getSnapshot();
    const compWithMisc = snapWithMisc.competencies.find((c) => c.id === compId)!;
    assert.notEqual(withActiveMisc.proficiency, 'mastered');
    assert.notEqual(compWithMisc.status, 'mastered');
    assert.equal(compWithMisc.status, withActiveMisc.legacyStatusProjection);

    // Active misconception with healthy proficiency/confidence produces accurate misconception reason (not "is below required")
    const prereqReport = evaluatePrerequisiteHealth(
      [{ competencyId: compId }],
      new Map([[compId, withActiveMisc]]),
      DEFAULT_SUBJECT_ADAPTERS[0].prerequisitePolicy
    );
    assert.equal(prereqReport.allHealthy, false);
    assert.match(
      prereqReport.unhealthyPrerequisites[0]?.reason ?? '',
      /unresolved misconception\(s\)/i
    );
    assert.doesNotMatch(
      prereqReport.unhealthyPrerequisites[0]?.reason ?? '',
      /is below required/i
    );

    // 6. Resolve active misconception on a clean spaced competency with established transfer -> legitimate mastery across BOTH KnowledgeNode and Competency.status
    const cleanComp = snap0.competencies[1] ?? targetComp;
    const cleanId = cleanComp.id;
    await repo.recordCompetencyEvidence({
      competencyId: cleanId,
      sourceType: 'assessment',
      sourceId: 'legit-1',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'First spaced independent assessment',
      score: 95,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      dimension: 'practical_implementation',
      sessionId: 'sess-legit-1',
    });
    await repo.recordCompetencyEvidence({
      competencyId: cleanId,
      sourceType: 'assessment',
      sourceId: 'legit-2',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'Second spaced independent transfer assessment',
      score: 96,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      sessionId: 'sess-legit-2',
    });
    await repo.recordCompetencyEvidence({
      competencyId: cleanId,
      sourceType: 'retention_review',
      sourceId: 'legit-3',
      verificationType: 'ai_rubric',
      assisted: false,
      summary: 'Third spaced independent retention & transfer check',
      score: 97,
      passed: true,
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      sessionId: 'sess-legit-3',
    });
    const rawDb2 = JSON.parse(fs.readFileSync(dbPath, 'utf-8'));
    const legit1Ev = rawDb2.competencyEvidence.find(
      (e: { sourceId: string }) => e.sourceId === 'legit-1'
    );
    legit1Ev.createdAt = new Date(now - 24 * 60 * 60 * 1000).toISOString();
    const legit2Ev = rawDb2.competencyEvidence.find(
      (e: { sourceId: string }) => e.sourceId === 'legit-2'
    );
    legit2Ev.createdAt = t20hLater;
    const legit3Ev = rawDb2.competencyEvidence.find(
      (e: { sourceId: string }) => e.sourceId === 'legit-3'
    );
    legit3Ev.createdAt = t21hLater;
    fs.writeFileSync(dbPath, JSON.stringify(rawDb2, null, 2), 'utf-8');

    const legitMasteryNode = await repo.recomputeKnowledgeNode(cleanId, {
      nowIso: t21hLater,
    });
    const snapMastered = await repo.getSnapshot();
    const compMastered = snapMastered.competencies.find((c) => c.id === cleanId)!;
    assert.equal(legitMasteryNode.proficiency, 'mastered');
    assert.equal(compMastered.status, 'mastered');
    assert.equal(compMastered.status, legitMasteryNode.legacyStatusProjection);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
