import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeGuidedStarterCode } from '../starterCodeScaffold';
import {
  isPracticeSessionStaleForLesson,
  isSetupConfirmationLesson,
  sanitizeExerciseForLearner,
} from '../practiceSelector';
import type { Lesson, PracticeExerciseFull, PracticeSession } from '../../../shared/types';

test('synthesizeGuidedStarterCode generates Dometrain-style Pydantic scaffold with TODOs and self-check', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'python',
    title: 'Build a RAG Payload Validator',
    prompt:
      "Implement a Pydantic model named 'SearchQueryPayload' that validates an incoming search query string, top_k integer (default 5), and a list of authorized filters.",
    instructions: [
      'Model successfully validates valid query dictionaries',
      'Raises ValidationError when top_k is outside acceptable bounds',
    ],
    subject: 'FastAPI for AI Engineering',
    lessonTitle: 'Review Python data structures and typing for API payloads',
  });

  assert.match(code, /from pydantic import BaseModel, Field, ValidationError/);
  assert.match(code, /class SearchQueryPayload\(BaseModel\):/);
  assert.match(code, /# TODO \(Step 1\/2\): Model successfully validates valid query dictionaries/);
  assert.match(code, /# TODO \(Step 2\/2\): Raises ValidationError when top_k is outside acceptable bounds/);
  assert.match(code, /if __name__ == "__main__":/);
});

test('synthesizeGuidedStarterCode generates TypeScript scaffold with interface, function, and TODOs', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'typescript',
    title: 'Implement Rate Limiter',
    prompt: "Create a function 'checkLimit' accepting a 'RateLimitRequest' payload.",
    instructions: [
      'Allow requests under the configured threshold',
      'Reject requests once window quota is exceeded',
    ],
  });

  assert.match(code, /export interface RateLimitRequest/);
  assert.match(code, /export function checkLimit/);
  assert.match(code, /\/\/ TODO \(Step 1\/2\): Allow requests under the configured threshold/);
  assert.match(code, /\/\/ TODO \(Step 2\/2\): Reject requests once window quota is exceeded/);
});

test('sanitizeExerciseForLearner hydrates guided starterCode when missing on code_writing exercises', () => {
  const baseExercise: PracticeExerciseFull = {
    id: 'chal-py-1',
    mode: 'guided',
    difficulty: 'Intermediate',
    format: 'code_writing',
    title: 'Build a RAG Payload Validator',
    prompt: "Implement a Pydantic model named 'SearchQueryPayload'.",
    instructions: ['Define fields with constraints', 'Handle invalid payloads'],
    estimatedMinutes: 10,
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'PY-101',
    targetCompetencyTitle: 'Python Typing',
    selectionRationale: 'test',
    patternFingerprint: 'fp-1',
    codeLanguage: 'python',
    hints: [],
    expectedAnswer: 'hidden',
    rubricCriteria: [],
    partialCreditGuidance: 'partial',
    referenceSolution: 'hidden solution',
    explanation: 'hidden explanation',
    generatedByModel: 'test',
    generatedAt: '2026-12-08T00:00:00Z',
  };

  const pub = sanitizeExerciseForLearner(baseExercise, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  });

  assert.ok(pub && pub.starterCode && pub.starterCode.includes('class SearchQueryPayload(BaseModel):'));
  assert.ok(pub.starterCode.includes('# TODO (Step 1/2):'));

  const withCustomStarter = sanitizeExerciseForLearner(
    { ...baseExercise, starterCode: '# Custom author starter\ndef custom():\n    pass' },
    { currentHintIndex: 0, workedSolutionRevealed: false, submitted: false }
  );
  assert.equal(
    withCustomStarter?.starterCode,
    '# Custom author starter\ndef custom():\n    pass'
  );
});

test('synthesizeGuidedStarterCode ignores __main__ dunder and avoids FastAPI boilerplate for pure Python exercises', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'python',
    title: 'Implement get_python_version',
    prompt:
      'Write a Python function called get_python_version that returns the Python version. Include a `__main__` block that prints it.',
    instructions: [
      'Returns "Python X.Y"',
      'No errors thrown on execution',
    ],
    subject: 'FastAPI for AI Engineering',
    lessonTitle: 'Check Python Version',
  });

  assert.ok(!code.includes('def __main__'));
  assert.ok(!code.includes('FastAPI()'));
  assert.match(code, /def get_python_version/);
});

test('isSetupConfirmationLesson recognizes Poetry virtual environment lessons and flags stale generic TODO sessions', () => {
  assert.equal(
    isSetupConfirmationLesson('Install Poetry and create a virtual environment'),
    true
  );
  assert.equal(isSetupConfirmationLesson('Create a virtual env and install pytest'), true);
  assert.equal(isSetupConfirmationLesson('Implement POST /items with Pydantic validation'), false);

  const lesson = {
    id: 'les-poetry',
    title: 'Install Poetry and create a virtual environment',
    objectives: [],
    prerequisites: [],
    estimatedMinutes: 10,
    status: 'Available',
    contentBlocks: [],
    exercises: [],
  } as unknown as Lesson;

  const staleSession = {
    id: 'ps-stale-1',
    status: 'active',
    attempts: [],
    currentExercise: {
      id: 'ex-1',
      format: 'code_writing',
      starterCode:
        'def practice_install_poetry_and_crea(data):\n    # TODO (Step 1/1): Solution meets all functional and validation requirements\n    pass',
    },
  } as unknown as PracticeSession;

  assert.equal(isPracticeSessionStaleForLesson(staleSession, lesson), true);
});
