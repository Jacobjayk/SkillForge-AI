import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  AdaptiveAssessmentType,
  AssessmentBlueprint,
  Competency,
  LearningPath,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { createSeedState } from '../../data/seedData';
import {
  AssessmentBlueprintError,
  buildAssessmentBlueprint,
  planAdaptiveAssessmentItems,
  validateAssessmentBlueprint,
} from '../assessmentBlueprintBuilder';

function buildBaseSnapshot(): WorkspaceSnapshot {
  const seed = createSeedState({
    id: 'user-bp-1',
    email: 'learner@example.com',
    displayName: 'Test Learner',
  });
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

function addNonProgrammingFinancePath(snapshot: WorkspaceSnapshot): {
  pathId: string;
  moduleId: string;
  competencyId: string;
} {
  const now = '2026-04-01T10:00:00.000Z';
  const pathId = 'lp-corporate-finance';
  const moduleId = 'mod-dcf-valuation';
  const competencyId = 'comp-dcf-wacc';

  const lp: LearningPath = {
    id: pathId,
    userId: snapshot.user.id,
    goalId: 'goal-finance',
    title: 'Corporate Finance & Valuation Modeling',
    subject: 'Corporate Finance',
    overallObjective: 'Master discounted cash flow modeling and WACC sensitivity.',
    startingProficiency: 'Beginner',
    desiredProficiency: 'Advanced',
    suggestedDurationWeeks: 4,
    status: 'active',
    approvedAt: now,
    prerequisites: [],
    completionCriteria: ['Complete DCF valuation case studies'],
    milestones: [
      {
        id: 'ms-fin-1',
        learningPathId: pathId,
        title: 'Valuation Fundamentals',
        outcome: 'Core valuation techniques',
        completionCriteria: ['Complete DCF valuation case'],
        estimatedHours: 4,
        orderIndex: 0,
        modules: [
          {
            id: moduleId,
            milestoneId: 'ms-fin-1',
            title: 'Discounted Cash Flow & Cost of Capital',
            rationale: 'Establish rigorous valuation methodology',
            orderIndex: 0,
            estimatedMinutes: 120,
            format: 'conceptual_and_mathematical',
            competencyIds: [competencyId],
            practicalAssignment: {
              id: 'pa-dcf-1',
              title: 'DCF Sensitivity Memo',
              scenario: 'Build a WACC sensitivity matrix for an acquisition target.',
              deliverables: ['Sensitivity table'],
              acceptanceCriteria: ['Market weights applied accurately'],
            },
            lessons: [
              {
                id: 'les-dcf-1',
                moduleId,
                title: 'Computing WACC and Terminal Value',
                orderIndex: 0,
                estimatedMinutes: 35,
                format: 'conceptual_and_mathematical',
                prerequisites: [],
                motivation: 'Avoid mispricing capital structure risk.',
                objectives: [
                  {
                    id: 'obj-wacc-1',
                    statement: 'Calculate weighted average cost of capital using market weights and after-tax cost of debt.',
                    measurableCriteria: 'Computes accurate market-weighted WACC within tolerance.',
                  },
                  {
                    id: 'obj-wacc-2',
                    statement: 'Evaluate terminal value sensitivity to long-term growth assumptions.',
                    measurableCriteria: 'Explains enterprise value sensitivity to WACC and g changes.',
                  },
                ],
                conceptualExplanation: 'WACC blends equity and after-tax debt costs.',
                internalMechanics: 'Terminal value often accounts for over 60% of enterprise value.',
                commonMistakes: ['Using book weights instead of market weights'],
                tradeoffsAndAlternatives: [],
                diagram: {
                  title: 'DCF Flow',
                  nodes: [],
                  edges: [],
                },
                codeExamples: [],
                practicalDemonstration: 'Run sensitivity tables on WACC and g.',
                exercises: [],
                summary: 'DCF valuation requires consistent cash flow and discount rate alignment.',
                resources: [],
                acceptanceCriteria: ['Computes WACC accurately.'],
              },
            ],
          },
        ],
      },
    ],
    projects: [],
    createdAt: now,
    updatedAt: now,
  };

  const comp: Competency = {
    id: competencyId,
    learningPathId: pathId,
    code: 'FIN-DCF-01',
    title: 'WACC & DCF Valuation',
    description: 'Compute WACC and evaluate enterprise valuation assumptions.',
    status: 'practising',
    confidenceScore: 45,
    lastEvaluatedAt: now,
  };

  snapshot.learningPaths.push(lp);
  snapshot.competencies.push(comp);
  return { pathId, moduleId, competencyId };
}

test('buildAssessmentBlueprint supports all 7 assessment types with valid competency weights summing to 100 and exact difficulty counts', () => {
  const snapshot = buildBaseSnapshot();
  const path = snapshot.learningPaths[0];
  const mod = path.milestones[0].modules[0];
  const comp = snapshot.competencies.find((c) => c.learningPathId === path.id)!;

  const types: AdaptiveAssessmentType[] = [
    'diagnostic',
    'module',
    'competency',
    'learning_path',
    'retention',
    'transfer',
    'final_mastery',
  ];

  for (const assessmentType of types) {
    const bp = buildAssessmentBlueprint(
      snapshot,
      {
        learningPathId: path.id,
        assessmentType,
        moduleId: assessmentType === 'module' ? mod.id : undefined,
        competencyId:
          assessmentType === 'competency' ||
          assessmentType === 'transfer' ||
          assessmentType === 'retention'
            ? comp.id
            : undefined,
        targetItemCount: 4,
      },
      { nowIso: '2026-04-01T12:00:00.000Z' }
    );

    assert.equal(bp.assessmentType, assessmentType);
    assert.equal(bp.totalItems, 4);
    assert.ok(bp.competencies.length >= 1);
    assert.ok(bp.objectives.length >= 1);

    const weightSum = bp.competencies.reduce((s, c) => s + c.weightPercent, 0);
    assert.equal(weightSum, 100, `Weight sum for ${assessmentType} must be 100`);

    const diffSum = Object.values(bp.difficultyDistribution).reduce(
      (s, n) => s + n,
      0
    );
    assert.equal(diffSum, bp.totalItems, `Difficulty sum for ${assessmentType}`);

    const sectionItemSum = bp.sections.reduce((s, sec) => s + sec.itemCount, 0);
    assert.equal(sectionItemSum, bp.totalItems);

    // Final mastery & transfer must enforce independent completion and disable hints
    if (assessmentType === 'final_mastery' || assessmentType === 'transfer') {
      assert.equal(bp.conditions.hintsPermitted, false);
      assert.equal(bp.conditions.independentCompletionRequired, true);
      assert.equal(bp.scoringRules.requireRichEvidenceForPass, true);
    }

    // Re-running validateAssessmentBlueprint passes cleanly
    assert.doesNotThrow(() => validateAssessmentBlueprint(bp));
  }
});

test('buildAssessmentBlueprint enforces non-programming subject format safeguards (no code_writing/debugging for Corporate Finance)', () => {
  const snapshot = buildBaseSnapshot();
  const fin = addNonProgrammingFinancePath(snapshot);

  const bp = buildAssessmentBlueprint(
    snapshot,
    {
      learningPathId: fin.pathId,
      assessmentType: 'module',
      moduleId: fin.moduleId,
      targetItemCount: 4,
    },
    { nowIso: '2026-04-01T12:00:00.000Z' }
  );

  assert.equal(bp.isProgrammingDomain, false);
  for (const fmt of bp.requiredFormats) {
    assert.notEqual(fmt, 'code_writing');
    assert.notEqual(fmt, 'debugging');
  }

  const planned = planAdaptiveAssessmentItems({
    blueprint: bp,
    snapshot,
  });
  assert.equal(planned.slots.length, 4);
  for (const slot of planned.slots) {
    assert.notEqual(slot.format, 'code_writing');
    assert.notEqual(slot.format, 'debugging');
  }
});

test('validateAssessmentBlueprint rejects invalid blueprints (bad weight sum, missing objectives, programming formats in non-programming domain)', () => {
  const snapshot = buildBaseSnapshot();
  const fin = addNonProgrammingFinancePath(snapshot);
  const validBp = buildAssessmentBlueprint(snapshot, {
    learningPathId: fin.pathId,
    assessmentType: 'competency',
    competencyId: fin.competencyId,
    targetItemCount: 3,
  });

  // Weight sum != 100
  const badWeights: AssessmentBlueprint = {
    ...validBp,
    competencies: validBp.competencies.map((c) => ({ ...c, weightPercent: 80 })),
  };
  assert.throws(
    () => validateAssessmentBlueprint(badWeights),
    (err: unknown) =>
      err instanceof AssessmentBlueprintError && err.statusCode === 400
  );

  // Missing objectives
  const noObjectives: AssessmentBlueprint = {
    ...validBp,
    objectives: [],
  };
  assert.throws(
    () => validateAssessmentBlueprint(noObjectives),
    (err: unknown) => err instanceof AssessmentBlueprintError
  );

  // Programming format injected into non-programming blueprint
  const illegalCodeFormat: AssessmentBlueprint = {
    ...validBp,
    requiredFormats: ['code_writing', 'scenario'],
  };
  assert.throws(
    () => validateAssessmentBlueprint(illegalCodeFormat),
    (err: unknown) =>
      err instanceof AssessmentBlueprintError &&
      /programming/i.test(err.message)
  );
});

test('buildAssessmentBlueprint rejects unknown path, module, or cross-path competency with clear HTTP status', () => {
  const snapshot = buildBaseSnapshot();
  const path = snapshot.learningPaths[0];
  const fin = addNonProgrammingFinancePath(snapshot);

  assert.throws(
    () =>
      buildAssessmentBlueprint(snapshot, {
        learningPathId: 'lp-does-not-exist',
        assessmentType: 'diagnostic',
      }),
    (err: unknown) =>
      err instanceof AssessmentBlueprintError && err.statusCode === 404
  );

  assert.throws(
    () =>
      buildAssessmentBlueprint(snapshot, {
        learningPathId: path.id,
        assessmentType: 'competency',
        competencyId: fin.competencyId, // belongs to different learning path!
      }),
    (err: unknown) =>
      err instanceof AssessmentBlueprintError && err.statusCode === 404
  );
});

test('planAdaptiveAssessmentItems collects prior fingerprints, enforces transfer novelty, and normalizes slot weights to 100', () => {
  const snapshot = buildBaseSnapshot();
  const path = snapshot.learningPaths[0];
  const comp = snapshot.competencies.find((c) => c.learningPathId === path.id)!;

  const bp = buildAssessmentBlueprint(snapshot, {
    learningPathId: path.id,
    assessmentType: 'transfer',
    competencyId: comp.id,
    targetItemCount: 3,
  });

  const planned = planAdaptiveAssessmentItems({
    blueprint: bp,
    snapshot,
    priorPracticeSessions: [
      {
        id: 'ps-prior-1',
        userId: snapshot.user.id,
        learningPathId: path.id,
        moduleId: path.milestones[0].modules[0].id,
        lessonId: path.milestones[0].modules[0].lessons[0].id,
        competencyId: comp.id,
        competencyCode: comp.code,
        competencyTitle: comp.title,
        subject: path.subject,
        instructionalFormat: 'coding_and_debugging',
        status: 'completed',
        currentMode: 'application',
        currentDifficulty: 'Intermediate',
        currentAssistanceLevel: 'independent',
        currentHintIndex: 0,
        workedSolutionRevealedForCurrent: false,
        currentExerciseSubmitted: true,
        currentExercise: null,
        attempts: [],
        recentFingerprints: ['scenario:application:prior-fp-1'],
        version: 1,
        processedRequestIds: [],
        createdAt: '2026-04-01T10:00:00.000Z',
        updatedAt: '2026-04-01T10:00:00.000Z',
      },
    ],
  });

  assert.equal(planned.slots.length, 3);
  assert.ok(
    planned.avoidedFingerprints.includes('scenario:application:prior-fp-1')
  );
  assert.equal(
    planned.slots.reduce((s, slot) => s + slot.weight, 0),
    100
  );
  for (const slot of planned.slots) {
    assert.equal(slot.requiresTransferNovelty, true);
  }
});
