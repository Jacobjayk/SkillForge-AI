import type {
  AdaptiveSubjectFormat,
  KnowledgeNode,
  LearnerInteractionEvent,
  MisconceptionRecord,
  OrchestratorDecision,
  PrerequisiteHealthReport,
  TaskState,
} from '../../shared/types';
import {
  getProficiencyRank,
  meetsProficiencyThreshold,
} from '../../src/utils/progression';
import {
  isMisconceptionActive,
  STALE_PREREQUISITE_FRESHNESS_THRESHOLD,
} from './knowledgeModel';
import { defaultSubjectAdapterRegistry, type SubjectAdapterRegistry } from './subjectAdapters';

const MS_PER_HOUR = 60 * 60 * 1000;

export function createInitialTaskState(params: {
  taskId: string;
  competencyId: string;
  objectiveId?: string;
  format: AdaptiveSubjectFormat;
  sessionId: string;
  nowIso: string;
  maxVerificationCycles?: number;
  maxConsecutiveFailuresBeforeEscalation?: number;
  cooldownHours?: number;
}): TaskState {
  return {
    taskId: params.taskId,
    competencyId: params.competencyId,
    objectiveId: params.objectiveId,
    format: params.format,
    activeTaskKind: 'guided_practice',
    postRemediationState: 'none',
    verificationCyclesUsed: 0,
    maxVerificationCycles: params.maxVerificationCycles ?? 3,
    remediationActionsSinceLastAttempt: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailuresBeforeEscalation:
      params.maxConsecutiveFailuresBeforeEscalation ?? 3,
    currentSessionId: params.sessionId,
    sessionStartedAt: params.nowIso,
    verificationPausedAt: null,
    lastPauseSessionId: null,
    cooldownHours: params.cooldownHours ?? 12,
    warmupCompletedInSession: false,
    hintLevel: 0,
    activeMisconceptionId: null,
  };
}

export function canReleaseVerificationCooldown(
  state: TaskState,
  sessionId: string,
  nowIso: string
): boolean {
  if (state.postRemediationState !== 'paused_cooldown') {
    return false;
  }
  if (!state.verificationPausedAt || !state.lastPauseSessionId) {
    return false;
  }
  if (sessionId === state.lastPauseSessionId) {
    return false;
  }

  const pausedMs = Date.parse(state.verificationPausedAt);
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(pausedMs) || !Number.isFinite(nowMs)) {
    return false;
  }

  const elapsedHours = (nowMs - pausedMs) / MS_PER_HOUR;
  return elapsedHours >= state.cooldownHours;
}

export function advanceTaskState(
  state: TaskState,
  event: LearnerInteractionEvent
): TaskState {
  switch (event.type) {
    case 'session_started': {
      const releaseCooldown = canReleaseVerificationCooldown(
        state,
        event.sessionId,
        event.timestamp
      );

      if (releaseCooldown) {
        return {
          ...state,
          currentSessionId: event.sessionId,
          sessionStartedAt: event.timestamp,
          warmupCompletedInSession: false,
          postRemediationState: 'warmup_in_progress',
          activeTaskKind: 'warmup_review',
          verificationCyclesUsed: 0,
          remediationActionsSinceLastAttempt: 0,
          lastTransitionReason:
            'Cooldown elapsed and new session detected: transitioned into warmup_in_progress.',
        };
      }

      return {
        ...state,
        currentSessionId: event.sessionId,
        sessionStartedAt: event.timestamp,
        warmupCompletedInSession: false,
        lastTransitionReason: 'Started learning session.',
      };
    }

    case 'misconception_detected': {
      const shouldEnterRemediation =
        state.postRemediationState === 'none' ||
        state.postRemediationState === 'passed_complete' ||
        state.postRemediationState === 'verification_abandoned';
      return {
        ...state,
        activeMisconceptionId: event.misconceptionId,
        postRemediationState: shouldEnterRemediation
          ? 'awaiting_remediation'
          : state.postRemediationState,
        activeTaskKind: 'remediation',
        lastTransitionReason: `Misconception ${event.misconceptionId} detected.`,
      };
    }

    case 'remediation_completed': {
      const nextRemediationCount = state.remediationActionsSinceLastAttempt + 1;
      const canPrepareVerification =
        state.postRemediationState === 'awaiting_remediation' ||
        state.postRemediationState === 'verification_failed_retry_remediation';

      return {
        ...state,
        remediationActionsSinceLastAttempt: nextRemediationCount,
        postRemediationState: canPrepareVerification
          ? 'ready_for_verification'
          : state.postRemediationState,
        hintLevel: 0,
        lastTransitionReason:
          'Remediation completed: ready for independent verification.',
      };
    }

    case 'warmup_completed': {
      if (state.postRemediationState !== 'warmup_in_progress') {
        return {
          ...state,
          warmupCompletedInSession: event.passed,
        };
      }
      if (event.passed) {
        return {
          ...state,
          warmupCompletedInSession: true,
          verificationCyclesUsed: 0,
          remediationActionsSinceLastAttempt: Math.max(
            1,
            state.remediationActionsSinceLastAttempt
          ),
          postRemediationState: 'ready_for_verification',
          lastTransitionReason:
            'Cooldown warm-up passed: verification cycle budget reset and ready_for_verification.',
        };
      }
      return {
        ...state,
        warmupCompletedInSession: false,
        postRemediationState: 'awaiting_remediation',
        activeTaskKind: 'remediation',
        remediationActionsSinceLastAttempt: 0,
        lastTransitionReason:
          'Cooldown warm-up failed: routed back to targeted remediation.',
      };
    }

    case 'verification_challenge_issued': {
      // Anti-loop invariant: cannot issue verification challenge without remediation or completed warmup
      if (state.postRemediationState !== 'ready_for_verification') {
        return {
          ...state,
          lastTransitionReason: `Ignored verification challenge issue from state ${state.postRemediationState}.`,
        };
      }
      return {
        ...state,
        postRemediationState: 'awaiting_verification_submission',
        activeTaskKind: 'verification_challenge',
        lastTransitionReason: 'Issued independent verification challenge.',
      };
    }

    case 'verification_submitted': {
      if (state.postRemediationState !== 'awaiting_verification_submission') {
        return state;
      }

      const qualifiesAsIndependentPass =
        event.passed && !event.assisted && event.score >= 70;

      if (qualifiesAsIndependentPass) {
        return {
          ...state,
          postRemediationState: 'passed_complete',
          consecutiveFailures: 0,
          remediationActionsSinceLastAttempt: 0,
          activeMisconceptionId: null,
          hintLevel: 0,
          lastTransitionReason:
            'Independent post-remediation verification passed -> passed_complete.',
        };
      }

      const nextCycles = state.verificationCyclesUsed + 1;
      const nextFailures = state.consecutiveFailures + 1;

      if (nextCycles >= state.maxVerificationCycles) {
        return {
          ...state,
          verificationCyclesUsed: nextCycles,
          consecutiveFailures: nextFailures,
          remediationActionsSinceLastAttempt: 0,
          postRemediationState: 'paused_cooldown',
          verificationPausedAt: event.timestamp,
          lastPauseSessionId: state.currentSessionId,
          lastTransitionReason:
            'Reached max verification cycles: entered paused_cooldown.',
        };
      }

      return {
        ...state,
        verificationCyclesUsed: nextCycles,
        consecutiveFailures: nextFailures,
        remediationActionsSinceLastAttempt: 0,
        postRemediationState: 'verification_failed_retry_remediation',
        activeTaskKind: 'remediation',
        lastTransitionReason:
          'Verification attempt failed/assisted: requires intervening remediation before retry.',
      };
    }

    case 'learner_abandoned_verification':
      return {
        ...state,
        postRemediationState: 'verification_abandoned',
        activeTaskKind: 'guided_practice',
        lastTransitionReason: 'Learner exited post-remediation verification flow.',
      };

    case 'hint_requested':
      return {
        ...state,
        hintLevel: Math.min(3, state.hintLevel + 1),
        lastTransitionReason: `Hint ladder incremented to level ${Math.min(3, state.hintLevel + 1)}.`,
      };

    case 'task_completed': {
      const releasedFromAbandoned =
        event.passed && state.postRemediationState === 'verification_abandoned';
      const nextPostRemediationState = releasedFromAbandoned
        ? state.activeMisconceptionId
          ? 'awaiting_remediation'
          : 'none'
        : state.postRemediationState;

      return {
        ...state,
        consecutiveFailures: event.passed ? 0 : state.consecutiveFailures + 1,
        hintLevel: event.passed ? 0 : state.hintLevel,
        postRemediationState: nextPostRemediationState,
        lastTransitionReason: releasedFromAbandoned
          ? 'Guided practice passed: recovered from verification_abandoned state.'
          : event.passed
            ? 'Task completed cleanly.'
            : 'Task attempt failed.',
      };
    }
  }
}

export function decideNextTeachingStep(params: {
  node: KnowledgeNode;
  taskState: TaskState;
  prerequisiteHealth: PrerequisiteHealthReport;
  misconceptions?: readonly MisconceptionRecord[];
  nowIso: string;
  adapterRegistry?: SubjectAdapterRegistry;
}): OrchestratorDecision {
  const { node, taskState, prerequisiteHealth, nowIso } = params;
  const registry = params.adapterRegistry ?? defaultSubjectAdapterRegistry;
  const adapter = registry.getAdapter(taskState.format);
  const unhealthyIds = prerequisiteHealth.unhealthyPrerequisites.map(
    (p) => p.competencyId
  );
  const activeMisconceptions = (params.misconceptions ?? []).filter(
    (m) => m.competencyId === node.competencyId && isMisconceptionActive(m)
  );

  // P0a / P0b — Cooldown MUST execute BEFORE P1 unhealthy prerequisites so P1
  // never traps a learner in paused_cooldown or bypasses cooldown warmup.
  if (taskState.postRemediationState === 'paused_cooldown') {
    if (
      canReleaseVerificationCooldown(
        taskState,
        taskState.currentSessionId,
        nowIso
      )
    ) {
      return {
        ruleId: 'P0b',
        action: 'issue_cooldown_warmup',
        recommendedTaskKind: 'warmup_review',
        targetCompetencyId: node.competencyId,
        recommendedVerificationState: 'warmup_in_progress',
        reason:
          'Cooldown period elapsed in a distinct session; transition into warmup_in_progress before checking prerequisites or retrying verification.',
        unhealthyPrerequisiteIds: unhealthyIds,
        adapterId: adapter.id,
      };
    }

    return {
      ruleId: 'P0a',
      action: 'pause_verification_cooldown',
      recommendedTaskKind: 'warmup_review',
      targetCompetencyId: node.competencyId,
      recommendedVerificationState: 'paused_cooldown',
      reason:
        'Verification cycle limit reached; remain in paused_cooldown until cooldown duration and new session guards pass.',
      unhealthyPrerequisiteIds: unhealthyIds,
      adapterId: adapter.id,
    };
  }

  // P1 — Unhealthy prerequisite gate (runs normally AND inside warmup_in_progress)
  if (!prerequisiteHealth.allHealthy) {
    return {
      ruleId: 'P1',
      action: 'revisit_prerequisite',
      recommendedTaskKind: 'prerequisite_repair',
      targetCompetencyId: unhealthyIds[0],
      reason: prerequisiteHealth.unhealthyPrerequisites[0].reason,
      unhealthyPrerequisiteIds: unhealthyIds,
      adapterId: adapter.id,
    };
  }

  // P2 — Pending targeted remediation MUST run before issuing any verification challenge
  if (
    taskState.postRemediationState === 'awaiting_remediation' ||
    taskState.postRemediationState === 'verification_failed_retry_remediation'
  ) {
    return {
      ruleId: 'P2',
      action: 'deliver_targeted_remediation',
      recommendedTaskKind: 'remediation',
      targetCompetencyId: node.competencyId,
      reason:
        'Targeted remediation is required before an independent verification challenge can be issued.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P3a — Waiting on active verification challenge submission
  if (taskState.postRemediationState === 'awaiting_verification_submission') {
    return {
      ruleId: 'P3a',
      action: 'await_verification_response',
      recommendedTaskKind: 'verification_challenge',
      targetCompetencyId: node.competencyId,
      reason:
        'Independent verification challenge is active and awaiting learner submission.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P3b — Remediation/warmup finished; issue independent verification challenge
  if (taskState.postRemediationState === 'ready_for_verification') {
    return {
      ruleId: 'P3b',
      action: 'issue_independent_verification',
      recommendedTaskKind: 'verification_challenge',
      targetCompetencyId: node.competencyId,
      recommendedVerificationState: 'awaiting_verification_submission',
      reason:
        'Remediation completed; issue independent verification challenge to confirm resolution.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P3c — Warmup in progress with healthy prerequisites
  if (taskState.postRemediationState === 'warmup_in_progress') {
    return {
      ruleId: 'P3c',
      action: 'issue_cooldown_warmup',
      recommendedTaskKind: 'warmup_review',
      targetCompetencyId: node.competencyId,
      reason:
        'Prerequisites are healthy; run guided warmup check before resetting verification budget.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // Note: 'passed_complete' and 'none' proceed cleanly without performing any second reset.

  // P4 — Active unresolved misconceptions detected in knowledge model
  if (activeMisconceptions.length > 0 || node.activeMisconceptionIds.length > 0) {
    return {
      ruleId: 'P4',
      action: 'remediate_misconception',
      recommendedTaskKind: 'remediation',
      targetCompetencyId: node.competencyId,
      recommendedVerificationState: 'awaiting_remediation',
      reason: `Address active misconception before advancing proficiency.`,
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P5 — Repeated task failures or abandoned verification -> step back to guided practice
  if (
    taskState.consecutiveFailures >=
      taskState.maxConsecutiveFailuresBeforeEscalation ||
    taskState.postRemediationState === 'verification_abandoned'
  ) {
    return {
      ruleId: 'P5',
      action: 'step_back_guided_practice',
      recommendedTaskKind: 'guided_practice',
      targetCompetencyId: node.competencyId,
      reason:
        'Consecutive failures or abandoned verification detected; scaffold down to guided practice.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P6 — SM-2 long-horizon retention slippage or confidence decay
  if (
    node.retentionFailureStreak >= 1 ||
    (node.freshnessScale > 0 &&
      node.confidenceScore > 0 &&
      node.freshnessScale < STALE_PREREQUISITE_FRESHNESS_THRESHOLD)
  ) {
    return {
      ruleId: 'P6',
      action: 'schedule_retention_review',
      recommendedTaskKind: 'retention_review',
      targetCompetencyId: node.competencyId,
      reason:
        node.retentionFailureStreak >= 1
          ? `Retention failure streak (${node.retentionFailureStreak}) requires SM-2 retention recovery check.`
          : `Evidence freshness (${node.freshnessScale.toFixed(2)}) decayed; schedule SM-2 retention check.`,
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P7 — Spaced demonstration (>= 18h distinct session) for single-demonstration nodes
  if (
    meetsProficiencyThreshold(node.proficiency, 'demonstrated_independently') &&
    node.evidenceMaturity === 'single_demonstration'
  ) {
    return {
      ruleId: 'P7',
      action: 'schedule_spaced_demonstration',
      recommendedTaskKind: 'spaced_demonstration',
      targetCompetencyId: node.competencyId,
      reason:
        'Single rich unaided demonstration recorded; schedule spaced demonstration (>= 18h later) for repeated mastery.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P8 — Independent transfer challenge when unfamiliar scenarios are untested/failing/emerging
  if (
    meetsProficiencyThreshold(node.proficiency, 'demonstrated_independently') &&
    node.transferStatus !== 'transfer_established'
  ) {
    return {
      ruleId: 'P8',
      action: 'issue_transfer_challenge',
      recommendedTaskKind: 'transfer_challenge',
      targetCompetencyId: node.competencyId,
      reason: `Transfer status is ${node.transferStatus}; verify performance in an unfamiliar transfer context.`,
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P9 — Below guided demonstration threshold -> guided practice
  if (getProficiencyRank(node.proficiency) < getProficiencyRank('demonstrated_with_guidance')) {
    return {
      ruleId: 'P9',
      action: 'assign_guided_practice',
      recommendedTaskKind: 'guided_practice',
      targetCompetencyId: node.competencyId,
      reason: `Proficiency ${node.proficiency} is below demonstrated_with_guidance; assign scaffolded guided practice (${adapter.label}).`,
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P10a — Guided/assisted demonstration -> step up to unaided independent practice
  if (getProficiencyRank(node.proficiency) < getProficiencyRank('demonstrated_independently')) {
    return {
      ruleId: 'P10a',
      action: 'assign_independent_practice',
      recommendedTaskKind: 'independent_practice',
      targetCompetencyId: node.competencyId,
      reason: `Proficiency ${node.proficiency} relies on assistance or limited scope; assign unaided practical task.`,
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P10b — Full mastery + repeated maturity + transfer + zero active streak
  if (
    meetsProficiencyThreshold(node.proficiency, 'mastered') &&
    node.evidenceMaturity === 'repeatedly_demonstrated' &&
    node.transferStatus === 'transfer_established' &&
    node.retentionFailureStreak === 0
  ) {
    return {
      ruleId: 'P10b',
      action: 'advance_to_next_competency',
      recommendedTaskKind: 'transfer_challenge',
      targetCompetencyId: node.competencyId,
      reason:
        'Competency mastered with repeated spaced demonstrations and established transfer; ready to advance.',
      unhealthyPrerequisiteIds: [],
      adapterId: adapter.id,
    };
  }

  // P_FALLBACK — Concept reinforcement / explanation
  return {
    ruleId: 'P_FALLBACK',
    action: 'assign_concept_explanation',
    recommendedTaskKind: 'concept_explanation',
    targetCompetencyId: node.competencyId,
    reason: 'Fallback to concept explanation and invariant review.',
    unhealthyPrerequisiteIds: [],
    adapterId: adapter.id,
  };
}
