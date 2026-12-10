import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';
import { createSeedState } from '../../data/seedData';
import { buildPracticeExerciseFromLessonExercise, selectAdaptivePractice } from '../practiceSelector';
import { buildAdaptivePracticeContext } from '../practiceContextBuilder';
import type { Exercise, Lesson } from '../../../shared/types';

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
