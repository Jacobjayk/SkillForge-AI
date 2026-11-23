import test from 'node:test';
import assert from 'node:assert/strict';
import type { CompetencyEvidenceInput } from '../../../shared/types';
import {
  classifyCompetencyRelevance,
  classifyEvidenceProvenance,
  classifyEvidenceRichness,
  classifyFreshnessStatus,
  computeConfidenceScore,
  computeEvidenceFreshness,
  DEFAULT_FRESHNESS_POLICY,
  isRetentionRecoveryEligibleSource,
  normalizeIndependence,
  RESTORED_SOURCE_WEIGHTS,
} from '../freshness';

const NOW = '2026-11-19T12:00:00.000Z';

function makeEvidence(
  overrides: Partial<CompetencyEvidenceInput> = {}
): CompetencyEvidenceInput {
  return {
    id: overrides.id ?? 'ev-1',
    competencyId: 'comp-1',
    sourceType: 'assessment',
    verificationType: 'ai_rubric',
    assisted: false,
    score: 90,
    passed: true,
    evidenceScope: 'mixed_or_practical',
    createdAt: NOW,
    ...overrides,
  };
}

test('restored source weights preserve exact canonical hierarchy', () => {
  assert.deepEqual(RESTORED_SOURCE_WEIGHTS, {
    project: 1.25,
    practical_lab: 1.15,
    assessment_mixed: 1.0,
    retention_review_mixed: 1.0,
    exercise_practical: 0.8,
    objective_only: 0.75,
    ambiguous_legacy: 0.75,
    mentor_review: 0.65,
    unsupported: 0.5,
  });

  const projProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'project', verificationType: 'sandbox_execution' }),
    'comp-1'
  );
  const labProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'practical_lab', verificationType: 'sandbox_execution' }),
    'comp-1'
  );
  const assessProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'assessment', verificationType: 'ai_rubric' }),
    'comp-1'
  );
  const retProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'retention_review', verificationType: 'ai_rubric' }),
    'comp-1'
  );
  const exProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'exercise', verificationType: 'ai_rubric' }),
    'comp-1'
  );
  const mentorProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'mentor_review', verificationType: 'ai_rubric', assisted: true }),
    'comp-1'
  );
  const customSourceProv = classifyEvidenceProvenance(
    makeEvidence({ sourceType: 'external_peer_review', verificationType: 'ai_rubric' }),
    'comp-1'
  );

  assert.equal(projProv.sourceWeight, 1.25);
  assert.equal(labProv.sourceWeight, 1.15);
  assert.equal(assessProv.sourceWeight, 1.0);
  assert.equal(retProv.sourceWeight, 1.0);
  assert.equal(exProv.sourceWeight, 0.8);
  assert.equal(mentorProv.sourceWeight, 0.65);
  assert.equal(customSourceProv.sourceWeight, 0.5);
});

test('empty evidence gives 15 solely for passive introduced state and 0 otherwise', () => {
  const introduced = computeConfidenceScore([], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
    initialProficiency: 'introduced',
  });
  assert.equal(introduced.confidenceScore, 15);
  assert.equal(introduced.appliedCap, 15);
  assert.equal(introduced.rawConfidence, 0);

  const notStarted = computeConfidenceScore([], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
    initialProficiency: 'not_started',
  });
  assert.equal(notStarted.confidenceScore, 0);
  assert.equal(notStarted.appliedCap, 0);
});

test('missing assistance metadata defaults conservatively to unknown (capped <= 70, never unaided)', () => {
  const evUndefined = makeEvidence({ assisted: undefined, score: 100 });
  const evNull = makeEvidence({ assisted: null, score: 100 });

  assert.equal(normalizeIndependence(evUndefined), 'unknown');
  assert.equal(normalizeIndependence(evNull), 'unknown');

  const result = computeConfidenceScore([evUndefined], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });

  assert.equal(result.hasVerifiedRichUnaidedPass, false);
  assert.equal(result.appliedCap, DEFAULT_FRESHNESS_POLICY.maxAssistedOnlyConfidenceCap);
  assert.ok(result.confidenceScore <= 70);
  // 100 * 0.65 (unknown mult) * (0.65 + 0.35 * (0.5 / 3)) = 46.04 -> 46
  assert.equal(result.confidenceScore, 46);
});

test('Provenance 1 & 2: legacy ambiguous AI-rubric retention_review & exercise stay capped <= 65 at 0.75 weight without streak reset', () => {
  const failedRet = makeEvidence({
    id: 'ret-fail',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    dimension: 'knowledge_retention',
    evidenceScope: 'mixed_or_practical',
    score: 40,
    passed: false,
    createdAt: '2026-11-17T12:00:00.000Z',
  });

  const legacyRet = makeEvidence({
    id: 'ret-legacy',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    dimension: 'knowledge_retention',
    evidenceScope: undefined,
    assisted: false,
    score: 92,
    passed: true,
    createdAt: '2026-11-19T10:00:00.000Z',
  });

  const legacyEx = makeEvidence({
    id: 'ex-legacy',
    sourceType: 'exercise',
    verificationType: 'ai_rubric',
    evidenceScope: null,
    assisted: false,
    score: 95,
    passed: true,
  });

  const retProv = classifyEvidenceProvenance(legacyRet, 'comp-1');
  const exProv = classifyEvidenceProvenance(legacyEx, 'comp-1');

  assert.equal(retProv.richness, 'ambiguous_legacy');
  assert.equal(retProv.sourceWeight, 0.75);
  assert.equal(retProv.effectivePassWeight, 0.5);
  assert.equal(retProv.retentionRecoveryEligible, false);

  assert.equal(exProv.richness, 'ambiguous_legacy');
  assert.equal(exProv.sourceWeight, 0.75);
  assert.equal(exProv.effectivePassWeight, 0.5);

  const retResult = computeConfidenceScore([failedRet, legacyRet], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(retResult.retentionFailureStreak, 1);
  assert.equal(retResult.hasVerifiedRichUnaidedPass, false);
  assert.equal(retResult.appliedCap, 65);
  assert.ok(retResult.confidenceScore <= 65);

  const exResult = computeConfidenceScore([legacyEx], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(exResult.hasVerifiedRichUnaidedPass, false);
  assert.equal(exResult.appliedCap, 65);
  assert.ok(exResult.confidenceScore <= 65);
});

test('Provenance 3 & 4: explicit objective_only retention_review cannot lift cap/streak, whereas explicit mixed_or_practical retention_review recovers streak and lifts cap', () => {
  const failedRet = makeEvidence({
    id: 'ret-fail',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 40,
    passed: false,
    createdAt: '2026-11-17T12:00:00.000Z',
  });

  const objectiveRet = makeEvidence({
    id: 'ret-obj',
    sourceType: 'retention_review',
    verificationType: 'deterministic',
    evidenceScope: 'objective_only',
    score: 95,
    passed: true,
    createdAt: '2026-11-19T11:00:00.000Z',
  });

  const objOutcome = computeConfidenceScore([failedRet, objectiveRet], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(classifyEvidenceRichness(objectiveRet), 'objective_only');
  assert.equal(isRetentionRecoveryEligibleSource(objectiveRet), false);
  assert.equal(objOutcome.retentionFailureStreak, 1);
  assert.equal(objOutcome.hasVerifiedRichUnaidedPass, false);
  assert.equal(objOutcome.appliedCap, 65);

  const mixedRet = makeEvidence({
    id: 'ret-mixed',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    dimension: 'transfer_unfamiliar',
    score: 92,
    passed: true,
    createdAt: '2026-11-19T11:00:00.000Z',
  });

  const mixedOutcome = computeConfidenceScore([failedRet, mixedRet], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(classifyEvidenceRichness(mixedRet), 'rich');
  assert.equal(isRetentionRecoveryEligibleSource(mixedRet), true);
  assert.equal(mixedOutcome.retentionFailureStreak, 0);
  assert.equal(mixedOutcome.hasVerifiedRichUnaidedPass, true);
  assert.equal(mixedOutcome.appliedCap, 100);
});

test('Provenance 5: explicit practical exercise lifts confidence cap (weight 0.80) but does not reset retention failure streak', () => {
  const failedRet = makeEvidence({
    id: 'ret-fail',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 45,
    passed: false,
    createdAt: '2026-11-18T12:00:00.000Z',
  });
  const richEx = makeEvidence({
    id: 'ex-rich',
    sourceType: 'exercise',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 90,
    passed: true,
    createdAt: NOW,
  });

  const prov = classifyEvidenceProvenance(richEx, 'comp-1');
  assert.equal(prov.richness, 'rich');
  assert.equal(prov.sourceWeight, 0.8);
  assert.equal(prov.retentionRecoveryEligible, false);

  const res = computeConfidenceScore([failedRet, richEx], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(res.hasVerifiedRichUnaidedPass, true);
  assert.equal(res.appliedCap, 100);
  assert.equal(res.retentionFailureStreak, 1);
});

test('Provenance 6: sandbox_execution requires explicit mixed_or_practical scope AND matching competencyId', () => {
  const matchingLab = makeEvidence({
    id: 'lab-ok',
    competencyId: 'comp-1',
    sourceType: 'practical_lab',
    verificationType: 'sandbox_execution',
    evidenceScope: 'mixed_or_practical',
    score: 95,
    passed: true,
  });
  const unscopedLab = makeEvidence({
    id: 'lab-unscoped',
    competencyId: 'comp-1',
    sourceType: 'practical_lab',
    verificationType: 'sandbox_execution',
    evidenceScope: undefined,
    score: 100,
    passed: true,
  });
  const mismatchedLab = makeEvidence({
    id: 'lab-other',
    competencyId: 'comp-2',
    sourceType: 'practical_lab',
    verificationType: 'sandbox_execution',
    evidenceScope: 'mixed_or_practical',
    score: 100,
    passed: true,
  });

  assert.equal(classifyCompetencyRelevance(matchingLab, 'comp-1'), 'relevant');
  assert.equal(classifyEvidenceRichness(matchingLab), 'rich');
  assert.equal(classifyEvidenceRichness(unscopedLab), 'ambiguous_legacy');
  assert.equal(classifyCompetencyRelevance(mismatchedLab, 'comp-1'), 'irrelevant');

  // Unscoped sandbox execution stays capped <= 65
  const unscopedScore = computeConfidenceScore([unscopedLab], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(unscopedScore.hasVerifiedRichUnaidedPass, false);
  assert.equal(unscopedScore.appliedCap, 65);
  assert.ok(unscopedScore.confidenceScore <= 65);

  // Mismatched competency lab is completely ignored
  const mismatchedScore = computeConfidenceScore([mismatchedLab], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(mismatchedScore.validEvidenceCount, 0);
  assert.equal(mismatchedScore.confidenceScore, 0);
});

test('Provenance 7 & 8: assisted practical stays capped at 70; self_check and missing verification contribute zero credit', () => {
  const assistedLab = makeEvidence({
    sourceType: 'practical_lab',
    verificationType: 'sandbox_execution',
    evidenceScope: 'mixed_or_practical',
    assisted: true,
    score: 100,
    passed: true,
  });
  const assistedRes = computeConfidenceScore([assistedLab], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(assistedRes.appliedCap, 70);
  assert.equal(assistedRes.hasVerifiedRichUnaidedPass, false);
  assert.ok(assistedRes.confidenceScore <= 70);

  const selfCheck = makeEvidence({
    verificationType: 'self_check',
    score: 100,
    passed: true,
  });
  const missingVerif = makeEvidence({
    verificationType: undefined,
    score: 100,
    passed: true,
  });
  assert.equal(classifyEvidenceRichness(selfCheck), 'non_verified_self_check');
  assert.equal(classifyEvidenceRichness(missingVerif), 'unsupported');

  const unverifiedRes = computeConfidenceScore([selfCheck, missingVerif], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
    initialProficiency: 'introduced',
  });
  assert.equal(unverifiedRes.validEvidenceCount, 0);
  assert.equal(unverifiedRes.confidenceScore, 15);
});

test('freshness grace period (1d), half-life (14d), thresholds (0.60/0.35), and 0.4 + 0.6 * freshness scaling', () => {
  // Within 1-day grace period -> freshness = 1.0, scale = 1.0, status = fresh
  const grace = computeEvidenceFreshness(
    '2026-11-18T18:00:00.000Z',
    NOW, // 18h elapsed <= 1 day
    DEFAULT_FRESHNESS_POLICY
  );
  assert.equal(grace.freshness, 1);
  assert.equal(classifyFreshnessStatus(grace.freshness, DEFAULT_FRESHNESS_POLICY), 'fresh');

  // Exactly 1d grace + 14d half-life = 15 days -> freshness = 0.50 (< 0.60 stale, >= 0.35)
  const atHalfLife = computeEvidenceFreshness(
    '2026-11-04T12:00:00.000Z',
    NOW,
    DEFAULT_FRESHNESS_POLICY
  );
  assert.ok(Math.abs(atHalfLife.freshness - 0.5) < 1e-9);
  assert.equal(
    classifyFreshnessStatus(atHalfLife.freshness, DEFAULT_FRESHNESS_POLICY),
    'stale'
  );

  // At 24 days (23d effective = 0.320 < 0.35) -> needs_reassessment
  const passVeryStale = makeEvidence({
    id: 'p-old',
    createdAt: '2026-10-26T12:00:00.000Z',
    score: 100,
  });
  const staleOutcome = computeConfidenceScore([passVeryStale], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });
  assert.equal(staleOutcome.freshnessStatus, 'needs_reassessment');
  assert.ok(staleOutcome.weightedFreshness < 0.35);
  assert.ok(
    Math.abs(
      staleOutcome.freshnessScale - (0.4 + 0.6 * staleOutcome.weightedFreshness)
    ) < 1e-9
  );
  assert.ok(staleOutcome.freshnessScale >= 0.4);
});

test('volume factor formula min(1, 0.65 + 0.35 * min(kEff, 3) / 3) boundary values', () => {
  const onePass = computeConfidenceScore(
    [makeEvidence({ id: 'p1', score: 100, createdAt: NOW })],
    { targetCompetencyId: 'comp-1', nowIso: NOW }
  );
  // kEff = 1 -> 0.65 + 0.35/3 = 0.7667 -> confidence 77
  assert.ok(Math.abs(onePass.volumeFactor - (0.65 + 0.35 / 3)) < 1e-9);
  assert.equal(onePass.confidenceScore, 77);

  const twoPasses = computeConfidenceScore(
    [
      makeEvidence({ id: 'p1', score: 100, createdAt: '2026-11-19T10:00:00.000Z' }),
      makeEvidence({ id: 'p2', score: 100, createdAt: '2026-11-19T11:00:00.000Z' }),
    ],
    { targetCompetencyId: 'comp-1', nowIso: NOW }
  );
  assert.ok(Math.abs(twoPasses.volumeFactor - (0.65 + (0.35 * 2) / 3)) < 1e-9);
  assert.equal(twoPasses.confidenceScore, 88);

  const threePasses = computeConfidenceScore(
    [
      makeEvidence({ id: 'p1', score: 100, createdAt: '2026-11-19T09:00:00.000Z' }),
      makeEvidence({ id: 'p2', score: 100, createdAt: '2026-11-19T10:00:00.000Z' }),
      makeEvidence({ id: 'p3', score: 100, createdAt: '2026-11-19T11:00:00.000Z' }),
      makeEvidence({ id: 'p4', score: 100, createdAt: '2026-11-19T12:00:00.000Z' }),
    ],
    { targetCompetencyId: 'comp-1', nowIso: NOW }
  );
  assert.equal(threePasses.effectivePassCount, 4);
  assert.equal(threePasses.volumeFactor, 1);
  assert.equal(threePasses.confidenceScore, 100);
});

test('sequence recency decay 0.8^i and recent failure boost 1.15 produce exact baseWeightedScore', () => {
  // All within 1-day grace period so freshness = 1.0 on every event
  const olderPass = makeEvidence({
    id: 'e1-old',
    sourceType: 'assessment', // weight 1.0
    score: 100,
    passed: true,
    createdAt: '2026-11-19T09:00:00.000Z', // i = 1 -> 0.8^1 = 0.8
  });
  const newerFail = makeEvidence({
    id: 'e2-new',
    sourceType: 'assessment', // weight 1.0
    score: 40,
    passed: false,
    createdAt: '2026-11-19T11:00:00.000Z', // i = 0 -> 0.8^0 * 1.15 = 1.15
  });

  const res = computeConfidenceScore([olderPass, newerFail], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });

  const expectedWeighted = (40 * 1.15 + 100 * 0.8) / (1.15 + 0.8);
  assert.ok(Math.abs(res.baseWeightedScore - expectedWeighted) < 1e-9);
});

test('malformed scores and repeated objective_only attempts remain bounded cleanly', () => {
  const nanEv = makeEvidence({ id: 'nan', score: Number.NaN });
  const objPasses = [
    makeEvidence({
      id: 'o1',
      verificationType: 'deterministic',
      evidenceScope: 'objective_only',
      score: 140, // clamped to 100
      createdAt: '2026-11-17T12:00:00.000Z',
    }),
    makeEvidence({
      id: 'o2',
      verificationType: 'deterministic',
      evidenceScope: 'objective_only',
      score: 100,
      createdAt: '2026-11-18T12:00:00.000Z',
    }),
    makeEvidence({
      id: 'o3',
      verificationType: 'deterministic',
      evidenceScope: 'objective_only',
      score: 100,
      createdAt: '2026-11-19T12:00:00.000Z',
    }),
  ];

  const res = computeConfidenceScore([nanEv, ...objPasses], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
  });

  assert.equal(res.validEvidenceCount, 3);
  assert.equal(res.appliedCap, 65);
  assert.equal(res.confidenceScore, 65);
});

test('retention penalty 0.70^streak, recent failure boost 1.15, policy override, and NaN retention score safety', () => {
  const pass = makeEvidence({
    id: 'pass-1',
    sourceType: 'assessment',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 90,
    passed: true,
    createdAt: '2026-11-17T12:00:00.000Z',
  });
  const fail1 = makeEvidence({
    id: 'ret-f1',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 30,
    passed: false,
    createdAt: '2026-11-18T12:00:00.000Z',
  });
  const fail2 = makeEvidence({
    id: 'ret-f2',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 40,
    passed: false,
    createdAt: '2026-11-19T06:00:00.000Z',
  });
  const nanRetention = makeEvidence({
    id: 'ret-nan',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: Number.NaN,
    passed: false,
    createdAt: NOW,
  });

  const res = computeConfidenceScore([pass, fail1, fail2, nanRetention], {
    targetCompetencyId: 'comp-1',
    nowIso: NOW,
    freshnessPolicy: {
      halfLifeDays: 21,
    },
  });

  // NaN retention event must be ignored consistently by both streak and scorer
  assert.equal(res.retentionFailureStreak, 2);
  // 0.70^2 = 0.49 exact
  assert.ok(Math.abs(res.retentionPenaltyFactor - 0.49) < 1e-9);
  assert.equal(res.validEvidenceCount, 3);
  assert.ok(res.confidenceScore < 25);
});

