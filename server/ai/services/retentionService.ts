import { ThinkingLevel, Type } from '@google/genai';
import type {
  Competency,
  LearningPath,
  ReviewFormat,
  ReviewPrompt,
  ReviewSchedule,
} from '../../../shared/types';
import { getGeminiClient, safeJsonParse, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';

interface RawReviewPrompt {
  prompt: string;
  scenarioContext: string;
  expectedCriteria: string[];
  rubric: string;
  antiParrotNote: string;
}

interface RawReviewGrade {
  scorePercent: number;
  passed: boolean;
  feedback: string;
  criteriaMet: string[];
  criteriaMissed: string[];
  conceptualScore: number;
  retentionScore: number;
  transferScore: number;
  reasoningScore: number;
}

/**
 * Generates an anti-parrot spaced repetition prompt tailored to the competency,
 * learning path, and prior review history so repeated recall tests transfer rather
 * than memorized phrasing.
 */
export async function generateRetentionPrompt(params: {
  schedule: ReviewSchedule;
  competency: Competency;
  learningPath?: LearningPath;
  format?: ReviewFormat;
  recentPrompts?: string[];
}): Promise<ReviewPrompt> {
  const ai = getGeminiClient();
  const model = getModelForRole('assessment');
  const targetFormat: ReviewFormat =
    params.format ?? params.schedule.preferredFormat ?? 'quick_recall';

  const moduleContext = params.learningPath?.milestones
    .flatMap((ms) => ms.modules)
    .find((m) => m.id === params.schedule.moduleId);

  const systemInstruction = `You are the SkillForge Spaced Repetition & Transfer Verification Engine.
Design ONE focused ${
    targetFormat === 'applied_scenario'
      ? 'applied engineering scenario question'
      : 'concise active-recall diagnostic prompt'
  } for the target competency.

Critical Instructional Rules:
1. NEVER copy phrasing verbatim from textbook definitions or prior prompts. Vary the scenario, failure mode, constraints, or debugging context.
2. Require concrete mechanisms, trade-offs, invariants, or runnable fixes—do not accept vague buzzwords.
3. Keep quick_recall solvable in ~2–3 minutes; keep applied_scenario solvable in ~4–6 minutes.
4. Provide 3 specific expectedCriteria and an unambiguous grading rubric.`;

  const prompt = `Subject: ${params.learningPath?.subject ?? 'Software Engineering'}
Competency: [${params.competency.code}] ${params.competency.title}
Description: ${params.competency.description}
Current Status: ${params.competency.status} (Confidence: ${params.competency.confidenceScore}%)
Module Context: ${moduleContext ? `${moduleContext.title} — ${moduleContext.rationale}` : 'General subject mastery'}
Format: ${targetFormat}
${
  params.recentPrompts && params.recentPrompts.length > 0
    ? `Avoid repeating these previously asked prompts:\n- ${params.recentPrompts.slice(0, 3).join('\n- ')}`
    : ''
}`;

  const response = await withGeminiRetry('GenerateRetentionPrompt', () =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            prompt: { type: Type.STRING },
            scenarioContext: { type: Type.STRING },
            expectedCriteria: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            rubric: { type: Type.STRING },
            antiParrotNote: { type: Type.STRING },
          },
          required: [
            'prompt',
            'scenarioContext',
            'expectedCriteria',
            'rubric',
            'antiParrotNote',
          ],
        },
      },
    })
  );

  const raw = safeJsonParse<RawReviewPrompt>(
    response.text,
    'generateRetentionPrompt'
  );

  return {
    scheduleId: params.schedule.id,
    competencyId: params.competency.id,
    competencyCode: params.competency.code,
    competencyTitle: params.competency.title,
    format: targetFormat,
    prompt: raw.prompt.trim(),
    scenarioContext: raw.scenarioContext?.trim() || undefined,
    expectedCriteria:
      raw.expectedCriteria?.length > 0
        ? raw.expectedCriteria.slice(0, 5)
        : [`Explain core invariant and failure mode for ${params.competency.title}`],
    rubric:
      raw.rubric?.trim() ||
      'Verify concrete technical mechanism, trade-off reasoning, and edge cases.',
    antiParrotNote:
      raw.antiParrotNote?.trim() ||
      'Evaluated on applied reasoning and mechanism rather than memorized definitions.',
  };
}

/**
 * Evaluates a learner's retention response with strict anti-inflation controls.
 * Empty or buzzword-only responses are rejected deterministically/strictly.
 */
export async function evaluateRetentionAttempt(params: {
  competency: Competency;
  format: ReviewFormat;
  prompt: string;
  expectedCriteria: string[];
  rubric: string;
  learnerAnswer: string;
}): Promise<RawReviewGrade> {
  const trimmed = params.learnerAnswer.trim();
  if (trimmed.length < 12) {
    return {
      scorePercent: 0,
      passed: false,
      feedback:
        'Response is empty or too brief to verify retention. Explain the concrete mechanism and reasoning.',
      criteriaMet: [],
      criteriaMissed: params.expectedCriteria,
      conceptualScore: 0,
      retentionScore: 0,
      transferScore: 0,
      reasoningScore: 0,
    };
  }

  const ai = getGeminiClient();
  const model = getModelForRole('assessment');

  const systemInstruction = `You are the SkillForge Retention Verification Grader.
Grade strictly and honestly based ONLY on what the learner wrote.

Anti-Inflation Rules:
1. Empty, evasive, or buzzword-only answers without concrete mechanism: score <= 25, passed = false.
2. Parroted vague generalities that miss the scenario constraint or invariant: score <= 45, passed = false.
3. Partial credit (46-69): passed = false; list exact missing criteria.
4. Pass threshold is scorePercent >= 75 and passed = true ONLY when the learner satisfies the core expectedCriteria accurately.
5. Score 4 sub-dimensions independently (0..100): conceptualScore, retentionScore, transferScore, reasoningScore.`;

  const prompt = `Competency: [${params.competency.code}] ${params.competency.title}
Review Format: ${params.format}
Prompt Asked: ${params.prompt}
Expected Criteria:
${params.expectedCriteria.map((c, i) => `${i + 1}. ${c}`).join('\n')}
Rubric: ${params.rubric}

Learner Answer:
"""
${trimmed}
"""`;

  const response = await withGeminiRetry('EvaluateRetentionAttempt', () =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            scorePercent: { type: Type.INTEGER },
            passed: { type: Type.BOOLEAN },
            feedback: { type: Type.STRING },
            criteriaMet: { type: Type.ARRAY, items: { type: Type.STRING } },
            criteriaMissed: { type: Type.ARRAY, items: { type: Type.STRING } },
            conceptualScore: { type: Type.INTEGER },
            retentionScore: { type: Type.INTEGER },
            transferScore: { type: Type.INTEGER },
            reasoningScore: { type: Type.INTEGER },
          },
          required: [
            'scorePercent',
            'passed',
            'feedback',
            'criteriaMet',
            'criteriaMissed',
            'conceptualScore',
            'retentionScore',
            'transferScore',
            'reasoningScore',
          ],
        },
      },
    })
  );

  const raw = safeJsonParse<RawReviewGrade>(
    response.text,
    'evaluateRetentionAttempt'
  );

  const clamp = (n: number) =>
    Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));
  const scorePercent = clamp(raw.scorePercent);
  const passed = Boolean(raw.passed) && scorePercent >= 75;

  // Cap holistic dimension scores so inflated sub-scores cannot mask failure
  const dimCap = Math.min(100, scorePercent + 12);

  return {
    scorePercent,
    passed,
    feedback: raw.feedback?.trim() || 'Retention evaluation recorded.',
    criteriaMet: raw.criteriaMet ?? [],
    criteriaMissed: raw.criteriaMissed ?? [],
    conceptualScore: Math.min(dimCap, clamp(raw.conceptualScore)),
    retentionScore: Math.min(dimCap, clamp(raw.retentionScore)),
    transferScore: Math.min(dimCap, clamp(raw.transferScore)),
    reasoningScore: Math.min(dimCap, clamp(raw.reasoningScore)),
  };
}
