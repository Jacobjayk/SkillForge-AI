import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  KnowledgeNode,
  PrerequisiteHealthReport,
} from '../../../shared/types';
import {
  advanceTaskState,
  createInitialTaskState,
  decideNextTeachingStep,
} from '../teachingOrchestrator';

function makeNode(overrides: Partial<KnowledgeNode> = {}): KnowledgeNode {
  return {
    competencyId: 'comp-1',
    learningPathId: 'path-1',
    code: 'C1',
    title: 'Eventual Consistency',
    proficiency: 'practising',
    evidenceMaturity: 'insufficient_evidence',
    transferStatus: 'not_tested',
    confidenceScore: 55,
    freshnessScale: 0.95,
    retentionFailureStreak: 0,
    distinctRichUnaidedSessions: 0,
    activeMisconceptionIds: [],
    hasVerifiedRichUnaidedPass: false,
    appliedConfidenceCap: 65,
    lastEvaluatedAt: '2026-11-19T08:00:00.000Z',
    legacyStatusProjection: 'practising',
    ...overrides,
  };
}

const HEALTHY_PREREQS: PrerequisiteHealthReport = {
  allHealthy: true,
  unhealthyPrerequisites: [],
};

const UNHEALTHY_PREREQS: PrerequisiteHealthReport = {
  allHealthy: false,
  unhealthyPrerequisites: [
    {
      competencyId: 'comp-prereq-1',
      status: 'unmet',
      reason: 'Prerequisite comp-prereq-1 below threshold.',
    },
  ],
};

test('post-remediation verification prevents P3b infinite loops and transitions cleanly through passed_complete', () => {
  const node = makeNode();
  let state = createInitialTaskState({
    taskId: 'task-1',
    competencyId: 'comp-1',
    format: 'architecture_and_design',
    sessionId: 'sess-1',
    nowIso: '2026-11-19T08:00:00.000Z',
  });

  // Misconception enters awaiting_remediation
  state = advanceTaskState(state, {
    type: 'misconception_detected',
    misconceptionId: 'misc-1',
    timestamp: '2026-11-19T08:01:00.000Z',
  });
  assert.equal(state.postRemediationState, 'awaiting_remediation');

  // Trying to issue verification before remediation must be rejected
  state = advanceTaskState(state, {
    type: 'verification_challenge_issued',
    timestamp: '2026-11-19T08:02:00.000Z',
  });
  assert.equal(state.postRemediationState, 'awaiting_remediation');

  // Orchestrator routes P2 (deliver_targeted_remediation), never P3b
  let decision = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T08:03:00.000Z',
  });
  assert.equal(decision.ruleId, 'P2');
  assert.equal(decision.action, 'deliver_targeted_remediation');

  // Complete remediation -> ready_for_verification -> P3b
  state = advanceTaskState(state, {
    type: 'remediation_completed',
    timestamp: '2026-11-19T08:05:00.000Z',
  });
  assert.equal(state.postRemediationState, 'ready_for_verification');
  decision = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T08:05:00.000Z',
  });
  assert.equal(decision.ruleId, 'P3b');
  assert.equal(decision.action, 'issue_independent_verification');

  // Issue challenge -> awaiting_verification_submission -> failed submission forces retry remediation (never direct P3b!)
  state = advanceTaskState(state, {
    type: 'verification_challenge_issued',
    timestamp: '2026-11-19T08:06:00.000Z',
  });
  assert.equal(state.postRemediationState, 'awaiting_verification_submission');

  state = advanceTaskState(state, {
    type: 'verification_submitted',
    timestamp: '2026-11-19T08:10:00.000Z',
    passed: false,
    assisted: false,
    score: 45,
  });
  assert.equal(state.postRemediationState, 'verification_failed_retry_remediation');
  assert.equal(state.verificationCyclesUsed, 1);

  decision = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T08:11:00.000Z',
  });
  assert.equal(decision.ruleId, 'P2');
  assert.equal(decision.action, 'deliver_targeted_remediation');

  // Remediate again, re-issue, and pass independently -> passed_complete
  state = advanceTaskState(state, {
    type: 'remediation_completed',
    timestamp: '2026-11-19T08:15:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_challenge_issued',
    timestamp: '2026-11-19T08:16:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_submitted',
    timestamp: '2026-11-19T08:20:00.000Z',
    passed: true,
    assisted: false,
    score: 88,
  });
  assert.equal(state.postRemediationState, 'passed_complete');

  // Downstream step flows cleanly past P0..P3c without re-issuing verification
  decision = decideNextTeachingStep({
    node: makeNode({
      proficiency: 'demonstrated_independently',
      evidenceMaturity: 'single_demonstration',
    }),
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T08:21:00.000Z',
  });
  assert.equal(decision.ruleId, 'P7');
  assert.equal(decision.action, 'schedule_spaced_demonstration');
});

test('paused_cooldown holds precedence over P1 unhealthy prerequisites until cooldown + new-session guards pass, then recovers via warmup_in_progress', () => {
  const node = makeNode();
  let state = createInitialTaskState({
    taskId: 'task-cd',
    competencyId: 'comp-1',
    format: 'coding_and_debugging',
    sessionId: 'sess-1',
    nowIso: '2026-11-18T10:00:00.000Z',
    maxVerificationCycles: 2,
    cooldownHours: 12,
  });

  state = advanceTaskState(state, {
    type: 'misconception_detected',
    misconceptionId: 'm1',
    timestamp: '2026-11-18T10:01:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'remediation_completed',
    timestamp: '2026-11-18T10:02:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_challenge_issued',
    timestamp: '2026-11-18T10:03:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_submitted',
    timestamp: '2026-11-18T10:04:00.000Z',
    passed: false,
    assisted: false,
    score: 40,
  });
  state = advanceTaskState(state, {
    type: 'remediation_completed',
    timestamp: '2026-11-18T10:05:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_challenge_issued',
    timestamp: '2026-11-18T10:06:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_submitted',
    timestamp: '2026-11-18T10:07:00.000Z',
    passed: false,
    assisted: false,
    score: 35,
  });

  assert.equal(state.postRemediationState, 'paused_cooldown');
  assert.equal(state.lastPauseSessionId, 'sess-1');

  // Even with unhealthy prerequisites, same session stays locked in P0a paused_cooldown!
  const blockedSameSession = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: UNHEALTHY_PREREQS,
    nowIso: '2026-11-19T10:00:00.000Z',
  });
  assert.equal(blockedSameSession.ruleId, 'P0a');
  assert.equal(blockedSameSession.action, 'pause_verification_cooldown');

  // New session AFTER >= 12h cooldown -> transitions to warmup_in_progress and resets cycles
  state = advanceTaskState(state, {
    type: 'session_started',
    sessionId: 'sess-2',
    timestamp: '2026-11-19T10:00:00.000Z',
  });
  assert.equal(state.postRemediationState, 'warmup_in_progress');
  assert.equal(state.verificationCyclesUsed, 0);

  // Inside warmup_in_progress, P1 unhealthy prerequisites NOW safely triggers prerequisite repair
  const repairStep = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: UNHEALTHY_PREREQS,
    nowIso: '2026-11-19T10:01:00.000Z',
  });
  assert.equal(repairStep.ruleId, 'P1');
  assert.equal(repairStep.action, 'revisit_prerequisite');
  assert.equal(repairStep.recommendedTaskKind, 'prerequisite_repair');

  // Once prerequisites are healthy, P3c issues warmup -> passed warmup unlocks ready_for_verification
  const warmupStep = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T10:02:00.000Z',
  });
  assert.equal(warmupStep.ruleId, 'P3c');
  assert.equal(warmupStep.action, 'issue_cooldown_warmup');

  state = advanceTaskState(state, {
    type: 'warmup_completed',
    timestamp: '2026-11-19T10:05:00.000Z',
    passed: true,
  });
  assert.equal(state.postRemediationState, 'ready_for_verification');
});

test('orchestrator cleanly separates retention review (P6), spaced demonstration (P7), transfer (P8), and mastery advance (P10b)', () => {
  const baseTask = createInitialTaskState({
    taskId: 't-flow',
    competencyId: 'comp-1',
    format: 'conceptual_and_mathematical',
    sessionId: 'sess-1',
    nowIso: '2026-11-19T09:00:00.000Z',
  });

  // P6: SM-2 retention review due to retention failure streak
  const p6 = decideNextTeachingStep({
    node: makeNode({
      proficiency: 'demonstrated_independently',
      retentionFailureStreak: 1,
    }),
    taskState: baseTask,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T09:01:00.000Z',
  });
  assert.equal(p6.ruleId, 'P6');
  assert.equal(p6.action, 'schedule_retention_review');

  // P7: Spaced demonstration for single rich demonstration (no retention failure)
  const p7 = decideNextTeachingStep({
    node: makeNode({
      proficiency: 'demonstrated_independently',
      evidenceMaturity: 'single_demonstration',
      retentionFailureStreak: 0,
    }),
    taskState: baseTask,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T09:01:00.000Z',
  });
  assert.equal(p7.ruleId, 'P7');
  assert.equal(p7.action, 'schedule_spaced_demonstration');

  // P8: Repeatedly demonstrated, clean retention, transfer untested
  const p8 = decideNextTeachingStep({
    node: makeNode({
      proficiency: 'demonstrated_repeatedly',
      evidenceMaturity: 'repeatedly_demonstrated',
      transferStatus: 'not_tested',
      retentionFailureStreak: 0,
    }),
    taskState: baseTask,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T09:01:00.000Z',
  });
  assert.equal(p8.ruleId, 'P8');
  assert.equal(p8.action, 'issue_transfer_challenge');

  // P10b: Mastered + repeatedly demonstrated + transfer established -> advance
  const p10b = decideNextTeachingStep({
    node: makeNode({
      proficiency: 'mastered',
      evidenceMaturity: 'repeatedly_demonstrated',
      transferStatus: 'transfer_established',
      confidenceScore: 92,
      retentionFailureStreak: 0,
    }),
    taskState: baseTask,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T09:01:00.000Z',
  });
  assert.equal(p10b.ruleId, 'P10b');
  assert.equal(p10b.action, 'advance_to_next_competency');
});

test('verification_abandoned recovers via passing guided practice without P5 deadlock; assisted verification never passes', () => {
  const node = makeNode({ proficiency: 'practising' });
  let state = createInitialTaskState({
    taskId: 'task-abandon',
    competencyId: 'comp-1',
    format: 'applied_case_and_analysis',
    sessionId: 'sess-1',
    nowIso: '2026-11-19T08:00:00.000Z',
  });

  state = advanceTaskState(state, {
    type: 'misconception_detected',
    misconceptionId: 'misc-a',
    timestamp: '2026-11-19T08:01:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'remediation_completed',
    timestamp: '2026-11-19T08:02:00.000Z',
  });
  state = advanceTaskState(state, {
    type: 'verification_challenge_issued',
    timestamp: '2026-11-19T08:03:00.000Z',
  });

  // Assisted submission (even score 95) does NOT pass verification
  state = advanceTaskState(state, {
    type: 'verification_submitted',
    timestamp: '2026-11-19T08:04:00.000Z',
    passed: true,
    assisted: true,
    score: 95,
  });
  assert.equal(state.postRemediationState, 'verification_failed_retry_remediation');
  assert.equal(state.verificationCyclesUsed, 1);

  // Abandoning enters verification_abandoned -> P5 steps back to guided practice
  state = advanceTaskState(state, {
    type: 'learner_abandoned_verification',
    timestamp: '2026-11-19T08:05:00.000Z',
  });
  assert.equal(state.postRemediationState, 'verification_abandoned');
  const stepBack = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T08:06:00.000Z',
  });
  assert.equal(stepBack.ruleId, 'P5');
  assert.equal(stepBack.action, 'step_back_guided_practice');

  // Completing scaffolded guided practice releases verification_abandoned back to awaiting_remediation (if misconception active) -> P2, never stuck in P5!
  state = advanceTaskState(state, {
    type: 'task_completed',
    timestamp: '2026-11-19T08:10:00.000Z',
    passed: true,
  });
  assert.equal(state.postRemediationState, 'awaiting_remediation');
  const resumed = decideNextTeachingStep({
    node,
    taskState: state,
    prerequisiteHealth: HEALTHY_PREREQS,
    nowIso: '2026-11-19T08:11:00.000Z',
  });
  assert.equal(resumed.ruleId, 'P2');
  assert.equal(resumed.action, 'deliver_targeted_remediation');

  // Warmup failure routes cleanly back to awaiting_remediation (P2)
  const warmupState = {
    ...state,
    postRemediationState: 'warmup_in_progress' as const,
  };
  const afterFailedWarmup = advanceTaskState(warmupState, {
    type: 'warmup_completed',
    timestamp: '2026-11-19T08:12:00.000Z',
    passed: false,
  });
  assert.equal(afterFailedWarmup.postRemediationState, 'awaiting_remediation');
});

