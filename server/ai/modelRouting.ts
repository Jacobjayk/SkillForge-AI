import type {
  AIModelCompatibilityResult,
  AIModelRoutingConfig,
  AIProviderCapabilities,
  AIProviderType,
  AITaskMetadata,
  AITaskRouteKey,
} from '../../shared/types';

export const AI_TASK_CATALOG: readonly AITaskMetadata[] = [
  {
    key: 'diagnostic',
    label: 'Diagnostic Assessment',
    description:
      'Evaluates prior knowledge, generates diagnostic questions, and produces structured skill profiles.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 32_000,
      recommendsReasoningControl: false,
    },
  },
  {
    key: 'curriculum',
    label: 'Curriculum Generation',
    description:
      'Designs structured multi-milestone learning paths, competencies, and prerequisite graphs.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 32_000,
      recommendedContextWindowTokens: 128_000,
      recommendsReasoningControl: true,
    },
  },
  {
    key: 'lesson',
    label: 'Lesson Generation',
    description:
      'Authors rich lesson explanations, worked examples, pitfalls, and inline concept checks.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 64_000,
    },
  },
  {
    key: 'explanation',
    label: 'Adaptive Explanations',
    description:
      'Generates tailored concept explanations adapted to learner misconceptions and mastery state.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 32_000,
    },
  },
  {
    key: 'tutoring',
    label: 'Socratic Tutoring',
    description:
      'Guides learners through structured Socratic questions, progressive hints, and verification checks.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 64_000,
      recommendsReasoningControl: true,
    },
  },
  {
    key: 'practice',
    label: 'Practice Generation',
    description:
      'Creates adaptive practice exercises and rubric-backed feedback aligned to target competencies.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 32_000,
    },
  },
  {
    key: 'assessment',
    label: 'Assessment Generation & Evaluation',
    description:
      'Builds summative/adaptive assessment items and evaluates open-ended submissions against rubrics.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 32_000,
      recommendedContextWindowTokens: 128_000,
      recommendsReasoningControl: true,
    },
  },
  {
    key: 'retention',
    label: 'Retention Exercises',
    description:
      'Generates spaced-repetition recall prompts and transfer checks for long-term retention.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 32_000,
    },
  },
  {
    key: 'mentor',
    label: 'AI Mentor',
    description:
      'Interactive coaching, debugging assistance, and study guidance with optional tool/reference context.',
    requirements: {
      requiresStructuredOutputs: false,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 8_000,
      recommendedContextWindowTokens: 64_000,
      recommendsWebSearchGrounding: true,
    },
  },
  {
    key: 'topic_coverage',
    label: 'Topic Coverage Analysis',
    description:
      'Audits curriculum completeness and identifies uncovered topics or prerequisite gaps.',
    requirements: {
      requiresStructuredOutputs: true,
      requiresToolCalling: false,
      requiresImageInputs: false,
      requiresStreaming: false,
      minContextWindowTokens: 16_000,
      recommendedContextWindowTokens: 64_000,
      recommendsReasoningControl: true,
    },
  },
];

const TASK_KEY_SET = new Set<string>(AI_TASK_CATALOG.map((t) => t.key));

export function isValidTaskRouteKey(value: string): value is AITaskRouteKey {
  return TASK_KEY_SET.has(value);
}

export function getTaskMetadata(task: AITaskRouteKey): AITaskMetadata {
  const found = AI_TASK_CATALOG.find((t) => t.key === task);
  if (!found) {
    throw new Error(`Unknown AI task route key: "${task}"`);
  }
  return found;
}

export function createDefaultModelRoutingConfig(
  nowIso = new Date().toISOString()
): AIModelRoutingConfig {
  return {
    defaultTarget: null,
    taskOverrides: {},
    updatedAt: nowIso,
  };
}

/**
 * Maps an Express API route path to one of the 10 configurable Phase 5.1 AI tasks,
 * or null if the route is not an AI generation task (e.g. /workspace, /ai/usage).
 */
export function inferTaskRouteFromPath(routePath: string): AITaskRouteKey | null {
  const p = routePath.toLowerCase();
  if (p.includes('/diagnostic')) return 'diagnostic';
  if (p.includes('/topic-coverage') || p.includes('/coverage')) return 'topic_coverage';
  if (p.includes('/curriculum') || p.includes('/paths/generate')) return 'curriculum';
  if (p.includes('/lessons/explain') || p.includes('/adaptive-explanations')) return 'explanation';
  if (p.includes('/lessons/enrich')) return 'lesson';
  if (p.includes('/tutoring') || p.includes('/labs/hint')) return 'tutoring';
  if (p.includes('/practice')) return 'practice';
  if (p.includes('/adaptive-assessments') || p.includes('/assessments')) {
    return 'assessment';
  }
  if (p.includes('/retention') || p.includes('/reviews')) return 'retention';
  if (p.includes('/mentor') || p.includes('/labs/')) return 'mentor';
  return null;
}

/**
 * Validates whether a provider + model + capability profile is compatible with
 * a specific SkillForge AI task.
 *
 * - Hard incompatibilities populate `errors` and set `compatible = false`.
 * - Non-blocking trade-offs populate `warnings`.
 */
export function validateModelForTask(params: {
  task: AITaskRouteKey;
  provider: AIProviderType;
  model: string;
  capabilities: AIProviderCapabilities;
}): AIModelCompatibilityResult {
  const meta = getTaskMetadata(params.task);
  const req = meta.requirements;
  const caps = params.capabilities;
  const errors: string[] = [];
  const warnings: string[] = [];

  if (req.requiresStructuredOutputs && !caps.structuredOutputs) {
    errors.push(
      `${meta.label} requires structured JSON output, which "${params.model}" on ${params.provider} does not support.`
    );
  }

  if (req.requiresToolCalling && !caps.toolCalling) {
    errors.push(
      `${meta.label} requires tool/function calling, which "${params.model}" on ${params.provider} does not support.`
    );
  }

  if (req.requiresImageInputs && !caps.imageInputs) {
    errors.push(
      `${meta.label} requires image inputs, which "${params.model}" on ${params.provider} does not support.`
    );
  }

  if (req.requiresStreaming && !caps.streaming) {
    errors.push(
      `${meta.label} requires streaming responses, which is not supported by the ${params.provider} adapter.`
    );
  }

  if (
    req.minContextWindowTokens &&
    typeof caps.contextWindowTokens === 'number' &&
    caps.contextWindowTokens < req.minContextWindowTokens
  ) {
    errors.push(
      `${meta.label} requires at least ${req.minContextWindowTokens.toLocaleString()} context tokens, but "${params.model}" only supports ${caps.contextWindowTokens.toLocaleString()}.`
    );
  } else if (
    req.recommendedContextWindowTokens &&
    typeof caps.contextWindowTokens === 'number' &&
    caps.contextWindowTokens < req.recommendedContextWindowTokens
  ) {
    warnings.push(
      `"${params.model}" has a ${caps.contextWindowTokens.toLocaleString()}-token context window; ${req.recommendedContextWindowTokens.toLocaleString()}+ tokens is recommended for ${meta.label}.`
    );
  }

  if (req.recommendsReasoningControl && !caps.reasoningControl) {
    warnings.push(
      `"${params.model}" on ${params.provider} does not expose native reasoning-depth controls; complex ${meta.label.toLowerCase()} prompts may vary in depth.`
    );
  }

  if (req.recommendsWebSearchGrounding && !caps.webSearchGrounding) {
    warnings.push(
      `Live web-search grounding is unavailable on ${params.provider}; ${meta.label} will rely on local reference chunks and model knowledge.`
    );
  }

  if (params.provider === 'openai_compatible') {
    warnings.push(
      'Custom OpenAI-compatible endpoints vary in JSON-schema adherence; test this model before relying on it for structured generation.'
    );
  }

  return {
    compatible: errors.length === 0,
    errors,
    warnings,
  };
}
