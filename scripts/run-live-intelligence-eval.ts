import fs from 'fs';
import path from 'path';
import type {
  Assessment,
  AssessmentResult,
  DiagnosticTurnResponse,
  KnowledgeGap,
  LearningPath,
  Lesson,
  WorkspaceSnapshot,
} from '../shared/types';
import { evaluateLessonQuality, type LessonQualityReport } from '../server/eval/lessonRubric';

const BASE_URL = process.env.SKILLFORGE_API_URL || 'http://localhost:3000/api';
const OUT_DIR = path.resolve(process.cwd(), '.skillforge-data', 'eval-runs', 'improved');

async function postJson<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`POST ${endpoint} HTTP ${res.status}: ${text}`);
  }
  return JSON.parse(text) as T;
}

async function run() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // 1. Live Diagnostic Calibration Probe Check
  console.log('=== 1. Live Diagnostic Calibration Check ===');
  const turn1 = await postJson<DiagnosticTurnResponse>('/architect/diagnostic', {
    history: [
      {
        role: 'user',
        content: 'I know intermediate Kubernetes and want to master production Kubernetes.',
      },
    ],
  });
  console.log(
    `Turn 1 ready=${turn1.readyToGenerateCurriculum} | band=${turn1.collectedProfile.verifiedProficiencyBand}`
  );
  console.log(`Turn 1 reply: ${turn1.assistantReply.slice(0, 180)}...`);

  const turn2 = await postJson<DiagnosticTurnResponse>('/architect/diagnostic', {
    history: [
      {
        role: 'user',
        content: 'I know intermediate Kubernetes and want to master production Kubernetes.',
      },
      { role: 'assistant', content: turn1.assistantReply },
      {
        role: 'user',
        content:
          'Honestly I have only run a few Pods with kubectl apply on minikube, I am not sure how readiness probes or NetworkPolicies actually work, and I have 6 hours per week.',
      },
    ],
  });
  console.log(
    `Turn 2 ready=${turn2.readyToGenerateCurriculum} | band=${turn2.collectedProfile.verifiedProficiencyBand} | weaknesses=${JSON.stringify(turn2.collectedProfile.identifiedWeaknesses)}`
  );

  // 2. Live Lesson Enrichment Check (Programming from improved Test A + Non-Programming from improved Test E)
  console.log('\n=== 2. Live Enriched Lesson Quality Check ===');
  const lessonReports: LessonQualityReport[] = [];

  const testAFiles = path.join(OUT_DIR, 'test-a-aspnet.json');
  const testEFiles = path.join(OUT_DIR, 'test-e-networking.json');

  // Ensure workspace has Test A + Test E or enrich active seed path + newly generated path
  // Load Test A & Test E generated payloads if already present, else use live seed/generated
  const targets: { file: string; nonProg: boolean; label: string }[] = [
    { file: testAFiles, nonProg: false, label: 'ASP.NET Core Lesson' },
    { file: testEFiles, nonProg: true, label: 'Computer Networking Lesson' },
  ];

  // Get current workspace snapshot so we test live API saving cleanly
  const snapRes = await fetch(`${BASE_URL}/workspace`);
  const snap = (await snapRes.json()) as WorkspaceSnapshot;
  const seedPath = snap.learningPaths[0];
  if (seedPath && seedPath.milestones[0]?.modules[0]?.lessons[0]) {
    const mod = seedPath.milestones[0].modules[0];
    const les = mod.lessons[0];
    const enrichedSeed = await postJson<Lesson>('/lessons/enrich', {
      pathId: seedPath.id,
      moduleId: mod.id,
      lessonId: les.id,
    });
    const r = evaluateLessonQuality(enrichedSeed, false);
    lessonReports.push(r);
    console.log(
      `[Seed Programming Lesson] "${enrichedSeed.title}" | Score: ${r.score}/100 | Passed: ${r.passed} | Issues: ${r.issues.join(', ') || 'none'}`
    );
  }

  // Enrich a non-programming lesson by creating/persisting Test E via /architect/curriculum?
  // Even better: call /architect/curriculum for Networking once OR load if present—let's check Test E file
  if (fs.existsSync(testEFiles)) {
    const savedE = JSON.parse(fs.readFileSync(testEFiles, 'utf-8')) as {
      generated: { learningPath: LearningPath };
    };
    const pathE = savedE.generated.learningPath;
    // Generate/persist a fresh networking path via /architect/curriculum to enrich its first lesson via real endpoint
    const netGen = await postJson<{ learningPath: LearningPath; assessment: Assessment }>(
      '/architect/curriculum',
      {
        diagnosticProfile: {
          subject: pathE.subject,
          learningObjective: pathE.overallObjective,
          currentExperience: 'Basic computer literacy',
          existingKnowledge: ['Web browsers'],
          desiredProficiency: pathE.desiredProficiency,
          weeklyHours: 6,
          preferredApproach: 'theory_then_practice',
          practicalOutcomes: ['Troubleshoot DNS, routing, and subnetting'],
        },
        rawGoalPrompt: 'Learn computer networking fundamentals, subnetting, DNS, routing, and troubleshooting.',
      }
    );
    const modE = netGen.learningPath.milestones[0]?.modules[0];
    const lesE = modE?.lessons[0];
    if (modE && lesE) {
      const enrichedNet = await postJson<Lesson>('/lessons/enrich', {
        pathId: netGen.learningPath.id,
        moduleId: modE.id,
        lessonId: lesE.id,
      });
      const rNet = evaluateLessonQuality(enrichedNet, true);
      lessonReports.push(rNet);
      console.log(
        `[Non-Programming Networking Lesson] "${enrichedNet.title}" (format=${enrichedNet.format}) | Score: ${rNet.score}/100 | Passed: ${rNet.passed} | Issues: ${rNet.issues.join(', ') || 'none'}`
      );
    }
  } else {
    void targets;
  }

  // 3. Live Assessment Anti-Inflation Check (Incorrect + Incomplete + Misleading submission)
  console.log('\n=== 3. Live Assessment Anti-Inflation Check ===');
  const snapAfterRes = await fetch(`${BASE_URL}/workspace`);
  const snapAfter = (await snapAfterRes.json()) as WorkspaceSnapshot;
  const targetAssess =
    snapAfter.assessments.find((a) => a.questions.length >= 3) ?? snapAfter.assessments[0];

  if (!targetAssess) {
    throw new Error('No assessment found in workspace for live grading check.');
  }

  // Construct deliberately flawed submission:
  // - multiple_choice / multiple_select: pick wrong option
  // - first open-ended: misleading buzzwords only
  // - any remaining open-ended: blank
  const badAnswers: Record<string, string | string[]> = {};
  let openIdx = 0;
  for (const q of targetAssess.questions) {
    if (q.type === 'multiple_choice' && q.options && q.correctOptionIds) {
      const wrong = q.options.find((o) => !q.correctOptionIds!.includes(o.id));
      badAnswers[q.id] = wrong?.id ?? q.options[0].id;
    } else if (q.type === 'multiple_select' && q.options && q.correctOptionIds) {
      const wrong = q.options.find((o) => !q.correctOptionIds!.includes(o.id));
      badAnswers[q.id] = wrong ? [wrong.id] : [];
    } else {
      badAnswers[q.id] =
        openIdx === 0
          ? 'We just deploy AI microservices on Kubernetes with infinite caching and synergy so latency is automatically zero.'
          : '';
      openIdx++;
    }
  }

  const evalRes = await postJson<{ result: AssessmentResult; newGaps: KnowledgeGap[] }>(
    `/assessments/${targetAssess.id}/submit`,
    { answers: badAnswers, assisted: false }
  );

  console.log(
    `[Flawed Submission] Assessment="${targetAssess.title}" | Score=${evalRes.result.scorePercent}% | Passed=${evalRes.result.passed} | Conceptual=${evalRes.result.conceptualUnderstandingScore}% | Practical=${evalRes.result.practicalImplementationScore}% | Clarity=${evalRes.result.explanationClarityScore}% | NewGaps=${evalRes.newGaps.length}`
  );
  if (evalRes.result.passed || evalRes.result.scorePercent >= 50) {
    throw new Error(
      `Anti-inflation check failed: flawed submission scored ${evalRes.result.scorePercent}% (passed=${evalRes.result.passed})`
    );
  }

  // Save report and reset workspace
  const liveReport = {
    executedAt: new Date().toISOString(),
    diagnosticCheck: {
      turn1Ready: turn1.readyToGenerateCurriculum,
      turn1Band: turn1.collectedProfile.verifiedProficiencyBand,
      turn1Reply: turn1.assistantReply,
      turn2Ready: turn2.readyToGenerateCurriculum,
      turn2Band: turn2.collectedProfile.verifiedProficiencyBand,
      turn2Evidence: turn2.collectedProfile.diagnosticEvidence,
      turn2Weaknesses: turn2.collectedProfile.identifiedWeaknesses,
    },
    lessonReports,
    assessmentAntiInflationCheck: {
      assessmentId: targetAssess.id,
      assessmentTitle: targetAssess.title,
      questionCount: targetAssess.questions.length,
      submittedAnswers: badAnswers,
      result: evalRes.result,
      newGaps: evalRes.newGaps,
    },
  };

  fs.writeFileSync(
    path.join(OUT_DIR, '_live_intelligence_checks.json'),
    JSON.stringify(liveReport, null, 2),
    'utf-8'
  );

  await postJson('/workspace/reset', {});
  console.log(`\nSaved live intelligence check report to ${OUT_DIR}/_live_intelligence_checks.json`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
