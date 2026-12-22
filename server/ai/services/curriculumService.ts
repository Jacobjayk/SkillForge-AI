import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import {
  CHALLENGE_INTERACTION_TYPES,
  type Assessment,
  type AssessmentQuestion,
  type AssessmentQuestionType,
  type ChallengeInteractionType,
  type Competency,
  type DiagnosticTurnResponse,
  type Exercise,
  type InstructionalFormat,
  type LabLanguage,
  type LearningGoal,
  type LearningPath,
  type Module,
  type PracticeExerciseFormat,
  type TopicCoverageReport,
} from '../../../shared/types';
import {
  classifyLessonObjectiveForChallenge,
  interactionTypeToPracticeFormat,
  parseChallengeInteractionType,
  resolveChallengeInteractionType,
} from '../../../shared/challengeUtils';
import { clampEstimatedMinutes } from '../../../src/utils/progression';
import { GeminiServiceError, getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';
import {
  buildPathCorpus,
  evaluateExpectedTopicCoverage,
  findMatchingDomainDescriptor,
} from './topicCoverageService';
import { isSetupConfirmationLesson } from '../../adaptive/practiceSelector';
import {
  extractAndNormalizeChallengeTask,
  repairStarterCode,
  validateAndPrepareStarterCode,
  validateGeneratedChallenge,
} from '../../adaptive/challengeContract';
import {
  auditCodeChallengeDependencies,
  verifyExecutableCodeChallenge,
} from '../../adaptive/codeChallengeVerifier';

const INSTRUCTIONAL_FORMATS = [
  'coding_and_debugging',
  'architecture_and_design',
  'cloud_and_operations',
  'troubleshooting_and_cli',
  'conceptual_and_mathematical',
] as const;

export function normalizeInstructionalFormat(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if ((INSTRUCTIONAL_FORMATS as readonly string[]).includes(key)) {
    return key;
  }
  if (/cloud|deploy|ops|devops|mlops|infra|docker|k8s|kubernetes|prod/.test(key)) {
    return 'cloud_and_operations';
  }
  if (/troubleshoot|cli|debug|diagnos|test|secur|network|linux/.test(key)) {
    return 'troubleshooting_and_cli';
  }
  if (/architect|design|system|pattern|blueprint/.test(key)) {
    return 'architecture_and_design';
  }
  if (/concept|theory|math|foundation|analytic|reading|lecture/.test(key)) {
    return 'conceptual_and_mathematical';
  }
  if (key.length > 0) {
    return 'coding_and_debugging';
  }
  return raw;
}

function clampedNumber(min: number, max: number) {
  return z.preprocess((val) => {
    const num = typeof val === 'string' && val.trim() !== '' ? Number(val) : val;
    if (typeof num === 'number' && Number.isFinite(num)) {
      return Math.max(min, Math.min(max, Math.round(num)));
    }
    return val;
  }, z.number().finite().min(min).max(max));
}

function coerceStringArray(
  raw: unknown,
  fallback: string[] = [],
  maxItems = 12
): string[] {
  let arr: string[] = [];
  if (Array.isArray(raw)) {
    arr = raw
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          return String(rec.title ?? rec.name ?? rec.text ?? rec.label ?? '').trim();
        }
        return String(item ?? '').trim();
      })
      .filter((s) => s.length > 0);
  } else if (typeof raw === 'string' && raw.trim().length > 0) {
    arr = [raw.trim()];
  }
  return (arr.length > 0 ? arr : fallback).slice(0, maxItems);
}

function ensureString(
  raw: unknown,
  minLen: number,
  fallback: string
): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s.length >= minLen ? s : fallback;
}

function normalizeCurriculumOutlinePayload(raw: unknown): unknown {
  let workingRaw: unknown = raw;

  if (Array.isArray(workingRaw)) {
    if (workingRaw.length === 0) return workingRaw;
    const objectItems = workingRaw.filter(
      (item): item is Record<string, unknown> =>
        Boolean(item) && typeof item === 'object' && !Array.isArray(item)
    );
    if (objectItems.length === 0) return workingRaw;

    const first = objectItems[0];
    if (
      objectItems.length === 1 &&
      ('milestones' in first ||
        'phases' in first ||
        'stages' in first ||
        'weeks' in first ||
        'competencies' in first ||
        'overallObjective' in first ||
        'overall_objective' in first)
    ) {
      workingRaw = first;
    } else if (
      objectItems.some(
        (item) => 'modules' in item || 'units' in item || 'chapters' in item
      )
    ) {
      workingRaw = { milestones: objectItems };
    } else if (
      objectItems.some(
        (item) =>
          'lessonOutlines' in item ||
          'lesson_outlines' in item ||
          'lessons' in item ||
          'moduleCode' in item ||
          'module_code' in item
      )
    ) {
      workingRaw = {
        milestones: [{ title: 'Milestone 1', modules: objectItems }],
      };
    } else {
      return workingRaw;
    }
  }

  if (!workingRaw || typeof workingRaw !== 'object' || Array.isArray(workingRaw)) {
    return workingRaw;
  }
  let obj: Record<string, unknown> = {
    ...(workingRaw as Record<string, unknown>),
  };

  // Unwrap single-key envelopes like { curriculum: { ... } } or { outline: { ... } }
  const topKeys = Object.keys(obj);
  if (
    topKeys.length === 1 &&
    !('milestones' in obj) &&
    obj[topKeys[0]] &&
    typeof obj[topKeys[0]] === 'object' &&
    !Array.isArray(obj[topKeys[0]])
  ) {
    obj = { ...(obj[topKeys[0]] as Record<string, unknown>) };
  }

  const subject = ensureString(obj.subject, 2, 'Core Engineering');
  obj.subject = subject;
  obj.title = ensureString(obj.title, 3, `${subject} Learning Path`);
  obj.overallObjective = ensureString(
    obj.overallObjective,
    10,
    `Develop practical, verified proficiency in ${subject} through structured lessons and hands-on assessments.`
  );
  obj.startingProficiency = ensureString(obj.startingProficiency, 2, 'Beginner');
  obj.desiredProficiency = ensureString(
    obj.desiredProficiency,
    2,
    'Practical Proficiency'
  );
  obj.suggestedDurationWeeks = obj.suggestedDurationWeeks ?? 8;
  obj.completionCriteria = coerceStringArray(obj.completionCriteria, [
    `Complete all core ${subject} modules and verified assessments`,
  ]);

  // Normalize prerequisites
  if (!Array.isArray(obj.prerequisites)) {
    obj.prerequisites = [];
  } else {
    obj.prerequisites = (obj.prerequisites as unknown[])
      .slice(0, 12)
      .map((p, idx) => {
        if (typeof p === 'string') {
          const t = p.trim() || `Prerequisite ${idx + 1}`;
          return {
            title: t,
            description: `Foundational familiarity with ${t}.`,
            verified: false,
          };
        }
        if (p && typeof p === 'object') {
          const rec = p as Record<string, unknown>;
          const t = ensureString(rec.title ?? rec.name, 2, `Prerequisite ${idx + 1}`);
          return {
            title: t,
            description: ensureString(
              rec.description,
              3,
              `Foundational familiarity with ${t}.`
            ),
            verified: Boolean(rec.verified),
          };
        }
        return null;
      })
      .filter(Boolean);
  }

  // Normalize & deduplicate competencies
  const seenCompCodes = new Set<string>();
  const rawComps = Array.isArray(obj.competencies) ? obj.competencies : [];
  const normalizedComps: Array<{ code: string; title: string; description: string }> = [];
  for (let i = 0; i < rawComps.length && normalizedComps.length < 12; i++) {
    const c = rawComps[i] as Record<string, unknown> | string | null;
    let code =
      c && typeof c === 'object'
        ? ensureString(c.code, 2, `COMP-${i + 1}01`)
        : `COMP-${i + 1}01`;
    while (seenCompCodes.has(code)) {
      code = `${code}-${i + 1}`;
    }
    seenCompCodes.add(code);
    const title =
      c && typeof c === 'object'
        ? ensureString(c.title ?? c.name, 3, `${subject} Competency ${i + 1}`)
        : ensureString(c, 3, `${subject} Competency ${i + 1}`);
    const description =
      c && typeof c === 'object'
        ? ensureString(c.description, 5, `Demonstrate applied mastery of ${title}.`)
        : `Demonstrate applied mastery of ${title}.`;
    normalizedComps.push({ code, title, description });
  }
  if (normalizedComps.length === 0) {
    normalizedComps.push({
      code: 'CORE-101',
      title: `${subject} Core Fundamentals`,
      description: `Apply foundational principles and practical workflows in ${subject}.`,
    });
    seenCompCodes.add('CORE-101');
  }
  obj.competencies = normalizedComps;
  const fallbackCompCode = normalizedComps[0].code;

  // Unwrap nested container envelopes even when sibling metadata keys exist
  const wrapperKeys = ['curriculum', 'learningPath', 'outline', 'course', 'path', 'data', 'result'];
  if (!Array.isArray(obj.milestones)) {
    for (const wk of wrapperKeys) {
      const candidate = obj[wk];
      if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
        const inner = candidate as Record<string, unknown>;
        if ('milestones' in inner || 'modules' in inner || 'phases' in inner || 'stages' in inner || 'weeks' in inner) {
          Object.assign(obj, inner);
          break;
        }
      }
    }
  }

  // Normalize milestones aliases (phases/stages/units/weeks/etc.), object-maps, or flat top-level modules
  if (!Array.isArray(obj.milestones)) {
    if (obj.milestones && typeof obj.milestones === 'object') {
      const vals = Object.values(obj.milestones as Record<string, unknown>).filter(
        (v) => v && typeof v === 'object'
      );
      if (vals.length > 0) obj.milestones = vals;
    }
  }
  if (!Array.isArray(obj.milestones)) {
    const aliasKeys = [
      'phases',
      'stages',
      'units',
      'sections',
      'weeks',
      'roadmap',
      'tracks',
      'levels',
      'parts',
      'syllabus',
      'chapters',
      'steps',
      'blocks',
      'curriculumMilestones',
      'curriculum_milestones',
      'learningMilestones',
    ];
    for (const key of aliasKeys) {
      if (Array.isArray(obj[key]) && (obj[key] as unknown[]).length > 0) {
        obj.milestones = obj[key];
        break;
      }
    }
    if (
      !Array.isArray(obj.milestones) &&
      Array.isArray(obj.modules) &&
      (obj.modules as unknown[]).length > 0
    ) {
      obj.milestones = [
        {
          title: `Core ${subject} Mastery`,
          outcome: `Complete all structured modules and verified deliverables for ${subject}.`,
          completionCriteria: ['Complete all modules and pass module assessments'],
          estimatedHours: 12,
          modules: obj.modules,
        },
      ];
    }
    // Structural fallback: find any array whose elements look like milestones or modules
    if (!Array.isArray(obj.milestones)) {
      for (const val of Object.values(obj)) {
        if (!Array.isArray(val) || val.length === 0) continue;
        const first = val[0];
        if (!first || typeof first !== 'object' || Array.isArray(first)) continue;
        const rec = first as Record<string, unknown>;
        if (Array.isArray(rec.modules)) {
          obj.milestones = val;
          break;
        }
        if (Array.isArray(rec.lessonOutlines) || Array.isArray(rec.lessons)) {
          obj.milestones = [
            {
              title: `Core ${subject} Mastery`,
              outcome: `Complete all structured modules and verified deliverables for ${subject}.`,
              completionCriteria: ['Complete all modules and pass module assessments'],
              estimatedHours: 12,
              modules: val,
            },
          ];
          break;
        }
      }
    }
  }

  // Deep-normalize milestones -> modules -> lessonOutlines
  if (Array.isArray(obj.milestones)) {
    let modSeq = 1;
    obj.milestones = (obj.milestones as unknown[])
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .slice(0, 12)
      .map((ms, msIdx) => {
        const msTitle = ensureString(ms.title, 3, `Milestone ${msIdx + 1}`);
        const rawMods = Array.isArray(ms.modules)
          ? ms.modules
          : ms.modules && typeof ms.modules === 'object'
            ? [ms.modules]
            : [];
        const normalizedMods = (rawMods as unknown[])
          .filter((mod): mod is Record<string, unknown> => Boolean(mod && typeof mod === 'object'))
          .slice(0, 12)
          .map((mod) => {
            const code = ensureString(mod.moduleCode, 2, `MOD${modSeq++}`);
            const modTitle = ensureString(mod.title, 3, `${subject} Module ${code}`);
            const rawCodes = coerceStringArray(mod.competencyCodes, [fallbackCompCode], 8);
            const rawLessons = Array.isArray(mod.lessonOutlines)
              ? mod.lessonOutlines
              : Array.isArray(mod.lessons)
                ? mod.lessons
                : [];
            let prevLessonTitle: string | null = null;
            const normalizedLessons = (rawLessons as unknown[])
              .filter(
                (lo): lo is string | Record<string, unknown> =>
                  (typeof lo === 'string' && lo.trim().length > 0) ||
                  Boolean(lo && typeof lo === 'object' && !Array.isArray(lo))
              )
              .slice(0, 20)
              .map((rawLo, loIdx) => {
                const lo: Record<string, unknown> =
                  typeof rawLo === 'string' ? { title: rawLo.trim() } : rawLo;
                const loTitle = ensureString(
                  lo.title,
                  3,
                  `${modTitle} — Lesson ${loIdx + 1}`
                );
                const focusOrObjective =
                  lo.focus ?? lo.objectiveStatement ?? lo.objective;
                const rawPrereqs = Array.isArray(lo.prerequisites)
                  ? coerceStringArray(lo.prerequisites, [], 10)
                  : prevLessonTitle
                    ? [prevLessonTitle]
                    : [];
                prevLessonTitle = loTitle;
                return {
                  ...lo,
                  title: loTitle,
                  estimatedMinutes: lo.estimatedMinutes ?? 10,
                  format: lo.format ?? mod.format ?? 'coding_and_debugging',
                  objectiveStatement: ensureString(
                    focusOrObjective,
                    8,
                    `Build and verify ${loTitle} in ${modTitle}.`
                  ),
                  measurableCriteria: ensureString(
                    lo.measurableCriteria,
                    5,
                    `Working verified output demonstrating ${loTitle}.`
                  ),
                  keyTopics: coerceStringArray(lo.keyTopics, [loTitle], 10),
                  prerequisites: rawPrereqs,
                };
              });
            return {
              ...mod,
              moduleCode: code,
              title: modTitle,
              rationale: ensureString(
                mod.rationale,
                5,
                `Builds essential capability in ${modTitle}.`
              ),
              curriculumTier: mod.curriculumTier ?? 'essential',
              prerequisiteModuleCodes: coerceStringArray(
                mod.prerequisiteModuleCodes,
                [],
                10
              ),
              estimatedMinutes: mod.estimatedMinutes ?? 120,
              format: mod.format ?? 'coding_and_debugging',
              competencyCodes: rawCodes,
              practicalAssignmentTitle: ensureString(
                mod.practicalAssignmentTitle,
                3,
                `Applied Lab: ${modTitle}`
              ),
              practicalAssignmentScenario: ensureString(
                mod.practicalAssignmentScenario,
                5,
                `Implement and verify a practical solution applying ${modTitle}.`
              ),
              lessonOutlines:
                normalizedLessons.length > 0
                  ? normalizedLessons
                  : [
                      {
                        title: `${modTitle} Fundamentals`,
                        estimatedMinutes: 45,
                        format: mod.format ?? 'coding_and_debugging',
                        objectiveStatement: `Implement and verify core workflows for ${modTitle}.`,
                        measurableCriteria: `Automated checks and walkthrough confirm ${modTitle} outcomes.`,
                        keyTopics: [modTitle],
                        prerequisites: [],
                      },
                    ],
            };
          });
        return {
          ...ms,
          title: msTitle,
          outcome: ensureString(
            ms.outcome,
            5,
            `Demonstrate verified proficiency across ${msTitle}.`
          ),
          completionCriteria: coerceStringArray(
            ms.completionCriteria,
            [`Complete all modules and assessments in ${msTitle}`],
            10
          ),
          estimatedHours: ms.estimatedHours ?? 10,
          modules: normalizedMods,
        };
      });
  }

  // Accept common LLM key aliases or synthesize a default capstone if omitted
  if (!obj.capstoneProject || typeof obj.capstoneProject !== 'object') {
    const alias =
      (obj.capstone as Record<string, unknown> | undefined) ??
      (obj.capstone_project as Record<string, unknown> | undefined);
    if (alias && typeof alias === 'object') {
      obj.capstoneProject = alias;
    } else {
      const subject =
        typeof obj.subject === 'string' && obj.subject.trim()
          ? obj.subject.trim()
          : 'the target domain';
      obj.capstoneProject = {
        title: `End-to-End ${subject} Capstone Project`,
        description: `Design, implement, test, and verify a complete real-world ${subject} project integrating all core competencies from this learning path.`,
        realWorldScenario: `Deliver a production-ready ${subject} solution from scratch, demonstrating architectural soundness, validation, error handling, and operational readiness.`,
        requirements: [
          `Implement core ${subject} workflows with clean modular structure`,
          'Include automated verification tests covering happy paths and edge cases',
          'Document architecture decisions, trade-offs, and deployment steps',
        ],
        evaluationCriteria: [
          'All functional requirements and automated checks pass reliably',
          'Error handling, input validation, and edge cases are addressed',
          'Code and design trade-offs are clearly explained and justified',
        ],
      };
    }
  }
  return obj;
}

const InstructionalFormatSchema = z.preprocess(
  normalizeInstructionalFormat,
  z.enum(INSTRUCTIONAL_FORMATS)
);

const ASSESSMENT_QUESTION_TYPES = [
  'multiple_choice',
  'multiple_select',
  'short_answer',
  'conceptual_explanation',
  'code_completion',
  'debugging',
  'practical_task',
  'architecture_design',
] as const;

const ASSESSMENT_DIFFICULTIES = [
  'foundational',
  'applied',
  'production',
] as const;

function normalizeAssessmentQuestionType(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if ((ASSESSMENT_QUESTION_TYPES as readonly string[]).includes(key)) return key;
  if (/multi.*select|checkbox|select_all/.test(key)) return 'multiple_select';
  if (/multi.*choice|mcq|single_choice/.test(key)) return 'multiple_choice';
  if (/debug|bug|troubleshoot|fix/.test(key)) return 'debugging';
  if (/code|coding|complet/.test(key)) return 'code_completion';
  if (/architect|design|system/.test(key)) return 'architecture_design';
  if (/concept|explain|theory/.test(key)) return 'conceptual_explanation';
  if (/practical|hands_on|task|implement|exercise/.test(key)) return 'practical_task';
  if (key.length > 0) return 'short_answer';
  return raw;
}

function normalizeAssessmentDifficulty(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if ((ASSESSMENT_DIFFICULTIES as readonly string[]).includes(key)) return key;
  if (/easy|begin|basic|intro|low|foundation/.test(key)) return 'foundational';
  if (/hard|advanc|expert|senior|prod|high|complex/.test(key)) return 'production';
  if (key.length > 0) return 'applied';
  return raw;
}

function normalizeTradeoffsArray(raw: unknown): unknown {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  // Single tradeoff object instead of 1-element array
  if ('approach' in obj || 'pros' in obj || 'cons' in obj) {
    return [
      {
        approach: String(obj.approach ?? 'Primary Approach'),
        pros: String(obj.pros ?? 'Strong fit for core module requirements.'),
        cons: String(obj.cons ?? 'Requires careful scoping and trade-off analysis.'),
        whenToUse: String(obj.whenToUse ?? obj.when_to_use ?? 'Use when requirements align with this approach.'),
      },
    ];
  }
  // Keyed object map: { "Approach Name": { pros, cons, whenToUse } | string }
  const entries = Object.entries(obj);
  if (entries.length === 0) return [];
  return entries.slice(0, 6).map(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const item = v as Record<string, unknown>;
      return {
        approach: String(item.approach ?? k),
        pros: String(item.pros ?? 'Well suited for this scenario.'),
        cons: String(item.cons ?? 'Has trade-offs compared to alternatives.'),
        whenToUse: String(item.whenToUse ?? item.when_to_use ?? `Use ${k} when its strengths fit the workload.`),
      };
    }
    const text = String(v ?? '').trim() || `Trade-offs for ${k}`;
    return {
      approach: k,
      pros: text.length >= 5 ? text : `Benefits of ${k}`,
      cons: `Requires evaluating constraints of ${k}.`,
      whenToUse: `Choose ${k} when its characteristics match the task.`,
    };
  });
}

const AssessmentQuestionTypeSchema = z.preprocess(
  normalizeAssessmentQuestionType,
  z.enum(ASSESSMENT_QUESTION_TYPES)
);

const AssessmentDifficultySchema = z.preprocess(
  normalizeAssessmentDifficulty,
  z.enum(ASSESSMENT_DIFFICULTIES)
);

export const CurriculumOutlineSchema = z.preprocess(
  normalizeCurriculumOutlinePayload,
  z.object({
    title: z.string().trim().min(3).max(240),
    subject: z.string().trim().min(2).max(160),
    overallObjective: z.string().trim().min(10).max(1200),
    startingProficiency: z.string().trim().min(2).max(160),
    desiredProficiency: z.string().trim().min(2).max(160),
    suggestedDurationWeeks: clampedNumber(1, 52),
    prerequisites: z
      .array(
        z.object({
          title: z.string().trim().min(2).max(200),
          description: z.string().trim().min(3).max(600),
          verified: z.boolean(),
        })
      )
      .max(12),
    completionCriteria: z.array(z.string().trim().min(3).max(400)).min(1).max(12),
    competencies: z
      .array(
        z.object({
          code: z.string().trim().min(2).max(40),
          title: z.string().trim().min(3).max(200),
          description: z.string().trim().min(5).max(800),
        })
      )
      .min(1)
      .max(16),
    milestones: z
      .array(
        z.object({
          title: z.string().trim().min(3).max(200),
          outcome: z.string().trim().min(5).max(800),
          completionCriteria: z
            .array(z.string().trim().min(3).max(400))
            .min(1)
            .max(10),
          estimatedHours: clampedNumber(1, 200),
          modules: z
            .array(
              z.object({
                moduleCode: z.string().trim().min(2).max(40),
                title: z.string().trim().min(3).max(200),
                rationale: z.string().trim().min(5).max(800),
                curriculumTier: z.preprocess(
                  (v) =>
                    typeof v === 'string' && v.trim().toLowerCase() === 'enrichment'
                      ? 'enrichment'
                      : 'essential',
                  z.enum(['essential', 'enrichment'])
                ),
                prerequisiteModuleCodes: z
                  .array(z.string().trim().min(1).max(40))
                  .max(12),
                estimatedMinutes: clampedNumber(10, 480),
                format: InstructionalFormatSchema,
                competencyCodes: z
                  .array(z.string().trim().min(1).max(40))
                  .min(1)
                  .max(8),
                practicalAssignmentTitle: z.string().trim().min(3).max(200),
                practicalAssignmentScenario: z.string().trim().min(5).max(1200),
                lessonOutlines: z
                  .array(
                    z.object({
                      title: z.string().trim().min(3).max(200),
                      estimatedMinutes: clampedNumber(5, 180),
                      format: InstructionalFormatSchema,
                      objectiveStatement: z.string().trim().min(8).max(500),
                      measurableCriteria: z.string().trim().min(5).max(500),
                      keyTopics: z
                        .array(z.string().trim().min(2).max(160))
                        .min(1)
                        .max(10),
                      prerequisites: z
                        .array(z.string().trim().min(1).max(200))
                        .max(10),
                    })
                  )
                  .min(1)
                  .max(20),
              })
            )
            .min(1)
            .max(12),
        })
      )
      .min(1)
      .max(12),
    capstoneProject: z.object({
      title: z.string().trim().min(3).max(200),
      description: z.string().trim().min(10).max(1500),
      realWorldScenario: z.string().trim().min(10).max(1500),
      requirements: z.array(z.string().trim().min(3).max(400)).min(1).max(12),
      evaluationCriteria: z
        .array(z.string().trim().min(3).max(400))
        .min(1)
        .max(12),
    }),
  })
);

function normalizeExpandedModulePayload(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };

  // Normalize practicalAssignment aliases / fallback
  if (!obj.practicalAssignment || typeof obj.practicalAssignment !== 'object') {
    const alias =
      (obj.practical_assignment as Record<string, unknown> | undefined) ??
      (obj.assignment as Record<string, unknown> | undefined);
    if (alias && typeof alias === 'object') {
      obj.practicalAssignment = alias;
    } else {
      const firstLesson = Array.isArray(obj.lessons)
        ? (obj.lessons[0] as Record<string, unknown> | undefined)
        : undefined;
      const topic =
        typeof firstLesson?.title === 'string' && firstLesson.title.trim()
          ? firstLesson.title.trim()
          : 'Core Module Implementation';
      obj.practicalAssignment = {
        title: `Applied Lab: ${topic}`,
        scenario: `Apply the concepts from ${topic} to build and verify a working, testable solution.`,
        deliverables: [
          'Working implementation covering core module requirements',
          'Automated verification or walkthrough demonstrating expected behavior',
        ],
        acceptanceCriteria: [
          'Core workflow executes cleanly without errors',
          'Edge cases and validation checks are verified',
        ],
      };
    }
  }

  // Normalize practicalAssignment nested arrays
  if (obj.practicalAssignment && typeof obj.practicalAssignment === 'object') {
    const pa = obj.practicalAssignment as Record<string, unknown>;
    obj.practicalAssignment = {
      ...pa,
      title: ensureString(pa.title, 3, 'Applied Module Lab'),
      scenario: ensureString(
        pa.scenario,
        5,
        'Apply the core module concepts to build and verify a working solution.'
      ),
      deliverables: coerceStringArray(
        pa.deliverables,
        ['Working implementation covering core module requirements'],
        10
      ),
      acceptanceCriteria: coerceStringArray(
        pa.acceptanceCriteria,
        ['Core workflow executes cleanly and passes verification'],
        10
      ),
    };
  }

  // Deep-normalize lessons so minor omissions or string-vs-array drift never abort Pass B
  if (Array.isArray(obj.lessons)) {
    obj.lessons = (obj.lessons as unknown[])
      .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
      .slice(0, 20)
      .map((l, idx) => {
        const title = ensureString(l.title, 3, `Lesson ${idx + 1}`);
        const rawNodes = Array.isArray(l.diagramNodes)
          ? (l.diagramNodes as unknown[])
              .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
              .slice(0, 10)
              .map((n, nIdx) => ({
                id: ensureString(n.id, 1, `node_${nIdx + 1}`),
                label: ensureString(n.label, 1, `Step ${nIdx + 1}`),
                role: ensureString(n.role, 1, `Handles stage ${nIdx + 1}`),
              }))
          : [];
        const diagramNodes =
          rawNodes.length >= 2
            ? rawNodes
            : [
                { id: 'input', label: 'Input', role: `Entry point for ${title}` },
                { id: 'output', label: 'Output', role: `Verified result of ${title}` },
              ];
        const rawEdges = Array.isArray(l.diagramEdges)
          ? (l.diagramEdges as unknown[])
              .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
              .slice(0, 16)
              .map((e) => ({
                from: ensureString(e.from, 1, diagramNodes[0].id),
                to: ensureString(e.to, 1, diagramNodes[1].id),
                label: ensureString(e.label, 1, 'flows to'),
              }))
          : [];
        const diagramEdges =
          rawEdges.length >= 1
            ? rawEdges
            : [{ from: diagramNodes[0].id, to: diagramNodes[1].id, label: 'processes' }];

        return {
          ...l,
          title,
          estimatedMinutes: l.estimatedMinutes ?? 40,
          format: l.format ?? 'coding_and_debugging',
          objectiveStatement: ensureString(
            l.objectiveStatement,
            8,
            `Implement and verify core techniques in ${title}.`
          ),
          measurableCriteria: ensureString(
            l.measurableCriteria,
            5,
            `Verified output demonstrating mastery of ${title}.`
          ),
          prerequisites: coerceStringArray(l.prerequisites, [], 10),
          motivation: ensureString(
            l.motivation,
            10,
            `${title} is essential for building reliable, maintainable production systems.`
          ),
          problemSolved: ensureString(
            l.problemSolved,
            10,
            `Addresses common reliability and design challenges in ${title}.`
          ),
          relationToPrevious: ensureString(
            l.relationToPrevious,
            5,
            `Builds on foundational concepts introduced earlier in the path.`
          ),
          conceptualExplanation: ensureString(
            l.conceptualExplanation,
            20,
            `${title} establishes the core principles, contracts, and mental model needed for practical implementation.`
          ),
          internalMechanics: ensureString(
            l.internalMechanics,
            20,
            `Under the hood, ${title} coordinates execution flow, state transitions, and validation boundaries.`
          ),
          whenToUse: ensureString(
            l.whenToUse,
            10,
            `Apply ${title} whenever you need predictable, testable behavior in production workloads.`
          ),
          commonMistakes: coerceStringArray(
            l.commonMistakes,
            [`Skipping validation or edge-case checks when applying ${title}`],
            8
          ),
          practicalApplications: coerceStringArray(
            l.practicalApplications,
            [`Production workflows applying ${title}`],
            8
          ),
          tradeoffsAndAlternatives: l.tradeoffsAndAlternatives ?? [
            {
              approach: `Standard ${title} Approach`,
              pros: 'Predictable behavior and straightforward maintenance.',
              cons: 'Requires explicit upfront structure and testing.',
              whenToUse: 'Best default for most production engineering teams.',
            },
          ],
          diagramTitle: ensureString(l.diagramTitle, 3, `${title} Architecture Flow`),
          diagramNodes,
          diagramEdges,
          codeExampleTitle: ensureString(l.codeExampleTitle, 2, `${title} Example`),
          codeExampleLanguage: ensureString(l.codeExampleLanguage, 1, 'text'),
          codeExampleCode:
            typeof l.codeExampleCode === 'string' ? l.codeExampleCode : '',
          codeExampleExplanation: ensureString(
            l.codeExampleExplanation,
            5,
            `Illustrates the key mechanics of ${title}.`
          ),
          practicalDemonstration: ensureString(
            l.practicalDemonstration,
            10,
            `Walk through applying ${title} step by step and verify expected outputs.`
          ),
          exerciseTitle: ensureString(l.exerciseTitle, 3, `Apply: ${title}`),
          exercisePrompt: ensureString(
            l.exercisePrompt,
            10,
            ensureString(
              l.objectiveStatement,
              10,
              `Implement and verify the core workflow taught in ${title}.`
            )
          ),
          exerciseAcceptanceCriteria: coerceStringArray(
            l.exerciseAcceptanceCriteria,
            [
              ensureString(
                l.measurableCriteria,
                8,
                `Matches the exact behavior, return type, and edge-case rules for ${title}`
              ),
            ],
            8
          ),
          exerciseHints: coerceStringArray(
            l.exerciseHints,
            [`Review the worked examples in "${title}" and verify each requirement step by step.`],
            6
          ),
          ...(typeof l.exerciseInteractionType === 'string' &&
          l.exerciseInteractionType.trim()
            ? {
                exerciseInteractionType:
                  parseChallengeInteractionType(l.exerciseInteractionType) ??
                  l.exerciseInteractionType.trim(),
              }
            : typeof l.exerciseResponseFormat === 'string' &&
                l.exerciseResponseFormat.trim()
              ? {
                  exerciseInteractionType:
                    parseChallengeInteractionType(l.exerciseResponseFormat) ??
                    l.exerciseResponseFormat.trim(),
                }
              : {}),
          ...(typeof l.exerciseScenarioContext === 'string' &&
          l.exerciseScenarioContext.trim()
            ? { exerciseScenarioContext: l.exerciseScenarioContext.trim() }
            : {}),
          ...(typeof l.exerciseExpectedNumericValue === 'number' &&
          Number.isFinite(l.exerciseExpectedNumericValue)
            ? {
                exerciseExpectedNumericValue: l.exerciseExpectedNumericValue,
                exerciseNumericTolerance:
                  typeof l.exerciseNumericTolerance === 'number' &&
                  Number.isFinite(l.exerciseNumericTolerance) &&
                  l.exerciseNumericTolerance >= 0
                    ? l.exerciseNumericTolerance
                    : 0.01,
                ...(typeof l.exerciseNumericUnit === 'string' &&
                l.exerciseNumericUnit.trim()
                  ? { exerciseNumericUnit: l.exerciseNumericUnit.trim() }
                  : {}),
              }
            : {}),
          ...(typeof l.exerciseTerminalPrompt === 'string' &&
          l.exerciseTerminalPrompt.trim()
            ? { exerciseTerminalPrompt: l.exerciseTerminalPrompt.trim() }
            : {}),
          ...(Array.isArray(l.exerciseAcceptedCommands)
            ? {
                exerciseAcceptedCommands: l.exerciseAcceptedCommands
                  .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
                  .map((c) => c.trim()),
              }
            : typeof l.exerciseAcceptedCommands === 'string' &&
                l.exerciseAcceptedCommands.trim()
              ? { exerciseAcceptedCommands: [l.exerciseAcceptedCommands.trim()] }
              : {}),
          ...(typeof l.exerciseSimulatedStdout === 'string' &&
          l.exerciseSimulatedStdout.trim()
            ? { exerciseSimulatedStdout: l.exerciseSimulatedStdout.trim() }
            : {}),
          ...(Array.isArray(l.exerciseSequenceItems)
            ? {
                exerciseSequenceItems: l.exerciseSequenceItems
                  .map((o, oIdx) => {
                    if (typeof o === 'string' && o.trim()) {
                      return { id: `s${oIdx + 1}`, label: o.trim() };
                    }
                    if (o && typeof o === 'object') {
                      const rec = o as Record<string, unknown>;
                      const id =
                        typeof rec.id === 'string' && rec.id.trim()
                          ? rec.id.trim()
                          : `s${oIdx + 1}`;
                      const label =
                        typeof rec.label === 'string' && rec.label.trim()
                          ? rec.label.trim()
                          : typeof rec.text === 'string' && rec.text.trim()
                            ? rec.text.trim()
                            : '';
                      if (label) return { id, label };
                    }
                    return null;
                  })
                  .filter((v): v is { id: string; label: string } => v !== null),
              }
            : {}),
          ...(Array.isArray(l.exerciseCorrectSequenceIds)
            ? {
                exerciseCorrectSequenceIds: l.exerciseCorrectSequenceIds
                  .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
                  .map((v) => v.trim()),
              }
            : {}),
          ...(typeof l.exerciseExplanation === 'string' && l.exerciseExplanation.trim()
            ? { exerciseExplanation: l.exerciseExplanation.trim() }
            : {}),
          ...(typeof l.exerciseTargetSignature === 'string' && l.exerciseTargetSignature.trim()
            ? { exerciseTargetSignature: l.exerciseTargetSignature.trim() }
            : {}),
          ...(Array.isArray(l.exerciseExpectedExamples)
            ? { exerciseExpectedExamples: l.exerciseExpectedExamples }
            : {}),
          ...(Array.isArray(l.exerciseOptions)
            ? {
                exerciseOptions: l.exerciseOptions
                  .map((o, oIdx) => {
                    if (typeof o === 'string' && o.trim()) {
                      return { id: ['a', 'b', 'c', 'd'][oIdx] ?? `opt-${oIdx + 1}`, label: o.trim() };
                    }
                    if (o && typeof o === 'object') {
                      const rec = o as Record<string, unknown>;
                      const id =
                        typeof rec.id === 'string' && rec.id.trim()
                          ? rec.id.trim()
                          : ['a', 'b', 'c', 'd'][oIdx] ?? `opt-${oIdx + 1}`;
                      const label =
                        typeof rec.label === 'string' && rec.label.trim()
                          ? rec.label.trim()
                          : typeof rec.text === 'string' && rec.text.trim()
                            ? rec.text.trim()
                            : '';
                      if (label) return { id, label };
                    }
                    return null;
                  })
                  .filter((v): v is { id: string; label: string } => v !== null),
              }
            : {}),
          ...(Array.isArray(l.exerciseCorrectOptionIds)
            ? {
                exerciseCorrectOptionIds: l.exerciseCorrectOptionIds.filter(
                  (v): v is string => typeof v === 'string' && v.trim().length > 0
                ),
              }
            : typeof l.exerciseCorrectOptionId === 'string' && l.exerciseCorrectOptionId.trim()
              ? { exerciseCorrectOptionIds: [l.exerciseCorrectOptionId.trim()] }
              : {}),
          ...(typeof l.exerciseReferenceSolution === 'string' &&
          l.exerciseReferenceSolution.trim()
            ? { exerciseReferenceSolution: l.exerciseReferenceSolution.trim() }
            : {}),
          ...(typeof l.exerciseSandboxTestCode === 'string' &&
          l.exerciseSandboxTestCode.trim()
            ? { exerciseSandboxTestCode: l.exerciseSandboxTestCode.trim() }
            : {}),
          summary: ensureString(
            l.summary,
            10,
            `${title} equips you to design, implement, and verify this capability reliably.`
          ),
          acceptanceCriteria: coerceStringArray(
            l.acceptanceCriteria,
            [`Demonstrates verified proficiency in ${title}`],
            8
          ),
        };
      });
  }

  // Normalize moduleAssessmentQuestions aliases / fallback
  let questions = obj.moduleAssessmentQuestions;
  if (!Array.isArray(questions) || questions.length === 0) {
    const aliasKeys = [
      'assessmentQuestions',
      'module_assessment_questions',
      'assessment_questions',
      'questions',
      'assessments',
      'moduleAssessments',
      'quiz',
    ];
    for (const k of aliasKeys) {
      if (Array.isArray(obj[k]) && (obj[k] as unknown[]).length > 0) {
        questions = obj[k];
        break;
      }
    }
  }

  const lessonTitles = Array.isArray(obj.lessons)
    ? (obj.lessons as Array<Record<string, unknown>>)
        .map((l) => (typeof l?.title === 'string' ? l.title.trim() : ''))
        .filter(Boolean)
    : [];
  const primaryTopic = lessonTitles[0] ?? 'this module';

  const normalizedList: Record<string, unknown>[] = Array.isArray(questions)
    ? questions
        .filter((q): q is Record<string, unknown> => Boolean(q && typeof q === 'object'))
        .map((q) => {
          const normalizedOptions = Array.isArray(q.options)
            ? (q.options as unknown[])
                .slice(0, 8)
                .map((opt, optIdx) => {
                  const defaultId = String.fromCharCode(97 + optIdx);
                  if (typeof opt === 'string') {
                    return { id: defaultId, text: opt.trim() || `Option ${defaultId.toUpperCase()}` };
                  }
                  if (opt && typeof opt === 'object') {
                    const rec = opt as Record<string, unknown>;
                    return {
                      id: ensureString(rec.id, 1, defaultId),
                      text: ensureString(rec.text ?? rec.label, 1, `Option ${defaultId.toUpperCase()}`),
                    };
                  }
                  return null;
                })
                .filter(Boolean)
            : [];
          return {
            ...q,
            type: q.type ?? (normalizedOptions.length > 0 ? 'multiple_choice' : 'short_answer'),
            difficulty: q.difficulty ?? 'applied',
            prompt: ensureString(
              q.prompt ?? q.question,
              8,
              `Explain and apply the key principles of ${primaryTopic}.`
            ),
            options: normalizedOptions,
            correctOptionIds: coerceStringArray(q.correctOptionIds, [], 8),
            expectedCriteria: coerceStringArray(
              q.expectedCriteria,
              ['Demonstrates accurate understanding of the core mechanism'],
              8
            ),
            rubric: ensureString(
              q.rubric,
              5,
              'Evaluate technical accuracy, clarity, and alignment with module objectives.'
            ),
            maxPoints: q.maxPoints ?? 30,
          };
        })
    : [];

  if (normalizedList.length < 2) {
    normalizedList.push({
      type: 'conceptual_explanation',
      difficulty: 'foundational',
      prompt: `Explain the core mechanics and primary failure modes covered in ${primaryTopic}, and describe how to verify correct behavior.`,
      options: [],
      correctOptionIds: [],
      expectedCriteria: [
        'Accurately describes the core mechanism',
        'Identifies at least one realistic failure mode and verification step',
      ],
      rubric:
        'Full credit for an accurate, concrete explanation covering mechanics, failure modes, and verification.',
      maxPoints: 45,
    });
  }
  if (normalizedList.length < 2) {
    normalizedList.push({
      type: 'practical_task',
      difficulty: 'applied',
      prompt: `Design and outline a hands-on implementation applying ${primaryTopic} to a realistic production scenario, including key trade-offs and tests.`,
      options: [],
      correctOptionIds: [],
      expectedCriteria: [
        'Provides a concrete, workable implementation plan',
        'Addresses trade-offs and automated verification',
      ],
      rubric:
        'Evaluate practical feasibility, explicit trade-off reasoning, and test coverage.',
      maxPoints: 55,
    });
  }

  obj.moduleAssessmentQuestions = normalizedList.slice(0, 6);
  return obj;
}

export const ExpandedModuleSchema = z.preprocess(
  normalizeExpandedModulePayload,
  z.object({
  practicalAssignment: z.object({
    title: z.string().trim().min(3).max(200),
    scenario: z.string().trim().min(5).max(1500),
    deliverables: z.array(z.string().trim().min(3).max(400)).min(1).max(10),
    acceptanceCriteria: z
      .array(z.string().trim().min(3).max(400))
      .min(1)
      .max(10),
  }),
  lessons: z
    .array(
      z.object({
        title: z.string().trim().min(3).max(200),
        estimatedMinutes: clampedNumber(5, 180),
        format: InstructionalFormatSchema,
        objectiveStatement: z.string().trim().min(8).max(500),
        measurableCriteria: z.string().trim().min(5).max(500),
        prerequisites: z.array(z.string().trim().min(1).max(200)).max(10),
        motivation: z.string().trim().min(10).max(2000),
        problemSolved: z.string().trim().min(10).max(2000),
        relationToPrevious: z.string().trim().min(5).max(1500),
        conceptualExplanation: z.string().trim().min(20).max(6000),
        internalMechanics: z.string().trim().min(20).max(6000),
        whenToUse: z.string().trim().min(10).max(2000),
        commonMistakes: z.array(z.string().trim().min(5).max(600)).min(1).max(8),
        practicalApplications: z
          .array(z.string().trim().min(5).max(600))
          .min(1)
          .max(8),
        tradeoffsAndAlternatives: z.preprocess(
          normalizeTradeoffsArray,
          z
            .array(
              z.object({
                approach: z.string().trim().min(2).max(200),
                pros: z.string().trim().min(5).max(600),
                cons: z.string().trim().min(5).max(600),
                whenToUse: z.string().trim().min(5).max(600),
              })
            )
            .min(1)
            .max(6)
        ),
        diagramTitle: z.string().trim().min(3).max(200),
        diagramNodes: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              label: z.string().trim().min(1).max(160),
              role: z.string().trim().min(1).max(240),
            })
          )
          .min(2)
          .max(10),
        diagramEdges: z
          .array(
            z.object({
              from: z.string().trim().min(1).max(160),
              to: z.string().trim().min(1).max(160),
              label: z.string().trim().min(1).max(160),
            })
          )
          .min(1)
          .max(16),
        codeExampleTitle: z.string().trim().min(2).max(200),
        codeExampleLanguage: z.string().trim().min(1).max(60),
        codeExampleCode: z.string().max(6000),
        codeExampleExplanation: z.string().trim().min(5).max(2000),
        codeExamples: z
          .array(
            z.object({
              title: z.string().trim().min(2).max(200),
              language: z.string().trim().min(1).max(60),
              code: z.string().max(4000),
              explanation: z.string().trim().min(5).max(1500),
            })
          )
          .max(4)
          .optional(),
        practicalDemonstration: z.string().trim().min(10).max(4000),
        exerciseTitle: z.string().trim().min(3).max(200),
        exercisePrompt: z.string().trim().min(10).max(3000),
        exerciseAcceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
        exerciseHints: z.array(z.string().trim().min(4).max(400)).min(1).max(6),
        exerciseInteractionType: z.enum(CHALLENGE_INTERACTION_TYPES).optional(),
        exerciseScenarioContext: z.string().trim().max(2000).optional(),
        exerciseResponseFormat: z.string().trim().max(80).optional(),
        exerciseEvaluationStrategy: z.string().trim().max(80).optional(),
        exercisePartialCreditRules: z.string().trim().max(600).optional(),
        exerciseStarterCode: z.string().max(4000).optional(),
        exerciseTargetSignature: z.string().trim().max(300).optional(),
        exerciseExpectedExamples: z
          .array(
            z.object({
              input: z.string().trim().min(1).max(300),
              output: z.string().trim().min(1).max(400),
              description: z.string().trim().max(240).optional(),
            })
          )
          .max(4)
          .optional(),
        exerciseOptions: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              label: z.string().trim().min(2).max(400),
            })
          )
          .max(6)
          .optional(),
        exerciseCorrectOptionIds: z.array(z.string().trim().min(1).max(40)).max(6).optional(),
        exerciseExpectedNumericValue: z.number().finite().optional(),
        exerciseNumericTolerance: z.number().finite().min(0).optional(),
        exerciseNumericUnit: z.string().trim().max(64).optional(),
        exerciseCalculationExpression: z.string().trim().max(500).optional(),
        exerciseRoundingInstruction: z.string().trim().max(200).optional(),
        exerciseTerminalPrompt: z.string().trim().max(120).optional(),
        exerciseAcceptedCommands: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
        exerciseSimulatedStdout: z.string().max(2000).optional(),
        exerciseSequenceItems: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(40),
              label: z.string().trim().min(2).max(400),
            })
          )
          .max(8)
          .optional(),
        exerciseCorrectSequenceIds: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
        exerciseReferenceSolution: z.string().max(4000).optional(),
        exerciseExplanation: z.string().max(2500).optional(),
        exerciseSandboxTestCode: z.string().max(4000).optional(),
        summary: z.string().trim().min(10).max(2000),
        acceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
      })
    )
    .min(1)
    .max(20),
  moduleAssessmentQuestions: z
    .array(
      z.object({
        type: AssessmentQuestionTypeSchema,
        difficulty: AssessmentDifficultySchema,
        prompt: z.string().trim().min(8).max(3000),
        options: z
          .array(
            z.object({
              id: z.string().trim().min(1).max(24),
              text: z.string().trim().min(1).max(600),
            })
          )
          .max(8),
        correctOptionIds: z.array(z.string().trim().min(1).max(24)).max(8),
        expectedCriteria: z
          .array(z.string().trim().min(3).max(400))
          .min(1)
          .max(8),
        rubric: z.string().trim().min(5).max(1500),
        maxPoints: clampedNumber(5, 100),
      })
    )
    .min(2)
    .max(6),
  })
);

/**
 * Pass A: Curriculum Outline structure
 */
interface RawOutlinePayload {
  title: string;
  subject: string;
  overallObjective: string;
  startingProficiency: string;
  desiredProficiency: string;
  suggestedDurationWeeks: number;
  prerequisites: { title: string; description: string; verified: boolean }[];
  completionCriteria: string[];
  competencies: {
    code: string;
    title: string;
    description: string;
  }[];
  milestones: {
    title: string;
    outcome: string;
    completionCriteria: string[];
    estimatedHours: number;
    modules: {
      moduleCode: string;
      title: string;
      rationale: string;
      curriculumTier: 'essential' | 'enrichment';
      prerequisiteModuleCodes: string[];
      estimatedMinutes: number;
      format: InstructionalFormat;
      competencyCodes: string[];
      practicalAssignmentTitle: string;
      practicalAssignmentScenario: string;
      lessonOutlines: {
        title: string;
        estimatedMinutes: number;
        format: InstructionalFormat;
        objectiveStatement: string;
        measurableCriteria: string;
        keyTopics: string[];
        prerequisites: string[];
      }[];
    }[];
  }[];
  capstoneProject: {
    title: string;
    description: string;
    realWorldScenario: string;
    requirements: string[];
    evaluationCriteria: string[];
  };
}

/**
 * Pass B: Per-module detailed expansion payload
 */
interface RawAssessmentQuestionPayload {
  type: AssessmentQuestionType;
  difficulty: 'foundational' | 'applied' | 'production';
  prompt: string;
  options: { id: string; text: string }[];
  correctOptionIds: string[];
  expectedCriteria: string[];
  rubric: string;
  maxPoints: number;
}

interface RawExpandedModulePayload {
  practicalAssignment: {
    title: string;
    scenario: string;
    deliverables: string[];
    acceptanceCriteria: string[];
  };
  lessons: {
    title: string;
    estimatedMinutes: number;
    format: InstructionalFormat;
    objectiveStatement: string;
    measurableCriteria: string;
    prerequisites: string[];
    motivation: string;
    problemSolved: string;
    relationToPrevious: string;
    conceptualExplanation: string;
    internalMechanics: string;
    whenToUse: string;
    commonMistakes: string[];
    practicalApplications: string[];
    tradeoffsAndAlternatives: {
      approach: string;
      pros: string;
      cons: string;
      whenToUse: string;
    }[];
    diagramTitle: string;
    diagramNodes: { id: string; label: string; role: string }[];
    diagramEdges: { from: string; to: string; label: string }[];
    codeExampleTitle: string;
    codeExampleLanguage: string;
    codeExampleCode: string;
    codeExampleExplanation: string;
    codeExamples?: {
      title: string;
      language: string;
      code: string;
      explanation: string;
    }[];
    practicalDemonstration: string;
    exerciseTitle: string;
    exercisePrompt: string;
    exerciseAcceptanceCriteria: string[];
    exerciseHints: string[];
    exerciseInteractionType?: ChallengeInteractionType;
    exerciseScenarioContext?: string;
    exerciseResponseFormat?: string;
    exerciseEvaluationStrategy?: string;
    exercisePartialCreditRules?: string;
    exerciseStarterCode?: string;
    exerciseTargetSignature?: string;
    exerciseExpectedExamples?: {
      input: string;
      output: string;
      description?: string;
    }[];
    exerciseOptions?: { id: string; label: string }[];
    exerciseCorrectOptionIds?: string[];
    exerciseExpectedNumericValue?: number;
    exerciseNumericTolerance?: number;
    exerciseNumericUnit?: string;
    exerciseCalculationExpression?: string;
    exerciseRoundingInstruction?: string;
    exerciseTerminalPrompt?: string;
    exerciseAcceptedCommands?: string[];
    exerciseSimulatedStdout?: string;
    exerciseSequenceItems?: { id: string; label: string }[];
    exerciseCorrectSequenceIds?: string[];
    exerciseReferenceSolution?: string;
    exerciseExplanation?: string;
    exerciseSandboxTestCode?: string;
    summary: string;
    acceptanceCriteria: string[];
  }[];
  moduleAssessmentQuestions: RawAssessmentQuestionPayload[];
}

function normalizeFormat(raw: string): InstructionalFormat {
  const allowed: InstructionalFormat[] = [
    'coding_and_debugging',
    'architecture_and_design',
    'cloud_and_operations',
    'troubleshooting_and_cli',
    'conceptual_and_mathematical',
  ];
  return allowed.includes(raw as InstructionalFormat)
    ? (raw as InstructionalFormat)
    : 'coding_and_debugging';
}

export function isNonProgrammingSubject(subject: string): boolean {
  const s = subject.toLowerCase();
  if (
    s.includes('without writing application code') ||
    s.includes('system design') ||
    s.includes('networking') ||
    s.includes('threat modeling') ||
    s.includes('cybersecurity') ||
    s.includes('risk analysis') ||
    s.includes('incident response')
  ) {
    return true;
  }

  // If the subject explicitly targets programming, software engineering, or DevOps/CLI tooling, treat as technical/programming.
  if (
    /\b(python|javascript|typescript|java|c#|csharp|c\+\+|cpp|rust|golang|go\s+programming|ruby|php|swift|kotlin|scala|elixir|haskell|fastapi|django|flask|react|next\.?js|vue|angular|svelte|node\.?js|express|sql|postgres|postgresql|mysql|mongodb|redis|graphql|docker|kubernetes|k8s|terraform|devops|mlops|ci\/cd|git\b|linux|bash|shell|programming|coding|software\s+engineering|web\s+dev(?:elopment)?|backend|frontend|full-?stack|ai\s+engineering|data\s+structures|algorithms|solidity|flutter|react\s+native)\b/i.test(
      s
    )
  ) {
    return false;
  }

  // Broad non-programming academic, quantitative, business, and humanities disciplines
  return /\b(product\s+management|project\s+management|program\s+management|business|marketing|finance|financial|accounting|economics|management|leadership|sales|strategy|operations|supply\s+chain|human\s+resources|\bhr\b|mathematics|\bmath\b|calculus|algebra|geometry|trigonometry|probability|statistics|physics|chemistry|biology|biochemistry|medicine|medical|anatomy|nursing|healthcare|nutrition|psychology|sociology|anthropology|history|historical|literature|philosophy|ethics|law|legal|compliance|journalism|writing|copywriting|communication|rhetoric|linguistics|music|art\s+history|fine\s+arts|ux\s+research|graphic\s+design|geography|political\s+science|public\s+policy|education|pedagogy)\b/i.test(
    s
  );
}

function sanitizeModuleQuestions(params: {
  rawQuestions: RawAssessmentQuestionPayload[];
  assessmentId: string;
  defaultCompId: string;
  moduleCompIds: string[];
  moduleTitle: string;
  stamp: number;
  modSeed: number;
}): AssessmentQuestion[] {
  const source = params.rawQuestions.slice(0, 4);

  const normalized = source.map((q, idx): AssessmentQuestion => {
    const compId =
      params.moduleCompIds[idx % Math.max(1, params.moduleCompIds.length)] ??
      params.defaultCompId;

    const cleanOptions = (q.options ?? [])
      .filter((o) => o?.id?.trim() && o?.text?.trim())
      .map((o) => ({ id: o.id.trim(), text: o.text.trim() }));

    const validOptionIds = new Set(cleanOptions.map((o) => o.id));
    const cleanCorrect =
      q.type === 'multiple_choice' || q.type === 'multiple_select'
        ? (q.correctOptionIds ?? []).filter((id) => validOptionIds.has(id))
        : [];

    return {
      id: `q-${params.stamp}-${params.modSeed}-${idx}`,
      assessmentId: params.assessmentId,
      orderIndex: idx,
      type: q.type,
      competencyId: compId,
      difficulty: q.difficulty,
      prompt: q.prompt.trim(),
      options:
        q.type === 'multiple_choice' || q.type === 'multiple_select'
          ? cleanOptions
          : undefined,
      correctOptionIds:
        q.type === 'multiple_choice' || q.type === 'multiple_select'
          ? cleanCorrect
          : undefined,
      expectedCriteria: q.expectedCriteria.filter((c) => c.trim().length > 0),
      rubric: q.rubric.trim(),
      maxPoints: Math.max(10, Math.round(q.maxPoints)),
    };
  });

  // Normalize maxPoints to sum to exactly 100
  const rawTotal = normalized.reduce((s, q) => s + q.maxPoints, 0);
  if (rawTotal > 0 && rawTotal !== 100) {
    let running = 0;
    for (let i = 0; i < normalized.length; i++) {
      if (i === normalized.length - 1) {
        normalized[i].maxPoints = Math.max(5, 100 - running);
      } else {
        const scaled = Math.max(
          5,
          Math.round((normalized[i].maxPoints / rawTotal) * 100)
        );
        normalized[i].maxPoints = scaled;
        running += scaled;
      }
    }
  }

  return normalized;
}

/**
 * Pass A: Generates a rich, prerequisite-ordered Curriculum Outline before
 * module-by-module lesson expansion.
 */
export async function generateCurriculumOutline(params: {
  diagnosticProfile: DiagnosticTurnResponse['collectedProfile'];
  rawGoalPrompt: string;
  client?: GeminiClientLike;
}): Promise<RawOutlinePayload> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('curriculum');
  const p = params.diagnosticProfile;
  const nonProgramming = isNonProgrammingSubject(
    `${p.subject} ${params.rawGoalPrompt}`
  );

  const systemInstruction = `You are the SkillForge AI Curriculum Outline Architect (Pass A of 2-Pass Generation).
Design an intelligently scoped, Dometrain-style hands-on curriculum blueprint tailored strictly to what the learner wants to achieve, their existing experience, and their target depth.

Strict Pass-A Standards:
1. Intelligent Scope-Driven Micro-Lesson Sizing & Complete Course Arc:
   - Each \`lessonOutlines\` entry is intentionally ultra-compact (\`{ title, estimatedMinutes, focus }\`) so you can output the COMPLETE end-to-end syllabus across ALL milestones and modules in one pass without truncating.
   - NEVER stop after 1 milestone or 1 module on a multi-week or applied mastery course. Map the ENTIRE progression from first working code through core features, domain/AI workflows, error handling, testing, performance, and deployment.
   - Decide the number of milestones, modules, and micro-lessons INTELLIGENTLY based on the real breadth of the learner's goal, weekly hours, background, and desired proficiency — NEVER squeeze a broad multi-week track into 5 lessons:
     * Narrow 1-week focused skill / quick intro -> ~8-15 micro-lessons across 2-4 modules.
     * Practical framework / applied engineering track (e.g. FastAPI for AI Engineering) -> ~25-45 micro-lessons across 3-5 milestones (2-3 modules each, 4-8 micro-lessons per module).
     * Comprehensive full language/platform mastery track -> ~45-80+ micro-lessons across 4-8 milestones and 8-12+ modules.
   - Just like Dometrain, make every lesson an atomic single-skill micro-lesson (5-15 minutes each — ONE focused skill + ONE practical challenge per lesson, NOT bundled 60-minute topics).
   - START WITH PRACTICAL VALUE ON LESSON 1: Put the learner writing useful, real code or configuration on Lesson 1 (e.g., for FastAPI, Lesson 1 builds your first \`FastAPI()\` endpoint — skip low-level protocol plumbing like raw ASGI/WSGI or TCP sockets unless the learner explicitly asks for internals).
   - RESPECT LEARNER EXISTING KNOWLEDGE: If the learner already knows intermediate Python (or another baseline), do NOT waste modules re-teaching basic variables/loops — briefly introduce only the needed syntax (e.g. Pydantic hints or \`async/await\`) right where it is used.
   - Tag every module with curriculumTier ('essential' or 'enrichment') and prerequisiteModuleCodes (referencing earlier moduleCodes only; MOD1 has []).
   - Define distinct competencies with codes (e.g. FASTAPI-101, PYD-201).
2. Practical-First Domain Format Adaptation (CRITICAL):
   - PRACTICAL SUBJECTS (programming, frameworks, AI/LLM APIs, DevOps, Cloud, SQL, CLI/Linux, Architecture/System Design):
     * Programming / Frameworks / AI Engineering -> EVERY lesson MUST use format="coding_and_debugging". NEVER assign "conceptual_and_mathematical" or written essays to a coding course!
     * Cloud / Infrastructure / CI-CD -> "cloud_and_operations".
     * Linux / Networking / Security / CLI -> "troubleshooting_and_cli".
     * System Design / Architecture -> "architecture_and_design".
   - STRICTLY THEORETICAL SUBJECTS ONLY (e.g., Philosophy, History, Ethics, Pure Mathematical Proofs, Macroeconomics theory) -> use "conceptual_and_mathematical".
   ${
     nonProgramming
       ? 'CRITICAL FOR NON-PROGRAMMING SUBJECT: NEVER assign format="coding_and_debugging".'
       : ''
   }
3. Compact Outline Clarity:
   - Keep each lesson \`focus\` to one crisp, action-oriented sentence starting with a concrete verb (e.g., Build, Implement, Validate, Configure, Debug, Stream, Test, Deploy — NEVER passive verbs like "Learn" or "Understand" in practical tracks).
   - Write every module rationale and milestone outcome in direct learner-facing language (e.g., "Build async FastAPI routes and return validated JSON"), never meta-teacher phrasing like "Introduce..." or "Teach how to...".
   - REAL-WORLD SETUP LESSONS: Local environment initialization, package/CLI installs, and cloud account/CLI auth steps are welcome when genuinely needed so the learner builds a real working setup; keep them concise (5-10m) and clearly describe the commands and expected verification output.
   - LOGICAL DEPENDENCY ORDER: In testing modules, place mocking / dependency overrides BEFORE CI integration.
4. Strict JSON Output Shape:
   - Return ONE single top-level JSON object starting with '{' and ending with '}' containing title, subject, overallObjective, competencies, and milestones.
   - NEVER return a top-level JSON array '[...]'.`;

  const prompt = `Architect the Pass-A Curriculum Outline for:
- Subject: ${p.subject}
- Learning Objective: ${p.learningObjective}
- Raw User Goal: ${params.rawGoalPrompt}
- Current Experience: ${p.currentExperience}
- Verified Proficiency Band: ${p.verifiedProficiencyBand || 'calibrated'}
- Existing Knowledge: ${p.existingKnowledge.join(', ') || 'General computing literacy'}
- Identified Weaknesses: ${p.identifiedWeaknesses?.join('; ') || 'None noted'}
- Desired Proficiency: ${p.desiredProficiency}
- Weekly Hours: ${p.weeklyHours}
- Preferred Approach: ${p.preferredApproach}
- Practical Outcomes: ${p.practicalOutcomes.join('; ')}`;

  return executeWithZodValidation({
    operationName: 'CurriculumOutlinePassA',
    schema: CurriculumOutlineSchema,
    generate: (correctionHint) =>
      withGeminiRetry('CurriculumOutlinePassA', () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
          config: {
        systemInstruction,
        maxOutputTokens: 8192,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            title: { type: Type.STRING },
            subject: { type: Type.STRING },
            overallObjective: { type: Type.STRING },
            startingProficiency: { type: Type.STRING },
            desiredProficiency: { type: Type.STRING },
            suggestedDurationWeeks: { type: Type.INTEGER },
            prerequisites: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                  verified: { type: Type.BOOLEAN },
                },
                required: ['title', 'description', 'verified'],
              },
            },
            completionCriteria: { type: Type.ARRAY, items: { type: Type.STRING } },
            competencies: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  code: { type: Type.STRING },
                  title: { type: Type.STRING },
                  description: { type: Type.STRING },
                },
                required: ['code', 'title', 'description'],
              },
            },
            milestones: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  outcome: { type: Type.STRING },
                  completionCriteria: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  estimatedHours: { type: Type.INTEGER },
                  modules: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        moduleCode: { type: Type.STRING },
                        title: { type: Type.STRING },
                        rationale: { type: Type.STRING },
                        curriculumTier: {
                          type: Type.STRING,
                          enum: ['essential', 'enrichment'],
                        },
                        prerequisiteModuleCodes: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        estimatedMinutes: { type: Type.INTEGER },
                        format: {
                          type: Type.STRING,
                          enum: [...INSTRUCTIONAL_FORMATS],
                        },
                        competencyCodes: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        practicalAssignmentTitle: { type: Type.STRING },
                        practicalAssignmentScenario: { type: Type.STRING },
                        lessonOutlines: {
                          type: Type.ARRAY,
                          items: {
                            type: Type.OBJECT,
                            properties: {
                              title: { type: Type.STRING },
                              estimatedMinutes: { type: Type.INTEGER },
                              focus: { type: Type.STRING },
                              format: {
                                type: Type.STRING,
                                enum: [...INSTRUCTIONAL_FORMATS],
                              },
                            },
                            required: [
                              'title',
                              'estimatedMinutes',
                              'focus',
                            ],
                          },
                        },
                      },
                      required: [
                        'moduleCode',
                        'title',
                        'rationale',
                        'format',
                        'competencyCodes',
                        'lessonOutlines',
                      ],
                    },
                  },
                },
                required: [
                  'title',
                  'outcome',
                  'modules',
                ],
              },
            },
            capstoneProject: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                realWorldScenario: { type: Type.STRING },
                requirements: { type: Type.ARRAY, items: { type: Type.STRING } },
                evaluationCriteria: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: [
                'title',
                'description',
                'realWorldScenario',
                'requirements',
                'evaluationCriteria',
              ],
            },
          },
          required: [
            'title',
            'subject',
            'overallObjective',
            'startingProficiency',
            'desiredProficiency',
            'suggestedDurationWeeks',
            'competencies',
            'milestones',
          ],
        },
      },
    })
  ),
    semanticValidate: async (data) => {
      const compCodes = new Set(data.competencies.map((c) => c.code));
      if (compCodes.size !== data.competencies.length) {
        return 'competencies must have unique code values.';
      }
      const totalMilestones = data.milestones.length;
      let totalModules = 0;
      let totalLessons = 0;
      for (const ms of data.milestones) {
        for (const mod of ms.modules) {
          totalModules++;
          totalLessons += mod.lessonOutlines.length;
          if (nonProgramming && mod.format === 'coding_and_debugging') {
            return `Module "${mod.title}" uses coding_and_debugging format for non-programming subject "${p.subject}".`;
          }
          for (const code of mod.competencyCodes) {
            if (!compCodes.has(code)) {
              return `Module "${mod.title}" references unknown competencyCode "${code}".`;
            }
          }
          if (nonProgramming) {
            for (const lo of mod.lessonOutlines) {
              if (lo.format === 'coding_and_debugging') {
                return `Lesson "${lo.title}" uses coding_and_debugging format for non-programming subject "${p.subject}".`;
              }
            }
          }
        }
      }

      const statedWeeks = Math.max(1, data.suggestedDurationWeeks || 1);
      const weeklyHours = Math.max(1, p.weeklyHours || 3);
      const budgetHours = statedWeeks * weeklyHours;
      const isNarrowScope =
        statedWeeks <= 1 ||
        budgetHours <= 5 ||
        /\b(quick|crash course|single topic|1[- ]?week|basics only|short intro)\b/i.test(
          `${params.rawGoalPrompt} ${p.learningObjective}`
        );

      if (!isNarrowScope) {
        const minMilestones = statedWeeks >= 4 || budgetHours >= 14 ? 3 : 2;
        const minModules = statedWeeks >= 4 || budgetHours >= 14 ? 5 : 3;
        const minLessons = statedWeeks >= 4 || budgetHours >= 14 ? 20 : 12;

        if (
          totalMilestones < minMilestones ||
          totalModules < minModules ||
          totalLessons < minLessons
        ) {
          return `Curriculum outline is incomplete for a ${statedWeeks}-week (~${budgetHours}h) "${p.subject}" track: received only ${totalMilestones} milestone(s), ${totalModules} module(s), and ${totalLessons} micro-lesson(s). Expand the full end-to-end progression to at least ${minMilestones} milestones, ${minModules} modules, and ${minLessons}+ atomic 5-15m micro-lessons using compact { title, estimatedMinutes, focus } lesson entries covering foundations, core workflows, applied/AI integration, testing, and production readiness.`;
        }
      }

      return null;
    },
    maxAttempts: 3,
  });
}

/**
 * Pass B: Expands a single outlined module into deep instructional mechanics,
 * diagrams, trade-off tables, exercises, practical assignment deliverables,
 * and multi-format module assessments. Executed concurrently per module.
 */
interface ExpandSingleModulePassBParams {
  subject: string;
  outlineTitle: string;
  desiredProficiency: string;
  milestoneTitle: string;
  moduleOutline: RawOutlinePayload['milestones'][0]['modules'][0];
  previousLessonTitles: string[];
  missingEssentialTopicsToInject: string[];
  nonProgramming: boolean;
  client?: GeminiClientLike;
}

async function runModulePassBRequest(
  params: ExpandSingleModulePassBParams,
  options?: {
    maxAttempts?: number;
    operationSuffix?: string;
    onPartialValid?: (data: RawExpandedModulePayload) => void;
  }
): Promise<RawExpandedModulePayload> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('curriculum');
  const mod = params.moduleOutline;
  const opName = `CurriculumExpandPassB:${mod.moduleCode}${options?.operationSuffix ?? ''}`;

  const modHasSetupLesson = mod.lessonOutlines.some((lo) =>
    isSetupConfirmationLesson(lo.title, '', lo.objectiveStatement)
  );

  const systemInstruction = `You are the SkillForge AI Module Expansion Engine (Pass B of 2-Pass Generation).
Write lessons so clearly that a regular person with ZERO prior background in this topic understands every line on the first read.

STRICT ANTI-JARGON & CLARITY RULES (CRITICAL):
- SINGLE-TOPIC FOCUS RULE: Teach ONLY the single topic in this lesson's title. Never pull future lessons into an earlier lesson (for example, an "Install Python, Git, and VS Code" lesson ONLY covers installing those tools and running \`--version\` checks — NEVER dump \`venv\`, \`pip install fastapi\`, \`sys.version.split()\`, or \`uvicorn.run()\` into it!).
- BAN buzzword soup: NEVER write dense corporate/academic sentences like "API contracts require strict runtime validation to ensure LLM function calling and RAG context schemas never crash production microservices."
- Talk like a patient human teacher explaining to a friend: short sentences (10-18 words), everyday analogies first (e.g. "Think of Pydantic like a bouncer checking IDs before data enters your app").
- DECODE EVERY SYMBOL & TERM: Never drop an unexplained keyword, abbreviation, or syntax token into a code snippet or challenge. Format "Key Terms & Syntax Decoded" strictly as separate markdown bullet lines (\`- **Term**: plain explanation\`), NEVER as curly-brace blobs like \`{Term1:desc1;Term2:desc2}\`.
- TEACH EVERYTHING THE CHALLENGE NEEDS: Every single function, parameter, type, or pattern needed to complete the lesson's exercise MUST be taught and demonstrated in the examples above it.
- NEVER paste starter code inside \`exercisePrompt\` — put code ONLY in \`exerciseStarterCode\`.
- BITE-SIZED PROGRESSIVE EXAMPLES: Populate \`codeExamples\` with 2-3 short, progressive snippets (4-8 lines EACH, concise and token-efficient, never one giant uncommented dump):
  * Example 1: Smallest working example (how to create/define it, with inline comments on key lines).
  * Example 2: Adding rules, options, or modifying/accessing values (decoding every parameter).
  * Example 3 (optional): Running it in action — showing valid usage and what an error looks like when given bad input.
- VALID JSON OUTPUT: Emit standard JSON strings (never double-escape newlines as literal \`\\\\n\` inside code blocks and never wrap code blocks in markdown fences).

Strict Expansion Requirements:
1. Lesson Depth (CRITICAL):
   - Preserve every lesson title from the outline (generate exact count: ${mod.lessonOutlines.length} lessons).
   - Each lesson MUST include:
     * objectiveStatement starting with a clear plain-English action verb + concrete measurableCriteria
     * motivation (2-3 plain sentences with an everyday analogy explaining what this is and why it's useful — ZERO unexplained jargon)
     * problemSolved & relationToPrevious (concrete everyday example of what goes wrong without this, and how it builds on the last lesson)
     * conceptualExplanation (>= 80 chars: explain how it works in simple everyday words, followed by a bulleted "Key Terms & Syntax Decoded:" section using one \`- **Term**: explanation\` bullet per line)
     * internalMechanics (>= 120 chars: numbered 1-2-3 walkthrough of what happens step by step in plain English)
     * whenToUse, commonMistakes (>= 2 realistic beginner pitfalls explained simply), practicalApplications (>= 2 relatable real-world examples)
     * tradeoffsAndAlternatives (>= 2 comparative approaches with simple pros, cons, whenToUse)
     * diagram: 3-5 nodes and >= 2 valid edges referencing those node IDs
     * codeExamples (2-3 progressive snippets) + codeExampleTitle/Language/Code/Explanation (matching Example 1): ${
       params.nonProgramming
         ? 'NON-PROGRAMMING SUBJECT: NEVER assign format="coding_and_debugging" and NEVER write Python/JS/C#/Java functions or classes (no def/function/class). Use architecture_spec, http, dns, yaml, cli, or table artifacts.'
         : modHasSetupLesson
           ? 'For setup lessons (installing tools/packages, creating a venv, CLI login), keep codeExamples strictly to copy-pasteable terminal commands (`language: "bash"`) + expected output. For coding lessons, provide 2-3 short (4-10 line), line-by-line commented snippets.'
           : 'Provide 3 short (4-10 line), line-by-line commented snippets progressing from basic creation -> rules/options -> running it with valid & invalid input.'
     }
     * practicalDemonstration & ONE focused interactive challenge (explicit exerciseInteractionType, exerciseTitle, exercisePrompt, >= 2 exerciseAcceptanceCriteria, >= 2 progressive exerciseHints):
       - CRITICAL: Target 5-15 minutes per micro-lesson. Make challenge format follow WHAT THE LEARNER IS EXPECTED TO DEMONSTRATE!
       - EXPLICIT INTERACTION TYPE SELECTION (REQUIRED): Set \`exerciseInteractionType\` on EVERY lesson to one of: \`code_editor\`, \`debugging\`, \`multiple_choice\`, \`multiple_select\`, \`short_text\`, \`numerical\`, \`terminal_command\`, \`sequence\`, \`scenario\`, \`structured_response\`.
         * Environment / virtualenv (\`venv\`) / package manager (\`pip\`, \`npm\`, \`poetry\`, \`uv\`) / CLI setup lessons: NEVER use \`code_editor\` or invent a Python function like \`def verify_...(data):\`! Use \`multiple_choice\` (4 real options a/b/c/d + 1 \`exerciseCorrectOptionIds\` + \`exerciseExplanation\`) OR \`terminal_command\` (\`exerciseAcceptedCommands\` array of valid shell command equivalents, e.g. ["source .venv/bin/activate", ". .venv/bin/activate"]). When teaching \`venv\`, explicitly distinguish Unix/macOS activation (\`source .venv/bin/activate\`) from Windows activation (\`.venv\\Scripts\\activate\` / \`.venv\\Scripts\\Activate.ps1\`).
         * Conceptual / HTTP protocol / architecture / trade-off lessons: use \`multiple_choice\`, \`multiple_select\`, \`scenario\` (with \`exerciseScenarioContext\`), \`sequence\` (\`exerciseSequenceItems\` + \`exerciseCorrectSequenceIds\`), or \`short_text\` — do NOT force a Python IDE merely because the course uses Python!
         * Quantitative calculation lessons: use \`numerical\` with \`exerciseExpectedNumericValue\` and \`exerciseNumericTolerance\`.
         * Non-programming subjects (${params.nonProgramming ? 'ACTIVE FOR THIS SUBJECT' : 'when applicable'}): NEVER use \`code_editor\` or \`debugging\`; select \`scenario\`, \`multiple_choice\`, \`multiple_select\`, \`numerical\`, \`sequence\`, \`short_text\`, or \`structured_response\`.
         * Hands-on code implementation & validation lessons (Python syntax, async functions, Pydantic models, FastAPI endpoints): use \`code_editor\` (or \`debugging\` for bug-fix objectives). Never use \`terminal_command\` for writing application source code!
       - REQUIRED FIELDS WHEN \`exerciseInteractionType\` IS \`code_editor\` OR \`debugging\`:
         * Keep \`exerciseStarterCode\` 100% specific to THIS lesson's title — zero unrelated imports, zero artificial \`def verify_*\`/\`def apply_*\` names, and single-line \`# TODO:\` / \`// TODO:\` comments on exact indented lines where code belongs.
         * Include \`exerciseTargetSignature\`, 2 concrete testable \`exerciseExpectedExamples\` ({input, output} — NEVER prose descriptions like "HTML page containing..." or undeclared variables like "client.get(...)"), a runnable \`exerciseSandboxTestCode\` harness (\`from solution import ...\` + \`TESTS = [("name", lambda: ...)]\`), and \`exerciseReferenceSolution\`.
       - REQUIRED FIELDS FOR NON-CODE TYPES:
         * For objective/quiz/numerical/terminal/sequence challenges, NEVER reveal the answer or correct value inside \`exerciseAcceptanceCriteria\` (describe the concept tested, not the answer).
         * Leave \`exerciseStarterCode: ""\` and populate the required fields for the chosen \`exerciseInteractionType\` (\`exerciseOptions\` + \`exerciseCorrectOptionIds\` for MCQ/multi-select; \`exerciseAcceptedCommands\` for \`terminal_command\`; \`exerciseSequenceItems\` + \`exerciseCorrectSequenceIds\` for \`sequence\`; \`exerciseExpectedNumericValue\` + \`exerciseNumericTolerance\` for \`numerical\`; \`exerciseScenarioContext\` for \`scenario\`).
2. Practical Assignment:
   - Provide >= 2 concrete deliverables and >= 2 verifiable acceptanceCriteria.
3. Multi-Format Module Assessments:
   - Generate EXACTLY 3 moduleAssessmentQuestions summing to 100 maxPoints:
     (1) 1 multiple_choice (4 options a/b/c/d, exactly 1 correctOptionIds, 25 pts)
     (2) 1 multiple_select (4 options a/b/c/d, 2-3 correctOptionIds, 30 pts)
     (3) 1 ${params.nonProgramming ? 'architecture_design or conceptual_explanation' : 'debugging or practical_task'} (empty options/correctOptionIds, 45 pts) with specific rubric and expectedCriteria.`;

  const prompt = `Expand Module "${mod.title}" (${mod.moduleCode}) in Curriculum "${params.outlineTitle}" (${params.subject}):
- Milestone: ${params.milestoneTitle}
- Rationale: ${mod.rationale}
- Format: ${mod.format}
- Target Proficiency: ${params.desiredProficiency}
- Preceding Lessons Covered Earlier: ${params.previousLessonTitles.join(' -> ') || 'Initial module'}
- Assigned Practical Assignment: ${mod.practicalAssignmentTitle} — ${mod.practicalAssignmentScenario}
${
  params.missingEssentialTopicsToInject.length > 0
    ? `- IMPORTANT COVERAGE REMEDIATION: Explicitly teach and verify these essential topics inside this module's lessons, examples, and assessment: ${params.missingEssentialTopicsToInject.join(', ')}`
    : ''
}
- Outlined Lessons to Expand:
${mod.lessonOutlines
  .map(
    (l, i) => {
      const prof = classifyLessonObjectiveForChallenge({
        subject: params.subject,
        lessonTitle: l.title,
        lessonFormat: l.format,
        objectives: [l.objectiveStatement, l.measurableCriteria],
        nonProgramming: params.nonProgramming,
      });
      return `  ${i + 1}. "${l.title}" (${l.estimatedMinutes} min, format=${l.format}) | Objective: ${l.objectiveStatement} | Key topics: ${l.keyTopics.join(', ')} | Recommended exerciseInteractionType: ${prof.recommendedInteractionType} (allowed: ${prof.allowedInteractionTypes.join(', ')})`;
    }
  )
  .join('\n')}`;

  const result = await executeWithZodValidation({
    operationName: opName,
    schema: ExpandedModuleSchema,
    generate: (correctionHint) =>
      withGeminiRetry(opName, () =>
        ai.models.generateContent({
          model,
          contents: `${correctionHint ? `CORRECTION REQUIRED: ${correctionHint}\n\n` : ''}${prompt}`,
          config: {
        systemInstruction,
        maxOutputTokens: 8192,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            practicalAssignment: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                scenario: { type: Type.STRING },
                deliverables: { type: Type.ARRAY, items: { type: Type.STRING } },
                acceptanceCriteria: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: ['title', 'scenario', 'deliverables', 'acceptanceCriteria'],
            },
            lessons: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  title: { type: Type.STRING },
                  estimatedMinutes: { type: Type.INTEGER },
                  format: {
                    type: Type.STRING,
                    enum: [...INSTRUCTIONAL_FORMATS],
                  },
                  objectiveStatement: { type: Type.STRING },
                  measurableCriteria: { type: Type.STRING },
                  prerequisites: { type: Type.ARRAY, items: { type: Type.STRING } },
                  motivation: { type: Type.STRING },
                  problemSolved: { type: Type.STRING },
                  relationToPrevious: { type: Type.STRING },
                  conceptualExplanation: { type: Type.STRING },
                  internalMechanics: { type: Type.STRING },
                  whenToUse: { type: Type.STRING },
                  commonMistakes: { type: Type.ARRAY, items: { type: Type.STRING } },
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
                  diagramTitle: { type: Type.STRING },
                  diagramNodes: {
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
                  diagramEdges: {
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
                  codeExampleTitle: { type: Type.STRING },
                  codeExampleLanguage: { type: Type.STRING },
                  codeExampleCode: { type: Type.STRING },
                  codeExampleExplanation: { type: Type.STRING },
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
                  exerciseTitle: { type: Type.STRING },
                  exerciseInteractionType: {
                    type: Type.STRING,
                    enum: [...CHALLENGE_INTERACTION_TYPES],
                  },
                  exercisePrompt: { type: Type.STRING },
                  exerciseScenarioContext: { type: Type.STRING },
                  exerciseAcceptanceCriteria: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  exerciseHints: { type: Type.ARRAY, items: { type: Type.STRING } },
                  exerciseStarterCode: { type: Type.STRING },
                  exerciseTargetSignature: { type: Type.STRING },
                  exerciseExpectedExamples: {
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
                  exerciseOptions: {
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
                  exerciseCorrectOptionIds: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  exerciseExpectedNumericValue: { type: Type.NUMBER },
                  exerciseNumericTolerance: { type: Type.NUMBER },
                  exerciseNumericUnit: { type: Type.STRING },
                  exerciseCalculationExpression: { type: Type.STRING },
                  exerciseRoundingInstruction: { type: Type.STRING },
                  exerciseTerminalPrompt: { type: Type.STRING },
                  exerciseAcceptedCommands: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  exerciseSimulatedStdout: { type: Type.STRING },
                  exerciseSequenceItems: {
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
                  exerciseCorrectSequenceIds: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  exerciseReferenceSolution: { type: Type.STRING },
                  exerciseExplanation: { type: Type.STRING },
                  exerciseSandboxTestCode: { type: Type.STRING },
                  summary: { type: Type.STRING },
                  acceptanceCriteria: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                },
                required: [
                  'title',
                  'estimatedMinutes',
                  'format',
                  'objectiveStatement',
                  'measurableCriteria',
                  'prerequisites',
                  'motivation',
                  'problemSolved',
                  'relationToPrevious',
                  'conceptualExplanation',
                  'internalMechanics',
                  'whenToUse',
                  'commonMistakes',
                  'practicalApplications',
                  'tradeoffsAndAlternatives',
                  'diagramTitle',
                  'diagramNodes',
                  'diagramEdges',
                  'codeExampleTitle',
                  'codeExampleLanguage',
                  'codeExampleCode',
                  'codeExampleExplanation',
                  'practicalDemonstration',
                  'exerciseTitle',
                  'exerciseInteractionType',
                  'exercisePrompt',
                  'exerciseAcceptanceCriteria',
                  'exerciseHints',
                  'summary',
                  'acceptanceCriteria',
                ],
              },
            },
            moduleAssessmentQuestions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  type: {
                    type: Type.STRING,
                    enum: [...ASSESSMENT_QUESTION_TYPES],
                  },
                  difficulty: {
                    type: Type.STRING,
                    enum: [...ASSESSMENT_DIFFICULTIES],
                  },
                  prompt: { type: Type.STRING },
                  options: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        id: { type: Type.STRING },
                        text: { type: Type.STRING },
                      },
                      required: ['id', 'text'],
                    },
                  },
                  correctOptionIds: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  expectedCriteria: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  rubric: { type: Type.STRING },
                  maxPoints: { type: Type.INTEGER },
                },
                required: [
                  'type',
                  'difficulty',
                  'prompt',
                  'options',
                  'correctOptionIds',
                  'expectedCriteria',
                  'rubric',
                  'maxPoints',
                ],
              },
            },
          },
          required: [
            'practicalAssignment',
            'lessons',
            'moduleAssessmentQuestions',
          ],
        },
      },
    })
  ),
    semanticValidate: async (data) => {
      if (data.lessons.length < mod.lessonOutlines.length) {
        if (data.lessons.length >= 1) {
          options?.onPartialValid?.(data);
        }
        return `Expected ${mod.lessonOutlines.length} lessons for ${mod.moduleCode}, received ${data.lessons.length}.`;
      }
      const checkedLessons = data.lessons.slice(0, mod.lessonOutlines.length);
      for (const l of checkedLessons) {
        if (params.nonProgramming && l.format === 'coding_and_debugging') {
          return `Lesson "${l.title}" cannot use coding_and_debugging for non-programming subject "${params.subject}".`;
        }
        const resolvedLessonInteraction =
          l.exerciseInteractionType ??
          resolveChallengeInteractionType({
            responseFormat: l.exerciseResponseFormat,
            options: l.exerciseOptions,
            correctOptionIds: l.exerciseCorrectOptionIds,
            expectedNumericValue: l.exerciseExpectedNumericValue,
            acceptedCommands: l.exerciseAcceptedCommands,
            sequenceItems: l.exerciseSequenceItems,
            starterCode: l.exerciseStarterCode,
          });
        const exampleLangs = [
          ...(l.codeExamples ?? []).map((e) => e.language),
          ...(l.codeExampleCode?.trim() ? [l.codeExampleLanguage] : []),
        ].filter(Boolean);
        const challengeCheck = validateGeneratedChallenge({
          interactionType: resolvedLessonInteraction,
          title: l.exerciseTitle,
          prompt: l.exercisePrompt,
          scenarioContext: l.exerciseScenarioContext,
          acceptanceCriteria: l.exerciseAcceptanceCriteria,
          hints: l.exerciseHints,
          options: l.exerciseOptions,
          correctOptionIds: l.exerciseCorrectOptionIds,
          expectedNumericValue: l.exerciseExpectedNumericValue,
          numericTolerance: l.exerciseNumericTolerance,
          numericUnit: l.exerciseNumericUnit,
          calculationExpression: l.exerciseCalculationExpression,
          roundingInstruction: l.exerciseRoundingInstruction,
          requireVerifiedExpression: resolvedLessonInteraction === 'numerical',
          terminalPrompt: l.exerciseTerminalPrompt,
          acceptedCommands: l.exerciseAcceptedCommands,
          sequenceItems: l.exerciseSequenceItems,
          correctSequenceIds: l.exerciseCorrectSequenceIds,
          starterCode: l.exerciseStarterCode,
          language:
            resolvedLessonInteraction === 'code_editor' ||
            resolvedLessonInteraction === 'debugging'
              ? l.codeExampleLanguage &&
                ['python', 'javascript', 'typescript', 'go', 'csharp', 'py', 'js', 'ts'].includes(
                  l.codeExampleLanguage.trim().toLowerCase()
                )
                ? l.codeExampleLanguage
                : 'python'
              : undefined,
          targetSignature: l.exerciseTargetSignature,
          expectedExamples: l.exerciseExpectedExamples,
          sandboxTestCode: l.exerciseSandboxTestCode,
          referenceSolution: l.exerciseReferenceSolution,
          lessonContext: {
            subject: params.subject,
            lessonTitle: l.title,
            lessonFormat: l.format,
            objectives: [l.objectiveStatement, l.measurableCriteria],
            exampleLanguages: exampleLangs,
            nonProgramming: params.nonProgramming,
          },
        });
        if (!challengeCheck.valid) {
          return `Lesson "${l.title}" challenge validation failed: ${challengeCheck.errors.join(' | ')}`;
        }
        if (
          (resolvedLessonInteraction === 'code_editor' ||
            resolvedLessonInteraction === 'debugging') &&
          l.exerciseStarterCode?.trim()
        ) {
          const rawLang = (l.codeExampleLanguage || 'python').trim().toLowerCase();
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
          const repairedStarter = repairStarterCode(l.exerciseStarterCode, labLang);
          const depAudit = auditCodeChallengeDependencies({
            language: labLang,
            starterCode: repairedStarter,
            referenceSolution: l.exerciseReferenceSolution,
            sandboxTestCode: l.exerciseSandboxTestCode,
            targetSignature: l.exerciseTargetSignature,
            lessonContextText: `${params.subject} ${l.title} ${l.objectiveStatement} ${l.exercisePrompt}`,
          });
          if (!depAudit.valid) {
            return `Lesson "${l.title}" failed dependency audit: ${depAudit.errors.join(' | ')}`;
          }
          if (l.exerciseSandboxTestCode?.trim()) {
            const refVerify = await verifyExecutableCodeChallenge({
              language: labLang,
              starterCode: repairedStarter,
              referenceSolution: l.exerciseReferenceSolution,
              sandboxTestCode: l.exerciseSandboxTestCode,
              targetSignature: l.exerciseTargetSignature,
              lessonContextText: `${params.subject} ${l.title} ${l.objectiveStatement} ${l.exercisePrompt}`,
              prompt: l.exercisePrompt,
            });
            if (!refVerify.verified && refVerify.status !== 'unavailable_runtime') {
              return `Lesson "${l.title}" failed reference-solution verification (${refVerify.status}): ${refVerify.errors.join(' | ')}`;
            }
          }
        }
        const nodeIds = new Set(l.diagramNodes.map((n) => n.id));
        const labelToId = new Map(
          l.diagramNodes.map((n) => [n.label.toLowerCase(), n.id])
        );
        const hasValidEdge = l.diagramEdges.some((e) => {
          const from = nodeIds.has(e.from)
            ? e.from
            : labelToId.get(e.from.toLowerCase());
          const to = nodeIds.has(e.to)
            ? e.to
            : labelToId.get(e.to.toLowerCase());
          return Boolean(from && to && nodeIds.has(from) && nodeIds.has(to));
        });
        if (!hasValidEdge) {
          return `Lesson "${l.title}" diagramEdges must reference valid diagramNodes.`;
        }
      }
      for (let i = 0; i < data.moduleAssessmentQuestions.length; i++) {
        const q = data.moduleAssessmentQuestions[i];
        if (q.type === 'multiple_choice' || q.type === 'multiple_select') {
          if (q.options.length < 2) {
            return `moduleAssessmentQuestions[${i}] (${q.type}) must provide at least 2 options.`;
          }
          const optionIds = new Set(q.options.map((o) => o.id));
          const validCorrect = q.correctOptionIds.filter((id) =>
            optionIds.has(id)
          );
          if (q.type === 'multiple_choice' && validCorrect.length !== 1) {
            return `moduleAssessmentQuestions[${i}] (multiple_choice) must provide 1 valid correctOptionIds entry.`;
          }
          if (q.type === 'multiple_select' && validCorrect.length === 0) {
            return `moduleAssessmentQuestions[${i}] (multiple_select) must provide at least 1 valid correctOptionIds entry.`;
          }
        }
      }
      return null;
    },
    maxAttempts: options?.maxAttempts ?? 3,
  });

  return {
    ...result,
    lessons: result.lessons.slice(0, mod.lessonOutlines.length),
  };
}

/**
 * Pass B orchestrator with automatic per-lesson fallback:
 * Tries expanding all lessons in the module in one call; if a model with a lower
 * output-token cap drops a lesson or truncates mid-module, automatically reuses
 * any valid lessons already produced and expands only the missing lessons
 * individually (1 lesson per compact call).
 */
async function expandSingleModulePassB(
  params: ExpandSingleModulePassBParams
): Promise<RawExpandedModulePayload> {
  const mod = params.moduleOutline;
  if (mod.lessonOutlines.length <= 1) {
    return runModulePassBRequest(params, { maxAttempts: 3 });
  }

  let bestPartial: RawExpandedModulePayload | null = null;
  try {
    return await runModulePassBRequest(params, {
      maxAttempts: 2,
      onPartialValid: (partial) => {
        if (!bestPartial || partial.lessons.length > bestPartial.lessons.length) {
          bestPartial = partial;
        }
      },
    });
  } catch (err) {
    console.warn(
      `[AI:CurriculumExpandPassB:${mod.moduleCode}] Multi-lesson expansion failed (${err instanceof Error ? err.message : String(err)}); falling back to per-lesson expansion.`
    );
  }

  const collectedLessons: RawExpandedModulePayload['lessons'] = bestPartial
    ? [...(bestPartial as RawExpandedModulePayload).lessons]
    : [];
  let baseModule: RawExpandedModulePayload | null = bestPartial;

  for (let idx = collectedLessons.length; idx < mod.lessonOutlines.length; idx++) {
    const singleOutline = mod.lessonOutlines[idx];
    const singleExpanded = await runModulePassBRequest(
      {
        ...params,
        moduleOutline: {
          ...mod,
          lessonOutlines: [singleOutline],
        },
        previousLessonTitles: [
          ...params.previousLessonTitles,
          ...mod.lessonOutlines.slice(0, idx).map((l) => l.title),
        ],
        missingEssentialTopicsToInject:
          idx === collectedLessons.length
            ? params.missingEssentialTopicsToInject
            : [],
      },
      {
        maxAttempts: 3,
        operationSuffix: `:L${idx + 1}`,
      }
    );

    if (!baseModule) {
      baseModule = singleExpanded;
    }
    if (singleExpanded.lessons[0]) {
      collectedLessons.push(singleExpanded.lessons[0]);
    }
  }

  if (!baseModule) {
    throw new GeminiServiceError(
      `CurriculumExpandPassB:${mod.moduleCode} failed to expand lessons.`,
      502,
      'INVALID_OUTPUT'
    );
  }

  return {
    ...baseModule,
    lessons: collectedLessons.slice(0, mod.lessonOutlines.length),
  };
}

/**
 * Deterministic schema-valid fallback/lazy-outline module builder derived from Pass-A outline data.
 * Allows instant curriculum generation for Modules 2..N (or resilient recovery if Pass B fails),
 * while each lesson automatically expands Just-In-Time when the learner first opens it.
 */
function buildOutlinePlaceholderModule(params: {
  subject: string;
  milestoneTitle: string;
  moduleOutline: RawOutlinePayload['milestones'][0]['modules'][0];
  previousLessonTitles: string[];
  nonProgramming: boolean;
}): RawExpandedModulePayload {
  const { subject, moduleOutline: mod, previousLessonTitles, nonProgramming } = params;
  const prevTopic = previousLessonTitles[previousLessonTitles.length - 1] ?? 'earlier fundamentals';

  const lessons = mod.lessonOutlines.map((lo) => {
    const title = lo.title.trim();
    const topicsSummary =
      lo.keyTopics.length > 0 ? lo.keyTopics.join(', ') : title;
    const objectiveProf = classifyLessonObjectiveForChallenge({
      subject,
      lessonTitle: title,
      lessonFormat: lo.format,
      objectives: [lo.objectiveStatement, lo.measurableCriteria],
      nonProgramming,
    });
    const plannedInteractionType = objectiveProf.recommendedInteractionType;
    const challengeFormat = interactionTypeToPracticeFormat(plannedInteractionType);

    return {
      title,
      estimatedMinutes: lo.estimatedMinutes || 20,
      format: lo.format,
      objectiveStatement: lo.objectiveStatement,
      measurableCriteria: lo.measurableCriteria,
      prerequisites: lo.prerequisites ?? [],
      motivation: `Mastering ${title} gives you practical fluency with ${topicsSummary} in ${subject}. Full plain-English walkthrough and bite-sized examples load automatically when you open this lesson.`,
      problemSolved: `Prevents guesswork and fragile workarounds when working with ${topicsSummary}.`,
      relationToPrevious: `Builds directly on ${prevTopic} within ${mod.title}.`,
      conceptualExplanation: `${lo.objectiveStatement} Key topics covered: ${topicsSummary}. Open this lesson in Classroom to load the full plain-English explanation and worked examples.`,
      internalMechanics: `1. Review ${topicsSummary}.\n2. Connect ${lo.objectiveStatement}.\n3. Verify completion against: ${lo.measurableCriteria}.`,
      whenToUse: `Use these techniques whenever your ${subject} workflow involves ${topicsSummary}.`,
      commonMistakes: [
        `Skipping input/boundary verification when implementing ${title}.`,
        `Confusing configuration defaults while applying ${topicsSummary}.`,
      ],
      practicalApplications: [
        `Applying ${topicsSummary} in production ${subject} workflows.`,
      ],
      tradeoffsAndAlternatives: [
        {
          approach: `Structured ${title} Workflow`,
          pros: 'Predictable, easy to test, and maintainable.',
          cons: 'Takes explicit setup upfront.',
          whenToUse: `Default approach for ${subject} tasks involving ${topicsSummary}.`,
        },
      ],
      diagramTitle: `${title} Flow`,
      diagramNodes: [
        { id: 'n1', label: 'Input / Setup', role: `Prepare data or context for ${title}` },
        { id: 'n2', label: title, role: lo.objectiveStatement },
        { id: 'n3', label: 'Verified Result', role: lo.measurableCriteria },
      ],
      diagramEdges: [
        { from: 'n1', to: 'n2', label: 'applies' },
        { from: 'n2', to: 'n3', label: 'produces' },
      ],
      codeExampleTitle: `${title} Preview`,
      codeExampleLanguage: nonProgramming ? 'text' : 'python',
      codeExampleCode: '',
      codeExampleExplanation: `Open this lesson to auto-generate interactive step-by-step examples for ${title}.`,
      practicalDemonstration: `${lo.objectiveStatement} Verify against: ${lo.measurableCriteria}.`,
      exerciseTitle: `Apply ${title}`,
      exercisePrompt: `${lo.objectiveStatement} Complete the deliverable so it satisfies: ${lo.measurableCriteria}.`,
      exerciseAcceptanceCriteria: [
        lo.measurableCriteria,
        `Correctly applies ${topicsSummary}`,
      ],
      exerciseHints: [
        `Focus on the key topics: ${topicsSummary}.`,
        `Check your solution directly against: ${lo.measurableCriteria}.`,
      ],
      exerciseInteractionType: plannedInteractionType,
      exerciseResponseFormat: challengeFormat,
      exerciseEvaluationStrategy:
        plannedInteractionType === 'multiple_choice' ||
        plannedInteractionType === 'multiple_select'
          ? 'deterministic_objective'
          : plannedInteractionType === 'numerical'
            ? 'deterministic_numerical'
            : plannedInteractionType === 'terminal_command'
              ? 'deterministic_terminal'
              : plannedInteractionType === 'sequence'
                ? 'deterministic_sequence'
                : plannedInteractionType === 'code_editor' ||
                    plannedInteractionType === 'debugging'
                  ? 'sandbox_execution'
                  : 'ai_rubric',
      summary: `${title}: ${lo.objectiveStatement}`,
      acceptanceCriteria: [lo.measurableCriteria],
    };
  });

  const primaryTitle = lessons[0]?.title ?? mod.title;
  return {
    practicalAssignment: {
      title: mod.practicalAssignmentTitle || `${mod.title} Practical Assignment`,
      scenario:
        mod.practicalAssignmentScenario ||
        `Apply the core skills from ${mod.title} in a focused practical task.`,
      deliverables: [
        `Complete working implementation for ${primaryTitle}`,
        `Verification notes covering edge cases in ${mod.title}`,
      ],
      acceptanceCriteria: [
        `All deliverables for ${mod.title} pass verification criteria`,
      ],
    },
    lessons,
    moduleAssessmentQuestions: [
      {
        type: 'conceptual_explanation',
        difficulty: 'foundational',
        prompt: `Explain the core concepts in "${mod.title}" (${primaryTitle}) and describe one common pitfall and how to prevent it.`,
        options: [],
        correctOptionIds: [],
        expectedCriteria: [
          `Accurately explains the core concepts of ${mod.title}`,
          'Identifies at least one concrete pitfall and mitigation',
        ],
        rubric:
          'Full credit for a clear, accurate explanation covering core mechanics and pitfall mitigation.',
        maxPoints: 50,
      },
      {
        type: 'practical_task',
        difficulty: 'applied',
        prompt: `Describe step-by-step how you would apply and test "${primaryTitle}" in a practical ${subject} scenario.`,
        options: [],
        correctOptionIds: [],
        expectedCriteria: [
          'Outlines concrete, workable implementation steps',
          'Includes clear verification or test criteria',
        ],
        rubric:
          'Award credit for practical feasibility and clear verification steps.',
        maxPoints: 50,
      },
    ],
  };
}

/**
 * Two-Pass Structured Curriculum Generation:
 * Pass A: Outline + Expected-Topic Coverage Audit
 * Pass B: Just-In-Time Module Expansion (expands Module 1 immediately so the learner can start
 *         right away; Modules 2..N are populated cleanly from Pass A outlines and auto-expand
 *         on first lesson open, eliminating slow multi-module bottlenecks and mid-generation failures).
 */
export async function generateStructuredCurriculum(params: {
  userId: string;
  diagnosticProfile: DiagnosticTurnResponse['collectedProfile'];
  rawGoalPrompt: string;
  client?: GeminiClientLike;
  /** Optional override to force eager Pass-B expansion of all modules (default false: Module 1 upfront + JIT rest). */
  expandAllModules?: boolean;
}): Promise<{
  goal: LearningGoal;
  learningPath: LearningPath;
  competencies: Competency[];
  starterAssessment: Assessment;
  assessments: Assessment[];
  expectedCoverage: TopicCoverageReport;
}> {
  const model = getModelForRole('curriculum');
  const p = params.diagnosticProfile;
  const nonProgramming = isNonProgrammingSubject(
    `${p.subject} ${params.rawGoalPrompt}`
  );

  // Step 1: Pass A — Generate Scope-Driven Curriculum Outline directly from learner goal & profile
  // (No rigid topic-checklist prompt injection; the AI sizes modules and micro-lessons naturally.)
  const outline = await generateCurriculumOutline({
    diagnosticProfile: p,
    rawGoalPrompt: params.rawGoalPrompt,
    client: params.client,
  });

  // Flatten modules for JIT Pass B expansion
  const moduleTasks: {
    msIdx: number;
    modIdx: number;
    milestoneTitle: string;
    moduleOutline: RawOutlinePayload['milestones'][0]['modules'][0];
    previousLessonTitles: string[];
    missingTopicsForThisModule: string[];
  }[] = [];

  const accumulatedLessonTitles: string[] = [];

  outline.milestones.forEach((ms, msIdx) => {
    ms.modules.forEach((mod, modIdx) => {
      moduleTasks.push({
        msIdx,
        modIdx,
        milestoneTitle: ms.title,
        moduleOutline: mod,
        previousLessonTitles: [...accumulatedLessonTitles],
        missingTopicsForThisModule: [],
      });
      for (const l of mod.lessonOutlines) {
        accumulatedLessonTitles.push(l.title);
      }
    });
  });

  // Step 2: Pass B — Fast Upfront Expansion
  // By default (`expandAllModules` false), expand ONLY Lesson 1 of Module 1 in a single fast call
  // so even a 30-60+ micro-lesson curriculum builds quickly and reliably, while Lessons 2..N of
  // Module 1 and all of Modules 2..N initialize instantaneously from Pass A outlines and auto-expand
  // once on first Classroom visit. If Lesson 1 Pass B fails transiently, fall back gracefully to the
  // outline placeholder so curriculum creation always succeeds.
  const expandAll = params.expandAllModules === true;
  const PASS_B_MAX_CONCURRENCY = 3;
  const expandedResults: RawExpandedModulePayload[] = new Array(
    moduleTasks.length
  );
  const expandedLessonKeys = new Set<string>();

  if (expandAll) {
    let nextQueuePos = 0;
    const runWorker = async () => {
      while (nextQueuePos < moduleTasks.length) {
        const idx = nextQueuePos++;
        const task = moduleTasks[idx];
        try {
          expandedResults[idx] = await expandSingleModulePassB({
            subject: outline.subject || p.subject,
            outlineTitle: outline.title,
            desiredProficiency: outline.desiredProficiency || p.desiredProficiency,
            milestoneTitle: task.milestoneTitle,
            moduleOutline: task.moduleOutline,
            previousLessonTitles: task.previousLessonTitles,
            missingEssentialTopicsToInject: task.missingTopicsForThisModule,
            nonProgramming,
            client: params.client,
          });
          expandedResults[idx].lessons.forEach((_l, lesIdx) => {
            expandedLessonKeys.add(`${task.msIdx}-${task.modIdx}-${lesIdx}`);
          });
        } catch (err) {
          console.warn(
            `[AI:CurriculumExpandPassB:${task.moduleOutline.moduleCode}] Falling back to outline placeholder (${err instanceof Error ? err.message : String(err)}).`
          );
          expandedResults[idx] = buildOutlinePlaceholderModule({
            subject: outline.subject || p.subject,
            milestoneTitle: task.milestoneTitle,
            moduleOutline: task.moduleOutline,
            previousLessonTitles: task.previousLessonTitles,
            nonProgramming,
          });
        }
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(PASS_B_MAX_CONCURRENCY, moduleTasks.length) },
        () => runWorker()
      )
    );
  } else {
    for (let idx = 0; idx < moduleTasks.length; idx++) {
      const task = moduleTasks[idx];
      const placeholderMod = buildOutlinePlaceholderModule({
        subject: outline.subject || p.subject,
        milestoneTitle: task.milestoneTitle,
        moduleOutline: task.moduleOutline,
        previousLessonTitles: task.previousLessonTitles,
        nonProgramming,
      });

      if (idx === 0 && task.moduleOutline.lessonOutlines.length > 0) {
        try {
          const firstLessonOnly = await runModulePassBRequest(
            {
              subject: outline.subject || p.subject,
              outlineTitle: outline.title,
              desiredProficiency: outline.desiredProficiency || p.desiredProficiency,
              milestoneTitle: task.milestoneTitle,
              moduleOutline: {
                ...task.moduleOutline,
                lessonOutlines: [task.moduleOutline.lessonOutlines[0]],
              },
              previousLessonTitles: task.previousLessonTitles,
              missingEssentialTopicsToInject: [],
              nonProgramming,
              client: params.client,
            },
            {
              maxAttempts: 2,
              operationSuffix: ':L1',
            }
          );

          const expandedFirstLesson = firstLessonOnly.lessons[0];
          if (expandedFirstLesson) {
            expandedLessonKeys.add(`${task.msIdx}-${task.modIdx}-0`);
            expandedResults[idx] = {
              practicalAssignment: firstLessonOnly.practicalAssignment,
              lessons: [
                expandedFirstLesson,
                ...placeholderMod.lessons.slice(1),
              ],
              moduleAssessmentQuestions:
                firstLessonOnly.moduleAssessmentQuestions.length > 0
                  ? firstLessonOnly.moduleAssessmentQuestions
                  : placeholderMod.moduleAssessmentQuestions,
            };
            continue;
          }
        } catch (err) {
          console.warn(
            `[AI:CurriculumExpandPassB:${task.moduleOutline.moduleCode}:L1] Falling back to outline placeholder so curriculum generation succeeds (${err instanceof Error ? err.message : String(err)}).`
          );
        }
      }

      expandedResults[idx] = placeholderMod;
    }
  }

  const expandedMap = new Map<string, RawExpandedModulePayload>();
  moduleTasks.forEach((task, idx) => {
    expandedMap.set(`${task.msIdx}-${task.modIdx}`, expandedResults[idx]);
  });

  // Step 5: Assemble normalized domain entities with strict DAG & deduplication invariants
  const now = new Date().toISOString();
  const stamp = Date.now();
  const goalId = `goal-${stamp}`;
  const pathId = `path-${stamp}`;

  const goal: LearningGoal = {
    id: goalId,
    userId: params.userId,
    subject: outline.subject || p.subject,
    rawGoalPrompt: params.rawGoalPrompt,
    targetProficiency: p.desiredProficiency,
    existingKnowledge: p.existingKnowledge,
    practicalOutcomes: p.practicalOutcomes,
    weeklyHours: p.weeklyHours,
    createdAt: now,
  };

  const codeToCompId = new Map<string, string>();
  const competencies: Competency[] = outline.competencies.map((c, idx) => {
    const id = `comp-${stamp}-${idx}`;
    codeToCompId.set(c.code, id);
    return {
      id,
      learningPathId: pathId,
      code: c.code,
      title: c.title,
      description: c.description,
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
    };
  });

  const moduleCodeMap = new Map<string, { id: string; linearOrder: number }>();
  const seenModuleTitles = new Set<string>();
  const seenLessonTitles = new Set<string>();
  const assessments: Assessment[] = [];

  let linearModIndex = 0;
  const moduleMetaGrid: { id: string; linearOrder: number; rawCodes: string[] }[][] =
    [];

  for (let msIdx = 0; msIdx < outline.milestones.length; msIdx++) {
    const ms = outline.milestones[msIdx];
    const row: { id: string; linearOrder: number; rawCodes: string[] }[] = [];
    for (let modIdx = 0; modIdx < ms.modules.length; modIdx++) {
      const mod = ms.modules[modIdx];
      const modId = `mod-${stamp}-${msIdx}-${modIdx}`;
      const code = (mod.moduleCode || `MOD${linearModIndex + 1}`)
        .trim()
        .toUpperCase();
      moduleCodeMap.set(code, { id: modId, linearOrder: linearModIndex });
      row.push({
        id: modId,
        linearOrder: linearModIndex,
        rawCodes: (mod.prerequisiteModuleCodes ?? []).map((c) =>
          c.trim().toUpperCase()
        ),
      });
      linearModIndex++;
    }
    moduleMetaGrid.push(row);
  }

  let prevModId: string | null = null;
  let modSeed = 0;

  const milestones = outline.milestones.map((ms, msIdx) => {
    const msId = `ms-${stamp}-${msIdx}`;
    const modules: Module[] = ms.modules.map((mod, modIdx): Module => {
        const meta = moduleMetaGrid[msIdx][modIdx];
        const modId = meta.id;
        const expanded = expandedMap.get(`${msIdx}-${modIdx}`)!;

        let modTitle = mod.title.trim();
        if (seenModuleTitles.has(modTitle.toLowerCase())) {
          modTitle = `${modTitle} (Part ${msIdx + 1}.${modIdx + 1})`;
        }
        seenModuleTitles.add(modTitle.toLowerCase());

        let prereqIds = meta.rawCodes
          .map((c) => moduleCodeMap.get(c))
          .filter(
            (target): target is { id: string; linearOrder: number } =>
              target !== undefined && target.linearOrder < meta.linearOrder
          )
          .map((t) => t.id);

        prereqIds = Array.from(new Set(prereqIds));
        if (prereqIds.length === 0 && prevModId && meta.linearOrder > 0) {
          prereqIds = [prevModId];
        }
        prevModId = modId;

        const mappedCompIds = mod.competencyCodes
          .map((code) => codeToCompId.get(code))
          .filter((id): id is string => Boolean(id));
        if (mappedCompIds.length === 0 && competencies[0]) {
          mappedCompIds.push(competencies[0].id);
        }

        let modFormat = normalizeFormat(mod.format);
        if (nonProgramming && modFormat === 'coding_and_debugging') {
          modFormat = p.subject.toLowerCase().includes('system design')
            ? 'architecture_and_design'
            : 'troubleshooting_and_cli';
        }

        const lessons = expanded.lessons.map((les, lesIdx) => {
          const lesId = `les-${stamp}-${msIdx}-${modIdx}-${lesIdx}`;
          let lesTitle = les.title.trim();
          if (seenLessonTitles.has(lesTitle.toLowerCase())) {
            lesTitle = `${lesTitle} (${modTitle})`;
          }
          seenLessonTitles.add(lesTitle.toLowerCase());

          let lesFormat = normalizeFormat(les.format);
          if (nonProgramming && lesFormat === 'coding_and_debugging') {
            lesFormat = modFormat;
          }

          // Sanitize diagram edges so none dangle
          const cleanNodes = (les.diagramNodes ?? []).filter(
            (n) => n?.id?.trim() && n?.label?.trim()
          );
          const nodeIds = new Set(cleanNodes.map((n) => n.id));
          const cleanEdges = (les.diagramEdges ?? []).filter(
            (e) => nodeIds.has(e.from) && nodeIds.has(e.to)
          );

          return {
            id: lesId,
            moduleId: modId,
            orderIndex: lesIdx,
            title: lesTitle,
            estimatedMinutes: clampEstimatedMinutes(les.estimatedMinutes, 5, 45, 10),
            format: lesFormat,
            objectives: [
              {
                id: `obj-${lesId}-0`,
                statement: les.objectiveStatement,
                measurableCriteria: les.measurableCriteria,
              },
            ],
            prerequisites: les.prerequisites ?? [],
            motivation: les.motivation,
            problemSolved: les.problemSolved,
            relationToPrevious: les.relationToPrevious,
            conceptualExplanation: les.conceptualExplanation,
            internalMechanics: les.internalMechanics,
            whenToUse: les.whenToUse,
            commonMistakes: les.commonMistakes ?? [],
            practicalApplications: les.practicalApplications ?? [],
            tradeoffsAndAlternatives: les.tradeoffsAndAlternatives ?? [],
            diagram:
              cleanNodes.length >= 2
                ? {
                    title: les.diagramTitle || `${lesTitle} Flow`,
                    nodes: cleanNodes,
                    edges: cleanEdges,
                  }
                : undefined,
            codeExamples:
              les.codeExamples && les.codeExamples.some((ex) => ex.code?.trim().length > 0)
                ? les.codeExamples
                    .filter((ex) => ex.code?.trim().length > 0)
                    .map((ex, idx) => ({
                      id: `ex-${lesId}-${idx}`,
                      title: ex.title || `Step ${idx + 1}`,
                      language: ex.language || les.codeExampleLanguage || 'text',
                      code: ex.code,
                      explanation: ex.explanation,
                      engineeringContext: `${outline.subject} · ${modTitle}`,
                    }))
                : les.codeExampleCode?.trim()
                  ? [
                      {
                        id: `ex-${lesId}-0`,
                        title: les.codeExampleTitle || 'Applied Reference',
                        language: les.codeExampleLanguage || 'text',
                        code: les.codeExampleCode,
                        explanation: les.codeExampleExplanation,
                        engineeringContext: `${outline.subject} · ${modTitle}`,
                      },
                    ]
                  : [],
            practicalDemonstration: les.practicalDemonstration,
            exercises: [
              ((): Exercise => {
                const isExpandedLesson = expandedLessonKeys.has(
                  `${msIdx}-${modIdx}-${lesIdx}`
                );
                const objectiveProf = classifyLessonObjectiveForChallenge({
                  subject: outline.subject || p.subject,
                  lessonTitle: lesTitle,
                  lessonFormat: lesFormat,
                  objectives: [les.objectiveStatement, les.measurableCriteria],
                  exampleLanguages: [
                    ...(les.codeExamples ?? []).map((e) => e.language),
                    ...(les.codeExampleCode?.trim() ? [les.codeExampleLanguage] : []),
                  ].filter(Boolean),
                  nonProgramming,
                });

                // Unexpanded outline placeholders auto-enrich on first Classroom open;
                // NEVER synthesize artificial `def apply_*(data):` Python stubs into them.
                if (!isExpandedLesson) {
                  const placeholderInteraction =
                    les.exerciseInteractionType &&
                    objectiveProf.allowedInteractionTypes.includes(
                      les.exerciseInteractionType
                    )
                      ? les.exerciseInteractionType
                      : objectiveProf.recommendedInteractionType;
                  const placeholderFormat =
                    interactionTypeToPracticeFormat(placeholderInteraction);
                  const placeholderEval: Exercise['evaluationStrategy'] =
                    placeholderInteraction === 'multiple_choice' ||
                    placeholderInteraction === 'multiple_select'
                      ? 'deterministic_objective'
                      : placeholderInteraction === 'numerical'
                        ? 'deterministic_numerical'
                        : placeholderInteraction === 'terminal_command'
                          ? 'deterministic_terminal'
                          : placeholderInteraction === 'sequence'
                            ? 'deterministic_sequence'
                            : placeholderInteraction === 'code_editor' ||
                                placeholderInteraction === 'debugging'
                              ? 'sandbox_execution'
                              : 'ai_rubric';
                  return {
                    id: `exe-${lesId}-0`,
                    lessonId: lesId,
                    title: les.exerciseTitle,
                    type: nonProgramming
                      ? 'design'
                      : placeholderInteraction === 'debugging'
                        ? 'debugging'
                        : placeholderInteraction === 'scenario'
                          ? 'design'
                          : 'guided',
                    interactionType: placeholderInteraction,
                    prompt: les.exercisePrompt,
                    acceptanceCriteria:
                      les.exerciseAcceptanceCriteria?.length > 0
                        ? les.exerciseAcceptanceCriteria
                        : [les.measurableCriteria],
                    hints:
                      les.exerciseHints?.length > 0
                        ? les.exerciseHints
                        : [`Focus on demonstrating: ${les.measurableCriteria}`],
                    verificationMode:
                      placeholderEval === 'sandbox_execution'
                        ? 'sandbox_execution'
                        : placeholderEval === 'ai_rubric'
                          ? 'ai_rubric'
                          : 'deterministic_js',
                    responseFormat: placeholderFormat,
                    evaluationStrategy: placeholderEval,
                  };
                }

                const resolvedInteraction: ChallengeInteractionType = (() => {
                  const candidate =
                    les.exerciseInteractionType ??
                    resolveChallengeInteractionType({
                      responseFormat: les.exerciseResponseFormat,
                      options: les.exerciseOptions,
                      correctOptionIds: les.exerciseCorrectOptionIds,
                      expectedNumericValue: les.exerciseExpectedNumericValue,
                      acceptedCommands: les.exerciseAcceptedCommands,
                      sequenceItems: les.exerciseSequenceItems,
                      starterCode: les.exerciseStarterCode,
                    });
                  if (
                    objectiveProf.forbidCodeEditor &&
                    (candidate === 'code_editor' || candidate === 'debugging')
                  ) {
                    return objectiveProf.recommendedInteractionType;
                  }
                  if (
                    objectiveProf.forbidTerminalSimulator &&
                    candidate === 'terminal_command'
                  ) {
                    return objectiveProf.recommendedInteractionType;
                  }
                  return candidate;
                })();

                const responseFormat: PracticeExerciseFormat =
                  interactionTypeToPracticeFormat(resolvedInteraction);
                const isCodeExercise =
                  !nonProgramming &&
                  (resolvedInteraction === 'code_editor' ||
                    resolvedInteraction === 'debugging');

                const evaluationStrategy: Exercise['evaluationStrategy'] =
                  resolvedInteraction === 'multiple_choice' ||
                  resolvedInteraction === 'multiple_select'
                    ? 'deterministic_objective'
                    : resolvedInteraction === 'numerical'
                      ? 'deterministic_numerical'
                      : resolvedInteraction === 'terminal_command'
                        ? 'deterministic_terminal'
                        : resolvedInteraction === 'sequence'
                          ? 'deterministic_sequence'
                          : isCodeExercise
                            ? 'sandbox_execution'
                            : 'ai_rubric';

                const rawCodeLang = (les.codeExampleLanguage ?? 'python').trim().toLowerCase();
                const codeLanguage: LabLanguage | undefined = isCodeExercise
                  ? rawCodeLang === 'typescript' || rawCodeLang === 'ts'
                    ? 'typescript'
                    : rawCodeLang === 'javascript' || rawCodeLang === 'js'
                      ? 'javascript'
                      : rawCodeLang === 'go'
                        ? 'go'
                        : rawCodeLang === 'csharp' || rawCodeLang === 'c#'
                          ? 'csharp'
                          : 'python'
                  : undefined;

                const normalizedChallenge = extractAndNormalizeChallengeTask({
                  prompt: les.exercisePrompt,
                  starterCode: isCodeExercise ? les.exerciseStarterCode : undefined,
                  acceptanceCriteria:
                    les.exerciseAcceptanceCriteria?.length > 0
                      ? les.exerciseAcceptanceCriteria
                      : [les.measurableCriteria],
                  targetSignature: isCodeExercise ? les.exerciseTargetSignature : undefined,
                  expectedExamples: les.exerciseExpectedExamples,
                  language: codeLanguage,
                  executionMode:
                    codeLanguage &&
                    ['javascript', 'typescript', 'python'].includes(codeLanguage)
                      ? 'sandbox'
                      : 'rubric_fallback',
                });

                const validatedStarter =
                  isCodeExercise && codeLanguage
                    ? validateAndPrepareStarterCode({
                        language: codeLanguage,
                        starterCode: normalizedChallenge.starterCode,
                        title: les.exerciseTitle,
                        prompt: normalizedChallenge.prompt,
                        instructions: normalizedChallenge.instructions,
                        subject: outline.subject,
                        lessonTitle: lesTitle,
                        targetSignature: normalizedChallenge.targetSignature,
                        allowFallbackScaffold: false,
                      })
                    : null;

                const validOpts = (les.exerciseOptions ?? []).filter(
                  (o) => o.id?.trim() && o.label?.trim()
                );
                const optIds = new Set(validOpts.map((o) => o.id.trim()));
                const validCorrectOpts = (les.exerciseCorrectOptionIds ?? [])
                  .map((c) => c.trim())
                  .filter((c) => optIds.has(c));

                return {
                  id: `exe-${lesId}-0`,
                  lessonId: lesId,
                  title: les.exerciseTitle,
                  type: nonProgramming
                    ? 'design'
                    : resolvedInteraction === 'debugging'
                      ? 'debugging'
                      : resolvedInteraction === 'scenario'
                        ? 'design'
                        : 'guided',
                  interactionType: resolvedInteraction,
                  prompt: normalizedChallenge.prompt,
                  ...(les.exerciseScenarioContext?.trim()
                    ? { scenarioContext: les.exerciseScenarioContext.trim() }
                    : {}),
                  ...(isCodeExercise && validatedStarter?.ok && validatedStarter.code
                    ? { starterCode: validatedStarter.code }
                    : {}),
                  ...(codeLanguage ? { language: codeLanguage } : {}),
                  ...(isCodeExercise && normalizedChallenge.targetSignature
                    ? { targetSignature: normalizedChallenge.targetSignature }
                    : {}),
                  ...(normalizedChallenge.expectedExamples
                    ? {
                        expectedExamples: normalizedChallenge.expectedExamples,
                        publicExamples: normalizedChallenge.expectedExamples,
                      }
                    : {}),
                  ...(normalizedChallenge.visibleChecks.length > 0
                    ? { visibleChecks: normalizedChallenge.visibleChecks }
                    : {}),
                  ...(isCodeExercise &&
                  validatedStarter &&
                  validatedStarter.todoLocations.length > 0
                    ? { todoLocations: validatedStarter.todoLocations }
                    : isCodeExercise && normalizedChallenge.todoLocations.length > 0
                      ? { todoLocations: normalizedChallenge.todoLocations }
                      : {}),
                  ...(isCodeExercise && normalizedChallenge.runtimeRequirements
                    ? { runtimeRequirements: normalizedChallenge.runtimeRequirements }
                    : {}),
                  ...((resolvedInteraction === 'multiple_choice' ||
                    resolvedInteraction === 'multiple_select') &&
                  validOpts.length >= 2
                    ? {
                        options: validOpts,
                        ...(validCorrectOpts.length > 0
                          ? { correctOptionIds: validCorrectOpts }
                          : {}),
                      }
                    : {}),
                  ...(resolvedInteraction === 'numerical' &&
                  typeof les.exerciseExpectedNumericValue === 'number'
                    ? {
                        expectedNumericValue: les.exerciseExpectedNumericValue,
                        numericTolerance: les.exerciseNumericTolerance ?? 0.01,
                        ...(les.exerciseNumericUnit
                          ? { numericUnit: les.exerciseNumericUnit }
                          : {}),
                        ...(les.exerciseRoundingInstruction
                          ? { roundingInstruction: les.exerciseRoundingInstruction }
                          : {}),
                        ...(les.exerciseCalculationExpression
                          ? { calculationExpression: les.exerciseCalculationExpression }
                          : {}),
                      }
                    : {}),
                  ...(resolvedInteraction === 'terminal_command'
                    ? {
                        terminalPrompt: les.exerciseTerminalPrompt || '$',
                        ...(les.exerciseAcceptedCommands &&
                        les.exerciseAcceptedCommands.length > 0
                          ? { acceptedCommands: les.exerciseAcceptedCommands }
                          : {}),
                        ...(les.exerciseSimulatedStdout
                          ? { simulatedStdout: les.exerciseSimulatedStdout }
                          : {}),
                      }
                    : {}),
                  ...(resolvedInteraction === 'sequence' &&
                  les.exerciseSequenceItems &&
                  les.exerciseSequenceItems.length >= 3
                    ? {
                        sequenceItems: les.exerciseSequenceItems,
                        ...(les.exerciseCorrectSequenceIds
                          ? { correctSequenceIds: les.exerciseCorrectSequenceIds }
                          : {}),
                      }
                    : {}),
                  acceptanceCriteria: normalizedChallenge.instructions,
                  hints:
                    les.exerciseHints?.length > 0
                      ? les.exerciseHints
                      : ['Verify each requirement against the worked examples in this lesson.'],
                  ...(les.exerciseReferenceSolution?.trim()
                    ? { referenceSolution: les.exerciseReferenceSolution.trim() }
                    : {}),
                  ...(les.exerciseExplanation?.trim()
                    ? { explanation: les.exerciseExplanation.trim() }
                    : {}),
                  ...(isCodeExercise && les.exerciseSandboxTestCode?.trim()
                    ? { sandboxTestCode: les.exerciseSandboxTestCode.trim() }
                    : {}),
                  verificationMode:
                    evaluationStrategy === 'sandbox_execution'
                      ? 'sandbox_execution'
                      : evaluationStrategy === 'ai_rubric'
                        ? 'ai_rubric'
                        : 'deterministic_js',
                  responseFormat,
                  evaluationStrategy,
                  ...(les.exercisePartialCreditRules
                    ? { partialCreditRules: les.exercisePartialCreditRules }
                    : {}),
                };
              })(),
            ],
            summary: les.summary,
            resources: [],
            acceptanceCriteria:
              les.acceptanceCriteria?.length > 0
                ? les.acceptanceCriteria
                : [les.measurableCriteria],
            generatedByModel: expandedLessonKeys.has(`${msIdx}-${modIdx}-${lesIdx}`)
              ? model
              : 'outline_pending_expansion',
            generatedAt: now,
          };
        });

        const assessId = `assess-${stamp}-${modSeed}`;
        const sanitizedQuestions = sanitizeModuleQuestions({
          rawQuestions: expanded.moduleAssessmentQuestions ?? [],
          assessmentId: assessId,
          defaultCompId: mappedCompIds[0] ?? competencies[0]?.id ?? 'comp-0',
          moduleCompIds: mappedCompIds,
          moduleTitle: modTitle,
          stamp,
          modSeed,
        });
        modSeed++;

        assessments.push({
          id: assessId,
          learningPathId: pathId,
          moduleId: modId,
          title: `${modTitle} Competency Assessment`,
          learningObjectives: lessons.flatMap((l) =>
            l.objectives.map((o) => o.statement)
          ),
          passThresholdPercent: 75,
          questions: sanitizedQuestions,
          createdAt: now,
        });

        const assignment = expanded.practicalAssignment;
        const computedModuleMinutes = lessons.reduce(
          (sum, l) => sum + l.estimatedMinutes,
          0
        );
        return {
          id: modId,
          milestoneId: msId,
          orderIndex: modIdx,
          title: modTitle,
          rationale: mod.rationale,
          estimatedMinutes:
            computedModuleMinutes > 0
              ? computedModuleMinutes
              : clampEstimatedMinutes(mod.estimatedMinutes, 15, 240, 45),
          format: modFormat,
          curriculumTier:
            mod.curriculumTier === 'enrichment' ? 'enrichment' : 'essential',
          prerequisiteModuleIds: prereqIds,
          competencyIds: mappedCompIds,
          practicalAssignment: {
            id: `pa-${stamp}-${msIdx}-${modIdx}`,
            title: assignment.title || mod.practicalAssignmentTitle,
            scenario: assignment.scenario || mod.practicalAssignmentScenario,
            deliverables:
              assignment.deliverables?.length > 0
                ? assignment.deliverables
                : ['Working implementation or design artifact'],
            acceptanceCriteria:
              assignment.acceptanceCriteria?.length > 0
                ? assignment.acceptanceCriteria
                : ['Satisfies all stated engineering requirements and edge cases'],
          },
          lessons,
        };
      });

    const milestoneMinutes = modules.reduce(
      (sum, m) => sum + m.estimatedMinutes,
      0
    );
    return {
      id: msId,
      learningPathId: pathId,
      orderIndex: msIdx,
      title: ms.title,
      outcome: ms.outcome,
      completionCriteria: ms.completionCriteria,
      estimatedHours:
        milestoneMinutes > 0
          ? Math.max(1, Math.round(milestoneMinutes / 60))
          : Math.max(1, ms.estimatedHours || 2),
      modules,
    };
  });

  const lastMilestoneId =
    milestones[milestones.length - 1]?.id ?? `ms-${stamp}-0`;

  const learningPath: LearningPath = {
    id: pathId,
    userId: params.userId,
    goalId,
    title: outline.title,
    subject: outline.subject,
    overallObjective: outline.overallObjective,
    startingProficiency: outline.startingProficiency,
    desiredProficiency: outline.desiredProficiency,
    suggestedDurationWeeks: Math.max(1, outline.suggestedDurationWeeks || 4),
    status: 'draft',
    approvedAt: null,
    prerequisites: outline.prerequisites.map((pr, idx) => ({
      id: `pre-${stamp}-${idx}`,
      ...pr,
    })),
    completionCriteria: outline.completionCriteria,
    milestones,
    projects: [
      {
        id: `proj-${stamp}`,
        learningPathId: pathId,
        milestoneId: lastMilestoneId,
        ...outline.capstoneProject,
        status: 'not_started',
      },
    ],
    createdAt: now,
    updatedAt: now,
  };

  // Passive post-generation coverage audit (no upfront prompt constraints or extra LLM calls)
  const descriptor = findMatchingDomainDescriptor(learningPath.subject);
  const derivedOutlineTopics = Array.from(
    new Set(
      outline.milestones.flatMap((ms) =>
        ms.modules.flatMap((m) =>
          m.lessonOutlines.flatMap((l) => l.keyTopics)
        )
      )
    )
  ).slice(0, 12);
  const auditEssential = descriptor
    ? descriptor.essentialTopics
    : derivedOutlineTopics.length > 0
      ? derivedOutlineTopics
      : [learningPath.subject];
  const auditEnrichment = descriptor ? descriptor.enrichmentTopics : [];
  const auditSource = descriptor ? 'rubric_extension' : 'hybrid_synthesizer';

  const finalCorpus = buildPathCorpus(learningPath, competencies, assessments);
  const expectedCoverage = evaluateExpectedTopicCoverage({
    subject: learningPath.subject,
    corpus: finalCorpus,
    essentialTopics: auditEssential,
    enrichmentTopics: auditEnrichment,
    source: auditSource,
  });
  learningPath.expectedCoverage = expectedCoverage;

  return {
    goal,
    learningPath,
    competencies,
    starterAssessment: assessments[0],
    assessments,
    expectedCoverage,
  };
}
