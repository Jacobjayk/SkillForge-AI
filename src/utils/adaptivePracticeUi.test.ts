import test from 'node:test';
import assert from 'node:assert/strict';
import type { PracticeSessionPublic } from '../../shared/types';
import {
  buildSubmittedSandboxTestResults,
  formatPracticeAssistanceLabel,
  formatPracticeFormatLabel,
  formatPracticeModeLabel,
  formatPracticeOutcomeLabel,
  formatPracticeSessionMetadata,
  formatReferenceCode,
  formatVerificationMethodLabel,
  getPracticeActionState,
  isCodePracticeFormat,
  isObjectivePracticeFormat,
  makePracticeClientRequestId,
  pickPreferredPracticeSession,
  resolveChallengeEditorState,
  evaluatePassCelebrationTransition,
  findMissingTargetSymbol,
  buildYourTaskBriefing,
  shouldDiscardExecutionResult,
  shouldHideSpoilerCriteria,
  shouldTriggerPassCelebration,
} from './adaptivePracticeUi';

function makePublicSession(
  overrides: Partial<PracticeSessionPublic> = {}
): PracticeSessionPublic {
  return {
    id: 'psess-ui-1',
    userId: 'u1',
    learningPathId: 'lp1',
    moduleId: 'm1',
    lessonId: 'l1',
    competencyId: 'c1',
    competencyCode: 'ASP-DI-01',
    competencyTitle: 'DI Lifetimes',
    subject: 'ASP.NET Core',
    instructionalFormat: 'coding_and_debugging',
    status: 'active',
    currentMode: 'application',
    currentDifficulty: 'Intermediate',
    currentAssistanceLevel: 'independent',
    currentHintIndex: 0,
    workedSolutionRevealedForCurrent: false,
    currentExerciseSubmitted: false,
    currentExercise: {
      id: 'pex-1',
      mode: 'application',
      difficulty: 'Intermediate',
      format: 'short_written',
      title: 'Test Exercise',
      prompt: 'Explain lifetimes.',
      instructions: ['Be concise.'],
      estimatedMinutes: 5,
      targetCompetencyId: 'c1',
      targetCompetencyCode: 'ASP-DI-01',
      targetCompetencyTitle: 'DI Lifetimes',
      selectionRationale: 'Check understanding',
      totalHintsAvailable: 2,
      revealedHints: [],
      workedSolutionRevealed: false,
      generatedAt: '2026-04-01T10:00:00.000Z',
    },
    attempts: [],
    version: 1,
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

test('adaptivePracticeUi formatting helpers return clear, honest learner-facing labels', () => {
  assert.equal(formatPracticeModeLabel('misconception_targeted'), 'Misconception Check');
  assert.equal(formatPracticeModeLabel('transfer'), 'Novel Transfer');
  assert.equal(formatPracticeFormatLabel('configuration_analysis'), 'Configuration Analysis');
  assert.equal(formatPracticeAssistanceLabel('worked_solution'), 'Worked Solution Viewed (Formative Only)');
  assert.equal(
    formatVerificationMethodLabel('ai_advisory_unexecuted'),
    'AI Advisory Review (Code Not Executed)'
  );
  assert.equal(
    formatVerificationMethodLabel('sandbox_execution'),
    'Verified via Sandboxed Test Execution'
  );
  assert.equal(formatPracticeOutcomeLabel('partially_correct'), 'Partially Correct');
  assert.equal(isCodePracticeFormat('debugging'), true);
  assert.equal(isCodePracticeFormat('scenario'), false);
  assert.equal(isObjectivePracticeFormat('multiple_select'), true);
  assert.equal(isObjectivePracticeFormat('numerical'), false);
});

test('pickPreferredPracticeSession prioritizes active session for preferred competency, then most recently updated', () => {
  const sOldCompleted = makePublicSession({
    id: 's-old',
    competencyId: 'c1',
    status: 'completed',
    updatedAt: '2026-04-01T08:00:00.000Z',
  });
  const sActiveOther = makePublicSession({
    id: 's-other',
    competencyId: 'c2',
    status: 'active',
    updatedAt: '2026-04-01T12:00:00.000Z',
  });
  const sActiveC1 = makePublicSession({
    id: 's-c1',
    competencyId: 'c1',
    status: 'active',
    updatedAt: '2026-04-01T11:00:00.000Z',
  });

  assert.equal(
    pickPreferredPracticeSession([sOldCompleted, sActiveOther, sActiveC1], 'c1')?.id,
    's-c1'
  );
  assert.equal(
    pickPreferredPracticeSession([sOldCompleted, sActiveOther], 'c3')?.id,
    's-other'
  );
  assert.equal(pickPreferredPracticeSession([], 'c1'), null);

  const sZeroAttemptAbandoned = makePublicSession({
    id: 's-abandoned-empty',
    competencyId: 'c1',
    status: 'abandoned',
    attempts: [],
    updatedAt: '2026-04-01T14:00:00.000Z',
  });
  assert.equal(
    pickPreferredPracticeSession([sZeroAttemptAbandoned], 'c1'),
    null
  );
  assert.equal(
    pickPreferredPracticeSession([sZeroAttemptAbandoned, sActiveC1], 'c1')?.id,
    's-c1'
  );
});

test('getPracticeActionState enforces valid submit, hint, worked solution, next, pause/resume transitions', () => {
  const activeUnsent = makePublicSession();
  const st1 = getPracticeActionState(activeUnsent);
  assert.equal(st1.canSubmit, true);
  assert.equal(st1.canRequestHint, true);
  assert.equal(st1.canRevealWorkedSolution, true);
  assert.equal(st1.canRequestNext, false);
  assert.equal(st1.canComplete, false);
  assert.equal(st1.remainingHints, 2);

  const submittedWithAttempt = makePublicSession({
    currentExerciseSubmitted: true,
    attempts: [
      {
        id: 'att-1',
        exerciseId: 'pex-1',
        exerciseTitle: 'Test',
        mode: 'application',
        difficulty: 'Intermediate',
        format: 'short_written',
        targetCompetencyId: 'c1',
        promptSummary: 'Prompt',
        patternFingerprint: 'fp',
        submission: { textResponse: 'Answer' },
        assistanceLevel: 'independent',
        hintsUsedCount: 0,
        workedSolutionViewedBeforeSubmit: false,
        evaluation: {
          outcome: 'correct',
          scorePercent: 90,
          passed: true,
          verificationMethod: 'ai_rubric',
          feedbackSummary: 'Great',
          criterionResults: [],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: [],
          explanation: 'Exp',
          referenceSolution: 'Ref',
          evaluatedAt: '2026-04-01T10:05:00.000Z',
        },
        evidenceRecorded: true,
        evidenceReason: 'Recorded',
        misconceptionIdsRecorded: [],
        submittedAt: '2026-04-01T10:05:00.000Z',
      },
    ],
  });
  const st2 = getPracticeActionState(submittedWithAttempt);
  assert.equal(st2.canSubmit, false);
  assert.equal(st2.canRequestHint, false);
  assert.equal(st2.canRequestNext, true);
  assert.equal(st2.canComplete, true);

  const paused = makePublicSession({ status: 'abandoned' });
  const st3 = getPracticeActionState(paused);
  assert.equal(st3.canSubmit, false);
  assert.equal(st3.canResume, true);
  assert.equal(st3.canPause, false);

  const meta = formatPracticeSessionMetadata(activeUnsent);
  assert.ok(meta.includes('Applied Practice'));
  assert.ok(meta.includes('Intermediate'));
  assert.ok(makePracticeClientRequestId('p').startsWith('p-'));
});

test('resolveChallengeEditorState handles initial entry, submitted lock + draft preservation, Edit & Retry unlock, refresh, and busy locking', () => {
  const starter = 'def health():\n    pass';
  const submittedCode = 'def health():\n    return {"status": "ok"}';

  const initialSession = makePublicSession({
    currentExerciseSubmitted: false,
    currentExercise: {
      id: 'lesson-chal-1',
      mode: 'guided',
      difficulty: 'Beginner',
      format: 'code_writing',
      title: 'Health Route',
      prompt: 'Implement health',
      instructions: ['Return ok'],
      starterCode: starter,
      codeLanguage: 'python',
      estimatedMinutes: 8,
      targetCompetencyId: 'c1',
      targetCompetencyCode: 'FA-1',
      targetCompetencyTitle: 'FastAPI',
      selectionRationale: 'test',
      totalHintsAvailable: 1,
      revealedHints: [],
      workedSolutionRevealed: false,
      generatedAt: '2026-12-01T00:00:00Z',
    },
  });

  // 1. Initial load: editable with starter code
  const state1 = resolveChallengeEditorState({
    session: initialSession,
    savedDraft: null,
    busy: false,
  });
  assert.equal(state1.isLockedSubmitted, false);
  assert.equal(state1.isReadOnly, false);
  assert.equal(state1.initialCode, starter);
  assert.equal(state1.primaryActionLabel, 'Submit');

  // 2. After submission (and refresh where savedDraft was cleared): stays editable, preserves submitted code, shows Submit
  const submittedSession = makePublicSession({
    ...initialSession,
    currentExerciseSubmitted: true,
    version: 2,
    attempts: [
      {
        id: 'att-code-1',
        exerciseId: 'lesson-chal-1',
        exerciseTitle: 'Health Route',
        mode: 'guided',
        difficulty: 'Beginner',
        format: 'code_writing',
        targetCompetencyId: 'c1',
        promptSummary: 'Implement health',
        patternFingerprint: 'fp',
        submission: { codeResponse: submittedCode },
        assistanceLevel: 'independent',
        hintsUsedCount: 0,
        workedSolutionViewedBeforeSubmit: false,
        evaluation: {
          outcome: 'partially_correct',
          scorePercent: 70,
          passed: false,
          verificationMethod: 'ai_advisory_unexecuted',
          feedbackSummary: 'Add timestamp',
          criterionResults: [],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: [],
          explanation: 'Exp',
          referenceSolution: 'Ref',
          evaluatedAt: '2026-12-01T00:01:00Z',
        },
        evidenceRecorded: true,
        evidenceReason: 'Recorded',
        misconceptionIdsRecorded: [],
        submittedAt: '2026-12-01T00:01:00Z',
      },
    ],
  });

  const state2 = resolveChallengeEditorState({
    session: submittedSession,
    savedDraft: null,
    busy: false,
  });
  assert.equal(state2.isLockedSubmitted, false);
  assert.equal(state2.isReadOnly, false);
  assert.equal(state2.initialCode, submittedCode);
  assert.equal(state2.attemptNumber, 1);
  assert.equal(state2.latestOutcome, 'partially_correct');
  assert.equal(state2.primaryActionLabel, 'Submit');

  // 3. New edits saved in draft after submission take precedence over previous submitted answer
  const editedDraft = 'def health():\n    return {"status": "ok", "ts": "now"}';
  const state3 = resolveChallengeEditorState({
    session: submittedSession,
    savedDraft: { code: editedDraft },
    busy: false,
  });
  assert.equal(state3.isLockedSubmitted, false);
  assert.equal(state3.isReadOnly, false);
  assert.equal(state3.initialCode, editedDraft);
  assert.equal(state3.primaryActionLabel, 'Submit');

  // 4. Busy in-flight state keeps editor temporarily read-only
  const state4 = resolveChallengeEditorState({
    session: submittedSession,
    savedDraft: { code: editedDraft },
    busy: true,
  });
  assert.equal(state4.isLockedSubmitted, false);
  assert.equal(state4.isReadOnly, true);
  assert.ok(state4.initialCode.includes('"ts": "now"'));
});

test('formatReferenceCode expands literal single-line \\n sequences for display', () => {
  const raw = 'from fastapi import FastAPI\\n\\napp = FastAPI()\\n\\n@app.get("/hello")\\ndef hello() -> dict:\\n    return {"message": "Hello, World!"}';
  const formatted = formatReferenceCode(raw);
  assert.ok(formatted.includes('\n\napp = FastAPI()\n'));
  assert.ok(!formatted.includes('\\n'));

  const alreadyMultiline = 'def f():\n    return "\\n"';
  assert.equal(formatReferenceCode(alreadyMultiline), alreadyMultiline);
});

test('buildSubmittedSandboxTestResults cross-links historical FastAPI checks and preserves explicit/failing I/O', () => {
  // 1. Historical passing FastAPI attempt (only "Passed in Xms." saved) matches public checks
  const passedResults = buildSubmittedSandboxTestResults({
    criterionResults: [
      {
        criterionId: 'test-1',
        description: 'Greet Alice',
        met: 'full',
        scorePercent: 100,
        feedback: 'Passed in 56ms.',
      },
      {
        criterionId: 'test-2',
        description: 'Greet Bob',
        met: 'full',
        scorePercent: 100,
        feedback: 'Passed in 3ms.',
      },
    ],
    visibleChecks: [
      {
        id: 'vc-1',
        label: 'GET /greet/Alice',
        input: 'GET /greet/Alice',
        expectedOutput: '{"message": "Hello, Alice!"}',
      },
      {
        id: 'vc-2',
        label: 'GET /greet/Bob',
        input: 'GET /greet/Bob',
        expectedOutput: '{"message": "Hello, Bob!"}',
      },
    ],
  });
  assert.equal(passedResults.length, 2);
  assert.equal(passedResults[0].input, 'GET /greet/Alice');
  assert.equal(passedResults[0].expected, '{"message": "Hello, Alice!"}');
  assert.equal(passedResults[0].actual, '{"message": "Hello, Alice!"}');
  assert.equal(passedResults[0].durationMs, 56);
  assert.equal(passedResults[1].input, 'GET /greet/Bob');
  assert.equal(passedResults[1].expected, '{"message": "Hello, Bob!"}');
  assert.equal(passedResults[1].actual, '{"message": "Hello, Bob!"}');

  // 2. Failing assertion extracts expected and actual from feedback
  const failedResults = buildSubmittedSandboxTestResults({
    criterionResults: [
      {
        criterionId: 'test-1',
        description: 'Greet Alice',
        met: 'missed',
        scorePercent: 0,
        feedback:
          'AssertionError: Expected {"message": "Hello, Alice!"}, got {"message": "Hello, {name}!"}',
      },
    ],
    visibleChecks: [
      {
        id: 'vc-1',
        label: 'GET /greet/Alice',
        input: 'GET /greet/Alice',
        expectedOutput: '{"message": "Hello, Alice!"}',
      },
    ],
  });
  assert.equal(failedResults[0].passed, false);
  assert.equal(failedResults[0].input, 'GET /greet/Alice');
  assert.equal(failedResults[0].expected, '{"message": "Hello, Alice!"}');
  assert.equal(failedResults[0].actual, '{"message": "Hello, {name}!"}');

  // 3. Explicit server-provided fields override inferred values
  const explicitResults = buildSubmittedSandboxTestResults({
    criterionResults: [
      {
        criterionId: 'test-1',
        description: 'Greet Alice',
        met: 'full',
        scorePercent: 100,
        feedback: 'Passed in 12ms.',
        input: 'GET /greet/Alice?v=2',
        expected: '{"message": "Hello, Alice!", "v": 2}',
        actual: '{"message": "Hello, Alice!", "v": 2}',
      },
    ],
    visibleChecks: [
      {
        id: 'vc-1',
        label: 'GET /greet/Alice',
        input: 'GET /greet/Alice',
        expectedOutput: '{"message": "Hello, Alice!"}',
      },
    ],
  });
  assert.equal(explicitResults[0].input, 'GET /greet/Alice?v=2');
  assert.equal(
    explicitResults[0].expected,
    '{"message": "Hello, Alice!", "v": 2}'
  );
  assert.equal(
    explicitResults[0].actual,
    '{"message": "Hello, Alice!", "v": 2}'
  );

  // 4. Passing attempt with no matching public checks leaves I/O undefined
  const unlinkedResults = buildSubmittedSandboxTestResults({
    criterionResults: [
      {
        criterionId: 'test-1',
        description: 'Handles custom edge case',
        met: 'full',
        scorePercent: 100,
        feedback: 'Passed in 4ms.',
      },
    ],
  });
  assert.equal(unlinkedResults[0].input, undefined);
  assert.equal(unlinkedResults[0].expected, undefined);
  assert.equal(unlinkedResults[0].actual, undefined);
});

test('shouldDiscardExecutionResult preserves current server_authoritative runs while rejecting stale runs', () => {
  // Server-authoritative runs do not register in BrowserCodeExecutionManager, so isBrowserScopeCurrent is false
  assert.equal(
    shouldDiscardExecutionResult({
      stale: false,
      mode: 'server_authoritative',
      runtimeId: 'server_sandbox',
      activeExecutionId: 'exec-srv-1',
      executionId: 'exec-srv-1',
      isBrowserScopeCurrent: false,
    }),
    false
  );

  // Superseded server-authoritative run must still be discarded
  assert.equal(
    shouldDiscardExecutionResult({
      stale: false,
      mode: 'server_authoritative',
      runtimeId: 'server_sandbox',
      activeExecutionId: 'exec-srv-2',
      executionId: 'exec-srv-1',
      isBrowserScopeCurrent: false,
    }),
    true
  );

  // Browser-formative run with stale browser scope must be discarded
  assert.equal(
    shouldDiscardExecutionResult({
      stale: false,
      mode: 'browser_formative',
      runtimeId: 'pyodide',
      activeExecutionId: 'exec-br-1',
      executionId: 'exec-br-1',
      isBrowserScopeCurrent: false,
    }),
    true
  );

  // Server sandbox formative quick-run does not rely on browser worker scope tracking
  assert.equal(
    shouldDiscardExecutionResult({
      stale: false,
      mode: 'browser_formative',
      runtimeId: 'server_sandbox',
      activeExecutionId: 'exec-srv-pub-1',
      executionId: 'exec-srv-pub-1',
      isBrowserScopeCurrent: false,
    }),
    false
  );

  // Explicit stale flag discards any result
  assert.equal(
    shouldDiscardExecutionResult({
      stale: true,
      mode: 'server_authoritative',
      runtimeId: 'server_sandbox',
      activeExecutionId: 'exec-srv-1',
      executionId: 'exec-srv-1',
      isBrowserScopeCurrent: true,
    }),
    true
  );
});

test('shouldTriggerPassCelebration fires only on newly submitted correct attempts', () => {
  const passAttempt = {
    id: 'att-new-pass',
    exerciseId: 'ex-1',
    exerciseTitle: 'Hello',
    mode: 'guided' as const,
    difficulty: 'Beginner' as const,
    format: 'code_writing' as const,
    targetCompetencyId: 'c1',
    promptSummary: 'Prompt',
    patternFingerprint: 'fp',
    submission: { codeResponse: 'def hello(): return {"message": "Hello, World!"}' },
    assistanceLevel: 'independent' as const,
    hintsUsedCount: 0,
    workedSolutionViewedBeforeSubmit: false,
    evaluation: {
      outcome: 'correct' as const,
      scorePercent: 100,
      passed: true,
      verificationMethod: 'sandbox_execution' as const,
      feedbackSummary: 'All passed',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'Exp',
      referenceSolution: 'Ref',
      evaluatedAt: '2026-12-14T12:00:00Z',
    },
    evidenceRecorded: true,
    evidenceReason: 'Recorded',
    misconceptionIdsRecorded: [],
    submittedAt: '2026-12-14T12:00:00Z',
  };

  // Fires on fresh correct submission
  assert.equal(
    shouldTriggerPassCelebration({
      previousAttemptIds: new Set(['att-old']),
      latestAttempt: passAttempt,
      didJustSubmit: true,
    }),
    true
  );

  // Never fires on page load / revisit (didJustSubmit false)
  assert.equal(
    shouldTriggerPassCelebration({
      previousAttemptIds: new Set(),
      latestAttempt: passAttempt,
      didJustSubmit: false,
    }),
    false
  );

  // Never fires twice for an already-known attempt ID
  assert.equal(
    shouldTriggerPassCelebration({
      previousAttemptIds: new Set(['att-new-pass']),
      latestAttempt: passAttempt,
      didJustSubmit: true,
    }),
    false
  );

  // Never fires for partially_correct or incorrect submissions
  assert.equal(
    shouldTriggerPassCelebration({
      previousAttemptIds: new Set(),
      latestAttempt: {
        ...passAttempt,
        id: 'att-partial',
        evaluation: {
          ...passAttempt.evaluation,
          outcome: 'partially_correct',
          passed: false,
          scorePercent: 50,
        },
      },
      didJustSubmit: true,
    }),
    false
  );
});

test('evaluatePassCelebrationTransition preserves pending submit across retry-unlock intermediate renders', () => {
  const failedAttempt = {
    id: 'att-fail-1',
    exerciseId: 'ex-1',
    exerciseTitle: 'Hello',
    mode: 'guided' as const,
    difficulty: 'Beginner' as const,
    format: 'code_writing' as const,
    targetCompetencyId: 'c1',
    promptSummary: 'Prompt',
    patternFingerprint: 'fp',
    submission: { codeResponse: 'def hello(): return {}' },
    assistanceLevel: 'independent' as const,
    hintsUsedCount: 0,
    workedSolutionViewedBeforeSubmit: false,
    evaluation: {
      outcome: 'incorrect' as const,
      scorePercent: 0,
      passed: false,
      verificationMethod: 'sandbox_execution' as const,
      feedbackSummary: 'Failed',
      criterionResults: [],
      reasoningGaps: [],
      detectedMisconceptions: [],
      suggestedNextSteps: [],
      explanation: 'Exp',
      referenceSolution: 'Ref',
      evaluatedAt: '2026-12-14T12:00:00Z',
    },
    evidenceRecorded: true,
    evidenceReason: 'Recorded',
    misconceptionIdsRecorded: [],
    submittedAt: '2026-12-14T12:00:00Z',
  };

  const passAttempt = {
    ...failedAttempt,
    id: 'att-2',
    submission: { codeResponse: 'def hello(): return {"message": "Hello, World!"}' },
    evaluation: {
      ...failedAttempt.evaluation,
      outcome: 'correct' as const,
      scorePercent: 100,
      passed: true,
      feedbackSummary: 'All passed',
    },
  };

  // 1. Intermediate retry-unlock render still has the previously known failed attempt ID:
  //    must NOT clear the pending submit flag and must NOT celebrate yet.
  assert.deepEqual(
    evaluatePassCelebrationTransition({
      previousAttemptIds: new Set(['att-fail-1']),
      latestAttempt: { ...failedAttempt },
      didJustSubmit: true,
    }),
    {
      shouldCelebrate: false,
      shouldClearPendingSubmit: false,
      recordAttemptId: null,
    }
  );

  // 2. Subsequent new passing attempt arrives -> celebrate and clear pending submit.
  assert.deepEqual(
    evaluatePassCelebrationTransition({
      previousAttemptIds: new Set(['att-fail-1']),
      latestAttempt: passAttempt,
      didJustSubmit: true,
    }),
    {
      shouldCelebrate: true,
      shouldClearPendingSubmit: true,
      recordAttemptId: 'att-2',
    }
  );

  // 3. New failed attempt arrives -> clear pending submit without celebrating.
  assert.deepEqual(
    evaluatePassCelebrationTransition({
      previousAttemptIds: new Set(['att-fail-1']),
      latestAttempt: { ...failedAttempt, id: 'att-fail-2' },
      didJustSubmit: true,
    }),
    {
      shouldCelebrate: false,
      shouldClearPendingSubmit: true,
      recordAttemptId: 'att-fail-2',
    }
  );

  // 4. Re-submitting an already-passed lesson produces a brand-new passing attempt ID -> celebrate.
  assert.deepEqual(
    evaluatePassCelebrationTransition({
      previousAttemptIds: new Set(['att-fail-1', 'att-2']),
      latestAttempt: { ...passAttempt, id: 'att-3' },
      didJustSubmit: true,
    }),
    {
      shouldCelebrate: true,
      shouldClearPendingSubmit: true,
      recordAttemptId: 'att-3',
    }
  );

  // 5. Revisiting a passed lesson without clicking Submit -> never celebrate.
  assert.deepEqual(
    evaluatePassCelebrationTransition({
      previousAttemptIds: new Set(),
      latestAttempt: passAttempt,
      didJustSubmit: false,
    }),
    {
      shouldCelebrate: false,
      shouldClearPendingSubmit: false,
      recordAttemptId: null,
    }
  );
});

test('findMissingTargetSymbol detects stale code missing expected signature symbol', () => {
  const starterPy =
    'def get_curl_command() -> str:\n    # TODO: Return curl command\n    pass';

  // 1. Stale stub code (@app.get("/items") def items(): ...) missing get_curl_command
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'def get_curl_command() -> str:',
      starterCode: starterPy,
      learnerCode:
        'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/items")\ndef items():\n    return "curl http://127.0.0.1:8000/hello"',
    }),
    'get_curl_command'
  );

  // 2. Valid solution defining get_curl_command returns null
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'def get_curl_command() -> str:',
      starterCode: starterPy,
      learnerCode:
        'def get_curl_command() -> str:\n    return "curl http://127.0.0.1:8000/hello"',
    }),
    null
  );

  // 3. Supports JS/TS, Go, and C# target signatures when starterCode defines the symbol
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'function formatGreeting(name: string): string',
      starterCode: 'export function formatGreeting(name: string): string {\n}',
      learnerCode: 'function wrongName() { return "hi"; }',
    }),
    'formatGreeting'
  );
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'func FormatGreeting(name string) string',
      starterCode: 'package main\nfunc FormatGreeting(name string) string { return "" }',
      learnerCode: 'package main\nfunc Other() {}',
    }),
    'FormatGreeting'
  );
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'public static string GetAuthorInfo(Type type)',
      starterCode: 'public static string GetAuthorInfo(Type type) { return ""; }',
      learnerCode: 'public static void Main() {}',
    }),
    'GetAuthorInfo'
  );

  // 4. Returns null if starterCode lacks the symbol or learnerCode is blank
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'def get_curl_command() -> str:',
      starterCode: 'def unrelated(): pass',
      learnerCode: 'def items(): pass',
    }),
    null
  );
  assert.equal(
    findMissingTargetSymbol({
      targetSignature: 'def get_curl_command() -> str:',
      starterCode: starterPy,
      learnerCode: '   ',
    }),
    null
  );
});

test('shouldHideSpoilerCriteria and buildYourTaskBriefing protect objective answers and deduplicate Your Task', () => {
  for (const objType of [
    'multiple_choice',
    'multiple_select',
    'numerical',
    'terminal_command',
    'sequence',
    'concept_check',
    'fill_in_blank',
  ]) {
    assert.equal(shouldHideSpoilerCriteria(objType, false), true, objType);
    assert.equal(shouldHideSpoilerCriteria(objType, true), false, `${objType} setup`);
  }

  for (const openType of [
    'code_editor',
    'debugging',
    'scenario',
    'short_text',
    'structured_response',
  ]) {
    assert.equal(shouldHideSpoilerCriteria(openType, false), false, openType);
  }

  const rawPrompt = 'A runner jogs 300m north and 300m south. What is total displacement?';
  const mcq = buildYourTaskBriefing({
    lessonTitle: 'Define Displacement vs Distance',
    interactionType: 'multiple_choice',
    rawPrompt,
  });
  assert.equal(mcq.useBriefing, true);
  assert.match(mcq.text, /Answer the question\(s\)/);
  assert.match(mcq.text, /Define Displacement vs Distance/);
  assert.equal(mcq.text.includes('300m north'), false);

  const num = buildYourTaskBriefing({
    lessonTitle: 'Calculate Velocity',
    interactionType: 'numerical',
    rawPrompt,
  });
  assert.equal(num.useBriefing, true);
  assert.match(num.text, /Solve the calculation/);

  const term = buildYourTaskBriefing({
    lessonTitle: 'Activate venv',
    interactionType: 'terminal_command',
    rawPrompt,
  });
  assert.equal(term.useBriefing, true);
  assert.match(term.text, /simulated terminal/);

  const seq = buildYourTaskBriefing({
    lessonTitle: 'Setup Order',
    interactionType: 'sequence',
    rawPrompt,
  });
  assert.equal(seq.useBriefing, true);
  assert.match(seq.text, /correct order/);

  const scen = buildYourTaskBriefing({
    lessonTitle: 'API Design',
    interactionType: 'scenario',
    rawPrompt,
  });
  assert.equal(scen.useBriefing, true);
  assert.match(scen.text, /Complete the challenge/);

  const code = buildYourTaskBriefing({
    lessonTitle: 'Handle query params',
    interactionType: 'code_editor',
    rawPrompt: 'Implement GET /items.',
  });
  assert.equal(code.useBriefing, false);
  assert.equal(code.text, 'Implement GET /items.');

  const setup = buildYourTaskBriefing({
    lessonTitle: 'Install Python',
    interactionType: 'multiple_choice',
    isSetupCheck: true,
    rawPrompt: 'Install Python 3.11.',
  });
  assert.equal(setup.useBriefing, false);
  assert.equal(setup.text, 'Install Python 3.11.');
});
