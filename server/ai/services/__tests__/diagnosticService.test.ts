import test from 'node:test';
import assert from 'node:assert/strict';
import type { LearnerProfile } from '../../../../shared/types';
import { runDiagnosticTurn } from '../diagnosticService';
import type { GeminiClientLike } from '../../validation';

const baseProfile: LearnerProfile = {
  id: 'learner-1',
  userId: 'user-1',
  primaryRole: 'Learner',
  experienceLevel: 'beginner',
  weeklyHoursAvailable: 6,
  preferredApproach: 'hands_on_first',
  currentStreakDays: 0,
  lastActiveDate: '2026-12-03',
  createdAt: '2026-12-03T00:00:00.000Z',
  updatedAt: '2026-12-03T00:00:00.000Z',
};

function makeStubClient(stubPayload: Record<string, unknown>): GeminiClientLike {
  return {
    models: {
      generateContent: async () => ({
        text: JSON.stringify(stubPayload),
      }),
    },
  };
}

test('runDiagnosticTurn forces convergence when beginner asks to start from scratch on turn 2', async () => {
  const naggingModelClient = makeStubClient({
    assistantReply:
      'Could you share a tiny example of a Pydantic BaseModel you use for validation?',
    readyToGenerateCurriculum: false,
    followUpSuggestions: ['Show Pydantic snippet', 'Use PyTorch'],
    collectedProfile: {
      subject: 'FastAPI for AI Engineering',
      learningObjective: 'Build AI-ready backend APIs with FastAPI',
      currentExperience: 'Just started basics; no backend experience',
      existingKnowledge: ['Basic Python'],
      desiredProficiency: 'Practical Production Readiness',
      weeklyHours: 6,
      preferredApproach: 'hands_on_first',
      practicalOutcomes: ['Serve ML models behind validated FastAPI endpoints'],
      verifiedProficiencyBand: 'unfamiliar',
      diagnosticEvidence: ['Learner requested starting from scratch'],
      identifiedWeaknesses: ['Backend fundamentals', 'Pydantic request validation'],
    },
  });

  const res = await runDiagnosticTurn({
    history: [
      { role: 'user', content: 'FastAPI for AI engineering' },
      { role: 'assistant', content: 'How do you currently use Pydantic?' },
      { role: 'user', content: "Let's just start from scratch!" },
    ],
    learnerProfile: baseProfile,
    client: naggingModelClient,
  });

  assert.equal(res.readyToGenerateCurriculum, true);
  assert.deepEqual(res.followUpSuggestions, []);
  assert.equal(res.assistantReply.includes('?'), false);
  assert.match(res.assistantReply, /Generate Curriculum/);
});

test('runDiagnosticTurn hard-caps calibration at 3 learner turns even if model keeps asking questions', async () => {
  const naggingModelClient = makeStubClient({
    assistantReply: 'Which specific ML library will you integrate first?',
    readyToGenerateCurriculum: false,
    followUpSuggestions: ['PyTorch', 'scikit-learn'],
    collectedProfile: {
      subject: 'FastAPI',
      learningObjective: 'General FastAPI foundation for AI services',
      currentExperience: 'Beginner',
      existingKnowledge: [],
      desiredProficiency: 'Intermediate',
      weeklyHours: 6,
      preferredApproach: 'hands_on_first',
      practicalOutcomes: ['Build and test FastAPI inference APIs'],
      verifiedProficiencyBand: 'unfamiliar',
      diagnosticEvidence: [],
      identifiedWeaknesses: ['FastAPI routing & validation'],
    },
  });

  const res = await runDiagnosticTurn({
    history: [
      { role: 'user', content: 'FastAPI for AI engineering' },
      { role: 'assistant', content: 'Q1?' },
      { role: 'user', content: '6 hours/week, hands-on-first' },
      { role: 'assistant', content: 'Q2?' },
      { role: 'user', content: 'General FastAPI foundation' },
    ],
    learnerProfile: baseProfile,
    client: naggingModelClient,
  });

  assert.equal(res.readyToGenerateCurriculum, true);
  assert.deepEqual(res.followUpSuggestions, []);
  assert.equal(res.assistantReply.includes('?'), false);
});

test('runDiagnosticTurn includes active course load context in system instruction for dynamic weekly pace suggestions', async () => {
  let capturedSystemInstruction = '';
  const inspectingClient: GeminiClientLike = {
    models: {
      generateContent: async (args: unknown) => {
        const req = args as { config?: { systemInstruction?: string } };
        capturedSystemInstruction = req.config?.systemInstruction ?? '';
        return {
          text: JSON.stringify({
            assistantReply:
              'Since you are already taking FastAPI for AI Engineering (~6 hrs/wk), I recommend 4 hrs/wk for DevOps / CI/CD pipelines (you can adjust this below).',
            readyToGenerateCurriculum: false,
            followUpSuggestions: ['4 hrs/wk works', 'Make it 8 hrs/wk'],
            collectedProfile: {
              subject: 'DevOps / CI/CD pipelines',
              learningObjective: 'Build automated CI/CD pipelines',
              currentExperience: 'Beginner',
              existingKnowledge: [],
              desiredProficiency: 'Independent Implementation',
              weeklyHours: 4,
              preferredApproach: 'hands_on_first',
              practicalOutcomes: ['Automate build, test, and deploy workflows'],
              verifiedProficiencyBand: 'unfamiliar',
              diagnosticEvidence: [],
              identifiedWeaknesses: ['CI/CD pipeline authoring'],
            },
          }),
        };
      },
    },
  };

  const res = await runDiagnosticTurn({
    history: [{ role: 'user', content: 'DevOps / CI/CD pipelines' }],
    learnerProfile: baseProfile,
    activeCourses: [
      {
        title: 'FastAPI for AI Engineering',
        subject: 'FastAPI',
        weeklyHours: 6,
      },
    ],
    client: inspectingClient,
  });

  assert.match(capturedSystemInstruction, /FastAPI for AI Engineering/);
  assert.match(capturedSystemInstruction, /6 hrs\/wk/);
  assert.equal(res.collectedProfile.weeklyHours, 4);
});
