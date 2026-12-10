import { ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import type {
  Assessment,
  AssessmentQuestion,
  AssessmentQuestionType,
  Competency,
  DiagnosticTurnResponse,
  InstructionalFormat,
  LearningGoal,
  LearningPath,
  Module,
  TopicCoverageReport,
} from '../../../shared/types';
import { clampEstimatedMinutes } from '../../../src/utils/progression';
import { getGeminiClient, withGeminiRetry } from '../client';
import { getModelForRole } from '../modelConfig';
import { executeWithZodValidation, type GeminiClientLike } from '../validation';
import {
  buildOutlineCorpus,
  buildPathCorpus,
  evaluateExpectedTopicCoverage,
  synthesizeExpectedTopics,
} from './topicCoverageService';

const INSTRUCTIONAL_FORMATS = [
  'coding_and_debugging',
  'architecture_and_design',
  'cloud_and_operations',
  'troubleshooting_and_cli',
  'conceptual_and_mathematical',
] as const;

function normalizeInstructionalFormat(raw: unknown): unknown {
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  let obj: Record<string, unknown> = { ...(raw as Record<string, unknown>) };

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

  // Normalize milestones aliases (phases/stages/units/etc.) or flat top-level modules
  if (!Array.isArray(obj.milestones)) {
    const aliasKeys = [
      'phases',
      'stages',
      'units',
      'sections',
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
  }

  // Deep-normalize milestones -> modules -> lessonOutlines
  if (Array.isArray(obj.milestones)) {
    let modSeq = 1;
    obj.milestones = (obj.milestones as unknown[])
      .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
      .slice(0, 6)
      .map((ms, msIdx) => {
        const msTitle = ensureString(ms.title, 3, `Milestone ${msIdx + 1}`);
        const rawMods = Array.isArray(ms.modules)
          ? ms.modules
          : ms.modules && typeof ms.modules === 'object'
            ? [ms.modules]
            : [];
        const normalizedMods = (rawMods as unknown[])
          .filter((mod): mod is Record<string, unknown> => Boolean(mod && typeof mod === 'object'))
          .slice(0, 6)
          .map((mod) => {
            const code = ensureString(mod.moduleCode, 2, `MOD${modSeq++}`);
            const modTitle = ensureString(mod.title, 3, `${subject} Module ${code}`);
            const rawCodes = coerceStringArray(mod.competencyCodes, [fallbackCompCode], 6);
            const rawLessons = Array.isArray(mod.lessonOutlines)
              ? mod.lessonOutlines
              : Array.isArray(mod.lessons)
                ? mod.lessons
                : [];
            const normalizedLessons = (rawLessons as unknown[])
              .filter((lo): lo is Record<string, unknown> => Boolean(lo && typeof lo === 'object'))
              .slice(0, 6)
              .map((lo, loIdx) => {
                const loTitle = ensureString(
                  lo.title,
                  3,
                  `${modTitle} — Lesson ${loIdx + 1}`
                );
                return {
                  ...lo,
                  title: loTitle,
                  estimatedMinutes: lo.estimatedMinutes ?? 40,
                  format: lo.format ?? mod.format ?? 'coding_and_debugging',
                  objectiveStatement: ensureString(
                    lo.objectiveStatement,
                    8,
                    `Apply and verify core techniques in ${loTitle}.`
                  ),
                  measurableCriteria: ensureString(
                    lo.measurableCriteria,
                    5,
                    `Verified hands-on output demonstrating ${loTitle}.`
                  ),
                  keyTopics: coerceStringArray(lo.keyTopics, [loTitle], 10),
                  prerequisites: coerceStringArray(lo.prerequisites, [], 10),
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
      .max(12),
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
                  .max(10),
                estimatedMinutes: clampedNumber(15, 480),
                format: InstructionalFormatSchema,
                competencyCodes: z
                  .array(z.string().trim().min(1).max(40))
                  .min(1)
                  .max(6),
                practicalAssignmentTitle: z.string().trim().min(3).max(200),
                practicalAssignmentScenario: z.string().trim().min(5).max(1200),
                lessonOutlines: z
                  .array(
                    z.object({
                      title: z.string().trim().min(3).max(200),
                      estimatedMinutes: clampedNumber(10, 180),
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
                  .max(6),
              })
            )
            .min(1)
            .max(6),
        })
      )
      .min(1)
      .max(6),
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
      .slice(0, 6)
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
          exerciseTitle: ensureString(l.exerciseTitle, 3, `Practice: ${title}`),
          exercisePrompt: ensureString(
            l.exercisePrompt,
            10,
            `Implement a focused solution applying ${title} and verify edge cases.`
          ),
          exerciseAcceptanceCriteria: coerceStringArray(
            l.exerciseAcceptanceCriteria,
            ['Solution meets all functional and validation requirements'],
            8
          ),
          exerciseHints: coerceStringArray(
            l.exerciseHints,
            [`Start by reviewing the core contract in ${title}`],
            6
          ),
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
        estimatedMinutes: clampedNumber(10, 180),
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
        exerciseResponseFormat: z.string().trim().max(80).optional(),
        exerciseEvaluationStrategy: z.string().trim().max(80).optional(),
        exercisePartialCreditRules: z.string().trim().max(600).optional(),
        exerciseStarterCode: z.string().max(4000).optional(),
        summary: z.string().trim().min(10).max(2000),
        acceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
      })
    )
    .min(1)
    .max(6),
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
    exerciseResponseFormat?: string;
    exerciseEvaluationStrategy?: string;
    exercisePartialCreditRules?: string;
    exerciseStarterCode?: string;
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
  return (
    s.includes('system design') ||
    s.includes('networking') ||
    s.includes('threat modeling') ||
    s.includes('cybersecurity') ||
    s.includes('risk analysis') ||
    s.includes('incident response') ||
    s.includes('without writing application code')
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
  essentialTopics: string[];
  enrichmentTopics: string[];
  client?: GeminiClientLike;
}): Promise<RawOutlinePayload> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('curriculum');
  const p = params.diagnosticProfile;
  const nonProgramming = isNonProgrammingSubject(
    `${p.subject} ${params.rawGoalPrompt}`
  );

  const systemInstruction = `You are the SkillForge AI Curriculum Outline Architect (Pass A of 2-Pass Generation).
Design the structural curriculum blueprint FIRST so every essential domain topic, prerequisite dependency, and measurable Bloom objective is complete before detailed lesson authoring.

Strict Pass-A Standards:
1. Structure:
   - Generate EXACTLY 3 ordered milestones: (1) Foundations & Core Principles, (2) Applied Engineering & Integration, (3) Production Reliability, Troubleshooting & Trade-offs.
   - Generate 4 to 5 focused modules across those 3 milestones (at least 1-2 modules per milestone) and 2-3 bite-sized lesson outlines per module (8-12 lessons total).
   - Target approximately 15-25 minutes per lesson (adjusted to subject complexity). Each lesson MUST focus on ONE concrete concept + ONE verifiable in-platform challenge — avoid bloated 60-minute lessons that bundle unrelated topics.
   - Tag every module with curriculumTier ('essential' or 'enrichment') and prerequisiteModuleCodes (referencing earlier moduleCodes only; MOD1 has []).
   - Define 4 to 6 distinct competencies with codes (e.g. NET-101, GO-201).
2. Domain Format Adaptation:
   - Programming / Frameworks -> coding_and_debugging
   - System Design / Architecture -> architecture_and_design
   - Cloud / Kubernetes / Terraform -> cloud_and_operations
   - Linux / Networking / Security / Threat Modeling -> troubleshooting_and_cli
   - Math / Algorithms / Databases / Theory -> conceptual_and_mathematical or coding_and_debugging
   ${
     nonProgramming
       ? 'CRITICAL FOR NON-PROGRAMMING SUBJECT: NEVER assign format="coding_and_debugging".'
       : ''
   }
3. Learning Objective Clarity:
   - Every objectiveStatement MUST describe a concrete, observable action across the subject discipline (e.g., Design, Configure, Implement, Enforce, Containerize, Systematize, Derive, Prove, Subnet, Trace, Diagnose, Evaluate, Audit, Provision, Benchmark, Verify). NEVER use passive verbs like "Learn" or "Understand".
   - Every measurableCriteria MUST specify concrete verification evidence explaining what successful completion looks like (artifacts produced, invariants proven, tests passing, latency/error thresholds, or failure cases resolved).
4. Essential Topic Coverage (MANDATORY):
   - You MUST weave EVERY essential topic below explicitly into module titles, lesson outlines, keyTopics, and practical assignments so zero essential topics are omitted.`;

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
- Practical Outcomes: ${p.practicalOutcomes.join('; ')}
- ESSENTIAL TOPICS THAT MUST BE COVERED: ${params.essentialTopics.join(', ')}
- OPTIONAL ENRICHMENT TOPICS: ${params.enrichmentTopics.join(', ')}`;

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
                              format: {
                                type: Type.STRING,
                                enum: [...INSTRUCTIONAL_FORMATS],
                              },
                              objectiveStatement: { type: Type.STRING },
                              measurableCriteria: { type: Type.STRING },
                              keyTopics: {
                                type: Type.ARRAY,
                                items: { type: Type.STRING },
                              },
                              prerequisites: {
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
                              'keyTopics',
                              'prerequisites',
                            ],
                          },
                        },
                      },
                      required: [
                        'moduleCode',
                        'title',
                        'rationale',
                        'curriculumTier',
                        'prerequisiteModuleCodes',
                        'estimatedMinutes',
                        'format',
                        'competencyCodes',
                        'practicalAssignmentTitle',
                        'practicalAssignmentScenario',
                        'lessonOutlines',
                      ],
                    },
                  },
                },
                required: [
                  'title',
                  'outcome',
                  'completionCriteria',
                  'estimatedHours',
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
            'prerequisites',
            'completionCriteria',
            'competencies',
            'milestones',
            'capstoneProject',
          ],
        },
      },
    })
  ),
    semanticValidate: (data) => {
      const compCodes = new Set(data.competencies.map((c) => c.code));
      if (compCodes.size !== data.competencies.length) {
        return 'competencies must have unique code values.';
      }
      for (const ms of data.milestones) {
        for (const mod of ms.modules) {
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
      return null;
    },
  });
}

/**
 * Pass B: Expands a single outlined module into deep instructional mechanics,
 * diagrams, trade-off tables, exercises, practical assignment deliverables,
 * and multi-format module assessments. Executed concurrently per module.
 */
async function expandSingleModulePassB(params: {
  subject: string;
  outlineTitle: string;
  desiredProficiency: string;
  milestoneTitle: string;
  moduleOutline: RawOutlinePayload['milestones'][0]['modules'][0];
  previousLessonTitles: string[];
  missingEssentialTopicsToInject: string[];
  nonProgramming: boolean;
  client?: GeminiClientLike;
}): Promise<RawExpandedModulePayload> {
  const ai = params.client ?? getGeminiClient();
  const model = getModelForRole('curriculum');
  const mod = params.moduleOutline;

  const systemInstruction = `You are the SkillForge AI Module Expansion Engine (Pass B of 2-Pass Generation).
Write lessons so clearly that a regular person with ZERO prior background in this topic understands every line on the first read.

STRICT ANTI-JARGON & CLARITY RULES (CRITICAL):
- BAN buzzword soup: NEVER write dense corporate/academic sentences like "API contracts require strict runtime validation to ensure LLM function calling and RAG context schemas never crash production microservices."
- Talk like a patient human teacher explaining to a friend: short sentences (10-18 words), everyday analogies first (e.g. "Think of Pydantic like a bouncer checking IDs before data enters your app").
- DECODE EVERY SYMBOL & TERM: Never drop an unexplained keyword, abbreviation, or syntax token into a code snippet or challenge (e.g., if you use \`ge=1\`, \`le=100\`, \`...\`, \`Optional[List[str]]\`, or \`ValidationError\`, explicitly explain what each one stands for and does in plain English!).
- TEACH EVERYTHING THE CHALLENGE NEEDS: Every single function, parameter, type, or pattern needed to complete the lesson's exercise MUST be taught and demonstrated in the examples above it.
- BITE-SIZED PROGRESSIVE EXAMPLES: Populate \`codeExamples\` with 3 short, progressive snippets (4-10 lines EACH, never one giant uncommented dump):
  * Example 1: Smallest working example (how to create/define it, with inline comments on key lines).
  * Example 2: Adding rules, options, or modifying/accessing values (decoding every parameter).
  * Example 3: Running it in action — showing both valid usage AND what an error looks like when given bad input.

Strict Expansion Requirements:
1. Lesson Depth (CRITICAL):
   - Preserve every lesson title from the outline (generate exact count: ${mod.lessonOutlines.length} lessons).
   - Each lesson MUST include:
     * objectiveStatement starting with a clear plain-English action verb + concrete measurableCriteria
     * motivation (2-3 plain sentences with an everyday analogy explaining what this is and why it's useful — ZERO unexplained jargon)
     * problemSolved & relationToPrevious (concrete everyday example of what goes wrong without this, and how it builds on the last lesson)
     * conceptualExplanation (>= 80 chars: explain how it works in simple everyday words, followed by a short bulleted "Key Terms & Syntax Decoded" list defining any new words or abbreviations used in this lesson)
     * internalMechanics (>= 120 chars: numbered 1-2-3 walkthrough of what happens step by step in plain English)
     * whenToUse, commonMistakes (>= 2 realistic beginner pitfalls explained simply), practicalApplications (>= 2 relatable real-world examples)
     * tradeoffsAndAlternatives (>= 2 comparative approaches with simple pros, cons, whenToUse)
     * diagram: 3-5 nodes and >= 2 valid edges referencing those node IDs
     * codeExamples (2-3 progressive snippets) + codeExampleTitle/Language/Code/Explanation (matching Example 1): ${
       params.nonProgramming
         ? 'NON-PROGRAMMING SUBJECT: NEVER assign format="coding_and_debugging" and NEVER write Python/JS/C#/Java functions or classes (no def/function/class). Use architecture_spec, http, dns, yaml, cli, or table artifacts.'
         : 'Provide 3 short (4-10 line), line-by-line commented snippets progressing from basic creation -> rules/options -> running it with valid & invalid input.'
     }
     * practicalDemonstration & ONE focused, IN-PLATFORM VERIFIABLE interactive challenge (exerciseTitle, exercisePrompt, exerciseResponseFormat, exerciseEvaluationStrategy, exercisePartialCreditRules, exerciseStarterCode, >= 2 exerciseAcceptanceCriteria, >= 2 progressive exerciseHints):
       - CRITICAL: Target 15-25 minutes per lesson. Focus on ONE clear concept and ONE challenge verifiable directly inside SkillForge.
       - NEVER instruct learners to perform unverifiable external actions (e.g. "create a new GitLab/GitHub repository", "push to a remote server", "provision a live AWS account", "install locally on your machine"). Instead, design an equivalent in-platform challenge (e.g. write the exact Git command sequence, author/fix a .gitlab-ci.yml config, write a testable function, debug a snippet, solve a numerical calculation, or analyze a concrete architecture scenario).
       - Set exerciseResponseFormat to one of: code_writing, debugging, short_written, extended_written, numerical, multiple_choice, multiple_select, scenario, architecture_decision, configuration_analysis, practical_task (never force coding formats into non-programming subjects).
       - Set exerciseEvaluationStrategy to one of: sandbox_execution (for runnable JS/Python code), deterministic_objective, deterministic_numerical, or ai_rubric.
       - DOMETRAIN-STYLE GUIDED STARTER CODE (REQUIRED whenever exerciseResponseFormat is "code_writing" or "debugging"):
         * Provide realistic pre-written boilerplate in exerciseStarterCode: required imports, class/function/model signatures, type hints, and a runnable self-check block at the bottom (e.g., \`if __name__ == "__main__":\` in Python or sample calls/assertions in JS/TS) so the learner can click Run immediately.
         * Leave the core implementation incomplete with clear numbered TODO comments (e.g. \`# TODO (Step 1/3): ...\` or \`// TODO (Step 1/3): ...\`) explaining WHAT to implement without giving away the answer.
         * For "debugging" challenges, provide realistic working-looking code containing 1-2 specific bugs plus \`TODO\` comments pointing to the failing behavior to diagnose and fix.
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
    (l, i) =>
      `  ${i + 1}. "${l.title}" (${l.estimatedMinutes} min, format=${l.format}) | Objective: ${l.objectiveStatement} | Key topics: ${l.keyTopics.join(', ')}`
  )
  .join('\n')}`;

  return executeWithZodValidation({
    operationName: `CurriculumExpandPassB:${mod.moduleCode}`,
    schema: ExpandedModuleSchema,
    generate: (correctionHint) =>
      withGeminiRetry(`CurriculumExpandPassB:${mod.moduleCode}`, () =>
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
                  exercisePrompt: { type: Type.STRING },
                  exerciseAcceptanceCriteria: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  exerciseHints: { type: Type.ARRAY, items: { type: Type.STRING } },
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
    semanticValidate: (data) => {
      if (data.lessons.length !== mod.lessonOutlines.length) {
        return `Expected ${mod.lessonOutlines.length} lessons for ${mod.moduleCode}, received ${data.lessons.length}.`;
      }
      for (const l of data.lessons) {
        if (params.nonProgramming && l.format === 'coding_and_debugging') {
          return `Lesson "${l.title}" cannot use coding_and_debugging for non-programming subject "${params.subject}".`;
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
  });
}

/**
 * Two-Pass Structured Curriculum Generation:
 * Pass A: Outline + Expected-Topic Coverage Audit
 * Pass B: Parallelized Module Expansion (with automated gap injection for any missing essential topics)
 */
export async function generateStructuredCurriculum(params: {
  userId: string;
  diagnosticProfile: DiagnosticTurnResponse['collectedProfile'];
  rawGoalPrompt: string;
  client?: GeminiClientLike;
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

  // Step 1: Synthesize expected essential vs enrichment topics for this subject & learner goal
  const topicTargets = await synthesizeExpectedTopics({
    subject: p.subject,
    rawGoalPrompt: params.rawGoalPrompt,
    diagnosticProfile: p,
    client: params.client,
  });

  // Step 2: Pass A — Generate Curriculum Outline
  const outline = await generateCurriculumOutline({
    diagnosticProfile: p,
    rawGoalPrompt: params.rawGoalPrompt,
    essentialTopics: topicTargets.essentialTopics,
    enrichmentTopics: topicTargets.enrichmentTopics,
    client: params.client,
  });

  // Step 3: Evaluate Pass-A outline coverage to catch omissions BEFORE Pass B expansion
  const outlineCorpus = buildOutlineCorpus(outline);
  const passACoverage = evaluateExpectedTopicCoverage({
    subject: outline.subject || p.subject,
    corpus: outlineCorpus,
    essentialTopics: topicTargets.essentialTopics,
    enrichmentTopics: topicTargets.enrichmentTopics,
    source: topicTargets.source,
  });

  // Flatten modules for parallel Pass B expansion, distributing any missing essential topics
  const moduleTasks: {
    msIdx: number;
    modIdx: number;
    milestoneTitle: string;
    moduleOutline: RawOutlinePayload['milestones'][0]['modules'][0];
    previousLessonTitles: string[];
    missingTopicsForThisModule: string[];
  }[] = [];

  const accumulatedLessonTitles: string[] = [];
  const totalOutlineModules = outline.milestones.reduce(
    (s, ms) => s + ms.modules.length,
    0
  );
  const missingList = passACoverage.missingEssentialTopics;
  let globalModIdx = 0;

  outline.milestones.forEach((ms, msIdx) => {
    ms.modules.forEach((mod, modIdx) => {
      const assignedMissing = missingList.filter(
        (_topic, tIdx) => tIdx % Math.max(1, totalOutlineModules) === globalModIdx
      );
      moduleTasks.push({
        msIdx,
        modIdx,
        milestoneTitle: ms.title,
        moduleOutline: mod,
        previousLessonTitles: [...accumulatedLessonTitles],
        missingTopicsForThisModule: assignedMissing,
      });
      for (const l of mod.lessonOutlines) {
        accumulatedLessonTitles.push(l.title);
      }
      globalModIdx++;
    });
  });

  // Step 4: Pass B — Bounded Parallel Module Expansion (max 3 concurrent so
  // 5+ module outlines never trip the default 4-request concurrency guardrail)
  const PASS_B_MAX_CONCURRENCY = 3;
  const expandedResults: RawExpandedModulePayload[] = new Array(
    moduleTasks.length
  );
  let nextTaskIdx = 0;
  const runWorker = async () => {
    while (nextTaskIdx < moduleTasks.length) {
      const idx = nextTaskIdx++;
      const task = moduleTasks[idx];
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
    }
  };
  await Promise.all(
    Array.from(
      { length: Math.min(PASS_B_MAX_CONCURRENCY, moduleTasks.length) },
      () => runWorker()
    )
  );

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
    return {
      id: msId,
      learningPathId: pathId,
      orderIndex: msIdx,
      title: ms.title,
      outcome: ms.outcome,
      completionCriteria: ms.completionCriteria,
      estimatedHours: Math.max(1, ms.estimatedHours || 4),
      modules: ms.modules.map((mod, modIdx): Module => {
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
            estimatedMinutes: clampEstimatedMinutes(les.estimatedMinutes, 15, 60, 30),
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
              (() => {
                const defaultFormat: import('../../../shared/types').PracticeExerciseFormat =
                  nonProgramming
                    ? les.format === 'architecture_and_design'
                      ? 'architecture_decision'
                      : 'scenario'
                    : les.format === 'coding_and_debugging'
                      ? 'code_writing'
                      : les.format === 'cloud_and_operations' ||
                          les.format === 'troubleshooting_and_cli'
                        ? 'configuration_analysis'
                        : 'short_written';
                const rawFmt = (les.exerciseResponseFormat ?? '').trim().toLowerCase();
                const allowedFormats = new Set<string>([
                  'multiple_choice',
                  'multiple_select',
                  'short_written',
                  'extended_written',
                  'numerical',
                  'mathematical_derivation',
                  'scenario',
                  'error_identification',
                  'code_writing',
                  'debugging',
                  'architecture_decision',
                  'configuration_analysis',
                  'practical_task',
                ]);
                const responseFormat = (
                  allowedFormats.has(rawFmt) &&
                  !(nonProgramming && (rawFmt === 'code_writing' || rawFmt === 'debugging'))
                    ? rawFmt
                    : defaultFormat
                ) as import('../../../shared/types').PracticeExerciseFormat;
                const evaluationStrategy =
                  responseFormat === 'multiple_choice' || responseFormat === 'multiple_select'
                    ? ('deterministic_objective' as const)
                    : responseFormat === 'numerical'
                      ? ('deterministic_numerical' as const)
                      : responseFormat === 'code_writing' || responseFormat === 'debugging'
                        ? ('sandbox_execution' as const)
                        : ('ai_rubric' as const);
                return {
                  id: `exe-${lesId}-0`,
                  lessonId: lesId,
                  title: les.exerciseTitle,
                  type: nonProgramming
                    ? ('design' as const)
                    : responseFormat === 'debugging'
                      ? ('debugging' as const)
                      : ('guided' as const),
                  prompt: les.exercisePrompt,
                  ...(les.exerciseStarterCode
                    ? { starterCode: les.exerciseStarterCode }
                    : {}),
                  ...(les.codeExampleLanguage && !nonProgramming
                    ? { language: les.codeExampleLanguage }
                    : {}),
                  acceptanceCriteria:
                    les.exerciseAcceptanceCriteria?.length > 0
                      ? les.exerciseAcceptanceCriteria
                      : ['Meets stated architectural and operational verification criteria'],
                  hints:
                    les.exerciseHints?.length > 0
                      ? les.exerciseHints
                      : ['Break the requirement down into verifiable inputs and failure modes.'],
                  verificationMode:
                    evaluationStrategy === 'sandbox_execution'
                      ? ('sandbox_execution' as const)
                      : ('ai_rubric' as const),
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
            generatedByModel: model,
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
        return {
          id: modId,
          milestoneId: msId,
          orderIndex: modIdx,
          title: modTitle,
          rationale: mod.rationale,
          estimatedMinutes: clampEstimatedMinutes(mod.estimatedMinutes, 30, 180, 60),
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
      }),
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

  // Step 6: Compute post-expansion expected coverage report
  const finalCorpus = buildPathCorpus(learningPath, competencies, assessments);
  const expectedCoverage = evaluateExpectedTopicCoverage({
    subject: learningPath.subject,
    corpus: finalCorpus,
    essentialTopics: topicTargets.essentialTopics,
    enrichmentTopics: topicTargets.enrichmentTopics,
    source: topicTargets.source,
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
