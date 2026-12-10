import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  Competency,
  KnowledgeGap,
  LabLanguage,
  LearningPath,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeExerciseFormat,
  PracticeExerciseFull,
  PracticeExerciseHint,
  RetentionRevisionSessionMode,
  RetentionRevisionSlot,
  ReviewFormat,
  ReviewPrompt,
  ReviewSchedule,
  SubjectAdapter,
} from '../../../shared/types';
import {
  computeExerciseFingerprint,
  inferPreferredCodeLanguage,
} from '../../adaptive/practiceSelector';
import { resolveSubjectAdapter } from '../../adaptive/retentionEngine';
import {
  GeminiServiceError,
  getGeminiClient,
  safeJsonParse,
  withGeminiRetry,
} from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation } from '../validation';
import type { PracticeGeminiClientLike } from './adaptivePracticeService';

const LegacyReviewPromptSchema = z.object({
  prompt: z.string().trim().min(10).max(2000),
  scenarioContext: z.string().trim().max(1500).optional().default(''),
  expectedCriteria: z.array(z.string().trim().min(3).max(400)).min(1).max(6),
  rubric: z.string().trim().min(5).max(1200),
  antiParrotNote: z.string().trim().min(5).max(600),
});

const LegacyReviewGradeSchema = z.object({
  scorePercent: z.number().finite().min(0).max(100),
  passed: z.boolean(),
  feedback: z.string().trim().min(5).max(2000),
  criteriaMet: z.array(z.string().trim().min(1).max(400)).max(8),
  criteriaMissed: z.array(z.string().trim().min(1).max(400)).max(8),
  conceptualScore: z.number().finite().min(0).max(100),
  retentionScore: z.number().finite().min(0).max(100),
  transferScore: z.number().finite().min(0).max(100),
  reasoningScore: z.number().finite().min(0).max(100),
});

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

const VALID_LAB_LANGUAGES = new Set<LabLanguage>([
  'javascript',
  'typescript',
  'python',
  'go',
  'csharp',
]);

const GeneratedRetentionItemSchema = z.object({
  slotIndex: z.number().int().min(0),
  title: z.string().trim().min(5).max(160),
  prompt: z.string().trim().min(18).max(2400),
  scenarioContext: z.string().trim().max(1500).optional(),
  instructions: z.array(z.string().trim().min(4).max(320)).min(1).max(6),
  estimatedMinutes: z.number().int().min(2).max(30),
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
  partialCreditGuidance: z.string().trim().min(6).max(800),
  hints: z
    .array(
      z.object({
        level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        prompt: z.string().trim().min(6).max(400),
        guidance: z.string().trim().min(8).max(700),
      })
    )
    .min(2)
    .max(3),
  referenceSolution: z.string().trim().min(8).max(3500),
  explanation: z.string().trim().min(12).max(2200),
});

const GeneratedRetentionBatchSchema = z.object({
  items: z.array(GeneratedRetentionItemSchema).min(1).max(6),
});

function validateRetentionItemDomainFit(
  raw: z.infer<typeof GeneratedRetentionItemSchema>,
  slot: RetentionRevisionSlot,
  adapter: SubjectAdapter
): string | null {
  if (
    !adapter.isProgrammingDomain &&
    (slot.format === 'code_writing' || slot.format === 'debugging')
  ) {
    return `Format ${slot.format} is invalid for non-programming subject "${adapter.label}".`;
  }
  if (
    slot.format === 'multiple_choice' ||
    slot.format === 'multiple_select'
  ) {
    const opts = raw.options ?? [];
    const correct = raw.correctOptionIds ?? [];
    if (opts.length < 3 || correct.length === 0) {
      return `Objective format ${slot.format} requires >= 3 options and >= 1 correctOptionId.`;
    }
    const optSet = new Set(opts.map((o) => o.id));
    if (correct.some((id) => !optSet.has(id))) {
      return 'correctOptionIds must reference defined option IDs.';
    }
    if (slot.format === 'multiple_choice' && correct.length !== 1) {
      return 'multiple_choice requires exactly 1 correctOptionId.';
    }
  }
  if (
    slot.format === 'numerical' &&
    typeof raw.expectedNumericValue !== 'number'
  ) {
    return 'numerical format requires a finite expectedNumericValue.';
  }
  if (slot.format === 'code_writing' || slot.format === 'debugging') {
    if (!raw.starterCode || !raw.sandboxTestCode) {
      return 'Programming retrieval item requires starterCode and sandboxTestCode.';
    }
  }
  return null;
}

/**
 * Generates a subject-appropriate anti-parrot spaced repetition prompt tailored to the
 * competency, learning path, Phase 4.0 knowledge state, active misconceptions, and prior history.
 */
export async function generateRetentionPrompt(params: {
  schedule: ReviewSchedule;
  competency: Competency;
  learningPath?: LearningPath;
  format?: ReviewFormat;
  recentPrompts?: string[];
  knowledgeNode?: PersistedKnowledgeNode;
  activeMisconceptions?: PersistedMisconceptionRecord[];
  openGaps?: KnowledgeGap[];
  client?: PracticeGeminiClientLike;
}): Promise<ReviewPrompt> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('assessment');
  const targetFormat: ReviewFormat =
    params.format ?? params.schedule.preferredFormat ?? 'quick_recall';

  const subject = params.learningPath?.subject ?? 'General Study';
  const adapter = resolveSubjectAdapter(subject, params.learningPath?.title);
  const moduleContext = params.learningPath?.milestones
    .flatMap((ms) => ms.modules)
    .find((m) => m.id === params.schedule.moduleId);

  const systemInstruction = `You are the SkillForge Long-Term Retention & Retrieval Engine.
Design ONE subject-appropriate ${
    targetFormat === 'applied_scenario'
      ? 'applied retrieval scenario question'
      : 'concise active-recall diagnostic prompt'
  } for "${adapter.label}".

Subject Guidance: Preferred practice modes: ${adapter.preferredPracticeModes.join(', ')} (hint style: ${adapter.hintLadderStyle})
${
  !adapter.isProgrammingDomain
    ? 'Do NOT assume this is software engineering or include programming code unless the subject explicitly requires code.'
    : ''
}

Critical Instructional Rules:
1. NEVER copy phrasing verbatim from textbook definitions or prior prompts. Vary the scenario, failure mode, constraints, or context so repeated recall tests transfer rather than memorized phrasing.
2. Require concrete mechanisms, invariants, reasoning, or domain-accurate derivations—do not accept vague buzzwords.
3. Keep quick_recall solvable in ~2–3 minutes; keep applied_scenario solvable in ~4–6 minutes.
4. Provide 3 specific expectedCriteria and an unambiguous grading rubric.`;

  const misconceptionBlock =
    params.activeMisconceptions && params.activeMisconceptions.length > 0
      ? `Active Misconceptions to Probe:\n- ${params.activeMisconceptions
          .slice(0, 3)
          .map((m) => `${m.label}: ${m.description}`)
          .join('\n- ')}`
      : '';
  const gapBlock =
    params.openGaps && params.openGaps.length > 0
      ? `Open Knowledge Gaps:\n- ${params.openGaps
          .slice(0, 3)
          .map((g) => `${g.topic}: ${g.description}`)
          .join('\n- ')}`
      : '';

  const prompt = `Subject: ${subject} (${adapter.label})
Competency: [${params.competency.code}] ${params.competency.title}
Description: ${params.competency.description}
Current Proficiency: ${params.knowledgeNode?.proficiency ?? params.competency.status} (Confidence: ${params.knowledgeNode?.confidenceScore ?? params.competency.confidenceScore}%, Freshness: ${params.knowledgeNode?.freshnessStatus ?? 'unknown'})
Module Context: ${moduleContext ? `${moduleContext.title} — ${moduleContext.rationale}` : 'General subject mastery'}
Format: ${targetFormat}
${misconceptionBlock}
${gapBlock}
${
  params.recentPrompts && params.recentPrompts.length > 0
    ? `Avoid repeating these previously asked prompts:\n- ${params.recentPrompts.slice(0, 3).join('\n- ')}`
    : ''
}`;

  const raw = await executeWithZodValidation({
    operationName: 'GenerateRetentionPrompt',
    schema: LegacyReviewPromptSchema,
    generate: (correctionHint) =>
      withGeminiRetry('GenerateRetentionPrompt', () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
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
      ),
  });

  return {
    scheduleId: params.schedule.id,
    competencyId: params.competency.id,
    competencyCode: params.competency.code,
    competencyTitle: params.competency.title,
    format: targetFormat,
    prompt: raw.prompt,
    scenarioContext: raw.scenarioContext || undefined,
    expectedCriteria: raw.expectedCriteria.slice(0, 5),
    rubric: raw.rubric,
    antiParrotNote: raw.antiParrotNote,
  };
}

/**
 * Evaluates a learner's single-schedule retention response with strict anti-inflation controls.
 * Empty or buzzword-only responses are rejected deterministically.
 */
export async function evaluateRetentionAttempt(params: {
  competency: Competency;
  format: ReviewFormat;
  prompt: string;
  expectedCriteria: string[];
  rubric: string;
  learnerAnswer: string;
  client?: PracticeGeminiClientLike;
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

  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('assessment');

  const systemInstruction = `You are the SkillForge Retention Verification Grader.
Grade fairly and honestly based ONLY on what the learner wrote.

Grading & Fairness Rules:
1. Empty, evasive, or buzzword-only answers without concrete mechanism: score <= 25, passed = false.
2. Parroted vague generalities that miss the scenario constraint or invariant: score <= 45, passed = false.
3. Accept valid OS, shell, and language equivalents (e.g., PowerShell \`ni\`/\`New-Item\` vs Bash \`touch\`, valid alternative idioms) and realistic placeholders (e.g., \`<url>\`, \`<your-username>\`). Never penalize valid platform commands as typos.
4. Partial credit (46-69): passed = false; list exact missing criteria clearly.
5. Pass threshold is scorePercent >= 75 and passed = true when the learner satisfies the core expectedCriteria accurately.
6. Write feedback directly to the learner in supportive 2nd-person ("You...").
7. Score 4 sub-dimensions independently (0..100): conceptualScore, retentionScore, transferScore, reasoningScore.`;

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

  const raw = await executeWithZodValidation({
    operationName: 'EvaluateRetentionAttempt',
    schema: LegacyReviewGradeSchema,
    generate: (correctionHint) =>
      withGeminiRetry('EvaluateRetentionAttempt', () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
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
      ),
  });

  const clamp = (n: number) =>
    Math.max(0, Math.min(100, Math.round(Number.isFinite(n) ? n : 0)));
  const scorePercent = clamp(raw.scorePercent);
  const passed = Boolean(raw.passed) && scorePercent >= 75;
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

/**
 * Generates a cohesive batch of subject-appropriate retrieval exercises for a
 * spaced-practice, overdue-review, or interleaved-revision session using structured
 * Gemini output + Zod validation.
 */
export async function generateRetentionRevisionItems(params: {
  learningPath: LearningPath;
  workflowMode: RetentionRevisionSessionMode;
  slots: RetentionRevisionSlot[];
  competencies: Competency[];
  recentFingerprints?: string[];
  client?: PracticeGeminiClientLike;
}): Promise<{
  slots: RetentionRevisionSlot[];
  fingerprints: string[];
}> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('assessment');
  const adapter = resolveSubjectAdapter(
    params.learningPath.subject,
    params.learningPath.title
  );
  const compMap = new Map(params.competencies.map((c) => [c.id, c]));
  const inferredLang = inferPreferredCodeLanguage(
    `${params.learningPath.subject} ${params.learningPath.title}`
  );

  const slotSpecs = params.slots.map((slot) => {
    const comp = compMap.get(slot.competencyId);
    return {
      slotIndex: slot.slotIndex,
      competencyId: slot.competencyId,
      competencyCode: slot.competencyCode,
      competencyTitle: slot.competencyTitle,
      competencyDescription: comp?.description ?? slot.competencyTitle,
      moduleTitle: slot.moduleTitle ?? 'Core Curriculum',
      format: slot.format,
      difficulty: slot.difficulty,
      retrievalFocus: slot.retrievalFocus,
      targetGapTopic: slot.targetGapTopic ?? null,
      targetMisconceptionLabel: slot.targetMisconceptionLabel ?? null,
    };
  });

  const systemInstruction = `You are the SkillForge Long-Term Retention & Interleaved Retrieval Generator.
Generate ${params.slots.length} distinct, subject-appropriate ordinary revision exercise(s) for "${params.learningPath.subject}" (${adapter.label}).

Workflow Mode: ${params.workflowMode}
Subject Pedagogical Focus: Preferred practice modes: ${adapter.preferredPracticeModes.join(', ')} (hint style: ${adapter.hintLadderStyle})
${
  !adapter.isProgrammingDomain
    ? 'NON-PROGRAMMING SUBJECT: NEVER produce code_writing, debugging, or software code examples unless explicitly required by the discipline.'
    : `Programming Domain: For code_writing or debugging slots, provide runnable starterCode and Node/language assertion sandboxTestCode (preferred language: ${inferredLang}).`
}

STRICT REQUIREMENTS PER SLOT:
1. Return EXACTLY ${params.slots.length} items matching each slotIndex and format requested.
2. Each item tests genuine retrieval/discrimination—NEVER copy textbook phrasing verbatim or make options trivially guessable.
3. For interleaved_mix slots, frame an unfamiliar or contrasting context so the learner must distinguish concepts rather than relying on module priming.
4. For misconception_guard slots, design a distractor or failure scenario specifically exposing the noted targetMisconceptionLabel or targetGapTopic.
5. For multiple_choice: provide 4 options (A,B,C,D) with exactly 1 correctOptionId. For multiple_select: 4-5 options with >= 2 correctOptionIds.
6. For numerical: include finite expectedNumericValue, numericTolerance, and numericUnit.
7. Include 2-3 progressive hints (never revealing full final answer in hint 1), expectedAnswer, rubricCriteria summing reasonably, referenceSolution, and thorough explanation.
8. For scenario, error_identification, or configuration_analysis slots that inspect code or config, put the full snippet inside scenarioContext (do NOT leave the prompt referring to unseen starter code).`;

  const basePrompt = `Learning Path: ${params.learningPath.title}
Subject: ${params.learningPath.subject}
Workflow Mode: ${params.workflowMode}
Recent Fingerprints To Avoid Repeating:
${(params.recentFingerprints ?? []).slice(0, 8).join('\n') || 'None'}

REQUIRED SLOTS (produce one JSON item per line below):
${slotSpecs.map((s) => JSON.stringify(s)).join('\n')}`;

  let lastValidationIssue = '';
  const maxAttempts = 2;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const prompt =
      attempt === 1
        ? basePrompt
        : `${basePrompt}\n\nPREVIOUS ATTEMPT REJECTED: ${lastValidationIssue}. Correct every slot strictly.`;

    const response = await withGeminiRetry(
      `GenerateRetentionRevisionItems_${attempt}`,
      () =>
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
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      slotIndex: { type: Type.INTEGER },
                      title: { type: Type.STRING },
                      prompt: { type: Type.STRING },
                      scenarioContext: { type: Type.STRING },
                      instructions: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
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
                      correctOptionIds: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      expectedNumericValue: { type: Type.NUMBER },
                      numericTolerance: { type: Type.NUMBER },
                      numericUnit: { type: Type.STRING },
                      starterCode: { type: Type.STRING },
                      codeLanguage: { type: Type.STRING },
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
                          required: [
                            'id',
                            'description',
                            'weight',
                            'requiredForFullCredit',
                          ],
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
                      'hints',
                      'referenceSolution',
                      'explanation',
                    ],
                  },
                },
              },
              required: ['items'],
            },
          },
        })
    );

    const parsedJson = safeJsonParse<unknown>(
      response.text,
      'generateRetentionRevisionItems'
    );
    const zodResult = GeneratedRetentionBatchSchema.safeParse(parsedJson);
    if (!zodResult.success) {
      lastValidationIssue = zodResult.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      continue;
    }

    const bySlotIndex = new Map(
      zodResult.data.items.map((item) => [item.slotIndex, item])
    );

    let domainIssue: string | null = null;
    const populatedSlots: RetentionRevisionSlot[] = [];
    const newFingerprints: string[] = [...(params.recentFingerprints ?? [])];

    for (const slot of params.slots) {
      const raw =
        bySlotIndex.get(slot.slotIndex) ?? zodResult.data.items[slot.slotIndex];
      if (!raw) {
        domainIssue = `Missing generated item for slotIndex ${slot.slotIndex}.`;
        break;
      }

      const check = validateRetentionItemDomainFit(raw, slot, adapter);
      if (check) {
        domainIssue = `Slot ${slot.slotIndex}: ${check}`;
        break;
      }

      const safeLang: LabLanguage | undefined =
        slot.format === 'code_writing' || slot.format === 'debugging'
          ? VALID_LAB_LANGUAGES.has(raw.codeLanguage as LabLanguage)
            ? (raw.codeLanguage as LabLanguage)
            : inferredLang
          : undefined;

      const fingerprint = computeExerciseFingerprint({
        format: slot.format,
        mode: 'retention',
        title: raw.title,
        prompt: raw.prompt,
      });
      if (!newFingerprints.includes(fingerprint)) {
        newFingerprints.unshift(fingerprint);
      }

      const hints: PracticeExerciseHint[] = raw.hints.map((h, hIdx) => {
        const level = Math.min(3, Math.max(1, h.level || hIdx + 1)) as 1 | 2 | 3;
        return {
          level,
          assistanceLevel: level === 1 ? 'small_hint' : 'substantial_assistance',
          prompt: h.prompt,
          guidance: h.guidance,
        };
      });

      const selectionRationale = `${params.workflowMode.replace(/_/g, ' ')} retrieval (${slot.retrievalFocus.replace(/_/g, ' ')}) for [${slot.competencyCode}] ${slot.competencyTitle}.`;

      const isCodeExecSlot =
        slot.format === 'code_writing' || slot.format === 'debugging';
      const combinedScenarioContext =
        !isCodeExecSlot && raw.starterCode?.trim()
          ? [raw.scenarioContext?.trim(), raw.starterCode.trim()]
              .filter(Boolean)
              .join('\n\n')
          : raw.scenarioContext?.trim() || undefined;

      const exercise: PracticeExerciseFull = {
        id: `ret-ex-${Date.now()}-${slot.slotIndex}-${Math.random().toString(36).slice(2, 6)}`,
        mode: 'retention',
        difficulty: slot.difficulty,
        format: slot.format,
        title: raw.title,
        prompt: raw.prompt,
        ...(combinedScenarioContext
          ? { scenarioContext: combinedScenarioContext }
          : {}),
        instructions: raw.instructions,
        estimatedMinutes: raw.estimatedMinutes,
        targetCompetencyId: slot.competencyId,
        targetCompetencyCode: slot.competencyCode,
        targetCompetencyTitle: slot.competencyTitle,
        selectionRationale,
        ...(raw.noveltyNote ? { noveltyNote: raw.noveltyNote } : {}),
        ...(raw.options ? { options: raw.options } : {}),
        ...(raw.correctOptionIds ? { correctOptionIds: raw.correctOptionIds } : {}),
        ...(typeof raw.expectedNumericValue === 'number'
          ? { expectedNumericValue: raw.expectedNumericValue }
          : {}),
        ...(typeof raw.numericTolerance === 'number'
          ? { numericTolerance: raw.numericTolerance }
          : {}),
        ...(raw.numericUnit ? { numericUnit: raw.numericUnit } : {}),
        ...(isCodeExecSlot && raw.starterCode !== undefined
          ? { starterCode: raw.starterCode }
          : {}),
        ...(isCodeExecSlot && safeLang ? { codeLanguage: safeLang } : {}),
        ...(isCodeExecSlot && raw.sandboxTestCode
          ? { sandboxTestCode: raw.sandboxTestCode }
          : {}),
        expectedAnswer: raw.expectedAnswer,
        rubricCriteria: raw.rubricCriteria,
        partialCreditGuidance: raw.partialCreditGuidance,
        hints,
        referenceSolution: raw.referenceSolution,
        explanation: raw.explanation,
        patternFingerprint: fingerprint,
        generatedByModel: model,
        generatedAt: new Date().toISOString(),
      };

      populatedSlots.push({
        ...slot,
        exercise,
      });
    }

    if (domainIssue) {
      lastValidationIssue = domainIssue;
      continue;
    }

    return {
      slots: populatedSlots,
      fingerprints: newFingerprints.slice(0, 30),
    };
  }

  throw new GeminiServiceError(
    `Failed to generate valid domain-appropriate retention exercises after ${maxAttempts} attempts: ${lastValidationIssue}`,
    502
  );
}
