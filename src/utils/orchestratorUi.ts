import type {
  AdaptiveAssessmentType,
  ExplanationRequestMode,
  OrchestratorActionType,
  OrchestratorPriorityTier,
  OrchestratorRecommendation,
  PracticeMode,
  WorkspaceSnapshot,
} from '../../shared/types';

export interface ClassroomOrchestratorIntent {
  kind: 'explain' | 'tutor' | 'practice';
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  explanationMode?: ExplanationRequestMode;
  practiceMode?: PracticeMode;
  requestKey: number;
}

export interface OrchestratorAssessmentPreset {
  learningPathId?: string;
  moduleId?: string;
  assessmentType?: AdaptiveAssessmentType;
  competencyId?: string;
  sessionId?: string;
  requestKey: number;
}

export const ORCHESTRATOR_ACTION_META: Record<
  OrchestratorActionType,
  {
    label: string;
    defaultCta: string;
    tone: 'critical' | 'amber' | 'blue' | 'emerald';
  }
> = {
  learn_new_concept: {
    label: 'Learn New Concept',
    defaultCta: 'Start Lesson',
    tone: 'blue',
  },
  revisit_prerequisite: {
    label: 'Prerequisite Gate',
    defaultCta: 'Revisit Prerequisite',
    tone: 'amber',
  },
  alternative_explanation: {
    label: 'Alternative Explanation',
    defaultCta: 'Explain Differently',
    tone: 'amber',
  },
  socratic_tutoring: {
    label: 'Socratic Tutoring',
    defaultCta: 'Open Socratic Tutor',
    tone: 'blue',
  },
  guided_practice: {
    label: 'Guided Practice',
    defaultCta: 'Start Guided Practice',
    tone: 'blue',
  },
  independent_practice: {
    label: 'Independent Practice',
    defaultCta: 'Practice Unaided',
    tone: 'blue',
  },
  formal_assessment: {
    label: 'Formal Assessment',
    defaultCta: 'Start Assessment',
    tone: 'blue',
  },
  transfer_assessment: {
    label: 'Transfer Assessment',
    defaultCta: 'Start Transfer Check',
    tone: 'blue',
  },
  retention_revision: {
    label: 'Retention Revision',
    defaultCta: 'Start Revision',
    tone: 'amber',
  },
  human_review_followup: {
    label: 'Human Review Follow-Up',
    defaultCta: 'View Review Status',
    tone: 'critical',
  },
  progress_next_objective: {
    label: 'Next Objective Ready',
    defaultCta: 'Advance Forward',
    tone: 'emerald',
  },
};

export function getOrchestratorCtaLabel(rec: OrchestratorRecommendation): string {
  if (rec.actionType === 'human_review_followup') {
    return rec.actionTarget.humanReviewStatus === 'resubmission_requested'
      ? 'Review & Resubmit'
      : 'Inspect Review Status';
  }
  if (rec.isResumable) {
    if (rec.actionType === 'socratic_tutoring') return 'Resume Tutoring';
    if (
      rec.actionType === 'guided_practice' ||
      rec.actionType === 'independent_practice'
    ) {
      return 'Resume Practice';
    }
    return 'Resume Assessment';
  }
  if (
    rec.actionType === 'retention_revision' &&
    rec.actionTarget.assessmentType === 'retention'
  ) {
    return 'Formal Reassessment';
  }
  if (
    rec.actionType === 'progress_next_objective' &&
    rec.actionTarget.assessmentType === 'final_mastery'
  ) {
    return 'Start Final Mastery';
  }
  return ORCHESTRATOR_ACTION_META[rec.actionType].defaultCta;
}

export function getPriorityTierLabel(tier: OrchestratorPriorityTier): string {
  switch (tier) {
    case 'critical':
      return 'Action Required';
    case 'high':
      return 'High Priority';
    case 'normal':
      return 'Recommended';
    case 'low':
      return 'Optional';
  }
}

export function resolveLessonTargetForRecommendation(
  workspace: WorkspaceSnapshot,
  rec: OrchestratorRecommendation
): {
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
} | null {
  const path =
    workspace.learningPaths.find((p) => p.id === rec.learningPathId) ??
    workspace.learningPaths[0];
  if (!path) return null;

  const targetModId = rec.actionTarget.moduleId ?? rec.moduleId;
  const targetLessonId = rec.actionTarget.lessonId ?? rec.lessonId;
  const targetCompId = rec.actionTarget.competencyId ?? rec.competencyId;

  const modules = path.milestones.flatMap((ms) => ms.modules);
  const mod =
    (targetModId ? modules.find((m) => m.id === targetModId) : undefined) ??
    (targetCompId
      ? modules.find((m) => m.competencyIds.includes(targetCompId))
      : undefined) ??
    modules[0];

  if (!mod) return null;

  const lesson =
    (targetLessonId
      ? mod.lessons.find((l) => l.id === targetLessonId)
      : undefined) ?? mod.lessons[0];
  if (!lesson) return null;

  return {
    learningPathId: path.id,
    moduleId: mod.id,
    lessonId: lesson.id,
    competencyId: targetCompId ?? mod.competencyIds[0],
  };
}
