import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AdaptiveContextError,
  buildAdaptiveLearnerContext,
  encodeAdaptiveExplanationLogSummary,
} from '../learnerContextBuilder';
import { createSeedState } from '../../data/seedData';
import type {
  PersistedMisconceptionRecord,
  TeachingInteractionLog,
  WorkspaceSnapshot,
} from '../../../shared/types';

function makeSnapshot(): WorkspaceSnapshot {
  const seed = createSeedState();
  return {
    user: seed.user,
    profile: seed.profile,
    learningPaths: seed.learningPaths,
    competencies: seed.competencies,
    competencyEvidence: seed.competencyEvidence,
    assessments: seed.assessments,
    assessmentResults: seed.assessmentResults,
    progressRecords: seed.progressRecords,
    knowledgeGaps: seed.knowledgeGaps,
    bookmarks: seed.bookmarks,
    conversations: seed.conversations,
    reviewSchedules: seed.reviewSchedules,
    reviewAttempts: seed.reviewAttempts,
    labSubmissions: seed.labSubmissions,
    knowledgeNodes: [],
    misconceptions: [],
    teachingInteractions: [],
    recommendations: [],
    storageNotice: {
      engine: 'file-json',
      postgresqlReady: false,
      message: 'test',
    },
  };
}

test('buildAdaptiveLearnerContext resolves target competency, prerequisites, misconceptions, failed attempts, and bounded interactions', () => {
  const snap = makeSnapshot();
  const path = snap.learningPaths[0];
  const mod1 = path.milestones[0].modules[0];
  const mod2 = path.milestones[0].modules[1] ?? path.milestones[1]?.modules[0];
  assert.ok(mod2, 'Seed must contain at least two modules');
  mod2.prerequisiteModuleIds = [mod1.id];

  const targetCompId = mod2.competencyIds[0];
  const prereqCompId = mod1.competencyIds[0];
  assert.notEqual(targetCompId, prereqCompId);

  const nowIso = '2026-11-20T12:00:00.000Z';
  const misconceptions: PersistedMisconceptionRecord[] = [
    {
      id: 'mis-active-1',
      userId: snap.user.id,
      competencyId: targetCompId,
      learningPathId: path.id,
      label: 'Middleware short-circuit ordering inverted',
      description: 'Placed UseAuthorization before UseRouting and UseAuthentication.',
      severity: 'high',
      status: 'recurred',
      lifecycleStage: 'recurred',
      occurrenceCount: 2,
      detectedAt: '2026-11-18T10:00:00.000Z',
      lastUpdatedAt: '2026-11-19T10:00:00.000Z',
      resolvedAt: null,
    },
    {
      id: 'mis-resolved-2',
      userId: snap.user.id,
      competencyId: targetCompId,
      learningPathId: path.id,
      label: 'Resolved old trap',
      description: 'Should be excluded because resolved.',
      severity: 'low',
      status: 'resolved',
      lifecycleStage: 'resolved',
      occurrenceCount: 1,
      detectedAt: '2026-11-10T10:00:00.000Z',
      lastUpdatedAt: '2026-11-11T10:00:00.000Z',
      resolvedAt: '2026-11-11T10:00:00.000Z',
    },
    {
      id: 'mis-other-comp',
      userId: snap.user.id,
      competencyId: prereqCompId,
      learningPathId: path.id,
      label: 'Unrelated competency misconception',
      description: 'Should not bleed into target activeMisconceptions.',
      severity: 'high',
      status: 'open',
      lifecycleStage: 'active',
      occurrenceCount: 1,
      detectedAt: '2026-11-18T10:00:00.000Z',
      lastUpdatedAt: '2026-11-18T10:00:00.000Z',
      resolvedAt: null,
    },
  ];
  snap.misconceptions = misconceptions;

  snap.competencyEvidence.push({
    id: 'ev-fail-target',
    userId: snap.user.id,
    competencyId: targetCompId,
    sourceType: 'assessment',
    sourceId: 'assess-1',
    verificationType: 'ai_rubric',
    assisted: false,
    evidenceScope: 'mixed_or_practical',
    summary: 'Failed middleware order scenario with 45%.',
    score: 45,
    passed: false,
    createdAt: '2026-11-19T08:00:00.000Z',
  });

  snap.teachingInteractions = [
    {
      id: 'tlog-1',
      userId: snap.user.id,
      competencyId: targetCompId,
      learningPathId: path.id,
      eventType: 'adaptive_explanation',
      ruleId: 'P4:conceptual_explanation',
      action: 'remediate_misconception',
      reasonSummary: encodeAdaptiveExplanationLogSummary({
        strategyId: 'conceptual_explanation',
        requestMode: 'help_understand',
        previousStrategyId: 'analogy_based',
        markPreviousUnsuccessful: true,
        rationale: 'Tried conceptual explanation after analogy_based did not click.',
      }),
      occurredAt: '2026-11-19T12:00:00.000Z',
    },
    {
      id: 'tlog-unrelated-user',
      userId: 'other-user',
      competencyId: targetCompId,
      learningPathId: path.id,
      eventType: 'adaptive_explanation',
      ruleId: 'P4:worked_example',
      reasonSummary: 'Must be isolated away',
      occurredAt: '2026-11-20T01:00:00.000Z',
    },
  ];

  const ctx = buildAdaptiveLearnerContext({
    snapshot: snap,
    learningPathId: path.id,
    moduleId: mod2.id,
    lessonId: mod2.lessons[0].id,
    nowIso,
  });

  assert.equal(ctx.targetCompetency.id, targetCompId);
  assert.equal(ctx.knowledgeState.isProjectedFallback, true);
  assert.equal(ctx.activeMisconceptions.length, 1);
  assert.equal(ctx.activeMisconceptions[0].id, 'mis-active-1');
  assert.equal(ctx.prerequisites.length, 1);
  assert.equal(ctx.prerequisites[0].competencyId, prereqCompId);
  assert.equal(ctx.prerequisiteHealth.allHealthy, false);
  assert.equal(ctx.recentFailedAttempts.length, 1);
  assert.equal(ctx.recentFailedAttempts[0].score, 45);
  assert.equal(ctx.recentInteractions.length, 1);
  assert.deepEqual(ctx.attemptedStrategies, ['conceptual_explanation']);
  assert.deepEqual(ctx.unsuccessfulStrategies, ['analogy_based']);
  assert.equal(ctx.lastStrategyUsed, 'conceptual_explanation');
});

test('buildAdaptiveLearnerContext treats objective-only and ambiguous legacy evidence conservatively', () => {
  const snap = makeSnapshot();
  const path = snap.learningPaths[0];
  const mod = path.milestones[0].modules[0];
  const targetCompId = mod.competencyIds[0];

  snap.competencyEvidence = [
    {
      id: 'ev-obj-only',
      userId: snap.user.id,
      competencyId: targetCompId,
      sourceType: 'assessment',
      sourceId: 'assess-mc',
      verificationType: 'deterministic',
      assisted: false,
      evidenceScope: 'objective_only',
      summary: 'Scored 95% on MC quiz only',
      score: 95,
      passed: true,
      createdAt: '2026-11-19T09:00:00.000Z',
    },
    {
      id: 'ev-self-check',
      userId: snap.user.id,
      competencyId: targetCompId,
      sourceType: 'exercise',
      sourceId: 'ex-1',
      verificationType: 'self_check',
      assisted: false,
      summary: 'Self check smoke test',
      score: 100,
      passed: true,
      createdAt: '2026-11-19T10:00:00.000Z',
    },
  ];

  const ctx = buildAdaptiveLearnerContext({
    snapshot: snap,
    learningPathId: path.id,
    moduleId: mod.id,
    lessonId: mod.lessons[0].id,
    nowIso: '2026-11-20T10:00:00.000Z',
  });

  assert.equal(ctx.knowledgeState.hasVerifiedRichUnaidedPass, false);
  assert.equal(ctx.provenanceSummary.richUnaidedPassCount, 0);
  assert.equal(ctx.provenanceSummary.objectiveOnlyCount, 1);
  assert.equal(ctx.provenanceSummary.ambiguousOrLegacyCount, 1);
  assert.ok(ctx.knowledgeState.appliedConfidenceCap <= 65);
  assert.notEqual(ctx.knowledgeState.proficiency, 'mastered');
});

test('buildAdaptiveLearnerContext bounds payload size and rejects cross-path or unknown IDs', () => {
  const snap = makeSnapshot();
  const path = snap.learningPaths[0];
  const mod = path.milestones[0].modules[0];
  const lesson = mod.lessons[0];
  const targetCompId = mod.competencyIds[0];

  lesson.conceptualExplanation = 'X'.repeat(2500);
  const manyLogs: TeachingInteractionLog[] = [];
  for (let i = 0; i < 25; i++) {
    manyLogs.push({
      id: `tlog-many-${i}`,
      userId: snap.user.id,
      competencyId: targetCompId,
      learningPathId: path.id,
      eventType: 'orchestrator_decision',
      reasonSummary: `Interaction #${i} `.repeat(30),
      occurredAt: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
    });
  }
  snap.teachingInteractions = manyLogs;

  const ctx = buildAdaptiveLearnerContext({
    snapshot: snap,
    learningPathId: path.id,
    moduleId: mod.id,
    lessonId: lesson.id,
    nowIso: '2026-11-20T10:00:00.000Z',
  });

  assert.ok((ctx.existingLessonExcerpt.conceptualExplanation?.length ?? 0) <= 600);
  assert.equal(ctx.recentInteractions.length, 8);
  assert.ok(ctx.recentInteractions.every((r) => r.reasonSummary.length <= 240));

  assert.throws(
    () =>
      buildAdaptiveLearnerContext({
        snapshot: snap,
        learningPathId: 'nonexistent-path',
        moduleId: mod.id,
        lessonId: lesson.id,
      }),
    (err: unknown) =>
      err instanceof AdaptiveContextError && err.statusCode === 404
  );

  // Add second path competency and verify cross-path competencyId rejection
  snap.competencies.push({
    id: 'comp-other-path',
    learningPathId: 'path-other',
    code: 'OTH-101',
    title: 'Other Path Competency',
    description: 'Belongs elsewhere',
    status: 'not_started',
    confidenceScore: 0,
    lastEvaluatedAt: null,
  });

  assert.throws(
    () =>
      buildAdaptiveLearnerContext({
        snapshot: snap,
        learningPathId: path.id,
        moduleId: mod.id,
        lessonId: lesson.id,
        competencyId: 'comp-other-path',
      }),
    (err: unknown) =>
      err instanceof AdaptiveContextError && err.statusCode === 400
  );
});
