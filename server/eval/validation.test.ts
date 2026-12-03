import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  Assessment,
  AssessmentQuestion,
  Competency,
  LearningPath,
  Lesson,
} from '../../shared/types';
import {
  computeNextCompetencyStatus,
  gradeDeterministicQuestion,
  reconcileAssessmentSubscores,
  reconcileQuestionEvaluation,
} from '../../src/utils/progression';
import {
  evaluateCurriculumQuality,
  evaluateObjectiveQuality,
  type DomainTestCase,
} from './curriculumRubric';
import { evaluateLessonQuality } from './lessonRubric';

function makeValidLesson(overrides: Partial<Lesson> = {}): Lesson {
  return {
    id: 'les-1',
    moduleId: 'mod-1',
    orderIndex: 0,
    title: 'Design Token Bucket Rate Limiters',
    estimatedMinutes: 30,
    format: 'architecture_and_design',
    objectives: [
      {
        id: 'obj-1',
        statement: 'Design distributed token bucket rate limiters to prevent cascading overload.',
        measurableCriteria: 'Defines burst capacity, refill rate, and Redis atomic Lua strategy.',
      },
    ],
    prerequisites: ['HTTP status codes'],
    motivation: 'APIs without rate limiting collapse under noisy-neighbor traffic spikes.',
    problemSolved: 'Prevents unbounded upstream saturation and retry storms during traffic surges.',
    relationToPrevious: 'Builds on the API gateway contract defined in Lesson 1.',
    conceptualExplanation:
      'Tokens refill at a steady rate up to bucket capacity; each request consumes one token before forwarding.',
    internalMechanics:
      'An atomic compare-and-set or Lua script computes elapsed time since last refill, adds floor(dt * rate), caps at capacity, and decrements atomically.',
    whenToUse: 'Use when burst traffic is acceptable while enforcing sustained average QPS.',
    commonMistakes: [
      'Performing read-then-write in separate Redis round trips causing race conditions.',
      'Returning HTTP 500 instead of 429 with Retry-After header.',
    ],
    practicalApplications: [
      'Per-tenant public REST API gateway throttling',
      'LLM inference quota enforcement by token budget',
    ],
    tradeoffsAndAlternatives: [
      {
        approach: 'Token Bucket',
        pros: 'Supports controlled bursts cleanly',
        cons: 'Requires atomic state update per key',
        whenToUse: 'User-facing APIs with bursty traffic',
      },
      {
        approach: 'Fixed Window Counter',
        pros: 'Simple single counter',
        cons: 'Allows 2x boundary spikes at window edges',
        whenToUse: 'Coarse internal quotas',
      },
    ],
    diagram: {
      title: 'Rate Limit Check Flow',
      nodes: [
        { id: 'n1', label: 'API Gateway', role: 'Intercepts ingress request' },
        { id: 'n2', label: 'Redis Lua', role: 'Atomic token refill and decrement' },
        { id: 'n3', label: 'Upstream Service', role: 'Processes allowed traffic' },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'Check & consume token' },
        { from: 'n2', to: 'n3', label: 'Forward if remaining >= 0' },
      ],
    },
    codeExamples: [
      {
        id: 'ex-1',
        title: 'HTTP 429 Contract & Headers',
        language: 'http',
        code: 'HTTP/1.1 429 Too Many Requests\nRetry-After: 4\nX-RateLimit-Remaining: 0',
        explanation: 'Signals backoff cleanly to clients.',
        engineeringContext: 'System Design · Edge Gateway',
      },
    ],
    practicalDemonstration:
      'Compare boundary spike behavior at 100 req/min between fixed-window and token-bucket counters.',
    exercises: [
      {
        id: 'exe-1',
        lessonId: 'les-1',
        title: 'Specify Multi-Region Rate Limiter Trade-offs',
        type: 'design',
        prompt: 'Design a rate limiter for 50k RPS across 3 regions justifying consistency vs latency.',
        acceptanceCriteria: [
          'Documents local-counter sync vs central Redis trade-off',
          'Specifies failure mode when state store is unreachable',
        ],
        hints: ['Consider fail-open vs fail-closed behavior under Redis partition.'],
        verificationMode: 'ai_rubric',
      },
    ],
    summary: 'Token buckets control sustained throughput while permitting bounded bursts.',
    resources: [],
    acceptanceCriteria: ['Explains atomic refill math and boundary spike mitigation'],
    ...overrides,
  };
}

function makeSampleTestCase(): DomainTestCase {
  return {
    id: 'tc-sample',
    label: 'Sample System Design',
    subject: 'System Design',
    rawGoalPrompt: 'Learn distributed system design.',
    diagnosticProfile: {
      subject: 'System Design',
      learningObjective: 'Design scalable caching and rate limiting architectures.',
      currentExperience: 'Backend coding',
      existingKnowledge: ['HTTP'],
      desiredProficiency: 'Architect competence',
      weeklyHours: 6,
      preferredApproach: 'theory_then_practice',
      practicalOutcomes: ['Design scalable systems'],
    },
    expectedTopics: ['Caching', 'Scalability'],
    expectNonProgramming: true,
  };
}

test('curriculumRubric detects duplicate modules, circular prerequisites, invalid durations, and programming bias', () => {
  const les1 = makeValidLesson({ id: 'l1', title: 'Caching Strategies', orderIndex: 0 });
  const les2 = makeValidLesson({
    id: 'l2',
    title: 'Scalability Partitioning',
    orderIndex: 1,
    format: 'coding_and_debugging',
    codeExamples: [
      {
        id: 'ex-bad',
        title: 'Bad Python snippet',
        language: 'python',
        code: 'def shard(key): return hash(key) % 4',
        explanation: 'Programming code in non-programming curriculum',
        engineeringContext: 'System Design',
      },
    ],
  });
  const les3 = makeValidLesson({ id: 'l3', title: 'Lesson 3', orderIndex: 0, estimatedMinutes: 5 });
  const les4 = makeValidLesson({ id: 'l4', title: 'Lesson 4', orderIndex: 1 });
  const les5 = makeValidLesson({ id: 'l5', title: 'Lesson 5', orderIndex: 0 });
  const les6 = makeValidLesson({ id: 'l6', title: 'Lesson 6', orderIndex: 1 });

  const comps: Competency[] = [
    { id: 'c1', learningPathId: 'p1', code: 'C1', title: 'Caching', description: 'D', status: 'not_started', confidenceScore: 0, lastEvaluatedAt: null },
    { id: 'c2', learningPathId: 'p1', code: 'C2', title: 'Scale', description: 'D', status: 'not_started', confidenceScore: 0, lastEvaluatedAt: null },
    { id: 'c3', learningPathId: 'p1', code: 'C3', title: 'Ops', description: 'D', status: 'not_started', confidenceScore: 0, lastEvaluatedAt: null },
  ];

  const path: LearningPath = {
    id: 'p1',
    userId: 'u1',
    goalId: 'g1',
    title: 'System Design Path',
    subject: 'System Design',
    overallObjective: 'Design scalable caching and rate limiting architectures.',
    startingProficiency: 'Backend dev',
    desiredProficiency: 'Architect',
    suggestedDurationWeeks: 4,
    status: 'draft',
    approvedAt: null,
    prerequisites: [{ id: 'pr1', title: 'HTTP', description: 'REST', verified: true }],
    completionCriteria: ['Complete capstone'],
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-01T00:00:00Z',
    projects: [
      {
        id: 'proj1',
        learningPathId: 'p1',
        milestoneId: 'ms2',
        title: 'Design Edge Gateway',
        description: 'Full spec',
        realWorldScenario: 'Global API',
        requirements: ['Spec 1', 'Spec 2'],
        evaluationCriteria: ['Crit 1', 'Crit 2'],
        status: 'not_started',
      },
    ],
    milestones: [
      {
        id: 'ms1',
        learningPathId: 'p1',
        orderIndex: 0,
        title: 'Foundations',
        outcome: 'Core caching',
        completionCriteria: ['Done'],
        estimatedHours: 4,
        modules: [
          {
            id: 'm1',
            milestoneId: 'ms1',
            orderIndex: 0,
            title: 'Duplicate Module',
            rationale: 'Why',
            estimatedMinutes: 60,
            format: 'architecture_and_design',
            curriculumTier: 'essential',
            prerequisiteModuleIds: ['m2'], // circular/forward dependency!
            competencyIds: ['c1'],
            lessons: [les1, les2],
            practicalAssignment: {
              id: 'pa1',
              title: 'Assignment 1',
              scenario: 'Design a distributed cache layer for high read throughput.',
              deliverables: ['ADR'],
              acceptanceCriteria: ['Covers invalidation'],
            },
          },
        ],
      },
      {
        id: 'ms2',
        learningPathId: 'p1',
        orderIndex: 1,
        title: 'Scale',
        outcome: 'Partitioning',
        completionCriteria: ['Done'],
        estimatedHours: 4,
        modules: [
          {
            id: 'm2',
            milestoneId: 'ms2',
            orderIndex: 0,
            title: 'Duplicate Module',
            rationale: 'Why',
            estimatedMinutes: 60,
            format: 'architecture_and_design',
            curriculumTier: 'essential',
            prerequisiteModuleIds: ['m1'],
            competencyIds: ['c2'],
            lessons: [les3, les4],
            practicalAssignment: {
              id: 'pa2',
              title: 'Assignment 2',
              scenario: 'Partition multi-region traffic safely across zones.',
              deliverables: ['Spec'],
              acceptanceCriteria: ['Zero hot shard'],
            },
          },
          {
            id: 'm3',
            milestoneId: 'ms2',
            orderIndex: 1,
            title: 'Reliability',
            rationale: 'Why',
            estimatedMinutes: 60,
            format: 'architecture_and_design',
            curriculumTier: 'enrichment',
            prerequisiteModuleIds: ['unknown-mod'],
            competencyIds: ['c3'],
            lessons: [les5, les6],
            practicalAssignment: {
              id: 'pa3',
              title: 'Assignment 3',
              scenario: 'Define multi-AZ failover and circuit breaking thresholds.',
              deliverables: ['Runbook'],
              acceptanceCriteria: ['RTO < 60s'],
            },
          },
        ],
      },
    ],
  };

  const assessments: Assessment[] = [
    {
      id: 'a1',
      learningPathId: 'p1',
      moduleId: 'm1',
      title: 'A1',
      learningObjectives: ['Obj'],
      passThresholdPercent: 75,
      createdAt: '2026-11-01T00:00:00Z',
      questions: [
        {
          id: 'q1',
          assessmentId: 'a1',
          orderIndex: 0,
          type: 'multiple_choice',
          competencyId: 'c1',
          difficulty: 'applied',
          prompt: 'Q1',
          options: [{ id: 'a', text: 'A' }, { id: 'b', text: 'B' }],
          correctOptionIds: ['z'], // invalid option reference!
          expectedCriteria: ['Crit'],
          rubric: 'Rubric',
          maxPoints: 100,
        },
      ],
    },
  ];

  const report = evaluateCurriculumQuality({
    testCase: makeSampleTestCase(),
    learningPath: path,
    competencies: comps,
    assessments,
    modelUsed: 'test-model',
  });

  assert.equal(report.passedGate, false);
  assert.deepEqual(report.deterministicChecks.duplicateModules, ['Duplicate Module']);
  assert.equal(report.deterministicChecks.circularPrerequisites.length, 1);
  assert.equal(report.deterministicChecks.invalidPrerequisiteRefs.length, 1);
  assert.equal(report.deterministicChecks.invalidDurationEstimates.length, 1);
  assert.equal(report.deterministicChecks.programmingBiasViolations.length, 1);
  assert.ok(
    report.deterministicChecks.missingAssessmentCriteria.some((msg) =>
      msg.includes('invalid correctOptionIds')
    )
  );
});

test('lessonRubric passes complete domain-adapted lesson and flags missing pedagogy or diagram errors', () => {
  const goodLesson = makeValidLesson();
  const goodReport = evaluateLessonQuality(goodLesson, true);
  assert.equal(goodReport.passed, true);
  assert.equal(goodReport.score, 100);

  const flawedLesson = makeValidLesson({
    problemSolved: '',
    commonMistakes: [],
    diagram: {
      title: 'Broken',
      nodes: [{ id: 'n1', label: 'A', role: 'R' }],
      edges: [{ from: 'n1', to: 'n99', label: 'Dangling' }],
    },
    codeExamples: [
      {
        id: 'ex-py',
        title: 'Leaky Python',
        language: 'python',
        code: 'def handle(): pass',
        explanation: 'Unwanted coding boilerplate',
        engineeringContext: 'System Design',
      },
    ],
  });
  const flawedReport = evaluateLessonQuality(flawedLesson, true);
  assert.equal(flawedReport.passed, false);
  assert.equal(flawedReport.checks.hasProblemSolved, false);
  assert.equal(flawedReport.checks.hasValidDiagram, false);
  assert.equal(flawedReport.checks.disciplineAdapted, false);
});

test('assessment evaluation handles incorrect, incomplete/blank, and misleading/inflated answers without false mastery', () => {
  const mcQuestion: AssessmentQuestion = {
    id: 'q-mc',
    assessmentId: 'a1',
    orderIndex: 0,
    type: 'multiple_choice',
    competencyId: 'c1',
    difficulty: 'foundational',
    prompt: 'Which isolation level prevents phantom reads cleanly under serializable guarantees?',
    options: [
      { id: 'a', text: 'Read Uncommitted' },
      { id: 'b', text: 'Serializable' },
    ],
    correctOptionIds: ['b'],
    expectedCriteria: ['Serializable prevents phantom reads'],
    rubric: 'Exact match',
    maxPoints: 30,
  };

  const openQuestion: AssessmentQuestion = {
    id: 'q-open',
    assessmentId: 'a1',
    orderIndex: 1,
    type: 'conceptual_explanation',
    competencyId: 'c1',
    difficulty: 'applied',
    prompt: 'Explain how cache-aside avoids stale reads and what happens on Redis eviction.',
    expectedCriteria: ['Read-through fallback', 'Write invalidation race condition'],
    rubric: 'Must mention invalidation races and fallback DB load.',
    maxPoints: 70,
  };

  // 1. Incorrect deterministic answer
  const wrongDet = gradeDeterministicQuestion(mcQuestion, 'a');
  assert.equal(wrongDet?.earnedPoints, 0);
  assert.equal(wrongDet?.isCorrect, false);

  // 2. Incomplete (blank) open-ended answer deterministically receives 0 pts
  const blankEval = reconcileQuestionEvaluation({
    question: openQuestion,
    answerText: '   ',
    aiEarnedPoints: 60, // even if AI tried to invent points, blank gets 0
    aiIsCorrect: true,
  });
  assert.equal(blankEval.earnedPoints, 0);
  assert.equal(blankEval.isCorrect, false);
  assert.ok(blankEval.remediationTopic);

  // 3. Misleading/buzzword answer where AI marks isCorrect=true despite low points (20/70)
  const misleadingEval = reconcileQuestionEvaluation({
    question: openQuestion,
    answerText: 'Just add distributed AI microservices with infinite cloud Redis synergy.',
    aiEarnedPoints: 20,
    aiIsCorrect: true, // contradictory flag!
    aiFeedback: 'Buzzword-heavy without explaining invalidation race conditions.',
  });
  assert.equal(misleadingEval.earnedPoints, 20);
  assert.equal(misleadingEval.isCorrect, false); // Reconciled false because 20 < 70% of 70!

  // 4. Holistic subscores capped against actual earned overall percentage
  const subscores = reconcileAssessmentSubscores({
    overallPercent: 20,
    rawConceptual: 92,
    rawPractical: 88,
    rawClarity: 90,
    hasBlankOpenEnded: false,
  });
  assert.ok(subscores.conceptualUnderstandingScore <= 35);
  assert.ok(subscores.practicalImplementationScore <= 35);
  assert.ok(subscores.explanationClarityScore <= 35);

  // 5. Objective-only assessment (MC/MS only) cannot grant `mastered`, maxes at `demonstrated_independently`
  const afterObjectiveOnly = computeNextCompetencyStatus('introduced', {
    sourceType: 'assessment',
    score: 100,
    assisted: false,
    passed: true,
    evidenceScope: 'objective_only',
  });
  assert.equal(afterObjectiveOnly, 'demonstrated_independently');

  // 6. Mixed/practical high score without assistance reaches demonstrated_independently (single assessment never grants mastery directly)
  const afterMixedPractical = computeNextCompetencyStatus(afterObjectiveOnly, {
    sourceType: 'assessment',
    score: 94,
    assisted: false,
    passed: true,
    evidenceScope: 'mixed_or_practical',
  });
  assert.equal(afterMixedPractical, 'demonstrated_independently');
});

test('evaluateObjectiveQuality accepts multi-discipline observable objectives including Enforce, Containerize, and Systematize', () => {
  const validObjectives = [
    {
      statement:
        'Enforce role-based authorization policies across ASP.NET Core minimal API endpoints.',
      measurableCriteria:
        'Unauthenticated requests return 401 and unauthorized roles return 403 in integration tests.',
    },
    {
      statement:
        'Containerize an ASP.NET Core Web API using multi-stage Docker builds with non-root users.',
      measurableCriteria:
        'Produces a distroless/chiseled image passing health checks under 150MB without root UID.',
    },
    {
      statement:
        'Systematize STRIDE threat enumeration across payment gateway trust boundaries.',
      measurableCriteria:
        'Produces a documented risk matrix mapping every boundary crossing to likelihood, impact, and controls.',
    },
    {
      statement:
        'Derive worst-case B-Tree lookup depth bounds for 10M indexed rows across 8KB pages.',
      measurableCriteria:
        'Demonstrates exact fanout arithmetic showing <= 4 page reads per key lookup.',
    },
    {
      statement:
        'Subnet a /22 corporate IPv4 block into isolated VLAN segments without overlapping CIDR ranges.',
      measurableCriteria:
        'Calculates valid network, broadcast, and usable host bounds verified against prefix masks.',
    },
    {
      statement:
        'Parallelize independent shard compactions across bounded worker pools without data races.',
      measurableCriteria:
        'Passes go test -race under concurrent load with zero leaked goroutines after context cancel.',
    },
  ];

  for (const obj of validObjectives) {
    const res = evaluateObjectiveQuality(obj);
    assert.equal(
      res.valid,
      true,
      `Expected valid objective for "${obj.statement}", got issues: ${res.issues.join('; ')}`
    );
    assert.equal(res.hasObservableAction, true);
    assert.equal(res.hasMeasurableCriteria, true);
  }
});

test('evaluateObjectiveQuality rejects vague passive objectives and underspecified criteria', () => {
  const invalidObjectives = [
    {
      statement: 'Understand how Kubernetes Pods and Services work.',
      measurableCriteria: 'Learner reads the documentation chapter.',
    },
    {
      statement: 'Learn about ASP.NET Core middleware pipelines.',
      measurableCriteria: 'Understands middleware concepts.',
    },
    {
      statement: 'Familiarize yourself with cybersecurity risk registers.',
      measurableCriteria: 'Knows what a risk register looks like.',
    },
    {
      statement: 'Configure firewalls',
      measurableCriteria: 'Works properly',
    },
    {
      statement: 'Enforce strict mutual TLS across microservice mesh endpoints.',
      measurableCriteria: 'Understands mTLS',
    },
  ];

  for (const obj of invalidObjectives) {
    const res = evaluateObjectiveQuality(obj);
    assert.equal(
      res.valid,
      false,
      `Expected rejection for vague objective "${obj.statement}"`
    );
  }
});

