import { resolveChallengeEntryFileName } from '../../shared/challengeUtils';
import type {
  ConceptCheckAnswerItem,
  ConceptCheckBlankFull,
  ConceptCheckQuestionFull,
  LabExecutionResult,
  PracticeCriterionEvaluation,
  PracticeEvaluationResult,
  PracticeExerciseFull,
  PracticeSubmissionPayload,
} from '../../shared/types';
import {
  evaluateWrittenPracticeResponse,
  type PracticeGeminiClientLike,
} from '../ai/services/adaptivePracticeService';
import { executePracticeCodeInSandbox } from '../labs/sandboxRunner';

export type PracticeSandboxRunnerFn = typeof executePracticeCodeInSandbox;

/**
 * Deterministic scoring for multiple_choice and multiple_select formats.
 * Supports partial credit for multiple_select without letting score drop below 0.
 */
export function evaluateObjectiveSubmission(params: {
  exercise: PracticeExerciseFull;
  selectedOptionIds: string[];
  nowIso?: string;
}): PracticeEvaluationResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const expectedSet = new Set(
    (params.exercise.correctOptionIds ?? []).map((id) => id.trim()).filter(Boolean)
  );
  if (
    expectedSet.size === 0 &&
    params.exercise.options?.some((o) => o.id === 'setup_completed')
  ) {
    expectedSet.add('setup_completed');
  }
  const selectedSet = new Set(
    params.selectedOptionIds.map((id) => id.trim()).filter(Boolean)
  );

  if (expectedSet.size === 0) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'deterministic',
      feedbackSummary:
        'This objective item has no valid answer key configured; marking as ambiguous without penalty.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Request the next recommended exercise.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote: 'Missing server answer key for objective item.',
      evaluatedAt: nowIso,
    };
  }

  const isSetupConfirmation = expectedSet.has('setup_completed');
  if (isSetupConfirmation) {
    const confirmedCompleted = selectedSet.has('setup_completed');
    const needsTroubleshoot = selectedSet.has('setup_stuck');
    const outcome = confirmedCompleted
      ? 'correct'
      : needsTroubleshoot
        ? 'incorrect'
        : 'partially_correct';
    const scorePercent = confirmedCompleted ? 100 : needsTroubleshoot ? 0 : 50;
    const criterionResults: PracticeCriterionEvaluation[] =
      params.exercise.rubricCriteria.map((c) => ({
        criterionId: c.id,
        description: c.description,
        met: confirmedCompleted ? 'full' : needsTroubleshoot ? 'missed' : 'partial',
        scorePercent,
        feedback: confirmedCompleted
          ? 'Confirmed setup completion on your machine.'
          : needsTroubleshoot
            ? 'Setup step needs troubleshooting in AI Tutor.'
            : 'Marked as reading ahead — complete setup before continuing.',
      }));

    return {
      outcome,
      scorePercent,
      passed: confirmedCompleted,
      verificationMethod: 'deterministic',
      feedbackSummary: confirmedCompleted
        ? 'Setup confirmed! Your environment is ready for the next lesson.'
        : needsTroubleshoot
          ? 'No problem — open AI Tutor below and share the exact command output or error so we can troubleshoot your setup.'
          : 'Marked as reading ahead. Come back and confirm completion once you finish these setup steps on your machine.',
      criterionResults,
      reasoningGaps: needsTroubleshoot
        ? ['Local or external setup step encountered an issue and needs troubleshooting.']
        : [],
      detectedMisconceptions: [],
      suggestedNextSteps: confirmedCompleted
        ? ['Continue to the next hands-on lesson.']
        : needsTroubleshoot
          ? ['Click "Troubleshoot setup in AI Tutor" and paste the command output or error message.']
          : ['Complete the setup steps in the Lesson Guide, then confirm completion.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      evaluatedAt: nowIso,
    };
  }

  let truePositives = 0;
  let falsePositives = 0;
  for (const sel of selectedSet) {
    if (expectedSet.has(sel)) truePositives += 1;
    else falsePositives += 1;
  }
  const missedCount = expectedSet.size - truePositives;

  let scorePercent: number;
  if (params.exercise.format === 'multiple_choice') {
    scorePercent =
      truePositives === 1 && falsePositives === 0 && selectedSet.size === 1
        ? 100
        : 0;
  } else {
    // Multi-select partial credit: (TP - 0.5 * FP) / expectedSize clamped to [0, 100]
    const rawRatio = (truePositives - 0.5 * falsePositives) / expectedSet.size;
    scorePercent = Math.max(0, Math.min(100, Math.round(rawRatio * 100)));
  }

  const outcome =
    scorePercent === 100
      ? 'correct'
      : scorePercent > 0
        ? 'partially_correct'
        : 'incorrect';

  const criterionResults: PracticeCriterionEvaluation[] =
    params.exercise.rubricCriteria.map((c) => ({
      criterionId: c.id,
      description: c.description,
      met:
        outcome === 'correct'
          ? 'full'
          : outcome === 'partially_correct'
            ? 'partial'
            : 'missed',
      scorePercent,
      feedback:
        outcome === 'correct'
          ? 'Selected option(s) match the expected answer.'
          : `Matched ${truePositives}/${expectedSet.size} expected option(s) with ${falsePositives} extra selection(s).`,
    }));

  const reasoningGaps: string[] = [];
  if (missedCount > 0) {
    reasoningGaps.push(
      `Missed ${missedCount} required option(s) from the expected answer set.`
    );
  }
  if (falsePositives > 0) {
    reasoningGaps.push(
      `Included ${falsePositives} distractor option(s) that do not hold under the problem constraints.`
    );
  }

  return {
    outcome,
    scorePercent,
    passed: outcome === 'correct',
    verificationMethod: 'deterministic',
    feedbackSummary:
      outcome === 'correct'
        ? 'Correct selection. Review the explanation to reinforce why the distractors fail.'
        : outcome === 'partially_correct'
          ? `Partially correct (${scorePercent}%): you identified ${truePositives} of ${expectedSet.size} expected option(s), with ${falsePositives} incorrect selection(s).`
          : 'Incorrect selection. Compare your choice against the explanation below and watch for the underlying conceptual distinction.',
    criterionResults,
    reasoningGaps,
    detectedMisconceptions: [],
    suggestedNextSteps:
      outcome === 'correct'
        ? [
            'Progress to an applied or open-response exercise to build deeper independent evidence.',
          ]
        : [
            'Review why the expected option(s) satisfy all constraints and retry with a follow-up exercise.',
          ],
    explanation: params.exercise.explanation,
    referenceSolution: params.exercise.referenceSolution,
    evaluatedAt: nowIso,
  };
}

/**
 * Parses a learner numeric response (supporting leading/trailing units, commas,
 * percentages, and scientific notation).
 */
export function parseNumericSubmission(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned) return null;
  const match = cleaned.match(/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/);
  if (!match) return null;
  const parsed = Number(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Deterministic scoring for numerical exercises with tolerance band and near-miss partial credit.
 */
export function evaluateNumericalSubmission(params: {
  exercise: PracticeExerciseFull;
  numericResponse: string;
  nowIso?: string;
}): PracticeEvaluationResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const expected = params.exercise.expectedNumericValue;
  const tolerance = Math.max(0, params.exercise.numericTolerance ?? 0.01);

  if (typeof expected !== 'number' || !Number.isFinite(expected)) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'numeric_tolerance',
      feedbackSummary:
        'Numerical reference value is not configured; marked ambiguous without penalty.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Request the next recommended exercise.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote: 'Missing finite expectedNumericValue on exercise.',
      evaluatedAt: nowIso,
    };
  }

  const submittedValue = parseNumericSubmission(params.numericResponse);
  if (submittedValue === null) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'numeric_tolerance',
      feedbackSummary:
        'Could not parse a numeric value from your response. Enter a number (e.g., 42.5) and resubmit.',
      criterionResults: [],
      reasoningGaps: ['Response did not contain a parseable numeric value.'],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Enter a numerical value with optional unit suffix.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote:
        'Response was not parseable as a number; no penalty recorded.',
      evaluatedAt: nowIso,
    };
  }

  const diff = Math.abs(submittedValue - expected);
  const nearMissBand = Math.max(tolerance * 3, Math.abs(expected) * 0.05);

  let outcome: PracticeEvaluationResult['outcome'];
  let scorePercent: number;

  if (diff <= tolerance + 1e-12) {
    outcome = 'correct';
    scorePercent = 100;
  } else if (diff <= nearMissBand) {
    outcome = 'partially_correct';
    scorePercent = 60;
  } else {
    outcome = 'incorrect';
    scorePercent = 0;
  }

  const unitSuffix = params.exercise.numericUnit
    ? ` ${params.exercise.numericUnit}`
    : '';

  return {
    outcome,
    scorePercent,
    passed: outcome === 'correct',
    verificationMethod: 'numeric_tolerance',
    feedbackSummary:
      outcome === 'correct'
        ? `Correct! Your value (${submittedValue}${unitSuffix}) is within the accepted tolerance (±${tolerance}) of ${expected}${unitSuffix}.`
        : outcome === 'partially_correct'
          ? `Close (${submittedValue}${unitSuffix} vs expected ${expected}${unitSuffix}, tolerance ±${tolerance}). Check rounding or intermediate precision.`
          : `Incorrect (${submittedValue}${unitSuffix} vs expected ${expected}${unitSuffix}, tolerance ±${tolerance}). Review the derivation steps below.`,
    criterionResults: params.exercise.rubricCriteria.map((c) => ({
      criterionId: c.id,
      description: c.description,
      met:
        outcome === 'correct'
          ? 'full'
          : outcome === 'partially_correct'
            ? 'partial'
            : 'missed',
      scorePercent,
      feedback: `Absolute error: ${Number(diff.toFixed(6))} (tolerance ±${tolerance}).`,
    })),
    reasoningGaps:
      outcome === 'correct'
        ? []
        : [
            `Submitted ${submittedValue}${unitSuffix}, which differs from ${expected}${unitSuffix} by ${Number(diff.toFixed(6))}.`,
          ],
    detectedMisconceptions: [],
    suggestedNextSteps:
      outcome === 'correct'
        ? ['Try a derivation or applied scenario next to verify underlying reasoning.']
        : ['Check unit conversions, sign conventions, and intermediate arithmetic steps.'],
    explanation: params.exercise.explanation,
    referenceSolution: params.exercise.referenceSolution,
    evaluatedAt: nowIso,
  };
}

function normalizeShellCommand(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:\$|PS(?: [^>]+)?>|>|#)\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/^['"]|['"]$/g, '')
    .trim();
}

/**
 * Deterministic scoring for `terminal_command` challenges, including helpful
 * Unix/macOS vs Windows virtual-environment activation diagnostics.
 */
export function evaluateTerminalCommandSubmission(params: {
  exercise: PracticeExerciseFull;
  commandResponse: string;
  nowIso?: string;
}): PracticeEvaluationResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const accepted = (params.exercise.acceptedCommands ?? [])
    .map(normalizeShellCommand)
    .filter(Boolean);

  if (accepted.length === 0) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'deterministic',
      feedbackSummary:
        'This terminal challenge has no accepted command patterns configured; marked ambiguous without penalty.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Request the next recommended exercise.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote: 'Missing acceptedCommands on terminal_command exercise.',
      evaluatedAt: nowIso,
    };
  }

  const normalizedSubmitted = normalizeShellCommand(params.commandResponse);
  const exactMatch = accepted.some((cmd) => cmd === normalizedSubmitted);

  // Detect Unix/macOS (`source .venv/bin/activate`) vs Windows (`.venv\Scripts\activate`) cross-OS mixup
  const expectsUnixVenv = accepted.some((c) => /bin\/activate$/.test(c));
  const expectsWinVenv = accepted.some((c) => /scripts[\\/]activate/i.test(c));
  const submittedWinVenv = /scripts[\\/]activate(?:\.bat|\.ps1)?$/i.test(
    normalizedSubmitted
  );
  const submittedUnixVenv = /^(?:source|\.)\s+\S*bin\/activate$/.test(
    normalizedSubmitted
  );
  const isCrossOsVenvMixup =
    (expectsUnixVenv && submittedWinVenv) ||
    (expectsWinVenv && submittedUnixVenv);

  const requiredTokens = params.exercise.requiredCommandTokens ?? [];
  const matchedReqTokens =
    requiredTokens.length > 0
      ? requiredTokens.filter((tok) => normalizedSubmitted.includes(tok)).length
      : 0;

  const outcome: PracticeEvaluationResult['outcome'] = exactMatch
    ? 'correct'
    : isCrossOsVenvMixup ||
        (requiredTokens.length > 0 &&
          matchedReqTokens >= Math.ceil(requiredTokens.length / 2))
      ? 'partially_correct'
      : 'incorrect';

  const scorePercent =
    outcome === 'correct' ? 100 : outcome === 'partially_correct' ? 50 : 0;

  const feedbackSummary = exactMatch
    ? params.exercise.simulatedStdout
      ? `Command matched and verified! Simulated output: ${params.exercise.simulatedStdout}`
      : 'Command matched and verified!'
    : isCrossOsVenvMixup
      ? expectsUnixVenv
        ? 'Close! You entered the Windows virtual-environment activation path (`.venv\\Scripts\\activate`), whereas Unix/macOS shells (bash/zsh) activate with `source .venv/bin/activate`.'
        : 'Close! You entered the Unix/macOS activation command (`source .venv/bin/activate`), whereas Windows uses `.venv\\Scripts\\activate` (CMD) or `.venv\\Scripts\\Activate.ps1` (PowerShell).'
      : 'Command did not match the expected syntax, flags, or arguments. Check the command structure and try again.';

  return {
    outcome,
    scorePercent,
    passed: outcome === 'correct',
    verificationMethod: 'deterministic',
    feedbackSummary,
    criterionResults: params.exercise.rubricCriteria.map((c) => ({
      criterionId: c.id,
      description: c.description,
      met:
        outcome === 'correct'
          ? 'full'
          : outcome === 'partially_correct'
            ? 'partial'
            : 'missed',
      scorePercent,
      feedback:
        outcome === 'correct'
          ? 'Command syntax and arguments verified.'
          : feedbackSummary,
    })),
    reasoningGaps:
      outcome === 'correct'
        ? []
        : [
            isCrossOsVenvMixup
              ? 'Used activation path for a different operating system shell.'
              : `Submitted command "${normalizedSubmitted || '(empty)'}" did not satisfy all command constraints.`,
          ],
    detectedMisconceptions: [],
    suggestedNextSteps:
      outcome === 'correct'
        ? ['Proceed to the next lesson to apply this environment or workflow.']
        : ['Verify the command name, subcommand/flags, and target path.'],
    explanation: params.exercise.explanation,
    referenceSolution: params.exercise.referenceSolution,
    evaluatedAt: nowIso,
  };
}

/**
 * Deterministic scoring for `sequence` step-ordering challenges.
 */
export function evaluateSequenceSubmission(params: {
  exercise: PracticeExerciseFull;
  orderedItemIds: string[];
  nowIso?: string;
}): PracticeEvaluationResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const expected = (params.exercise.correctSequenceIds ?? [])
    .map((id) => id.trim())
    .filter(Boolean);

  if (expected.length < 2) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'deterministic',
      feedbackSummary:
        'This sequence challenge has no valid target step order configured; marked ambiguous without penalty.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Request the next recommended exercise.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote: 'Missing correctSequenceIds on sequence exercise.',
      evaluatedAt: nowIso,
    };
  }

  const submitted = params.orderedItemIds.map((id) => id.trim()).filter(Boolean);
  let exactPositions = 0;
  let firstMismatchStep: number | null = null;
  for (let i = 0; i < expected.length; i++) {
    if (submitted[i] === expected[i]) {
      exactPositions++;
    } else if (firstMismatchStep === null) {
      firstMismatchStep = i + 1;
    }
  }

  const sameLengthAndSet =
    submitted.length === expected.length &&
    new Set(submitted).size === expected.length &&
    expected.every((id) => submitted.includes(id));

  const isExact = sameLengthAndSet && exactPositions === expected.length;
  const ratio = sameLengthAndSet ? exactPositions / expected.length : 0;
  const scorePercent = isExact ? 100 : Math.round(ratio * 100);
  const outcome: PracticeEvaluationResult['outcome'] = isExact
    ? 'correct'
    : scorePercent >= 50
      ? 'partially_correct'
      : 'incorrect';

  return {
    outcome,
    scorePercent,
    passed: isExact,
    verificationMethod: 'deterministic',
    feedbackSummary: isExact
      ? `Correct order! All ${expected.length} steps are in the exact required sequence.`
      : sameLengthAndSet
        ? `${exactPositions} of ${expected.length} steps are in the right position (first mismatch at Step ${firstMismatchStep ?? 1}).`
        : `Please arrange all ${expected.length} steps before submitting.`,
    criterionResults: params.exercise.rubricCriteria.map((c) => ({
      criterionId: c.id,
      description: c.description,
      met:
        outcome === 'correct'
          ? 'full'
          : outcome === 'partially_correct'
            ? 'partial'
            : 'missed',
      scorePercent,
      feedback: `${exactPositions}/${expected.length} steps in exact position.`,
    })),
    reasoningGaps: isExact
      ? []
      : [
          `Sequence diverges starting at position ${firstMismatchStep ?? 1} (${exactPositions}/${expected.length} exact matches).`,
        ],
    detectedMisconceptions: [],
    suggestedNextSteps: isExact
      ? ['Continue to the next challenge.']
      : ['Check which prerequisite step must complete before dependent steps run.'],
    explanation: params.exercise.explanation,
    referenceSolution: params.exercise.referenceSolution,
    evaluatedAt: nowIso,
  };
}

export function sanitizeSandboxTextForLearner(
  rawText: string,
  harnessCode?: string,
  learnerCode?: string,
  referenceSolution?: string
): string {
  if (!rawText) return '';
  let out = rawText
    .replace(
      /File\s+"[^"]*__harness__[^"]*"[^\n]*(?:\n[ \t]+[^\n]+)*/g,
      'Private test harness frame (source redacted)'
    )
    .replace(
      /(?:[A-Za-z]:)?[^\s"'<>]*?skillforge-(?:prac|lab)-[A-Za-z0-9_-]+[\\/]?/g,
      '<workspace>/'
    );
  const learner = learnerCode ?? '';
  const redactSecret = (secretText: string | undefined, marker: string, minLineLen: number) => {
    const trimmedSecret = secretText?.trim();
    if (!trimmedSecret) return;
    if (out.includes(trimmedSecret) && !learner.includes(trimmedSecret)) {
      out = out.split(trimmedSecret).join(marker);
    }
    const secretLines = trimmedSecret
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= minLineLen);
    for (const line of secretLines) {
      if (!learner.includes(line) && out.includes(line)) {
        out = out.split(line).join(marker);
      }
    }
  };
  redactSecret(harnessCode, '[private test harness redacted]', 6);
  redactSecret(referenceSolution, '[reference solution redacted]', 10);
  return out;
}

function buildSandboxEvaluationResult(params: {
  exercise: PracticeExerciseFull;
  execResult: LabExecutionResult;
  learnerCode?: string;
  nowIso: string;
}): PracticeEvaluationResult {
  const { exercise, execResult, learnerCode, nowIso } = params;
  const total = execResult.totalTests;
  const passedCount = execResult.passedTests;
  const isPrivateHarnessSecurityBlock =
    execResult.status === 'security_blocked' &&
    (execResult.blockedSource === 'private_harness' ||
      Boolean(execResult.blockedReason?.startsWith('[harness.txt]')));
  const isInfrastructureFailure = Boolean(
    execResult.infrastructureFailure ||
      execResult.status === 'unavailable_runtime' ||
      execResult.status === 'unsupported_challenge' ||
      isPrivateHarnessSecurityBlock
  );
  const isLearnerSecurityBlock =
    execResult.status === 'security_blocked' && !isInfrastructureFailure;
  const isExecutedZeroTestFailure =
    total === 0 &&
    !isInfrastructureFailure &&
    !isLearnerSecurityBlock &&
    (execResult.status === 'compile_error' ||
      execResult.status === 'runtime_error' ||
      execResult.status === 'timeout');

  const scorePercent =
    total > 0 && !isInfrastructureFailure && !isLearnerSecurityBlock
      ? Math.round((passedCount / total) * 100)
      : 0;

  const outcome: PracticeEvaluationResult['outcome'] = isInfrastructureFailure
    ? 'ambiguous'
    : isLearnerSecurityBlock || isExecutedZeroTestFailure
      ? 'incorrect'
      : execResult.passed && scorePercent === 100
        ? 'correct'
        : scorePercent >= 50
          ? 'partially_correct'
          : 'incorrect';

  const safeStdout = sanitizeSandboxTextForLearner(
    execResult.stdout,
    exercise.sandboxTestCode,
    learnerCode,
    exercise.referenceSolution
  );
  const safeStderr = sanitizeSandboxTextForLearner(
    execResult.stderr,
    exercise.sandboxTestCode,
    learnerCode,
    exercise.referenceSolution
  );

  const sanitizeOptionalIo = (value?: string): string | undefined => {
    const trimmed = value?.trim();
    if (!trimmed) return undefined;
    const sanitized = sanitizeSandboxTextForLearner(
      trimmed,
      exercise.sandboxTestCode,
      learnerCode,
      exercise.referenceSolution
    ).trim();
    if (
      !sanitized ||
      sanitized.includes('[private test harness redacted]') ||
      sanitized.includes('[reference solution redacted]')
    ) {
      return undefined;
    }
    return sanitized;
  };

  // Never turn rubric criteria into fake failed test cases when 0 tests ran due to
  // infrastructure failure, security block, syntax/compile error, runtime crash, or timeout.
  const criterionResults: PracticeCriterionEvaluation[] =
    execResult.testResults.length > 0 && !isInfrastructureFailure && !isLearnerSecurityBlock
      ? execResult.testResults.map((t, idx) => {
          const safeInput = sanitizeOptionalIo(t.input);
          const safeExpected = sanitizeOptionalIo(t.expected);
          const safeActual = sanitizeOptionalIo(t.actual);
          return {
            criterionId: `test-${idx + 1}`,
            description: t.name,
            met: t.passed ? 'full' : 'missed',
            scorePercent: t.passed ? 100 : 0,
            feedback: t.passed
              ? `Passed in ${t.durationMs}ms.`
              : sanitizeSandboxTextForLearner(
                  t.message || 'Assertion failed.',
                  exercise.sandboxTestCode,
                  learnerCode
                ),
            ...(safeInput ? { input: safeInput } : {}),
            ...(safeExpected ? { expected: safeExpected } : {}),
            ...(safeActual ? { actual: safeActual } : {}),
          };
        })
      : [];

  const reasoningGaps = execResult.testResults
    .filter((t) => !t.passed)
    .map(
      (t) =>
        `Test "${t.name}" failed: ${sanitizeSandboxTextForLearner(
          t.message || 'assertion error',
          exercise.sandboxTestCode,
          learnerCode
        )}`
    );

  if (reasoningGaps.length === 0 && !execResult.passed) {
    reasoningGaps.push(
      safeStderr.trim() ||
        execResult.blockedReason ||
        `Execution finished with status ${execResult.status}.`
    );
  }

  const infraMessage = execResult.missingDependency
    ? `Execution environment is missing required dependency "${execResult.missingDependency}". This is a runtime availability issue, not a problem with your solution; no mastery credit was awarded or deducted.`
    : isPrivateHarnessSecurityBlock
      ? 'Private server test harness triggered a sandbox infrastructure rule and did not execute. No mastery credit was awarded or deducted.'
      : execResult.status === 'unavailable_runtime' || execResult.status === 'unsupported_challenge'
        ? `${execResult.blockedReason || safeStderr || `Required execution environment for ${execResult.language} is unavailable.`} No mastery credit was awarded or deducted.`
        : 'Execution infrastructure failed before tests could run. No mastery credit was awarded or deducted.';

  const feedbackSummary = isInfrastructureFailure
    ? infraMessage
    : isLearnerSecurityBlock
      ? `Sandbox blocked execution for security policy reasons: ${execResult.blockedReason ?? 'restricted primitive detected'}.`
      : execResult.passed
        ? `Sandbox tests passed (${passedCount}/${total} in ${execResult.durationMs}ms).`
        : execResult.status === 'compile_error'
          ? 'Syntax or compilation error prevented tests from running. Inspect the stderr traceback below.'
          : execResult.status === 'timeout'
            ? `Execution exceeded the ${execResult.sandboxIsolation.timeoutMs}ms time limit before tests completed.`
            : execResult.status === 'runtime_error' && total === 0
              ? 'Your code raised an unhandled runtime exception before tests could run. Inspect the traceback below.'
              : `Sandbox execution completed (${execResult.status}): ${passedCount}/${total} tests passed.`;

  const executed =
    !isInfrastructureFailure &&
    execResult.status !== 'security_blocked' &&
    execResult.status !== 'unavailable_runtime' &&
    execResult.status !== 'unsupported_challenge';

  const note = isPrivateHarnessSecurityBlock
    ? 'Private test harness was blocked by sandbox policy before execution (infrastructure error).'
    : execResult.status === 'security_blocked'
      ? 'Learner code was blocked by sandbox security policy before execution.'
      : execResult.status === 'unavailable_runtime'
        ? execResult.missingDependency
          ? `Required Python dependency "${execResult.missingDependency}" is not installed on the execution runtime.`
          : 'Sandbox runtime was unavailable; code was not executed.'
        : execResult.status === 'unsupported_challenge'
          ? execResult.blockedReason || 'Challenge is unsupported in this execution runtime.'
          : execResult.sandboxIsolation.mode === 'dev_subprocess'
            ? execResult.sandboxIsolation.developmentWarning ||
              'Executed in local development host subprocess fallback (not production-safe; lacks container/OS isolation).'
            : `Executed in ${execResult.sandboxIsolation.containerRuntime ?? 'container'} sandbox.`;

  return {
    outcome,
    scorePercent,
    passed: executed && execResult.passed && total > 0 && passedCount === total,
    verificationMethod: 'sandbox_execution',
    feedbackSummary,
    criterionResults,
    reasoningGaps,
    detectedMisconceptions: [],
    suggestedNextSteps: isInfrastructureFailure
      ? [
          'Verify runtime or package availability in the server execution environment, then resubmit once available.',
        ]
      : execResult.passed
        ? ['Inspect the reference solution for alternative idioms or edge-case handling.']
        : isLearnerSecurityBlock
          ? [
              'Remove restricted system, network, or dynamic execution primitives (eval, exec, __import__, subprocess) and resubmit.',
            ]
          : [
              'Inspect the failing test assertions and stderr output above, then refine your logic.',
            ],
    explanation: exercise.explanation,
    referenceSolution: executed ? exercise.referenceSolution : '',
    ...(isInfrastructureFailure ? { uncertaintyNote: infraMessage } : {}),
    sandboxSummary: {
      executed,
      language: execResult.language,
      status: execResult.status,
      passedTests: passedCount,
      totalTests: total,
      stdout: safeStdout,
      stderr: safeStderr,
      durationMs: execResult.durationMs,
      isolationMode: execResult.sandboxIsolation.mode,
      note,
      ...(execResult.blockedSource
        ? { blockedSource: execResult.blockedSource }
        : isPrivateHarnessSecurityBlock
          ? { blockedSource: 'private_harness' as const }
          : isLearnerSecurityBlock
            ? { blockedSource: 'learner_code' as const }
            : isInfrastructureFailure
              ? { blockedSource: 'infrastructure' as const }
              : {}),
      ...(execResult.missingDependency
        ? { missingDependency: execResult.missingDependency }
        : {}),
      ...(isInfrastructureFailure ? { infrastructureFailure: true } : {}),
    },
    evaluatedAt: nowIso,
  };
}

export function normalizeBlankAnswer(
  raw: string,
  caseSensitive?: boolean
): string {
  const cleaned = raw
    .trim()
    .replace(/^(`+)([^`]+)\1$/, '$2')
    .replace(/^(['"])(.+)\1$/, '$2')
    .replace(/\s+/g, ' ')
    .trim();
  return caseSensitive ? cleaned : cleaned.toLowerCase();
}

function gradeBlankRecord(
  blanks: ReadonlyArray<ConceptCheckBlankFull>,
  answers: Record<string, string> | undefined
): {
  scorePercent: number;
  expectedSummary: string;
  actualSummary: string;
  allCorrect: boolean;
  anyCorrect: boolean;
} {
  if (blanks.length === 0) {
    return {
      scorePercent: 0,
      expectedSummary: 'Configured blank answer key missing',
      actualSummary: '',
      allCorrect: false,
      anyCorrect: false,
    };
  }
  let correctCount = 0;
  const expectedParts: string[] = [];
  const actualParts: string[] = [];
  for (const b of blanks) {
    const rawAns = answers?.[b.id] ?? '';
    const normAns = normalizeBlankAnswer(rawAns, b.caseSensitive);
    const accepted = b.acceptedAnswers.map((a) =>
      normalizeBlankAnswer(a, b.caseSensitive)
    );
    const matched = normAns.length > 0 && accepted.includes(normAns);
    if (matched) correctCount += 1;
    expectedParts.push(
      blanks.length > 1
        ? `${b.label || b.id}: ${b.acceptedAnswers[0]}`
        : b.acceptedAnswers[0]
    );
    actualParts.push(
      blanks.length > 1
        ? `${b.label || b.id}: ${rawAns.trim() || '(blank)'}`
        : rawAns.trim() || '(blank)'
    );
  }
  const scorePercent = Math.round((correctCount / blanks.length) * 100);
  return {
    scorePercent,
    expectedSummary: expectedParts.join(' | '),
    actualSummary: actualParts.join(' | '),
    allCorrect: correctCount === blanks.length,
    anyCorrect: correctCount > 0,
  };
}

export function evaluateFillInBlankSubmission(params: {
  exercise: PracticeExerciseFull;
  blankAnswers: Record<string, string>;
  nowIso?: string;
}): PracticeEvaluationResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const blanks = params.exercise.blanks ?? [];
  if (blanks.length === 0) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'deterministic',
      feedbackSummary:
        'This fill-in-the-blank item has no answer key configured; marking as ambiguous without penalty.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Request the next recommended exercise.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote: 'Missing server answer key for fill-in-the-blank item.',
      evaluatedAt: nowIso,
    };
  }

  const graded = gradeBlankRecord(blanks, params.blankAnswers);
  const outcome = graded.allCorrect
    ? 'correct'
    : graded.anyCorrect
      ? 'partially_correct'
      : 'incorrect';

  const criterionResults: PracticeCriterionEvaluation[] = blanks.map((b) => {
    const rawAns = params.blankAnswers[b.id] ?? '';
    const normAns = normalizeBlankAnswer(rawAns, b.caseSensitive);
    const matched =
      normAns.length > 0 &&
      b.acceptedAnswers.some(
        (a) => normalizeBlankAnswer(a, b.caseSensitive) === normAns
      );
    return {
      criterionId: b.id,
      description: b.label ? `Blank: ${b.label}` : `Blank (${b.id})`,
      met: matched ? 'full' : 'missed',
      scorePercent: matched ? 100 : 0,
      expected: b.acceptedAnswers[0],
      actual: rawAns.trim() || '(blank)',
      feedback: matched
        ? 'Exact match with accepted answer.'
        : `Expected "${b.acceptedAnswers[0]}" (or equivalent accepted phrasing).`,
    };
  });

  return {
    outcome,
    scorePercent: graded.scorePercent,
    passed: outcome === 'correct',
    verificationMethod: 'deterministic',
    feedbackSummary:
      outcome === 'correct'
        ? 'All blanks filled correctly.'
        : outcome === 'partially_correct'
          ? `Partially correct (${graded.scorePercent}%): review the missed blank(s) below.`
          : 'Incorrect response. Compare your answer with the expected term below.',
    criterionResults,
    reasoningGaps:
      outcome === 'correct'
        ? []
        : ['One or more blank answers did not match the expected concept terminology.'],
    detectedMisconceptions: [],
    suggestedNextSteps:
      outcome === 'correct'
        ? ['Continue to the next lesson.']
        : ['Review the lesson explanation and try again.'],
    explanation: params.exercise.explanation,
    referenceSolution:
      params.exercise.referenceSolution || graded.expectedSummary,
    evaluatedAt: nowIso,
  };
}

function gradeConceptQuestion(
  q: ConceptCheckQuestionFull,
  answer: ConceptCheckAnswerItem | undefined
): PracticeCriterionEvaluation {
  if (q.type === 'fill_in_blank') {
    const graded = gradeBlankRecord(q.blanks ?? [], answer?.blankAnswers);
    return {
      criterionId: q.id,
      description: `${q.conceptTag}: ${q.prompt}`,
      met: graded.allCorrect ? 'full' : graded.anyCorrect ? 'partial' : 'missed',
      scorePercent: graded.scorePercent,
      expected: graded.expectedSummary,
      actual: graded.actualSummary || '(blank)',
      feedback: q.explanation,
    };
  }

  const expectedSet = new Set(
    (q.correctOptionIds ?? []).map((id) => id.trim()).filter(Boolean)
  );
  const selectedIds = (answer?.selectedOptionIds ?? [])
    .map((id) => id.trim())
    .filter(Boolean);
  const selectedSet = new Set(selectedIds);
  const labelForId = (id: string) =>
    q.options?.find((o) => o.id === id)?.label ?? id;

  let tp = 0;
  let fp = 0;
  for (const sel of selectedSet) {
    if (expectedSet.has(sel)) tp += 1;
    else fp += 1;
  }

  const scorePercent =
    expectedSet.size === 0
      ? 0
      : q.type === 'multiple_choice'
        ? tp === 1 && fp === 0 && selectedSet.size === 1
          ? 100
          : 0
        : Math.max(
            0,
            Math.min(100, Math.round(((tp - 0.5 * fp) / expectedSet.size) * 100))
          );

  const met: PracticeCriterionEvaluation['met'] =
    scorePercent === 100 ? 'full' : scorePercent > 0 ? 'partial' : 'missed';

  return {
    criterionId: q.id,
    description: `${q.conceptTag}: ${q.prompt}`,
    met,
    scorePercent,
    expected: Array.from(expectedSet).map(labelForId).join('; '),
    actual:
      selectedSet.size > 0
        ? Array.from(selectedSet).map(labelForId).join('; ')
        : '(no selection)',
    feedback: q.explanation,
  };
}

export function evaluateConceptCheckSubmission(params: {
  exercise: PracticeExerciseFull;
  conceptAnswers: Record<string, ConceptCheckAnswerItem>;
  nowIso?: string;
}): PracticeEvaluationResult {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const questions = params.exercise.conceptQuestions ?? [];
  if (questions.length === 0) {
    return {
      outcome: 'ambiguous',
      scorePercent: 0,
      passed: false,
      verificationMethod: 'deterministic',
      feedbackSummary:
        'This concept check has no questions configured; marking as ambiguous without penalty.',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: ['Request the next recommended exercise.'],
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      uncertaintyNote: 'Missing conceptQuestions on concept_check item.',
      evaluatedAt: nowIso,
    };
  }

  const answeredCount = questions.filter((q) => {
    const ans = params.conceptAnswers[q.id];
    if (q.type === 'fill_in_blank') {
      const blanks = q.blanks ?? [];
      return (
        blanks.length > 0 &&
        blanks.every((b) => Boolean(ans?.blankAnswers?.[b.id]?.trim()))
      );
    }
    return (
      Array.isArray(ans?.selectedOptionIds) &&
      ans.selectedOptionIds.filter((s) => s.trim().length > 0).length > 0
    );
  }).length;
  const allAnswered = answeredCount === questions.length;

  const criterionResults = questions.map((q) =>
    gradeConceptQuestion(q, params.conceptAnswers[q.id])
  );
  const avgScore = Math.round(
    criterionResults.reduce((sum, c) => sum + c.scorePercent, 0) /
      criterionResults.length
  );
  const fullCount = criterionResults.filter((c) => c.met === 'full').length;
  const passed = allAnswered && avgScore >= 80;
  const outcome = passed
    ? 'correct'
    : avgScore > 0
      ? 'partially_correct'
      : 'incorrect';

  const reasoningGaps: string[] = [];
  if (!allAnswered) {
    reasoningGaps.push(
      `Incomplete submission: answered ${answeredCount} of ${questions.length} questions; all questions must be answered to pass.`
    );
  }
  for (const c of criterionResults) {
    if (c.met !== 'full') {
      const q = questions.find((item) => item.id === c.criterionId);
      reasoningGaps.push(
        q
          ? `Review "${q.conceptTag}": ${q.explanation}`
          : `Review: ${c.description}`
      );
    }
  }

  return {
    outcome,
    scorePercent: avgScore,
    passed,
    verificationMethod: 'deterministic',
    feedbackSummary:
      passed && fullCount === questions.length
        ? `Passed concept check (${fullCount}/${questions.length} questions answered correctly, ${avgScore}%).`
        : passed
          ? `Passed concept check (${fullCount}/${questions.length} full, ${avgScore}%). Review the missed question(s) below.`
          : !allAnswered
            ? `Incomplete submission (${answeredCount}/${questions.length} answered, ${avgScore}%). Answer all questions to pass.`
            : outcome === 'partially_correct'
              ? `Partially correct (${fullCount}/${questions.length} full, ${avgScore}% — 80% required to pass). Review the highlighted questions below.`
              : `Needs revision (${fullCount}/${questions.length} full, ${avgScore}%). Review the lesson explanations for each missed question below.`,
    criterionResults,
    reasoningGaps,
    detectedMisconceptions: [],
    suggestedNextSteps: passed
      ? ['Continue to the next lesson.']
      : ['Review the missed concept explanations above and resubmit.'],
    explanation: params.exercise.explanation,
    referenceSolution:
      params.exercise.referenceSolution ||
      criterionResults
        .map((c) => `${c.description} -> ${c.expected ?? ''}`)
        .join('\n'),
    evaluatedAt: nowIso,
  };
}

/**
 * Evaluates a learner's practice submission using the appropriate verification method:
 * - concept_check -> deterministic multi-question MCQ + fill-in-the-blank grading (pass >= 80%)
 * - fill_in_blank -> deterministic normalized blank matching
 * - multiple_choice / multiple_select -> deterministic exact & partial credit
 * - numerical -> deterministic numeric parser + tolerance band
 * - code_writing / debugging -> real sandbox execution when runtime & harness are available;
 *   explicitly labeled AI advisory review (`ai_advisory_unexecuted`) when not executed
 * - written / derivation / scenario / error_identification / architecture / config / practical_task
 *   -> Gemini structured rubric evaluation with partial credit & misconception extraction
 */
export async function evaluatePracticeSubmission(params: {
  exercise: PracticeExerciseFull;
  submission: PracticeSubmissionPayload;
  subject: string;
  attemptId: string;
  client?: PracticeGeminiClientLike;
  sandboxRunner?: PracticeSandboxRunnerFn;
  nowIso?: string;
}): Promise<PracticeEvaluationResult> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const { exercise, submission } = params;

  if (exercise.format === 'concept_check') {
    return evaluateConceptCheckSubmission({
      exercise,
      conceptAnswers: submission.conceptAnswers ?? {},
      nowIso,
    });
  }

  if (exercise.format === 'fill_in_blank') {
    const blankAnswers: Record<string, string> = {
      ...(submission.blankAnswers ?? {}),
    };
    if (
      Object.keys(blankAnswers).length === 0 &&
      submission.textResponse?.trim() &&
      exercise.blanks?.[0]
    ) {
      blankAnswers[exercise.blanks[0].id] = submission.textResponse.trim();
    }
    return evaluateFillInBlankSubmission({
      exercise,
      blankAnswers,
      nowIso,
    });
  }

  if (
    exercise.format === 'multiple_choice' ||
    exercise.format === 'multiple_select'
  ) {
    return evaluateObjectiveSubmission({
      exercise,
      selectedOptionIds: submission.selectedOptionIds ?? [],
      nowIso,
    });
  }

  if (exercise.format === 'numerical') {
    const rawNum =
      submission.numericResponse ?? submission.textResponse ?? '';
    return evaluateNumericalSubmission({
      exercise,
      numericResponse: rawNum,
      nowIso,
    });
  }

  if (exercise.format === 'terminal_command') {
    const rawCmd =
      submission.commandResponse ??
      submission.textResponse ??
      submission.codeResponse ??
      '';
    if (exercise.acceptedCommands && exercise.acceptedCommands.length > 0) {
      return evaluateTerminalCommandSubmission({
        exercise,
        commandResponse: rawCmd,
        nowIso,
      });
    }
    return evaluateWrittenPracticeResponse({
      exercise,
      submission: { textResponse: rawCmd },
      subject: params.subject,
      isUnexecutedCodeAdvisory: false,
      client: params.client,
      nowIso,
    });
  }

  if (exercise.format === 'sequence') {
    const orderedIds =
      submission.orderedItemIds ?? submission.selectedOptionIds ?? [];
    return evaluateSequenceSubmission({
      exercise,
      orderedItemIds: orderedIds,
      nowIso,
    });
  }

  if (exercise.format === 'code_writing' || exercise.format === 'debugging') {
    const learnerCode = (
      submission.codeResponse ??
      submission.textResponse ??
      ''
    ).trim();
    const language = exercise.codeLanguage;
    const harnessCode = exercise.sandboxTestCode?.trim();

    if (language && harnessCode) {
      const entryFileName = resolveChallengeEntryFileName({
        language,
        entryFileName: exercise.entryFileName,
        targetSignature: exercise.targetSignature,
        prompt: exercise.prompt,
        visibleChecks: exercise.visibleChecks,
        publicExamples: exercise.publicExamples ?? exercise.expectedExamples,
      });
      const entryFileRe = new RegExp(
        `\\b(?:solution|${entryFileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\.(py|js|ts)$/i, '')})\\.(?:py|js|ts)\\b`,
        'i'
      );
      const runner = params.sandboxRunner ?? executePracticeCodeInSandbox;
      const execResult = await runner({
        submissionId: params.attemptId,
        language,
        learnerCode,
        harnessCode,
        entryFileName,
        requiredPackages: exercise.runtimeRequirements?.packages,
        ...(process.env.NODE_ENV === 'test' ? { allowDevSubprocessInTest: true } : {}),
      });

      const isPrivateHarnessSecurityBlock =
        execResult.status === 'security_blocked' &&
        (execResult.blockedSource === 'private_harness' ||
          Boolean(execResult.blockedReason?.startsWith('[harness.txt]')));
      const isBrokenPrivateHarness =
        isPrivateHarnessSecurityBlock ||
        (execResult.testResults.length === 0 &&
          /__harness__/i.test(execResult.stderr) &&
          !entryFileRe.test(execResult.stderr) &&
          /\b(?:SyntaxError|IndentationError|TabError)\b/.test(execResult.stderr));

      const mustReturnExplicitInfrastructureResult =
        Boolean(execResult.missingDependency) ||
        execResult.status === 'unsupported_challenge' ||
        (isPrivateHarnessSecurityBlock && !params.client) ||
        (execResult.status === 'unavailable_runtime' && !params.client);

      if (
        mustReturnExplicitInfrastructureResult ||
        (execResult.status !== 'unavailable_runtime' && !isBrokenPrivateHarness)
      ) {
        return buildSandboxEvaluationResult({
          exercise,
          execResult,
          learnerCode,
          nowIso,
        });
      }

      const fallbackReason = isPrivateHarnessSecurityBlock
        ? 'Automated test harness used a restricted helper call and could not be executed safely; evaluated via AI static code review instead.'
        : isBrokenPrivateHarness
          ? 'Automated test harness could not be compiled; evaluated via AI static code review instead.'
          : execResult.stderr;

      // Runtime unavailable (or broken private harness) -> fall back honestly to AI advisory unexecuted review
      try {
        const advisory = await evaluateWrittenPracticeResponse({
          exercise,
          submission: { codeResponse: learnerCode },
          subject: params.subject,
          isUnexecutedCodeAdvisory: true,
          sandboxUnavailabilityReason: fallbackReason,
          client: params.client,
          nowIso,
        });
        advisory.sandboxSummary = {
          executed: false,
          language,
          status: isPrivateHarnessSecurityBlock
            ? 'security_blocked'
            : isBrokenPrivateHarness
              ? 'compile_error'
              : 'unavailable_runtime',
          passedTests: 0,
          totalTests: 0,
          stdout: '',
          stderr: isBrokenPrivateHarness ? '' : execResult.stderr,
          durationMs: 0,
          ...(isPrivateHarnessSecurityBlock
            ? { blockedSource: 'private_harness' as const, infrastructureFailure: true }
            : { infrastructureFailure: true }),
          note: isPrivateHarnessSecurityBlock
            ? `Private test harness failed sandbox security validation for ${language}; evaluated via AI static code review only (NOT executed).`
            : isBrokenPrivateHarness
              ? `Private test harness had a syntax error for ${language}; evaluated via AI static code review only (NOT executed).`
              : `Runtime for ${language} is unavailable on this server; evaluated via AI static code review only (NOT executed).`,
        };
        return advisory;
      } catch {
        return buildSandboxEvaluationResult({
          exercise,
          execResult,
          learnerCode,
          nowIso,
        });
      }
    }

    // No executable harness -> honest AI advisory unexecuted review
    const advisory = await evaluateWrittenPracticeResponse({
      exercise,
      submission: { codeResponse: learnerCode },
      subject: params.subject,
      isUnexecutedCodeAdvisory: true,
      sandboxUnavailabilityReason:
        'Exercise has no automated test harness configured.',
      client: params.client,
      nowIso,
    });
    if (language) {
      advisory.sandboxSummary = {
        executed: false,
        language,
        status: 'unavailable_runtime',
        passedTests: 0,
        totalTests: 0,
        stdout: '',
        stderr: '',
        durationMs: 0,
        note: 'Evaluated via AI static code review only; code was NOT executed in a runtime.',
      };
    }
    return advisory;
  }

  // All written, derivation, scenario, error_identification, architecture, config, practical tasks
  return evaluateWrittenPracticeResponse({
    exercise,
    submission,
    subject: params.subject,
    isUnexecutedCodeAdvisory: false,
    client: params.client,
    nowIso,
  });
}
