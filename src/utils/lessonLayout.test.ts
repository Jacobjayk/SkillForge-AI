import test from 'node:test';
import assert from 'node:assert/strict';
import type { Lesson } from '../../shared/types';
import {
  getClassroomPresentation,
  getMentorSuggestedPrompts,
  resolveDisplayedLessonContent,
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

test('resolveDisplayedLessonContent switches between original and simplified without mutating exercises', () => {
  const original = makeLesson({
    motivation: 'Async/await prevents blocking threads during I/O.',
    conceptualExplanation: '### Why Use Async?\n- Keeps server handlers responsive.',
    exercises: [
      {
        id: 'exe-1',
        lessonId: 'les-1',
        title: 'Delayed greeting',
        type: 'guided',
        prompt: 'Write DelayedGreetingAsync',
        acceptanceCriteria: ['Returns greeting'],
        hints: ['Use await'],
        verificationMode: 'sandbox_execution',
      },
    ],
    simplifiedVersion: {
      motivation: 'Imagine ordering coffee and taking a buzzer instead of waiting at the counter.',
      conceptualExplanation: '- **await**: wait for your buzzer while helping other customers.',
      summary: 'Simple summary',
      generatedAt: '2026-12-14T13:00:00Z',
    },
  });

  // Original mode preserves original technical text
  const viewOriginal = resolveDisplayedLessonContent(original, 'original');
  assert.equal(viewOriginal.motivation, original.motivation);
  assert.equal(viewOriginal.conceptualExplanation, original.conceptualExplanation);

  // Simplified mode overlays plain-English fields while keeping title, exercises & original code fallback
  const viewSimplified = resolveDisplayedLessonContent(original, 'simplified');
  assert.equal(
    viewSimplified.motivation,
    'Imagine ordering coffee and taking a buzzer instead of waiting at the counter.'
  );
  assert.equal(
    viewSimplified.conceptualExplanation,
    '- **await**: wait for your buzzer while helping other customers.'
  );
  assert.equal(viewSimplified.summary, 'Simple summary');
  assert.deepEqual(viewSimplified.exercises, original.exercises);
  assert.deepEqual(viewSimplified.codeExamples, original.codeExamples);

  // Simplified mode when no simplifiedVersion exists falls back safely to original
  const withoutSim = makeLesson({ simplifiedVersion: undefined });
  assert.equal(
    resolveDisplayedLessonContent(withoutSim, 'simplified'),
    withoutSim
  );
});
