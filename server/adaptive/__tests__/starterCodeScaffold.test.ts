import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesizeGuidedStarterCode } from '../starterCodeScaffold';
import {
  extractAndNormalizeChallengeTask,
  normalizeTodoStepNumbering,
} from '../challengeContract';
import {
  buildPracticeExerciseFromLessonExercise,
  isGenericPlaceholderExercise,
  isPracticeSessionStaleForLesson,
  isSetupConfirmationLesson,
  sanitizeExerciseForLearner,
} from '../practiceSelector';
import { evaluateObjectiveSubmission } from '../practiceEvaluator';
import { enrichLessonContent, EnrichedLessonSchema } from '../../ai/services/lessonService';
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

test('scaffolding classification, Pass A stub detection, targetSignature preservation, and EnrichedLessonSchema drift normalization', () => {
  assert.equal(
    isSetupConfirmationLesson(
      'Scaffold project structure',
      '',
      'Create a clean package layout with app/__init__.py and main.py'
    ),
    true
  );

  assert.equal(
    isGenericPlaceholderExercise({
      prompt: 'Create a clean package layout. Complete the deliverable so it satisfies: Working verified output demonstrating Scaffold project structure',
      starterCode: 'def apply_scaffold_project_structure(data):\n    pass',
    }),
    true
  );

  const code = synthesizeGuidedStarterCode({
    language: 'python',
    title: 'Format LLM Prompt Payload',
    prompt: 'Build the prompt formatting helper.',
    targetSignature: 'def format_prompt(system: str, user: str) -> dict',
    instructions: [
      'Include a "messages" list with system and user roles',
      'Strip whitespace from user content',
    ],
    subject: 'FastAPI for AI',
  });
  assert.match(code, /def format_prompt\(system: str, user: str\) -> dict:/);
  assert.equal(code.includes('def apply_'), false);

  const parsedDrifted = EnrichedLessonSchema.parse({
    motivation: 'Think of organizing folders like labeling drawers in a toolbox.',
    problemSolved: 'Without clear folders, imports break as your API grows.',
    relationToPrevious: 'Follows installing FastAPI and uvicorn in your environment.',
    conceptualExplanation: 'Keeping routes and schemas in dedicated modules separates concerns.',
    internalMechanics: '1. Python treats folders with __init__.py as packages. 2. main.py imports routes.',
    whenToUse: 'Use whenever starting a multi-file Python service.',
    commonMistakes: 'Putting every route and helper inside a single 500-line file.',
    practicalApplications: ['FastAPI backend microservices'],
    tradeoffsAndAlternatives: [
      {
        approach: 'Package per domain',
        pros: 'Easy to scale cleanly',
        cons: 'Slightly more files initially',
        whenToUse: 'Any API with 3+ endpoints',
      },
    ],
    diagram: {
      title: 'Project Layout',
      nodes: [
        { id: 'n1', label: 'app/', role: 'Package root' },
        { id: 'n2', label: 'main.py', role: 'FastAPI entrypoint' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'contains' }],
    },
    codeExamples: [],
    practicalDemonstration: 'Run mkdir app and add __init__.py and main.py.',
    exercises: [
      {
        name: 'Package marker check',
        type: 'multiple_choice',
        question: 'Which file marks the app directory as an importable Python package in standard layouts?',
        options: ['app.lock', '__init__.py', 'package.json', 'requirements.txt'],
        correctAnswer: '__init__.py',
      },
    ],
    keyTakeaway: 'Separating app code under an importable package keeps imports clean and predictable.',
  });

  assert.equal(parsedDrifted.exercises[0].type, 'guided');
  assert.equal(parsedDrifted.exercises[0].starterCode, '');
  assert.equal(parsedDrifted.exercises[0].options?.length, 4);
  assert.deepEqual(parsedDrifted.exercises[0].correctOptionIds, ['b']);
  assert.match(parsedDrifted.summary, /importable package/);
  assert.ok(parsedDrifted.acceptanceCriteria.length >= 1);
});

test('setup evaluator recovers setup_completed key, prompt mismatch is prevented, and duplicate expectedExamples deduplicate', () => {
  const legacyStrippedSetup = {
    id: 'ex-legacy-setup',
    mode: 'guided',
    difficulty: 'Beginner',
    format: 'multiple_choice',
    title: 'Setup Check: Install venv',
    prompt: 'Complete setup steps below.',
    instructions: ['Verify venv'],
    estimatedMinutes: 5,
    targetCompetencyId: 'c1',
    targetCompetencyCode: 'C1',
    targetCompetencyTitle: 'Setup',
    selectionRationale: 'Setup',
    options: [
      { id: 'setup_completed', label: 'Yes — completed' },
      { id: 'setup_stuck', label: 'Stuck' },
      { id: 'setup_reading_ahead', label: 'Reading ahead' },
    ],
    correctOptionIds: [], // simulates previously stripped db.json answer key
    acceptanceCriteria: ['Verified output'],
    hintsRevealedCount: 0,
    totalHintsAvailable: 0,
    revealedHints: [],
    workedSolutionRevealed: false,
    rubricCriteria: [],
    expectedCriteriaSummary: 'Verified output',
    explanation: 'Setup check.',
    patternFingerprint: 'setup',
    generatedByModel: 'test',
    generatedAt: '2026-12-11T00:00:00Z',
  } as unknown as PracticeExerciseFull;

  const evalRes = evaluateObjectiveSubmission({
    exercise: legacyStrippedSetup,
    selectedOptionIds: ['setup_completed'],
  });
  assert.equal(evalRes.outcome, 'correct');
  assert.equal(evalRes.scorePercent, 100);
  assert.equal(evalRes.passed, true);

  const task = extractAndNormalizeChallengeTask({
    prompt: 'Implement route.',
    expectedExamples: [
      { input: '(no input)', output: "{'greeting': 'Hi there!'}" },
      { input: '(no input)', output: "{'greeting': 'Hi there!'}" },
      { input: 'add(1, 2)', output: '3' },
    ],
  });
  assert.equal(task.expectedExamples?.length, 2);

  // Quiz question prompt paired with SETUP_CONFIRMATION_OPTIONS gets replaced with matching setup confirmation prompt
  const setupLesson = {
    id: 'les-mismatch',
    moduleId: 'mod-1',
    title: 'Install Python & venv',
    format: 'coding_and_debugging',
    objectives: [],
    prerequisites: [],
    estimatedMinutes: 10,
    status: 'Available',
    contentBlocks: [],
    codeExamples: [],
    exercises: [
      {
        id: 'exe-mismatch',
        lessonId: 'les-mismatch',
        title: 'Setup Check',
        type: 'guided',
        prompt: 'Which sequence of commands creates a venv?',
        options: [
          { id: 'setup_completed', label: 'Yes — completed' },
          { id: 'setup_stuck', label: 'Stuck' },
        ],
        acceptanceCriteria: ['Verify python --version'],
        hints: ['Run python -m venv venv'],
        responseFormat: 'multiple_choice',
      },
    ],
  } as unknown as Lesson;

  const builtMismatch = buildPracticeExerciseFromLessonExercise({
    lesson: setupLesson,
    exercise: setupLesson.exercises[0],
    context: {
      baseContext: {
        subject: 'FastAPI',
        targetCompetency: { id: 'c1', code: 'C1', title: 'Setup' },
      },
    } as never,
    decision: {
      mode: 'guided',
      difficulty: 'Beginner',
      recommendedFormat: 'multiple_choice',
      rationale: 'Setup check',
    } as never,
    nowIso: '2026-12-11T00:00:00Z',
  });
  assert.equal(/\?\s*$/.test(builtMismatch.prompt), false);
  assert.deepEqual(builtMismatch.correctOptionIds, ['setup_completed']);
});

test('normalizeTodoStepNumbering renumbers mismatched TODO denominators to match actual TODO count', () => {
  const sample = [
    'class GreetingResponse(BaseModel):',
    '    # TODO (Step 1/3): Define a message field',
    '    pass',
    '',
    '@app.get("/greet/{name}")',
    'def greet(name: str):',
    '    # TODO (Step 2/3): Return greeting JSON',
    '    pass',
  ].join('\n');

  const fixed = normalizeTodoStepNumbering(sample, 'python');
  assert.ok(fixed.includes('# TODO (Step 1/2): Define a message field'));
  assert.ok(fixed.includes('# TODO (Step 2/2): Return greeting JSON'));
  assert.equal(fixed.includes('/3)'), false);
});

test('extractAndNormalizeChallengeTask filters non-code install/run prose out of fallback visibleChecks', () => {
  const normalized = extractAndNormalizeChallengeTask({
    prompt: 'Create GET /greet/{name} returning {"message": "Hello, <name>!"}.',
    starterCode: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/greet/{name}")\ndef greet(name: str):\n    pass',
    acceptanceCriteria: [
      'Install FastAPI and Uvicorn (e.g., pip install fastapi uvicorn).',
      'Return JSON with message "Hello, <name>!" from GET /greet/{name}.',
      'Run the file with python solution.py and visit http://127.0.0.1:8000.',
    ],
    language: 'python',
  });
  assert.equal(normalized.visibleChecks.length, 1);
  assert.equal(
    normalized.visibleChecks[0]?.label,
    'Return JSON with message "Hello, <name>!" from GET /greet/{name}.'
  );
});
