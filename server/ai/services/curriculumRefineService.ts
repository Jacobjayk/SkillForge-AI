import { type GenerateContentConfig, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  DraftCurriculumVersion,
  DraftRefineMessage,
  Exercise,
  InstructionalFormat,
  LearningPath,
  Lesson,
  Milestone,
  Module,
} from '../../../shared/types';
import {
  classifyLessonObjectiveForChallenge,
  interactionTypeToPracticeFormat,
} from '../../../shared/challengeUtils';
import { clampEstimatedMinutes } from '../../../src/utils/progression';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { getActiveAIProvider } from '../runtimeContext';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';
import {
  isNonProgrammingSubject,
  normalizeInstructionalFormat,
} from './curriculumService';

const ALLOWED_FORMATS: readonly InstructionalFormat[] = [
  'coding_and_debugging',
  'architecture_and_design',
  'cloud_and_operations',
  'troubleshooting_and_cli',
  'conceptual_and_mathematical',
];

function sanitizeFormat(raw: unknown, fallback: InstructionalFormat, nonProgramming: boolean): InstructionalFormat {
  const normalized = typeof raw === 'string' ? normalizeInstructionalFormat(raw) : fallback;
  let fmt: InstructionalFormat = ALLOWED_FORMATS.includes(normalized as InstructionalFormat)
    ? (normalized as InstructionalFormat)
    : fallback;
  if (nonProgramming && fmt === 'coding_and_debugging') {
    fmt = fallback === 'coding_and_debugging' ? 'architecture_and_design' : fallback;
  }
  return fmt;
}

function inferCodeLanguage(subject: string, format: InstructionalFormat): string {
  if (format === 'conceptual_and_mathematical' || format === 'architecture_and_design') {
    return 'text';
  }
  const s = subject.toLowerCase();
  if (/typescript|\bts\b|next\.js|react/.test(s)) return 'typescript';
  if (/javascript|\bjs\b|node\.js/.test(s)) return 'javascript';
  if (/\bgo\b|golang/.test(s)) return 'go';
  if (/rust/.test(s)) return 'rust';
  if (/c#|csharp|\.net|asp\.net/.test(s)) return 'csharp';
  if (/\bjava\b|spring/.test(s)) return 'java';
  if (/sql|postgres|mysql|sqlite/.test(s)) return 'sql';
  if (format === 'cloud_and_operations' || format === 'troubleshooting_and_cli') {
    if (/docker|k8s|kubernetes|terraform|ci\/cd|github actions|linux|bash/.test(s)) {
      return 'yaml';
    }
  }
  return 'python';
}

export interface RefineLessonDraftInput {
  title: string;
  estimatedMinutes?: number;
  focus?: string;
  format?: InstructionalFormat;
}

export interface RefineModuleDraftInput {
  title: string;
  rationale: string;
  format?: InstructionalFormat;
  lessons: RefineLessonDraftInput[];
}

export type RefineOperation =
  | {
      op: 'update_path';
      title?: string;
      overallObjective?: string;
      suggestedDurationWeeks?: number;
    }
  | {
      op: 'add_milestone';
      title: string;
      outcome: string;
      insertAfterMilestoneId?: string;
      modules: RefineModuleDraftInput[];
    }
  | {
      op: 'update_milestone';
      milestoneId: string;
      title?: string;
      outcome?: string;
    }
  | {
      op: 'remove_milestone';
      milestoneId: string;
    }
  | {
      op: 'add_module';
      milestoneId: string;
      title: string;
      rationale: string;
      format?: InstructionalFormat;
      insertAfterModuleId?: string;
      lessons: RefineLessonDraftInput[];
    }
  | {
      op: 'update_module';
      moduleId: string;
      title?: string;
      rationale?: string;
      format?: InstructionalFormat;
    }
  | {
      op: 'remove_module';
      moduleId: string;
    }
  | {
      op: 'add_lesson';
      moduleId: string;
      title: string;
      estimatedMinutes?: number;
      focus?: string;
      format?: InstructionalFormat;
      insertAfterLessonId?: string;
    }
  | {
      op: 'update_lesson';
      lessonId: string;
      title?: string;
      estimatedMinutes?: number;
      focus?: string;
      format?: InstructionalFormat;
    }
  | {
      op: 'remove_lesson';
      lessonId: string;
    }
  | {
      op: 'move_lesson';
      lessonId: string;
      targetModuleId: string;
      targetIndex?: number;
    };

const LessonDraftInputSchema = z.object({
  title: z.string().trim().min(2).max(200),
  estimatedMinutes: z.number().finite().optional(),
  focus: z.string().trim().max(500).optional(),
  format: z.preprocess(
    normalizeInstructionalFormat,
    z.enum(ALLOWED_FORMATS).optional()
  ),
});

const ModuleDraftInputSchema = z.object({
  title: z.string().trim().min(2).max(200),
  rationale: z.string().trim().min(2).max(800).default('Build verified hands-on skills in this module.'),
  format: z.preprocess(
    normalizeInstructionalFormat,
    z.enum(ALLOWED_FORMATS).optional()
  ),
  lessons: z.array(LessonDraftInputSchema).min(1).max(20),
});

const RefineOperationSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('update_path'),
    title: z.string().trim().min(2).max(240).optional(),
    overallObjective: z.string().trim().min(5).max(1200).optional(),
    suggestedDurationWeeks: z.number().finite().min(1).max(52).optional(),
  }),
  z.object({
    op: z.literal('add_milestone'),
    title: z.string().trim().min(2).max(200),
    outcome: z.string().trim().min(3).max(800),
    insertAfterMilestoneId: z.string().trim().optional(),
    modules: z.array(ModuleDraftInputSchema).min(1).max(12),
  }),
  z.object({
    op: z.literal('update_milestone'),
    milestoneId: z.string().trim().min(1),
    title: z.string().trim().min(2).max(200).optional(),
    outcome: z.string().trim().min(3).max(800).optional(),
  }),
  z.object({
    op: z.literal('remove_milestone'),
    milestoneId: z.string().trim().min(1),
  }),
  z.object({
    op: z.literal('add_module'),
    milestoneId: z.string().trim().min(1),
    title: z.string().trim().min(2).max(200),
    rationale: z
      .string()
      .trim()
      .min(2)
      .max(800)
      .default('Build verified hands-on skills in this module.'),
    format: z.preprocess(
      normalizeInstructionalFormat,
      z.enum(ALLOWED_FORMATS).optional()
    ),
    insertAfterModuleId: z.string().trim().optional(),
    lessons: z.array(LessonDraftInputSchema).min(1).max(20),
  }),
  z.object({
    op: z.literal('update_module'),
    moduleId: z.string().trim().min(1),
    title: z.string().trim().min(2).max(200).optional(),
    rationale: z.string().trim().min(2).max(800).optional(),
    format: z.preprocess(
      normalizeInstructionalFormat,
      z.enum(ALLOWED_FORMATS).optional()
    ),
  }),
  z.object({
    op: z.literal('remove_module'),
    moduleId: z.string().trim().min(1),
  }),
  z.object({
    op: z.literal('add_lesson'),
    moduleId: z.string().trim().min(1),
    title: z.string().trim().min(2).max(200),
    estimatedMinutes: z.number().finite().optional(),
    focus: z.string().trim().max(500).optional(),
    format: z.preprocess(
      normalizeInstructionalFormat,
      z.enum(ALLOWED_FORMATS).optional()
    ),
    insertAfterLessonId: z.string().trim().optional(),
  }),
  z.object({
    op: z.literal('update_lesson'),
    lessonId: z.string().trim().min(1),
    title: z.string().trim().min(2).max(200).optional(),
    estimatedMinutes: z.number().finite().optional(),
    focus: z.string().trim().max(500).optional(),
    format: z.preprocess(
      normalizeInstructionalFormat,
      z.enum(ALLOWED_FORMATS).optional()
    ),
  }),
  z.object({
    op: z.literal('remove_lesson'),
    lessonId: z.string().trim().min(1),
  }),
  z.object({
    op: z.literal('move_lesson'),
    lessonId: z.string().trim().min(1),
    targetModuleId: z.string().trim().min(1),
    targetIndex: z.number().finite().optional(),
  }),
]);

function normalizeOperationItem(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const item = { ...(raw as Record<string, unknown>) };
  const rawOp = item.op ?? item.type ?? item.action ?? item.operation;
  if (typeof rawOp === 'string') {
    item.op = rawOp.trim().toLowerCase().replace(/[\s-]+/g, '_');
  }
  if (!item.milestoneId && typeof item.milestone_id === 'string') {
    item.milestoneId = item.milestone_id;
  }
  if (!item.moduleId && typeof item.module_id === 'string') {
    item.moduleId = item.module_id;
  }
  if (!item.lessonId && typeof item.lesson_id === 'string') {
    item.lessonId = item.lesson_id;
  }
  if (!item.targetModuleId && typeof item.target_module_id === 'string') {
    item.targetModuleId = item.target_module_id;
  }
  if (!item.insertAfterMilestoneId && typeof item.insert_after_milestone_id === 'string') {
    item.insertAfterMilestoneId = item.insert_after_milestone_id;
  }
  if (!item.insertAfterModuleId && typeof item.insert_after_module_id === 'string') {
    item.insertAfterModuleId = item.insert_after_module_id;
  }
  if (!item.insertAfterLessonId && typeof item.insert_after_lesson_id === 'string') {
    item.insertAfterLessonId = item.insert_after_lesson_id;
  }
  if (!item.focus && typeof item.objectiveStatement === 'string') {
    item.focus = item.objectiveStatement;
  }
  return item;
}

function normalizeRefinePayload(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  const reply =
    obj.assistantReply ?? obj.reply ?? obj.answer ?? obj.message ?? obj.explanation;
  if (typeof reply === 'string') {
    obj.assistantReply = reply.trim();
  }
  if (!obj.changeLabel && typeof obj.label === 'string') {
    obj.changeLabel = obj.label;
  }
  const rawOps = Array.isArray(obj.operations)
    ? obj.operations
    : Array.isArray(obj.changes)
      ? obj.changes
      : Array.isArray(obj.edits)
        ? obj.edits
        : Array.isArray(obj.patches)
          ? obj.patches
          : undefined;
  if (rawOps !== undefined) {
    obj.operations = rawOps.map(normalizeOperationItem);
  }
  const rawMode =
    typeof obj.mode === 'string' ? obj.mode.trim().toLowerCase() : undefined;
  if (rawMode === 'patch') {
    obj.mode = 'patch';
  } else if (rawMode === 'answer') {
    obj.mode =
      Array.isArray(obj.operations) && obj.operations.length > 0
        ? 'patch'
        : 'answer';
  } else if (rawMode === undefined) {
    obj.mode =
      Array.isArray(obj.operations) && obj.operations.length > 0
        ? 'patch'
        : 'answer';
  }
  return obj;
}

export const CurriculumRefineResponseSchema = z.preprocess(
  normalizeRefinePayload,
  z
    .object({
      mode: z.enum(['answer', 'patch']),
      assistantReply: z.string().trim().min(1).max(3000),
      changeLabel: z.string().trim().max(100).optional(),
      operations: z.array(RefineOperationSchema).max(40),
    })
    .superRefine((data, ctx) => {
      if (data.mode === 'patch' && data.operations.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['operations'],
          message: 'Patch mode requires at least one operation.',
        });
      }
    })
);

function buildPendingMicroLesson(params: {
  id: string;
  moduleId: string;
  moduleTitle: string;
  subject: string;
  orderIndex: number;
  title: string;
  estimatedMinutes?: number;
  focus?: string;
  format: InstructionalFormat;
  nonProgramming: boolean;
  previousTitle?: string;
}): Lesson {
  const {
    id,
    moduleId,
    moduleTitle,
    subject,
    orderIndex,
    title,
    format,
    nonProgramming,
    previousTitle,
  } = params;
  const minutes = clampEstimatedMinutes(params.estimatedMinutes, 5, 45, 10);
  const objective =
    params.focus?.trim() ||
    `Implement and verify ${title} within ${moduleTitle}.`;
  const measurableCriteria = `Verified working solution demonstrating ${title}.`;
  const objectiveProf = classifyLessonObjectiveForChallenge({
    subject,
    lessonTitle: title,
    lessonFormat: format,
    objectives: [objective, measurableCriteria],
    nonProgramming,
  });
  const interactionType = objectiveProf.recommendedInteractionType;
  const responseFormat = interactionTypeToPracticeFormat(interactionType);
  const isCode = interactionType === 'code_editor' || interactionType === 'debugging';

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
                : isCode
                  ? 'sandbox_execution'
                  : 'ai_rubric';

  const now = new Date().toISOString();
  return {
    id,
    moduleId,
    orderIndex,
    title: title.trim(),
    estimatedMinutes: minutes,
    format,
    objectives: [
      {
        id: `obj-${id}-0`,
        statement: objective,
        measurableCriteria,
      },
    ],
    prerequisites: previousTitle ? [previousTitle] : [],
    motivation: `Mastering ${title} builds practical fluency in ${subject}. Full plain-English walkthrough and bite-sized examples load automatically when you open this lesson.`,
    problemSolved: `Eliminates guesswork when applying ${title} in real ${subject} workflows.`,
    relationToPrevious: previousTitle
      ? `Builds directly on ${previousTitle} within ${moduleTitle}.`
      : `Core hands-on unit inside ${moduleTitle}.`,
    conceptualExplanation: `${objective} Open this lesson in Classroom to load the full plain-English explanation and worked examples.`,
    internalMechanics: `1. Review ${title}.\n2. Implement ${objective}.\n3. Verify against: ${measurableCriteria}.`,
    whenToUse: `Use these techniques whenever your ${subject} workflow involves ${title}.`,
    commonMistakes: [
      `Skipping input or boundary verification when implementing ${title}.`,
    ],
    practicalApplications: [
      `Applying ${title} in production ${subject} workflows.`,
    ],
    tradeoffsAndAlternatives: [
      {
        approach: `Structured ${title} Workflow`,
        pros: 'Predictable, testable, and easy to maintain.',
        cons: 'Requires explicit setup upfront.',
        whenToUse: `Default approach for ${subject} tasks involving ${title}.`,
      },
    ],
    diagram: {
      title: `${title} Flow`,
      nodes: [
        { id: 'n1', label: 'Input / Setup', role: `Prepare inputs for ${title}` },
        { id: 'n2', label: title, role: objective },
        { id: 'n3', label: 'Verified Output', role: measurableCriteria },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'applies' },
        { from: 'n2', to: 'n3', label: 'produces' },
      ],
    },
    codeExamples: [],
    practicalDemonstration: `${objective} Verify against: ${measurableCriteria}.`,
    exercises: [
      {
        id: `exe-${id}-0`,
        lessonId: id,
        title: `Apply ${title}`,
        type: nonProgramming
          ? 'design'
          : interactionType === 'debugging'
            ? 'debugging'
            : interactionType === 'scenario'
              ? 'design'
              : 'guided',
        interactionType,
        prompt: `${objective} Complete the deliverable so it satisfies: ${measurableCriteria}.`,
        ...(isCode ? { language: inferCodeLanguage(subject, format) } : {}),
        acceptanceCriteria: [measurableCriteria],
        hints: [`Focus on the core goal: ${objective}`],
        verificationMode:
          evaluationStrategy === 'sandbox_execution'
            ? 'sandbox_execution'
            : evaluationStrategy === 'ai_rubric'
              ? 'ai_rubric'
              : 'deterministic_js',
        responseFormat,
        evaluationStrategy,
      },
    ],
    summary: `Applied ${title} toward: ${objective}`,
    resources: [],
    acceptanceCriteria: [measurableCriteria],
    generatedByModel: 'outline_pending_expansion',
    generatedAt: now,
  };
}

function buildModuleFromInput(params: {
  moduleId: string;
  milestoneId: string;
  orderIndex: number;
  subject: string;
  nonProgramming: boolean;
  defaultCompId: string;
  stamp: number;
  seqRef: { value: number };
  input: RefineModuleDraftInput;
}): Module {
  const {
    moduleId,
    milestoneId,
    orderIndex,
    subject,
    nonProgramming,
    defaultCompId,
    stamp,
    seqRef,
    input,
  } = params;
  const modFormat = sanitizeFormat(
    input.format,
    nonProgramming ? 'architecture_and_design' : 'coding_and_debugging',
    nonProgramming
  );

  let prevTitle: string | undefined;
  const lessons: Lesson[] = input.lessons.slice(0, 20).map((lesIn, idx) => {
    const lesId = `les-ref-${stamp}-${++seqRef.value}`;
    const lesFormat = sanitizeFormat(lesIn.format, modFormat, nonProgramming);
    const built = buildPendingMicroLesson({
      id: lesId,
      moduleId,
      moduleTitle: input.title,
      subject,
      orderIndex: idx,
      title: lesIn.title,
      estimatedMinutes: lesIn.estimatedMinutes,
      focus: lesIn.focus,
      format: lesFormat,
      nonProgramming,
      previousTitle: prevTitle,
    });
    prevTitle = built.title;
    return built;
  });

  const estimatedMinutes = lessons.reduce((s, l) => s + l.estimatedMinutes, 0);
  return {
    id: moduleId,
    milestoneId,
    orderIndex,
    title: input.title.trim(),
    rationale: input.rationale.trim(),
    estimatedMinutes: Math.max(10, estimatedMinutes),
    format: modFormat,
    curriculumTier: 'essential',
    prerequisiteModuleIds: [],
    competencyIds: [defaultCompId],
    lessons,
    practicalAssignment: {
      id: `pa-ref-${stamp}-${++seqRef.value}`,
      title: `Applied Lab: ${input.title.trim()}`,
      scenario: `Apply the skills from ${input.title.trim()} in a cohesive ${subject} workflow.`,
      deliverables: [`Working implementation covering ${input.title.trim()}`],
      acceptanceCriteria: ['Passes verification checks and handles invalid inputs cleanly'],
    },
  };
}

function findModule(milestones: Milestone[], moduleId: string) {
  for (let msIdx = 0; msIdx < milestones.length; msIdx++) {
    const ms = milestones[msIdx];
    const modIdx = ms.modules.findIndex((m) => m.id === moduleId);
    if (modIdx !== -1) {
      return { milestone: ms, msIdx, module: ms.modules[modIdx], modIdx };
    }
  }
  return null;
}

function findLesson(milestones: Milestone[], lessonId: string) {
  for (let msIdx = 0; msIdx < milestones.length; msIdx++) {
    const ms = milestones[msIdx];
    for (let modIdx = 0; modIdx < ms.modules.length; modIdx++) {
      const mod = ms.modules[modIdx];
      const lesIdx = mod.lessons.findIndex((l) => l.id === lessonId);
      if (lesIdx !== -1) {
        return {
          milestone: ms,
          msIdx,
          module: mod,
          modIdx,
          lesson: mod.lessons[lesIdx],
          lesIdx,
        };
      }
    }
  }
  return null;
}

function reconcilePathMetadata(path: LearningPath): void {
  path.milestones.forEach((ms, msIdx) => {
    ms.orderIndex = msIdx;
    ms.modules.forEach((mod, modIdx) => {
      mod.milestoneId = ms.id;
      mod.orderIndex = modIdx;
      mod.lessons.forEach((les, lesIdx) => {
        les.moduleId = mod.id;
        les.orderIndex = lesIdx;
      });
      const modMins = mod.lessons.reduce((s, l) => s + l.estimatedMinutes, 0);
      if (modMins > 0) {
        mod.estimatedMinutes = modMins;
      }
    });
    const msMins = ms.modules.reduce((s, m) => s + m.estimatedMinutes, 0);
    if (msMins > 0) {
      ms.estimatedHours = Math.max(1, Math.round(msMins / 60));
    }
  });
  path.updatedAt = new Date().toISOString();
}

export function createDraftVersionSnapshot(
  path: LearningPath,
  meta: {
    versionNumber: number;
    label: string;
    summary: string;
    basedOnVersionId?: string;
    changedLessonIds?: string[];
    changedModuleIds?: string[];
  }
): DraftCurriculumVersion {
  const milestones = structuredClone(path.milestones);
  const moduleCount = milestones.reduce((s, ms) => s + ms.modules.length, 0);
  const lessonCount = milestones.reduce(
    (s, ms) => s + ms.modules.reduce((mS, m) => mS + m.lessons.length, 0),
    0
  );
  const totalMinutes = milestones.reduce(
    (s, ms) =>
      s +
      ms.modules.reduce(
        (mS, m) => mS + m.lessons.reduce((lS, l) => lS + l.estimatedMinutes, 0),
        0
      ),
    0
  );

  return {
    id: `ver-${meta.versionNumber}-${Date.now()}`,
    versionNumber: meta.versionNumber,
    label: meta.label,
    summary: meta.summary,
    createdAt: new Date().toISOString(),
    ...(meta.basedOnVersionId ? { basedOnVersionId: meta.basedOnVersionId } : {}),
    title: path.title,
    overallObjective: path.overallObjective,
    suggestedDurationWeeks: path.suggestedDurationWeeks,
    milestones,
    lessonCount,
    moduleCount,
    totalMinutes,
    ...(meta.changedLessonIds && meta.changedLessonIds.length > 0
      ? { changedLessonIds: [...meta.changedLessonIds] }
      : {}),
    ...(meta.changedModuleIds && meta.changedModuleIds.length > 0
      ? { changedModuleIds: [...meta.changedModuleIds] }
      : {}),
  };
}

export function applyCurriculumRefineOperations(
  path: LearningPath,
  operations: RefineOperation[]
): {
  updatedPath: LearningPath;
  changedLessonIds: string[];
  changedModuleIds: string[];
  appliedCount: number;
} {
  const updatedPath = structuredClone(path);
  const nonProgramming = isNonProgrammingSubject(updatedPath.subject);
  const defaultCompId =
    updatedPath.milestones[0]?.modules[0]?.competencyIds[0] ?? 'comp-0';
  const changedLessonSet = new Set<string>();
  const changedModuleSet = new Set<string>();
  const stamp = Date.now();
  const seqRef = { value: 0 };
  let appliedCount = 0;

  for (let opIdx = 0; opIdx < operations.length; opIdx++) {
    const op = operations[opIdx];
    switch (op.op) {
      case 'update_path': {
        let touched = false;
        if (op.title?.trim()) {
          updatedPath.title = op.title.trim();
          touched = true;
        }
        if (op.overallObjective?.trim()) {
          updatedPath.overallObjective = op.overallObjective.trim();
          touched = true;
        }
        if (typeof op.suggestedDurationWeeks === 'number' && Number.isFinite(op.suggestedDurationWeeks)) {
          updatedPath.suggestedDurationWeeks = Math.max(
            1,
            Math.min(52, Math.round(op.suggestedDurationWeeks))
          );
          touched = true;
        }
        if (touched) appliedCount++;
        break;
      }

      case 'add_milestone': {
        if (updatedPath.milestones.length >= 12) break;
        const msId = `ms-ref-${stamp}-${++seqRef.value}`;
        const builtModules = op.modules.slice(0, 12).map((modIn, modIdx) => {
          const modId = `mod-ref-${stamp}-${++seqRef.value}`;
          const mod = buildModuleFromInput({
            moduleId: modId,
            milestoneId: msId,
            orderIndex: modIdx,
            subject: updatedPath.subject,
            nonProgramming,
            defaultCompId,
            stamp,
            seqRef,
            input: modIn,
          });
          changedModuleSet.add(mod.id);
          mod.lessons.forEach((l) => changedLessonSet.add(l.id));
          return mod;
        });
        const newMs: Milestone = {
          id: msId,
          learningPathId: updatedPath.id,
          orderIndex: updatedPath.milestones.length,
          title: op.title.trim(),
          outcome: op.outcome.trim(),
          completionCriteria: [`Complete all modules in ${op.title.trim()}`],
          estimatedHours: 1,
          modules: builtModules,
        };
        const afterIdx = op.insertAfterMilestoneId
          ? updatedPath.milestones.findIndex((m) => m.id === op.insertAfterMilestoneId)
          : -1;
        if (afterIdx !== -1) {
          updatedPath.milestones.splice(afterIdx + 1, 0, newMs);
        } else {
          updatedPath.milestones.push(newMs);
        }
        appliedCount++;
        break;
      }

      case 'update_milestone': {
        const ms = updatedPath.milestones.find((m) => m.id === op.milestoneId);
        if (!ms) break;
        let touched = false;
        if (op.title?.trim()) {
          ms.title = op.title.trim();
          touched = true;
        }
        if (op.outcome?.trim()) {
          ms.outcome = op.outcome.trim();
          touched = true;
        }
        if (touched) appliedCount++;
        break;
      }

      case 'remove_milestone': {
        if (updatedPath.milestones.length <= 1) break;
        const idx = updatedPath.milestones.findIndex((m) => m.id === op.milestoneId);
        if (idx === -1) break;
        updatedPath.milestones.splice(idx, 1);
        appliedCount++;
        break;
      }

      case 'add_module': {
        const ms = updatedPath.milestones.find((m) => m.id === op.milestoneId);
        if (!ms || ms.modules.length >= 12) break;
        const modId = `mod-ref-${stamp}-${++seqRef.value}`;
        const built = buildModuleFromInput({
          moduleId: modId,
          milestoneId: ms.id,
          orderIndex: ms.modules.length,
          subject: updatedPath.subject,
          nonProgramming,
          defaultCompId: ms.modules[0]?.competencyIds[0] ?? defaultCompId,
          stamp,
          seqRef,
          input: {
            title: op.title,
            rationale: op.rationale,
            format: op.format,
            lessons: op.lessons,
          },
        });
        const afterIdx = op.insertAfterModuleId
          ? ms.modules.findIndex((m) => m.id === op.insertAfterModuleId)
          : -1;
        if (afterIdx !== -1) {
          ms.modules.splice(afterIdx + 1, 0, built);
        } else {
          ms.modules.push(built);
        }
        changedModuleSet.add(built.id);
        built.lessons.forEach((l) => changedLessonSet.add(l.id));
        appliedCount++;
        break;
      }

      case 'update_module': {
        const found = findModule(updatedPath.milestones, op.moduleId);
        if (!found) break;
        let touched = false;
        if (op.title?.trim()) {
          found.module.title = op.title.trim();
          touched = true;
        }
        if (op.rationale?.trim()) {
          found.module.rationale = op.rationale.trim();
          touched = true;
        }
        if (op.format) {
          found.module.format = sanitizeFormat(op.format, found.module.format, nonProgramming);
          touched = true;
        }
        if (touched) {
          changedModuleSet.add(found.module.id);
          appliedCount++;
        }
        break;
      }

      case 'remove_module': {
        const found = findModule(updatedPath.milestones, op.moduleId);
        if (!found) break;
        const hasPendingAddModule = operations
          .slice(opIdx + 1)
          .some(
            (nextOp) =>
              nextOp.op === 'add_module' &&
              nextOp.milestoneId === found.milestone.id
          );
        if (found.milestone.modules.length <= 1 && !hasPendingAddModule) break;
        found.milestone.modules.splice(found.modIdx, 1);
        appliedCount++;
        break;
      }

      case 'add_lesson': {
        const found = findModule(updatedPath.milestones, op.moduleId);
        if (!found || found.module.lessons.length >= 20) break;
        const mod = found.module;
        const lesId = `les-ref-${stamp}-${++seqRef.value}`;
        const afterIdx = op.insertAfterLessonId
          ? mod.lessons.findIndex((l) => l.id === op.insertAfterLessonId)
          : -1;
        const insertIdx = afterIdx !== -1 ? afterIdx + 1 : mod.lessons.length;
        const previousTitle =
          insertIdx > 0 ? mod.lessons[insertIdx - 1]?.title : undefined;
        const format = sanitizeFormat(op.format, mod.format, nonProgramming);
        const built = buildPendingMicroLesson({
          id: lesId,
          moduleId: mod.id,
          moduleTitle: mod.title,
          subject: updatedPath.subject,
          orderIndex: insertIdx,
          title: op.title,
          estimatedMinutes: op.estimatedMinutes,
          focus: op.focus,
          format,
          nonProgramming,
          previousTitle,
        });
        mod.lessons.splice(insertIdx, 0, built);
        changedModuleSet.add(mod.id);
        changedLessonSet.add(built.id);
        appliedCount++;
        break;
      }

      case 'update_lesson': {
        const found = findLesson(updatedPath.milestones, op.lessonId);
        if (!found) break;
        const { module: mod, lesson } = found;
        let touched = false;
        if (op.title?.trim()) {
          lesson.title = op.title.trim();
          touched = true;
        }
        if (typeof op.estimatedMinutes === 'number' && Number.isFinite(op.estimatedMinutes)) {
          lesson.estimatedMinutes = clampEstimatedMinutes(
            op.estimatedMinutes,
            5,
            45,
            lesson.estimatedMinutes
          );
          touched = true;
        }
        if (op.focus?.trim()) {
          const cleanFocus = op.focus.trim();
          if (lesson.objectives[0]) {
            lesson.objectives[0].statement = cleanFocus;
          } else {
            lesson.objectives = [
              {
                id: `obj-${lesson.id}-0`,
                statement: cleanFocus,
                measurableCriteria: `Verified output demonstrating ${lesson.title}.`,
              },
            ];
          }
          if (lesson.generatedByModel === 'outline_pending_expansion' && lesson.exercises[0]) {
            lesson.exercises[0].prompt = `${cleanFocus} Complete the implementation cleanly.`;
          }
          touched = true;
        }
        if (op.format) {
          lesson.format = sanitizeFormat(op.format, mod.format, nonProgramming);
          touched = true;
        }
        if (touched) {
          changedModuleSet.add(mod.id);
          changedLessonSet.add(lesson.id);
          appliedCount++;
        }
        break;
      }

      case 'remove_lesson': {
        const found = findLesson(updatedPath.milestones, op.lessonId);
        if (!found) break;
        if (found.module.lessons.length <= 1) break;
        found.module.lessons.splice(found.lesIdx, 1);
        changedModuleSet.add(found.module.id);
        appliedCount++;
        break;
      }

      case 'move_lesson': {
        const source = findLesson(updatedPath.milestones, op.lessonId);
        const target = findModule(updatedPath.milestones, op.targetModuleId);
        if (!source || !target) break;
        const sameModule = source.module.id === target.module.id;
        if (!sameModule && source.module.lessons.length <= 1) break;
        const [moved] = source.module.lessons.splice(source.lesIdx, 1);
        if (!moved) break;
        const rawIdx =
          typeof op.targetIndex === 'number' && Number.isFinite(op.targetIndex)
            ? Math.max(0, Math.min(target.module.lessons.length, Math.round(op.targetIndex)))
            : target.module.lessons.length;
        moved.moduleId = target.module.id;
        target.module.lessons.splice(rawIdx, 0, moved);
        changedModuleSet.add(source.module.id);
        changedModuleSet.add(target.module.id);
        changedLessonSet.add(moved.id);
        appliedCount++;
        break;
      }
    }
  }

  reconcilePathMetadata(updatedPath);
  return {
    updatedPath,
    changedLessonIds: Array.from(changedLessonSet),
    changedModuleIds: Array.from(changedModuleSet),
    appliedCount,
  };
}

function trimCompact(value: string, maxLen: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
}

function serializeCompactOutline(path: LearningPath) {
  const totalLessons = countPathLessons(path);
  const includeLessonFocus = totalLessons <= 30;
  return {
    title: path.title,
    subject: path.subject,
    overallObjective: trimCompact(path.overallObjective, 240),
    suggestedDurationWeeks: path.suggestedDurationWeeks,
    milestones: path.milestones.map((ms) => ({
      milestoneId: ms.id,
      title: ms.title,
      outcome: trimCompact(ms.outcome, 160),
      estimatedHours: ms.estimatedHours,
      modules: ms.modules.map((mod) => ({
        moduleId: mod.id,
        title: mod.title,
        rationale: trimCompact(mod.rationale, 140),
        format: mod.format,
        estimatedMinutes: mod.estimatedMinutes,
        lessons: mod.lessons.map((les) => ({
          lessonId: les.id,
          title: les.title,
          estimatedMinutes: les.estimatedMinutes,
          ...(les.format !== mod.format ? { format: les.format } : {}),
          ...(includeLessonFocus
            ? { focus: trimCompact(les.objectives[0]?.statement ?? '', 100) }
            : {}),
        })),
      })),
    })),
  };
}

const SUPPORTED_REFINE_OPS = [
  'update_path',
  'add_milestone',
  'update_milestone',
  'remove_milestone',
  'add_module',
  'update_module',
  'remove_module',
  'add_lesson',
  'update_lesson',
  'remove_lesson',
  'move_lesson',
] as const;

const LESSON_DRAFT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    estimatedMinutes: { type: Type.NUMBER },
    focus: { type: Type.STRING },
    format: { type: Type.STRING, enum: [...ALLOWED_FORMATS] },
  },
  required: ['title'],
};

const MODULE_DRAFT_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING },
    rationale: { type: Type.STRING },
    format: { type: Type.STRING, enum: [...ALLOWED_FORMATS] },
    lessons: { type: Type.ARRAY, items: LESSON_DRAFT_SCHEMA },
  },
  required: ['title', 'lessons'],
};

const REFINE_OPERATION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    op: { type: Type.STRING, enum: [...SUPPORTED_REFINE_OPS] },
    title: { type: Type.STRING },
    overallObjective: { type: Type.STRING },
    suggestedDurationWeeks: { type: Type.NUMBER },
    milestoneId: { type: Type.STRING },
    outcome: { type: Type.STRING },
    insertAfterMilestoneId: { type: Type.STRING },
    moduleId: { type: Type.STRING },
    rationale: { type: Type.STRING },
    format: { type: Type.STRING, enum: [...ALLOWED_FORMATS] },
    insertAfterModuleId: { type: Type.STRING },
    lessonId: { type: Type.STRING },
    estimatedMinutes: { type: Type.NUMBER },
    focus: { type: Type.STRING },
    insertAfterLessonId: { type: Type.STRING },
    targetModuleId: { type: Type.STRING },
    targetIndex: { type: Type.NUMBER },
    lessons: { type: Type.ARRAY, items: LESSON_DRAFT_SCHEMA },
    modules: { type: Type.ARRAY, items: MODULE_DRAFT_SCHEMA },
  },
  required: ['op'],
};

function countPathLessons(path: LearningPath): number {
  return path.milestones.reduce(
    (s, ms) => s + ms.modules.reduce((mS, m) => mS + m.lessons.length, 0),
    0
  );
}

export async function refineDraftCurriculum(params: {
  path: LearningPath;
  message: string;
  history?: Pick<DraftRefineMessage, 'role' | 'content'>[];
  client?: GeminiClientLike;
}): Promise<{
  mode: 'answer' | 'patch';
  assistantReply: string;
  changeLabel?: string;
  changeSummary?: string;
  updatedPath: LearningPath;
  changedLessonIds: string[];
  changedModuleIds: string[];
  appliedCount: number;
}> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('curriculum');
  const nonProgramming = isNonProgrammingSubject(params.path.subject);
  const compactOutline = serializeCompactOutline(params.path);

  const historyLines = (params.history ?? [])
    .slice(-8)
    .map((h) => `${h.role === 'user' ? 'Learner' : 'Coach'}: ${h.content}`)
    .join('\n');

  const systemInstruction = `You are the SkillForge AI Draft Curriculum Copilot.
The learner is reviewing their generated draft curriculum before activating it. They can either:
1. ASK QUESTIONS about the draft ("Why is X here?", "Does this cover Y?", "Is the pacing right?") -> set "mode": "answer" and "operations": [].
2. REQUEST EDITS, ADDITIONS, REMOVALS, OR REORDERING ("Replace Fly.io with Cloud Run", "Add a module on SSE streaming", "Move mocking before CI", "Make lessons shorter") -> set "mode": "patch" and provide minimal, targeted patch operations using exact IDs from the provided outline.

Rules for patch operations (all JSON keys MUST be double-quoted):
- Supported "op" values:
  * "update_path": fields "op", optional "title", "overallObjective", "suggestedDurationWeeks"
  * "add_milestone": fields "op", "title", "outcome", optional "insertAfterMilestoneId", "modules" (array of { "title", "rationale", optional "format", "lessons" })
  * "update_milestone": fields "op", "milestoneId", optional "title", "outcome"
  * "remove_milestone": fields "op", "milestoneId"
  * "add_module": fields "op", "milestoneId", "title", "rationale", optional "format", optional "insertAfterModuleId", "lessons" (array of { "title", optional "estimatedMinutes", optional "focus", optional "format" })
  * "update_module": fields "op", "moduleId", optional "title", "rationale", "format"
  * "remove_module": fields "op", "moduleId"
  * "add_lesson": fields "op", "moduleId", "title", optional "estimatedMinutes", optional "focus", optional "format", optional "insertAfterLessonId"
  * "update_lesson": fields "op", "lessonId", optional "title", optional "estimatedMinutes", optional "focus", optional "format"
  * "remove_lesson": fields "op", "lessonId"
  * "move_lesson": fields "op", "lessonId", "targetModuleId", optional "targetIndex"
- NEVER invent IDs for existing milestones/modules/lessons — copy exact "milestoneId", "moduleId", and "lessonId" values from the outline JSON.
- Note: An omitted lesson "format" inherits its parent module's "format".
- Keep micro-lessons atomic (5-15 minutes each).
- For multi-module refactors, stay compact so the full JSON fits without truncation: keep each "rationale" <= 140 chars, each lesson "focus" <= 100 chars, and 3-6 concise lessons per newly added module.
- Keep real-world setup lessons (CLI installs, cloud account/auth, local project init) concise (5-10m) with clear verification steps.
${
  nonProgramming
    ? '- CRITICAL FOR NON-PROGRAMMING SUBJECT: NEVER assign "format": "coding_and_debugging".'
    : ''
}
- Provide a short 3-6 word "changeLabel" when "mode": "patch" (e.g., "Added SSE streaming module", "Swapped Fly.io for Cloud Run").
- Output format requirement: Return ONLY ONE valid RFC 8259 JSON object with all keys double-quoted, no markdown fences, no bullet lists, and no text outside the JSON object.

Example strict JSON output:
{"mode":"patch","assistantReply":"Replaced the old module with RAG Fundamentals.","changeLabel":"Added RAG module","operations":[{"op":"remove_module","moduleId":"mod-123"},{"op":"add_module","milestoneId":"ms-1","title":"RAG Fundamentals","rationale":"Build retrieval-augmented LLM pipelines.","format":"coding_and_debugging","lessons":[{"title":"Chunking Strategies","estimatedMinutes":12,"focus":"Split documents with overlap for high-recall retrieval","format":"coding_and_debugging"}]}]}`;

  const prompt = `Current Draft Curriculum Outline:
${JSON.stringify(compactOutline)}

${historyLines ? `Recent Conversation:\n${historyLines}\n\n` : ''}Learner Request:
${params.message}`;

  const REFINE_ADAPTER_TIMEOUT_MS = 150_000;
  const REFINE_OUTER_TIMEOUT_MS = 155_000;

  const isFallbackChain =
    Boolean((ai as { isFallbackChain?: boolean }).isFallbackChain) ||
    Boolean(
      (getActiveAIProvider() as { isFallbackChain?: boolean } | undefined)
        ?.isFallbackChain
    );
  const transportMaxAttempts = isFallbackChain ? 1 : 2;

  const parsed = await executeWithZodValidation({
    operationName: 'CurriculumDraftRefine',
    schema: CurriculumRefineResponseSchema,
    maxAttempts: 3,
    allowTruncatedRecovery: false,
    generate: (correctionHint) =>
      withGeminiRetry(
        'CurriculumDraftRefine',
        () =>
          ai.models.generateContent({
            model,
            contents: `${
              correctionHint
                ? `CORRECTION REQUIRED: ${correctionHint} Keep operations concise (3-5 lessons per new module, short focus strings) and return ONLY one strict RFC 8259 JSON object with double-quoted keys.\n\n`
                : ''
            }${prompt}`,
            config: {
              systemInstruction,
              maxOutputTokens: 8192,
              timeoutMs: REFINE_ADAPTER_TIMEOUT_MS,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  mode: { type: Type.STRING, enum: ['answer', 'patch'] },
                  assistantReply: { type: Type.STRING },
                  changeLabel: { type: Type.STRING },
                  operations: {
                    type: Type.ARRAY,
                    items: REFINE_OPERATION_SCHEMA,
                  },
                },
                required: ['mode', 'assistantReply', 'operations'],
              },
            } as GenerateContentConfig,
          }),
        transportMaxAttempts,
        REFINE_OUTER_TIMEOUT_MS
      ),
  });

  if (parsed.mode === 'answer' || parsed.operations.length === 0) {
    return {
      mode: 'answer',
      assistantReply: parsed.assistantReply,
      updatedPath: params.path,
      changedLessonIds: [],
      changedModuleIds: [],
      appliedCount: 0,
    };
  }

  const beforeLessons = countPathLessons(params.path);
  const applied = applyCurriculumRefineOperations(params.path, parsed.operations);
  if (applied.appliedCount === 0) {
    return {
      mode: 'answer',
      assistantReply: parsed.assistantReply,
      updatedPath: params.path,
      changedLessonIds: [],
      changedModuleIds: [],
      appliedCount: 0,
    };
  }

  const afterLessons = countPathLessons(applied.updatedPath);
  const delta = afterLessons - beforeLessons;
  const totalMinutes = applied.updatedPath.milestones.reduce(
    (s, ms) => s + ms.modules.reduce((mS, m) => mS + m.estimatedMinutes, 0),
    0
  );
  const totalHours = Math.max(1, Math.round((totalMinutes / 60) * 10) / 10);
  const deltaText =
    delta > 0 ? `+${delta} lessons` : delta < 0 ? `${delta} lessons` : 'updated structure';
  const changeSummary = `${deltaText} · ${afterLessons} total (~${totalHours}h)`;

  return {
    mode: 'patch',
    assistantReply: parsed.assistantReply,
    changeLabel: parsed.changeLabel?.trim() || 'AI refinement',
    changeSummary,
    updatedPath: applied.updatedPath,
    changedLessonIds: applied.changedLessonIds,
    changedModuleIds: applied.changedModuleIds,
    appliedCount: applied.appliedCount,
  };
}
