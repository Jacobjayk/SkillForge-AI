import type {
  AdaptiveAssessmentSessionPublic,
  AdaptiveAssessmentStatus,
  AdaptiveAssessmentType,
  AssessmentItemPublic,
  AssessmentItemVerificationMethod,
  AssessmentRemediationActionType,
  PracticeExerciseFormat,
  PracticeSubmissionPayload,
} from '../../shared/types';

export const ADAPTIVE_ASSESSMENT_TYPE_META: Record<
  AdaptiveAssessmentType,
  { label: string; shortLabel: string; description: string }
> = {
  diagnostic: {
    label: 'Diagnostic Assessment',
    shortLabel: 'Diagnostic',
    description:
      'Calibrates baseline understanding, prerequisites, and misconceptions before deeper progression.',
  },
  module: {
    label: 'Module Assessment',
    shortLabel: 'Module',
    description:
      'Evaluates objectives and competencies across a specific curriculum module.',
  },
  competency: {
    label: 'Competency Verification',
    shortLabel: 'Competency',
    description:
      'Focused multi-format check targeting a single competency and its active misconceptions.',
  },
  learning_path: {
    label: 'Learning Path Milestone',
    shortLabel: 'Path Milestone',
    description:
      'Integrative assessment spanning competencies across the full learning path.',
  },
  retention: {
    label: 'Retention Check',
    shortLabel: 'Retention',
    description:
      'Tests delayed recall and durable application for aging or previously studied competencies.',
  },
  transfer: {
    label: 'Transfer Assessment',
    shortLabel: 'Transfer',
    description:
      'Tests independent application in unfamiliar scenarios distinct from lesson examples.',
  },
  final_mastery: {
    label: 'Final Mastery Verification',
    shortLabel: 'Final Mastery',
    description:
      'High-rigor independent verification combining rich reasoning, execution/application, and transfer.',
  },
};

export function formatAssessmentStatus(status: AdaptiveAssessmentStatus): string {
  switch (status) {
    case 'created':
      return 'Created';
    case 'in_progress':
      return 'In Progress';
    case 'evaluating':
      return 'Evaluating';
    case 'awaiting_review':
      return 'Awaiting Review';
    case 'completed':
      return 'Completed';
    case 'abandoned':
      return 'Paused / Abandoned';
    case 'expired':
      return 'Expired';
  }
}

export function formatVerificationMethodLabel(
  method: AssessmentItemVerificationMethod
): string {
  switch (method) {
    case 'deterministic':
      return 'Objective Auto-Graded';
    case 'numeric_tolerance':
      return 'Numeric Tolerance Checked';
    case 'sandbox_execution':
      return 'Sandbox Executed';
    case 'ai_rubric':
      return 'AI Rubric Evaluated';
    case 'ai_advisory_unexecuted':
      return 'AI Static Review (Not Executed)';
    case 'needs_review':
      return 'Flagged for Review';
    case 'unanswered':
      return 'Unanswered';
  }
}

export function formatExerciseFormatLabel(format: PracticeExerciseFormat): string {
  return format
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${hrs}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function computeRemainingSeconds(
  expiresAt: string | undefined,
  nowMs = Date.now()
): number | null {
  if (!expiresAt) return null;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return null;
  return Math.max(0, Math.floor((target - nowMs) / 1000));
}

export function computeElapsedSeconds(
  startedAt: string | undefined,
  nowMs = Date.now()
): number {
  if (!startedAt) return 0;
  const start = Date.parse(startedAt);
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, Math.floor((nowMs - start) / 1000));
}

export function isDraftSubmissionNonEmpty(
  item: Pick<AssessmentItemPublic, 'format' | 'starterCode'>,
  submission: PracticeSubmissionPayload | undefined,
  options?: { persistedAnswered?: boolean }
): boolean {
  if (!submission) return false;
  if (item.format === 'multiple_choice' || item.format === 'multiple_select') {
    return (
      Array.isArray(submission.selectedOptionIds) &&
      submission.selectedOptionIds.filter((s) => s.trim().length > 0).length > 0
    );
  }
  if (item.format === 'numerical') {
    return Boolean((submission.numericResponse ?? '').trim());
  }
  if (item.format === 'code_writing' || item.format === 'debugging') {
    const code = (submission.codeResponse ?? '').trim();
    if (!code) return false;
    if (
      !options?.persistedAnswered &&
      item.starterCode &&
      code === item.starterCode.trim()
    ) {
      return false;
    }
    return true;
  }
  return Boolean((submission.textResponse ?? '').trim());
}

export function countAnsweredItemsInDrafts(
  session: AdaptiveAssessmentSessionPublic,
  drafts: Record<string, PracticeSubmissionPayload>
): number {
  return session.items.filter((item) => {
    const savedRecord = session.responses[item.id];
    const draft = drafts[item.id] ?? savedRecord?.submission;
    return isDraftSubmissionNonEmpty(item, draft, {
      persistedAnswered: Boolean(savedRecord?.answered),
    });
  }).length;
}

export function getRemediationActionLabel(
  actionType: AssessmentRemediationActionType
): string {
  switch (actionType) {
    case 'foundational_lesson':
      return 'Study Foundational Lesson';
    case 'adaptive_explanation':
      return 'Open Adaptive Explanation';
    case 'socratic_tutoring':
      return 'Start Socratic Tutoring';
    case 'adaptive_practice':
      return 'Launch Adaptive Practice';
    case 'retention_practice':
      return 'Open Retention Review';
    case 'transfer_assessment':
      return 'Start Transfer Assessment';
    case 'challenge_assessment':
      return 'Start Challenge Assessment';
    case 'additional_verification':
      return 'Run Verification Assessment';
  }
}

export function buildInitialDraftsFromSession(
  session: AdaptiveAssessmentSessionPublic
): Record<string, PracticeSubmissionPayload> {
  const drafts: Record<string, PracticeSubmissionPayload> = {};
  for (const item of session.items) {
    const saved = session.responses[item.id]?.submission;
    if (saved) {
      drafts[item.id] = {
        ...(saved.textResponse !== undefined
          ? { textResponse: saved.textResponse }
          : {}),
        ...(saved.selectedOptionIds !== undefined
          ? { selectedOptionIds: [...saved.selectedOptionIds] }
          : {}),
        ...(saved.numericResponse !== undefined
          ? { numericResponse: saved.numericResponse }
          : {}),
        ...(saved.codeResponse !== undefined
          ? { codeResponse: saved.codeResponse }
          : {}),
      };
    } else if (
      (item.format === 'code_writing' || item.format === 'debugging') &&
      item.starterCode
    ) {
      drafts[item.id] = { codeResponse: item.starterCode };
    } else {
      drafts[item.id] = {};
    }
  }
  return drafts;
}
