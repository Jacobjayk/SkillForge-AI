import type {
  ActiveMisconceptionSummary,
  ActiveTaskKind,
  Assessment,
  AssessmentQuestionType,
  AssessmentResult,
  Competency,
  CompetencyEvidence,
  CompetencyEvidenceInput,
  EvidenceDimension,
  EvidenceScopeHint,
  FreshnessPolicy,
  KnowledgeNode,
  LabExecutionResult,
  MisconceptionLifecycleStage,
  MisconceptionLifecycleStatus,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PostRemediationVerificationState,
  ReviewFormat,
  TeachingActionType,
  TeachingInteractionEventType,
  TeachingInteractionLog,
} from '../../shared/types';
import {
  classifyEvidenceProvenance,
  computeConfidenceScore,
  DEFAULT_FRESHNESS_POLICY,
  didEvidencePass,
} from './freshness';
import {
  isMisconceptionActive,
  projectKnowledgeNode,
  resolveCompetencyIdForTarget,
} from './knowledgeModel';

export const MAX_TEACHING_INTERACTIONS = 100;
const MAX_REASON_SUMMARY_CHARS = 480;

const OBJECTIVE_QUESTION_TYPES = new Set<AssessmentQuestionType>([
  'multiple_choice',
  'multiple_select',
]);

export class StaleKnowledgeNodeError extends Error {
  readonly code = 'STALE_KNOWLEDGE_NODE_PROJECTION';

  constructor(message: string) {
    super(message);
    this.name = 'StaleKnowledgeNodeError';
  }
}

export class ProjectionUpdateError extends Error {
  readonly code = 'KNOWLEDGE_NODE_PROJECTION_FAILED';
  readonly evidencePersisted: boolean;

  constructor(message: string, evidencePersisted = false) {
    super(message);
    this.name = 'ProjectionUpdateError';
    this.evidencePersisted = evidencePersisted;
  }
}

export function buildKnowledgeNodeId(userId: string, competencyId: string): string {
  return `knode-${userId}-${competencyId}`;
}

export function mapMisconceptionStatusToStage(
  status: MisconceptionLifecycleStatus
): MisconceptionLifecycleStage {
  switch (status) {
    case 'open':
      return 'active';
    case 'remediating':
    case 'pending_verification':
      return 'addressing';
    case 'resolved':
      return 'resolved';
    case 'recurred':
      return 'recurred';
  }
}

export function normalizeMisconceptionStatusInput(
  input: MisconceptionLifecycleStatus | MisconceptionLifecycleStage
): MisconceptionLifecycleStatus {
  switch (input) {
    case 'active':
      return 'open';
    case 'addressing':
      return 'remediating';
    case 'open':
    case 'remediating':
    case 'pending_verification':
    case 'resolved':
    case 'recurred':
      return input;
  }
}

export function normalizePersistedMisconceptionRecord(
  record: Omit<PersistedMisconceptionRecord, 'lifecycleStage'> & {
    lifecycleStage?: MisconceptionLifecycleStage;
  }
): PersistedMisconceptionRecord {
  return {
    ...record,
    lifecycleStage: mapMisconceptionStatusToStage(record.status),
  };
}

export interface DerivedEvidenceProvenance {
  sourceType: CompetencyEvidence['sourceType'];
  verificationType: CompetencyEvidence['verificationType'];
  evidenceScope: EvidenceScopeHint;
  dimension: EvidenceDimension;
  assisted: boolean;
  allowLegacyCompetencyPromotion: boolean;
}

/**
 * Computes honest per-competency provenance for an assessment submission.
 * Objective-only competency slices inside a mixed assessment remain
 * `deterministic` + `objective_only` rather than inheriting rubric credit
 * from unrelated questions targeting other competencies.
 */
export function classifyAssessmentCompetencyProvenance(params: {
  assessment: Assessment;
  result: AssessmentResult;
  competencyId: string;
}): DerivedEvidenceProvenance & { passed: boolean; competencyScorePercent: number } {
  const matchedPairs = params.assessment.questions
    .filter((q) => q.competencyId === params.competencyId)
    .map((question) => ({
      question,
      evaluation: params.result.questionEvaluations.find(
        (e) => e.questionId === question.id
      ),
    }))
    .filter(
      (
        pair
      ): pair is {
        question: Assessment['questions'][number];
        evaluation: AssessmentResult['questionEvaluations'][number];
      } => Boolean(pair.evaluation)
    );

  const totalMaxPoints = matchedPairs.reduce(
    (sum, { evaluation }) => sum + evaluation.maxPoints,
    0
  );
  const totalEarnedPoints = matchedPairs.reduce(
    (sum, { evaluation }) => sum + evaluation.earnedPoints,
    0
  );

  let competencyScorePercent: number;
  let passed: boolean;
  if (matchedPairs.length > 0 && totalMaxPoints > 0) {
    competencyScorePercent = Math.round(
      (totalEarnedPoints / totalMaxPoints) * 100
    );
    passed = competencyScorePercent >= params.assessment.passThresholdPercent;
  } else {
    competencyScorePercent = params.result.scorePercent;
    passed = params.result.passed;
  }

  const hasAttemptedSubstantiveRubric = matchedPairs.some(
    ({ question, evaluation }) =>
      evaluation.verificationMethod === 'ai_rubric' &&
      !OBJECTIVE_QUESTION_TYPES.has(question.type)
  );

  const hasPassedSubstantiveRubric = matchedPairs.some(
    ({ question, evaluation }) =>
      evaluation.verificationMethod === 'ai_rubric' &&
      !OBJECTIVE_QUESTION_TYPES.has(question.type) &&
      evaluation.isCorrect
  );

  const hasObjectiveQuestion = matchedPairs.some(
    ({ question, evaluation }) =>
      OBJECTIVE_QUESTION_TYPES.has(question.type) ||
      evaluation.verificationMethod === 'deterministic'
  );

  const hasPracticalQuestion = matchedPairs.some(
    ({ question, evaluation }) =>
      evaluation.verificationMethod === 'ai_rubric' &&
      (!passed || evaluation.isCorrect) &&
      (question.type === 'code_completion' ||
        question.type === 'debugging' ||
        question.type === 'practical_task' ||
        question.type === 'architecture_design')
  );

  const qualifiesAsSubstantive = passed
    ? hasPassedSubstantiveRubric
    : hasAttemptedSubstantiveRubric;

  const verificationType: CompetencyEvidence['verificationType'] =
    qualifiesAsSubstantive
      ? 'ai_rubric'
      : hasObjectiveQuestion
        ? 'deterministic'
        : hasAttemptedSubstantiveRubric
          ? 'ai_rubric'
          : 'deterministic';

  const evidenceScope: EvidenceScopeHint = qualifiesAsSubstantive
    ? 'mixed_or_practical'
    : 'objective_only';

  const dimension: EvidenceDimension =
    evidenceScope === 'objective_only'
      ? 'conceptual_understanding'
      : hasPracticalQuestion
        ? 'practical_implementation'
        : 'conceptual_understanding';

  return {
    sourceType: 'assessment',
    verificationType,
    evidenceScope,
    dimension,
    assisted: params.result.assisted,
    allowLegacyCompetencyPromotion: true,
    passed,
    competencyScorePercent,
  };
}

/**
 * Computes honest provenance for retention reviews:
 * `quick_recall` -> `objective_only` by default;
 * `applied_scenario` -> `mixed_or_practical` by default (unless verification is deterministic/self_check).
 */
export function classifyRetentionReviewProvenance(input: {
  format: ReviewFormat;
  assisted: boolean;
  evidenceScope?: EvidenceScopeHint;
  verificationType?: CompetencyEvidence['verificationType'];
}): DerivedEvidenceProvenance {
  const verificationType: CompetencyEvidence['verificationType'] =
    input.verificationType ?? 'ai_rubric';

  let evidenceScope: EvidenceScopeHint;
  if (
    verificationType === 'deterministic' ||
    verificationType === 'self_check'
  ) {
    evidenceScope = 'objective_only';
  } else if (
    input.evidenceScope === 'objective_only' ||
    input.evidenceScope === 'mixed_or_practical'
  ) {
    evidenceScope = input.evidenceScope;
  } else {
    evidenceScope =
      input.format === 'applied_scenario'
        ? 'mixed_or_practical'
        : 'objective_only';
  }

  return {
    sourceType: 'retention_review',
    verificationType,
    evidenceScope,
    dimension: 'knowledge_retention',
    assisted: input.assisted,
    allowLegacyCompetencyPromotion: true,
  };
}

/**
 * Curated sandbox labs produce `practical_lab` + `sandbox_execution` + `mixed_or_practical`.
 * Custom / uncurated smoke-check labs (`custom-lab` or unknown exerciseId) do NOT
 * produce verified sandbox mastery evidence: they downgrade to `exercise` + `self_check` + `objective_only`
 * and do not promote competency status.
 */
export function classifyLabEvidenceProvenance(input: {
  exerciseId: string;
  isCuratedExercise: boolean;
  competencyId?: string;
  executionResult: LabExecutionResult;
  assisted?: boolean;
}): (DerivedEvidenceProvenance & { shouldRecordEvidence: boolean }) {
  const assisted = Boolean(input.assisted);
  const hasComp =
    typeof input.competencyId === 'string' && input.competencyId.trim().length > 0;
  const testsExecuted =
    input.executionResult.status !== 'unavailable_runtime' &&
    input.executionResult.status !== 'security_blocked' &&
    input.executionResult.totalTests > 0;

  if (!hasComp || !testsExecuted) {
    return {
      shouldRecordEvidence: false,
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      dimension: 'practical_implementation',
      assisted,
      allowLegacyCompetencyPromotion: false,
    };
  }

  const isVerifiedCuratedLab =
    input.isCuratedExercise && input.exerciseId !== 'custom-lab';

  if (isVerifiedCuratedLab) {
    return {
      shouldRecordEvidence: true,
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      dimension: 'practical_implementation',
      assisted,
      allowLegacyCompetencyPromotion: true,
    };
  }

  return {
    shouldRecordEvidence: true,
    sourceType: 'exercise',
    verificationType: 'self_check',
    evidenceScope: 'objective_only',
    dimension: 'practical_implementation',
    assisted,
    allowLegacyCompetencyPromotion: false,
  };
}

/**
 * Normalizes explicit exercise, project, mentor_review, or practical evidence writes
 * so deterministic/self_check verification never masquerades as `mixed_or_practical`
 * and mentor_review always remains assisted.
 */
export function normalizeExplicitEvidenceProvenance(input: {
  sourceType: CompetencyEvidence['sourceType'];
  verificationType: CompetencyEvidence['verificationType'];
  assisted: boolean;
  evidenceScope?: EvidenceScopeHint;
  dimension?: EvidenceDimension;
}): DerivedEvidenceProvenance {
  const assisted =
    input.sourceType === 'mentor_review' ? true : Boolean(input.assisted);

  let evidenceScope: EvidenceScopeHint;
  if (
    input.verificationType === 'deterministic' ||
    input.verificationType === 'self_check' ||
    input.sourceType === 'mentor_review'
  ) {
    evidenceScope = 'objective_only';
  } else if (
    input.evidenceScope === 'objective_only' ||
    input.evidenceScope === 'mixed_or_practical'
  ) {
    evidenceScope = input.evidenceScope;
  } else if (
    input.sourceType === 'project' ||
    input.sourceType === 'practical_lab'
  ) {
    evidenceScope = 'mixed_or_practical';
  } else {
    evidenceScope = 'objective_only';
  }

  return {
    sourceType: input.sourceType,
    verificationType: input.verificationType,
    evidenceScope,
    dimension: input.dimension ?? 'practical_implementation',
    assisted,
    allowLegacyCompetencyPromotion: input.verificationType !== 'self_check',
  };
}

function maxValidIsoTimestamp(candidates: readonly (string | null | undefined)[]): string | null {
  let maxMs = Number.NEGATIVE_INFINITY;
  let maxIso: string | null = null;
  for (const ts of candidates) {
    if (!ts) continue;
    const ms = Date.parse(ts);
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
      maxIso = ts;
    }
  }
  return maxIso;
}

export function buildPersistedKnowledgeNodeProjection(params: {
  userId: string;
  competency: Competency;
  subject?: string;
  evidence: readonly CompetencyEvidenceInput[];
  misconceptions?: readonly PersistedMisconceptionRecord[];
  nowIso: string;
  existingNode?: PersistedKnowledgeNode | null;
  freshnessPolicy?: Partial<FreshnessPolicy>;
  learnerIntroduced?: boolean;
}): PersistedKnowledgeNode {
  const { userId, competency, nowIso, existingNode } = params;
  const relevantEvidence = params.evidence.filter(
    (ev) => ev.competencyId === competency.id
  );
  const relevantMisconceptions = (params.misconceptions ?? []).filter(
    (m) => m.competencyId === competency.id && (!m.userId || m.userId === userId)
  );

  const coreNode: KnowledgeNode = projectKnowledgeNode({
    competency,
    evidence: relevantEvidence,
    misconceptions: relevantMisconceptions,
    nowIso,
    freshnessPolicy: params.freshnessPolicy,
    learnerIntroduced: params.learnerIntroduced,
  });

  const confidenceResult = computeConfidenceScore(relevantEvidence, {
    targetCompetencyId: competency.id,
    nowIso,
    initialProficiency:
      params.learnerIntroduced || competency.status === 'introduced'
        ? 'introduced'
        : 'not_started',
    freshnessPolicy: params.freshnessPolicy,
  });

  const passingEvidenceTimestamps: string[] = [];
  for (const ev of relevantEvidence) {
    const prov = classifyEvidenceProvenance(ev, competency.id);
    if (prov.sourceWeight > 0 && didEvidencePass(ev)) {
      passingEvidenceTimestamps.push(ev.createdAt);
    }
  }

  const lastDemonstratedAt = maxValidIsoTimestamp(passingEvidenceTimestamps);
  const lastInputTimestamp = maxValidIsoTimestamp([
    ...relevantEvidence.map((ev) => ev.createdAt),
    ...relevantMisconceptions.map((m) => m.lastUpdatedAt),
    competency.lastEvaluatedAt,
  ]);

  const activeMisconceptionSummaries: ActiveMisconceptionSummary[] =
    relevantMisconceptions
      .filter(isMisconceptionActive)
      .map((m) => ({
        id: m.id,
        label: m.label,
        severity: m.severity,
        status: m.status,
        lifecycleStage: mapMisconceptionStatusToStage(m.status),
      }));

  const nextVersion = (existingNode?.projectionVersion ?? 0) + 1;
  const resolvedSubject = params.subject ?? existingNode?.subject;

  return {
    ...coreNode,
    id: existingNode?.id ?? buildKnowledgeNodeId(userId, competency.id),
    userId,
    ...(resolvedSubject !== undefined ? { subject: resolvedSubject } : {}),
    freshnessStatus: confidenceResult.freshnessStatus,
    lastDemonstratedAt,
    activeMisconceptionSummaries,
    projectionVersion: nextVersion,
    lastInputTimestamp,
    projectedAt: nowIso,
    updatedAt: nowIso,
  };
}

export function checkProjectionWriteGuard(
  existing: PersistedKnowledgeNode | null | undefined,
  incoming: PersistedKnowledgeNode,
  expectedVersion?: number
): { allowed: true } | { allowed: false; reason: string } {
  if (
    expectedVersion !== undefined &&
    existing &&
    existing.projectionVersion !== expectedVersion
  ) {
    return {
      allowed: false,
      reason: `Expected projectionVersion ${expectedVersion}, but stored version is ${existing.projectionVersion}.`,
    };
  }
  if (
    expectedVersion !== undefined &&
    !existing &&
    expectedVersion !== 0
  ) {
    return {
      allowed: false,
      reason: `Expected existing node at version ${expectedVersion}, but node does not exist.`,
    };
  }

  if (existing?.lastInputTimestamp && incoming.lastInputTimestamp) {
    const existingMs = Date.parse(existing.lastInputTimestamp);
    const incomingMs = Date.parse(incoming.lastInputTimestamp);
    if (
      Number.isFinite(existingMs) &&
      Number.isFinite(incomingMs) &&
      incomingMs < existingMs
    ) {
      return {
        allowed: false,
        reason: `Stale projection rejected: incoming input timestamp (${incoming.lastInputTimestamp}) precedes stored input timestamp (${existing.lastInputTimestamp}).`,
      };
    }
  }

  return { allowed: true };
}

export function upsertPersistedKnowledgeNodeInList(
  nodes: PersistedKnowledgeNode[],
  incoming: PersistedKnowledgeNode,
  options?: { expectedVersion?: number }
): PersistedKnowledgeNode {
  const idx = nodes.findIndex((n) => n.competencyId === incoming.competencyId);
  const existing = idx >= 0 ? nodes[idx] : undefined;

  const guard = checkProjectionWriteGuard(
    existing,
    incoming,
    options?.expectedVersion
  );
  if (!guard.allowed) {
    throw new StaleKnowledgeNodeError(guard.reason);
  }

  const nextVersion =
    existing && incoming.projectionVersion <= existing.projectionVersion
      ? existing.projectionVersion + 1
      : incoming.projectionVersion;

  const saved: PersistedKnowledgeNode = {
    ...incoming,
    projectionVersion: nextVersion,
  };

  if (idx >= 0) {
    nodes[idx] = saved;
  } else {
    nodes.unshift(saved);
  }
  return saved;
}

export function truncateReasonSummary(summary: string): string {
  const cleaned = summary.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= MAX_REASON_SUMMARY_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, MAX_REASON_SUMMARY_CHARS - 3)}...`;
}

export function buildBoundedTeachingInteractionLog(input: {
  id?: string;
  userId: string;
  competencyId: string;
  learningPathId?: string;
  sessionId?: string;
  eventType: TeachingInteractionEventType;
  activeTaskKind?: ActiveTaskKind;
  postRemediationState?: PostRemediationVerificationState;
  ruleId?: string;
  action?: TeachingActionType;
  misconceptionId?: string;
  evidenceId?: string;
  reasonSummary: string;
  occurredAt?: string;
}): TeachingInteractionLog {
  const occurredAt = input.occurredAt || new Date().toISOString();
  return {
    id:
      input.id ||
      `tlog-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    userId: input.userId,
    competencyId: input.competencyId,
    ...(input.learningPathId ? { learningPathId: input.learningPathId } : {}),
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    eventType: input.eventType,
    ...(input.activeTaskKind ? { activeTaskKind: input.activeTaskKind } : {}),
    ...(input.postRemediationState
      ? { postRemediationState: input.postRemediationState }
      : {}),
    ...(input.ruleId ? { ruleId: input.ruleId } : {}),
    ...(input.action ? { action: input.action } : {}),
    ...(input.misconceptionId ? { misconceptionId: input.misconceptionId } : {}),
    ...(input.evidenceId ? { evidenceId: input.evidenceId } : {}),
    reasonSummary: truncateReasonSummary(input.reasonSummary),
    occurredAt,
  };
}

export function appendBoundedTeachingInteractionInList(
  logs: TeachingInteractionLog[],
  entry: TeachingInteractionLog,
  maxEntries = MAX_TEACHING_INTERACTIONS
): TeachingInteractionLog[] {
  const filtered = logs.filter((l) => l.id !== entry.id);
  filtered.unshift(entry);
  if (filtered.length > maxEntries) {
    return filtered.slice(0, maxEntries);
  }
  return filtered;
}

export function resolveCompetencyForEvidenceTarget(
  competencies: readonly Competency[],
  target: {
    competencyId?: string | null;
    objectiveId?: string | null;
    objectiveToCompetencyId?: ReadonlyMap<string, string>;
  }
): Competency | null {
  const resolvedId = resolveCompetencyIdForTarget(target);
  if (!resolvedId) return null;
  return competencies.find((c) => c.id === resolvedId) ?? null;
}

export { DEFAULT_FRESHNESS_POLICY };
