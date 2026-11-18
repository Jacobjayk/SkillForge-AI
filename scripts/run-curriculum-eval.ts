import fs from 'fs';
import path from 'path';
import type { Assessment, Competency, LearningPath } from '../shared/types';
import {
  evaluateCurriculumQuality,
  type CurriculumEvaluationReport,
} from '../server/eval/curriculumRubric';
import { CROSS_DOMAIN_TEST_CASES } from '../server/eval/domainTestCases';

const BASE_URL = process.env.SKILLFORGE_API_URL || 'http://localhost:3000/api';
const TAG = process.argv[2] || 'baseline';
const OUT_DIR = path.resolve(process.cwd(), '.skillforge-data', 'eval-runs', TAG);

interface ArchitectApiResult {
  learningPath: LearningPath;
  competencies: Competency[];
  assessment: Assessment;
  assessments?: Assessment[];
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const healthRes = await fetch(`${BASE_URL}/health`);
  if (!healthRes.ok) {
    throw new Error(`Health check failed: ${healthRes.status}`);
  }
  const health = (await healthRes.json()) as {
    ok: boolean;
    geminiConfigured: boolean;
  };
  if (!health.geminiConfigured) {
    throw new Error('Server reports geminiConfigured=false');
  }

  const reports: CurriculumEvaluationReport[] = [];
  const failures: { testId: string; error: string }[] = [];

  for (const tc of CROSS_DOMAIN_TEST_CASES) {
    const startMs = Date.now();
    console.log(`\n=== Running ${tc.label} ===`);
    try {
      const res = await fetch(`${BASE_URL}/architect/curriculum`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diagnosticProfile: tc.diagnosticProfile,
          rawGoalPrompt: tc.rawGoalPrompt,
        }),
      });

      const bodyText = await res.text();
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${bodyText}`);
      }
      const data = JSON.parse(bodyText) as ArchitectApiResult;
      const elapsedMs = Date.now() - startMs;

      const generatedAssessments =
        data.assessments && data.assessments.length > 0
          ? data.assessments
          : data.assessment
            ? [data.assessment]
            : [];

      const modelUsed =
        data.learningPath.milestones?.[0]?.modules?.[0]?.lessons?.[0]
          ?.generatedByModel || 'unknown';

      const report = evaluateCurriculumQuality({
        testCase: tc,
        learningPath: data.learningPath,
        competencies: data.competencies,
        assessments: generatedAssessments,
        modelUsed,
      });

      reports.push(report);

      // Save full generated curriculum + evaluation report
      fs.writeFileSync(
        path.join(OUT_DIR, `${tc.id}.json`),
        JSON.stringify(
          {
            testCase: tc,
            elapsedMs,
            generated: data,
            evaluation: report,
          },
          null,
          2
        ),
        'utf-8'
      );

      console.log(
        `[${tc.id}] ${elapsedMs}ms | Score: ${report.totalScore}/100 | Coverage: ${report.coveragePercent}% (${report.matchedTopics.length}/${tc.expectedTopics.length}) | Modules: ${report.moduleCount} | Lessons: ${report.lessonCount} | Assessments: ${report.assessmentCount} | Gate: ${report.passedGate ? 'PASS' : 'FAIL'}`
      );
      if (report.missingTopics.length > 0) {
        console.log(`  Missing topics: ${report.missingTopics.join(', ')}`);
      }
      const failedChecks = report.dimensions
        .flatMap((d) => d.issues)
        .slice(0, 6);
      if (failedChecks.length > 0) {
        console.log(`  Issues: ${failedChecks.join(' | ')}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[${tc.id}] ERROR: ${message}`);
      failures.push({ testId: tc.id, error: message });
    }
  }

  // Save summary
  const summary = {
    tag: TAG,
    executedAt: new Date().toISOString(),
    totalTests: CROSS_DOMAIN_TEST_CASES.length,
    succeeded: reports.length,
    failed: failures.length,
    averageScore:
      reports.length > 0
        ? Math.round(
            reports.reduce((s, r) => s + r.totalScore, 0) / reports.length
          )
        : 0,
    averageCoveragePercent:
      reports.length > 0
        ? Math.round(
            reports.reduce((s, r) => s + r.coveragePercent, 0) / reports.length
          )
        : 0,
    reports,
    failures,
  };

  fs.writeFileSync(
    path.join(OUT_DIR, '_summary.json'),
    JSON.stringify(summary, null, 2),
    'utf-8'
  );

  // Restore seed workspace so demo DB isn't cluttered by benchmark runs
  await fetch(`${BASE_URL}/workspace/reset`, { method: 'POST' });

  console.log(`\nSaved evaluation summary to ${OUT_DIR}/_summary.json`);
  console.log(
    `Average Rubric Score: ${summary.averageScore}/100 | Average Topic Coverage: ${summary.averageCoveragePercent}% | Passed Gate: ${reports.filter((r) => r.passedGate).length}/${reports.length}`
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
