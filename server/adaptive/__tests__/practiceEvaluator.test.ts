import test from 'node:test';
import assert from 'node:assert/strict';
import type { PracticeExerciseFull } from '../../../shared/types';
import {
  evaluateNumericalSubmission,
  evaluateObjectiveSubmission,
  evaluatePracticeSubmission,
  parseNumericSubmission,
} from '../practiceEvaluator';
import type { PracticeGeminiClientLike } from '../../ai/services/adaptivePracticeService';

function makeBaseExercise(
  overrides: Partial<PracticeExerciseFull> = {}
): PracticeExerciseFull {
  return {
    id: 'pex-eval-1',
    mode: 'application',
    difficulty: 'Intermediate',
    format: 'multiple_choice',
    title: 'Sample Evaluation Exercise',
    prompt: 'Choose or compute the right answer.',
    instructions: ['Provide your answer'],
    estimatedMinutes: 5,
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'C-01',
    targetCompetencyTitle: 'Core Concept',
    selectionRationale: 'Verification test',
    patternFingerprint: 'fp-1',
    hints: [
      {
        level: 1,
        assistanceLevel: 'small_hint',
        prompt: 'Hint 1 prompt',
        guidance: 'Hint 1 guidance',
      },
      {
        level: 2,
        assistanceLevel: 'substantial_assistance',
        prompt: 'Hint 2 prompt',
        guidance: 'Hint 2 guidance',
      },
    ],
    expectedAnswer: 'Expected answer',
    rubricCriteria: [
      {
        id: 'c1',
        description: 'Correct core result',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
    partialCreditGuidance: 'Partial credit applies to partially correct items.',
    referenceSolution: 'Reference solution text',
    explanation: 'Detailed explanation text',
    generatedByModel: 'gemini-3-flash-preview',
    generatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

test('evaluateObjectiveSubmission scores MCQ exactly and awards fair partial credit for multiple_select', () => {
  const mcq = makeBaseExercise({
    format: 'multiple_choice',
    options: [
      { id: 'A', label: 'Opt A' },
      { id: 'B', label: 'Opt B' },
      { id: 'C', label: 'Opt C' },
    ],
    correctOptionIds: ['B'],
  });

  const mcqRight = evaluateObjectiveSubmission({
    exercise: mcq,
    selectedOptionIds: ['B'],
  });
  assert.equal(mcqRight.outcome, 'correct');
  assert.equal(mcqRight.scorePercent, 100);
  assert.equal(mcqRight.passed, true);
  assert.equal(mcqRight.verificationMethod, 'deterministic');

  const mcqWrong = evaluateObjectiveSubmission({
    exercise: mcq,
    selectedOptionIds: ['A'],
  });
  assert.equal(mcqWrong.outcome, 'incorrect');
  assert.equal(mcqWrong.scorePercent, 0);
  assert.equal(mcqWrong.passed, false);

  const msq = makeBaseExercise({
    format: 'multiple_select',
    options: [
      { id: 'A', label: 'Opt A' },
      { id: 'B', label: 'Opt B' },
      { id: 'C', label: 'Opt C' },
      { id: 'D', label: 'Opt D' },
    ],
    correctOptionIds: ['A', 'C'],
  });

  const msqPartial = evaluateObjectiveSubmission({
    exercise: msq,
    selectedOptionIds: ['A'],
  });
  assert.equal(msqPartial.outcome, 'partially_correct');
  assert.equal(msqPartial.scorePercent, 50);
  assert.equal(msqPartial.passed, false);

  const msqWithDistractor = evaluateObjectiveSubmission({
    exercise: msq,
    selectedOptionIds: ['A', 'B'],
  });
  assert.equal(msqWithDistractor.outcome, 'partially_correct');
  assert.equal(msqWithDistractor.scorePercent, 25);
});

test('parseNumericSubmission and evaluateNumericalSubmission handle tolerance, near-miss partial credit, and unparseable ambiguous inputs', () => {
  assert.equal(parseNumericSubmission('42.5 ms'), 42.5);
  assert.equal(parseNumericSubmission('1,250.00'), 1250);
  assert.equal(parseNumericSubmission('-3.5e2'), -350);
  assert.equal(parseNumericSubmission('not a number'), null);

  const numEx = makeBaseExercise({
    format: 'numerical',
    expectedNumericValue: 100,
    numericTolerance: 0.5,
    numericUnit: 'ms',
  });

  const exact = evaluateNumericalSubmission({
    exercise: numEx,
    numericResponse: '100.3 ms',
  });
  assert.equal(exact.outcome, 'correct');
  assert.equal(exact.scorePercent, 100);
  assert.equal(exact.passed, true);
  assert.equal(exact.verificationMethod, 'numeric_tolerance');

  const nearMiss = evaluateNumericalSubmission({
    exercise: numEx,
    numericResponse: '103',
  });
  assert.equal(nearMiss.outcome, 'partially_correct');
  assert.equal(nearMiss.scorePercent, 60);
  assert.equal(nearMiss.passed, false);

  const farOff = evaluateNumericalSubmission({
    exercise: numEx,
    numericResponse: '250',
  });
  assert.equal(farOff.outcome, 'incorrect');
  assert.equal(farOff.scorePercent, 0);

  const unparseable = evaluateNumericalSubmission({
    exercise: numEx,
    numericResponse: 'approximately fifty',
  });
  assert.equal(unparseable.outcome, 'ambiguous');
  assert.equal(unparseable.passed, false);
  assert.ok(unparseable.uncertaintyNote);
});

test('evaluatePracticeSubmission executes real JavaScript code in the sandbox and blocks forbidden primitives', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  try {
    const jsEx = makeBaseExercise({
      format: 'code_writing',
      codeLanguage: 'javascript',
      starterCode: 'function clamp(v, min, max) { return v; }\nmodule.exports = { clamp };',
      sandboxTestCode: `
const assert = require('assert');
const { clamp } = require('./solution.js');
const tests = [
  { name: 'clamps below min', fn: () => assert.strictEqual(clamp(-5, 0, 10), 0) },
  { name: 'clamps above max', fn: () => assert.strictEqual(clamp(25, 0, 10), 10) },
  { name: 'keeps in-range', fn: () => assert.strictEqual(clamp(4, 0, 10), 4) },
];
`,
    });

    const passing = await evaluatePracticeSubmission({
      exercise: jsEx,
      submission: {
        codeResponse:
          'function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }\nmodule.exports = { clamp };',
      },
      subject: 'JavaScript Fundamentals',
      attemptId: 'att-js-pass',
    });

    assert.equal(passing.verificationMethod, 'sandbox_execution');
    assert.equal(passing.outcome, 'correct');
    assert.equal(passing.scorePercent, 100);
    assert.equal(passing.passed, true);
    assert.equal(passing.sandboxSummary?.executed, true);
    assert.equal(passing.sandboxSummary?.passedTests, 3);
    assert.equal(passing.sandboxSummary?.totalTests, 3);

    const failing = await evaluatePracticeSubmission({
      exercise: jsEx,
      submission: {
        codeResponse: 'function clamp(v, min, max) { return v; }\nmodule.exports = { clamp };',
      },
      subject: 'JavaScript Fundamentals',
      attemptId: 'att-js-fail',
    });
    assert.equal(failing.verificationMethod, 'sandbox_execution');
    assert.equal(failing.passed, false);
    assert.equal(failing.sandboxSummary?.passedTests, 1);
    assert.equal(failing.sandboxSummary?.totalTests, 3);

    const blocked = await evaluatePracticeSubmission({
      exercise: jsEx,
      submission: {
        codeResponse:
          "const cp = require('child_process'); module.exports = { clamp: () => 0 };",
      },
      subject: 'JavaScript Fundamentals',
      attemptId: 'att-js-blocked',
    });
    assert.equal(blocked.verificationMethod, 'sandbox_execution');
    assert.equal(blocked.passed, false);
    assert.equal(blocked.sandboxSummary?.status, 'security_blocked');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
  }
});

test('evaluatePracticeSubmission honestly falls back to ai_advisory_unexecuted when sandbox runtime is unavailable', async () => {
  const csharpEx = makeBaseExercise({
    format: 'debugging',
    codeLanguage: 'csharp',
    sandboxTestCode: '// harness',
  });

  const mockAi: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'correct',
          scorePercent: 85,
          feedbackSummary: 'The fix properly replaces Singleton capture with IServiceScopeFactory.',
          criterionResults: [
            {
              criterionId: 'c1',
              description: 'Correct core result',
              met: 'full',
              scorePercent: 85,
              feedback: 'Sound fix on static inspection.',
            },
          ],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Run unit tests locally with dotnet test.'],
        }),
      }),
    },
  };

  const res = await evaluatePracticeSubmission({
    exercise: csharpEx,
    submission: { codeResponse: 'public class Worker { /* fixed */ }' },
    subject: 'ASP.NET Core',
    attemptId: 'att-cs-unexec',
    client: mockAi,
    sandboxRunner: async () => ({
      id: 'exec-cs-unexec',
      submissionId: 'att-cs-unexec',
      language: 'csharp',
      status: 'unavailable_runtime',
      passed: false,
      totalTests: 0,
      passedTests: 0,
      durationMs: 0,
      timedOut: false,
      stdout: '',
      stderr: 'C# runtime is not installed in this container.',
      testResults: [],
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: false,
        timeoutMs: 5000,
        maxOutputBytes: 65536,
      },
      executedAt: '2026-04-01T10:00:00.000Z',
    }),
  });

  assert.equal(res.verificationMethod, 'ai_advisory_unexecuted');
  assert.equal(res.sandboxSummary?.executed, false);
  assert.equal(res.sandboxSummary?.status, 'unavailable_runtime');
  assert.ok(res.feedbackSummary.toLowerCase().includes('not executed'));
});

test('sandbox code evaluation propagates sanitized input/expected/actual and omits private harness lines', async () => {
  const secretToken = 'SECRET_PRIVATE_HARNESS_MARKER_991';
  const pyEx = makeBaseExercise({
    format: 'code_writing',
    codeLanguage: 'python',
    sandboxTestCode: `def check():\n    assert '${secretToken}' != ''\n`,
    rubricCriteria: [
      {
        id: 'c-code',
        description: 'Passes FastAPI tests',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
  });

  const res = await evaluatePracticeSubmission({
    exercise: pyEx,
    submission: { codeResponse: 'def greet(name: str):\n    return {"message": f"Hello, {name}!"}' },
    subject: 'FastAPI',
    attemptId: 'att-py-io',
    sandboxRunner: async () => ({
      id: 'exec-py-io',
      submissionId: 'att-py-io',
      language: 'python',
      status: 'passed',
      passed: true,
      totalTests: 2,
      passedTests: 2,
      durationMs: 42,
      timedOut: false,
      stdout: '',
      stderr: '',
      testResults: [
        {
          name: 'Greet Alice',
          passed: true,
          durationMs: 20,
          input: 'GET /greet/Alice',
          expected: '{"message": "Hello, Alice!"}',
          actual: '{"message": "Hello, Alice!"}',
        },
        {
          name: 'Private check',
          passed: true,
          durationMs: 22,
          input: `assert '${secretToken}' != ''`,
          expected: 'hidden expectation',
          actual: 'ok',
        },
      ],
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: false,
        timeoutMs: 5000,
        maxOutputBytes: 65536,
      },
      executedAt: '2026-04-01T10:00:00.000Z',
    }),
  });

  assert.equal(res.verificationMethod, 'sandbox_execution');
  assert.equal(res.criterionResults.length, 2);
  assert.equal(res.criterionResults[0].input, 'GET /greet/Alice');
  assert.equal(res.criterionResults[0].expected, '{"message": "Hello, Alice!"}');
  assert.equal(res.criterionResults[0].actual, '{"message": "Hello, Alice!"}');

  // Private harness line in testResults[1].input must be omitted rather than leaked
  assert.equal(res.criterionResults[1].input, undefined);
  assert.equal(res.criterionResults[1].expected, 'hidden expectation');
  assert.equal(res.criterionResults[1].actual, 'ok');
});

test('evaluatePracticeSubmission falls back to AI static review when private __harness__ itself fails syntax compilation with 0 tests run', async () => {
  const pyEx = makeBaseExercise({
    format: 'code_writing',
    codeLanguage: 'python',
    sandboxTestCode: 'import solution\\nassert 1 == 1',
    rubricCriteria: [
      {
        id: 'c-code',
        description: 'Defines GET /hello returning {"message": "Hello, World!"}',
        weight: 100,
        requiredForFullCredit: true,
      },
    ],
  });

  const mockAi: PracticeGeminiClientLike = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          outcome: 'correct',
          scorePercent: 100,
          feedbackSummary: 'Your /hello FastAPI route returns the expected JSON payload.',
          criterionResults: [
            {
              criterionId: 'c-code',
              description: 'Defines GET /hello returning {"message": "Hello, World!"}',
              met: 'full',
              scorePercent: 100,
              feedback: 'Route and dict return match requirements.',
            },
          ],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: ['Proceed to the next lesson.'],
        }),
      }),
    },
  };

  const res = await evaluatePracticeSubmission({
    exercise: pyEx,
    submission: {
      codeResponse: 'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/hello")\ndef hello():\n    return {"message": "Hello, World!"}',
    },
    subject: 'FastAPI',
    attemptId: 'att-broken-harness',
    client: mockAi,
    sandboxRunner: async () => ({
      id: 'exec-broken-harness',
      submissionId: 'att-broken-harness',
      language: 'python',
      status: 'compile_error',
      passed: false,
      totalTests: 0,
      passedTests: 0,
      durationMs: 12,
      timedOut: false,
      stdout: '',
      stderr: '  File "__harness__.py", line 12\n    import solution\\n\nSyntaxError: unexpected character after line continuation character',
      testResults: [],
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: false,
        timeoutMs: 5000,
        maxOutputBytes: 65536,
      },
      executedAt: '2026-04-01T10:00:00.000Z',
    }),
  });

  assert.equal(res.verificationMethod, 'ai_advisory_unexecuted');
  assert.equal(res.outcome, 'correct');
  assert.equal(res.sandboxSummary?.executed, false);
  assert.equal(res.sandboxSummary?.stderr, '');
});
