import type {
  AdaptiveExplanationRequest,
  AdaptiveExplanationResponse,
  ExplanationRequestMode,
  TeachingStrategyId,
} from '../../shared/types';
import { COMPETENCY_LABELS } from './progression';

export interface AdaptiveExplanationUiState {
  loading: boolean;
  error: string | null;
  response: AdaptiveExplanationResponse | null;
  selfCheckRevealed: boolean;
  questionDraft: string;
}

export function createInitialAdaptiveUiState(): AdaptiveExplanationUiState {
  return {
    loading: false,
    error: null,
    response: null,
    selfCheckRevealed: false,
    questionDraft: '',
  };
}

export function buildAdaptiveExplanationRequest(params: {
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  requestMode: ExplanationRequestMode;
  learnerQuestion?: string;
  currentResponse?: AdaptiveExplanationResponse | null;
}): AdaptiveExplanationRequest {
  const previousStrategyId: TeachingStrategyId | undefined =
    params.currentResponse?.strategyDecision.strategyId;
  const trimmedQuestion = params.learnerQuestion?.trim();

  return {
    learningPathId: params.learningPathId,
    moduleId: params.moduleId,
    lessonId: params.lessonId,
    ...(params.competencyId ? { competencyId: params.competencyId } : {}),
    requestMode: params.requestMode,
    ...(trimmedQuestion ? { learnerQuestion: trimmedQuestion } : {}),
    ...(previousStrategyId ? { previousStrategyId } : {}),
    markPreviousUnsuccessful:
      params.requestMode === 'explain_differently' && Boolean(previousStrategyId),
  };
}

export function formatAdaptiveContextMetadata(
  response: AdaptiveExplanationResponse
): string[] {
  const { strategyDecision, contextSummary } = response;
  const profLabel =
    COMPETENCY_LABELS[contextSummary.proficiency] ?? contextSummary.proficiency;
  const parts = [
    strategyDecision.strategyLabel,
    `${contextSummary.targetCompetencyCode} · ${profLabel}`,
    strategyDecision.adapterLabel,
  ];
  if (contextSummary.objectiveOnlyOrLegacyLimited) {
    parts.push('Unverified independent mastery');
  }
  return parts;
}

export function formatExampleKindLabel(
  format: AdaptiveExplanationResponse['explanation']['concreteExample']['format']
): string {
  switch (format) {
    case 'code':
      return 'Code Walkthrough';
    case 'cli':
      return 'Diagnostics & CLI';
    case 'diagram_text':
      return 'System Flow';
    case 'derivation':
      return 'Worked Derivation';
    case 'case_analysis':
      return 'Case Analysis';
    case 'scenario':
    default:
      return 'Applied Scenario';
  }
}
