import type {
  AdaptivePracticeContext,
  CompetencyEvidence,
  EvidenceDimension,
  EvidenceScopeHint,
  KnowledgeNode,
  LabLanguage,
  MisconceptionRecord,
  PracticeAssistanceLevel,
  PracticeDifficulty,
  PracticeEvaluationResult,
  PracticeExerciseFormat,
  PracticeExerciseFull,
  PracticeExercisePublic,
  PracticeMode,
  PracticeSelectionDecision,
  PracticeSession,
  PracticeSessionPublic,
  SubjectAdapter,
} from '../../shared/types';
import {
  interactionTypeToPracticeFormat,
  parseChallengeInteractionType,
  presentPublicSequenceItems,
  resolveChallengeInteractionType,
} from '../../shared/challengeUtils';
import { defaultSubjectAdapterRegistry } from './subjectAdapters';
import {
  extractAndNormalizeChallengeTask,
  normalizeTodoStepNumbering,
  validateAndPrepareStarterCode,
} from './challengeContract';
import {
  createInitialTaskState,
  decideNextTeachingStep,
} from './teachingOrchestrator';

export const PRACTICE_DIFFICULTY_SCALE: readonly PracticeDifficulty[] = [
  'Beginner',
  'Developing',
  'Intermediate',
  'Advanced',
  'Expert',
];

const PROGRAMMING_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'code_writing',
  'debugging',
]);

const OBJECTIVE_ONLY_FORMATS = new Set<PracticeExerciseFormat>([
  'multiple_choice',
  'multiple_select',
  'fill_in_blank',
  'concept_check',
  'numerical',
  'sequence',
  'terminal_command',
]);

export const SETUP_CONFIRMATION_OPTION_IDS = {
  completed: 'setup_completed',
  stuck: 'setup_stuck',
  readingAhead: 'setup_reading_ahead',
} as const;

export const SETUP_CONFIRMATION_OPTIONS = [
  {
    id: SETUP_CONFIRMATION_OPTION_IDS.completed,
    label: 'Yes — I completed all setup steps and verified the expected output',
  },
  {
    id: SETUP_CONFIRMATION_OPTION_IDS.stuck,
    label: 'I ran into an error or got stuck — help me troubleshoot',
  },
  {
    id: SETUP_CONFIRMATION_OPTION_IDS.readingAhead,
    label: "Not yet — I'm reading ahead and will complete setup later",
  },
] as const;

/**
 * Identifies lessons whose primary goal is completing a local/external setup chore
 * (account signup, CLI auth, package install, local dev server/container startup)
 * rather than authoring application code, tests, Dockerfiles, or CI configs.
 */
export function isSetupConfirmationLesson(
  lessonTitle: string,
  exerciseTitle = '',
  exercisePrompt = ''
): boolean {
  const titleLower = lessonTitle.trim().toLowerCase();
  const combined = `${lessonTitle} ${exerciseTitle} ${exercisePrompt}`.toLowerCase();

  // Exclude lessons that author code, endpoints, schemas, tests, Dockerfiles, CI YAML, or CLI command practice
  if (
    /\b(write a (?:minimal |multi-stage )?dockerfile|write a\b|define a\b|create a (?:get|post|put|patch|delete|minimal)\b|implement\b|build\b|add pydantic|request model|request schema|middleware|unit test|snapshot test|github actions|ci\/cd pipeline|benchmark|streamingresponse|model loader|dependency injection|depends\b|handle .* errors|app\.py|(?:run|start|serve|launch)\b[^,]*\buvicorn|curl|httpie|endpoint|route|git\s+(?:repo|init|commit))\b/i.test(
      titleLower
    )
  ) {
    return false;
  }

  return /\b(create\s+(?:a\s+|an\s+)?[\w.-]+\s+account|sign\s*up|auth\s+login|authenticate\s+.*cli|install\s+(?:the\s+)?(?:python|git|vs\s*code|vscode|node|docker|poetry|pipenv|conda|uv|pyenv|nvm|virtualenv|fastapi|uvicorn|pydantic|pytest|cli|sdk|flyctl|aws\s+cli|gcloud|kubectl|terraform|packages|dependencies|[\w.-]+\s+cli)|add\s+(?:fastapi(?:\s*(?:&|and)\s*uvicorn)?|uvicorn|[\w.-]+\s+to\s+(?:project\s+)?dependencies)\b|pip\s+install|npm\s+install|pnpm\s+add|poetry\s+(?:install|add|init|env)|uv\s+(?:add|venv)|install\s+dependencies|(?:create|set\s*up|configure)\s+(?:a\s+|an\s+|the\s+)?(?:python\s+)?(?:virtual\s+env(?:ironment)?|venv|poetry\s+env(?:ironment)?|conda\s+env(?:ironment)?|local\s+env(?:ironment)?|dev(?:elopment)?\s+env(?:ironment)?)|environment\s+with\s+venv|scaffold\s+(?:a\s+|the\s+)?(?:project|folder|directory|app)\s+(?:structure|layout)|(?:project|directory|folder|package)\s+(?:structure|layout))\b/i.test(
    combined
  );
}

/**
 * Identifies low-signal placeholder exercises produced by schema/generation fallbacks
 * so enrichment and Practice Session refresh can replace them seamlessly.
 */
export function isGenericPlaceholderExercise(exe?: {
  prompt?: string;
  acceptanceCriteria?: string[];
  instructions?: string[];
  starterCode?: string;
  hints?: ReadonlyArray<string | { guidance?: string; prompt?: string }>;
} | null): boolean {
  if (!exe) return false;
  const corpus = [
    exe.prompt ?? '',
    exe.starterCode ?? '',
    ...(exe.acceptanceCriteria ?? []),
    ...(exe.instructions ?? []),
    ...(exe.hints ?? []).map((h) =>
      typeof h === 'string' ? h : (h?.guidance ?? h?.prompt ?? '')
    ),
  ].join('\n');

  return (
    corpus.includes('Solution meets all functional and validation requirements') ||
    corpus.includes('Implement a focused solution applying ') ||
    corpus.includes('Start by reviewing the core contract in ') ||
    corpus.includes('Working verified output demonstrating ') ||
    corpus.includes('Correctly applies ') ||
    corpus.includes('Complete the deliverable so it satisfies:') ||
    /\bdef (?:practice|apply|verify)_[a-z0-9_]+\(/i.test(exe.starterCode ?? '') ||
    /\b(?:async\s+)?def (?:using|aiohttp)\(/i.test(exe.starterCode ?? '')
  );
}

/**
 * Identifies lessons whose practical deliverable is writing/verifying CLI commands
 * (e.g., curl/httpie API testing, git repo init/commits, docker/kubectl CLI commands)
 * rather than authoring Python/JS/TS application code.
 */
export function isCliCommandLesson(
  lessonTitle: string,
  exerciseTitle = '',
  exercisePrompt = ''
): boolean {
  const titleLower = lessonTitle.trim().toLowerCase();
  const combined = `${lessonTitle} ${exerciseTitle} ${exercisePrompt}`.toLowerCase();

  if (isSetupConfirmationLesson(lessonTitle, exerciseTitle, exercisePrompt)) {
    return false;
  }

  // If the lesson/task asks to write application code, keep it in the Code IDE
  if (
    /\b(app\.py|main\.py|\.py\b|fastapi\(\)|def\s+|function\s+|class\s+|pydantic|basemodel|pytest|unittest|uvicorn)\b/i.test(
      combined
    )
  ) {
    return false;
  }

  return (
    /\b(curl|httpie|git\s+(?:init|add|commit|branch|merge|rebase|push|status|log)|initialize\s+git\s+repo(?:sitory)?|initial\s+commit|docker\s+(?:build|run|ps)|kubectl)\b/i.test(
      titleLower
    ) ||
    /\b(send\s+a\s+(?:get|post|put|delete)\s+request\s+(?:using|with)\s+(?:curl|httpie)|run\s+git\s+init)\b/i.test(
      combined
    )
  );
}

/**
 * Returns true if an unsubmitted active practice session is stale for the current
 * lesson state (for example, mismatched Setup Check vs real challenge, broken
 * `async def __main__` starter code, or an outdated embedded exercise ID before
 * lesson re-enrichment). Never flags sessions that already have learner attempts.
 */
export function isPracticeSessionStaleForLesson(
  session: PracticeSession,
  lesson: import('../../shared/types').Lesson
): boolean {
  if (session.status !== 'active' || session.attempts.length > 0 || !session.currentExercise) {
    return false;
  }

  const primaryExercise = lesson.exercises[0];
  const isSetup = isSetupConfirmationLesson(
    lesson.title,
    primaryExercise?.title ?? '',
    primaryExercise?.prompt ?? ''
  );
  const sessionIsObjective =
    session.currentExercise.format === 'multiple_choice' ||
    session.currentExercise.format === 'multiple_select';
  const sessionIsSetupCheck =
    session.currentExercise.format === 'multiple_choice' &&
    Boolean(session.currentExercise.options?.some((o) => o.id === 'setup_completed'));
  if ((isSetup && !sessionIsObjective) || (!isSetup && sessionIsSetupCheck)) {
    return true;
  }

  const isCli = isCliCommandLesson(
    lesson.title,
    primaryExercise?.title ?? '',
    primaryExercise?.prompt ?? ''
  );
  if (isCli && session.currentExercise.format === 'code_writing') {
    return true;
  }

  if (session.currentExercise.starterCode?.includes('async def __main__')) {
    return true;
  }

  if (
    isGenericPlaceholderExercise(session.currentExercise) &&
    (isSetup || (primaryExercise && !isGenericPlaceholderExercise(primaryExercise)))
  ) {
    return true;
  }

  if (
    primaryExercise &&
    primaryExercise.interactionType &&
    session.currentExercise.interactionType &&
    primaryExercise.interactionType !== session.currentExercise.interactionType
  ) {
    return true;
  }

  if (
    Boolean(primaryExercise?.conceptQuestions?.length) !==
    Boolean(session.currentExercise.conceptQuestions?.length)
  ) {
    return true;
  }

  if (
    primaryExercise &&
    session.currentExercise.generatedByModel === 'lesson_embedded_challenge' &&
    session.currentExercise.id !== `lesson-chal-${lesson.id}-${primaryExercise.id}`
  ) {
    return true;
  }

  return false;
}

export function difficultyToIndex(diff: PracticeDifficulty): number {
  const idx = PRACTICE_DIFFICULTY_SCALE.indexOf(diff);
  return idx === -1 ? 1 : idx;
}

export function indexToDifficulty(idx: number): PracticeDifficulty {
  const clamped = Math.max(
    0,
    Math.min(PRACTICE_DIFFICULTY_SCALE.length - 1, Math.round(idx))
  );
  return PRACTICE_DIFFICULTY_SCALE[clamped];
}

/**
 * Classifies learner assistance level from hint usage and worked-solution exposure.
 * Preserves Phase 4.0/4.2 rule: small hints, substantial assistance, and worked solutions
 * are tracked explicitly and never treated as independent demonstrations.
 */
export function classifyPracticeAssistance(params: {
  hintsRevealedCount: number;
  workedSolutionViewed: boolean;
}): PracticeAssistanceLevel {
  if (params.workedSolutionViewed) return 'worked_solution';
  if (params.hintsRevealedCount >= 2) return 'substantial_assistance';
  if (params.hintsRevealedCount === 1) return 'small_hint';
  return 'independent';
}

/**
 * Computes a normalized structural fingerprint for an exercise prompt/pattern so
 * repeated question structures can be detected and avoided across turns.
 */
export function computeExerciseFingerprint(params: {
  format: PracticeExerciseFormat;
  mode: PracticeMode;
  title: string;
  prompt: string;
}): string {
  const tokens = `${params.title} ${params.prompt}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .slice(0, 12);
  const uniqueCore = [...new Set(tokens)].slice(0, 8).join('-');
  return `${params.format}:${params.mode}:${uniqueCore || 'general'}`;
}

function tokenizeSemantic(text: string): Set<string> {
  const stopWords = new Set([
    'that',
    'this',
    'with',
    'from',
    'your',
    'have',
    'will',
    'into',
    'about',
    'which',
    'when',
    'where',
    'what',
    'explain',
    'describe',
    'using',
    'should',
    'would',
    'could',
    'because',
    'given',
    'following',
  ]);
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !stopWords.has(w))
  );
}

/**
 * Checks whether a candidate exercise prompt is meaningfully distinct from prior
 * prompts (and lesson excerpts for transfer exercises).
 */
export function computePromptOverlapRatio(
  candidateText: string,
  referenceText: string
): number {
  const a = tokenizeSemantic(candidateText);
  const b = tokenizeSemantic(referenceText);
  if (a.size === 0 || b.size === 0) return 0;
  let overlap = 0;
  for (const token of a) {
    if (b.has(token)) overlap += 1;
  }
  return overlap / Math.min(a.size, b.size);
}

export function isPracticeExerciseDistinctFromRecent(params: {
  candidatePrompt: string;
  candidateFingerprint: string;
  recentPrompts: string[];
  recentFingerprints: string[];
  maxOverlapRatio?: number;
}): boolean {
  if (params.recentFingerprints.includes(params.candidateFingerprint)) {
    return false;
  }
  const threshold = params.maxOverlapRatio ?? 0.78;
  for (const prev of params.recentPrompts) {
    if (!prev.trim()) continue;
    if (computePromptOverlapRatio(params.candidatePrompt, prev) >= threshold) {
      return false;
    }
  }
  return true;
}

export function isPracticeExerciseNovelForTransfer(params: {
  candidatePrompt: string;
  candidateScenario?: string;
  lessonTitle: string;
  lessonExcerptText: string;
  recentPrompts: string[];
}): boolean {
  const combinedCandidate = `${params.candidatePrompt} ${params.candidateScenario ?? ''}`.trim();
  const lessonRef = `${params.lessonTitle} ${params.lessonExcerptText}`.trim();

  if (lessonRef.length >= 20) {
    // Transfer tasks must introduce a genuinely new scenario/context rather than paraphrasing the lesson
    const lessonOverlap = computePromptOverlapRatio(combinedCandidate, lessonRef);
    if (lessonOverlap >= 0.72) {
      return false;
    }
  }
  for (const prev of params.recentPrompts) {
    if (!prev.trim()) continue;
    if (computePromptOverlapRatio(combinedCandidate, prev) >= 0.65) {
      return false;
    }
  }
  return true;
}

/**
 * Detects subject-specific domain cues so exercise formats match real disciplines
 * (programming, math, networking/cloud/security, systems architecture, humanities/general)
 * without forcing programming formats on non-programming subjects.
 */
function inferSubjectDomainCategory(
  subject: string,
  adapter: SubjectAdapter
): 'programming' | 'math_quantitative' | 'infra_security_networking' | 'architecture_systems' | 'general_non_programming' {
  const lower = subject.toLowerCase();
  if (
    /\b(math|calculus|algebra|statistics|probability|physics|chemistry|finance|econometrics|linear algebra|differential)\b/.test(
      lower
    )
  ) {
    return 'math_quantitative';
  }
  if (
    /\b(network|networking|tcp|ip|bgp|dns|kubernetes|k8s|docker|cloud|aws|azure|gcp|terraform|devops|cybersecurity|security|iam|linux|sre)\b/.test(
      lower
    )
  ) {
    return 'infra_security_networking';
  }
  if (adapter.format === 'architecture_and_design') {
    return 'architecture_systems';
  }
  if (adapter.isProgrammingDomain) {
    return 'programming';
  }
  return 'general_non_programming';
}

export function inferPreferredCodeLanguage(subject: string): LabLanguage {
  const lower = subject.toLowerCase();
  if (/\b(python|django|fastapi|flask|pandas|numpy|pytorch)\b/.test(lower)) {
    return 'python';
  }
  if (/\b(typescript|angular|nest|deno|tsx|next\.js|react)\b/.test(lower)) {
    return 'typescript';
  }
  if (/\b(c#|csharp|\.net|asp\.net|dotnet)\b/.test(lower)) {
    return 'csharp';
  }
  if (/\b(golang|\bgo\b)\b/.test(lower)) {
    return 'go';
  }
  return 'javascript';
}

/**
 * Deterministically selects an appropriate exercise format for the subject adapter,
 * practice mode, and recent format history (avoiding monotonous repetition).
 */
export function selectExerciseFormatForContext(params: {
  subject: string;
  adapter: SubjectAdapter;
  mode: PracticeMode;
  difficulty: PracticeDifficulty;
  recentFormats: PracticeExerciseFormat[];
}): {
  format: PracticeExerciseFormat;
  avoidedFormats: PracticeExerciseFormat[];
} {
  const category = inferSubjectDomainCategory(params.subject, params.adapter);
  const { mode } = params;

  let candidates: PracticeExerciseFormat[];

  switch (category) {
    case 'programming':
      switch (mode) {
        case 'foundational':
          candidates = ['multiple_choice', 'short_written', 'error_identification'];
          break;
        case 'guided':
          candidates = ['debugging', 'short_written', 'multiple_select', 'code_writing'];
          break;
        case 'misconception_targeted':
          candidates = ['error_identification', 'debugging', 'short_written'];
          break;
        case 'transfer':
          candidates = ['scenario', 'code_writing', 'architecture_decision'];
          break;
        case 'challenge':
          candidates = ['code_writing', 'debugging', 'architecture_decision'];
          break;
        case 'retention':
          candidates = ['short_written', 'error_identification', 'debugging'];
          break;
        case 'application':
        default:
          candidates = ['code_writing', 'debugging', 'scenario', 'short_written'];
          break;
      }
      break;

    case 'math_quantitative':
      switch (mode) {
        case 'foundational':
          candidates = ['numerical', 'multiple_choice', 'short_written'];
          break;
        case 'guided':
          candidates = ['numerical', 'mathematical_derivation', 'short_written'];
          break;
        case 'misconception_targeted':
          candidates = ['error_identification', 'numerical', 'short_written'];
          break;
        case 'transfer':
          candidates = ['scenario', 'mathematical_derivation', 'numerical'];
          break;
        case 'challenge':
          candidates = ['mathematical_derivation', 'extended_written', 'numerical'];
          break;
        case 'retention':
          candidates = ['numerical', 'short_written', 'error_identification'];
          break;
        case 'application':
        default:
          candidates = ['numerical', 'mathematical_derivation', 'scenario'];
          break;
      }
      break;

    case 'infra_security_networking':
      switch (mode) {
        case 'foundational':
          candidates = ['multiple_choice', 'configuration_analysis', 'short_written'];
          break;
        case 'guided':
          candidates = ['configuration_analysis', 'scenario', 'multiple_select'];
          break;
        case 'misconception_targeted':
          candidates = ['error_identification', 'configuration_analysis', 'scenario'];
          break;
        case 'transfer':
          candidates = ['scenario', 'architecture_decision', 'configuration_analysis'];
          break;
        case 'challenge':
          candidates = ['architecture_decision', 'configuration_analysis', 'practical_task'];
          break;
        case 'retention':
          candidates = ['configuration_analysis', 'short_written', 'error_identification'];
          break;
        case 'application':
        default:
          candidates = ['configuration_analysis', 'scenario', 'practical_task'];
          break;
      }
      break;

    case 'architecture_systems':
      switch (mode) {
        case 'foundational':
          candidates = ['multiple_choice', 'short_written', 'scenario'];
          break;
        case 'guided':
          candidates = ['scenario', 'multiple_select', 'short_written'];
          break;
        case 'misconception_targeted':
          candidates = ['error_identification', 'scenario', 'short_written'];
          break;
        case 'transfer':
          candidates = ['architecture_decision', 'scenario', 'extended_written'];
          break;
        case 'challenge':
          candidates = ['architecture_decision', 'extended_written', 'practical_task'];
          break;
        case 'retention':
          candidates = ['short_written', 'scenario', 'error_identification'];
          break;
        case 'application':
        default:
          candidates = ['architecture_decision', 'scenario', 'short_written'];
          break;
      }
      break;

    case 'general_non_programming':
    default:
      switch (mode) {
        case 'foundational':
          candidates = ['multiple_choice', 'short_written', 'scenario'];
          break;
        case 'guided':
          candidates = ['short_written', 'multiple_select', 'scenario'];
          break;
        case 'misconception_targeted':
          candidates = ['error_identification', 'short_written', 'scenario'];
          break;
        case 'transfer':
          candidates = ['scenario', 'extended_written', 'practical_task'];
          break;
        case 'challenge':
          candidates = ['extended_written', 'scenario', 'practical_task'];
          break;
        case 'retention':
          candidates = ['short_written', 'scenario', 'error_identification'];
          break;
        case 'application':
        default:
          candidates = ['scenario', 'short_written', 'practical_task', 'extended_written'];
          break;
      }
      break;
  }

  // Hard safeguard: non-programming domains must NEVER select programming-only formats
  if (!params.adapter.isProgrammingDomain) {
    candidates = candidates.filter((f) => !PROGRAMMING_ONLY_FORMATS.has(f));
  }

  const lastFormat = params.recentFormats[0];
  const lastTwoFormats = new Set(params.recentFormats.slice(0, 2));
  const avoidedFormats: PracticeExerciseFormat[] = [];

  // Prefer a format not used on the immediately preceding attempt
  const nonImmediateRepeat = candidates.filter((f) => f !== lastFormat);
  const freshFormat = candidates.find((f) => !lastTwoFormats.has(f));

  if (freshFormat) {
    for (const f of candidates) {
      if (lastTwoFormats.has(f) && f !== freshFormat) avoidedFormats.push(f);
    }
    return { format: freshFormat, avoidedFormats };
  }

  if (nonImmediateRepeat.length > 0) {
    if (lastFormat) avoidedFormats.push(lastFormat);
    return { format: nonImmediateRepeat[0], avoidedFormats };
  }

  return { format: candidates[0] ?? 'short_written', avoidedFormats };
}

/**
 * Selects gradual 5-level practice difficulty strictly from demonstrated evidence,
 * knowledge state, and recent practice performance (never self-reported confidence).
 * Guarantees max +/- 1 step adjustment from the previous attempt's difficulty.
 */
export function selectPracticeDifficulty(params: {
  context: AdaptivePracticeContext;
  mode: PracticeMode;
}): PracticeDifficulty {
  const { knowledgeState } = params.context.baseContext;
  const {
    consecutivePracticeFailures,
    consecutiveIndependentPasses,
    lastDifficulty,
    recentPracticeAttempts,
  } = params.context;

  // Baseline from demonstrated proficiency & evidence maturity
  let baselineIdx: number;
  switch (knowledgeState.proficiency) {
    case 'not_started':
    case 'attempted':
    case 'introduced':
      baselineIdx = 0; // Beginner
      break;
    case 'practising':
    case 'demonstrated_with_guidance':
      baselineIdx = 1; // Developing
      break;
    case 'demonstrated_with_assistance':
      baselineIdx = knowledgeState.confidenceScore >= 65 ? 2 : 1;
      break;
    case 'demonstrated_independently':
      baselineIdx =
        knowledgeState.confidenceScore >= 80 &&
        knowledgeState.hasVerifiedRichUnaidedPass
          ? 3
          : 2;
      break;
    case 'demonstrated_repeatedly':
      baselineIdx = 3; // Advanced
      break;
    case 'mastered':
      baselineIdx = knowledgeState.freshnessStatus === 'fresh' ? 4 : 3;
      break;
    default:
      baselineIdx = 1;
  }

  // Mode-based calibration
  if (params.mode === 'foundational') {
    baselineIdx = Math.min(baselineIdx, 1);
  } else if (params.mode === 'misconception_targeted') {
    baselineIdx = Math.min(baselineIdx, 2);
  } else if (params.mode === 'challenge') {
    baselineIdx = Math.min(4, Math.max(baselineIdx, 3));
  }

  if (!lastDifficulty) {
    return indexToDifficulty(baselineIdx);
  }

  const lastIdx = difficultyToIndex(lastDifficulty);
  const latestAttempt = recentPracticeAttempts[0];

  // Step down gradually on struggle or worked-solution reliance
  if (
    consecutivePracticeFailures >= 2 ||
    latestAttempt?.outcome === 'incorrect' ||
    latestAttempt?.assistanceLevel === 'worked_solution'
  ) {
    return indexToDifficulty(Math.max(0, lastIdx - 1));
  }

  // Hold steady if learner needed substantial assistance or got partial credit
  if (
    latestAttempt &&
    (latestAttempt.outcome === 'partially_correct' ||
      latestAttempt.assistanceLevel === 'substantial_assistance' ||
      latestAttempt.assistanceLevel === 'small_hint')
  ) {
    return indexToDifficulty(lastIdx);
  }

  // Gradual upward progression: require consistent independent passes (>= 2) or
  // strong independent pass (>= 85%) with baseline already higher — never jump > 1 step.
  if (
    consecutiveIndependentPasses >= 2 &&
    params.context.baseContext.activeMisconceptions.length === 0 &&
    params.context.baseContext.prerequisiteHealth.allHealthy
  ) {
    const desiredIdx = Math.min(4, Math.max(lastIdx + 1, baselineIdx));
    return indexToDifficulty(Math.min(lastIdx + 1, desiredIdx));
  }

  if (
    latestAttempt &&
    latestAttempt.assistanceLevel === 'independent' &&
    latestAttempt.outcome === 'correct' &&
    latestAttempt.scorePercent >= 85 &&
    baselineIdx > lastIdx
  ) {
    return indexToDifficulty(lastIdx + 1);
  }

  // Clamp any baseline shift to at most +/- 1 step from lastDifficulty
  const delta = baselineIdx - lastIdx;
  if (delta > 1) return indexToDifficulty(lastIdx + 1);
  if (delta < -1) return indexToDifficulty(lastIdx - 1);
  return indexToDifficulty(baselineIdx);
}

/**
 * Deterministically selects the next adaptive practice mode, difficulty, format,
 * and target competency/prerequisite/misconception using Phase 4.0 knowledge state
 * and teaching orchestrator decisions.
 */
export function selectAdaptivePractice(
  context: AdaptivePracticeContext,
  options?: {
    preferredMode?: PracticeMode;
    nowIso?: string;
  }
): PracticeSelectionDecision {
  const { baseContext } = context;
  const { knowledgeState, prerequisiteHealth, activeMisconceptions } = baseContext;
  const nowIso = options?.nowIso ?? new Date().toISOString();

  const adapter = defaultSubjectAdapterRegistry.getAdapter(
    baseContext.instructionalFormat
  );

  // Build Phase 4.0 KnowledgeNode + TaskState to align with teachingOrchestrator
  const node: KnowledgeNode = {
    competencyId: baseContext.targetCompetency.id,
    learningPathId: baseContext.learningPathId,
    code: baseContext.targetCompetency.code,
    title: baseContext.targetCompetency.title,
    proficiency: knowledgeState.proficiency,
    evidenceMaturity: knowledgeState.evidenceMaturity,
    transferStatus: knowledgeState.transferStatus,
    confidenceScore: knowledgeState.confidenceScore,
    freshnessScale: knowledgeState.freshnessScale,
    retentionFailureStreak: knowledgeState.retentionFailureStreak,
    distinctRichUnaidedSessions: baseContext.provenanceSummary.richUnaidedPassCount,
    activeMisconceptionIds: activeMisconceptions.map((m) => m.id),
    hasVerifiedRichUnaidedPass: knowledgeState.hasVerifiedRichUnaidedPass,
    appliedConfidenceCap: knowledgeState.appliedConfidenceCap,
    lastEvaluatedAt: knowledgeState.lastDemonstratedAt,
    legacyStatusProjection: 'practising',
  };

  const taskState = createInitialTaskState({
    taskId: `prac-task-${baseContext.targetCompetency.id}`,
    competencyId: baseContext.targetCompetency.id,
    format: baseContext.instructionalFormat,
    sessionId: `prac-ctx-${nowIso.slice(0, 10)}`,
    nowIso,
  });
  taskState.consecutiveFailures = context.consecutivePracticeFailures;

  const misconceptionsForOrch: MisconceptionRecord[] = activeMisconceptions.map(
    (m) => ({
      id: m.id,
      competencyId: baseContext.targetCompetency.id,
      label: m.label,
      description: m.description,
      severity: m.severity,
      status: m.status,
      occurrenceCount: m.occurrenceCount,
      detectedAt: nowIso,
      lastUpdatedAt: nowIso,
    })
  );

  const orchestratorDecision = decideNextTeachingStep({
    node,
    taskState,
    prerequisiteHealth,
    misconceptions: misconceptionsForOrch,
    nowIso,
    adapterRegistry: defaultSubjectAdapterRegistry,
  });

  const hasUnhealthyPrereqs = !prerequisiteHealth.allHealthy;
  const hasActiveMisconceptions = activeMisconceptions.length > 0;
  const hasPriorDemonstration =
    knowledgeState.proficiency === 'demonstrated_independently' ||
    knowledgeState.proficiency === 'demonstrated_repeatedly' ||
    knowledgeState.proficiency === 'mastered';
  const isStaleOrNeedsReassessment =
    knowledgeState.freshnessStatus === 'stale' ||
    knowledgeState.freshnessStatus === 'needs_reassessment' ||
    knowledgeState.retentionFailureStreak > 0;

  let mode: PracticeMode;
  let rationale: string;
  let targetPrerequisiteId: string | undefined;

  // Deterministic pedagogical priority rules
  if (hasUnhealthyPrereqs) {
    mode = 'foundational';
    targetPrerequisiteId = prerequisiteHealth.unhealthyPrerequisites[0]?.competencyId;
    const unmetSummary = prerequisiteHealth.unhealthyPrerequisites
      .map((p) => p.reason)
      .slice(0, 2)
      .join('; ');
    rationale = `Foundational practice selected because prerequisite readiness is incomplete (${unmetSummary}).`;
  } else if (hasPriorDemonstration && isStaleOrNeedsReassessment) {
    mode = 'retention';
    rationale =
      knowledgeState.retentionFailureStreak > 0
        ? `Retention practice selected to rebuild recall after ${knowledgeState.retentionFailureStreak} retention slippage event(s).`
        : `Retention practice selected because prior evidence is ${knowledgeState.freshnessStatus.replace(/_/g, ' ')} (freshness ${(knowledgeState.freshnessScale * 100).toFixed(0)}%).`;
  } else if (hasActiveMisconceptions) {
    mode = 'misconception_targeted';
    const topMis = activeMisconceptions[0];
    rationale = `Misconception-targeted practice selected to confront and repair "${topMis.label}" (${topMis.severity} severity).`;
  } else if (
    context.consecutivePracticeFailures >= 2 ||
    baseContext.provenanceSummary.failedAttemptCount >= 2
  ) {
    mode = 'guided';
    rationale = `Guided practice selected with structured scaffolding after recent unsuccessful attempts (${Math.max(context.consecutivePracticeFailures, baseContext.provenanceSummary.failedAttemptCount)}).`;
  } else if (
    hasPriorDemonstration &&
    knowledgeState.hasVerifiedRichUnaidedPass &&
    (knowledgeState.transferStatus === 'not_tested' ||
      knowledgeState.transferStatus === 'transfer_failing' ||
      knowledgeState.transferStatus === 'transfer_emerging')
  ) {
    mode = 'transfer';
    rationale = `Transfer practice selected because core understanding is established (${knowledgeState.proficiency.replace(/_/g, ' ')}) and transfer status is ${knowledgeState.transferStatus.replace(/_/g, ' ')}.`;
  } else if (
    (knowledgeState.proficiency === 'demonstrated_repeatedly' ||
      knowledgeState.proficiency === 'mastered' ||
      (knowledgeState.proficiency === 'demonstrated_independently' &&
        knowledgeState.confidenceScore >= 80 &&
        context.consecutiveIndependentPasses >= 2)) &&
    knowledgeState.hasVerifiedRichUnaidedPass
  ) {
    mode = 'challenge';
    rationale = `Challenge practice selected because competency evidence is strong (${knowledgeState.confidenceScore}% confidence, ${knowledgeState.proficiency.replace(/_/g, ' ')}).`;
  } else if (
    knowledgeState.proficiency === 'not_started' ||
    knowledgeState.proficiency === 'attempted' ||
    knowledgeState.proficiency === 'introduced'
  ) {
    mode = 'guided';
    rationale = `Guided practice selected for an early-stage competency (${knowledgeState.proficiency.replace(/_/g, ' ')}) to build core mental models before independent application.`;
  } else {
    mode = 'application';
    rationale = `Application practice selected to move "${baseContext.targetCompetency.title}" from ${knowledgeState.proficiency.replace(/_/g, ' ')} toward independent demonstration.`;
  }

  // Respect explicit learner mode preference ONLY when it does not bypass critical prerequisites
  if (options?.preferredMode && !hasUnhealthyPrereqs) {
    // Allow opting into misconception_targeted only if misconceptions exist, or allow foundational/guided/application/retention/transfer/challenge when safe
    const requested = options.preferredMode;
    if (
      requested === 'foundational' ||
      requested === 'guided' ||
      requested === 'application' ||
      requested === 'retention' ||
      (requested === 'misconception_targeted' && hasActiveMisconceptions) ||
      (requested === 'transfer' &&
        (hasPriorDemonstration || knowledgeState.confidenceScore >= 60)) ||
      (requested === 'challenge' &&
        (hasPriorDemonstration || knowledgeState.confidenceScore >= 70))
    ) {
      if (requested !== mode) {
        mode = requested;
        rationale = `Learner requested ${requested.replace(/_/g, ' ')} practice (validated against prerequisites and current readiness).`;
      }
    }
  }

  const difficulty = selectPracticeDifficulty({ context, mode });
  const { format, avoidedFormats } = selectExerciseFormatForContext({
    subject: baseContext.subject,
    adapter,
    mode,
    difficulty,
    recentFormats: context.recentFormats,
  });

  return {
    mode,
    difficulty,
    format,
    targetCompetencyId: baseContext.targetCompetency.id,
    targetCompetencyCode: baseContext.targetCompetency.code,
    targetCompetencyTitle: baseContext.targetCompetency.title,
    ...(targetPrerequisiteId ? { targetPrerequisiteId } : {}),
    targetMisconceptionIds: activeMisconceptions.map((m) => m.id),
    rationale,
    orchestratorDecision,
    adapterId: adapter.id,
    adapterLabel: adapter.label,
    isProgrammingDomain: adapter.isProgrammingDomain,
    avoidedFormats,
    avoidedPatternFingerprints: context.recentPatternFingerprints,
    requiresTransferNovelty: mode === 'transfer',
  };
}

export interface PracticeEvidenceMappingSpec {
  shouldRecord: boolean;
  reason: string;
  competencyId: string;
  sourceType: CompetencyEvidence['sourceType'];
  verificationType: CompetencyEvidence['verificationType'];
  assisted: boolean;
  evidenceScope: EvidenceScopeHint;
  dimension: EvidenceDimension;
  score: number;
  passed: boolean;
  summary: string;
}

/**
 * Maps an evaluated practice attempt into a Phase 4.0-compliant CompetencyEvidence
 * specification.
 *
 * Enforces all Phase 4.0 anti-inflation & provenance guarantees:
 * - Ambiguous responses are NEVER recorded as pass or failure evidence.
 * - Viewing a worked solution before submitting is formative-only (no mastery promotion).
 * - Small hints & substantial assistance set `assisted: true` (Phase 4.0 caps <= 70, blocks independent mastery).
 * - Objective-only formats set `evidenceScope: 'objective_only'` (Phase 4.0 caps <= 65, blocks independent mastery).
 * - Unexecuted AI code review is NEVER labeled `sandbox_execution` or `practical_lab`.
 * - Transfer evidence is tagged `dimension: 'transfer_unfamiliar'` only when independent.
 */
export function mapPracticeAttemptToEvidenceSpec(params: {
  exercise: PracticeExerciseFull;
  evaluation: PracticeEvaluationResult;
  assistanceLevel: PracticeAssistanceLevel;
  attemptId: string;
}): PracticeEvidenceMappingSpec {
  const { exercise, evaluation, assistanceLevel } = params;
  const targetCompetencyId = exercise.targetCompetencyId;

  if (evaluation.outcome === 'ambiguous') {
    return {
      shouldRecord: false,
      reason:
        'Ambiguous learner response was not recorded as competency evidence to avoid unfair penalty or false mastery credit.',
      competencyId: targetCompetencyId,
      sourceType: 'exercise',
      verificationType: 'self_check',
      assisted: true,
      evidenceScope: 'objective_only',
      dimension: 'conceptual_understanding',
      score: evaluation.scorePercent,
      passed: false,
      summary: `[${exercise.targetCompetencyCode}] Ambiguous practice response — clarification needed.`,
    };
  }

  if (assistanceLevel === 'worked_solution') {
    return {
      shouldRecord: false,
      reason:
        'Worked solution was revealed prior to submission; recorded as formative study only with no competency mastery credit.',
      competencyId: targetCompetencyId,
      sourceType: 'exercise',
      verificationType: 'self_check',
      assisted: true,
      evidenceScope: 'objective_only',
      dimension: 'conceptual_understanding',
      score: evaluation.scorePercent,
      passed: false,
      summary: `[${exercise.targetCompetencyCode}] Formative worked-solution practice "${exercise.title}" (no mastery promotion).`,
    };
  }

  if (
    evaluation.verificationMethod === 'sandbox_execution' &&
    (evaluation.sandboxSummary?.status === 'security_blocked' ||
      evaluation.sandboxSummary?.status === 'unavailable_runtime' ||
      evaluation.sandboxSummary?.status === 'unsupported_challenge' ||
      evaluation.sandboxSummary?.infrastructureFailure === true ||
      evaluation.sandboxSummary?.executed === false ||
      (evaluation.sandboxSummary?.totalTests === 0 &&
        evaluation.sandboxSummary?.status === 'failed'))
  ) {
    return {
      shouldRecord: false,
      reason:
        evaluation.sandboxSummary?.infrastructureFailure ||
        evaluation.sandboxSummary?.status === 'unavailable_runtime' ||
        evaluation.sandboxSummary?.status === 'unsupported_challenge'
          ? 'Execution infrastructure or dependency unavailable; no competency evidence was recorded.'
          : 'Sandbox blocked or did not execute the submitted code; no competency evidence was recorded.',
      competencyId: targetCompetencyId,
      sourceType: 'practical_lab',
      verificationType: 'sandbox_execution',
      assisted: assistanceLevel !== 'independent' || exercise.mode === 'guided',
      evidenceScope: 'mixed_or_practical',
      dimension: 'practical_implementation',
      score: evaluation.scorePercent,
      passed: false,
      summary: `[${exercise.targetCompetencyCode}] Sandbox execution did not complete (${evaluation.sandboxSummary?.status ?? 'unavailable'}) for "${exercise.title}" (no competency evidence recorded).`,
    };
  }

  const isGuidedPractice = exercise.mode === 'guided';
  const assisted = assistanceLevel !== 'independent' || isGuidedPractice;
  const isObjectiveFormat = OBJECTIVE_ONLY_FORMATS.has(exercise.format);

  let sourceType: CompetencyEvidence['sourceType'] = 'exercise';
  let verificationType: CompetencyEvidence['verificationType'] = 'ai_rubric';
  let evidenceScope: EvidenceScopeHint = 'mixed_or_practical';
  let dimension: EvidenceDimension = 'independent_problem_solving';

  if (evaluation.verificationMethod === 'sandbox_execution') {
    sourceType =
      exercise.mode === 'retention' ? 'retention_review' : 'practical_lab';
    verificationType = 'sandbox_execution';
    evidenceScope = 'mixed_or_practical';
    dimension =
      exercise.mode === 'transfer' && !assisted
        ? 'transfer_unfamiliar'
        : exercise.mode === 'retention'
          ? 'knowledge_retention'
          : 'practical_implementation';
  } else if (exercise.format === 'terminal_command') {
    // Simulated terminal command matching is NEVER classified as real shell execution or practical_lab.
    sourceType = exercise.mode === 'retention' ? 'retention_review' : 'exercise';
    verificationType =
      evaluation.verificationMethod === 'deterministic' ? 'deterministic' : 'ai_rubric';
    evidenceScope = 'objective_only';
    dimension =
      exercise.mode === 'retention'
        ? 'knowledge_retention'
        : 'conceptual_understanding';
  } else if (isObjectiveFormat) {
    sourceType = exercise.mode === 'retention' ? 'retention_review' : 'exercise';
    verificationType = 'deterministic';
    evidenceScope = 'objective_only';
    dimension =
      exercise.mode === 'retention'
        ? 'knowledge_retention'
        : 'conceptual_understanding';
  } else if (evaluation.verificationMethod === 'ai_advisory_unexecuted') {
    // Strictly never claim sandbox execution or practical lab credit for unexecuted code
    sourceType = exercise.mode === 'retention' ? 'retention_review' : 'exercise';
    verificationType = 'ai_rubric';
    evidenceScope = 'mixed_or_practical';
    dimension =
      exercise.mode === 'retention'
        ? 'knowledge_retention'
        : 'explanation_reasoning';
  } else {
    sourceType = exercise.mode === 'retention' ? 'retention_review' : 'exercise';
    verificationType = 'ai_rubric';
    evidenceScope = 'mixed_or_practical';
    if (exercise.mode === 'transfer' && !assisted) {
      dimension = 'transfer_unfamiliar';
    } else if (exercise.mode === 'retention') {
      dimension = 'knowledge_retention';
    } else if (
      exercise.format === 'architecture_decision' ||
      exercise.format === 'scenario' ||
      exercise.format === 'configuration_analysis' ||
      exercise.format === 'practical_task'
    ) {
      dimension = 'practical_implementation';
    } else {
      dimension = 'explanation_reasoning';
    }
  }

  const assistanceNote =
    assistanceLevel !== 'independent'
      ? ` (${assistanceLevel.replace(/_/g, ' ')})`
      : isGuidedPractice
        ? ' (guided practice — scaffolded)'
        : ' (independent)';
  const verificationNote =
    exercise.format === 'terminal_command'
      ? ' [simulated terminal command check — no real shell executed]'
      : evaluation.verificationMethod === 'ai_advisory_unexecuted'
        ? ' [AI advisory review — code not executed]'
        : evaluation.verificationMethod === 'sandbox_execution'
          ? evaluation.passed
            ? ' [sandbox tests passed]'
            : ' [sandbox tests failed]'
          : '';

  return {
    shouldRecord: true,
    reason: assisted
      ? isGuidedPractice && assistanceLevel === 'independent'
        ? `Recorded as assisted ${sourceType} evidence (${evidenceScope}, scaffolded guided practice); cannot establish independent mastery.`
        : `Recorded as assisted ${sourceType} evidence (${evidenceScope}); cannot establish independent mastery.`
      : exercise.format === 'terminal_command'
        ? `Recorded as objective-only simulated terminal command evidence (no real shell executed; capped at 65 confidence, cannot establish independent mastery alone).`
        : isObjectiveFormat
          ? `Recorded as objective-only ${sourceType} evidence (capped at 65 confidence, cannot establish independent mastery alone).`
          : `Recorded as independent ${sourceType} evidence (${dimension}, ${verificationType}).`,
    competencyId: targetCompetencyId,
    sourceType,
    verificationType,
    assisted,
    evidenceScope,
    dimension,
    score: evaluation.scorePercent,
    passed: evaluation.passed,
    summary: `[${exercise.targetCompetencyCode}] Adaptive ${exercise.mode.replace(/_/g, ' ')} practice "${exercise.title}" (${exercise.format.replace(/_/g, ' ')})${assistanceNote}: ${evaluation.scorePercent}%${verificationNote}.`,
  };
}

/**
 * Strips all server-only evaluation secrets (correctOptionIds, expectedNumericValue,
 * numericTolerance, expectedAnswer, rubricCriteria, partialCreditGuidance,
 * referenceSolution, explanation, sandboxTestCode) from an exercise before sending
 * it to the learner client.
 *
 * Reference solution & explanation are included ONLY if `workedSolutionRevealed`
 * or `submitted` is true.
 */
export function sanitizeExerciseForLearner(
  exercise: PracticeExerciseFull | null,
  state: {
    currentHintIndex: number;
    workedSolutionRevealed: boolean;
    submitted: boolean;
  }
): PracticeExercisePublic | null {
  if (!exercise) return null;

  const revealWorked = state.workedSolutionRevealed || state.submitted;
  const revealedHints = exercise.hints.slice(
    0,
    Math.max(0, Math.min(exercise.hints.length, state.currentHintIndex))
  );
  const resolvedInteractionType = resolveChallengeInteractionType({
    interactionType: exercise.interactionType,
    format: exercise.format,
    options: exercise.options,
    correctOptionIds: exercise.correctOptionIds,
    blanks: exercise.blanks,
    conceptQuestions: exercise.conceptQuestions,
    expectedNumericValue: exercise.expectedNumericValue,
    acceptedCommands: exercise.acceptedCommands,
    sequenceItems: exercise.sequenceItems,
    starterCode: exercise.starterCode,
  });
  const isCodeChallenge =
    resolvedInteractionType === 'code_editor' ||
    resolvedInteractionType === 'debugging';
  const looksLikeMisclassifiedOptionQuestion =
    /\bselects?\s+option\s+[a-f]\b/i.test(
      `${exercise.prompt} ${exercise.instructions.join(' ')}`
    );
  const normalizedTask = extractAndNormalizeChallengeTask({
    prompt: exercise.prompt,
    starterCode: isCodeChallenge ? exercise.starterCode : undefined,
    acceptanceCriteria: exercise.instructions,
    targetSignature: isCodeChallenge ? exercise.targetSignature : undefined,
    expectedExamples: exercise.expectedExamples,
    publicExamples: exercise.publicExamples,
    visibleChecks: exercise.visibleChecks,
    language: isCodeChallenge ? exercise.codeLanguage ?? 'python' : undefined,
  });

  const starterPrep =
    isCodeChallenge && !looksLikeMisclassifiedOptionQuestion
      ? validateAndPrepareStarterCode({
          language: exercise.codeLanguage ?? 'python',
          starterCode: normalizedTask.starterCode,
          title: exercise.title,
          prompt: normalizedTask.prompt,
          instructions: normalizedTask.instructions,
          targetSignature: normalizedTask.targetSignature,
        })
      : null;
  const hydratedStarterCode =
    starterPrep && starterPrep.ok && starterPrep.code.trim().length > 0
      ? normalizeTodoStepNumbering(starterPrep.code, exercise.codeLanguage ?? 'python')
      : undefined;

  return {
    id: exercise.id,
    mode: exercise.mode,
    difficulty: exercise.difficulty,
    format: exercise.format,
    interactionType: resolvedInteractionType,
    title: exercise.title,
    prompt: normalizedTask.prompt,
    ...(exercise.scenarioContext
      ? { scenarioContext: exercise.scenarioContext }
      : {}),
    instructions: normalizedTask.instructions,
    estimatedMinutes: exercise.estimatedMinutes,
    targetCompetencyId: exercise.targetCompetencyId,
    targetCompetencyCode: exercise.targetCompetencyCode,
    targetCompetencyTitle: exercise.targetCompetencyTitle,
    ...(exercise.targetPrerequisiteId
      ? { targetPrerequisiteId: exercise.targetPrerequisiteId }
      : {}),
    ...(exercise.targetMisconceptionId
      ? { targetMisconceptionId: exercise.targetMisconceptionId }
      : {}),
    selectionRationale: exercise.selectionRationale,
    ...(exercise.noveltyNote ? { noveltyNote: exercise.noveltyNote } : {}),
    ...(exercise.options ? { options: exercise.options.map((o) => ({ ...o })) } : {}),
    ...(exercise.blanks
      ? {
          blanks: exercise.blanks.map((b) => ({
            id: b.id,
            ...(b.label !== undefined ? { label: b.label } : {}),
            ...(b.placeholder !== undefined ? { placeholder: b.placeholder } : {}),
          })),
        }
      : {}),
    ...(exercise.conceptQuestions
      ? {
          conceptQuestions: exercise.conceptQuestions.map((q) => ({
            id: q.id,
            conceptTag: q.conceptTag,
            type: q.type,
            prompt: q.prompt,
            ...(q.options
              ? { options: q.options.map((o) => ({ id: o.id, label: o.label })) }
              : {}),
            ...(q.blanks
              ? {
                  blanks: q.blanks.map((b) => ({
                    id: b.id,
                    ...(b.label !== undefined ? { label: b.label } : {}),
                    ...(b.placeholder !== undefined ? { placeholder: b.placeholder } : {}),
                  })),
                }
              : {}),
          })),
        }
      : {}),
    ...(exercise.numericUnit ? { numericUnit: exercise.numericUnit } : {}),
    ...(exercise.roundingInstruction
      ? { roundingInstruction: exercise.roundingInstruction }
      : {}),
    ...(exercise.terminalPrompt ? { terminalPrompt: exercise.terminalPrompt } : {}),
    ...(exercise.starterCommand ? { starterCommand: exercise.starterCommand } : {}),
    ...(exercise.sequenceItems
      ? {
          sequenceItems: presentPublicSequenceItems(
            exercise.sequenceItems,
            exercise.correctSequenceIds,
            exercise.id
          ),
        }
      : {}),
    ...(hydratedStarterCode ? { starterCode: hydratedStarterCode } : {}),
    ...(exercise.codeLanguage ? { codeLanguage: exercise.codeLanguage } : {}),
    ...(exercise.entryFileName ? { entryFileName: exercise.entryFileName } : {}),
    ...(normalizedTask.targetSignature
      ? { targetSignature: normalizedTask.targetSignature }
      : {}),
    ...(normalizedTask.expectedExamples
      ? {
          expectedExamples: normalizedTask.expectedExamples,
          publicExamples: normalizedTask.expectedExamples,
        }
      : {}),
    ...(normalizedTask.visibleChecks.length > 0
      ? { visibleChecks: normalizedTask.visibleChecks }
      : {}),
    ...(normalizedTask.todoLocations.length > 0
      ? { todoLocations: normalizedTask.todoLocations }
      : {}),
    ...(exercise.runtimeRequirements ?? normalizedTask.runtimeRequirements
      ? {
          runtimeRequirements:
            exercise.runtimeRequirements ?? normalizedTask.runtimeRequirements,
        }
      : {}),
    totalHintsAvailable: exercise.hints.length,
    revealedHints,
    workedSolutionRevealed: state.workedSolutionRevealed,
    ...(revealWorked
      ? {
          workedSolution: {
            referenceSolution: exercise.referenceSolution,
            explanation: exercise.explanation,
          },
        }
      : {}),
    generatedAt: exercise.generatedAt,
  };
}

/**
 * Projects a persisted PracticeSession into a strictly learner-safe API payload.
 * Guarantees expected answers, rubrics, test harnesses, and unrevealed hints never leak.
 */
export function sanitizePracticeSessionForClient(
  session: PracticeSession
): PracticeSessionPublic {
  const currentExerciseId = session.currentExercise?.id;
  const hasExecutedSubmissionForCurrent =
    session.currentExerciseSubmitted &&
    Boolean(currentExerciseId) &&
    session.attempts.some(
      (a) =>
        a.exerciseId === currentExerciseId &&
        a.evaluation.sandboxSummary?.executed !== false &&
        a.evaluation.outcome !== 'ambiguous'
    );
  return {
    id: session.id,
    userId: session.userId,
    learningPathId: session.learningPathId,
    moduleId: session.moduleId,
    lessonId: session.lessonId,
    competencyId: session.competencyId,
    competencyCode: session.competencyCode,
    competencyTitle: session.competencyTitle,
    subject: session.subject,
    instructionalFormat: session.instructionalFormat,
    status: session.status,
    currentMode: session.currentMode,
    currentDifficulty: session.currentDifficulty,
    currentAssistanceLevel: session.currentAssistanceLevel,
    currentHintIndex: session.currentHintIndex,
    workedSolutionRevealedForCurrent: session.workedSolutionRevealedForCurrent,
    currentExerciseSubmitted: session.currentExerciseSubmitted,
    currentExercise: sanitizeExerciseForLearner(session.currentExercise, {
      currentHintIndex: session.currentHintIndex,
      workedSolutionRevealed: session.workedSolutionRevealedForCurrent,
      submitted: hasExecutedSubmissionForCurrent,
    }),
    attempts: session.attempts,
    version: session.version,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    ...(session.completedAt ? { completedAt: session.completedAt } : {}),
  };
}

/**
 * Converts a lesson's embedded Exercise (either newly structured or legacy)
 * into a full server-side PracticeExerciseFull so it runs through the exact
 * same authoritative Adaptive Practice evaluators, sandbox, idempotency,
 * hidden-answer sanitization, and Phase 4.0 evidence projection.
 */
export function buildPracticeExerciseFromLessonExercise(params: {
  lesson: import('../../shared/types').Lesson;
  exercise: import('../../shared/types').Exercise;
  context: AdaptivePracticeContext;
  decision: PracticeSelectionDecision;
  nowIso: string;
  exerciseIdOverride?: string;
}): PracticeExerciseFull {
  const { lesson, exercise, context, decision, nowIso } = params;
  const base = context.baseContext;

  const normalizeLabLanguage = (
    raw?: string
  ): import('../../shared/types').LabLanguage | undefined => {
    const key = (raw ?? '').trim().toLowerCase();
    if (key === 'javascript' || key === 'js') return 'javascript';
    if (key === 'typescript' || key === 'ts') return 'typescript';
    if (key === 'python' || key === 'py') return 'python';
    return undefined;
  };

  const inferCodeLanguage = (): import('../../shared/types').LabLanguage | undefined => {
    const explicit =
      normalizeLabLanguage(exercise.language) ??
      normalizeLabLanguage(lesson.codeExamples?.[0]?.language);
    if (explicit) return explicit;
    const text = `${base.subject} ${lesson.title} ${exercise.prompt}`.toLowerCase();
    if (/\b(python|fastapi|pydantic|django|flask|pytest|pandas|numpy)\b/.test(text)) {
      return 'python';
    }
    if (/\b(typescript|tsx|ts)\b/.test(text)) {
      return 'typescript';
    }
    if (/\b(javascript|node|react|express|js)\b/.test(text)) {
      return 'javascript';
    }
    return undefined;
  };

  const detectedCodeLang = inferCodeLanguage();

  const explicitInteraction = parseChallengeInteractionType(
    exercise.interactionType
  );
  const hasRealSequence =
    Boolean(exercise.sequenceItems && exercise.sequenceItems.length >= 2);
  const hasRealTerminal =
    Boolean(exercise.acceptedCommands && exercise.acceptedCommands.length >= 1) ||
    explicitInteraction === 'terminal_command' ||
    exercise.responseFormat === 'terminal_command';
  const hasRealConceptCheck =
    Boolean(exercise.conceptQuestions && exercise.conceptQuestions.length > 0) ||
    explicitInteraction === 'concept_check' ||
    exercise.responseFormat === 'concept_check';
  const hasRealBlanks =
    Boolean(exercise.blanks && exercise.blanks.length > 0) ||
    explicitInteraction === 'fill_in_blank' ||
    exercise.responseFormat === 'fill_in_blank';

  const isSetupConfirm =
    !hasRealSequence &&
    !hasRealTerminal &&
    !hasRealConceptCheck &&
    !hasRealBlanks &&
    (!exercise.options || exercise.options.length < 2) &&
    !exercise.sandboxTestCode?.trim() &&
    isSetupConfirmationLesson(lesson.title, exercise.title, exercise.prompt);

  const isCliCmd =
    !isSetupConfirm &&
    !hasRealTerminal &&
    !hasRealSequence &&
    !hasRealConceptCheck &&
    !hasRealBlanks &&
    (!exercise.options || exercise.options.length < 2) &&
    !exercise.sandboxTestCode?.trim() &&
    isCliCommandLesson(lesson.title, exercise.title, exercise.prompt);

  const inferredFormat: PracticeExerciseFormat = isSetupConfirm
    ? 'multiple_choice'
    : hasRealConceptCheck
      ? 'concept_check'
      : hasRealBlanks
        ? 'fill_in_blank'
        : hasRealTerminal
          ? 'terminal_command'
          : hasRealSequence
            ? 'sequence'
        : explicitInteraction
          ? interactionTypeToPracticeFormat(explicitInteraction)
          : isCliCmd
            ? 'configuration_analysis'
            : exercise.responseFormat ??
              (exercise.options && exercise.options.length >= 2
                ? exercise.correctOptionIds && exercise.correctOptionIds.length > 1
                  ? 'multiple_select'
                  : 'multiple_choice'
                : typeof exercise.expectedNumericValue === 'number'
                  ? 'numerical'
                  : exercise.type === 'debugging' && detectedCodeLang
                    ? 'debugging'
                    : exercise.starterCode && detectedCodeLang
                      ? 'code_writing'
                      : exercise.type === 'design'
                        ? 'architecture_decision'
                        : lesson.format === 'coding_and_debugging'
                          ? 'code_writing'
                          : lesson.format === 'cloud_and_operations' ||
                              lesson.format === 'troubleshooting_and_cli'
                            ? 'configuration_analysis'
                            : 'short_written');

  const resolvedInteractionType = resolveChallengeInteractionType({
    interactionType: explicitInteraction,
    format: inferredFormat,
    options: isSetupConfirm ? SETUP_CONFIRMATION_OPTIONS : exercise.options,
    correctOptionIds: exercise.correctOptionIds,
    blanks: exercise.blanks,
    conceptQuestions: exercise.conceptQuestions,
    expectedNumericValue: exercise.expectedNumericValue,
    acceptedCommands: exercise.acceptedCommands,
    sequenceItems: exercise.sequenceItems,
    starterCode: exercise.starterCode,
    type: exercise.type,
  });

  const isCode =
    !isSetupConfirm &&
    !isCliCmd &&
    (inferredFormat === 'code_writing' || inferredFormat === 'debugging');
  const codeLanguage = isCode ? detectedCodeLang ?? 'python' : undefined;

  const normalizedContract = extractAndNormalizeChallengeTask({
    prompt: exercise.prompt,
    starterCode: exercise.starterCode,
    acceptanceCriteria: exercise.acceptanceCriteria,
    targetSignature: exercise.targetSignature,
    expectedExamples: exercise.expectedExamples,
    publicExamples: exercise.publicExamples,
    visibleChecks: exercise.visibleChecks,
    language: codeLanguage,
    executionMode:
      codeLanguage && ['javascript', 'typescript', 'python'].includes(codeLanguage)
        ? 'sandbox'
        : 'rubric_fallback',
  });

  const preparedStarter =
    isCode && codeLanguage
      ? validateAndPrepareStarterCode({
          language: codeLanguage,
          starterCode: normalizedContract.starterCode,
          title: exercise.title,
          prompt: normalizedContract.prompt,
          instructions: normalizedContract.instructions,
          subject: base.subject,
          lessonTitle: lesson.title,
          targetSignature: normalizedContract.targetSignature,
        })
      : null;

  const finalStarterCode =
    preparedStarter && preparedStarter.ok && preparedStarter.code.trim().length > 0
      ? preparedStarter.code
      : undefined;
  const finalTargetSignature =
    normalizedContract.targetSignature ||
    (finalStarterCode && codeLanguage
      ? extractAndNormalizeChallengeTask({
          prompt: normalizedContract.prompt,
          starterCode: finalStarterCode,
          acceptanceCriteria: normalizedContract.instructions,
          language: codeLanguage,
        }).targetSignature
      : undefined);

  const hints: import('../../shared/types').PracticeExerciseHint[] = (
    exercise.hints.length > 0
      ? exercise.hints
      : [
          `Review the core concept in "${lesson.title}" and map your answer to the acceptance criteria.`,
          'Break the requirement into concrete inputs, transformations, and verification checks.',
        ]
  )
    .slice(0, 3)
    .map((hintText, idx) => {
      const level = (idx + 1) as 1 | 2 | 3;
      const assistanceLevel: Exclude<
        import('../../shared/types').PracticeAssistanceLevel,
        'independent' | 'worked_solution'
      > = level === 1 ? 'small_hint' : 'substantial_assistance';
      return {
        level,
        assistanceLevel,
        prompt: `Hint ${level}`,
        guidance: hintText,
      };
    });

  const splitCriteriaForRubric = normalizedContract.instructions;

  const rubricCriteria: import('../../shared/types').PracticeRubricCriterion[] =
    exercise.conceptQuestions && exercise.conceptQuestions.length > 0
      ? exercise.conceptQuestions.map((q, _idx, arr) => ({
          id: q.id,
          description: `${q.conceptTag}: ${q.prompt}`,
          weight: Math.round((100 / arr.length) * 10) / 10,
          requiredForFullCredit: true,
        }))
      : (
          splitCriteriaForRubric.length > 0
            ? splitCriteriaForRubric
            : ['Demonstrates accurate, verifiable understanding of the lesson objective.']
        )
          .slice(0, 6)
          .map((desc, idx, arr) => ({
            id: `crit-${idx + 1}`,
            description: desc,
            weight: Math.round((100 / arr.length) * 10) / 10,
            requiredForFullCredit: idx === 0,
          }));

  const criteriaSummary =
    splitCriteriaForRubric.length > 0
      ? splitCriteriaForRubric.join('; ')
      : `Accurate completion of ${exercise.title}`;

  const hasSetupConfirmationOptions = Boolean(
    exercise.options?.some((o) => o.id === SETUP_CONFIRMATION_OPTION_IDS.completed)
  );
  const isAnySetupCheck = isSetupConfirm || hasSetupConfirmationOptions;

  const effectiveOptions = isSetupConfirm
    ? SETUP_CONFIRMATION_OPTIONS.map((o) => ({ ...o }))
    : exercise.options?.map((o) => ({ ...o }));
  const effectiveCorrectOptionIds = isAnySetupCheck
    ? exercise.correctOptionIds && exercise.correctOptionIds.length > 0
      ? [...exercise.correctOptionIds]
      : [SETUP_CONFIRMATION_OPTION_IDS.completed]
    : exercise.correctOptionIds
      ? [...exercise.correctOptionIds]
      : undefined;

  const isQuizQuestionPrompt =
    /\?\s*$/.test(normalizedContract.prompt.trim()) ||
    /^(?:which|what|how|why)\b/i.test(normalizedContract.prompt.trim());

  return {
    id: params.exerciseIdOverride ?? `lesson-chal-${lesson.id}-${exercise.id}`,
    mode: decision.mode,
    difficulty: decision.difficulty,
    format: inferredFormat,
    interactionType: resolvedInteractionType,
    title: isAnySetupCheck ? `Setup Check: ${lesson.title}` : exercise.title,
    prompt: isAnySetupCheck
      ? normalizedContract.prompt.length > 0 && !isQuizQuestionPrompt
        ? `${normalizedContract.prompt} Complete the steps in the Lesson Guide on your machine, verify the expected output, and confirm below.`
        : `Complete the setup steps in the Lesson Guide for "${lesson.title}", verify the expected output on your machine, and confirm your status below.`
      : normalizedContract.prompt,
    scenarioContext:
      exercise.scenarioContext?.trim() || `Lesson challenge for "${lesson.title}".`,
    instructions: [
      ...(splitCriteriaForRubric.length > 0
        ? splitCriteriaForRubric
        : ['Address all requirements clearly and concisely.']),
      ...(exercise.partialCreditRules
        ? [`Partial credit: ${exercise.partialCreditRules}`]
        : []),
    ],
    estimatedMinutes: Math.max(
      5,
      Math.min(20, Math.round(lesson.estimatedMinutes / 2) || 10)
    ),
    targetCompetencyId: base.targetCompetency.id,
    targetCompetencyCode: base.targetCompetency.code,
    targetCompetencyTitle: base.targetCompetency.title,
    selectionRationale: `Embedded interactive challenge for "${lesson.title}" (${inferredFormat}).`,
    patternFingerprint: `lesson:${lesson.id}:${exercise.id}`,
    ...(effectiveOptions ? { options: effectiveOptions } : {}),
    ...(effectiveCorrectOptionIds
      ? { correctOptionIds: effectiveCorrectOptionIds }
      : {}),
    ...(exercise.blanks
      ? {
          blanks: exercise.blanks.map((b) => ({
            ...b,
            acceptedAnswers: [...b.acceptedAnswers],
          })),
        }
      : {}),
    ...(exercise.conceptQuestions
      ? {
          conceptQuestions: exercise.conceptQuestions.map((q) => ({
            ...q,
            ...(q.options ? { options: q.options.map((o) => ({ ...o })) } : {}),
            ...(q.correctOptionIds ? { correctOptionIds: [...q.correctOptionIds] } : {}),
            ...(q.blanks
              ? {
                  blanks: q.blanks.map((b) => ({
                    ...b,
                    acceptedAnswers: [...b.acceptedAnswers],
                  })),
                }
              : {}),
          })),
        }
      : {}),
    ...(typeof exercise.expectedNumericValue === 'number'
      ? {
          expectedNumericValue: exercise.expectedNumericValue,
          numericTolerance: exercise.numericTolerance ?? 0.01,
          ...(exercise.numericUnit ? { numericUnit: exercise.numericUnit } : {}),
          ...(exercise.roundingInstruction
            ? { roundingInstruction: exercise.roundingInstruction }
            : {}),
          ...(exercise.calculationExpression
            ? { calculationExpression: exercise.calculationExpression }
            : {}),
        }
      : {}),
    ...(inferredFormat === 'terminal_command'
      ? {
          terminalPrompt: exercise.terminalPrompt || '$',
          ...(exercise.starterCommand ? { starterCommand: exercise.starterCommand } : {}),
          ...(exercise.acceptedCommands
            ? { acceptedCommands: [...exercise.acceptedCommands] }
            : {}),
          ...(exercise.requiredCommandTokens
            ? { requiredCommandTokens: [...exercise.requiredCommandTokens] }
            : {}),
          ...(exercise.simulatedStdout
            ? { simulatedStdout: exercise.simulatedStdout }
            : {}),
        }
      : {}),
    ...(inferredFormat === 'sequence' && exercise.sequenceItems
      ? {
          sequenceItems: exercise.sequenceItems.map((s) => ({ ...s })),
          ...(exercise.correctSequenceIds
            ? { correctSequenceIds: [...exercise.correctSequenceIds] }
            : {}),
        }
      : {}),
    ...(!isSetupConfirm && !isCliCmd && finalStarterCode
      ? { starterCode: finalStarterCode }
      : {}),
    ...(codeLanguage ? { codeLanguage } : {}),
    ...(!isSetupConfirm && finalTargetSignature
      ? { targetSignature: finalTargetSignature }
      : {}),
    ...(normalizedContract.expectedExamples
      ? {
          expectedExamples: normalizedContract.expectedExamples,
          publicExamples: normalizedContract.expectedExamples,
        }
      : {}),
    ...(normalizedContract.visibleChecks.length > 0
      ? { visibleChecks: normalizedContract.visibleChecks }
      : {}),
    ...(exercise.privateTestCases
      ? { privateTestCases: exercise.privateTestCases }
      : {}),
    ...(preparedStarter && preparedStarter.todoLocations.length > 0
      ? { todoLocations: preparedStarter.todoLocations }
      : normalizedContract.todoLocations.length > 0
        ? { todoLocations: normalizedContract.todoLocations }
        : {}),
    ...(normalizedContract.runtimeRequirements
      ? { runtimeRequirements: normalizedContract.runtimeRequirements }
      : {}),
    ...(exercise.sandboxTestCode
      ? { sandboxTestCode: exercise.sandboxTestCode }
      : {}),
    hints,
    expectedAnswer: isSetupConfirm
      ? 'Complete all setup commands in the Lesson Guide and confirm the expected output.'
      : exercise.referenceSolution ??
        `A complete answer satisfies: ${criteriaSummary}.`,
    rubricCriteria,
    partialCreditGuidance:
      exercise.partialCreditRules ??
      'Award partial credit when core concepts are accurate even if minor details or edge cases are incomplete.',
    referenceSolution: isSetupConfirm
      ? `Verify all setup criteria for "${lesson.title}": ${criteriaSummary}.`
      : exercise.referenceSolution ??
        `A complete answer satisfies all criteria: ${criteriaSummary}.`,
    explanation: isSetupConfirm
      ? 'Setup checks confirm your local or external environment is configured cleanly before moving on to hands-on coding and deployment challenges.'
      : exercise.explanation?.trim() ||
        `Evaluates your mastery of "${lesson.title}" against the stated acceptance criteria.`,
    generatedByModel: 'lesson_embedded_challenge',
    generatedAt: nowIso,
  };
}
