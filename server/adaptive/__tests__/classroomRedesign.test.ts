import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';
import { createSeedState } from '../../data/seedData';
import {
  buildPracticeExerciseFromLessonExercise,
  isCliCommandLesson,
  isPracticeSessionStaleForLesson,
  isSetupConfirmationLesson,
  selectAdaptivePractice,
} from '../practiceSelector';
import { evaluateObjectiveSubmission } from '../practiceEvaluator';
import { buildAdaptivePracticeContext } from '../practiceContextBuilder';
import type { Exercise, Lesson, PracticeSession } from '../../../shared/types';

test('buildPracticeExerciseFromLessonExercise supports structured programming, non-programming, deterministic MCQ, and legacy lessons', () => {
  const snapshot = createSeedState();
  const path = snapshot.learningPaths[0];
  const mod = path.milestones[0].modules[0];
  const lesson = mod.lessons[0];

  const ctx = buildAdaptivePracticeContext(
    {
      ...snapshot,
      practiceSessions: [],
      adaptiveAssessmentSessions: [],
      retentionRevisionSessions: [],
      recommendations: [],
      storageNotice: { engine: 'file', postgresqlReady: false, message: 'test' },
    },
    {
    userId: snapshot.user.id,
    learningPathId: path.id,
    moduleId: mod.id,
    lessonId: lesson.id,
    competencyId: mod.competencyIds[0],
    practiceSessions: [],
  });
  const decision = selectAdaptivePractice(ctx, { nowIso: '2026-12-03T12:00:00Z' });

  // 1. Legacy lesson exercise (no responseFormat / evaluationStrategy)
  const legacyExe: Exercise = {
    id: 'legacy-exe-1',
    lessonId: lesson.id,
    title: 'Legacy Guided Task',
    type: 'guided',
    prompt: 'Explain why middleware ordering matters.',
    acceptanceCriteria: ['Explains short-circuit behavior'],
    hints: ['Trace the request pipeline in order'],
    verificationMode: 'ai_rubric',
  };
  const legacyFull = buildPracticeExerciseFromLessonExercise({
    lesson: { ...lesson, format: 'conceptual_and_mathematical' },
    exercise: legacyExe,
    context: ctx,
    decision,
    nowIso: '2026-12-03T12:00:00Z',
  });
  assert.equal(legacyFull.format, 'short_written');
  assert.equal(legacyFull.hints.length, 1);

  // 2. Deterministic MCQ lesson challenge with hidden answer key
  const mcqExe: Exercise = {
    id: 'mcq-exe-1',
    lessonId: lesson.id,
    title: 'Service Lifetime Check',
    type: 'guided',
    prompt: 'Which lifetime creates one instance per HTTP request?',
    acceptanceCriteria: ['Identifies Scoped lifetime'],
    hints: ['Think about per-request state'],
    verificationMode: 'ai_rubric',
    responseFormat: 'multiple_choice',
    evaluationStrategy: 'deterministic_objective',
    options: [
      { id: 'a', label: 'Singleton' },
      { id: 'b', label: 'Scoped' },
    ],
    correctOptionIds: ['b'],
  };
  const mcqFull = buildPracticeExerciseFromLessonExercise({
    lesson,
    exercise: mcqExe,
    context: ctx,
    decision,
    nowIso: '2026-12-03T12:00:00Z',
  });
  assert.equal(mcqFull.format, 'multiple_choice');
  assert.deepEqual(mcqFull.correctOptionIds, ['b']);

  // 3. Programming challenge with starterCode & language
  const codeExe: Exercise = {
    id: 'code-exe-1',
    lessonId: lesson.id,
    title: 'Write Validator Function',
    type: 'guided',
    prompt: 'Return true when input is a non-empty string.',
    starterCode: 'function isValid(s) {\n  return false;\n}',
    language: 'javascript',
    acceptanceCriteria: ['Returns true for non-empty strings'],
    hints: ['Check typeof and trim()'],
    verificationMode: 'sandbox_execution',
    responseFormat: 'code_writing',
    evaluationStrategy: 'sandbox_execution',
  };
  const codeFull = buildPracticeExerciseFromLessonExercise({
    lesson: { ...lesson, format: 'coding_and_debugging' } as Lesson,
    exercise: codeExe,
    context: ctx,
    decision,
    nowIso: '2026-12-03T12:00:00Z',
  });
  assert.equal(codeFull.format, 'code_writing');
  assert.equal(codeFull.codeLanguage, 'javascript');
});

test('Classroom redesign end-to-end: hidden-answer stripping, lesson challenge submit + retry + idempotency + concurrency + assisted vs independent evidence + zero tutor mastery', async () => {
  const isolated = createIsolatedTestDataDir('skillforge-classroom-redesign');
  const seed = createSeedState();
  const learningPath = seed.learningPaths[0];
  const mod = learningPath.milestones[0].modules[0];
  const lesson = mod.lessons[0];

  // Attach a deterministic MCQ challenge with secret correctOptionIds to lesson 0
  lesson.exercises[0] = {
    ...lesson.exercises[0],
    title: 'Pipeline Ordering Check',
    prompt: 'Which middleware should run before Authorization?',
    responseFormat: 'multiple_choice',
    evaluationStrategy: 'deterministic_objective',
    options: [
      { id: 'a', label: 'UseAuthentication' },
      { id: 'b', label: 'MapControllers' },
    ],
    correctOptionIds: ['a'],
    referenceSolution: 'Always call UseAuthentication before UseAuthorization.',
    hints: ['Think about identity establishment before policy checks.'],
  };

  fs.writeFileSync(
    path.join(isolated.dataDir, 'db.json'),
    JSON.stringify(seed, null, 2),
    'utf8'
  );

  let explainCallCount = 0;
  const stubAiClient = {
    models: {
      generateContent: async () => {
        explainCallCount++;
        return {
          text: JSON.stringify({
            teachingObjective: 'Clarify authentication vs authorization middleware ordering in HTTP request pipelines',
            strategyId:
              explainCallCount === 1 ? 'analogy_based' : 'misconception_correction',
            instructionalFormat: 'coding_and_debugging',
            opening: 'Think of authentication as checking your government ID at the security desk before anyone evaluates what rooms you are allowed to enter.',
            coreExplanation: 'In an HTTP middleware pipeline, UseAuthentication parses incoming credentials and populates HttpContext.User. UseAuthorization runs next and evaluates access policies against that populated identity. If their order is reversed, authorization inspects an anonymous user and rejects valid requests.',
            concreteExample: {
              title: 'Airport Security Analogy',
              format: 'scenario',
              content: 'Security verifies your passport first (authentication), then the gate agent verifies your boarding pass for that flight (authorization).',
              walkthrough: 'First establish who the caller is, then verify whether that verified identity holds permission for the target endpoint.',
            },
            practicalConnection: 'Applies directly to ASP.NET Core, Express, and FastAPI middleware pipelines in production services.',
            keyTakeaway: 'Always register authentication middleware before authorization middleware so user claims exist during policy evaluation.',
            understandingCheck: {
              prompt: 'Why does UseAuthorization fail when registered before UseAuthentication?',
              expectedReasoning: 'Because HttpContext.User has not been populated from the bearer token or cookie yet.',
              selfCheckNote: 'Verify you can trace the request through both middleware components before retrying.',
            },
          }),
        };
      },
    },
  };

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => false,
      adaptiveExplanationAiClient: stubAiClient,
    })
  );

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}/api`;

  try {
    // 1. Workspace payload strips hidden answer keys from lesson.exercises
    const wsRes = await fetch(`${baseUrl}/workspace`);
    assert.equal(wsRes.status, 200);
    const ws = (await wsRes.json()) as {
      learningPaths: typeof seed.learningPaths;
      competencyEvidence: unknown[];
    };
    const publicExe = ws.learningPaths[0].milestones[0].modules[0].lessons[0].exercises[0];
    assert.equal(publicExe.correctOptionIds, undefined);
    assert.equal(publicExe.referenceSolution, undefined);
    const initialEvidenceCount = ws.competencyEvidence.length;

    // 2. AI Tutor explanation modes (simplify_concept & understand_mistake) work and create ZERO competency evidence
    const simplifyRes = await fetch(`${baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learningPathId: learningPath.id,
        moduleId: mod.id,
        lessonId: lesson.id,
        competencyId: mod.competencyIds[0],
        requestMode: 'simplify_concept',
      }),
    });
    assert.equal(simplifyRes.status, 200, await simplifyRes.clone().text());

    const mistakeRes = await fetch(`${baseUrl}/lessons/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learningPathId: learningPath.id,
        moduleId: mod.id,
        lessonId: lesson.id,
        competencyId: mod.competencyIds[0],
        requestMode: 'understand_mistake',
        learnerQuestion: 'I picked MapControllers by mistake',
      }),
    });
    assert.equal(mistakeRes.status, 200);

    const wsAfterTutor = (await (await fetch(`${baseUrl}/workspace`)).json()) as {
      competencyEvidence: unknown[];
    };
    assert.equal(wsAfterTutor.competencyEvidence.length, initialEvidenceCount);

    // 3. Start interactive Lesson Challenge (source: 'lesson_challenge') — hidden answer is stripped
    const startRes = await fetch(`${baseUrl}/practice/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        learningPathId: learningPath.id,
        moduleId: mod.id,
        lessonId: lesson.id,
        competencyId: mod.competencyIds[0],
        source: 'lesson_challenge',
        clientRequestId: 'start-chal-1',
      }),
    });
    assert.equal(startRes.status, 201);
    const started = (await startRes.json()) as {
      session: {
        id: string;
        version: number;
        currentExercise: Record<string, unknown>;
      };
    };
    assert.equal(started.session.currentExercise.correctOptionIds, undefined);
    assert.equal(started.session.currentExercise.workedSolution, undefined);

    // 4. Request progressive hint -> marks attempt as assisted
    const hintRes = await fetch(
      `${baseUrl}/practice/sessions/${started.session.id}/hint`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedVersion: started.session.version,
          clientRequestId: 'hint-chal-1',
        }),
      }
    );
    assert.equal(hintRes.status, 200);
    const hinted = (await hintRes.json()) as {
      session: { version: number; currentAssistanceLevel: string };
    };
    assert.equal(hinted.session.currentAssistanceLevel, 'small_hint');

    // 5. Stale version triggers 409 concurrency protection
    const staleSubmit = await fetch(
      `${baseUrl}/practice/sessions/${started.session.id}/submit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission: { selectedOptionIds: ['a'] },
          expectedVersion: started.session.version, // stale!
          clientRequestId: 'submit-stale',
        }),
      }
    );
    assert.equal(staleSubmit.status, 409);

    // 6. Submit correct answer with hint -> deterministic grading + assisted evidence (never 'mastered')
    const submitRes = await fetch(
      `${baseUrl}/practice/sessions/${started.session.id}/submit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission: { selectedOptionIds: ['a'] },
          expectedVersion: hinted.session.version,
          clientRequestId: 'submit-chal-1',
        }),
      }
    );
    assert.equal(submitRes.status, 200);
    const submitted = (await submitRes.json()) as {
      session: { version: number; attempts: Array<{ assistanceLevel: string; evaluation: { outcome: string; verificationMethod: string } }> };
      updatedKnowledgeNode?: { proficiency: string };
    };
    assert.equal(submitted.session.attempts.length, 1);
    assert.equal(submitted.session.attempts[0].assistanceLevel, 'small_hint');
    assert.equal(submitted.session.attempts[0].evaluation.outcome, 'correct');
    assert.equal(submitted.session.attempts[0].evaluation.verificationMethod, 'deterministic');
    assert.notEqual(submitted.updatedKnowledgeNode?.proficiency, 'mastered');

    // 7. Duplicate submission with same clientRequestId is idempotent (no duplicate attempt)
    const replayRes = await fetch(
      `${baseUrl}/practice/sessions/${started.session.id}/submit`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          submission: { selectedOptionIds: ['a'] },
          expectedVersion: hinted.session.version,
          clientRequestId: 'submit-chal-1',
        }),
      }
    );
    assert.equal(replayRes.status, 200);
    const replayed = (await replayRes.json()) as {
      idempotentReplay?: boolean;
      session: { attempts: unknown[] };
    };
    assert.equal(replayed.idempotentReplay, true);
    assert.equal(replayed.session.attempts.length, 1);

    // 8. Retry current challenge preserves attempt history and resets assistance to independent
    const retryRes = await fetch(
      `${baseUrl}/practice/sessions/${started.session.id}/next`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          retryCurrent: true,
          expectedVersion: submitted.session.version,
          clientRequestId: 'retry-chal-1',
        }),
      }
    );
    assert.equal(retryRes.status, 200);
    const retried = (await retryRes.json()) as {
      session: {
        version: number;
        currentExerciseSubmitted: boolean;
        currentAssistanceLevel: string;
        attempts: unknown[];
      };
    };
    assert.equal(retried.session.currentExerciseSubmitted, false);
    assert.equal(retried.session.currentAssistanceLevel, 'independent');
    assert.equal(retried.session.attempts.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    isolated.cleanup();
  }
});

test('Setup Confirmation lessons convert external/local setup chores into radio confirmation challenges without false coding starterCode', () => {
  // 1. Positive & negative detection accuracy
  assert.equal(isSetupConfirmationLesson('Install Python, Git, and VS Code'), true);
  assert.equal(isSetupConfirmationLesson('Create virtual environment and install packages'), true);
  assert.equal(isSetupConfirmationLesson('Create Fly.io account and install CLI'), true);
  assert.equal(isSetupConfirmationLesson('Add transformers to project dependencies'), true);

  assert.equal(isSetupConfirmationLesson('Run first FastAPI app with uvicorn'), false);
  assert.equal(isSetupConfirmationLesson('Verify endpoint with curl'), false);
  assert.equal(isSetupConfirmationLesson('Initialize Git repository and initial commit'), false);
  assert.equal(isSetupConfirmationLesson('Define a GET /health endpoint'), false);
  assert.equal(isSetupConfirmationLesson('Write a minimal Dockerfile'), false);
  assert.equal(isSetupConfirmationLesson('Add Pydantic Request Model'), false);
  assert.equal(isSetupConfirmationLesson('Write unit test for /predict success'), false);

  assert.equal(isCliCommandLesson('Verify endpoint with curl'), true);
  assert.equal(isCliCommandLesson('Initialize Git repository and initial commit'), true);
  assert.equal(isCliCommandLesson('Run first FastAPI app with uvicorn'), false);

  // 2. Building Setup Confirmation PracticeExerciseFull produces multiple_choice radio options and omits stale starterCode
  const snapshot = createSeedState();
  const learningPath = snapshot.learningPaths[0];
  const mod = learningPath.milestones[0].modules[0];
  const setupLesson: Lesson = {
    ...mod.lessons[0],
    id: 'les-setup-fly',
    title: 'Install Python, Git, and VS Code',
    format: 'coding_and_debugging',
    exercises: [
      {
        id: 'exe-setup-fly',
        lessonId: 'les-setup-fly',
        title: 'Verify local tools',
        type: 'guided',
        prompt: 'Install Python, Git, and VS Code and verify python --version, git --version, and code --version.',
        starterCode: 'import sys\ndef stale_code(): pass',
        acceptanceCriteria: ['python --version succeeds', 'git --version succeeds'],
        hints: ['Check PATH if any command is not found'],
        verificationMode: 'ai_rubric',
        responseFormat: 'code_writing',
        evaluationStrategy: 'ai_rubric',
      },
    ],
  };

  const ctx = buildAdaptivePracticeContext(
    {
      ...snapshot,
      learningPaths: [
        {
          ...learningPath,
          milestones: [
            {
              ...learningPath.milestones[0],
              modules: [
                {
                  ...mod,
                  lessons: [setupLesson, ...mod.lessons.slice(1)],
                },
                ...learningPath.milestones[0].modules.slice(1),
              ],
            },
            ...learningPath.milestones.slice(1),
          ],
        },
        ...snapshot.learningPaths.slice(1),
      ],
      practiceSessions: [],
      adaptiveAssessmentSessions: [],
      retentionRevisionSessions: [],
      recommendations: [],
      storageNotice: { engine: 'file', postgresqlReady: false, message: 'test' },
    },
    {
      userId: snapshot.user.id,
      learningPathId: learningPath.id,
      moduleId: mod.id,
      lessonId: setupLesson.id,
      competencyId: mod.competencyIds[0],
      practiceSessions: [],
    }
  );
  const decision = selectAdaptivePractice(ctx, { nowIso: '2026-12-10T00:00:00Z' });
  const built = buildPracticeExerciseFromLessonExercise({
    lesson: setupLesson,
    exercise: setupLesson.exercises[0],
    context: ctx,
    decision,
    nowIso: '2026-12-10T00:00:00.000Z',
  });

  assert.equal(built.format, 'multiple_choice');
  assert.equal(built.starterCode, undefined);
  assert.equal(built.codeLanguage, undefined);
  assert.deepEqual(built.correctOptionIds, ['setup_completed']);
  assert.deepEqual(
    built.options?.map((o) => o.id),
    ['setup_completed', 'setup_stuck', 'setup_reading_ahead']
  );

  // 3. Deterministic evaluation handles completed, stuck (AI Tutor troubleshooting), and reading ahead
  const passedEval = evaluateObjectiveSubmission({
    exercise: built,
    selectedOptionIds: ['setup_completed'],
  });
  assert.equal(passedEval.passed, true);
  assert.equal(passedEval.scorePercent, 100);
  assert.equal(passedEval.outcome, 'correct');

  const stuckEval = evaluateObjectiveSubmission({
    exercise: built,
    selectedOptionIds: ['setup_stuck'],
  });
  assert.equal(stuckEval.passed, false);
  assert.equal(stuckEval.scorePercent, 0);
  assert.equal(stuckEval.outcome, 'incorrect');
  assert.match(stuckEval.feedbackSummary, /AI Tutor/i);

  const aheadEval = evaluateObjectiveSubmission({
    exercise: built,
    selectedOptionIds: ['setup_reading_ahead'],
  });
  assert.equal(aheadEval.passed, false);
  assert.equal(aheadEval.scorePercent, 50);
  assert.equal(aheadEval.outcome, 'partially_correct');
  assert.match(aheadEval.feedbackSummary, /reading ahead/i);

  // 4. Verify real FastAPI coding & CLI lessons are NOT hijacked into Setup Check
  const uvicornLesson: Lesson = {
    ...setupLesson,
    id: 'les-uvicorn-app',
    title: 'Run first FastAPI app with uvicorn',
    format: 'coding_and_debugging',
    exercises: [
      {
        id: 'exe-uvicorn-app',
        lessonId: 'les-uvicorn-app',
        title: 'Apply Run first FastAPI app with uvicorn',
        type: 'guided',
        prompt: 'Create a minimal app.py, define a FastAPI() route, and start uvicorn.',
        acceptanceCriteria: ['Defines FastAPI() app instance and root route'],
        hints: ['Use @app.get("/")'],
        verificationMode: 'sandbox_execution',
        responseFormat: 'code_writing',
        evaluationStrategy: 'sandbox_execution',
      },
    ],
  };
  const builtUvicorn = buildPracticeExerciseFromLessonExercise({
    lesson: uvicornLesson,
    exercise: uvicornLesson.exercises[0],
    context: ctx,
    decision,
    nowIso: '2026-12-10T00:00:00.000Z',
  });
  assert.equal(builtUvicorn.format, 'code_writing');
  assert.equal(builtUvicorn.codeLanguage, 'python');
  assert.ok(builtUvicorn.starterCode?.includes('FastAPI()'));

  const curlLesson: Lesson = {
    ...setupLesson,
    id: 'les-curl-cli',
    title: 'Verify endpoint with curl',
    format: 'coding_and_debugging',
    exercises: [
      {
        id: 'exe-curl-cli',
        lessonId: 'les-curl-cli',
        title: 'Apply Verify endpoint with curl',
        type: 'guided',
        prompt: 'Send a GET request using curl and inspect the JSON response.',
        acceptanceCriteria: ['Uses curl to inspect status and JSON payload'],
        hints: ['Use curl -i http://localhost:8000'],
        verificationMode: 'ai_rubric',
        responseFormat: 'code_writing',
        evaluationStrategy: 'ai_rubric',
      },
    ],
  };
  const builtCurl = buildPracticeExerciseFromLessonExercise({
    lesson: curlLesson,
    exercise: curlLesson.exercises[0],
    context: ctx,
    decision,
    nowIso: '2026-12-10T00:00:00.000Z',
  });
  assert.equal(builtCurl.format, 'configuration_analysis');
  assert.equal(builtCurl.starterCode, undefined);
});

test('isPracticeSessionStaleForLesson flags unsubmitted stale setup, broken __main__, or re-enriched sessions while preserving submitted attempts', () => {
  const snapshot = createSeedState();
  const lp = snapshot.learningPaths[0];
  const mod = lp.milestones[0].modules[0];
  const setupLesson: Lesson = {
    ...mod.lessons[0],
    id: 'les-install-tools',
    title: 'Install Python, Git, and VS Code',
    exercises: [
      {
        id: 'exe-install-new',
        lessonId: 'les-install-tools',
        title: 'Setup Check: Install Python, Git, and VS Code',
        type: 'guided',
        prompt: 'Install Python, Git, and VS Code locally.',
        acceptanceCriteria: ['python --version succeeds'],
        hints: ['Check PATH'],
        verificationMode: 'deterministic_js',
        responseFormat: 'multiple_choice',
        evaluationStrategy: 'deterministic_objective',
      },
    ],
  };

  const baseSession: PracticeSession = {
    id: 'ps-stale-1',
    userId: snapshot.user.id,
    learningPathId: lp.id,
    moduleId: mod.id,
    lessonId: setupLesson.id,
    competencyId: mod.competencyIds[0],
    competencyCode: 'C1',
    competencyTitle: 'Git Setup',
    subject: 'FastAPI',
    instructionalFormat: 'coding_and_debugging',
    status: 'active',
    currentMode: 'guided',
    currentDifficulty: 'Beginner',
    currentAssistanceLevel: 'independent',
    currentHintIndex: 0,
    workedSolutionRevealedForCurrent: false,
    currentExerciseSubmitted: false,
    currentExercise: {
      id: `lesson-chal-${setupLesson.id}-exe-git-old`,
      mode: 'guided',
      difficulty: 'Beginner',
      format: 'code_writing',
      title: 'Old stale coding challenge',
      prompt: 'Write python code',
      instructions: [],
      estimatedMinutes: 10,
      targetCompetencyId: mod.competencyIds[0],
      targetCompetencyCode: 'C1',
      targetCompetencyTitle: 'Git Setup',
      selectionRationale: 'test',
      patternFingerprint: 'fp',
      starterCode: 'async def __main__():\n    pass',
      hints: [],
      expectedAnswer: 'x',
      rubricCriteria: [],
      partialCreditGuidance: 'p',
      referenceSolution: 'r',
      explanation: 'e',
      generatedByModel: 'lesson_embedded_challenge',
      generatedAt: '2026-12-10T00:00:00Z',
    },
    attempts: [],
    recentFingerprints: [],
    processedRequestIds: [],
    version: 1,
    createdAt: '2026-12-10T00:00:00Z',
    updatedAt: '2026-12-10T00:00:00Z',
  };

  // 1. Setup lesson with code_writing session -> stale
  assert.equal(isPracticeSessionStaleForLesson(baseSession, setupLesson), true);

  // 2. Non-setup coding lesson with async def __main__ starterCode -> stale
  const codingLesson: Lesson = {
    ...setupLesson,
    id: 'les-coding-1',
    title: 'Implement custom utility',
    exercises: [
      {
        ...setupLesson.exercises[0],
        id: 'exe-coding-1',
        lessonId: 'les-coding-1',
        title: 'Write custom utility function',
        prompt: 'Implement a Python helper function solve(data).',
        responseFormat: 'code_writing',
      },
    ],
  };
  assert.equal(isPracticeSessionStaleForLesson(baseSession, codingLesson), true);

  // 3. Re-enriched lesson where exercise id changed and session has clean starter code -> stale
  const reEnrichedSession: PracticeSession = {
    ...baseSession,
    currentExercise: {
      ...baseSession.currentExercise!,
      id: 'lesson-chal-les-coding-1-exe-old',
      starterCode: 'def solve():\n    pass',
    },
  };
  assert.equal(isPracticeSessionStaleForLesson(reEnrichedSession, codingLesson), true);

  // 4. Matching exercise id & clean starter code -> NOT stale
  const matchingSession: PracticeSession = {
    ...reEnrichedSession,
    currentExercise: {
      ...reEnrichedSession.currentExercise!,
      id: 'lesson-chal-les-coding-1-exe-coding-1',
    },
  };
  assert.equal(isPracticeSessionStaleForLesson(matchingSession, codingLesson), false);

  // 5. Bidirectional stale check: Setup Check session on a real FastAPI coding lesson -> stale!
  const staleSetupOnCodingSession: PracticeSession = {
    ...baseSession,
    currentExercise: {
      ...baseSession.currentExercise!,
      id: `lesson-chal-${codingLesson.id}-exe-coding-1`,
      format: 'multiple_choice',
      options: [{ id: 'setup_completed', label: 'Yes — completed' }],
      starterCode: undefined,
    },
  };
  assert.equal(isPracticeSessionStaleForLesson(staleSetupOnCodingSession, codingLesson), true);

  // 6. Never flags sessions with existing learner attempts
  const withAttempt: PracticeSession = {
    ...baseSession,
    attempts: [
      {
        id: 'att-1',
        exerciseId: baseSession.currentExercise!.id,
        exerciseTitle: 'Old',
        mode: 'guided',
        difficulty: 'Beginner',
        format: 'code_writing',
        targetCompetencyId: mod.competencyIds[0],
        promptSummary: 'Old summary',
        patternFingerprint: 'fp',
        submission: { codeResponse: 'pass' },
        assistanceLevel: 'independent',
        hintsUsedCount: 0,
        workedSolutionViewedBeforeSubmit: false,
        evaluation: {
          outcome: 'correct',
          scorePercent: 100,
          passed: true,
          verificationMethod: 'sandbox_execution',
          feedbackSummary: 'ok',
          criterionResults: [],
          reasoningGaps: [],
          detectedMisconceptions: [],
          suggestedNextSteps: [],
          explanation: 'Solution passes verification checks.',
          referenceSolution: 'def solve(): return True',
          evaluatedAt: '2026-12-10T00:00:00Z',
        },
        evidenceRecorded: true,
        evidenceReason: 'Independent demonstration',
        misconceptionIdsRecorded: [],
        submittedAt: '2026-12-10T00:00:00Z',
      },
    ],
  };
  assert.equal(isPracticeSessionStaleForLesson(withAttempt, setupLesson), false);
});
