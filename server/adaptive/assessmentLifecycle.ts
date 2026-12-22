import type {
  AdaptiveAssessmentSession,
  AdaptiveAssessmentSessionPublic,
  AdaptiveAssessmentStatus,
  AssessmentItemFull,
  AssessmentItemPublic,
  PracticeExerciseFormat,
  PracticeSubmissionPayload,
} from '../../shared/types';

export class AssessmentLifecycleError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(
    message: string,
    statusCode = 409,
    code = 'INVALID_ASSESSMENT_TRANSITION'
  ) {
    super(message);
    this.name = 'AssessmentLifecycleError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Valid Phase 4.4 assessment lifecycle state transitions.
 * Terminal states: completed, abandoned, expired (with optional resume from abandoned if allowed by blueprint).
 */
const ALLOWED_TRANSITIONS: Record<
  AdaptiveAssessmentStatus,
  readonly AdaptiveAssessmentStatus[]
> = {
  created: ['in_progress', 'abandoned', 'expired'],
  in_progress: ['evaluating', 'abandoned', 'expired'],
  evaluating: ['completed', 'awaiting_review', 'in_progress'],
  awaiting_review: ['completed'],
  completed: [],
  abandoned: ['in_progress'], // only permitted when blueprint.conditions.allowResume === true
  expired: [],
};

export function isValidAssessmentTransition(
  from: AdaptiveAssessmentStatus,
  to: AdaptiveAssessmentStatus,
  options?: { allowResume?: boolean }
): boolean {
  if (from === to) return false;
  if (from === 'abandoned' && to === 'in_progress') {
    return options?.allowResume === true;
  }
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidAssessmentTransition(
  from: AdaptiveAssessmentStatus,
  to: AdaptiveAssessmentStatus,
  options?: { allowResume?: boolean }
): void {
  if (!isValidAssessmentTransition(from, to, options)) {
    throw new AssessmentLifecycleError(
      `Invalid assessment lifecycle transition from "${from}" to "${to}".`,
      409,
      'INVALID_ASSESSMENT_TRANSITION'
    );
  }
}

/**
 * Evaluates server-side session expiration against `expiresAt`.
 * Only non-finalized sessions (`created` or `in_progress`) can expire.
 */
export function isAssessmentSessionExpired(
  session: Pick<AdaptiveAssessmentSession, 'status' | 'expiresAt'>,
  nowIso = new Date().toISOString()
): boolean {
  if (session.status !== 'created' && session.status !== 'in_progress') {
    return false;
  }
  if (!session.expiresAt) return false;
  const expiresMs = Date.parse(session.expiresAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(expiresMs) || !Number.isFinite(nowMs)) {
    return false;
  }
  return nowMs > expiresMs;
}

export function isAssessmentFinalized(status: AdaptiveAssessmentStatus): boolean {
  return (
    status === 'completed' ||
    status === 'awaiting_review' ||
    status === 'expired'
  );
}

export function hasNonEmptySubmission(
  format: PracticeExerciseFormat,
  submission: PracticeSubmissionPayload | undefined
): boolean {
  if (!submission) return false;
  if (format === 'concept_check') {
    return Boolean(
      submission.conceptAnswers &&
        Object.keys(submission.conceptAnswers).length > 0
    );
  }
  if (format === 'fill_in_blank') {
    return Boolean(
      (submission.blankAnswers &&
        Object.values(submission.blankAnswers).some((v) => v.trim().length > 0)) ||
        submission.textResponse?.trim()
    );
  }
  if (format === 'multiple_choice' || format === 'multiple_select') {
    return (
      Array.isArray(submission.selectedOptionIds) &&
      submission.selectedOptionIds.filter((s) => s.trim().length > 0).length > 0
    );
  }
  if (format === 'numerical') {
    return Boolean(
      (submission.numericResponse ?? submission.textResponse ?? '').trim()
    );
  }
  if (format === 'code_writing' || format === 'debugging') {
    return Boolean(
      (submission.codeResponse ?? submission.textResponse ?? '').trim()
    );
  }
  return Boolean(
    (submission.textResponse ?? submission.codeResponse ?? '').trim()
  );
}

/**
 * Strips all server-only evaluation secrets (correctOptionIds, expectedNumericValue,
 * numericTolerance, expectedAnswer, rubricCriteria, partialCreditGuidance,
 * referenceSolution, explanation, sandboxTestCode) from an assessment item.
 *
 * Hints are only included up to `hintsUsedForItem` when `hintsPermitted` is true.
 */
export function sanitizeAssessmentItemForLearner(
  item: AssessmentItemFull,
  options: {
    hintsPermitted: boolean;
    hintsUsedCount: number;
  }
): AssessmentItemPublic {
  const availableHints = options.hintsPermitted ? item.hints ?? [] : [];
  const revealCount = options.hintsPermitted
    ? Math.max(0, Math.min(availableHints.length, options.hintsUsedCount))
    : 0;

  return {
    id: item.id,
    index: item.index,
    sectionId: item.sectionId,
    sectionTitle: item.sectionTitle,
    competencyId: item.competencyId,
    competencyCode: item.competencyCode,
    competencyTitle: item.competencyTitle,
    objectiveId: item.objectiveId,
    objectiveText: item.objectiveText,
    format: item.format,
    difficulty: item.difficulty,
    weight: item.weight,
    title: item.title,
    prompt: item.prompt,
    ...(item.scenarioContext ? { scenarioContext: item.scenarioContext } : {}),
    instructions: [...item.instructions],
    ...(item.referenceMaterial
      ? { referenceMaterial: item.referenceMaterial }
      : {}),
    estimatedMinutes: item.estimatedMinutes,
    selectionRationale: item.selectionRationale,
    ...(item.noveltyNote ? { noveltyNote: item.noveltyNote } : {}),
    requiresTransferNovelty: item.requiresTransferNovelty,
    ...(item.options ? { options: item.options.map((o) => ({ ...o })) } : {}),
    ...(item.numericUnit ? { numericUnit: item.numericUnit } : {}),
    ...(item.starterCode !== undefined ? { starterCode: item.starterCode } : {}),
    ...(item.codeLanguage ? { codeLanguage: item.codeLanguage } : {}),
    totalHintsAvailable: availableHints.length,
    revealedHints: availableHints.slice(0, revealCount),
    generatedAt: item.generatedAt,
  };
}

/**
 * Projects a persisted AdaptiveAssessmentSession into a strictly learner-safe payload.
 * Never exposes answer keys, hidden rubrics, expected answers, reference solutions,
 * or sandbox test code before the session reaches `completed` or `awaiting_review`.
 */
export function sanitizeAssessmentSessionForClient(
  session: AdaptiveAssessmentSession
): AdaptiveAssessmentSessionPublic {
  const canExposeResults =
    session.status === 'completed' || session.status === 'awaiting_review';
  const hintsPermitted = session.blueprint.conditions.hintsPermitted;

  return {
    id: session.id,
    userId: session.userId,
    blueprintId: session.blueprintId,
    learningPathId: session.learningPathId,
    ...(session.moduleId ? { moduleId: session.moduleId } : {}),
    ...(session.competencyId ? { competencyId: session.competencyId } : {}),
    subject: session.subject,
    assessmentType: session.assessmentType,
    title: session.title,
    status: session.status,
    blueprint: session.blueprint,
    items: session.items.map((item) =>
      sanitizeAssessmentItemForLearner(item, {
        hintsPermitted,
        hintsUsedCount: session.hintsUsedByItem?.[item.id] ?? 0,
      })
    ),
    responses: session.responses,
    currentItemIndex: session.currentItemIndex,
    selfReportedAssisted: session.selfReportedAssisted,
    ...(canExposeResults && session.itemEvaluations
      ? { itemEvaluations: session.itemEvaluations }
      : {}),
    ...(canExposeResults && session.report ? { report: session.report } : {}),
    evidenceIdsRecorded: [...session.evidenceIdsRecorded],
    ...(session.humanReviewId ? { humanReviewId: session.humanReviewId } : {}),
    ...(session.humanReviewStatus
      ? { humanReviewStatus: session.humanReviewStatus }
      : {}),
    ...(session.humanReviewDecision
      ? { humanReviewDecision: session.humanReviewDecision }
      : {}),
    ...(session.humanReviewedAt
      ? { humanReviewedAt: session.humanReviewedAt }
      : {}),
    ...(session.resubmissionRequested !== undefined
      ? { resubmissionRequested: session.resubmissionRequested }
      : {}),
    version: session.version,
    createdAt: session.createdAt,
    ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
    ...(session.submittedAt ? { submittedAt: session.submittedAt } : {}),
    ...(session.completedAt ? { completedAt: session.completedAt } : {}),
    updatedAt: session.updatedAt,
  };
}
