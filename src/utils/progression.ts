import type {
  AssessmentQuestion,
  AssessmentResult,
  Competency,
  CompetencyStatus,
  EvidenceDimension,
  KnowledgeGap,
  LearnerProgressRecord,
  LearningPath,
  NextActivityRecommendation,
  QuestionEvaluation,
  ReviewSchedule,
} from '../../shared/types';
import { classifyScheduleStatus } from './retention';

export const STATUS_RANK: Record<CompetencyStatus, number> = {
  not_started: 0,
  attempted: 1,
  introduced: 2,
  practising: 3,
  demonstrated_with_guidance: 4,
  demonstrated_with_assistance: 4,
  demonstrated_independently: 5,
  demonstrated_repeatedly: 6,
  mastered: 7,
};

export const COMPETENCY_LABELS: Record<CompetencyStatus, string> = {
  not_started: 'Not started',
  attempted: 'Attempted',
  introduced: 'Introduced',
  practising: 'Practising',
  demonstrated_with_guidance: 'Demonstrated with guidance',
  demonstrated_with_assistance: 'Demonstrated with assistance',
  demonstrated_independently: 'Demonstrated independently',
  demonstrated_repeatedly: 'Demonstrated repeatedly',
  mastered: 'Mastered',
};

export const EVIDENCE_DIMENSION_LABELS: Record<EvidenceDimension, string> = {
  conceptual_understanding: 'Conceptual understanding',
  practical_implementation: 'Practical implementation',
  independent_problem_solving: 'Independent problem-solving',
  explanation_reasoning: 'Explanation & reasoning',
  knowledge_retention: 'Knowledge retention',
  transfer_unfamiliar: 'Transfer to unfamiliar scenarios',
};

export function createDefaultDimensionScores(
  initialScore = 0
): Record<EvidenceDimension, number> {
  return {
    conceptual_understanding: initialScore,
    practical_implementation: initialScore,
    independent_problem_solving: initialScore,
    explanation_reasoning: initialScore,
    knowledge_retention: initialScore,
    transfer_unfamiliar: initialScore,
  };
}

/**
 * Computes deterministic completion progress for a learning path strictly from
 * recorded progress records (lessons completed) and verified assessment results.
 * Never fabricates or inflates progress.
 */
export function calculatePathProgress(
  path: LearningPath,
  progressRecords: LearnerProgressRecord[],
  assessmentResults: AssessmentResult[]
): {
  completedLessons: number;
  totalLessons: number;
  lessonPercent: number;
  passedAssessments: number;
  totalModules: number;
  overallPercent: number;
} {
  const allLessons = path.milestones.flatMap((m) =>
    m.modules.flatMap((mod) => mod.lessons)
  );
  const totalLessons = allLessons.length;
  const completedSet = new Set(
    progressRecords
      .filter((r) => r.learningPathId === path.id && r.completed)
      .map((r) => r.lessonId)
  );
  const completedLessons = allLessons.filter((l) => completedSet.has(l.id)).length;
  const lessonPercent =
    totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;

  const allModules = path.milestones.flatMap((m) => m.modules);
  const totalModules = allModules.length;
  const passedModuleIds = new Set(
    assessmentResults
      .filter((res) => res.learningPathId === path.id && res.passed)
      .map((res) => res.moduleId)
  );
  const passedAssessments = allModules.filter((m) =>
    passedModuleIds.has(m.id)
  ).length;

  // Overall competence-weighted progress: 50% lesson study + 50% verified module assessments
  const assessmentPercent =
    totalModules > 0 ? Math.round((passedAssessments / totalModules) * 100) : 0;
  const overallPercent = Math.round(lessonPercent * 0.5 + assessmentPercent * 0.5);

  return {
    completedLessons,
    totalLessons,
    lessonPercent,
    passedAssessments,
    totalModules,
    overallPercent,
  };
}

/**
 * Deterministic grading for objective questions (multiple_choice, multiple_select).
 * Returns null for open-ended questions requiring rubric evaluation.
 */
export function gradeDeterministicQuestion(
  question: AssessmentQuestion,
  userAnswer: string | string[] | undefined
): QuestionEvaluation | null {
  if (question.type === 'multiple_choice') {
    const selected = Array.isArray(userAnswer) ? userAnswer[0] : userAnswer;
    const expected = question.correctOptionIds?.[0];
    if (!expected) return null;
    const isCorrect = Boolean(selected && selected === expected);
    return {
      questionId: question.id,
      earnedPoints: isCorrect ? question.maxPoints : 0,
      maxPoints: question.maxPoints,
      isCorrect,
      verificationMethod: 'deterministic',
      feedback: isCorrect
        ? 'Verified exact match against expected architectural/technical answer.'
        : `Incorrect selection. Expected criteria: ${question.expectedCriteria.join('; ')}`,
      remediationTopic: isCorrect ? undefined : question.expectedCriteria[0],
    };
  }

  if (question.type === 'multiple_select') {
    const selectedSet = new Set(
      Array.isArray(userAnswer) ? userAnswer : userAnswer ? [userAnswer] : []
    );
    const expectedSet = new Set(question.correctOptionIds ?? []);
    if (expectedSet.size === 0) return null;

    let truePositives = 0;
    let falsePositives = 0;
    for (const id of selectedSet) {
      if (expectedSet.has(id)) truePositives++;
      else falsePositives++;
    }
    const rawRatio = Math.max(
      0,
      (truePositives - falsePositives) / expectedSet.size
    );
    const earnedPoints = Math.round(rawRatio * question.maxPoints);
    const isCorrect =
      truePositives === expectedSet.size && falsePositives === 0;

    return {
      questionId: question.id,
      earnedPoints,
      maxPoints: question.maxPoints,
      isCorrect,
      verificationMethod: 'deterministic',
      feedback: isCorrect
        ? 'All required conditions selected accurately with no false positives.'
        : `Selected ${truePositives}/${expectedSet.size} required options (${falsePositives} incorrect). Review: ${question.expectedCriteria.join('; ')}`,
      remediationTopic: isCorrect ? undefined : question.expectedCriteria[0],
    };
  }

  return null;
}

/**
 * Legacy-compatible single-step status helper.
 * Lesson completion alone only reaches `introduced` — never `mastered`.
 * Objective-only assessments cap at `demonstrated_independently`.
 */
export function computeNextCompetencyStatus(
  currentStatus: CompetencyStatus,
  evidence: {
    sourceType: 'lesson_completed' | 'exercise' | 'assessment' | 'project';
    score: number;
    assisted: boolean;
    passed: boolean;
    evidenceScope?: 'objective_only' | 'mixed_or_practical';
  }
): CompetencyStatus {
  let candidate: CompetencyStatus = currentStatus;

  if (evidence.sourceType === 'lesson_completed') {
    candidate = 'introduced';
  } else if (evidence.sourceType === 'exercise') {
    candidate = evidence.assisted
      ? 'practising'
      : evidence.passed
        ? 'demonstrated_independently'
        : 'practising';
  } else if (evidence.sourceType === 'assessment') {
    if (!evidence.passed) {
      candidate = 'practising';
    } else if (evidence.assisted) {
      candidate = 'demonstrated_with_assistance';
    } else if (
      evidence.score >= 90 &&
      evidence.evidenceScope !== 'objective_only'
    ) {
      candidate = 'mastered';
    } else {
      candidate = 'demonstrated_independently';
    }
  } else if (evidence.sourceType === 'project') {
    if (evidence.passed && !evidence.assisted) {
      candidate = 'mastered';
    } else if (evidence.passed) {
      candidate = 'demonstrated_with_assistance';
    } else {
      candidate = 'practising';
    }
  }

  return STATUS_RANK[candidate] > STATUS_RANK[currentStatus]
    ? candidate
    : currentStatus;
}

export interface CompetencyTransitionInput {
  sourceType:
    | 'lesson_completed'
    | 'exercise'
    | 'assessment'
    | 'project'
    | 'retention_review'
    | 'practical_lab';
  score: number; // 0..100
  assisted: boolean;
  passed: boolean;
  evidenceScope?: 'objective_only' | 'mixed_or_practical';
  dimensions?: Partial<Record<EvidenceDimension, number>>;
}

export interface CompetencyTransitionDecision {
  previousStatus: CompetencyStatus;
  newStatus: CompetencyStatus;
  confidenceScore: number;
  dimensionScores: Record<EvidenceDimension, number>;
  independentDemonstrationsCount: number;
  retentionFailureStreak: number;
  decisionReason: string;
  flagKnowledgeGap: boolean;
}

/**
 * Deterministic, multi-dimensional competency progression AND demotion engine.
 * - Tracks separate evidence dimensions instead of collapsing everything into one number.
 * - Distinguishes attempted, assisted/guided completion, independent, repeated, and mastered.
 * - Objective-only MC/MS checks cannot establish mastery.
 * - Assisted completions never promote to independent/repeated/mastered.
 * - Repeated retention failures deterministically demote mastery and trigger remediation.
 */
export function evaluateCompetencyTransition(
  competency: Competency,
  evidence: CompetencyTransitionInput
): CompetencyTransitionDecision {
  const previousStatus = competency.status;
  const prevScores: Record<EvidenceDimension, number> = {
    ...createDefaultDimensionScores(
      competency.confidenceScore > 0 ? Math.round(competency.confidenceScore * 0.7) : 0
    ),
    ...(competency.dimensionScores ?? {}),
  };

  let indepCount = competency.independentDemonstrationsCount ?? 0;
  let failureStreak = competency.retentionFailureStreak ?? 0;
  let newStatus: CompetencyStatus = previousStatus;
  let flagKnowledgeGap = false;
  let decisionReason = '';

  const clampedScore = Math.max(0, Math.min(100, Math.round(evidence.score)));

  // Blend observed dimensions deterministically
  const blend = (prev: number, next: number | undefined, weight = 0.6) => {
    if (typeof next !== 'number' || !Number.isFinite(next)) return prev;
    if (prev === 0) return Math.round(next);
    return Math.round(prev * (1 - weight) + next * weight);
  };

  const nextScores: Record<EvidenceDimension, number> = {
    conceptual_understanding: blend(
      prevScores.conceptual_understanding,
      evidence.dimensions?.conceptual_understanding ??
        (evidence.sourceType === 'lesson_completed'
          ? Math.max(prevScores.conceptual_understanding, 40)
          : evidence.sourceType === 'assessment' || evidence.sourceType === 'retention_review'
            ? clampedScore
            : undefined)
    ),
    practical_implementation: blend(
      prevScores.practical_implementation,
      evidence.dimensions?.practical_implementation ??
        (evidence.sourceType === 'practical_lab' ||
        evidence.sourceType === 'project' ||
        (evidence.sourceType === 'assessment' &&
          evidence.evidenceScope === 'mixed_or_practical')
          ? clampedScore
          : undefined)
    ),
    independent_problem_solving: blend(
      prevScores.independent_problem_solving,
      evidence.dimensions?.independent_problem_solving ??
        (evidence.sourceType === 'lesson_completed'
          ? undefined
          : evidence.assisted
            ? Math.min(60, clampedScore)
            : clampedScore)
    ),
    explanation_reasoning: blend(
      prevScores.explanation_reasoning,
      evidence.dimensions?.explanation_reasoning ??
        (evidence.sourceType === 'assessment' || evidence.sourceType === 'retention_review'
          ? clampedScore
          : undefined)
    ),
    knowledge_retention: blend(
      prevScores.knowledge_retention,
      evidence.dimensions?.knowledge_retention ??
        (evidence.sourceType === 'retention_review'
          ? clampedScore
          : evidence.sourceType === 'assessment' && evidence.passed
            ? Math.max(prevScores.knowledge_retention, Math.round(clampedScore * 0.85))
            : undefined),
      evidence.sourceType === 'retention_review' ? 0.75 : 0.45
    ),
    transfer_unfamiliar: blend(
      prevScores.transfer_unfamiliar,
      evidence.dimensions?.transfer_unfamiliar ??
        ((evidence.sourceType === 'retention_review' ||
          evidence.sourceType === 'project' ||
          evidence.sourceType === 'practical_lab') &&
        !evidence.assisted
          ? clampedScore
          : undefined)
    ),
  };

  if (evidence.sourceType === 'lesson_completed') {
    if (STATUS_RANK[previousStatus] < STATUS_RANK.introduced) {
      newStatus = 'introduced';
      decisionReason =
        'Lesson marked studied: promoted to Introduced (passive reading never grants practical mastery).';
    } else {
      decisionReason = `Lesson studied while already at ${COMPETENCY_LABELS[previousStatus]}; status preserved.`;
    }
  } else if (evidence.sourceType === 'retention_review') {
    if (!evidence.passed) {
      failureStreak += 1;
      nextScores.knowledge_retention = Math.max(
        0,
        Math.min(nextScores.knowledge_retention, clampedScore)
      );
      if (failureStreak >= 2) {
        newStatus =
          STATUS_RANK[previousStatus] >= STATUS_RANK.practising
            ? 'practising'
            : previousStatus === 'not_started'
              ? 'attempted'
              : previousStatus;
        flagKnowledgeGap = true;
        decisionReason = `Demoted from ${COMPETENCY_LABELS[previousStatus]} to ${COMPETENCY_LABELS[newStatus]} after ${failureStreak} consecutive retention failures (score ${clampedScore}%).`;
      } else if (previousStatus === 'mastered') {
        newStatus = 'demonstrated_repeatedly';
        flagKnowledgeGap = true;
        decisionReason = `Mastery demoted to Demonstrated repeatedly due to retention failure (${clampedScore}%, failure #${failureStreak}).`;
      } else if (previousStatus === 'demonstrated_repeatedly') {
        newStatus = 'demonstrated_independently';
        flagKnowledgeGap = true;
        decisionReason = `Demoted to Demonstrated independently due to retention failure (${clampedScore}%, failure #${failureStreak}).`;
      } else if (previousStatus === 'demonstrated_independently') {
        newStatus = 'practising';
        flagKnowledgeGap = true;
        decisionReason = `Demoted to Practising after failing retention check (${clampedScore}%).`;
      } else {
        newStatus = previousStatus === 'not_started' ? 'attempted' : previousStatus;
        decisionReason = `Retention check failed (${clampedScore}%); remains ${COMPETENCY_LABELS[newStatus]} with remediation scheduled.`;
      }
    } else if (evidence.assisted) {
      failureStreak = 0;
      const candidate: CompetencyStatus = 'demonstrated_with_assistance';
      newStatus =
        STATUS_RANK[candidate] > STATUS_RANK[previousStatus]
          ? candidate
          : previousStatus;
      decisionReason = `Retention check passed with assistance (${clampedScore}%); assisted recall does not advance to independent mastery.`;
    } else {
      failureStreak = 0;
      indepCount += 1;
      const objectiveOnly = evidence.evidenceScope === 'objective_only';

      if (objectiveOnly) {
        newStatus =
          STATUS_RANK.demonstrated_independently > STATUS_RANK[previousStatus]
            ? 'demonstrated_independently'
            : previousStatus;
        decisionReason = `Objective-only retention review passed (${clampedScore}%): capped at ${COMPETENCY_LABELS[newStatus]} (applied/open-ended retention required for Repeated/Mastery promotion).`;
      } else if (
        indepCount >= 2 &&
        clampedScore >= 85 &&
        nextScores.practical_implementation >= 70 &&
        nextScores.conceptual_understanding >= 75
      ) {
        newStatus = 'mastered';
        decisionReason = `Verified independent retention (${clampedScore}%) across ${indepCount} independent demonstrations with practical & conceptual alignment -> Mastered.`;
      } else if (indepCount >= 2 && clampedScore >= 75) {
        newStatus =
          STATUS_RANK.demonstrated_repeatedly > STATUS_RANK[previousStatus]
            ? 'demonstrated_repeatedly'
            : previousStatus;
        decisionReason = `Independent retention verified (${clampedScore}%, demonstration #${indepCount}) -> ${COMPETENCY_LABELS[newStatus]}.`;
      } else {
        newStatus =
          STATUS_RANK.demonstrated_independently > STATUS_RANK[previousStatus]
            ? 'demonstrated_independently'
            : previousStatus;
        decisionReason = `Independent retention check passed (${clampedScore}%) -> ${COMPETENCY_LABELS[newStatus]}.`;
      }
    }
  } else {
    // Assessment, practical_lab, exercise, or project
    if (!evidence.passed) {
      if (previousStatus === 'not_started') {
        newStatus = 'attempted';
      } else if (STATUS_RANK[previousStatus] < STATUS_RANK.practising) {
        newStatus = 'practising';
      } else {
        newStatus = previousStatus;
      }
      decisionReason = `Unverified/failed ${evidence.sourceType} (${clampedScore}%): recorded at ${COMPETENCY_LABELS[newStatus]} without promotion.`;
    } else if (evidence.assisted) {
      const candidate: CompetencyStatus =
        evidence.sourceType === 'exercise' || evidence.sourceType === 'practical_lab'
          ? 'demonstrated_with_guidance'
          : 'demonstrated_with_assistance';
      newStatus =
        STATUS_RANK[candidate] > STATUS_RANK[previousStatus]
          ? candidate
          : previousStatus;
      decisionReason = `Passed ${evidence.sourceType} (${clampedScore}%) with assistance -> ${COMPETENCY_LABELS[newStatus]} (capped below independent mastery).`;
    } else {
      failureStreak = 0;
      indepCount += 1;
      const objectiveOnly = evidence.evidenceScope === 'objective_only';

      if (objectiveOnly) {
        newStatus =
          STATUS_RANK.demonstrated_independently > STATUS_RANK[previousStatus]
            ? 'demonstrated_independently'
            : previousStatus;
        decisionReason = `Objective-only assessment passed (${clampedScore}%): capped at ${COMPETENCY_LABELS[newStatus]} (practical/open-ended verification required for Mastery).`;
      } else if (
        clampedScore >= 90 &&
        (indepCount >= 2 || evidence.sourceType === 'project')
      ) {
        newStatus = 'mastered';
        decisionReason = `High-scoring independent ${evidence.sourceType} (${clampedScore}%, ${indepCount} independent demonstrations) -> Mastered.`;
      } else if (indepCount >= 2 && clampedScore >= 75) {
        newStatus =
          STATUS_RANK.demonstrated_repeatedly > STATUS_RANK[previousStatus]
            ? 'demonstrated_repeatedly'
            : previousStatus;
        decisionReason = `Repeated independent ${evidence.sourceType} verification (${clampedScore}%, #${indepCount}) -> ${COMPETENCY_LABELS[newStatus]}.`;
      } else {
        newStatus =
          STATUS_RANK.demonstrated_independently > STATUS_RANK[previousStatus]
            ? 'demonstrated_independently'
            : previousStatus;
        decisionReason = `Independent ${evidence.sourceType} passed (${clampedScore}%) -> ${COMPETENCY_LABELS[newStatus]}.`;
      }
    }
  }

  // Compute explainable weighted confidence score from recorded dimensions
  const activeDims = Object.values(nextScores).filter((v) => v > 0);
  const dimAverage =
    activeDims.length > 0
      ? Math.round(activeDims.reduce((s, v) => s + v, 0) / activeDims.length)
      : 0;

  let confidenceScore = competency.confidenceScore;
  if (evidence.sourceType === 'lesson_completed') {
    confidenceScore = Math.max(competency.confidenceScore, 30);
  } else if (evidence.sourceType === 'retention_review' && !evidence.passed) {
    confidenceScore = Math.max(
      15,
      Math.min(competency.confidenceScore, Math.round((competency.confidenceScore + clampedScore) / 2))
    );
  } else {
    confidenceScore = Math.max(
      dimAverage,
      evidence.assisted ? Math.min(78, clampedScore) : clampedScore
    );
  }

  return {
    previousStatus,
    newStatus,
    confidenceScore: Math.max(0, Math.min(100, confidenceScore)),
    dimensionScores: nextScores,
    independentDemonstrationsCount: indepCount,
    retentionFailureStreak: failureStreak,
    decisionReason,
    flagKnowledgeGap,
  };
}

/**
 * Normalizes and validates individual AI-graded question evaluation against
 * deterministic bounds (empty responses score 0; `isCorrect` requires >= 70% pts).
 */
export function reconcileQuestionEvaluation(params: {
  question: AssessmentQuestion;
  answerText: string;
  aiEarnedPoints?: number;
  aiIsCorrect?: boolean;
  aiFeedback?: string;
  aiRemediationTopic?: string;
}): QuestionEvaluation {
  const { question, answerText } = params;
  const trimmed = answerText.trim();

  if (!trimmed) {
    return {
      questionId: question.id,
      earnedPoints: 0,
      maxPoints: question.maxPoints,
      isCorrect: false,
      verificationMethod: 'ai_rubric',
      feedback: `No response submitted. Expected criteria: ${question.expectedCriteria.join('; ')}`,
      remediationTopic: question.expectedCriteria[0] || question.prompt.slice(0, 60),
    };
  }

  const earnedPoints = Math.max(
    0,
    Math.min(question.maxPoints, Math.round(params.aiEarnedPoints ?? 0))
  );
  const meetsThreshold = earnedPoints >= Math.ceil(question.maxPoints * 0.7);
  const isCorrect = Boolean(params.aiIsCorrect) && meetsThreshold;

  return {
    questionId: question.id,
    earnedPoints,
    maxPoints: question.maxPoints,
    isCorrect,
    verificationMethod: 'ai_rubric',
    feedback:
      params.aiFeedback?.trim() ||
      (isCorrect
        ? 'Meets expected engineering criteria.'
        : `Incomplete or inaccurate response. Expected criteria: ${question.expectedCriteria.join('; ')}`),
    remediationTopic: isCorrect
      ? undefined
      : params.aiRemediationTopic?.trim() || question.expectedCriteria[0],
  };
}

/**
 * Reconciles AI holistic sub-scores (conceptual, practical, clarity) with the
 * actual earned overall percentage so inflated rubric sub-scores cannot mask
 * failed deterministic questions or weak overall performance.
 */
export function reconcileAssessmentSubscores(params: {
  overallPercent: number;
  rawConceptual: number;
  rawPractical: number;
  rawClarity: number;
  hasBlankOpenEnded: boolean;
}): {
  conceptualUnderstandingScore: number;
  practicalImplementationScore: number;
  explanationClarityScore: number;
} {
  const cap = params.hasBlankOpenEnded
    ? Math.min(100, params.overallPercent + 5)
    : Math.min(100, params.overallPercent + 15);
  const clamp = (val: number) =>
    Math.max(0, Math.min(cap, Math.round(Number.isFinite(val) ? val : 0)));

  return {
    conceptualUnderstandingScore: clamp(params.rawConceptual),
    practicalImplementationScore: clamp(params.rawPractical),
    explanationClarityScore: clamp(params.rawClarity),
  };
}

/**
 * Generates deterministic, evidence-backed next learning activity recommendations.
 */
export function buildRecommendations(params: {
  learningPaths: LearningPath[];
  progressRecords: LearnerProgressRecord[];
  assessmentResults: AssessmentResult[];
  knowledgeGaps: KnowledgeGap[];
  competencies: Competency[];
  reviewSchedules?: ReviewSchedule[];
  nowIso?: string;
}): NextActivityRecommendation[] {
  const recommendations: NextActivityRecommendation[] = [];
  const nowIso = params.nowIso ?? new Date().toISOString();

  // 1. Prioritize overdue/due spaced repetition checks
  const schedules = params.reviewSchedules ?? [];
  const dueReviews = schedules
    .filter((s) => {
      const st = classifyScheduleStatus(s, nowIso);
      return st === 'overdue' || st === 'due';
    })
    .sort((a, b) => a.nextDueAt.localeCompare(b.nextDueAt));

  for (const rev of dueReviews.slice(0, 2)) {
    const status = classifyScheduleStatus(rev, nowIso);
    recommendations.push({
      id: `rec-rev-${rev.id}`,
      type: 'retention_review',
      title: `Retention Check: ${rev.competencyTitle}`,
      reason: `${status === 'overdue' ? 'Overdue' : 'Due soon'} · ${rev.preferredFormat === 'applied_scenario' ? 'Applied scenario recall' : 'Quick recall check'} (${rev.competencyCode})`,
      priority: status === 'overdue' ? 'high' : 'normal',
      learningPathId: rev.learningPathId,
      moduleId: rev.moduleId,
      scheduleId: rev.id,
      competencyId: rev.competencyId,
    });
  }

  // 2. Prioritize unresolved high/medium knowledge gaps
  const openGaps = params.knowledgeGaps.filter((g) => !g.resolved);
  for (const gap of openGaps.slice(0, 2)) {
    recommendations.push({
      id: `rec-gap-${gap.id}`,
      type: 'remediation',
      title: `Address Gap: ${gap.topic}`,
      reason: gap.recommendedAction,
      priority: gap.severity === 'high' ? 'high' : 'normal',
      learningPathId: gap.learningPathId,
    });
  }

  const completedLessonIds = new Set(
    params.progressRecords.filter((p) => p.completed).map((p) => p.lessonId)
  );
  const passedModuleIds = new Set(
    params.assessmentResults.filter((r) => r.passed).map((r) => r.moduleId)
  );

  // 3. For active paths, find next unstudied lesson or unverified module assessment
  const activePaths = params.learningPaths.filter((p) => p.status === 'active');
  for (const path of activePaths) {
    let foundNextForPath = false;
    for (const milestone of path.milestones) {
      if (foundNextForPath) break;
      for (const mod of milestone.modules) {
        const nextLesson = mod.lessons.find(
          (l) => !completedLessonIds.has(l.id)
        );
        if (nextLesson) {
          recommendations.push({
            id: `rec-lesson-${nextLesson.id}`,
            type: 'lesson',
            title: `Study: ${nextLesson.title}`,
            reason: `Next lesson in ${milestone.title} · ${mod.title} (${nextLesson.estimatedMinutes} min)`,
            priority: 'high',
            learningPathId: path.id,
            moduleId: mod.id,
            lessonId: nextLesson.id,
          });
          foundNextForPath = true;
          break;
        }
        if (!passedModuleIds.has(mod.id)) {
          recommendations.push({
            id: `rec-assess-${mod.id}`,
            type: 'assessment',
            title: `Verify Mastery: ${mod.title}`,
            reason:
              'All module lessons studied. Complete the knowledge assessment to demonstrate competence.',
            priority: 'high',
            learningPathId: path.id,
            moduleId: mod.id,
          });
          foundNextForPath = true;
          break;
        }
      }
    }
  }

  // 4. Fallback spaced-repetition cue if no review schedule exists yet
  if (dueReviews.length === 0) {
    const unmastered = params.competencies.filter(
      (c) => c.status === 'introduced' || c.status === 'practising'
    );
    if (unmastered.length > 0 && recommendations.length < 4) {
      const target = unmastered[0];
      recommendations.push({
        id: `rec-retention-${target.id}`,
        type: 'retention_review',
        title: `Practice Competency: ${target.title}`,
        reason: `Currently "${COMPETENCY_LABELS[target.status]}" — run a retention review or assessment to advance to independent demonstration.`,
        priority: 'normal',
        learningPathId: target.learningPathId,
        competencyId: target.id,
      });
    }
  }

  return recommendations.slice(0, 6);
}

/**
 * Validates that a learning path goal prompt is meaningful before hitting Gemini.
 */
export function validateGoalPrompt(input: string): {
  valid: boolean;
  error?: string;
} {
  const trimmed = input.trim();
  if (!trimmed) {
    return { valid: false, error: 'Please enter a subject or learning goal.' };
  }
  if (trimmed.length < 8) {
    return {
      valid: false,
      error:
        'Describe your goal in a bit more detail (at least 8 characters) so the diagnostic can tailor your path.',
    };
  }
  return { valid: true };
}

/**
 * Clamps AI-estimated instructional durations to realistic, bounded minute ranges.
 */
export function clampEstimatedMinutes(
  rawMinutes: number | undefined,
  min: number,
  max: number,
  fallback: number
): number {
  if (typeof rawMinutes !== 'number' || !Number.isFinite(rawMinutes) || rawMinutes <= 0) {
    return fallback;
  }
  return Math.max(min, Math.min(max, Math.round(rawMinutes)));
}

// ============================================================================
// Phase 4.0A — Deterministic Proficiency Ordering & Compatibility Helpers
// (Additive only; legacy STATUS_RANK and evaluateCompetencyTransition untouched)
// ============================================================================

import type {
  EvidenceMaturityLevel,
  KnowledgeNode,
  ProficiencyLevel,
  TransferStatus,
} from '../../shared/types';

export const PROFICIENCY_RANK: Readonly<Record<ProficiencyLevel, number>> = {
  not_started: 0,
  attempted: 1,
  introduced: 2,
  practising: 3,
  demonstrated_with_guidance: 4,
  demonstrated_with_assistance: 5,
  demonstrated_independently: 6,
  demonstrated_repeatedly: 7,
  mastered: 8,
};

export function getProficiencyRank(level: ProficiencyLevel): number {
  return PROFICIENCY_RANK[level];
}

export function compareProficiency(a: ProficiencyLevel, b: ProficiencyLevel): number {
  return getProficiencyRank(a) - getProficiencyRank(b);
}

export function meetsProficiencyThreshold(
  current: ProficiencyLevel,
  required: ProficiencyLevel
): boolean {
  return getProficiencyRank(current) >= getProficiencyRank(required);
}

/**
 * Projects Phase 4.0A orthogonal KnowledgeNode axes back onto the legacy
 * CompetencyStatus union without altering or overloading CompetencyStatus semantics.
 */
export function deriveLegacyCompetencyStatus(params: {
  proficiency: ProficiencyLevel;
  evidenceMaturity: EvidenceMaturityLevel;
  transferStatus: TransferStatus;
  retentionFailureStreak: number;
}): CompetencyStatus {
  const rank = getProficiencyRank(params.proficiency);

  if (rank <= getProficiencyRank('not_started')) return 'not_started';
  if (rank === getProficiencyRank('attempted')) return 'attempted';
  if (rank === getProficiencyRank('introduced')) return 'introduced';
  if (rank === getProficiencyRank('practising')) return 'practising';
  if (rank === getProficiencyRank('demonstrated_with_guidance')) {
    return 'demonstrated_with_guidance';
  }
  if (rank === getProficiencyRank('demonstrated_with_assistance')) {
    return 'demonstrated_with_assistance';
  }

  if (params.retentionFailureStreak >= 2) {
    return 'practising';
  }

  if (
    rank >= getProficiencyRank('mastered') &&
    params.evidenceMaturity === 'repeatedly_demonstrated' &&
    params.transferStatus === 'transfer_established' &&
    params.retentionFailureStreak === 0
  ) {
    return 'mastered';
  }

  if (
    rank >= getProficiencyRank('demonstrated_repeatedly') &&
    params.evidenceMaturity === 'repeatedly_demonstrated' &&
    params.retentionFailureStreak === 0
  ) {
    return 'demonstrated_repeatedly';
  }

  return 'demonstrated_independently';
}

export function mapCompetencyToInitialKnowledgeNode(
  comp: Competency
): KnowledgeNode {
  const proficiency: ProficiencyLevel = comp.status;
  const rank = getProficiencyRank(proficiency);
  const evidenceMaturity: EvidenceMaturityLevel =
    rank >= getProficiencyRank('demonstrated_repeatedly')
      ? 'repeatedly_demonstrated'
      : rank >= getProficiencyRank('demonstrated_independently')
        ? 'single_demonstration'
        : 'insufficient_evidence';

  return {
    competencyId: comp.id,
    learningPathId: comp.learningPathId,
    code: comp.code,
    title: comp.title,
    proficiency,
    evidenceMaturity,
    transferStatus: 'not_tested',
    confidenceScore: comp.confidenceScore,
    freshnessScale: comp.confidenceScore > 0 ? 1 : 0,
    retentionFailureStreak: comp.retentionFailureStreak ?? 0,
    distinctRichUnaidedSessions:
      evidenceMaturity === 'repeatedly_demonstrated'
        ? 2
        : evidenceMaturity === 'single_demonstration'
          ? 1
          : 0,
    activeMisconceptionIds: [],
    hasVerifiedRichUnaidedPass:
      rank >= getProficiencyRank('demonstrated_independently'),
    appliedConfidenceCap:
      rank >= getProficiencyRank('demonstrated_independently') ? 100 : 65,
    lastEvaluatedAt: comp.lastEvaluatedAt,
    legacyStatusProjection: comp.status,
  };
}

