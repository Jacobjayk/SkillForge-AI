import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type { DiagnosticTurnResponse, LearnerProfile } from '../../../shared/types';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';

export interface DiagnosticMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

export const DiagnosticTurnSchema = z.object({
  assistantReply: z.string().trim().min(1).max(3000),
  readyToGenerateCurriculum: z.boolean(),
  followUpSuggestions: z.array(z.string().trim().min(1).max(300)).max(6),
  collectedProfile: z.object({
    subject: z.string().trim().min(1).max(200),
    learningObjective: z.string().trim().min(1).max(1000),
    currentExperience: z.string().trim().min(1).max(500),
    existingKnowledge: z.array(z.string().trim().min(1).max(300)).max(20),
    desiredProficiency: z.string().trim().min(1).max(200),
    weeklyHours: z.number().finite().min(1).max(60),
    preferredApproach: z.enum([
      'hands_on_first',
      'theory_then_practice',
      'project_driven',
    ]),
    practicalOutcomes: z.array(z.string().trim().min(1).max(400)).max(15),
    verifiedProficiencyBand: z.enum([
      'unfamiliar',
      'familiarity',
      'conceptual_understanding',
      'practical_experience',
      'independent_implementation',
      'advanced_proficiency',
    ]),
    diagnosticEvidence: z.array(z.string().trim().min(1).max(400)).max(15),
    identifiedWeaknesses: z.array(z.string().trim().min(1).max(400)).max(15),
  }),
});

export async function runDiagnosticTurn(params: {
  history: DiagnosticMessageInput[];
  learnerProfile: LearnerProfile;
  client?: GeminiClientLike;
}): Promise<DiagnosticTurnResponse> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('diagnostic');

  const conversationText = params.history
    .map((m) => `${m.role === 'user' ? 'Learner' : 'Architect'}: ${m.content}`)
    .join('\n\n');

  const learnerTurns = params.history.filter((m) => m.role === 'user').length;

  const systemInstruction = `You are the SkillForge AI Learning Path Architect.
Your job is to conduct a concise, intelligent diagnostic calibration before generating a personalized curriculum across any subject domain (engineering, mathematics, sciences, business, humanities, or design).

Baseline learner profile on file:
- Role: ${params.learnerProfile.primaryRole}
- Reported Experience: ${params.learnerProfile.experienceLevel}
- Typical Weekly Hours: ${params.learnerProfile.weeklyHoursAvailable}
- Preferred Approach: ${params.learnerProfile.preferredApproach}

Diagnostic Calibration Rules:
1. Establish: (a) subject & concrete learning objective, (b) verified prerequisite/background depth, (c) target proficiency & practical outcomes, (d) weekly pace.
2. NEVER take vague self-assessments ("I know intermediate X", "I'm good at Y") at face value on Turn 1 unless the learner already provided concrete domain evidence.
   - Distinguish: unfamiliar, familiarity, conceptual_understanding, practical_experience, independent_implementation, advanced_proficiency.
   - On Turn 1, if experience claims are broad or missing specifics, ask 1–2 crisp questions including ONE quick domain verification probe (e.g., asking them to briefly explain a core mechanism, principle, or failure mode they claim to know) plus scope/pace confirmation.
3. NEVER force a long questionnaire. Keep questions focused and practical.
4. Once 2+ learner turns have occurred OR the learner has supplied concrete domain background + clear scope + practical outcomes, set readyToGenerateCurriculum = true, classify verifiedProficiencyBand accurately from the evidence, list diagnosticEvidence and any identifiedWeaknesses, and summarize the diagnostic alignment concisely.`;

  const validated = await executeWithZodValidation({
    operationName: 'DiagnosticTurn',
    schema: DiagnosticTurnSchema,
    generate: (correctionHint) =>
      withGeminiRetry('DiagnosticTurn', () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}Learner turns so far: ${learnerTurns}\n\nConversation so far:\n${conversationText}`,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                assistantReply: {
                  type: Type.STRING,
                  description:
                    'Concise response: either 1-2 targeted clarifying/verification questions or confirmation that the diagnostic profile is calibrated.',
                },
                readyToGenerateCurriculum: {
                  type: Type.BOOLEAN,
                  description:
                    'True when verified background, scope, and practical outcomes are sufficient to generate an accurate curriculum.',
                },
                followUpSuggestions: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                  description:
                    '2-3 realistic short replies the learner could click to answer your question.',
                },
                collectedProfile: {
                  type: Type.OBJECT,
                  properties: {
                    subject: { type: Type.STRING },
                    learningObjective: { type: Type.STRING },
                    currentExperience: { type: Type.STRING },
                    existingKnowledge: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    desiredProficiency: { type: Type.STRING },
                    weeklyHours: { type: Type.INTEGER },
                    preferredApproach: {
                      type: Type.STRING,
                      description:
                        'One of: hands_on_first, theory_then_practice, project_driven',
                    },
                    practicalOutcomes: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    verifiedProficiencyBand: {
                      type: Type.STRING,
                      description:
                        'One of: unfamiliar, familiarity, conceptual_understanding, practical_experience, independent_implementation, advanced_proficiency',
                    },
                    diagnosticEvidence: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description:
                        'Specific technical facts or mechanisms the learner demonstrated vs merely claimed.',
                    },
                    identifiedWeaknesses: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                      description:
                        'Prerequisite gaps or unverified claims that the curriculum should reinforce early.',
                    },
                  },
                  required: [
                    'subject',
                    'learningObjective',
                    'currentExperience',
                    'existingKnowledge',
                    'desiredProficiency',
                    'weeklyHours',
                    'preferredApproach',
                    'practicalOutcomes',
                    'verifiedProficiencyBand',
                    'diagnosticEvidence',
                    'identifiedWeaknesses',
                  ],
                },
              },
              required: [
                'assistantReply',
                'readyToGenerateCurriculum',
                'followUpSuggestions',
                'collectedProfile',
              ],
            },
          },
        })
      ),
  });

  return {
    ...validated,
    collectedProfile: {
      ...validated.collectedProfile,
      weeklyHours: Math.max(
        1,
        Math.min(60, Math.round(validated.collectedProfile.weeklyHours))
      ),
    },
  };
}
