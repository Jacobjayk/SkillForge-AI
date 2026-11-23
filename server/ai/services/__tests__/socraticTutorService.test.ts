import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AdaptiveLearnerContext,
  StrategySelectionResult,
  SubjectAdapter,
  TutoringSession,
} from '../../../../shared/types';
import { GeminiServiceError } from '../../client';
import {
  evaluateTutoringResponse,
  generateProgressiveHint,
  generateSocraticQuestion,
  generateVerificationQuestion,
  generateWorkedSolution,
  type TutoringGeminiClientLike,
} from '../socraticTutorService';

const baseContext: AdaptiveLearnerContext = {
  userId: 'u-1',
  learningPathId: 'lp-1',
  learningPathTitle: 'ASP.NET Core Mastery',
  subject: 'ASP.NET Core',
  desiredProficiency: 'applied',
  moduleId: 'mod-1',
  moduleTitle: 'Dependency Injection',
  moduleRationale: 'Understand service lifetimes',
  lessonId: 'les-1',
  lessonTitle: 'Scoped vs Singleton',
  instructionalFormat: 'coding_and_debugging',
  lessonObjectives: [
    {
      id: 'obj-1',
      statement: 'Prevent captive dependency bugs across service lifetimes.',
      measurableCriteria: 'Explain lifetime isolation and inject via IServiceScopeFactory.',
    },
  ],
  existingLessonExcerpt: {
    conceptualExplanation: 'Scoped dependencies live per request; Singletons live for app lifetime.',
  },
  targetCompetency: {
    id: 'comp-1',
    code: 'C1',
    title: 'Service Lifetimes',
    description: 'Configure Singleton, Scoped, and Transient safely.',
  },
  knowledgeState: {
    proficiency: 'practising',
    evidenceMaturity: 'single_demonstration',
    transferStatus: 'not_tested',
    confidenceScore: 52,
    freshnessScale: 1,
    freshnessStatus: 'fresh',
    lastDemonstratedAt: null,
    retentionFailureStreak: 0,
    hasVerifiedRichUnaidedPass: false,
    appliedConfidenceCap: 100,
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
};

const progAdapter: SubjectAdapter = {
  id: 'coding-debugging',
  format: 'coding_and_debugging',
  label: 'Coding & Debugging',
  isProgrammingDomain: true,
  preferredPracticeModes: ['code_trace'],
  verificationPreferences: ['sandbox_execution', 'ai_rubric'],
  hintLadderStyle: 'socratic_trace',
  prerequisitePolicy: {
    strictOrder: true,
    minPrerequisiteProficiency: 'demonstrated_independently',
    minPrerequisiteConfidence: 65,
    allowSoftRemediationBypass: false,
  },
  supportsExecutableLabs: true,
};

const nonProgAdapter: SubjectAdapter = {
  ...progAdapter,
  id: 'applied-case',
  format: 'applied_case_and_analysis',
  label: 'Applied Case & Analysis',
  isProgrammingDomain: false,
  hintLadderStyle: 'scenario_tradeoff',
  supportsExecutableLabs: false,
};

const baseStrategy: StrategySelectionResult = {
  strategyId: 'conceptual_explanation',
  strategyLabel: 'Conceptual Explanation',
  instructionalFormat: 'coding_and_debugging',
  adapterId: 'coding-debugging',
  adapterLabel: 'Coding & Debugging',
  isProgrammingDomain: true,
  orchestratorDecision: {
    ruleId: 'r1',
    action: 'assign_guided_practice',
    recommendedTaskKind: 'guided_practice',
    targetCompetencyId: 'comp-1',
    reason: 'Reinforce mechanism',
    unhealthyPrerequisiteIds: [],
    adapterId: 'coding-debugging',
  },
  rationale: 'Focus on causal lifetime boundary',
  adaptedFocusPoints: ['Captive dependency risk'],
  avoidedStrategies: [],
  targetMisconceptionIds: [],
  targetPrerequisiteIds: [],
};

function makeSession(overrides: Partial<TutoringSession> = {}): TutoringSession {
  return {
    id: 'tut-s1',
    userId: 'u-1',
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    lessonId: 'les-1',
    competencyId: 'comp-1',
    competencyCode: 'C1',
    competencyTitle: 'Service Lifetimes',
    learningObjective: 'Prevent captive dependency bugs',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    selectedStrategyId: 'conceptual_explanation',
    stage: 'questioning',
    status: 'active',
    currentHintLevel: 0,
    maxHintLevelReached: 0,
    substantialAssistanceUsed: false,
    currentQuestion: 'Why does a Singleton holding a Scoped service break concurrency?',
    learnerResponses: [],
    hintsProvided: [],
    misconceptionsIdentified: [],
    turns: [],
    attemptCount: 0,
    maxAttemptsBeforeWorkedSolution: 3,
    verificationAttemptsCount: 0,
    version: 1,
    processedRequestIds: [],
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    ...overrides,
  };
}

test('all 5 Socratic tutor Gemini tasks parse valid Zod schemas cleanly', async () => {
  const aiClient: TutoringGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        const contents = String(args.contents ?? '');
        if (contents.includes('Start a Socratic tutoring dialogue')) {
          return {
            text: JSON.stringify({
              openingContext: 'Let us inspect what happens when an app-wide singleton captures a request-scoped DB session.',
              question: 'Why does a Singleton holding a Scoped service break concurrency?',
              focusConcept: 'Captive Dependency Lifetime',
              whyAsked: 'Probes request isolation boundary.',
            }),
          };
        }
        if (contents.includes('Evaluate this learner response')) {
          return {
            text: JSON.stringify({
              outcome: 'partially_correct',
              reasoningQuality: 'developing',
              whatUnderstood: 'Knows singleton lasts longer than request.',
              whatMisunderstood: 'Did not explain shared DbContext state mutation.',
              identifiedMisconceptions: [
                {
                  label: 'Per-call resolution inside Singleton constructor',
                  description: 'Assumes constructor parameters re-resolve on each method call.',
                  severity: 'medium',
                },
              ],
              nextAction: 'give_hint',
              offerHint: true,
              readyForIndependentVerification: false,
              feedbackToLearner: 'You spotted the lifetime mismatch—now trace what happens when two requests use that same DbContext.',
            }),
          };
        }
        if (contents.includes('Generate Hint Level')) {
          return {
            text: JSON.stringify({
              focusPoint: 'Constructor injection timing',
              guidance: 'Constructor dependencies are resolved once when the Singleton is constructed, not per incoming request.',
              guidingPrompt: 'Given that, how many DbContext instances exist across 50 requests?',
            }),
          };
        }
        if (contents.includes('Produce a structured worked solution')) {
          return {
            text: JSON.stringify({
              summary: 'Injecting a Scoped service into a Singleton traps the scoped instance for the lifetime of the application.',
              stepByStepWalkthrough: [
                'Singleton is instantiated once on first resolve.',
                'The Scoped DbContext becomes captive to that Singleton.',
              ],
              domainExampleFormat: 'code',
              domainExampleContent: 'using var scope = scopeFactory.CreateScope();',
              keyInvariant: 'Never inject a shorter lifetime directly into a longer lifetime.',
              transitionToVerificationPrompt: 'Now prove your understanding on a brand new background worker scenario.',
            }),
          };
        }
        return {
          text: JSON.stringify({
            prompt: 'A background queue worker registered as Singleton needs a tenant audit repository. How should it obtain one safely per job?',
            scenarioContext: 'Background queue processing executes outside HTTP requests.',
            domainFormat: 'code',
            expectedReasoningCriteria: [
              'Create explicit scope per job via IServiceScopeFactory',
              'Dispose scope after job finishes',
            ],
            noveltyNote: 'Tests background job scope boundary instead of HTTP middleware.',
          }),
        };
      },
    },
  };

  const q = await generateSocraticQuestion({
    context: baseContext,
    strategyDecision: baseStrategy,
    adapter: progAdapter,
    aiClient,
  });
  assert.ok(q.question.includes('Singleton'));

  const ev = await evaluateTutoringResponse({
    context: baseContext,
    session: makeSession(),
    learnerResponse: 'Because singleton is longer.',
    adapter: progAdapter,
    aiClient,
  });
  assert.equal(ev.outcome, 'partially_correct');
  assert.equal(ev.identifiedMisconceptions.length, 1);

  const hint = await generateProgressiveHint({
    context: baseContext,
    session: makeSession(),
    targetHintLevel: 1,
    adapter: progAdapter,
    aiClient,
  });
  assert.equal(hint.level, 1);

  const worked = await generateWorkedSolution({
    context: baseContext,
    session: makeSession(),
    adapter: progAdapter,
    aiClient,
  });
  assert.equal(worked.domainExampleFormat, 'code');

  const ver = await generateVerificationQuestion({
    context: baseContext,
    session: makeSession({ workedSolution: worked }),
    adapter: progAdapter,
    aiClient,
  });
  assert.equal(ver.domainFormat, 'code');
});

test('service rejects invalid Zod schema, duplicate hints, non-novel verification prompts, and code output in non-programming subjects', async () => {
  // 1. Zod schema failure
  await assert.rejects(
    () =>
      evaluateTutoringResponse({
        context: baseContext,
        session: makeSession(),
        learnerResponse: 'test',
        adapter: progAdapter,
        aiClient: {
          models: {
            generateContent: async () => ({ text: JSON.stringify({ outcome: 'unknown_value' }) }),
          },
        },
      }),
    (err: unknown) => err instanceof GeminiServiceError && err.code === 'INVALID_TUTORING_SCHEMA'
  );

  // 2. Duplicate hint rejected
  const sessionWithHint = makeSession({
    hintsProvided: [
      {
        id: 'h-1',
        level: 1,
        style: 'socratic_trace',
        focusPoint: 'Lifetime',
        guidance: 'Think about how long the root service stays alive.',
        prompt: 'What happens across two requests?',
        createdAt: '2026-03-01T10:01:00.000Z',
      },
    ],
  });
  await assert.rejects(
    () =>
      generateProgressiveHint({
        context: baseContext,
        session: sessionWithHint,
        targetHintLevel: 2,
        adapter: progAdapter,
        aiClient: {
          models: {
            generateContent: async () => ({
              text: JSON.stringify({
                focusPoint: 'Lifetime',
                guidance: 'Think about how long the root service stays alive.',
                guidingPrompt: 'Try answering that.',
              }),
            }),
          },
        },
      }),
    (err: unknown) => err instanceof GeminiServiceError && err.code === 'DUPLICATE_HINT_REJECTED'
  );

  // 3. Non-programming discipline rejecting code format in workedSolution and verification
  await assert.rejects(
    () =>
      generateWorkedSolution({
        context: { ...baseContext, subject: 'Corporate Finance', instructionalFormat: 'applied_case_and_analysis' },
        session: makeSession({ subject: 'Corporate Finance', instructionalFormat: 'applied_case_and_analysis' }),
        adapter: nonProgAdapter,
        aiClient: {
          models: {
            generateContent: async () => ({
              text: JSON.stringify({
                summary: 'Discount cash flows properly before comparing projects.',
                stepByStepWalkthrough: ['Identify free cash flows.', 'Apply WACC discount rate.'],
                domainExampleFormat: 'code',
                domainExampleContent: 'const npv = 100;',
                keyInvariant: 'Time value of money requires discounting future inflows.',
                transitionToVerificationPrompt: 'Try a fresh valuation scenario.',
              }),
            }),
          },
        },
      }),
    (err: unknown) => err instanceof GeminiServiceError && err.code === 'DISCIPLINE_FORMAT_MISMATCH'
  );

  // 4. Non-novel verification prompt rejected
  await assert.rejects(
    () =>
      generateVerificationQuestion({
        context: baseContext,
        session: makeSession({
          currentQuestion: 'Why does a Singleton holding a Scoped service break concurrency?',
        }),
        adapter: progAdapter,
        aiClient: {
          models: {
            generateContent: async () => ({
              text: JSON.stringify({
                prompt: 'Why does a Singleton holding a Scoped service break concurrency?',
                scenarioContext: 'Same exact question context restated.',
                domainFormat: 'scenario',
                expectedReasoningCriteria: ['Criterion 1', 'Criterion 2'],
                noveltyNote: 'Attempted copy',
              }),
            }),
          },
        },
      }),
    (err: unknown) => err instanceof GeminiServiceError && err.code === 'NON_NOVEL_VERIFICATION_PROMPT'
  );
});
