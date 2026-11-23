import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AssessmentBlueprint,
  AssessmentItemSlotPlan,
} from '../../../../shared/types';
import { GeminiServiceError } from '../../client';
import type { PracticeGeminiClientLike } from '../adaptivePracticeService';
import { generateAdaptiveAssessmentItems } from '../adaptiveAssessmentService';

function makeBlueprint(
  overrides: Partial<AssessmentBlueprint> = {}
): AssessmentBlueprint {
  const now = '2026-04-01T12:00:00.000Z';
  return {
    id: 'bp-test-1',
    userId: 'user-1',
    learningPathId: 'lp-1',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    isProgrammingDomain: true,
    assessmentType: 'module',
    title: 'ASP.NET Core Module Assessment',
    purpose: 'Verify lifetime management and middleware pipeline ordering.',
    scopeSummary: 'Covers DI lifetimes and middleware.',
    instructions: ['Answer all items independently.'],
    sections: [
      {
        id: 'sec-1',
        title: 'Core Verification',
        objectiveFocus: 'Lifetimes',
        itemCount: 2,
        formats: ['multiple_choice', 'scenario'],
        targetCompetencyIds: ['comp-1'],
        weightPercent: 100,
      },
    ],
    competencies: [
      {
        competencyId: 'comp-1',
        code: 'ASP-DI-01',
        title: 'Dependency Injection Lifetimes',
        weightPercent: 100,
        targetItemCount: 2,
        currentProficiency: 'practising',
        currentEvidenceMaturity: 'single_demonstration',
        currentConfidence: 55,
        freshnessStatus: 'fresh',
        transferStatus: 'not_tested',
        activeMisconceptionCount: 0,
        unmetPrerequisiteIds: [],
      },
    ],
    objectives: [
      {
        id: 'obj-1',
        competencyId: 'comp-1',
        competencyCode: 'ASP-DI-01',
        moduleId: 'mod-1',
        moduleTitle: 'DI Fundamentals',
        text: 'Distinguish Singleton, Scoped, and Transient lifetimes.',
        requiredCoverageCount: 1,
      },
      {
        id: 'obj-2',
        competencyId: 'comp-1',
        competencyCode: 'ASP-DI-01',
        moduleId: 'mod-1',
        moduleTitle: 'DI Fundamentals',
        text: 'Prevent captive dependencies in long-lived workers.',
        requiredCoverageCount: 1,
      },
    ],
    prerequisites: [],
    requiredFormats: ['multiple_choice', 'scenario'],
    difficultyDistribution: {
      Beginner: 0,
      Developing: 1,
      Intermediate: 1,
      Advanced: 0,
      Expert: 0,
    },
    totalItems: 2,
    estimatedMinutes: 12,
    scoringRules: {
      weightedByBlueprint: true,
      partialCreditEnabled: true,
      unansweredCountsAsZero: true,
      uncertaintyTriggersReview: true,
      passThresholdPercent: 75,
      minimumIndependentSharePercent: 70,
      requireRichEvidenceForPass: true,
    },
    conditions: {
      allowNavigation: true,
      allowResume: true,
      hintsPermitted: false,
      referenceMaterialsPermitted: false,
      independentCompletionRequired: true,
      allowFinalizedEdits: false,
    },
    createdAt: now,
    validatedAt: now,
    ...overrides,
  };
}

function makeSlots(): AssessmentItemSlotPlan[] {
  return [
    {
      index: 0,
      sectionId: 'sec-1',
      sectionTitle: 'Core Verification',
      competencyId: 'comp-1',
      competencyCode: 'ASP-DI-01',
      competencyTitle: 'Dependency Injection Lifetimes',
      objectiveId: 'obj-1',
      objectiveText: 'Distinguish Singleton, Scoped, and Transient lifetimes.',
      moduleId: 'mod-1',
      format: 'multiple_choice',
      difficulty: 'Developing',
      weight: 45,
      requiresTransferNovelty: false,
      targetMisconceptionLabels: [],
      selectionRationale: 'Verify core lifetime boundaries.',
    },
    {
      index: 1,
      sectionId: 'sec-1',
      sectionTitle: 'Core Verification',
      competencyId: 'comp-1',
      competencyCode: 'ASP-DI-01',
      competencyTitle: 'Dependency Injection Lifetimes',
      objectiveId: 'obj-2',
      objectiveText: 'Prevent captive dependencies in long-lived workers.',
      moduleId: 'mod-1',
      format: 'scenario',
      difficulty: 'Intermediate',
      weight: 55,
      requiresTransferNovelty: true,
      targetMisconceptionLabels: [],
      selectionRationale: 'Test novel captive dependency prevention.',
    },
  ];
}

test('generateAdaptiveAssessmentItems validates structured Gemini output and attaches fingerprints', async () => {
  const client: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          items: [
            {
              slotIndex: 0,
              title: 'HTTP Request Lifetime Isolation',
              prompt:
                'Which ASP.NET Core service lifetime creates exactly one instance per HTTP request and disposes it when the request completes?',
              instructions: ['Select the single most accurate lifetime.'],
              estimatedMinutes: 4,
              options: [
                { id: 'A', label: 'Singleton' },
                { id: 'B', label: 'Scoped' },
                { id: 'C', label: 'Transient' },
                { id: 'D', label: 'Static Global' },
              ],
              correctOptionIds: ['B'],
              expectedAnswer: 'Scoped lifetime isolates per-request state.',
              rubricCriteria: [
                {
                  id: 'c1',
                  description: 'Selects Scoped lifetime',
                  weight: 100,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance: 'Full credit for B only.',
              referenceSolution: 'B — Scoped services are created once per request.',
              explanation:
                'Scoped registrations share state within a single request and are disposed at request end.',
            },
            {
              slotIndex: 1,
              title: 'Maritime Telemetry Worker Scope Design',
              prompt:
                'A maritime fleet ingestion service runs a Singleton background processor that must write vessel sensor readings using a Scoped repository. Explain the risk of direct constructor injection and design a safe scope resolution pattern.',
              scenarioContext:
                'Satellite telemetry hub ingesting 500 vessel pings per second in an unfamiliar logistics domain.',
              instructions: [
                'Identify why direct injection creates a captive dependency.',
                'Specify how to create and dispose a scope per batch.',
              ],
              estimatedMinutes: 8,
              noveltyNote:
                'Novel maritime satellite telemetry scenario distinct from standard web controller examples.',
              expectedAnswer:
                'Inject IServiceScopeFactory and create a new scope per telemetry batch.',
              rubricCriteria: [
                {
                  id: 'c1',
                  description: 'Identifies captive dependency memory/concurrency risk',
                  weight: 50,
                  requiredForFullCredit: true,
                },
                {
                  id: 'c2',
                  description: 'Uses IServiceScopeFactory with disposed per-batch scope',
                  weight: 50,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance:
                '50% credit if risk is identified without a safe scope factory fix.',
              referenceSolution:
                'Inject IServiceScopeFactory into the Singleton worker and resolve the repository inside using var scope = factory.CreateScope().',
              explanation:
                'Creating an explicit scope per batch prevents thread-safety corruption and ensures timely disposal.',
            },
          ],
        }),
      }),
    },
  };

  const items = await generateAdaptiveAssessmentItems({
    blueprint: makeBlueprint(),
    slots: makeSlots(),
    recentPrompts: [],
    avoidedFingerprints: [],
    client,
  });

  assert.equal(items.length, 2);
  assert.equal(items[0].format, 'multiple_choice');
  assert.deepEqual(items[0].correctOptionIds, ['B']);
  assert.equal(items[1].format, 'scenario');
  assert.equal(items[1].requiresTransferNovelty, true);
  assert.ok(items[0].patternFingerprint.length > 5);
  assert.ok(items[1].patternFingerprint.length > 5);
});

test('generateAdaptiveAssessmentItems retries on contradictory MCQ answer key and succeeds on attempt 2', async () => {
  let calls = 0;
  const client: PracticeGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        calls += 1;
        if (calls === 1) {
          // Contradictory MCQ: correctOptionIds references Z which does not exist!
          return {
            text: JSON.stringify({
              items: [
                {
                  slotIndex: 0,
                  title: 'Invalid MCQ Key Attempt',
                  prompt:
                    'Which ASP.NET Core service lifetime creates one instance per HTTP request?',
                  instructions: ['Choose one option.'],
                  estimatedMinutes: 4,
                  options: [
                    { id: 'A', label: 'Singleton' },
                    { id: 'B', label: 'Scoped' },
                    { id: 'C', label: 'Transient' },
                  ],
                  correctOptionIds: ['Z'],
                  expectedAnswer: 'Scoped',
                  rubricCriteria: [
                    {
                      id: 'c1',
                      description: 'Picks Scoped',
                      weight: 100,
                      requiredForFullCredit: true,
                    },
                  ],
                  partialCreditGuidance: 'Full credit only.',
                  referenceSolution: 'Scoped is per-request.',
                  explanation: 'Scoped services live for one HTTP request.',
                },
              ],
            }),
          };
        }

        // Verify retry feedback was injected into prompt
        assert.ok(
          String(args.contents).includes('PREVIOUS ATTEMPT FAILED VALIDATION')
        );
        return {
          text: JSON.stringify({
            items: [
              {
                slotIndex: 0,
                title: 'Valid MCQ Key Attempt',
                prompt:
                  'Which ASP.NET Core service lifetime creates one instance per HTTP request?',
                instructions: ['Choose one option.'],
                estimatedMinutes: 4,
                options: [
                  { id: 'A', label: 'Singleton' },
                  { id: 'B', label: 'Scoped' },
                  { id: 'C', label: 'Transient' },
                ],
                correctOptionIds: ['B'],
                expectedAnswer: 'Scoped',
                rubricCriteria: [
                  {
                    id: 'c1',
                    description: 'Picks Scoped',
                    weight: 100,
                    requiredForFullCredit: true,
                  },
                ],
                partialCreditGuidance: 'Full credit only.',
                referenceSolution: 'B — Scoped is per-request.',
                explanation:
                  'Scoped services are instantiated once per HTTP request scope.',
              },
            ],
          }),
        };
      },
    },
  };

  const singleSlot = [makeSlots()[0]];
  const items = await generateAdaptiveAssessmentItems({
    blueprint: makeBlueprint({ totalItems: 1 }),
    slots: singleSlot,
    recentPrompts: [],
    avoidedFingerprints: [],
    client,
  });

  assert.equal(calls, 2);
  assert.equal(items.length, 1);
  assert.deepEqual(items[0].correctOptionIds, ['B']);
});

test('generateAdaptiveAssessmentItems rejects duplicate prompts after bounded retries with ASSESSMENT_GENERATION_INVALID', async () => {
  const repeatedPrompt =
    'Which ASP.NET Core service lifetime creates exactly one instance per HTTP request and disposes it at the end?';

  const client: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          items: [
            {
              slotIndex: 0,
              title: 'Duplicate Item Test',
              prompt: repeatedPrompt,
              instructions: ['Choose one option.'],
              estimatedMinutes: 4,
              options: [
                { id: 'A', label: 'Singleton' },
                { id: 'B', label: 'Scoped' },
                { id: 'C', label: 'Transient' },
              ],
              correctOptionIds: ['B'],
              expectedAnswer: 'Scoped',
              rubricCriteria: [
                {
                  id: 'c1',
                  description: 'Selects Scoped',
                  weight: 100,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance: 'Full credit for B.',
              referenceSolution: 'B — Scoped.',
              explanation: 'Scoped lifetime is bound to one HTTP request.',
            },
          ],
        }),
      }),
    },
  };

  await assert.rejects(
    () =>
      generateAdaptiveAssessmentItems({
        blueprint: makeBlueprint({ totalItems: 1 }),
        slots: [makeSlots()[0]],
        recentPrompts: [repeatedPrompt],
        avoidedFingerprints: [],
        client,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.code === 'ASSESSMENT_GENERATION_INVALID'
  );
});
