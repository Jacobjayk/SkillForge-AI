import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CurriculumOutlineSchema,
  ExpandedModuleSchema,
  generateCurriculumOutline,
  generateStructuredCurriculum,
} from '../curriculumService';
import { safeJsonParse } from '../../client';
import { executeWithZodValidation } from '../../validation';
import { z } from 'zod';

test('CurriculumOutlineSchema clamps oversized estimatedMinutes, normalizes format synonyms, and fills omitted capstoneProject', () => {
  const rawFromOpenAICompatible = {
    title: 'FastAPI for AI Engineering',
    subject: 'FastAPI',
    overallObjective:
      'Build validated, production-ready FastAPI services for AI workloads from scratch.',
    startingProficiency: 'Beginner',
    desiredProficiency: 'Practical Production Readiness',
    suggestedDurationWeeks: 8,
    prerequisites: [
      {
        title: 'Python Basics',
        description: 'Variables, functions, and basic virtual environments.',
        verified: false,
      },
    ],
    completionCriteria: ['Deploy a validated FastAPI inference service'],
    competencies: [
      {
        code: 'FAPI-101',
        title: 'FastAPI Routing & Validation',
        description: 'Build endpoints and validate payloads with Pydantic.',
      },
    ],
    milestones: [
      {
        title: 'Foundations & Core Principles',
        outcome: 'Build and test core FastAPI endpoints with Pydantic schemas.',
        completionCriteria: ['All endpoint tests pass'],
        estimatedHours: 12,
        modules: [
          {
            moduleCode: 'MOD1',
            title: 'FastAPI Core & Pydantic',
            rationale: 'Establishes HTTP routing and schema validation fundamentals.',
            curriculumTier: 'essential',
            prerequisiteModuleCodes: [],
            estimatedMinutes: 600, // > 480
            format: 'hands_on_coding', // non-exact enum synonym
            competencyCodes: ['FAPI-101'],
            practicalAssignmentTitle: 'Build a Validated Prediction Endpoint',
            practicalAssignmentScenario:
              'Create a FastAPI service accepting validated JSON payloads.',
            lessonOutlines: [
              {
                title: 'Routing & Path Operations',
                estimatedMinutes: 240, // > 180
                format: 'deployment_and_ops', // synonym -> cloud_and_operations
                objectiveStatement: 'Implement typed GET and POST endpoints in FastAPI.',
                measurableCriteria: 'Automated pytest checks verify 200 and 422 responses.',
                keyTopics: ['FastAPI routing', 'Pydantic BaseModel'],
                prerequisites: [],
              },
            ],
          },
        ],
      },
    ],
    // capstoneProject intentionally omitted
  };

  const parsed = CurriculumOutlineSchema.parse(rawFromOpenAICompatible);
  assert.equal(parsed.milestones[0].modules[0].estimatedMinutes, 480);
  assert.equal(parsed.milestones[0].modules[0].format, 'coding_and_debugging');
  assert.equal(parsed.milestones[0].modules[0].lessonOutlines[0].estimatedMinutes, 180);
  assert.equal(
    parsed.milestones[0].modules[0].lessonOutlines[0].format,
    'cloud_and_operations'
  );
  assert.ok(parsed.capstoneProject.title.includes('FastAPI'));
  assert.ok(parsed.capstoneProject.requirements.length >= 1);
});

test('ExpandedModuleSchema normalizes object tradeoffsAndAlternatives and assessment difficulty/type synonyms', () => {
  const rawPassB = {
    practicalAssignment: {
      title: 'Build a Validated Inference Endpoint',
      scenario: 'Implement a FastAPI POST /predict endpoint with Pydantic validation.',
      deliverables: ['app/main.py', 'tests/test_predict.py'],
      acceptanceCriteria: ['Returns 200 on valid JSON', 'Returns 422 on invalid payload'],
    },
    lessons: [
      {
        title: 'Routing & Path Operations',
        estimatedMinutes: 45,
        format: 'coding_and_debugging',
        objectiveStatement: 'Implement typed GET and POST routes in FastAPI.',
        measurableCriteria: 'pytest confirms 200 and 422 status codes.',
        prerequisites: ['Python functions'],
        motivation: 'APIs expose ML models cleanly to downstream applications.',
        problemSolved: 'Replaces brittle manual JSON parsing with typed contracts.',
        relationToPrevious: 'Builds directly on Python type annotations.',
        conceptualExplanation:
          'FastAPI inspects Python type hints at startup to build OpenAPI schemas and route handlers.',
        internalMechanics:
          'Starlette dispatches ASGI scopes to FastAPI route handlers where Pydantic validates request bodies.',
        whenToUse: 'Use whenever building typed HTTP APIs in Python.',
        commonMistakes: ['Returning unserializable objects from async endpoints'],
        practicalApplications: ['Serving real-time inference predictions'],
        // Model returned a keyed object instead of an array
        tradeoffsAndAlternatives: {
          'FastAPI vs Flask': {
            pros: 'Built-in async ASGI support and automatic Pydantic validation.',
            cons: 'Slightly steeper initial learning curve around type annotations.',
            whenToUse: 'Choose FastAPI for typed APIs and AI inference services.',
          },
        },
        diagramTitle: 'FastAPI Request Flow',
        diagramNodes: [
          { id: 'client', label: 'Client', role: 'Sends HTTP JSON request' },
          { id: 'fastapi', label: 'FastAPI', role: 'Validates payload and invokes handler' },
        ],
        diagramEdges: [{ from: 'client', to: 'fastapi', label: 'POST /predict' }],
        codeExampleTitle: 'Typed Prediction Endpoint',
        codeExampleLanguage: 'python',
        codeExampleCode: 'from fastapi import FastAPI\napp = FastAPI()',
        codeExampleExplanation: 'Minimal FastAPI application entry point.',
        practicalDemonstration: 'Run uvicorn app.main:app and send a curl POST request.',
        exerciseTitle: 'Add a Health Check Route',
        exercisePrompt: 'Add a GET /health route returning {"status": "ok"}.',
        exerciseAcceptanceCriteria: ['GET /health returns HTTP 200'],
        exerciseHints: ['Use @app.get("/health")'],
        summary: 'FastAPI pairs Python type hints with ASGI speed.',
        acceptanceCriteria: ['Endpoint validates input and returns JSON'],
      },
    ],
    moduleAssessmentQuestions: [
      {
        type: 'mcq', // synonym -> multiple_choice
        difficulty: 'beginner', // synonym -> foundational
        prompt: 'Which HTTP status code does FastAPI return on Pydantic validation failure?',
        options: [
          { id: 'a', text: '422 Unprocessable Entity' },
          { id: 'b', text: '200 OK' },
        ],
        correctOptionIds: ['a'],
        expectedCriteria: ['Identifies HTTP 422'],
        rubric: 'Full credit for selecting 422.',
        maxPoints: 25,
      },
      {
        type: 'hands_on', // synonym -> practical_task
        difficulty: 'intermediate', // synonym -> applied
        prompt: 'Write a Pydantic BaseModel for an inference request with text and max_tokens.',
        options: [],
        correctOptionIds: [],
        expectedCriteria: ['Defines BaseModel subclass with typed fields'],
        rubric: 'Verify field types and defaults.',
        maxPoints: 75,
      },
    ],
  };

  const parsed = ExpandedModuleSchema.parse(rawPassB);
  assert.equal(Array.isArray(parsed.lessons[0].tradeoffsAndAlternatives), true);
  assert.equal(parsed.lessons[0].tradeoffsAndAlternatives[0].approach, 'FastAPI vs Flask');
  assert.equal(parsed.moduleAssessmentQuestions[0].type, 'multiple_choice');
  assert.equal(parsed.moduleAssessmentQuestions[0].difficulty, 'foundational');
  assert.equal(parsed.moduleAssessmentQuestions[1].type, 'practical_task');
  assert.equal(parsed.moduleAssessmentQuestions[1].difficulty, 'applied');
});

test('ExpandedModuleSchema synthesizes fallback moduleAssessmentQuestions when omitted by provider', () => {
  const rawMissingQuestions = {
    practicalAssignment: {
      title: 'CI/CD Pipeline Setup',
      scenario: 'Build a GitHub Actions workflow that runs tests and builds a container.',
      deliverables: ['.github/workflows/ci.yml'],
      acceptanceCriteria: ['Workflow runs unit tests on pull request'],
    },
    lessons: [
      {
        title: 'CI/CD Pipeline Stages',
        estimatedMinutes: 40,
        format: 'cloud_and_operations',
        objectiveStatement: 'Configure automated build and test stages in CI.',
        measurableCriteria: 'Pipeline executes deterministically on every commit.',
        prerequisites: ['Git basics'],
        motivation: 'Automated CI catches regressions before deployment.',
        problemSolved: 'Eliminates manual build and test steps.',
        relationToPrevious: 'Builds on Git version control workflows.',
        conceptualExplanation:
          'Continuous Integration automatically builds and verifies code on every push.',
        internalMechanics:
          'Runners execute declarative YAML jobs in ephemeral containers with artifact caching.',
        whenToUse: 'Use on every production repository.',
        commonMistakes: ['Running deployments without passing test gates'],
        practicalApplications: ['Automated PR validation for microservices'],
        tradeoffsAndAlternatives: [
          {
            approach: 'Hosted CI Runners',
            pros: 'Zero infrastructure maintenance and fast onboarding.',
            cons: 'Less hardware customization and per-minute costs at scale.',
            whenToUse: 'Best default for most engineering teams.',
          },
        ],
        diagramTitle: 'CI Pipeline Flow',
        diagramNodes: [
          { id: 'push', label: 'Git Push', role: 'Triggers CI workflow' },
          { id: 'test', label: 'Test Job', role: 'Runs automated test suite' },
        ],
        diagramEdges: [{ from: 'push', to: 'test', label: 'webhook' }],
        codeExampleTitle: 'Minimal CI Workflow',
        codeExampleLanguage: 'yaml',
        codeExampleCode: 'on: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest',
        codeExampleExplanation: 'Triggers a test job on every git push.',
        practicalDemonstration: 'Push a commit and inspect the Actions run logs.',
        exerciseTitle: 'Add Lint Step',
        exercisePrompt: 'Add a lint step before running unit tests in CI.',
        exerciseAcceptanceCriteria: ['Lint step runs before tests'],
        exerciseHints: ['Add a second run step in the test job'],
        summary: 'CI pipelines automate verification on every change.',
        acceptanceCriteria: ['CI workflow executes and reports pass/fail'],
      },
    ],
    // moduleAssessmentQuestions intentionally omitted
  };

  const parsed = ExpandedModuleSchema.parse(rawMissingQuestions);
  assert.ok(parsed.moduleAssessmentQuestions.length >= 2);
  assert.match(parsed.moduleAssessmentQuestions[0].prompt, /CI\/CD Pipeline Stages/);
});

test('CurriculumOutlineSchema unwraps single-key envelopes and maps phases/modules aliases to milestones', () => {
  const wrappedWithPhases = {
    curriculumOutline: {
      title: 'DevOps & CI/CD Pipelines',
      subject: 'DevOps',
      overallObjective: 'Design, automate, and operate reliable CI/CD delivery pipelines.',
      startingProficiency: 'Beginner',
      desiredProficiency: 'Independent Implementation',
      suggestedDurationWeeks: 8,
      prerequisites: [],
      completionCriteria: ['Ship an automated CI/CD pipeline with rollback'],
      competencies: [
        {
          code: 'DEV-101',
          title: 'CI/CD Automation',
          description: 'Build, test, and deploy services automatically.',
        },
      ],
      phases: [
        {
          title: 'Foundations & Automation',
          outcome: 'Automate builds and tests on every commit.',
          completionCriteria: ['CI pipeline runs on pull requests'],
          estimatedHours: 10,
          modules: [
            {
              moduleCode: 'MOD1',
              title: 'CI Pipeline Fundamentals',
              rationale: 'Establishes automated build and test verification.',
              curriculumTier: 'essential',
              prerequisiteModuleCodes: [],
              estimatedMinutes: 120,
              format: 'cloud_and_operations',
              competencyCodes: ['DEV-101'],
              practicalAssignmentTitle: 'Build a CI Workflow',
              practicalAssignmentScenario: 'Configure automated lint and test jobs.',
              lessonOutlines: [
                {
                  title: 'Pipeline Triggers & Jobs',
                  estimatedMinutes: 45,
                  format: 'cloud_and_operations',
                  objectiveStatement: 'Configure declarative CI workflows triggered by git events.',
                  measurableCriteria: 'Workflow executes cleanly on PR push.',
                  keyTopics: ['CI triggers', 'Job runners'],
                  prerequisites: [],
                },
              ],
            },
          ],
        },
      ],
    },
  };

  const parsed = CurriculumOutlineSchema.parse(wrappedWithPhases);
  assert.equal(parsed.milestones.length, 1);
  assert.equal(parsed.milestones[0].title, 'Foundations & Automation');
});

test('safeJsonParse handles <think> blocks, prose wrappers, and trailing commas while rejecting malformed JSON', () => {
  const messy = `<think>Let me plan the JSON carefully...</think>
Here is the structured output:
\`\`\`json
{
  "title": "DevOps",
  "items": ["ci", "cd",],
}
\`\`\`
Hope this helps!`;

  const parsed = safeJsonParse<{ title: string; items: string[] }>(messy, 'TestParse');
  assert.equal(parsed.title, 'DevOps');
  assert.deepEqual(parsed.items, ['ci', 'cd']);

  assert.throws(() => safeJsonParse('{not valid json', 'TestParse'), /Failed to parse structured JSON/);
});

test('executeWithZodValidation normalizes nested snake_case keys and unwraps single-key envelopes across all services', async () => {
  const schema = z.object({
    assistantReply: z.string().min(1),
    readyToGenerateCurriculum: z.boolean(),
    collectedProfile: z.object({
      weeklyHours: z.number(),
      preferredApproach: z.string(),
    }),
  });

  const result = await executeWithZodValidation({
    operationName: 'SnakeCaseEnvelopeTest',
    schema,
    generate: async () => ({
      text: JSON.stringify({
        response_payload: {
          assistant_reply: 'Ready to build your path.',
          ready_to_generate_curriculum: true,
          collected_profile: {
            weekly_hours: 5,
            preferred_approach: 'hands_on_first',
          },
        },
      }),
    }),
  });

  assert.equal(result.assistantReply, 'Ready to build your path.');
  assert.equal(result.readyToGenerateCurriculum, true);
  assert.equal(result.collectedProfile.weeklyHours, 5);
});

test('CurriculumOutlineSchema unwraps multi-key nested curriculum containers and object-map/weeks milestones', () => {
  const multiKeyWrapped = {
    meta: { generator: 'gpt-oss-20b' },
    curriculum: {
      title: 'FastAPI for AI Engineering',
      subject: 'FastAPI',
      overallObjective: 'Build and deploy AI-powered FastAPI services with confidence.',
      startingProficiency: 'Intermediate Python',
      desiredProficiency: 'Production FastAPI',
      suggestedDurationWeeks: 1,
      weeks: [
        {
          title: 'Week 1: Core FastAPI & Pydantic',
          modules: [
            {
              title: 'Routing & Schemas',
              lessonOutlines: [{ title: 'First FastAPI Endpoint' }],
            },
          ],
        },
      ],
    },
  };

  const parsed = CurriculumOutlineSchema.parse(multiKeyWrapped);
  assert.equal(parsed.milestones.length, 1);
  assert.equal(parsed.milestones[0].title, 'Week 1: Core FastAPI & Pydantic');
  assert.equal(parsed.milestones[0].modules[0].lessonOutlines[0].title, 'First FastAPI Endpoint');
});

test('safeJsonParse repairs unescaped newlines, invalid backslash escapes, inner triple backticks, and truncated closing brackets', () => {
  const withRawNewlinesAndEscapes = '```json\n{\n  "title": "FastAPI",\n  "code": "from pydantic import BaseModel\nclass Q(BaseModel):\n    pat: str = \'\\d+\'\n    doc: str = ```inline```"\n}\n```';
  const repaired = safeJsonParse<{ title: string; code: string }>(
    withRawNewlinesAndEscapes,
    'RepairTest'
  );
  assert.equal(repaired.title, 'FastAPI');
  assert.match(repaired.code, /class Q\(BaseModel\):/);

  const truncated = '{"lessons":[{"title":"Intro","summary":"Learn FastAPI basics."';
  const recovered = safeJsonParse<{ lessons: Array<{ title: string; summary: string }> }>(
    truncated,
    'TruncatedTest'
  );
  assert.equal(recovered.lessons[0].title, 'Intro');
  assert.equal(recovered.lessons[0].summary, 'Learn FastAPI basics.');
});

test('generateStructuredCurriculum expands only Module 1 upfront, marks Module 2 pending JIT, and degrades gracefully if Pass B fails', async () => {
  const twoModuleOutline = {
    title: 'FastAPI for AI Engineering',
    subject: 'FastAPI',
    overallObjective: 'Build FastAPI APIs for AI services.',
    startingProficiency: 'Intermediate Python',
    desiredProficiency: 'Practical Production Readiness',
    suggestedDurationWeeks: 1,
    prerequisites: [],
    completionCriteria: ['Complete all modules'],
    competencies: [
      { code: 'F1', title: 'FastAPI Routing', description: 'Build endpoints.' },
      { code: 'F2', title: 'Pydantic Validation', description: 'Validate payloads.' },
    ],
    milestones: [
      {
        title: 'Foundations',
        outcome: 'Build and validate API endpoints.',
        completionCriteria: ['Pass module quizzes'],
        estimatedHours: 8,
        modules: [
          {
            moduleCode: 'M1',
            title: 'FastAPI Basics',
            rationale: 'Core routing concepts.',
            curriculumTier: 'essential',
            prerequisiteModuleCodes: [],
            estimatedMinutes: 60,
            format: 'coding_and_debugging',
            competencyCodes: ['F1'],
            practicalAssignmentTitle: 'First Route',
            practicalAssignmentScenario: 'Build a health route.',
            lessonOutlines: [
              {
                title: 'Routing Essentials',
                estimatedMinutes: 8,
                format: 'coding_and_debugging',
                objectiveStatement: 'Build a GET route in FastAPI.',
                measurableCriteria: 'Returns HTTP 200 JSON.',
                keyTopics: ['FastAPI', 'GET route'],
                prerequisites: [],
              },
              {
                title: 'Path & Query Parameters',
                estimatedMinutes: 10,
                format: 'coding_and_debugging',
                objectiveStatement: 'Extract typed path and query parameters in FastAPI.',
                measurableCriteria: 'Parses item_id int and q optional string.',
                keyTopics: ['Path params', 'Query params'],
                prerequisites: ['Routing Essentials'],
              },
            ],
          },
          {
            moduleCode: 'M2',
            title: 'Pydantic Models',
            rationale: 'Request validation.',
            curriculumTier: 'essential',
            prerequisiteModuleCodes: ['M1'],
            estimatedMinutes: 60,
            format: 'coding_and_debugging',
            competencyCodes: ['F2'],
            practicalAssignmentTitle: 'Payload Validator',
            practicalAssignmentScenario: 'Validate request JSON.',
            lessonOutlines: [
              {
                title: 'BaseModel & Field Rules',
                estimatedMinutes: 25,
                format: 'coding_and_debugging',
                objectiveStatement: 'Define validated request models.',
                measurableCriteria: 'Rejects invalid top_k values.',
                keyTopics: ['Pydantic', 'BaseModel'],
                prerequisites: ['Routing Essentials'],
              },
            ],
          },
        ],
      },
    ],
    capstoneProject: {
      title: 'AI Service',
      description: 'Build and deploy a validated FastAPI AI service.',
      realWorldScenario: 'Serve structured LLM responses behind a FastAPI microservice.',
      requirements: ['Validated Pydantic request and response schemas', 'Tested endpoints'],
      evaluationCriteria: ['All endpoints tested', 'Invalid payloads return 422'],
    },
  };

  let outlineCalls = 0;
  let passBCalls = 0;
  const happyStubClient = {
    models: {
      generateContent: async (req: Record<string, unknown>) => {
        const promptText = String(req.contents ?? '');
        if (promptText.includes('Determine the expected technical topic checklist')) {
          return {
            text: JSON.stringify({
              essentialTopics: ['Routing', 'Pydantic Validation'],
              enrichmentTopics: ['OpenTelemetry'],
            }),
          };
        }
        if (promptText.includes('Architect the Pass-A Curriculum Outline')) {
          outlineCalls++;
          return { text: JSON.stringify(twoModuleOutline) };
        }
        passBCalls++;
        return {
          text: JSON.stringify({
            practicalAssignment: {
              title: 'First Route',
              scenario: 'Build a health route.',
              deliverables: ['main.py'],
              acceptanceCriteria: ['Returns 200'],
            },
            lessons: [
              {
                title: 'Routing Essentials',
                estimatedMinutes: 8,
                format: 'coding_and_debugging',
                objectiveStatement: 'Build a GET route in FastAPI.',
                measurableCriteria: 'Returns HTTP 200 JSON.',
                prerequisites: [],
                motivation: 'Routes map URLs to Python functions.',
                problemSolved: 'Avoids manual URL parsing.',
                relationToPrevious: 'Builds on Python basics.',
                conceptualExplanation: 'Think of @app.get as a receptionist directing incoming web traffic.',
                internalMechanics: '1. Match path.\n2. Run function.\n3. Return JSON.',
                whenToUse: 'Use for read-only HTTP endpoints.',
                commonMistakes: ['Forgetting the leading slash'],
                practicalApplications: ['Health checks'],
                tradeoffsAndAlternatives: [
                  { approach: 'FastAPI decorator', pros: 'Concise', cons: 'Framework bound', whenToUse: 'Default' },
                ],
                diagramTitle: 'Route Flow',
                diagramNodes: [
                  { id: 'n1', label: 'Client', role: 'Sends GET' },
                  { id: 'n2', label: 'Handler', role: 'Returns JSON' },
                ],
                diagramEdges: [{ from: 'n1', to: 'n2', label: 'calls' }],
                codeExampleTitle: 'Minimal GET Route',
                codeExampleLanguage: 'python',
                codeExampleCode: 'from fastapi import FastAPI\napp = FastAPI()',
                codeExampleExplanation: 'Creates an app instance.',
                practicalDemonstration: 'Run uvicorn and curl /health.',
                exerciseTitle: 'Health Endpoint',
                exercisePrompt: 'Write a GET /health handler.',
                exerciseAcceptanceCriteria: ['Returns status ok'],
                exerciseHints: ['Use @app.get("/health")'],
                summary: 'Use @app.get for read routes.',
                acceptanceCriteria: ['Returns JSON'],
              },
            ],
            moduleAssessmentQuestions: [
              {
                type: 'conceptual_explanation',
                difficulty: 'foundational',
                prompt: 'Explain what @app.get does in FastAPI.',
                options: [],
                correctOptionIds: [],
                expectedCriteria: ['Explains route registration'],
                rubric: 'Clear explanation.',
                maxPoints: 100,
              },
            ],
          }),
        };
      },
    },
  };

  const result = await generateStructuredCurriculum({
    userId: 'user-jit-test',
    diagnosticProfile: {
      subject: 'FastAPI',
      learningObjective: 'Build FastAPI AI APIs',
      currentExperience: 'Intermediate Python scripting, no web apps yet',
      desiredProficiency: 'Practical Production Readiness',
      existingKnowledge: ['Python scripts'],
      practicalOutcomes: ['Deploy AI APIs'],
      preferredApproach: 'hands_on_first',
      weeklyHours: 2,
    },
    rawGoalPrompt: 'Quick 1-week FastAPI crash course',
    client: happyStubClient,
  });

  // Pass A (1 call) + ONLY Lesson 1 of Module 1 (1 call); M1 Lesson 2 & Module 2 stay JIT pending!
  assert.equal(outlineCalls, 1);
  assert.equal(passBCalls, 1);
  const mods = result.learningPath.milestones[0].modules;
  assert.equal(mods.length, 2);
  assert.equal(mods[0].lessons.length, 2);
  assert.notEqual(mods[0].lessons[0].generatedByModel, 'outline_pending_expansion');
  assert.equal(mods[0].lessons[1].generatedByModel, 'outline_pending_expansion');
  assert.equal(mods[1].lessons[0].generatedByModel, 'outline_pending_expansion');
  assert.equal(mods[0].lessons[0].estimatedMinutes, 8);
  assert.equal(mods[0].lessons[1].estimatedMinutes, 10);
  assert.equal(mods[0].estimatedMinutes, 18);
  assert.equal(mods[1].estimatedMinutes, 25);
  assert.equal(result.learningPath.milestones[0].estimatedHours, 1);

  // Resilient degradation: if Pass B throws completely, curriculum STILL builds with outline placeholders
  const failingPassBClient = {
    models: {
      generateContent: async (req: Record<string, unknown>) => {
        const promptText = String(req.contents ?? '');
        if (promptText.includes('Determine the expected technical topic checklist')) {
          return {
            text: JSON.stringify({
              essentialTopics: ['Routing', 'Pydantic Validation'],
              enrichmentTopics: ['OpenTelemetry'],
            }),
          };
        }
        if (promptText.includes('Architect the Pass-A Curriculum Outline')) {
          return { text: JSON.stringify(twoModuleOutline) };
        }
        throw new Error('Upstream Pass B failure');
      },
    },
  };

  const degraded = await generateStructuredCurriculum({
    userId: 'user-jit-fallback',
    diagnosticProfile: {
      subject: 'FastAPI',
      learningObjective: 'Build FastAPI AI APIs',
      currentExperience: 'Intermediate Python scripting, no web apps yet',
      desiredProficiency: 'Practical Production Readiness',
      existingKnowledge: ['Python scripts'],
      practicalOutcomes: ['Deploy AI APIs'],
      preferredApproach: 'hands_on_first',
      weeklyHours: 2,
    },
    rawGoalPrompt: 'Quick 1-week FastAPI crash course',
    client: failingPassBClient,
  });

  assert.equal(
    degraded.learningPath.milestones[0].modules[0].lessons[0].generatedByModel,
    'outline_pending_expansion'
  );
  assert.equal(
    degraded.learningPath.milestones[0].modules[1].lessons[0].generatedByModel,
    'outline_pending_expansion'
  );
  assert.equal(
    degraded.learningPath.milestones[0].modules[0].lessons[0].estimatedMinutes,
    8
  );
  assert.equal(
    degraded.learningPath.milestones[0].modules[0].estimatedMinutes,
    18
  );
  assert.equal(degraded.learningPath.milestones[0].estimatedHours, 1);
});

test('CurriculumOutlineSchema preserves large Dometrain-style micro-lesson modules (> 6 lessons) without truncation', () => {
  const denseMicroLessons = Array.from({ length: 12 }, (_, idx) => ({
    title: `Micro-Lesson ${idx + 1}: FastAPI Skill ${idx + 1}`,
    estimatedMinutes: 8,
    format: 'coding_and_debugging',
    objectiveStatement: `Implement FastAPI endpoint pattern #${idx + 1} cleanly.`,
    measurableCriteria: `Endpoint #${idx + 1} passes sandbox assertions.`,
    keyTopics: [`pattern_${idx + 1}`],
    prerequisites: [],
  }));

  const parsed = CurriculumOutlineSchema.parse({
    title: 'FastAPI Mastery',
    subject: 'FastAPI',
    overallObjective: 'Master practical FastAPI through atomic micro-lessons.',
    startingProficiency: 'Python Basics',
    desiredProficiency: 'Production APIs',
    suggestedDurationWeeks: 6,
    modules: [
      {
        title: 'Routing Deep Practice',
        lessonOutlines: denseMicroLessons,
      },
    ],
  });

  assert.equal(parsed.milestones[0].modules[0].lessonOutlines.length, 12);
});

test('generateCurriculumOutline rejects undersized multi-week stubs, retries with scope feedback, and normalizes compact { title, estimatedMinutes, focus } micro-lessons', async () => {
  const undersizedOutline = {
    title: 'FastAPI for AI Engineering',
    subject: 'FastAPI for AI engineering',
    overallObjective: 'Build, test, and deploy FastAPI services for AI workloads.',
    startingProficiency: 'Intermediate Python',
    desiredProficiency: 'Production ready FastAPI AI engineering',
    suggestedDurationWeeks: 6,
    competencies: [
      { code: 'F1', title: 'FastAPI Routing', description: 'Build async endpoints.' },
    ],
    milestones: [
      {
        title: 'FastAPI Core & Async AI Endpoints',
        outcome: 'Build functional async FastAPI routes.',
        modules: [
          {
            moduleCode: 'M1',
            title: 'FastAPI Basics & First Endpoint',
            rationale: 'Build a running FastAPI app and validate requests.',
            format: 'coding_and_debugging',
            competencyCodes: ['F1'],
            lessonOutlines: Array.from({ length: 5 }, (_, idx) => ({
              title: `Core Step ${idx + 1}`,
              estimatedMinutes: 15,
              focus: `Build and verify FastAPI step ${idx + 1}.`,
            })),
          },
        ],
      },
    ],
  };

  const fullMultiMilestoneOutline = {
    title: 'FastAPI for AI Engineering – Complete Hands-On Mastery',
    subject: 'FastAPI for AI engineering',
    overallObjective: 'Build, validate, stream, test, and deploy FastAPI AI services.',
    startingProficiency: 'Intermediate Python',
    desiredProficiency: 'Production ready FastAPI AI engineering',
    suggestedDurationWeeks: 6,
    competencies: [
      { code: 'F1', title: 'Async Routing', description: 'Create async endpoints.' },
      { code: 'F2', title: 'Pydantic Schemas', description: 'Validate AI payloads.' },
      { code: 'F3', title: 'LLM Streaming & Deployment', description: 'Stream and deploy AI APIs.' },
    ],
    milestones: [1, 2, 3].map((msNum) => ({
      title: `Milestone ${msNum}: Phase ${msNum}`,
      outcome: `Ship verified FastAPI AI components for phase ${msNum}.`,
      modules: [1, 2].map((modNum) => {
        const modIdx = (msNum - 1) * 2 + modNum;
        return {
          moduleCode: `MOD${modIdx}`,
          title: `Module ${modIdx}: Applied Skill ${modIdx}`,
          rationale: `Implement and verify module ${modIdx} workflows.`,
          format: 'coding_and_debugging',
          competencyCodes: [`F${msNum}`],
          lessonOutlines: [1, 2, 3, 4].map((lesNum) => ({
            title: `Lesson ${modIdx}.${lesNum}`,
            estimatedMinutes: 8,
            focus: `Build endpoint feature ${modIdx}.${lesNum} with runtime checks.`,
          })),
        };
      }),
    })),
  };

  let callCount = 0;
  let observedMaxOutputTokens: unknown;
  let observedCorrectionPrompt = '';

  const stubClient = {
    models: {
      generateContent: async (req: Record<string, unknown>) => {
        callCount++;
        const cfg = (req.config ?? {}) as Record<string, unknown>;
        observedMaxOutputTokens = cfg.maxOutputTokens;
        if (callCount === 1) {
          return { text: JSON.stringify(undersizedOutline) };
        }
        observedCorrectionPrompt = String(req.contents ?? '');
        return { text: JSON.stringify(fullMultiMilestoneOutline) };
      },
    },
  };

  const outline = await generateCurriculumOutline({
    diagnosticProfile: {
      subject: 'FastAPI for AI engineering',
      learningObjective: 'Build, test, and deploy FastAPI AI APIs',
      currentExperience: 'Intermediate Python scripts, no web apps yet',
      desiredProficiency: 'Production ready FastAPI AI engineering',
      existingKnowledge: ['Python scripts'],
      practicalOutcomes: ['Deploy validated and streamed FastAPI AI endpoints'],
      preferredApproach: 'hands_on_first',
      weeklyHours: 4,
    },
    rawGoalPrompt: 'Learn FastAPI for AI engineering',
    client: stubClient,
  });

  assert.equal(callCount, 2);
  assert.equal(observedMaxOutputTokens, 8192);
  assert.match(observedCorrectionPrompt, /incomplete for a 6-week/i);
  assert.match(observedCorrectionPrompt, /received only 1 milestone\(s\), 1 module\(s\), and 5 micro-lesson\(s\)/i);
  assert.equal(outline.milestones.length, 3);
  const totalMods = outline.milestones.reduce((s, ms) => s + ms.modules.length, 0);
  const totalLessons = outline.milestones.reduce(
    (s, ms) => s + ms.modules.reduce((mS, m) => mS + m.lessonOutlines.length, 0),
    0
  );
  assert.equal(totalMods, 6);
  assert.equal(totalLessons, 24);
  const firstMod = outline.milestones[0].modules[0];
  assert.equal(firstMod.lessonOutlines[0].format, 'coding_and_debugging');
  assert.equal(
    firstMod.lessonOutlines[0].objectiveStatement,
    'Build endpoint feature 1.1 with runtime checks.'
  );
  assert.deepEqual(firstMod.lessonOutlines[0].prerequisites, []);
  assert.deepEqual(firstMod.lessonOutlines[1].prerequisites, ['Lesson 1.1']);
});

test('safeJsonParse ignores leading bracketed tags before a JSON object while preserving genuine JSON arrays', () => {
  const taggedObj = safeJsonParse<{ title: string }>(
    '[1] {"title": "FastAPI Essentials"}',
    'CurriculumOutlinePassA'
  );
  assert.equal(taggedObj.title, 'FastAPI Essentials');

  const unclosedTag = safeJsonParse<{ title: string }>(
    '[Pass A draft {"title": "FastAPI Essentials"}',
    'CurriculumOutlinePassA'
  );
  assert.equal(unclosedTag.title, 'FastAPI Essentials');

  const genuineArr = safeJsonParse<Array<{ a: number }>>(
    '[{"a": 1}]',
    'CurriculumOutlinePassA'
  );
  assert.deepEqual(genuineArr, [{ a: 1 }]);
});

test('executeWithZodValidation unwraps single-item object arrays and rejects empty or primitive arrays', async () => {
  const SimpleSchema = z.object({ title: z.string(), count: z.number() });
  const unwrapped = await executeWithZodValidation({
    operationName: 'SingleArrayWrapTest',
    schema: SimpleSchema,
    maxAttempts: 1,
    generate: async () => ({
      text: JSON.stringify([{ title: 'FastAPI', count: 3 }]),
    }),
  });
  assert.deepEqual(unwrapped, { title: 'FastAPI', count: 3 });

  await assert.rejects(
    () =>
      executeWithZodValidation({
        operationName: 'EmptyArrayTest',
        schema: SimpleSchema,
        maxAttempts: 1,
        generate: async () => ({ text: '[]' }),
      }),
    /expected object, received array/
  );

  await assert.rejects(
    () =>
      executeWithZodValidation({
        operationName: 'PrimitiveArrayTest',
        schema: SimpleSchema,
        maxAttempts: 1,
        generate: async () => ({ text: '[1, 2]' }),
      }),
    /expected object, received array/
  );
});

test('CurriculumOutlineSchema handles top-level outline/milestone/module arrays without fabricating invalid arrays', () => {
  const sampleModule = {
    moduleCode: 'MOD1',
    title: 'FastAPI Foundations',
    rationale: 'Build working FastAPI endpoints immediately.',
    curriculumTier: 'essential',
    prerequisiteModuleCodes: [],
    estimatedMinutes: 30,
    format: 'coding_and_debugging',
    competencyCodes: ['FASTAPI-101'],
    lessonOutlines: [
      {
        title: 'Create GET /hello route',
        estimatedMinutes: 10,
        focus: 'Build a FastAPI app returning JSON.',
        format: 'coding_and_debugging',
      },
      {
        title: 'Validate request payload',
        estimatedMinutes: 10,
        focus: 'Validate JSON payloads using Pydantic BaseModel.',
        format: 'coding_and_debugging',
      },
    ],
  };

  // 1. Single-item outline array
  const singleArrayParsed = CurriculumOutlineSchema.parse([
    {
      title: 'FastAPI Track',
      subject: 'FastAPI',
      overallObjective: 'Build and test FastAPI microservices cleanly.',
      competencies: [
        {
          code: 'FASTAPI-101',
          title: 'FastAPI Core',
          description: 'Build routes and Pydantic models.',
        },
      ],
      milestones: [
        {
          title: 'Core APIs',
          outcome: 'Build and test GET/POST routes.',
          modules: [sampleModule],
        },
      ],
    },
  ]);
  assert.equal(singleArrayParsed.milestones.length, 1);
  assert.equal(singleArrayParsed.milestones[0].modules[0].title, 'FastAPI Foundations');

  // 2. Bare array of milestone objects
  const milestoneArrayParsed = CurriculumOutlineSchema.parse([
    {
      title: 'Milestone 1',
      outcome: 'Build FastAPI basics cleanly.',
      modules: [sampleModule],
    },
  ]);
  assert.equal(milestoneArrayParsed.milestones.length, 1);
  assert.equal(milestoneArrayParsed.competencies[0].code, 'CORE-101');
  assert.equal(milestoneArrayParsed.milestones[0].modules[0].title, 'FastAPI Foundations');

  // 3. Bare array of module objects
  const moduleArrayParsed = CurriculumOutlineSchema.parse([sampleModule]);
  assert.equal(moduleArrayParsed.milestones.length, 1);
  assert.equal(moduleArrayParsed.milestones[0].modules[0].moduleCode, 'MOD1');

  // 4. Empty / primitive arrays must still fail schema validation
  assert.equal(CurriculumOutlineSchema.safeParse([]).success, false);
  assert.equal(CurriculumOutlineSchema.safeParse(['not-an-object']).success, false);
});

test('safeJsonParse extracts full JSON object after prose bullets containing unquoted objects and rejects truncated non-JSON fragment', () => {
  const proseThenValidJson = `Here are the planned edits:
- \`{ op: "add_module", milestoneId: "ms-1", title: "RAG" }\`
- Note: {"tiny": true}

{"mode":"patch","assistantReply":"Replaced classic ML modules with RAG.","changeLabel":"Added RAG module","operations":[{"op":"remove_module","moduleId":"mod-1"}]}`;

  const parsed = safeJsonParse<{
    mode: string;
    assistantReply: string;
    operations: Array<{ op: string; moduleId: string }>;
  }>(proseThenValidJson, 'CurriculumDraftRefine');
  assert.equal(parsed.mode, 'patch');
  assert.equal(parsed.operations[0].op, 'remove_module');

  const proseThenFencedJson = `Draft notes:
- \`{ op: "add_module", title: "RAG" }\`
\`\`\`json
{"mode":"answer","assistantReply":"Already covers RAG.","operations":[]}
\`\`\``;
  const parsedFenced = safeJsonParse<{ mode: string; assistantReply: string }>(
    proseThenFencedJson,
    'CurriculumDraftRefine'
  );
  assert.equal(parsedFenced.mode, 'answer');

  const truncatedFragment =
    'Execute similarity queries and hybrid keyword-vector search", format: "coding_and_debugging" } ] }` - `{ op: "add_module", milestoneId: "ms-1797930944762-1", title: "RAG Pip | Tail: lement smart text chunking strategies for ingestion", format: "coding_and_debugging" }, { title: "Retrieval & Context Injection", estimatedMinutes: 12, focus: "';
  assert.throws(
    () => safeJsonParse(truncatedFragment, 'CurriculumDraftRefine'),
    /Failed to parse structured JSON for CurriculumDraftRefine/
  );
});

test('safeJsonParse prevents nested object leakage, handles prose JSON deterministically, and respects allowTruncatedRecovery', () => {
  // 1. Nested object inside truncated root JSON must never be promoted as the root payload
  const truncatedRootWithNested =
    '{"mode":"patch","operations":[{"op":"remove_module","moduleId":"mod-1"},{"op":"add_module","title":"Cut';
  assert.throws(
    () =>
      safeJsonParse(truncatedRootWithNested, 'CurriculumDraftRefine', {
        allowTruncatedRecovery: false,
      }),
    /Failed to parse structured JSON for CurriculumDraftRefine/
  );

  const recoveredRoot = safeJsonParse<{
    mode: string;
    operations: Array<{ op: string; moduleId?: string; title?: string }>;
  }>(truncatedRootWithNested, 'DefaultTruncatedTest');
  assert.equal(recoveredRoot.mode, 'patch');
  assert.ok(Array.isArray(recoveredRoot.operations));
  assert.equal(recoveredRoot.operations[0]?.op, 'remove_module');

  // 2. Nested valid JSON object inside invalid balanced outer object must never be extracted
  const invalidOuterWithNestedValid =
    '{ op: "add_module", lessons: [{"title": "Nested"}] }';
  assert.throws(
    () => safeJsonParse(invalidOuterWithNestedValid, 'CurriculumDraftRefine'),
    /Failed to parse structured JSON for CurriculumDraftRefine/
  );

  // 3. Truncated root JSON containing an embedded ```json code fence inside a string must not pluck the fence
  const truncatedWithEmbeddedFence =
    '{"mode":"patch","assistantReply":"Example:\\n```json\\n{\\"example\\": 1}\\n```","operations":[{"op":"add_module","title":"Cut';
  assert.throws(
    () =>
      safeJsonParse(truncatedWithEmbeddedFence, 'CurriculumDraftRefine', {
        allowTruncatedRecovery: false,
      }),
    /Failed to parse structured JSON for CurriculumDraftRefine/
  );

  // 4. Explanatory prose containing an unrelated valid JSON object before the real root object
  const proseWithSmallValidJson =
    'For example {"format":"coding"} is used.\n{"mode":"patch","assistantReply":"Done","operations":[{"op":"remove_module","moduleId":"mod-1"}]}';
  const extractedRoot = safeJsonParse<{
    mode: string;
    assistantReply: string;
    operations: Array<{ op: string; moduleId: string }>;
  }>(proseWithSmallValidJson, 'CurriculumDraftRefine');
  assert.equal(extractedRoot.mode, 'patch');
  assert.equal(extractedRoot.assistantReply, 'Done');
  assert.equal(extractedRoot.operations[0]?.moduleId, 'mod-1');

  // 5. Multiple equal-length valid top-level JSON objects resolve deterministically to the last one
  const tieCandidates = 'Before {"a":1}\nAfter {"b":2}';
  const resolvedTie = safeJsonParse<{ b?: number }>(tieCandidates, 'TieTest');
  assert.deepEqual(resolvedTie, { b: 2 });
});
