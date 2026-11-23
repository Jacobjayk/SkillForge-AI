import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AdaptiveAssessmentSession,
  AssessmentBlueprint,
  AssessmentItemFull,
  WorkspaceSnapshot,
} from '../../../shared/types';
import type { PracticeGeminiClientLike } from '../../ai/services/adaptivePracticeService';
import { createSeedState } from '../../data/seedData';
import {
  evaluateAdaptiveAssessmentSession,
  mapAssessmentCompetencyToEvidenceSpec,
} from '../assessmentEvaluator';
import {
  AssessmentLifecycleError,
  assertValidAssessmentTransition,
  isAssessmentSessionExpired,
  isValidAssessmentTransition,
  sanitizeAssessmentSessionForClient,
} from '../assessmentLifecycle';
import { projectKnowledgeNode } from '../knowledgeModel';
import { buildPersistedKnowledgeNodeProjection } from '../knowledgeProjectionService';

function buildSnapshot(): WorkspaceSnapshot {
  const seed = createSeedState({
    id: 'user-eval-1',
    email: 'eval@example.com',
    displayName: 'Eval Learner',
  });
  return {
    user: seed.user,
    profile: seed.profile,
    learningPaths: seed.learningPaths,
    competencies: seed.competencies,
    competencyEvidence: [],
    assessments: seed.assessments,
    assessmentResults: [],
    progressRecords: [],
    knowledgeGaps: [],
    bookmarks: [],
    conversations: [],
    reviewSchedules: [],
    reviewAttempts: [],
    labSubmissions: [],
    knowledgeNodes: [],
    misconceptions: [],
    teachingInteractions: [],
    tutoringSessions: [],
    practiceSessions: [],
    assessmentBlueprints: [],
    adaptiveAssessmentSessions: [],
    recommendations: [],
    storageNotice: {
      engine: 'Local File Store',
      postgresqlReady: false,
      message: 'test',
    },
  };
}

function buildTestSession(
  items: AssessmentItemFull[],
  overrides: Partial<AdaptiveAssessmentSession> = {},
  blueprintOverrides: Partial<AssessmentBlueprint> = {}
): AdaptiveAssessmentSession {
  const now = '2026-04-01T12:00:00.000Z';
  const compId = items[0]?.competencyId ?? 'comp-di-lifetimes';
  const compCode = items[0]?.competencyCode ?? 'ASP-DI-01';
  const compTitle = items[0]?.competencyTitle ?? 'Dependency Injection Lifetimes';

  const blueprint: AssessmentBlueprint = {
    id: 'bp-eval-1',
    userId: 'user-eval-1',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    isProgrammingDomain: true,
    assessmentType: 'module',
    title: 'DI Lifetimes Module Assessment',
    purpose: 'Evaluate DI lifetime accuracy and reasoning.',
    scopeSummary: 'Covers DI lifetimes.',
    instructions: ['Answer independently.'],
    sections: [
      {
        id: 'sec-1',
        title: 'Section 1',
        objectiveFocus: 'Lifetimes',
        itemCount: items.length,
        formats: Array.from(new Set(items.map((i) => i.format))),
        targetCompetencyIds: [compId],
        weightPercent: 100,
      },
    ],
    competencies: [
      {
        competencyId: compId,
        code: compCode,
        title: compTitle,
        weightPercent: 100,
        targetItemCount: items.length,
        currentProficiency: 'practising',
        currentEvidenceMaturity: 'insufficient_evidence',
        currentConfidence: 30,
        freshnessStatus: 'needs_reassessment',
        transferStatus: 'not_tested',
        activeMisconceptionCount: 0,
        unmetPrerequisiteIds: [],
      },
    ],
    objectives: items.map((it) => ({
      id: it.objectiveId,
      competencyId: it.competencyId,
      competencyCode: it.competencyCode,
      moduleId: 'mod-di-lifetimes',
      moduleTitle: 'DI Lifetimes',
      text: it.objectiveText,
      requiredCoverageCount: 1,
    })),
    prerequisites: [],
    requiredFormats: Array.from(new Set(items.map((i) => i.format))),
    difficultyDistribution: {
      Beginner: 0,
      Developing: items.length,
      Intermediate: 0,
      Advanced: 0,
      Expert: 0,
    },
    totalItems: items.length,
    estimatedMinutes: 15,
    scoringRules: {
      weightedByBlueprint: true,
      partialCreditEnabled: true,
      unansweredCountsAsZero: true,
      uncertaintyTriggersReview: true,
      passThresholdPercent: 75,
      minimumIndependentSharePercent: 70,
      requireRichEvidenceForPass: false,
    },
    conditions: {
      allowNavigation: true,
      allowResume: true,
      hintsPermitted: true,
      referenceMaterialsPermitted: true,
      independentCompletionRequired: true,
      allowFinalizedEdits: false,
    },
    createdAt: now,
    validatedAt: now,
    ...blueprintOverrides,
  };

  return {
    id: 'aasess-eval-1',
    userId: 'user-eval-1',
    blueprintId: blueprint.id,
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    subject: 'ASP.NET Core',
    assessmentType: blueprint.assessmentType,
    title: blueprint.title,
    status: 'evaluating',
    blueprint,
    items,
    responses: {},
    currentItemIndex: 0,
    hintsUsedByItem: {},
    selfReportedAssisted: false,
    evidenceIdsRecorded: [],
    version: 2,
    processedRequestIds: [],
    createdAt: now,
    startedAt: '2026-04-01T11:50:00.000Z',
    updatedAt: now,
    ...overrides,
  };
}

test('assessmentLifecycle enforces all valid/invalid state transitions, resume permissions, expiration, and zero secret exposure', () => {
  assert.equal(isValidAssessmentTransition('created', 'in_progress'), true);
  assert.equal(isValidAssessmentTransition('in_progress', 'evaluating'), true);
  assert.equal(isValidAssessmentTransition('evaluating', 'completed'), true);
  assert.equal(isValidAssessmentTransition('evaluating', 'awaiting_review'), true);
  assert.equal(isValidAssessmentTransition('awaiting_review', 'completed'), true);

  // Terminal states cannot reopen
  assert.equal(isValidAssessmentTransition('completed', 'in_progress'), false);
  assert.equal(isValidAssessmentTransition('expired', 'in_progress'), false);
  assert.equal(isValidAssessmentTransition('in_progress', 'completed'), false);

  // Resume from abandoned depends on allowResume flag
  assert.equal(
    isValidAssessmentTransition('abandoned', 'in_progress', { allowResume: false }),
    false
  );
  assert.equal(
    isValidAssessmentTransition('abandoned', 'in_progress', { allowResume: true }),
    true
  );

  assert.throws(
    () => assertValidAssessmentTransition('completed', 'in_progress'),
    (err: unknown) => err instanceof AssessmentLifecycleError && err.statusCode === 409
  );

  // Server-side expiration
  assert.equal(
    isAssessmentSessionExpired(
      { status: 'in_progress', expiresAt: '2026-04-01T11:59:00.000Z' },
      '2026-04-01T12:00:00.000Z'
    ),
    true
  );
  assert.equal(
    isAssessmentSessionExpired(
      { status: 'completed', expiresAt: '2026-04-01T11:59:00.000Z' },
      '2026-04-01T12:00:00.000Z'
    ),
    false
  );

  // Strict sanitization strips all secret evaluation keys
  const secretItem: AssessmentItemFull = {
    id: 'item-sec-1',
    index: 0,
    sectionId: 'sec-1',
    sectionTitle: 'Section 1',
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    objectiveId: 'obj-1',
    objectiveText: 'Pick right lifetime.',
    format: 'multiple_choice',
    difficulty: 'Developing',
    weight: 100,
    title: 'Lifetime Check',
    prompt: 'Which lifetime is per-request?',
    instructions: ['Choose one.'],
    estimatedMinutes: 3,
    selectionRationale: 'Check basics.',
    patternFingerprint: 'fp-1',
    requiresTransferNovelty: false,
    options: [
      { id: 'A', label: 'Singleton' },
      { id: 'B', label: 'Scoped' },
    ],
    correctOptionIds: ['B'],
    expectedNumericValue: 42,
    numericTolerance: 0.1,
    expectedAnswer: 'SECRET_EXPECTED',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'SECRET_RUBRIC',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'SECRET_PARTIAL',
    referenceSolution: 'SECRET_SOLUTION',
    explanation: 'SECRET_EXPLANATION',
    sandboxTestCode: 'SECRET_SANDBOX_TEST',
    hints: [
      {
        level: 1,
        assistanceLevel: 'small_hint',
        prompt: 'Hint 1 prompt',
        guidance: 'Hint 1 guidance',
      },
      {
        level: 2,
        assistanceLevel: 'substantial_assistance',
        prompt: 'UNREVEALED_HINT_2',
        guidance: 'UNREVEALED_GUIDANCE_2',
      },
    ],
    generatedByModel: 'gemini-3-flash-preview',
    generatedAt: '2026-04-01T12:00:00.000Z',
  };

  const session = buildTestSession([secretItem], {
    status: 'in_progress',
    hintsUsedByItem: { 'item-sec-1': 1 },
  });

  const sanitized = sanitizeAssessmentSessionForClient(session);
  const serialized = JSON.stringify(sanitized);

  for (const forbidden of [
    'correctOptionIds',
    'expectedNumericValue',
    'numericTolerance',
    'expectedAnswer',
    'rubricCriteria',
    'partialCreditGuidance',
    'referenceSolution',
    'sandboxTestCode',
    'SECRET_EXPECTED',
    'SECRET_RUBRIC',
    'SECRET_PARTIAL',
    'SECRET_SOLUTION',
    'SECRET_EXPLANATION',
    'SECRET_SANDBOX_TEST',
    'UNREVEALED_HINT_2',
  ]) {
    assert.ok(
      !serialized.includes(forbidden),
      `Sanitized session leaked forbidden secret: ${forbidden}`
    );
  }
  assert.equal(sanitized.items[0].totalHintsAvailable, 2);
  assert.equal(sanitized.items[0].revealedHints.length, 1);
});

test('evaluateAdaptiveAssessmentSession handles objective + numerical + partial credit + unanswered and enforces objective-only confidence cap <= 65', async () => {
  const snapshot = buildSnapshot();
  const comp = snapshot.competencies[0];
  const now = '2026-04-01T12:00:00.000Z';

  const items: AssessmentItemFull[] = [
    {
      id: 'item-mcq',
      index: 0,
      sectionId: 'sec-1',
      sectionTitle: 'Objective Checks',
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
      objectiveId: 'obj-1',
      objectiveText: 'Select request-scoped lifetime.',
      format: 'multiple_choice',
      difficulty: 'Developing',
      weight: 40,
      title: 'MCQ Lifetime',
      prompt: 'Which lifetime is per-request?',
      instructions: ['Pick one.'],
      estimatedMinutes: 3,
      selectionRationale: 'Objective recall check.',
      patternFingerprint: 'fp-mcq',
      requiresTransferNovelty: false,
      options: [
        { id: 'A', label: 'Singleton' },
        { id: 'B', label: 'Scoped' },
      ],
      correctOptionIds: ['B'],
      expectedAnswer: 'B',
      rubricCriteria: [
        { id: 'c1', description: 'Selects B', weight: 100, requiredForFullCredit: true },
      ],
      partialCreditGuidance: 'All or nothing.',
      referenceSolution: 'B — Scoped.',
      explanation: 'Scoped is per-request.',
      generatedByModel: 'gemini-3-flash-preview',
      generatedAt: now,
    },
    {
      id: 'item-num',
      index: 1,
      sectionId: 'sec-1',
      sectionTitle: 'Objective Checks',
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
      objectiveId: 'obj-2',
      objectiveText: 'Compute effective throughput.',
      format: 'numerical',
      difficulty: 'Intermediate',
      weight: 40,
      title: 'Numeric Tolerance',
      prompt: 'Compute throughput in req/s.',
      instructions: ['Enter numeric result.'],
      estimatedMinutes: 4,
      selectionRationale: 'Numeric calculation check.',
      patternFingerprint: 'fp-num',
      requiresTransferNovelty: false,
      expectedNumericValue: 125.0,
      numericTolerance: 1.5,
      numericUnit: 'req/s',
      expectedAnswer: '125 req/s',
      rubricCriteria: [
        { id: 'c1', description: 'Within tolerance', weight: 100, requiredForFullCredit: true },
      ],
      partialCreditGuidance: 'Full credit within 1.5 req/s.',
      referenceSolution: '125 req/s',
      explanation: '1000 / 8 = 125 req/s.',
      generatedByModel: 'gemini-3-flash-preview',
      generatedAt: now,
    },
    {
      id: 'item-unanswered',
      index: 2,
      sectionId: 'sec-1',
      sectionTitle: 'Objective Checks',
      competencyId: comp.id,
      competencyCode: comp.code,
      competencyTitle: comp.title,
      objectiveId: 'obj-3',
      objectiveText: 'Multi-select traits.',
      format: 'multiple_select',
      difficulty: 'Intermediate',
      weight: 20,
      title: 'MSQ Unanswered',
      prompt: 'Select all true statements.',
      instructions: ['Select all that apply.'],
      estimatedMinutes: 3,
      selectionRationale: 'Multi-select check.',
      patternFingerprint: 'fp-msq',
      requiresTransferNovelty: false,
      options: [
        { id: 'A', label: 'True 1' },
        { id: 'B', label: 'True 2' },
        { id: 'C', label: 'False' },
      ],
      correctOptionIds: ['A', 'B'],
      expectedAnswer: 'A, B',
      rubricCriteria: [
        { id: 'c1', description: 'Selects A and B', weight: 100, requiredForFullCredit: true },
      ],
      partialCreditGuidance: 'Partial credit for subset.',
      referenceSolution: 'A and B.',
      explanation: 'Both A and B hold.',
      generatedByModel: 'gemini-3-flash-preview',
      generatedAt: now,
    },
  ];

  const session = buildTestSession(items, {
    responses: {
      'item-mcq': {
        itemId: 'item-mcq',
        submission: { selectedOptionIds: ['B'] },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: now,
      },
      'item-num': {
        itemId: 'item-num',
        submission: { numericResponse: '125.5' },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: now,
      },
    },
  });

  const result = await evaluateAdaptiveAssessmentSession({
    session,
    snapshot,
    nowIso: now,
  });

  assert.equal(result.nextStatus, 'completed');
  assert.equal(result.report.overallScorePercent, 80); // 40 + 40 + 0
  assert.equal(result.report.completionConditions.unansweredItemCount, 1);
  assert.equal(result.itemEvaluations[2].outcome, 'unanswered');
  assert.equal(result.itemEvaluations[2].scorePercent, 0);

  // Evidence spec must classify as deterministic + objective_only -> Phase 4.0 caps confidence <= 65 & NEVER promotes to mastered
  assert.equal(result.evidenceSpecs.length, 1);
  assert.equal(result.evidenceSpecs[0].verificationType, 'deterministic');
  assert.equal(result.evidenceSpecs[0].evidenceScope, 'objective_only');

  const projected = buildPersistedKnowledgeNodeProjection({
    userId: snapshot.user.id,
    competency: comp,
    subject: 'ASP.NET Core',
    evidence: [
      {
        id: 'ev-aa-1',
        userId: snapshot.user.id,
        competencyId: comp.id,
        sourceType: result.evidenceSpecs[0].sourceType,
        sourceId: session.id,
        verificationType: result.evidenceSpecs[0].verificationType,
        assisted: result.evidenceSpecs[0].assisted,
        evidenceScope: result.evidenceSpecs[0].evidenceScope,
        dimension: result.evidenceSpecs[0].dimension,
        score: result.evidenceSpecs[0].score,
        passed: result.evidenceSpecs[0].passed,
        createdAt: now,
      },
    ],
    misconceptions: [],
    nowIso: now,
  });

  assert.ok(
    projected.confidenceScore <= 65,
    `Objective-only assessment confidence must be <= 65, got ${projected.confidenceScore}`
  );
  assert.notEqual(projected.proficiency, 'mastered');
});

test('evaluateAdaptiveAssessmentSession flags ambiguous written evaluation as awaiting_review and suppresses mastery evidence promotion', async () => {
  const snapshot = buildSnapshot();
  const comp = snapshot.competencies[0];
  const now = '2026-04-01T12:00:00.000Z';

  const writtenItem: AssessmentItemFull = {
    id: 'item-written-ambig',
    index: 0,
    sectionId: 'sec-1',
    sectionTitle: 'Written Reasoning',
    competencyId: comp.id,
    competencyCode: comp.code,
    competencyTitle: comp.title,
    objectiveId: 'obj-w1',
    objectiveText: 'Explain captive dependency hazards.',
    format: 'short_written',
    difficulty: 'Intermediate',
    weight: 100,
    title: 'Captive Dependency Analysis',
    prompt: 'Explain why injecting a Scoped DbContext into a Singleton service fails under concurrency.',
    instructions: ['Be specific about thread safety and disposal.'],
    estimatedMinutes: 6,
    selectionRationale: 'Check deep reasoning.',
    patternFingerprint: 'fp-written-1',
    requiresTransferNovelty: false,
    expectedAnswer: 'Singletons outlive requests and share a non-thread-safe DbContext.',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Identifies lifetime mismatch',
        weight: 50,
        requiredForFullCredit: true,
      },
      {
        id: 'c2',
        description: 'Explains concurrency / disposal hazard',
        weight: 50,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: '50% if only lifetime mismatch is mentioned.',
    referenceSolution: 'Use IServiceScopeFactory to scope each operation.',
    explanation: 'DbContext is not thread-safe and must remain scoped.',
    generatedByModel: 'gemini-3-flash-preview',
    generatedAt: now,
  };

  const ambiguousClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'ambiguous',
          scorePercent: 50,
          feedbackSummary:
            'The response mentions scope lifetimes briefly but leaves the concurrency mechanism too ambiguous to grade conclusively.',
          criterionResults: [
            {
              criterionId: 'c1',
              description: 'Identifies lifetime mismatch',
              met: 'partial',
              scorePercent: 50,
              feedback: 'Vague mention of lifetimes.',
            },
            {
              criterionId: 'c2',
              description: 'Explains concurrency / disposal hazard',
              met: 'missed',
              scorePercent: 0,
              feedback: 'Concurrency impact not clarified.',
            },
          ],
          reasoningGaps: ['Did not clarify whether DbContext is thread-safe.'],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Clarify your reasoning with a concrete request lifecycle trace.'],
          uncertaintyNote: 'Ambiguous response — flagged for human review.',
        }),
      }),
    },
  };

  const session = buildTestSession([writtenItem], {
    responses: {
      'item-written-ambig': {
        itemId: 'item-written-ambig',
        submission: { textResponse: 'Maybe the scope sticks around too long sometimes.' },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: now,
      },
    },
  });

  const result = await evaluateAdaptiveAssessmentSession({
    session,
    snapshot,
    client: ambiguousClient,
    nowIso: now,
  });

  assert.equal(result.nextStatus, 'awaiting_review');
  assert.equal(result.report.requiresReview, true);
  assert.equal(result.report.passingCriteriaMet, false);
  assert.equal(result.report.itemsRequiringReview.length, 1);
  assert.equal(result.evidenceSpecs[0].shouldRecord, false);
});

test('evaluateAdaptiveAssessmentSession distinguishes sandbox-executed code from AI-unexecuted code and never promotes single assessment to Mastered', async () => {
  const snapshot = buildSnapshot();
  const comp = snapshot.competencies[0];
  const now = '2026-04-01T12:00:00.000Z';

  const codeItem: AssessmentItemFull = {
    id: 'item-code-csharp',
    index: 0,
    sectionId: 'sec-1',
    sectionTitle: 'Practical Code',
    competencyId: comp.id,
    competencyCode: comp.code,
    competencyTitle: comp.title,
    objectiveId: 'obj-code',
    objectiveText: 'Implement safe scope resolution in C#.',
    format: 'code_writing',
    difficulty: 'Intermediate',
    weight: 100,
    title: 'Scope Factory Implementation',
    prompt: 'Implement ProcessAsync using IServiceScopeFactory in C#.',
    instructions: ['Resolve IOrderRepo inside a disposed scope.'],
    estimatedMinutes: 8,
    selectionRationale: 'Check practical implementation.',
    patternFingerprint: 'fp-code-cs',
    requiresTransferNovelty: true,
    starterCode: 'public async Task ProcessAsync() {\n  // TODO\n}',
    codeLanguage: 'csharp', // no sandbox execution available
    expectedAnswer: 'using var scope = _factory.CreateScope();',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Creates and disposes scope properly',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'Full credit if scope is created and disposed.',
    referenceSolution:
      'using var scope = _factory.CreateScope();\nvar repo = scope.ServiceProvider.GetRequiredService<IOrderRepo>();',
    explanation: 'Disposing the scope releases scoped resources cleanly.',
    generatedByModel: 'gemini-3-flash-preview',
    generatedAt: now,
  };

  const strongRubricClient: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'correct',
          scorePercent: 95,
          feedbackSummary: 'Static review confirms proper scope creation and disposal.',
          criterionResults: [
            {
              criterionId: 'c1',
              description: 'Creates and disposes scope properly',
              met: 'full',
              scorePercent: 95,
              feedback: 'Uses using var scope cleanly.',
            },
          ],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Attempt an executable lab to verify runtime behavior.'],
        }),
      }),
    },
  };

  const session = buildTestSession(
    [codeItem],
    {
      responses: {
        'item-code-csharp': {
          itemId: 'item-code-csharp',
          submission: {
            codeResponse:
              'using var scope = _factory.CreateScope();\nvar repo = scope.ServiceProvider.GetRequiredService<IOrderRepo>();\nawait repo.SaveAsync();',
          },
          answered: true,
          hintsUsedCount: 0,
          referenceMaterialViewed: false,
          selfReportedAssisted: false,
          finalized: true,
          savedAt: now,
        },
      },
    },
    { assessmentType: 'transfer' }
  );

  const result = await evaluateAdaptiveAssessmentSession({
    session,
    snapshot,
    client: strongRubricClient,
    nowIso: now,
  });

  // Unexecuted code MUST be honestly labeled ai_advisory_unexecuted (NEVER sandbox_execution)
  assert.equal(result.itemEvaluations[0].verificationMethod, 'ai_advisory_unexecuted');
  assert.equal(result.report.completionConditions.aiUnexecutedCodeItemCount, 1);
  assert.equal(result.report.completionConditions.sandboxExecutedItemCount, 0);

  // Evidence spec maps to ai_rubric (never sandbox_execution!) and transfer_unfamiliar dimension
  const spec = result.evidenceSpecs[0];
  assert.equal(spec.shouldRecord, true);
  assert.equal(spec.verificationType, 'ai_rubric');
  assert.equal(spec.dimension, 'transfer_unfamiliar');

  // Even a 95% independent transfer assessment CANNOT promote a competency to mastered in one shot!
  const nodeEval = projectKnowledgeNode({
    competency: comp,
    evidence: [
      {
        id: 'ev-transfer-1',
        competencyId: comp.id,
        sourceType: spec.sourceType,
        verificationType: spec.verificationType,
        assisted: false,
        evidenceScope: spec.evidenceScope,
        dimension: spec.dimension,
        score: spec.score,
        passed: true,
        createdAt: now,
      },
    ],
    misconceptions: [],
    nowIso: now,
  });
  assert.notEqual(nodeEval.proficiency, 'mastered');
  assert.ok(
    nodeEval.transferStatus === 'transfer_emerging' ||
      nodeEval.transferStatus === 'transfer_established',
    `Expected transfer evidence to advance transferStatus, got ${nodeEval.transferStatus}`
  );
});

test('mapAssessmentCompetencyToEvidenceSpec enforces assisted cap (<= 70) when hints or self-reported assistance are used', () => {
  const snapshot = buildSnapshot();
  const comp = snapshot.competencies[0];
  const now = '2026-04-01T12:00:00.000Z';

  const { competencySummary, evidenceSpec } = mapAssessmentCompetencyToEvidenceSpec({
    session: buildTestSession([], { selfReportedAssisted: true }),
    competencyId: comp.id,
    competencyCode: comp.code,
    competencyTitle: comp.title,
    passThresholdPercent: 75,
    itemEvals: [
      {
        itemId: 'item-assisted-1',
        index: 0,
        sectionId: 'sec-1',
        competencyId: comp.id,
        competencyCode: comp.code,
        competencyTitle: comp.title,
        objectiveId: 'obj-1',
        objectiveText: 'Resolve scoped services safely.',
        format: 'short_written',
        difficulty: 'Intermediate',
        weight: 100,
        answered: true,
        outcome: 'correct',
        scorePercent: 92,
        weightedScore: 92,
        maxWeight: 100,
        passed: true,
        verificationMethod: 'ai_rubric',
        evaluationConfidence: 'high',
        requiresReview: false,
        feedbackSummary: 'Accurate explanation.',
        criterionResults: [],
        reasoningGaps: [],
        detectedMisconceptions: [],
        explanation: 'Use IServiceScopeFactory.',
        referenceSolution: 'Create a scope per operation.',
        evaluatedAt: now,
      },
    ],
    responses: {
      'item-assisted-1': {
        itemId: 'item-assisted-1',
        submission: { textResponse: 'Use IServiceScopeFactory per operation.' },
        answered: true,
        hintsUsedCount: 1,
        referenceMaterialViewed: false,
        selfReportedAssisted: true,
        finalized: true,
        savedAt: now,
      },
    },
  });

  assert.equal(competencySummary.assisted, true);
  assert.equal(evidenceSpec.assisted, true);

  const nodeEval = projectKnowledgeNode({
    competency: comp,
    evidence: [
      {
        id: 'ev-assisted-1',
        competencyId: comp.id,
        sourceType: evidenceSpec.sourceType,
        verificationType: evidenceSpec.verificationType,
        assisted: evidenceSpec.assisted,
        evidenceScope: evidenceSpec.evidenceScope,
        dimension: evidenceSpec.dimension,
        score: evidenceSpec.score,
        passed: evidenceSpec.passed,
        createdAt: now,
      },
    ],
    misconceptions: [],
    nowIso: now,
  });
  assert.ok(
    nodeEval.confidenceScore <= 70,
    `Assisted-only evidence must cap confidence <= 70, got ${nodeEval.confidenceScore}`
  );
  assert.notEqual(nodeEval.proficiency, 'mastered');
});
