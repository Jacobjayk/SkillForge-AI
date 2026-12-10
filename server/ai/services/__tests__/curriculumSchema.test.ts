import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CurriculumOutlineSchema,
  ExpandedModuleSchema,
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
