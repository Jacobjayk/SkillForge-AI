import type {
  Competency,
  CompetencyEvidenceInput,
  EvidenceMaturityLevel,
  FreshnessPolicy,
  KnowledgeNode,
  MisconceptionRecord,
  PrerequisiteHealthReport,
  PrerequisitePolicy,
  PrerequisiteRequirement,
  ProficiencyLevel,
  TransferStatus,
} from '../../shared/types';
import {
  deriveLegacyCompetencyStatus,
  getProficiencyRank,
  meetsProficiencyThreshold,
} from '../../src/utils/progression';
import {
  clampScore,
  classifyCompetencyRelevance,
  classifyEvidenceProvenance,
  compareEvidenceByCreatedAt,
  computeConfidenceScore,
  DEFAULT_FRESHNESS_POLICY,
  didEvidencePass,
} from './freshness';

const MS_PER_HOUR = 60 * 60 * 1000;
export const MIN_DISTINCT_SESSION_GAP_HOURS = 18;
export const STALE_PREREQUISITE_FRESHNESS_THRESHOLD =
  DEFAULT_FRESHNESS_POLICY.freshnessBase +
  DEFAULT_FRESHNESS_POLICY.freshnessWeight * DEFAULT_FRESHNESS_POLICY.staleThreshold;

/**
 * Resolves a competency identifier across namespaces.
 * CompetencyEvidence always persists Competency.id (never LessonObjective.id).
 * If a caller holds an objectiveId, resolve it through an explicit mapping first.
 */
export function resolveCompetencyIdForTarget(params: {
  competencyId?: string | null;
  objectiveId?: string | null;
  objectiveToCompetencyId?: ReadonlyMap<string, string>;
}): string | null {
  if (typeof params.competencyId === 'string' && params.competencyId.trim().length > 0) {
    return params.competencyId;
  }
  if (
    typeof params.objectiveId === 'string' &&
    params.objectiveId.trim().length > 0 &&
    params.objectiveToCompetencyId
  ) {
    const mapped = params.objectiveToCompetencyId.get(params.objectiveId);
    if (typeof mapped === 'string' && mapped.trim().length > 0) {
      return mapped;
    }
  }
  return null;
}

/**
 * Anti-cramming gate for Evidence Maturity:
 * Two passing rich unaided demonstrations count as distinct sessions only when
 * separated by >= 18 hours (and distinct sessionIds when both are provided).
 */
export function qualifiesAsDistinctLearningSession(
  previous: CompetencyEvidenceInput,
  next: CompetencyEvidenceInput,
  minGapHours = MIN_DISTINCT_SESSION_GAP_HOURS
): boolean {
  const prevMs = Date.parse(previous.createdAt);
  const nextMs = Date.parse(next.createdAt);

  if (!Number.isFinite(prevMs) || !Number.isFinite(nextMs)) {
    return false;
  }

  if (nextMs - prevMs < minGapHours * MS_PER_HOUR) {
    return false;
  }

  if (
    typeof previous.sessionId === 'string' &&
    previous.sessionId.trim().length > 0 &&
    typeof next.sessionId === 'string' &&
    next.sessionId.trim().length > 0
  ) {
    return previous.sessionId !== next.sessionId;
  }

  return true;
}

export function transitionMisconceptionRecord(
  record: MisconceptionRecord,
  action:
    | 'start_remediation'
    | 'submit_remediation'
    | 'verify_resolved'
    | 'fail_verification'
    | 're_detect',
  timestamp: string
): MisconceptionRecord {
  switch (action) {
    case 'start_remediation':
      return {
        ...record,
        status: 'remediating',
        lastUpdatedAt: timestamp,
      };
    case 'submit_remediation':
      return {
        ...record,
        status: 'pending_verification',
        lastUpdatedAt: timestamp,
      };
    case 'verify_resolved':
      return {
        ...record,
        status: 'resolved',
        resolvedAt: timestamp,
        lastUpdatedAt: timestamp,
      };
    case 'fail_verification':
      return {
        ...record,
        status: 'remediating',
        lastUpdatedAt: timestamp,
      };
    case 're_detect':
      return {
        ...record,
        status: record.status === 'resolved' ? 'recurred' : record.status,
        occurrenceCount: record.occurrenceCount + 1,
        resolvedAt: null,
        lastUpdatedAt: timestamp,
      };
  }
}

export function isMisconceptionActive(record: MisconceptionRecord): boolean {
  return record.status !== 'resolved';
}

export function projectKnowledgeNode(params: {
  competency: Competency;
  evidence: readonly CompetencyEvidenceInput[];
  misconceptions?: readonly MisconceptionRecord[];
  nowIso: string;
  freshnessPolicy?: Partial<FreshnessPolicy>;
  learnerIntroduced?: boolean;
}): KnowledgeNode {
  const { competency, evidence, nowIso } = params;
  const misconceptions = (params.misconceptions ?? []).filter(
    (m) => m.competencyId === competency.id
  );
  const activeMisconceptions = misconceptions.filter(isMisconceptionActive);
  const activeMisconceptionIds = activeMisconceptions.map((m) => m.id);

  const relevantSorted = [...evidence]
    .filter((ev) => classifyCompetencyRelevance(ev, competency.id) === 'relevant')
    .sort(compareEvidenceByCreatedAt);

  const confidenceResult = computeConfidenceScore(relevantSorted, {
    targetCompetencyId: competency.id,
    nowIso,
    initialProficiency:
      params.learnerIntroduced || competency.status === 'introduced'
        ? 'introduced'
        : 'not_started',
    freshnessPolicy: params.freshnessPolicy,
  });

  // 1. Project Evidence Maturity strictly from verified rich + unaided passing sessions >= 18h apart
  let distinctRichUnaidedSessions = 0;
  let lastRichUnaidedPass: CompetencyEvidenceInput | null = null;

  let anyVerifiedPass = false;
  let anyRichAssistedPass = false;
  let anyGuidedPracticalAssistedPass = false;
  let latestEvaluatedAt: string | null = competency.lastEvaluatedAt;

  for (const ev of relevantSorted) {
    if (typeof ev.score !== 'number' || !Number.isFinite(ev.score)) {
      continue;
    }
    const prov = classifyEvidenceProvenance(ev, competency.id);
    if (prov.sourceWeight <= 0) {
      continue;
    }

    if (
      !latestEvaluatedAt ||
      (Number.isFinite(Date.parse(ev.createdAt)) &&
        Date.parse(ev.createdAt) > Date.parse(latestEvaluatedAt))
    ) {
      latestEvaluatedAt = ev.createdAt;
    }

    const passed = didEvidencePass(ev);
    if (!passed) {
      continue;
    }

    anyVerifiedPass = true;

    if (prov.richness === 'rich' && prov.independence === 'unaided') {
      if (
        !lastRichUnaidedPass ||
        qualifiesAsDistinctLearningSession(lastRichUnaidedPass, ev)
      ) {
        distinctRichUnaidedSessions += 1;
        lastRichUnaidedPass = ev;
      }
    } else if (prov.richness === 'rich' || prov.richness === 'assisted_formative') {
      anyRichAssistedPass = true;
      if (ev.sourceType === 'exercise' || ev.sourceType === 'practical_lab') {
        anyGuidedPracticalAssistedPass = true;
      }
    }
  }

  const evidenceMaturity: EvidenceMaturityLevel =
    distinctRichUnaidedSessions >= 2
      ? 'repeatedly_demonstrated'
      : distinctRichUnaidedSessions === 1
        ? 'single_demonstration'
        : 'insufficient_evidence';

  // 2. Project Transfer Status orthogonally from verified transfer_unfamiliar evidence
  let latestTransferFailed = false;
  let richUnaidedTransferPassCount = 0;
  let latestRichUnaidedTransferScore = 0;

  for (const ev of relevantSorted) {
    if (ev.dimension !== 'transfer_unfamiliar') {
      continue;
    }
    const prov = classifyEvidenceProvenance(ev, competency.id);
    if (prov.sourceWeight <= 0) {
      continue;
    }
    const passed = didEvidencePass(ev);
    if (!passed) {
      latestTransferFailed = true;
      richUnaidedTransferPassCount = 0;
      latestRichUnaidedTransferScore = 0;
    } else if (prov.richness === 'rich' && prov.independence === 'unaided') {
      latestTransferFailed = false;
      richUnaidedTransferPassCount += 1;
      latestRichUnaidedTransferScore = clampScore(ev.score);
    }
  }

  let transferStatus: TransferStatus = 'not_tested';
  if (latestTransferFailed) {
    transferStatus = 'transfer_failing';
  } else if (richUnaidedTransferPassCount > 0) {
    if (
      (richUnaidedTransferPassCount >= 2 || latestRichUnaidedTransferScore >= 85) &&
      evidenceMaturity !== 'insufficient_evidence' &&
      confidenceResult.retentionFailureStreak === 0
    ) {
      transferStatus = 'transfer_established';
    } else {
      transferStatus = 'transfer_emerging';
    }
  }

  // 3. Project Proficiency orthogonally using explicit rank & provenance gates
  let proficiency: ProficiencyLevel;
  if (confidenceResult.validEvidenceCount === 0) {
    proficiency =
      params.learnerIntroduced || competency.status === 'introduced'
        ? 'introduced'
        : 'not_started';
  } else if (!anyVerifiedPass) {
    proficiency = 'attempted';
  } else if (confidenceResult.hasVerifiedRichUnaidedPass) {
    if (confidenceResult.retentionFailureStreak >= 2) {
      proficiency = 'practising';
    } else if (confidenceResult.retentionFailureStreak === 1) {
      proficiency = 'demonstrated_independently';
    } else if (
      evidenceMaturity === 'repeatedly_demonstrated' &&
      transferStatus === 'transfer_established' &&
      confidenceResult.confidenceScore >= 85 &&
      activeMisconceptions.length === 0
    ) {
      proficiency = 'mastered';
    } else if (
      evidenceMaturity === 'repeatedly_demonstrated' &&
      confidenceResult.confidenceScore >= 75 &&
      !activeMisconceptions.some((m) => m.severity === 'high')
    ) {
      proficiency = 'demonstrated_repeatedly';
    } else {
      proficiency = 'demonstrated_independently';
    }
  } else if (anyRichAssistedPass) {
    proficiency = anyGuidedPracticalAssistedPass
      ? 'demonstrated_with_guidance'
      : 'demonstrated_with_assistance';
  } else {
    // Only objective_only, ambiguous_legacy, or degraded fallback passes exist
    proficiency = 'practising';
  }

  const legacyStatusProjection = deriveLegacyCompetencyStatus({
    proficiency,
    evidenceMaturity,
    transferStatus,
    retentionFailureStreak: confidenceResult.retentionFailureStreak,
  });

  return {
    competencyId: competency.id,
    learningPathId: competency.learningPathId,
    code: competency.code,
    title: competency.title,
    proficiency,
    evidenceMaturity,
    transferStatus,
    confidenceScore: confidenceResult.confidenceScore,
    freshnessScale: confidenceResult.freshnessScale,
    retentionFailureStreak: confidenceResult.retentionFailureStreak,
    distinctRichUnaidedSessions,
    activeMisconceptionIds,
    hasVerifiedRichUnaidedPass: confidenceResult.hasVerifiedRichUnaidedPass,
    appliedConfidenceCap: confidenceResult.appliedCap,
    lastEvaluatedAt: latestEvaluatedAt,
    legacyStatusProjection,
  };
}

export function evaluatePrerequisiteHealth(
  requirements: readonly PrerequisiteRequirement[],
  nodeByCompetencyId: ReadonlyMap<string, KnowledgeNode>,
  policy: PrerequisitePolicy
): PrerequisiteHealthReport {
  const unhealthyPrerequisites: PrerequisiteHealthReport['unhealthyPrerequisites'] = [];

  for (const req of requirements) {
    const minProf = req.minProficiency ?? policy.minPrerequisiteProficiency;
    const minConf = req.minConfidence ?? policy.minPrerequisiteConfidence;
    const node = nodeByCompetencyId.get(req.competencyId);

    if (!node) {
      unhealthyPrerequisites.push({
        competencyId: req.competencyId,
        status: 'unmet',
        reason: 'Prerequisite competency node has not been evaluated.',
      });
      continue;
    }

    if (
      !meetsProficiencyThreshold(node.proficiency, minProf) ||
      node.confidenceScore < minConf
    ) {
      unhealthyPrerequisites.push({
        competencyId: req.competencyId,
        status: 'unmet',
        reason: `Prerequisite ${node.code} at ${node.proficiency} (rank ${getProficiencyRank(node.proficiency)}, confidence ${node.confidenceScore}%) is below required ${minProf} (>= ${minConf}%).`,
      });
      continue;
    }

    if (node.retentionFailureStreak >= 2) {
      unhealthyPrerequisites.push({
        competencyId: req.competencyId,
        status: 'unmet',
        reason: `Prerequisite ${node.code} has ${node.retentionFailureStreak} consecutive retention check failures — complete a review check to re-verify.`,
      });
      continue;
    }

    if (node.activeMisconceptionIds.length > 0) {
      unhealthyPrerequisites.push({
        competencyId: req.competencyId,
        status: 'unmet',
        reason: `Prerequisite ${node.code} has ${node.activeMisconceptionIds.length} unresolved misconception(s) — pass an independent practice check on ${node.code} to resolve.`,
      });
      continue;
    }

    if (node.freshnessScale > 0 && node.freshnessScale < STALE_PREREQUISITE_FRESHNESS_THRESHOLD) {
      unhealthyPrerequisites.push({
        competencyId: req.competencyId,
        status: 'stale',
        reason: `Prerequisite ${node.code} freshness (${node.freshnessScale.toFixed(2)}) dropped below ${STALE_PREREQUISITE_FRESHNESS_THRESHOLD}.`,
      });
    }
  }

  return {
    allHealthy: unhealthyPrerequisites.length === 0,
    unhealthyPrerequisites,
  };
}
