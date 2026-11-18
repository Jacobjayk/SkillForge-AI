import type {
  Competency,
  ReviewFormat,
  ReviewSchedule,
  ReviewScheduleStatus,
} from '../../shared/types';

const MS_PER_DAY = 86_400_000;

export function addDaysIso(baseIso: string, days: number): string {
  const baseMs = Date.parse(baseIso);
  const validBase = Number.isFinite(baseMs) ? baseMs : Date.now();
  return new Date(validBase + days * MS_PER_DAY).toISOString();
}

export function classifyScheduleStatus(
  schedule: Pick<ReviewSchedule, 'nextDueAt'>,
  nowIso = new Date().toISOString()
): ReviewScheduleStatus {
  const dueMs = Date.parse(schedule.nextDueAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(dueMs) || !Number.isFinite(nowMs)) return 'due';
  if (dueMs <= nowMs) return 'overdue';
  if (dueMs - nowMs <= MS_PER_DAY) return 'due';
  return 'scheduled';
}

export function computeElapsedDays(
  lastReviewedAt: string | null,
  nowIso = new Date().toISOString()
): number {
  if (!lastReviewedAt) return 0;
  const lastMs = Date.parse(lastReviewedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(lastMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, (nowMs - lastMs) / MS_PER_DAY);
}

/**
 * Deterministic SM-2-inspired spaced repetition scheduler.
 * Driven strictly by competency state, confidence, independent demonstrations,
 * retention failure history, score, assistance flag, and elapsed time — never
 * by LLM-invented dates.
 */
export function computeNextReviewSchedule(params: {
  schedule: ReviewSchedule;
  competency: Pick<
    Competency,
    'status' | 'confidenceScore' | 'independentDemonstrationsCount' | 'retentionFailureStreak'
  >;
  scorePercent: number;
  passed: boolean;
  assisted: boolean;
  nowIso?: string;
}): {
  nextSchedule: ReviewSchedule;
  decisionSummary: string;
} {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const { schedule, competency, scorePercent, passed, assisted } = params;
  const elapsedDays = computeElapsedDays(schedule.lastReviewedAt, nowIso);
  const indepCount = competency.independentDemonstrationsCount ?? 0;

  let nextIntervalDays = schedule.intervalDays;
  let nextEaseFactor = schedule.easeFactor;
  let nextRepetitions = schedule.repetitions;
  let nextFailures = schedule.retentionFailureCount;
  let nextFormat: ReviewFormat =
    schedule.preferredFormat === 'quick_recall'
      ? 'applied_scenario'
      : 'quick_recall';
  let decisionSummary = '';

  if (!passed) {
    nextRepetitions = 0;
    nextFailures += 1;
    nextIntervalDays = 1;
    nextEaseFactor = Math.max(1.3, Number((schedule.easeFactor - 0.25).toFixed(2)));
    nextFormat = 'applied_scenario';
    decisionSummary = `Retention check failed (${scorePercent}%). Resetting interval to 1 day and lowering ease factor to ${nextEaseFactor} (prior failures: ${nextFailures}).`;
  } else if (assisted) {
    nextIntervalDays = Math.max(
      2,
      Math.min(4, Math.round(Math.max(1, schedule.intervalDays) * 1.2))
    );
    nextEaseFactor = Math.max(1.3, Number((schedule.easeFactor - 0.05).toFixed(2)));
    nextFormat = 'applied_scenario';
    decisionSummary = `Passed with assistance (${scorePercent}%). Capping interval at ${nextIntervalDays} days until recalled independently.`;
  } else {
    const qualityBoost = scorePercent >= 90 ? 0.12 : scorePercent >= 80 ? 0.04 : -0.06;
    const failurePenalty = Math.min(0.25, schedule.retentionFailureCount * 0.05);
    const readinessBonus = indepCount >= 2 && competency.confidenceScore >= 85 ? 1.1 : 1.0;

    nextEaseFactor = Math.min(
      2.8,
      Math.max(1.3, Number((schedule.easeFactor + qualityBoost - failurePenalty * 0.2).toFixed(2)))
    );

    if (schedule.repetitions === 0) {
      nextIntervalDays = scorePercent >= 90 ? 4 : 3;
    } else if (schedule.repetitions === 1) {
      nextIntervalDays = scorePercent >= 88 ? 8 : 6;
    } else {
      const effectiveBase = Math.max(schedule.intervalDays, Math.min(elapsedDays, schedule.intervalDays * 1.5));
      nextIntervalDays = Math.round(
        effectiveBase * nextEaseFactor * readinessBonus * (1 - failurePenalty * 0.4)
      );
    }

    nextIntervalDays = Math.max(1, Math.min(90, nextIntervalDays));
    nextRepetitions = schedule.repetitions + 1;
    decisionSummary = `Independent retention pass (${scorePercent}%). Scheduled next review in ${nextIntervalDays} days (rep #${nextRepetitions}, ease ${nextEaseFactor}).`;
  }

  const nextDueAt = addDaysIso(nowIso, nextIntervalDays);

  return {
    nextSchedule: {
      ...schedule,
      intervalDays: nextIntervalDays,
      easeFactor: nextEaseFactor,
      repetitions: nextRepetitions,
      retentionFailureCount: nextFailures,
      lastReviewedAt: nowIso,
      nextDueAt,
      lastScore: scorePercent,
      preferredFormat: nextFormat,
      updatedAt: nowIso,
    },
    decisionSummary,
  };
}

/**
 * Ensures every competency that has progressed beyond `not_started` / `attempted`
 * has a deterministic review schedule.
 */
export function buildInitialScheduleForCompetency(params: {
  userId: string;
  competency: Competency;
  moduleId?: string;
  nowIso?: string;
}): ReviewSchedule {
  const nowIso = params.nowIso ?? new Date().toISOString();
  const c = params.competency;
  const initialInterval =
    c.status === 'mastered'
      ? 14
      : c.status === 'demonstrated_repeatedly'
        ? 7
        : c.status === 'demonstrated_independently'
          ? 4
          : 2;

  return {
    id: `revsched-${c.id}`,
    userId: params.userId,
    learningPathId: c.learningPathId,
    moduleId: params.moduleId,
    competencyId: c.id,
    competencyCode: c.code,
    competencyTitle: c.title,
    intervalDays: initialInterval,
    easeFactor: 2.3,
    repetitions: c.independentDemonstrationsCount ?? 0,
    retentionFailureCount: c.retentionFailureStreak ?? 0,
    lastReviewedAt: c.lastEvaluatedAt,
    nextDueAt: addDaysIso(c.lastEvaluatedAt ?? nowIso, initialInterval),
    lastScore: c.confidenceScore > 0 ? c.confidenceScore : null,
    preferredFormat:
      c.status === 'introduced' || c.status === 'practising'
        ? 'quick_recall'
        : 'applied_scenario',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}
