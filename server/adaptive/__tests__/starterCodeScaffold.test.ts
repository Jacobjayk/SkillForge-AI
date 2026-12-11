import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeGuidedStarterCode } from '../starterCodeScaffold';
import {
  isGenericPlaceholderExercise,
  isPracticeSessionStaleForLesson,
  isSetupConfirmationLesson,
  sanitizeExerciseForLearner,
} from '../practiceSelector';
import { enrichLessonContent } from '../../ai/services/lessonService';
import type {
  LearningPath,
  Lesson,
  Module,
  PracticeExerciseFull,
  PracticeSession,
} from '../../../shared/types';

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

  assert.equal(
    isSetupConfirmationLesson('Install Python, create venv, add FastAPI & Uvicorn'),
    true
  );
  assert.equal(isSetupConfirmationLesson('Run first FastAPI app with uvicorn'), false);
  assert.equal(isSetupConfirmationLesson('Add Pydantic Request Model'), false);
  assert.equal(isSetupConfirmationLesson('Add Uvicorn logging middleware'), false);
});

test('synthesizeGuidedStarterCode strips generic fallback phrases and emits clean DomeTrain-style skeleton', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'python',
    title: 'Practice: Validate Model Payload',
    prompt: 'Implement a focused solution applying Validate Model Payload and verify edge cases.',
    instructions: ['Solution meets all functional and validation requirements'],
    subject: 'FastAPI for AI Engineering',
    lessonTitle: 'Validate Model Payload',
  });

  assert.equal(code.includes('Solution meets all functional and validation requirements'), false);
  assert.equal(code.includes('Complete the TODO steps below'), false);
  assert.match(code, /# TODO \(Step 1\/1\): Implement the logic for/);
});

test('enrichLessonContent converts setup lessons to real MCQs and replaces generic fallback coding exercises', async () => {
  const setupLesson = {
    id: 'les-setup-fastapi',
    moduleId: 'mod-1',
    title: 'Install Python, create venv, add FastAPI & Uvicorn',
    format: 'coding_and_debugging',
    objectives: [{ id: 'obj-1', statement: 'Create a venv and install FastAPI and Uvicorn.' }],
    prerequisites: [],
    estimatedMinutes: 10,
    status: 'Available',
    contentBlocks: [],
    exercises: [
      {
        id: 'exe-generic',
        lessonId: 'les-setup-fastapi',
        title: 'Practice: Install Python, create venv, add FastAPI & Uvicorn',
        type: 'guided',
        prompt: 'Implement a focused solution applying Install Python, create venv, add FastAPI & Uvicorn and verify edge cases.',
        starterCode: 'def practice_install(data):\n    # TODO (Step 1/1): Solution meets all functional and validation requirements\n    pass',
        acceptanceCriteria: ['Solution meets all functional and validation requirements'],
        hints: ['Start by reviewing the core contract in Install Python, create venv, add FastAPI & Uvicorn'],
        responseFormat: 'code_writing',
      },
    ],
  } as unknown as Lesson;

  assert.equal(isGenericPlaceholderExercise(setupLesson.exercises[0]), true);

  const mockSetupAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          motivation: 'Imagine keeping ingredients for two recipes in separate bowls so they never mix.',
          problemSolved: 'Installing packages globally causes version conflicts across Python projects.',
          relationToPrevious: 'Sets up your workspace before writing your first FastAPI route.',
          conceptualExplanation: 'A virtual environment (`venv`) isolates project packages.\n\n- **venv**: isolated folder of Python packages.',
          internalMechanics: '1. Run python -m venv venv. 2. Activate it. 3. pip install fastapi uvicorn.',
          whenToUse: 'Create a venv for every Python project.',
          commonMistakes: ['Forgetting to activate the venv before running pip install.'],
          practicalApplications: ['Keeping FastAPI dependencies isolated per microservice.'],
          tradeoffsAndAlternatives: [
            { approach: 'venv + pip', pros: 'Built into Python', cons: 'Manual lockfiles', whenToUse: 'Simple setup' },
          ],
          diagram: {
            title: 'Environment Setup',
            nodes: [
              { id: 'n1', label: 'Create venv', role: 'Isolates packages' },
              { id: 'n2', label: 'Install FastAPI', role: 'Adds framework & uvicorn' },
            ],
            edges: [{ from: 'n1', to: 'n2', label: 'then' }],
          },
          codeExamples: [
            {
              title: 'Create venv & install',
              language: 'bash',
              code: 'python -m venv venv\npip install fastapi uvicorn',
              explanation: 'Creates an isolated environment and installs FastAPI and Uvicorn.',
              engineeringContext: 'Local setup',
            },
          ],
          practicalDemonstration: 'Run python -m venv venv and pip install fastapi uvicorn.',
          exercises: [
            {
              title: 'Why activate a virtual environment before pip install?',
              type: 'guided',
              prompt: 'What happens if you run `pip install fastapi uvicorn` BEFORE activating your virtual environment?',
              starterCode: '',
              language: 'bash',
              options: [
                { id: 'a', label: 'It deletes Python from the system.' },
                { id: 'b', label: 'Packages install globally instead of inside your isolated project venv.' },
                { id: 'c', label: 'Uvicorn automatically compiles to C.' },
                { id: 'd', label: 'FastAPI starts on port 8080.' },
              ],
              correctOptionIds: ['b'],
              acceptanceCriteria: ['Identifies global vs isolated venv installation'],
              hints: ['Compare active `(venv)` shell prompt vs system Python.'],
            },
          ],
          summary: 'Virtual environments keep FastAPI dependencies clean per project.',
          acceptanceCriteria: ['Create and activate venv, then install fastapi and uvicorn'],
        }),
      }),
    },
  };

  const enrichedSetup = await enrichLessonContent({
    learningPath: {
      id: 'lp-1',
      title: 'FastAPI for AI',
      subject: 'FastAPI',
      startingProficiency: 'Beginner',
      desiredProficiency: 'Intermediate',
    } as unknown as LearningPath,
    module: {
      id: 'mod-1',
      title: 'Setup',
      rationale: 'Environment setup',
    } as unknown as Module,
    lesson: setupLesson,
    client: mockSetupAi as never,
  });

  assert.equal(enrichedSetup.exercises[0]?.responseFormat, 'multiple_choice');
  assert.equal(enrichedSetup.exercises[0]?.starterCode, undefined);
  assert.equal(enrichedSetup.exercises[0]?.options?.length, 4);
  assert.deepEqual(enrichedSetup.exercises[0]?.correctOptionIds, ['b']);
});
