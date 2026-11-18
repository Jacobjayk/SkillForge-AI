import test from 'node:test';
import assert from 'node:assert/strict';
import type { Lesson } from '../../shared/types';
import {
  getClassroomPresentation,
  getMentorSuggestedPrompts,
} from './lessonLayout';

function makeLesson(overrides: Partial<Lesson> = {}): Lesson {
  return {
    id: 'les-1',
    moduleId: 'mod-1',
    orderIndex: 1,
    title: 'Sample Lesson',
    estimatedMinutes: 25,
    format: 'coding_and_debugging',
    objectives: [
      {
        id: 'obj-1',
        statement: 'Apply core pattern safely',
        measurableCriteria: 'Passes verification tests',
      },
    ],
    prerequisites: [],
    motivation: 'Why it matters',
    conceptualExplanation: 'Core concept explanation',
    internalMechanics: 'Internal details',
    tradeoffsAndAlternatives: [],
    codeExamples: [
      {
        id: 'ex-1',
        title: 'Example',
        language: 'typescript',
        code: 'const x = 1;',
        explanation: 'Assigns constant',
        engineeringContext: 'Strict binding',
      },
    ],
    practicalDemonstration: 'Demo',
    exercises: [],
    summary: 'Key summary',
    resources: [],
    acceptanceCriteria: [],
    ...overrides,
  };
}

test('getClassroomPresentation uses continuous mode for conceptual/mathematical lessons', () => {
  const lesson = makeLesson({
    format: 'conceptual_and_mathematical',
    codeExamples: [],
    diagram: {
      title: 'Bayes Theorem Flow',
      nodes: [
        { id: 'n1', label: 'Prior P(H)', role: 'Initial belief' },
        { id: 'n2', label: 'Posterior P(H|E)', role: 'Updated belief' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'Condition on evidence' }],
    },
  });

  const presentation = getClassroomPresentation(lesson);
  assert.equal(presentation.layoutMode, 'continuous');
  assert.equal(presentation.formatLabel, 'Conceptual & Analytical');
  assert.equal(presentation.hasDiagram, true);
});

test('getClassroomPresentation uses continuous mode when lesson has no code, diagram, or tradeoff artifacts', () => {
  const lesson = makeLesson({
    format: 'cloud_and_operations',
    codeExamples: [],
    diagram: undefined,
    tradeoffsAndAlternatives: [],
  });

  const presentation = getClassroomPresentation(lesson);
  assert.equal(presentation.layoutMode, 'continuous');
});

test('getClassroomPresentation uses tabbed mode with domain labels for hands-on technical lessons', () => {
  const coding = getClassroomPresentation(
    makeLesson({ format: 'coding_and_debugging' })
  );
  assert.equal(coding.layoutMode, 'tabbed');
  assert.equal(coding.examplesTabLabel, 'Code & Flow');

  const arch = getClassroomPresentation(
    makeLesson({ format: 'architecture_and_design' })
  );
  assert.equal(arch.layoutMode, 'tabbed');
  assert.equal(arch.examplesTabLabel, 'System Flow & Trade-offs');

  const ops = getClassroomPresentation(
    makeLesson({ format: 'cloud_and_operations' })
  );
  assert.equal(ops.layoutMode, 'tabbed');
  assert.equal(ops.examplesTabLabel, 'Operations & Flow');
});

test('getMentorSuggestedPrompts prioritizes gap topics and current subject/module context', () => {
  const prompts = getMentorSuggestedPrompts({
    subject: 'ASP.NET Core',
    moduleTitle: 'Dependency Injection',
    gapTopics: ['Scoped vs Transient Disposal Timing'],
  });

  assert.equal(prompts.length, 4);
  assert.ok(prompts[0].includes('Scoped vs Transient Disposal Timing'));
  assert.ok(prompts[1].includes('Dependency Injection'));
  assert.ok(prompts[1].includes('ASP.NET Core'));
});

test('getMentorSuggestedPrompts falls back cleanly when no path context exists', () => {
  const prompts = getMentorSuggestedPrompts({});
  assert.ok(prompts.length >= 3);
});
