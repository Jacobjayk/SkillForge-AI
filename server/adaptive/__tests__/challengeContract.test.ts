import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAndNormalizeChallengeTask,
  repairStarterCode,
  validateAndPrepareStarterCode,
  validateStarterCodeSyntax,
} from '../challengeContract';
import { synthesizeGuidedStarterCode } from '../starterCodeScaffold';
import {
  buildPracticeExerciseFromLessonExercise,
  sanitizeExerciseForLearner,
} from '../practiceSelector';
import { selectAdaptivePractice } from '../practiceSelector';
import { buildAdaptivePracticeContext } from '../practiceContextBuilder';
import { createSeedState } from '../../data/seedData';
import type { Lesson } from '../../../shared/types';
import { splitStructuredCriteria } from '../../../shared/challengeUtils';

test('splitStructuredCriteria splits inline hyphen chains without breaking quoted text or hyphenated tokens', () => {
  const input = [
    'The code runs without errors and returns valid JSON. - The timestamp string matches ISO-8601 format like "2026-01-01 - UTC". - The endpoint uses async def.',
  ];
  const split = splitStructuredCriteria(input);
  assert.deepEqual(split, [
    'The code runs without errors and returns valid JSON.',
    'The timestamp string matches ISO-8601 format like "2026-01-01 - UTC".',
    'The endpoint uses async def.',
  ]);
});

test('extractAndNormalizeChallengeTask repairs dangling prepositions before inline Starter Code and extracts code cleanly', () => {
  const rawPrompt =
    "Implement the '/health' route in the provided Starter Code: from fastapi import FastAPI\\n\\napp = FastAPI()\\n@app.get('/health')\\nasync def health():\\n    pass";
  const normalized = extractAndNormalizeChallengeTask({
    prompt: rawPrompt,
    acceptanceCriteria: [
      'Returns status ok. - Includes UTC timestamp. - Runs as async.',
    ],
    language: 'python',
  });

  assert.equal(
    normalized.prompt,
    "Implement the '/health' route in the provided starter code."
  );
  assert.ok(!normalized.prompt.includes('from fastapi import FastAPI'));
  assert.ok(normalized.starterCode?.includes('async def health():'));
  assert.deepEqual(normalized.instructions, [
    'Returns status ok.',
    'Includes UTC timestamp.',
    'Runs as async.',
  ]);
  assert.equal(
    normalized.targetSignature,
    "@app.get('/health')\nasync def health()"
  );
});

test('extractAndNormalizeChallengeTask extracts fenced multiline starter code while preserving full task instructions', () => {
  const rawPrompt = [
    'Update the FastAPI route below to return status and UTC timestamp.',
    'Starter Code:',
    '```python',
    'from fastapi import FastAPI',
    '',
    'app = FastAPI()',
    '',
    '@app.get("/health")',
    'async def health():',
    '    # TODO: Return {"status": "ok"}',
    '    pass',
    '```',
  ].join('\n');

  const normalized = extractAndNormalizeChallengeTask({
    prompt: rawPrompt,
    language: 'python',
    expectedExamples: [
      { input: 'GET /health', output: '{"status": "ok", "timestamp": "..."}' },
    ],
  });

  assert.equal(
    normalized.prompt,
    'Update the FastAPI route below to return status and UTC timestamp.'
  );
  assert.ok(normalized.starterCode?.includes('# TODO: Return {"status": "ok"}'));
  assert.equal(normalized.todoLocations.length, 1);
  assert.equal(normalized.visibleChecks[0]?.input, 'GET /health');
  assert.deepEqual(normalized.runtimeRequirements, {
    language: 'python',
    packages: ['fastapi'],
    executionMode: 'sandbox',
  });
});

test('extractAndNormalizeChallengeTask preserves prose containing the words "Starter Code" when no code block follows', () => {
  const rawPrompt =
    'Keep the class name in the Starter Code unchanged and make sure GetAuthorInfo returns formatted author details.';
  const normalized = extractAndNormalizeChallengeTask({
    prompt: rawPrompt,
    starterCode: 'def get_author_info(cls):\n    pass',
    language: 'python',
  });

  assert.equal(normalized.prompt, rawPrompt);
  assert.equal(normalized.starterCode, 'def get_author_info(cls):\n    pass');
});

test('validateStarterCodeSyntax rejects uncommented rubric bullets inside Python function body and repairStarterCode fixes them safely', () => {
  const brokenPython = [
    'from fastapi import FastAPI',
    'app = FastAPI()',
    '',
    '@app.get("/health")',
    'async def health():',
    '    # TODO (Step 1/2): The code runs without errors.',
    '- The timestamp string matches ISO-8601 format.',
    '- The function is defined as async.',
    '    pass',
  ].join('\n');

  const brokenCheck = validateStarterCodeSyntax(brokenPython, 'python');
  assert.equal(brokenCheck.valid, false);
  assert.ok(
    brokenCheck.errors.some((e) => e.includes('uncommented bullet prose'))
  );

  const repaired = repairStarterCode(brokenPython, 'python');
  const repairedCheck = validateStarterCodeSyntax(repaired, 'python');
  assert.equal(repairedCheck.valid, true, repairedCheck.errors.join('; '));
});

test('validateStarterCodeSyntax catches JavaScript and TypeScript syntax errors using esbuild parser', () => {
  assert.equal(
    validateStarterCodeSyntax(
      'export function add(a: number, b: number): number { return a + b; }',
      'typescript'
    ).valid,
    true
  );

  const brokenTs = validateStarterCodeSyntax(
    'export function add(a: number { return a; }',
    'typescript'
  );
  assert.equal(brokenTs.valid, false);
  assert.ok(brokenTs.errors.length > 0);
});

test('synthesizeGuidedStarterCode for FastAPI /health is lesson-specific without unused boilerplate imports', () => {
  const code = synthesizeGuidedStarterCode({
    language: 'python',
    title: 'Create a FastAPI Health Endpoint',
    prompt:
      "Implement the '/health' route returning status ok and an async UTC timestamp.",
    instructions: [
      'Returns status ok and UTC ISO-8601 timestamp. - Uses async def decorated with @app.get("/health").',
    ],
    lessonTitle: 'Initialize FastAPI App & Health Endpoint',
  });

  assert.match(code, /@app\.get\("\/health"\)/);
  assert.match(code, /async def health\(\):/);
  assert.ok(!code.includes('HTTPException'));
  assert.ok(!code.includes('BaseModel'));
  assert.ok(!code.includes('async def status'));
  assert.ok(!code.includes('Edge cases cleanly'));
  assert.equal(validateStarterCodeSyntax(code, 'python').valid, true);
});

test('validateAndPrepareStarterCode preserves meaningful author starterCode when valid', () => {
  const meaningfulStarter = [
    'import sys',
    '',
    'def get_python_version() -> str:',
    '    # TODO: Return major.minor version like "Python 3.11"',
    '    pass',
  ].join('\n');

  const res = validateAndPrepareStarterCode({
    language: 'python',
    starterCode: meaningfulStarter,
    title: 'Implement get_python_version',
    prompt: 'Return Python version',
  });

  assert.equal(res.ok, true);
  assert.equal(res.usedFallback, false);
  assert.equal(res.code, meaningfulStarter);
});

test('legacy Lesson without targetSignature/expectedExamples/starterCode builds valid PracticeExerciseFull and safe PracticeExercisePublic', () => {
  const seed = createSeedState();
  const lp = seed.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const legacyLesson: Lesson = {
    id: 'les-legacy-1',
    moduleId: mod.id,
    orderIndex: 1,
    title: 'Create a Health Check Route',
    estimatedMinutes: 10,
    format: 'coding_and_debugging',
    objectives: [
      {
        id: 'obj-1',
        statement: 'Expose /health in FastAPI.',
        measurableCriteria: 'Returns 200 JSON',
      },
    ],
    prerequisites: [],
    motivation: 'Checks service readiness.',
    conceptualExplanation: 'FastAPI maps routes with decorators.',
    internalMechanics: 'Decorators bind path handlers.',
    whenToUse: 'Always on backend services.',
    commonMistakes: [],
    practicalApplications: [],
    tradeoffsAndAlternatives: [],
    codeExamples: [
      {
        id: 'ex-1',
        title: 'App route',
        language: 'python',
        code: 'from fastapi import FastAPI\napp = FastAPI()',
        explanation: 'Creates app',
        engineeringContext: 'API',
      },
    ],
    practicalDemonstration: 'Run uvicorn',
    exercises: [
      {
        id: 'exe-legacy-1',
        lessonId: 'les-legacy-1',
        title: 'Create a FastAPI Health Endpoint',
        type: 'guided',
        prompt: "Implement the '/health' route in the provided Starter Code: ",
        acceptanceCriteria: [
          'The code runs without errors. - Returns status ok as JSON.',
        ],
        hints: ['Use @app.get("/health")'],
        verificationMode: 'sandbox_execution',
        referenceSolution: 'SECRET_LEGACY_REF_SOLUTION',
        sandboxTestCode: 'SECRET_LEGACY_TEST_CODE',
      },
    ],
    summary: 'Health route complete.',
    resources: [],
    acceptanceCriteria: ['Returns 200 JSON'],
    generatedByModel: 'legacy-model',
    generatedAt: '2026-01-01T00:00:00.000Z',
  };

  mod.lessons = [legacyLesson];

  const practiceContext = buildAdaptivePracticeContext(
    {
      ...seed,
      practiceSessions: [],
      adaptiveAssessmentSessions: [],
      retentionRevisionSessions: [],
      recommendations: [],
      storageNotice: { engine: 'file', postgresqlReady: false, message: 'test' },
    },
    {
      userId: seed.user.id,
      learningPathId: lp.id,
      moduleId: mod.id,
      lessonId: 'les-legacy-1',
      competencyId: mod.competencyIds[0],
      practiceSessions: [],
    }
  );
  const decision = selectAdaptivePractice(practiceContext);
  const full = buildPracticeExerciseFromLessonExercise({
    lesson: legacyLesson,
    exercise: legacyLesson.exercises[0],
    context: practiceContext,
    decision,
    nowIso: '2026-12-01T00:00:00.000Z',
  });

  assert.equal(full.format, 'code_writing');
  assert.ok(full.starterCode && /def health\(\):/.test(full.starterCode));
  assert.equal(validateStarterCodeSyntax(full.starterCode!, 'python').valid, true);
  assert.equal(full.instructions.length, 2);

  const pub = sanitizeExerciseForLearner(full, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  });
  assert.ok(pub);
  const serialized = JSON.stringify(pub);
  assert.ok(!serialized.includes('SECRET_LEGACY_REF_SOLUTION'));
  assert.ok(!serialized.includes('SECRET_LEGACY_TEST_CODE'));
});

test('validateStarterCodeSyntax distinguishes parser syntax checks (esbuild / optional CPython AST) from structural checks with explicit limitations', () => {
  const tsCheck = validateStarterCodeSyntax(
    'export function ping(): string { return "pong"; }',
    'typescript'
  );
  assert.equal(tsCheck.valid, true);
  assert.equal(tsCheck.validationKind, 'syntax');
  assert.equal(tsCheck.validatorTool, 'esbuild');

  // Python when AST interpreter unavailable reports structural kind + limitation honestly
  const pyStructural = validateStarterCodeSyntax(
    'def ping():\n    return "pong"',
    'python',
    { pythonAstCheck: () => ({ available: false }) }
  );
  assert.equal(pyStructural.valid, true);
  assert.equal(pyStructural.validationKind, 'structural');
  assert.ok(pyStructural.limitation?.includes('structural'));

  // Python when CPython AST parser is available upgrades to real syntax validation
  const pyAst = validateStarterCodeSyntax(
    'def ping():\n    return "pong"',
    'python',
    { pythonAstCheck: () => ({ available: true, valid: true }) }
  );
  assert.equal(pyAst.valid, true);
  assert.equal(pyAst.validationKind, 'syntax');
  assert.equal(pyAst.validatorTool, 'python-ast');

  // Go and C# report structural limitation honestly
  const goCheck = validateStarterCodeSyntax(
    'package main\nfunc main() {\n}',
    'go'
  );
  assert.equal(goCheck.valid, true);
  assert.equal(goCheck.validationKind, 'structural');
  assert.ok(goCheck.limitation?.includes('Go'));

  const csCheck = validateStarterCodeSyntax(
    'public class App {\n  public void Run() {\n  }\n}',
    'csharp'
  );
  assert.equal(csCheck.valid, true);
  assert.equal(csCheck.validationKind, 'structural');
  assert.ok(csCheck.limitation?.includes('.NET'));
});

test('validateStarterCodeSyntax catches malformed strings, comments, indentation, delimiters, declarations, and multiline TODOs', () => {
  const pythonAstOff = { pythonAstCheck: () => ({ available: false }) };

  // Unclosed string & docstring
  assert.equal(
    validateStarterCodeSyntax('def f():\n    return "unclosed', 'python', pythonAstOff).valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('"""unclosed docstring\ndef f():\n    pass', 'python', pythonAstOff).valid,
    false
  );

  // Mixed tabs/spaces & invalid indentation / unindent
  assert.equal(
    validateStarterCodeSyntax('def f():\n \tpass', 'python', pythonAstOff).valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('x = 1\n    y = 2', 'python', pythonAstOff).valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('def f():\n    if True:\n        x = 1\n  y = 2', 'python', pythonAstOff).valid,
    false
  );

  // Missing delimiter & invalid parameter list
  assert.equal(
    validateStarterCodeSyntax('def f(a b):\n    pass', 'python', pythonAstOff).valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('def f(a):\n    return (a + 1', 'python', pythonAstOff).valid,
    false
  );

  // Invalid declarations
  assert.equal(
    validateStarterCodeSyntax('def 123invalid():\n    pass', 'python', pythonAstOff).valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('async def :\n    pass', 'python', pythonAstOff).valid,
    false
  );

  // Multiline TODO continuation without # comment prefix
  assert.equal(
    validateStarterCodeSyntax(
      'def health():\n    # TODO (Step 1/1): Return JSON\n    and include UTC timestamp here\n    pass',
      'python',
      pythonAstOff
    ).valid,
    false
  );

  // JS/TS unclosed block comment & invalid declaration
  assert.equal(
    validateStarterCodeSyntax('/* unclosed comment\nexport function ok() {}', 'typescript').valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('export function 9bad() {}', 'javascript').valid,
    false
  );

  // Go/C# unclosed comment, invalid decl, multiline TODO without //
  assert.equal(
    validateStarterCodeSyntax('package main\n/* unclosed\nfunc main() {}', 'go').valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax('package main\nfunc () {}', 'go').valid,
    false
  );
  assert.equal(
    validateStarterCodeSyntax(
      'public class Demo {\n  // TODO: implement check\n  and validate user token\n}',
      'csharp'
    ).valid,
    false
  );
});

test('validateAndPrepareStarterCode does not return invalid code when allowFallbackScaffold is false', () => {
  const broken = validateAndPrepareStarterCode({
    language: 'python',
    starterCode: 'def 9broken(:\n    pass',
    title: 'Broken',
    prompt: 'Fix it',
    allowFallbackScaffold: false,
  });
  assert.equal(broken.ok, false);
  assert.ok(broken.errors.length > 0);
});

test('validateStarterCodeSyntax and repairStarterCode support multiline FastAPI Python headers', () => {
  const multilineWithPass = [
    'from fastapi import FastAPI, Query',
    '',
    'app = FastAPI()',
    '',
    '@app.get("/items")',
    'def read_items(',
    '    q: str = Query(..., min_length=3),',
    '    limit: int = Query(10, ge=1, le=50),',
    ') -> dict:',
    '    # TODO: return dict with q and limit',
    '    pass',
  ].join('\n');

  const check = validateStarterCodeSyntax(multilineWithPass, 'python', {
    pythonAstCheck: () => ({ available: false }),
  });
  assert.equal(check.valid, true, check.errors.join('; '));

  const multilineCommentOnly = [
    'from fastapi import FastAPI, Query',
    '',
    'app = FastAPI()',
    '',
    '@app.get("/items")',
    'def read_items(',
    '    q: str = Query(..., min_length=3),',
    '    limit: int = Query(10, ge=1, le=50),',
    ') -> dict:',
    '    # TODO: return dict with q and limit',
  ].join('\n');

  const repaired = repairStarterCode(multilineCommentOnly, 'python');
  assert.match(repaired, /\n    pass(?:\n|$)/);
  const repairedCheck = validateStarterCodeSyntax(repaired, 'python', {
    pythonAstCheck: () => ({ available: false }),
  });
  assert.equal(repairedCheck.valid, true, repairedCheck.errors.join('; '));
});
