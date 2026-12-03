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

const InstructionalFormatSchema = z.enum([
  'coding_and_debugging',
  'architecture_and_design',
  'cloud_and_operations',
  'troubleshooting_and_cli',
  'conceptual_and_mathematical',
]);

const AssessmentQuestionTypeSchema = z.enum([
  'multiple_choice',
  'multiple_select',
  'short_answer',
  'conceptual_explanation',
  'code_completion',
  'debugging',
  'practical_task',
  'architecture_design',
]);

export const CurriculumOutlineSchema = z.object({
  title: z.string().trim().min(3).max(240),
  subject: z.string().trim().min(2).max(160),
  overallObjective: z.string().trim().min(10).max(1200),
  startingProficiency: z.string().trim().min(2).max(160),
  desiredProficiency: z.string().trim().min(2).max(160),
  suggestedDurationWeeks: z.number().finite().min(1).max(52),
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
        estimatedHours: z.number().finite().min(1).max(200),
        modules: z
          .array(
            z.object({
              moduleCode: z.string().trim().min(2).max(40),
              title: z.string().trim().min(3).max(200),
              rationale: z.string().trim().min(5).max(800),
              curriculumTier: z.enum(['essential', 'enrichment']),
              prerequisiteModuleCodes: z
                .array(z.string().trim().min(1).max(40))
                .max(10),
              estimatedMinutes: z.number().finite().min(15).max(480),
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
                    estimatedMinutes: z.number().finite().min(10).max(180),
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
});

export const ExpandedModuleSchema = z.object({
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
        estimatedMinutes: z.number().finite().min(10).max(180),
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
        practicalDemonstration: z.string().trim().min(10).max(4000),
        exerciseTitle: z.string().trim().min(3).max(200),
        exercisePrompt: z.string().trim().min(10).max(3000),
        exerciseAcceptanceCriteria: z
          .array(z.string().trim().min(4).max(400))
          .min(1)
          .max(8),
        exerciseHints: z.array(z.string().trim().min(4).max(400)).min(1).max(6),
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
        difficulty: z.enum(['foundational', 'applied', 'production']),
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
        maxPoints: z.number().finite().min(5).max(100),
      })
    )
    .min(2)
    .max(6),
});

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
    practicalDemonstration: string;
    exerciseTitle: string;
    exercisePrompt: string;
    exerciseAcceptanceCriteria: string[];
    exerciseHints: string[];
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
   - Generate 4 to 5 focused modules across those 3 milestones (at least 1-2 modules per milestone) and 2-3 lesson outlines per module (8-12 lessons total).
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
                        curriculumTier: { type: Type.STRING },
                        prerequisiteModuleCodes: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        estimatedMinutes: { type: Type.INTEGER },
                        format: { type: Type.STRING },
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
                              format: { type: Type.STRING },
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
Expand the outlined module into deeply rigorous first-principles instructional material, production assignments, and multi-format assessments.

Strict Expansion Requirements:
1. Lesson Depth (CRITICAL):
   - Preserve every lesson title from the outline (generate exact count: ${mod.lessonOutlines.length} lessons).
   - Each lesson MUST include:
     * objectiveStatement starting with a measurable Bloom action verb + concrete measurableCriteria
     * motivation (why this matters in real engineering)
     * problemSolved & relationToPrevious
     * conceptualExplanation (>= 80 chars)
     * internalMechanics (>= 120 chars explaining runtime/protocol/execution internals)
     * whenToUse, commonMistakes (>= 2 realistic pitfalls), practicalApplications (>= 2 real production cases)
     * tradeoffsAndAlternatives (>= 2 comparative approaches with pros, cons, whenToUse)
     * diagram: 3-5 nodes and >= 2 valid edges referencing those node IDs
     * codeExample: ${
       params.nonProgramming
         ? 'NON-PROGRAMMING SUBJECT: NEVER assign format="coding_and_debugging" and NEVER write Python/JS/C#/Java functions or classes (no def/function/class). Use architecture_spec, http, dns, yaml, cli, or table artifacts.'
         : 'Provide a concise, idiomatic, production-grade code or configuration example.'
     }
     * practicalDemonstration & actionable exercise (with >= 2 acceptanceCriteria & >= 2 progressive hints)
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
                  format: { type: Type.STRING },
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
                  type: { type: Type.STRING },
                  difficulty: { type: Type.STRING },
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

  // Step 4: Pass B — Parallel Module Expansion
  const expandedResults = await Promise.all(
    moduleTasks.map((task) =>
      expandSingleModulePassB({
        subject: outline.subject || p.subject,
        outlineTitle: outline.title,
        desiredProficiency: outline.desiredProficiency || p.desiredProficiency,
        milestoneTitle: task.milestoneTitle,
        moduleOutline: task.moduleOutline,
        previousLessonTitles: task.previousLessonTitles,
        missingEssentialTopicsToInject: task.missingTopicsForThisModule,
        nonProgramming,
        client: params.client,
      })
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
            codeExamples: les.codeExampleCode?.trim()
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
              {
                id: `exe-${lesId}-0`,
                lessonId: lesId,
                title: les.exerciseTitle,
                type: nonProgramming ? ('design' as const) : ('guided' as const),
                prompt: les.exercisePrompt,
                acceptanceCriteria:
                  les.exerciseAcceptanceCriteria?.length > 0
                    ? les.exerciseAcceptanceCriteria
                    : ['Meets stated architectural and operational verification criteria'],
                hints:
                  les.exerciseHints?.length > 0
                    ? les.exerciseHints
                    : ['Break the requirement down into verifiable inputs and failure modes.'],
                verificationMode: 'ai_rubric' as const,
              },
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
