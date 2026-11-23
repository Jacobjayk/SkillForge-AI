import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTeachingStrategy } from '../strategySelector';
import type { AdaptiveLearnerContext } from '../../../shared/types';

function makeBaseContext(
  overrides?: Partial<AdaptiveLearnerContext>
): AdaptiveLearnerContext {
  return {
    userId: 'user-1',
    learningPathId: 'path-1',
    learningPathTitle: 'ASP.NET Core Production',
    subject: 'Backend Engineering',
    desiredProficiency: 'Production independence',
    moduleId: 'mod-1',
    moduleTitle: 'Dependency Injection',
    moduleRationale: 'Manage lifetimes safely',
    lessonId: 'les-1',
    lessonTitle: 'Scoped vs Singleton Lifetimes',
    instructionalFormat: 'coding_and_debugging',
    lessonObjectives: [
      {
        id: 'obj-1',
        statement: 'Eliminate captive dependencies across DI scopes',
        measurableCriteria: 'Pass DI lifetime sandbox tests',
      },
    ],
    existingLessonExcerpt: {
      motivation: 'Avoid stale DbContext state across requests.',
      conceptualExplanation: 'Singletons outlive HTTP request scopes.',
    },
    targetCompetency: {
      id: 'comp-1',
      code: 'ASP-101',
      title: 'DI Service Lifetimes',
      description: 'Configure Transient, Scoped, Singleton safely.',
    },
    knowledgeState: {
      proficiency: 'introduced',
      evidenceMaturity: 'insufficient_evidence',
      transferStatus: 'not_tested',
      confidenceScore: 30,
      freshnessScale: 0.9,
      freshnessStatus: 'fresh',
      lastDemonstratedAt: null,
      retentionFailureStreak: 0,
      hasVerifiedRichUnaidedPass: false,
      appliedConfidenceCap: 65,
      isProjectedFallback: false,
    },
    provenanceSummary: {
      totalEvidenceCount: 0,
      validEvidenceCount: 0,
      richUnaidedPassCount: 0,
      assistedOnlyCount: 0,
      objectiveOnlyCount: 0,
      ambiguousOrLegacyCount: 0,
      failedAttemptCount: 0,
    },
    prerequisites: [],
    prerequisiteHealth: { allHealthy: true, unhealthyPrerequisites: [] },
    activeMisconceptions: [],
    recentFailedAttempts: [],
    recentInteractions: [],
    attemptedStrategies: [],
    unsuccessfulStrategies: [],
    lastStrategyUsed: null,
    ...overrides,
  };
}

test('selectTeachingStrategy selects foundation_first for unhealthy prerequisite', () => {
  const ctx = makeBaseContext({
    prerequisites: [
      {
        competencyId: 'comp-prereq',
        code: 'ASP-099',
        title: 'HTTP Request Lifecycle',
        status: 'unmet',
        proficiency: 'not_started',
        confidenceScore: 0,
        freshnessScale: 0,
        reason: 'Prerequisite not yet demonstrated',
      },
    ],
    prerequisiteHealth: {
      allHealthy: false,
      unhealthyPrerequisites: [
        {
          competencyId: 'comp-prereq',
          status: 'unmet',
          reason: 'Prerequisite ASP-099 unmet',
        },
      ],
    },
  });

  const decision = selectTeachingStrategy({ context: ctx });
  assert.equal(decision.strategyId, 'foundation_first');
  assert.deepEqual(decision.targetPrerequisiteIds, ['comp-prereq']);
  assert.equal(decision.orchestratorDecision.ruleId, 'P1');
});

test('selectTeachingStrategy selects misconception_correction when active misconception exists', () => {
  const ctx = makeBaseContext({
    activeMisconceptions: [
      {
        id: 'mis-1',
        label: 'Captive Scoped inside Singleton',
        description: 'Assumes Singleton re-resolves Scoped dependencies per request.',
        severity: 'high',
        status: 'open',
        lifecycleStage: 'active',
        occurrenceCount: 1,
      },
    ],
  });

  const decision = selectTeachingStrategy({ context: ctx });
  assert.equal(decision.strategyId, 'misconception_correction');
  assert.deepEqual(decision.targetMisconceptionIds, ['mis-1']);
  assert.equal(decision.orchestratorDecision.ruleId, 'P4');
});

test('selectTeachingStrategy selects challenge_explanation for high verified proficiency with untested transfer', () => {
  const ctx = makeBaseContext({
    knowledgeState: {
      proficiency: 'demonstrated_repeatedly',
      evidenceMaturity: 'repeatedly_demonstrated',
      transferStatus: 'not_tested',
      confidenceScore: 88,
      freshnessScale: 0.96,
      freshnessStatus: 'fresh',
      lastDemonstratedAt: '2026-11-19T10:00:00.000Z',
      retentionFailureStreak: 0,
      hasVerifiedRichUnaidedPass: true,
      appliedConfidenceCap: 100,
      isProjectedFallback: false,
    },
    provenanceSummary: {
      totalEvidenceCount: 2,
      validEvidenceCount: 2,
      richUnaidedPassCount: 2,
      assistedOnlyCount: 0,
      objectiveOnlyCount: 0,
      ambiguousOrLegacyCount: 0,
      failedAttemptCount: 0,
    },
  });

  const decision = selectTeachingStrategy({ context: ctx });
  assert.equal(decision.strategyId, 'challenge_explanation');
  assert.equal(decision.orchestratorDecision.ruleId, 'P8');
});

test('selectTeachingStrategy blocks challenge_explanation when evidence is objective-only or legacy without rich unaided pass', () => {
  const ctx = makeBaseContext({
    knowledgeState: {
      proficiency: 'demonstrated_independently',
      evidenceMaturity: 'insufficient_evidence',
      transferStatus: 'not_tested',
      confidenceScore: 65,
      freshnessScale: 0.95,
      freshnessStatus: 'fresh',
      lastDemonstratedAt: '2026-11-19T10:00:00.000Z',
      retentionFailureStreak: 0,
      hasVerifiedRichUnaidedPass: false,
      appliedConfidenceCap: 65,
      isProjectedFallback: false,
    },
    provenanceSummary: {
      totalEvidenceCount: 1,
      validEvidenceCount: 1,
      richUnaidedPassCount: 0,
      assistedOnlyCount: 0,
      objectiveOnlyCount: 1,
      ambiguousOrLegacyCount: 0,
      failedAttemptCount: 0,
    },
  });

  const decision = selectTeachingStrategy({ context: ctx });
  assert.notEqual(decision.strategyId, 'challenge_explanation');
});

test('selectTeachingStrategy rotates away from repeated unsuccessful strategy and honors explain_differently', () => {
  const ctxWithUnsuccessful = makeBaseContext({
    activeMisconceptions: [
      {
        id: 'mis-1',
        label: 'Captive Dependency',
        description: 'Injected Scoped service into Singleton.',
        severity: 'high',
        status: 'open',
        lifecycleStage: 'active',
        occurrenceCount: 1,
      },
    ],
    unsuccessfulStrategies: ['misconception_correction'],
    lastStrategyUsed: 'misconception_correction',
  });

  const rotated = selectTeachingStrategy({ context: ctxWithUnsuccessful });
  assert.notEqual(rotated.strategyId, 'misconception_correction');
  assert.ok(rotated.avoidedStrategies.includes('misconception_correction'));

  const explainDifferently = selectTeachingStrategy({
    context: makeBaseContext({ lastStrategyUsed: 'conceptual_explanation' }),
    requestMode: 'explain_differently',
    previousStrategyId: 'conceptual_explanation',
  });
  assert.notEqual(explainDifferently.strategyId, 'conceptual_explanation');
});

test('selectTeachingStrategy prioritizes practical_application or worked_example for practical_example mode', () => {
  const ctx = makeBaseContext();
  const decision = selectTeachingStrategy({
    context: ctx,
    requestMode: 'practical_example',
  });
  assert.ok(
    decision.strategyId === 'practical_application' ||
      decision.strategyId === 'worked_example'
  );
});

test('selectTeachingStrategy uses non-programming adapter and falls back safely for unknown formats', () => {
  const archCtx = makeBaseContext({
    subject: 'Distributed Systems Architecture',
    instructionalFormat: 'architecture_and_design',
  });
  const archDecision = selectTeachingStrategy({ context: archCtx });
  assert.equal(archDecision.isProgrammingDomain, false);
  assert.equal(archDecision.adapterId, 'adapter-architecture-and-design');

  const unknownCtx = makeBaseContext({
    subject: 'Organizational Risk Governance',
    instructionalFormat: 'unknown_subject_format' as AdaptiveLearnerContext['instructionalFormat'],
  });
  const unknownDecision = selectTeachingStrategy({ context: unknownCtx });
  assert.equal(unknownDecision.isProgrammingDomain, false);
  assert.equal(unknownDecision.adapterId, 'adapter-general-domain-default');
  assert.equal(unknownDecision.instructionalFormat, 'applied_case_and_analysis');
});

test('selectTeachingStrategy is strictly deterministic for identical inputs', () => {
  const ctx = makeBaseContext();
  const fixedNow = '2026-11-20T12:00:00.000Z';
  const d1 = selectTeachingStrategy({ context: ctx, nowIso: fixedNow });
  const d2 = selectTeachingStrategy({ context: ctx, nowIso: fixedNow });
  assert.deepEqual(d1, d2);
});
