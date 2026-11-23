import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  Competency,
  CompetencyEvidenceInput,
  MisconceptionRecord,
  ProficiencyLevel,
} from '../../../shared/types';
import {
  compareProficiency,
  deriveLegacyCompetencyStatus,
  getProficiencyRank,
  mapCompetencyToInitialKnowledgeNode,
  meetsProficiencyThreshold,
} from '../../../src/utils/progression';
import { computeConfidenceScore } from '../freshness';
import {
  evaluatePrerequisiteHealth,
  projectKnowledgeNode,
  qualifiesAsDistinctLearningSession,
  resolveCompetencyIdForTarget,
  transitionMisconceptionRecord,
} from '../knowledgeModel';
import { DEFAULT_SUBJECT_ADAPTERS } from '../subjectAdapters';

const NOW = '2026-11-19T12:00:00.000Z';

function makeCompetency(overrides: Partial<Competency> = {}): Competency {
  return {
    id: 'comp-1',
    learningPathId: 'path-1',
    code: 'C1',
    title: 'Concurrent State Machines',
    description: 'Model deterministic transitions safely.',
    status: 'not_started',
    confidenceScore: 0,
    lastEvaluatedAt: null,
    ...overrides,
  };
}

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

test('getProficiencyRank strictly orders all 9 ProficiencyLevel values without string comparison', () => {
  const ordered: ProficiencyLevel[] = [
    'not_started',
    'attempted',
    'introduced',
    'practising',
    'demonstrated_with_guidance',
    'demonstrated_with_assistance',
    'demonstrated_independently',
    'demonstrated_repeatedly',
    'mastered',
  ];

  for (let i = 0; i < ordered.length; i += 1) {
    assert.equal(getProficiencyRank(ordered[i]), i);
    for (let j = i + 1; j < ordered.length; j += 1) {
      assert.ok(compareProficiency(ordered[i], ordered[j]) < 0);
      assert.equal(meetsProficiencyThreshold(ordered[j], ordered[i]), true);
      assert.equal(meetsProficiencyThreshold(ordered[i], ordered[j]), false);
    }
  }
  // Explicitly verify lexical string hazard ('demonstrated_with_guidance' vs 'demonstrated_independently')
  assert.ok(
    compareProficiency('demonstrated_with_guidance', 'demonstrated_independently') < 0
  );
  assert.ok(
    compareProficiency('demonstrated_with_guidance', 'demonstrated_with_assistance') < 0
  );
});

test('qualifiesAsDistinctLearningSession enforces >= 18h spacing and distinct sessionIds', () => {
  const s1 = makeEvidence({
    id: 'e1',
    sessionId: 'sess-1',
    createdAt: '2026-11-18T00:00:00.000Z',
  });
  const tooSoon = makeEvidence({
    id: 'e2',
    sessionId: 'sess-2',
    createdAt: '2026-11-18T12:00:00.000Z', // 12h < 18h
  });
  const sameSessionAfterGap = makeEvidence({
    id: 'e3',
    sessionId: 'sess-1',
    createdAt: '2026-11-19T12:00:00.000Z', // 36h, but same sessionId
  });
  const distinctSessionAfterGap = makeEvidence({
    id: 'e4',
    sessionId: 'sess-2',
    createdAt: '2026-11-19T12:00:00.000Z', // 36h + distinct sessionId
  });

  assert.equal(qualifiesAsDistinctLearningSession(s1, tooSoon), false);
  assert.equal(qualifiesAsDistinctLearningSession(s1, sameSessionAfterGap), false);
  assert.equal(qualifiesAsDistinctLearningSession(s1, distinctSessionAfterGap), true);
});

test('KnowledgeNode keeps proficiency, evidenceMaturity, transferStatus orthogonal across all 8 provenance scenarios', () => {
  const comp = makeCompetency();

  // Case 1 & 2: Legacy ambiguous AI-rubric retention_review or exercise
  const legacyRetFail = makeEvidence({
    id: 'ret-fail',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    score: 40,
    passed: false,
    createdAt: '2026-11-16T10:00:00.000Z',
  });
  const legacyRetPass = makeEvidence({
    id: 'ret-legacy',
    sourceType: 'retention_review',
    verificationType: 'ai_rubric',
    dimension: 'knowledge_retention',
    evidenceScope: undefined,
    score: 92,
    passed: true,
    createdAt: '2026-11-18T12:00:00.000Z',
  });
  const nodeLegacyRet = projectKnowledgeNode({
    competency: comp,
    evidence: [legacyRetFail, legacyRetPass],
    nowIso: NOW,
  });
  assert.equal(nodeLegacyRet.proficiency, 'practising');
  assert.equal(nodeLegacyRet.evidenceMaturity, 'insufficient_evidence');
  assert.equal(nodeLegacyRet.transferStatus, 'not_tested');
  assert.equal(nodeLegacyRet.retentionFailureStreak, 1);
  assert.ok(nodeLegacyRet.confidenceScore <= 65);

  const nodeLegacyEx = projectKnowledgeNode({
    competency: comp,
    evidence: [
      makeEvidence({
        id: 'ex-legacy',
        sourceType: 'exercise',
        verificationType: 'ai_rubric',
        evidenceScope: undefined,
        score: 95,
      }),
    ],
    nowIso: NOW,
  });
  assert.equal(nodeLegacyEx.proficiency, 'practising');
  assert.equal(nodeLegacyEx.evidenceMaturity, 'insufficient_evidence');
  assert.equal(nodeLegacyEx.transferStatus, 'not_tested');
  assert.equal(nodeLegacyEx.appliedConfidenceCap, 65);

  // Case 3: Explicit objective_only retention review
  const nodeObjRet = projectKnowledgeNode({
    competency: comp,
    evidence: [
      legacyRetFail,
      makeEvidence({
        id: 'ret-obj',
        sourceType: 'retention_review',
        verificationType: 'deterministic',
        evidenceScope: 'objective_only',
        score: 95,
      }),
    ],
    nowIso: NOW,
  });
  assert.equal(nodeObjRet.proficiency, 'practising');
  assert.equal(nodeObjRet.retentionFailureStreak, 1);
  assert.equal(nodeObjRet.appliedConfidenceCap, 65);

  // Case 4: Explicit mixed/applied retention review with transfer recovers streak & unlocks cap
  const nodeMixedRet = projectKnowledgeNode({
    competency: comp,
    evidence: [
      legacyRetFail,
      makeEvidence({
        id: 'ret-rich',
        sourceType: 'retention_review',
        verificationType: 'ai_rubric',
        evidenceScope: 'mixed_or_practical',
        dimension: 'transfer_unfamiliar',
        score: 92,
      }),
    ],
    nowIso: NOW,
  });
  assert.equal(nodeMixedRet.retentionFailureStreak, 0);
  assert.equal(nodeMixedRet.evidenceMaturity, 'single_demonstration');
  assert.equal(nodeMixedRet.transferStatus, 'transfer_established');
  assert.equal(nodeMixedRet.appliedConfidenceCap, 100);
  assert.equal(nodeMixedRet.proficiency, 'demonstrated_independently');

  // Case 5 & 6: Explicit practical exercise & genuine sandbox lab
  // With 2 spaced passes at 90-92% (kEff=2, volumeFactor=0.883), confidence ≈ 80 -> demonstrated_repeatedly
  const twoLabs = [
    makeEvidence({
      id: 'lab-1',
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      score: 90,
      createdAt: '2026-11-17T12:00:00.000Z',
    }),
    makeEvidence({
      id: 'lab-2',
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      score: 92,
      createdAt: NOW,
    }),
  ];
  const nodeTwoLabs = projectKnowledgeNode({
    competency: comp,
    evidence: twoLabs,
    nowIso: NOW,
  });
  assert.equal(nodeTwoLabs.evidenceMaturity, 'repeatedly_demonstrated');
  assert.equal(nodeTwoLabs.transferStatus, 'transfer_established');
  assert.equal(nodeTwoLabs.proficiency, 'demonstrated_repeatedly');

  // Adding a 3rd explicit practical exercise saturates volumeFactor=1.0 -> confidence >= 85 -> mastered
  const nodeLabMastered = projectKnowledgeNode({
    competency: comp,
    evidence: [
      ...twoLabs,
      makeEvidence({
        id: 'ex-practical',
        sourceType: 'exercise',
        verificationType: 'ai_rubric',
        evidenceScope: 'mixed_or_practical',
        score: 94,
        createdAt: NOW,
      }),
    ],
    nowIso: NOW,
  });
  assert.equal(nodeLabMastered.evidenceMaturity, 'repeatedly_demonstrated');
  assert.equal(nodeLabMastered.transferStatus, 'transfer_established');
  assert.equal(nodeLabMastered.proficiency, 'mastered');
  assert.equal(nodeLabMastered.legacyStatusProjection, 'mastered');

  // Case 7: Assisted practical evidence stays capped at guided/assisted
  const nodeAssisted = projectKnowledgeNode({
    competency: comp,
    evidence: [
      makeEvidence({
        sourceType: 'practical_lab',
        verificationType: 'sandbox_execution',
        evidenceScope: 'mixed_or_practical',
        assisted: true,
        score: 95,
      }),
    ],
    nowIso: NOW,
  });
  assert.equal(nodeAssisted.proficiency, 'demonstrated_with_guidance');
  assert.equal(nodeAssisted.evidenceMaturity, 'insufficient_evidence');
  assert.equal(nodeAssisted.appliedConfidenceCap, 70);

  // Case 8: Self-check / missing verification leaves introduced untouched
  const nodeUnverified = projectKnowledgeNode({
    competency: makeCompetency({ status: 'introduced' }),
    evidence: [
      makeEvidence({ verificationType: 'self_check', score: 100 }),
      makeEvidence({ verificationType: undefined, score: 100 }),
    ],
    nowIso: NOW,
  });
  assert.equal(nodeUnverified.proficiency, 'introduced');
  assert.equal(nodeUnverified.confidenceScore, 15);
  assert.equal(nodeUnverified.evidenceMaturity, 'insufficient_evidence');
});

test('resolveCompetencyIdForTarget bridges LessonObjective.id explicitly without polluting ev.competencyId', () => {
  const map = new Map<string, string>([['obj-lesson-4', 'comp-1']]);
  assert.equal(
    resolveCompetencyIdForTarget({ objectiveId: 'obj-lesson-4', objectiveToCompetencyId: map }),
    'comp-1'
  );
  assert.equal(
    resolveCompetencyIdForTarget({ objectiveId: 'obj-lesson-4' }),
    null
  );
});

test('misconception lifecycle and evaluatePrerequisiteHealth enforce gating and staleness', () => {
  let rec: MisconceptionRecord = {
    id: 'misc-1',
    competencyId: 'comp-1',
    label: 'Confuses mutex with semaphore',
    description: 'Assumes binary semaphore owns thread identity.',
    severity: 'high',
    status: 'open',
    occurrenceCount: 1,
    detectedAt: '2026-11-18T10:00:00.000Z',
    lastUpdatedAt: '2026-11-18T10:00:00.000Z',
  };
  rec = transitionMisconceptionRecord(rec, 'start_remediation', '2026-11-18T11:00:00.000Z');
  assert.equal(rec.status, 'remediating');
  rec = transitionMisconceptionRecord(rec, 'submit_remediation', '2026-11-18T12:00:00.000Z');
  assert.equal(rec.status, 'pending_verification');
  rec = transitionMisconceptionRecord(rec, 'verify_resolved', '2026-11-18T13:00:00.000Z');
  assert.equal(rec.status, 'resolved');
  rec = transitionMisconceptionRecord(rec, 're_detect', '2026-11-19T10:00:00.000Z');
  assert.equal(rec.status, 'recurred');
  assert.equal(rec.occurrenceCount, 2);

  const policy = DEFAULT_SUBJECT_ADAPTERS[0].prerequisitePolicy;
  const unhealthyNode = mapCompetencyToInitialKnowledgeNode(
    makeCompetency({ id: 'prereq-1', status: 'practising', confidenceScore: 45 })
  );
  const staleNode = {
    ...mapCompetencyToInitialKnowledgeNode(
      makeCompetency({
        id: 'prereq-2',
        status: 'demonstrated_independently',
        confidenceScore: 72,
      })
    ),
    freshnessScale: 0.38,
  };
  const nodeMap = new Map([
    ['prereq-1', unhealthyNode],
    ['prereq-2', staleNode],
  ]);

  const report = evaluatePrerequisiteHealth(
    [{ competencyId: 'prereq-1' }, { competencyId: 'prereq-2' }],
    nodeMap,
    policy
  );
  assert.equal(report.allHealthy, false);
  assert.equal(report.unhealthyPrerequisites.length, 2);
  assert.equal(report.unhealthyPrerequisites[0].status, 'unmet');
  assert.equal(report.unhealthyPrerequisites[1].status, 'stale');
});

test('deriveLegacyCompetencyStatus preserves legacy CompetencyStatus contracts safely', () => {
  assert.equal(
    deriveLegacyCompetencyStatus({
      proficiency: 'mastered',
      evidenceMaturity: 'single_demonstration',
      transferStatus: 'transfer_established',
      retentionFailureStreak: 0,
    }),
    'demonstrated_independently'
  );
  assert.equal(
    deriveLegacyCompetencyStatus({
      proficiency: 'mastered',
      evidenceMaturity: 'repeatedly_demonstrated',
      transferStatus: 'transfer_established',
      retentionFailureStreak: 2,
    }),
    'practising'
  );
});

test('independent transfer alone (single session or < 18h cramming) must NOT imply repeated mastery', () => {
  const comp = makeCompetency();

  const transfer1 = makeEvidence({
    id: 'tr-1',
    sourceType: 'practical_lab',
    verificationType: 'sandbox_execution',
    evidenceScope: 'mixed_or_practical',
    dimension: 'transfer_unfamiliar',
    sessionId: 'sess-day1-a',
    score: 94,
    passed: true,
    createdAt: '2026-11-19T08:00:00.000Z',
  });
  // Second passing transfer attempt only 4 hours later (< 18h anti-cramming gate)
  const transfer2SameDay = makeEvidence({
    id: 'tr-2',
    sourceType: 'assessment',
    verificationType: 'ai_rubric',
    evidenceScope: 'mixed_or_practical',
    dimension: 'transfer_unfamiliar',
    sessionId: 'sess-day1-b',
    score: 96,
    passed: true,
    createdAt: NOW,
  });

  const node = projectKnowledgeNode({
    competency: comp,
    evidence: [transfer1, transfer2SameDay],
    nowIso: NOW,
  });

  assert.equal(node.transferStatus, 'transfer_established');
  assert.equal(node.distinctRichUnaidedSessions, 1);
  assert.equal(node.evidenceMaturity, 'single_demonstration');
  assert.equal(node.proficiency, 'demonstrated_independently');
  assert.notEqual(node.proficiency, 'demonstrated_repeatedly');
  assert.notEqual(node.proficiency, 'mastered');
});

test('two consecutive retention failures demote prior mastery down to practising', () => {
  const comp = makeCompetency();
  const node = projectKnowledgeNode({
    competency: comp,
    evidence: [
      makeEvidence({
        id: 'lab-a',
        sourceType: 'practical_lab',
        verificationType: 'sandbox_execution',
        evidenceScope: 'mixed_or_practical',
        dimension: 'transfer_unfamiliar',
        score: 95,
        createdAt: '2026-11-10T10:00:00.000Z',
      }),
      makeEvidence({
        id: 'lab-b',
        sourceType: 'practical_lab',
        verificationType: 'sandbox_execution',
        evidenceScope: 'mixed_or_practical',
        dimension: 'transfer_unfamiliar',
        score: 95,
        createdAt: '2026-11-12T10:00:00.000Z',
      }),
      makeEvidence({
        id: 'ret-fail-1',
        sourceType: 'retention_review',
        verificationType: 'ai_rubric',
        evidenceScope: 'mixed_or_practical',
        score: 35,
        passed: false,
        createdAt: '2026-11-15T10:00:00.000Z',
      }),
      makeEvidence({
        id: 'ret-fail-2',
        sourceType: 'retention_review',
        verificationType: 'ai_rubric',
        evidenceScope: 'mixed_or_practical',
        score: 40,
        passed: false,
        createdAt: '2026-11-18T10:00:00.000Z',
      }),
    ],
    nowIso: NOW,
  });

  assert.equal(node.evidenceMaturity, 'repeatedly_demonstrated');
  assert.equal(node.retentionFailureStreak, 2);
  assert.equal(node.proficiency, 'practising');
  assert.equal(node.legacyStatusProjection, 'practising');
});

test('volumeFactor = 1.0 alone cannot promote to mastered when transfer, >=18h spacing, or clean retention is missing', () => {
  const comp = makeCompetency();

  // 1. volumeFactor = 1.0 + >=18h spacing + confidence = 100, WITHOUT transfer_unfamiliar -> capped at demonstrated_repeatedly
  const spacedWithoutTransfer = [
    makeEvidence({
      id: 'p1',
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      score: 100,
      createdAt: '2026-11-16T12:00:00.000Z',
    }),
    makeEvidence({
      id: 'p2',
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      score: 100,
      createdAt: '2026-11-18T12:00:00.000Z',
    }),
    makeEvidence({
      id: 'p3',
      sourceType: 'assessment',
      verificationType: 'ai_rubric',
      evidenceScope: 'mixed_or_practical',
      score: 100,
      createdAt: NOW,
    }),
  ];
  const confNoTransfer = computeConfidenceScore(spacedWithoutTransfer, {
    targetCompetencyId: comp.id,
    nowIso: NOW,
  });
  assert.equal(confNoTransfer.volumeFactor, 1);
  assert.ok(confNoTransfer.confidenceScore >= 85);

  const nodeNoTransfer = projectKnowledgeNode({
    competency: comp,
    evidence: spacedWithoutTransfer,
    nowIso: NOW,
  });
  assert.equal(nodeNoTransfer.transferStatus, 'not_tested');
  assert.equal(nodeNoTransfer.proficiency, 'demonstrated_repeatedly');
  assert.notEqual(nodeNoTransfer.proficiency, 'mastered');

  // 2. volumeFactor = 1.0 + transfer_established + confidence = 100, WITHOUT >=18h spacing -> capped at demonstrated_independently
  const sameDayWithTransfer = [
    makeEvidence({
      id: 's1',
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      evidenceScope: 'mixed_or_practical',
      dimension: 'transfer_unfamiliar',
      sessionId: 'sess-1a',
      score: 100,
      createdAt: '2026-11-19T08:00:00.000Z',
    }),
    makeEvidence({
      id: 's2',
      sourceType: 'assessment',
      verificationType: 'ai_rubric',
      evidenceScope: 'mixed_or_practical',
      score: 100,
      sessionId: 'sess-1b',
      createdAt: '2026-11-19T10:00:00.000Z',
    }),
    makeEvidence({
      id: 's3',
      sourceType: 'exercise',
      verificationType: 'ai_rubric',
      evidenceScope: 'mixed_or_practical',
      score: 100,
      sessionId: 'sess-1c',
      createdAt: NOW,
    }),
  ];
  const confNoSpacing = computeConfidenceScore(sameDayWithTransfer, {
    targetCompetencyId: comp.id,
    nowIso: NOW,
  });
  assert.equal(confNoSpacing.volumeFactor, 1);
  assert.equal(confNoSpacing.confidenceScore, 100);

  const nodeNoSpacing = projectKnowledgeNode({
    competency: comp,
    evidence: sameDayWithTransfer,
    nowIso: NOW,
  });
  assert.equal(nodeNoSpacing.evidenceMaturity, 'single_demonstration');
  assert.equal(nodeNoSpacing.transferStatus, 'transfer_established');
  assert.equal(nodeNoSpacing.proficiency, 'demonstrated_independently');

  // 3. volumeFactor = 1.0 + >=18h spacing + transfer_unfamiliar pass, WITH retentionFailureStreak = 1 -> blocked below mastered
  const withRetentionFailure = [
    ...spacedWithoutTransfer.map((ev, idx) =>
      idx === 1 ? { ...ev, dimension: 'transfer_unfamiliar' } : ev
    ),
    makeEvidence({
      id: 'ret-fail-latest',
      sourceType: 'retention_review',
      verificationType: 'ai_rubric',
      evidenceScope: 'mixed_or_practical',
      score: 40,
      passed: false,
      createdAt: '2026-11-19T12:30:00.000Z',
    }),
  ];
  const confStreak = computeConfidenceScore(withRetentionFailure, {
    targetCompetencyId: comp.id,
    nowIso: '2026-11-19T13:00:00.000Z',
  });
  assert.equal(confStreak.volumeFactor, 1);
  assert.equal(confStreak.retentionFailureStreak, 1);

  const nodeStreak = projectKnowledgeNode({
    competency: comp,
    evidence: withRetentionFailure,
    nowIso: '2026-11-19T13:00:00.000Z',
  });
  assert.equal(nodeStreak.proficiency, 'demonstrated_independently');
  assert.notEqual(nodeStreak.proficiency, 'mastered');
});


