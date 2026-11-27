import test from 'node:test';
import assert from 'node:assert/strict';
import type { OrchestratorRecommendation, WorkspaceSnapshot } from '../../shared/types';
import {
  getOrchestratorCtaLabel,
  getPriorityTierLabel,
  resolveLessonTargetForRecommendation,
} from './orchestratorUi';

function makeRec(
  overrides: Partial<OrchestratorRecommendation> = {}
): OrchestratorRecommendation {
  return {
    id: 'rec-1',
    actionType: 'learn_new_concept',
    priorityTier: 'normal',
    priorityScore: 700,
    ruleId: 'ORCH-LEARN-CONCEPT',
    title: 'Learn Concept',
    summary: 'Study lesson',
    rationale: 'Not started yet',
    explanationFactors: ['Factor 1'],
    learningPathId: 'path-1',
    learningPathTitle: 'Path 1',
    subject: 'TypeScript',
    moduleId: 'mod-1',
    lessonId: 'les-1',
    competencyId: 'comp-1',
    actionTarget: {
      learningPathId: 'path-1',
      moduleId: 'mod-1',
      lessonId: 'les-1',
      competencyId: 'comp-1',
    },
    estimatedMinutes: 15,
    ...overrides,
  };
}

test('getOrchestratorCtaLabel returns clear context-specific labels across action types and resumable states', () => {
  assert.equal(
    getOrchestratorCtaLabel(
      makeRec({
        actionType: 'human_review_followup',
        actionTarget: {
          learningPathId: 'path-1',
          humanReviewStatus: 'resubmission_requested',
        },
      })
    ),
    'Review & Resubmit'
  );
  assert.equal(
    getOrchestratorCtaLabel(
      makeRec({
        actionType: 'human_review_followup',
        actionTarget: { learningPathId: 'path-1', humanReviewStatus: 'pending' },
      })
    ),
    'Inspect Review Status'
  );
  assert.equal(
    getOrchestratorCtaLabel(
      makeRec({ actionType: 'socratic_tutoring', isResumable: true })
    ),
    'Resume Tutoring'
  );
  assert.equal(
    getOrchestratorCtaLabel(
      makeRec({ actionType: 'independent_practice', isResumable: true })
    ),
    'Resume Practice'
  );
  assert.equal(
    getOrchestratorCtaLabel(
      makeRec({
        actionType: 'retention_revision',
        actionTarget: { learningPathId: 'path-1', assessmentType: 'retention' },
      })
    ),
    'Formal Reassessment'
  );
  assert.equal(
    getOrchestratorCtaLabel(
      makeRec({
        actionType: 'progress_next_objective',
        actionTarget: { learningPathId: 'path-1', assessmentType: 'final_mastery' },
      })
    ),
    'Start Final Mastery'
  );
});

test('getPriorityTierLabel maps priority tiers cleanly', () => {
  assert.equal(getPriorityTierLabel('critical'), 'Action Required');
  assert.equal(getPriorityTierLabel('high'), 'High Priority');
  assert.equal(getPriorityTierLabel('normal'), 'Recommended');
  assert.equal(getPriorityTierLabel('low'), 'Optional');
});

test('resolveLessonTargetForRecommendation resolves module, lesson, and competency deterministically', () => {
  const workspace = {
    learningPaths: [
      {
        id: 'path-1',
        milestones: [
          {
            id: 'ms-1',
            modules: [
              {
                id: 'mod-1',
                competencyIds: ['comp-1'],
                lessons: [{ id: 'les-1', title: 'L1' }],
              },
              {
                id: 'mod-2',
                competencyIds: ['comp-2'],
                lessons: [
                  { id: 'les-2a', title: 'L2A' },
                  { id: 'les-2b', title: 'L2B' },
                ],
              },
            ],
          },
        ],
      },
    ],
  } as unknown as WorkspaceSnapshot;

  const target = resolveLessonTargetForRecommendation(
    workspace,
    makeRec({
      moduleId: undefined,
      lessonId: undefined,
      competencyId: 'comp-2',
      actionTarget: {
        learningPathId: 'path-1',
        competencyId: 'comp-2',
        lessonId: 'les-2b',
      },
    })
  );

  assert.deepEqual(target, {
    learningPathId: 'path-1',
    moduleId: 'mod-2',
    lessonId: 'les-2b',
    competencyId: 'comp-2',
  });
});
