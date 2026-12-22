import { type GenerateContentConfig, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import {
  CHALLENGE_INTERACTION_TYPES,
  type ChallengeInteractionType,
  type Exercise,
  type LabLanguage,
  type Lesson,
  type LearningPath,
  type Module,
  type SimplifiedLessonVersion,
} from '../../../shared/types';
import {
  classifyLessonObjectiveForChallenge,
  interactionTypeToPracticeFormat,
  parseChallengeInteractionType,
  resolveChallengeInteractionType,
} from '../../../shared/challengeUtils';
import {
  extractAndNormalizeChallengeTask,
  repairStarterCode,
  validateGeneratedChallenge,
  validateStarterCodeSyntax,
} from '../../adaptive/challengeContract';
import { verifyExecutableCodeChallenge } from '../../adaptive/codeChallengeVerifier';
import {
  isCliCommandLesson,
  isGenericPlaceholderExercise,
  isSetupConfirmationLesson,
} from '../../adaptive/practiceSelector';
import { isNonProgrammingSubject } from './curriculumService';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { AIProviderError } from '../providers/errors';
import { getActiveAIProvider } from '../runtimeContext';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';

/**
 * Checks whether the active client/provider supports native web search grounding
 * before invoking `LessonDocsGrounding`, avoiding wasted slots and noisy
 * UNSUPPORTED_CAPABILITY errors on OpenAI-compatible/Anthropic/OpenRouter providers.
 */
export function supportsNativeWebSearchGrounding(
  client: GeminiClientLike,
  injectedClient?: GeminiClientLike
): boolean {
  const withCaps = client as GeminiClientLike & {
    capabilities?: { webSearchGrounding?: boolean };
  };
  if (typeof withCaps.capabilities?.webSearchGrounding === 'boolean') {
    return withCaps.capabilities.webSearchGrounding;
  }
  const activeAdapter = getActiveAIProvider();
  if (activeAdapter) {
    return Boolean(activeAdapter.getCapabilities().webSearchGrounding);
  }
  if (injectedClient) {
    return true;
  }
  return true;
}

function coerceStringArrayLoose(val: unknown): string[] {
  if (Array.isArray(val)) {
    return val
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }
  if (typeof val === 'string' && val.trim()) {
    return val
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*•]\s+/, '').trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeExerciseType(raw: unknown): 'guided' | 'independent' | 'debugging' | 'design' {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'debugging' || s === 'debug' || s === 'bugfix') return 'debugging';
  if (s === 'design' || s === 'architecture') return 'design';
  if (s === 'independent') return 'independent';
  return 'guided';
}

function preprocessEnrichedLesson(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };

  const commonMistakes = coerceStringArrayLoose(obj.commonMistakes);
  if (commonMistakes.length > 0) obj.commonMistakes = commonMistakes;

  const practicalApplications = coerceStringArrayLoose(obj.practicalApplications);
  if (practicalApplications.length > 0) obj.practicalApplications = practicalApplications;

  // Tolerate single `exercise` object drift as a 1-element `exercises` array
  const rawExercises = Array.isArray(obj.exercises)
    ? obj.exercises
    : obj.exercise && typeof obj.exercise === 'object'
      ? [obj.exercise]
      : [];

  const normalizedExercises = rawExercises.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    const ex = { ...(item as Record<string, unknown>) };

    // Strip explicit `null` values emitted by OpenAI-compatible models for unused optional fields
    for (const optKey of [
      'scenarioContext',
      'targetSignature',
      'expectedExamples',
      'sandboxTestCode',
      'referenceSolution',
      'explanation',
      'options',
      'correctOptionIds',
      'blanks',
      'conceptQuestions',
      'expectedNumericValue',
      'numericTolerance',
      'numericUnit',
      'calculationExpression',
      'roundingInstruction',
      'terminalPrompt',
      'acceptedCommands',
      'sequenceItems',
      'correctSequenceIds',
    ]) {
      if (ex[optKey] === null) {
        delete ex[optKey];
      }
    }

    // Normalize FastAPI TestClient example calls (`client.get("/items?q=abc")`)
    // into clean HTTP format (`GET /items?q=abc`) before validation.
    if (Array.isArray(ex.expectedExamples)) {
      ex.expectedExamples = ex.expectedExamples.map((rawEx) => {
        if (!rawEx || typeof rawEx !== 'object') return rawEx;
        const itemObj = { ...(rawEx as Record<string, unknown>) };
        if (typeof itemObj.input === 'string') {
          const clientCallMatch = itemObj.input
            .trim()
            .match(
              /^client\.(get|post|put|delete|patch)\(\s*["']([^"']+)["'](?:\s*,\s*json\s*=\s*(.+))?\s*\)$/i
            );
          if (clientCallMatch) {
            const method = clientCallMatch[1].toUpperCase();
            const reqPath = clientCallMatch[2];
            const jsonBody = clientCallMatch[3]?.trim();
            itemObj.input = jsonBody
              ? `${method} ${reqPath} with JSON ${jsonBody}`
              : `${method} ${reqPath}`;
          }
        }
        return itemObj;
      });
    }

    const rawTitle =
      typeof ex.title === 'string' && ex.title.trim()
        ? ex.title.trim()
        : typeof ex.name === 'string' && ex.name.trim()
          ? ex.name.trim()
          : typeof ex.heading === 'string' && ex.heading.trim()
            ? ex.heading.trim()
            : 'Lesson Challenge';
    ex.title = rawTitle;
    const rawTypeVal = typeof ex.type === 'string' ? ex.type : undefined;
    const rawExplicitInteraction =
      typeof ex.interactionType === 'string' && ex.interactionType.trim()
        ? ex.interactionType.trim()
        : typeof ex.responseFormat === 'string' && ex.responseFormat.trim()
          ? ex.responseFormat.trim()
          : undefined;
    const typeDerivedInteraction =
      !rawExplicitInteraction &&
      rawTypeVal &&
      !['guided', 'independent', 'design'].includes(rawTypeVal.trim().toLowerCase())
        ? parseChallengeInteractionType(rawTypeVal)
        : undefined;

    ex.type = normalizeExerciseType(ex.type);

    const rawPrompt =
      typeof ex.prompt === 'string' && ex.prompt.trim()
        ? ex.prompt.trim()
        : typeof ex.question === 'string' && ex.question.trim()
          ? ex.question.trim()
          : typeof ex.task === 'string' && ex.task.trim()
            ? ex.task.trim()
            : typeof ex.description === 'string' && ex.description.trim()
              ? ex.description.trim()
              : Array.isArray(ex.instructions)
                ? ex.instructions
                    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                    .join('\n')
                : '';
    if (rawPrompt) ex.prompt = rawPrompt;

    ex.starterCode = typeof ex.starterCode === 'string' ? ex.starterCode : '';
    ex.language = typeof ex.language === 'string' ? ex.language : '';

    // Normalize MCQ options from strings or alternate object keys
    if (Array.isArray(ex.options)) {
      const optionLetters = ['a', 'b', 'c', 'd', 'e', 'f'];
      const cleanOpts = ex.options
        .map((opt, idx) => {
          if (typeof opt === 'string' && opt.trim()) {
            return { id: optionLetters[idx] ?? `opt-${idx + 1}`, label: opt.trim() };
          }
          if (opt && typeof opt === 'object') {
            const o = opt as Record<string, unknown>;
            const id =
              typeof o.id === 'string' && o.id.trim()
                ? o.id.trim()
                : typeof o.key === 'string' && o.key.trim()
                  ? o.key.trim()
                  : optionLetters[idx] ?? `opt-${idx + 1}`;
            const label =
              typeof o.label === 'string' && o.label.trim()
                ? o.label.trim()
                : typeof o.text === 'string' && o.text.trim()
                  ? o.text.trim()
                  : typeof o.value === 'string' && o.value.trim()
                    ? o.value.trim()
                    : '';
            if (label) return { id, label };
          }
          return null;
        })
        .filter((v): v is { id: string; label: string } => v !== null);
      if (cleanOpts.length >= 2) {
        ex.options = cleanOpts;
      } else {
        delete ex.options;
      }
    }

    const rawCorrect = Array.isArray(ex.correctOptionIds)
      ? ex.correctOptionIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : typeof ex.correctOptionIds === 'string' && ex.correctOptionIds.trim()
        ? [ex.correctOptionIds.trim()]
        : typeof ex.correctOptionId === 'string' && ex.correctOptionId.trim()
          ? [ex.correctOptionId.trim()]
          : typeof ex.correctAnswer === 'string' && ex.correctAnswer.trim()
            ? [ex.correctAnswer.trim()]
            : typeof ex.answer === 'string' && ex.answer.trim()
              ? [ex.answer.trim()]
              : undefined;
    if (rawCorrect && rawCorrect.length > 0) {
      if (Array.isArray(ex.options)) {
        const opts = ex.options as Array<{ id: string; label: string }>;
        ex.correctOptionIds = rawCorrect.map((cid) => {
          const direct = opts.find((o) => o.id.toLowerCase() === cid.toLowerCase());
          if (direct) return direct.id;
          const byLabel = opts.find((o) => o.label.toLowerCase() === cid.toLowerCase());
          return byLabel ? byLabel.id : cid;
        });
      } else {
        ex.correctOptionIds = rawCorrect;
      }
    }

    if (Array.isArray(ex.sequenceItems)) {
      const cleanSeq = ex.sequenceItems
        .map((opt, idx) => {
          if (typeof opt === 'string' && opt.trim()) {
            return { id: `s${idx + 1}`, label: opt.trim() };
          }
          if (opt && typeof opt === 'object') {
            const o = opt as Record<string, unknown>;
            const id =
              typeof o.id === 'string' && o.id.trim() ? o.id.trim() : `s${idx + 1}`;
            const label =
              typeof o.label === 'string' && o.label.trim()
                ? o.label.trim()
                : typeof o.text === 'string' && o.text.trim()
                  ? o.text.trim()
                  : '';
            if (label) return { id, label };
          }
          return null;
        })
        .filter((v): v is { id: string; label: string } => v !== null);
      if (cleanSeq.length >= 2) {
        ex.sequenceItems = cleanSeq;
        if (!Array.isArray(ex.correctSequenceIds) || ex.correctSequenceIds.length === 0) {
          ex.correctSequenceIds = cleanSeq.map((s) => s.id);
        }
      } else {
        delete ex.sequenceItems;
      }
    }

    if (Array.isArray(ex.acceptedCommands)) {
      const cmds = ex.acceptedCommands
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim());
      if (cmds.length > 0) ex.acceptedCommands = cmds;
      else delete ex.acceptedCommands;
    } else if (typeof ex.acceptedCommands === 'string' && ex.acceptedCommands.trim()) {
      ex.acceptedCommands = [ex.acceptedCommands.trim()];
    }

    if (Array.isArray(ex.blanks)) {
      const cleanBlanks = ex.blanks
        .map((b, bIdx) => {
          if (!b || typeof b !== 'object') return null;
          const bo = b as Record<string, unknown>;
          const id =
            typeof bo.id === 'string' && bo.id.trim()
              ? bo.id.trim()
              : `b${bIdx + 1}`;
          const acceptedRaw = Array.isArray(bo.acceptedAnswers)
            ? bo.acceptedAnswers
            : typeof bo.acceptedAnswer === 'string'
              ? [bo.acceptedAnswer]
              : typeof bo.answer === 'string'
                ? [bo.answer]
                : [];
          const acceptedAnswers = acceptedRaw
            .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            .map((v) => v.trim());
          if (acceptedAnswers.length === 0) return null;
          return {
            id,
            ...(typeof bo.label === 'string' && bo.label.trim()
              ? { label: bo.label.trim() }
              : {}),
            ...(typeof bo.placeholder === 'string' && bo.placeholder.trim()
              ? { placeholder: bo.placeholder.trim() }
              : {}),
            acceptedAnswers,
            ...(typeof bo.caseSensitive === 'boolean'
              ? { caseSensitive: bo.caseSensitive }
              : {}),
          };
        })
        .filter((v): v is NonNullable<typeof v> => v !== null);
      if (cleanBlanks.length > 0) ex.blanks = cleanBlanks;
      else delete ex.blanks;
    }

    if (Array.isArray(ex.conceptQuestions)) {
      const optionLetters = ['a', 'b', 'c', 'd', 'e', 'f'];
      const cleanQuestions = ex.conceptQuestions
        .map((qItem, qIdx) => {
          if (!qItem || typeof qItem !== 'object') return null;
          const qo = qItem as Record<string, unknown>;
          const id =
            typeof qo.id === 'string' && qo.id.trim()
              ? qo.id.trim()
              : `q${qIdx + 1}`;
          const conceptTag =
            typeof qo.conceptTag === 'string' && qo.conceptTag.trim()
              ? qo.conceptTag.trim()
              : typeof qo.concept === 'string' && qo.concept.trim()
                ? qo.concept.trim()
                : `Concept ${qIdx + 1}`;
          const rawQType = String(qo.type ?? '')
            .trim()
            .toLowerCase()
            .replace(/[\s-]+/g, '_');
          const type: 'multiple_choice' | 'multiple_select' | 'fill_in_blank' =
            rawQType === 'multiple_select' || rawQType === 'multi_select' || rawQType === 'checkbox'
              ? 'multiple_select'
              : rawQType === 'fill_in_blank' ||
                  rawQType === 'fill_in' ||
                  rawQType === 'fill_in_the_blank' ||
                  rawQType === 'cloze'
                ? 'fill_in_blank'
                : 'multiple_choice';
          const prompt =
            typeof qo.prompt === 'string' && qo.prompt.trim()
              ? qo.prompt.trim()
              : typeof qo.question === 'string' && qo.question.trim()
                ? qo.question.trim()
                : '';
          const explanation =
            typeof qo.explanation === 'string' && qo.explanation.trim()
              ? qo.explanation.trim()
              : `Tests understanding of ${conceptTag}.`;
          if (!prompt) return null;

          if (type === 'fill_in_blank') {
            const rawBlanks = Array.isArray(qo.blanks) ? qo.blanks : [];
            const cleanBlanks = rawBlanks
              .map((b, bIdx) => {
                if (!b || typeof b !== 'object') return null;
                const bo = b as Record<string, unknown>;
                const bid =
                  typeof bo.id === 'string' && bo.id.trim()
                    ? bo.id.trim()
                    : `b${bIdx + 1}`;
                const acceptedRaw = Array.isArray(bo.acceptedAnswers)
                  ? bo.acceptedAnswers
                  : typeof bo.acceptedAnswer === 'string'
                    ? [bo.acceptedAnswer]
                    : typeof bo.answer === 'string'
                      ? [bo.answer]
                      : [];
                const acceptedAnswers = acceptedRaw
                  .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                  .map((v) => v.trim());
                if (acceptedAnswers.length === 0) return null;
                return {
                  id: bid,
                  ...(typeof bo.label === 'string' && bo.label.trim()
                    ? { label: bo.label.trim() }
                    : {}),
                  ...(typeof bo.placeholder === 'string' && bo.placeholder.trim()
                    ? { placeholder: bo.placeholder.trim() }
                    : {}),
                  acceptedAnswers,
                  ...(typeof bo.caseSensitive === 'boolean'
                    ? { caseSensitive: bo.caseSensitive }
                    : {}),
                };
              })
              .filter((v): v is NonNullable<typeof v> => v !== null);
            return {
              id,
              conceptTag,
              type,
              prompt,
              blanks: cleanBlanks,
              explanation,
            };
          }

          const rawOpts = Array.isArray(qo.options) ? qo.options : [];
          const cleanOpts = rawOpts
            .map((opt, oIdx) => {
              if (typeof opt === 'string' && opt.trim()) {
                return { id: optionLetters[oIdx] ?? `opt-${oIdx + 1}`, label: opt.trim() };
              }
              if (opt && typeof opt === 'object') {
                const oo = opt as Record<string, unknown>;
                const oid =
                  typeof oo.id === 'string' && oo.id.trim()
                    ? oo.id.trim()
                    : typeof oo.key === 'string' && oo.key.trim()
                      ? oo.key.trim()
                      : optionLetters[oIdx] ?? `opt-${oIdx + 1}`;
                const olabel =
                  typeof oo.label === 'string' && oo.label.trim()
                    ? oo.label.trim()
                    : typeof oo.text === 'string' && oo.text.trim()
                      ? oo.text.trim()
                      : typeof oo.value === 'string' && oo.value.trim()
                        ? oo.value.trim()
                        : '';
                if (olabel) return { id: oid, label: olabel };
              }
              return null;
            })
            .filter((v): v is { id: string; label: string } => v !== null);
          const rawCorr = Array.isArray(qo.correctOptionIds)
            ? qo.correctOptionIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : typeof qo.correctOptionId === 'string' && qo.correctOptionId.trim()
              ? [qo.correctOptionId.trim()]
              : typeof qo.correctAnswer === 'string' && qo.correctAnswer.trim()
                ? [qo.correctAnswer.trim()]
                : [];
          const correctOptionIds = rawCorr.map((cid) => {
            const byId = cleanOpts.find((o) => o.id.toLowerCase() === cid.trim().toLowerCase());
            if (byId) return byId.id;
            const byLabel = cleanOpts.find((o) => o.label.toLowerCase() === cid.trim().toLowerCase());
            return byLabel ? byLabel.id : cid.trim();
          });
          return {
            id,
            conceptTag,
            type,
            prompt,
            options: cleanOpts,
            correctOptionIds,
            explanation,
          };
        })
        .filter((v): v is NonNullable<typeof v> => v !== null);
      if (cleanQuestions.length > 0) ex.conceptQuestions = cleanQuestions;
      else delete ex.conceptQuestions;
    }

    if (rawExplicitInteraction) {
      const parsedExplicit = parseChallengeInteractionType(rawExplicitInteraction);
      ex.interactionType = parsedExplicit ?? rawExplicitInteraction;
    } else if (typeDerivedInteraction) {
      ex.interactionType = typeDerivedInteraction;
    } else {
      ex.interactionType = resolveChallengeInteractionType({
        options: Array.isArray(ex.options)
          ? (ex.options as Array<{ id: string; label: string }>)
          : undefined,
        correctOptionIds: Array.isArray(ex.correctOptionIds)
          ? (ex.correctOptionIds as string[])
          : undefined,
        blanks: Array.isArray(ex.blanks)
          ? (ex.blanks as Array<{ id: string }>)
          : undefined,
        conceptQuestions: Array.isArray(ex.conceptQuestions)
          ? (ex.conceptQuestions as Array<{ id: string }>)
          : undefined,
        expectedNumericValue:
          typeof ex.expectedNumericValue === 'number' ? ex.expectedNumericValue : undefined,
        acceptedCommands: Array.isArray(ex.acceptedCommands)
          ? (ex.acceptedCommands as string[])
          : undefined,
        sequenceItems: Array.isArray(ex.sequenceItems)
          ? (ex.sequenceItems as Array<{ id: string; label: string }>)
          : undefined,
        starterCode: typeof ex.starterCode === 'string' ? ex.starterCode : undefined,
        type: ex.type as 'guided' | 'independent' | 'debugging' | 'design',
      });
    }

    const exHints = coerceStringArrayLoose(ex.hints).filter((h) => h.length >= 4);
    ex.hints =
      exHints.length > 0
        ? exHints.slice(0, 6)
        : ['Review the worked examples in this lesson and verify each requirement step by step.'];

    const exCrit = coerceStringArrayLoose(ex.acceptanceCriteria).filter((c) => c.length >= 4);
    const topCrit = coerceStringArrayLoose(obj.acceptanceCriteria).filter((c) => c.length >= 4);
    ex.acceptanceCriteria =
      exCrit.length > 0
        ? exCrit.slice(0, 8)
        : topCrit.length > 0
          ? topCrit.slice(0, 8)
          : ['Matches the expected behavior and verification criteria for this lesson.'];

    return ex;
  });

  if (normalizedExercises.length > 0) {
    obj.exercises = normalizedExercises;
  }

  const rawSummary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim()
      : typeof obj.keyTakeaway === 'string' && obj.keyTakeaway.trim()
        ? obj.keyTakeaway.trim()
        : typeof obj.takeaway === 'string' && obj.takeaway.trim()
          ? obj.takeaway.trim()
          : typeof obj.conclusion === 'string' && obj.conclusion.trim()
            ? obj.conclusion.trim()
            : typeof obj.motivation === 'string' && obj.motivation.trim().length >= 10
              ? obj.motivation.trim()
              : '';
  if (rawSummary) obj.summary = rawSummary;

  const topCrit = coerceStringArrayLoose(obj.acceptanceCriteria).filter((c) => c.length >= 4);
  if (topCrit.length > 0) {
    obj.acceptanceCriteria = topCrit.slice(0, 8);
  } else if (
    Array.isArray(obj.exercises) &&
    obj.exercises[0] &&
    typeof obj.exercises[0] === 'object'
  ) {
    const firstCrit = coerceStringArrayLoose(
      (obj.exercises[0] as Record<string, unknown>).acceptanceCriteria
    ).filter((c) => c.length >= 4);
    if (firstCrit.length > 0) {
      obj.acceptanceCriteria = firstCrit.slice(0, 8);
    }
  }

  return obj;
}

const RawEnrichedLessonSchema = z.object({
  motivation: z.string().trim().min(10).max(2000),
  problemSolved: z.string().trim().min(10).max(2000),
  relationToPrevious: z.string().trim().min(5).max(1500),
  conceptualExplanation: z.string().trim().min(20).max(6000),
  internalMechanics: z.string().trim().min(20).max(6000),
  whenToUse: z.string().trim().min(10).max(2000),
  commonMistakes: z.array(z.string().trim().min(5).max(600)).min(1).max(8),
  practicalApplications: z.array(z.string().trim().min(5).max(600)).min(1).max(8),
  tradeoffsAndAlternatives: z
    .array(
      z.object({
        approach: z.string().trim().min(2).max(200),
        pros: z.string().trim().min(5).max(600),
        cons: z.string().trim().min(5).max(600),
        whenToUse: z.string().trim().min(5).max(600),
      })
    )
    .min(1)
    .max(6),
  diagram: z.object({
    title: z.string().trim().min(3).max(200),
    nodes: z
      .array(
        z.object({
          id: z.string().trim().min(1).max(40),
          label: z.string().trim().min(1).max(160),
          role: z.string().trim().min(1).max(240),
        })
      )
      .min(2)
      .max(10),
    edges: z
      .array(
        z.object({
          from: z.string().trim().min(1).max(160),
          to: z.string().trim().min(1).max(160),
          label: z.string().trim().min(1).max(160),
        })
      )
      .min(1)
      .max(16),
  }),
  codeExamples: z
    .array(
      z.object({
        title: z.string().trim().min(2).max(200),
        language: z.string().trim().min(1).max(60),
        code: z.string().max(6000),
        explanation: z.string().trim().min(5).max(2000),
        engineeringContext: z.string().trim().min(5).max(1000),
      })
    )
    .max(6),
  practicalDemonstration: z.string().trim().min(10).max(4000),
  exercises: z
    .array(
      z.object({
        title: z.string().trim().min(3).max(200),
        type: z.enum(['guided', 'independent', 'debugging', 'design']),
        interactionType: z.enum(CHALLENGE_INTERACTION_TYPES),
        prompt: z.string().trim().min(10).max(3000),
        scenarioContext: z.string().trim().max(2000).optional(),
        starterCode: z.string().max(4000),
        language: z.string().trim().max(60),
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
        acceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
        hints: z.array(z.string().trim().min(4).max(400)).min(1).max(6),
        options: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              label: z.string().trim().min(2).max(400),
            })
          )
          .min(2)
          .max(6)
          .optional(),
        correctOptionIds: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
        blanks: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              label: z.string().trim().max(120).optional(),
              placeholder: z.string().trim().max(120).optional(),
              acceptedAnswers: z.array(z.string().trim().min(1).max(200)).min(1).max(12),
              caseSensitive: z.boolean().optional(),
            })
          )
          .min(1)
          .max(6)
          .optional(),
        conceptQuestions: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              conceptTag: z.string().trim().min(1).max(100),
              type: z.enum(['multiple_choice', 'multiple_select', 'fill_in_blank']),
              prompt: z.string().trim().min(8).max(1000),
              options: z
                .array(
                  z.object({
                    id: z.string().trim().min(1).max(40),
                    label: z.string().trim().min(2).max(400),
                  })
                )
                .min(2)
                .max(6)
                .optional(),
              correctOptionIds: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
              blanks: z
                .array(
                  z.object({
                    id: z.string().trim().min(1).max(40),
                    label: z.string().trim().max(120).optional(),
                    placeholder: z.string().trim().max(120).optional(),
                    acceptedAnswers: z.array(z.string().trim().min(1).max(200)).min(1).max(12),
                    caseSensitive: z.boolean().optional(),
                  })
                )
                .min(1)
                .max(4)
                .optional(),
              explanation: z.string().trim().min(4).max(1000),
            })
          )
          .min(3)
          .max(8)
          .optional(),
        expectedNumericValue: z.number().finite().optional(),
        numericTolerance: z.number().finite().min(0).optional(),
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
              label: z.string().trim().min(2).max(400),
            })
          )
          .min(3)
          .max(8)
          .optional(),
        correctSequenceIds: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
        referenceSolution: z.string().max(4000).optional(),
        explanation: z.string().max(2500).optional(),
        sandboxTestCode: z.string().max(4000).optional(),
      })
    )
    .min(1)
    .max(6),
  summary: z.string().trim().min(10).max(2000),
  acceptanceCriteria: z.array(z.string().trim().min(4).max(400)).min(1).max(8),
});

export const EnrichedLessonSchema = z.preprocess(
  preprocessEnrichedLesson,
  RawEnrichedLessonSchema
);

export async function enrichLessonContent(params: {
  learningPath: LearningPath;
  module: Module;
  lesson: Lesson;
  previousLessonTitles?: string[];
  openKnowledgeGaps?: string[];
  client?: GeminiClientLike;
  transportMaxAttempts?: number;
}): Promise<Lesson> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('lesson');
  const researchModel = getModelForRole('research');

  const isNonProgramming = isNonProgrammingSubject(params.learningPath.subject);
  const objectiveProfile = classifyLessonObjectiveForChallenge({
    subject: params.learningPath.subject,
    lessonTitle: params.lesson.title,
    lessonFormat: params.lesson.format,
    objectives: params.lesson.objectives.map((o) => `${o.statement} ${o.measurableCriteria}`),
    exampleLanguages: params.lesson.codeExamples?.map((e) => e.language),
    nonProgramming: isNonProgramming,
  });
  const isSetupLesson =
    objectiveProfile.category === 'environment_and_cli' &&
    isSetupConfirmationLesson(
      params.lesson.title,
      params.lesson.exercises[0]?.title ?? '',
      params.lesson.exercises[0]?.prompt ?? ''
    );
  const isCliLesson =
    objectiveProfile.category === 'environment_and_cli' ||
    (!isSetupLesson &&
      isCliCommandLesson(
        params.lesson.title,
        params.lesson.exercises[0]?.title ?? '',
        params.lesson.exercises[0]?.prompt ?? ''
      ));
  const nonCodeFormat = objectiveProfile.forbidCodeEditor || params.lesson.format !== 'coding_and_debugging' || isCliLesson;

  const systemInstruction = `You are the SkillForge AI Lesson Generation Engine.
Author this micro-lesson (5-15 min scope) in the crisp, engineering-grade pedagogical style exemplified by top developer platforms (clear, practical, progressive, zero fluff).

CORE AUTHORING RULES (CRITICAL):
- SINGLE-TOPIC FOCUS: Teach ONLY the single topic in this lesson's title. Never pull future lessons into an earlier lesson.
- DIRECT TECHNICAL CLARITY (NO FORCED METAPHORS): Open with 1-2 direct, crystal-clear sentences defining WHAT the concept does and WHY engineers use it (like "The async and await keywords allow you to write asynchronous code that looks and behaves like synchronous code, making it easier to read and maintain while keeping your application responsive."). Do NOT open with forced everyday metaphors ("Imagine a coffee shop", "Think of your computer like a kitchen").
- SCANNABLE STRUCTURE IN \`conceptualExplanation\`: Organize with clean markdown subheadings and short bullet points covering:
  * Why Use It / What Breaks Without It (2-3 concrete bullet points, e.g. UI freeze, blocked threads, wasted capacity — or API contract failure)
  * Core Syntax / Keywords / Key Primitives (short rule + inline code)
  * When comparing 2-3 core primitives or variants (e.g., \`def\` vs \`async def\`, \`Task\` vs \`Task<T>\`, \`Query\` vs \`Path\`), include a clean 2-3 row markdown table.
- ALIGN 100% WITH THE CHALLENGE: Every single concept, import, parameter, decorator, and return shape required by the lesson's exercise MUST be taught and demonstrated in the examples BEFORE the learner attempts the task.
${
  nonCodeFormat
    ? `- NEVER paste code or artificial starter-code stubs into \`exercise.prompt\` or \`starterCode\` (keep \`starterCode: ""\`).
- Emit atomic single-line \`acceptanceCriteria\` array items (one check per array element, never cram multiple \`- \` bullets into one string).`
    : `- NEVER paste starter code inside \`exercise.prompt\` — put starter code ONLY in \`starterCode\`.
- LESSON-SPECIFIC & CLEAN STARTER CODE RULES:
  * Every coding exercise MUST be specific to THIS lesson's title — zero unrelated imports (do NOT import unused HTTPException/BaseModel/Field), classes, or generic placeholder TODOs like "Solution meets all functional and validation requirements".
  * Follow DomeTrain-style clean starter code: place each \`# TODO: ...\` or \`// TODO: ...\` comment **directly on the exact indented line inside the specific function, method, class, or route body where the learner writes that code** — never put one vague comment at the top of a stub function like \`def apply_...(data):\`.
  * Example of exact-line TODO placement in \`starterCode\`:
    from pydantic import BaseModel\\n\\nclass ItemPayload(BaseModel):\\n    # TODO: Add required name: str field\\n    # TODO: Add optional tags: list[str] defaulting to []\\n    pass
  * Every TODO inside \`starterCode\` MUST be a valid single-line language comment (\`# TODO: ...\` or \`// TODO: ...\`). ALWAYS include \`pass\` inside comment-only Python class/function bodies so the file compiles cleanly! NEVER place raw multiline prose or \`- \` bullet lines outside comments!
  * Starter code MUST parse/compile cleanly with valid indentation and exact function/route/class signatures matching the task.
  * Use modern \`datetime.now(timezone.utc)\` in Python (never deprecated \`datetime.utcnow()\`).
  * Emit atomic single-line \`acceptanceCriteria\` array items (one check per array element, never cram multiple \`- \` bullets into one string).
  * Include explicit \`targetSignature\`, 2 concrete \`expectedExamples\` (\`input\` and \`output\` using concrete literal values, NEVER prose like "instance with provided values"), and a complete server-private \`referenceSolution\` for coding challenges.`
}
- VALID JSON OUTPUT: Emit standard JSON strings (never double-escape newlines as literal \`\\\\n\` inside code blocks).

Pedagogical & Domain Standards:
1. Structured Lesson Content:
   - motivation: 1-2 crisp, authoritative sentences explaining what this capability does and why it matters in practice (zero fluff, zero coffee-shop analogies).
   - problemSolved: 2 concise sentences stating the exact technical bug or failure avoided.
   - relationToPrevious: 1-2 sentences connecting this step to the previous lesson.
   - conceptualExplanation: Crisp markdown sections (\`### Why Use ...\`, concise bulleted breakdown, and optional compact markdown comparison table) using clear, accessible engineering language — accurate without dense buzzword soup.
   - internalMechanics: Numbered 1-2-3 walkthrough of runtime/execution flow behind the scenes.
   - whenToUse: Clear 1-2 sentence rule of thumb.
   - commonMistakes: 3 common mistakes with exact cause and concrete fix.
   - practicalApplications: 2-3 real engineering use cases.
   - tradeoffsAndAlternatives: 2-3 realistic alternatives compared clearly.
2. Progressive Bite-Sized Examples (format = "${params.lesson.format}"):
   ${
     isSetupLesson
       ? 'This is a REAL-WORLD SETUP lesson (installing tools/packages, initializing a project, or authenticating a CLI/account). Provide 2-3 clear, copy-pasteable terminal/config examples (with `language: "bash"`, `# comment` on each line, and the expected terminal output to look for so the learner can verify it worked on their own machine).'
       : isCliLesson
         ? 'This is a CLI / TERMINAL COMMAND lesson (such as `git` or `curl`). Provide 2-3 short, well-commented `bash` command examples showing the exact flags, arguments, and expected output — do NOT generate unrelated Python boilerplate.'
         : isNonProgramming
           ? 'This is a NON-PROGRAMMING subject. NEVER use `"python"`, `"javascript"`, `"typescript"`, `"java"`, `"csharp"`, `"go"`, or `"rust"` as `codeExamples[].language` and NEVER write application source code. Set `language: "markdown"` or `"text"` and provide 2-3 worked domain examples (step-by-step mathematical derivations, decision frameworks, primary vs secondary source excerpts, or structured checklists) progressing from simplest to real-world.'
         : nonCodeFormat
         ? 'This is NOT a generic coding lesson. Do NOT write Python/JS/Java application boilerplate. Provide 2-3 small, scannable, well-commented examples (HTTP request/response traces, system contracts, diagnostic commands, YAML/config snippets, or worked step-by-step calculations) progressing from simplest to real-world.'
         : 'Provide 2 to 4 progressive, bite-sized codeExamples (4-10 lines EACH — NEVER one giant uncommented dump):\n   * Example 1: Smallest working building block (creating/defining it, with crisp inline comments).\n   * Example 2: Key option, parameter, or contrast (e.g., synchronous vs asynchronous, or adding type validation).\n   * Example 3: Common real-world pattern or error handling in action.\n   Keep each example explanation to 1-2 direct sentences.'
   }
3. Structural Flow Diagram:
   - Provide 3-5 clear nodes with short unique IDs (n1, n2, n3...) and edges whose from/to strictly reference those exact node IDs.
4. Objective-Driven Challenge Interaction Selection (CRITICAL):
   - Recommended interactionType for THIS lesson objective: "${objectiveProfile.recommendedInteractionType}" (Allowed: ${objectiveProfile.allowedInteractionTypes.join(', ')}). Rationale: ${objectiveProfile.rationale}
   - STRONGLY PREFER \`interactionType: "${objectiveProfile.recommendedInteractionType}"\` (especially \`terminal_command\` for CLI command tasks and \`numerical\` for quantitative math calculations — do NOT lazily fall back to \`multiple_choice\` when \`terminal_command\`, \`numerical\`, \`sequence\`, or \`scenario\` directly tests the skill).
   - Explicitly declare \`interactionType\` on \`exercises[0]\` as one of: ${objectiveProfile.allowedInteractionTypes.join(', ')}.
   - NEVER force a Python/JS code_editor IDE onto non-coding tasks (such as virtual environment creation/activation, pip/npm installation, CLI usage, or conceptual protocol questions). NEVER invent artificial functions like \`def verify_...(data):\`.
   - When teaching virtual environments (\`venv\`), explicitly distinguish Unix/macOS activation (\`source .venv/bin/activate\`) from Windows activation (\`.venv\\Scripts\\activate\` in CMD / \`.venv\\Scripts\\Activate.ps1\` in PowerShell).
   - Required fields by \`interactionType\` (omit unused optional fields — NEVER set them to \`null\`):
     * \`concept_check\` (DEFAULT FOR NON-CODING / CONCEPTUAL / PROTOCOL / ARCHITECTURE LESSONS): provide \`conceptQuestions\` covering **EVERY distinct concept, key term, rule, distinction, and pitfall taught in this lesson** (minimum 3, maximum 8 questions — typically 4-6 for focused lessons, up to 8 for concept-rich lessons). Mix \`multiple_choice\` / \`multiple_select\` AND \`fill_in_blank\` items so learners both recognize and actively recall every concept. Each item requires: \`id\` ("q1", "q2", ...), a **unique** \`conceptTag\` naming the exact concept tested, \`type\` ("multiple_choice" | "multiple_select" | "fill_in_blank"), \`prompt\` (use \`___\` in the prompt for blanks), \`explanation\`, plus either 4 distinct \`options\` + \`correctOptionIds\` (for MCQ/multi-select) OR \`blanks: [{id:"b1", label?, placeholder?, acceptedAnswers:[canonical, ...variants], caseSensitive?: false}]\` (for fill_in_blank). Set \`starterCode: ""\`.
     * \`fill_in_blank\`: provide \`blanks\` ([{id:"b1", label?, placeholder?, acceptedAnswers:[canonical, ...variants], caseSensitive?: false}]), \`explanation\`, and set \`starterCode: ""\`.
     * \`multiple_choice\` / \`multiple_select\`: provide 4 distinct \`options\` ([{id:"a",label:"..."},{id:"b",label:"..."},{id:"c",label:"..."},{id:"d",label:"..."}]), \`correctOptionIds\` (1 id for multiple_choice, 2-3 for multiple_select), \`explanation\`, and set \`starterCode: ""\`. Every distractor MUST be genuinely incorrect (never an alternative valid CLI flag ordering).
     * \`terminal_command\`: provide \`acceptedCommands\` (array of >= 1 valid CLI command equivalents, e.g. ["source .venv/bin/activate", ". .venv/bin/activate"] or ["docker build -t myapp:1.0 .", "docker build . -t myapp:1.0"]), optional \`terminalPrompt\` (e.g. "$"), \`explanation\`, and set \`starterCode: ""\`. Never use \`terminal_command\` for writing application source code.
     * \`numerical\`: provide \`calculationExpression\` (REQUIRED pure mathematical arithmetic/function formula using only numbers, operators \`+ - * / ^\`, parentheses, \`%\`, \`pi\`, \`e\`, and standard math functions like \`sqrt\`, \`ln\`, \`log10\`, \`exp\`, \`round\`, \`comb\`, \`factorial\` — e.g. \`"0.0049 / (0.0049 + 0.0199)"\` or \`"((120 - 80) / 80) * 100"\` — whose exact result matches \`expectedNumericValue\` in the exact same scale/unit!), \`expectedNumericValue\` (number), \`numericTolerance\` (>= 0), optional \`numericUnit\`, optional \`roundingInstruction\` (e.g. \`"Round to 4 decimal places"\`), \`explanation\`, and \`starterCode: ""\`.
     * \`sequence\`: provide 3-6 \`sequenceItems\` ([{id:"s1",label:"..."}, ...]) and \`correctSequenceIds\` in exact valid execution order, plus \`starterCode: ""\`.
     * \`scenario\` / \`short_text\` / \`structured_response\`: provide \`scenarioContext\` (for scenario), >= 2 measurable \`acceptanceCriteria\`, \`referenceSolution\`, \`explanation\`, and \`starterCode: ""\`.
     * \`code_editor\` / \`debugging\`: provide clean minimal \`starterCode\` with \`# TODO:\` / \`// TODO:\` comments on the exact indented lines to implement/fix, domain-accurate \`targetSignature\`, 2-3 concrete testable \`expectedExamples\` ({input, output} — NEVER prose descriptions like "HTML page containing..." or "instance with provided values", and NEVER undeclared test variables like "client.get(...)"), a self-contained \`sandboxTestCode\` harness defining multiple individual named test functions (\`from solution import ...\` + \`def test_<req_1>(): ...\`, \`def test_<req_2>(): ...\`, or \`TESTS = [("check 1", lambda: ...), ...]\` — for FastAPI initialization include separate checks for module import, \`app\` existence, \`isinstance(app, FastAPI)\`, and \`app.title == ...\`; no eval/exec/__import__/subprocess), and a complete \`referenceSolution\` that passes every test in \`sandboxTestCode\`. RUNTIME DEPENDENCY RULE: For Python, use ONLY Python standard library modules (\`asyncio\`, \`json\`, \`math\`, \`datetime\`, \`re\`, etc.) unless the lesson specifically requires an installed third-party package (\`pydantic\`, \`fastapi\`, \`httpx\`, \`numpy\`, \`scipy\`). NEVER import unnecessary or unavailable packages like \`aiohttp\`, \`pandas\`, or \`torch\`.
   - Include EXACTLY 1 focused, high-craft exercise (\`exercises\` array of length 1) with 2-3 progressive \`hints\` that directly help solve the chosen \`interactionType\` — always include top-level \`summary\` and \`acceptanceCriteria\`.`;

  const prevContext =
    params.previousLessonTitles && params.previousLessonTitles.length > 0
      ? params.previousLessonTitles.join(' -> ')
      : 'Entry point of learning path';

  const gapsContext =
    params.openKnowledgeGaps && params.openKnowledgeGaps.length > 0
      ? params.openKnowledgeGaps.join('; ')
      : 'None recorded';

  const existingChallenge = params.lesson.exercises[0];
  const challengeContext =
    existingChallenge && !isGenericPlaceholderExercise(existingChallenge)
      ? `\n- Existing Lesson Challenge to Prepare Learner For:
  * Title: ${existingChallenge.title}
  * Prompt: ${existingChallenge.prompt}
  * Acceptance Criteria: ${existingChallenge.acceptanceCriteria.join(' | ')}
  * IMPORTANT: Your explanation and progressive examples MUST explicitly teach every concept, import, parameter, and signature needed to solve this challenge!`
      : '';

  const prompt = `Generate a clear, DomeTrain-style practical micro-lesson for this curriculum item:
- Path: ${params.learningPath.title} (${params.learningPath.subject})
- Starting Proficiency: ${params.learningPath.startingProficiency}
- Target Proficiency: ${params.learningPath.desiredProficiency}
- Module: ${params.module.title} — Rationale: ${params.module.rationale}
- Previous Lessons Completed Before This: ${prevContext}
- Open Learner Knowledge Gaps to Address: ${gapsContext}
- Lesson Title: ${params.lesson.title}
- Objectives: ${params.lesson.objectives.map((o) => o.statement).join('; ')}
- Prerequisites: ${params.lesson.prerequisites.join(', ') || 'Module baseline'}${challengeContext}`;

  // Run structured generation first so a single lesson never consumes 2
  // concurrent AI slots, then invoke docs grounding ONLY when natively supported.
  const enriched = await executeWithZodValidation({
      operationName: 'EnrichLessonStructured',
      schema: EnrichedLessonSchema,
      generate: (correctionHint) =>
        withGeminiRetry(
          'EnrichLessonStructured',
          () =>
            ai.models.generateContent({
              model,
              contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
              config: {
            systemInstruction,
            maxOutputTokens: 8192,
            timeoutMs: 55_000,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              motivation: { type: Type.STRING },
              problemSolved: { type: Type.STRING },
              relationToPrevious: { type: Type.STRING },
              conceptualExplanation: { type: Type.STRING },
              internalMechanics: { type: Type.STRING },
              whenToUse: { type: Type.STRING },
              commonMistakes: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              practicalApplications: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              tradeoffsAndAlternatives: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    approach: { type: Type.STRING },
                    pros: { type: Type.STRING },
                    cons: { type: Type.STRING },
                    whenToUse: { type: Type.STRING },
                  },
                  required: ['approach', 'pros', 'cons', 'whenToUse'],
                },
              },
              diagram: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  nodes: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        label: { type: Type.STRING },
                        role: { type: Type.STRING },
                      },
                      required: ['id', 'label', 'role'],
                    },
                  },
                  edges: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        from: { type: Type.STRING },
                        to: { type: Type.STRING },
                        label: { type: Type.STRING },
                      },
                      required: ['from', 'to', 'label'],
                    },
                  },
                },
                required: ['title', 'nodes', 'edges'],
              },
              codeExamples: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    language: { type: Type.STRING },
                    code: { type: Type.STRING },
                    explanation: { type: Type.STRING },
                    engineeringContext: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'language',
                    'code',
                    'explanation',
                    'engineeringContext',
                  ],
                },
              },
              practicalDemonstration: { type: Type.STRING },
              exercises: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    type: { type: Type.STRING },
                    interactionType: {
                      type: Type.STRING,
                      enum: [...CHALLENGE_INTERACTION_TYPES],
                    },
                    prompt: { type: Type.STRING },
                    scenarioContext: { type: Type.STRING },
                    starterCode: { type: Type.STRING },
                    language: { type: Type.STRING },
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
                    acceptanceCriteria: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    hints: { type: Type.ARRAY, items: { type: Type.STRING } },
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
                    blanks: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          label: { type: Type.STRING },
                          placeholder: { type: Type.STRING },
                          acceptedAnswers: {
                            type: Type.ARRAY,
                            items: { type: Type.STRING },
                          },
                          caseSensitive: { type: Type.BOOLEAN },
                        },
                        required: ['id', 'acceptedAnswers'],
                      },
                    },
                    conceptQuestions: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          id: { type: Type.STRING },
                          conceptTag: { type: Type.STRING },
                          type: {
                            type: Type.STRING,
                            enum: ['multiple_choice', 'multiple_select', 'fill_in_blank'],
                          },
                          prompt: { type: Type.STRING },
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
                          blanks: {
                            type: Type.ARRAY,
                            items: {
                              type: Type.OBJECT,
                              properties: {
                                id: { type: Type.STRING },
                                label: { type: Type.STRING },
                                placeholder: { type: Type.STRING },
                                acceptedAnswers: {
                                  type: Type.ARRAY,
                                  items: { type: Type.STRING },
                                },
                                caseSensitive: { type: Type.BOOLEAN },
                              },
                              required: ['id', 'acceptedAnswers'],
                            },
                          },
                          explanation: { type: Type.STRING },
                        },
                        required: ['id', 'conceptTag', 'type', 'prompt', 'explanation'],
                      },
                    },
                    expectedNumericValue: { type: Type.NUMBER },
                    numericTolerance: { type: Type.NUMBER },
                    numericUnit: { type: Type.STRING },
                    calculationExpression: { type: Type.STRING },
                    roundingInstruction: { type: Type.STRING },
                    terminalPrompt: { type: Type.STRING },
                    starterCommand: { type: Type.STRING },
                    acceptedCommands: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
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
                    correctSequenceIds: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    referenceSolution: { type: Type.STRING },
                    explanation: { type: Type.STRING },
                    sandboxTestCode: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'type',
                    'interactionType',
                    'prompt',
                    'acceptanceCriteria',
                    'hints',
                  ],
                },
              },
              summary: { type: Type.STRING },
              acceptanceCriteria: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'motivation',
              'problemSolved',
              'relationToPrevious',
              'conceptualExplanation',
              'internalMechanics',
              'whenToUse',
              'commonMistakes',
              'practicalApplications',
              'tradeoffsAndAlternatives',
              'diagram',
              'codeExamples',
              'practicalDemonstration',
              'exercises',
              'summary',
              'acceptanceCriteria',
            ],
          },
          } as GenerateContentConfig,
        }),
          Math.max(1, params.transportMaxAttempts ?? 2),
          55_000
        ),
    semanticValidate: async (data) => {
      const nodeIds = new Set(data.diagram.nodes.map((n) => n.id));
      const labelToId = new Map(
        data.diagram.nodes.map((n) => [n.label.toLowerCase(), n.id])
      );
      const hasValidEdge = data.diagram.edges.some((e) => {
        const from = nodeIds.has(e.from)
          ? e.from
          : labelToId.get(e.from.toLowerCase());
        const to = nodeIds.has(e.to)
          ? e.to
          : labelToId.get(e.to.toLowerCase());
        return Boolean(from && to && nodeIds.has(from) && nodeIds.has(to));
      });
      if (!hasValidEdge) {
        return 'diagram.edges must reference valid node IDs from diagram.nodes.';
      }
      if (isNonProgramming) {
        const bannedCodeLangs = new Set([
          'python',
          'py',
          'javascript',
          'js',
          'typescript',
          'ts',
          'java',
          'csharp',
          'c#',
          'go',
          'golang',
          'rust',
          'cpp',
          'c++',
          'ruby',
          'php',
        ]);
        const badExample = (data.codeExamples ?? []).find((ex) =>
          bannedCodeLangs.has((ex.language ?? '').trim().toLowerCase())
        );
        if (badExample) {
          return `Non-programming subject "${params.learningPath.subject}" must not emit "${badExample.language}" codeExamples ("${badExample.title}"). Use language: "markdown" or "text" for worked derivations, frameworks, or domain excerpts.`;
        }
      }
      const primary = data.exercises[0];
      if (primary) {
        const challengeCheck = validateGeneratedChallenge({
          interactionType: primary.interactionType,
          title: primary.title,
          prompt: primary.prompt,
          scenarioContext: primary.scenarioContext,
          acceptanceCriteria: primary.acceptanceCriteria,
          hints: primary.hints,
          options: primary.options,
          correctOptionIds: primary.correctOptionIds,
          blanks: primary.blanks,
          conceptQuestions: primary.conceptQuestions,
          expectedNumericValue: primary.expectedNumericValue,
          numericTolerance: primary.numericTolerance,
          numericUnit: primary.numericUnit,
          calculationExpression: primary.calculationExpression,
          roundingInstruction: primary.roundingInstruction,
          requireVerifiedExpression: primary.interactionType === 'numerical',
          terminalPrompt: primary.terminalPrompt,
          acceptedCommands: primary.acceptedCommands,
          sequenceItems: primary.sequenceItems,
          correctSequenceIds: primary.correctSequenceIds,
          starterCode: primary.starterCode,
          language:
            primary.language ||
            (primary.interactionType === 'code_editor' ||
            primary.interactionType === 'debugging'
              ? 'python'
              : undefined),
          targetSignature: primary.targetSignature,
          expectedExamples: primary.expectedExamples,
          sandboxTestCode: primary.sandboxTestCode,
          referenceSolution: primary.referenceSolution,
          lessonContext: {
            subject: params.learningPath.subject,
            lessonTitle: params.lesson.title,
            lessonFormat: params.lesson.format,
            objectives: params.lesson.objectives.map(
              (o) => `${o.statement} ${o.measurableCriteria}`
            ),
            exampleLanguages: (data.codeExamples ?? []).map((e) => e.language),
            nonProgramming: isNonProgramming,
          },
        });
        if (!challengeCheck.valid) {
          return `exercises[0] failed challenge validation: ${challengeCheck.errors.join(' | ')}`;
        }
        if (
          primary.interactionType === 'code_editor' ||
          primary.interactionType === 'debugging'
        ) {
          const rawLang = (primary.language || 'python').trim().toLowerCase();
          const labLang: LabLanguage =
            rawLang === 'typescript' || rawLang === 'ts'
              ? 'typescript'
              : rawLang === 'javascript' || rawLang === 'js'
                ? 'javascript'
                : rawLang === 'go'
                  ? 'go'
                  : rawLang === 'csharp' || rawLang === 'c#'
                    ? 'csharp'
                    : 'python';
          const repairedStarter = repairStarterCode(primary.starterCode ?? '', labLang);
          const repairedRef = primary.referenceSolution
            ? repairStarterCode(primary.referenceSolution, labLang)
            : undefined;
          const codeVerify = await verifyExecutableCodeChallenge({
            language: labLang,
            starterCode: repairedStarter,
            referenceSolution: repairedRef,
            sandboxTestCode: primary.sandboxTestCode,
            targetSignature: primary.targetSignature,
            lessonContextText: [
              params.learningPath.subject,
              params.lesson.title,
              ...params.lesson.objectives.map((o) => `${o.statement} ${o.measurableCriteria}`),
              primary.prompt,
            ].join(' '),
            prompt: primary.prompt,
          });
          if (!codeVerify.verified && codeVerify.status !== 'unavailable_runtime') {
            return `exercises[0] failed executable verification (${codeVerify.status}): ${codeVerify.errors.join(' | ')}`;
          }
        }
      }
      return null;
    },
  });

  const searchResp = supportsNativeWebSearchGrounding(
    ai as unknown as GeminiClientLike,
    params.client
  )
    ? await withGeminiRetry(
        'LessonDocsGrounding',
        async () => {
          try {
            return await ai.models.generateContent({
              model: researchModel,
              contents: `Find official documentation or authoritative technical references for: "${params.learningPath.subject} - ${params.lesson.title}". Briefly summarize key doc sections.`,
              config: {
                tools: [{ googleSearch: {} }],
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
            });
          } catch (err) {
            if (err instanceof AIProviderError && err.code === 'UNSUPPORTED_CAPABILITY') {
              return null;
            }
            throw err;
          }
        },
        2,
        30_000
      ).catch(() => null)
    : null;

  // Deduplicate grounded references by URI
  const chunks =
    searchResp?.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const seenUris = new Set<string>();
  const groundedResources = chunks
    .map((c, idx) => {
      const uri = c.web?.uri?.trim();
      if (!uri || seenUris.has(uri)) return null;
      seenUris.add(uri);
      return {
        id: `res-grounded-${Date.now()}-${idx}`,
        title: c.web?.title || 'Authoritative Reference',
        url: uri,
        sourceType: 'official_docs' as const,
        note: 'Retrieved via Google Search documentation grounding.',
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .slice(0, 4);

  // Ensure diagram edge endpoints map to valid node IDs or labels
  const nodeIds = new Set((enriched.diagram?.nodes ?? []).map((n) => n.id));
  const labelToId = new Map(
    (enriched.diagram?.nodes ?? []).map((n) => [n.label.toLowerCase(), n.id])
  );
  const validEdges = (enriched.diagram?.edges ?? [])
    .map((e) => {
      const from = nodeIds.has(e.from)
        ? e.from
        : labelToId.get(e.from.toLowerCase()) ?? e.from;
      const to = nodeIds.has(e.to)
        ? e.to
        : labelToId.get(e.to.toLowerCase()) ?? e.to;
      return { ...e, from, to };
    })
    .filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));

  const normalizeExercise = (
    exe: (typeof enriched.exercises)[number],
    idx: number
  ): Exercise => {
    const interactionType: ChallengeInteractionType = exe.interactionType;
    const responseFormat = interactionTypeToPracticeFormat(interactionType);
    const treatAsCode =
      interactionType === 'code_editor' || interactionType === 'debugging';
    const rawLang = (exe.language || 'python').trim().toLowerCase();
    const labLang: LabLanguage =
      rawLang === 'typescript' || rawLang === 'ts'
        ? 'typescript'
        : rawLang === 'javascript' || rawLang === 'js'
          ? 'javascript'
          : rawLang === 'go'
            ? 'go'
            : rawLang === 'csharp' || rawLang === 'c#'
              ? 'csharp'
              : 'python';

    const normalized = extractAndNormalizeChallengeTask({
      prompt: exe.prompt,
      starterCode: treatAsCode ? exe.starterCode : undefined,
      acceptanceCriteria: exe.acceptanceCriteria,
      targetSignature: treatAsCode ? exe.targetSignature : undefined,
      expectedExamples: exe.expectedExamples,
      language: treatAsCode ? labLang : undefined,
      executionMode:
        treatAsCode && ['javascript', 'typescript', 'python'].includes(labLang)
          ? 'sandbox'
          : 'rubric_fallback',
    });

    if (treatAsCode) {
      if (!normalized.starterCode) {
        throw new Error(
          `Generated ${interactionType} challenge "${exe.title}" is missing starterCode.`
        );
      }
      const syntaxCheck = validateStarterCodeSyntax(normalized.starterCode, labLang);
      if (!syntaxCheck.valid) {
        throw new Error(
          `Generated coding starter code for "${exe.title}" failed syntax validation: ${syntaxCheck.errors.join('; ')}`
        );
      }
    }

    const evaluationStrategy: Exercise['evaluationStrategy'] =
      interactionType === 'concept_check'
        ? 'deterministic_concept_check'
        : interactionType === 'fill_in_blank'
          ? 'deterministic_fill_in_blank'
          : interactionType === 'multiple_choice' || interactionType === 'multiple_select'
            ? 'deterministic_objective'
            : interactionType === 'numerical'
              ? 'deterministic_numerical'
              : interactionType === 'terminal_command'
                ? 'deterministic_terminal'
                : interactionType === 'sequence'
                  ? 'deterministic_sequence'
                  : treatAsCode
                    ? 'sandbox_execution'
                    : 'ai_rubric';

    const verificationMode: Exercise['verificationMode'] =
      treatAsCode
        ? 'sandbox_execution'
        : evaluationStrategy === 'ai_rubric'
          ? 'ai_rubric'
          : 'deterministic_js';

    return {
      id: `exe-${stamp}-${idx}`,
      lessonId: params.lesson.id,
      title: exe.title,
      type:
        interactionType === 'debugging'
          ? 'debugging'
          : interactionType === 'scenario'
            ? 'design'
            : exe.type,
      interactionType,
      prompt: normalized.prompt,
      ...(exe.scenarioContext?.trim()
        ? { scenarioContext: exe.scenarioContext.trim() }
        : {}),
      ...(treatAsCode && normalized.starterCode
        ? { starterCode: normalized.starterCode, language: labLang }
        : {}),
      ...(treatAsCode && normalized.targetSignature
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
      ...(treatAsCode && normalized.todoLocations.length > 0
        ? { todoLocations: normalized.todoLocations }
        : {}),
      ...(treatAsCode && normalized.runtimeRequirements
        ? { runtimeRequirements: normalized.runtimeRequirements }
        : {}),
      ...((interactionType === 'multiple_choice' ||
        interactionType === 'multiple_select') &&
      exe.options
        ? {
            options: exe.options.map((o) => ({ id: o.id.trim(), label: o.label.trim() })),
            ...(exe.correctOptionIds
              ? { correctOptionIds: exe.correctOptionIds.map((c) => c.trim()) }
              : {}),
          }
        : {}),
      ...(interactionType === 'fill_in_blank' && exe.blanks
        ? {
            blanks: exe.blanks.map((b) => ({
              id: b.id.trim(),
              ...(b.label?.trim() ? { label: b.label.trim() } : {}),
              ...(b.placeholder?.trim() ? { placeholder: b.placeholder.trim() } : {}),
              acceptedAnswers: b.acceptedAnswers.map((a) => a.trim()),
              ...(typeof b.caseSensitive === 'boolean'
                ? { caseSensitive: b.caseSensitive }
                : {}),
            })),
          }
        : {}),
      ...(interactionType === 'concept_check' && exe.conceptQuestions
        ? {
            conceptQuestions: exe.conceptQuestions.map((q) => ({
              id: q.id.trim(),
              conceptTag: q.conceptTag.trim(),
              type: q.type,
              prompt: q.prompt.trim(),
              ...(q.options
                ? { options: q.options.map((o) => ({ id: o.id.trim(), label: o.label.trim() })) }
                : {}),
              ...(q.correctOptionIds
                ? { correctOptionIds: q.correctOptionIds.map((c) => c.trim()) }
                : {}),
              ...(q.blanks
                ? {
                    blanks: q.blanks.map((b) => ({
                      id: b.id.trim(),
                      ...(b.label?.trim() ? { label: b.label.trim() } : {}),
                      ...(b.placeholder?.trim() ? { placeholder: b.placeholder.trim() } : {}),
                      acceptedAnswers: b.acceptedAnswers.map((a) => a.trim()),
                      ...(typeof b.caseSensitive === 'boolean'
                        ? { caseSensitive: b.caseSensitive }
                        : {}),
                    })),
                  }
                : {}),
              explanation: q.explanation.trim(),
            })),
          }
        : {}),
      ...(interactionType === 'numerical' &&
      typeof exe.expectedNumericValue === 'number'
        ? {
            expectedNumericValue: exe.expectedNumericValue,
            numericTolerance: exe.numericTolerance ?? 0.01,
            ...(exe.numericUnit?.trim() ? { numericUnit: exe.numericUnit.trim() } : {}),
            ...(exe.roundingInstruction?.trim()
              ? { roundingInstruction: exe.roundingInstruction.trim() }
              : {}),
            ...(exe.calculationExpression?.trim()
              ? { calculationExpression: exe.calculationExpression.trim() }
              : {}),
          }
        : {}),
      ...(interactionType === 'terminal_command'
        ? {
            terminalPrompt: exe.terminalPrompt?.trim() || '$',
            ...(exe.starterCommand?.trim()
              ? { starterCommand: exe.starterCommand.trim() }
              : {}),
            ...(exe.acceptedCommands
              ? { acceptedCommands: exe.acceptedCommands.map((c) => c.trim()) }
              : {}),
            ...(exe.simulatedStdout?.trim()
              ? { simulatedStdout: exe.simulatedStdout.trim() }
              : {}),
          }
        : {}),
      ...(interactionType === 'sequence' && exe.sequenceItems
        ? {
            sequenceItems: exe.sequenceItems.map((s) => ({
              id: s.id.trim(),
              label: s.label.trim(),
            })),
            ...(exe.correctSequenceIds
              ? { correctSequenceIds: exe.correctSequenceIds.map((s) => s.trim()) }
              : {}),
          }
        : {}),
      acceptanceCriteria: normalized.instructions,
      hints: exe.hints,
      ...(exe.referenceSolution?.trim()
        ? { referenceSolution: exe.referenceSolution.trim() }
        : {}),
      ...(exe.explanation?.trim()
        ? { explanation: exe.explanation.trim() }
        : {}),
      ...(treatAsCode && exe.sandboxTestCode?.trim()
        ? { sandboxTestCode: exe.sandboxTestCode.trim() }
        : {}),
      verificationMode,
      responseFormat,
      evaluationStrategy,
    };
  };

  const stamp = Date.now();
  return {
    ...params.lesson,
    motivation: enriched.motivation,
    problemSolved: enriched.problemSolved,
    relationToPrevious: enriched.relationToPrevious,
    conceptualExplanation: enriched.conceptualExplanation,
    internalMechanics: enriched.internalMechanics,
    whenToUse: enriched.whenToUse,
    commonMistakes: enriched.commonMistakes ?? [],
    practicalApplications: enriched.practicalApplications ?? [],
    tradeoffsAndAlternatives: enriched.tradeoffsAndAlternatives ?? [],
    diagram: enriched.diagram
      ? {
          title: enriched.diagram.title,
          nodes: enriched.diagram.nodes,
          edges: validEdges,
        }
      : undefined,
    codeExamples: (enriched.codeExamples ?? [])
      .filter((ex) => ex.code?.trim().length > 0)
      .map((ex, i) => ({
        id: `ex-${stamp}-${i}`,
        ...ex,
      })),
    practicalDemonstration: enriched.practicalDemonstration,
    exercises: (() => {
      if (enriched.exercises.length > 0) {
        return enriched.exercises.map((exe, i) => normalizeExercise(exe, i));
      }
      return params.lesson.exercises;
    })(),
    summary: enriched.summary,
    acceptanceCriteria: enriched.acceptanceCriteria,
    resources:
      groundedResources.length > 0
        ? groundedResources
        : params.lesson.resources,
    generatedByModel: model,
    generatedAt: new Date().toISOString(),
  };
}

const SimplifiedLessonSchema = z.object({
  motivation: z.string().min(10),
  conceptualExplanation: z.string().min(20),
  internalMechanics: z.string().min(10).optional(),
  codeExamples: z
    .array(
      z.object({
        title: z.string().min(2),
        language: z.string().min(1),
        code: z.string().min(2),
        explanation: z.string().min(5),
      })
    )
    .optional(),
  practicalDemonstration: z.string().optional(),
  summary: z.string().min(5).optional(),
});

/**
 * Generates an accessible, everyday-analogy Simplified view for learners who
 * click "Simplify with AI", storing it in `lesson.simplifiedVersion` WITHOUT
 * overwriting the original DomeTrain-style lesson or its coding challenge.
 */
export async function simplifyLessonContent(params: {
  learningPath: LearningPath;
  module: Module;
  lesson: Lesson;
  client?: GeminiClientLike;
}): Promise<Lesson> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('lesson');

  const systemInstruction = `You are a patient beginner tutor translating an existing technical lesson into ultra-simple, plain English.

RULES FOR SIMPLIFIED EXPLANATION:
- Use everyday analogies first (like a coffee shop menu, a bouncer checking IDs, or labeled storage boxes) before introducing technical terms.
- Keep sentences short (10-18 words max) and avoid dense buzzwords.
- Decode every symbol, keyword, or abbreviation in a clean bullet list (\`- **Term**: plain explanation\`). Never output curly-brace blobs like \`{Term1:desc1;Term2:desc2}\`.
- Keep all code blocks accurate and simple; add friendly line-by-line plain-English comments inside existing code examples without inventing new libraries or changing lesson requirements.
- Emit valid JSON strings (never double-escape newlines as literal \`\\\\n\` inside code blocks).`;

  const examplesText =
    params.lesson.codeExamples.length > 0
      ? params.lesson.codeExamples
          .map(
            (ex, idx) =>
              `Example ${idx + 1}: ${ex.title} (${ex.language})\nExplanation: ${ex.explanation}\nCode:\n${ex.code}`
          )
          .join('\n\n')
      : 'No code examples.';

  const prompt = `Create a beginner-friendly Simplified Version of this lesson (keeping technical facts accurate):
- Subject: ${params.learningPath.title} (${params.learningPath.subject})
- Module: ${params.module.title}
- Lesson Title: ${params.lesson.title}
- Original Motivation: ${params.lesson.motivation}
- Original Conceptual Explanation: ${params.lesson.conceptualExplanation}
- Original Step-by-Step Mechanics: ${params.lesson.internalMechanics || 'N/A'}
- Original Practical Walkthrough: ${params.lesson.practicalDemonstration || 'N/A'}
- Original Summary: ${params.lesson.summary || 'N/A'}
- Existing Examples:
${examplesText}`;

  const simplified = await executeWithZodValidation({
    operationName: 'SimplifyLessonStructured',
    schema: SimplifiedLessonSchema,
    generate: (correctionHint) =>
      withGeminiRetry('SimplifyLessonStructured', () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
          config: {
            systemInstruction,
            maxOutputTokens: 4096,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                motivation: { type: Type.STRING },
                conceptualExplanation: { type: Type.STRING },
                internalMechanics: { type: Type.STRING },
                codeExamples: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      title: { type: Type.STRING },
                      language: { type: Type.STRING },
                      code: { type: Type.STRING },
                      explanation: { type: Type.STRING },
                    },
                    required: ['title', 'language', 'code', 'explanation'],
                  },
                },
                practicalDemonstration: { type: Type.STRING },
                summary: { type: Type.STRING },
              },
              required: ['motivation', 'conceptualExplanation'],
            },
          },
        })
      ),
  });

  const stamp = Date.now();
  const simplifiedVersion: SimplifiedLessonVersion = {
    motivation: simplified.motivation,
    conceptualExplanation: simplified.conceptualExplanation,
    ...(simplified.internalMechanics
      ? { internalMechanics: simplified.internalMechanics }
      : {}),
    ...(simplified.codeExamples && simplified.codeExamples.length > 0
      ? {
          codeExamples: simplified.codeExamples
            .filter((ex) => ex.code?.trim().length > 0)
            .map((ex, i) => ({
              id: `ex-simp-${stamp}-${i}`,
              engineeringContext:
                params.lesson.codeExamples[i]?.engineeringContext ??
                'Plain-English simplified walkthrough',
              ...ex,
            })),
        }
      : {}),
    ...(simplified.practicalDemonstration
      ? { practicalDemonstration: simplified.practicalDemonstration }
      : {}),
    ...(simplified.summary ? { summary: simplified.summary } : {}),
    generatedByModel: model,
    generatedAt: new Date().toISOString(),
  };

  return {
    ...params.lesson,
    simplifiedVersion,
  };
}
