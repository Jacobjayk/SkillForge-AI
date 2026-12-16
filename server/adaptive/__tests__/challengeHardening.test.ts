import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateSafeMathExpression,
  verifyNumericalChallengeAnswer,
} from '../mathVerifier';
import {
  auditCodeChallengeDependencies,
  auditTestHarnessCoupling,
  verifyExecutableCodeChallenge,
} from '../codeChallengeVerifier';
import {
  toPublicLessonExercise,
  validateGeneratedChallenge,
} from '../challengeContract';
import { sanitizeExerciseForLearner } from '../practiceSelector';
import { enrichLessonContent } from '../../ai/services/lessonService';
import type {
  Exercise,
  LearningPath,
  Lesson,
  Module,
  PracticeExerciseFull,
} from '../../../shared/types';

// ============================================================================
// 1. DETERMINISTIC NUMERICAL VERIFIER REGRESSION COVERAGE
// ============================================================================

test('Bayes theorem regression: 0.0049 / (0.0049 + 0.0199) verifies 0.1976 and rejects 0.2475', () => {
  const expr = '0.0049 / (0.0049 + 0.0199)';
  const evaluated = evaluateSafeMathExpression(expr);
  assert.equal(evaluated.ok, true);
  assert.ok(Math.abs((evaluated.value ?? 0) - 0.1975806451612903) < 1e-12);

  // Valid rounded answer passes
  const valid = verifyNumericalChallengeAnswer({
    calculationExpression: expr,
    expectedNumericValue: 0.1976,
    numericTolerance: 0.0005,
    numericUnit: 'probability',
    roundingInstruction: 'Round to 4 decimal places',
    prompt: 'Calculate the posterior probability as a decimal rounded to 4 decimal places.',
  });
  assert.equal(valid.verified, true);
  assert.equal(valid.status, 'verified');

  // Previously live-generated wrong key 0.2475 MUST be rejected
  const wrongKey = verifyNumericalChallengeAnswer({
    calculationExpression: expr,
    expectedNumericValue: 0.2475,
    numericTolerance: 0.0005,
    numericUnit: 'probability',
    roundingInstruction: 'Round to 4 decimal places',
    prompt: 'Calculate the posterior probability as a decimal rounded to 4 decimal places.',
  });
  assert.equal(wrongKey.verified, false);
  assert.equal(wrongKey.status, 'answer_mismatch');
  assert.match(wrongKey.errors.join(' '), /0\.19758|0\.2475/);
});

test('Numerical verifier covers arithmetic, math functions, floating-point precision, negative numbers, and zero', () => {
  // Multi-step arithmetic + power + functions
  const multi = verifyNumericalChallengeAnswer({
    calculationExpression: 'sqrt(144) + 2^3 - ln(e) + comb(5, 2)',
    expectedNumericValue: 29,
    numericTolerance: 0,
  });
  assert.equal(multi.verified, true);
  assert.equal(multi.computedValue, 29);

  // Floating-point precision: 0.1 + 0.2 === 0.30000000000000004 must pass with tolerance 0
  const fp = verifyNumericalChallengeAnswer({
    calculationExpression: '0.1 + 0.2',
    expectedNumericValue: 0.3,
    numericTolerance: 0,
  });
  assert.equal(fp.verified, true);

  // Negative numbers and zero
  const neg = verifyNumericalChallengeAnswer({
    calculationExpression: '-12.5 + 4.5',
    expectedNumericValue: -8,
    numericTolerance: 0.001,
  });
  assert.equal(neg.verified, true);
  assert.equal(neg.computedValue, -8);

  const zeroRes = verifyNumericalChallengeAnswer({
    calculationExpression: '(-5 + 5) * 42',
    expectedNumericValue: 0,
    numericTolerance: 0,
  });
  assert.equal(zeroRes.verified, true);
  assert.equal(zeroRes.computedValue, 0);
});

test('Numerical verifier enforces rounding, percentage scale consistency, tolerances, and unit conversions', () => {
  // Percentage change: 80 -> 120 is +50%
  const pctChange = verifyNumericalChallengeAnswer({
    calculationExpression: '((120 - 80) / 80) * 100',
    expectedNumericValue: 50,
    numericTolerance: 0.1,
    numericUnit: '%',
    prompt: 'Calculate the percentage increase from 80 to 120.',
  });
  assert.equal(pctChange.verified, true);

  // Postfix percent literal support: 95% * 2% = 0.019
  const pctLiteral = evaluateSafeMathExpression('95% * 2%');
  assert.equal(pctLiteral.ok, true);
  assert.ok(Math.abs((pctLiteral.value ?? 0) - 0.019) < 1e-12);

  // 100x decimal vs percentage scale mismatch rejected
  const scaleMismatch = verifyNumericalChallengeAnswer({
    calculationExpression: '0.0049 / (0.0049 + 0.0199)',
    expectedNumericValue: 19.76,
    numericTolerance: 0.05,
    numericUnit: '%',
    prompt: 'Calculate the posterior probability as a percentage.',
  });
  assert.equal(scaleMismatch.verified, false);
  assert.equal(scaleMismatch.status, 'unit_or_rounding_mismatch');
  assert.match(scaleMismatch.errors.join(' '), /100x|scale mismatch/i);

  // Unit conversion: 68 F to Celsius -> 20 C
  const unitConvOk = verifyNumericalChallengeAnswer({
    calculationExpression: '(68 - 32) * 5 / 9',
    expectedNumericValue: 20,
    numericTolerance: 0.01,
    numericUnit: 'celsius',
    prompt: 'Convert 68 degrees Fahrenheit to Celsius.',
  });
  assert.equal(unitConvOk.verified, true);

  // Prompt asks for ms, numericUnit says seconds -> rejected
  const unitConflict = verifyNumericalChallengeAnswer({
    calculationExpression: '2.5 * 1000',
    expectedNumericValue: 2500,
    numericTolerance: 1,
    numericUnit: 'seconds',
    prompt: 'Convert 2.5 seconds to milliseconds and express your answer in ms.',
  });
  assert.equal(unitConflict.verified, false);
  assert.equal(unitConflict.status, 'unit_or_rounding_mismatch');
  assert.match(unitConflict.errors.join(' '), /Unit mismatch/i);

  // Rounding inconsistency: asks for 2 decimal places, answer provides 4
  const badRounding = verifyNumericalChallengeAnswer({
    calculationExpression: '1 / 3',
    expectedNumericValue: 0.3333,
    numericTolerance: 0.01,
    roundingInstruction: 'Round to 2 decimal places',
  });
  assert.equal(badRounding.verified, false);
  assert.equal(badRounding.status, 'unit_or_rounding_mismatch');

  // Negative tolerance rejected
  const negTol = verifyNumericalChallengeAnswer({
    calculationExpression: '2 + 2',
    expectedNumericValue: 4,
    numericTolerance: -0.1,
  });
  assert.equal(negTol.verified, false);
  assert.equal(negTol.status, 'invalid_parameters');
});

test('Numerical verifier rejects division by zero, unsafe/unsupported expressions, and flags complex symbolic math for human review', () => {
  // Division by zero
  const divZero = verifyNumericalChallengeAnswer({
    calculationExpression: '10 / (5 - 5)',
    expectedNumericValue: 0,
    numericTolerance: 0.01,
  });
  assert.equal(divZero.verified, false);
  assert.equal(divZero.status, 'division_by_zero');

  // Zero to negative power
  const zeroNegPow = evaluateSafeMathExpression('0 ^ -2');
  assert.equal(zeroNegPow.ok, false);
  assert.equal(zeroNegPow.status, 'division_by_zero');

  // Unsafe code injection attempts are rejected cleanly without execution
  for (const malicious of [
    'process.exit(1)',
    "require('fs').readFileSync('/etc/passwd')",
    '(() => 42)()',
    'globalThis.foo',
  ]) {
    const res = verifyNumericalChallengeAnswer({
      calculationExpression: malicious,
      expectedNumericValue: 42,
      numericTolerance: 0.1,
    });
    assert.equal(res.verified, false);
  }

  // Complex / symbolic expressions require human review rather than silent trust
  const symbolicIntegral = verifyNumericalChallengeAnswer({
    calculationExpression: 'integral(x^2, 0, 3)',
    expectedNumericValue: 9,
    numericTolerance: 0.01,
  });
  assert.equal(symbolicIntegral.verified, false);
  assert.equal(symbolicIntegral.status, 'requires_review');
  assert.equal(symbolicIntegral.requiresHumanReview, true);

  const freeVariable = verifyNumericalChallengeAnswer({
    calculationExpression: '2 * x + 5',
    expectedNumericValue: 11,
    numericTolerance: 0.01,
  });
  assert.equal(freeVariable.verified, false);
  assert.equal(freeVariable.status, 'requires_review');
  assert.equal(freeVariable.requiresHumanReview, true);

  // Missing expression when verification is required
  const missingExpr = validateGeneratedChallenge({
    interactionType: 'numerical',
    title: 'Bayes Posterior',
    prompt: 'Calculate posterior probability.',
    expectedNumericValue: 0.1976,
    numericTolerance: 0.0005,
    requireVerifiedExpression: true,
    acceptanceCriteria: ['Matches posterior within 0.0005'],
    hints: ['Divide true positives by total positives.'],
  });
  assert.equal(missingExpr.valid, false);
  assert.match(missingExpr.errors.join(' '), /calculationExpression/);
});

test('Privacy boundary: calculationExpression is stripped from public lesson & practice serialization while roundingInstruction stays visible', () => {
  const lessonEx: Exercise = {
    id: 'ex-num-priv',
    lessonId: 'les-num',
    title: 'Bayes Posterior',
    type: 'independent',
    interactionType: 'numerical',
    prompt: 'Compute posterior probability.',
    expectedNumericValue: 0.1976,
    numericTolerance: 0.0005,
    numericUnit: 'probability',
    roundingInstruction: 'Round to 4 decimal places',
    calculationExpression: '0.0049 / (0.0049 + 0.0199)',
    acceptanceCriteria: ['Within 0.0005 of 0.1976'],
    hints: ['Apply Bayes rule.'],
    verificationMode: 'deterministic_js',
    responseFormat: 'numerical',
    evaluationStrategy: 'deterministic_numerical',
  };

  const pubLesson = toPublicLessonExercise(lessonEx) as unknown as Record<string, unknown>;
  assert.equal(pubLesson.calculationExpression, undefined);
  assert.equal(pubLesson.expectedNumericValue, undefined);
  assert.equal(pubLesson.roundingInstruction, 'Round to 4 decimal places');

  const pracEx: PracticeExerciseFull = {
    id: 'pex-num-priv',
    mode: 'application',
    difficulty: 'Intermediate',
    format: 'numerical',
    interactionType: 'numerical',
    title: 'Bayes Posterior',
    prompt: 'Compute posterior probability.',
    instructions: ['Round to 4 decimal places'],
    estimatedMinutes: 5,
    targetCompetencyId: 'c1',
    targetCompetencyCode: 'MATH-101',
    targetCompetencyTitle: 'Bayes Theorem',
    selectionRationale: 'Test',
    patternFingerprint: 'fp-1',
    numericUnit: 'probability',
    roundingInstruction: 'Round to 4 decimal places',
    expectedNumericValue: 0.1976,
    numericTolerance: 0.0005,
    calculationExpression: '0.0049 / (0.0049 + 0.0199)',
    hints: [{ level: 1, assistanceLevel: 'small_hint', prompt: 'Denominator?', guidance: 'Compute P(Alarm) first.' }],
    expectedAnswer: '0.1976',
    rubricCriteria: [{ id: 'r1', description: 'Correct posterior', weight: 1, requiredForFullCredit: true }],
    partialCreditGuidance: 'Near miss 60%',
    referenceSolution: '0.1976',
    explanation: 'Bayes theorem.',
    generatedByModel: 'test',
    generatedAt: '2026-12-16T00:00:00Z',
  };

  const pubPrac = sanitizeExerciseForLearner(pracEx, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  }) as unknown as Record<string, unknown>;
  assert.equal(pubPrac.calculationExpression, undefined);
  assert.equal(pubPrac.expectedNumericValue, undefined);
  assert.equal(pubPrac.roundingInstruction, 'Round to 4 decimal places');
});

// ============================================================================
// 2. RUNTIME-AWARE DEPENDENCY & REFERENCE-SOLUTION VERIFICATION
// ============================================================================

test('auditCodeChallengeDependencies rejects aiohttp on stdlib Async Python, distinguishes Pyodide vs server Python packages, and allows explicitly required installed packages', () => {
  // Mock probe matching actual server Python (pydantic + httpx installed; aiohttp + pandas NOT installed)
  const mockProbe = (pkgs: string[]) => ({
    available: true,
    installed: Object.fromEntries(
      pkgs.map((p) => [p, ['pydantic', 'fastapi', 'httpx', 'numpy', 'scipy'].includes(p)])
    ),
  });

  // Case 1: Exact previous live failure — unnecessary & unavailable aiohttp on asyncio.gather lesson
  const aiohttpAudit = auditCodeChallengeDependencies({
    language: 'python',
    starterCode:
      'import aiohttp, asyncio\n\nasync def fetch_all(urls: list[str]) -> list[str]:\n    # TODO: gather\n    pass\n',
    referenceSolution:
      'import aiohttp, asyncio\n\nasync def fetch_all(urls: list[str]) -> list[str]:\n    return await asyncio.gather(*(asyncio.sleep(0.01, result=u) for u in urls))\n',
    lessonContextText: 'Implement Concurrent Async I/O with asyncio.gather using Python standard library',
    serverPackageProbe: mockProbe,
  });
  assert.equal(aiohttpAudit.valid, false);
  assert.ok(aiohttpAudit.missingOnServer.includes('aiohttp'));
  assert.ok(aiohttpAudit.missingInPyodide.includes('aiohttp'));
  assert.ok(aiohttpAudit.unnecessaryPackages.includes('aiohttp'));

  // Case 2: pandas is in PYODIDE_ALLOWED_PACKAGES but NOT installed on server Python -> must NOT assume parity!
  const pandasAudit = auditCodeChallengeDependencies({
    language: 'python',
    starterCode: 'import pandas as pd\n\ndef summarize(rows: list[dict]) -> int:\n    # TODO\n    pass\n',
    referenceSolution: 'import pandas as pd\n\ndef summarize(rows: list[dict]) -> int:\n    return len(pd.DataFrame(rows))\n',
    lessonContextText: 'Summarize rows with pandas DataFrame',
    serverPackageProbe: mockProbe,
  });
  assert.equal(pandasAudit.valid, false);
  assert.ok(pandasAudit.missingOnServer.includes('pandas'));
  assert.equal(pandasAudit.missingInPyodide.includes('pandas'), false);
  assert.match(pandasAudit.errors.join(' '), /allowed in Pyodide but NOT installed in server Python/i);

  // Case 3: httpx explicitly requested by lesson & installed on server -> valid, routes to server_sandbox
  const httpxAudit = auditCodeChallengeDependencies({
    language: 'python',
    starterCode: 'import httpx\n\nasync def fetch_status(transport: httpx.MockTransport) -> int:\n    # TODO\n    pass\n',
    referenceSolution:
      'import httpx\n\nasync def fetch_status(transport: httpx.MockTransport) -> int:\n    async with httpx.AsyncClient(transport=transport) as client:\n        return (await client.get("https://example.test/ok")).status_code\n',
    lessonContextText: 'Async HTTP requests with httpx AsyncClient and MockTransport',
    serverPackageProbe: mockProbe,
  });
  assert.equal(httpxAudit.valid, true, `Expected httpx audit to pass: ${httpxAudit.errors.join('; ')}`);
  assert.equal(httpxAudit.selectedRuntime, 'server_sandbox');

  // Case 4: pydantic available in BOTH Pyodide and server Python -> valid, routes to browser_pyodide
  const pydanticAudit = auditCodeChallengeDependencies({
    language: 'python',
    starterCode: 'from pydantic import BaseModel\n\nclass Item(BaseModel):\n    # TODO\n    pass\n',
    referenceSolution: 'from pydantic import BaseModel\n\nclass Item(BaseModel):\n    name: str\n',
    lessonContextText: 'Define a Pydantic BaseModel',
    serverPackageProbe: mockProbe,
  });
  assert.equal(pydanticAudit.valid, true);
  assert.equal(pydanticAudit.selectedRuntime, 'browser_pyodide');

  // Case 5: Unused third-party import in referenceSolution -> rejected
  const unusedAudit = auditCodeChallengeDependencies({
    language: 'python',
    starterCode: 'import asyncio\n\nasync def run() -> int:\n    # TODO\n    pass\n',
    referenceSolution: 'import asyncio\nimport numpy\n\nasync def run() -> int:\n    await asyncio.sleep(0)\n    return 1\n',
    lessonContextText: 'Async Python basics with asyncio',
    serverPackageProbe: mockProbe,
  });
  assert.equal(unusedAudit.valid, false);
  assert.ok(unusedAudit.unnecessaryPackages.includes('numpy'));
});

test('auditTestHarnessCoupling catches private reference-only symbol imports and inspect.getsource coupling', () => {
  const privateCoupling = auditTestHarnessCoupling({
    language: 'python',
    starterCode: 'def compute(x: int) -> int:\n    # TODO\n    pass\n',
    sandboxTestCode: 'from solution import compute, _secret_internal_cache\ndef test_cache():\n    assert _secret_internal_cache is not None\n',
    targetSignature: 'def compute(x: int) -> int',
    prompt: 'Implement compute(x).',
  });
  assert.ok(privateCoupling.length >= 1);
  assert.match(privateCoupling[0], /_secret_internal_cache/);

  const sourceCoupling = auditTestHarnessCoupling({
    language: 'python',
    starterCode: 'def compute(x: int) -> int:\n    # TODO\n    pass\n',
    sandboxTestCode: 'import inspect\nfrom solution import compute\ndef test_src():\n    assert "return x * 2" in inspect.getsource(compute)\n',
  });
  assert.ok(sourceCoupling.length >= 1);
  assert.match(sourceCoupling[0], /inspect\.getsource/);
});

test('verifyExecutableCodeChallenge verifies passing reference solution, rejects failing reference, rejects vacuous tests, and rejects zero-test harnesses', async () => {
  const starterCode = [
    'import asyncio',
    '',
    'async def fetch_item(item: str) -> str:',
    '    # TODO: await asyncio.sleep(0.01) and return f"fetched:{item}"',
    '    pass',
    '',
    'async def fetch_all(items: list[str]) -> list[str]:',
    '    # TODO: run fetch_item concurrently using asyncio.gather',
    '    pass',
  ].join('\n');

  const validRef = [
    'import asyncio',
    '',
    'async def fetch_item(item: str) -> str:',
    '    await asyncio.sleep(0.01)',
    '    return f"fetched:{item}"',
    '',
    'async def fetch_all(items: list[str]) -> list[str]:',
    '    return list(await asyncio.gather(*(fetch_item(i) for i in items)))',
  ].join('\n');

  const goodHarness = [
    'from solution import fetch_all',
    '',
    'async def test_preserves_order():',
    '    res = await fetch_all(["a", "b"])',
    '    assert res == ["fetched:a", "fetched:b"]',
    '',
    'async def test_empty():',
    '    assert await fetch_all([]) == []',
  ].join('\n');

  // 1. Valid async challenge passes reference AND fails starter
  const okRes = await verifyExecutableCodeChallenge({
    language: 'python',
    starterCode,
    referenceSolution: validRef,
    sandboxTestCode: goodHarness,
    lessonContextText: 'Implement Concurrent Async I/O with asyncio.gather',
    allowDevSubprocessInTest: true,
  });
  if (okRes.status !== 'unavailable_runtime') {
    assert.equal(okRes.verified, true, `Expected valid async challenge to verify: ${okRes.errors.join('; ')}`);
    assert.equal(okRes.referenceExecution?.passedTests, 2);
    assert.equal(okRes.starterExecution?.passed, false);
  }

  // 2. Broken reference solution is REJECTED
  const brokenRefRes = await verifyExecutableCodeChallenge({
    language: 'python',
    starterCode,
    referenceSolution: 'async def fetch_all(items: list[str]) -> list[str]:\n    return ["wrong"]\n',
    sandboxTestCode: goodHarness,
    lessonContextText: 'Implement Concurrent Async I/O with asyncio.gather',
    allowDevSubprocessInTest: true,
  });
  if (brokenRefRes.status !== 'unavailable_runtime') {
    assert.equal(brokenRefRes.verified, false);
    assert.equal(brokenRefRes.status, 'reference_failed');
  }

  // 3. Vacuous tests (unmodified starterCode passes) are REJECTED
  const vacuousHarness = [
    'from solution import fetch_all',
    'def test_exists():',
    '    assert callable(fetch_all)',
  ].join('\n');
  const vacuousRes = await verifyExecutableCodeChallenge({
    language: 'python',
    starterCode,
    referenceSolution: validRef,
    sandboxTestCode: vacuousHarness,
    lessonContextText: 'Implement Concurrent Async I/O with asyncio.gather',
    allowDevSubprocessInTest: true,
  });
  if (vacuousRes.status !== 'unavailable_runtime') {
    assert.equal(vacuousRes.verified, false);
    assert.equal(vacuousRes.status, 'vacuous_tests');
  }

  // 4. Zero-test harness is REJECTED (never mistaken for success)
  const zeroTestHarness = 'from solution import fetch_all\nx = 1 + 1\n';
  const zeroRes = await verifyExecutableCodeChallenge({
    language: 'python',
    starterCode,
    referenceSolution: validRef,
    sandboxTestCode: zeroTestHarness,
    lessonContextText: 'Implement Concurrent Async I/O with asyncio.gather',
    allowDevSubprocessInTest: true,
  });
  if (zeroRes.status !== 'unavailable_runtime') {
    assert.equal(zeroRes.verified, false);
    assert.equal(zeroRes.status, 'zero_tests');
  }
});

test('enrichLessonContent rejects wrong numerical key and unavailable aiohttp import on Attempt 1 and recovers on Attempt 2', async () => {
  const basePath = {
    id: 'lp-hard',
    title: 'Probability & Async',
    subject: 'Mathematics',
    overallObjective: 'Master Bayes theorem',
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
  } as unknown as LearningPath;

  const baseModule = {
    id: 'm-hard',
    title: 'Bayes Module',
    rationale: 'Conditional probability',
    estimatedMinutes: 20,
    format: 'conceptual_and_mathematical',
    lessons: [],
  } as unknown as Module;

  const baseLesson = {
    id: 'l-hard',
    moduleId: 'm-hard',
    title: "Calculating Conditional Probability with Bayes' Theorem",
    format: 'conceptual_and_mathematical',
    estimatedMinutes: 15,
    status: 'not_started',
    objectives: [
      {
        id: 'o1',
        statement: 'Compute posterior probability using Bayes theorem.',
        measurableCriteria: 'Correct within 0.0005.',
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
  } as unknown as Lesson;

  // A. Numerical wrong answer key (0.2475) rejected on attempt 1, corrected (0.1976) accepted on attempt 2
  let numAttempts = 0;
  const numAi = {
    models: {
      generateContent: async (req: { config?: { tools?: unknown[] } }) => {
        if (req?.config?.tools) return { candidates: [] };
        numAttempts++;
        return {
          text: JSON.stringify({
            motivation: 'Bayes theorem updates prior beliefs with diagnostic evidence.',
            problemSolved: 'Avoids base-rate fallacy on rare-event tests.',
            relationToPrevious: 'Extends conditional probability.',
            conceptualExplanation: '### Bayes Rule\nP(D|+) = P(+|D)P(D) / P(+).',
            internalMechanics: '1. True positive rate. 2. Total positive probability.',
            whenToUse: 'Diagnostic tests with known base rate.',
            commonMistakes: ['Ignoring base rate.'],
            practicalApplications: ['Medical screening.'],
            tradeoffsAndAlternatives: [
              { approach: 'Contingency table', pros: 'Intuitive', cons: 'Manual', whenToUse: 'Teaching' },
            ],
            diagram: {
              title: 'Bayes Update',
              nodes: [
                { id: 'n1', label: 'Prior', role: 'Base rate' },
                { id: 'n2', label: 'Posterior', role: 'Updated probability' },
              ],
              edges: [{ from: 'n1', to: 'n2', label: 'Bayes update' }],
            },
            codeExamples: [
              {
                title: 'Bayes Formula',
                language: 'markdown',
                code: 'P(D|+) = 0.0049 / (0.0049 + 0.0199) = 0.1976',
                explanation: 'Computes exact posterior.',
                engineeringContext: 'Diagnostic probability.',
              },
            ],
            practicalDemonstration: 'Calculate posterior for 0.5% prevalence.',
            exercises: [
              {
                title: 'Posterior Probability',
                type: 'independent',
                interactionType: 'numerical',
                prompt: 'Given 0.5% prevalence, 98% sensitivity, and 2% false positive rate, calculate the posterior probability as a decimal rounded to 4 decimal places.',
                starterCode: '',
                language: '',
                calculationExpression: '0.0049 / (0.0049 + 0.0199)',
                expectedNumericValue: numAttempts === 1 ? 0.2475 : 0.1976,
                numericTolerance: 0.0005,
                numericUnit: 'probability',
                roundingInstruction: 'Round to 4 decimal places',
                explanation: '0.0049 / 0.0248 = 0.1976.',
                acceptanceCriteria: ['Matches 0.1976 within 0.0005.'],
                hints: ['Compute P(+) = 0.98*0.005 + 0.02*0.995 first.'],
              },
            ],
            summary: 'Always divide true positives by all positive results.',
            acceptanceCriteria: ['Computes Bayes posterior accurately.'],
          }),
        };
      },
    },
  };

  const enrichedMath = await enrichLessonContent({
    learningPath: basePath,
    module: baseModule,
    lesson: baseLesson,
    client: numAi as never,
  });
  assert.equal(numAttempts, 2, 'Wrong key 0.2475 must be rejected on attempt 1 and recovered on attempt 2');
  assert.equal(enrichedMath.exercises[0].expectedNumericValue, 0.1976);
  assert.equal(enrichedMath.exercises[0].calculationExpression, '0.0049 / (0.0049 + 0.0199)');

  // B. Unavailable aiohttp import rejected on attempt 1, stdlib asyncio accepted on attempt 2
  let asyncAttempts = 0;
  const asyncAi = {
    models: {
      generateContent: async (req: { config?: { tools?: unknown[] } }) => {
        if (req?.config?.tools) return { candidates: [] };
        asyncAttempts++;
        const usesAiohttp = asyncAttempts === 1;
        return {
          text: JSON.stringify({
            motivation: 'asyncio.gather schedules coroutines concurrently on the event loop.',
            problemSolved: 'Eliminates sequential wait latency across independent async tasks.',
            relationToPrevious: 'Builds on async/await fundamentals.',
            conceptualExplanation: '### Why Use asyncio.gather\nRuns coroutines concurrently and returns results in input order.',
            internalMechanics: '1. Schedule coroutines. 2. Await completion. 3. Preserve order.',
            whenToUse: 'Independent I/O-bound coroutines.',
            commonMistakes: ['Awaiting inside a loop sequentially.'],
            practicalApplications: ['Concurrent API fan-out.'],
            tradeoffsAndAlternatives: [
              { approach: 'TaskGroup', pros: 'Structured cancellation', cons: 'Python 3.11+', whenToUse: 'Fail-fast tasks' },
            ],
            diagram: {
              title: 'Gather Flow',
              nodes: [
                { id: 'n1', label: 'Tasks', role: 'Coroutines' },
                { id: 'n2', label: 'Gather', role: 'Concurrent runner' },
              ],
              edges: [{ from: 'n1', to: 'n2', label: 'await' }],
            },
            codeExamples: [
              {
                title: 'Concurrent Gather',
                language: 'python',
                code: 'import asyncio\nresults = await asyncio.gather(task1(), task2())',
                explanation: 'Runs tasks concurrently.',
                engineeringContext: 'Async fan-out.',
              },
            ],
            practicalDemonstration: 'Run two simulated fetches concurrently.',
            exercises: [
              {
                title: 'Concurrent Fetch with asyncio.gather',
                type: 'independent',
                interactionType: 'code_editor',
                prompt: 'Implement fetch_all(urls: list[str]) -> list[str] using asyncio.gather and asyncio.sleep.',
                starterCode: usesAiohttp
                  ? 'import aiohttp, asyncio\n\nasync def fetch_all(urls: list[str]) -> list[str]:\n    # TODO: use aiohttp\n    pass\n'
                  : 'import asyncio\n\nasync def fetch_one(url: str) -> str:\n    # TODO: await asyncio.sleep(0.01) and return f"ok:{url}"\n    pass\n\nasync def fetch_all(urls: list[str]) -> list[str]:\n    # TODO: use asyncio.gather to preserve order\n    pass\n',
                language: 'python',
                targetSignature: 'async def fetch_all(urls: list[str]) -> list[str]',
                expectedExamples: [
                  { input: '["a", "b"]', output: '["ok:a", "ok:b"]' },
                ],
                referenceSolution: usesAiohttp
                  ? 'import aiohttp, asyncio\n\nasync def fetch_all(urls: list[str]) -> list[str]:\n    async with aiohttp.ClientSession() as s:\n        return [f"ok:{u}" for u in urls]\n'
                  : 'import asyncio\n\nasync def fetch_one(url: str) -> str:\n    await asyncio.sleep(0.01)\n    return f"ok:{url}"\n\nasync def fetch_all(urls: list[str]) -> list[str]:\n    return list(await asyncio.gather(*(fetch_one(u) for u in urls)))\n',
                sandboxTestCode:
                  'from solution import fetch_all\n\nasync def test_order():\n    assert await fetch_all(["a", "b"]) == ["ok:a", "ok:b"]\n',
                acceptanceCriteria: ['Returns ordered results using asyncio.gather.'],
                hints: ['Pass coroutines into asyncio.gather(*coros).'],
              },
            ],
            summary: 'Use asyncio.gather to run independent coroutines concurrently.',
            acceptanceCriteria: ['Uses stdlib asyncio.gather cleanly.'],
          }),
        };
      },
    },
  };

  const enrichedAsync = await enrichLessonContent({
    learningPath: { ...basePath, subject: 'Python AI Engineering' } as unknown as LearningPath,
    module: { ...baseModule, format: 'coding_and_debugging' } as unknown as Module,
    lesson: {
      ...baseLesson,
      title: 'Implement Concurrent Async I/O with asyncio.gather',
      format: 'coding_and_debugging',
      objectives: [
        {
          id: 'o2',
          statement: 'Run coroutines concurrently using Python standard library asyncio.gather.',
          measurableCriteria: 'Returns ordered results concurrently.',
        },
      ],
    } as unknown as Lesson,
    client: asyncAi as never,
  });
  assert.equal(asyncAttempts, 2, 'Unavailable aiohttp import must be rejected on attempt 1 and recovered on attempt 2');
  assert.ok(!enrichedAsync.exercises[0].starterCode?.includes('aiohttp'));
});
