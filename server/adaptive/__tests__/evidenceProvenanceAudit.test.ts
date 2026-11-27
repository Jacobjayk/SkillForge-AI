import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdaptiveAssessmentSession,
  Assessment,
  AssessmentBlueprint,
  AssessmentItemFull,
  AssessmentResult,
  Competency,
  LabExecutionResult,
  PracticeExerciseFull,
  TutoringEvaluationResult,
  TutoringSession,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { FileLearningRepository } from '../../data/repository';
import { createSeedState } from '../../data/seedData';
import { getPublicLabExercises } from '../../labs/exercises';
import { classifyEvidenceProvenance } from '../freshness';
import {
  classifyAssessmentCompetencyProvenance,
  classifyLabEvidenceProvenance,
} from '../knowledgeProjectionService';
import { buildAdaptiveLearnerContext } from '../learnerContextBuilder';
import {
  buildVerificationEvidenceInput,
  decideNextSocraticStep,
} from '../socraticTutorOrchestrator';
import { defaultSubjectAdapterRegistry } from '../subjectAdapters';
import { evaluatePracticeSubmission } from '../practiceEvaluator';
import { mapPracticeAttemptToEvidenceSpec } from '../practiceSelector';
import {
  evaluateAdaptiveAssessmentSession,
  mapAssessmentCompetencyToEvidenceSpec,
} from '../assessmentEvaluator';
import { evaluateCompetencyTransition } from '../../../src/utils/progression';

function makeTempRepo(): { repo: FileLearningRepository; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-prov-audit-'));
  const filePath = path.join(dir, 'db.json');
  const repo = new FileLearningRepository(filePath);
  return {
    repo,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

function buildSeedSnapshot(): WorkspaceSnapshot {
  const seed = createSeedState({
    id: 'user-prov-1',
    email: 'prov@example.com',
    displayName: 'Provenance Learner',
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

function makeSecurityBlockedLabResult(
  overrides: Partial<LabExecutionResult> = {}
): LabExecutionResult {
  return {
    id: 'exec-blocked-1',
    submissionId: 'sub-blocked-1',
    language: 'javascript',
    status: 'security_blocked',
    passed: false,
    passedTests: 0,
    totalTests: 3,
    testResults: [],
    stdout: '',
    stderr: '',
    durationMs: 2,
    timedOut: false,
    blockedReason: 'Disallowed child_process import detected.',
    sandboxIsolation: {
      mode: 'dev_subprocess',
      separateProcess: true,
      strippedEnv: true,
      ephemeralWorkspaceCleaned: true,
      networkGuardApplied: true,
      timeoutMs: 5000,
      maxOutputBytes: 65536,
    },
    executedAt: '2026-04-01T12:00:00.000Z',
    ...overrides,
  };
}

function makeAssessmentItem(
  partial: Partial<AssessmentItemFull> &
    Pick<
      AssessmentItemFull,
      'id' | 'index' | 'format' | 'weight' | 'title' | 'prompt'
    >
): AssessmentItemFull {
  return {
    sectionId: 'sec-1',
    sectionTitle: 'Section 1',
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    objectiveId: `obj-${partial.index + 1}`,
    objectiveText: partial.title,
    difficulty: 'Developing',
    instructions: ['Answer accurately.'],
    estimatedMinutes: 5,
    selectionRationale: 'Provenance audit test item.',
    patternFingerprint: `fp-${partial.id}`,
    requiresTransferNovelty: false,
    expectedAnswer: 'Expected answer.',
    rubricCriteria: [],
    partialCreditGuidance: 'Award partial credit for partial reasoning.',
    referenceSolution: 'Reference solution.',
    explanation: 'Explanation.',
    generatedByModel: 'test-model',
    generatedAt: '2026-04-01T12:00:00.000Z',
    ...partial,
  };
}

function buildAssessmentSessionFixture(
  items: AssessmentItemFull[],
  overrides: Partial<AdaptiveAssessmentSession> = {},
  blueprintOverrides: Partial<AssessmentBlueprint> = {}
): AdaptiveAssessmentSession {
  const now = '2026-04-01T12:00:00.000Z';
  const compId = items[0]?.competencyId ?? 'comp-di-lifetimes';
  const compCode = items[0]?.competencyCode ?? 'ASP-DI-01';
  const compTitle = items[0]?.competencyTitle ?? 'Dependency Injection Lifetimes';

  const blueprint: AssessmentBlueprint = {
    id: 'bp-prov-1',
    userId: 'user-prov-1',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    isProgrammingDomain: true,
    assessmentType: 'module',
    title: 'Provenance Audit Assessment',
    purpose: 'Verify honest provenance across items.',
    scopeSummary: 'Audit scope.',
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
      hintsPermitted: false,
      referenceMaterialsPermitted: false,
      independentCompletionRequired: true,
      allowFinalizedEdits: false,
    },
    createdAt: now,
    validatedAt: now,
    ...blueprintOverrides,
  };

  return {
    id: 'asess-prov-1',
    userId: 'user-prov-1',
    blueprintId: blueprint.id,
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    subject: 'ASP.NET Core',
    assessmentType: blueprint.assessmentType,
    title: blueprint.title,
    status: 'in_progress',
    blueprint,
    items,
    currentItemIndex: 0,
    responses: {},
    hintsUsedByItem: {},
    selfReportedAssisted: false,
    itemEvaluations: [],
    evidenceIdsRecorded: [],
    version: 1,
    processedRequestIds: [],
    createdAt: now,
    startedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

// ============================================================================
// 1. Phase 4.0 — mentor_review richness precedence
// ============================================================================

test('Phase 4.0: persisted mentor_review (ai_rubric) classifies as assisted_formative with cap 70 (not objective_only)', async () => {
  const { repo, cleanup } = makeTempRepo();
  try {
    const snap = await repo.getSnapshot();
    const comp = snap.competencies[0];
    assert.ok(comp);

    const write = await repo.recordCompetencyEvidence({
      competencyId: comp.id,
      sourceType: 'mentor_review',
      sourceId: 'mentor-audit-1',
      verificationType: 'ai_rubric',
      assisted: false, // normalized to true for mentor_review
      score: 96,
      passed: true,
      summary: 'Mentor walkthrough verification',
      createdAt: '2026-04-01T10:00:00.000Z',
    });

    assert.equal(write.evidence.assisted, true);
    const prov = classifyEvidenceProvenance(write.evidence, comp.id);
    assert.equal(prov.richness, 'assisted_formative');
    assert.equal(prov.sourceWeight, 0.65);
    assert.equal(prov.effectivePassWeight, 0.5);
    assert.equal(write.knowledgeNode.proficiency, 'demonstrated_with_assistance');
    assert.ok(
      write.knowledgeNode.confidenceScore <= 70,
      `Expected mentor_review confidence <= 70, got ${write.knowledgeNode.confidenceScore}`
    );
  } finally {
    cleanup();
  }
});

// ============================================================================
// 2. Phase 4.0B — Legacy assessment per-competency pass & substantive gating
// ============================================================================

test('Phase 4.0B: multi-competency assessment uses per-competency pass instead of overall result.passed', async () => {
  const { repo, cleanup } = makeTempRepo();
  try {
    const snap = await repo.getSnapshot();
    const lp = snap.learningPaths[0];
    const mod = lp.milestones[0].modules[0];
    const comps = snap.competencies.filter((c) => c.learningPathId === lp.id);
    assert.ok(comps.length >= 2);
    const compA = comps[0];
    const compB = comps[1];

    const assessment: Assessment = {
      id: 'assess-per-comp-1',
      learningPathId: lp.id,
      moduleId: mod.id,
      title: 'Two-Competency Diagnostic',
      learningObjectives: ['Explain Comp A', 'Explain Comp B'],
      passThresholdPercent: 75,
      createdAt: '2026-04-01T11:00:00.000Z',
      questions: [
        {
          id: 'q-a',
          assessmentId: 'assess-per-comp-1',
          orderIndex: 0,
          competencyId: compA.id,
          type: 'short_answer',
          difficulty: 'applied',
          prompt: 'Explain Comp A',
          maxPoints: 80,
          expectedCriteria: ['Must explain mechanism.'],
          rubric: 'Must explain mechanism.',
        },
        {
          id: 'q-b',
          assessmentId: 'assess-per-comp-1',
          orderIndex: 1,
          competencyId: compB.id,
          type: 'short_answer',
          difficulty: 'applied',
          prompt: 'Explain Comp B',
          maxPoints: 20,
          expectedCriteria: ['Must explain mechanism.'],
          rubric: 'Must explain mechanism.',
        },
      ],
    };

    const result: AssessmentResult = {
      id: 'res-per-comp-1',
      attemptId: 'att-per-comp-1',
      assessmentId: assessment.id,
      learningPathId: lp.id,
      moduleId: mod.id,
      userId: snap.user.id,
      scorePercent: 80,
      passed: true, // Overall passed (80/100)
      assisted: false,
      conceptualUnderstandingScore: 80,
      practicalImplementationScore: 80,
      explanationClarityScore: 80,
      remediationRecommendations: [],
      knowledgeGapsIdentified: [],
      questionEvaluations: [
        {
          questionId: 'q-a',
          isCorrect: true,
          earnedPoints: 80,
          maxPoints: 80,
          verificationMethod: 'ai_rubric',
          feedback: 'Correct.',
        },
        {
          questionId: 'q-b',
          isCorrect: false,
          earnedPoints: 0,
          maxPoints: 20,
          verificationMethod: 'ai_rubric',
          feedback: 'Missed completely.',
        },
      ],
      evaluatedAt: '2026-04-01T12:00:00.000Z',
    };

    await repo.saveAssessment(assessment);
    await repo.recordAssessmentResult(result, []);

    const after = await repo.getSnapshot();
    const evA = after.competencyEvidence.find(
      (e) => e.sourceId === result.id && e.competencyId === compA.id
    );
    const evB = after.competencyEvidence.find(
      (e) => e.sourceId === result.id && e.competencyId === compB.id
    );
    const updatedB = after.competencies.find((c) => c.id === compB.id);

    assert.ok(evA && evB && updatedB);
    assert.equal(evA.passed, true);
    assert.equal(evA.score, 100);
    assert.equal(evB.passed, false, '0% Comp B must NOT inherit overall passed=true');
    assert.equal(evB.score, 0);
    assert.notEqual(
      updatedB.status,
      'demonstrated_independently',
      '0% Comp B must NOT promote to demonstrated_independently'
    );
  } finally {
    cleanup();
  }
});

test('Phase 4.0B: passed MCQ + failed/blank written question downgrades to deterministic + objective_only', () => {
  const assessment: Assessment = {
    id: 'assess-mcq-carry',
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    title: 'Mixed Slice Assessment',
    learningObjectives: ['Pick and explain'],
    passThresholdPercent: 75,
    createdAt: '2026-04-01T11:00:00.000Z',
    questions: [
      {
        id: 'q-mcq',
        assessmentId: 'assess-mcq-carry',
        orderIndex: 0,
        competencyId: 'comp-1',
        type: 'multiple_choice',
        difficulty: 'foundational',
        prompt: 'Pick one',
        maxPoints: 80,
        options: [
          { id: 'a', text: 'Option A' },
          { id: 'b', text: 'Option B' },
        ],
        correctOptionIds: ['a'],
        expectedCriteria: ['Select A'],
        rubric: 'Deterministic option match.',
      },
      {
        id: 'q-written',
        assessmentId: 'assess-mcq-carry',
        orderIndex: 1,
        competencyId: 'comp-1',
        type: 'short_answer',
        difficulty: 'applied',
        prompt: 'Explain why',
        maxPoints: 20,
        expectedCriteria: ['Explain mechanism'],
        rubric: 'Mechanism',
      },
    ],
  };

  const result: AssessmentResult = {
    id: 'res-mcq-carry',
    attemptId: 'att-mcq-carry',
    assessmentId: assessment.id,
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    userId: 'u-1',
    scorePercent: 80,
    passed: true,
    assisted: false,
    conceptualUnderstandingScore: 80,
    practicalImplementationScore: 50,
    explanationClarityScore: 0,
    remediationRecommendations: [],
    knowledgeGapsIdentified: [],
    questionEvaluations: [
      {
        questionId: 'q-mcq',
        isCorrect: true,
        earnedPoints: 80,
        maxPoints: 80,
        verificationMethod: 'deterministic',
        feedback: 'Correct.',
      },
      {
        questionId: 'q-written',
        isCorrect: false,
        earnedPoints: 0,
        maxPoints: 20,
        verificationMethod: 'ai_rubric',
        feedback: 'Left blank.',
      },
    ],
    evaluatedAt: '2026-04-01T12:00:00.000Z',
  };

  const prov = classifyAssessmentCompetencyProvenance({
    assessment,
    result,
    competencyId: 'comp-1',
  });
  assert.equal(prov.passed, true);
  assert.equal(prov.verificationType, 'deterministic');
  assert.equal(prov.evidenceScope, 'objective_only');
});

test('Phase 4.0B: single-question passed practical assessment gets mixed_or_practical without cross-competency length leakage', () => {
  const assessment: Assessment = {
    id: 'assess-single-prac',
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    title: 'Practical Debugging Assessment',
    learningObjectives: ['Fix concurrency race'],
    passThresholdPercent: 75,
    createdAt: '2026-04-01T11:00:00.000Z',
    questions: [
      {
        id: 'q-1',
        assessmentId: 'assess-single-prac',
        orderIndex: 0,
        competencyId: 'comp-1',
        type: 'debugging',
        difficulty: 'production',
        prompt: 'Fix the race condition',
        maxPoints: 100,
        expectedCriteria: ['Identify lock contention and fix'],
        rubric: 'Identify lock contention and fix.',
      },
    ],
  };

  const result: AssessmentResult = {
    id: 'res-single-prac',
    attemptId: 'att-single-prac',
    assessmentId: assessment.id,
    learningPathId: 'lp-1',
    moduleId: 'mod-1',
    userId: 'u-1',
    scorePercent: 92,
    passed: true,
    assisted: false,
    conceptualUnderstandingScore: 90,
    practicalImplementationScore: 92,
    explanationClarityScore: 90,
    remediationRecommendations: [],
    knowledgeGapsIdentified: [],
    questionEvaluations: [
      {
        questionId: 'q-1',
        isCorrect: true,
        earnedPoints: 92,
        maxPoints: 100,
        verificationMethod: 'ai_rubric',
        feedback: 'Accurate fix.',
      },
    ],
    evaluatedAt: '2026-04-01T12:00:00.000Z',
  };

  const prov = classifyAssessmentCompetencyProvenance({
    assessment,
    result,
    competencyId: 'comp-1',
  });
  assert.equal(prov.passed, true);
  assert.equal(prov.verificationType, 'ai_rubric');
  assert.equal(prov.evidenceScope, 'mixed_or_practical');
  assert.equal(prov.dimension, 'practical_implementation');
});

// ============================================================================
// 3. Phase 4.0B — Coding Labs security_blocked & assisted provenance
// ============================================================================

test('Phase 4.0B: security_blocked lab execution records NO evidence; assisted curated lab caps confidence <= 70', async () => {
  const curatedLab = getPublicLabExercises()[0];
  assert.ok(curatedLab);

  const blockedProv = classifyLabEvidenceProvenance({
    exerciseId: curatedLab.id,
    isCuratedExercise: true,
    competencyId: 'comp-1',
    executionResult: makeSecurityBlockedLabResult(),
  });
  assert.equal(blockedProv.shouldRecordEvidence, false);

  const { repo, cleanup } = makeTempRepo();
  try {
    const snap = await repo.getSnapshot();
    const comp = snap.competencies[0];
    assert.ok(comp);

    const blockedRecord = await repo.recordLabSubmission({
      exerciseId: curatedLab.id,
      exerciseTitle: curatedLab.title,
      learningPathId: comp.learningPathId,
      competencyId: comp.id,
      language: curatedLab.language,
      files: [
        {
          name: 'index.js',
          language: curatedLab.language,
          content: 'require("child_process")',
        },
      ],
      executionResult: makeSecurityBlockedLabResult(),
    });
    assert.equal(
      blockedRecord.evidence,
      undefined,
      'security_blocked lab must not write CompetencyEvidence'
    );

    const assistedPassResult: LabExecutionResult = {
      ...makeSecurityBlockedLabResult({
        id: 'exec-pass-assisted',
        submissionId: 'sub-pass-assisted',
        status: 'passed',
        passed: true,
        passedTests: 3,
        totalTests: 3,
        blockedReason: undefined,
      }),
    };

    const assistedRecord = await repo.recordLabSubmission({
      exerciseId: curatedLab.id,
      exerciseTitle: curatedLab.title,
      learningPathId: comp.learningPathId,
      competencyId: comp.id,
      language: curatedLab.language,
      files: [
        {
          name: 'index.js',
          language: curatedLab.language,
          content: 'export const ok = true;',
        },
      ],
      executionResult: assistedPassResult,
      assisted: true,
    });

    assert.ok(assistedRecord.evidence);
    assert.equal(assistedRecord.evidence.assisted, true);
    assert.equal(assistedRecord.evidence.sourceType, 'practical_lab');
    assert.equal(assistedRecord.evidence.verificationType, 'sandbox_execution');
    assert.equal(
      assistedRecord.competency?.status,
      'demonstrated_with_guidance'
    );
    assert.ok(
      (assistedRecord.knowledgeNode?.confidenceScore ?? 0) <= 70,
      'Assisted curated lab must cap Phase 4.0 confidence <= 70'
    );
  } finally {
    cleanup();
  }
});

// ============================================================================
// 4. Phase 4.1 — learnerContextBuilder excludes self_check from assisted/objective counts
// ============================================================================

test('Phase 4.1: non-verifiable self_check evidence does not inflate assistedOnlyCount or objectiveOnlyCount', () => {
  const snap = buildSeedSnapshot();
  const lp = snap.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const lesson = mod.lessons[0];
  const compId = mod.competencyIds[0];
  const comp = snap.competencies.find((c) => c.id === compId)!;

  snap.competencyEvidence.push({
    id: 'ev-self-check-1',
    userId: snap.user.id,
    competencyId: comp.id,
    sourceType: 'exercise',
    sourceId: 'custom-lab-1',
    verificationType: 'self_check',
    assisted: true,
    evidenceScope: 'objective_only',
    score: 100,
    passed: false,
    summary: 'Custom lab self-check',
    createdAt: '2026-04-01T10:00:00.000Z',
  });

  const ctx = buildAdaptiveLearnerContext({
    snapshot: snap,
    learningPathId: lp.id,
    moduleId: mod.id,
    lessonId: lesson.id,
    competencyId: comp.id,
    nowIso: '2026-04-01T12:00:00.000Z',
  });

  assert.equal(ctx.provenanceSummary.validEvidenceCount, 0);
  assert.equal(ctx.provenanceSummary.assistedOnlyCount, 0);
  assert.equal(ctx.provenanceSummary.objectiveOnlyCount, 0);
  assert.equal(ctx.provenanceSummary.ambiguousOrLegacyCount, 1);
});

// ============================================================================
// 5. Phase 4.2 — Socratic failed unaided verification is NOT marked assisted
// ============================================================================

test('Phase 4.2: failed unaided independent verification sets assistedDuringVerification=false (and assisted=false)', () => {
  const session: TutoringSession = {
    id: 'tut-prov-1',
    userId: 'user-prov-1',
    learningPathId: 'lp-aspnet-core',
    moduleId: 'mod-di-lifetimes',
    lessonId: 'les-di-lifetimes',
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    learningObjective: 'Explain captive dependency risks.',
    selectedStrategyId: 'misconception_correction',
    stage: 'independent_verification',
    status: 'active',
    currentHintLevel: 2,
    maxHintLevelReached: 2,
    attemptCount: 1,
    maxAttemptsBeforeWorkedSolution: 3,
    verificationAttemptsCount: 0,
    substantialAssistanceUsed: true,
    currentQuestion: 'Why is a scoped service inside a singleton unsafe?',
    turns: [],
    hintsProvided: [],
    learnerResponses: [],
    misconceptionsIdentified: [],
    verificationTask: {
      id: 'ver-1',
      scenarioContext: 'Background worker holding DbContext.',
      prompt: 'Explain what happens across requests.',
      domainFormat: 'scenario',
      expectedReasoningCriteria: ['Lifetime mismatch'],
      noveltyNote: 'Novel background service lifetime scenario.',
      verificationHintsUsed: 0,
      generatedAt: '2026-04-01T12:00:00.000Z',
    },
    processedRequestIds: [],
    version: 1,
    createdAt: '2026-04-01T11:50:00.000Z',
    updatedAt: '2026-04-01T12:00:00.000Z',
  };

  const failedEval: TutoringEvaluationResult = {
    outcome: 'incorrect',
    reasoningQuality: 'developing',
    whatUnderstood: 'Recognized singleton persists across app lifetime.',
    whatMisunderstood: 'Missed that DbContext is not thread-safe across requests.',
    identifiedMisconceptions: [
      {
        label: 'Assumed DbContext is thread-safe',
        description: 'Treated scoped DbContext as safe for concurrent access.',
        severity: 'high',
      },
    ],
    offerHint: true,
    readyForIndependentVerification: false,
    nextAction: 'give_hint',
    feedbackToLearner: 'Think about concurrent HTTP requests.',
    evaluatedAt: '2026-04-01T12:01:00.000Z',
  };

  const adapter = defaultSubjectAdapterRegistry.getAdapter('coding_and_debugging');
  const step = decideNextSocraticStep({
    session,
    evaluation: failedEval,
    adapter,
  });

  assert.equal(step.shouldRecordVerificationEvidence, true);
  assert.equal(step.verificationPassedUnaided, false);
  assert.equal(
    step.assistedDuringVerification,
    false,
    'Failed unaided verification (0 verification hints) must NOT be classified as assisted'
  );

  const evSpec = buildVerificationEvidenceInput({
    session,
    evaluation: failedEval,
    passed: false,
    assistedDuringVerification: step.assistedDuringVerification,
    verificationTaskId: 'ver-1',
  });
  assert.equal(evSpec.assisted, false);
  assert.equal(evSpec.passed, false);
  assert.match(evSpec.summary, /\(unaided, not passed\)/);

  // When a hint WAS used during verification, assistedDuringVerification must be true
  const hintedSession: TutoringSession = {
    ...session,
    verificationTask: {
      ...session.verificationTask!,
      verificationHintsUsed: 1,
    },
  };
  const hintedStep = decideNextSocraticStep({
    session: hintedSession,
    evaluation: failedEval,
    adapter,
  });
  assert.equal(hintedStep.assistedDuringVerification, true);
});

// ============================================================================
// 6. Phase 4.3 — Practice evaluator & selector provenance corrections
// ============================================================================

test('Phase 4.3: security_blocked sets executed=false & shouldRecord=false; failed sandbox omits [sandbox verified]; guided=assisted; retention sandbox keeps retention_review', async () => {
  const codingExercise: PracticeExerciseFull = {
    id: 'pex-1',
    format: 'code_writing',
    mode: 'application',
    difficulty: 'Intermediate',
    title: 'Retry Backoff Helper',
    prompt: 'Implement retry with exponential backoff.',
    instructions: ['Implement retry helper with max attempts.'],
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'JS-ASYNC-01',
    targetCompetencyTitle: 'Async Control Flow',
    selectionRationale: 'Practice async retry control flow.',
    patternFingerprint: 'fp-pex-1',
    codeLanguage: 'javascript',
    starterCode: 'export function retry() {}',
    sandboxTestCode: 'assert(true)',
    expectedAnswer: 'Exponential retry loop with maxAttempts guard.',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Retries up to limit',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'Partial credit for basic retry loop.',
    hints: [],
    referenceSolution: 'export async function retry() {}',
    explanation: 'Use exponential delay.',
    estimatedMinutes: 10,
    generatedByModel: 'test-model',
    generatedAt: '2026-04-01T12:00:00.000Z',
  };

  // 6A: security_blocked
  const blockedEval = await evaluatePracticeSubmission({
    exercise: codingExercise,
    submission: { codeResponse: 'import cp from "child_process";' },
    subject: 'JavaScript',
    attemptId: 'att-blocked',
    sandboxRunner: async () => makeSecurityBlockedLabResult(),
    nowIso: '2026-04-01T12:05:00.000Z',
  });
  assert.equal(blockedEval.sandboxSummary?.executed, false);
  assert.match(blockedEval.sandboxSummary?.note ?? '', /blocked/i);

  const blockedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: codingExercise,
    evaluation: blockedEval,
    assistanceLevel: 'independent',
    attemptId: 'att-blocked',
  });
  assert.equal(blockedSpec.shouldRecord, false);

  // 6B: failed sandbox run must NOT say "[sandbox verified]"
  const failedSandboxEval = await evaluatePracticeSubmission({
    exercise: codingExercise,
    submission: { codeResponse: 'export function retry() { return null; }' },
    subject: 'JavaScript',
    attemptId: 'att-fail',
    sandboxRunner: async () =>
      makeSecurityBlockedLabResult({
        status: 'failed',
        passed: false,
        passedTests: 0,
        totalTests: 3,
        blockedReason: undefined,
      }),
    nowIso: '2026-04-01T12:06:00.000Z',
  });
  assert.equal(failedSandboxEval.sandboxSummary?.executed, true);
  const failedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: codingExercise,
    evaluation: failedSandboxEval,
    assistanceLevel: 'independent',
    attemptId: 'att-fail',
  });
  assert.equal(failedSpec.shouldRecord, true);
  assert.equal(failedSpec.passed, false);
  assert.ok(!failedSpec.summary.includes('[sandbox verified]'));
  assert.ok(failedSpec.summary.includes('[sandbox tests failed]'));

  // 6C: guided mode with 0 extra hints still records assisted=true
  const guidedExercise: PracticeExerciseFull = {
    ...codingExercise,
    mode: 'guided',
  };
  const passedSandboxEval = await evaluatePracticeSubmission({
    exercise: guidedExercise,
    submission: { codeResponse: 'export function retry() { return 1; }' },
    subject: 'JavaScript',
    attemptId: 'att-guided',
    sandboxRunner: async () =>
      makeSecurityBlockedLabResult({
        status: 'passed',
        passed: true,
        passedTests: 3,
        totalTests: 3,
        blockedReason: undefined,
      }),
    nowIso: '2026-04-01T12:07:00.000Z',
  });
  const guidedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: guidedExercise,
    evaluation: passedSandboxEval,
    assistanceLevel: 'independent',
    attemptId: 'att-guided',
  });
  assert.equal(guidedSpec.assisted, true);
  assert.match(guidedSpec.summary, /guided practice/i);
  assert.ok(guidedSpec.summary.includes('[sandbox tests passed]'));

  // 6D: retention mode coding sandbox preserves retention_review & knowledge_retention
  const retentionExercise: PracticeExerciseFull = {
    ...codingExercise,
    mode: 'retention',
  };
  const retentionSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: retentionExercise,
    evaluation: passedSandboxEval,
    assistanceLevel: 'independent',
    attemptId: 'att-ret',
  });
  assert.equal(retentionSpec.sourceType, 'retention_review');
  assert.equal(retentionSpec.dimension, 'knowledge_retention');
  assert.equal(retentionSpec.verificationType, 'sandbox_execution');
});

// ============================================================================
// 7. Phase 4.4 — Adaptive assessment evaluator provenance corrections
// ============================================================================

test('Phase 4.4: referenceMaterialViewed marks assisted & non-independent; passed MCQ + failed sandbox downgrades to objective_only + deterministic', async () => {
  const snap = buildSeedSnapshot();
  const mcqItem = makeAssessmentItem({
    id: 'item-mcq-1',
    index: 0,
    format: 'multiple_choice',
    weight: 75,
    title: 'Lifetime MCQ',
    prompt: 'Which lifetime is per HTTP request?',
    options: [
      { id: 'a', label: 'Scoped' },
      { id: 'b', label: 'Singleton' },
    ],
    correctOptionIds: ['a'],
    explanation: 'Scoped is per request.',
    referenceSolution: 'Scoped',
  });

  const codingItem = makeAssessmentItem({
    id: 'item-code-1',
    index: 1,
    format: 'code_writing',
    difficulty: 'Intermediate',
    weight: 25,
    title: 'Fix Captive Dependency',
    prompt: 'Implement scoped resolution safely.',
    codeLanguage: 'javascript',
    starterCode: 'export function fix() {}',
    sandboxTestCode: 'assert(true)',
    rubricCriteria: [
      {
        id: 'r1',
        description: 'Avoid captive dependency',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    explanation: 'Use IServiceScopeFactory.',
    referenceSolution: 'Use scope factory.',
  });

  // 7A: MCQ passes (75/75), coding sandbox FAILS (0/25) -> score 75% passes,
  // but must downgrade to objective_only + deterministic (NEVER practical_lab/sandbox_execution)
  const sessionMixed = buildAssessmentSessionFixture([mcqItem, codingItem], {
    responses: {
      'item-mcq-1': {
        itemId: 'item-mcq-1',
        submission: { selectedOptionIds: ['a'] },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: '2026-04-01T12:05:00.000Z',
      },
      'item-code-1': {
        itemId: 'item-code-1',
        submission: { codeResponse: 'export function fix() { return false; }' },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: '2026-04-01T12:06:00.000Z',
      },
    },
  });

  const evalMixed = await evaluateAdaptiveAssessmentSession({
    session: sessionMixed,
    snapshot: snap,
    sandboxRunner: async () =>
      makeSecurityBlockedLabResult({
        status: 'failed',
        passed: false,
        passedTests: 0,
        totalTests: 2,
        blockedReason: undefined,
      }),
    nowIso: '2026-04-01T12:07:00.000Z',
  });

  const compRes = evalMixed.report.competencyResults[0];
  const evSpec = evalMixed.evidenceSpecs[0];
  assert.equal(compRes.scorePercent, 75);
  assert.equal(compRes.objectiveOnly, true);
  assert.equal(compRes.practicalOrExecutionVerified, false);
  assert.equal(evSpec.sourceType, 'assessment');
  assert.equal(evSpec.verificationType, 'deterministic');
  assert.equal(evSpec.evidenceScope, 'objective_only');
  assert.equal(evSpec.passed, true);

  // 7B: referenceMaterialViewed = true marks assisted & breaks independentCompletion
  const sessionRef = buildAssessmentSessionFixture([mcqItem], {
    responses: {
      'item-mcq-1': {
        itemId: 'item-mcq-1',
        submission: { selectedOptionIds: ['a'] },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: true,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: '2026-04-01T12:05:00.000Z',
      },
    },
  });
  const evalRef = await evaluateAdaptiveAssessmentSession({
    session: sessionRef,
    snapshot: snap,
    nowIso: '2026-04-01T12:06:00.000Z',
  });
  assert.equal(evalRef.report.completionConditions.independentCompletion, false);
  assert.equal(evalRef.report.competencyResults[0].assisted, true);
  assert.equal(evalRef.report.competencyResults[0].independent, false);
  assert.equal(evalRef.evidenceSpecs[0].assisted, true);
  assert.match(evalRef.evidenceSpecs[0].reason, /reference materials/i);
  assert.equal(evalRef.report.passingCriteriaMet, false);
});

test('Phase 4.4: objective-only novel item cannot grant supportsTransfer; unexecuted code discloses in summary; security_blocked excluded from sandbox count & evidence', () => {
  const novelMcq = makeAssessmentItem({
    id: 'item-novel-mcq',
    index: 0,
    format: 'multiple_choice',
    difficulty: 'Advanced',
    weight: 50,
    title: 'Novel MCQ',
    prompt: 'Pick one in unfamiliar scenario.',
    options: [{ id: 'a', label: 'A' }],
    correctOptionIds: ['a'],
    requiresTransferNovelty: true,
  });

  const nonNovelWritten = makeAssessmentItem({
    id: 'item-written-2',
    index: 1,
    format: 'code_writing',
    difficulty: 'Intermediate',
    weight: 50,
    title: 'Standard Code Review',
    prompt: 'Write standard pattern.',
    requiresTransferNovelty: false,
  });

  const session = buildAssessmentSessionFixture([novelMcq, nonNovelWritten]);
  const mapped = mapAssessmentCompetencyToEvidenceSpec({
    session,
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    passThresholdPercent: 75,
    responses: {
      'item-novel-mcq': {
        itemId: 'item-novel-mcq',
        submission: { selectedOptionIds: ['a'] },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: '2026-04-01T12:05:00.000Z',
      },
      'item-written-2': {
        itemId: 'item-written-2',
        submission: { codeResponse: 'class Foo {}' },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: '2026-04-01T12:06:00.000Z',
      },
    },
    itemEvals: [
      {
        itemId: 'item-novel-mcq',
        index: 0,
        sectionId: 'sec-1',
        competencyId: 'comp-di-lifetimes',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'DI Lifetimes',
        objectiveId: 'obj-1',
        objectiveText: 'Novel transfer MCQ',
        format: 'multiple_choice',
        difficulty: 'Advanced',
        weight: 50,
        answered: true,
        outcome: 'correct',
        scorePercent: 100,
        weightedScore: 50,
        maxWeight: 50,
        passed: true,
        verificationMethod: 'deterministic',
        evaluationConfidence: 'high',
        requiresReview: false,
        feedbackSummary: 'Correct',
        criterionResults: [],
        reasoningGaps: [],
        detectedMisconceptions: [],
        explanation: 'A',
        referenceSolution: 'A',
        evaluatedAt: '2026-04-01T12:07:00.000Z',
      },
      {
        itemId: 'item-written-2',
        index: 1,
        sectionId: 'sec-1',
        competencyId: 'comp-di-lifetimes',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'DI Lifetimes',
        objectiveId: 'obj-2',
        objectiveText: 'Explain standard pattern',
        format: 'code_writing',
        difficulty: 'Intermediate',
        weight: 50,
        answered: true,
        outcome: 'correct',
        scorePercent: 90,
        weightedScore: 45,
        maxWeight: 50,
        passed: true,
        verificationMethod: 'ai_advisory_unexecuted',
        evaluationConfidence: 'medium',
        requiresReview: false,
        feedbackSummary: 'Looks solid (unexecuted).',
        criterionResults: [],
        reasoningGaps: [],
        detectedMisconceptions: [],
        explanation: 'Standard',
        referenceSolution: 'Standard',
        evaluatedAt: '2026-04-01T12:07:00.000Z',
      },
    ],
  });

  assert.equal(
    mapped.competencySummary.supportsTransfer,
    false,
    'Objective-only novel MCQ must NOT grant supportsTransfer'
  );
  assert.notEqual(mapped.evidenceSpec.dimension, 'transfer_unfamiliar');
  assert.equal(mapped.evidenceSpec.verificationType, 'ai_rubric');
  assert.match(
    mapped.evidenceSpec.summary,
    /AI advisory review — code not executed/
  );

  // Security-blocked-only competency slice must NOT record evidence
  const blockedOnly = mapAssessmentCompetencyToEvidenceSpec({
    session: buildAssessmentSessionFixture([nonNovelWritten]),
    competencyId: 'comp-di-lifetimes',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    passThresholdPercent: 75,
    responses: {
      'item-written-2': {
        itemId: 'item-written-2',
        submission: { codeResponse: 'require("child_process")' },
        answered: true,
        hintsUsedCount: 0,
        referenceMaterialViewed: false,
        selfReportedAssisted: false,
        finalized: true,
        savedAt: '2026-04-01T12:06:00.000Z',
      },
    },
    itemEvals: [
      {
        itemId: 'item-written-2',
        index: 0,
        sectionId: 'sec-1',
        competencyId: 'comp-di-lifetimes',
        competencyCode: 'ASP-DI-01',
        competencyTitle: 'DI Lifetimes',
        objectiveId: 'obj-2',
        objectiveText: 'Explain standard pattern',
        format: 'code_writing',
        difficulty: 'Intermediate',
        weight: 50,
        answered: true,
        outcome: 'incorrect',
        scorePercent: 0,
        weightedScore: 0,
        maxWeight: 50,
        passed: false,
        verificationMethod: 'sandbox_execution',
        evaluationConfidence: 'high',
        requiresReview: false,
        feedbackSummary: 'Security blocked.',
        criterionResults: [],
        reasoningGaps: ['Blocked'],
        detectedMisconceptions: [],
        sandboxSummary: {
          executed: false,
          language: 'javascript',
          status: 'security_blocked',
          passedTests: 0,
          totalTests: 2,
          stdout: '',
          stderr: '',
          durationMs: 1,
          isolationMode: 'dev_subprocess',
          note: 'Blocked before execution.',
        },
        explanation: 'Standard',
        referenceSolution: 'Standard',
        evaluatedAt: '2026-04-01T12:07:00.000Z',
      },
    ],
  });
  assert.equal(blockedOnly.evidenceSpec.shouldRecord, false);
  assert.equal(blockedOnly.competencySummary.practicalOrExecutionVerified, false);
});

// ============================================================================
// 8. Legacy progression — objective_only retention review cap
// ============================================================================

test('Legacy progression: objective_only retention_review cannot promote to mastered or demonstrated_repeatedly', () => {
  const comp: Competency = {
    id: 'comp-ret-cap',
    learningPathId: 'lp-1',
    code: 'NET-01',
    title: 'TCP Handshake',
    description: 'Three-way handshake.',
    status: 'demonstrated_independently',
    confidenceScore: 72,
    lastEvaluatedAt: '2026-04-01T10:00:00.000Z',
    independentDemonstrationsCount: 2,
    dimensionScores: {
      conceptual_understanding: 85,
      practical_implementation: 80,
      independent_problem_solving: 78,
      explanation_reasoning: 75,
      knowledge_retention: 70,
      transfer_unfamiliar: 0,
    },
  };

  const decision = evaluateCompetencyTransition(comp, {
    sourceType: 'retention_review',
    score: 95,
    assisted: false,
    passed: true,
    evidenceScope: 'objective_only',
  });

  assert.equal(decision.newStatus, 'demonstrated_independently');
  assert.match(decision.decisionReason, /Objective-only retention review/i);
});
