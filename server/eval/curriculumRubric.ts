import type {
  Assessment,
  Competency,
  LearningPath,
  Lesson,
} from '../../shared/types';
import {
  buildPathCorpus,
  matchTopicInCorpus,
  normalizeCoverageText,
} from '../ai/services/topicCoverageService';

export interface DomainTestCase {
  id: string;
  label: string;
  subject: string;
  rawGoalPrompt: string;
  diagnosticProfile: {
    subject: string;
    learningObjective: string;
    currentExperience: string;
    existingKnowledge: string[];
    desiredProficiency: string;
    weeklyHours: number;
    preferredApproach: 'hands_on_first' | 'theory_then_practice' | 'project_driven';
    practicalOutcomes: string[];
  };
  expectedTopics: string[];
  expectNonProgramming?: boolean;
}

export interface RubricDimensionScore {
  dimension:
    | 'accuracy'
    | 'completeness'
    | 'prerequisite_correctness'
    | 'logical_sequencing'
    | 'objective_clarity'
    | 'practical_relevance'
    | 'exercise_quality'
    | 'assessment_quality'
    | 'difficulty_progression'
    | 'goal_alignment';
  label: string;
  score: number; // 0..10
  maxScore: 10;
  evidence: string[];
  issues: string[];
}

export interface DeterministicValidationChecks {
  schemaValid: boolean;
  missingObjectivesCount: number;
  unmeasurableObjectivesCount: number;
  duplicateModules: string[];
  duplicateLessons: string[];
  invalidPrerequisiteRefs: string[];
  circularPrerequisites: string[];
  invalidOrdering: string[];
  missingAssessmentCriteria: string[];
  insufficientAssignmentCriteria: string[];
  missingExercisesCount: number;
  invalidDurationEstimates: string[];
  unmappedCompetencies: string[];
  programmingBiasViolations: string[];
}

export interface CurriculumEvaluationReport {
  testId: string;
  subject: string;
  pathTitle: string;
  evaluatedAt: string;
  modelUsed: string;
  milestoneCount: number;
  moduleCount: number;
  lessonCount: number;
  assessmentCount: number;
  competencyCount: number;
  matchedTopics: string[];
  missingTopics: string[];
  coveragePercent: number;
  deterministicChecks: DeterministicValidationChecks;
  dimensions: RubricDimensionScore[];
  totalScore: number; // 0..100
  passedGate: boolean;
}

export interface ObjectiveQualityAssessment {
  valid: boolean;
  hasObservableAction: boolean;
  hasMeasurableCriteria: boolean;
  detectedActionVerb: string | null;
  vagueReason?: string;
  issues: string[];
}

const VAGUE_PASSIVE_VERBS = new Set([
  'understand',
  'learn',
  'know',
  'familiarize',
  'appreciate',
  'grasp',
  'comprehend',
  'become',
  'acquire',
  'explore',
  'study',
  'see',
  'read',
  'realize',
  'think',
  'discover',
]);

const MULTI_DISCIPLINE_ACTION_VERBS = new Set([
  // Software engineering & systems implementation
  'build', 'implement', 'write', 'refactor', 'debug', 'test', 'compile', 'parse',
  'serialize', 'deserialize', 'validate', 'handle', 'integrate', 'optimize', 'profile',
  'benchmark', 'mock', 'stub', 'encapsulate', 'abstract', 'inject', 'resolve', 'bind',
  'route', 'dispatch', 'stream', 'cache', 'batch', 'retry', 'throttle', 'paginate',
  'migrate', 'seed', 'query', 'index', 'normalize', 'denormalize', 'partition', 'shard',
  'replicate', 'lock', 'synchronize', 'schedule', 'cancel', 'propagate', 'structure',
  'extend', 'compose', 'wrap', 'format', 'transform', 'filter', 'map', 'reduce',
  // Infrastructure, cloud, containers & operations
  'deploy', 'containerize', 'orchestrate', 'provision', 'automate', 'scale', 'autoscale',
  'configure', 'expose', 'mount', 'persist', 'balance', 'terminate', 'rollout', 'rollback',
  'monitor', 'instrument', 'log', 'alert', 'collect', 'forward', 'scrape', 'probe',
  'restart', 'evict', 'drain', 'cordon', 'taint', 'isolate', 'package', 'publish',
  'orchestrate', 'manage', 'operate', 'maintain', 'upgrade', 'backup', 'restore',
  // Cybersecurity, governance & risk
  'enforce', 'secure', 'harden', 'authenticate', 'authorize', 'encrypt', 'decrypt',
  'sign', 'verify', 'hash', 'salt', 'rotate', 'revoke', 'audit', 'mitigate', 'remediate',
  'contain', 'eradicate', 'recover', 'triage', 'classify', 'score', 'prioritize',
  'assess', 'restrict', 'sanitize', 'escape', 'block', 'inspect', 'detect', 'prevent',
  'defend', 'control', 'govern', 'establish',
  // Networking, hardware & troubleshooting
  'subnet', 'segment', 'assign', 'allocate', 'bridge', 'tunnel', 'trace', 'capture',
  'ping', 'diagnose', 'troubleshoot', 'translate', 'drop', 'allow', 'deny', 'measure',
  'tune', 'pin', 'limit', 'cap', 'bound', 'reclaim', 'compact', 'vacuum', 'connect',
  // Architecture, mathematics, data & analysis
  'design', 'architect', 'systematize', 'formalize', 'derive', 'prove', 'calculate',
  'compute', 'estimate', 'quantify', 'compare', 'contrast', 'differentiate', 'evaluate',
  'justify', 'select', 'choose', 'document', 'specify', 'define', 'diagram', 'synthesize',
  'decompose', 'construct', 'formulate', 'interpret', 'explain', 'demonstrate', 'predict',
  'simulate', 'calibrate', 'identify', 'categorize', 'distinguish', 'minimize', 'maximize',
  'model', 'analyze', 'analyse', 'apply', 'execute', 'create', 'generate', 'produce',
  'establish', 'organize', 'standardize', 'plan', 'conduct', 'perform', 'deliver',
]);

function tokenizeWords(text: string): string[] {
  return normalizeCoverageText(text)
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * Strip common pedagogical lead-ins such as "Learners will ...",
 * "Be able to ...", "Learn how to ...", returning the effective action tokens.
 */
function stripPedagogicalLeadIn(tokens: string[]): {
  actionTokens: string[];
  hadVagueLeadInOnly: string | null;
} {
  let start = 0;
  const join2 = tokens.slice(0, 2).join(' ');
  const join3 = tokens.slice(0, 3).join(' ');

  if (
    join3 === 'be able to' ||
    join3 === 'learners will be' ||
    join3 === 'students will be' ||
    join3 === 'learn how to' ||
    join3 === 'understand how to'
  ) {
    if (join3 === 'learners will be' || join3 === 'students will be') {
      start = tokens[3] === 'able' && tokens[4] === 'to' ? 5 : 3;
    } else {
      start = 3;
    }
  } else if (
    join2 === 'learners will' ||
    join2 === 'students will' ||
    join2 === 'you will' ||
    join2 === 'able to' ||
    join2 === 'learn to'
  ) {
    start = 2;
  } else if (tokens[0] === 'to' && tokens.length >= 4) {
    start = 1;
  }

  const remaining = tokens.slice(start);
  if (remaining.length === 0) {
    return { actionTokens: tokens, hadVagueLeadInOnly: null };
  }

  const head = remaining[0];
  if (VAGUE_PASSIVE_VERBS.has(head)) {
    return { actionTokens: remaining, hadVagueLeadInOnly: head };
  }
  return { actionTokens: remaining, hadVagueLeadInOnly: null };
}

function isProductiveTransitiveVerb(word: string): boolean {
  if (VAGUE_PASSIVE_VERBS.has(word)) return false;
  if (MULTI_DISCIPLINE_ACTION_VERBS.has(word)) return true;

  // Productive morphological engineering/analytical verb forms not caught by static allowlist:
  // e.g., containerize, systematize, parallelize, calibrate, orchestrate, quantify, stratify, enforce, encode
  if (word.length >= 6 && /(ize|ise|ate|ify)$/.test(word)) {
    // Reject obvious abstract nouns ending in -ate/-ize if known? Those suffixes on head imperative position are overwhelmingly verbs.
    return !/(climate|template|certificate|estate|senate|private|adequate|ultimate|appropriate)$/.test(
      word
    );
  }
  if (word.length >= 6 && /^en[a-z]{4,}$/.test(word)) {
    return true;
  }
  return false;
}

/**
 * Evaluates a learning objective structurally across any technical or analytical discipline.
 * Rejects passive/vague statements ("Understand X", "Learn Y") and uninformative criteria,
 * while supporting legitimate action verbs across software, cloud, security, math, networking,
 * and systems engineering without relying exclusively on a narrow hardcoded allowlist.
 */
export function evaluateObjectiveQuality(objective: {
  statement?: string | null;
  measurableCriteria?: string | null;
}): ObjectiveQualityAssessment {
  const statement = (objective.statement ?? '').trim();
  const criteria = (objective.measurableCriteria ?? '').trim();
  const issues: string[] = [];

  if (!statement) {
    return {
      valid: false,
      hasObservableAction: false,
      hasMeasurableCriteria: false,
      detectedActionVerb: null,
      vagueReason: 'Missing objective statement',
      issues: ['Objective statement is empty.'],
    };
  }

  const tokens = tokenizeWords(statement);
  const { actionTokens, hadVagueLeadInOnly } = stripPedagogicalLeadIn(tokens);
  const headVerb = actionTokens[0] ?? '';

  let hasObservableAction = false;
  let detectedActionVerb: string | null = null;
  let vagueReason: string | undefined;

  if (tokens.length < 4) {
    vagueReason = `Objective is too short (${tokens.length} words) to specify an observable task and target artifact.`;
    issues.push(vagueReason);
  } else if (hadVagueLeadInOnly) {
    // Allow compound statements only if an explicit observable action clause follows ("Understand and implement..." -> require concrete clause)
    const secondaryAction = actionTokens
      .slice(1, 5)
      .find((tok) => isProductiveTransitiveVerb(tok));
    if (
      actionTokens[1] === 'and' &&
      secondaryAction &&
      actionTokens.length >= 5
    ) {
      hasObservableAction = true;
      detectedActionVerb = secondaryAction;
    } else {
      vagueReason = `Starts with non-observable passive verb "${hadVagueLeadInOnly}".`;
      issues.push(vagueReason);
    }
  } else if (isProductiveTransitiveVerb(headVerb)) {
    hasObservableAction = true;
    detectedActionVerb = headVerb;
  } else {
    // Check compound predicate in first 3 tokens (e.g. "Accurately calculate...", "Correctly subnet...")
    const matchedLead = actionTokens
      .slice(0, 3)
      .find((tok) => isProductiveTransitiveVerb(tok));
    if (matchedLead && actionTokens.length >= 4) {
      hasObservableAction = true;
      detectedActionVerb = matchedLead;
    } else {
      // Structural fallback for imperative/action statements with concrete target + context (>= 5 words, no vague head verb)
      const hasVagueVerbEarly = actionTokens
        .slice(0, 2)
        .some((t) => VAGUE_PASSIVE_VERBS.has(t));
      const looksLikeNounOnlyFragment =
        tokens.length < 5 ||
        /^(basics|overview|introduction|concepts|fundamentals|theory)\b/.test(headVerb);
      if (!hasVagueVerbEarly && !looksLikeNounOnlyFragment && headVerb.length >= 3) {
        hasObservableAction = true;
        detectedActionVerb = headVerb;
      } else {
        vagueReason = `Objective "${statement}" lacks a clear observable engineering/analytical action.`;
        issues.push(vagueReason);
      }
    }
  }

  // Evaluate measurableCriteria quality
  const criteriaTokens = tokenizeWords(criteria);
  const criteriaLower = normalizeCoverageText(criteria);
  const startsWithVagueCriteria =
    criteriaTokens.length > 0 &&
    VAGUE_PASSIVE_VERBS.has(criteriaTokens[0]) &&
    !/(verified|tested|passing|demonstrating|producing|measured|within|against|without|output|metric)/.test(
      criteriaLower
    );

  const hasMeasurableCriteria =
    criteria.length >= 16 &&
    criteriaTokens.length >= 3 &&
    !startsWithVagueCriteria;

  if (!hasMeasurableCriteria) {
    issues.push(
      !criteria
        ? 'Missing measurableCriteria.'
        : startsWithVagueCriteria
          ? `measurableCriteria ("${criteria}") uses passive understanding wording instead of verifiable completion evidence.`
          : `measurableCriteria ("${criteria}") is too brief or underspecified to verify completion.`
    );
  }

  return {
    valid: hasObservableAction && hasMeasurableCriteria,
    hasObservableAction,
    hasMeasurableCriteria,
    detectedActionVerb,
    vagueReason,
    issues,
  };
}

function hasCodeBoilerplate(lesson: Lesson): boolean {
  const combined = lesson.codeExamples.map((e) => `${e.language} ${e.code}`).join(' ');
  return (
    lesson.format === 'coding_and_debugging' ||
    /\b(function\s+\w+|class\s+\w+|public\s+class|def\s+\w+\(|console\.log\(|import\s+\{)/.test(
      combined
    )
  );
}

export function evaluateCurriculumQuality(params: {
  testCase: DomainTestCase;
  learningPath: LearningPath;
  competencies: Competency[];
  assessments: Assessment[];
  modelUsed: string;
}): CurriculumEvaluationReport {
  const { testCase, learningPath, competencies, assessments, modelUsed } = params;
  const milestones = learningPath.milestones ?? [];
  const allModules = milestones.flatMap((m) => m.modules ?? []);
  const allLessons = allModules.flatMap((m) => m.lessons ?? []);

  // --- Deterministic Structural Checks ---
  const missingObjectivesCount = allLessons.filter(
    (l) =>
      !Array.isArray(l.objectives) ||
      l.objectives.length === 0 ||
      l.objectives.some(
        (o) => !o.statement?.trim() || !o.measurableCriteria?.trim()
      )
  ).length;

  const unmeasurableObjectivesCount = allLessons.filter(
    (l) =>
      !l.objectives?.length ||
      l.objectives.some((o) => !evaluateObjectiveQuality(o).valid)
  ).length;

  const moduleTitleCounts = new Map<string, number>();
  const duplicateModules: string[] = [];
  for (const mod of allModules) {
    const key = normalizeCoverageText(mod.title);
    moduleTitleCounts.set(key, (moduleTitleCounts.get(key) ?? 0) + 1);
    if (moduleTitleCounts.get(key) === 2) duplicateModules.push(mod.title);
  }

  const lessonTitleCounts = new Map<string, number>();
  const duplicateLessons: string[] = [];
  for (const les of allLessons) {
    const key = normalizeCoverageText(les.title);
    lessonTitleCounts.set(key, (lessonTitleCounts.get(key) ?? 0) + 1);
    if (lessonTitleCounts.get(key) === 2) duplicateLessons.push(les.title);
  }

  const moduleIds = new Set(allModules.map((m) => m.id));
  const moduleOrderById = new Map<string, number>();
  allModules.forEach((m, idx) => moduleOrderById.set(m.id, idx));

  const invalidPrerequisiteRefs: string[] = [];
  const circularPrerequisites: string[] = [];

  for (const mod of allModules) {
    const prereqs = mod.prerequisiteModuleIds ?? [];
    for (const prereqId of prereqs) {
      if (!moduleIds.has(prereqId)) {
        invalidPrerequisiteRefs.push(`${mod.title} -> unknown(${prereqId})`);
      } else {
        const myIdx = moduleOrderById.get(mod.id) ?? 0;
        const preIdx = moduleOrderById.get(prereqId) ?? 0;
        if (preIdx >= myIdx) {
          circularPrerequisites.push(
            `${mod.title} depends on later/same module ${prereqId}`
          );
        }
      }
    }
  }

  const invalidOrdering: string[] = [];
  milestones.forEach((ms, i) => {
    if (ms.orderIndex !== i) {
      invalidOrdering.push(`Milestone "${ms.title}" orderIndex=${ms.orderIndex} expected ${i}`);
    }
    ms.modules.forEach((mod, j) => {
      if (mod.orderIndex !== j) {
        invalidOrdering.push(`Module "${mod.title}" orderIndex=${mod.orderIndex} expected ${j}`);
      }
      mod.lessons.forEach((les, k) => {
        if (les.orderIndex !== k) {
          invalidOrdering.push(`Lesson "${les.title}" orderIndex=${les.orderIndex} expected ${k}`);
        }
      });
    });
  });

  const missingAssessmentCriteria: string[] = [];
  const assessedModuleIds = new Set(assessments.map((a) => a.moduleId));
  for (const mod of allModules) {
    if (!assessedModuleIds.has(mod.id)) {
      missingAssessmentCriteria.push(`Module "${mod.title}" has no mapped assessment`);
    }
  }
  for (const les of allLessons) {
    if (!les.acceptanceCriteria || les.acceptanceCriteria.length === 0) {
      missingAssessmentCriteria.push(`Lesson "${les.title}" missing acceptanceCriteria`);
    }
  }
  for (const assess of assessments) {
    if (!assess.questions || assess.questions.length === 0) {
      missingAssessmentCriteria.push(`Assessment "${assess.title}" has 0 questions`);
    }
    for (const q of assess.questions) {
      if (!q.expectedCriteria || q.expectedCriteria.length === 0 || !q.rubric?.trim()) {
        missingAssessmentCriteria.push(`Assessment "${assess.title}" question missing criteria/rubric`);
      }
      if (q.type === 'multiple_choice' || q.type === 'multiple_select') {
        const optionIds = new Set((q.options ?? []).map((o) => o.id));
        const validCorrect =
          (q.correctOptionIds ?? []).length > 0 &&
          (q.correctOptionIds ?? []).every((id) => optionIds.has(id));
        if (!validCorrect) {
          missingAssessmentCriteria.push(
            `Assessment "${assess.title}" objective question has invalid correctOptionIds`
          );
        }
      }
    }
  }

  const insufficientAssignmentCriteria: string[] = [];
  for (const mod of allModules) {
    if (
      !mod.practicalAssignment.title?.trim() ||
      (mod.practicalAssignment.scenario?.trim().length ?? 0) < 25 ||
      mod.practicalAssignment.deliverables.length === 0 ||
      mod.practicalAssignment.acceptanceCriteria.length === 0
    ) {
      insufficientAssignmentCriteria.push(
        `Module "${mod.title}" assignment missing concrete deliverables/criteria`
      );
    }
  }

  const missingExercisesCount = allLessons.filter(
    (l) =>
      !l.exercises ||
      l.exercises.length === 0 ||
      l.exercises.some(
        (e) =>
          !e.prompt?.trim() ||
          !e.acceptanceCriteria ||
          e.acceptanceCriteria.length === 0
      )
  ).length;

  const invalidDurationEstimates: string[] = [];
  if (learningPath.suggestedDurationWeeks <= 0) {
    invalidDurationEstimates.push(
      `Path suggestedDurationWeeks=${learningPath.suggestedDurationWeeks}`
    );
  }
  for (const ms of milestones) {
    if (ms.estimatedHours <= 0) {
      invalidDurationEstimates.push(`Milestone "${ms.title}" estimatedHours=${ms.estimatedHours}`);
    }
  }
  for (const mod of allModules) {
    if (mod.estimatedMinutes < 30 || mod.estimatedMinutes > 180) {
      invalidDurationEstimates.push(`Module "${mod.title}" estimatedMinutes=${mod.estimatedMinutes}`);
    }
  }
  for (const les of allLessons) {
    if (les.estimatedMinutes < 15 || les.estimatedMinutes > 60) {
      invalidDurationEstimates.push(`Lesson "${les.title}" estimatedMinutes=${les.estimatedMinutes}`);
    }
  }

  const compIds = new Set(competencies.map((c) => c.id));
  const unmappedCompetencies: string[] = [];
  for (const mod of allModules) {
    if (
      mod.competencyIds.length === 0 ||
      mod.competencyIds.some((id) => !compIds.has(id))
    ) {
      unmappedCompetencies.push(`Module "${mod.title}" has invalid/empty competencyIds`);
    }
  }

  const programmingBiasViolations: string[] = [];
  if (testCase.expectNonProgramming) {
    for (const les of allLessons) {
      if (hasCodeBoilerplate(les)) {
        programmingBiasViolations.push(
          `Lesson "${les.title}" used programming format/boilerplate in non-programming subject`
        );
      }
    }
  }

  const schemaValid =
    Boolean(learningPath.title?.trim()) &&
    Boolean(learningPath.overallObjective?.trim()) &&
    milestones.length >= 2 &&
    allModules.length >= 3 &&
    allLessons.length >= 6 &&
    competencies.length >= 3 &&
    learningPath.projects.length >= 1;

  const deterministicChecks: DeterministicValidationChecks = {
    schemaValid,
    missingObjectivesCount,
    unmeasurableObjectivesCount,
    duplicateModules,
    duplicateLessons,
    invalidPrerequisiteRefs,
    circularPrerequisites,
    invalidOrdering,
    missingAssessmentCriteria,
    insufficientAssignmentCriteria,
    missingExercisesCount,
    invalidDurationEstimates,
    unmappedCompetencies,
    programmingBiasViolations,
  };

  // --- Coverage & Quality Rubric Scoring (0-10 per dimension) ---
  const corpus = buildPathCorpus(learningPath, competencies, assessments);
  const matchedTopics = testCase.expectedTopics.filter((t) =>
    matchTopicInCorpus(corpus, t)
  );
  const missingTopics = testCase.expectedTopics.filter(
    (t) => !matchTopicInCorpus(corpus, t)
  );
  const coveragePercent =
    testCase.expectedTopics.length > 0
      ? Math.round((matchedTopics.length / testCase.expectedTopics.length) * 100)
      : 100;

  // 1. Accuracy
  const shallowMechanicsCount = allLessons.filter(
    (l) => (l.internalMechanics?.trim().length ?? 0) < 60
  ).length;
  const accuracyScore = Math.max(
    0,
    Math.min(
      10,
      10 -
        shallowMechanicsCount * 1 -
        (programmingBiasViolations.length > 0 ? 3 : 0) -
        (schemaValid ? 0 : 3)
    )
  );

  // 2. Completeness
  const completenessScore = Math.max(
    0,
    Math.min(10, Math.round((coveragePercent / 100) * 10))
  );

  // 3. Prerequisite Correctness
  const prereqDefinedModules = allModules.filter(
    (m, i) => i === 0 || (m.prerequisiteModuleIds?.length ?? 0) > 0
  ).length;
  const prereqScore = Math.max(
    0,
    Math.min(
      10,
      (learningPath.prerequisites.length > 0 ? 4 : 1) +
        (allModules.length > 1
          ? Math.round((prereqDefinedModules / allModules.length) * 6)
          : 6) -
        invalidPrerequisiteRefs.length * 3 -
        circularPrerequisites.length * 4
    )
  );

  // 4. Logical Sequencing
  const hasEssentialTagging = allModules.some(
    (m) => m.curriculumTier === 'essential' || m.curriculumTier === 'enrichment'
  );
  const sequencingScore = Math.max(
    0,
    Math.min(
      10,
      10 -
        duplicateModules.length * 3 -
        duplicateLessons.length * 2 -
        invalidOrdering.length * 2 -
        (milestones.length < 2 ? 3 : 0) -
        (hasEssentialTagging ? 0 : 1)
    )
  );

  // 5. Learning Objective Clarity
  const actionOrientedObjectives = allLessons.length - unmeasurableObjectivesCount;
  const objRatio =
    allLessons.length > 0 ? actionOrientedObjectives / allLessons.length : 0;
  const objectiveScore = Math.max(
    0,
    Math.min(
      10,
      Math.round(objRatio * 10) - Math.min(5, missingObjectivesCount * 2)
    )
  );

  // 6. Practical Relevance
  const validAssignments = allModules.length - insufficientAssignmentCriteria.length;
  const assignRatio =
    allModules.length > 0 ? validAssignments / allModules.length : 0;
  const hasCapstone =
    learningPath.projects.length > 0 &&
    learningPath.projects[0].requirements.length >= 2 &&
    learningPath.projects[0].evaluationCriteria.length >= 2;
  const practicalScore = Math.max(
    0,
    Math.min(10, Math.round(assignRatio * 8) + (hasCapstone ? 2 : 0))
  );

  // 7. Exercise Quality
  const lessonsWithExercises = allLessons.filter(
    (l) =>
      l.exercises.length > 0 &&
      l.exercises.every((e) => e.acceptanceCriteria.length > 0 && e.hints.length > 0)
  ).length;
  const exRatio =
    allLessons.length > 0 ? lessonsWithExercises / allLessons.length : 0;
  const exerciseScore = Math.max(
    0,
    Math.min(
      10,
      Math.round(exRatio * 10) - (programmingBiasViolations.length > 0 ? 3 : 0)
    )
  );

  // 8. Assessment Quality
  const moduleAssessmentCoverage =
    allModules.length > 0
      ? allModules.filter((m) => assessedModuleIds.has(m.id)).length / allModules.length
      : 0;
  const multiQuestionAssessments = assessments.filter(
    (a) => a.questions.length >= 3
  ).length;
  const assessmentScore = Math.max(
    0,
    Math.min(
      10,
      Math.round(moduleAssessmentCoverage * 6) +
        (multiQuestionAssessments > 0 ? 4 : assessments.length > 0 ? 1 : 0) -
        Math.min(4, missingAssessmentCriteria.length)
    )
  );

  // 9. Difficulty Progression
  const hasDistinctProficiencies =
    normalizeCoverageText(learningPath.startingProficiency) !==
    normalizeCoverageText(learningPath.desiredProficiency);
  const difficultyScore = Math.max(
    0,
    Math.min(
      10,
      (hasDistinctProficiencies ? 4 : 1) +
        (milestones.length >= 3 ? 4 : milestones.length === 2 ? 3 : 1) +
        (invalidDurationEstimates.length === 0 ? 2 : 0)
    )
  );

  // 10. Goal Alignment & Format Adaptation
  const formatMatch = testCase.expectNonProgramming
    ? programmingBiasViolations.length === 0
    : true;
  const goalWords = normalizeCoverageText(testCase.diagnosticProfile.learningObjective)
    .split(' ')
    .filter((w) => w.length >= 4);
  const goalMatchCount = goalWords.filter((w) => corpus.includes(w)).length;
  const goalAlignRatio =
    goalWords.length > 0 ? goalMatchCount / goalWords.length : 1;
  const goalAlignmentScore = Math.max(
    0,
    Math.min(
      10,
      Math.round(goalAlignRatio * 6) +
        (formatMatch ? 2 : 0) +
        (unmappedCompetencies.length === 0 ? 2 : 0)
    )
  );

  const dimensions: RubricDimensionScore[] = [
    {
      dimension: 'accuracy',
      label: 'Technical Accuracy',
      score: accuracyScore,
      maxScore: 10,
      evidence: [
        `${allLessons.length - shallowMechanicsCount}/${allLessons.length} lessons contain substantive internal mechanics`,
      ],
      issues:
        shallowMechanicsCount > 0
          ? [`${shallowMechanicsCount} lesson(s) had shallow internalMechanics (<60 chars)`]
          : [],
    },
    {
      dimension: 'completeness',
      label: 'Completeness & Coverage',
      score: completenessScore,
      maxScore: 10,
      evidence: [
        `Matched ${matchedTopics.length}/${testCase.expectedTopics.length} expected domain topics (${coveragePercent}%)`,
      ],
      issues:
        missingTopics.length > 0
          ? [`Missing topics: ${missingTopics.join(', ')}`]
          : [],
    },
    {
      dimension: 'prerequisite_correctness',
      label: 'Prerequisite Correctness',
      score: prereqScore,
      maxScore: 10,
      evidence: [
        `${learningPath.prerequisites.length} path prerequisites; ${prereqDefinedModules}/${allModules.length} modules define prerequisite linkage`,
      ],
      issues: [...invalidPrerequisiteRefs, ...circularPrerequisites],
    },
    {
      dimension: 'logical_sequencing',
      label: 'Logical Sequencing',
      score: sequencingScore,
      maxScore: 10,
      evidence: [
        `${milestones.length} milestones, ${allModules.length} modules, ${allLessons.length} lessons in valid index order`,
      ],
      issues: [
        ...duplicateModules.map((d) => `Duplicate module: ${d}`),
        ...duplicateLessons.map((d) => `Duplicate lesson: ${d}`),
        ...invalidOrdering,
      ],
    },
    {
      dimension: 'objective_clarity',
      label: 'Learning Objective Clarity',
      score: objectiveScore,
      maxScore: 10,
      evidence: [
        `${actionOrientedObjectives}/${allLessons.length} lessons specify measurable action-verb objectives`,
      ],
      issues:
        missingObjectivesCount + unmeasurableObjectivesCount > 0
          ? [
              `${missingObjectivesCount} missing objectives, ${unmeasurableObjectivesCount} unmeasurable objectives`,
            ]
          : [],
    },
    {
      dimension: 'practical_relevance',
      label: 'Practical Relevance',
      score: practicalScore,
      maxScore: 10,
      evidence: [
        `${validAssignments}/${allModules.length} modules have detailed real-world assignments; capstone present: ${hasCapstone}`,
      ],
      issues: insufficientAssignmentCriteria,
    },
    {
      dimension: 'exercise_quality',
      label: 'Exercise Quality',
      score: exerciseScore,
      maxScore: 10,
      evidence: [
        `${lessonsWithExercises}/${allLessons.length} lessons provide exercises with criteria and progressive hints`,
      ],
      issues: [
        ...(missingExercisesCount > 0
          ? [`${missingExercisesCount} lesson(s) missing valid exercises`]
          : []),
        ...programmingBiasViolations,
      ],
    },
    {
      dimension: 'assessment_quality',
      label: 'Assessment Quality',
      score: assessmentScore,
      maxScore: 10,
      evidence: [
        `${allModules.filter((m) => assessedModuleIds.has(m.id)).length}/${allModules.length} modules have generated assessments; ${multiQuestionAssessments} multi-format (>=3 questions)`,
      ],
      issues: missingAssessmentCriteria,
    },
    {
      dimension: 'difficulty_progression',
      label: 'Difficulty Progression',
      score: difficultyScore,
      maxScore: 10,
      evidence: [
        `Calibrated from "${learningPath.startingProficiency}" to "${learningPath.desiredProficiency}" across ${milestones.length} milestones`,
      ],
      issues: invalidDurationEstimates,
    },
    {
      dimension: 'goal_alignment',
      label: 'Goal Alignment & Domain Adaptation',
      score: goalAlignmentScore,
      maxScore: 10,
      evidence: [
        `Objective term alignment ${Math.round(goalAlignRatio * 100)}%; domain-appropriate format: ${formatMatch}`,
      ],
      issues: [...unmappedCompetencies, ...programmingBiasViolations],
    },
  ];

  const totalScore = dimensions.reduce((sum, d) => sum + d.score, 0);
  const passedGate =
    schemaValid &&
    missingObjectivesCount === 0 &&
    unmeasurableObjectivesCount === 0 &&
    duplicateModules.length === 0 &&
    duplicateLessons.length === 0 &&
    invalidPrerequisiteRefs.length === 0 &&
    circularPrerequisites.length === 0 &&
    invalidOrdering.length === 0 &&
    insufficientAssignmentCriteria.length === 0 &&
    missingExercisesCount === 0 &&
    invalidDurationEstimates.length === 0 &&
    programmingBiasViolations.length === 0 &&
    coveragePercent >= 75 &&
    totalScore >= 78;

  return {
    testId: testCase.id,
    subject: testCase.subject,
    pathTitle: learningPath.title,
    evaluatedAt: new Date().toISOString(),
    modelUsed,
    milestoneCount: milestones.length,
    moduleCount: allModules.length,
    lessonCount: allLessons.length,
    assessmentCount: assessments.length,
    competencyCount: competencies.length,
    matchedTopics,
    missingTopics,
    coveragePercent,
    deterministicChecks,
    dimensions,
    totalScore,
    passedGate,
  };
}
