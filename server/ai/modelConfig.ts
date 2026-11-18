/**
 * Centralized Gemini Model Configuration
 *
 * Models are never hardcoded inside individual services or routes.
 * Changing a model across the platform only requires updating this registry
 * or overriding via environment variables.
 */

export type ModelRole =
  | 'diagnostic'
  | 'curriculum'
  | 'lesson'
  | 'mentor'
  | 'assessment'
  | 'research';

const DEFAULT_MODEL = process.env.GEMINI_DEFAULT_MODEL || 'gemini-3.1-flash-lite';

export const MODEL_CONFIG: Record<ModelRole, string> = {
  diagnostic: process.env.GEMINI_MODEL_DIAGNOSTIC || DEFAULT_MODEL,
  curriculum: process.env.GEMINI_MODEL_CURRICULUM || DEFAULT_MODEL,
  lesson: process.env.GEMINI_MODEL_LESSON || DEFAULT_MODEL,
  mentor: process.env.GEMINI_MODEL_MENTOR || DEFAULT_MODEL,
  assessment: process.env.GEMINI_MODEL_ASSESSMENT || DEFAULT_MODEL,
  research: process.env.GEMINI_MODEL_RESEARCH || DEFAULT_MODEL,
};

export function getModelForRole(role: ModelRole): string {
  return MODEL_CONFIG[role];
}

export const ROLE_THINKING_BUDGET: Record<ModelRole, 'low' | 'medium'> = {
  diagnostic: 'low',
  curriculum: 'medium',
  lesson: 'medium',
  mentor: 'medium',
  assessment: 'medium',
  research: 'low',
};

export function getModelTelemetry(): {
  defaultModel: string;
  roles: Record<ModelRole, { model: string; thinking: 'low' | 'medium' }>;
} {
  return {
    defaultModel: DEFAULT_MODEL,
    roles: {
      diagnostic: { model: MODEL_CONFIG.diagnostic, thinking: ROLE_THINKING_BUDGET.diagnostic },
      curriculum: { model: MODEL_CONFIG.curriculum, thinking: ROLE_THINKING_BUDGET.curriculum },
      lesson: { model: MODEL_CONFIG.lesson, thinking: ROLE_THINKING_BUDGET.lesson },
      mentor: { model: MODEL_CONFIG.mentor, thinking: ROLE_THINKING_BUDGET.mentor },
      assessment: { model: MODEL_CONFIG.assessment, thinking: ROLE_THINKING_BUDGET.assessment },
      research: { model: MODEL_CONFIG.research, thinking: ROLE_THINKING_BUDGET.research },
    },
  };
}
