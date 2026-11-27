import type {
  CompetencyEvidence,
  CompetencyEvidenceInput,
  CompetencyRelevance,
  ConfidenceComputationResult,
  EvidenceProvenanceClassification,
  EvidenceRichnessClass,
  FreshnessPolicy,
  FreshnessStatus,
  NormalizedIndependence,
  ProficiencyLevel,
  VerificationMechanism,
} from '../../shared/types';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const DEFAULT_FRESHNESS_POLICY: Readonly<FreshnessPolicy> = {
  halfLifeDays: 14,
  gracePeriodDays: 1,
  staleThreshold: 0.6,
  reassessmentThreshold: 0.35,
  freshnessBase: 0.4,
  freshnessWeight: 0.6,
  sequenceRecencyDecayBase: 0.8,
  recentWindowDays: 14,
  recentFailureBoost: 1.15,
  volumeBase: 0.65,
  volumeRampSpan: 0.35,
  volumeSaturationPasses: 3,
  assistedScoreMultiplier: 0.65,
  unknownIndepScoreMultiplier: 0.65,
  retentionPenaltyBase: 0.7,
  maxAssistedOnlyConfidenceCap: 70,
  maxObjectiveOnlyConfidenceCap: 65,
};

export const RESTORED_SOURCE_WEIGHTS = {
  project: 1.25,
  practical_lab: 1.15,
  assessment_mixed: 1.0,
  retention_review_mixed: 1.0,
  exercise_practical: 0.8,
  objective_only: 0.75,
  ambiguous_legacy: 0.75,
  mentor_review: 0.65,
  unsupported: 0.5,
} as const;

const KNOWN_SOURCE_TYPES = new Set<CompetencyEvidence['sourceType']>([
  'assessment',
  'exercise',
  'mentor_review',
  'project',
  'retention_review',
  'practical_lab',
]);

const RETENTION_RECOVERY_SOURCES = new Set<string>([
  'retention_review',
  'assessment',
  'practical_lab',
  'project',
]);

export function mergeFreshnessPolicy(
  override?: Partial<FreshnessPolicy>
): FreshnessPolicy {
  return {
    ...DEFAULT_FRESHNESS_POLICY,
    ...(override ?? {}),
  };
}

export function clampScore(rawScore: number): number {
  if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) {
    return 0;
  }
  return Math.max(0, Math.min(100, rawScore));
}

export function didEvidencePass(ev: CompetencyEvidenceInput): boolean {
  const score = clampScore(ev.score);
  if (ev.passed === false) return false;
  if (ev.passed === true) return score >= 60;
  return score >= 70;
}

export function normalizeIndependence(
  ev: CompetencyEvidenceInput
): NormalizedIndependence {
  if (ev.sourceType === 'mentor_review') {
    return 'assisted';
  }
  if (ev.assisted === false) return 'unaided';
  if (ev.assisted === true) return 'assisted';
  return 'unknown';
}

export function classifyCompetencyRelevance(
  ev: CompetencyEvidenceInput,
  targetCompetencyId: string
): CompetencyRelevance {
  if (
    typeof targetCompetencyId !== 'string' ||
    targetCompetencyId.trim().length === 0 ||
    typeof ev.competencyId !== 'string' ||
    ev.competencyId.trim().length === 0
  ) {
    return 'irrelevant';
  }
  return ev.competencyId === targetCompetencyId ? 'relevant' : 'irrelevant';
}

export function classifyVerificationMechanism(
  ev: CompetencyEvidenceInput
): VerificationMechanism {
  switch (ev.verificationType) {
    case 'sandbox_execution':
      return 'sandbox_execution';
    case 'ai_rubric':
      return 'ai_rubric';
    case 'deterministic':
      return 'deterministic';
    case 'self_check':
      return 'self_check';
    default:
      return 'missing_or_unsupported';
  }
}

function hasValidOptionalScope(scope: unknown): boolean {
  return (
    scope === undefined ||
    scope === null ||
    scope === 'objective_only' ||
    scope === 'mixed_or_practical'
  );
}

export function classifyEvidenceRichness(
  ev: CompetencyEvidenceInput
): EvidenceRichnessClass {
  const mechanism = classifyVerificationMechanism(ev);

  if (mechanism === 'missing_or_unsupported' || !hasValidOptionalScope(ev.evidenceScope)) {
    return 'unsupported';
  }

  if (mechanism === 'self_check') {
    return 'non_verified_self_check';
  }

  if (!KNOWN_SOURCE_TYPES.has(ev.sourceType as CompetencyEvidence['sourceType'])) {
    return 'unsupported';
  }

  if (ev.sourceType === 'mentor_review' && mechanism !== 'deterministic') {
    return 'assisted_formative';
  }

  if (ev.evidenceScope === 'objective_only') {
    return 'objective_only';
  }

  if (mechanism === 'deterministic') {
    return 'objective_only';
  }

  if (ev.evidenceScope === 'mixed_or_practical') {
    return 'rich';
  }

  return 'ambiguous_legacy';
}

export function getRestoredSourceWeight(
  ev: CompetencyEvidenceInput,
  richness: EvidenceRichnessClass,
  mechanism: VerificationMechanism
): number {
  if (
    richness === 'non_verified_self_check' ||
    mechanism === 'missing_or_unsupported' ||
    !hasValidOptionalScope(ev.evidenceScope)
  ) {
    return 0;
  }

  if (richness === 'unsupported') {
    return RESTORED_SOURCE_WEIGHTS.unsupported;
  }
  if (richness === 'assisted_formative') {
    return RESTORED_SOURCE_WEIGHTS.mentor_review;
  }
  if (richness === 'objective_only') {
    return RESTORED_SOURCE_WEIGHTS.objective_only;
  }
  if (richness === 'ambiguous_legacy') {
    return RESTORED_SOURCE_WEIGHTS.ambiguous_legacy;
  }

  switch (ev.sourceType) {
    case 'project':
      return RESTORED_SOURCE_WEIGHTS.project;
    case 'practical_lab':
      return RESTORED_SOURCE_WEIGHTS.practical_lab;
    case 'assessment':
      return RESTORED_SOURCE_WEIGHTS.assessment_mixed;
    case 'retention_review':
      return RESTORED_SOURCE_WEIGHTS.retention_review_mixed;
    case 'exercise':
      return RESTORED_SOURCE_WEIGHTS.exercise_practical;
    default:
      return RESTORED_SOURCE_WEIGHTS.unsupported;
  }
}

export function getEffectivePassWeight(
  ev: CompetencyEvidenceInput,
  richness: EvidenceRichnessClass,
  independence: NormalizedIndependence,
  mechanism: VerificationMechanism
): number {
  if (
    richness === 'non_verified_self_check' ||
    mechanism === 'missing_or_unsupported' ||
    !didEvidencePass(ev)
  ) {
    return 0;
  }

  if (richness === 'rich') {
    return independence === 'unaided' ? 1.0 : 0.5;
  }
  if (richness === 'assisted_formative') {
    return 0.5;
  }
  if (richness === 'objective_only' || richness === 'ambiguous_legacy') {
    return independence === 'unaided' ? 0.5 : 0.25;
  }
  if (richness === 'unsupported') {
    return 0.25;
  }
  return 0;
}

export function isRetentionRecoveryEligibleSource(
  ev: CompetencyEvidenceInput,
  provenance?: Pick<
    EvidenceProvenanceClassification,
    'relevance' | 'richness' | 'independence'
  >
): boolean {
  const richness = provenance?.richness ?? classifyEvidenceRichness(ev);
  const independence = provenance?.independence ?? normalizeIndependence(ev);
  const relevance = provenance?.relevance ?? 'relevant';

  if (relevance !== 'relevant' || richness !== 'rich' || independence !== 'unaided') {
    return false;
  }
  return RETENTION_RECOVERY_SOURCES.has(ev.sourceType);
}

export function classifyEvidenceProvenance(
  ev: CompetencyEvidenceInput,
  targetCompetencyId: string
): EvidenceProvenanceClassification {
  const relevance = classifyCompetencyRelevance(ev, targetCompetencyId);
  const mechanism = classifyVerificationMechanism(ev);
  const richness = classifyEvidenceRichness(ev);
  const independence = normalizeIndependence(ev);
  const sourceWeight =
    relevance === 'irrelevant'
      ? 0
      : getRestoredSourceWeight(ev, richness, mechanism);
  const effectivePassWeight =
    relevance === 'irrelevant'
      ? 0
      : getEffectivePassWeight(ev, richness, independence, mechanism);
  const retentionRecoveryEligible =
    isRetentionRecoveryEligibleSource(ev, { relevance, richness, independence }) &&
    didEvidencePass(ev);

  return {
    relevance,
    mechanism,
    richness,
    independence,
    sourceWeight,
    effectivePassWeight,
    retentionRecoveryEligible,
  };
}

export function computeEvidenceFreshness(
  createdAtIso: string,
  nowIso: string,
  policy: FreshnessPolicy
): { freshness: number; ageDays: number; effectiveAgeDays: number; validTimestamp: boolean } {
  const createdMs = Date.parse(createdAtIso);
  const nowMs = Date.parse(nowIso);

  if (!Number.isFinite(createdMs) || !Number.isFinite(nowMs)) {
    return {
      freshness: 0,
      ageDays: Number.POSITIVE_INFINITY,
      effectiveAgeDays: Number.POSITIVE_INFINITY,
      validTimestamp: false,
    };
  }

  const ageDays = Math.max(0, (nowMs - createdMs) / MS_PER_DAY);
  const effectiveAgeDays = Math.max(0, ageDays - Math.max(0, policy.gracePeriodDays));
  const freshness = Math.pow(
    0.5,
    effectiveAgeDays / Math.max(1e-6, policy.halfLifeDays)
  );

  return {
    freshness: Math.max(0, Math.min(1, freshness)),
    ageDays,
    effectiveAgeDays,
    validTimestamp: true,
  };
}

export function classifyFreshnessStatus(
  weightedFreshness: number,
  policy: FreshnessPolicy
): FreshnessStatus {
  if (weightedFreshness < policy.reassessmentThreshold) {
    return 'needs_reassessment';
  }
  if (weightedFreshness < policy.staleThreshold) {
    return 'stale';
  }
  return 'fresh';
}

export function compareEvidenceByCreatedAt(
  a: Pick<CompetencyEvidenceInput, 'createdAt' | 'id'>,
  b: Pick<CompetencyEvidenceInput, 'createdAt' | 'id'>
): number {
  const aMs = Date.parse(a.createdAt);
  const bMs = Date.parse(b.createdAt);
  const aFinite = Number.isFinite(aMs);
  const bFinite = Number.isFinite(bMs);
  if (aFinite && bFinite) {
    if (aMs !== bMs) return aMs - bMs;
    return a.id.localeCompare(b.id);
  }
  if (!aFinite && !bFinite) return a.id.localeCompare(b.id);
  return aFinite ? 1 : -1;
}

export function computeRetentionFailureStreak(
  evidenceList: readonly CompetencyEvidenceInput[],
  targetCompetencyId: string
): number {
  const sorted = [...evidenceList]
    .filter((ev) => classifyCompetencyRelevance(ev, targetCompetencyId) === 'relevant')
    .sort(compareEvidenceByCreatedAt);

  let streak = 0;
  for (const ev of sorted) {
    if (typeof ev.score !== 'number' || !Number.isFinite(ev.score)) {
      continue;
    }
    const prov = classifyEvidenceProvenance(ev, targetCompetencyId);
    if (prov.sourceWeight === 0) {
      continue;
    }

    const passed = didEvidencePass(ev);
    if (ev.sourceType === 'retention_review' && !passed) {
      streak += 1;
    } else if (passed && prov.retentionRecoveryEligible) {
      streak = 0;
    }
  }
  return streak;
}

export function computeConfidenceScore(
  evidenceList: readonly CompetencyEvidenceInput[],
  options: {
    targetCompetencyId: string;
    nowIso: string;
    initialProficiency?: ProficiencyLevel;
    freshnessPolicy?: Partial<FreshnessPolicy>;
  }
): ConfidenceComputationResult {
  const policy = mergeFreshnessPolicy(options.freshnessPolicy);
  const retentionFailureStreak = computeRetentionFailureStreak(
    evidenceList,
    options.targetCompetencyId
  );
  const retentionPenaltyFactor = Math.pow(
    policy.retentionPenaltyBase,
    retentionFailureStreak
  );

  // Filter valid scored & verifiable relevant events, then sort descending (index 0 = most recent)
  const validDesc = evidenceList
    .filter((ev) => typeof ev.score === 'number' && Number.isFinite(ev.score))
    .map((ev) => ({
      ev,
      prov: classifyEvidenceProvenance(ev, options.targetCompetencyId),
    }))
    .filter(({ prov }) => prov.relevance === 'relevant' && prov.sourceWeight > 0)
    .sort((a, b) => -compareEvidenceByCreatedAt(a.ev, b.ev));

  if (validDesc.length === 0) {
    const emptyCap = options.initialProficiency === 'introduced' ? 15 : 0;
    return {
      confidenceScore: emptyCap,
      rawConfidence: 0,
      baseWeightedScore: 0,
      effectivePassCount: 0,
      volumeFactor: 0,
      weightedFreshness: 0,
      freshnessScale: 0,
      freshnessStatus: 'needs_reassessment',
      retentionFailureStreak,
      retentionPenaltyFactor,
      appliedCap: emptyCap,
      hasVerifiedRichUnaidedPass: false,
      validEvidenceCount: 0,
    };
  }

  let weightedScoreSum = 0;
  let weightedFreshnessSum = 0;
  let fallbackScoreSum = 0;
  let fallbackSequenceSum = 0;
  let totalWeight = 0;
  let effectivePassCount = 0;

  let hasVerifiedRichUnaidedPass = false;
  let hasAssistedOrFormativeRichPass = false;
  let hasObjectiveOrAmbiguousPass = false;

  for (let i = 0; i < validDesc.length; i += 1) {
    const { ev, prov } = validDesc[i];
    const clampedScore = clampScore(ev.score);
    const passed = didEvidencePass(ev);
    const independenceMult =
      prov.independence === 'unaided'
        ? 1.0
        : prov.independence === 'assisted'
          ? policy.assistedScoreMultiplier
          : policy.unknownIndepScoreMultiplier;
    const effectiveScore = clampedScore * independenceMult;

    const { freshness, ageDays } = computeEvidenceFreshness(
      ev.createdAt,
      options.nowIso,
      policy
    );
    const sequenceWeight = Math.pow(policy.sequenceRecencyDecayBase, i);
    const failureBoost =
      !passed && ageDays <= policy.recentWindowDays ? policy.recentFailureBoost : 1.0;

    const eventWeight = prov.sourceWeight * sequenceWeight * freshness * failureBoost;

    weightedScoreSum += effectiveScore * eventWeight;
    weightedFreshnessSum += freshness * eventWeight;
    totalWeight += eventWeight;

    const fallbackWeight = prov.sourceWeight * sequenceWeight * failureBoost;
    fallbackScoreSum += effectiveScore * fallbackWeight;
    fallbackSequenceSum += fallbackWeight;

    effectivePassCount += prov.effectivePassWeight;

    if (passed) {
      if (prov.richness === 'rich' && prov.independence === 'unaided') {
        hasVerifiedRichUnaidedPass = true;
      } else if (
        prov.richness === 'rich' ||
        prov.richness === 'assisted_formative'
      ) {
        hasAssistedOrFormativeRichPass = true;
      } else {
        hasObjectiveOrAmbiguousPass = true;
      }
    }
  }

  const baseWeightedScore =
    totalWeight > 0
      ? weightedScoreSum / totalWeight
      : fallbackSequenceSum > 0
        ? fallbackScoreSum / fallbackSequenceSum
        : 0;
  const weightedFreshness = totalWeight > 0 ? weightedFreshnessSum / totalWeight : 0;
  const freshnessScale =
    policy.freshnessBase + policy.freshnessWeight * weightedFreshness;
  const freshnessStatus = classifyFreshnessStatus(weightedFreshness, policy);

  const volumeFactor = Math.min(
    1,
    policy.volumeBase +
      (policy.volumeRampSpan *
        Math.min(effectivePassCount, policy.volumeSaturationPasses)) /
        Math.max(1e-6, policy.volumeSaturationPasses)
  );

  let appliedCap = 100;
  if (!hasVerifiedRichUnaidedPass) {
    if (hasAssistedOrFormativeRichPass) {
      appliedCap = policy.maxAssistedOnlyConfidenceCap;
    } else if (hasObjectiveOrAmbiguousPass) {
      appliedCap = policy.maxObjectiveOnlyConfidenceCap;
    } else {
      appliedCap = policy.maxObjectiveOnlyConfidenceCap;
    }
  }

  const rawConfidence =
    baseWeightedScore * volumeFactor * freshnessScale * retentionPenaltyFactor;
  const confidenceScore = Math.max(
    0,
    Math.min(appliedCap, Math.round(rawConfidence))
  );

  return {
    confidenceScore,
    rawConfidence,
    baseWeightedScore,
    effectivePassCount,
    volumeFactor,
    weightedFreshness,
    freshnessScale,
    freshnessStatus,
    retentionFailureStreak,
    retentionPenaltyFactor,
    appliedCap,
    hasVerifiedRichUnaidedPass,
    validEvidenceCount: validDesc.length,
  };
}
