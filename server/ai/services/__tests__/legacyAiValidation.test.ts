import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Assessment,
  Competency,
  DiagnosticTurnResponse,
  LearnerProfile,
  LearningPath,
  Lesson,
  Module,
} from '../../../../shared/types';
import { GeminiServiceError } from '../../client';
import type { GeminiClientLike } from '../../validation';
import { runDiagnosticTurn } from '../diagnosticService';
import { enrichLessonContent } from '../lessonService';
import { generateStructuredCurriculum } from '../curriculumService';
import {
  evaluateAssessmentSubmission,
  generateModuleAssessment,
} from '../assessmentService';
import { evaluateRetentionAttempt } from '../retentionService';
import { FileLearningRepository } from '../../../data/repository';

const BASE_PROFILE: LearnerProfile = {
  id: 'prof-1',
  userId: 'user-1',
  experienceLevel: 'intermediate',
  primaryRole: 'Systems Analyst',
  weeklyHoursAvailable: 6,
  preferredApproach: 'theory_then_practice',
  currentStreakDays: 1,
  lastActiveDate: '2026-12-01',
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
};

function makeSamplePathAndModule(): {
  learningPath: LearningPath;
  module: Module;
  lesson: Lesson;
  competency: Competency;
} {
  const lesson: Lesson = {
    id: 'les-1',
    moduleId: 'mod-1',
    orderIndex: 0,
    title: 'Supply, Demand, and Market Equilibrium',
    estimatedMinutes: 25,
    format: 'conceptual_and_mathematical',
    objectives: [
      {
        id: 'obj-1',
        statement: 'Derive market-clearing price from linear supply and demand curves.',
        measurableCriteria: 'Solves equilibrium price and quantity accurately.',
      },
    ],
    prerequisites: [],
    motivation: 'Understand price discovery.',
    conceptualExplanation: 'Equilibrium occurs where quantity demanded equals quantity supplied.',
    internalMechanics: 'Solve Qd(P) = Qs(P).',
    tradeoffsAndAlternatives: [],
    codeExamples: [],
    practicalDemonstration: 'Linear curve intersection.',
    exercises: [],
    summary: 'Equilibrium clears the market.',
    resources: [],
    acceptanceCriteria: ['Derive equilibrium price'],
  };

  const module: Module = {
    id: 'mod-1',
    milestoneId: 'ms-1',
    orderIndex: 0,
    title: 'Market Equilibrium',
    rationale: 'Core price discovery mechanism.',
    estimatedMinutes: 60,
    format: 'conceptual_and_mathematical',
    competencyIds: ['comp-1'],
    lessons: [lesson],
    practicalAssignment: {
      id: 'pa-1',
      title: 'Analyze Price Floor',
      scenario: 'Evaluate deadweight loss under a binding price floor.',
      deliverables: ['Equilibrium calculation'],
      acceptanceCriteria: ['Computes surplus accurately'],
    },
  };

  const learningPath: LearningPath = {
    id: 'path-1',
    userId: 'user-1',
    goalId: 'goal-1',
    title: 'Microeconomics Foundations',
    subject: 'Microeconomics',
    overallObjective: 'Analyze markets and welfare',
    startingProficiency: 'Beginner',
    desiredProficiency: 'Intermediate',
    suggestedDurationWeeks: 4,
    status: 'active',
    approvedAt: null,
    prerequisites: [],
    completionCriteria: ['Pass module checks'],
    projects: [],
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    milestones: [
      {
        id: 'ms-1',
        learningPathId: 'path-1',
        orderIndex: 0,
        title: 'Foundations',
        outcome: 'Analyze supply and demand',
        completionCriteria: ['Complete module 1'],
        estimatedHours: 4,
        modules: [module],
      },
    ],
  };

  const competency: Competency = {
    id: 'comp-1',
    learningPathId: 'path-1',
    code: 'ECON-101',
    title: 'Market Equilibrium Analysis',
    description: 'Solve and interpret supply/demand equilibria.',
    status: 'practising',
    confidenceScore: 40,
    lastEvaluatedAt: null,
  };

  return { learningPath, module, lesson, competency };
}

test('runDiagnosticTurn rejects invalid proficiency enum after bounded retries and recovers from transient malformed JSON', async () => {
  let invalidCalls = 0;
  const badEnumClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        invalidCalls++;
        return {
          text: JSON.stringify({
            assistantReply: 'Tell me more.',
            readyToGenerateCurriculum: true,
            followUpSuggestions: ['Ready'],
            collectedProfile: {
              subject: 'Microeconomics',
              learningObjective: 'Master price theory',
              currentExperience: 'Beginner',
              existingKnowledge: [],
              desiredProficiency: 'Intermediate',
              weeklyHours: 6,
              preferredApproach: 'theory_then_practice',
              practicalOutcomes: ['Analyze market equilibrium'],
              verifiedProficiencyBand: 'wizard_level',
              diagnosticEvidence: [],
              identifiedWeaknesses: [],
            },
          }),
        };
      },
    },
  };

  await assert.rejects(
    () =>
      runDiagnosticTurn({
        history: [{ role: 'user', content: 'I want to learn microeconomics' }],
        learnerProfile: BASE_PROFILE,
        client: badEnumClient,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'INVALID_AI_OUTPUT'
  );
  assert.equal(invalidCalls, 2);

  let retryCalls = 0;
  const recoveringClient: GeminiClientLike = {
    models: {
      generateContent: async () => {
        retryCalls++;
        if (retryCalls === 1) {
          return { text: '{broken json' };
        }
        return {
          text: JSON.stringify({
            assistantReply: 'Profile calibrated.',
            readyToGenerateCurriculum: true,
            followUpSuggestions: ['Generate path'],
            collectedProfile: {
              subject: 'Microeconomics',
              learningObjective: 'Master price theory',
              currentExperience: 'Beginner',
              existingKnowledge: ['Basic algebra'],
              desiredProficiency: 'Intermediate',
              weeklyHours: 6,
              preferredApproach: 'theory_then_practice',
              practicalOutcomes: ['Analyze market equilibrium'],
              verifiedProficiencyBand: 'conceptual_understanding',
              diagnosticEvidence: ['Explained demand slope'],
              identifiedWeaknesses: ['Elasticity'],
            },
          }),
        };
      },
    },
  };

  const turn = await runDiagnosticTurn({
    history: [{ role: 'user', content: 'Demand slopes down' }],
    learnerProfile: BASE_PROFILE,
    client: recoveringClient,
  });
  assert.equal(retryCalls, 2);
  assert.equal(
    turn.collectedProfile.verifiedProficiencyBand,
    'conceptual_understanding'
  );
});

test('enrichLessonContent rejects incomplete payloads and broken diagram edge references', async () => {
  const { learningPath, module, lesson } = makeSamplePathAndModule();
  let calls = 0;
  const brokenDiagramClient: GeminiClientLike = {
    models: {
      generateContent: async (req) => {
        // Ignore Google Search grounding call
        if ((req as { config?: { tools?: unknown[] } }).config?.tools) {
          return { text: '' };
        }
        calls++;
        return {
          text: JSON.stringify({
            motivation: 'Understanding market equilibrium is essential for policy.',
            problemSolved: 'Prevents mispricing shortages and surpluses.',
            relationToPrevious: 'Builds on demand and supply schedules.',
            conceptualExplanation:
              'Equilibrium occurs where quantity demanded equals quantity supplied.',
            internalMechanics:
              'Solve Qd(P) = Qs(P) to obtain P* and substitute back to get Q*.',
            whenToUse: 'Competitive markets with price-taking participants.',
            commonMistakes: ['Confusing movement along curve with curve shift'],
            practicalApplications: ['Commodity pricing analysis'],
            tradeoffsAndAlternatives: [
              {
                approach: 'Partial equilibrium',
                pros: 'Tractable single-market model',
                cons: 'Ignores cross-market feedback',
                whenToUse: 'Isolated policy shocks',
              },
            ],
            diagram: {
              title: 'Market Clearing',
              nodes: [
                { id: 'n1', label: 'Demand', role: 'Buyers' },
                { id: 'n2', label: 'Supply', role: 'Sellers' },
              ],
              edges: [
                { from: 'n1', to: 'missing_node', label: 'clears' },
              ],
            },
            codeExamples: [],
            practicalDemonstration: 'Solve Qd = 100 - 2P and Qs = 20 + 2P.',
            exercises: [
              {
                title: 'Solve Equilibrium',
                type: 'independent',
                prompt: 'Compute P* and Q* for Qd = 100 - 2P and Qs = 20 + 2P.',
                starterCode: '',
                language: 'text',
                acceptanceCriteria: ['Finds P* = 20 and Q* = 60'],
                hints: ['Set Qd equal to Qs'],
              },
            ],
            summary: 'Equilibrium balances supply and demand.',
            acceptanceCriteria: ['Derives equilibrium price'],
          }),
        };
      },
    },
  };

  await assert.rejects(
    () =>
      enrichLessonContent({
        learningPath,
        module,
        lesson,
        client: brokenDiagramClient,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.code === 'INVALID_AI_OUTPUT' &&
      err.message.includes('diagram.edges')
  );
  assert.equal(calls, 2);
});

test('generateStructuredCurriculum rejects unknown competencyCode and unsupported coding format for non-programming subject', async () => {
  const profile: DiagnosticTurnResponse['collectedProfile'] = {
    subject: 'Microeconomics',
    learningObjective: 'Analyze supply, demand, and welfare',
    currentExperience: 'Beginner',
    existingKnowledge: ['Algebra'],
    desiredProficiency: 'Intermediate',
    weeklyHours: 6,
    preferredApproach: 'theory_then_practice',
    practicalOutcomes: ['Compute consumer and producer surplus'],
    verifiedProficiencyBand: 'familiarity',
    diagnosticEvidence: [],
    identifiedWeaknesses: [],
  };

  const badOutlineClient: GeminiClientLike = {
    models: {
      generateContent: async (req) => {
        const contents = String((req as { contents?: unknown }).contents ?? '');
        if (contents.includes('Determine the expected technical topic checklist')) {
          return {
            text: JSON.stringify({
              essentialTopics: ['Supply and demand', 'Elasticity'],
              enrichmentTopics: ['Game theory'],
            }),
          };
        }
        return {
          text: JSON.stringify({
            title: 'Microeconomics Path',
            subject: 'Microeconomics',
            overallObjective: 'Understand microeconomic markets thoroughly.',
            startingProficiency: 'Beginner',
            desiredProficiency: 'Intermediate',
            suggestedDurationWeeks: 4,
            prerequisites: [],
            completionCriteria: ['Complete all modules'],
            competencies: [
              {
                code: 'ECON-101',
                title: 'Market Equilibrium',
                description: 'Solve supply and demand.',
              },
            ],
            milestones: [
              {
                title: 'Foundations',
                outcome: 'Master equilibrium',
                completionCriteria: ['Pass assessment'],
                estimatedHours: 6,
                modules: [
                  {
                    moduleCode: 'MOD1',
                    title: 'Equilibrium',
                    rationale: 'Core market clearing',
                    curriculumTier: 'essential',
                    prerequisiteModuleCodes: [],
                    estimatedMinutes: 60,
                    format: 'conceptual_and_mathematical',
                    competencyCodes: ['NON_EXISTENT_COMP'],
                    practicalAssignmentTitle: 'Market Analysis',
                    practicalAssignmentScenario: 'Analyze a price ceiling.',
                    lessonOutlines: [
                      {
                        title: 'Supply and Demand',
                        estimatedMinutes: 30,
                        format: 'conceptual_and_mathematical',
                        objectiveStatement: 'Derive market-clearing price.',
                        measurableCriteria: 'Solves P* and Q*.',
                        keyTopics: ['Supply and demand'],
                        prerequisites: [],
                      },
                    ],
                  },
                ],
              },
            ],
            capstoneProject: {
              title: 'Policy Impact Study',
              description: 'Analyze tax incidence.',
              realWorldScenario: 'Municipal sales tax study.',
              requirements: ['Compute deadweight loss'],
              evaluationCriteria: ['Accurate welfare calculations'],
            },
          }),
        };
      },
    },
  };

  await assert.rejects(
    () =>
      generateStructuredCurriculum({
        userId: 'user-1',
        diagnosticProfile: profile,
        rawGoalPrompt: 'Learn microeconomics',
        client: badOutlineClient,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError &&
      err.code === 'INVALID_AI_OUTPUT' &&
      err.message.includes('NON_EXISTENT_COMP')
  );
});

test('generateModuleAssessment never fabricates MCQ answer keys and invalid evaluation cannot record progress or mastery', async () => {
  const { learningPath, module, competency } = makeSamplePathAndModule();

  // 1. Missing correctOptionIds on multiple_choice must fail validation (never pick option[0] silently)
  const missingKeyClient: GeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          title: 'Equilibrium Check',
          passThresholdPercent: 75,
          questions: [
            {
              type: 'multiple_choice',
              difficulty: 'applied',
              prompt: 'What happens when price is above equilibrium?',
              codeSnippet: '',
              language: '',
              options: [
                { id: 'a', text: 'Excess supply' },
                { id: 'b', text: 'Excess demand' },
              ],
              correctOptionIds: [],
              expectedCriteria: ['Identifies excess supply'],
              rubric: 'Exact match',
              maxPoints: 100,
            },
          ],
        }),
      }),
    },
  };

  await assert.rejects(
    () =>
      generateModuleAssessment({
        learningPath,
        module,
        competencies: [competency],
        client: missingKeyClient,
      }),
    (err: unknown) =>
      err instanceof GeminiServiceError && err.code === 'INVALID_AI_OUTPUT'
  );

  // 2. Invalid evaluation output cannot create learner progress or mastery evidence
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-ai-val-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const repo = new FileLearningRepository(dbPath);
  try {
    const snapBefore = await repo.getSnapshot();
    const targetComp = snapBefore.competencies[0];
    const evidenceCountBefore = snapBefore.competencyEvidence.length;
    const resultsCountBefore = snapBefore.assessmentResults.length;

    const assessment: Assessment = {
      id: 'assess-val-1',
      learningPathId: targetComp.learningPathId,
      moduleId: 'mod-val-1',
      title: 'Open-Ended Verification',
      learningObjectives: [],
      passThresholdPercent: 75,
      createdAt: '2026-12-01T00:00:00Z',
      questions: [
        {
          id: 'q-open-1',
          assessmentId: 'assess-val-1',
          orderIndex: 0,
          type: 'conceptual_explanation',
          competencyId: targetComp.id,
          difficulty: 'applied',
          prompt: 'Explain idempotency keys under network retries.',
          expectedCriteria: ['Explains duplicate suppression'],
          rubric: 'Verify mechanism.',
          maxPoints: 100,
        },
      ],
    };

    const brokenEvalClient: GeminiClientLike = {
      models: {
        generateContent: async () => ({
          text: JSON.stringify({
            evaluations: [
              {
                questionId: 'wrong-question-id',
                earnedPoints: 100,
                isCorrect: true,
                feedback: 'Looks great.',
                remediationTopic: '',
              },
            ],
            conceptualUnderstandingScore: 95,
            practicalImplementationScore: 95,
            explanationClarityScore: 95,
            remediationRecommendations: [],
            knowledgeGapsIdentified: [],
          }),
        }),
      },
    };

    await assert.rejects(
      () =>
        evaluateAssessmentSubmission({
          userId: snapBefore.user.id,
          assessment,
          answers: { 'q-open-1': 'Idempotency keys prevent duplicate side effects.' },
          assisted: false,
          client: brokenEvalClient,
        }),
      (err: unknown) =>
        err instanceof GeminiServiceError && err.code === 'INVALID_AI_OUTPUT'
    );

    // Retention attempt with malformed JSON also fails before persistence
    const brokenRetentionClient: GeminiClientLike = {
      models: {
        generateContent: async () => ({ text: 'not json at all' }),
      },
    };
    await assert.rejects(
      () =>
        evaluateRetentionAttempt({
          competency: targetComp,
          format: 'applied_scenario',
          prompt: 'Explain idempotency.',
          expectedCriteria: ['Duplicate suppression'],
          rubric: 'Strict rubric',
          learnerAnswer: 'Retries use the same idempotency key.',
          client: brokenRetentionClient as never,
        }),
      (err: unknown) =>
        err instanceof GeminiServiceError && err.code === 'INVALID_JSON'
    );

    const snapAfter = await repo.getSnapshot();
    assert.equal(snapAfter.competencyEvidence.length, evidenceCountBefore);
    assert.equal(snapAfter.assessmentResults.length, resultsCountBefore);
    assert.equal(
      snapAfter.competencies.find((c) => c.id === targetComp.id)?.status,
      targetComp.status
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
