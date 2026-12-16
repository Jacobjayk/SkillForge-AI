import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  AdaptivePracticeContext,
  LabLanguage,
  PracticeEvaluationResult,
  PracticeExerciseFormat,
  PracticeExerciseFull,
  PracticeExerciseHint,
  PracticeSelectionDecision,
  PracticeSubmissionPayload,
} from '../../../shared/types';
import {
  computeExerciseFingerprint,
  inferPreferredCodeLanguage,
  isPracticeExerciseDistinctFromRecent,
  isPracticeExerciseNovelForTransfer,
} from '../../adaptive/practiceSelector';
import {
  extractAndNormalizeChallengeTask,
  repairStarterCode,
  validateGeneratedChallenge,
  validateStarterCodeSyntax,
} from '../../adaptive/challengeContract';
import { verifyNumericalChallengeAnswer } from '../../adaptive/mathVerifier';
import {
  auditCodeChallengeDependencies,
  verifyExecutableCodeChallenge,
} from '../../adaptive/codeChallengeVerifier';
import {
  resolveChallengeInteractionType,
} from '../../../shared/challengeUtils';
import {
  GeminiServiceError,
  getGeminiClient,
  safeJsonParse,
  withGeminiRetry,
} from '../client';
import { getModelForRole } from '../modelConfig';

export interface PracticeGeminiClientLike {
  models: {
    generateContent: (params: Record<string, unknown>) => Promise<{ text?: string }>;
  };
}

const VALID_LAB_LANGUAGES = new Set<LabLanguage>([
  'javascript',
  'typescript',
  'python',
  'go',
  'csharp',
]);

const GeneratedExerciseSchema = z.object({
  title: z.string().trim().min(5).max(160),
  prompt: z.string().trim().min(18).max(2400),
  scenarioContext: z.string().trim().max(1500).optional(),
  instructions: z.array(z.string().trim().min(4).max(320)).min(1).max(6),
  estimatedMinutes: z.number().int().min(2).max(45),
  noveltyNote: z.string().trim().max(400).optional(),
  options: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(16),
        label: z.string().trim().min(1).max(400),
      })
    )
    .max(6)
    .optional(),
  correctOptionIds: z.array(z.string().trim().min(1).max(16)).max(6).optional(),
  expectedNumericValue: z.number().finite().optional(),
  numericTolerance: z.number().finite().min(0).max(1e9).optional(),
  numericUnit: z.string().trim().max(64).optional(),
  calculationExpression: z.string().trim().max(500).optional(),
  roundingInstruction: z.string().trim().max(200).optional(),
  terminalPrompt: z.string().trim().max(120).optional(),
  starterCommand: z.string().trim().max(400).optional(),
  acceptedCommands: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
  simulatedStdout: z.string().max(2000).optional(),
  sequenceItems: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(40),
        label: z.string().trim().min(1).max(400),
      })
    )
    .max(8)
    .optional(),
  correctSequenceIds: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
  starterCode: z.string().max(4000).optional(),
  codeLanguage: z
    .enum(['javascript', 'typescript', 'python', 'go', 'csharp'])
    .optional(),
  targetSignature: z.string().trim().max(300).optional(),
  expectedExamples: z
    .array(
      z.object({
        input: z.string().trim().min(1).max(300),
        output: z.string().trim().min(1).max(400),
        description: z.string().trim().max(240).optional(),
      })
    )
    .max(4)
    .optional(),
  sandboxTestCode: z.string().max(4000).optional(),
  expectedAnswer: z.string().trim().min(3).max(2000),
  rubricCriteria: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(40),
        description: z.string().trim().min(6).max(360),
        weight: z.number().min(1).max(100),
        requiredForFullCredit: z.boolean(),
      })
    )
    .min(1)
    .max(6),
  partialCreditGuidance: z.string().trim().min(8).max(800),
  hints: z
    .array(
      z.object({
        level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        prompt: z.string().trim().min(8).max(400),
        guidance: z.string().trim().min(10).max(700),
      })
    )
    .min(2)
    .max(3),
  referenceSolution: z.string().trim().min(10).max(3500),
  explanation: z.string().trim().min(15).max(2200),
});

const WrittenEvaluationSchema = z.object({
  outcome: z.enum(['correct', 'partially_correct', 'incorrect', 'ambiguous']),
  scorePercent: z.number().min(0).max(100),
  feedbackSummary: z.string().trim().min(10).max(1200),
  criterionResults: z
    .array(
      z.object({
        criterionId: z.string().trim().min(1).max(40),
        description: z.string().trim().min(4).max(360),
        met: z.enum(['full', 'partial', 'missed']),
        scorePercent: z.number().min(0).max(100),
        feedback: z.string().trim().min(4).max(500),
      })
    )
    .min(1)
    .max(6),
  reasoningGaps: z.preprocess(
    (v) => (v === null || v === undefined ? [] : v),
    z.array(z.string().trim().min(1).max(400)).max(5)
  ),
  detectedMisconceptions: z.preprocess(
    (v) => (v === null || v === undefined ? [] : v),
    z
      .array(
        z.object({
          label: z.string().trim().min(3).max(160),
          description: z.string().trim().min(8).max(500),
          severity: z.enum(['low', 'medium', 'high']),
        })
      )
      .max(4)
  ),
  suggestedNextSteps: z.preprocess(
    (v) =>
      Array.isArray(v) && v.length > 0
        ? v
        : ['Review the feedback and refine your answer.'],
    z.array(z.string().trim().min(4).max(360)).min(1).max(4)
  ),
  uncertaintyNote: z.preprocess(
    (v) => (v === null || v === '' ? undefined : v),
    z.string().trim().max(600).optional()
  ),
});

function validateGeneratedExerciseSemantics(params: {
  parsed: z.infer<typeof GeneratedExerciseSchema>;
  decision: PracticeSelectionDecision;
  context: AdaptivePracticeContext;
  recentPrompts: string[];
}): { valid: boolean; reason?: string } {
  const { parsed, decision, context, recentPrompts } = params;
  const format = decision.format;

  // Domain safety: non-programming domains must not include programming-only artifacts
  if (
    !decision.isProgrammingDomain &&
    (format === 'code_writing' || format === 'debugging')
  ) {
    return {
      valid: false,
      reason: `Programming format "${format}" is not allowed for non-programming subject "${context.baseContext.subject}".`,
    };
  }

  // MCQ / Multi-select coherence
  if (format === 'multiple_choice' || format === 'multiple_select') {
    if (!parsed.options || parsed.options.length < 3) {
      return {
        valid: false,
        reason: `${format} exercise must include at least 3 distinct answer options.`,
      };
    }
    const optionIds = new Set(parsed.options.map((o) => o.id));
    if (optionIds.size !== parsed.options.length) {
      return {
        valid: false,
        reason: `${format} exercise contains duplicate option IDs.`,
      };
    }
    const correctIds = parsed.correctOptionIds ?? [];
    if (correctIds.length === 0) {
      return {
        valid: false,
        reason: `${format} exercise must declare at least one correctOptionId.`,
      };
    }
    if (format === 'multiple_choice' && correctIds.length !== 1) {
      return {
        valid: false,
        reason: 'multiple_choice exercise must have exactly 1 correctOptionId.',
      };
    }
    for (const cid of correctIds) {
      if (!optionIds.has(cid)) {
        return {
          valid: false,
          reason: `correctOptionId "${cid}" does not match any option in options.`,
        };
      }
    }
  }

  // Terminal command coherence
  if (format === 'terminal_command') {
    const cmds = (parsed.acceptedCommands ?? []).filter((c) => c.trim().length > 0);
    if (cmds.length === 0) {
      return {
        valid: false,
        reason: 'terminal_command exercise must include acceptedCommands with at least 1 expected CLI command.',
      };
    }
  }

  // Sequence coherence
  if (format === 'sequence') {
    const items = parsed.sequenceItems ?? [];
    const correctIds = parsed.correctSequenceIds ?? [];
    if (items.length < 3 || correctIds.length !== items.length) {
      return {
        valid: false,
        reason: 'sequence exercise must include >= 3 sequenceItems and matching correctSequenceIds.',
      };
    }
  }

  // Numerical coherence + independent deterministic math verification
  if (format === 'numerical') {
    if (
      typeof parsed.expectedNumericValue !== 'number' ||
      !Number.isFinite(parsed.expectedNumericValue)
    ) {
      return {
        valid: false,
        reason: 'numerical exercise must include a finite expectedNumericValue.',
      };
    }
    const mathCheck = verifyNumericalChallengeAnswer({
      calculationExpression: parsed.calculationExpression,
      expectedNumericValue: parsed.expectedNumericValue,
      numericTolerance: parsed.numericTolerance ?? 0.01,
      numericUnit: parsed.numericUnit,
      roundingInstruction: parsed.roundingInstruction,
      prompt: parsed.prompt,
    });
    if (!mathCheck.verified) {
      return {
        valid: false,
        reason: mathCheck.errors.join(' | '),
      };
    }
  }

  // Progressive hint ordering check
  const hintLevels = parsed.hints.map((h) => h.level);
  if (new Set(hintLevels).size !== hintLevels.length) {
    return {
      valid: false,
      reason: 'Exercise hints must have distinct progressive levels (1, 2, 3).',
    };
  }

  // Repetition avoidance
  const fingerprint = computeExerciseFingerprint({
    format,
    mode: decision.mode,
    title: parsed.title,
    prompt: parsed.prompt,
  });
  if (
    !isPracticeExerciseDistinctFromRecent({
      candidatePrompt: parsed.prompt,
      candidateFingerprint: fingerprint,
      recentPrompts,
      recentFingerprints: decision.avoidedPatternFingerprints,
    })
  ) {
    return {
      valid: false,
      reason: 'Generated exercise closely duplicates a recent exercise prompt or pattern.',
    };
  }

  // Transfer novelty enforcement
  if (decision.requiresTransferNovelty) {
    const excerptText = [
      context.baseContext.existingLessonExcerpt.motivation,
      context.baseContext.existingLessonExcerpt.conceptualExplanation,
      context.baseContext.existingLessonExcerpt.internalMechanics,
      context.baseContext.existingLessonExcerpt.summary,
    ]
      .filter(Boolean)
      .join(' ');
    if (
      !isPracticeExerciseNovelForTransfer({
        candidatePrompt: parsed.prompt,
        candidateScenario: parsed.scenarioContext,
        lessonTitle: context.baseContext.lessonTitle,
        lessonExcerptText: excerptText,
        recentPrompts,
      })
    ) {
      return {
        valid: false,
        reason:
          'Transfer exercise must apply the competency in a genuinely novel context, not mirror the lesson or recent prompts.',
      };
    }
  }

  return { valid: true };
}

function buildExerciseGenerationPrompt(params: {
  context: AdaptivePracticeContext;
  decision: PracticeSelectionDecision;
  recentPrompts: string[];
  retryFeedback?: string;
}): string {
  const { context, decision, recentPrompts, retryFeedback } = params;
  const base = context.baseContext;

  const prereqBlock =
    base.prerequisites.length > 0
      ? base.prerequisites
          .map(
            (p) =>
              `- [${p.code}] ${p.title}: ${p.status} (${p.proficiency}, confidence ${p.confidenceScore}%)`
          )
          .join('\n')
      : '- No prior prerequisites tracked.';

  const misconceptionBlock =
    base.activeMisconceptions.length > 0
      ? base.activeMisconceptions
          .map(
            (m) =>
              `- (${m.severity}) ${m.label}: ${m.description} [occurrences: ${m.occurrenceCount}]`
          )
          .join('\n')
      : '- None currently active.';

  const recentPromptBlock =
    recentPrompts.length > 0
      ? recentPrompts.map((p, idx) => `${idx + 1}. ${p.slice(0, 220)}`).join('\n')
      : '- None yet.';

  const formatSpecificRules = getFormatGenerationInstructions(
    decision.format,
    base.subject,
    decision.isProgrammingDomain
  );

  return `You are an expert adaptive instructional designer inside SkillForge AI.
Generate ONE authentic, self-contained practice exercise calibrated to the learner's real knowledge state.

LEARNER CONTEXT
- Subject: ${base.subject}
- Learning Path: ${base.learningPathTitle} (Target: ${base.desiredProficiency})
- Module: ${base.moduleTitle}
- Lesson: ${base.lessonTitle}
- Target Competency: [${decision.targetCompetencyCode}] ${decision.targetCompetencyTitle}
- Competency Description: ${base.targetCompetency.description}
- Demonstrated Proficiency: ${base.knowledgeState.proficiency}
- Evidence Maturity: ${base.knowledgeState.evidenceMaturity}
- Transfer Status: ${base.knowledgeState.transferStatus}
- Confidence Score: ${base.knowledgeState.confidenceScore}% (Freshness: ${base.knowledgeState.freshnessStatus})
- Prior Assistance History: ${context.priorAssistanceSummary.practiceAssistedCount} assisted practice attempt(s), ${context.priorAssistanceSummary.tutoringSubstantialCount} assisted tutoring session(s).

PREREQUISITES
${prereqBlock}

ACTIVE MISCONCEPTIONS TO ADDRESS
${misconceptionBlock}

PRACTICE SELECTION PARAMETERS (STRICT)
- Practice Mode: ${decision.mode}
- Difficulty Level: ${decision.difficulty} (5-level scale: Beginner < Developing < Intermediate < Advanced < Expert)
- Required Exercise Format: ${decision.format}
- Selection Rationale: ${decision.rationale}
- Subject Domain Is Programming: ${decision.isProgrammingDomain ? 'YES' : 'NO (DO NOT require writing code)'}
${decision.requiresTransferNovelty ? '- TRANSFER NOVELTY REQUIRED: Place the concept inside a genuinely unfamiliar scenario or cross-context situation that does NOT copy the lesson example.' : ''}

AVOID REPEATING THESE RECENT PROMPTS
${recentPromptBlock}

FORMAT-SPECIFIC REQUIREMENTS
${formatSpecificRules}

QUALITY & PEDAGOGY RULES
1. Keep the prompt crystal clear, unambiguous, and solvable with the information provided.
2. Provide 2 to 3 progressive hints:
   - level 1: gentle conceptual nudge (does NOT reveal the answer)
   - level 2: structural/stepwise direction (narrows the approach)
   - level 3: specific sub-step scaffold (still leaves final execution to learner)
3. Provide 2 to 4 clear rubricCriteria with weights summing approximately to 100, and clear partialCreditGuidance.
4. Provide a thorough referenceSolution and explanation (kept hidden on server until submission or worked solution).
5. Return ONLY valid JSON matching the schema.
${retryFeedback ? `\nPREVIOUS GENERATION FAILED VALIDATION — FIX THIS ISSUE:\n${retryFeedback}` : ''}`;
}

function getFormatGenerationInstructions(
  format: PracticeExerciseFormat,
  subject: string,
  isProgrammingDomain: boolean
): string {
  switch (format) {
    case 'multiple_choice':
      return '- Include 4 plausible options with IDs "A", "B", "C", "D".\n- Include correctOptionIds with EXACTLY ONE option ID.\n- Distractors should reflect realistic conceptual errors, never trivial jokes.';
    case 'multiple_select':
      return '- Include 4 to 5 plausible options with IDs "A", "B", "C", "D" (and optionally "E").\n- Include correctOptionIds with 2 or 3 option IDs.\n- Clearly state in instructions that multiple options apply.';
    case 'numerical':
      return '- Provide a quantitative problem with an explicit calculationExpression (pure arithmetic/math formula like "0.0049 / (0.0049 + 0.0199)" using numbers, +, -, *, /, ^, %, pi, e, sqrt, ln, log10, exp, round, comb, factorial), an exact expectedNumericValue matching that expression in the exact same scale/unit, numericTolerance (>= 0), numericUnit if applicable, and roundingInstruction if rounding applies.\n- Ask the learner to provide the final numerical value cleanly.';
    case 'mathematical_derivation':
      return '- Require step-by-step mathematical reasoning and justification of transformations.\n- Rubric criteria must award partial credit for valid setup, intermediate derivations, and final conclusion.';
    case 'code_writing':
    case 'debugging': {
      const lang = inferPreferredCodeLanguage(subject);
      const commentPrefix = lang === 'python' ? '#' : '//';
      const scaffoldGuidance =
        format === 'debugging'
          ? `Provide realistic starterCode containing 1-2 deliberate bugs plus numbered "${commentPrefix} TODO (Step 1/N): ..." comments indicating the failing behavior to fix (never include the fix in starterCode).`
          : `Provide Dometrain-style guided starterCode with pre-written imports, class/function signatures, type annotations, numbered "${commentPrefix} TODO (Step 1/N): ..." comments explaining what to implement (NEVER include the final solution), and a short runnable self-check block at the bottom (e.g. if __name__ == "__main__": in Python or console/assertion checks in JS/TS) so clicking Run gives immediate feedback.`;
      const runnableNote =
        lang === 'javascript' || lang === 'typescript' || lang === 'python'
          ? `Preferred language: "${lang}". ${scaffoldGuidance} Also provide a self-contained sandboxTestCode harness using ${
              lang === 'python'
                ? 'from solution import ... and TESTS = [("test name", lambda: ...)]'
                : lang === 'typescript'
                  ? "import { ... } from './solution.ts' and const tests = [{ name: '...', fn: () => { ... } }]"
                  : "const mod = require('./solution.js'); const tests = [{ name: '...', fn: () => { ... } }]"
            } using ONLY standard assertions (no fs/net/os/subprocess/process.env imports).`
          : `Preferred language: "${lang}". ${scaffoldGuidance} Omit sandboxTestCode if runtime is unavailable.`;
      return `- Provide a focused ${format === 'debugging' ? 'buggy snippet to diagnose and fix' : 'implementation task'}.\n- ${runnableNote}`;
    }
    case 'terminal_command':
      return '- Provide a realistic CLI/shell task where the learner enters a terminal command.\n- Include acceptedCommands with 1 to 4 accepted command variants (e.g. ["source .venv/bin/activate", ". .venv/bin/activate"]) and optional terminalPrompt ("$").\n- Do NOT generate Python/JS function starterCode.';
    case 'sequence':
      return '- Provide 3 to 6 distinct steps in sequenceItems ({id, label}) and their exact valid execution order in correctSequenceIds.\n- Do NOT generate starterCode.';
    case 'configuration_analysis':
      return '- Provide a realistic configuration snippet (YAML, JSON, policy, network table, or architecture manifest) in scenarioContext and ask the learner to diagnose issues or specify required changes.';
    case 'architecture_decision':
      return '- Present realistic system constraints, trade-offs, and failure modes in scenarioContext.\n- Require the learner to make a concrete architectural recommendation and defend trade-offs.';
    case 'error_identification':
      return '- Present a flawed explanation, reasoning chain, configuration, or artifact in scenarioContext containing 1 to 2 subtle conceptual errors.\n- Ask the learner to identify the exact flaw, explain why it breaks, and correct it.';
    case 'scenario':
    case 'practical_task':
    case 'extended_written':
    case 'short_written':
    default:
      return `- Pose a focused ${format.replace(/_/g, ' ')} task grounded in "${subject}".\n- ${isProgrammingDomain ? 'Focus on engineering reasoning and concrete trade-offs.' : 'Stay strictly within the subject domain without requiring code.'}`;
  }
}

const EXERCISE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    prompt: { type: Type.STRING },
    scenarioContext: { type: Type.STRING },
    instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
    estimatedMinutes: { type: Type.INTEGER },
    noveltyNote: { type: Type.STRING },
    options: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          label: { type: Type.STRING },
        },
        required: ['id', 'label'],
      },
    },
    correctOptionIds: { type: Type.ARRAY, items: { type: Type.STRING } },
    expectedNumericValue: { type: Type.NUMBER },
    numericTolerance: { type: Type.NUMBER },
    numericUnit: { type: Type.STRING },
    calculationExpression: { type: Type.STRING },
    roundingInstruction: { type: Type.STRING },
    terminalPrompt: { type: Type.STRING },
    starterCommand: { type: Type.STRING },
    acceptedCommands: { type: Type.ARRAY, items: { type: Type.STRING } },
    simulatedStdout: { type: Type.STRING },
    sequenceItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          label: { type: Type.STRING },
        },
        required: ['id', 'label'],
      },
    },
    correctSequenceIds: { type: Type.ARRAY, items: { type: Type.STRING } },
    starterCode: { type: Type.STRING },
    codeLanguage: {
      type: Type.STRING,
      enum: ['javascript', 'typescript', 'python', 'go', 'csharp'],
    },
    targetSignature: { type: Type.STRING },
    expectedExamples: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          input: { type: Type.STRING },
          output: { type: Type.STRING },
          description: { type: Type.STRING },
        },
        required: ['input', 'output'],
      },
    },
    sandboxTestCode: { type: Type.STRING },
    expectedAnswer: { type: Type.STRING },
    rubricCriteria: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          description: { type: Type.STRING },
          weight: { type: Type.NUMBER },
          requiredForFullCredit: { type: Type.BOOLEAN },
        },
        required: ['id', 'description', 'weight', 'requiredForFullCredit'],
      },
    },
    partialCreditGuidance: { type: Type.STRING },
    hints: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          level: { type: Type.INTEGER },
          prompt: { type: Type.STRING },
          guidance: { type: Type.STRING },
        },
        required: ['level', 'prompt', 'guidance'],
      },
    },
    referenceSolution: { type: Type.STRING },
    explanation: { type: Type.STRING },
  },
  required: [
    'title',
    'prompt',
    'instructions',
    'estimatedMinutes',
    'expectedAnswer',
    'rubricCriteria',
    'partialCreditGuidance',
    'hints',
    'referenceSolution',
    'explanation',
  ],
};

const WRITTEN_EVAL_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    outcome: {
      type: Type.STRING,
      enum: ['correct', 'partially_correct', 'incorrect', 'ambiguous'],
    },
    scorePercent: { type: Type.NUMBER },
    feedbackSummary: { type: Type.STRING },
    criterionResults: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          criterionId: { type: Type.STRING },
          description: { type: Type.STRING },
          met: { type: Type.STRING, enum: ['full', 'partial', 'missed'] },
          scorePercent: { type: Type.NUMBER },
          feedback: { type: Type.STRING },
        },
        required: ['criterionId', 'description', 'met', 'scorePercent', 'feedback'],
      },
    },
    reasoningGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
    detectedMisconceptions: {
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
    suggestedNextSteps: { type: Type.ARRAY, items: { type: Type.STRING } },
    uncertaintyNote: { type: Type.STRING },
  },
  required: [
    'outcome',
    'scorePercent',
    'feedbackSummary',
    'criterionResults',
    'reasoningGaps',
    'detectedMisconceptions',
    'suggestedNextSteps',
  ],
};

/**
 * Generates a structured, Zod-validated adaptive practice exercise via server-side Gemini.
 * Performs semantic validation and bounded retry (max 2 attempts) if output is malformed,
 * ambiguous, repetitive, or violates non-programming / transfer novelty rules.
 */
export async function generateAdaptivePracticeExercise(params: {
  context: AdaptivePracticeContext;
  decision: PracticeSelectionDecision;
  recentPrompts?: string[];
  client?: PracticeGeminiClientLike;
  nowIso?: string;
}): Promise<PracticeExerciseFull> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('practice');
  const recentPrompts = params.recentPrompts ?? [];
  const nowIso = params.nowIso ?? new Date().toISOString();

  let lastValidationError: string | undefined;

  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = buildExerciseGenerationPrompt({
      context: params.context,
      decision: params.decision,
      recentPrompts,
      retryFeedback: lastValidationError,
    });

    const response = await withGeminiRetry(
      'AdaptivePractice.generateExercise',
      () =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: EXERCISE_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          },
        })
    );

    const raw = safeJsonParse<unknown>(
      response.text,
      'AdaptivePractice.generateExercise'
    );

    const parsedRes = GeneratedExerciseSchema.safeParse(raw);
    if (!parsedRes.success) {
      lastValidationError = parsedRes.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      continue;
    }

    const parsed = parsedRes.data;
    const semantic = validateGeneratedExerciseSemantics({
      parsed,
      decision: params.decision,
      context: params.context,
      recentPrompts,
    });

    if (!semantic.valid) {
      lastValidationError = semantic.reason;
      continue;
    }

    const hints: PracticeExerciseHint[] = [...parsed.hints]
      .sort((a, b) => a.level - b.level)
      .map((h) => ({
        level: h.level,
        assistanceLevel:
          h.level === 1 ? 'small_hint' : 'substantial_assistance',
        prompt: h.prompt,
        guidance: h.guidance,
      }));

    const codeLanguage =
      params.decision.isProgrammingDomain &&
      (params.decision.format === 'code_writing' ||
        params.decision.format === 'debugging')
        ? parsed.codeLanguage && VALID_LAB_LANGUAGES.has(parsed.codeLanguage)
          ? parsed.codeLanguage
          : inferPreferredCodeLanguage(params.context.baseContext.subject)
        : undefined;

    const normalized = extractAndNormalizeChallengeTask({
      prompt: parsed.prompt,
      starterCode: parsed.starterCode,
      acceptanceCriteria: parsed.instructions,
      targetSignature: parsed.targetSignature,
      expectedExamples: parsed.expectedExamples,
      language: codeLanguage,
      executionMode:
        codeLanguage && ['javascript', 'typescript', 'python'].includes(codeLanguage)
          ? 'sandbox'
          : 'rubric_fallback',
    });

    if (codeLanguage && normalized.starterCode) {
      const repaired = repairStarterCode(normalized.starterCode, codeLanguage);
      const syntaxCheck = validateStarterCodeSyntax(repaired, codeLanguage);
      if (!syntaxCheck.valid) {
        lastValidationError = `Generated ${codeLanguage} starterCode failed syntax check: ${syntaxCheck.errors.join('; ')}`;
        continue;
      }
      normalized.starterCode = repaired;
    }

    const fingerprint = computeExerciseFingerprint({
      format: params.decision.format,
      mode: params.decision.mode,
      title: parsed.title,
      prompt: normalized.prompt,
    });

    const interactionType = resolveChallengeInteractionType({
      format: params.decision.format,
      options: parsed.options,
      correctOptionIds: parsed.correctOptionIds,
      expectedNumericValue: parsed.expectedNumericValue,
      acceptedCommands: parsed.acceptedCommands,
      sequenceItems: parsed.sequenceItems,
      starterCode: normalized.starterCode,
    });

    if (
      interactionType === 'code_editor' ||
      interactionType === 'debugging'
    ) {
      const codeValidation = validateGeneratedChallenge({
        interactionType,
        title: parsed.title,
        prompt: normalized.prompt,
        scenarioContext: parsed.scenarioContext,
        acceptanceCriteria: normalized.instructions,
        hints,
        starterCode: normalized.starterCode,
        language: codeLanguage,
        targetSignature: normalized.targetSignature,
        expectedExamples: normalized.expectedExamples,
        visibleChecks: normalized.visibleChecks,
        sandboxTestCode: parsed.sandboxTestCode,
        referenceSolution: parsed.referenceSolution,
      });
      if (!codeValidation.valid) {
        lastValidationError = codeValidation.errors.join('; ');
        continue;
      }
      if (codeLanguage && normalized.starterCode) {
        const ctxSubject = params.context.baseContext.subject;
        const depAudit = auditCodeChallengeDependencies({
          language: codeLanguage,
          starterCode: normalized.starterCode,
          referenceSolution: parsed.referenceSolution,
          sandboxTestCode: parsed.sandboxTestCode,
          targetSignature: normalized.targetSignature,
          lessonContextText: `${ctxSubject} ${params.decision.targetCompetencyTitle} ${normalized.prompt}`,
        });
        if (!depAudit.valid) {
          lastValidationError = depAudit.errors.join('; ');
          continue;
        }
        if (parsed.sandboxTestCode?.trim()) {
          const refVerify = await verifyExecutableCodeChallenge({
            language: codeLanguage,
            starterCode: normalized.starterCode,
            referenceSolution: parsed.referenceSolution,
            sandboxTestCode: parsed.sandboxTestCode,
            targetSignature: normalized.targetSignature,
            lessonContextText: `${ctxSubject} ${params.decision.targetCompetencyTitle} ${normalized.prompt}`,
            prompt: normalized.prompt,
          });
          if (!refVerify.verified && refVerify.status !== 'unavailable_runtime') {
            lastValidationError = refVerify.errors.join('; ');
            continue;
          }
        }
      }
    }

    return {
      id: `pex-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      mode: params.decision.mode,
      difficulty: params.decision.difficulty,
      format: params.decision.format,
      interactionType,
      title: parsed.title,
      prompt: normalized.prompt,
      ...(parsed.scenarioContext ? { scenarioContext: parsed.scenarioContext } : {}),
      instructions: normalized.instructions,
      estimatedMinutes: parsed.estimatedMinutes,
      targetCompetencyId: params.decision.targetCompetencyId,
      targetCompetencyCode: params.decision.targetCompetencyCode,
      targetCompetencyTitle: params.decision.targetCompetencyTitle,
      ...(params.decision.targetPrerequisiteId
        ? { targetPrerequisiteId: params.decision.targetPrerequisiteId }
        : {}),
      ...(params.decision.targetMisconceptionIds[0]
        ? { targetMisconceptionId: params.decision.targetMisconceptionIds[0] }
        : {}),
      selectionRationale: params.decision.rationale,
      patternFingerprint: fingerprint,
      ...(parsed.noveltyNote ? { noveltyNote: parsed.noveltyNote } : {}),
      ...(parsed.options &&
      (params.decision.format === 'multiple_choice' ||
        params.decision.format === 'multiple_select')
        ? { options: parsed.options }
        : {}),
      ...(parsed.correctOptionIds &&
      (params.decision.format === 'multiple_choice' ||
        params.decision.format === 'multiple_select')
        ? { correctOptionIds: parsed.correctOptionIds }
        : {}),
      ...(params.decision.format === 'numerical' &&
      typeof parsed.expectedNumericValue === 'number'
        ? {
            expectedNumericValue: parsed.expectedNumericValue,
            numericTolerance: parsed.numericTolerance ?? 0.01,
            ...(parsed.numericUnit ? { numericUnit: parsed.numericUnit } : {}),
            ...(parsed.roundingInstruction
              ? { roundingInstruction: parsed.roundingInstruction }
              : {}),
            ...(parsed.calculationExpression
              ? { calculationExpression: parsed.calculationExpression }
              : {}),
          }
        : {}),
      ...(params.decision.format === 'terminal_command' &&
      parsed.acceptedCommands &&
      parsed.acceptedCommands.length > 0
        ? {
            terminalPrompt: parsed.terminalPrompt || '$',
            ...(parsed.starterCommand ? { starterCommand: parsed.starterCommand } : {}),
            acceptedCommands: parsed.acceptedCommands,
            ...(parsed.simulatedStdout ? { simulatedStdout: parsed.simulatedStdout } : {}),
          }
        : {}),
      ...(params.decision.format === 'sequence' &&
      parsed.sequenceItems &&
      parsed.sequenceItems.length >= 3
        ? {
            sequenceItems: parsed.sequenceItems,
            correctSequenceIds:
              parsed.correctSequenceIds ?? parsed.sequenceItems.map((s) => s.id),
          }
        : {}),
      ...(codeLanguage
        ? {
            codeLanguage,
            starterCode: normalized.starterCode ?? '',
            ...(normalized.targetSignature
              ? { targetSignature: normalized.targetSignature }
              : {}),
            ...(normalized.expectedExamples
              ? {
                  expectedExamples: normalized.expectedExamples,
                  publicExamples: normalized.expectedExamples,
                }
              : {}),
            ...(normalized.visibleChecks.length > 0
              ? { visibleChecks: normalized.visibleChecks }
              : {}),
            ...(normalized.todoLocations.length > 0
              ? { todoLocations: normalized.todoLocations }
              : {}),
            ...(normalized.runtimeRequirements
              ? { runtimeRequirements: normalized.runtimeRequirements }
              : {}),
            ...(parsed.sandboxTestCode
              ? { sandboxTestCode: parsed.sandboxTestCode }
              : {}),
          }
        : {}),
      hints,
      expectedAnswer: parsed.expectedAnswer,
      rubricCriteria: parsed.rubricCriteria,
      partialCreditGuidance: parsed.partialCreditGuidance,
      referenceSolution: parsed.referenceSolution,
      explanation: parsed.explanation,
      generatedByModel: model,
      generatedAt: nowIso,
    };
  }

  throw new GeminiServiceError(
    `Adaptive practice exercise failed validation after retry: ${lastValidationError ?? 'invalid structure'}`,
    502,
    'PRACTICE_GENERATION_INVALID'
  );
}

/**
 * Evaluates a learner's written, mathematical derivation, scenario, architecture,
 * configuration, practical task, or unexecuted code submission against the
 * server-held rubric criteria using Gemini with strict Zod validation.
 */
export async function evaluateWrittenPracticeResponse(params: {
  exercise: PracticeExerciseFull;
  submission: PracticeSubmissionPayload;
  subject: string;
  isUnexecutedCodeAdvisory?: boolean;
  sandboxUnavailabilityReason?: string;
  client?: PracticeGeminiClientLike;
  nowIso?: string;
}): Promise<PracticeEvaluationResult> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('practice');
  const nowIso = params.nowIso ?? new Date().toISOString();

  const isCodeFormat =
    params.exercise.format === 'code_writing' ||
    params.exercise.format === 'debugging';
  const learnerResponseText = isCodeFormat
    ? (
        params.submission.codeResponse ||
        params.submission.textResponse ||
        params.submission.numericResponse ||
        ''
      ).trim()
    : (
        params.submission.textResponse ||
        params.submission.numericResponse ||
        params.submission.codeResponse ||
        ''
      ).trim();

  const rubricBlock = params.exercise.rubricCriteria
    .map(
      (c) =>
        `- [${c.id}] (weight ${c.weight}, required=${c.requiredForFullCredit}): ${c.description}`
    )
    .join('\n');

  const prompt = `You are a rigorous, fair domain evaluator grading a learner's adaptive practice response in "${params.subject}".

EXERCISE
- Title: ${params.exercise.title}
- Mode: ${params.exercise.mode} | Difficulty: ${params.exercise.difficulty} | Format: ${params.exercise.format}
- Prompt: ${params.exercise.prompt}
${params.exercise.scenarioContext ? `- Scenario Context:\n${params.exercise.scenarioContext}` : ''}

SERVER-ONLY REFERENCE ANSWER & RUBRIC
- Expected Answer: ${params.exercise.expectedAnswer}
- Reference Solution: ${params.exercise.referenceSolution}
- Partial Credit Guidance: ${params.exercise.partialCreditGuidance}
- Rubric Criteria:
${rubricBlock}

LEARNER SUBMISSION
${learnerResponseText}

GRADING RULES (STRICT & FAIR)
1. Set outcome to EXACTLY one of: "correct" | "partially_correct" | "incorrect" | "ambiguous".
2. Evaluate each rubric criterion independently (met: "full" | "partial" | "missed") with concrete, helpful feedback.
3. FAIRNESS FOR EQUIVALENTS & PLACEHOLDERS (CRITICAL):
   - Accept valid OS, shell, and language equivalents (e.g., PowerShell \`ni\`/\`New-Item\`/\`Add-Content\` vs Bash \`touch\`/\`echo\`, valid alternative idioms). NEVER mark valid platform commands as typos.
   - Accept realistic placeholders (e.g., \`<your-username>\`, \`https://gitlab.com/user/demo-app.git\`, \`YOUR_TOKEN\`) for external URLs, accounts, or secrets. NEVER penalize a learner because an external service (like GitLab/GitHub/AWS) cannot be live-executed from a text answer.
   - If the learner's solution satisfies all core technical requirements and would work in practice, mark outcome="correct" (score >= 85) and put any optional best-practice suggestions in suggestedNextSteps. Reserve "partially_correct" for genuinely missing steps or substantive technical bugs.
4. Award partial credit fairly when core reasoning is partially correct.
5. Do NOT grant full credit for superficial keyword-dropping without causal reasoning.
6. Write feedbackSummary and suggestedNextSteps directly to the learner in supportive 2nd-person ("You..."), NEVER detached 3rd-person ("The learner..."). Highlight what worked well and give concise, actionable tips.
7. If the learner's response is genuinely unclear, incomplete phrasing, or ambiguous such that correctness cannot be reliably judged, set outcome="ambiguous" and provide a clear uncertaintyNote explaining what needs clarification — do NOT unfairly penalize.
8. Identify specific misconceptions (label, description, severity: "low" | "medium" | "high") only when the learner explicitly exhibits flawed reasoning.
9. ${
    params.isUnexecutedCodeAdvisory
      ? `CRITICAL HONESTY RULE: This code was NOT executed in a runtime (${params.sandboxUnavailabilityReason ?? 'no runnable test harness or runtime'}). Clearly describe your evaluation as an AI static code review, and NEVER claim the code ran or passed automated tests.`
      : 'Never fabricate execution results or external tool outputs.'
  }
10. Return ONLY valid JSON matching the schema.`;

  let lastValidationError: string | undefined;

  for (let attempt = 0; attempt < 2; attempt++) {
    const attemptPrompt = lastValidationError
      ? `${prompt}\n\nPREVIOUS OUTPUT FAILED SCHEMA VALIDATION — FIX THIS ISSUE:\n${lastValidationError}`
      : prompt;

    const response = await withGeminiRetry(
      'AdaptivePractice.evaluateWrittenResponse',
      () =>
        ai.models.generateContent({
          model,
          contents: attemptPrompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: WRITTEN_EVAL_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          },
        })
    );

    const raw = safeJsonParse<unknown>(
      response.text,
      'AdaptivePractice.evaluateWrittenResponse'
    );
    const parsedRes = WrittenEvaluationSchema.safeParse(raw);
    if (!parsedRes.success) {
      lastValidationError = parsedRes.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      continue;
    }

    const parsed = parsedRes.data;
    const clampedScore = Math.max(0, Math.min(100, Math.round(parsed.scorePercent)));
    const passed = parsed.outcome === 'correct' && clampedScore >= 75;

    const feedbackSummary = params.isUnexecutedCodeAdvisory
      ? `${parsed.feedbackSummary}${
          parsed.feedbackSummary.toLowerCase().includes('not executed')
            ? ''
            : ' (AI advisory review — code was not executed in a runtime.)'
        }`
      : parsed.feedbackSummary;

    return {
      outcome: parsed.outcome,
      scorePercent: clampedScore,
      passed,
      verificationMethod: params.isUnexecutedCodeAdvisory
        ? 'ai_advisory_unexecuted'
        : 'ai_rubric',
      feedbackSummary,
      criterionResults: parsed.criterionResults.map((c) => ({
        ...c,
        scorePercent: Math.max(0, Math.min(100, Math.round(c.scorePercent))),
      })),
      reasoningGaps: parsed.reasoningGaps,
      detectedMisconceptions: parsed.detectedMisconceptions,
      suggestedNextSteps: parsed.suggestedNextSteps,
      explanation: params.exercise.explanation,
      referenceSolution: params.exercise.referenceSolution,
      ...(parsed.uncertaintyNote ? { uncertaintyNote: parsed.uncertaintyNote } : {}),
      evaluatedAt: nowIso,
    };
  }

  throw new GeminiServiceError(
    `Practice answer evaluation returned invalid schema: ${lastValidationError ?? 'invalid structure'}`,
    502,
    'PRACTICE_EVALUATION_INVALID'
  );
}
