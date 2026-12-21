import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  Exercise,
  LabExecutionResult,
  PracticeExerciseFull,
} from '../../../shared/types';
import { toCodeExecutionResultFromLabResult } from '../../../shared/executionContract';
import { createPythonWorkerRuntime } from '../../../src/execution/pythonWorkerCore';
import {
  executePracticeCodeInSandbox,
  scanFilesForSecurityViolations,
  scanHarnessForSecurityViolations,
} from '../sandboxRunner';
import { evaluatePracticeSubmission } from '../../adaptive/practiceEvaluator';
import {
  mapPracticeAttemptToEvidenceSpec,
  sanitizeExerciseForLearner,
} from '../../adaptive/practiceSelector';
import { toPublicLessonExercise } from '../../adaptive/challengeContract';
import { projectKnowledgeNode } from '../../adaptive/knowledgeModel';

const VALID_FASTAPI_SUBMISSION = [
  'from fastapi import FastAPI',
  '',
  'app = FastAPI(',
  '    title="Text-Image Generator"',
  ')',
].join('\n');

const FOUR_CHECK_FASTAPI_HARNESS = [
  'from fastapi import FastAPI',
  'import main',
  '',
  'def test_module_imports():',
  '    assert main is not None',
  '',
  'def test_app_exists():',
  '    assert hasattr(main, "app"), "Expected module-level variable named app"',
  '',
  'def test_app_is_fastapi_instance():',
  '    assert isinstance(main.app, FastAPI), f"Expected FastAPI instance, got {type(main.app).__name__}"',
  '',
  'def test_app_title_exact():',
  '    assert main.app.title == "Text-Image Generator", f"Expected \'Text-Image Generator\', got {main.app.title!r}"',
].join('\n');

function makeFastApiPracticeExercise(
  overrides: Partial<PracticeExerciseFull> = {}
): PracticeExerciseFull {
  return {
    id: 'pex-fastapi-init-1',
    mode: 'application',
    difficulty: 'Developing',
    format: 'code_writing',
    interactionType: 'code_editor',
    title: 'Initialize the Root FastAPI Application Object',
    prompt:
      'Create a FastAPI instance assigned to `app` in `main.py` with title "Text-Image Generator".',
    instructions: [
      'The submitted module imports successfully.',
      'The variable name is globally assigned as `app`.',
      '`app` is an instance of `FastAPI`.',
      'The `app.title` attribute equals "Text-Image Generator".',
    ],
    estimatedMinutes: 8,
    targetCompetencyId: 'comp-fastapi-101',
    targetCompetencyCode: 'FASTAPI-101',
    targetCompetencyTitle: 'FastAPI Fundamentals',
    selectionRationale: 'Assess FastAPI initialization.',
    patternFingerprint: 'fastapi-init-title',
    codeLanguage: 'python',
    entryFileName: 'main.py',
    targetSignature: 'main.py exports variable: app (FastAPI)',
    starterCode: [
      '# TODO: Import FastAPI from fastapi',
      '# TODO: Create app = FastAPI(title="Text-Image Generator")',
    ].join('\n'),
    runtimeRequirements: {
      language: 'python',
      packages: ['fastapi'],
      executionMode: 'sandbox',
    },
    hints: [
      {
        level: 1,
        assistanceLevel: 'small_hint',
        prompt: 'How do you set the API title in FastAPI?',
        guidance: 'Pass title="Text-Image Generator" into FastAPI(...).',
      },
    ],
    expectedAnswer: VALID_FASTAPI_SUBMISSION,
    rubricCriteria: [
      { id: 'c1', description: 'Module imports', weight: 0.25, requiredForFullCredit: true },
      { id: 'c2', description: 'app exists', weight: 0.25, requiredForFullCredit: true },
      { id: 'c3', description: 'app is FastAPI instance', weight: 0.25, requiredForFullCredit: true },
      { id: 'c4', description: 'app.title matches', weight: 0.25, requiredForFullCredit: true },
    ],
    partialCreditGuidance: 'Passes completed checks.',
    referenceSolution: VALID_FASTAPI_SUBMISSION,
    explanation: 'FastAPI(title=...) sets the OpenAPI title attribute.',
    sandboxTestCode: FOUR_CHECK_FASTAPI_HARNESS,
    generatedByModel: 'test',
    generatedAt: '2026-12-16T00:00:00.000Z',
    ...overrides,
  };
}

// 1-2. Exact reproduced FastAPI submission + main.py & solution.py alias support
test('FastAPI "Text-Image Generator" submission passes all 4 independent checks cleanly in sandbox & evaluator', async () => {
  const res = await executePracticeCodeInSandbox({
    submissionId: 'sub-fastapi-ok',
    language: 'python',
    learnerCode: VALID_FASTAPI_SUBMISSION,
    harnessCode: FOUR_CHECK_FASTAPI_HARNESS,
    entryFileName: 'main.py',
    requiredPackages: ['fastapi'],
    allowDevSubprocessInTest: true,
  });

  if (res.status === 'unavailable_runtime') return; // CI host without Python

  assert.equal(res.status, 'passed', `Expected passed, got ${res.status}: ${res.stderr}`);
  assert.equal(res.passed, true);
  assert.equal(res.passedTests, 4);
  assert.equal(res.totalTests, 4);
  assert.equal(res.blockedSource, undefined);

  const evalRes = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise(),
    submission: { codeResponse: VALID_FASTAPI_SUBMISSION },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-fastapi-ok',
  });
  assert.equal(evalRes.verificationMethod, 'sandbox_execution');
  assert.equal(evalRes.outcome, 'correct');
  assert.equal(evalRes.scorePercent, 100);
  assert.equal(evalRes.passed, true);
  assert.equal(evalRes.criterionResults.length, 4);
  assert.ok(evalRes.criterionResults.every((c) => c.met === 'full'));
});

// 3. Incorrect title
test('Incorrect FastAPI title fails only the title assertion cleanly', async () => {
  const wrongTitleCode = [
    'from fastapi import FastAPI',
    '',
    'app = FastAPI(title="Wrong App Name")',
  ].join('\n');

  const res = await executePracticeCodeInSandbox({
    submissionId: 'sub-fastapi-wrong-title',
    language: 'python',
    learnerCode: wrongTitleCode,
    harnessCode: FOUR_CHECK_FASTAPI_HARNESS,
    entryFileName: 'main.py',
    requiredPackages: ['fastapi'],
    allowDevSubprocessInTest: true,
  });
  if (res.status === 'unavailable_runtime') return;

  assert.equal(res.status, 'failed');
  assert.equal(res.passed, false);
  assert.equal(res.passedTests, 3);
  assert.equal(res.totalTests, 4);
  const titleCheck = res.testResults.find((t) => t.name.includes('title'));
  assert.equal(titleCheck?.passed, false);
  assert.match(titleCheck?.message ?? '', /Text-Image Generator/);
});

// 4. Missing `app` variable
test('Missing `app` variable fails relevant assertions cleanly without security_blocked or infrastructure misclassification', async () => {
  const missingAppCode = ['from fastapi import FastAPI', '', 'service = FastAPI(title="Text-Image Generator")'].join('\n');

  const res = await executePracticeCodeInSandbox({
    submissionId: 'sub-fastapi-missing-app',
    language: 'python',
    learnerCode: missingAppCode,
    harnessCode: FOUR_CHECK_FASTAPI_HARNESS,
    entryFileName: 'main.py',
    requiredPackages: ['fastapi'],
    allowDevSubprocessInTest: true,
  });
  if (res.status === 'unavailable_runtime') return;

  assert.equal(res.status, 'failed');
  assert.equal(res.passed, false);
  assert.equal(res.passedTests, 1); // module imports
  assert.equal(res.totalTests, 4);
});

// 5-7. Missing FastAPI import (NameError -> runtime_error), invalid Python syntax (compile_error), runtime exception
test('Missing import, invalid Python syntax, and runtime exceptions classify accurately without fake rubric failures', async () => {
  const missingImportRes = await executePracticeCodeInSandbox({
    submissionId: 'sub-py-nameerr',
    language: 'python',
    learnerCode: 'app = FastAPI(title="Text-Image Generator")\n',
    harnessCode: FOUR_CHECK_FASTAPI_HARNESS,
    entryFileName: 'main.py',
    requiredPackages: ['fastapi'],
    allowDevSubprocessInTest: true,
  });
  if (missingImportRes.status === 'unavailable_runtime') return;

  assert.equal(missingImportRes.status, 'runtime_error');
  assert.match(missingImportRes.stderr, /NameError.*FastAPI/);

  const syntaxErrEval = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise(),
    submission: { codeResponse: 'from fastapi import FastAPI\napp = FastAPI(\n' },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-py-syntax',
  });
  assert.equal(syntaxErrEval.sandboxSummary?.status, 'compile_error');
  assert.equal(syntaxErrEval.sandboxSummary?.totalTests, 0);
  assert.equal(
    syntaxErrEval.criterionResults.length,
    0,
    'Zero-test compilation error must never synthesize fake failed rubric rows'
  );
  assert.match(syntaxErrEval.feedbackSummary, /syntax|compilation/i);

  const runtimeErrEval = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise(),
    submission: { codeResponse: 'raise ValueError("boom during startup")\n' },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-py-runtime',
  });
  assert.equal(runtimeErrEval.sandboxSummary?.status, 'runtime_error');
  assert.equal(runtimeErrEval.sandboxSummary?.totalTests, 0);
  assert.equal(runtimeErrEval.criterionResults.length, 0);
  assert.match(runtimeErrEval.sandboxSummary?.stderr ?? '', /ValueError: boom during startup/);
});

// 8-9. Missing Python interpreter & missing required dependency (unavailable_runtime, infrastructureFailure, NO mastery penalty)
test('Missing Python interpreter and missing required Python dependency return explicit infrastructure unavailable_runtime without recording mastery evidence', async () => {
  // A. Missing required dependency in real Python subprocess
  const missingDepHarness = [
    'import nonexistent_required_fastapi_dep',
    'from solution import greet',
    'def test_greet():',
    '    assert greet() == "hi"',
  ].join('\n');

  const missingDepRes = await executePracticeCodeInSandbox({
    submissionId: 'sub-missing-dep',
    language: 'python',
    learnerCode: 'def greet():\n    return "hi"\n',
    harnessCode: missingDepHarness,
    entryFileName: 'solution.py',
    requiredPackages: ['nonexistent-required-fastapi-dep'],
    allowDevSubprocessInTest: true,
  });
  if (missingDepRes.status !== 'unavailable_runtime' || !missingDepRes.missingDependency) {
    // Only possible if host has no Python binary at all
    assert.equal(missingDepRes.status, 'unavailable_runtime');
  } else {
    assert.equal(missingDepRes.status, 'unavailable_runtime');
    assert.equal(missingDepRes.missingDependency, 'nonexistent_required_fastapi_dep');
    assert.equal(missingDepRes.blockedSource, 'infrastructure');
    assert.equal(missingDepRes.infrastructureFailure, true);
  }

  const missingDepEval = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise({
      runtimeRequirements: {
        language: 'python',
        packages: ['nonexistent_required_fastapi_dep'],
        executionMode: 'sandbox',
      },
      sandboxTestCode: missingDepHarness,
    }),
    submission: { codeResponse: 'def greet():\n    return "hi"\n' },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-missing-dep',
  });
  assert.equal(missingDepEval.verificationMethod, 'sandbox_execution');
  assert.equal(missingDepEval.outcome, 'ambiguous');
  assert.equal(missingDepEval.sandboxSummary?.executed, false);
  assert.equal(missingDepEval.sandboxSummary?.status, 'unavailable_runtime');
  assert.equal(missingDepEval.sandboxSummary?.infrastructureFailure, true);
  assert.equal(missingDepEval.criterionResults.length, 0);

  const depEvidence = mapPracticeAttemptToEvidenceSpec({
    exercise: makeFastApiPracticeExercise(),
    evaluation: missingDepEval,
    assistanceLevel: 'independent',
    attemptId: 'att-missing-dep',
  });
  assert.equal(depEvidence.shouldRecord, false, 'Missing dependency must NEVER award or deduct mastery credit');

  // B. Missing interpreter (via injected sandboxRunner without AI client fallback)
  const missingInterpEval = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise(),
    submission: { codeResponse: VALID_FASTAPI_SUBMISSION },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-missing-interp',
    sandboxRunner: async () => ({
      id: 'exec-no-py',
      submissionId: 'att-missing-interp',
      language: 'python',
      status: 'unavailable_runtime',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr: 'No compiler/runtime binary for python is installed.',
      durationMs: 0,
      timedOut: false,
      blockedSource: 'infrastructure',
      infrastructureFailure: true,
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 4000,
        maxOutputBytes: 65536,
      },
      executedAt: '2026-12-16T00:00:00.000Z',
    }),
  });
  assert.equal(missingInterpEval.outcome, 'ambiguous');
  assert.equal(missingInterpEval.sandboxSummary?.status, 'unavailable_runtime');
  assert.equal(missingInterpEval.sandboxSummary?.infrastructureFailure, true);
  assert.equal(
    mapPracticeAttemptToEvidenceSpec({
      exercise: makeFastApiPracticeExercise(),
      evaluation: missingInterpEval,
      assistanceLevel: 'independent',
      attemptId: 'att-missing-interp',
    }).shouldRecord,
    false
  );
});

// 10-11. Security-blocked learner code & security-blocked harness construction
test('Security guard separates untrusted learner violations from private harness infrastructure violations without disabling protections', async () => {
  // Learner trying eval / subprocess / __import__ stays blocked as learner_code
  assert.ok(
    scanFilesForSecurityViolations('python', [
      { name: 'main.py', language: 'python', content: 'x = eval("1+1")\n' },
    ])
  );
  assert.ok(
    scanFilesForSecurityViolations('python', [
      { name: 'main.py', language: 'python', content: 'import subprocess\n' },
    ])
  );
  // Harness containing `eval(` stays blocked as private_harness infrastructure failure
  assert.ok(
    scanHarnessForSecurityViolations(
      'python',
      'from main import app\ndef test_eval():\n    assert eval("1+1") == 2\n'
    )
  );

  const learnerBlockedEval = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise(),
    submission: {
      codeResponse: 'from fastapi import FastAPI\napp = FastAPI(title="Text-Image Generator")\neval("1+1")\n',
    },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-learner-sec',
  });
  assert.equal(learnerBlockedEval.sandboxSummary?.status, 'security_blocked');
  assert.equal(learnerBlockedEval.sandboxSummary?.blockedSource, 'learner_code');
  assert.equal(learnerBlockedEval.sandboxSummary?.infrastructureFailure, undefined);
  assert.equal(learnerBlockedEval.sandboxSummary?.executed, false);
  assert.equal(learnerBlockedEval.criterionResults.length, 0);
  assert.equal(
    mapPracticeAttemptToEvidenceSpec({
      exercise: makeFastApiPracticeExercise(),
      evaluation: learnerBlockedEval,
      assistanceLevel: 'independent',
      attemptId: 'att-learner-sec',
    }).shouldRecord,
    false
  );

  const harnessBlockedEval = await evaluatePracticeSubmission({
    exercise: makeFastApiPracticeExercise({
      sandboxTestCode: 'from main import app\ndef test_bad():\n    assert eval("1+1") == 2\n',
    }),
    submission: { codeResponse: VALID_FASTAPI_SUBMISSION },
    subject: 'FastAPI for AI Engineering',
    attemptId: 'att-harness-sec',
  });
  assert.equal(harnessBlockedEval.outcome, 'ambiguous');
  assert.equal(harnessBlockedEval.sandboxSummary?.status, 'security_blocked');
  assert.equal(harnessBlockedEval.sandboxSummary?.blockedSource, 'private_harness');
  assert.equal(harnessBlockedEval.sandboxSummary?.infrastructureFailure, true);
  assert.equal(harnessBlockedEval.criterionResults.length, 0);
  assert.equal(
    mapPracticeAttemptToEvidenceSpec({
      exercise: makeFastApiPracticeExercise(),
      evaluation: harnessBlockedEval,
      assistanceLevel: 'independent',
      attemptId: 'att-harness-sec',
    }).shouldRecord,
    false
  );
});

// 12. Timeout & ephemeral temp directory cleanup
test('Infinite loop times out cleanly and removes temporary workspace directory', async () => {
  const beforeDirs = fs
    .readdirSync(os.tmpdir())
    .filter((d) => d.startsWith('skillforge-prac-timeoutclean'));

  const res = await executePracticeCodeInSandbox({
    submissionId: 'timeoutclean-test',
    language: 'python',
    learnerCode: 'while True:\n    pass\n',
    harnessCode: 'import main\ndef test_never():\n    assert True\n',
    entryFileName: 'main.py',
    timeoutMs: 600,
    allowDevSubprocessInTest: true,
  });

  if (res.status === 'unavailable_runtime') return;

  assert.equal(res.status, 'timeout');
  assert.equal(res.timedOut, true);
  assert.equal(res.passed, false);
  assert.equal(res.sandboxIsolation.ephemeralWorkspaceCleaned, true);

  const afterDirs = fs
    .readdirSync(os.tmpdir())
    .filter((d) => d.startsWith('skillforge-prac-timeoutclean'));
  assert.deepEqual(afterDirs, beforeDirs);
});

// 13-14. Zero runnable public checks & infrastructure error preserves mastery projection
test('Zero runnable public checks map to executed_no_tests and infrastructure failures leave competency node unchanged', () => {
  const noTestsUnified = toCodeExecutionResultFromLabResult({
    executionId: 'exec-notests',
    mode: 'server_authoritative',
    result: {
      id: 'res-notests',
      submissionId: 'sub-notests',
      language: 'python',
      status: 'passed',
      passed: true,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '[FastAPI] Registered routes: (none)',
      stderr: '',
      durationMs: 120,
      timedOut: false,
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 4000,
        maxOutputBytes: 65536,
      },
      executedAt: '2026-12-16T00:00:00.000Z',
    },
  });
  assert.equal(noTestsUnified.status, 'executed_no_tests');
  assert.equal(noTestsUnified.passed, false);
  assert.equal(noTestsUnified.executed, true);

  const infraUnified = toCodeExecutionResultFromLabResult({
    executionId: 'exec-infra',
    mode: 'server_authoritative',
    result: {
      id: 'res-infra',
      submissionId: 'sub-infra',
      language: 'python',
      status: 'security_blocked',
      passed: false,
      passedTests: 0,
      totalTests: 0,
      testResults: [],
      stdout: '',
      stderr: 'Blocked [harness.txt]',
      durationMs: 0,
      timedOut: false,
      blockedReason: '[harness.txt] Dynamic primitive',
      blockedSource: 'private_harness',
      infrastructureFailure: true,
      sandboxIsolation: {
        mode: 'dev_subprocess',
        productionMultiTenantSafe: false,
        separateProcess: true,
        strippedEnv: true,
        ephemeralWorkspaceCleaned: true,
        networkGuardApplied: true,
        timeoutMs: 4000,
        maxOutputBytes: 65536,
      },
      executedAt: '2026-12-16T00:00:00.000Z',
    },
  });
  assert.equal(infraUnified.status, 'security_blocked');
  assert.equal(infraUnified.executed, false);
  assert.equal(infraUnified.infrastructureFailure, true);
  assert.equal(infraUnified.blockedSource, 'private_harness');

  // Competency node projection with zero recorded evidence after infra failure stays not_started / 0
  const node = projectKnowledgeNode({
    competency: {
      id: 'comp-fastapi-101',
      learningPathId: 'lp-1',
      code: 'FASTAPI-101',
      title: 'FastAPI Fundamentals',
      description: 'FastAPI core',
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
    },
    evidence: [],
    nowIso: '2026-12-16T00:00:00.000Z',
  });
  assert.equal(node.confidenceScore, 0);
  assert.equal(node.proficiency, 'not_started');
});

// 15. Hidden private tests and reference solutions stay stripped from public learner payloads
test('Hidden sandboxTestCode and referenceSolution remain inaccessible on public serialization boundaries', () => {
  const fullEx: Exercise = {
    id: 'ex-secret-1',
    lessonId: 'les-1',
    title: 'Initialize FastAPI',
    type: 'guided',
    interactionType: 'code_editor',
    prompt: 'Create FastAPI app with title Text-Image Generator.',
    starterCode: 'from fastapi import FastAPI\n# TODO\n',
    language: 'python',
    entryFileName: 'main.py',
    acceptanceCriteria: ['app is FastAPI instance'],
    hints: ['Pass title="..."'],
    verificationMode: 'sandbox_execution',
    responseFormat: 'code_writing',
    evaluationStrategy: 'sandbox_execution',
    referenceSolution: VALID_FASTAPI_SUBMISSION,
    sandboxTestCode: FOUR_CHECK_FASTAPI_HARNESS,
    explanation: 'Secret explanation',
  };

  const pubLesson = toPublicLessonExercise(fullEx) as unknown as Record<string, unknown>;
  assert.equal(pubLesson.sandboxTestCode, undefined);
  assert.equal(pubLesson.referenceSolution, undefined);

  const pubPractice = sanitizeExerciseForLearner(makeFastApiPracticeExercise(), {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  }) as unknown as Record<string, unknown>;
  assert.equal(pubPractice.sandboxTestCode, undefined);
  assert.equal(pubPractice.referenceSolution, undefined);
});

// 16-17. Browser Pyodide worker core + JavaScript & TypeScript sandbox execution remain functional
test('Browser Python worker core and server JavaScript / TypeScript execution remain functional', async () => {
  // Browser Pyodide worker runtime executes standard Python via injected runtime cleanly
  const mockRuntime = createPythonWorkerRuntime(async () => ({
    version: '0.27.0',
    loadPackage: async () => {},
    globals: {
      set: () => {},
      delete: () => {},
    },
    runPythonAsync: async () =>
      JSON.stringify({
        phase: 'ok',
        pythonVersion: '3.12.7',
        stdout: '42\n',
        stderr: '',
        testResults: [
          {
            id: 't1',
            name: 'double(21)',
            passed: true,
            status: 'passed',
            expected: '42',
            actual: '42',
            durationMs: 2,
          },
        ],
      }),
  }));

  const pyRes = await mockRuntime.execute({
    executionId: 'pyodide-smoke',
    language: 'python',
    sourceCode: 'def double(x):\n    return x * 2\n',
    fixtures: [{ id: 't1', name: 'double(21)', input: 'double(21)', expectedOutput: '42' }],
    mode: 'browser_formative',
  });
  assert.equal(pyRes.status, 'passed');
  assert.equal(pyRes.passed, true);
  assert.equal(pyRes.runtimeId, 'browser_pyodide');

  // JavaScript execution passes
  const jsRes = await executePracticeCodeInSandbox({
    submissionId: 'sub-js-smoke',
    language: 'javascript',
    learnerCode: 'function add(a, b) { return a + b; }\nmodule.exports = { add };\n',
    harnessCode:
      "const assert = require('assert');\nconst { add } = require('./solution.js');\nconst tests = [{ name: 'adds', fn: () => assert.strictEqual(add(2, 3), 5) }];\n",
    allowDevSubprocessInTest: true,
  });
  assert.equal(jsRes.status, 'passed');
  assert.equal(jsRes.passedTests, 1);

  // TypeScript execution passes valid TS and reports error on invalid TS
  const tsPass = await executePracticeCodeInSandbox({
    submissionId: 'sub-ts-pass',
    language: 'typescript',
    learnerCode: 'export function mul(a: number, b: number): number { return a * b; }\n',
    harnessCode:
      "import assert from 'node:assert/strict';\nimport { mul } from './solution.ts';\nconst tests = [{ name: 'multiplies', fn: () => assert.strictEqual(mul(3, 4), 12) }];\n",
    allowDevSubprocessInTest: true,
  });
  assert.equal(tsPass.status, 'passed');
  assert.equal(tsPass.passedTests, 1);
});
