import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  AssessmentBlueprint,
  AssessmentItemFull,
  AssessmentItemSlotPlan,
  LabLanguage,
  PracticeExerciseHint,
} from '../../../shared/types';
import {
  computeExerciseFingerprint,
  inferPreferredCodeLanguage,
  isPracticeExerciseDistinctFromRecent,
  isPracticeExerciseNovelForTransfer,
} from '../../adaptive/practiceSelector';
import {
  GeminiServiceError,
  getGeminiClient,
  safeJsonParse,
  withGeminiRetry,
} from '../client';
import { getModelForRole } from '../modelConfig';
import type { PracticeGeminiClientLike } from './adaptivePracticeService';

const VALID_LAB_LANGUAGES = new Set<LabLanguage>([
  'javascript',
  'typescript',
  'python',
  'go',
  'csharp',
]);

const GeneratedAssessmentItemSchema = z.object({
  slotIndex: z.number().int().min(0),
  title: z.string().trim().min(5).max(160),
  prompt: z.string().trim().min(18).max(2400),
  scenarioContext: z.string().trim().max(1500).optional(),
  instructions: z.array(z.string().trim().min(4).max(320)).min(1).max(6),
  referenceMaterial: z.string().trim().max(1500).optional(),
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
  starterCode: z.string().max(4000).optional(),
  codeLanguage: z
    .enum(['javascript', 'typescript', 'python', 'go', 'csharp'])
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
        prompt: z.string().trim().min(6).max(400),
        guidance: z.string().trim().min(8).max(700),
      })
    )
    .max(3)
    .optional(),
  referenceSolution: z.string().trim().min(8).max(3500),
  explanation: z.string().trim().min(15).max(2200),
});

const GeneratedAssessmentBatchSchema = z.object({
  items: z.array(GeneratedAssessmentItemSchema).min(1).max(12),
});

const ASSESSMENT_BATCH_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          slotIndex: { type: Type.INTEGER },
          title: { type: Type.STRING },
          prompt: { type: Type.STRING },
          scenarioContext: { type: Type.STRING },
          instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
          referenceMaterial: { type: Type.STRING },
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
          starterCode: { type: Type.STRING },
          codeLanguage: {
            type: Type.STRING,
            enum: ['javascript', 'typescript', 'python', 'go', 'csharp'],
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
          'slotIndex',
          'title',
          'prompt',
          'instructions',
          'estimatedMinutes',
          'expectedAnswer',
          'rubricCriteria',
          'partialCreditGuidance',
          'referenceSolution',
          'explanation',
        ],
      },
    },
  },
  required: ['items'],
};

function validateSingleItemSemantics(params: {
  raw: z.infer<typeof GeneratedAssessmentItemSchema>;
  slot: AssessmentItemSlotPlan;
  blueprint: AssessmentBlueprint;
  seenPrompts: string[];
  seenFingerprints: string[];
  lessonExcerptSummary: string;
}): { valid: boolean; reason?: string; fingerprint?: string } {
  const { raw, slot, blueprint, seenPrompts, seenFingerprints } = params;
  const format = slot.format;

  // Non-programming safeguard
  if (
    !blueprint.isProgrammingDomain &&
    (format === 'code_writing' || format === 'debugging')
  ) {
    return {
      valid: false,
      reason: `Slot ${slot.index}: programming format "${format}" forbidden for non-programming subject "${blueprint.subject}".`,
    };
  }
  if (!blueprint.isProgrammingDomain && (raw.starterCode || raw.sandboxTestCode)) {
    return {
      valid: false,
      reason: `Slot ${slot.index}: non-programming subject "${blueprint.subject}" must not include starterCode or sandboxTestCode.`,
    };
  }

  // Objective coherence
  if (format === 'multiple_choice' || format === 'multiple_select') {
    if (!raw.options || raw.options.length < 3) {
      return {
        valid: false,
        reason: `Slot ${slot.index} (${format}) must provide at least 3 distinct options.`,
      };
    }
    const optionIds = new Set(raw.options.map((o) => o.id));
    if (optionIds.size !== raw.options.length) {
      return {
        valid: false,
        reason: `Slot ${slot.index} (${format}) contains duplicate option IDs.`,
      };
    }
    const correctIds = raw.correctOptionIds ?? [];
    if (correctIds.length === 0) {
      return {
        valid: false,
        reason: `Slot ${slot.index} (${format}) must specify at least one correctOptionId.`,
      };
    }
    if (format === 'multiple_choice' && correctIds.length !== 1) {
      return {
        valid: false,
        reason: `Slot ${slot.index} (multiple_choice) must specify exactly 1 correctOptionId.`,
      };
    }
    for (const cid of correctIds) {
      if (!optionIds.has(cid)) {
        return {
          valid: false,
          reason: `Slot ${slot.index}: correctOptionId "${cid}" does not match any option ID.`,
        };
      }
    }
  }

  // Numerical coherence
  if (format === 'numerical') {
    if (
      typeof raw.expectedNumericValue !== 'number' ||
      !Number.isFinite(raw.expectedNumericValue)
    ) {
      return {
        valid: false,
        reason: `Slot ${slot.index} (numerical) must specify a finite expectedNumericValue.`,
      };
    }
  }

  // Repetition & fingerprint detection
  const modeForFingerprint =
    blueprint.assessmentType === 'transfer'
      ? 'transfer'
      : blueprint.assessmentType === 'retention'
        ? 'retention'
        : 'application';

  const fingerprint = computeExerciseFingerprint({
    format,
    mode: modeForFingerprint,
    title: raw.title,
    prompt: raw.prompt,
  });

  if (
    !isPracticeExerciseDistinctFromRecent({
      candidatePrompt: raw.prompt,
      candidateFingerprint: fingerprint,
      recentPrompts: seenPrompts,
      recentFingerprints: seenFingerprints,
      maxOverlapRatio: 0.78,
    })
  ) {
    return {
      valid: false,
      reason: `Slot ${slot.index} duplicates or closely mirrors another assessment item or recent prompt.`,
    };
  }

  // Transfer novelty enforcement
  if (slot.requiresTransferNovelty) {
    if (
      !isPracticeExerciseNovelForTransfer({
        candidatePrompt: raw.prompt,
        candidateScenario: raw.scenarioContext,
        lessonTitle: blueprint.scopeSummary,
        lessonExcerptText: params.lessonExcerptSummary,
        recentPrompts: seenPrompts,
      })
    ) {
      return {
        valid: false,
        reason: `Slot ${slot.index} requires transfer novelty in a genuinely distinct scenario/context.`,
      };
    }
  }

  return { valid: true, fingerprint };
}

function buildAssessmentGenerationPrompt(params: {
  blueprint: AssessmentBlueprint;
  slots: AssessmentItemSlotPlan[];
  recentPrompts: string[];
  avoidedFingerprints: string[];
  retryReason?: string;
}): string {
  const { blueprint, slots } = params;
  const preferredCodeLang = blueprint.isProgrammingDomain
    ? inferPreferredCodeLanguage(blueprint.subject)
    : null;

  const slotDescriptions = slots
    .map((s) =>
      JSON.stringify({
        slotIndex: s.index,
        sectionTitle: s.sectionTitle,
        competencyCode: s.competencyCode,
        competencyTitle: s.competencyTitle,
        objectiveText: s.objectiveText,
        format: s.format,
        difficulty: s.difficulty,
        requiresTransferNovelty: s.requiresTransferNovelty,
        targetMisconceptionLabels: s.targetMisconceptionLabels,
        selectionRationale: s.selectionRationale,
      })
    )
    .join('\n');

  return [
    `Generate ${slots.length} structured assessment items for a "${blueprint.assessmentType}" assessment in SkillForge AI.`,
    `Subject: ${blueprint.subject} (instructionalFormat: ${blueprint.instructionalFormat}, isProgrammingDomain: ${blueprint.isProgrammingDomain}).`,
    `Assessment Title: ${blueprint.title}`,
    `Purpose: ${blueprint.purpose}`,
    `Hints Permitted: ${blueprint.conditions.hintsPermitted}`,
    `Reference Materials Permitted: ${blueprint.conditions.referenceMaterialsPermitted}`,
    preferredCodeLang
      ? `Preferred code language for code_writing/debugging items: ${preferredCodeLang}.`
      : 'Non-programming domain: NEVER include starterCode, codeLanguage, or sandboxTestCode.',
    '',
    'REQUIRED SLOTS (you MUST generate exactly one item per slotIndex matching the exact format, difficulty, competency, and objective):',
    slotDescriptions,
    '',
    'STRICT FORMAT RULES:',
    '- multiple_choice: include 4 distinct options (ids A, B, C, D) and exactly 1 correctOptionId matching an option id.',
    '- multiple_select: include 4-5 distinct options (ids A..E) and 2+ correctOptionIds matching option ids.',
    '- numerical: include finite expectedNumericValue, numericTolerance (>= 0), and optional numericUnit.',
    '- code_writing / debugging (programming subjects only): include realistic multi-line starterCode (with newline characters) and codeLanguage. Only include sandboxTestCode for javascript, typescript, or python.',
    '- written / mathematical_derivation / scenario / error_identification / architecture_decision / configuration_analysis / practical_task: include clear rubricCriteria (2-4 criteria whose weights sum near 100), expectedAnswer, partialCreditGuidance, referenceSolution, and explanation.',
    '- For slots with requiresTransferNovelty=true: set the problem in an unfamiliar domain/scenario distinct from textbook defaults and explain the novelty in noveltyNote.',
    '- Every item MUST be distinct from every other item in this assessment and from the recent prompts below.',
    params.recentPrompts.length > 0
      ? `Recent prompts to avoid repeating:\n- ${params.recentPrompts.slice(0, 6).join('\n- ')}`
      : '',
    params.retryReason
      ? `PREVIOUS ATTEMPT FAILED VALIDATION — FIX THIS EXACT ISSUE: ${params.retryReason}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Generates validated AssessmentItemFull records for every slot in an assessment blueprint
 * using server-side Gemini structured JSON output + Zod + semantic validation + bounded retry.
 */
export async function generateAdaptiveAssessmentItems(params: {
  blueprint: AssessmentBlueprint;
  slots: AssessmentItemSlotPlan[];
  recentPrompts: string[];
  avoidedFingerprints: string[];
  lessonExcerptSummary?: string;
  client?: PracticeGeminiClientLike;
  nowIso?: string;
}): Promise<AssessmentItemFull[]> {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const model = getModelForRole('assessment');
  const ai = params.client ?? (getGeminiClient() as unknown as PracticeGeminiClientLike);
  const maxAttempts = 2;
  let lastErrorReason = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const prompt = buildAssessmentGenerationPrompt({
      blueprint: params.blueprint,
      slots: params.slots,
      recentPrompts: params.recentPrompts,
      avoidedFingerprints: params.avoidedFingerprints,
      retryReason: attempt > 1 ? lastErrorReason : undefined,
    });

    const response = await withGeminiRetry(
      `AdaptiveAssessmentItems(attempt ${attempt})`,
      () =>
        ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            systemInstruction:
              'You are a rigorous subject-matter assessment author. Produce unambiguous, domain-authentic assessment items with clear scoring rubrics, accurate answer keys, and zero contradictions. Never leak answers inside prompts or instructions.',
            responseMimeType: 'application/json',
            responseSchema: ASSESSMENT_BATCH_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          },
        })
    );

    let rawJson: unknown;
    try {
      rawJson = safeJsonParse(response.text ?? '', 'AdaptiveAssessmentItems');
    } catch (err) {
      lastErrorReason =
        err instanceof Error ? err.message : 'Invalid JSON response from Gemini.';
      continue;
    }

    const parsed = GeneratedAssessmentBatchSchema.safeParse(rawJson);
    if (!parsed.success) {
      lastErrorReason = parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      continue;
    }

    const bySlotIndex = new Map(
      parsed.data.items.map((item) => [item.slotIndex, item])
    );

    if (parsed.data.items.length < params.slots.length) {
      lastErrorReason = `Expected ${params.slots.length} assessment items, received ${parsed.data.items.length}.`;
      continue;
    }

    const builtItems: AssessmentItemFull[] = [];
    const seenPrompts = [...params.recentPrompts];
    const seenFingerprints = [...params.avoidedFingerprints];
    let batchFailureReason: string | null = null;

    for (const slot of params.slots) {
      const raw = bySlotIndex.get(slot.index) ?? parsed.data.items[slot.index];
      if (!raw) {
        batchFailureReason = `Missing generated item for slotIndex ${slot.index}.`;
        break;
      }

      const check = validateSingleItemSemantics({
        raw,
        slot,
        blueprint: params.blueprint,
        seenPrompts,
        seenFingerprints,
        lessonExcerptSummary: params.lessonExcerptSummary ?? '',
      });
      if (!check.valid || !check.fingerprint) {
        batchFailureReason = check.reason ?? `Slot ${slot.index} failed semantic validation.`;
        break;
      }

      seenPrompts.push(raw.prompt);
      seenFingerprints.push(check.fingerprint);

      const normalizedCodeLang =
        params.blueprint.isProgrammingDomain &&
        (slot.format === 'code_writing' || slot.format === 'debugging')
          ? raw.codeLanguage && VALID_LAB_LANGUAGES.has(raw.codeLanguage)
            ? raw.codeLanguage
            : inferPreferredCodeLanguage(params.blueprint.subject)
          : undefined;

      const normalizedHints: PracticeExerciseHint[] | undefined =
        params.blueprint.conditions.hintsPermitted && raw.hints && raw.hints.length > 0
          ? [...raw.hints]
              .sort((a, b) => a.level - b.level)
              .map((h) => ({
                level: h.level,
                assistanceLevel:
                  h.level === 1 ? 'small_hint' : 'substantial_assistance',
                prompt: h.prompt,
                guidance: h.guidance,
              }))
          : undefined;

      builtItems.push({
        id: `aitem-${Date.now().toString(36)}-${slot.index + 1}-${Math.random().toString(36).slice(2, 6)}`,
        index: slot.index,
        sectionId: slot.sectionId,
        sectionTitle: slot.sectionTitle,
        competencyId: slot.competencyId,
        competencyCode: slot.competencyCode,
        competencyTitle: slot.competencyTitle,
        objectiveId: slot.objectiveId,
        objectiveText: slot.objectiveText,
        format: slot.format,
        difficulty: slot.difficulty,
        weight: slot.weight,
        title: raw.title,
        prompt: raw.prompt,
        ...(raw.scenarioContext ? { scenarioContext: raw.scenarioContext } : {}),
        instructions: raw.instructions,
        ...(params.blueprint.conditions.referenceMaterialsPermitted &&
        raw.referenceMaterial
          ? { referenceMaterial: raw.referenceMaterial }
          : {}),
        estimatedMinutes: raw.estimatedMinutes,
        selectionRationale: slot.selectionRationale,
        patternFingerprint: check.fingerprint,
        ...(raw.noveltyNote ? { noveltyNote: raw.noveltyNote } : {}),
        requiresTransferNovelty: slot.requiresTransferNovelty,
        ...(raw.options ? { options: raw.options } : {}),
        ...(raw.numericUnit ? { numericUnit: raw.numericUnit } : {}),
        ...(params.blueprint.isProgrammingDomain && raw.starterCode !== undefined
          ? { starterCode: raw.starterCode }
          : {}),
        ...(normalizedCodeLang ? { codeLanguage: normalizedCodeLang } : {}),
        ...(normalizedHints ? { hints: normalizedHints } : {}),
        ...(raw.correctOptionIds ? { correctOptionIds: raw.correctOptionIds } : {}),
        ...(typeof raw.expectedNumericValue === 'number'
          ? { expectedNumericValue: raw.expectedNumericValue }
          : {}),
        ...(typeof raw.numericTolerance === 'number'
          ? { numericTolerance: raw.numericTolerance }
          : {}),
        expectedAnswer: raw.expectedAnswer,
        rubricCriteria: raw.rubricCriteria,
        partialCreditGuidance: raw.partialCreditGuidance,
        referenceSolution: raw.referenceSolution,
        explanation: raw.explanation,
        ...(params.blueprint.isProgrammingDomain && raw.sandboxTestCode
          ? { sandboxTestCode: raw.sandboxTestCode }
          : {}),
        generatedByModel: model,
        generatedAt: nowIso,
      });
    }

    if (!batchFailureReason && builtItems.length === params.slots.length) {
      return builtItems;
    }
    lastErrorReason = batchFailureReason ?? 'Unknown assessment item validation failure.';
  }

  throw new GeminiServiceError(
    `Failed to generate valid adaptive assessment items after ${maxAttempts} attempts: ${lastErrorReason}`,
    502,
    'ASSESSMENT_GENERATION_INVALID'
  );
}
