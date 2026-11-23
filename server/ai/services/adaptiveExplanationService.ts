import { ThinkingLevel, Type } from '@google/genai';
import type {
  AdaptiveConcreteExampleFormat,
  AdaptiveExplanation,
  AdaptiveExplanationDiagram,
  AdaptiveLearnerContext,
  AdaptiveSubjectFormat,
  ExplanationRequestMode,
  StrategySelectionResult,
  TeachingStrategyId,
} from '../../../shared/types';
import {
  isValidTeachingStrategyId,
  TEACHING_STRATEGY_IDS,
} from '../../adaptive/learnerContextBuilder';
import { TEACHING_STRATEGY_LABELS } from '../../adaptive/strategySelector';
import {
  defaultSubjectAdapterRegistry,
  type SubjectAdapterRegistry,
} from '../../adaptive/subjectAdapters';
import {
  GeminiServiceError,
  getGeminiClient,
  safeJsonParse,
  withGeminiRetry,
} from '../client';
import { getModelForRole } from '../modelConfig';

const VALID_EXAMPLE_FORMATS = new Set<AdaptiveConcreteExampleFormat>([
  'code',
  'diagram_text',
  'scenario',
  'cli',
  'derivation',
  'case_analysis',
]);

const VALID_SUBJECT_FORMATS = new Set<AdaptiveSubjectFormat>([
  'coding_and_debugging',
  'architecture_and_design',
  'cloud_and_operations',
  'troubleshooting_and_cli',
  'conceptual_and_mathematical',
  'applied_case_and_analysis',
  'creative_and_communication',
]);

const VALID_DIAGRAM_TYPES = new Set<'flow' | 'contrast' | 'concept_map'>([
  'flow',
  'contrast',
  'concept_map',
]);

const STRATEGY_INSTRUCTIONS: Record<TeachingStrategyId, string> = {
  foundation_first:
    'Repair missing or stale prerequisite foundations FIRST, explicitly connecting the prerequisite invariant to the current lesson before introducing new details.',
  conceptual_explanation:
    'Teach the underlying mental model from first principles: what invariant holds, why the mechanism exists, and how the parts interact.',
  analogy_based:
    'Anchor the explanation in a crisp, accurate real-world analogy, then explicitly map every part of the analogy back to technical reality and state where the analogy breaks down.',
  step_by_step_breakdown:
    'Decompose the mechanism into clear, numbered, sequential steps with explicit cause-and-effect transitions between each step.',
  worked_example:
    'Walk through one complete, realistic worked example from initial state to final outcome, narrating every decision boundary.',
  compare_and_contrast:
    'Contrast two competing mental models, approaches, or confused concepts side by side, clarifying exact boundary conditions for when each applies.',
  misconception_correction:
    'Confront the learner’s specific misconception directly: validate why the intuitive mental shortcut seems plausible, show the exact counterexample where it fails, and replace it with the accurate model.',
  guided_walkthrough:
    'Guide the learner through a structured reasoning trace with explicit decision checkpoints they can follow step by step.',
  practical_application:
    'Ground the concept in an authentic real-world operational or domain scenario showing inputs, failure modes, and verifiable outcomes.',
  alternative_explanation:
    'Present a genuinely fresh explanatory angle (inversion, failure-first, or constraint-driven lens) distinct from standard textbook phrasing.',
  challenge_explanation:
    'Push beyond surface familiarity into unfamiliar edge cases, failure interactions, and transfer constraints without spoon-feeding solutions.',
};

export interface GeminiModelsLike {
  generateContent: (params: Record<string, unknown>) => Promise<{ text?: string }>;
}

export interface AdaptiveGeminiClientLike {
  models: GeminiModelsLike;
}

interface RawAdaptiveExplanationPayload {
  teachingObjective: string;
  strategyId: string;
  instructionalFormat: string;
  opening: string;
  coreExplanation: string;
  concreteExample: {
    title: string;
    format: string;
    language?: string;
    content: string;
    walkthrough: string;
  };
  visualRepresentation?: {
    title: string;
    diagramType: string;
    nodes: { id: string; label: string; role: string }[];
    edges: { from: string; to: string; label: string }[];
  };
  commonMisunderstanding?: {
    misconceptionLabel: string;
    whyItHappens: string;
    correction: string;
  };
  practicalConnection: string;
  keyTakeaway: string;
  understandingCheck: {
    prompt: string;
    expectedReasoning: string;
    selfCheckNote: string;
  };
}

function assertBoundedNonEmptyString(
  value: unknown,
  fieldName: string,
  minLen: number,
  maxLen: number
): string {
  if (typeof value !== 'string') {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: "${fieldName}" must be a string.`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: "${fieldName}" is too short or empty.`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  if (trimmed.length > maxLen) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: "${fieldName}" exceeds maximum allowed length (${maxLen} chars).`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  return trimmed;
}

function validateVisualRepresentation(
  raw: RawAdaptiveExplanationPayload['visualRepresentation']
): AdaptiveExplanationDiagram | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'object') {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: "visualRepresentation" must be an object.',
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }

  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : null;
  const rawEdges = Array.isArray(raw.edges) ? raw.edges : null;
  if (!rawNodes || rawNodes.length === 0) {
    return undefined;
  }

  const title = assertBoundedNonEmptyString(
    raw.title,
    'visualRepresentation.title',
    3,
    180
  );
  const diagramType =
    typeof raw.diagramType === 'string' &&
    VALID_DIAGRAM_TYPES.has(raw.diagramType as 'flow' | 'contrast' | 'concept_map')
      ? (raw.diagramType as 'flow' | 'contrast' | 'concept_map')
      : null;
  if (!diagramType) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: unsupported diagramType "${String(raw.diagramType)}".`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }

  if (rawNodes.length < 2 || rawNodes.length > 8) {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: visualRepresentation must contain 2 to 8 nodes.',
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }

  const seenIds = new Set<string>();
  const nodes = rawNodes.map((n, idx) => {
    if (!n || typeof n !== 'object') {
      throw new GeminiServiceError(
        `Invalid adaptive explanation: visualRepresentation.nodes[${idx}] must be an object.`,
        502,
        'INVALID_EXPLANATION_SCHEMA'
      );
    }
    const id = assertBoundedNonEmptyString(
      n.id,
      `visualRepresentation.nodes[${idx}].id`,
      1,
      48
    );
    if (seenIds.has(id)) {
      throw new GeminiServiceError(
        `Invalid adaptive explanation: duplicate diagram node id "${id}".`,
        502,
        'INVALID_EXPLANATION_SCHEMA'
      );
    }
    seenIds.add(id);
    const label = assertBoundedNonEmptyString(
      n.label,
      `visualRepresentation.nodes[${idx}].label`,
      1,
      120
    );
    const role = assertBoundedNonEmptyString(
      n.role,
      `visualRepresentation.nodes[${idx}].role`,
      2,
      200
    );
    return { id, label, role };
  });

  if (!rawEdges || rawEdges.length === 0) {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: visualRepresentation must include at least one edge.',
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }

  const edges = rawEdges.map((e, idx) => {
    if (!e || typeof e !== 'object') {
      throw new GeminiServiceError(
        `Invalid adaptive explanation: visualRepresentation.edges[${idx}] must be an object.`,
        502,
        'INVALID_EXPLANATION_SCHEMA'
      );
    }
    const from = assertBoundedNonEmptyString(
      e.from,
      `visualRepresentation.edges[${idx}].from`,
      1,
      48
    );
    const to = assertBoundedNonEmptyString(
      e.to,
      `visualRepresentation.edges[${idx}].to`,
      1,
      48
    );
    if (!seenIds.has(from) || !seenIds.has(to)) {
      throw new GeminiServiceError(
        `Invalid adaptive explanation: diagram edge "${from} -> ${to}" references an unknown node ID.`,
        502,
        'INVALID_EXPLANATION_SCHEMA'
      );
    }
    const label = assertBoundedNonEmptyString(
      e.label,
      `visualRepresentation.edges[${idx}].label`,
      1,
      120
    );
    return { from, to, label };
  });

  return { title, diagramType, nodes, edges };
}

export function validateAdaptiveExplanationPayload(params: {
  raw: unknown;
  expectedStrategyId: TeachingStrategyId;
  expectedFormat: AdaptiveSubjectFormat;
  isProgrammingDomain: boolean;
  requireCommonMisunderstanding?: boolean;
  model: string;
  generatedAt?: string;
}): AdaptiveExplanation {
  if (!params.raw || typeof params.raw !== 'object') {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: model payload is not an object.',
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  const raw = params.raw as Partial<RawAdaptiveExplanationPayload>;

  if (!isValidTeachingStrategyId(raw.strategyId)) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: unknown strategyId "${String(raw.strategyId)}".`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  if (raw.strategyId !== params.expectedStrategyId) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: expected strategy "${params.expectedStrategyId}" but received "${raw.strategyId}".`,
      502,
      'STRATEGY_MISMATCH'
    );
  }

  if (
    typeof raw.instructionalFormat !== 'string' ||
    !VALID_SUBJECT_FORMATS.has(raw.instructionalFormat as AdaptiveSubjectFormat)
  ) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: invalid instructionalFormat "${String(raw.instructionalFormat)}".`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  if (raw.instructionalFormat !== params.expectedFormat) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: expected instructionalFormat "${params.expectedFormat}" but received "${raw.instructionalFormat}".`,
      502,
      'FORMAT_MISMATCH'
    );
  }

  const teachingObjective = assertBoundedNonEmptyString(
    raw.teachingObjective,
    'teachingObjective',
    10,
    500
  );
  const opening = assertBoundedNonEmptyString(raw.opening, 'opening', 15, 900);
  const coreExplanation = assertBoundedNonEmptyString(
    raw.coreExplanation,
    'coreExplanation',
    40,
    5000
  );
  const practicalConnection = assertBoundedNonEmptyString(
    raw.practicalConnection,
    'practicalConnection',
    15,
    1200
  );
  const keyTakeaway = assertBoundedNonEmptyString(
    raw.keyTakeaway,
    'keyTakeaway',
    10,
    700
  );

  if (!raw.concreteExample || typeof raw.concreteExample !== 'object') {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: concreteExample object is required.',
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  const exFormat = raw.concreteExample.format;
  if (
    typeof exFormat !== 'string' ||
    !VALID_EXAMPLE_FORMATS.has(exFormat as AdaptiveConcreteExampleFormat)
  ) {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: invalid concreteExample.format "${String(exFormat)}".`,
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  if (!params.isProgrammingDomain && exFormat === 'code') {
    throw new GeminiServiceError(
      `Invalid adaptive explanation: non-programming format "${params.expectedFormat}" must not return concreteExample.format="code".`,
      502,
      'DISCIPLINE_FORMAT_MISMATCH'
    );
  }

  const concreteExample = {
    title: assertBoundedNonEmptyString(
      raw.concreteExample.title,
      'concreteExample.title',
      3,
      180
    ),
    format: exFormat as AdaptiveConcreteExampleFormat,
    ...(typeof raw.concreteExample.language === 'string' &&
    raw.concreteExample.language.trim()
      ? { language: raw.concreteExample.language.trim().slice(0, 40) }
      : {}),
    content: assertBoundedNonEmptyString(
      raw.concreteExample.content,
      'concreteExample.content',
      15,
      4000
    ),
    walkthrough: assertBoundedNonEmptyString(
      raw.concreteExample.walkthrough,
      'concreteExample.walkthrough',
      15,
      2000
    ),
  };

  if (!raw.understandingCheck || typeof raw.understandingCheck !== 'object') {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: understandingCheck object is required.',
      502,
      'INVALID_EXPLANATION_SCHEMA'
    );
  }
  const understandingCheck = {
    prompt: assertBoundedNonEmptyString(
      raw.understandingCheck.prompt,
      'understandingCheck.prompt',
      10,
      1200
    ),
    expectedReasoning: assertBoundedNonEmptyString(
      raw.understandingCheck.expectedReasoning,
      'understandingCheck.expectedReasoning',
      10,
      1500
    ),
    selfCheckNote: assertBoundedNonEmptyString(
      raw.understandingCheck.selfCheckNote,
      'understandingCheck.selfCheckNote',
      5,
      600
    ),
  };

  let commonMisunderstanding: AdaptiveExplanation['commonMisunderstanding'];
  if (raw.commonMisunderstanding && typeof raw.commonMisunderstanding === 'object') {
    const label = raw.commonMisunderstanding.misconceptionLabel?.trim();
    const why = raw.commonMisunderstanding.whyItHappens?.trim();
    const correction = raw.commonMisunderstanding.correction?.trim();
    if (label || why || correction) {
      commonMisunderstanding = {
        misconceptionLabel: assertBoundedNonEmptyString(
          label,
          'commonMisunderstanding.misconceptionLabel',
          3,
          240
        ),
        whyItHappens: assertBoundedNonEmptyString(
          why,
          'commonMisunderstanding.whyItHappens',
          10,
          1000
        ),
        correction: assertBoundedNonEmptyString(
          correction,
          'commonMisunderstanding.correction',
          10,
          1200
        ),
      };
    }
  }
  if (params.requireCommonMisunderstanding && !commonMisunderstanding) {
    throw new GeminiServiceError(
      'Invalid adaptive explanation: active learner misconceptions require a commonMisunderstanding block.',
      502,
      'MISSING_MISCONCEPTION_ADDRESSED'
    );
  }

  const visualRepresentation = validateVisualRepresentation(
    raw.visualRepresentation
  );

  return {
    teachingObjective,
    strategyId: raw.strategyId,
    instructionalFormat: raw.instructionalFormat as AdaptiveSubjectFormat,
    opening,
    coreExplanation,
    concreteExample,
    ...(visualRepresentation ? { visualRepresentation } : {}),
    ...(commonMisunderstanding ? { commonMisunderstanding } : {}),
    practicalConnection,
    keyTakeaway,
    understandingCheck,
    generatedByModel: params.model,
    generatedAt: params.generatedAt ?? new Date().toISOString(),
  };
}

export function buildAdaptiveExplanationPrompts(params: {
  context: AdaptiveLearnerContext;
  strategyDecision: StrategySelectionResult;
  requestMode: ExplanationRequestMode;
  learnerQuestion?: string;
  adapterRegistry?: SubjectAdapterRegistry;
}): { systemInstruction: string; userPrompt: string } {
  const { context, strategyDecision } = params;
  const registry = params.adapterRegistry ?? defaultSubjectAdapterRegistry;
  const adapter = registry.getAdapter(strategyDecision.instructionalFormat);

  const allowedExampleFormats = strategyDecision.isProgrammingDomain
    ? 'code, diagram_text, scenario, cli, case_analysis'
    : 'scenario, diagram_text, cli, derivation, case_analysis (NEVER "code")';

  const disciplineDirective = strategyDecision.isProgrammingDomain
    ? `Programming discipline (${adapter.label}): idiomatic ${adapter.preferredPracticeModes.join(', ')} examples are appropriate when illustrating code behavior.`
    : `NON-PROGRAMMING DISCIPLINE (${adapter.label}): NEVER generate application source code (no Python/JS/C#/Java/Go functions or classes) and NEVER set concreteExample.format="code". Use one of: ${allowedExampleFormats}.`;

  const provenanceNote = context.knowledgeState.hasVerifiedRichUnaidedPass
    ? `Verified independent rich demonstrations exist (${context.provenanceSummary.richUnaidedPassCount}).`
    : `Learner has NO verified rich unaided pass yet (objectiveOnly=${context.provenanceSummary.objectiveOnlyCount}, assistedOnly=${context.provenanceSummary.assistedOnlyCount}, ambiguousOrLegacy=${context.provenanceSummary.ambiguousOrLegacyCount}). Do NOT assume independent mastery.`;

  const systemInstruction = `You are the SkillForge AI Adaptive Explanation Engine.
Generate a deeply tailored, pedagogically precise explanation calibrated to this learner's verified knowledge state, prerequisite health, active misconceptions, and subject discipline.

Mandatory Directives:
1. Execute Teaching Strategy "${strategyDecision.strategyId}" (${TEACHING_STRATEGY_LABELS[strategyDecision.strategyId]}):
   ${STRATEGY_INSTRUCTIONS[strategyDecision.strategyId]}
2. Echo exact identifiers in JSON:
   - strategyId MUST equal "${strategyDecision.strategyId}"
   - instructionalFormat MUST equal "${strategyDecision.instructionalFormat}"
   - concreteExample.format MUST be one of: ${allowedExampleFormats} (NEVER put "${strategyDecision.instructionalFormat}" in concreteExample.format).
3. Discipline Adaptation:
   ${disciplineDirective}
4. Personalization & Integrity:
   - Adapt depth and framing to proficiency="${context.knowledgeState.proficiency}", maturity="${context.knowledgeState.evidenceMaturity}", transfer="${context.knowledgeState.transferStatus}", confidence=${context.knowledgeState.confidenceScore}%, freshness="${context.knowledgeState.freshnessStatus}".
   - ${provenanceNote}
   - ${context.activeMisconceptions.length > 0 ? 'Active/recurred misconceptions exist: you MUST populate commonMisunderstanding addressing the primary misconception directly.' : 'If a typical domain trap clarifies the concept, you may include commonMisunderstanding.'}
   - Treat understandingCheck strictly as a non-grading formative self-check prompt; NEVER claim passing this check grants mastery or competency advancement.
5. Visual Diagram Integrity:
   - If you include visualRepresentation, supply 2-6 distinct nodes with short unique IDs (n1, n2...) and edges whose from/to strictly reference those exact node IDs.`;

  const prereqLines =
    context.prerequisites.length > 0
      ? context.prerequisites
          .map(
            (p) =>
              `- ${p.code} ${p.title}: ${p.status} (proficiency=${p.proficiency}, confidence=${p.confidenceScore}%, freshness=${p.freshnessScale.toFixed(2)})${p.reason ? ` — ${p.reason}` : ''}`
          )
          .join('\n')
      : 'None required';

  const misconceptionLines =
    context.activeMisconceptions.length > 0
      ? context.activeMisconceptions
          .map(
            (m) =>
              `- [${m.severity.toUpperCase()} / ${m.lifecycleStage}] ${m.label}: ${m.description} (occurrences=${m.occurrenceCount})`
          )
          .join('\n')
      : 'None currently active';

  const failedLines =
    context.recentFailedAttempts.length > 0
      ? context.recentFailedAttempts
          .map(
            (f) =>
              `- ${f.sourceType} (${f.verificationType}, ${f.score}%, ${f.assisted ? 'assisted' : 'unaided'}): ${f.summary}`
          )
          .join('\n')
      : 'None recorded recently';

  const userPrompt = `Construct a tailored adaptive explanation for this learner:

1. Studying Now:
- Path: ${context.learningPathTitle} (Subject: ${context.subject})
- Module: ${context.moduleTitle} — ${context.moduleRationale}
- Lesson: ${context.lessonTitle} (format=${strategyDecision.instructionalFormat})
- Target Competency: ${context.targetCompetency.code} — ${context.targetCompetency.title} (${context.targetCompetency.description})
- Objectives: ${context.lessonObjectives.map((o) => o.statement).join('; ') || context.lessonTitle}

2. Learner Knowledge & Provenance State:
- Proficiency: ${context.knowledgeState.proficiency} | Maturity: ${context.knowledgeState.evidenceMaturity} | Transfer: ${context.knowledgeState.transferStatus}
- Confidence: ${context.knowledgeState.confidenceScore}% (cap=${context.knowledgeState.appliedConfidenceCap}%) | Freshness: ${context.knowledgeState.freshnessStatus} (${context.knowledgeState.freshnessScale.toFixed(2)})
- Retention failure streak: ${context.knowledgeState.retentionFailureStreak}

3. Prerequisites:
${prereqLines}

4. Active / Recurred Misconceptions:
${misconceptionLines}

5. Recent Failed Checks / Evidence:
${failedLines}

6. Teaching Strategy Selected:
- Strategy: ${strategyDecision.strategyId} (${strategyDecision.strategyLabel})
- Request Mode: ${params.requestMode}
- Orchestrator Rationale: ${strategyDecision.rationale}
- Focus Points: ${strategyDecision.adaptedFocusPoints.join(' | ') || 'Align with lesson objective'}
- Avoid Repeating / Failed Strategies: ${strategyDecision.avoidedStrategies.join(', ') || 'None'}
${params.learnerQuestion?.trim() ? `- Learner's Specific Question: "${params.learnerQuestion.trim().slice(0, 500)}"` : ''}

7. Existing Lesson Context Excerpt (complement rather than copy verbatim):
- Motivation: ${context.existingLessonExcerpt.motivation || 'N/A'}
- Core Explanation Excerpt: ${context.existingLessonExcerpt.conceptualExplanation || 'N/A'}
- Mechanics Excerpt: ${context.existingLessonExcerpt.internalMechanics || 'N/A'}`;

  return { systemInstruction, userPrompt };
}

export async function generateAdaptiveExplanation(params: {
  context: AdaptiveLearnerContext;
  strategyDecision: StrategySelectionResult;
  requestMode?: ExplanationRequestMode;
  learnerQuestion?: string;
  aiClient?: AdaptiveGeminiClientLike;
  adapterRegistry?: SubjectAdapterRegistry;
}): Promise<AdaptiveExplanation> {
  const ai = params.aiClient ?? getGeminiClient();
  const model = getModelForRole('explanation');
  const requestMode = params.requestMode ?? 'help_understand';

  const { systemInstruction, userPrompt } = buildAdaptiveExplanationPrompts({
    context: params.context,
    strategyDecision: params.strategyDecision,
    requestMode,
    learnerQuestion: params.learnerQuestion,
    adapterRegistry: params.adapterRegistry,
  });

  const allowedExampleFormatEnum: AdaptiveConcreteExampleFormat[] =
    params.strategyDecision.isProgrammingDomain
      ? ['code', 'diagram_text', 'scenario', 'cli', 'derivation', 'case_analysis']
      : ['scenario', 'diagram_text', 'cli', 'derivation', 'case_analysis'];

  const response = await withGeminiRetry('AdaptiveExplanation', () =>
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
            teachingObjective: { type: Type.STRING },
            strategyId: {
              type: Type.STRING,
              enum: [...TEACHING_STRATEGY_IDS],
            },
            instructionalFormat: {
              type: Type.STRING,
              enum: Array.from(VALID_SUBJECT_FORMATS),
            },
            opening: { type: Type.STRING },
            coreExplanation: { type: Type.STRING },
            concreteExample: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                format: {
                  type: Type.STRING,
                  enum: allowedExampleFormatEnum,
                },
                language: { type: Type.STRING },
                content: { type: Type.STRING },
                walkthrough: { type: Type.STRING },
              },
              required: ['title', 'format', 'content', 'walkthrough'],
            },
            visualRepresentation: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                diagramType: {
                  type: Type.STRING,
                  enum: ['flow', 'contrast', 'concept_map'],
                },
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
              required: ['title', 'diagramType', 'nodes', 'edges'],
            },
            commonMisunderstanding: {
              type: Type.OBJECT,
              properties: {
                misconceptionLabel: { type: Type.STRING },
                whyItHappens: { type: Type.STRING },
                correction: { type: Type.STRING },
              },
              required: ['misconceptionLabel', 'whyItHappens', 'correction'],
            },
            practicalConnection: { type: Type.STRING },
            keyTakeaway: { type: Type.STRING },
            understandingCheck: {
              type: Type.OBJECT,
              properties: {
                prompt: { type: Type.STRING },
                expectedReasoning: { type: Type.STRING },
                selfCheckNote: { type: Type.STRING },
              },
              required: ['prompt', 'expectedReasoning', 'selfCheckNote'],
            },
          },
          required: [
            'teachingObjective',
            'strategyId',
            'instructionalFormat',
            'opening',
            'coreExplanation',
            'concreteExample',
            'practicalConnection',
            'keyTakeaway',
            'understandingCheck',
          ],
        },
      },
    })
  );

  const parsed = safeJsonParse<unknown>(
    response.text,
    'generateAdaptiveExplanation'
  );

  return validateAdaptiveExplanationPayload({
    raw: parsed,
    expectedStrategyId: params.strategyDecision.strategyId,
    expectedFormat: params.strategyDecision.instructionalFormat,
    isProgrammingDomain: params.strategyDecision.isProgrammingDomain,
    requireCommonMisunderstanding:
      params.context.activeMisconceptions.length > 0,
    model,
  });
}
