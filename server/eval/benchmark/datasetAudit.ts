import type {
  AIBenchmarkCase,
  AIBenchmarkCoverageCell,
  AIBenchmarkDatasetAuditFinding,
  AIBenchmarkDatasetAuditReport,
  AIBenchmarkDomain,
  AIBenchmarkProficiency,
  AIBenchmarkTask,
} from '../../../shared/types';
import {
  BENCHMARK_DOMAINS,
  BENCHMARK_RUBRIC_VERSION,
  BENCHMARK_SUITE_VERSION,
  BENCHMARK_TASKS,
} from './datasets';

/**
 * Inspects every benchmark case honestly and produces a full coverage matrix
 * across all 6 domains, 10 tasks, and 3 proficiency levels, flagging template-generated
 * scaffolds, unverified references, weak scenarios, and empty cells.
 */
export function auditBenchmarkDataset(
  cases: readonly AIBenchmarkCase[]
): AIBenchmarkDatasetAuditReport {
  const countsByDomain: Record<AIBenchmarkDomain, number> = {
    computer_science: 0,
    mathematics: 0,
    natural_sciences: 0,
    history: 0,
    business_economics: 0,
    languages_communication: 0,
  };

  const countsByTask: Record<AIBenchmarkTask, number> = {
    diagnostic: 0,
    curriculum: 0,
    lesson: 0,
    explanation: 0,
    tutoring: 0,
    practice: 0,
    assessment: 0,
    misconception: 0,
    retention: 0,
    subject_neutrality: 0,
  };

  const countsByProficiency: Record<AIBenchmarkProficiency, number> = {
    beginner: 0,
    intermediate: 0,
    advanced: 0,
  };

  const cellMap = new Map<string, AIBenchmarkCoverageCell>();
  for (const d of BENCHMARK_DOMAINS) {
    for (const t of BENCHMARK_TASKS) {
      cellMap.set(`${d.key}::${t.key}`, {
        domain: d.key,
        task: t.key,
        beginner: 0,
        intermediate: 0,
        advanced: 0,
        total: 0,
        expertCuratedCount: 0,
      });
    }
  }

  let expertCuratedCount = 0;
  let templateScaffoldCount = 0;
  let humanVerifiedReferenceCount = 0;
  let unverifiedReferenceCount = 0;
  let adversarialCount = 0;
  const findings: AIBenchmarkDatasetAuditFinding[] = [];

  for (const c of cases) {
    countsByDomain[c.domain]++;
    countsByTask[c.task]++;
    countsByProficiency[c.proficiency]++;

    if (c.curationTier === 'expert_curated') expertCuratedCount++;
    else templateScaffoldCount++;

    if (
      c.referenceAnswer?.verificationStatus === 'human_verified' &&
      c.referenceAnswer.reviewedBy?.trim()
    ) {
      humanVerifiedReferenceCount++;
    } else {
      unverifiedReferenceCount++;
      findings.push({
        caseId: c.id,
        category: 'unverified_reference',
        severity: 'warning',
        detail: `Reference answer is "${c.referenceAnswer?.verificationStatus ?? 'none'}" and pending human expert approval.`,
      });
    }

    if (c.difficultyTag === 'adversarial' || Boolean(c.adversarialCategory)) {
      adversarialCount++;
    }

    if (
      c.curationTier === 'template_scaffold' ||
      /^\[(?:BEGINNER|INTERMEDIATE|ADVANCED)\s*\|/.test(c.prompt)
    ) {
      findings.push({
        caseId: c.id,
        category: 'template_generated',
        severity: 'warning',
        detail:
          'Template-scaffolded prompt; should be replaced with a human-authored scenario before treating as an expert gold case.',
      });
    }

    if (c.prompt.trim().length < 70) {
      findings.push({
        caseId: c.id,
        category: 'weak_scenario',
        severity: 'error',
        detail: `Short prompt (${c.prompt.trim().length} chars) may not meaningfully distinguish model quality.`,
      });
    }

    if (
      c.curationTier === 'expert_curated' &&
      (!c.referenceAnswer?.acceptableAlternatives ||
        c.referenceAnswer.acceptableAlternatives.length === 0)
    ) {
      findings.push({
        caseId: c.id,
        category: 'missing_alternatives',
        severity: 'warning',
        detail: 'Curated case lacks acceptable alternative phrasings in referenceAnswer.',
      });
    }

    const cell = cellMap.get(`${c.domain}::${c.task}`);
    if (cell) {
      cell[c.proficiency]++;
      cell.total++;
      if (c.curationTier === 'expert_curated') cell.expertCuratedCount++;
    }
  }

  const coverageMatrix = Array.from(cellMap.values());
  // Note: computer_science x subject_neutrality is intentionally 0 (subject neutrality tests non-CS domains)
  const emptyDomainTaskCells = coverageMatrix.filter(
    (cell) =>
      cell.total === 0 &&
      !(cell.domain === 'computer_science' && cell.task === 'subject_neutrality')
  ).length;

  const minProf = Math.min(
    countsByProficiency.beginner,
    countsByProficiency.intermediate,
    countsByProficiency.advanced
  );
  const maxProf = Math.max(
    countsByProficiency.beginner,
    countsByProficiency.intermediate,
    countsByProficiency.advanced
  );
  const isBalancedAcrossDomainsAndProficiencies =
    emptyDomainTaskCells === 0 &&
    maxProf > 0 &&
    minProf / maxProf >= 0.5 &&
    Object.values(countsByDomain).every((n) => n >= 10);

  return {
    suiteVersion: BENCHMARK_SUITE_VERSION,
    rubricVersion: BENCHMARK_RUBRIC_VERSION,
    totalCases: cases.length,
    expertCuratedCount,
    templateScaffoldCount,
    humanVerifiedReferenceCount,
    unverifiedReferenceCount,
    adversarialCount,
    isBalancedAcrossDomainsAndProficiencies,
    emptyDomainTaskCells,
    coverageMatrix,
    countsByDomain,
    countsByTask,
    countsByProficiency,
    findings,
  };
}
