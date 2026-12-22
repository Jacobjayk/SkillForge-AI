import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHALLENGE_INTERACTION_TYPES,
  type ChallengeInteractionType,
  type Exercise,
  type LearningPath,
  type Lesson,
  type Module,
  type PracticeExerciseFull,
} from '../../../shared/types';
import {
  classifyLessonObjectiveForChallenge,
  interactionTypeToPracticeFormat,
  presentPublicSequenceItems,
  resolveChallengeInteractionType,
} from '../../../shared/challengeUtils';
import {
  repairStarterCode,
  toPublicLessonExercise,
  validateGeneratedChallenge,
  validateStarterCodeSyntax,
} from '../challengeContract';
import { executePracticeCodeInSandbox } from '../../labs/sandboxRunner';
import {
  buildPracticeExerciseFromLessonExercise,
  mapPracticeAttemptToEvidenceSpec,
  sanitizeExerciseForLearner,
} from '../practiceSelector';
import {
  evaluatePracticeSubmission,
  evaluateSequenceSubmission,
  evaluateTerminalCommandSubmission,
} from '../practiceEvaluator';
import { projectKnowledgeNode } from '../knowledgeModel';
import { enrichLessonContent } from '../../ai/services/lessonService';
import { generateStructuredCurriculum } from '../../ai/services/curriculumService';

function assertNoPrivateSecretsLeaked(obj: unknown, path = 'root'): void {
  if (!obj || typeof obj !== 'object') return;
  const forbiddenKeys = new Set([
    'correctOptionIds',
    'expectedNumericValue',
    'numericTolerance',
    'calculationExpression',
    'acceptedCommands',
    'requiredCommandTokens',
    'simulatedStdout',
    'correctSequenceIds',
    'privateTestCases',
    'sandboxTestCode',
    'referenceSolution',
    'partialCreditRules',
    'rubricCriteria',
    'expectedAnswer',
  ]);
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) =>
      assertNoPrivateSecretsLeaked(item, `${path}[${idx}]`)
    );
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    assert.equal(
      forbiddenKeys.has(k),
      false,
      `Forbidden private key "${k}" leaked at ${path}.${k}`
    );
    assertNoPrivateSecretsLeaked(v, `${path}.${k}`);
  }
}

test('Objective-driven format classification selects appropriate interaction formats across 5 distinct lesson types', () => {
  // 1. Python virtual environment lesson -> must forbid code_editor, recommend multiple_choice / terminal_command
  const venvProfile = classifyLessonObjectiveForChallenge({
    subject: 'Python & FastAPI for AI Engineering',
    lessonTitle: 'Configure Python Environment with venv & PyPI',
    lessonFormat: 'coding_and_debugging',
    objectives: [
      'Set up an isolated Python virtual environment with python -m venv .venv, activate it, and install aiohttp with pip.',
    ],
    exampleLanguages: ['bash'],
  });
  assert.equal(venvProfile.forbidCodeEditor, true);
  assert.equal(venvProfile.recommendedInteractionType, 'concept_check');
  assert.ok(venvProfile.allowedInteractionTypes.includes('terminal_command'));
  assert.ok(venvProfile.allowedInteractionTypes.includes('multiple_choice'));
  assert.ok(venvProfile.allowedInteractionTypes.includes('fill_in_blank'));
  assert.equal(venvProfile.allowedInteractionTypes.includes('code_editor'), false);

  // 2. Python implementation lesson -> code_editor, forbids terminal_command
  const pydanticProfile = classifyLessonObjectiveForChallenge({
    subject: 'FastAPI',
    lessonTitle: 'Define a Pydantic BaseModel for Request Validation',
    lessonFormat: 'coding_and_debugging',
    objectives: [
      'Implement a Pydantic BaseModel class with typed fields, defaults, and email validation.',
    ],
    exampleLanguages: ['python'],
  });
  assert.equal(pydanticProfile.recommendedInteractionType, 'code_editor');
  assert.equal(pydanticProfile.forbidCodeEditor, false);
  assert.equal(pydanticProfile.forbidTerminalSimulator, true);

  // 3. HTTP concepts lesson -> conceptual/protocol (multiple_choice or scenario), forbids boilerplate code_editor
  const httpConceptsProfile = classifyLessonObjectiveForChallenge({
    subject: 'FastAPI & Web APIs',
    lessonTitle: 'HTTP Concepts: Methods, Status Codes & Idempotency',
    lessonFormat: 'conceptual_and_mathematical',
    objectives: [
      'Distinguish idempotent HTTP verbs (GET, PUT, DELETE) from non-idempotent POST and select appropriate 2xx/4xx/5xx status codes.',
    ],
  });
  assert.equal(httpConceptsProfile.forbidCodeEditor, true);
  assert.equal(httpConceptsProfile.recommendedInteractionType, 'concept_check');
  assert.ok(httpConceptsProfile.allowedInteractionTypes.includes('multiple_choice'));
  assert.ok(httpConceptsProfile.allowedInteractionTypes.includes('fill_in_blank'));

  // 4. Async programming implementation lesson -> code_editor
  const asyncProfile = classifyLessonObjectiveForChallenge({
    subject: 'Python Async Engineering',
    lessonTitle: 'Implement Async Concurrent Tasks with asyncio.gather',
    lessonFormat: 'coding_and_debugging',
    objectives: [
      'Write an async Python coroutine using asyncio.gather to execute concurrent I/O tasks and aggregate results.',
    ],
    exampleLanguages: ['python'],
  });
  assert.equal(asyncProfile.recommendedInteractionType, 'code_editor');
  assert.equal(asyncProfile.forbidTerminalSimulator, true);

  // 5. Non-programming lesson -> scenario / multiple_choice / numerical / sequence / structured_response, strictly forbids code_editor & debugging
  const nonProgProfile = classifyLessonObjectiveForChallenge({
    subject: 'Product Management & Strategy',
    lessonTitle: 'Prioritizing Roadmap Trade-offs Under Enterprise SLA Constraints',
    lessonFormat: 'architecture_and_design',
    objectives: [
      'Evaluate competing stakeholder requests and justify a prioritization decision using impact and risk criteria.',
    ],
    nonProgramming: true,
  });
  assert.equal(nonProgProfile.forbidCodeEditor, true);
  assert.equal(nonProgProfile.forbidTerminalSimulator, true);
  assert.equal(nonProgProfile.recommendedInteractionType, 'concept_check');
  assert.ok(nonProgProfile.allowedInteractionTypes.includes('scenario'));
  assert.ok(nonProgProfile.allowedInteractionTypes.includes('fill_in_blank'));
  assert.equal(nonProgProfile.allowedInteractionTypes.includes('code_editor'), false);
  assert.equal(nonProgProfile.allowedInteractionTypes.includes('debugging'), false);
});

test('validateGeneratedChallenge accepts valid definitions for all 10 explicit ChallengeInteractionTypes and strips private secrets on serialization', () => {
  const validByType: Record<ChallengeInteractionType, Exercise> = {
    code_editor: {
      id: 'ex-code',
      lessonId: 'les-1',
      title: 'Implement clamp_score',
      type: 'guided',
      interactionType: 'code_editor',
      prompt: 'Implement `clamp_score(value: float) -> float` clamping value to [0.0, 1.0].',
      starterCode:
        'def clamp_score(value: float) -> float:\n    # TODO: Clamp value between 0.0 and 1.0\n    pass\n',
      language: 'python',
      targetSignature: 'def clamp_score(value: float) -> float',
      expectedExamples: [
        { input: 'clamp_score(1.5)', output: '1.0' },
        { input: 'clamp_score(-0.2)', output: '0.0' },
      ],
      sandboxTestCode:
        'from solution import clamp_score\nTESTS = [("clamps high", lambda: (_ for _ in ()).throw(AssertionError()) if clamp_score(1.5) != 1.0 else None)]',
      referenceSolution: 'def clamp_score(value: float) -> float:\n    return max(0.0, min(1.0, value))\n',
      acceptanceCriteria: ['Clamps values below 0.0 to 0.0 and above 1.0 to 1.0'],
      hints: ['Combine built-in min() and max() functions.'],
      verificationMode: 'sandbox_execution',
      responseFormat: 'code_writing',
      evaluationStrategy: 'sandbox_execution',
    },
    debugging: {
      id: 'ex-debug',
      lessonId: 'les-2',
      title: 'Fix missing await in fetch_profile',
      type: 'debugging',
      interactionType: 'debugging',
      prompt: 'Fix the coroutine bug in `fetch_profile` so it awaits the async loader.',
      starterCode:
        'async def load_raw(uid: str) -> dict:\n    return {"uid": uid}\n\nasync def fetch_profile(uid: str) -> dict:\n    # TODO: Fix missing await on load_raw\n    return load_raw(uid)\n',
      language: 'python',
      targetSignature: 'async def fetch_profile(uid: str) -> dict',
      expectedExamples: [
        { input: 'await fetch_profile("u1")', output: '{"uid": "u1"}' },
      ],
      sandboxTestCode:
        'import asyncio\nfrom solution import fetch_profile\ndef test_awaited():\n    assert asyncio.run(fetch_profile("u1")) == {"uid": "u1"}\n',
      referenceSolution:
        'async def load_raw(uid: str) -> dict:\n    return {"uid": uid}\n\nasync def fetch_profile(uid: str) -> dict:\n    return await load_raw(uid)\n',
      acceptanceCriteria: ['Awaits load_raw(uid) and returns the resolved dict'],
      hints: ['Calling an async def function returns a coroutine object until awaited.'],
      verificationMode: 'sandbox_execution',
      responseFormat: 'debugging',
      evaluationStrategy: 'sandbox_execution',
    },
    multiple_choice: {
      id: 'ex-mcq',
      lessonId: 'les-3',
      title: 'Unix venv Activation Command',
      type: 'guided',
      interactionType: 'multiple_choice',
      prompt: 'Which command activates `.venv` in bash/zsh on Linux or macOS?',
      options: [
        { id: 'a', label: 'python -m venv activate .venv' },
        { id: 'b', label: 'source .venv/bin/activate' },
        { id: 'c', label: '.venv\\Scripts\\activate' },
        { id: 'd', label: 'pip activate .venv' },
      ],
      correctOptionIds: ['b'],
      acceptanceCriteria: ['Selects source .venv/bin/activate'],
      hints: ['Unix virtual environments place activation scripts in .venv/bin/.'],
      explanation: 'Unix uses source .venv/bin/activate; Windows uses .venv\\Scripts\\activate.',
      verificationMode: 'deterministic_js',
      responseFormat: 'multiple_choice',
      evaluationStrategy: 'deterministic_objective',
    },
    multiple_select: {
      id: 'ex-ms',
      lessonId: 'les-4',
      title: 'Idempotent HTTP Methods',
      type: 'guided',
      interactionType: 'multiple_select',
      prompt: 'Select all HTTP methods guaranteed to be idempotent by RFC 9110.',
      options: [
        { id: 'a', label: 'GET' },
        { id: 'b', label: 'POST' },
        { id: 'c', label: 'PUT' },
        { id: 'd', label: 'DELETE' },
      ],
      correctOptionIds: ['a', 'c', 'd'],
      acceptanceCriteria: ['Selects GET, PUT, and DELETE without POST'],
      hints: ['Repeating a state replacement or read leaves the server in the same state.'],
      verificationMode: 'deterministic_js',
      responseFormat: 'multiple_select',
      evaluationStrategy: 'deterministic_objective',
    },
    short_text: {
      id: 'ex-short',
      lessonId: 'les-5',
      title: 'Explain HTTP 422 vs 400 in FastAPI',
      type: 'guided',
      interactionType: 'short_text',
      prompt: 'In 1-2 sentences, distinguish when FastAPI returns HTTP 422 vs HTTP 400.',
      acceptanceCriteria: [
        'Explains 400 indicates malformed syntax/JSON while 422 indicates schema/type validation failure on syntactically valid JSON.',
      ],
      hints: ['Compare unparseable JSON bytes vs a Pydantic type mismatch.'],
      referenceSolution: '400 means malformed request syntax; 422 means valid JSON failed Pydantic schema validation.',
      verificationMode: 'ai_rubric',
      responseFormat: 'short_written',
      evaluationStrategy: 'ai_rubric',
    },
    fill_in_blank: {
      id: 'ex-fib',
      lessonId: 'les-fib',
      title: 'HTTP Idempotency Fill in the Blank',
      type: 'guided',
      interactionType: 'fill_in_blank',
      prompt: 'An HTTP method where repeating the identical request leaves server state unchanged is called ___.',
      blanks: [
        {
          id: 'b1',
          label: 'Key term',
          acceptedAnswers: ['idempotent', 'idempotency'],
        },
      ],
      acceptanceCriteria: ['Names idempotency accurately'],
      hints: ['Think of GET, PUT, and DELETE compared to POST.'],
      verificationMode: 'deterministic_js',
      responseFormat: 'fill_in_blank',
      evaluationStrategy: 'deterministic_fill_in_blank',
    },
    concept_check: {
      id: 'ex-cc',
      lessonId: 'les-cc',
      title: 'HTTP Concepts Check',
      type: 'guided',
      interactionType: 'concept_check',
      prompt: 'Answer all questions to verify your understanding of every concept in this lesson.',
      conceptQuestions: [
        {
          id: 'q1',
          conceptTag: 'Idempotent Methods',
          type: 'multiple_choice',
          prompt: 'Which HTTP method is NOT idempotent?',
          options: [
            { id: 'a', label: 'GET' },
            { id: 'b', label: 'PUT' },
            { id: 'c', label: 'POST' },
            { id: 'd', label: 'DELETE' },
          ],
          correctOptionIds: ['c'],
          explanation: 'POST creates a new resource on each call and is not idempotent.',
        },
        {
          id: 'q2',
          conceptTag: 'Safe Methods',
          type: 'multiple_select',
          prompt: 'Select all HTTP status codes indicating a client error.',
          options: [
            { id: 'a', label: '400 Bad Request' },
            { id: 'b', label: '201 Created' },
            { id: 'c', label: '404 Not Found' },
            { id: 'd', label: '503 Service Unavailable' },
          ],
          correctOptionIds: ['a', 'c'],
          explanation: '4xx status codes represent client errors.',
        },
        {
          id: 'q3',
          conceptTag: 'Created Status Code',
          type: 'fill_in_blank',
          prompt: 'Successful resource creation returns HTTP status code ___.',
          blanks: [{ id: 'b1', acceptedAnswers: ['201', '201 Created'] }],
          explanation: '201 Created confirms a new resource was persisted.',
        },
      ],
      acceptanceCriteria: ['Covers all taught HTTP concepts'],
      hints: ['Review HTTP verbs and status code families.'],
      verificationMode: 'deterministic_js',
      responseFormat: 'concept_check',
      evaluationStrategy: 'deterministic_concept_check',
    },
    numerical: {
      id: 'ex-num',
      lessonId: 'les-6',
      title: 'Calculate Prompt Token Cost',
      type: 'guided',
      interactionType: 'numerical',
      prompt: 'At $2.50 per 1M input tokens, what is the cost in USD of 400,000 input tokens?',
      expectedNumericValue: 1.0,
      numericTolerance: 0.01,
      numericUnit: 'USD',
      acceptanceCriteria: ['Computes 0.4 * 2.50 = 1.00 USD'],
      hints: ['Divide 400,000 by 1,000,000 and multiply by $2.50.'],
      verificationMode: 'deterministic_js',
      responseFormat: 'numerical',
      evaluationStrategy: 'deterministic_numerical',
    },
    terminal_command: {
      id: 'ex-term',
      lessonId: 'les-7',
      title: 'Activate Virtual Environment in Terminal',
      type: 'guided',
      interactionType: 'terminal_command',
      prompt: 'Enter the Unix/macOS command to activate the `.venv` virtual environment in your current shell.',
      terminalPrompt: '$',
      acceptedCommands: ['source .venv/bin/activate', '. .venv/bin/activate'],
      simulatedStdout: '(.venv) user@host:~/project$',
      acceptanceCriteria: ['Activates .venv in the current Unix shell'],
      hints: ['Use `source` followed by the path to `activate` inside `.venv/bin/`.'],
      verificationMode: 'deterministic_js',
      responseFormat: 'terminal_command',
      evaluationStrategy: 'deterministic_terminal',
    },
    sequence: {
      id: 'ex-seq',
      lessonId: 'les-8',
      title: 'Order Python Virtual Environment Setup Steps',
      type: 'guided',
      interactionType: 'sequence',
      prompt: 'Arrange the steps to isolate and freeze dependencies for a new Python project.',
      sequenceItems: [
        { id: 's1', label: 'Create virtual environment: python -m venv .venv' },
        { id: 's2', label: 'Activate virtual environment: source .venv/bin/activate' },
        { id: 's3', label: 'Install package into active venv: pip install aiohttp' },
        { id: 's4', label: 'Export pinned dependencies: pip freeze > requirements.txt' },
      ],
      correctSequenceIds: ['s1', 's2', 's3', 's4'],
      acceptanceCriteria: ['Places creation before activation, installation, and freeze'],
      hints: ['You must create `.venv` before activating it, and activate it before installing packages.'],
      verificationMode: 'deterministic_js',
      responseFormat: 'sequence',
      evaluationStrategy: 'deterministic_sequence',
    },
    scenario: {
      id: 'ex-scen',
      lessonId: 'les-9',
      title: 'Choose Sync def vs async def Route Handler',
      type: 'design',
      interactionType: 'scenario',
      scenarioContext:
        'Your FastAPI endpoint calls a legacy synchronous CPU/blocking SDK (`time.sleep` / blocking socket) that has no `async` support under 200 RPS traffic.',
      prompt: 'Should you declare this FastAPI route with `def` or `async def`? Justify what happens to the event loop in each case.',
      acceptanceCriteria: [
        'Recommends plain `def` (or offloading via run_in_executor) rather than calling blocking code directly inside `async def`.',
        'Explains that blocking inside `async def` stalls the single ASGI event loop for all concurrent requests.',
      ],
      hints: ['FastAPI runs plain `def` routes in an external threadpool, whereas `async def` runs directly on the main event loop.'],
      referenceSolution: 'Use `def` so FastAPI dispatches the blocking call to a worker threadpool without freezing the event loop.',
      verificationMode: 'ai_rubric',
      responseFormat: 'scenario',
      evaluationStrategy: 'ai_rubric',
    },
    structured_response: {
      id: 'ex-struct',
      lessonId: 'les-10',
      title: 'Incident Runbook: Diagnose 429 Upstream LLM Rate Limits',
      type: 'independent',
      interactionType: 'structured_response',
      prompt: 'Outline a 3-part mitigation checklist (retry policy, jitter/backoff, and circuit-breaker fallback) for upstream HTTP 429 bursts.',
      acceptanceCriteria: [
        'Specifies exponential backoff with random jitter honoring Retry-After headers.',
        'Defines bounded max retries and graceful fallback/degradation.',
      ],
      hints: ['Unjittered retries cause synchronized retry storms.'],
      referenceSolution: '1. Honor Retry-After + exponential backoff with full jitter. 2. Cap retries at 3. 3. Trip circuit breaker to fallback model.',
      verificationMode: 'ai_rubric',
      responseFormat: 'practical_task',
      evaluationStrategy: 'ai_rubric',
    },
  };

  for (const type of CHALLENGE_INTERACTION_TYPES) {
    const exe = validByType[type];
    const check = validateGeneratedChallenge(exe);
    assert.equal(
      check.valid,
      true,
      `Expected ${type} to pass validation, got errors: ${check.errors.join('; ')}`
    );
    assert.equal(check.interactionType, type);
    assert.equal(resolveChallengeInteractionType(exe), type);
    assert.equal(interactionTypeToPracticeFormat(type), exe.responseFormat);

    // Public lesson serialization strips all private answer keys and shuffles sequence items
    const pubLessonEx = toPublicLessonExercise(exe);
    assert.equal(pubLessonEx.interactionType, type);
    assertNoPrivateSecretsLeaked(pubLessonEx);
    if (type === 'sequence') {
      assert.equal(pubLessonEx.sequenceItems?.length, 4);
      assert.notDeepEqual(
        pubLessonEx.sequenceItems?.map((i) => i.id),
        ['s1', 's2', 's3', 's4'],
        'Public sequenceItems must not expose unshuffled answer order'
      );
    }
  }
});

test('validateGeneratedChallenge strictly rejects malformed challenges including the exact venv bug', () => {
  // 1. Exact reported bug: venv lesson rendered as def verify_virtual_environment_activ(data): with "Selects option b"
  const brokenVenv = validateGeneratedChallenge({
    interactionType: 'code_editor',
    title: 'Verify virtual environment activation',
    prompt: 'Which command correctly activates the virtual environment on a Unix-like shell?',
    starterCode:
      'def verify_virtual_environment_activ(data):\n    # TODO (Step 1/1): Selects option b, which is the standard Unix activation command.\n    pass\n',
    language: 'python',
    targetSignature: 'def verify_virtual_environment_activ(data)',
    acceptanceCriteria: ['Selects option b, which is the standard Unix activation command.'],
    hints: ['The command starts with `source` on macOS/Linux.'],
    lessonContext: {
      subject: 'AI Engineering',
      lessonTitle: 'Configure Python Environment with venv & PyPI',
      lessonFormat: 'coding_and_debugging',
      objectives: ['Set up a venv, activate it, and install aiohttp.'],
      exampleLanguages: ['bash'],
    },
  });
  assert.equal(brokenVenv.valid, false);
  assert.ok(brokenVenv.errors.length >= 3);

  // 2. MCQ missing options
  const mcqNoOptions = validateGeneratedChallenge({
    interactionType: 'multiple_choice',
    title: 'Missing Options Quiz',
    prompt: 'Which HTTP status code indicates rate limiting?',
    options: [],
    correctOptionIds: ['b'],
    acceptanceCriteria: ['Identifies 429'],
    hints: ['Think of Too Many Requests.'],
  });
  assert.equal(mcqNoOptions.valid, false);
  assert.match(mcqNoOptions.errors.join(' '), /at least 3 answer options/);

  // 3. Coding challenge with descriptive prose masquerading as expectedExamples
  const descriptiveExpected = validateGeneratedChallenge({
    interactionType: 'code_editor',
    title: 'Add /status endpoint',
    prompt: 'Create GET /status returning {"status": "ok"}.',
    starterCode:
      'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/status")\ndef status() -> dict:\n    # TODO: return ok dict\n    pass\n',
    language: 'python',
    targetSignature: 'def status() -> dict',
    expectedExamples: [
      {
        input: 'GET /docs',
        output: 'HTML page containing Swagger UI with `/status` listed',
      },
    ],
    acceptanceCriteria: ['Returns {"status": "ok"}'],
    hints: ['Return a Python dict with status key.'],
  });
  assert.equal(descriptiveExpected.valid, false);
  assert.match(descriptiveExpected.errors.join(' '), /prose description/);

  // 4. Terminal challenge missing acceptedCommands
  const badTerminal = validateGeneratedChallenge({
    interactionType: 'terminal_command',
    title: 'Run curl',
    prompt: 'Query /health using curl.',
    acceptedCommands: [],
    acceptanceCriteria: ['Queries /health'],
    hints: ['Use curl http://localhost:8000/health.'],
  });
  assert.equal(badTerminal.valid, false);
  assert.match(badTerminal.errors.join(' '), /acceptedCommands/);

  // 5. Numerical challenge missing expectedNumericValue / tolerance
  const badNumerical = validateGeneratedChallenge({
    interactionType: 'numerical',
    title: 'Compute Throughput',
    prompt: 'Compute requests per second.',
    acceptanceCriteria: ['Computes RPS'],
    hints: ['Divide total requests by seconds.'],
  });
  assert.equal(badNumerical.valid, false);
  assert.match(badNumerical.errors.join(' '), /expectedNumericValue/);

  // 6. Coding challenge forced onto non-programming subject
  const codeInNonProg = validateGeneratedChallenge({
    interactionType: 'code_editor',
    title: 'Write Stakeholder Alignment Function',
    prompt: 'Implement stakeholder alignment.',
    starterCode: 'def align(x: int) -> int:\n    # TODO: return x\n    return x\n',
    language: 'python',
    targetSignature: 'def align(x: int) -> int',
    expectedExamples: [{ input: 'align(1)', output: '1' }],
    acceptanceCriteria: ['Returns 1'],
    hints: ['Return x.'],
    lessonContext: {
      subject: 'Executive Leadership & Negotiation',
      lessonTitle: 'Resolving Cross-Functional Conflict',
      nonProgramming: true,
    },
  });
  assert.equal(codeInNonProg.valid, false);
  assert.match(codeInNonProg.errors.join(' '), /mismatches lesson objective/);
});

test('enrichLessonContent retries with correction feedback when AI emits a malformed coding challenge for a venv lesson and never converts to def verify_*', async () => {
  const promptsSeen: string[] = [];
  let attempt = 0;

  const mockAi = {
    models: {
      generateContent: async (req: { contents: string }) => {
        if (req.contents.startsWith('Find official documentation')) {
          return { text: '' };
        }
        promptsSeen.push(req.contents);
        attempt++;
        const basePayload = {
          motivation:
            'Virtual environments isolate project dependencies so package upgrades never break sibling services.',
          problemSolved:
            'Prevents global site-packages version conflicts across Python projects.',
          relationToPrevious: 'Entry point of the Python AI Engineering track.',
          conceptualExplanation:
            '### Why Use venv\n- Isolates per-project packages.\n- Compare Unix `source .venv/bin/activate` vs Windows `.venv\\Scripts\\Activate.ps1`.',
          internalMechanics:
            '1. `python -m venv .venv` creates an isolated directory.\n2. Activation prepends `.venv/bin` (Unix) or `.venv\\Scripts` (Windows) to PATH.',
          whenToUse: 'Use a dedicated `.venv` for every Python repository.',
          commonMistakes: ['Running `pip install` before activating `.venv`.'],
          practicalApplications: ['Reproducible FastAPI deployments'],
          tradeoffsAndAlternatives: [
            {
              approach: 'Built-in venv',
              pros: 'Bundled with Python 3',
              cons: 'No built-in lockfile',
              whenToUse: 'Standard lightweight services',
            },
          ],
          diagram: {
            title: 'venv Isolation',
            nodes: [
              { id: 'n1', label: 'python -m venv .venv', role: 'Creates folder' },
              { id: 'n2', label: 'source .venv/bin/activate', role: 'Activates PATH' },
            ],
            edges: [{ from: 'n1', to: 'n2', label: 'then' }],
          },
          codeExamples: [
            {
              title: 'Create and activate venv',
              language: 'bash',
              code: 'python -m venv .venv\nsource .venv/bin/activate',
              explanation: 'Creates and activates `.venv` on Unix/macOS.',
              engineeringContext: 'Local setup',
            },
          ],
          practicalDemonstration: 'Create `.venv`, activate it, and verify `which python`.',
          summary: 'Use `venv` to isolate project packages cleanly across Unix and Windows.',
          acceptanceCriteria: ['Activates `.venv` using the platform-appropriate command'],
        };

        if (attempt === 1) {
          // Malformed attempt 1: exact bug observed in production
          return {
            text: JSON.stringify({
              ...basePayload,
              exercises: [
                {
                  title: 'Verify virtual environment activation',
                  type: 'guided',
                  interactionType: 'code_editor',
                  prompt: 'Which command correctly activates the virtual environment on a Unix-like shell?',
                  starterCode:
                    'def verify_virtual_environment_activ(data):\n    # TODO: Selects option b\n    pass',
                  language: 'python',
                  acceptanceCriteria: ['Selects option b'],
                  hints: ['Starts with source.'],
                },
              ],
            }),
          };
        }

        // Corrected attempt 2: valid multiple_choice with real options A-D
        return {
          text: JSON.stringify({
            ...basePayload,
            exercises: [
              {
                title: 'Activate a Virtual Environment on Unix/macOS',
                type: 'guided',
                interactionType: 'multiple_choice',
                prompt:
                  'After creating `.venv`, which command activates it in a Unix/macOS shell (`bash`/`zsh`)?',
                starterCode: '',
                language: 'bash',
                options: [
                  { id: 'a', label: 'python -m venv activate .venv' },
                  { id: 'b', label: 'source .venv/bin/activate' },
                  { id: 'c', label: '.venv\\Scripts\\activate' },
                  { id: 'd', label: 'pip activate .venv' },
                ],
                correctOptionIds: ['b'],
                acceptanceCriteria: [
                  'Identifies source .venv/bin/activate for Unix/macOS',
                ],
                hints: [
                  'Unix shells place activation scripts under .venv/bin/ and require `source`.',
                ],
                explanation:
                  'Unix/macOS uses `source .venv/bin/activate`; Windows uses `.venv\\Scripts\\activate`.',
              },
            ],
          }),
        };
      },
    },
  };

  const lesson: Lesson = {
    id: 'les-venv-test',
    moduleId: 'mod-1',
    orderIndex: 0,
    title: 'Configure Python Environment with venv & PyPI',
    estimatedMinutes: 10,
    format: 'coding_and_debugging',
    objectives: [
      {
        id: 'obj-1',
        statement: 'Set up an isolated Python virtual environment and install packages.',
        measurableCriteria: 'Create and activate .venv and install aiohttp.',
      },
    ],
    prerequisites: [],
    motivation: '',
    conceptualExplanation: '',
    internalMechanics: '',
    tradeoffsAndAlternatives: [],
    codeExamples: [],
    practicalDemonstration: '',
    exercises: [],
    summary: '',
    resources: [],
    acceptanceCriteria: [],
  };

  const enriched = await enrichLessonContent({
    learningPath: {
      id: 'lp-test',
      title: 'Production AI Engineering',
      subject: 'AI Engineering',
      startingProficiency: 'Beginner',
      desiredProficiency: 'Production',
    } as LearningPath,
    module: {
      id: 'mod-1',
      title: 'Environment & Async Fundamentals',
      rationale: 'Core setup',
    } as Module,
    lesson,
    client: mockAi as never,
  });

  assert.equal(attempt, 2, 'Expected bounded retry after malformed attempt 1');
  assert.ok(promptsSeen.some((p) => /CORRECTION REQUIRED/.test(p)));
  const ex = enriched.exercises[0];
  assert.equal(ex.interactionType, 'multiple_choice');
  assert.equal(ex.responseFormat, 'multiple_choice');
  assert.equal(ex.starterCode, undefined);
  assert.equal(ex.runtimeRequirements, undefined);
  assert.equal(ex.options?.length, 4);
  assert.deepEqual(ex.correctOptionIds, ['b']);
});

test('Grading, sanitization, and Phase 4.0 evidence provenance work accurately for terminal_command, sequence, multiple_choice, and numerical without granting automatic mastery', async () => {
  // 1. Terminal command grading (exact match, cross-OS partial credit, and incorrect)
  const termExercise: PracticeExerciseFull = {
    id: 'pex-term-1',
    mode: 'application',
    difficulty: 'Intermediate',
    format: 'terminal_command',
    interactionType: 'terminal_command',
    title: 'Activate Unix venv',
    prompt: 'Enter the command to activate `.venv` in bash/zsh on Linux or macOS.',
    instructions: ['Activate .venv in the current Unix shell'],
    estimatedMinutes: 5,
    targetCompetencyId: 'comp-env',
    targetCompetencyCode: 'ENV-101',
    targetCompetencyTitle: 'Python Environment Management',
    selectionRationale: 'Terminal verification',
    patternFingerprint: 'fp-term',
    terminalPrompt: '$',
    acceptedCommands: ['source .venv/bin/activate', '. .venv/bin/activate'],
    simulatedStdout: '(.venv) $',
    hints: [],
    expectedAnswer: 'source .venv/bin/activate',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Activates .venv in Unix shell',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'Partial credit if Windows path used.',
    referenceSolution: 'source .venv/bin/activate',
    explanation: 'Unix uses source .venv/bin/activate; Windows uses .venv\\Scripts\\activate.',
    generatedByModel: 'test',
    generatedAt: '2026-12-15T00:00:00Z',
  };

  // Client sanitization hides acceptedCommands & simulatedStdout
  const termPublic = sanitizeExerciseForLearner(termExercise, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  });
  assert.ok(termPublic);
  assert.equal(termPublic.interactionType, 'terminal_command');
  assert.equal(termPublic.terminalPrompt, '$');
  assertNoPrivateSecretsLeaked(termPublic);

  // Cross-OS Windows command gets helpful 50% partial-credit diagnostic
  const crossOsRes = evaluateTerminalCommandSubmission({
    exercise: termExercise,
    commandResponse: '.venv\\Scripts\\activate',
  });
  assert.equal(crossOsRes.outcome, 'partially_correct');
  assert.equal(crossOsRes.scorePercent, 50);
  assert.equal(crossOsRes.passed, false);
  assert.match(crossOsRes.feedbackSummary, /Windows/);

  // Exact Unix command (even with leading "$ ") passes deterministically
  const exactTermRes = await evaluatePracticeSubmission({
    exercise: termExercise,
    submission: { commandResponse: '$ source .venv/bin/activate' },
    subject: 'Python',
    attemptId: 'att-term-1',
  });
  assert.equal(exactTermRes.outcome, 'correct');
  assert.equal(exactTermRes.scorePercent, 100);
  assert.equal(exactTermRes.passed, true);
  assert.equal(exactTermRes.verificationMethod, 'deterministic');

  const termEvidence = mapPracticeAttemptToEvidenceSpec({
    exercise: termExercise,
    evaluation: exactTermRes,
    assistanceLevel: 'independent',
    attemptId: 'att-term-1',
  });
  assert.equal(termEvidence.shouldRecord, true);
  assert.equal(termEvidence.sourceType, 'exercise');
  assert.equal(termEvidence.verificationType, 'deterministic');
  assert.equal(termEvidence.evidenceScope, 'objective_only');
  assert.equal(termEvidence.dimension, 'conceptual_understanding');
  assert.match(termEvidence.reason, /simulated terminal command|no real shell executed/i);
  assert.match(termEvidence.summary, /simulated terminal command|no real shell executed/i);

  // Verify repeated simulated terminal passes stay strictly objective_only (confidence <= 65, never independent mastery)
  const repeatedTermProjection = projectKnowledgeNode({
    competency: {
      id: 'comp-env',
      learningPathId: 'lp-1',
      code: 'ENV-101',
      title: 'Python Environment Management',
      description: 'venv and pip',
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
    },
    evidence: [
      {
        id: 'ev-term-1',
        competencyId: 'comp-env',
        sourceType: termEvidence.sourceType,
        sourceId: 'att-term-1',
        verificationType: termEvidence.verificationType,
        score: 100,
        passed: true,
        assisted: false,
        evidenceScope: termEvidence.evidenceScope,
        dimension: termEvidence.dimension,
        createdAt: '2026-12-15T10:00:00Z',
      },
      {
        id: 'ev-term-2',
        competencyId: 'comp-env',
        sourceType: termEvidence.sourceType,
        sourceId: 'att-term-2',
        verificationType: termEvidence.verificationType,
        score: 100,
        passed: true,
        assisted: false,
        evidenceScope: termEvidence.evidenceScope,
        dimension: termEvidence.dimension,
        createdAt: '2026-12-15T10:02:00Z',
      },
      {
        id: 'ev-term-3',
        competencyId: 'comp-env',
        sourceType: termEvidence.sourceType,
        sourceId: 'att-term-3',
        verificationType: termEvidence.verificationType,
        score: 100,
        passed: true,
        assisted: false,
        evidenceScope: termEvidence.evidenceScope,
        dimension: termEvidence.dimension,
        createdAt: '2026-12-15T10:04:00Z',
      },
    ],
    nowIso: '2026-12-15T10:05:00Z',
  });
  assert.ok(
    repeatedTermProjection.confidenceScore <= 65,
    `Simulated terminal commands must cap confidence at <= 65, got ${repeatedTermProjection.confidenceScore}`
  );
  assert.equal(
    repeatedTermProjection.proficiency,
    'practising',
    'Simulated terminal commands alone must never promote past practising to demonstrated_independently or mastered'
  );

  // 2. Sequence ordering grading & public shuffling
  const seqExercise: PracticeExerciseFull = {
    ...termExercise,
    id: 'pex-seq-1',
    format: 'sequence',
    interactionType: 'sequence',
    sequenceItems: [
      { id: 'a', label: 'python -m venv .venv' },
      { id: 'b', label: 'source .venv/bin/activate' },
      { id: 'c', label: 'pip install fastapi' },
      { id: 'd', label: 'pip freeze > requirements.txt' },
    ],
    correctSequenceIds: ['a', 'b', 'c', 'd'],
  };

  const seqPublic = sanitizeExerciseForLearner(seqExercise, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  });
  assert.ok(seqPublic?.sequenceItems);
  assertNoPrivateSecretsLeaked(seqPublic);
  assert.notDeepEqual(
    seqPublic!.sequenceItems!.map((i) => i.id),
    ['a', 'b', 'c', 'd']
  );
  // Deterministic across repeated calls
  assert.deepEqual(
    presentPublicSequenceItems(seqExercise.sequenceItems!, ['a', 'b', 'c', 'd'], 'pex-seq-1'),
    seqPublic!.sequenceItems
  );

  const partialSeqRes = evaluateSequenceSubmission({
    exercise: seqExercise,
    orderedItemIds: ['a', 'b', 'd', 'c'],
  });
  assert.equal(partialSeqRes.outcome, 'partially_correct');
  assert.equal(partialSeqRes.scorePercent, 50);
  assert.equal(partialSeqRes.passed, false);

  const exactSeqRes = await evaluatePracticeSubmission({
    exercise: seqExercise,
    submission: { orderedItemIds: ['a', 'b', 'c', 'd'] },
    subject: 'Python',
    attemptId: 'att-seq-1',
  });
  assert.equal(exactSeqRes.outcome, 'correct');
  assert.equal(exactSeqRes.passed, true);

  const seqEvidence = mapPracticeAttemptToEvidenceSpec({
    exercise: seqExercise,
    evaluation: exactSeqRes,
    assistanceLevel: 'independent',
    attemptId: 'att-seq-1',
  });
  assert.equal(seqEvidence.evidenceScope, 'objective_only');
  assert.equal(seqEvidence.dimension, 'conceptual_understanding');

  // Verify buildPracticeExerciseFromLessonExercise preserves non-code formats inside programming courses
  const shortTextInPythonLesson = buildPracticeExerciseFromLessonExercise({
    lesson: {
      id: 'les-http-1',
      moduleId: 'mod-1',
      orderIndex: 0,
      title: 'HTTP Concepts: Idempotency & Status Codes',
      estimatedMinutes: 10,
      format: 'coding_and_debugging',
      objectives: [],
      prerequisites: [],
      motivation: '',
      conceptualExplanation: '',
      internalMechanics: '',
      tradeoffsAndAlternatives: [],
      codeExamples: [],
      practicalDemonstration: '',
      exercises: [],
      summary: '',
      resources: [],
      acceptanceCriteria: [],
    },
    exercise: {
      id: 'exe-http-1',
      lessonId: 'les-http-1',
      title: 'Explain PUT vs POST Idempotency',
      type: 'guided',
      interactionType: 'short_text',
      responseFormat: 'short_written',
      prompt: 'Explain why PUT is idempotent while POST is not.',
      acceptanceCriteria: ['Contrasts state replacement with repeated resource creation'],
      hints: ['Consider sending the identical HTTP request twice in a row.'],
      verificationMode: 'ai_rubric',
      evaluationStrategy: 'ai_rubric',
    },
    context: {
      baseContext: {
        subject: 'FastAPI',
        targetCompetency: { id: 'c-http', code: 'HTTP-101', title: 'HTTP Concepts' },
      },
    } as never,
    decision: {
      mode: 'application',
      difficulty: 'Intermediate',
      format: 'short_written',
      rationale: 'Conceptual verification',
    } as never,
    nowIso: '2026-12-15T10:00:00Z',
  });
  assert.equal(shortTextInPythonLesson.interactionType, 'short_text');
  assert.equal(shortTextInPythonLesson.format, 'short_written');
  assert.equal(shortTextInPythonLesson.starterCode, undefined);
});

test('enrichLessonContent explicitly rejects when bounded retries still return malformed challenge rather than converting to generic coding stub', async () => {
  const alwaysBrokenAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          motivation: 'Virtual environments isolate dependencies per project.',
          problemSolved: 'Prevents global package collisions.',
          relationToPrevious: 'First lesson.',
          conceptualExplanation: '### Why venv\n- Isolates site-packages cleanly.',
          internalMechanics: '1. Creates .venv folder.\n2. Prepends .venv/bin to PATH.',
          whenToUse: 'Every Python repository.',
          commonMistakes: ['Forgetting to activate before pip install.'],
          practicalApplications: ['Microservice isolation'],
          tradeoffsAndAlternatives: [
            {
              approach: 'venv',
              pros: 'Standard library',
              cons: 'No lockfile',
              whenToUse: 'Lightweight services',
            },
          ],
          diagram: {
            title: 'venv',
            nodes: [
              { id: 'n1', label: 'venv', role: 'create' },
              { id: 'n2', label: 'activate', role: 'PATH' },
            ],
            edges: [{ from: 'n1', to: 'n2', label: 'next' }],
          },
          codeExamples: [],
          practicalDemonstration: 'python -m venv .venv',
          exercises: [
            {
              title: 'Broken MCQ without options',
              type: 'guided',
              interactionType: 'multiple_choice',
              prompt: 'Which command activates the virtual environment?',
              starterCode: '',
              language: 'bash',
              options: [],
              correctOptionIds: [],
              acceptanceCriteria: ['Selects option b'],
              hints: ['Use source on Unix.'],
            },
          ],
          summary: 'Use venv for isolation.',
          acceptanceCriteria: ['Activates .venv'],
        }),
      }),
    },
  };

  await assert.rejects(
    () =>
      enrichLessonContent({
        learningPath: {
          id: 'lp-1',
          title: 'Python AI',
          subject: 'Python',
          startingProficiency: 'Beginner',
          desiredProficiency: 'Intermediate',
        } as LearningPath,
        module: {
          id: 'mod-1',
          title: 'Setup',
          rationale: 'Setup',
        } as Module,
        lesson: {
          id: 'les-1',
          moduleId: 'mod-1',
          orderIndex: 0,
          title: 'Configure Python Environment with venv & PyPI',
          estimatedMinutes: 10,
          format: 'coding_and_debugging',
          objectives: [{ id: 'o1', statement: 'Activate venv', measurableCriteria: 'source .venv/bin/activate' }],
          prerequisites: [],
          motivation: '',
          conceptualExplanation: '',
          internalMechanics: '',
          tradeoffsAndAlternatives: [],
          codeExamples: [],
          practicalDemonstration: '',
          exercises: [],
          summary: '',
          resources: [],
          acceptanceCriteria: [],
        },
        client: alwaysBrokenAi as never,
      }),
    /failed semantic validation|at least 3 answer options/i
  );
});

test('Curriculum generation never synthesizes artificial def apply_* Python stubs onto unexpanded outline placeholder lessons', async () => {
  let callIndex = 0;
  const mockAi = {
    models: {
      generateContent: async (req: { contents: string }) => {
        callIndex++;
        if (!req.contents.includes('Expand Module')) {
          // Pass A Outline with 2 lessons (1 week scope): Lesson 1 venv setup, Lesson 2 unexpanded async fetch
          return {
            text: JSON.stringify({
              title: 'FastAPI & Async AI Track',
              subject: 'Python AI Engineering',
              overallObjective: 'Build async AI services.',
              startingProficiency: 'Beginner',
              desiredProficiency: 'Production',
              suggestedDurationWeeks: 1,
              prerequisites: [],
              completionCriteria: ['Pass all modules'],
              competencies: [
                {
                  code: 'PY-101',
                  title: 'Async Python & Environments',
                  description: 'venv and asyncio',
                },
              ],
              milestones: [
                {
                  title: 'Milestone 1',
                  outcome: 'Setup and async basics',
                  completionCriteria: ['Complete Module 1'],
                  estimatedHours: 2,
                  modules: [
                    {
                      moduleCode: 'MOD1',
                      title: 'Environment & Async',
                      rationale: 'Core foundation',
                      estimatedMinutes: 25,
                      format: 'coding_and_debugging',
                      curriculumTier: 'essential',
                      prerequisiteModuleCodes: [],
                      competencyCodes: ['PY-101'],
                      practicalAssignmentTitle: 'Async Fetcher',
                      practicalAssignmentScenario: 'Fetch JSON concurrently.',
                      lessonOutlines: [
                        {
                          title: 'Configure Python Environment with venv & PyPI',
                          estimatedMinutes: 10,
                          format: 'coding_and_debugging',
                          objectiveStatement:
                            'Create and activate a virtual environment with venv and install packages.',
                          measurableCriteria: 'Activates .venv on Unix/Windows.',
                          keyTopics: ['venv', 'pip'],
                          prerequisites: [],
                        },
                        {
                          title: 'Implement Async HTTP Fetching',
                          estimatedMinutes: 15,
                          format: 'coding_and_debugging',
                          objectiveStatement:
                            'Write an async function using aiohttp to fetch URLs concurrently.',
                          measurableCriteria: 'Fetches concurrent URLs with asyncio.gather.',
                          keyTopics: ['asyncio', 'aiohttp'],
                          prerequisites: ['Configure Python Environment with venv & PyPI'],
                        },
                      ],
                    },
                  ],
                },
              ],
              projects: [],
            }),
          };
        }
        // Pass B L1 (Lesson 1 only)
        return {
          text: JSON.stringify({
            practicalAssignment: {
              title: 'Async Fetcher',
              scenario: 'Fetch JSON concurrently across endpoints.',
              deliverables: ['venv setup', 'async fetcher'],
              acceptanceCriteria: ['Runs in isolated venv'],
            },
            lessons: [
              {
                title: 'Configure Python Environment with venv & PyPI',
                estimatedMinutes: 10,
                format: 'coding_and_debugging',
                objectiveStatement:
                  'Create and activate a virtual environment with venv and install packages.',
                measurableCriteria: 'Activates .venv on Unix/Windows.',
                prerequisites: [],
                motivation: 'Isolate project packages reliably.',
                problemSolved: 'Prevents dependency conflicts across services.',
                relationToPrevious: 'First step in project setup.',
                conceptualExplanation:
                  'Use `python -m venv .venv`, then `source .venv/bin/activate` on Unix/macOS or `.venv\\Scripts\\Activate.ps1` on Windows.',
                internalMechanics: '1. Create .venv. 2. Prepend .venv bin/Scripts to PATH.',
                whenToUse: 'Every Python project.',
                commonMistakes: ['Installing packages globally before activating .venv.'],
                practicalApplications: ['Clean service environments'],
                tradeoffsAndAlternatives: [
                  {
                    approach: 'venv',
                    pros: 'Built into Python',
                    cons: 'Manual freeze',
                    whenToUse: 'Standard microservices',
                  },
                ],
                diagramTitle: 'venv Workflow',
                diagramNodes: [
                  { id: 'n1', label: 'venv', role: 'Create environment' },
                  { id: 'n2', label: 'activate', role: 'Switch PATH' },
                ],
                diagramEdges: [{ from: 'n1', to: 'n2', label: 'activates' }],
                codeExampleTitle: 'Create & Activate venv',
                codeExampleLanguage: 'bash',
                codeExampleCode: 'python -m venv .venv\nsource .venv/bin/activate',
                codeExampleExplanation: 'Creates and activates `.venv` on Unix/macOS.',
                practicalDemonstration: 'Run `python -m venv .venv` and activate.',
                exerciseTitle: 'Activate .venv on Unix/macOS',
                exerciseInteractionType: 'multiple_choice',
                exercisePrompt:
                  'Which command activates `.venv` in a Unix/macOS bash or zsh shell?',
                exerciseOptions: [
                  { id: 'a', label: 'python -m venv activate .venv' },
                  { id: 'b', label: 'source .venv/bin/activate' },
                  { id: 'c', label: '.venv\\Scripts\\activate' },
                  { id: 'd', label: 'pip activate .venv' },
                ],
                exerciseCorrectOptionIds: ['b'],
                exerciseAcceptanceCriteria: [
                  'Selects source .venv/bin/activate for Unix/macOS',
                ],
                exerciseHints: ['Unix shells use `source` on `.venv/bin/activate`.'],
                exerciseExplanation:
                  'Unix/macOS uses `source .venv/bin/activate`; Windows uses `.venv\\Scripts\\activate`.',
                summary: 'Always isolate dependencies in `.venv`.',
                acceptanceCriteria: ['Activates .venv accurately'],
              },
            ],
            moduleAssessmentQuestions: [
              {
                type: 'multiple_choice',
                difficulty: 'foundational',
                prompt: 'Which module creates a standard Python 3 virtual environment?',
                options: [
                  { id: 'a', text: 'venv' },
                  { id: 'b', text: 'pip' },
                ],
                correctOptionIds: ['a'],
                expectedCriteria: ['Selects venv'],
                rubric: 'Deterministic.',
                maxPoints: 50,
              },
              {
                type: 'practical_task',
                difficulty: 'applied',
                prompt: 'Describe how to recreate an environment from requirements.txt.',
                options: [],
                correctOptionIds: [],
                expectedCriteria: ['Create venv, activate, pip install -r requirements.txt'],
                rubric: 'Check steps.',
                maxPoints: 50,
              },
            ],
          }),
        };
      },
    },
  };

  const generated = await generateStructuredCurriculum({
    userId: 'u-test',
    rawGoalPrompt: 'Learn Python async AI engineering',
    diagnosticProfile: {
      subject: 'Python AI Engineering',
      learningObjective: 'Build async AI services',
      currentExperience: 'Beginner',
      desiredProficiency: 'Production',
      existingKnowledge: ['Basic Python'],
      practicalOutcomes: ['Build async APIs'],
      preferredApproach: 'hands_on_first',
      weeklyHours: 6,
    },
    client: mockAi as never,
  });

  const lessons = generated.learningPath.milestones[0].modules[0].lessons;
  assert.equal(lessons.length, 2);

  // Lesson 1: venv -> multiple_choice with 4 options, zero starterCode
  const les1Ex = lessons[0].exercises[0];
  assert.equal(les1Ex.interactionType, 'multiple_choice');
  assert.equal(les1Ex.options?.length, 4);
  assert.equal(les1Ex.starterCode, undefined);

  // Lesson 2: unexpanded outline placeholder -> planned code_editor, zero fake `async def using(data):` starterCode!
  const les2Ex = lessons[1].exercises[0];
  assert.equal(lessons[1].generatedByModel, 'outline_pending_expansion');
  assert.equal(les2Ex.interactionType, 'code_editor');
  assert.equal(
    les2Ex.starterCode,
    undefined,
    'Unexpanded outline placeholders must never have synthesized def apply_* / async def using(data) stubs'
  );
});

test('repairStarterCode mechanically appends pass to comment-only Python class/def TODO skeletons while still rejecting genuine syntax errors', () => {
  const pydanticCommentOnly = [
    'from pydantic import BaseModel, Field',
    '',
    'class InferenceRequest(BaseModel):',
    '    # TODO: Add prompt: str field',
    '    # TODO: Add max_tokens: int = Field(128, ge=1, le=1024)',
  ].join('\n');

  const repaired = repairStarterCode(pydanticCommentOnly, 'python');
  assert.match(repaired, /\n    pass(?:\n|$)/);
  const syntaxOk = validateStarterCodeSyntax(repaired, 'python');
  assert.equal(syntaxOk.valid, true, `Repaired class skeleton must parse: ${syntaxOk.errors.join('; ')}`);

  // Genuine syntax errors MUST still be rejected (unclosed string, empty header with no body, missing colon)
  const unclosedString = 'def greet() -> str:\n    return "unterminated\n';
  assert.equal(validateStarterCodeSyntax(repairStarterCode(unclosedString, 'python'), 'python').valid, false);

  const emptyDefNoComments = 'def broken():\n';
  assert.equal(validateStarterCodeSyntax(repairStarterCode(emptyDefNoComments, 'python'), 'python').valid, false);

  const missingColon = 'class Broken(BaseModel)\n    pass\n';
  assert.equal(validateStarterCodeSyntax(repairStarterCode(missingColon, 'python'), 'python').valid, false);
});

test('Python sandbox runner executes async def test_* and transitive if __name__ == "__main__": asyncio.run(main()) harnesses', async () => {
  const validLearnerCode = [
    'import asyncio',
    'async def fetch(url: str) -> str:',
    '    await asyncio.sleep(0.01)',
    '    return f"data from {url}"',
    'async def fetch_all(urls: list[str]) -> list[str]:',
    '    return await asyncio.gather(*(fetch(u) for u in urls))',
  ].join('\n');

  // Pattern A: exact pattern produced by live LLM (async helpers invoked via if __name__ == "__main__": asyncio.run(main()))
  const mainAsyncHarness = [
    'import asyncio',
    'from solution import fetch_all',
    'async def _test_two():',
    '    res = await fetch_all(["a", "b"])',
    '    assert res == ["data from a", "data from b"]',
    'async def main():',
    '    await _test_two()',
    'if __name__ == "__main__":',
    '    asyncio.run(main())',
  ].join('\n');

  const mainRes = await executePracticeCodeInSandbox({
    submissionId: 'sub-async-main-ok',
    language: 'python',
    learnerCode: validLearnerCode,
    harnessCode: mainAsyncHarness,
    allowDevSubprocessInTest: true,
  });
  if (mainRes.status !== 'unavailable_runtime') {
    assert.equal(mainRes.passed, true, `Expected async main harness to pass, got: ${mainRes.status} ${mainRes.stderr}`);
    assert.ok(mainRes.totalTests >= 1 && mainRes.passedTests === mainRes.totalTests);
  }

  // Pattern B: async def test_* functions must actually be awaited (so broken solution fails!)
  const asyncDefTestHarness = [
    'from solution import fetch_all',
    'async def test_preserves_order():',
    '    res = await fetch_all(["x", "y"])',
    '    assert res == ["data from x", "data from y"]',
  ].join('\n');

  const asyncPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-async-def-ok',
    language: 'python',
    learnerCode: validLearnerCode,
    harnessCode: asyncDefTestHarness,
    allowDevSubprocessInTest: true,
  });
  if (asyncPass.status !== 'unavailable_runtime') {
    assert.equal(asyncPass.passed, true, `Expected async def test_ to pass: ${asyncPass.stderr}`);
    assert.equal(asyncPass.passedTests, 1);
  }

  const brokenLearnerCode = 'async def fetch_all(urls: list[str]) -> list[str]:\n    return []\n';
  const asyncFail = await executePracticeCodeInSandbox({
    submissionId: 'sub-async-def-fail',
    language: 'python',
    learnerCode: brokenLearnerCode,
    harnessCode: asyncDefTestHarness,
    allowDevSubprocessInTest: true,
  });
  if (asyncFail.status !== 'unavailable_runtime') {
    assert.equal(asyncFail.passed, false, 'Broken async learner code must fail async def test_ assertions');
    assert.equal(asyncFail.passedTests, 0);
    assert.equal(asyncFail.totalTests, 1);
  }
});

test('validateGeneratedChallenge catches incorrect answer keys, unsuitable runtimes, inconsistent hints, and Docker CLI prefers terminal_command', () => {
  // Docker CLI classification now recommends terminal_command
  const dockerProfile = classifyLessonObjectiveForChallenge({
    subject: 'Docker & Containers',
    lessonTitle: 'Build, Tag, and Run a Docker Container via CLI',
    lessonFormat: 'coding_and_debugging',
    objectives: ['Build a container image with docker build -t and run it with docker run.'],
    exampleLanguages: ['bash'],
  });
  assert.equal(dockerProfile.recommendedInteractionType, 'terminal_command');
  assert.equal(dockerProfile.forbidCodeEditor, true);

  // Out-of-range MCQ answer key
  const badKeyMcq = validateGeneratedChallenge({
    interactionType: 'multiple_choice',
    title: 'HTTP Status Codes',
    prompt: 'Which status code means Not Found?',
    options: [
      { id: 'a', label: '200' },
      { id: 'b', label: '404' },
      { id: 'c', label: '500' },
    ],
    correctOptionIds: ['z'],
    acceptanceCriteria: ['Selects 404'],
    hints: ['Client errors start with 4xx.'],
  });
  assert.equal(badKeyMcq.valid, false);
  assert.match(badKeyMcq.errors.join(' '), /does not match any option id/i);

  // Duplicate/mismatched sequence answer key
  const badSeq = validateGeneratedChallenge({
    interactionType: 'sequence',
    title: 'Order Steps',
    prompt: 'Put steps in order.',
    sequenceItems: [
      { id: 's1', label: 'Step 1' },
      { id: 's2', label: 'Step 2' },
      { id: 's3', label: 'Step 3' },
    ],
    correctSequenceIds: ['s1', 's1', 's3'],
    acceptanceCriteria: ['Orders all steps'],
    hints: ['Start with step 1.'],
  });
  assert.equal(badSeq.valid, false);
  assert.match(badSeq.errors.join(' '), /exact permutation/i);

  // Unsuitable runtimeRequirements attached to MCQ or terminal_command
  const runtimeOnTerminal = validateGeneratedChallenge({
    interactionType: 'terminal_command',
    title: 'Run Docker Build',
    prompt: 'Build and tag myapp:1.0 from current directory.',
    acceptedCommands: ['docker build -t myapp:1.0 .'],
    runtimeRequirements: { language: 'python', executionMode: 'sandbox' },
    acceptanceCriteria: ['Uses docker build -t'],
    hints: ['Use the -t flag for tag.'],
  });
  assert.equal(runtimeOnTerminal.valid, false);
  assert.match(runtimeOnTerminal.errors.join(' '), /runtimeRequirements/i);

  // Inconsistent hints (MCQ option hint on code_editor; generic filler hint; function hint on terminal)
  const inconsistentHints = validateGeneratedChallenge({
    interactionType: 'terminal_command',
    title: 'Activate venv',
    prompt: 'Enter the Unix venv activation command.',
    acceptedCommands: ['source .venv/bin/activate'],
    acceptanceCriteria: ['Activates venv'],
    hints: [
      'Check the return type of your function carefully.',
      'Solution meets all functional and validation requirements',
    ],
  });
  assert.equal(inconsistentHints.valid, false);
  assert.ok(inconsistentHints.errors.length >= 2);
});

test('enrichLessonContent strips null optional fields from OpenAI-compatible payloads and rejects Python codeExamples on non-programming subjects with bounded recovery', async () => {
  let structuredAttempts = 0;
  const mockAi = {
    models: {
      generateContent: async (req: { config?: { tools?: unknown[] } }) => {
        if (req?.config?.tools) {
          return { candidates: [] };
        }
        structuredAttempts++;
        const isFirstAttempt = structuredAttempts === 1;
        return {
          text: JSON.stringify({
            motivation: 'Bayes theorem updates prior belief with observed evidence.',
            problemSolved: 'Prevents base-rate fallacy when interpreting noisy test results.',
            relationToPrevious: 'Builds on conditional probability rules.',
            conceptualExplanation: '### Bayes Formula\nP(A|B) = P(B|A) * P(A) / P(B).',
            internalMechanics: '1. Multiply likelihood by prior. 2. Divide by total evidence probability.',
            whenToUse: 'Whenever interpreting diagnostic or classification signals with low base rates.',
            commonMistakes: ['Confusing P(A|B) with P(B|A).'],
            practicalApplications: ['Medical diagnostics and spam detection.'],
            tradeoffsAndAlternatives: [
              {
                approach: 'Frequency tree',
                pros: 'Intuitive counts',
                cons: 'Verbose for multi-stage updates',
                whenToUse: 'Quick sanity checks',
              },
            ],
            diagram: {
              title: 'Bayesian Update',
              nodes: [
                { id: 'n1', label: 'Prior', role: 'Base rate' },
                { id: 'n2', label: 'Posterior', role: 'Updated belief' },
              ],
              edges: [{ from: 'n1', to: 'n2', label: 'likelihood ratio' }],
            },
            codeExamples: [
              {
                title: 'Worked Bayes Calculation',
                // Attempt 1 erroneously uses "python" on a Mathematics lesson; Attempt 2 fixes to "markdown"
                language: isFirstAttempt ? 'python' : 'markdown',
                code: 'P(Fault|Alarm) = (0.95 * 0.02) / (0.95 * 0.02 + 0.10 * 0.98) = 0.1624',
                explanation: 'Computes the exact posterior probability step by step.',
                engineeringContext: 'Diagnostic anomaly scoring.',
              },
            ],
            practicalDemonstration: 'Work through a 2% base rate example.',
            exercises: [
              {
                title: 'Compute Posterior Probability',
                type: 'independent',
                interactionType: 'numerical',
                prompt: 'Given prior 0.02, sensitivity 0.95, and false positive rate 0.10, compute P(Fault|Alarm) as a percentage.',
                starterCode: '',
                language: '',
                // Simulate OpenAI-compatible provider sending explicit null for unused optional fields
                options: null,
                correctOptionIds: null,
                acceptedCommands: null,
                sequenceItems: null,
                correctSequenceIds: null,
                scenarioContext: null,
                expectedNumericValue: 16.24,
                numericTolerance: 0.1,
                numericUnit: '%',
                calculationExpression: '(0.95 * 0.02) / (0.95 * 0.02 + 0.10 * 0.98) * 100',
                roundingInstruction: 'Round to 2 decimal places',
                explanation: '0.019 / (0.019 + 0.098) = 16.24%.',
                acceptanceCriteria: ['Computes posterior probability within ±0.1% of 16.24%.'],
                hints: ['Compute P(Alarm) = 0.95*0.02 + 0.10*0.98 first.'],
              },
            ],
            summary: 'Always combine base rates with test sensitivity and false positive rates.',
            acceptanceCriteria: ['Accurately computes posterior probability via Bayes theorem.'],
          }),
        };
      },
    },
  };

  const result = await enrichLessonContent({
    learningPath: {
      id: 'lp-math',
      title: 'Probability & Statistics',
      subject: 'Mathematics',
      overallObjective: 'Apply Bayes theorem accurately',
      startingProficiency: 'Beginner',
      desiredProficiency: 'Applied',
      status: 'active',
      createdAt: '2026-12-16T00:00:00Z',
      updatedAt: '2026-12-16T00:00:00Z',
      suggestedDurationWeeks: 2,
      prerequisites: [],
      completionCriteria: [],
      milestones: [],
      projects: [],
    } as unknown as LearningPath,
    module: {
      id: 'm-math',
      title: 'Conditional Probability',
      rationale: 'Core probabilistic inference',
      estimatedMinutes: 30,
      format: 'conceptual_and_mathematical',
      lessons: [],
    } as unknown as Module,
    lesson: {
      id: 'l-math',
      moduleId: 'm-math',
      title: "Calculating Conditional Probability with Bayes' Theorem",
      format: 'conceptual_and_mathematical',
      estimatedMinutes: 15,
      status: 'not_started',
      objectives: [
        {
          id: 'o1',
          statement: "Calculate posterior probability using Bayes' theorem.",
          measurableCriteria: 'Computes exact posterior within tolerance.',
        },
      ],
      prerequisites: [],
      motivation: '',
      problemSolved: '',
      relationToPrevious: '',
      conceptualExplanation: '',
      internalMechanics: '',
      whenToUse: '',
      commonMistakes: [],
      practicalApplications: [],
      tradeoffsAndAlternatives: [],
      codeExamples: [],
      practicalDemonstration: '',
      exercises: [],
      summary: '',
      acceptanceCriteria: [],
      resources: [],
    } as unknown as Lesson,
    client: mockAi as never,
  });

  assert.equal(structuredAttempts, 2, 'Should reject python codeExample on Attempt 1 and recover on Attempt 2');
  assert.equal(result.codeExamples[0].language, 'markdown');
  assert.equal(result.exercises[0].interactionType, 'numerical');
  assert.equal(result.exercises[0].expectedNumericValue, 16.24);
  assert.equal(result.exercises[0].numericTolerance, 0.1);
});

test('enrichLessonContent handles multiline FastAPI query-param starterCode and normalizes client.get expectedExamples', async () => {
  const multilineStarter = [
    'from fastapi import FastAPI, Query',
    '',
    'app = FastAPI()',
    '',
    '@app.get("/items")',
    'def read_items(',
    '    q: str = Query(..., min_length=3),',
    '    limit: int = Query(10, ge=1, le=50),',
    ') -> dict:',
    '    # TODO: Return {"q": q, "limit": limit}',
    '    pass',
  ].join('\n');

  const referenceSolution = [
    'from fastapi import FastAPI, Query',
    '',
    'app = FastAPI()',
    '',
    '@app.get("/items")',
    'def read_items(',
    '    q: str = Query(..., min_length=3),',
    '    limit: int = Query(10, ge=1, le=50),',
    ') -> dict:',
    '    return {"q": q, "limit": limit}',
  ].join('\n');

  const sandboxTestCode = [
    'from fastapi.testclient import TestClient',
    'from solution import app',
    '',
    'def test_query_params():',
    '    client = TestClient(app)',
    '    resp = client.get("/items?q=abc&limit=5")',
    '    assert resp.status_code == 200',
    '    assert resp.json() == {"q": "abc", "limit": 5}',
    '',
    'def test_min_length_validation():',
    '    client = TestClient(app)',
    '    resp = client.get("/items?q=ab&limit=5")',
    '    assert resp.status_code == 422',
  ].join('\n');

  const mockAi = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          motivation: 'Query parameters filter and paginate FastAPI endpoints safely.',
          problemSolved: 'Prevents unvalidated filter strings from breaking backend handlers.',
          relationToPrevious: 'Builds on Pydantic request modeling.',
          conceptualExplanation: '### Query Params\nUse `Query(...)` to declare constraints.',
          internalMechanics: '1. FastAPI parses query string.\n2. Validates types and bounds.\n3. Calls route handler.',
          whenToUse: 'Use query parameters for filtering, sorting, and pagination.',
          commonMistakes: ['Forgetting min_length validation on string params.'],
          practicalApplications: ['Search and pagination endpoints.'],
          tradeoffsAndAlternatives: [
            {
              approach: 'Query vs path params',
              pros: 'Optional filters work cleanly',
              cons: 'Not ideal for large payloads',
              whenToUse: 'GET search endpoints',
            },
          ],
          diagram: {
            title: 'Query Param Flow',
            nodes: [
              { id: 'n1', label: 'Request', role: 'GET /items?q=abc&limit=5' },
              { id: 'n2', label: 'Validator', role: 'Validates q and limit' },
              { id: 'n3', label: 'Handler', role: 'Returns JSON dict' },
            ],
            edges: [
              { from: 'n1', to: 'n2', label: 'Parse' },
              { from: 'n2', to: 'n3', label: 'Pass params' },
            ],
          },
          codeExamples: [
            {
              title: 'Basic query param',
              language: 'python',
              code: '@app.get("/items")\ndef read_items(q: str = Query(..., min_length=3)):\n    return {"q": q}',
              explanation: 'Validates minimum query length.',
              engineeringContext: 'FastAPI',
            },
          ],
          practicalDemonstration: 'Call GET /items?q=abc&limit=5 and inspect JSON.',
          exercises: [
            {
              title: 'Handle query params',
              type: 'guided',
              interactionType: 'code_editor',
              prompt: 'Implement GET /items accepting required query param q (min_length=3) and limit (default 10, 1..50).',
              starterCode: multilineStarter,
              language: 'python',
              targetSignature: 'def read_items(q: str, limit: int = 10) -> dict',
              expectedExamples: [
                { input: 'client.get("/items?q=abc&limit=5")', output: '{"q": "abc", "limit": 5}' },
                { input: 'client.get("/items?q=ab&limit=5")', output: '422' },
              ],
              acceptanceCriteria: [
                'Returns {"q": q, "limit": limit} for valid query params',
                'Rejects q shorter than 3 chars with HTTP 422',
              ],
              hints: ['Use Query(..., min_length=3) for q.', 'Return a dict with keys "q" and "limit".'],
              referenceSolution,
              sandboxTestCode,
            },
          ],
          summary: 'FastAPI validates query parameters automatically via Query().',
          acceptanceCriteria: ['Validates query params and returns expected JSON.'],
        }),
      }),
    },
  };

  const result = await enrichLessonContent({
    learningPath: {
      id: 'path-qp',
      title: 'Applied AI Engineering',
      subject: 'FastAPI',
      startingProficiency: 'Beginner',
      desiredProficiency: 'Production',
    } as LearningPath,
    module: {
      id: 'mod-qp',
      title: 'FastAPI Quickstart',
      rationale: 'Build validated endpoints',
    } as Module,
    lesson: {
      id: 'les-qp',
      moduleId: 'mod-qp',
      title: 'Handle query params',
      format: 'coding_and_debugging',
      estimatedMinutes: 10,
      objectives: [
        {
          id: 'o1',
          statement: 'Implement a FastAPI GET endpoint that validates query parameters.',
          measurableCriteria: 'Returns JSON and enforces min_length/bounds.',
        },
      ],
      prerequisites: [],
      exercises: [],
    } as unknown as Lesson,
    client: mockAi as never,
  });

  assert.equal(result.exercises[0].expectedExamples?.[0]?.input, 'GET /items?q=abc&limit=5');
  assert.equal(result.exercises[0].expectedExamples?.[1]?.input, 'GET /items?q=ab&limit=5');

  // Other undeclared test variables (like response.status_code) remain strictly rejected
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'code_editor',
      title: 'Handle query params',
      prompt: 'Implement GET /items.',
      starterCode: multilineStarter,
      language: 'python',
      expectedExamples: [{ input: 'response.status_code', output: '200' }],
      acceptanceCriteria: ['Returns 200'],
      hints: ['Use FastAPI.'],
      referenceSolution,
      sandboxTestCode,
    }).valid,
    false
  );
});
