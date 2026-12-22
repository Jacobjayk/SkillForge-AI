import test from 'node:test';
import assert from 'node:assert/strict';
import type { LearningPath, Lesson } from '../../../../shared/types';
import {
  CurriculumRefineResponseSchema,
  applyCurriculumRefineOperations,
  createDraftVersionSnapshot,
  refineDraftCurriculum,
} from '../curriculumRefineService';
import { FallbackChainAdapter } from '../../fallbackChain';
import { AIProviderError } from '../../providers/errors';
import { OpenAIProviderAdapter } from '../../providers/openaiAdapter';
import { createCompatClientFromAdapter } from '../../providers/registry';
import type { AIProviderAdapter } from '../../providers/types';

function makeLesson(id: string, moduleId: string, title: string, minutes: number, expanded = false): Lesson {
  return {
    id,
    moduleId,
    orderIndex: 0,
    title,
    estimatedMinutes: minutes,
    format: 'coding_and_debugging',
    objectives: [
      {
        id: `obj-${id}`,
        statement: `Implement ${title} cleanly.`,
        measurableCriteria: `Verified ${title}.`,
      },
    ],
    prerequisites: [],
    motivation: 'Practical API work.',
    conceptualExplanation: expanded ? 'FULL EXPANDED EXPLANATION DO NOT LOSE' : 'Outline pending.',
    internalMechanics: '1. Implement.\n2. Verify.',
    tradeoffsAndAlternatives: [],
    codeExamples: expanded
      ? [
          {
            id: `ex-${id}`,
            title: 'Expanded Example',
            language: 'python',
            code: 'from fastapi import FastAPI\napp = FastAPI()',
            explanation: 'Creates the app.',
            engineeringContext: 'FastAPI',
          },
        ]
      : [],
    practicalDemonstration: 'Run and inspect output.',
    exercises: [
      {
        id: `exe-${id}`,
        lessonId: id,
        title: `Exercise: ${title}`,
        type: 'guided',
        prompt: `Build ${title}.`,
        language: 'python',
        acceptanceCriteria: [`${title} works`],
        hints: ['Start minimal'],
        verificationMode: 'sandbox_execution',
        responseFormat: 'code_writing',
        evaluationStrategy: 'sandbox_execution',
      },
    ],
    summary: `Built ${title}.`,
    resources: [],
    acceptanceCriteria: [`Verified ${title}`],
    generatedByModel: expanded ? 'gemini-2.5-flash' : 'outline_pending_expansion',
    generatedAt: '2026-12-10T00:00:00.000Z',
  };
}

function makeSampleDraftPath(): LearningPath {
  return {
    id: 'path-draft-1',
    userId: 'user-1',
    goalId: 'goal-1',
    title: 'FastAPI for AI Engineering',
    subject: 'FastAPI for AI engineering',
    overallObjective: 'Build and deploy FastAPI services for AI workloads.',
    startingProficiency: 'Intermediate Python',
    desiredProficiency: 'Production readiness',
    suggestedDurationWeeks: 4,
    status: 'draft',
    approvedAt: null,
    prerequisites: [],
    completionCriteria: ['Complete all milestones'],
    milestones: [
      {
        id: 'ms-1',
        learningPathId: 'path-draft-1',
        orderIndex: 0,
        title: 'Milestone 1 – Foundations',
        outcome: 'Build first async endpoints.',
        completionCriteria: ['Pass module quizzes'],
        estimatedHours: 1,
        modules: [
          {
            id: 'mod-1',
            milestoneId: 'ms-1',
            orderIndex: 0,
            title: 'FastAPI Basics',
            rationale: 'Build validated routes.',
            estimatedMinutes: 20,
            format: 'coding_and_debugging',
            competencyIds: ['comp-1'],
            lessons: [
              makeLesson('les-1', 'mod-1', 'First FastAPI App', 10, true),
              makeLesson('les-2', 'mod-1', 'Install CLI Account Chore', 10, false),
            ],
            practicalAssignment: {
              id: 'pa-1',
              title: 'Health API',
              scenario: 'Serve /health.',
              deliverables: ['main.py'],
              acceptanceCriteria: ['Returns 200'],
            },
          },
          {
            id: 'mod-2',
            milestoneId: 'ms-1',
            orderIndex: 1,
            title: 'Pydantic Models',
            rationale: 'Validate AI request payloads.',
            estimatedMinutes: 15,
            format: 'coding_and_debugging',
            competencyIds: ['comp-1'],
            lessons: [
              makeLesson('les-3', 'mod-2', 'Typed Request Schemas', 15, false),
            ],
            practicalAssignment: {
              id: 'pa-2',
              title: 'Schema Validator',
              scenario: 'Validate query payload.',
              deliverables: ['schemas.py'],
              acceptanceCriteria: ['Rejects invalid inputs'],
            },
          },
        ],
      },
    ],
    projects: [],
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  };
}

test('createDraftVersionSnapshot deep-clones milestones so later draft mutations never mutate v1', () => {
  const path = makeSampleDraftPath();
  const v1 = createDraftVersionSnapshot(path, {
    versionNumber: 1,
    label: 'Initial draft',
    summary: 'Initial blueprint',
  });

  assert.equal(v1.versionNumber, 1);
  assert.equal(v1.moduleCount, 2);
  assert.equal(v1.lessonCount, 3);
  assert.equal(v1.totalMinutes, 35);

  path.title = 'Mutated Title';
  path.milestones[0].modules[0].lessons[0].title = 'Mutated Lesson';
  assert.equal(v1.title, 'FastAPI for AI Engineering');
  assert.equal(v1.milestones[0].modules[0].lessons[0].title, 'First FastAPI App');
});

test('applyCurriculumRefineOperations supports add/update/remove/move across modules, preserves expanded Lesson 1, recalculates durations, and enforces non-empty guards', () => {
  const original = makeSampleDraftPath();

  const res = applyCurriculumRefineOperations(original, [
    {
      op: 'remove_lesson',
      lessonId: 'les-2',
    },
    {
      op: 'add_lesson',
      moduleId: 'mod-1',
      title: 'POST /predict Endpoint',
      estimatedMinutes: 12,
      focus: 'Accept JSON payloads and return typed predictions.',
      insertAfterLessonId: 'les-1',
    },
    {
      op: 'update_lesson',
      lessonId: 'les-1',
      title: 'First FastAPI Health Route',
      estimatedMinutes: 8,
    },
    {
      op: 'move_lesson',
      lessonId: 'les-1',
      targetModuleId: 'mod-2',
      targetIndex: 1,
    },
    {
      op: 'add_module',
      milestoneId: 'ms-1',
      title: 'SSE Token Streaming',
      rationale: 'Stream LLM tokens cleanly over HTTP.',
      lessons: [
        { title: 'Async Generator Streams', estimatedMinutes: 15, focus: 'Stream chunks with StreamingResponse.' },
        { title: 'Handle Stream Disconnects', estimatedMinutes: 12, focus: 'Cancel upstream work cleanly on disconnect.' },
      ],
    },
    {
      op: 'add_milestone',
      title: 'Milestone 2 – Testing & Cloud Run',
      outcome: 'Test and deploy containerized FastAPI services to Cloud Run.',
      modules: [
        {
          title: 'Pytest & Dependency Overrides',
          rationale: 'Test endpoints deterministically without hitting live LLMs.',
          lessons: [
            { title: 'Mock Model via dependency_overrides', estimatedMinutes: 15 },
          ],
        },
      ],
    },
    // Guarded removals: les-3 cannot be moved out if it's the only lesson? No, mod-2 now has [les-3, les-1], so try removing the sole lesson of mod-3 or removing a milestone down to 0
    {
      op: 'remove_milestone',
      milestoneId: 'ms-nonexistent',
    },
  ]);

  assert.ok(res.appliedCount >= 6);
  // Original path stayed untouched
  assert.equal(original.milestones.length, 1);
  assert.equal(original.milestones[0].modules[0].lessons.length, 2);

  // Check moved expanded lesson retained its expanded content & updated title/minutes
  const mod1 = res.updatedPath.milestones[0].modules[0];
  const mod2 = res.updatedPath.milestones[0].modules[1];
  assert.equal(mod1.lessons.length, 1);
  assert.equal(mod1.lessons[0].title, 'POST /predict Endpoint');
  assert.equal(mod1.lessons[0].estimatedMinutes, 12);
  assert.equal(mod1.estimatedMinutes, 12);

  assert.equal(mod2.lessons.length, 2);
  assert.equal(mod2.lessons[1].id, 'les-1');
  assert.equal(mod2.lessons[1].title, 'First FastAPI Health Route');
  assert.equal(mod2.lessons[1].conceptualExplanation, 'FULL EXPANDED EXPLANATION DO NOT LOSE');
  assert.equal(mod2.estimatedMinutes, 23); // 15 + 8

  // Added module
  const mod3 = res.updatedPath.milestones[0].modules[2];
  assert.equal(mod3.title, 'SSE Token Streaming');
  assert.equal(mod3.lessons.length, 2);
  assert.equal(mod3.estimatedMinutes, 27);
  assert.equal(res.updatedPath.milestones[0].estimatedHours, 1); // 12 + 23 + 27 = 62m -> 1h

  // Added milestone
  assert.equal(res.updatedPath.milestones.length, 2);
  assert.equal(res.updatedPath.milestones[1].title, 'Milestone 2 – Testing & Cloud Run');

  // Guardrail check: cannot remove the last remaining lesson in mod1
  const guardRes = applyCurriculumRefineOperations(res.updatedPath, [
    { op: 'remove_lesson', lessonId: mod1.lessons[0].id },
  ]);
  assert.equal(guardRes.appliedCount, 0);
  assert.equal(guardRes.updatedPath.milestones[0].modules[0].lessons.length, 1);
});

test('refineDraftCurriculum handles answer mode (no mutation) and patch mode with alias normalization', async () => {
  const draft = makeSampleDraftPath();

  const answerStub = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          reply: 'Milestone 1 starts with routes and schemas so you build working endpoints immediately.',
          operations: [],
        }),
      }),
    },
  };

  const answerResult = await refineDraftCurriculum({
    path: draft,
    message: 'Why is Pydantic in Milestone 1?',
    client: answerStub,
  });

  assert.equal(answerResult.mode, 'answer');
  assert.equal(answerResult.appliedCount, 0);
  assert.equal(answerResult.changedLessonIds.length, 0);
  assert.match(answerResult.assistantReply, /Milestone 1/);

  const patchStub = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          mode: 'patch',
          assistantReply: 'Removed the CLI setup chore lesson so every lesson produces testable code.',
          label: 'Removed setup chore',
          edits: [
            {
              type: 'remove_lesson',
              lesson_id: 'les-2',
            },
          ],
        }),
      }),
    },
  };

  const patchResult = await refineDraftCurriculum({
    path: draft,
    message: 'Remove the account/CLI setup chore lesson',
    history: [{ role: 'user', content: 'Why is Pydantic in Milestone 1?' }],
    client: patchStub,
  });

  assert.equal(patchResult.mode, 'patch');
  assert.equal(patchResult.appliedCount, 1);
  assert.equal(patchResult.changeLabel, 'Removed setup chore');
  assert.match(patchResult.changeSummary ?? '', /-1 lessons · 2 total/);
  assert.deepEqual(patchResult.changedModuleIds, ['mod-1']);
  assert.equal(patchResult.updatedPath.milestones[0].modules[0].lessons.length, 1);
});

test('refineDraftCurriculum sends compact outline JSON, maxOutputTokens=8192, and explicit operations responseSchema', async () => {
  const draft = makeSampleDraftPath();
  draft.overallObjective = 'A'.repeat(400);
  let capturedParams: Record<string, unknown> | undefined;

  const spyStub = {
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        capturedParams = params;
        return {
          text: JSON.stringify({
            mode: 'answer',
            assistantReply: 'Looks well structured.',
            operations: [],
          }),
        };
      },
    },
  };

  await refineDraftCurriculum({
    path: draft,
    message: 'Is this pacing good?',
    client: spyStub,
  });

  assert.ok(capturedParams);
  const contents = String(capturedParams.contents ?? '');
  assert.ok(!contents.includes('\n  "milestones":'), 'outline JSON should be compact (no pretty-print indent)');
  assert.ok(!contents.includes('"index":'), 'lesson index should be omitted from compact outline');
  assert.ok(!contents.includes('A'.repeat(250)), 'overallObjective should be trimmed in compact outline');
  const smallOutlineJson = JSON.parse(contents.split('\n')[1] ?? '{}') as {
    milestones: Array<{
      modules: Array<{ format: string; lessons: Array<{ focus?: string; format?: string }> }>;
    }>;
  };
  const smallLesson = smallOutlineJson.milestones[0]?.modules[0]?.lessons[0];
  assert.ok(smallLesson?.focus, 'small drafts (<=30 lessons) should retain per-lesson focus');
  assert.equal(
    smallLesson?.format,
    undefined,
    'lesson format matching module format should be omitted'
  );

  const config = (capturedParams.config ?? {}) as Record<string, unknown>;
  assert.equal(config.maxOutputTokens, 8192);
  assert.equal(config.timeoutMs, 150_000);
  const schema = (config.responseSchema ?? {}) as {
    properties?: {
      operations?: {
        items?: {
          properties?: {
            op?: { enum?: string[] };
            lessons?: unknown;
            modules?: unknown;
          };
          required?: string[];
        };
      };
    };
  };
  const opItems = schema.properties?.operations?.items;
  assert.ok(opItems?.properties?.op?.enum?.includes('add_module'));
  assert.ok(opItems?.properties?.lessons);
  assert.ok(opItems?.properties?.modules);
  assert.deepEqual(opItems?.required, ['op']);
});

test('refineDraftCurriculum recovers on retry after truncated non-JSON fragment and defaults missing add_module rationale', async () => {
  const draft = makeSampleDraftPath();
  const truncatedFragment =
    'Execute similarity queries and hybrid keyword-vector search", format: "coding_and_debugging" } ] }` - `{ op: "add_module", milestoneId: "ms-1", title: "RAG Pipelines", lessons: [{ title: "Chunking", focus: "Implement smart text chunking strategies for ingestion", format: "coding_and_debugging" }, { title: "Retrieval & Context Injection", estimatedMinutes: 12, focus: "';
  const calls: string[] = [];

  const retryStub = {
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        calls.push(String(params.contents ?? ''));
        if (calls.length === 1) {
          return { text: truncatedFragment };
        }
        return {
          text: JSON.stringify({
            mode: 'patch',
            assistantReply: 'Added RAG Pipelines module with concise lessons.',
            changeLabel: 'Added RAG Pipelines',
            operations: [
              {
                op: 'add_module',
                milestoneId: 'ms-1',
                title: 'RAG Pipelines',
                lessons: [
                  {
                    title: 'Smart Text Chunking',
                    estimatedMinutes: 12,
                    focus: 'Split documents with overlap for retrieval.',
                    format: 'coding_and_debugging',
                  },
                ],
              },
            ],
          }),
        };
      },
    },
  };

  const result = await refineDraftCurriculum({
    path: draft,
    message: 'Replace classic ML with RAG pipelines',
    client: retryStub,
  });

  assert.equal(calls.length, 2);
  assert.match(calls[1], /CORRECTION REQUIRED:/);
  assert.equal(result.mode, 'patch');
  assert.equal(result.appliedCount, 1);
  assert.equal(result.updatedPath.milestones[0].modules.length, 3);
  const addedMod = result.updatedPath.milestones[0].modules[2];
  assert.equal(addedMod.title, 'RAG Pipelines');
  assert.equal(addedMod.rationale, 'Build verified hands-on skills in this module.');
});

test('CurriculumRefineResponseSchema rejects nested op objects, missing/non-array operations, empty patch mode, and incomplete operations', () => {
  // Nested operation object masquerading as root
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      op: 'add_module',
      milestoneId: 'ms-1',
      title: 'RAG Pipelines',
      lessons: [{ title: 'Chunking', estimatedMinutes: 10 }],
    }).success,
    false
  );

  // Missing operations
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      mode: 'patch',
      assistantReply: 'Done.',
    }).success,
    false
  );
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      assistantReply: 'Done.',
    }).success,
    false
  );

  // Non-array operations
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      mode: 'patch',
      assistantReply: 'Done.',
      operations: 'none',
    }).success,
    false
  );

  // Explicit patch mode with empty operations array
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      mode: 'patch',
      assistantReply: 'Replaced modules.',
      operations: [],
    }).success,
    false
  );

  // Incomplete/invalid operation entry inside operations
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      mode: 'patch',
      assistantReply: 'Added module.',
      operations: [{ op: 'add_module', milestoneId: 'ms-1' }],
    }).success,
    false
  );

  // Valid answer mode with explicit empty operations array still succeeds
  assert.equal(
    CurriculumRefineResponseSchema.safeParse({
      mode: 'answer',
      assistantReply: 'Milestone 1 covers core fundamentals.',
      operations: [],
    }).success,
    true
  );
});

test('refineDraftCurriculum rejects truncated patch JSON after 3 attempts without applying partial operations', async () => {
  const draft = makeSampleDraftPath();
  let calls = 0;
  const truncatedPatch =
    '{"mode":"patch","assistantReply":"Replaced modules","operations":[{"op":"remove_module","moduleId":"mod-1"},{"op":"add_module","milestoneId":"ms-1","title":"RAG","lessons":[{"title":"Chunking","focus":"';

  const stub = {
    models: {
      generateContent: async () => {
        calls++;
        return { text: truncatedPatch };
      },
    },
  };

  await assert.rejects(
    () =>
      refineDraftCurriculum({
        path: draft,
        message: 'Replace mod-1 with RAG',
        client: stub,
      }),
    (err: unknown) =>
      err instanceof Error &&
      /Failed to parse structured JSON for CurriculumDraftRefine/.test(err.message) &&
      (err as { code?: string }).code === 'INVALID_JSON'
  );

  assert.equal(calls, 3);
  // Original draft must remain untouched
  assert.equal(draft.milestones[0].modules.length, 2);
  assert.equal(draft.milestones[0].modules[0].id, 'mod-1');
});

function make77LessonBootcampPath(): LearningPath {
  const makeMod = (
    milestoneId: string,
    modId: string,
    orderIndex: number,
    title: string,
    lessonCount: number,
    format: LearningPath['milestones'][number]['modules'][number]['format']
  ) => ({
    id: modId,
    milestoneId,
    orderIndex,
    title,
    rationale: `Develop hands-on proficiency in ${title} for production AI engineering workflows and real-world deployment pipelines.`,
    estimatedMinutes: lessonCount * 10,
    format,
    competencyIds: ['comp-ai'],
    lessons: Array.from({ length: lessonCount }, (_, idx) => ({
      ...makeLesson(`${modId}-l${idx + 1}`, modId, `${title} Lesson ${idx + 1}`, 10, idx === 0 && modId === 'mod-ml-1'),
      orderIndex: idx,
      format,
    })),
    practicalAssignment: {
      id: `pa-${modId}`,
      title: `${title} Lab`,
      scenario: `Apply ${title}.`,
      deliverables: ['repo'],
      acceptanceCriteria: ['Passes checks'],
    },
  });

  // Total modules = 11 (4 + 3 + 2 + 2)
  // Total lessons = 77 (28 + 21 + 14 + 14)
  return {
    id: 'path-1797930944762',
    userId: 'user-1',
    goalId: 'goal-1',
    title: 'Applied AI Engineering Bootcamp',
    subject: 'Applied AI Engineering',
    overallObjective:
      'Gain end-to-end applied AI engineering skills to build and deploy production AI systems using modern APIs, orchestration, evaluation, FastAPI, Docker, CI/CD, and cloud observability across real-world projects and production teams.',
    startingProficiency: 'Intermediate Python',
    desiredProficiency: 'Production Applied AI Engineer',
    suggestedDurationWeeks: 8,
    status: 'draft',
    approvedAt: null,
    prerequisites: [],
    completionCriteria: ['Complete all milestones'],
    milestones: [
      {
        id: 'ms-1797930944762-1',
        learningPathId: 'path-1797930944762',
        orderIndex: 0,
        title: 'Classic ML Foundations',
        outcome: 'Train, preprocess, evaluate, and version classical machine learning models with standard Python libraries.',
        completionCriteria: ['Complete Milestone 1'],
        estimatedHours: 5,
        modules: [
          makeMod('ms-1797930944762-1', 'mod-sklearn', 0, 'Scikit-learn Modeling', 7, 'coding_and_debugging'),
          makeMod('ms-1797930944762-1', 'mod-pytorch', 1, 'PyTorch Training Loops', 7, 'coding_and_debugging'),
          makeMod('ms-1797930944762-1', 'mod-pandas', 2, 'Pandas Preprocessing', 7, 'coding_and_debugging'),
          makeMod('ms-1797930944762-1', 'mod-dvc', 3, 'DVC Data Versioning', 7, 'cloud_and_operations'),
        ],
      },
      {
        id: 'ms-1797930944762-2',
        learningPathId: 'path-1797930944762',
        orderIndex: 1,
        title: 'FastAPI Model Serving',
        outcome: 'Serve inference endpoints with validation, concurrency, and automated API tests.',
        completionCriteria: ['Complete Milestone 2'],
        estimatedHours: 4,
        modules: [
          makeMod('ms-1797930944762-2', 'mod-fastapi-1', 0, 'FastAPI Core APIs', 7, 'coding_and_debugging'),
          makeMod('ms-1797930944762-2', 'mod-fastapi-2', 1, 'Async Inference Endpoints', 7, 'coding_and_debugging'),
          makeMod('ms-1797930944762-2', 'mod-fastapi-3', 2, 'API Testing & Contracts', 7, 'coding_and_debugging'),
        ],
      },
      {
        id: 'ms-1797930944762-3',
        learningPathId: 'path-1797930944762',
        orderIndex: 2,
        title: 'Docker & CI/CD',
        outcome: 'Containerize services and automate builds, security checks, and tests in CI/CD.',
        completionCriteria: ['Complete Milestone 3'],
        estimatedHours: 2,
        modules: [
          makeMod('ms-1797930944762-3', 'mod-docker', 0, 'Docker Containerization', 7, 'cloud_and_operations'),
          makeMod('ms-1797930944762-3', 'mod-cicd', 1, 'GitHub Actions CI/CD', 7, 'cloud_and_operations'),
        ],
      },
      {
        id: 'ms-1797930944762-4',
        learningPathId: 'path-1797930944762',
        orderIndex: 3,
        title: 'Cloud Deployment & Monitoring',
        outcome: 'Deploy scalable services to the cloud with logging, alerts, and latency tracking.',
        completionCriteria: ['Complete Milestone 4'],
        estimatedHours: 2,
        modules: [
          makeMod('ms-1797930944762-4', 'mod-cloud', 0, 'Cloud Deployment', 7, 'cloud_and_operations'),
          makeMod('ms-1797930944762-4', 'mod-monitor', 1, 'Monitoring & Alerting', 7, 'cloud_and_operations'),
        ],
      },
    ],
    projects: [],
    createdAt: '2026-12-22T00:00:00.000Z',
    updatedAt: '2026-12-22T00:00:00.000Z',
  };
}

test('refineDraftCurriculum handles 77-lesson 11-module bootcamp refactor with compact prompt and preserves all 11 operations', async () => {
  const bootcamp = make77LessonBootcampPath();
  const initialLessonCount = bootcamp.milestones.reduce(
    (sum, ms) => sum + ms.modules.reduce((mSum, m) => mSum + m.lessons.length, 0),
    0
  );
  assert.equal(initialLessonCount, 77);
  assert.equal(
    bootcamp.milestones.reduce((sum, ms) => sum + ms.modules.length, 0),
    11
  );

  const prettyReferenceSize = JSON.stringify(
    {
      title: bootcamp.title,
      subject: bootcamp.subject,
      overallObjective: bootcamp.overallObjective,
      suggestedDurationWeeks: bootcamp.suggestedDurationWeeks,
      milestones: bootcamp.milestones.map((ms) => ({
        milestoneId: ms.id,
        title: ms.title,
        outcome: ms.outcome,
        estimatedHours: ms.estimatedHours,
        modules: ms.modules.map((mod) => ({
          moduleId: mod.id,
          title: mod.title,
          rationale: mod.rationale,
          format: mod.format,
          estimatedMinutes: mod.estimatedMinutes,
          lessons: mod.lessons.map((les, idx) => ({
            index: idx,
            lessonId: les.id,
            title: les.title,
            estimatedMinutes: les.estimatedMinutes,
            format: les.format,
            focus: les.objectives[0]?.statement ?? '',
          })),
        })),
      })),
    },
    null,
    2
  ).length;

  let capturedPrompt = '';
  const patchResponse = {
    mode: 'patch',
    assistantReply:
      'Replaced Classic ML modules with Applied AI modules while preserving FastAPI, Docker, CI/CD, and cloud monitoring.',
    changeLabel: 'Refocused on Applied AI',
    operations: [
      { op: 'remove_module', moduleId: 'mod-sklearn' },
      { op: 'remove_module', moduleId: 'mod-pytorch' },
      { op: 'remove_module', moduleId: 'mod-pandas' },
      { op: 'remove_module', moduleId: 'mod-dvc' },
      {
        op: 'add_module',
        milestoneId: 'ms-1797930944762-1',
        title: 'LLM APIs & Structured Outputs',
        rationale: 'Call LLM APIs reliably with strict JSON schema validation.',
        format: 'coding_and_debugging',
        lessons: [
          { title: 'Chat Completions Basics', estimatedMinutes: 10, focus: 'Invoke hosted LLM APIs safely.' },
          { title: 'Structured JSON Outputs', estimatedMinutes: 12, focus: 'Validate typed model responses.' },
          { title: 'Streaming & Error Handling', estimatedMinutes: 10, focus: 'Handle retries and timeouts.' },
        ],
      },
      {
        op: 'add_module',
        milestoneId: 'ms-1797930944762-1',
        title: 'Prompt Engineering',
        rationale: 'Design reproducible, testable system and few-shot prompts.',
        format: 'coding_and_debugging',
        lessons: [
          { title: 'System Prompts & Constraints', estimatedMinutes: 10, focus: 'Constrain tone and output format.' },
          { title: 'Few-Shot Examples', estimatedMinutes: 10, focus: 'Improve accuracy with curated examples.' },
          { title: 'Prompt Versioning', estimatedMinutes: 8, focus: 'Track prompt iterations cleanly.' },
        ],
      },
      {
        op: 'add_module',
        milestoneId: 'ms-1797930944762-1',
        title: 'Embeddings & Vector Databases',
        rationale: 'Index documents and execute semantic similarity search.',
        format: 'coding_and_debugging',
        lessons: [
          { title: 'Generating Embeddings', estimatedMinutes: 10, focus: 'Embed text chunks with APIs.' },
          { title: 'Vector Indexing', estimatedMinutes: 12, focus: 'Store vectors with metadata filters.' },
          { title: 'Hybrid Search', estimatedMinutes: 12, focus: 'Combine keyword and vector queries.' },
        ],
      },
      {
        op: 'add_module',
        milestoneId: 'ms-1797930944762-1',
        title: 'RAG Pipelines',
        rationale: 'Build grounded retrieval-augmented generation workflows.',
        format: 'coding_and_debugging',
        lessons: [
          { title: 'Document Chunking', estimatedMinutes: 12, focus: 'Split texts with semantic overlap.' },
          { title: 'Context Injection', estimatedMinutes: 12, focus: 'Ground prompts with retrieved chunks.' },
          { title: 'Citation & Guardrails', estimatedMinutes: 10, focus: 'Reduce hallucinations with citations.' },
        ],
      },
      {
        op: 'add_module',
        milestoneId: 'ms-1797930944762-1',
        title: 'Tool Calling & Agents',
        rationale: 'Orchestrate safe tool execution loops with bounded steps.',
        format: 'coding_and_debugging',
        lessons: [
          { title: 'Function Schemas', estimatedMinutes: 10, focus: 'Define typed tool contracts.' },
          { title: 'Execution Loops', estimatedMinutes: 12, focus: 'Run bounded tool-calling turns.' },
          { title: 'Agent Safety Guards', estimatedMinutes: 10, focus: 'Prevent runaway loops and bad args.' },
        ],
      },
      {
        op: 'add_module',
        milestoneId: 'ms-1797930944762-1',
        title: 'LLM Evaluation',
        rationale: 'Measure quality, latency, and regressions on golden datasets.',
        format: 'coding_and_debugging',
        lessons: [
          { title: 'Golden Eval Datasets', estimatedMinutes: 10, focus: 'Curate repeatable test cases.' },
          { title: 'LLM-as-a-Judge Metrics', estimatedMinutes: 12, focus: 'Score faithfulness and relevance.' },
          { title: 'Regression Gates in CI', estimatedMinutes: 10, focus: 'Block prompt quality drops.' },
        ],
      },
      {
        op: 'update_milestone',
        milestoneId: 'ms-1797930944762-4',
        outcome: 'Deploy and monitor production LLM-powered applications with token, latency, and quality observability.',
      },
    ],
  };

  const stub = {
    models: {
      generateContent: async (params: Record<string, unknown>) => {
        capturedPrompt = String(params.contents ?? '');
        return { text: JSON.stringify(patchResponse) };
      },
    },
  };

  const result = await refineDraftCurriculum({
    path: bootcamp,
    message:
      'Replace classic ML modules (Scikit-learn, PyTorch, pandas, DVC) with LLM APIs, prompt engineering, embeddings/vector DBs, RAG, tool calling/agents, and LLM evaluation. Keep FastAPI, Docker, CI/CD, and cloud monitoring focused on serving LLM apps.',
    client: stub,
  });

  // Extract serialized outline JSON embedded after the header line
  const outlineLine = capturedPrompt.split('\n')[1] ?? '';
  assert.ok(!capturedPrompt.includes('\n  "milestones":'));
  assert.ok(
    !outlineLine.includes('"focus":'),
    'large 77-lesson outlines should omit per-lesson focus strings'
  );
  assert.ok(
    outlineLine.length < prettyReferenceSize * 0.4,
    `Expected compact outline (${outlineLine.length}) to be at least 60% smaller than pretty reference (${prettyReferenceSize})`
  );

  assert.equal(result.mode, 'patch');
  assert.equal(result.appliedCount, 11);

  const ms1ModuleTitles = result.updatedPath.milestones[0].modules.map((m) => m.title);
  assert.deepEqual(ms1ModuleTitles, [
    'LLM APIs & Structured Outputs',
    'Prompt Engineering',
    'Embeddings & Vector Databases',
    'RAG Pipelines',
    'Tool Calling & Agents',
    'LLM Evaluation',
  ]);
  assert.ok(result.updatedPath.milestones[0].modules.every((m) => m.lessons.length === 3));

  // Verify preserved milestones & updated outcome
  assert.equal(result.updatedPath.milestones[1].title, 'FastAPI Model Serving');
  assert.equal(result.updatedPath.milestones[2].title, 'Docker & CI/CD');
  assert.match(result.updatedPath.milestones[3].outcome, /LLM-powered applications/);
});

test('refineDraftCurriculum enforces strict retry bounds for malformed JSON, non-retryable auth errors, transient errors, fallback chains, and HTTP 413 healing', async () => {
  const draft = makeSampleDraftPath();

  // 1. Persistent malformed JSON -> exactly 3 provider calls (no transport retry multiplication)
  let badJsonCalls = 0;
  await assert.rejects(
    () =>
      refineDraftCurriculum({
        path: draft,
        message: 'Edit draft',
        client: {
          models: {
            generateContent: async () => {
              badJsonCalls++;
              return { text: 'not valid json at all' };
            },
          },
        },
      }),
    /Failed to parse structured JSON/
  );
  assert.equal(badJsonCalls, 3);

  // 2. Non-retryable auth error -> exactly 1 provider call
  let authCalls = 0;
  await assert.rejects(
    () =>
      refineDraftCurriculum({
        path: draft,
        message: 'Edit draft',
        client: {
          models: {
            generateContent: async () => {
              authCalls++;
              throw new AIProviderError({
                provider: 'openai',
                statusCode: 401,
                code: 'INVALID_API_KEY',
                retryable: false,
                message: 'Invalid API key',
              });
            },
          },
        },
      }),
    /Invalid API key/
  );
  assert.equal(authCalls, 1);

  // 3. Transient transport error without fallback -> exactly 2 calls (withGeminiRetry throws out of executeWithZodValidation)
  let transientCalls = 0;
  await assert.rejects(
    () =>
      refineDraftCurriculum({
        path: draft,
        message: 'Edit draft',
        client: {
          models: {
            generateContent: async () => {
              transientCalls++;
              throw new AIProviderError({
                provider: 'openai',
                statusCode: 503,
                code: 'UPSTREAM_ERROR',
                retryable: true,
                message: 'Service unavailable',
              });
            },
          },
        },
      }),
    /Service unavailable/
  );
  assert.equal(transientCalls, 2);

  // 4. Transient transport error WITH FallbackChainAdapter (2 members, maxAttempts=2) -> exactly 2 total member calls (NOT 4)
  let member1Calls = 0;
  let member2Calls = 0;
  const failingMember = (name: string, onCall: () => void): AIProviderAdapter => ({
    provider: 'openai',
    model: name,
    getCapabilities: () => ({
      structuredOutputs: true,
      toolCalling: true,
      streaming: false,
      imageInputs: false,
      webSearchGrounding: false,
      reasoningControl: false,
    }),
    testConnection: async () => ({
      ok: false,
      provider: 'openai',
      model: name,
      latencyMs: 1,
      capabilities: {
        structuredOutputs: true,
        toolCalling: true,
        streaming: false,
        imageInputs: false,
        webSearchGrounding: false,
        reasoningControl: false,
      },
      message: 'down',
    }),
    generate: async () => {
      onCall();
      throw new AIProviderError({
        provider: 'openai',
        statusCode: 503,
        code: 'UPSTREAM_ERROR',
        retryable: true,
        message: `${name} unavailable`,
      });
    },
  });

  const chain = new FallbackChainAdapter({
    userId: 'user-retry-bound-test',
    members: [
      { configKey: 'cfg-1', adapter: failingMember('primary-model', () => { member1Calls++; }), fundingSource: 'byok' },
      { configKey: 'cfg-2', adapter: failingMember('secondary-model', () => { member2Calls++; }), fundingSource: 'byok' },
    ],
    maxAttempts: 2,
    totalDeadlineMs: 30_000,
    cooldownMs: 30_000,
  });
  const compatChainClient = createCompatClientFromAdapter(chain, { fundingSource: 'byok' });
  assert.equal(compatChainClient.isFallbackChain, true);

  await assert.rejects(
    () =>
      refineDraftCurriculum({
        path: draft,
        message: 'Edit draft',
        client: compatChainClient,
      }),
    /secondary-model unavailable/
  );
  assert.equal(member1Calls, 1);
  assert.equal(member2Calls, 1);

  // 5. HTTP 413 TPM max_tokens reduction via OpenAIProviderAdapter succeeds in 2 fetches (1 validation attempt)
  const requestedMaxTokens: Array<number | undefined> = [];
  const adapter413 = new OpenAIProviderAdapter({
    provider: 'openai',
    apiKey: 'sk-test-413',
    model: 'gpt-4o-mini',
    fetchImpl: async (_input, init) => {
      const payload = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
      requestedMaxTokens.push(payload.max_tokens);
      if (requestedMaxTokens.length === 1) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                'Request too large for model on tokens per minute (TPM): Limit 8000, Requested 10425',
            },
          }),
          { status: 413, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  mode: 'answer',
                  assistantReply: 'TPM healed cleanly.',
                  operations: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });

  const compat413Client = createCompatClientFromAdapter(adapter413, { fundingSource: 'byok' });
  const healed = await refineDraftCurriculum({
    path: draft,
    message: 'How does pacing look?',
    client: compat413Client,
  });
  assert.equal(healed.mode, 'answer');
  assert.equal(requestedMaxTokens.length, 2);
  assert.equal(requestedMaxTokens[0], 8192);
  assert.ok(typeof requestedMaxTokens[1] === 'number' && requestedMaxTokens[1] < 8000);
});
