import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysIso,
  buildInitialScheduleForCompetency,
  classifyScheduleStatus,
  computeNextReviewSchedule,
} from './retention';
import type { Competency, ReviewSchedule } from '../../shared/types';

test('classifyScheduleStatus distinguishes overdue, due, and scheduled', () => {
  const now = '2026-11-17T12:00:00.000Z';
  assert.equal(
    classifyScheduleStatus({ nextDueAt: '2026-11-16T00:00:00.000Z' }, now),
    'overdue'
  );
  assert.equal(
    classifyScheduleStatus({ nextDueAt: '2026-11-17T20:00:00.000Z' }, now),
    'due'
  );
  assert.equal(
    classifyScheduleStatus({ nextDueAt: '2026-11-22T12:00:00.000Z' }, now),
    'scheduled'
  );
});

test('computeNextReviewSchedule expands interval on independent pass, caps on assisted, and resets on failure', () => {
  const baseSchedule: ReviewSchedule = {
    id: 'sched-1',
    userId: 'u-1',
    learningPathId: 'p-1',
    competencyId: 'c-1',
    competencyCode: 'NET-101',
    competencyTitle: 'CIDR & Subnetting',
    intervalDays: 6,
    easeFactor: 2.3,
    repetitions: 2,
    retentionFailureCount: 0,
    lastReviewedAt: '2026-11-10T00:00:00.000Z',
    nextDueAt: '2026-11-16T00:00:00.000Z',
    lastScore: 85,
    preferredFormat: 'applied_scenario',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-10T00:00:00.000Z',
  };

  const comp = {
    status: 'demonstrated_independently' as const,
    confidenceScore: 88,
    independentDemonstrationsCount: 2,
    retentionFailureStreak: 0,
  };

  // 1. Independent high score expands interval beyond 6d
  const passRes = computeNextReviewSchedule({
    schedule: baseSchedule,
    competency: comp,
    scorePercent: 94,
    passed: true,
    assisted: false,
    nowIso: '2026-11-17T00:00:00.000Z',
  });
  assert.equal(passRes.nextSchedule.repetitions, 3);
  assert.ok(passRes.nextSchedule.intervalDays >= 14);
  assert.ok(passRes.nextSchedule.easeFactor > baseSchedule.easeFactor);
  assert.equal(passRes.nextSchedule.preferredFormat, 'quick_recall');

  // 2. Assisted pass caps interval at <= 4 days and decreases ease
  const assistedRes = computeNextReviewSchedule({
    schedule: baseSchedule,
    competency: comp,
    scorePercent: 88,
    passed: true,
    assisted: true,
    nowIso: '2026-11-17T00:00:00.000Z',
  });
  assert.ok(assistedRes.nextSchedule.intervalDays <= 4);
  assert.equal(assistedRes.nextSchedule.preferredFormat, 'applied_scenario');

  // 3. Failed review resets interval to 1 day, resets repetitions, lowers ease, increments failure count
  const failRes = computeNextReviewSchedule({
    schedule: baseSchedule,
    competency: comp,
    scorePercent: 35,
    passed: false,
    assisted: false,
    nowIso: '2026-11-17T00:00:00.000Z',
  });
  assert.equal(failRes.nextSchedule.intervalDays, 1);
  assert.equal(failRes.nextSchedule.repetitions, 0);
  assert.equal(failRes.nextSchedule.retentionFailureCount, 1);
  assert.ok(failRes.nextSchedule.easeFactor < baseSchedule.easeFactor);
  assert.equal(
    failRes.nextSchedule.nextDueAt,
    addDaysIso('2026-11-17T00:00:00.000Z', 1)
  );
});

test('buildInitialScheduleForCompetency scales initial interval by verification depth', () => {
  const mastered: Competency = {
    id: 'c-m',
    learningPathId: 'p-1',
    code: 'K8S-201',
    title: 'NetworkPolicy',
    description: 'Ingress/egress isolation',
    status: 'mastered',
    confidenceScore: 95,
    lastEvaluatedAt: '2026-11-10T00:00:00.000Z',
  };
  const introduced: Competency = {
    ...mastered,
    id: 'c-i',
    status: 'introduced',
    confidenceScore: 30,
  };

  const schedM = buildInitialScheduleForCompetency({
    userId: 'u-1',
    competency: mastered,
  });
  const schedI = buildInitialScheduleForCompetency({
    userId: 'u-1',
    competency: introduced,
  });

  assert.equal(schedM.intervalDays, 14);
  assert.equal(schedI.intervalDays, 2);
  assert.equal(schedI.preferredFormat, 'quick_recall');
});
