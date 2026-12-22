import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import type {
  CompetencyEvidenceInput,
  Exercise,
  LearningPath,
  Lesson,
  Module,
  PracticeExerciseFull,
  PracticeSessionActionResponse,
  WorkspaceSnapshot,
} from '../../../shared/types';
import { classifyLessonObjectiveForChallenge } from '../../../shared/challengeUtils';
import {
  toPublicLessonExercise,
  validateGeneratedChallenge,
} from '../challengeContract';
import { projectKnowledgeNode } from '../knowledgeModel';
import {
  evaluateFillInBlankSubmission,
  evaluatePracticeSubmission,
  normalizeBlankAnswer,
} from '../practiceEvaluator';
import {
  buildPracticeExerciseFromLessonExercise,
  isPracticeSessionStaleForLesson,
  mapPracticeAttemptToEvidenceSpec,
  sanitizeExerciseForLearner,
} from '../practiceSelector';
import { enrichLessonContent } from '../../ai/services/lessonService';
import { createApiRouter } from '../../routes/api';
import { createIsolatedTestDataDir } from '../../routes/testDataDir';
import { resolveRepositoryForLearner } from '../../data/repositoryFactory';

function makeConceptCheckExercise(): Exercise {
  return {
    id: 'exe-cc-1',
    lessonId: 'les-http-1',
    title: 'HTTP Methods & Status Codes Concept Check',
    type: 'guided',
    interactionType: 'concept_check',
    prompt: 'Complete every MCQ and fill-in-the-blank below to confirm you understood all concepts in this lesson.',
    conceptQuestions: [
      {
        id: 'q1',
        conceptTag: 'Idempotency',
        type: 'multiple_choice',
        prompt: 'Which HTTP verb is NOT idempotent?',
        options: [
          { id: 'a', label: 'GET' },
          { id: 'b', label: 'PUT' },
          { id: 'c', label: 'POST' },
          { id: 'd', label: 'DELETE' },
        ],
        correctOptionIds: ['c'],
        explanation: 'POST may create a new resource on every repeated call.',
      },
      {
        id: 'q2',
        conceptTag: 'Client Error Codes',
        type: 'multiple_select',
        prompt: 'Select all HTTP status codes that represent client errors.',
        options: [
          { id: 'a', label: '400 Bad Request' },
          { id: 'b', label: '201 Created' },
          { id: 'c', label: '404 Not Found' },
          { id: 'd', label: '502 Bad Gateway' },
        ],
        correctOptionIds: ['a', 'c'],
        explanation: '4xx codes represent client-side errors.',
      },
      {
        id: 'q3',
        conceptTag: 'Resource Creation Status',
        type: 'fill_in_blank',
        prompt: 'After creating a new resource via POST, return HTTP status ___.',
        blanks: [
          {
            id: 'b1',
            label: 'HTTP status code',
            placeholder: 'e.g. 200',
            acceptedAnswers: ['201', '201 created'],
          },
        ],
        explanation: '201 Created indicates a resource was successfully created.',
      },
      {
        id: 'q4',
        conceptTag: 'Safe Read Methods',
        type: 'fill_in_blank',
        prompt: 'The standard read-only HTTP method used to retrieve a resource without side effects is ___.',
        blanks: [
          {
            id: 'b1',
            label: 'HTTP verb',
            acceptedAnswers: ['GET'],
            caseSensitive: false,
          },
        ],
        explanation: 'GET is both safe and idempotent.',
      },
      {
        id: 'q5',
        conceptTag: 'Idempotent Replacement',
        type: 'multiple_choice',
        prompt: 'Which method completely replaces a resource at a known URI?',
        options: [
          { id: 'a', label: 'PUT' },
          { id: 'b', label: 'POST' },
          { id: 'c', label: 'TRACE' },
          { id: 'd', label: 'OPTIONS' },
        ],
        correctOptionIds: ['a'],
        explanation: 'PUT replaces the target resource idempotently.',
      },
    ],
    acceptanceCriteria: ['Answer at least 80% accurately across all 5 concepts.'],
    hints: ['Recall safe vs idempotent methods and 2xx/4xx/5xx status families.'],
    verificationMode: 'deterministic_js',
    responseFormat: 'concept_check',
    evaluationStrategy: 'deterministic_concept_check',
  };
}

function makeSamplePathAndLesson(exercise: Exercise): {
  path: LearningPath;
  module: Module;
  lesson: Lesson;
} {
  const lesson: Lesson = {
    id: 'les-http-1',
    moduleId: 'mod-http-1',
    orderIndex: 0,
    title: 'HTTP Concepts: Methods, Status Codes & Idempotency',
    estimatedMinutes: 12,
    format: 'conceptual_and_mathematical',
    objectives: [
      {
        id: 'obj-1',
        statement: 'Distinguish safe/idempotent HTTP methods and select accurate 2xx/4xx status codes.',
        measurableCriteria: 'Correctly classifies methods and status codes across all lesson concepts.',
      },
    ],
    prerequisites: [],
    motivation: 'Every API relies on HTTP semantics.',
    conceptualExplanation: 'Covers safe methods, idempotency, PUT vs POST, and status code families.',
    internalMechanics: 'Client sends verb + URI, server responds with status code + body.',
    tradeoffsAndAlternatives: [],
    codeExamples: [],
    practicalDemonstration: 'Compare GET, POST, PUT, DELETE requests.',
    exercises: [exercise],
    summary: 'HTTP methods and status codes communicate intent clearly.',
    resources: [],
    acceptanceCriteria: ['Understands all taught HTTP concepts'],
    generatedByModel: 'test',
    generatedAt: '2026-12-22T00:00:00.000Z',
  };
  const mod: Module = {
    id: 'mod-http-1',
    milestoneId: 'ms-1',
    orderIndex: 0,
    title: 'HTTP Fundamentals',
    rationale: 'Core web protocol semantics.',
    estimatedMinutes: 12,
    format: 'conceptual_and_mathematical',
    competencyIds: ['comp-http'],
    lessons: [lesson],
    practicalAssignment: {
      id: 'pa-1',
      title: 'HTTP Audit',
      scenario: 'Review an API spec.',
      deliverables: ['Checklist'],
      acceptanceCriteria: ['Accurate HTTP semantics'],
    },
  };
  const path: LearningPath = {
    id: 'path-http',
    userId: 'user-1',
    goalId: 'goal-1',
    title: 'Web API Fundamentals',
    subject: 'HTTP & REST APIs',
    overallObjective: 'Master core web protocol concepts.',
    startingProficiency: 'Beginner',
    desiredProficiency: 'Practical fluency',
    suggestedDurationWeeks: 2,
    status: 'active',
    approvedAt: '2026-12-22T00:00:00.000Z',
    prerequisites: [],
    completionCriteria: ['Complete module'],
    milestones: [
      {
        id: 'ms-1',
        learningPathId: 'path-http',
        orderIndex: 0,
        title: 'Protocol Basics',
        outcome: 'Understand HTTP semantics.',
        completionCriteria: ['Pass check'],
        estimatedHours: 1,
        modules: [mod],
      },
    ],
    projects: [],
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
  };
  return { path, module: mod, lesson };
}

test('non-coding and conceptual lessons default to concept_check while coding and terminal lessons stay code_editor / terminal_command', () => {
  const conceptual = classifyLessonObjectiveForChallenge({
    subject: 'System Design',
    lessonTitle: 'Understanding REST Architecture & Idempotency',
    lessonFormat: 'conceptual_and_mathematical',
    objectives: ['Explain idempotency, statelessness, and HTTP status families.'],
  });
  assert.equal(conceptual.recommendedInteractionType, 'concept_check');
  assert.equal(conceptual.forbidCodeEditor, true);

  const nonProg = classifyLessonObjectiveForChallenge({
    subject: 'Digital Marketing',
    lessonTitle: 'Attribution Models & Funnel Metrics',
    lessonFormat: 'architecture_and_design',
    objectives: ['Compare first-touch, last-touch, and multi-touch attribution.'],
    nonProgramming: true,
  });
  assert.equal(nonProg.recommendedInteractionType, 'concept_check');
  assert.equal(nonProg.forbidCodeEditor, true);

  const coding = classifyLessonObjectiveForChallenge({
    subject: 'FastAPI',
    lessonTitle: 'Implement a GET /health endpoint with FastAPI',
    lessonFormat: 'coding_and_debugging',
    objectives: ['Write a FastAPI route handler returning JSON status ok.'],
    exampleLanguages: ['python'],
  });
  assert.equal(coding.recommendedInteractionType, 'code_editor');

  const terminal = classifyLessonObjectiveForChallenge({
    subject: 'Docker',
    lessonTitle: 'Build, tag, and run a Docker container',
    lessonFormat: 'cloud_and_operations',
    objectives: ['Use docker build and docker run CLI commands.'],
    exampleLanguages: ['bash'],
  });
  assert.equal(terminal.recommendedInteractionType, 'terminal_command');
});

test('validateGeneratedChallenge validates concept_check and fill_in_blank strictly', () => {
  const validExe = makeConceptCheckExercise();
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'concept_check',
      title: validExe.title,
      prompt: validExe.prompt,
      conceptQuestions: validExe.conceptQuestions,
      acceptanceCriteria: validExe.acceptanceCriteria,
      hints: validExe.hints,
    }).valid,
    true
  );

  // Too few questions (< 3)
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'concept_check',
      title: validExe.title,
      prompt: validExe.prompt,
      conceptQuestions: validExe.conceptQuestions?.slice(0, 2),
      acceptanceCriteria: validExe.acceptanceCriteria,
      hints: validExe.hints,
    }).valid,
    false
  );

  // Duplicate conceptTag rejected
  const dupTagQuestions = (validExe.conceptQuestions ?? []).map((q, idx) =>
    idx === 1 ? { ...q, conceptTag: 'idempotency' } : q
  );
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'concept_check',
      title: validExe.title,
      prompt: validExe.prompt,
      conceptQuestions: dupTagQuestions,
      acceptanceCriteria: validExe.acceptanceCriteria,
      hints: validExe.hints,
    }).valid,
    false
  );

  // starterCode forbidden on concept_check
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'concept_check',
      title: validExe.title,
      prompt: validExe.prompt,
      conceptQuestions: validExe.conceptQuestions,
      starterCode: 'def foo(): pass',
      acceptanceCriteria: validExe.acceptanceCriteria,
      hints: validExe.hints,
    }).valid,
    false
  );

  // Standalone fill_in_blank validation
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'fill_in_blank',
      title: 'Key Term Recall',
      prompt: 'HTTP GET is ___ meaning repeating it causes no side effects.',
      blanks: [{ id: 'b1', acceptedAnswers: ['idempotent'] }],
      acceptanceCriteria: ['Recalls the exact term'],
      hints: ['Starts with i.'],
    }).valid,
    true
  );
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'fill_in_blank',
      title: 'Missing Answer Key',
      prompt: 'HTTP GET is ___.',
      blanks: [{ id: 'b1', acceptedAnswers: [] }],
      acceptanceCriteria: ['Recalls term'],
      hints: ['Hint'],
    }).valid,
    false
  );
});

function makePracticeContextAndDecision(path: LearningPath, module: Module, lesson: Lesson) {
  const comp = {
    id: 'comp-http',
    learningPathId: path.id,
    code: 'HTTP-101',
    title: 'HTTP Semantics',
    description: 'Understand methods and status codes.',
  };
  const practiceContext = {
    baseContext: {
      userId: 'user-1',
      subject: path.subject,
      learningPathId: path.id,
      moduleId: module.id,
      lessonId: lesson.id,
      targetCompetency: comp,
      learnerProfile: {
        experienceLevel: 'beginner',
        primaryRole: 'Backend Developer',
        weeklyHoursAvailable: 6,
        preferredApproach: 'hands_on_first',
      },
      goal: {
        id: 'goal-1',
        title: path.title,
        targetOutcome: path.overallObjective,
      },
      knowledgeStateSummary: 'Beginner HTTP lesson.',
      prerequisiteStatuses: [],
      activeMisconceptions: [],
      recentEvidence: [],
      recentMistakes: [],
      moduleSummary: module.title,
      lessonSummary: lesson.title,
    },
    recentAttempts: [],
    previousExerciseTitles: [],
    recentPatternFingerprints: [],
    unresolvedMisconceptions: [],
    prerequisiteGaps: [],
  } as unknown as Parameters<typeof buildPracticeExerciseFromLessonExercise>[0]['context'];
  const decision = {
    mode: 'guided',
    difficulty: 'Beginner',
    format: 'concept_check',
    targetCompetencyId: comp.id,
    targetCompetencyCode: comp.code,
    targetCompetencyTitle: comp.title,
    targetMisconceptionIds: [],
    rationale: 'Verify understanding of all lesson concepts.',
    focusHint: 'HTTP methods and status codes',
  } as unknown as Parameters<typeof buildPracticeExerciseFromLessonExercise>[0]['decision'];
  return { practiceContext, decision };
}

test('public serializers strip all concept_check and fill_in_blank answer keys', () => {
  const exe = makeConceptCheckExercise();
  const publicLessonExe = toPublicLessonExercise(exe);
  assert.equal(publicLessonExe.interactionType, 'concept_check');
  assert.equal(publicLessonExe.conceptQuestions?.length, 5);
  for (const q of publicLessonExe.conceptQuestions ?? []) {
    assert.equal('correctOptionIds' in q, false);
    assert.equal('explanation' in q, false);
    for (const b of q.blanks ?? []) {
      assert.equal('acceptedAnswers' in b, false);
      assert.equal('caseSensitive' in b, false);
    }
  }

  const { path, module, lesson } = makeSamplePathAndLesson(exe);
  const { practiceContext, decision } = makePracticeContextAndDecision(path, module, lesson);
  const fullPractice = buildPracticeExerciseFromLessonExercise({
    lesson,
    exercise: exe,
    context: practiceContext,
    decision,
    nowIso: '2026-12-22T00:00:00.000Z',
  });
  const pubPractice = sanitizeExerciseForLearner(fullPractice, {
    currentHintIndex: 0,
    workedSolutionRevealed: false,
    submitted: false,
  });
  assert.ok(pubPractice);
  assert.equal(pubPractice.format, 'concept_check');
  assert.equal(pubPractice.conceptQuestions?.length, 5);
  for (const q of pubPractice.conceptQuestions ?? []) {
    assert.equal('correctOptionIds' in q, false);
    assert.equal('explanation' in q, false);
    for (const b of q.blanks ?? []) {
      assert.equal('acceptedAnswers' in b, false);
    }
  }

  // Session staleness detects mismatch between old single-question session and new concept_check lesson
  const legacyPractice: PracticeExerciseFull = {
    ...fullPractice,
    format: 'multiple_choice',
    interactionType: 'multiple_choice',
    conceptQuestions: undefined,
  };
  assert.equal(
    isPracticeSessionStaleForLesson(
      {
        id: 'prac-1',
        userId: 'user-1',
        learningPathId: path.id,
        moduleId: module.id,
        lessonId: lesson.id,
        competencyId: 'comp-http',
        competencyCode: 'HTTP-101',
        competencyTitle: 'HTTP Semantics',
        subject: path.subject,
        instructionalFormat: 'conceptual_and_mathematical',
        status: 'active',
        currentMode: 'guided',
        currentDifficulty: 'Beginner',
        currentAssistanceLevel: 'independent',
        currentHintIndex: 0,
        workedSolutionRevealedForCurrent: false,
        currentExerciseSubmitted: false,
        currentExercise: legacyPractice,
        attempts: [],
        recentFingerprints: [],
        version: 1,
        processedRequestIds: [],
        createdAt: '2026-12-22T00:00:00.000Z',
        updatedAt: '2026-12-22T00:00:00.000Z',
      },
      lesson
    ),
    true
  );
});

test('evaluatePracticeSubmission grades concept_check deterministically with normalization, partial credit, and 80% pass gate', async () => {
  assert.equal(normalizeBlankAnswer('  `GET`  '), 'get');
  assert.equal(normalizeBlankAnswer(' "201  Created" '), '201 created');
  assert.equal(normalizeBlankAnswer('  Get ', true), 'Get');

  const exe = makeConceptCheckExercise();
  const { path, module, lesson } = makeSamplePathAndLesson(exe);
  const { practiceContext, decision } = makePracticeContextAndDecision(path, module, lesson);
  const full = buildPracticeExerciseFromLessonExercise({
    lesson,
    exercise: exe,
    context: practiceContext,
    decision,
    nowIso: '2026-12-22T00:00:00.000Z',
  });

  // 1. 4/5 correct -> 80% -> PASS (with case/backtick normalization on fill-in blanks)
  const passEval = await evaluatePracticeSubmission({
    exercise: full,
    submission: {
      conceptAnswers: {
        q1: { selectedOptionIds: ['c'] },
        q2: { selectedOptionIds: ['a', 'c'] },
        q3: { blankAnswers: { b1: '`201 created`' } },
        q4: { blankAnswers: { b1: '  get  ' } },
        q5: { selectedOptionIds: ['b'] }, // incorrect
      },
    },
    subject: path.subject,
    attemptId: 'att-pass',
  });
  assert.equal(passEval.verificationMethod, 'deterministic');
  assert.equal(passEval.scorePercent, 80);
  assert.equal(passEval.passed, true);
  assert.equal(passEval.outcome, 'correct');
  assert.equal(passEval.criterionResults.length, 5);
  assert.equal(passEval.reasoningGaps.length, 1);
  assert.match(passEval.reasoningGaps[0], /Idempotent Replacement/);

  // 2. 2/5 full + partial multi-select (50%) -> 50% -> partially_correct, NOT passed
  const partialEval = await evaluatePracticeSubmission({
    exercise: full,
    submission: {
      conceptAnswers: {
        q1: { selectedOptionIds: ['c'] },
        q2: { selectedOptionIds: ['a'] }, // 1 of 2 -> 50%
        q3: { blankAnswers: { b1: '200' } }, // wrong
        q4: { blankAnswers: { b1: 'get' } },
        q5: { selectedOptionIds: ['d'] }, // wrong
      },
    },
    subject: path.subject,
    attemptId: 'att-partial',
  });
  assert.equal(partialEval.scorePercent, 50);
  assert.equal(partialEval.passed, false);
  assert.equal(partialEval.outcome, 'partially_correct');
  assert.equal(partialEval.reasoningGaps.length, 3);
});

test('enrichLessonContent persists a validated multi-question concept_check end-to-end', async () => {
  const exe = makeConceptCheckExercise();
  const { path, module, lesson } = makeSamplePathAndLesson({
    ...exe,
    title: 'Pending',
    prompt: 'Pending enrichment placeholder.',
  });

  const aiStub = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          motivation: 'HTTP semantics keep web APIs predictable and debuggable.',
          problemSolved: 'Prevents misusing POST for reads or returning 200 on failures.',
          relationToPrevious: 'Builds on client-server fundamentals.',
          conceptualExplanation:
            '### Safe & Idempotent Verbs\n- GET is safe and idempotent.\n- PUT replaces idempotently.\n- POST is not idempotent.\n### Status Codes\n- 201 Created for new resources.\n- 4xx for client errors.',
          internalMechanics:
            '1. Client sends method + URI.\n2. Server executes handler.\n3. Server returns status code + headers + payload.',
          whenToUse: 'Use accurate HTTP methods and status codes on every REST endpoint.',
          commonMistakes: ['Returning 200 OK for validation failures.'],
          practicalApplications: ['Designing RESTful microservices.'],
          tradeoffsAndAlternatives: [
            {
              approach: 'REST semantics',
              pros: 'Standard caching and retry safety',
              cons: 'Requires careful verb design',
              whenToUse: 'Public HTTP APIs',
            },
          ],
          diagram: {
            title: 'HTTP Request/Response Flow',
            nodes: [
              { id: 'n1', label: 'Client', role: 'Sends verb and URI' },
              { id: 'n2', label: 'Server', role: 'Processes request' },
              { id: 'n3', label: 'Response', role: 'Status code and body' },
            ],
            edges: [
              { from: 'n1', to: 'n2', label: 'GET /items' },
              { from: 'n2', to: 'n3', label: '200 OK' },
            ],
          },
          codeExamples: [
            {
              title: 'Resource Creation Trace',
              language: 'text',
              code: 'POST /items -> 201 Created',
              explanation: 'POST creates a new item and returns 201.',
              engineeringContext: 'REST API design',
            },
          ],
          practicalDemonstration: 'Send GET, POST, and PUT requests and inspect status codes.',
          exercises: [
            {
              title: exe.title,
              type: 'guided',
              interactionType: 'concept_check',
              prompt: exe.prompt,
              starterCode: '',
              language: '',
              conceptQuestions: exe.conceptQuestions,
              acceptanceCriteria: exe.acceptanceCriteria,
              hints: exe.hints,
            },
          ],
          summary: 'Accurate HTTP methods and status codes make APIs reliable and cache-friendly.',
          acceptanceCriteria: ['Demonstrates mastery of all taught HTTP concepts.'],
        }),
      }),
    },
  };

  const enriched = await enrichLessonContent({
    learningPath: path,
    module,
    lesson,
    client: aiStub as never,
  });

  assert.equal(enriched.exercises[0]?.interactionType, 'concept_check');
  assert.equal(enriched.exercises[0]?.evaluationStrategy, 'deterministic_concept_check');
  assert.equal(enriched.exercises[0]?.verificationMode, 'deterministic_js');
  assert.equal(enriched.exercises[0]?.conceptQuestions?.length, 5);
});

test('concept_check and fill_in_blank map to objective_only evidence and cannot establish mastery alone', async () => {
  const exe = makeConceptCheckExercise();
  const { path, module, lesson } = makeSamplePathAndLesson(exe);
  const { practiceContext, decision } = makePracticeContextAndDecision(path, module, lesson);
  const full = buildPracticeExerciseFromLessonExercise({
    lesson,
    exercise: exe,
    context: practiceContext,
    decision,
    nowIso: '2026-12-22T10:00:00.000Z',
  });
  const independentFull: PracticeExerciseFull = { ...full, mode: 'application' };

  // 1. Passing independent concept_check -> objective_only, deterministic, capped <= 65, proficiency = 'practising'
  const passEval = await evaluatePracticeSubmission({
    exercise: independentFull,
    submission: {
      conceptAnswers: {
        q1: { selectedOptionIds: ['c'] },
        q2: { selectedOptionIds: ['a', 'c'] },
        q3: { blankAnswers: { b1: '201' } },
        q4: { blankAnswers: { b1: 'GET' } },
        q5: { selectedOptionIds: ['a'] },
      },
    },
    subject: path.subject,
    attemptId: 'att-ev-pass',
    nowIso: '2026-12-22T10:00:00.000Z',
  });
  assert.equal(passEval.passed, true);
  assert.equal(passEval.scorePercent, 100);

  const passSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: independentFull,
    evaluation: passEval,
    assistanceLevel: 'independent',
    attemptId: 'att-ev-pass',
  });
  assert.equal(passSpec.shouldRecord, true);
  assert.equal(passSpec.verificationType, 'deterministic');
  assert.equal(passSpec.evidenceScope, 'objective_only');
  assert.equal(passSpec.dimension, 'conceptual_understanding');
  assert.equal(passSpec.assisted, false);
  assert.equal(passSpec.passed, true);

  const evidenceInput: CompetencyEvidenceInput = {
    id: 'ev-cc-1',
    competencyId: 'comp-http',
    sourceType: passSpec.sourceType,
    verificationType: passSpec.verificationType,
    evidenceScope: passSpec.evidenceScope,
    dimension: passSpec.dimension,
    score: passSpec.score,
    passed: passSpec.passed,
    assisted: passSpec.assisted,
    createdAt: '2026-12-22T10:00:00.000Z',
  };
  const node = projectKnowledgeNode({
    competency: {
      id: 'comp-http',
      learningPathId: path.id,
      code: 'HTTP-101',
      title: 'HTTP Semantics',
      description: 'Understand HTTP methods and status codes.',
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
    },
    evidence: [evidenceInput],
    nowIso: '2026-12-22T10:00:00.000Z',
  });
  assert.equal(node.proficiency, 'practising');
  assert.ok(node.confidenceScore <= 65, `Expected confidenceScore <= 65, got ${node.confidenceScore}`);

  // 2. Incomplete submission (4/5 answered correctly, 5th omitted -> raw avg 80%) MUST fail & never create passing evidence
  const incompleteEval = await evaluatePracticeSubmission({
    exercise: independentFull,
    submission: {
      conceptAnswers: {
        q1: { selectedOptionIds: ['c'] },
        q2: { selectedOptionIds: ['a', 'c'] },
        q3: { blankAnswers: { b1: '201' } },
        q4: { blankAnswers: { b1: 'GET' } },
        // q5 omitted
      },
    },
    subject: path.subject,
    attemptId: 'att-ev-incomplete',
    nowIso: '2026-12-22T10:00:00.000Z',
  });
  assert.equal(incompleteEval.scorePercent, 80);
  assert.equal(incompleteEval.passed, false);
  assert.equal(incompleteEval.outcome, 'partially_correct');
  assert.match(incompleteEval.feedbackSummary, /Incomplete submission \(4\/5 answered/);
  assert.ok(incompleteEval.reasoningGaps.some((g) => /Incomplete submission/.test(g)));
  assert.equal(incompleteEval.criterionResults.length, 5);

  const incompleteSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: independentFull,
    evaluation: incompleteEval,
    assistanceLevel: 'independent',
    attemptId: 'att-ev-incomplete',
  });
  assert.equal(incompleteSpec.passed, false);

  // 3. Failed and worked_solution attempts never record passing evidence
  const failedEval = await evaluatePracticeSubmission({
    exercise: independentFull,
    submission: {
      conceptAnswers: {
        q1: { selectedOptionIds: ['a'] },
        q2: { selectedOptionIds: ['b'] },
        q3: { blankAnswers: { b1: '500' } },
        q4: { blankAnswers: { b1: 'POST' } },
        q5: { selectedOptionIds: ['c'] },
      },
    },
    subject: path.subject,
    attemptId: 'att-ev-fail',
  });
  const failedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: independentFull,
    evaluation: failedEval,
    assistanceLevel: 'independent',
    attemptId: 'att-ev-fail',
  });
  assert.equal(failedSpec.passed, false);

  const workedSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: independentFull,
    evaluation: passEval,
    assistanceLevel: 'worked_solution',
    attemptId: 'att-ev-worked',
  });
  assert.equal(workedSpec.shouldRecord, false);
  assert.equal(workedSpec.passed, false);

  // 4. Standalone fill_in_blank also maps to objective_only
  const fibExe: PracticeExerciseFull = {
    ...independentFull,
    format: 'fill_in_blank',
    interactionType: 'fill_in_blank',
    conceptQuestions: undefined,
    blanks: [{ id: 'b1', acceptedAnswers: ['idempotent'] }],
  };
  const fibEval = await evaluatePracticeSubmission({
    exercise: fibExe,
    submission: { blankAnswers: { b1: 'idempotent' } },
    subject: path.subject,
    attemptId: 'att-fib',
  });
  const fibSpec = mapPracticeAttemptToEvidenceSpec({
    exercise: fibExe,
    evaluation: fibEval,
    assistanceLevel: 'independent',
    attemptId: 'att-fib',
  });
  assert.equal(fibSpec.evidenceScope, 'objective_only');
  assert.equal(fibSpec.verificationType, 'deterministic');
});

test('validateGeneratedChallenge enforces 3-8 question bound and rejects duplicate prompts', () => {
  const base = makeConceptCheckExercise();
  const nineQuestions = Array.from({ length: 9 }, (_, i) => ({
    id: `q${i + 1}`,
    conceptTag: `Concept ${i + 1}`,
    type: 'multiple_choice' as const,
    prompt: `Which statement best describes unique concept number ${i + 1}?`,
    options: [
      { id: 'a', label: 'Alpha definition' },
      { id: 'b', label: 'Beta definition' },
      { id: 'c', label: 'Gamma definition' },
    ],
    correctOptionIds: ['a'],
    explanation: `Explains concept ${i + 1}.`,
  }));
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'concept_check',
      title: base.title,
      prompt: base.prompt,
      conceptQuestions: nineQuestions,
      acceptanceCriteria: base.acceptanceCriteria,
      hints: base.hints,
    }).valid,
    false
  );

  // Duplicate prompt under distinct conceptTags must fail
  const dupPrompt = (base.conceptQuestions ?? []).map((q, idx) =>
    idx === 1
      ? {
          ...q,
          conceptTag: 'Different Tag',
          prompt: (base.conceptQuestions ?? [])[0].prompt.toLowerCase(),
        }
      : q
  );
  assert.equal(
    validateGeneratedChallenge({
      interactionType: 'concept_check',
      title: base.title,
      prompt: base.prompt,
      conceptQuestions: dupPrompt,
      acceptanceCriteria: base.acceptanceCriteria,
      hints: base.hints,
    }).valid,
    false
  );
});

test('deterministic blank grading handles case sensitivity, delimiters, punctuation, whitespace, partials, and lookalikes', () => {
  // Mismatched quotes must NOT be stripped
  assert.equal(normalizeBlankAnswer('"GET\''), '"get\'');
  assert.equal(normalizeBlankAnswer('`GET`'), 'get');
  assert.equal(normalizeBlankAnswer('  pip   install  '), 'pip install');
  assert.equal(normalizeBlankAnswer('  GET ', true), 'GET');

  const exe: PracticeExerciseFull = {
    id: 'pex-fib-edge',
    mode: 'application',
    difficulty: 'Beginner',
    format: 'fill_in_blank',
    interactionType: 'fill_in_blank',
    title: 'Multi-blank edge cases',
    prompt: 'Fill all blanks accurately.',
    instructions: ['Provide exact values.'],
    estimatedMinutes: 5,
    targetCompetencyId: 'comp-1',
    targetCompetencyCode: 'CORE-101',
    targetCompetencyTitle: 'Core Terms',
    selectionRationale: 'Edge case test',
    patternFingerprint: 'fp-fib-edge',
    blanks: [
      { id: 'b1', label: 'Status', acceptedAnswers: ['201', '201 Created', 'HTTP 201'] },
      { id: 'b2', label: 'Method', acceptedAnswers: ['GET'], caseSensitive: true },
      { id: 'b3', label: 'Command', acceptedAnswers: ['pip install'] },
      { id: 'b4', label: 'Venv', acceptedAnswers: ['source .venv/bin/activate'] },
      { id: 'b5', label: 'Lang', acceptedAnswers: ['C++'] },
    ],
    hints: [],
    expectedAnswer: '201 | GET | pip install | source .venv/bin/activate | C++',
    rubricCriteria: [],
    partialCreditGuidance: '',
    referenceSolution: '',
    explanation: 'Exact terms required.',
    generatedByModel: 'test',
    generatedAt: '2026-12-22T00:00:00.000Z',
  };

  // All correct with multiple accepted answer + whitespace normalization
  const allOk = evaluateFillInBlankSubmission({
    exercise: exe,
    blankAnswers: {
      b1: '  http   201  ',
      b2: 'GET',
      b3: '  pip   install ',
      b4: 'source .venv/bin/activate',
      b5: 'c++',
    },
  });
  assert.equal(allOk.scorePercent, 100);
  assert.equal(allOk.passed, true);

  // Case-sensitive failure + punctuation mismatch + lookalikes
  const badLookalikes = evaluateFillInBlankSubmission({
    exercise: exe,
    blankAnswers: {
      b1: '200', // lookalike status
      b2: 'get', // wrong case (caseSensitive: true)
      b3: 'pip uninstall', // lookalike command
      b4: 'source venv/bin/activate', // missing dot
      b5: 'C', // missing ++
    },
  });
  assert.equal(badLookalikes.scorePercent, 0);
  assert.equal(badLookalikes.passed, false);
  assert.equal(badLookalikes.outcome, 'incorrect');

  // Mismatched quotes & partial completion (1/5)
  const partial = evaluateFillInBlankSubmission({
    exercise: exe,
    blankAnswers: {
      b1: '"201\'', // mismatched quotes -> must fail
      b2: 'GET/POST', // lookalike -> must fail
      b3: '   ', // whitespace -> must fail
      b4: 'source .venv/bin/activate', // only this matches
    },
  });
  assert.equal(partial.scorePercent, 20);
  assert.equal(partial.passed, false);
  assert.equal(partial.outcome, 'partially_correct');
});

test('POST /api/practice/sessions/:id/submit enforces strict schema, hides answer keys, rejects incomplete pass, and persists objective_only evidence', async () => {
  const prevFallback = process.env.USE_LOCAL_UID_FALLBACK;
  process.env.USE_LOCAL_UID_FALLBACK = 'true';
  const isolatedData = createIsolatedTestDataDir('skillforge-cc-api');
  const uid = `cc-alice-${process.pid}-${Date.now()}`;

  const app = express();
  app.use(express.json());
  app.use(
    '/api',
    createApiRouter({
      requireAuth: () => true,
      verifyIdToken: async (token: string) => {
        if (token === 'token-alice') {
          return { uid, email: 'alice@example.com', name: 'Alice' };
        }
        throw new Error('Unauthorized');
      },
    })
  );

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}/api`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: 'Bearer token-alice',
  };

  try {
    // Seed a concept_check lesson into Alice's workspace
    const repo = resolveRepositoryForLearner({
      uid,
      email: 'alice@example.com',
      displayName: 'Alice',
      authMode: 'firebase_authenticated',
    });
    const snap = await repo.getSnapshot();
    const firstPath = snap.learningPaths[0];
    const firstMs = firstPath.milestones[0];
    const firstMod = firstMs.modules[0];
    const firstLesson = firstMod.lessons[0];
    const ccExercise: Exercise = {
      ...makeConceptCheckExercise(),
      id: 'exe-api-cc',
      lessonId: firstLesson.id,
    };
    await repo.updateLearningPath(firstPath.id, (p) => ({
      ...p,
      milestones: p.milestones.map((ms) =>
        ms.id !== firstMs.id
          ? ms
          : {
              ...ms,
              modules: ms.modules.map((m) =>
                m.id !== firstMod.id
                  ? m
                  : {
                      ...m,
                      lessons: m.lessons.map((l) =>
                        l.id !== firstLesson.id ? l : { ...l, exercises: [ccExercise] }
                      ),
                    }
              ),
            }
      ),
    }));

    // 1. Start lesson challenge session -> verify zero answer-key leakage
    const startRes = await fetch(`${baseUrl}/practice/sessions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        learningPathId: firstPath.id,
        moduleId: firstMod.id,
        lessonId: firstLesson.id,
        source: 'lesson_challenge',
      }),
    });
    assert.equal(startRes.status, 201);
    const startRaw = await startRes.text();
    assert.equal(startRaw.includes('correctOptionIds'), false);
    assert.equal(startRaw.includes('acceptedAnswers'), false);
    assert.equal(startRaw.includes('201 created'), false);
    const startBody = JSON.parse(startRaw) as PracticeSessionActionResponse;
    assert.equal(startBody.session.currentExercise?.format, 'concept_check');

    // 2. Tamper attempt (inject scorePercent / passed) must be rejected with 400
    const tamperRes = await fetch(
      `${baseUrl}/practice/sessions/${startBody.session.id}/submit`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          submission: {
            conceptAnswers: { q1: { selectedOptionIds: ['c'] } },
            scorePercent: 100,
            passed: true,
          },
        }),
      }
    );
    assert.equal(tamperRes.status, 400);

    // 3. Submit complete passing concept_check -> persists criterionResults & objective_only evidence
    const submitRes = await fetch(
      `${baseUrl}/practice/sessions/${startBody.session.id}/submit`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          submission: {
            conceptAnswers: {
              q1: { selectedOptionIds: ['c'] },
              q2: { selectedOptionIds: ['a', 'c'] },
              q3: { blankAnswers: { b1: '201' } },
              q4: { blankAnswers: { b1: 'get' } },
              q5: { selectedOptionIds: ['a'] },
            },
          },
        }),
      }
    );
    assert.equal(submitRes.status, 200);
    const submitBody = (await submitRes.json()) as PracticeSessionActionResponse;
    const latestAttempt = submitBody.session.attempts[submitBody.session.attempts.length - 1];
    assert.equal(latestAttempt.evaluation.passed, true);
    assert.equal(latestAttempt.evaluation.scorePercent, 100);
    assert.equal(latestAttempt.evaluation.criterionResults.length, 5);
    assert.equal(latestAttempt.evidenceRecorded, true);

    const wsRes = await fetch(`${baseUrl}/workspace`, { headers });
    const ws = (await wsRes.json()) as WorkspaceSnapshot;
    const ev = ws.competencyEvidence.find((e) => e.id === latestAttempt.evidenceId);
    assert.ok(ev);
    assert.equal(ev.evidenceScope, 'objective_only');
    assert.equal(ev.verificationType, 'deterministic');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    isolatedData.cleanup();
    if (prevFallback === undefined) delete process.env.USE_LOCAL_UID_FALLBACK;
    else process.env.USE_LOCAL_UID_FALLBACK = prevFallback;
  }
});
