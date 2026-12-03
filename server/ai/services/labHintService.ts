import { Type } from '@google/genai';
import { z } from 'zod';
import type {
  LabFile,
  LabHintLevel,
  LabHintResponse,
  LabLanguage,
} from '../../../shared/types';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';

const LabHintOutputSchema = z.object({
  title: z.string().trim().min(3).max(120),
  tip: z.string().trim().min(10).max(1600),
  focusArea: z.string().trim().min(2).max(180),
  checkQuestion: z.string().trim().min(5).max(300),
});

const LEVEL_LABELS: Record<
  LabHintLevel,
  'Conceptual Nudge' | 'Targeted Clue' | 'Step-by-Step Guidance'
> = {
  1: 'Conceptual Nudge',
  2: 'Targeted Clue',
  3: 'Step-by-Step Guidance',
};

const LEVEL_INSTRUCTIONS: Record<LabHintLevel, string> = {
  1: 'Give a brief conceptual nudge pointing out the key invariant, data structure, or edge case to consider. Do NOT write code or reveal the direct fix.',
  2: 'Give a targeted clue pointing to the specific logic bug, missing condition, or failing test requirement in the learner code. Mention at most a tiny 1-line expression or API name, never the full implementation.',
  3: 'Give structured step-by-step guidance (numbered steps or high-level pseudocode) so the learner can implement the fix themselves without pasting a drop-in complete solution file.',
};

export async function generateLabHint(params: {
  exerciseTitle: string;
  exerciseDescription: string;
  instructions: string[];
  language: LabLanguage;
  files: LabFile[];
  hintLevel: LabHintLevel;
  previousHints?: string[];
  failedTestNames?: string[];
  latestErrorOutput?: string;
  learnerQuestion?: string;
  client?: GeminiClientLike;
}): Promise<LabHintResponse> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('tutoring');

  const codeBundle = params.files
    .map((f) => `// File: ${f.name}\n${f.content.slice(0, 6000)}`)
    .join('\n\n');

  const systemInstruction = `You are a concise, expert coding coach inside an interactive IDE challenge workbench.
Your job is to give an optional, level-appropriate tip to help a stuck learner make progress on their own.

Hint Level ${params.hintLevel} (${LEVEL_LABELS[params.hintLevel]}):
${LEVEL_INSTRUCTIONS[params.hintLevel]}

Rules:
- Never paste a complete drop-in replacement solution.
- Ground your tip directly in the learner's current code and failing tests/errors if provided.
- Be encouraging, concrete, and concise.
- Return strictly valid JSON matching the schema.`;

  const prompt = [
    `Challenge: ${params.exerciseTitle} (${params.language})`,
    `Description: ${params.exerciseDescription}`,
    `Requirements:\n${params.instructions.map((i, idx) => `${idx + 1}. ${i}`).join('\n')}`,
    params.failedTestNames && params.failedTestNames.length > 0
      ? `Currently Failing Tests: ${params.failedTestNames.join(', ')}`
      : '',
    params.latestErrorOutput
      ? `Latest Sandbox Error/Output:\n${params.latestErrorOutput.slice(0, 1500)}`
      : '',
    params.previousHints && params.previousHints.length > 0
      ? `Hints Already Shown (do not repeat verbatim):\n${params.previousHints
          .map((h, i) => `- Previous Tip ${i + 1}: ${h}`)
          .join('\n')}`
      : '',
    params.learnerQuestion?.trim()
      ? `Learner's Question: ${params.learnerQuestion.trim()}`
      : '',
    `Learner's Current Code:\n${codeBundle}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const validated = await executeWithZodValidation({
    operationName: 'LabHint',
    schema: LabHintOutputSchema,
    maxAttempts: 2,
    generate: (feedback) =>
      withGeminiRetry('LabHint', async () => {
        const resp = await ai.models.generateContent({
          model,
          contents: feedback ? `${prompt}\n\n${feedback}` : prompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                tip: { type: Type.STRING },
                focusArea: { type: Type.STRING },
                checkQuestion: { type: Type.STRING },
              },
              required: ['title', 'tip', 'focusArea', 'checkQuestion'],
            },
          },
        });
        return { text: resp.text ?? '' };
      }),
  });

  return {
    level: params.hintLevel,
    levelLabel: LEVEL_LABELS[params.hintLevel],
    title: validated.title,
    tip: validated.tip,
    focusArea: validated.focusArea,
    checkQuestion: validated.checkQuestion,
    marksAttemptAssisted: true,
  };
}
