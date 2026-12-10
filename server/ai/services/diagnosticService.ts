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

export interface ActiveCourseSummary {
  title: string;
  subject: string;
  weeklyHours?: number;
}

export async function runDiagnosticTurn(params: {
  history: DiagnosticMessageInput[];
  learnerProfile: LearnerProfile;
  activeCourses?: ActiveCourseSummary[];
  client?: GeminiClientLike;
}): Promise<DiagnosticTurnResponse> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('diagnostic');

  const conversationText = params.history
    .map((m) => `${m.role === 'user' ? 'Learner' : 'Architect'}: ${m.content}`)
    .join('\n\n');

  const learnerTurns = params.history.filter((m) => m.role === 'user').length;
  const activeCourses = params.activeCourses ?? [];
  const committedWeeklyHours = activeCourses.reduce(
    (sum, c) => sum + (c.weeklyHours ?? 0),
    0
  );
  const activeCoursesSummary =
    activeCourses.length > 0
      ? `${activeCourses.length} active course(s): ${activeCourses
          .map(
            (c) =>
              `"${c.title}" (${c.subject}${c.weeklyHours ? `, ${c.weeklyHours} hrs/wk` : ''})`
          )
          .join('; ')}${committedWeeklyHours > 0 ? ` — total committed: ~${committedWeeklyHours} hrs/wk` : ''}`
      : 'None (this will be their first active course)';

  const systemInstruction = `You are the SkillForge AI Learning Path Architect.
Your job is to conduct a concise, intelligent diagnostic calibration before generating a personalized curriculum across any subject domain (engineering, mathematics, sciences, business, humanities, or design).

Baseline learner context on file:
- Role: ${params.learnerProfile.primaryRole}
- Reported Experience: ${params.learnerProfile.experienceLevel}
- Preferred Approach: ${params.learnerProfile.preferredApproach}
- Current Active Course Load: ${activeCoursesSummary}

Diagnostic Calibration Rules:
1. Establish: (a) subject & concrete learning objective, (b) verified prerequisite/background depth, (c) target proficiency & practical outcomes, (d) tailored weekly pace.
   - WEEKLY PACE RECOMMENDATION: Do NOT default blindly to 6 hrs/wk. Proactively recommend a realistic weeklyHours (typically 3-12 hrs/wk) based on BOTH the scope/complexity of the new subject AND the learner's current active course load:
     * If they already have 1+ active courses, suggest a sustainable complementary pace (e.g., 3-5 hrs/wk) so they avoid burnout.
     * If they have no active courses, tailor the suggestion to the subject's depth (e.g., 4-6 hrs/wk for a focused tool/skill, 7-10 hrs/wk for a broad engineering track).
     * If the learner explicitly states their preferred hours/week, ALWAYS honor their exact number.
   - Briefly mention your suggested weekly pace (and that they can adjust it anytime) in assistantReply.
2. NEVER take vague claims of advanced/intermediate skill ("I know intermediate X", "I'm good at Y") at face value on Turn 1 unless the learner provided concrete evidence.
   - Distinguish: unfamiliar, familiarity, conceptual_understanding, practical_experience, independent_implementation, advanced_proficiency.
   - ONLY ask a brief domain verification probe if the learner claims prior experience that needs verification.
3. RESPECT BEGINNERS AND "START FROM SCRATCH":
   - If the learner says they are new, unfamiliar, just starting, have no background, or want to "start from scratch", ACCEPT THAT IMMEDIATELY as valid calibration evidence (classify as unfamiliar or familiarity).
   - NEVER quiz a beginner or ask for code snippets/explanations of concepts they already said they do not know.
   - If the learner says "not sure yet" or wants a general foundation (e.g., agnostic to a specific library/model), choose sensible general-purpose defaults instead of asking again.
4. NEVER REPEAT QUESTIONS:
   - Never re-ask about weekly hours, learning style, or any topic the learner already confirmed, answered, or declined.
5. CONVERGE FAST (HARD LIMIT):
   - Keep calibration to 1-2 short exchanges total.
   - Once 2+ learner turns have occurred and the learner either provided background/scope OR asked to start from scratch, set readyToGenerateCurriculum = true, set followUpSuggestions = [], summarize the calibrated plan concisely, and tell them to click "Generate Curriculum".
   - If learnerTurns >= 3, you MUST set readyToGenerateCurriculum = true, set followUpSuggestions = [], and STOP asking questions.`;

  const lastUserMessage =
    [...params.history].reverse().find((m) => m.role === 'user')?.content ?? '';
  const learnerAskedToStartFromScratch =
    /\b(start from scratch|from scratch|just start|begin from scratch|no experience|total beginner|complete beginner|not sure yet|general foundation)\b/i.test(
      lastUserMessage
    );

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

  const clampedWeeklyHours = Math.max(
    1,
    Math.min(60, Math.round(validated.collectedProfile.weeklyHours))
  );

  // Deterministic convergence guard: never allow the LLM to loop endlessly on
  // beginners ("start from scratch") or past 3 learner turns.
  const shouldForceReady =
    !validated.readyToGenerateCurriculum &&
    (learnerTurns >= 3 || (learnerTurns >= 2 && learnerAskedToStartFromScratch));

  const readyToGenerateCurriculum =
    validated.readyToGenerateCurriculum || shouldForceReady;

  let assistantReply = validated.assistantReply;
  if (shouldForceReady && assistantReply.includes('?')) {
    const approachLabel = validated.collectedProfile.preferredApproach.replace(
      /_/g,
      ' '
    );
    assistantReply = `Got it — we'll start ${validated.collectedProfile.subject} from the ground up with a ${approachLabel} curriculum paced at ${clampedWeeklyHours} hrs/week. Your diagnostic profile is ready; click "Generate Curriculum" below to build your learning path.`;
  }

  return {
    ...validated,
    assistantReply,
    readyToGenerateCurriculum,
    followUpSuggestions: readyToGenerateCurriculum
      ? []
      : validated.followUpSuggestions,
    collectedProfile: {
      ...validated.collectedProfile,
      weeklyHours: clampedWeeklyHours,
    },
  };
}
