import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  AdaptiveConcreteExampleFormat,
  AdaptiveLearnerContext,
  HintLevel,
  StrategySelectionResult,
  SubjectAdapter,
  TutoringEvaluationResult,
  TutoringHintEntry,
  TutoringSession,
  TutoringVerificationTask,
  TutoringWorkedSolution,
} from '../../../shared/types';
import {
  allowedDomainExampleFormatsForAdapter,
  buildTutoringSessionContextSummary,
  HINT_LEVEL_DESCRIPTIONS,
  isHintNovel,
  isVerificationPromptDistinct,
} from '../../adaptive/socraticTutorOrchestrator';
import {
  GeminiServiceError,
  getGeminiClient,
  safeJsonParse,
  withGeminiRetry,
} from '../client';
import { getModelForRole } from '../modelConfig';

export interface TutoringGeminiClientLike {
  models: {
    generateContent: (params: Record<string, unknown>) => Promise<{ text?: string }>;
  };
}

const SocraticQuestionSchema = z.object({
  openingContext: z.string().trim().min(10).max(600),
  question: z.string().trim().min(12).max(1200),
  focusConcept: z.string().trim().min(3).max(240),
  whyAsked: z.string().trim().min(8).max(500),
});

const TutoringEvaluationSchema = z.object({
  outcome: z.enum(['correct', 'partially_correct', 'incorrect', 'ambiguous']),
  reasoningQuality: z.enum([
    'strong',
    'developing',
    'superficial',
    'flawed',
    'unclear',
  ]),
  whatUnderstood: z.string().trim().min(3).max(800),
  whatMisunderstood: z.string().trim().min(3).max(800),
  clarifiedAmbiguityQuestion: z.string().trim().max(600).optional(),
  identifiedMisconceptions: z
    .array(
      z.object({
        label: z.string().trim().min(3).max(160),
        description: z.string().trim().min(8).max(500),
        severity: z.enum(['low', 'medium', 'high']),
      })
    )
    .max(4),
  nextAction: z.enum([
    'ask_clarifying_question',
    'advance_understanding',
    'give_hint',
    'guided_practice_step',
    'show_worked_solution',
    'launch_independent_verification',
    'retry_verification',
    'complete_session',
  ]),
  offerHint: z.boolean(),
  readyForIndependentVerification: z.boolean(),
  feedbackToLearner: z.string().trim().min(10).max(1500),
});

const ProgressiveHintSchema = z.object({
  focusPoint: z.string().trim().min(4).max(240),
  guidance: z.string().trim().min(12).max(1200),
  guidingPrompt: z.string().trim().min(10).max(600),
});

const WorkedSolutionSchema = z.object({
  summary: z.string().trim().min(15).max(800),
  stepByStepWalkthrough: z.array(z.string().trim().min(8).max(600)).min(2).max(7),
  domainExampleFormat: z.enum([
    'code',
    'diagram_text',
    'scenario',
    'cli',
    'derivation',
    'case_analysis',
  ]),
  domainExampleContent: z.string().trim().min(15).max(3000),
  keyInvariant: z.string().trim().min(10).max(500),
  transitionToVerificationPrompt: z.string().trim().min(10).max(600),
});

const VerificationQuestionSchema = z.object({
  prompt: z.string().trim().min(15).max(1200),
  scenarioContext: z.string().trim().min(15).max(1500),
  domainFormat: z.enum([
    'code',
    'diagram_text',
    'scenario',
    'cli',
    'derivation',
    'case_analysis',
  ]),
  expectedReasoningCriteria: z.array(z.string().trim().min(5).max(300)).min(2).max(5),
  noveltyNote: z.string().trim().min(8).max(400),
});

function parseWithZod<T>(
  raw: unknown,
  schema: z.ZodType<T>,
  operation: string
): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issueMsg = result.error.issues
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .slice(0, 3)
      .join('; ');
    throw new GeminiServiceError(
      `Invalid Socratic tutoring response in ${operation}: ${issueMsg}`,
      502,
      'INVALID_TUTORING_SCHEMA'
    );
  }
  return result.data;
}

function buildDisciplineDirective(adapter: SubjectAdapter): string {
  const allowed = allowedDomainExampleFormatsForAdapter(adapter).join(', ');
  if (adapter.isProgrammingDomain) {
    return `Domain discipline (${adapter.label}, hint style=${adapter.hintLadderStyle}): programming/systems reasoning and idiomatic code snippets are allowed (${allowed}).`;
  }
  return `NON-PROGRAMMING DISCIPLINE (${adapter.label}, hint style=${adapter.hintLadderStyle}): NEVER generate source code, programming syntax, or format="code". Use only: ${allowed}.`;
}

/**
 * 1. Generate an opening Socratic question calibrated to learner knowledge & subject.
 */
export async function generateSocraticQuestion(params: {
  context: AdaptiveLearnerContext;
  strategyDecision: StrategySelectionResult;
  adapter: SubjectAdapter;
  learnerQuestion?: string;
  aiClient?: TutoringGeminiClientLike;
}): Promise<{
  openingContext: string;
  question: string;
  focusConcept: string;
  whyAsked: string;
}> {
  const ai = params.aiClient ?? getGeminiClient();
  const model = getModelForRole('tutoring');

  const systemInstruction = `You are the SkillForge AI Socratic Tutor.
Your role is to guide the learner toward genuine reasoning rather than handing over the answer immediately.
${buildDisciplineDirective(params.adapter)}

Rules:
- Ask ONE focused Socratic question that makes the learner predict, compare, diagnose, or justify a mechanism or decision.
- Do NOT reveal the solution or give away the final answer in the opening prompt.
- Calibrate depth to proficiency="${params.context.knowledgeState.proficiency}" and confidence=${params.context.knowledgeState.confidenceScore}%.
- If active misconceptions or weak prerequisites exist, probe that exact conceptual boundary cleanly.`;

  const userPrompt = `Start a Socratic tutoring dialogue for:
- Lesson: ${params.context.lessonTitle} (Subject: ${params.context.subject})
- Objective: ${params.context.lessonObjectives[0]?.statement || params.context.lessonTitle}
- Learner State: ${buildTutoringSessionContextSummary(params.context)}
- Strategy: ${params.strategyDecision.strategyId} (${params.strategyDecision.strategyLabel})
- Focus Points: ${params.strategyDecision.adaptedFocusPoints.join(' | ') || params.context.targetCompetency.description}
${params.learnerQuestion?.trim() ? `- Learner's Question / Struggle: "${params.learnerQuestion.trim()}"` : ''}
- Lesson Summary Excerpt: ${params.context.existingLessonExcerpt.conceptualExplanation?.slice(0, 600) || params.context.targetCompetency.description}`;

  const response = await withGeminiRetry('SocraticQuestion', () =>
    ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            openingContext: { type: Type.STRING },
            question: { type: Type.STRING },
            focusConcept: { type: Type.STRING },
            whyAsked: { type: Type.STRING },
          },
          required: ['openingContext', 'question', 'focusConcept', 'whyAsked'],
        },
      },
    })
  );

  const parsed = safeJsonParse<unknown>(response.text, 'generateSocraticQuestion');
  return parseWithZod(parsed, SocraticQuestionSchema, 'generateSocraticQuestion');
}

/**
 * 2. Evaluate a learner's tutoring or verification response for genuine reasoning,
 * misconceptions, superficial keyword dropping, or ambiguity.
 */
export async function evaluateTutoringResponse(params: {
  context: AdaptiveLearnerContext;
  session: TutoringSession;
  learnerResponse: string;
  adapter: SubjectAdapter;
  aiClient?: TutoringGeminiClientLike;
}): Promise<TutoringEvaluationResult> {
  const ai = params.aiClient ?? getGeminiClient();
  const model = getModelForRole('tutoring');
  const isVerification = params.session.stage === 'independent_verification';

  const systemInstruction = `You are the SkillForge AI Socratic Response Evaluator.
Evaluate the learner's reasoning rigorously against the lesson objective and current tutoring question.
${buildDisciplineDirective(params.adapter)}

Critical Evaluation Rules:
1. Avoid false positives: If the learner merely drops buzzwords/keywords without explaining the causal mechanism or why it works, mark reasoningQuality="superficial" and outcome="partially_correct" or "incorrect" (NEVER outcome="correct" with reasoningQuality="strong" for empty buzzwords).
2. Ambiguity handling: If the answer is too brief, unclear, or could mean two conflicting things, set outcome="ambiguous", reasoningQuality="unclear", nextAction="ask_clarifying_question", and populate clarifiedAmbiguityQuestion.
3. Active verification: ${isVerification ? 'This is an INDEPENDENT VERIFICATION attempt on a fresh scenario. Verify genuine transfer/understanding rather than parroted phrases from the worked solution.' : 'This is a guided Socratic dialogue turn.'}
4. Misconceptions: Identify concrete underlying misconceptions only when evidenced by the learner response.`;

  const activePrompt = isVerification && params.session.verificationTask
    ? `Verification Prompt: ${params.session.verificationTask.prompt}
Scenario: ${params.session.verificationTask.scenarioContext}
Expected Reasoning Criteria: ${params.session.verificationTask.expectedReasoningCriteria.join(' | ')}`
    : `Current Question: ${params.session.currentQuestion}`;

  const recentTurnsText = params.session.turns
    .slice(-6)
    .map((t) => `[${t.role}/${t.kind}]: ${t.content}`)
    .join('\n');

  const userPrompt = `Evaluate this learner response:
- Lesson: ${params.session.lessonId} | Competency: ${params.session.competencyCode} — ${params.session.competencyTitle}
- Objective: ${params.session.learningObjective}
- Stage: ${params.session.stage} (Current Hint Level: ${params.session.currentHintLevel}/5, Substantial Assistance Used: ${params.session.substantialAssistanceUsed})
- ${activePrompt}
- Hints Already Given (${params.session.hintsProvided.length}): ${params.session.hintsProvided.map((h) => `L${h.level}: ${h.guidance}`).join(' | ') || 'None'}
${params.session.workedSolution ? `- Worked Solution Key Invariant Previously Shown: ${params.session.workedSolution.keyInvariant}` : ''}
- Recent Dialogue:
${recentTurnsText || 'None'}
- Learner's Latest Response: "${params.learnerResponse.trim()}"`;

  const response = await withGeminiRetry('EvaluateTutoringResponse', () =>
    ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            outcome: {
              type: Type.STRING,
              enum: ['correct', 'partially_correct', 'incorrect', 'ambiguous'],
            },
            reasoningQuality: {
              type: Type.STRING,
              enum: ['strong', 'developing', 'superficial', 'flawed', 'unclear'],
            },
            whatUnderstood: { type: Type.STRING },
            whatMisunderstood: { type: Type.STRING },
            clarifiedAmbiguityQuestion: { type: Type.STRING },
            identifiedMisconceptions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  description: { type: Type.STRING },
                  severity: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
                },
                required: ['label', 'description', 'severity'],
              },
            },
            nextAction: {
              type: Type.STRING,
              enum: [
                'ask_clarifying_question',
                'advance_understanding',
                'give_hint',
                'guided_practice_step',
                'show_worked_solution',
                'launch_independent_verification',
                'retry_verification',
                'complete_session',
              ],
            },
            offerHint: { type: Type.BOOLEAN },
            readyForIndependentVerification: { type: Type.BOOLEAN },
            feedbackToLearner: { type: Type.STRING },
          },
          required: [
            'outcome',
            'reasoningQuality',
            'whatUnderstood',
            'whatMisunderstood',
            'identifiedMisconceptions',
            'nextAction',
            'offerHint',
            'readyForIndependentVerification',
            'feedbackToLearner',
          ],
        },
      },
    })
  );

  const parsed = safeJsonParse<unknown>(
    response.text,
    'evaluateTutoringResponse'
  );
  const validated = parseWithZod(
    parsed,
    TutoringEvaluationSchema,
    'evaluateTutoringResponse'
  );

  return {
    ...validated,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * 3. Generate a progressive hint calibrated strictly to `targetHintLevel` (1-4)
 * without repeating previous hints or revealing the final solution early.
 */
export async function generateProgressiveHint(params: {
  context: AdaptiveLearnerContext;
  session: TutoringSession;
  targetHintLevel: HintLevel;
  adapter: SubjectAdapter;
  latestEvaluation?: TutoringEvaluationResult;
  aiClient?: TutoringGeminiClientLike;
}): Promise<TutoringHintEntry> {
  const ai = params.aiClient ?? getGeminiClient();
  const model = getModelForRole('tutoring');
  const levelSpec = HINT_LEVEL_DESCRIPTIONS[params.targetHintLevel];

  const previousHintsText =
    params.session.hintsProvided.length > 0
      ? params.session.hintsProvided
          .map((h) => `- Level ${h.level}: ${h.guidance} (Prompt: ${h.prompt})`)
          .join('\n')
      : 'None yet';

  const systemInstruction = `You are the SkillForge AI Progressive Hint Generator.
Generate ONE concise hint strictly matching Hint Level ${params.targetHintLevel} (${levelSpec.label}).
Level Requirement: ${levelSpec.instruction}
${buildDisciplineDirective(params.adapter)}

Strict Rules:
- NEVER reveal the complete final answer or full worked solution at hint levels 1-4.
- NEVER repeat or slightly paraphrase any previous hint listed below. Advance meaningfully toward clarity.
- Keep guidance concise (2-4 sentences) and finish with a short guidingPrompt for the learner to try next.`;

  const activePrompt =
    params.session.stage === 'independent_verification' &&
    params.session.verificationTask
      ? params.session.verificationTask.prompt
      : params.session.currentQuestion;

  const userPrompt = `Generate Hint Level ${params.targetHintLevel} (${levelSpec.label}) for:
- Subject: ${params.session.subject} | Format: ${params.adapter.format} | Hint Style: ${params.adapter.hintLadderStyle}
- Target Competency: ${params.session.competencyCode} — ${params.session.competencyTitle}
- Question Being Tackled: ${activePrompt}
- Learner's Latest Attempt: ${params.session.learnerResponses[params.session.learnerResponses.length - 1] ?? 'Learner asked directly for a hint'}
${params.latestEvaluation ? `- Evaluation Misunderstood: ${params.latestEvaluation.whatMisunderstood}` : ''}
- Previous Hints Already Delivered (DO NOT REPEAT):
${previousHintsText}`;

  const response = await withGeminiRetry('ProgressiveHint', () =>
    ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            focusPoint: { type: Type.STRING },
            guidance: { type: Type.STRING },
            guidingPrompt: { type: Type.STRING },
          },
          required: ['focusPoint', 'guidance', 'guidingPrompt'],
        },
      },
    })
  );

  const parsed = safeJsonParse<unknown>(response.text, 'generateProgressiveHint');
  const validated = parseWithZod(
    parsed,
    ProgressiveHintSchema,
    'generateProgressiveHint'
  );

  if (!isHintNovel(validated.guidance, params.session.hintsProvided)) {
    throw new GeminiServiceError(
      'Generated hint duplicated an already delivered hint.',
      502,
      'DUPLICATE_HINT_REJECTED'
    );
  }

  return {
    id: `hint-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    level: params.targetHintLevel,
    style: params.adapter.hintLadderStyle,
    focusPoint: validated.focusPoint,
    guidance: validated.guidance,
    prompt: validated.guidingPrompt,
    createdAt: new Date().toISOString(),
  };
}

/**
 * 4. Generate a structured, subject-adapted worked solution (Level 5) when requested
 * explicitly or after repeated struggles, setting up independent verification next.
 */
export async function generateWorkedSolution(params: {
  context: AdaptiveLearnerContext;
  session: TutoringSession;
  adapter: SubjectAdapter;
  aiClient?: TutoringGeminiClientLike;
}): Promise<TutoringWorkedSolution> {
  const ai = params.aiClient ?? getGeminiClient();
  const model = getModelForRole('tutoring');
  const allowedFormats = allowedDomainExampleFormatsForAdapter(params.adapter);

  const systemInstruction = `You are the SkillForge AI Instructional Explainer delivering a Level 5 Worked Solution.
The learner has either requested a full worked explanation or struggled across multiple attempts.
${buildDisciplineDirective(params.adapter)}

Rules:
- domainExampleFormat MUST be one of: ${allowedFormats.join(', ')}.
- Explain the underlying invariant clearly step by step so the learner grasps WHY each step holds.
- Explicitly note that this worked walkthrough is substantial assistance and invite them to prove independent mastery on a fresh verification scenario next.`;

  const userPrompt = `Produce a structured worked solution for:
- Subject: ${params.session.subject} (${params.adapter.label})
- Competency: ${params.session.competencyCode} — ${params.session.competencyTitle}
- Question: ${params.session.currentQuestion}
- Misconceptions Observed: ${params.session.misconceptionsIdentified.join('; ') || 'None explicitly flagged'}
- Prior Hints Given: ${params.session.hintsProvided.map((h) => h.guidance).join(' | ') || 'None'}
- Learner's Recent Attempts: ${params.session.learnerResponses.slice(-3).join(' | ') || 'None'}`;

  const response = await withGeminiRetry('WorkedSolution', () =>
    ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            stepByStepWalkthrough: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            domainExampleFormat: {
              type: Type.STRING,
              enum: allowedFormats,
            },
            domainExampleContent: { type: Type.STRING },
            keyInvariant: { type: Type.STRING },
            transitionToVerificationPrompt: { type: Type.STRING },
          },
          required: [
            'summary',
            'stepByStepWalkthrough',
            'domainExampleFormat',
            'domainExampleContent',
            'keyInvariant',
            'transitionToVerificationPrompt',
          ],
        },
      },
    })
  );

  const parsed = safeJsonParse<unknown>(response.text, 'generateWorkedSolution');
  const validated = parseWithZod(
    parsed,
    WorkedSolutionSchema,
    'generateWorkedSolution'
  );

  if (
    !params.adapter.isProgrammingDomain &&
    validated.domainExampleFormat === 'code'
  ) {
    throw new GeminiServiceError(
      `Non-programming discipline (${params.adapter.format}) cannot emit domainExampleFormat="code" in worked solution.`,
      502,
      'DISCIPLINE_FORMAT_MISMATCH'
    );
  }

  return {
    ...validated,
    domainExampleFormat:
      validated.domainExampleFormat as AdaptiveConcreteExampleFormat,
    createdAt: new Date().toISOString(),
  };
}

/**
 * 5. Generate a genuinely NEW independent verification task/scenario testing the
 * same competency without copying the initial question or worked solution.
 */
export async function generateVerificationQuestion(params: {
  context: AdaptiveLearnerContext;
  session: TutoringSession;
  adapter: SubjectAdapter;
  aiClient?: TutoringGeminiClientLike;
}): Promise<TutoringVerificationTask> {
  const ai = params.aiClient ?? getGeminiClient();
  const model = getModelForRole('tutoring');
  const allowedFormats = allowedDomainExampleFormatsForAdapter(params.adapter);

  const systemInstruction = `You are the SkillForge AI Independent Verification Designer.
Design a BRAND NEW verification question/scenario to test whether the learner truly understands the competency independently rather than parroting previous hints or a worked solution.
${buildDisciplineDirective(params.adapter)}

Mandatory Rules:
1. Change the scenario/surface context compared to the prior tutoring question and worked solution so copying phrasing cannot succeed.
2. domainFormat MUST be one of: ${allowedFormats.join(', ')}.
3. Calibrate difficulty to proficiency="${params.context.knowledgeState.proficiency}".
4. Include 2-5 concise expectedReasoningCriteria items the learner's explanation must cover to pass.`;

  const userPrompt = `Create a fresh independent verification task for:
- Subject: ${params.session.subject} (${params.adapter.label})
- Competency: ${params.session.competencyCode} — ${params.session.competencyTitle}
- Learning Objective: ${params.session.learningObjective}
- Original Tutoring Question (DO NOT REPEAT OR COPY): ${params.session.currentQuestion}
${params.session.workedSolution ? `- Worked Solution Covered (USE A DIFFERENT SCENARIO/CONTEXT): ${params.session.workedSolution.summary} | Invariant: ${params.session.workedSolution.keyInvariant}` : ''}
- Misconceptions to Verify Are Overcome: ${params.session.misconceptionsIdentified.join('; ') || 'General conceptual reasoning'}`;

  const response = await withGeminiRetry('VerificationQuestion', () =>
    ai.models.generateContent({
      model,
      contents: userPrompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            prompt: { type: Type.STRING },
            scenarioContext: { type: Type.STRING },
            domainFormat: {
              type: Type.STRING,
              enum: allowedFormats,
            },
            expectedReasoningCriteria: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            noveltyNote: { type: Type.STRING },
          },
          required: [
            'prompt',
            'scenarioContext',
            'domainFormat',
            'expectedReasoningCriteria',
            'noveltyNote',
          ],
        },
      },
    })
  );

  const parsed = safeJsonParse<unknown>(
    response.text,
    'generateVerificationQuestion'
  );
  const validated = parseWithZod(
    parsed,
    VerificationQuestionSchema,
    'generateVerificationQuestion'
  );

  if (!params.adapter.isProgrammingDomain && validated.domainFormat === 'code') {
    throw new GeminiServiceError(
      `Non-programming discipline (${params.adapter.format}) cannot emit domainFormat="code" for verification.`,
      502,
      'DISCIPLINE_FORMAT_MISMATCH'
    );
  }

  if (
    !isVerificationPromptDistinct({
      candidatePrompt: validated.prompt,
      initialQuestion: params.session.currentQuestion,
      workedSolutionSummary: params.session.workedSolution?.summary,
    })
  ) {
    throw new GeminiServiceError(
      'Generated independent verification prompt was not sufficiently distinct from prior question or worked solution.',
      502,
      'NON_NOVEL_VERIFICATION_PROMPT'
    );
  }

  return {
    id: `ver-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    prompt: validated.prompt,
    scenarioContext: validated.scenarioContext,
    domainFormat: validated.domainFormat as AdaptiveConcreteExampleFormat,
    expectedReasoningCriteria: validated.expectedReasoningCriteria,
    noveltyNote: validated.noveltyNote,
    verificationHintsUsed: 0,
    generatedAt: new Date().toISOString(),
  };
}
