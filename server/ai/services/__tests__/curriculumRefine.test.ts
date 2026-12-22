import test from 'node:test';
import assert from 'node:assert/strict';
import type { LearningPath, Lesson } from '../../../../shared/types';
import {
  applyCurriculumRefineOperations,
  createDraftVersionSnapshot,
  refineDraftCurriculum,
} from '../curriculumRefineService';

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

  const config = (capturedParams.config ?? {}) as Record<string, unknown>;
  assert.equal(config.maxOutputTokens, 8192);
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
