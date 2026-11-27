import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  PracticeExerciseFull,
  PracticeSelectionDecision,
  WorkspaceSnapshot,
} from '../../../../shared/types';
import { createSeedState } from '../../../data/seedData';
import { buildAdaptivePracticeContext } from '../../../adaptive/practiceContextBuilder';
import { selectAdaptivePractice } from '../../../adaptive/practiceSelector';
import {
  evaluateWrittenPracticeResponse,
  generateAdaptivePracticeExercise,
  type PracticeGeminiClientLike,
} from '../adaptivePracticeService';
import { GeminiServiceError } from '../../client';

function buildFixture(subjectOverride?: string) {
  const state = createSeedState();
  const snap: WorkspaceSnapshot = {
    ...state,
    practiceSessions: [],
    adaptiveAssessmentSessions: [],
    retentionRevisionSessions: [],
    recommendations: [],
    storageNotice: {
      engine: 'Local File Store',
      postgresqlReady: false,
      message: 'test',
    },
  };
  const lp = snap.learningPaths[0];
  if (subjectOverride) {
    lp.subject = subjectOverride;
  }
  const mod = lp.milestones[0].modules[0];
  const les = mod.lessons[0];
  const compId = mod.competencyIds[0];
  mod.prerequisiteModuleIds = [];
  mod.competencyIds = [compId];
  snap.misconceptions = [];

  const context = buildAdaptivePracticeContext(snap, {
    userId: snap.user.id,
    learningPathId: lp.id,
    moduleId: mod.id,
    lessonId: les.id,
    competencyId: compId,
  });
  const decision = selectAdaptivePractice(context);
  return { context, decision };
}

function validMcqPayload() {
  return {
    title: 'Choosing the Correct Lifetime Registration',
    prompt:
      'Which service registration prevents cross-request state leakage when wrapping a per-request database transaction?',
    scenarioContext:
      'An API handles 200 concurrent checkout requests and shares an order validation pipeline.',
    instructions: ['Select the single best registration lifetime.'],
    estimatedMinutes: 4,
    options: [
      { id: 'A', label: 'Singleton registration with mutable fields' },
      { id: 'B', label: 'Scoped registration per HTTP request boundary' },
      { id: 'C', label: 'Static global dictionary shared across threads' },
      { id: 'D', label: 'Cached singleton factory holding a DbContext' },
    ],
    correctOptionIds: ['B'],
    expectedAnswer: 'B — Scoped registration isolates transaction state per request.',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Identifies request-scoped isolation',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'Full credit for B; 0% otherwise.',
    hints: [
      {
        level: 1,
        prompt: 'How long should a database unit of work live?',
        guidance: 'Match the lifetime of the database context to a single request.',
      },
      {
        level: 2,
        prompt: 'Which lifetime creates one instance per incoming request?',
        guidance: 'Scoped services are created once per request scope and disposed at the end.',
      },
    ],
    referenceSolution: 'Option B (Scoped) isolates each transaction to one request.',
    explanation:
      'Scoped lifetimes align object disposal and tracking state with each HTTP request.',
  };
}

test('generateAdaptivePracticeExercise retries once when first MCQ output has invalid correctOptionIds and succeeds on valid second output', async () => {
  const { context, decision } = buildFixture();
  const mcqDecision: PracticeSelectionDecision = {
    ...decision,
    format: 'multiple_choice',
    mode: 'foundational',
    requiresTransferNovelty: false,
  };

  let calls = 0;
  const mockClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async (args) => {
        calls += 1;
        if (calls === 1) {
          // Invalid: correctOptionIds points to nonexistent option Z
          return {
            text: JSON.stringify({
              ...validMcqPayload(),
              correctOptionIds: ['Z'],
            }),
          };
        }
        assert.ok(
          String(args.contents).includes('PREVIOUS GENERATION FAILED VALIDATION')
        );
        return { text: JSON.stringify(validMcqPayload()) };
      },
    },
  };

  const ex = await generateAdaptivePracticeExercise({
    context,
    decision: mcqDecision,
    client: mockClient,
    nowIso: '2026-04-01T12:00:00.000Z',
  });

  assert.equal(calls, 2);
  assert.equal(ex.format, 'multiple_choice');
  assert.deepEqual(ex.correctOptionIds, ['B']);
  assert.equal(ex.hints[0].assistanceLevel, 'small_hint');
  assert.equal(ex.hints[1].assistanceLevel, 'substantial_assistance');
});

test('generateAdaptivePracticeExercise fails gracefully after retry exhaustion when numerical key is missing', async () => {
  const { context, decision } = buildFixture('Applied Statistics');
  const numDecision: PracticeSelectionDecision = {
    ...decision,
    format: 'numerical',
    mode: 'application',
    isProgrammingDomain: false,
    requiresTransferNovelty: false,
  };

  let calls = 0;
  const mockClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => {
        calls += 1;
        return {
          text: JSON.stringify({
            title: 'Compute Conditional Probability',
            prompt: 'Calculate P(A | B) given P(A and B) = 0.24 and P(B) = 0.60.',
            instructions: ['Enter the decimal value.'],
            estimatedMinutes: 5,
            // Missing expectedNumericValue!
            expectedAnswer: '0.40',
            rubricCriteria: [
              {
                id: 'c1',
                description: 'Applies Bayes ratio correctly',
                weight: 100,
                requiredForFullCredit: true,
              },
            ],
            partialCreditGuidance: 'Partial credit for near rounding.',
            hints: [
              {
                level: 1,
                prompt: 'Recall the conditional probability formula.',
                guidance: 'Divide the joint probability by the conditioning event probability.',
              },
              {
                level: 2,
                prompt: 'Which number goes in the denominator?',
                guidance: 'Use P(B) = 0.60 as the denominator.',
              },
            ],
            referenceSolution: '0.24 / 0.60 = 0.40',
            explanation: 'Conditional probability restricts the sample space to event B.',
          }),
        };
      },
    },
  };

  await assert.rejects(
    () =>
      generateAdaptivePracticeExercise({
        context,
        decision: numDecision,
        client: mockClient,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.code === 'PRACTICE_GENERATION_INVALID'
  );
  assert.equal(calls, 2);
});

test('generateAdaptivePracticeExercise enforces transfer novelty and retries when first candidate mirrors lesson text', async () => {
  const { context, decision } = buildFixture();
  const transferDecision: PracticeSelectionDecision = {
    ...decision,
    mode: 'transfer',
    format: 'scenario',
    requiresTransferNovelty: true,
  };

  const excerptCopy = `${context.baseContext.lessonTitle} ${context.baseContext.existingLessonExcerpt.conceptualExplanation}`;
  let calls = 0;
  const mockClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => {
        calls += 1;
        if (calls === 1) {
          return {
            text: JSON.stringify({
              title: 'Repeat Lesson Prompt',
              prompt: excerptCopy.slice(0, 400),
              scenarioContext: excerptCopy.slice(0, 300),
              instructions: ['Explain what happens.'],
              estimatedMinutes: 7,
              expectedAnswer: 'Avoid captive dependencies.',
              rubricCriteria: [
                {
                  id: 'c1',
                  description: 'Identifies lifetime issue',
                  weight: 100,
                  requiredForFullCredit: true,
                },
              ],
              partialCreditGuidance: 'Partial credit for naming scope.',
              hints: [
                {
                  level: 1,
                  prompt: 'Check object duration.',
                  guidance: 'Compare process-wide vs per-request.',
                },
                {
                  level: 2,
                  prompt: 'Use a scope factory.',
                  guidance: 'Create an explicit scope per operation.',
                },
              ],
              referenceSolution: 'Use IServiceScopeFactory.',
              explanation: 'Explicit scopes keep state isolated.',
            }),
          };
        }

        return {
          text: JSON.stringify({
            title: 'Airport Baggage Belt Telemetry Isolation',
            prompt:
              'An airport baggage sorting hub uses a single long-lived conveyor dispatcher that accidentally retains a per-flight manifest writer across departures. Diagnose the cross-flight corruption and propose an isolation boundary.',
            scenarioContext:
              'Real-time aviation luggage routing platform processing simultaneous international flights.',
            noveltyNote: 'Applies lifetime isolation to an aviation telemetry pipeline.',
            instructions: ['Identify the lifetime mismatch', 'Design the corrected boundary'],
            estimatedMinutes: 8,
            expectedAnswer:
              'Create a per-flight scope via a factory instead of retaining the manifest writer on the process-wide dispatcher.',
            rubricCriteria: [
              {
                id: 'c1',
                description: 'Diagnoses retained short-lived writer in long-lived dispatcher',
                weight: 50,
                requiredForFullCredit: true,
              },
              {
                id: 'c2',
                description: 'Proposes per-flight scoped factory creation and disposal',
                weight: 50,
                requiredForFullCredit: true,
              },
            ],
            partialCreditGuidance: '50% for diagnosing retention without boundary fix.',
            hints: [
              {
                level: 1,
                prompt: 'How long does the dispatcher live vs one flight manifest?',
                guidance: 'Compare the lifecycles of the two components.',
              },
              {
                level: 2,
                prompt: 'How can a long-lived dispatcher obtain a fresh per-flight writer?',
                guidance: 'Inject a factory that constructs and disposes a scope for each flight.',
              },
            ],
            referenceSolution:
              'Inject a scope factory into the dispatcher so each flight creates and disposes its own manifest writer.',
            explanation:
              'Decoupling short-lived transactional writers from long-lived dispatchers prevents cross-flight state contamination.',
          }),
        };
      },
    },
  };

  const exercise = await generateAdaptivePracticeExercise({
    context,
    decision: transferDecision,
    client: mockClient,
  });

  assert.equal(calls, 2);
  assert.equal(exercise.title, 'Airport Baggage Belt Telemetry Isolation');
});

test('evaluateWrittenPracticeResponse handles ambiguous responses and honestly labels unexecuted code advisory reviews', async () => {
  const baseExercise: PracticeExerciseFull = {
    id: 'pex-code-1',
    mode: 'application',
    difficulty: 'Intermediate',
    format: 'code_writing',
    title: 'Implement Rate Limiter Token Bucket',
    prompt: 'Write a thread-safe Go token bucket limiter.',
    instructions: ['Implement Allow() bool'],
    estimatedMinutes: 10,
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'GO-01',
    targetCompetencyTitle: 'Concurrency Primitives',
    selectionRationale: 'Practice concurrency safety',
    patternFingerprint: 'code_writing:application:token-bucket',
    codeLanguage: 'go',
    starterCode: 'package limiter',
    hints: [
      {
        level: 1,
        assistanceLevel: 'small_hint',
        prompt: 'Protect shared token count.',
        guidance: 'Use sync.Mutex around token refill and decrement.',
      },
      {
        level: 2,
        assistanceLevel: 'substantial_assistance',
        prompt: 'Compute elapsed time.',
        guidance: 'Refill tokens based on time.Since(lastRefill).',
      },
    ],
    expectedAnswer: 'Mutex-guarded refill and decrement.',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Synchronizes access to token counter',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: '50% if refill works without mutex.',
    referenceSolution: 'Use sync.Mutex and clamp tokens to capacity.',
    explanation: 'A mutex prevents data races when concurrent goroutines call Allow().',
    generatedByModel: 'gemini-3-flash-preview',
    generatedAt: '2026-04-01T12:00:00.000Z',
  };

  const advisoryClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'partially_correct',
          scorePercent: 70,
          feedbackSummary: 'Mutex locking is sound, but token refill misses capacity clamping.',
          criterionResults: [
            {
              criterionId: 'c1',
              description: 'Synchronizes access to token counter',
              met: 'partial',
              scorePercent: 70,
              feedback: 'Mutex used properly; cap refill at burst size.',
            },
          ],
          reasoningGaps: ['Unbounded token growth during idle periods.'],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Clamp token count to max capacity on refill.'],
        }),
      }),
    },
  };

  const advisoryResult = await evaluateWrittenPracticeResponse({
    exercise: baseExercise,
    submission: { codeResponse: 'func (b *Bucket) Allow() bool { return true }' },
    subject: 'Go Backend Engineering',
    isUnexecutedCodeAdvisory: true,
    sandboxUnavailabilityReason: 'Go runtime is not installed in this environment.',
    client: advisoryClient,
  });

  assert.equal(advisoryResult.verificationMethod, 'ai_advisory_unexecuted');
  assert.ok(advisoryResult.feedbackSummary.toLowerCase().includes('not executed'));

  const ambiguousClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'ambiguous',
          scorePercent: 0,
          feedbackSummary: 'Your two-word reply is too brief to verify reasoning.',
          criterionResults: [
            {
              criterionId: 'c1',
              description: 'Synchronizes access to token counter',
              met: 'missed',
              scorePercent: 0,
              feedback: 'Not enough detail to evaluate.',
            },
          ],
          reasoningGaps: ['Clarify how concurrent calls update the counter.'],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Write out the locking and refill steps explicitly.'],
          uncertaintyNote: 'Response was ambiguous; please clarify without penalty.',
        }),
      }),
    },
  };

  const ambigResult = await evaluateWrittenPracticeResponse({
    exercise: baseExercise,
    submission: { textResponse: 'just lock' },
    subject: 'Go Backend Engineering',
    isUnexecutedCodeAdvisory: false,
    client: ambiguousClient,
  });
  assert.equal(ambigResult.outcome, 'ambiguous');
  assert.equal(ambigResult.passed, false);
  assert.ok(ambigResult.uncertaintyNote);
});
