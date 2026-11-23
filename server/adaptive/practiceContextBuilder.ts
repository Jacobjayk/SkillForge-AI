import type {
  AdaptivePracticeContext,
  PracticeDifficulty,
  PracticeExerciseFormat,
  PracticeSession,
  WorkspaceSnapshot,
} from '../../shared/types';
import {
  AdaptiveContextError,
  buildAdaptiveLearnerContext,
} from './learnerContextBuilder';

const MAX_RECENT_PRACTICE_ATTEMPTS = 8;
const MAX_RECENT_FINGERPRINTS = 12;
const MAX_RECENT_FORMATS = 6;

export interface BuildAdaptivePracticeContextInput {
  userId?: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  nowIso?: string;
  practiceSessions?: PracticeSession[];
}

/**
 * Builds a bounded, authoritative AdaptivePracticeContext from the learner's
 * persisted workspace snapshot and practice session history.
 *
 * Strictly reuses Phase 4.1 `buildAdaptiveLearnerContext` for user/path/module/lesson/
 * competency ownership validation, prerequisite health, misconceptions, and provenance.
 */
export function buildAdaptivePracticeContext(
  snapshot: WorkspaceSnapshot,
  input: BuildAdaptivePracticeContextInput
): AdaptivePracticeContext {
  if (input.userId && input.userId !== snapshot.user.id) {
    throw new AdaptiveContextError(
      'Authenticated learner does not match workspace snapshot owner.',
      403,
      'USER_OWNERSHIP_MISMATCH'
    );
  }

  const baseContext = buildAdaptiveLearnerContext({
    snapshot,
    learningPathId: input.learningPathId,
    moduleId: input.moduleId,
    lessonId: input.lessonId,
    competencyId: input.competencyId,
    nowIso: input.nowIso,
  });
  const targetCompId = baseContext.targetCompetency.id;

  // Gather practice sessions scoped strictly to this user, learning path, and competency
  const rawSessions: Array<{
    userId: string;
    learningPathId: string;
    competencyId: string;
    attempts: PracticeSession['attempts'];
    recentFingerprints?: string[];
  }> = input.practiceSessions ?? snapshot.practiceSessions ?? [];

  const scopedSessions = rawSessions.filter(
    (s) =>
      s.userId === baseContext.userId &&
      s.learningPathId === baseContext.learningPathId &&
      s.competencyId === targetCompId
  );

  const allAttempts = scopedSessions
    .flatMap((s) => s.attempts ?? [])
    .filter((a) => a.targetCompetencyId === targetCompId || true)
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));

  const recentPracticeAttempts = allAttempts
    .slice(0, MAX_RECENT_PRACTICE_ATTEMPTS)
    .map((a) => ({
      attemptId: a.id,
      exerciseId: a.exerciseId,
      mode: a.mode,
      difficulty: a.difficulty,
      format: a.format,
      outcome: a.evaluation.outcome,
      scorePercent: a.evaluation.scorePercent,
      assistanceLevel: a.assistanceLevel,
      patternFingerprint: a.patternFingerprint,
      submittedAt: a.submittedAt,
    }));

  // Consecutive practice failures & independent passes (newest-first)
  let consecutivePracticeFailures = 0;
  for (const att of recentPracticeAttempts) {
    if (att.outcome === 'ambiguous') continue;
    if (att.outcome === 'incorrect' || att.scorePercent < 65) {
      consecutivePracticeFailures += 1;
    } else {
      break;
    }
  }

  let consecutiveIndependentPasses = 0;
  for (const att of recentPracticeAttempts) {
    if (att.outcome === 'ambiguous') continue;
    if (
      att.outcome === 'correct' &&
      att.scorePercent >= 75 &&
      att.assistanceLevel === 'independent'
    ) {
      consecutiveIndependentPasses += 1;
    } else {
      break;
    }
  }

  // Recent assessment summary for this learning path & module
  const scopedAssessments = (snapshot.assessmentResults ?? [])
    .filter(
      (r) =>
        r.userId === baseContext.userId &&
        r.learningPathId === baseContext.learningPathId &&
        r.moduleId === baseContext.moduleId
    )
    .sort((a, b) => b.evaluatedAt.localeCompare(a.evaluatedAt));

  const latestAssessment = scopedAssessments[0] ?? null;

  // Prior assistance summary combining Phase 4.2 tutoring & Phase 4.3 practice
  const scopedTutoring = (snapshot.tutoringSessions ?? []).filter(
    (s) =>
      s.userId === baseContext.userId &&
      s.learningPathId === baseContext.learningPathId &&
      s.competencyId === targetCompId
  );

  const tutoringSubstantialCount = scopedTutoring.filter(
    (s) => s.substantialAssistanceUsed || s.maxHintLevelReached >= 3
  ).length;

  const practiceAssistedCount = recentPracticeAttempts.filter(
    (a) =>
      a.assistanceLevel === 'small_hint' ||
      a.assistanceLevel === 'substantial_assistance'
  ).length;

  const practiceWorkedSolutionCount = recentPracticeAttempts.filter(
    (a) => a.assistanceLevel === 'worked_solution'
  ).length;

  const recentIndependentPassCount = recentPracticeAttempts.filter(
    (a) =>
      a.assistanceLevel === 'independent' &&
      a.outcome === 'correct' &&
      a.scorePercent >= 75
  ).length;

  const lastDifficulty: PracticeDifficulty | null =
    recentPracticeAttempts[0]?.difficulty ?? null;

  const recentFormats: PracticeExerciseFormat[] = [];
  for (const att of recentPracticeAttempts) {
    if (recentFormats.length >= MAX_RECENT_FORMATS) break;
    recentFormats.push(att.format);
  }

  const fingerprintSet = new Set<string>();
  for (const att of recentPracticeAttempts) {
    if (att.patternFingerprint) {
      fingerprintSet.add(att.patternFingerprint);
    }
  }
  for (const sess of scopedSessions) {
    for (const fp of sess.recentFingerprints ?? []) {
      if (fp) fingerprintSet.add(fp);
    }
  }
  const recentPatternFingerprints = [...fingerprintSet].slice(
    0,
    MAX_RECENT_FINGERPRINTS
  );

  return {
    baseContext,
    recentPracticeAttempts,
    recentAssessmentSummary: {
      totalAttempts: scopedAssessments.length,
      latestScorePercent: latestAssessment?.scorePercent ?? null,
      latestPassed: latestAssessment?.passed ?? null,
      latestEvaluatedAt: latestAssessment?.evaluatedAt ?? null,
    },
    priorAssistanceSummary: {
      tutoringSubstantialCount,
      practiceAssistedCount,
      practiceWorkedSolutionCount,
      recentIndependentPassCount,
    },
    consecutivePracticeFailures,
    consecutiveIndependentPasses,
    lastDifficulty,
    recentFormats,
    recentPatternFingerprints,
  };
}
