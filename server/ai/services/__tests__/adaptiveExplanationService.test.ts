import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateAdaptiveExplanation,
  validateAdaptiveExplanationPayload,
  type AdaptiveGeminiClientLike,
} from '../adaptiveExplanationService';
import { GeminiServiceError } from '../../client';
import type {
  AdaptiveLearnerContext,
  StrategySelectionResult,
} from '../../../../shared/types';

function makeContext(overrides?: Partial<AdaptiveLearnerContext>): AdaptiveLearnerContext {
  return {
    userId: 'user-1',
    learningPathId: 'path-1',
    learningPathTitle: 'Systems Architecture',
    subject: 'Distributed Systems Architecture',
    desiredProficiency: 'Architect resilient systems',
    moduleId: 'mod-1',
    moduleTitle: 'Load Shedding & Backpressure',
    moduleRationale: 'Prevent cascading overload',
    lessonId: 'les-1',
    lessonTitle: 'Adaptive Concurrency Limits',
    instructionalFormat: 'architecture_and_design',
    lessonObjectives: [
      {
        id: 'obj-1',
        statement: 'Design queue-bounded load shedding under latency spikes',
        measurableCriteria: 'Identify overload signals and drop order',
      },
    ],
    existingLessonExcerpt: {
      motivation: 'Retries amplify outages when queues grow unbounded.',
      conceptualExplanation: 'Bounded queues protect tail latency.',
    },
    targetCompetency: {
      id: 'comp-1',
      code: 'ARCH-201',
      title: 'Backpressure & Load Shedding',
      description: 'Bound queues and shed excess traffic.',
    },
    knowledgeState: {
      proficiency: 'practising',
      evidenceMaturity: 'insufficient_evidence',
      transferStatus: 'not_tested',
      confidenceScore: 52,
      freshnessScale: 0.9,
      freshnessStatus: 'fresh',
      lastDemonstratedAt: null,
      retentionFailureStreak: 0,
      hasVerifiedRichUnaidedPass: false,
      appliedConfidenceCap: 65,
      isProjectedFallback: false,
    },
    provenanceSummary: {
      totalEvidenceCount: 1,
      validEvidenceCount: 1,
      richUnaidedPassCount: 0,
      assistedOnlyCount: 1,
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

function makeStrategyDecision(
  overrides?: Partial<StrategySelectionResult>
): StrategySelectionResult {
  return {
    strategyId: 'step_by_step_breakdown',
    strategyLabel: 'Step-by-Step Breakdown',
    instructionalFormat: 'architecture_and_design',
    adapterId: 'adapter-architecture-and-design',
    adapterLabel: 'Architecture & Systems Design',
    isProgrammingDomain: false,
    orchestratorDecision: {
      ruleId: 'P9',
      action: 'assign_guided_practice',
      recommendedTaskKind: 'guided_practice',
      targetCompetencyId: 'comp-1',
      reason: 'Need structured breakdown.',
      unhealthyPrerequisiteIds: [],
      adapterId: 'adapter-architecture-and-design',
    },
    rationale: 'Selected step_by_step_breakdown for practising learner.',
    adaptedFocusPoints: ['Keep examples strictly architectural without code.'],
    avoidedStrategies: [],
    targetMisconceptionIds: [],
    targetPrerequisiteIds: [],
    ...overrides,
  };
}

function makeValidPayload(overrides?: Record<string, unknown>) {
  return {
    teachingObjective: 'Bound concurrency queues and shed overload early',
    strategyId: 'step_by_step_breakdown',
    instructionalFormat: 'architecture_and_design',
    opening: 'Let us trace how queue depth drives latency before systems collapse.',
    coreExplanation:
      'Step 1: Measure active in-flight work. Step 2: Enforce a hard concurrency cap before queuing grows tail latency beyond SLO.',
    concreteExample: {
      title: 'Gateway Queue Saturation Decision Matrix',
      format: 'scenario',
      content:
        'Ingress RPS jumps 3x -> Downstream DB pool capped at 40 connections -> Gateway rejects >60 in-flight requests with HTTP 503 + Retry-After.',
      walkthrough:
        'Notice how failing fast keeps latency flat for accepted requests instead of timing out all 180 requests.',
    },
    visualRepresentation: {
      title: 'Load Shedding Decision Flow',
      diagramType: 'flow',
      nodes: [
        { id: 'n1', label: 'Ingress Traffic', role: 'Arriving requests' },
        { id: 'n2', label: 'Concurrency Gate', role: 'Checks in-flight limit' },
        { id: 'n3', label: 'Fast 503 Shed', role: 'Protects core pool' },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'Enters limiter' },
        { from: 'n2', to: 'n3', label: 'When limit exceeded' },
      ],
    },
    practicalConnection:
      'Used in edge API gateways to preserve database availability during traffic bursts.',
    keyTakeaway:
      'Bounded queues with early shedding protect latency for healthy requests.',
    understandingCheck: {
      prompt:
        'Why does an unbounded FIFO queue worsen total failure rate during a downstream slowdown?',
      expectedReasoning:
        'Wait time exceeds client timeouts, so workers process already-abandoned requests while new requests pile up.',
      selfCheckNote: 'Self-check only; does not change mastery status.',
    },
    ...overrides,
  };
}

test('generateAdaptiveExplanation validates structured Gemini payload and respects non-programming format', async () => {
  let capturedParams: Record<string, unknown> | null = null;
  const mockAi: AdaptiveGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        capturedParams = args;
        return { text: JSON.stringify(makeValidPayload()) };
      },
    },
  };

  const explanation = await generateAdaptiveExplanation({
    context: makeContext(),
    strategyDecision: makeStrategyDecision(),
    requestMode: 'help_understand',
    aiClient: mockAi,
  });

  assert.equal(explanation.strategyId, 'step_by_step_breakdown');
  assert.equal(explanation.instructionalFormat, 'architecture_and_design');
  assert.equal(explanation.concreteExample.format, 'scenario');
  assert.equal(explanation.visualRepresentation?.nodes.length, 3);
  assert.ok(capturedParams);
  const sysInstr = String(
    (capturedParams as { config?: { systemInstruction?: string } }).config
      ?.systemInstruction ?? ''
  );
  assert.ok(sysInstr.includes('NON-PROGRAMMING DISCIPLINE'));
});

test('validateAdaptiveExplanationPayload rejects code examples for non-programming disciplines', () => {
  const rawWithCode = makeValidPayload({
    concreteExample: {
      title: 'Python Limiter',
      format: 'code',
      language: 'python',
      content: 'def check_limit(q): return len(q) < 50',
      walkthrough: 'Checks queue length before dispatching.',
    },
  });

  assert.throws(
    () =>
      validateAdaptiveExplanationPayload({
        raw: rawWithCode,
        expectedStrategyId: 'step_by_step_breakdown',
        expectedFormat: 'architecture_and_design',
        isProgrammingDomain: false,
        model: 'gemini-3.1-flash-lite',
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'DISCIPLINE_FORMAT_MISMATCH'
  );
});

test('validateAdaptiveExplanationPayload rejects unknown strategy, mismatched strategy, dangling diagram edges, and missing misconception block', () => {
  assert.throws(
    () =>
      validateAdaptiveExplanationPayload({
        raw: makeValidPayload({ strategyId: 'made_up_strategy' }),
        expectedStrategyId: 'step_by_step_breakdown',
        expectedFormat: 'architecture_and_design',
        isProgrammingDomain: false,
        model: 'gemini-3.1-flash-lite',
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'INVALID_EXPLANATION_SCHEMA'
  );

  assert.throws(
    () =>
      validateAdaptiveExplanationPayload({
        raw: makeValidPayload({ strategyId: 'analogy_based' }),
        expectedStrategyId: 'step_by_step_breakdown',
        expectedFormat: 'architecture_and_design',
        isProgrammingDomain: false,
        model: 'gemini-3.1-flash-lite',
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'STRATEGY_MISMATCH'
  );

  assert.throws(
    () =>
      validateAdaptiveExplanationPayload({
        raw: makeValidPayload({
          visualRepresentation: {
            title: 'Broken Edge',
            diagramType: 'flow',
            nodes: [
              { id: 'n1', label: 'A', role: 'Start' },
              { id: 'n2', label: 'B', role: 'End' },
            ],
            edges: [{ from: 'n1', to: 'n999', label: 'broken' }],
          },
        }),
        expectedStrategyId: 'step_by_step_breakdown',
        expectedFormat: 'architecture_and_design',
        isProgrammingDomain: false,
        model: 'gemini-3.1-flash-lite',
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'INVALID_EXPLANATION_SCHEMA'
  );

  assert.throws(
    () =>
      validateAdaptiveExplanationPayload({
        raw: makeValidPayload(),
        expectedStrategyId: 'step_by_step_breakdown',
        expectedFormat: 'architecture_and_design',
        isProgrammingDomain: false,
        requireCommonMisunderstanding: true,
        model: 'gemini-3.1-flash-lite',
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.code === 'MISSING_MISCONCEPTION_ADDRESSED'
  );
});

test('generateAdaptiveExplanation rejects malformed JSON and propagates provider failure cleanly', async () => {
  const badJsonAi: AdaptiveGeminiClientLike = {
    models: {
      generateContent: async () => ({ text: '{not valid json' }),
    },
  };

  await assert.rejects(
    () =>
      generateAdaptiveExplanation({
        context: makeContext(),
        strategyDecision: makeStrategyDecision(),
        aiClient: badJsonAi,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'INVALID_JSON'
  );

  const failingAi: AdaptiveGeminiClientLike = {
    models: {
      generateContent: async () => {
        throw new GeminiServiceError('Missing API key', 503, 'MISSING_API_KEY');
      },
    },
  };

  await assert.rejects(
    () =>
      generateAdaptiveExplanation({
        context: makeContext(),
        strategyDecision: makeStrategyDecision(),
        aiClient: failingAi,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'MISSING_API_KEY'
  );
});
