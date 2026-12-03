import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculatePathProgress,
  computeNextCompetencyStatus,
  createDefaultDimensionScores,
  evaluateCompetencyTransition,
  gradeDeterministicQuestion,
  buildRecommendations,
  clampEstimatedMinutes,
  validateGoalPrompt,
} from './progression';
import type {
  AssessmentQuestion,
  AssessmentResult,
  Competency,
  KnowledgeGap,
  LearnerProgressRecord,
  LearningPath,
} from '../../shared/types';

function makeSamplePath(): LearningPath {
  return {
    id: 'path-1',
    userId: 'user-1',
    goalId: 'goal-1',
    title: 'Sample Path',
    subject: 'Go Systems',
    overallObjective: 'Build reliable services',
    startingProficiency: 'Beginner',
    desiredProficiency: 'Production',
    suggestedDurationWeeks: 4,
    status: 'active',
    approvedAt: '2026-11-01T00:00:00Z',
    prerequisites: [],
    completionCriteria: [],
    projects: [],
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    milestones: [
      {
        id: 'ms-1',
        learningPathId: 'path-1',
        orderIndex: 0,
        title: 'Milestone 1',
        outcome: 'Core foundations',
        completionCriteria: [],
        estimatedHours: 6,
        modules: [
          {
            id: 'mod-1',
            milestoneId: 'ms-1',
            orderIndex: 0,
            title: 'Module 1',
            rationale: 'Foundational concepts',
            estimatedMinutes: 60,
            format: 'coding_and_debugging',
            competencyIds: ['comp-1'],
            practicalAssignment: {
              id: 'pa-1',
              title: 'Build server',
              scenario: 'HTTP server',
              deliverables: ['main.go'],
              acceptanceCriteria: ['Passes tests'],
            },
            lessons: [
              {
                id: 'les-1',
                moduleId: 'mod-1',
                orderIndex: 0,
                title: 'Lesson 1',
                estimatedMinutes: 30,
                format: 'coding_and_debugging',
                objectives: [],
                prerequisites: [],
                motivation: 'Why',
                conceptualExplanation: 'What',
                internalMechanics: 'How',
                tradeoffsAndAlternatives: [],
                codeExamples: [],
                practicalDemonstration: 'Demo',
                exercises: [],
                summary: 'Summary',
                resources: [],
                acceptanceCriteria: [],
              },
              {
                id: 'les-2',
                moduleId: 'mod-1',
                orderIndex: 1,
                title: 'Lesson 2',
                estimatedMinutes: 30,
                format: 'coding_and_debugging',
                objectives: [],
                prerequisites: [],
                motivation: 'Why',
                conceptualExplanation: 'What',
                internalMechanics: 'How',
                tradeoffsAndAlternatives: [],
                codeExamples: [],
                practicalDemonstration: 'Demo',
                exercises: [],
                summary: 'Summary',
                resources: [],
                acceptanceCriteria: [],
              },
            ],
          },
        ],
      },
    ],
  };
}

test('calculatePathProgress computes lesson and assessment weighted percentages honestly', () => {
  const path = makeSamplePath();
  const progress: LearnerProgressRecord[] = [
    {
      id: 'p-1',
      userId: 'user-1',
      learningPathId: 'path-1',
      lessonId: 'les-1',
      completed: true,
      completedAt: '2026-11-10T00:00:00Z',
      lastStudiedAt: '2026-11-10T00:00:00Z',
      timeSpentMinutes: 30,
    },
  ];
  const results: AssessmentResult[] = [];

  const summary = calculatePathProgress(path, progress, results);
  assert.equal(summary.completedLessons, 1);
  assert.equal(summary.totalLessons, 2);
  assert.equal(summary.lessonPercent, 50);
  assert.equal(summary.passedAssessments, 0);
  assert.equal(summary.overallPercent, 25);
});

test('gradeDeterministicQuestion handles multiple_choice and multiple_select accurately', () => {
  const mc: AssessmentQuestion = {
    id: 'q-1',
    assessmentId: 'a-1',
    orderIndex: 0,
    type: 'multiple_choice',
    competencyId: 'comp-1',
    difficulty: 'foundational',
    prompt: 'Pick A',
    options: [
      { id: 'a', text: 'Option A' },
      { id: 'b', text: 'Option B' },
    ],
    correctOptionIds: ['a'],
    expectedCriteria: ['Must pick A'],
    rubric: 'Exact match',
    maxPoints: 10,
  };

  assert.equal(gradeDeterministicQuestion(mc, 'a')?.earnedPoints, 10);
  assert.equal(gradeDeterministicQuestion(mc, 'b')?.earnedPoints, 0);

  const ms: AssessmentQuestion = {
    ...mc,
    id: 'q-2',
    type: 'multiple_select',
    correctOptionIds: ['a', 'b'],
    maxPoints: 10,
  };
  assert.equal(gradeDeterministicQuestion(ms, ['a', 'b'])?.isCorrect, true);
  assert.equal(gradeDeterministicQuestion(ms, ['a', 'b'])?.earnedPoints, 10);
  assert.equal(gradeDeterministicQuestion(ms, ['a'])?.earnedPoints, 5);
  assert.equal(gradeDeterministicQuestion(ms, ['a', 'c'])?.earnedPoints, 0);
});

test('computeNextCompetencyStatus never grants mastery from lesson completion alone and never regresses', () => {
  const afterLesson = computeNextCompetencyStatus('not_started', {
    sourceType: 'lesson_completed',
    score: 100,
    assisted: false,
    passed: true,
  });
  assert.equal(afterLesson, 'introduced');

  const afterAssistedPass = computeNextCompetencyStatus(afterLesson, {
    sourceType: 'assessment',
    score: 95,
    assisted: true,
    passed: true,
  });
  assert.equal(afterAssistedPass, 'demonstrated_with_assistance');

  const afterIndependentHigh = computeNextCompetencyStatus(afterAssistedPass, {
    sourceType: 'assessment',
    score: 92,
    assisted: false,
    passed: true,
  });
  assert.equal(afterIndependentHigh, 'demonstrated_independently');

  // Must not regress if a subsequent attempt fails
  const afterLaterFailure = computeNextCompetencyStatus(afterIndependentHigh, {
    sourceType: 'assessment',
    score: 40,
    assisted: false,
    passed: false,
  });
  assert.equal(afterLaterFailure, 'demonstrated_independently');

  // Single unassisted project also caps at demonstrated_independently (never grants mastered)
  const afterProject = computeNextCompetencyStatus('introduced', {
    sourceType: 'project',
    score: 98,
    assisted: false,
    passed: true,
  });
  assert.equal(afterProject, 'demonstrated_independently');
});

test('evaluateCompetencyTransition tracks 6 dimensions, enforces assisted/objective caps, requires repeated mastery, and demotes on retention lapse', () => {
  const baseComp: Competency = {
    id: 'c-1',
    learningPathId: 'p-1',
    code: 'TS-101',
    title: 'Type-safe Rate Limiting',
    description: 'Token bucket & concurrency invariants',
    status: 'not_started',
    confidenceScore: 0,
    lastEvaluatedAt: null,
    dimensionScores: createDefaultDimensionScores(0),
    independentDemonstrationsCount: 0,
    retentionFailureStreak: 0,
  };

  // 1. Assisted practical lab caps at demonstrated_with_guidance (never independent)
  const assistedLab = evaluateCompetencyTransition(baseComp, {
    sourceType: 'practical_lab',
    score: 95,
    assisted: true,
    passed: true,
    evidenceScope: 'mixed_or_practical',
  });
  assert.equal(assistedLab.newStatus, 'demonstrated_with_guidance');
  assert.equal(assistedLab.independentDemonstrationsCount, 0);
  assert.ok(assistedLab.dimensionScores.independent_problem_solving <= 60);
  assert.ok(assistedLab.decisionReason.includes('capped'));

  // 2. Objective-only assessment caps at demonstrated_independently even at 100%
  const objAssess = evaluateCompetencyTransition(baseComp, {
    sourceType: 'assessment',
    score: 100,
    assisted: false,
    passed: true,
    evidenceScope: 'objective_only',
  });
  assert.equal(objAssess.newStatus, 'demonstrated_independently');
  assert.equal(objAssess.independentDemonstrationsCount, 1);

  // 3. Second independent mixed/practical demonstration promotes to demonstrated_repeatedly (never mastered without Phase 4.0 spacing, transfer, and zero active misconceptions)
  const afterFirstIndep: Competency = {
    ...baseComp,
    status: objAssess.newStatus,
    confidenceScore: objAssess.confidenceScore,
    dimensionScores: objAssess.dimensionScores,
    independentDemonstrationsCount: objAssess.independentDemonstrationsCount,
    retentionFailureStreak: 0,
  };

  const secondPractical = evaluateCompetencyTransition(afterFirstIndep, {
    sourceType: 'practical_lab',
    score: 94,
    assisted: false,
    passed: true,
    evidenceScope: 'mixed_or_practical',
  });
  assert.equal(secondPractical.newStatus, 'demonstrated_repeatedly');
  assert.equal(secondPractical.independentDemonstrationsCount, 2);
  assert.ok(secondPractical.dimensionScores.practical_implementation >= 85);

  // Single high-scoring unassisted project also caps below mastered in standalone transition
  const singleProject = evaluateCompetencyTransition(baseComp, {
    sourceType: 'project',
    score: 96,
    assisted: false,
    passed: true,
    evidenceScope: 'mixed_or_practical',
  });
  assert.equal(singleProject.newStatus, 'demonstrated_independently');

  // 4. Retention failure demotes mastery -> demonstrated_repeatedly & flags knowledge gap
  const masteredComp: Competency = {
    ...afterFirstIndep,
    status: 'mastered',
    confidenceScore: secondPractical.confidenceScore,
    dimensionScores: secondPractical.dimensionScores,
    independentDemonstrationsCount: 2,
    retentionFailureStreak: 0,
  };

  const firstLapse = evaluateCompetencyTransition(masteredComp, {
    sourceType: 'retention_review',
    score: 40,
    assisted: false,
    passed: false,
    evidenceScope: 'mixed_or_practical',
  });
  assert.equal(firstLapse.newStatus, 'demonstrated_repeatedly');
  assert.equal(firstLapse.retentionFailureStreak, 1);
  assert.equal(firstLapse.flagKnowledgeGap, true);
  assert.ok(firstLapse.dimensionScores.knowledge_retention <= 50);

  // 5. Second consecutive retention failure demotes down to practising
  const secondLapse = evaluateCompetencyTransition(
    {
      ...masteredComp,
      status: firstLapse.newStatus,
      confidenceScore: firstLapse.confidenceScore,
      dimensionScores: firstLapse.dimensionScores,
      retentionFailureStreak: firstLapse.retentionFailureStreak,
    },
    {
      sourceType: 'retention_review',
      score: 30,
      assisted: false,
      passed: false,
      evidenceScope: 'mixed_or_practical',
    }
  );
  assert.equal(secondLapse.newStatus, 'practising');
  assert.equal(secondLapse.retentionFailureStreak, 2);
  assert.equal(secondLapse.flagKnowledgeGap, true);
});

test('buildRecommendations surfaces open gaps and next unstudied lesson', () => {
  const path = makeSamplePath();
  const gaps: KnowledgeGap[] = [
    {
      id: 'gap-1',
      userId: 'user-1',
      learningPathId: 'path-1',
      topic: 'Goroutine leak prevention',
      description: 'Need practice with context cancellation',
      severity: 'high',
      recommendedAction: 'Review context.WithCancel patterns',
      resolved: false,
      createdAt: '2026-11-12T00:00:00Z',
    },
  ];
  const comps: Competency[] = [];
  const recs = buildRecommendations({
    learningPaths: [path],
    progressRecords: [],
    assessmentResults: [],
    knowledgeGaps: gaps,
    competencies: comps,
  });

  assert.equal(recs[0].type, 'remediation');
  assert.equal(recs[1].type, 'lesson');
  assert.equal(recs[1].lessonId, 'les-1');
});

test('validateGoalPrompt rejects empty and overly short inputs', () => {
  assert.equal(validateGoalPrompt('').valid, false);
  assert.equal(validateGoalPrompt('Go').valid, false);
  assert.equal(
    validateGoalPrompt('Learn production Kubernetes networking and RBAC').valid,
    true
  );
});

test('clampEstimatedMinutes bounds AI durations and handles invalid inputs', () => {
  assert.equal(clampEstimatedMinutes(240, 15, 60, 30), 60);
  assert.equal(clampEstimatedMinutes(5, 15, 60, 30), 15);
  assert.equal(clampEstimatedMinutes(35.4, 15, 60, 30), 35);
  assert.equal(clampEstimatedMinutes(undefined, 15, 60, 30), 30);
  assert.equal(clampEstimatedMinutes(-10, 15, 60, 30), 30);
  assert.equal(clampEstimatedMinutes(480, 30, 180, 60), 180);
});

test('resolveAuthoritativeCompetencyStatus defers to Phase 4.0 KnowledgeNode projection when present', async () => {
  const { resolveAuthoritativeCompetencyStatus } = await import('./progression');
  const staleComp = { id: 'c-1', status: 'mastered' as const };
  const authoritative = resolveAuthoritativeCompetencyStatus(staleComp, [
    {
      competencyId: 'c-1',
      proficiency: 'demonstrated_independently',
      legacyStatusProjection: 'demonstrated_independently',
    },
  ]);
  assert.equal(authoritative, 'demonstrated_independently');

  const legMastered = resolveAuthoritativeCompetencyStatus(staleComp, [
    {
      competencyId: 'c-1',
      proficiency: 'mastered',
      legacyStatusProjection: 'mastered',
    },
  ]);
  assert.equal(legMastered, 'mastered');
});
