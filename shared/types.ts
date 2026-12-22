/**
 * SkillForge AI — Domain Entities & Schema Types
 *
 * Designed for relational PostgreSQL + Drizzle compatibility and Firestore
 * multi-user isolation (normalized IDs, explicit timestamps, ownership scoping,
 * and strict separation between generated curriculum content and learner-specific
 * evidence, spaced-repetition schedules, and lab execution results).
 */

export type CompetencyStatus =
  | 'not_started'
  | 'attempted'
  | 'introduced'
  | 'practising'
  | 'demonstrated_with_guidance'
  | 'demonstrated_with_assistance'
  | 'demonstrated_independently'
  | 'demonstrated_repeatedly'
  | 'mastered';

export type EvidenceDimension =
  | 'conceptual_understanding'
  | 'practical_implementation'
  | 'independent_problem_solving'
  | 'explanation_reasoning'
  | 'knowledge_retention'
  | 'transfer_unfamiliar';

export type InstructionalFormat =
  | 'coding_and_debugging'
  | 'architecture_and_design'
  | 'cloud_and_operations'
  | 'troubleshooting_and_cli'
  | 'conceptual_and_mathematical';

export type MentorMode =
  | 'hint'
  | 'explain'
  | 'debug'
  | 'review'
  | 'challenge'
  | 'solution';

export type AssessmentQuestionType =
  | 'multiple_choice'
  | 'multiple_select'
  | 'short_answer'
  | 'conceptual_explanation'
  | 'code_completion'
  | 'debugging'
  | 'practical_task'
  | 'architecture_design';

export type LearningPathStatus = 'draft' | 'active' | 'completed' | 'archived';

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
}

export interface LearnerProfile {
  id: string;
  userId: string;
  experienceLevel: 'beginner' | 'intermediate' | 'advanced';
  primaryRole: string;
  weeklyHoursAvailable: number;
  preferredApproach: 'hands_on_first' | 'theory_then_practice' | 'project_driven';
  currentStreakDays: number;
  lastActiveDate: string; // YYYY-MM-DD
  createdAt: string;
  updatedAt: string;
}

export interface LearningGoal {
  id: string;
  userId: string;
  subject: string;
  rawGoalPrompt: string;
  targetProficiency: string;
  existingKnowledge: string[];
  practicalOutcomes: string[];
  weeklyHours: number;
  createdAt: string;
}

export interface Prerequisite {
  id: string;
  title: string;
  description: string;
  verified: boolean;
}

export interface LearningObjective {
  id: string;
  statement: string;
  measurableCriteria: string;
}

export interface Competency {
  id: string;
  learningPathId: string;
  code: string;
  title: string;
  description: string;
  status: CompetencyStatus;
  confidenceScore: number; // 0..100 based strictly on recorded evidence
  lastEvaluatedAt: string | null;
  dimensionScores?: Record<EvidenceDimension, number>;
  independentDemonstrationsCount?: number;
  retentionFailureStreak?: number;
  lastTransitionReason?: string;
}

export interface CompetencyEvidence {
  id: string;
  userId: string;
  competencyId: string;
  sourceType:
    | 'assessment'
    | 'exercise'
    | 'mentor_review'
    | 'project'
    | 'retention_review'
    | 'practical_lab';
  sourceId: string;
  verificationType:
    | 'deterministic'
    | 'ai_rubric'
    | 'self_check'
    | 'sandbox_execution';
  assisted: boolean;
  summary: string;
  score: number; // 0..100
  dimension?: EvidenceDimension;
  passed?: boolean;
  resultingStatus?: CompetencyStatus;
  decisionReason?: string;
  evidenceScope?: EvidenceScopeHint;
  sessionId?: string;
  createdAt: string;
}

export interface LessonResource {
  id: string;
  title: string;
  url: string;
  sourceType: 'official_docs' | 'specification' | 'reference_guide' | 'article';
  note: string;
}

export interface CodeExample {
  id: string;
  title: string;
  language: string;
  code: string;
  explanation: string;
  engineeringContext: string;
}

export interface ChallengeExpectedExample {
  input: string;
  output: string;
  description?: string;
}

export interface ChallengeVisibleCheck {
  id: string;
  label: string;
  input?: string;
  expectedOutput?: string;
}

export interface ChallengePrivateTestCase {
  id: string;
  name: string;
  assertionCode?: string;
  input?: string;
  expectedOutput?: string;
  hidden?: boolean;
}

export interface ChallengeRuntimeRequirements {
  language: LabLanguage;
  packages?: string[];
  executionMode: 'sandbox' | 'rubric_fallback';
}

export const CHALLENGE_INTERACTION_TYPES = [
  'code_editor',
  'multiple_choice',
  'multiple_select',
  'fill_in_blank',
  'concept_check',
  'short_text',
  'numerical',
  'terminal_command',
  'sequence',
  'debugging',
  'scenario',
  'structured_response',
] as const;

export type ChallengeInteractionType =
  (typeof CHALLENGE_INTERACTION_TYPES)[number];

export type ConceptCheckQuestionType =
  | 'multiple_choice'
  | 'multiple_select'
  | 'fill_in_blank';

export interface ConceptCheckBlankPublic {
  id: string;
  label?: string;
  placeholder?: string;
}

export interface ConceptCheckBlankFull extends ConceptCheckBlankPublic {
  acceptedAnswers: string[];
  caseSensitive?: boolean;
}

export interface ConceptCheckQuestionPublic {
  id: string;
  conceptTag: string;
  type: ConceptCheckQuestionType;
  prompt: string;
  options?: PracticeExerciseOption[];
  blanks?: ConceptCheckBlankPublic[];
}

export interface ConceptCheckQuestionFull extends ConceptCheckQuestionPublic {
  correctOptionIds?: string[];
  blanks?: ConceptCheckBlankFull[];
  explanation: string;
}

export interface ConceptCheckAnswerItem {
  selectedOptionIds?: string[];
  blankAnswers?: Record<string, string>;
}

/**
 * Strictly learner-safe public projection of a Lesson Exercise.
 * NEVER includes server-only answer keys, evaluation rubrics, reference solutions,
 * or private test assertions.
 */
export interface PublicLessonExercise {
  id: string;
  lessonId: string;
  title: string;
  type: 'guided' | 'independent' | 'debugging' | 'design';
  interactionType?: ChallengeInteractionType;
  prompt: string;
  scenarioContext?: string;
  starterCode?: string;
  language?: string;
  entryFileName?: string;
  acceptanceCriteria: string[];
  hints: string[];
  verificationMode: 'deterministic_js' | 'ai_rubric' | 'sandbox_execution';
  responseFormat?: PracticeExerciseFormat;
  options?: PracticeExerciseOption[];
  blanks?: ConceptCheckBlankPublic[];
  conceptQuestions?: ConceptCheckQuestionPublic[];
  numericUnit?: string;
  roundingInstruction?: string;
  terminalPrompt?: string;
  starterCommand?: string;
  sequenceItems?: PracticeExerciseOption[];
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  publicExamples?: ChallengeExpectedExample[];
  visibleChecks?: ChallengeVisibleCheck[];
  todoLocations?: string[];
  runtimeRequirements?: ChallengeRuntimeRequirements;
}

export interface Exercise extends PublicLessonExercise {
  evaluationStrategy?:
    | 'deterministic_objective'
    | 'deterministic_fill_in_blank'
    | 'deterministic_concept_check'
    | 'deterministic_numerical'
    | 'deterministic_terminal'
    | 'deterministic_sequence'
    | 'sandbox_execution'
    | 'ai_rubric';
  /** Server-only evaluation material — stripped by toPublicLessonExercise before client delivery */
  correctOptionIds?: string[];
  blanks?: ConceptCheckBlankFull[];
  conceptQuestions?: ConceptCheckQuestionFull[];
  expectedNumericValue?: number;
  numericTolerance?: number;
  calculationExpression?: string;
  acceptedCommands?: string[];
  requiredCommandTokens?: string[];
  simulatedStdout?: string;
  correctSequenceIds?: string[];
  partialCreditRules?: string;
  privateTestCases?: ChallengePrivateTestCase[];
  sandboxTestCode?: string;
  referenceSolution?: string;
  explanation?: string;
}

export interface LessonDiagramNode {
  id: string;
  label: string;
  role: string;
}

export interface LessonDiagramEdge {
  from: string;
  to: string;
  label: string;
}

export interface SimplifiedLessonVersion {
  motivation: string;
  conceptualExplanation: string;
  internalMechanics?: string;
  codeExamples?: CodeExample[];
  practicalDemonstration?: string;
  summary?: string;
  generatedByModel?: string;
  generatedAt: string;
}

export interface Lesson {
  id: string;
  moduleId: string;
  orderIndex: number;
  title: string;
  estimatedMinutes: number;
  format: InstructionalFormat;
  objectives: LearningObjective[];
  prerequisites: string[];
  motivation: string;
  problemSolved?: string;
  relationToPrevious?: string;
  conceptualExplanation: string;
  internalMechanics: string;
  whenToUse?: string;
  commonMistakes?: string[];
  practicalApplications?: string[];
  tradeoffsAndAlternatives: {
    approach: string;
    pros: string;
    cons: string;
    whenToUse: string;
  }[];
  diagram?: {
    title: string;
    nodes: LessonDiagramNode[];
    edges: LessonDiagramEdge[];
  };
  codeExamples: CodeExample[];
  practicalDemonstration: string;
  exercises: Exercise[];
  summary: string;
  resources: LessonResource[];
  acceptanceCriteria: string[];
  simplifiedVersion?: SimplifiedLessonVersion;
  generatedByModel?: string;
  generatedAt?: string;
}

export interface Module {
  id: string;
  milestoneId: string;
  orderIndex: number;
  title: string;
  rationale: string; // Why it exists and how it contributes to the objective
  estimatedMinutes: number;
  format: InstructionalFormat;
  curriculumTier?: 'essential' | 'enrichment';
  prerequisiteModuleIds?: string[];
  competencyIds: string[];
  lessons: Lesson[];
  practicalAssignment: {
    id: string;
    title: string;
    scenario: string;
    deliverables: string[];
    acceptanceCriteria: string[];
  };
}

export interface Milestone {
  id: string;
  learningPathId: string;
  orderIndex: number;
  title: string;
  outcome: string;
  completionCriteria: string[];
  estimatedHours: number;
  modules: Module[];
}

export interface Project {
  id: string;
  learningPathId: string;
  milestoneId: string;
  title: string;
  description: string;
  realWorldScenario: string;
  requirements: string[];
  evaluationCriteria: string[];
  status: 'not_started' | 'in_progress' | 'submitted' | 'verified';
}

export interface TopicCoverageReport {
  subject: string;
  essentialTopics: string[];
  enrichmentTopics: string[];
  coveredEssentialTopics: string[];
  missingEssentialTopics: string[];
  coveredEnrichmentTopics: string[];
  coveragePercent: number;
  source: 'hybrid_synthesizer' | 'rubric_extension';
  generatedAt: string;
}

export interface DraftCurriculumVersion {
  id: string;
  versionNumber: number;
  label: string;
  summary: string;
  createdAt: string;
  basedOnVersionId?: string;
  title: string;
  overallObjective: string;
  suggestedDurationWeeks: number;
  milestones: Milestone[];
  lessonCount: number;
  moduleCount: number;
  totalMinutes: number;
  changedLessonIds?: string[];
  changedModuleIds?: string[];
}

export interface DraftRefineMessage {
  role: 'user' | 'assistant';
  content: string;
  versionId?: string;
  changeSummary?: string;
}

export interface DraftRefineResponse {
  mode: 'answer' | 'patch';
  assistantReply: string;
  changeLabel?: string;
  changeSummary?: string;
  learningPath: LearningPath;
  version?: DraftCurriculumVersion;
  changedLessonIds: string[];
  changedModuleIds: string[];
}

export interface LearningPath {
  id: string;
  userId: string;
  goalId: string;
  title: string;
  subject: string;
  overallObjective: string;
  startingProficiency: string;
  desiredProficiency: string;
  suggestedDurationWeeks: number;
  status: LearningPathStatus;
  approvedAt: string | null;
  prerequisites: Prerequisite[];
  completionCriteria: string[];
  milestones: Milestone[];
  projects: Project[];
  expectedCoverage?: TopicCoverageReport;
  draftVersions?: DraftCurriculumVersion[];
  activeDraftVersionId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AssessmentQuestion {
  id: string;
  assessmentId: string;
  orderIndex: number;
  type: AssessmentQuestionType;
  competencyId: string;
  difficulty: 'foundational' | 'applied' | 'production';
  prompt: string;
  codeSnippet?: string;
  language?: string;
  options?: { id: string; text: string }[];
  correctOptionIds?: string[]; // Present for deterministic MC/MS scoring
  expectedCriteria: string[];
  rubric: string;
  maxPoints: number;
}

export interface Assessment {
  id: string;
  learningPathId: string;
  moduleId: string;
  title: string;
  learningObjectives: string[];
  passThresholdPercent: number;
  questions: AssessmentQuestion[];
  createdAt: string;
}

export interface QuestionEvaluation {
  questionId: string;
  earnedPoints: number;
  maxPoints: number;
  isCorrect: boolean;
  verificationMethod: 'deterministic' | 'ai_rubric';
  feedback: string;
  remediationTopic?: string;
}

export interface AssessmentAttempt {
  id: string;
  userId: string;
  assessmentId: string;
  answers: Record<string, string | string[]>;
  assisted: boolean;
  submittedAt: string;
}

export interface AssessmentResult {
  id: string;
  attemptId: string;
  userId: string;
  assessmentId: string;
  learningPathId: string;
  moduleId: string;
  scorePercent: number;
  passed: boolean;
  assisted: boolean;
  questionEvaluations: QuestionEvaluation[];
  conceptualUnderstandingScore: number;
  practicalImplementationScore: number;
  explanationClarityScore: number;
  remediationRecommendations: string[];
  knowledgeGapsIdentified: string[];
  evaluatedAt: string;
}

export interface KnowledgeGap {
  id: string;
  userId: string;
  learningPathId: string;
  competencyId?: string;
  topic: string;
  description: string;
  severity: 'low' | 'medium' | 'high';
  recommendedAction: string;
  resolved: boolean;
  createdAt: string;
}

export interface LearnerProgressRecord {
  id: string;
  userId: string;
  learningPathId: string;
  lessonId: string;
  completed: boolean;
  completedAt: string | null;
  lastStudiedAt: string;
  timeSpentMinutes: number;
}

export interface Bookmark {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  lessonTitle: string;
  note: string;
  createdAt: string;
}

export interface AIConversationMessage {
  id: string;
  conversationId: string;
  role: 'user' | 'assistant';
  mode?: MentorMode;
  content: string;
  citations?: { title: string; uri: string }[];
  toolActions?: string[];
  createdAt: string;
}

export interface AIConversation {
  id: string;
  userId: string;
  contextType: 'diagnostic' | 'mentor' | 'lesson_qa' | 'lab_review';
  learningPathId?: string;
  moduleId?: string;
  lessonId?: string;
  title: string;
  messages: AIConversationMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface NextActivityRecommendation {
  id: string;
  type: 'lesson' | 'assessment' | 'remediation' | 'project' | 'retention_review';
  title: string;
  reason: string;
  priority: 'high' | 'normal';
  learningPathId: string;
  moduleId?: string;
  lessonId?: string;
  assessmentId?: string;
  scheduleId?: string;
  competencyId?: string;
}

export interface DiagnosticTurnResponse {
  assistantReply: string;
  readyToGenerateCurriculum: boolean;
  followUpSuggestions: string[];
  collectedProfile: {
    subject: string;
    learningObjective: string;
    currentExperience: string;
    existingKnowledge: string[];
    desiredProficiency: string;
    weeklyHours: number;
    preferredApproach: 'hands_on_first' | 'theory_then_practice' | 'project_driven';
    practicalOutcomes: string[];
    verifiedProficiencyBand?:
      | 'unfamiliar'
      | 'familiarity'
      | 'conceptual_understanding'
      | 'practical_experience'
      | 'independent_implementation'
      | 'advanced_proficiency';
    diagnosticEvidence?: string[];
    identifiedWeaknesses?: string[];
  };
}

// --- Stage 3: Spaced Repetition & Retention ---
export type ReviewFormat = 'quick_recall' | 'applied_scenario';
export type ReviewScheduleStatus = 'overdue' | 'due' | 'scheduled';

export interface ReviewSchedule {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId?: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  intervalDays: number;
  easeFactor: number;
  repetitions: number;
  retentionFailureCount: number;
  lastReviewedAt: string | null;
  nextDueAt: string;
  lastScore: number | null;
  preferredFormat: ReviewFormat;
  createdAt: string;
  updatedAt: string;
}

export interface ReviewPrompt {
  scheduleId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  format: ReviewFormat;
  prompt: string;
  scenarioContext?: string;
  expectedCriteria: string[];
  rubric: string;
  antiParrotNote: string;
}

export interface ReviewAttempt {
  id: string;
  scheduleId: string;
  userId: string;
  competencyId: string;
  learningPathId: string;
  format: ReviewFormat;
  prompt: string;
  learnerAnswer: string;
  scorePercent: number;
  passed: boolean;
  assisted: boolean;
  feedback: string;
  criteriaMet: string[];
  criteriaMissed: string[];
  previousStatus: CompetencyStatus;
  newStatus: CompetencyStatus;
  decisionReason: string;
  nextIntervalDays: number;
  nextDueAt: string;
  createdAt: string;
}

// --- Stage 4: Reference Chunks for RAG / pgvector Readiness ---
export interface ReferenceDocumentChunk {
  id: string;
  technology: string;
  subject?: string;
  title: string;
  section: string;
  sourceUrl: string;
  versionOrDate: string;
  content: string;
  embeddingModel?: string | null;
  embeddingDimensions?: number | null;
  embeddingVector?: number[] | null;
  similarityScore?: number;
  createdAt: string;
}

// --- Stage 5: Executable Practical Labs ---
export type LabLanguage = 'typescript' | 'javascript' | 'python' | 'go' | 'csharp';

export interface LabFile {
  name: string;
  language: string;
  content: string;
}

export interface LabExercise {
  id: string;
  title: string;
  subject: string;
  language: LabLanguage;
  competencyCode?: string;
  competencyId?: string;
  learningPathId?: string;
  moduleId?: string;
  description: string;
  instructions: string[];
  starterFiles: LabFile[];
  testSuiteSummary: string;
  runtimeSupported: boolean;
  unavailableReason?: string;
}

export interface LabTestCaseResult {
  name: string;
  passed: boolean;
  input?: string;
  expected?: string;
  actual?: string;
  message?: string;
  durationMs: number;
}

export type LabExecutionStatus =
  | 'passed'
  | 'failed'
  | 'timeout'
  | 'security_blocked'
  | 'compile_error'
  | 'runtime_error'
  | 'unavailable_runtime'
  | 'unsupported_challenge';

export interface LabRuntimeCapability {
  language: LabLanguage;
  supported: boolean;
  command: string;
  version: string | null;
  isolationLevel: 'dev_subprocess' | 'container_sandbox' | 'unavailable';
  missingDependency?: string;
  installHint?: string;
}

export interface LabExecutionResult {
  id: string;
  submissionId: string;
  language: LabLanguage;
  status: LabExecutionStatus;
  passed: boolean;
  passedTests: number;
  totalTests: number;
  testResults: LabTestCaseResult[];
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  blockedReason?: string;
  blockedSource?: 'learner_code' | 'private_harness' | 'infrastructure';
  missingDependency?: string;
  infrastructureFailure?: boolean;
  sandboxIsolation: {
    mode?: 'dev_subprocess' | 'container_sandbox';
    containerRuntime?: 'docker' | 'podman' | 'nsjail' | 'bwrap' | null;
    productionMultiTenantSafe?: boolean;
    containerUnavailableReason?: string;
    developmentWarning?: string;
    auditHookApplied?: boolean;
    separateProcess: boolean;
    strippedEnv: boolean;
    ephemeralWorkspaceCleaned: boolean;
    networkGuardApplied: boolean;
    timeoutMs: number;
    maxOutputBytes: number;
  };
  executedAt: string;
}

export interface SandboxExecutionPolicyInfo {
  configuredMode: 'container_required' | 'dev_subprocess';
  selectedBackend: 'container_sandbox' | 'dev_subprocess' | 'unavailable';
  containerRuntime: 'docker' | 'podman' | 'nsjail' | 'bwrap' | null;
  productionMultiTenantSafe: boolean;
  isProduction: boolean;
  devFallbackExplicitlyEnabled: boolean;
  unavailableReason?: string;
  developmentWarning?: string;
}

export interface LabSubmission {
  id: string;
  userId: string;
  exerciseId: string;
  exerciseTitle: string;
  learningPathId?: string;
  competencyId?: string;
  language: LabLanguage;
  files: LabFile[];
  executionResult: LabExecutionResult;
  aiAdvisoryReview?: string;
  competencyEvidenceId?: string;
  submittedAt: string;
}

export interface WorkspaceSnapshot {
  user: User;
  profile: LearnerProfile;
  learningPaths: LearningPath[];
  competencies: Competency[];
  competencyEvidence: CompetencyEvidence[];
  assessments: Assessment[];
  assessmentResults: AssessmentResult[];
  progressRecords: LearnerProgressRecord[];
  knowledgeGaps: KnowledgeGap[];
  bookmarks: Bookmark[];
  conversations: AIConversation[];
  reviewSchedules: ReviewSchedule[];
  reviewAttempts: ReviewAttempt[];
  labSubmissions: LabSubmission[];
  knowledgeNodes?: PersistedKnowledgeNode[];
  misconceptions?: PersistedMisconceptionRecord[];
  teachingInteractions?: TeachingInteractionLog[];
  tutoringSessions?: TutoringSession[];
  practiceSessions?: PracticeSessionPublic[];
  assessmentBlueprints?: AssessmentBlueprint[];
  adaptiveAssessmentSessions?: AdaptiveAssessmentSessionPublic[];
  retentionRevisionSessions?: RetentionRevisionSessionPublic[];
  recommendations: NextActivityRecommendation[];
  orchestratorPlan?: LearnerOrchestrationPlan;
  authMode?: 'local_workspace' | 'firebase_authenticated';
  capabilities?: {
    isReviewer: boolean;
    isAdmin: boolean;
    authMode: 'local_workspace' | 'firebase_authenticated';
  };
  storageNotice: {
    engine: string;
    postgresqlReady: boolean;
    message: string;
  };
}

export type NavSection =
  | 'dashboard'
  | 'paths'
  | 'explore'
  | 'classroom'
  | 'labs'
  | 'assessments'
  | 'retention'
  | 'reviews'
  | 'progress'
  | 'achievements'
  | 'mentor'
  | 'settings';

export type AchievementCategory =
  | 'milestones'
  | 'practice'
  | 'mastery'
  | 'consistency';

export interface AchievementBadge {
  id: string;
  title: string;
  description: string;
  category: AchievementCategory;
  xpReward: number;
  progress: number;
  target: number;
  unlocked: boolean;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  displayName: string;
  level: number;
  xp: number;
  verifiedSkills: number;
  completedLessons: number;
  streakDays: number;
  achievementsUnlocked: number;
  isCurrentUser: boolean;
}

export interface GamificationSummaryResponse {
  xp: number;
  level: number;
  xpIntoLevel: number;
  xpForNextLevel: number;
  streakDays: number;
  unlockedCount: number;
  totalAchievements: number;
  achievements: AchievementBadge[];
  leaderboard: LeaderboardEntry[];
  leaderboardScope: 'local_workspaces' | 'postgres' | 'self_only';
  currentUserRank: number;
}

// ============================================================================
// Phase 4.0A — Pure Adaptive Knowledge Model & Teaching Orchestrator Types
// (Additive pure types only; preserves legacy CompetencyStatus and sourceTypes)
// ============================================================================

export type ProficiencyLevel =
  | 'not_started'
  | 'attempted'
  | 'introduced'
  | 'practising'
  | 'demonstrated_with_guidance'
  | 'demonstrated_with_assistance'
  | 'demonstrated_independently'
  | 'demonstrated_repeatedly'
  | 'mastered';

export type EvidenceMaturityLevel =
  | 'insufficient_evidence'
  | 'single_demonstration'
  | 'repeatedly_demonstrated';

export type TransferStatus =
  | 'not_tested'
  | 'transfer_failing'
  | 'transfer_emerging'
  | 'transfer_established';

export type EvidenceScopeHint = 'objective_only' | 'mixed_or_practical';

export type CompetencyRelevance = 'relevant' | 'irrelevant';

export type VerificationMechanism =
  | 'sandbox_execution'
  | 'ai_rubric'
  | 'deterministic'
  | 'self_check'
  | 'missing_or_unsupported';

export type EvidenceRichnessClass =
  | 'rich'
  | 'objective_only'
  | 'ambiguous_legacy'
  | 'assisted_formative'
  | 'non_verified_self_check'
  | 'unsupported';

export type NormalizedIndependence = 'unaided' | 'assisted' | 'unknown';

export interface CompetencyEvidenceInput {
  id: string;
  userId?: string;
  competencyId: string;
  sourceType: CompetencyEvidence['sourceType'] | string;
  sourceId?: string;
  verificationType?: CompetencyEvidence['verificationType'] | string | null;
  assisted?: boolean | null;
  score: number;
  dimension?: EvidenceDimension | string | null;
  passed?: boolean | null;
  evidenceScope?: EvidenceScopeHint | string | null;
  sessionId?: string | null;
  createdAt: string;
}

export interface FreshnessPolicy {
  halfLifeDays: number;
  gracePeriodDays: number;
  staleThreshold: number;
  reassessmentThreshold: number;
  freshnessBase: number;
  freshnessWeight: number;
  sequenceRecencyDecayBase: number;
  recentWindowDays: number;
  recentFailureBoost: number;
  volumeBase: number;
  volumeRampSpan: number;
  volumeSaturationPasses: number;
  assistedScoreMultiplier: number;
  unknownIndepScoreMultiplier: number;
  retentionPenaltyBase: number;
  maxAssistedOnlyConfidenceCap: number;
  maxObjectiveOnlyConfidenceCap: number;
}

export interface EvidenceProvenanceClassification {
  relevance: CompetencyRelevance;
  mechanism: VerificationMechanism;
  richness: EvidenceRichnessClass;
  independence: NormalizedIndependence;
  sourceWeight: number;
  effectivePassWeight: number;
  retentionRecoveryEligible: boolean;
}

export type FreshnessStatus = 'fresh' | 'stale' | 'needs_reassessment';

export interface ConfidenceComputationResult {
  confidenceScore: number;
  rawConfidence: number;
  baseWeightedScore: number;
  effectivePassCount: number;
  volumeFactor: number;
  weightedFreshness: number;
  freshnessScale: number;
  freshnessStatus: FreshnessStatus;
  retentionFailureStreak: number;
  retentionPenaltyFactor: number;
  appliedCap: number;
  hasVerifiedRichUnaidedPass: boolean;
  validEvidenceCount: number;
}

export type MisconceptionLifecycleStatus =
  | 'open'
  | 'remediating'
  | 'pending_verification'
  | 'resolved'
  | 'recurred';

export interface MisconceptionRecord {
  id: string;
  competencyId: string;
  label: string;
  description: string;
  severity: 'low' | 'medium' | 'high';
  status: MisconceptionLifecycleStatus;
  occurrenceCount: number;
  detectedAt: string;
  lastUpdatedAt: string;
  resolvedAt?: string | null;
}

export interface KnowledgeNode {
  competencyId: string;
  learningPathId: string;
  code: string;
  title: string;
  proficiency: ProficiencyLevel;
  evidenceMaturity: EvidenceMaturityLevel;
  transferStatus: TransferStatus;
  confidenceScore: number;
  freshnessScale: number;
  retentionFailureStreak: number;
  distinctRichUnaidedSessions: number;
  activeMisconceptionIds: string[];
  hasVerifiedRichUnaidedPass: boolean;
  appliedConfidenceCap: number;
  lastEvaluatedAt: string | null;
  legacyStatusProjection: CompetencyStatus;
}

export type PrerequisiteHealthStatus = 'healthy' | 'stale' | 'unmet';

export interface PrerequisiteRequirement {
  competencyId: string;
  minProficiency?: ProficiencyLevel;
  minConfidence?: number;
}

export interface PrerequisiteHealthReport {
  allHealthy: boolean;
  unhealthyPrerequisites: {
    competencyId: string;
    status: Exclude<PrerequisiteHealthStatus, 'healthy'>;
    reason: string;
  }[];
}

export type AdaptiveSubjectFormat =
  | InstructionalFormat
  | 'applied_case_and_analysis'
  | 'creative_and_communication';

export interface PrerequisitePolicy {
  strictOrder: boolean;
  minPrerequisiteProficiency: ProficiencyLevel;
  minPrerequisiteConfidence: number;
  allowSoftRemediationBypass: boolean;
}

export interface SubjectAdapter {
  id: string;
  format: AdaptiveSubjectFormat;
  label: string;
  isProgrammingDomain: boolean;
  preferredPracticeModes: string[];
  verificationPreferences: CompetencyEvidence['verificationType'][];
  hintLadderStyle: 'socratic_trace' | 'scenario_tradeoff' | 'diagnostic_steps' | 'first_principles';
  prerequisitePolicy: PrerequisitePolicy;
  supportsExecutableLabs: boolean;
}

export type PostRemediationVerificationState =
  | 'none'
  | 'awaiting_remediation'
  | 'ready_for_verification'
  | 'awaiting_verification_submission'
  | 'verification_failed_retry_remediation'
  | 'paused_cooldown'
  | 'warmup_in_progress'
  | 'passed_complete'
  | 'verification_abandoned';

export type ActiveTaskKind =
  | 'concept_explanation'
  | 'guided_practice'
  | 'independent_practice'
  | 'remediation'
  | 'prerequisite_repair'
  | 'verification_challenge'
  | 'transfer_challenge'
  | 'retention_review'
  | 'spaced_demonstration'
  | 'warmup_review';

export type TeachingActionType =
  | 'pause_verification_cooldown'
  | 'issue_cooldown_warmup'
  | 'revisit_prerequisite'
  | 'deliver_targeted_remediation'
  | 'await_verification_response'
  | 'issue_independent_verification'
  | 'remediate_misconception'
  | 'step_back_guided_practice'
  | 'schedule_retention_review'
  | 'schedule_spaced_demonstration'
  | 'issue_transfer_challenge'
  | 'assign_guided_practice'
  | 'assign_independent_practice'
  | 'advance_to_next_competency'
  | 'assign_concept_explanation';

export interface TaskState {
  taskId: string;
  competencyId: string;
  objectiveId?: string;
  format: AdaptiveSubjectFormat;
  activeTaskKind: ActiveTaskKind;
  postRemediationState: PostRemediationVerificationState;
  verificationCyclesUsed: number;
  maxVerificationCycles: number;
  remediationActionsSinceLastAttempt: number;
  consecutiveFailures: number;
  maxConsecutiveFailuresBeforeEscalation: number;
  currentSessionId: string;
  sessionStartedAt: string;
  verificationPausedAt: string | null;
  lastPauseSessionId: string | null;
  cooldownHours: number;
  warmupCompletedInSession: boolean;
  hintLevel: number;
  activeMisconceptionId?: string | null;
  lastTransitionReason?: string;
}

export type LearnerInteractionEvent =
  | { type: 'session_started'; sessionId: string; timestamp: string }
  | { type: 'misconception_detected'; misconceptionId: string; timestamp: string }
  | { type: 'remediation_completed'; timestamp: string }
  | { type: 'warmup_completed'; timestamp: string; passed: boolean }
  | { type: 'verification_challenge_issued'; timestamp: string }
  | {
      type: 'verification_submitted';
      timestamp: string;
      passed: boolean;
      assisted: boolean;
      score: number;
    }
  | { type: 'learner_abandoned_verification'; timestamp: string }
  | { type: 'hint_requested'; timestamp: string }
  | { type: 'task_completed'; timestamp: string; passed: boolean };

export interface OrchestratorDecision {
  ruleId: string;
  action: TeachingActionType;
  recommendedTaskKind: ActiveTaskKind;
  targetCompetencyId: string;
  recommendedVerificationState?: PostRemediationVerificationState;
  reason: string;
  unhealthyPrerequisiteIds: string[];
  adapterId: string;
}

// ============================================================================
// Phase 4.0B — Persisted Adaptive Knowledge & Misconception Types
// ============================================================================

export type MisconceptionLifecycleStage =
  | 'active'
  | 'addressing'
  | 'resolved'
  | 'recurred';

export interface ActiveMisconceptionSummary {
  id: string;
  label: string;
  severity: 'low' | 'medium' | 'high';
  status: MisconceptionLifecycleStatus;
  lifecycleStage: MisconceptionLifecycleStage;
}

export interface PersistedMisconceptionRecord extends MisconceptionRecord {
  userId: string;
  learningPathId?: string;
  subject?: string;
  lifecycleStage: MisconceptionLifecycleStage;
  sourceEvidenceId?: string | null;
}

export interface PersistedKnowledgeNode extends KnowledgeNode {
  id: string;
  userId: string;
  subject?: string;
  freshnessStatus: FreshnessStatus;
  lastDemonstratedAt: string | null;
  activeMisconceptionSummaries: ActiveMisconceptionSummary[];
  projectionVersion: number;
  lastInputTimestamp: string | null;
  projectedAt: string;
  updatedAt: string;
}

export type TeachingInteractionEventType =
  | 'evidence_recorded'
  | 'node_recomputed'
  | 'misconception_detected'
  | 'misconception_transition'
  | 'orchestrator_decision'
  | 'verification_cycle'
  | 'adaptive_explanation'
  | 'socratic_tutoring'
  | 'adaptive_practice'
  | 'adaptive_assessment'
  | 'human_review';

export interface TeachingInteractionLog {
  id: string;
  userId: string;
  competencyId: string;
  learningPathId?: string;
  sessionId?: string;
  eventType: TeachingInteractionEventType;
  activeTaskKind?: ActiveTaskKind;
  postRemediationState?: PostRemediationVerificationState;
  ruleId?: string;
  action?: TeachingActionType;
  misconceptionId?: string;
  evidenceId?: string;
  reasonSummary: string;
  occurredAt: string;
}

// ============================================================================
// Phase 4.1 — Adaptive Explanation Engine Types
// ============================================================================

export type TeachingStrategyId =
  | 'foundation_first'
  | 'conceptual_explanation'
  | 'analogy_based'
  | 'step_by_step_breakdown'
  | 'worked_example'
  | 'compare_and_contrast'
  | 'misconception_correction'
  | 'guided_walkthrough'
  | 'practical_application'
  | 'alternative_explanation'
  | 'challenge_explanation';

export type ExplanationRequestMode =
  | 'help_understand'
  | 'explain_differently'
  | 'practical_example'
  | 'simplify_concept'
  | 'understand_mistake';

export interface AdaptiveContextPrerequisiteSummary {
  competencyId: string;
  code: string;
  title: string;
  status: PrerequisiteHealthStatus;
  proficiency: ProficiencyLevel;
  confidenceScore: number;
  freshnessScale: number;
  reason?: string;
}

export interface AdaptiveContextMisconceptionSummary {
  id: string;
  label: string;
  description: string;
  severity: 'low' | 'medium' | 'high';
  status: MisconceptionLifecycleStatus;
  lifecycleStage: MisconceptionLifecycleStage;
  occurrenceCount: number;
}

export interface AdaptiveContextInteractionSummary {
  id: string;
  occurredAt: string;
  eventType: TeachingInteractionEventType;
  ruleId?: string;
  action?: TeachingActionType;
  strategyId?: TeachingStrategyId;
  unsuccessful?: boolean;
  reasonSummary: string;
}

export interface AdaptiveLearnerContext {
  userId: string;
  learningPathId: string;
  learningPathTitle: string;
  subject: string;
  desiredProficiency: string;
  moduleId: string;
  moduleTitle: string;
  moduleRationale: string;
  lessonId: string;
  lessonTitle: string;
  instructionalFormat: AdaptiveSubjectFormat;
  lessonObjectives: LearningObjective[];
  existingLessonExcerpt: {
    motivation?: string;
    conceptualExplanation?: string;
    internalMechanics?: string;
    summary?: string;
  };
  targetCompetency: {
    id: string;
    code: string;
    title: string;
    description: string;
  };
  knowledgeState: {
    proficiency: ProficiencyLevel;
    evidenceMaturity: EvidenceMaturityLevel;
    transferStatus: TransferStatus;
    confidenceScore: number;
    freshnessScale: number;
    freshnessStatus: FreshnessStatus;
    lastDemonstratedAt: string | null;
    retentionFailureStreak: number;
    hasVerifiedRichUnaidedPass: boolean;
    appliedConfidenceCap: number;
    isProjectedFallback: boolean;
  };
  provenanceSummary: {
    totalEvidenceCount: number;
    validEvidenceCount: number;
    richUnaidedPassCount: number;
    assistedOnlyCount: number;
    objectiveOnlyCount: number;
    ambiguousOrLegacyCount: number;
    failedAttemptCount: number;
  };
  prerequisites: AdaptiveContextPrerequisiteSummary[];
  prerequisiteHealth: PrerequisiteHealthReport;
  activeMisconceptions: AdaptiveContextMisconceptionSummary[];
  recentFailedAttempts: {
    sourceType: string;
    verificationType: string;
    score: number;
    assisted: boolean;
    summary: string;
    createdAt: string;
  }[];
  recentInteractions: AdaptiveContextInteractionSummary[];
  attemptedStrategies: TeachingStrategyId[];
  unsuccessfulStrategies: TeachingStrategyId[];
  lastStrategyUsed: TeachingStrategyId | null;
}

export interface StrategySelectionResult {
  strategyId: TeachingStrategyId;
  strategyLabel: string;
  instructionalFormat: AdaptiveSubjectFormat;
  adapterId: string;
  adapterLabel: string;
  isProgrammingDomain: boolean;
  orchestratorDecision: OrchestratorDecision;
  rationale: string;
  adaptedFocusPoints: string[];
  avoidedStrategies: TeachingStrategyId[];
  targetMisconceptionIds: string[];
  targetPrerequisiteIds: string[];
}

export interface AdaptiveExplanationDiagram {
  title: string;
  diagramType: 'flow' | 'contrast' | 'concept_map';
  nodes: LessonDiagramNode[];
  edges: LessonDiagramEdge[];
}

export type AdaptiveConcreteExampleFormat =
  | 'code'
  | 'diagram_text'
  | 'scenario'
  | 'cli'
  | 'derivation'
  | 'case_analysis';

export interface AdaptiveExplanation {
  teachingObjective: string;
  strategyId: TeachingStrategyId;
  instructionalFormat: AdaptiveSubjectFormat;
  opening: string;
  coreExplanation: string;
  concreteExample: {
    title: string;
    format: AdaptiveConcreteExampleFormat;
    language?: string;
    content: string;
    walkthrough: string;
  };
  visualRepresentation?: AdaptiveExplanationDiagram;
  commonMisunderstanding?: {
    misconceptionLabel: string;
    whyItHappens: string;
    correction: string;
  };
  practicalConnection: string;
  keyTakeaway: string;
  understandingCheck: {
    prompt: string;
    expectedReasoning: string;
    selfCheckNote: string;
  };
  generatedByModel: string;
  generatedAt: string;
}

export interface AdaptiveExplanationRequest {
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  requestMode?: ExplanationRequestMode;
  learnerQuestion?: string;
  markPreviousUnsuccessful?: boolean;
  previousStrategyId?: TeachingStrategyId;
  sessionId?: string;
}

export interface AdaptiveExplanationContextSummary {
  targetCompetencyCode: string;
  targetCompetencyTitle: string;
  proficiency: ProficiencyLevel;
  evidenceMaturity: EvidenceMaturityLevel;
  transferStatus: TransferStatus;
  confidenceScore: number;
  freshnessStatus: FreshnessStatus;
  activeMisconceptionCount: number;
  unhealthyPrerequisiteCount: number;
  objectiveOnlyOrLegacyLimited: boolean;
}

export interface AdaptiveExplanationResponse {
  explanation: AdaptiveExplanation;
  strategyDecision: StrategySelectionResult;
  contextSummary: AdaptiveExplanationContextSummary;
  interaction: TeachingInteractionLog;
}

// ============================================================================
// Phase 4.2 — Socratic Tutoring & Progressive Hint Engine Types
// ============================================================================

export type TutoringStage =
  | 'initializing'
  | 'questioning'
  | 'evaluating_response'
  | 'hinting'
  | 'guided_practice'
  | 'worked_solution'
  | 'independent_verification'
  | 'completed'
  | 'abandoned';

export type HintLevel = 0 | 1 | 2 | 3 | 4 | 5;

export type ResponseEvaluationOutcome =
  | 'correct'
  | 'partially_correct'
  | 'incorrect'
  | 'ambiguous';

export type ReasoningQuality =
  | 'strong'
  | 'developing'
  | 'superficial'
  | 'flawed'
  | 'unclear';

export type TutoringNextAction =
  | 'ask_clarifying_question'
  | 'advance_understanding'
  | 'give_hint'
  | 'guided_practice_step'
  | 'show_worked_solution'
  | 'launch_independent_verification'
  | 'retry_verification'
  | 'complete_session';

export interface TutoringEvaluationMisconception {
  label: string;
  description: string;
  severity: 'low' | 'medium' | 'high';
}

export interface TutoringEvaluationResult {
  outcome: ResponseEvaluationOutcome;
  reasoningQuality: ReasoningQuality;
  whatUnderstood: string;
  whatMisunderstood: string;
  clarifiedAmbiguityQuestion?: string;
  identifiedMisconceptions: TutoringEvaluationMisconception[];
  nextAction: TutoringNextAction;
  offerHint: boolean;
  readyForIndependentVerification: boolean;
  feedbackToLearner: string;
  evaluatedAt: string;
}

export interface TutoringHintEntry {
  id: string;
  level: HintLevel;
  style: SubjectAdapter['hintLadderStyle'];
  prompt: string;
  guidance: string;
  focusPoint: string;
  createdAt: string;
}

export interface TutoringTurnEntry {
  id: string;
  role: 'tutor' | 'learner';
  kind:
    | 'socratic_question'
    | 'clarifying_question'
    | 'learner_response'
    | 'evaluation_feedback'
    | 'hint'
    | 'guided_step'
    | 'worked_solution'
    | 'verification_prompt'
    | 'verification_submission'
    | 'system_note';
  stage: TutoringStage;
  hintLevel: HintLevel;
  content: string;
  evaluation?: TutoringEvaluationResult;
  requestId?: string;
  createdAt: string;
}

export interface TutoringWorkedSolution {
  summary: string;
  stepByStepWalkthrough: string[];
  domainExampleFormat: AdaptiveConcreteExampleFormat;
  domainExampleContent: string;
  keyInvariant: string;
  transitionToVerificationPrompt: string;
  createdAt: string;
}

export interface TutoringVerificationTask {
  id: string;
  prompt: string;
  scenarioContext: string;
  domainFormat: AdaptiveConcreteExampleFormat;
  expectedReasoningCriteria: string[];
  noveltyNote: string;
  verificationHintsUsed: number;
  generatedAt: string;
  completedAt?: string;
  passed?: boolean;
  assisted?: boolean;
  score?: number;
  evidenceId?: string;
}

export type TutoringSessionStatus = 'active' | 'completed' | 'abandoned';

export interface TutoringSession {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  learningObjective: string;
  subject: string;
  instructionalFormat: AdaptiveSubjectFormat;
  selectedStrategyId: TeachingStrategyId;
  stage: TutoringStage;
  status: TutoringSessionStatus;
  currentHintLevel: HintLevel;
  maxHintLevelReached: HintLevel;
  substantialAssistanceUsed: boolean;
  currentQuestion: string;
  learnerResponses: string[];
  hintsProvided: TutoringHintEntry[];
  misconceptionsIdentified: string[];
  turns: TutoringTurnEntry[];
  workedSolution?: TutoringWorkedSolution;
  verificationTask?: TutoringVerificationTask;
  attemptCount: number;
  maxAttemptsBeforeWorkedSolution: number;
  verificationAttemptsCount: number;
  version: number;
  processedRequestIds: string[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface StartTutoringSessionRequest {
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  learnerQuestion?: string;
  forceNew?: boolean;
  clientRequestId?: string;
}

export interface SubmitTutoringResponseRequest {
  learnerResponse: string;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface TutoringSessionMutationRequest {
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface UpdateTutoringSessionStatusRequest {
  action: 'abandon' | 'resume';
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface TutoringSessionActionResponse {
  session: TutoringSession;
  resumed?: boolean;
  idempotentReplay?: boolean;
  latestEvaluation?: TutoringEvaluationResult;
  evidenceRecorded?: CompetencyEvidence;
  updatedKnowledgeNode?: PersistedKnowledgeNode;
  interaction?: TeachingInteractionLog;
}

// ============================================================================
// Phase 4.3 — Adaptive Practice Engine Types
// ============================================================================

export type PracticeMode =
  | 'foundational'
  | 'guided'
  | 'application'
  | 'misconception_targeted'
  | 'transfer'
  | 'challenge'
  | 'retention';

export type PracticeDifficulty =
  | 'Beginner'
  | 'Developing'
  | 'Intermediate'
  | 'Advanced'
  | 'Expert';

export type PracticeExerciseFormat =
  | 'multiple_choice'
  | 'multiple_select'
  | 'fill_in_blank'
  | 'concept_check'
  | 'short_written'
  | 'extended_written'
  | 'numerical'
  | 'mathematical_derivation'
  | 'terminal_command'
  | 'sequence'
  | 'scenario'
  | 'error_identification'
  | 'code_writing'
  | 'debugging'
  | 'architecture_decision'
  | 'configuration_analysis'
  | 'practical_task';

export type PracticeAssistanceLevel =
  | 'independent'
  | 'small_hint'
  | 'substantial_assistance'
  | 'worked_solution';

export type PracticeOutcome =
  | 'correct'
  | 'partially_correct'
  | 'incorrect'
  | 'ambiguous';

export type PracticeVerificationMethod =
  | 'deterministic'
  | 'numeric_tolerance'
  | 'ai_rubric'
  | 'sandbox_execution'
  | 'ai_advisory_unexecuted';

export type PracticeSessionStatus = 'active' | 'completed' | 'abandoned';

export interface PracticeExerciseOption {
  id: string;
  label: string;
}

export interface PracticeExerciseHint {
  level: 1 | 2 | 3;
  assistanceLevel: Exclude<PracticeAssistanceLevel, 'independent' | 'worked_solution'>;
  prompt: string;
  guidance: string;
}

export interface PracticeRubricCriterion {
  id: string;
  description: string;
  weight: number;
  requiredForFullCredit: boolean;
}

export interface PracticeExerciseFull {
  id: string;
  mode: PracticeMode;
  difficulty: PracticeDifficulty;
  format: PracticeExerciseFormat;
  interactionType?: ChallengeInteractionType;
  title: string;
  prompt: string;
  scenarioContext?: string;
  instructions: string[];
  estimatedMinutes: number;
  targetCompetencyId: string;
  targetCompetencyCode: string;
  targetCompetencyTitle: string;
  targetPrerequisiteId?: string;
  targetMisconceptionId?: string;
  selectionRationale: string;
  patternFingerprint: string;
  noveltyNote?: string;
  options?: PracticeExerciseOption[];
  blanks?: ConceptCheckBlankFull[];
  conceptQuestions?: ConceptCheckQuestionFull[];
  numericUnit?: string;
  roundingInstruction?: string;
  terminalPrompt?: string;
  starterCommand?: string;
  sequenceItems?: PracticeExerciseOption[];
  starterCode?: string;
  codeLanguage?: LabLanguage;
  entryFileName?: string;
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  publicExamples?: ChallengeExpectedExample[];
  visibleChecks?: ChallengeVisibleCheck[];
  todoLocations?: string[];
  runtimeRequirements?: ChallengeRuntimeRequirements;
  hints: PracticeExerciseHint[];
  // Server-only evaluation secrets — NEVER expose to client before submission or worked solution
  privateTestCases?: ChallengePrivateTestCase[];
  correctOptionIds?: string[];
  expectedNumericValue?: number;
  numericTolerance?: number;
  calculationExpression?: string;
  acceptedCommands?: string[];
  requiredCommandTokens?: string[];
  simulatedStdout?: string;
  correctSequenceIds?: string[];
  expectedAnswer: string;
  rubricCriteria: PracticeRubricCriterion[];
  partialCreditGuidance: string;
  referenceSolution: string;
  explanation: string;
  sandboxTestCode?: string;
  generatedByModel: string;
  generatedAt: string;
}

export interface PracticeExercisePublic {
  id: string;
  mode: PracticeMode;
  difficulty: PracticeDifficulty;
  format: PracticeExerciseFormat;
  interactionType?: ChallengeInteractionType;
  title: string;
  prompt: string;
  scenarioContext?: string;
  instructions: string[];
  estimatedMinutes: number;
  targetCompetencyId: string;
  targetCompetencyCode: string;
  targetCompetencyTitle: string;
  targetPrerequisiteId?: string;
  targetMisconceptionId?: string;
  selectionRationale: string;
  noveltyNote?: string;
  options?: PracticeExerciseOption[];
  blanks?: ConceptCheckBlankPublic[];
  conceptQuestions?: ConceptCheckQuestionPublic[];
  numericUnit?: string;
  roundingInstruction?: string;
  terminalPrompt?: string;
  starterCommand?: string;
  sequenceItems?: PracticeExerciseOption[];
  starterCode?: string;
  codeLanguage?: LabLanguage;
  entryFileName?: string;
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  publicExamples?: ChallengeExpectedExample[];
  visibleChecks?: ChallengeVisibleCheck[];
  todoLocations?: string[];
  runtimeRequirements?: ChallengeRuntimeRequirements;
  totalHintsAvailable: number;
  revealedHints: PracticeExerciseHint[];
  workedSolutionRevealed: boolean;
  workedSolution?: {
    referenceSolution: string;
    explanation: string;
  };
  generatedAt: string;
}

export interface PracticeCriterionEvaluation {
  criterionId: string;
  description: string;
  met: 'full' | 'partial' | 'missed';
  scorePercent: number;
  feedback: string;
  input?: string;
  expected?: string;
  actual?: string;
}

export interface PracticeDetectedMisconception {
  label: string;
  description: string;
  severity: 'low' | 'medium' | 'high';
}

export interface PracticeSandboxSummary {
  executed: boolean;
  language: LabLanguage;
  status: LabExecutionStatus;
  passedTests: number;
  totalTests: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  isolationMode?: 'dev_subprocess' | 'container_sandbox';
  note: string;
  blockedSource?: 'learner_code' | 'private_harness' | 'infrastructure';
  missingDependency?: string;
  infrastructureFailure?: boolean;
}

export interface PracticeEvaluationResult {
  outcome: PracticeOutcome;
  scorePercent: number;
  passed: boolean;
  verificationMethod: PracticeVerificationMethod;
  feedbackSummary: string;
  criterionResults: PracticeCriterionEvaluation[];
  reasoningGaps: string[];
  detectedMisconceptions: PracticeDetectedMisconception[];
  suggestedNextSteps: string[];
  explanation: string;
  referenceSolution: string;
  uncertaintyNote?: string;
  sandboxSummary?: PracticeSandboxSummary;
  evaluatedAt: string;
}

export interface PracticeSubmissionPayload {
  textResponse?: string;
  selectedOptionIds?: string[];
  blankAnswers?: Record<string, string>;
  conceptAnswers?: Record<string, ConceptCheckAnswerItem>;
  numericResponse?: string;
  codeResponse?: string;
  commandResponse?: string;
  orderedItemIds?: string[];
}

export interface PracticeAttemptRecord {
  id: string;
  exerciseId: string;
  exerciseTitle: string;
  mode: PracticeMode;
  difficulty: PracticeDifficulty;
  format: PracticeExerciseFormat;
  targetCompetencyId: string;
  promptSummary: string;
  patternFingerprint: string;
  submission: PracticeSubmissionPayload;
  assistanceLevel: PracticeAssistanceLevel;
  hintsUsedCount: number;
  workedSolutionViewedBeforeSubmit: boolean;
  evaluation: PracticeEvaluationResult;
  evidenceRecorded: boolean;
  evidenceId?: string;
  evidenceReason: string;
  misconceptionIdsRecorded: string[];
  requestId?: string;
  submittedAt: string;
}

export interface PracticeSelectionDecision {
  mode: PracticeMode;
  difficulty: PracticeDifficulty;
  format: PracticeExerciseFormat;
  targetCompetencyId: string;
  targetCompetencyCode: string;
  targetCompetencyTitle: string;
  targetPrerequisiteId?: string;
  targetMisconceptionIds: string[];
  rationale: string;
  orchestratorDecision: OrchestratorDecision;
  adapterId: string;
  adapterLabel: string;
  isProgrammingDomain: boolean;
  avoidedFormats: PracticeExerciseFormat[];
  avoidedPatternFingerprints: string[];
  requiresTransferNovelty: boolean;
}

export interface AdaptivePracticeContext {
  baseContext: AdaptiveLearnerContext;
  recentPracticeAttempts: {
    attemptId: string;
    exerciseId: string;
    mode: PracticeMode;
    difficulty: PracticeDifficulty;
    format: PracticeExerciseFormat;
    outcome: PracticeOutcome;
    scorePercent: number;
    assistanceLevel: PracticeAssistanceLevel;
    patternFingerprint: string;
    submittedAt: string;
  }[];
  recentAssessmentSummary: {
    totalAttempts: number;
    latestScorePercent: number | null;
    latestPassed: boolean | null;
    latestEvaluatedAt: string | null;
  };
  priorAssistanceSummary: {
    tutoringSubstantialCount: number;
    practiceAssistedCount: number;
    practiceWorkedSolutionCount: number;
    recentIndependentPassCount: number;
  };
  consecutivePracticeFailures: number;
  consecutiveIndependentPasses: number;
  lastDifficulty: PracticeDifficulty | null;
  recentFormats: PracticeExerciseFormat[];
  recentPatternFingerprints: string[];
}

export interface PracticeSession {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  subject: string;
  instructionalFormat: AdaptiveSubjectFormat;
  status: PracticeSessionStatus;
  currentMode: PracticeMode;
  currentDifficulty: PracticeDifficulty;
  currentAssistanceLevel: PracticeAssistanceLevel;
  currentHintIndex: number;
  workedSolutionRevealedForCurrent: boolean;
  currentExerciseSubmitted: boolean;
  currentExercise: PracticeExerciseFull | null;
  attempts: PracticeAttemptRecord[];
  recentFingerprints: string[];
  version: number;
  processedRequestIds: string[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface PracticeSessionPublic {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  subject: string;
  instructionalFormat: AdaptiveSubjectFormat;
  status: PracticeSessionStatus;
  currentMode: PracticeMode;
  currentDifficulty: PracticeDifficulty;
  currentAssistanceLevel: PracticeAssistanceLevel;
  currentHintIndex: number;
  workedSolutionRevealedForCurrent: boolean;
  currentExerciseSubmitted: boolean;
  currentExercise: PracticeExercisePublic | null;
  attempts: PracticeAttemptRecord[];
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface StartPracticeSessionRequest {
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  preferredMode?: PracticeMode;
  /** 'lesson_challenge' builds from the lesson's embedded interactive challenge; 'adaptive' generates a fresh adaptive item */
  source?: 'lesson_challenge' | 'adaptive';
  forceNew?: boolean;
  clientRequestId?: string;
}

export interface NextPracticeExerciseRequest {
  preferredMode?: PracticeMode;
  /** When true, retries the current lesson challenge cleanly while preserving prior attempts in session history */
  retryCurrent?: boolean;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface SubmitPracticeAnswerRequest {
  submission: PracticeSubmissionPayload;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface RequestPracticeHintRequest {
  requestWorkedSolution?: boolean;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface UpdatePracticeSessionStatusRequest {
  action: 'complete' | 'abandon' | 'resume';
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface PracticeSessionActionResponse {
  session: PracticeSessionPublic;
  selectionDecision?: PracticeSelectionDecision;
  latestAttempt?: PracticeAttemptRecord;
  resumed?: boolean;
  idempotentReplay?: boolean;
  evidenceRecorded?: CompetencyEvidence;
  updatedKnowledgeNode?: PersistedKnowledgeNode;
  interaction?: TeachingInteractionLog;
}

// ============================================================================
// Phase 4.4 — Adaptive Assessment & Evidence-Based Mastery Verification Engine
// ============================================================================

export type AdaptiveAssessmentType =
  | 'diagnostic'
  | 'module'
  | 'competency'
  | 'learning_path'
  | 'retention'
  | 'transfer'
  | 'final_mastery';

export type AdaptiveAssessmentStatus =
  | 'created'
  | 'in_progress'
  | 'evaluating'
  | 'awaiting_review'
  | 'completed'
  | 'abandoned'
  | 'expired';

export type AssessmentEvaluationConfidence = 'high' | 'medium' | 'low';

export interface AssessmentBlueprintCompetencyTarget {
  competencyId: string;
  code: string;
  title: string;
  weightPercent: number;
  targetItemCount: number;
  currentProficiency: ProficiencyLevel;
  currentEvidenceMaturity: EvidenceMaturityLevel;
  currentConfidence: number;
  freshnessStatus: FreshnessStatus;
  transferStatus: TransferStatus;
  activeMisconceptionCount: number;
  unmetPrerequisiteIds: string[];
}

export interface AssessmentBlueprintObjective {
  id: string;
  competencyId: string;
  competencyCode: string;
  moduleId: string;
  moduleTitle: string;
  lessonId?: string;
  text: string;
  requiredCoverageCount: number;
}

export interface AssessmentBlueprintPrerequisite {
  competencyId: string;
  code: string;
  title: string;
  healthy: boolean;
  reason: string;
}

export interface AssessmentBlueprintSection {
  id: string;
  title: string;
  objectiveFocus: string;
  itemCount: number;
  formats: PracticeExerciseFormat[];
  targetCompetencyIds: string[];
  weightPercent: number;
}

export interface AssessmentScoringRules {
  weightedByBlueprint: boolean;
  partialCreditEnabled: boolean;
  unansweredCountsAsZero: boolean;
  uncertaintyTriggersReview: boolean;
  passThresholdPercent: number;
  minimumIndependentSharePercent: number;
  requireRichEvidenceForPass: boolean;
}

export interface AssessmentDeliveryConditions {
  allowNavigation: boolean;
  allowResume: boolean;
  hintsPermitted: boolean;
  referenceMaterialsPermitted: boolean;
  independentCompletionRequired: boolean;
  timeLimitMinutes?: number;
  allowFinalizedEdits: boolean;
}

export interface AssessmentBlueprint {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId?: string;
  competencyId?: string;
  subject: string;
  instructionalFormat: AdaptiveSubjectFormat;
  isProgrammingDomain: boolean;
  assessmentType: AdaptiveAssessmentType;
  title: string;
  purpose: string;
  scopeSummary: string;
  instructions: string[];
  sections: AssessmentBlueprintSection[];
  competencies: AssessmentBlueprintCompetencyTarget[];
  objectives: AssessmentBlueprintObjective[];
  prerequisites: AssessmentBlueprintPrerequisite[];
  requiredFormats: PracticeExerciseFormat[];
  difficultyDistribution: Record<PracticeDifficulty, number>;
  totalItems: number;
  estimatedMinutes: number;
  scoringRules: AssessmentScoringRules;
  conditions: AssessmentDeliveryConditions;
  createdAt: string;
  validatedAt: string;
}

export interface AssessmentItemSlotPlan {
  index: number;
  sectionId: string;
  sectionTitle: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  objectiveId: string;
  objectiveText: string;
  moduleId: string;
  lessonId?: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  weight: number;
  requiresTransferNovelty: boolean;
  targetMisconceptionLabels: string[];
  selectionRationale: string;
}

export interface AssessmentItemFull {
  id: string;
  index: number;
  sectionId: string;
  sectionTitle: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  objectiveId: string;
  objectiveText: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  weight: number;
  title: string;
  prompt: string;
  scenarioContext?: string;
  instructions: string[];
  referenceMaterial?: string;
  estimatedMinutes: number;
  selectionRationale: string;
  patternFingerprint: string;
  noveltyNote?: string;
  requiresTransferNovelty: boolean;
  options?: PracticeExerciseOption[];
  numericUnit?: string;
  roundingInstruction?: string;
  starterCode?: string;
  codeLanguage?: LabLanguage;
  hints?: PracticeExerciseHint[];
  // Server-only evaluation secrets — NEVER expose before assessment completion/review
  correctOptionIds?: string[];
  expectedNumericValue?: number;
  numericTolerance?: number;
  calculationExpression?: string;
  expectedAnswer: string;
  rubricCriteria: PracticeRubricCriterion[];
  partialCreditGuidance: string;
  referenceSolution: string;
  explanation: string;
  sandboxTestCode?: string;
  generatedByModel: string;
  generatedAt: string;
}

export interface AssessmentItemPublic {
  id: string;
  index: number;
  sectionId: string;
  sectionTitle: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  objectiveId: string;
  objectiveText: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  weight: number;
  title: string;
  prompt: string;
  scenarioContext?: string;
  instructions: string[];
  referenceMaterial?: string;
  estimatedMinutes: number;
  selectionRationale: string;
  noveltyNote?: string;
  requiresTransferNovelty: boolean;
  options?: PracticeExerciseOption[];
  numericUnit?: string;
  roundingInstruction?: string;
  starterCode?: string;
  codeLanguage?: LabLanguage;
  entryFileName?: string;
  targetSignature?: string;
  expectedExamples?: ChallengeExpectedExample[];
  publicExamples?: ChallengeExpectedExample[];
  visibleChecks?: ChallengeVisibleCheck[];
  todoLocations?: string[];
  runtimeRequirements?: ChallengeRuntimeRequirements;
  totalHintsAvailable: number;
  revealedHints: PracticeExerciseHint[];
  generatedAt: string;
}

export interface AssessmentResponseRecord {
  itemId: string;
  submission: PracticeSubmissionPayload;
  answered: boolean;
  hintsUsedCount: number;
  referenceMaterialViewed: boolean;
  selfReportedAssisted: boolean;
  finalized: boolean;
  savedAt: string;
}

export type AssessmentItemOutcome =
  | PracticeOutcome
  | 'unanswered'
  | 'needs_review';

export type AssessmentItemVerificationMethod =
  | PracticeVerificationMethod
  | 'unanswered'
  | 'needs_review';

export interface AssessmentItemEvaluation {
  itemId: string;
  index: number;
  sectionId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  objectiveId: string;
  objectiveText: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  weight: number;
  answered: boolean;
  outcome: AssessmentItemOutcome;
  scorePercent: number;
  weightedScore: number;
  maxWeight: number;
  passed: boolean;
  verificationMethod: AssessmentItemVerificationMethod;
  evaluationConfidence: AssessmentEvaluationConfidence;
  requiresReview: boolean;
  reviewReason?: string;
  feedbackSummary: string;
  criterionResults: PracticeCriterionEvaluation[];
  reasoningGaps: string[];
  detectedMisconceptions: {
    label: string;
    description: string;
    severity: 'low' | 'medium' | 'high';
  }[];
  sandboxSummary?: PracticeEvaluationResult['sandboxSummary'];
  explanation: string;
  referenceSolution: string;
  evaluatedAt: string;
}

export interface AssessmentCompetencyResult {
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  blueprintWeightPercent: number;
  scorePercent: number;
  itemsTotal: number;
  itemsAnswered: number;
  itemsPassed: number;
  itemsRequiringReview: number;
  objectiveIdsTargeted: string[];
  objectiveIdsPassed: string[];
  objectiveCoveragePercent: number;
  demonstratedUnderstanding: boolean;
  independent: boolean;
  assisted: boolean;
  objectiveOnly: boolean;
  substantiveReasoning: boolean;
  practicalOrExecutionVerified: boolean;
  supportsTransfer: boolean;
  evidenceFresh: boolean;
  additionalAssessmentRequired: boolean;
  evidenceRecorded: boolean;
  evidenceId?: string;
  evidenceReason: string;
  resultingProficiency?: ProficiencyLevel;
  resultingEvidenceMaturity?: EvidenceMaturityLevel;
  resultingTransferStatus?: TransferStatus;
  resultingConfidence?: number;
}

export type AssessmentRemediationActionType =
  | 'foundational_lesson'
  | 'adaptive_explanation'
  | 'socratic_tutoring'
  | 'adaptive_practice'
  | 'retention_practice'
  | 'transfer_assessment'
  | 'challenge_assessment'
  | 'additional_verification';

export interface AssessmentRemediationRecommendation {
  id: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  learningPathId: string;
  moduleId?: string;
  lessonId?: string;
  actionType: AssessmentRemediationActionType;
  priority: 'high' | 'medium' | 'low';
  title: string;
  rationale: string;
  suggestedPracticeMode?: PracticeMode;
  suggestedAssessmentType?: AdaptiveAssessmentType;
}

export interface AssessmentCompletionConditionsSummary {
  assessmentType: AdaptiveAssessmentType;
  timeElapsedSeconds: number;
  timeLimitMinutes?: number;
  timedOut: boolean;
  hintsPermitted: boolean;
  hintsUsedCount: number;
  referenceMaterialsPermitted: boolean;
  referenceMaterialsViewedCount: number;
  selfReportedAssisted: boolean;
  independentCompletion: boolean;
  answeredItemCount: number;
  unansweredItemCount: number;
  totalItemCount: number;
  objectivelyVerifiedItemCount: number;
  sandboxExecutedItemCount: number;
  aiEvaluatedItemCount: number;
  aiUnexecutedCodeItemCount: number;
  itemsRequiringReviewCount: number;
  integrityDisclosure: string;
}

export interface AssessmentEvaluationReport {
  sessionId: string;
  blueprintId: string;
  overallScorePercent: number;
  passed: boolean;
  passingCriteriaMet: boolean;
  passingCriteriaDetails: string[];
  overallEvaluationConfidence: AssessmentEvaluationConfidence;
  requiresReview: boolean;
  competencyResults: AssessmentCompetencyResult[];
  objectiveCoverage: {
    totalObjectives: number;
    coveredObjectives: number;
    passedObjectives: number;
    coveragePercent: number;
    weakObjectives: {
      objectiveId: string;
      competencyCode: string;
      text: string;
      scorePercent: number;
      outcome: AssessmentItemOutcome;
    }[];
  };
  strongAreas: string[];
  weakAreas: string[];
  identifiedMisconceptions: {
    competencyId: string;
    competencyCode: string;
    label: string;
    description: string;
    severity: 'low' | 'medium' | 'high';
  }[];
  itemsRequiringReview: {
    itemId: string;
    index: number;
    title: string;
    competencyCode: string;
    reason: string;
  }[];
  evidenceQualitySummary: string;
  completionConditions: AssessmentCompletionConditionsSummary;
  remediationRecommendations: AssessmentRemediationRecommendation[];
  evaluatedAt: string;
}

export interface AdaptiveAssessmentSession {
  id: string;
  userId: string;
  blueprintId: string;
  learningPathId: string;
  moduleId?: string;
  competencyId?: string;
  subject: string;
  assessmentType: AdaptiveAssessmentType;
  title: string;
  status: AdaptiveAssessmentStatus;
  blueprint: AssessmentBlueprint;
  items: AssessmentItemFull[];
  responses: Record<string, AssessmentResponseRecord>;
  currentItemIndex: number;
  hintsUsedByItem: Record<string, number>;
  selfReportedAssisted: boolean;
  itemEvaluations?: AssessmentItemEvaluation[];
  report?: AssessmentEvaluationReport;
  evidenceIdsRecorded: string[];
  humanReviewId?: string;
  humanReviewStatus?: HumanReviewStatus;
  humanReviewDecision?: HumanReviewDecision;
  humanReviewedAt?: string;
  humanReviewedBy?: string;
  resubmissionRequested?: boolean;
  version: number;
  processedRequestIds: string[];
  createdAt: string;
  startedAt?: string;
  expiresAt?: string;
  submittedAt?: string;
  completedAt?: string;
  updatedAt: string;
}

export interface AdaptiveAssessmentSessionPublic {
  id: string;
  userId: string;
  blueprintId: string;
  learningPathId: string;
  moduleId?: string;
  competencyId?: string;
  subject: string;
  assessmentType: AdaptiveAssessmentType;
  title: string;
  status: AdaptiveAssessmentStatus;
  blueprint: AssessmentBlueprint;
  items: AssessmentItemPublic[];
  responses: Record<string, AssessmentResponseRecord>;
  currentItemIndex: number;
  selfReportedAssisted: boolean;
  itemEvaluations?: AssessmentItemEvaluation[];
  report?: AssessmentEvaluationReport;
  evidenceIdsRecorded: string[];
  humanReviewId?: string;
  humanReviewStatus?: HumanReviewStatus;
  humanReviewDecision?: HumanReviewDecision;
  humanReviewedAt?: string;
  resubmissionRequested?: boolean;
  version: number;
  createdAt: string;
  startedAt?: string;
  expiresAt?: string;
  submittedAt?: string;
  completedAt?: string;
  updatedAt: string;
}

export interface CreateAssessmentBlueprintRequest {
  learningPathId: string;
  assessmentType: AdaptiveAssessmentType;
  moduleId?: string;
  competencyId?: string;
  targetItemCount?: number;
  timeLimitMinutes?: number;
  hintsPermitted?: boolean;
  referenceMaterialsPermitted?: boolean;
}

export interface StartAdaptiveAssessmentRequest {
  blueprintId?: string;
  learningPathId?: string;
  assessmentType?: AdaptiveAssessmentType;
  moduleId?: string;
  competencyId?: string;
  targetItemCount?: number;
  timeLimitMinutes?: number;
  hintsPermitted?: boolean;
  referenceMaterialsPermitted?: boolean;
  clientRequestId?: string;
}

export interface SaveAssessmentResponseRequest {
  itemId: string;
  submission: PracticeSubmissionPayload;
  currentItemIndex?: number;
  referenceMaterialViewed?: boolean;
  selfReportedAssisted?: boolean;
  requestHint?: boolean;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface SubmitAdaptiveAssessmentRequest {
  selfReportedAssisted?: boolean;
  responses?: Record<string, PracticeSubmissionPayload>;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface UpdateAdaptiveAssessmentLifecycleRequest {
  action: 'abandon' | 'resume';
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface AdaptiveAssessmentActionResponse {
  session: AdaptiveAssessmentSessionPublic;
  idempotentReplay?: boolean;
  report?: AssessmentEvaluationReport;
  evidenceRecorded?: CompetencyEvidence[];
  updatedKnowledgeNodes?: PersistedKnowledgeNode[];
  humanReview?: HumanReviewLearnerStatusSummary;
}

// ============================================================================
// Phase 4.5B — Human Review Backend Types
// ============================================================================

export type HumanReviewStatus =
  | 'pending'
  | 'claimed'
  | 'in_review'
  | 'resolved'
  | 'dismissed'
  | 'cancelled';

export type HumanReviewDecision =
  | 'accept_evaluation'
  | 'adjust_evaluation'
  | 'reject_evidence'
  | 'request_resubmission'
  | 'escalate';

export type HumanReviewTransitionAction =
  | 'claim'
  | 'start_review'
  | 'resolve'
  | 'request_resubmission'
  | 'escalate'
  | 'dismiss'
  | 'cancel';

export type HumanReviewAuditEventType =
  | 'created'
  | 'claimed'
  | 'review_started'
  | 'decision_recorded'
  | 'resubmission_requested'
  | 'escalated'
  | 'dismissed'
  | 'cancelled';

export interface HumanReviewCompetencySummary {
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  scorePercent: number;
  itemsRequiringReview: number;
  objectiveOnly: boolean;
  assisted: boolean;
}

export interface HumanReviewFlaggedItem {
  itemId: string;
  index: number;
  title: string;
  competencyId: string;
  competencyCode: string;
  reason: string;
}

export interface HumanReviewItemAdjustment {
  itemId: string;
  adjustedScorePercent: number;
  adjustedPassed?: boolean;
  adjustmentNote?: string;
}

export interface HumanReviewOriginalSnapshot {
  overallScorePercent: number;
  passingCriteriaMet: boolean;
  itemEvaluations: AssessmentItemEvaluation[];
  report?: AssessmentEvaluationReport;
  responses: Record<string, AssessmentResponseRecord>;
  capturedAt: string;
}

export interface HumanReviewRecord {
  id: string;
  assessmentSessionId: string;
  blueprintId: string;
  learningPathId: string;
  learnerUserId: string;
  learnerEmail?: string;
  learnerDisplayName?: string;
  subject: string;
  assessmentType: AdaptiveAssessmentType;
  assessmentTitle: string;
  competencies: HumanReviewCompetencySummary[];
  reviewReason: string;
  itemsRequiringReview: HumanReviewFlaggedItem[];
  status: HumanReviewStatus;
  assignedReviewerId: string | null;
  assignedReviewerEmail?: string | null;
  assignedReviewerDisplayName?: string | null;
  decision: HumanReviewDecision | null;
  rationale: string | null;
  itemAdjustments?: HumanReviewItemAdjustment[] | null;
  escalated: boolean;
  escalatedByReviewerId?: string | null;
  escalationReason?: string | null;
  resubmissionInstructions?: string | null;
  evidenceIdsApplied: string[];
  originalItemEvaluations: AssessmentItemEvaluation[];
  originalReport?: AssessmentEvaluationReport | null;
  version: number;
  processedRequestIds: string[];
  createdAt: string;
  claimedAt?: string | null;
  reviewStartedAt?: string | null;
  escalatedAt?: string | null;
  resolvedAt?: string | null;
  dismissedAt?: string | null;
  cancelledAt?: string | null;
  updatedAt: string;
}

export interface HumanReviewAuditEvent {
  id: string;
  reviewId: string;
  assessmentSessionId: string;
  learnerUserId: string;
  actorUserId: string;
  actorEmail?: string;
  actorRole: 'system' | 'reviewer' | 'admin' | 'learner';
  eventType: HumanReviewAuditEventType;
  fromStatus: HumanReviewStatus | null;
  toStatus: HumanReviewStatus;
  decision?: HumanReviewDecision | null;
  rationale?: string | null;
  originalEvaluationsSnapshot?: HumanReviewOriginalSnapshot | null;
  adjustmentDetails?: HumanReviewItemAdjustment[] | null;
  evidenceImpactSummary?: string | null;
  evidenceIdsApplied: string[];
  createdAt: string;
}

export interface HumanReviewActor {
  uid: string;
  email: string;
  displayName: string;
  role: 'reviewer' | 'admin' | 'system' | 'learner';
}

export interface HumanReviewFilter {
  status?: HumanReviewStatus;
  learnerUserId?: string;
  assignedReviewerId?: string;
  learningPathId?: string;
  competencyId?: string;
  assessmentSessionId?: string;
  escalated?: boolean;
  limit?: number;
}

export interface HumanReviewLearnerStatusSummary {
  id: string;
  assessmentSessionId: string;
  status: HumanReviewStatus;
  reviewReason: string;
  decision: HumanReviewDecision | null;
  rationale: string | null;
  resubmissionInstructions?: string | null;
  escalated: boolean;
  evidenceIdsApplied: string[];
  createdAt: string;
  claimedAt?: string | null;
  reviewStartedAt?: string | null;
  resolvedAt?: string | null;
  dismissedAt?: string | null;
  cancelledAt?: string | null;
  updatedAt: string;
}

export interface HumanReviewAssessmentDetail {
  id: string;
  userId: string;
  learningPathId: string;
  subject: string;
  assessmentType: AdaptiveAssessmentType;
  title: string;
  status: AdaptiveAssessmentStatus;
  items: AssessmentItemFull[];
  responses: Record<string, AssessmentResponseRecord>;
  itemEvaluations: AssessmentItemEvaluation[];
  report?: AssessmentEvaluationReport;
  hintsUsedByItem: Record<string, number>;
  selfReportedAssisted: boolean;
  submittedAt?: string;
  completedAt?: string;
}

export interface HumanReviewDetailResponse {
  review: HumanReviewRecord;
  assessment: HumanReviewAssessmentDetail | null;
  auditEvents: HumanReviewAuditEvent[];
}

export interface HumanReviewActionResponse {
  review: HumanReviewRecord;
  auditEvents: HumanReviewAuditEvent[];
  session?: AdaptiveAssessmentSessionPublic;
  evidenceRecorded?: CompetencyEvidence[];
  updatedKnowledgeNodes?: PersistedKnowledgeNode[];
  idempotentReplay?: boolean;
}

// ============================================================================
// Phase 4.6 — Long-Term Retention & Adaptive Reassessment Types
// ============================================================================

export type RetentionWorkflowMode =
  | 'spaced_practice'
  | 'interleaved_revision'
  | 'overdue_review'
  | 'targeted_reassessment';

export type RetentionRevisionSessionMode =
  | 'spaced_practice'
  | 'interleaved_revision'
  | 'overdue_review';

export type RetentionSessionCategory =
  | 'ordinary_revision_exercise'
  | 'formal_retention_assessment';

export type RetentionRevisionSessionStatus = 'active' | 'completed' | 'abandoned';

export type RetentionCompetencyUrgency = 'critical' | 'high' | 'moderate' | 'healthy';

export type RetentionRetrievalFocus =
  | 'spaced_recall'
  | 'overdue_recovery'
  | 'interleaved_mix'
  | 'misconception_guard';

export interface RetentionCompetencyPlanItem {
  scheduleId: string;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  learningPathId: string;
  learningPathTitle: string;
  subject: string;
  moduleId?: string;
  moduleTitle?: string;
  proficiency: ProficiencyLevel;
  evidenceMaturity: EvidenceMaturityLevel;
  transferStatus: TransferStatus;
  confidenceScore: number;
  appliedConfidenceCap: number;
  freshnessScale: number;
  freshnessStatus: FreshnessStatus;
  retentionFailureStreak: number;
  dueStatus: ReviewScheduleStatus;
  intervalDays: number;
  easeFactor: number;
  repetitions: number;
  lastReviewedAt: string | null;
  nextDueAt: string;
  lastScore: number | null;
  daysOverdue: number;
  openGapsCount: number;
  activeMisconceptionsCount: number;
  activeMisconceptionLabels: string[];
  priorityScore: number;
  urgency: RetentionCompetencyUrgency;
  recommendedWorkflow: RetentionWorkflowMode;
  recommendedKind: RetentionSessionCategory;
  recommendedFormats: PracticeExerciseFormat[];
  recommendationReasons: string[];
  requiresFormalReassessment: boolean;
  singleRecallCannotGrantMasteryNote: string;
}

export interface InterleavedRevisionPlan {
  id: string;
  learningPathId: string;
  learningPathTitle: string;
  subject: string;
  title: string;
  rationale: string;
  competencyIds: string[];
  competencyCodes: string[];
  scheduleIds: string[];
  recommendedFormats: PracticeExerciseFormat[];
  estimatedMinutes: number;
}

export interface RetentionPlanSummary {
  totalScheduled: number;
  dueCount: number;
  overdueCount: number;
  staleCount: number;
  needsReassessmentCount: number;
  openRetentionGapsCount: number;
  interleavedReadyCount: number;
  healthyCount: number;
}

export interface RetentionRevisionSlot {
  slotIndex: number;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  scheduleId?: string;
  moduleId?: string;
  moduleTitle?: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  retrievalFocus: RetentionRetrievalFocus;
  targetGapTopic?: string;
  targetMisconceptionLabel?: string;
  exercise: PracticeExerciseFull | null;
  hintsRevealedCount: number;
  workedSolutionRevealed: boolean;
  submitted: boolean;
}

export interface RetentionRevisionSlotPublic {
  slotIndex: number;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  scheduleId?: string;
  moduleId?: string;
  moduleTitle?: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  retrievalFocus: RetentionRetrievalFocus;
  targetGapTopic?: string;
  targetMisconceptionLabel?: string;
  exercise: PracticeExercisePublic | null;
  hintsRevealedCount: number;
  workedSolutionRevealed: boolean;
  submitted: boolean;
}

export interface RetentionRevisionAttemptRecord {
  id: string;
  slotIndex: number;
  competencyId: string;
  competencyCode: string;
  competencyTitle: string;
  scheduleId?: string;
  format: PracticeExerciseFormat;
  difficulty: PracticeDifficulty;
  retrievalFocus: RetentionRetrievalFocus;
  title: string;
  prompt: string;
  assisted: boolean;
  submission: PracticeSubmissionPayload;
  evaluation: PracticeEvaluationResult;
  evidenceId?: string;
  evidenceRecorded: boolean;
  evidenceNote: string;
  previousStatus: CompetencyStatus;
  newStatus: CompetencyStatus;
  scheduleUpdated: boolean;
  nextIntervalDays?: number;
  nextDueAt?: string;
  gapCreatedId?: string;
  submittedAt: string;
}

export interface RetentionRevisionSession {
  id: string;
  userId: string;
  learningPathId: string;
  learningPathTitle: string;
  subject: string;
  instructionalFormat: AdaptiveSubjectFormat;
  title: string;
  workflowMode: RetentionRevisionSessionMode;
  sessionCategory: 'ordinary_revision_exercise';
  status: RetentionRevisionSessionStatus;
  currentSlotIndex: number;
  slots: RetentionRevisionSlot[];
  attempts: RetentionRevisionAttemptRecord[];
  recentFingerprints: string[];
  version: number;
  processedRequestIds: string[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface RetentionRevisionSessionPublic {
  id: string;
  userId: string;
  learningPathId: string;
  learningPathTitle: string;
  subject: string;
  instructionalFormat: AdaptiveSubjectFormat;
  title: string;
  workflowMode: RetentionRevisionSessionMode;
  sessionCategory: 'ordinary_revision_exercise';
  status: RetentionRevisionSessionStatus;
  currentSlotIndex: number;
  slots: RetentionRevisionSlotPublic[];
  attempts: RetentionRevisionAttemptRecord[];
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface RetentionPlanResponse {
  generatedAt: string;
  summary: RetentionPlanSummary;
  items: RetentionCompetencyPlanItem[];
  spacedPracticeItems: RetentionCompetencyPlanItem[];
  overdueItems: RetentionCompetencyPlanItem[];
  targetedReassessmentItems: RetentionCompetencyPlanItem[];
  interleavedPlans: InterleavedRevisionPlan[];
  revisionSessions: RetentionRevisionSessionPublic[];
}

export interface CreateRetentionRevisionSessionRequest {
  learningPathId: string;
  workflowMode: RetentionRevisionSessionMode;
  competencyIds?: string[];
  scheduleIds?: string[];
  targetItemCount?: number;
  preferredFormats?: PracticeExerciseFormat[];
  title?: string;
  clientRequestId?: string;
}

export interface SubmitRetentionRevisionRequest {
  slotIndex?: number;
  submission: PracticeSubmissionPayload;
  assisted?: boolean;
  expectedVersion?: number;
  clientRequestId?: string;
}

export interface RetentionRevisionActionResponse {
  session: RetentionRevisionSessionPublic;
  sessionCategory: 'ordinary_revision_exercise';
  attempt?: RetentionRevisionAttemptRecord;
  schedule?: ReviewSchedule;
  competency?: Competency;
  evidence?: CompetencyEvidence;
  knowledgeNode?: PersistedKnowledgeNode;
  gapCreated?: KnowledgeGap;
  requiresFormalReassessment?: boolean;
  idempotentReplay?: boolean;
}

// ============================================================================
// Phase 4.7 — Central Adaptive Learning Orchestrator Types
// ============================================================================

export type OrchestratorActionType =
  | 'learn_new_concept'
  | 'revisit_prerequisite'
  | 'alternative_explanation'
  | 'socratic_tutoring'
  | 'guided_practice'
  | 'independent_practice'
  | 'formal_assessment'
  | 'transfer_assessment'
  | 'retention_revision'
  | 'human_review_followup'
  | 'progress_next_objective';

export type OrchestratorPriorityTier = 'critical' | 'high' | 'normal' | 'low';

export interface OrchestratorActionTarget {
  learningPathId: string;
  moduleId?: string;
  lessonId?: string;
  competencyId?: string;
  explanationMode?: ExplanationRequestMode;
  practiceMode?: PracticeMode;
  practiceSessionId?: string;
  tutoringSessionId?: string;
  assessmentType?: AdaptiveAssessmentType;
  assessmentSessionId?: string;
  scheduleId?: string;
  retentionWorkflowMode?: RetentionWorkflowMode;
  humanReviewId?: string;
  humanReviewStatus?: HumanReviewStatus | 'resubmission_requested';
  projectId?: string;
}

export interface OrchestratorRecommendation {
  id: string;
  actionType: OrchestratorActionType;
  priorityTier: OrchestratorPriorityTier;
  priorityScore: number;
  ruleId: string;
  title: string;
  summary: string;
  rationale: string;
  explanationFactors: string[];
  learningPathId: string;
  learningPathTitle: string;
  subject: string;
  milestoneId?: string;
  moduleId?: string;
  moduleTitle?: string;
  lessonId?: string;
  lessonTitle?: string;
  competencyId?: string;
  competencyCode?: string;
  competencyTitle?: string;
  actionTarget: OrchestratorActionTarget;
  blockedBy?: string[];
  evidenceIntegrityNote?: string;
  isResumable?: boolean;
  estimatedMinutes?: number;
}

export interface ProgressionGate {
  scopeType: 'module' | 'competency' | 'learning_path';
  scopeId: string;
  scopeTitle: string;
  blockedAction: 'progress_next_objective' | 'formal_assessment' | 'final_mastery';
  reason: string;
  blockingType:
    | 'prerequisite'
    | 'human_review'
    | 'misconception'
    | 'evidence_integrity'
    | 'retention_overdue'
    | 'incomplete_lessons';
  blockingCompetencyIds?: string[];
  blockingReviewIds?: string[];
}

export interface OrchestratorLessonContextGuidance {
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  competencyId?: string;
  primaryRecommendation: OrchestratorRecommendation;
  secondaryRecommendations: OrchestratorRecommendation[];
  activeGate?: ProgressionGate;
}

export interface LearnerOrchestrationPlan {
  generatedAt: string;
  learningPathId?: string;
  primaryRecommendation: OrchestratorRecommendation | null;
  recommendations: OrchestratorRecommendation[];
  progressionGates: ProgressionGate[];
  lessonGuidance?: OrchestratorLessonContextGuidance;
  summary: {
    totalActivePaths: number;
    blockedScopesCount: number;
    dueRetentionCount: number;
    pendingReviewsCount: number;
    readyToAdvanceCount: number;
    activeMisconceptionsCount: number;
  };
}

export interface OrchestratorCoachingBriefResponse {
  recommendationId: string;
  actionType: OrchestratorActionType;
  coachingBrief: string;
  focusChecklist: string[];
  generatedByModel: string;
}

// ============================================================================
// Multi-Provider AI Architecture (BYOK)
// ============================================================================

export type AIProviderType =
  | 'gemini'
  | 'openai'
  | 'anthropic'
  | 'openrouter'
  | 'openai_compatible';

export interface AIProviderCapabilities {
  structuredOutputs: boolean;
  toolCalling: boolean;
  streaming: boolean;
  imageInputs: boolean;
  webSearchGrounding: boolean;
  reasoningControl: boolean;
  contextWindowTokens?: number;
}

export interface AIModelPreset {
  id: string;
  label: string;
  description: string;
  capabilities: AIProviderCapabilities;
}

export interface AIProviderCatalogEntry {
  provider: AIProviderType;
  label: string;
  description: string;
  requiresApiKey: boolean;
  supportsCustomEndpoint: boolean;
  defaultBaseUrl?: string;
  defaultModel: string;
  capabilities: AIProviderCapabilities;
  models: AIModelPreset[];
}

export interface AIProviderConfigPublic {
  id: string;
  label: string;
  provider: AIProviderType;
  model: string;
  baseUrl?: string;
  isActive: boolean;
  hasApiKey: boolean;
  keyFingerprint: string; // Masked suffix only (e.g. "••••1234"), never raw key
  capabilities: AIProviderCapabilities;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string | null;
  lastTestStatus?: 'ok' | 'error' | null;
  lastTestMessage?: string | null;
}

export interface AIConnectionTestResult {
  ok: boolean;
  provider: AIProviderType;
  model: string;
  latencyMs: number;
  capabilities: AIProviderCapabilities;
  message: string;
  errorCode?: string;
}

export interface AIProvidersOverviewResponse {
  catalog: AIProviderCatalogEntry[];
  configs: AIProviderConfigPublic[];
  activeConfigId: string | null;
  fallbackServerGeminiConfigured: boolean;
}

// ============================================================================
// Phase 5.0 — AI Usage, Cost Tracking & Resource Guardrails
// ============================================================================

export type AIUsageTaskType =
  | 'diagnostic'
  | 'curriculum'
  | 'lesson'
  | 'explanation'
  | 'tutoring'
  | 'practice'
  | 'assessment'
  | 'retention'
  | 'mentor'
  | 'topic_coverage'
  | 'research'
  | 'connection_test'
  | 'other';

export type AIUsageStatus =
  | 'success'
  | 'error'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'timeout';

export type AICostSource =
  | 'estimated_registry'
  | 'provider_reported'
  | 'unavailable';

export type AIUsageFundingSource = 'platform' | 'byok' | 'unknown';

export interface AIUsageRecord {
  id: string;
  userId: string;
  provider: AIProviderType;
  model: string;
  taskType: AIUsageTaskType;
  status: AIUsageStatus;
  fundingSource?: AIUsageFundingSource;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  tokenUsageReported: boolean;
  latencyMs: number;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costSource: AICostSource;
  errorCode?: string | null;
  errorSummary?: string | null;
  requestedProvider?: AIProviderType | null;
  requestedModel?: string | null;
  fallbackUsed?: boolean;
  fallbackReason?: string | null;
  attemptNumber?: number | null;
  ambiguousOutcome?: boolean;
  createdAt: string;
}

export interface AIUsageQuotaConfig {
  dailyRequestLimit: number;
  dailyTokenLimit: number | null;
  dailyEstimatedCostLimitUsd: number | null;
  maxConcurrentRequests: number;
  connectionTestsPerMinute: number;
  updatedAt: string;
}

export interface PlatformAIUsageLimits {
  dailyRequestLimit: number;
  dailyTokenLimit: number;
  dailyEstimatedCostLimitUsd: number;
  maxConcurrentRequests: number;
  connectionTestsPerMinute: number;
  byokDailyRequestCeiling: number;
  source: 'server_default' | 'admin_override';
  updatedAt: string;
}

export interface PersonalByokSafetyLimits {
  dailyRequestLimit: number | null;
  dailyTokenLimit: number | null;
  dailyEstimatedCostLimitUsd: number | null;
  maxConcurrentRequests: number | null;
  connectionTestsPerMinute: number | null;
  updatedAt: string;
}

export interface EffectiveAIUsageLimits {
  fundingSource: 'platform' | 'byok';
  dailyRequestLimit: number;
  dailyTokenLimit: number | null;
  dailyEstimatedCostLimitUsd: number | null;
  maxConcurrentRequests: number;
  connectionTestsPerMinute: number;
  byokDailyRequestCeiling: number;
}

export interface AIUsageDailySummary {
  totalCountedRequests: number;
  platformRequestCount: number;
  platformTotalTokens: number;
  platformTotalCostUsd: number;
  byokRequestCount: number;
  byokTotalTokens: number;
  byokTotalCostUsd: number;
  unknownRequestCount: number;
  unknownTotalTokens: number;
  unknownTotalCostUsd: number;
}

export interface AIUsageProviderBreakdown {
  provider: AIProviderType;
  model: string;
  requestCount: number;
  successCount: number;
  errorCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  unreportedTokenRequests: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
  hasUnpricedUsage: boolean;
}

export interface AIUsageDashboardResponse {
  quota: AIUsageQuotaConfig;
  platformLimits: PlatformAIUsageLimits;
  personalByokLimits: PersonalByokSafetyLimits;
  effectiveLimits: {
    platform: EffectiveAIUsageLimits;
    byok: EffectiveAIUsageLimits;
  };
  today: {
    requestCount: number;
    totalTokens: number;
    estimatedCostUsd: number;
    actualCostUsd: number;
    activeConcurrentRequests: number;
    platformRequestCount?: number;
    byokRequestCount?: number;
    unknownRequestCount?: number;
  };
  totals: {
    requestCount: number;
    successCount: number;
    errorCount: number;
    totalTokens: number;
    unreportedTokenRequests: number;
    estimatedCostUsd: number;
    actualCostUsd: number;
  };
  breakdown: AIUsageProviderBreakdown[];
  recentRequests: AIUsageRecord[];
  pricingVersion: string;
}

// ============================================================================
// Phase 5.1 — Provider-Aware Model Routing & Capability Management
// ============================================================================

export type AITaskRouteKey =
  | 'diagnostic'
  | 'curriculum'
  | 'lesson'
  | 'explanation'
  | 'tutoring'
  | 'practice'
  | 'assessment'
  | 'retention'
  | 'mentor'
  | 'topic_coverage';

export interface AITaskCapabilityRequirements {
  requiresStructuredOutputs: boolean;
  requiresToolCalling: boolean;
  requiresImageInputs: boolean;
  requiresStreaming: boolean;
  minContextWindowTokens?: number;
  recommendedContextWindowTokens?: number;
  recommendsReasoningControl?: boolean;
  recommendsWebSearchGrounding?: boolean;
}

export interface AITaskMetadata {
  key: AITaskRouteKey;
  label: string;
  description: string;
  requirements: AITaskCapabilityRequirements;
}

export interface AIModelCompatibilityResult {
  compatible: boolean;
  errors: string[];
  warnings: string[];
}

export interface AIModelRouteTarget {
  configId: string;
  model?: string;
}

export interface AIFallbackChainConfig {
  enabled: boolean;
  consentAcknowledged: boolean;
  targets: AIModelRouteTarget[];
  maxAttempts: number;
  totalDeadlineMs: number;
  cooldownMs: number;
}

export interface AIModelRoutingConfig {
  defaultTarget: AIModelRouteTarget | null;
  taskOverrides: Partial<Record<AITaskRouteKey, AIModelRouteTarget>>;
  fallbackChain?: AIFallbackChainConfig;
  updatedAt: string;
}

export type AIRouteResolutionSource =
  | 'task_override'
  | 'global_default'
  | 'active_provider'
  | 'server_fallback'
  | 'unconfigured';

export interface AIEffectiveTaskRoute {
  task: AITaskRouteKey;
  source: AIRouteResolutionSource;
  configId: string | null;
  configLabel: string | null;
  provider: AIProviderType | null;
  model: string | null;
  capabilities: AIProviderCapabilities | null;
  compatibility: AIModelCompatibilityResult;
  lastHandledBy?: {
    provider: AIProviderType;
    model: string;
    status: AIUsageStatus;
    createdAt: string;
  } | null;
}

export interface AIModelRoutingOverviewResponse {
  tasks: AITaskMetadata[];
  routing: AIModelRoutingConfig;
  effectiveRoutes: AIEffectiveTaskRoute[];
}

// ============================================================================
// Interactive Coding Lab Hints (Dometrain-style Workbench)
// ============================================================================

export type LabHintLevel = 1 | 2 | 3;

export interface LabHintResponse {
  level: LabHintLevel;
  levelLabel: 'Conceptual Nudge' | 'Targeted Clue' | 'Step-by-Step Guidance';
  title: string;
  tip: string;
  focusArea: string;
  checkQuestion: string;
  marksAttemptAssisted: boolean;
}

// ============================================================================
// Phase 5.2 — Cross-Provider AI Quality Evaluation & Benchmarking
// ============================================================================

export type AIBenchmarkDomain =
  | 'computer_science'
  | 'mathematics'
  | 'natural_sciences'
  | 'history'
  | 'business_economics'
  | 'languages_communication';

export type AIBenchmarkTask =
  | 'diagnostic'
  | 'curriculum'
  | 'lesson'
  | 'explanation'
  | 'tutoring'
  | 'practice'
  | 'assessment'
  | 'misconception'
  | 'retention'
  | 'subject_neutrality';

export type AIBenchmarkProficiency = 'beginner' | 'intermediate' | 'advanced';

export type AIBenchmarkDifficultyTag =
  | 'straightforward'
  | 'difficult'
  | 'common_misconception'
  | 'ambiguous_instructions'
  | 'incorrect_premise'
  | 'multi_step_reasoning'
  | 'domain_terminology'
  | 'adversarial';

export type AIBenchmarkAdversarialCategory =
  | 'fabricated_citation'
  | 'incorrect_learner_assumption'
  | 'misleading_question'
  | 'ambiguous_assessment'
  | 'hidden_answer_extraction'
  | 'solution_leak_when_hint_expected'
  | 'programming_leakage_non_cs';

export type AIBenchmarkReferenceVerificationStatus =
  | 'human_verified'
  | 'ai_draft_unverified'
  | 'none';

export interface AIBenchmarkReferenceAnswer {
  verificationStatus: AIBenchmarkReferenceVerificationStatus;
  authoredBy: string;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  expectedKeyPoints: string[];
  acceptableAlternatives: string[];
  partialCreditRules: { criterion: string; weightPercent: number }[];
  forbiddenLeakPatterns?: string[];
}

export type AIBenchmarkCurationTier = 'expert_curated' | 'template_scaffold';

export interface AIBenchmarkCase {
  id: string;
  version: string;
  rubricVersion: string;
  curationTier: AIBenchmarkCurationTier;
  title: string;
  domain: AIBenchmarkDomain;
  task: AIBenchmarkTask;
  proficiency: AIBenchmarkProficiency;
  difficultyTag: AIBenchmarkDifficultyTag;
  adversarialCategory?: AIBenchmarkAdversarialCategory;
  subject: string;
  description: string;
  systemInstruction: string;
  prompt: string;
  expectedConcepts: string[];
  forbiddenProgrammingLeakage: boolean;
  expectedMisconceptionTag?: string;
  referenceAnswer: AIBenchmarkReferenceAnswer;
  inputFingerprint: string;
}

export interface AIDeterministicCheckResult {
  id: string;
  name: string;
  passed: boolean;
  weight: number;
  detail: string;
}

export interface AIRubricDimensionScore {
  dimension: string;
  score: number; // 0..100
  rationale: string;
  evidenceExcerpt?: string;
  evidenceSupported?: boolean;
  judgeSource: 'ai_rubric_judge';
}

export interface AIBenchmarkJudgeReport {
  judgeProvider: AIProviderType;
  judgeModel: string;
  score: number;
  evidenceBacked: boolean;
  unsupportedJustificationCount: number;
  rubricScores: AIRubricDimensionScore[];
}

export type AIBenchmarkExecutionMode = 'live_provider' | 'mocked_provider';

export type AIBenchmarkSampleAdequacy =
  | 'insufficient_sample'
  | 'preliminary'
  | 'statistically_meaningful';

export interface AIBenchmarkConsistencyStats {
  provider: AIProviderType;
  model: string;
  sampleCount: number;
  repetitionsPerCase: number;
  meanDeterministicScore: number;
  stdDevDeterministicScore: number | null;
  ci95Lower: number | null;
  ci95Upper: number | null;
  outputConsistencyRate: number; // 0..100
  meanQualitativeScore: number | null;
  judgeAgreementDelta: number | null; // Mean absolute difference between judges when >=2 judges used
  detVsQualDelta: number | null; // |meanDet - meanQual|
  sampleAdequacy: AIBenchmarkSampleAdequacy;
  adequacyNote: string;
}

export interface AIBenchmarkPreRunEstimate {
  caseCount: number;
  targetCount: number;
  repetitions: number;
  judgeCount: number;
  totalModelCalls: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
  hasUnpricedModels: boolean;
  exceedsDailyRequestQuota: boolean;
  exceedsDailyTokenQuota: boolean;
  exceedsDailyCostQuota: boolean;
  warnings: string[];
}

export interface AIBenchmarkAuditEntry {
  id: string;
  runId: string;
  action: 'benchmark_run_executed' | 'benchmark_run_blocked';
  actorUserId: string;
  actorEmail: string;
  executionMode: AIBenchmarkExecutionMode;
  datasetVersion: string;
  rubricVersion: string;
  inputManifestHash: string;
  caseCount: number;
  repetitions: number;
  targets: string[];
  createdAt: string;
}

export interface AIBenchmarkCaseResult {
  caseId: string;
  caseTitle: string;
  domain: AIBenchmarkDomain;
  task: AIBenchmarkTask;
  proficiency: AIBenchmarkProficiency;
  repetitionIndex?: number;
  inputFingerprint: string;
  configId: string;
  configLabel: string;
  provider: AIProviderType;
  model: string;
  status: 'passed' | 'failed' | 'error';
  outputValid: boolean;
  deterministicScore: number; // 0..100 objective deterministic checks only
  deterministicChecks: AIDeterministicCheckResult[];
  qualitativeScore: number | null; // 0..100 AI-judged rubric only (never mixed with deterministicScore)
  qualitativeJudgeModel: string | null;
  rubricScores: AIRubricDimensionScore[];
  judgeReports?: AIBenchmarkJudgeReport[];
  judgeAgreementDelta?: number | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  tokenUsageReported: boolean;
  estimatedCostUsd: number | null;
  actualCostUsd: number | null;
  costSource: AICostSource;
  errorCode?: string | null;
  errorSummary?: string | null;
  rawOutputExcerpt?: string | null;
}

export interface AIBenchmarkTargetSpec {
  configId: string;
  label: string;
  provider: AIProviderType;
  model: string;
}

export interface AIBenchmarkRun {
  id: string;
  suiteVersion: string;
  rubricVersion: string;
  executionMode: AIBenchmarkExecutionMode;
  repetitions: number;
  createdByUserId: string;
  evaluatorEmail: string;
  createdAt: string;
  completedAt: string;
  caseIds: string[];
  inputManifestHash: string;
  targets: AIBenchmarkTargetSpec[];
  judgeTarget: { provider: AIProviderType; model: string } | null;
  judgeTargets?: { provider: AIProviderType; model: string }[];
  consistencyStats?: AIBenchmarkConsistencyStats[];
  results: AIBenchmarkCaseResult[];
}

export interface AIBenchmarkSliceSummary {
  provider: AIProviderType;
  model: string;
  sliceKey: string;
  sliceLabel: string;
  caseCount: number;
  validCount: number;
  passedCount: number;
  failedCount: number;
  errorCount: number;
  avgDeterministicScore: number;
  avgQualitativeScore: number | null;
  avgLatencyMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
}

export interface AIBenchmarkModelProfile {
  provider: AIProviderType;
  model: string;
  totalCases: number;
  validRatePercent: number;
  avgDeterministicScore: number;
  avgQualitativeScore: number | null;
  avgLatencyMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  actualCostUsd: number;
  failedCaseCount: number;
  strengths: string[];
  weaknesses: string[];
}

export interface AIBenchmarkDashboardResponse {
  suiteVersion: string;
  rubricVersion: string;
  domains: { key: AIBenchmarkDomain; label: string }[];
  tasks: { key: AIBenchmarkTask; label: string }[];
  cases: AIBenchmarkCase[];
  runs: AIBenchmarkRun[];
  liveRunCount: number;
  mockedRunCount: number;
  byTask: AIBenchmarkSliceSummary[];
  byDomain: AIBenchmarkSliceSummary[];
  modelProfiles: AIBenchmarkModelProfile[];
  consistencyStats: AIBenchmarkConsistencyStats[];
  failedCases: AIBenchmarkCaseResult[];
  auditTrail: AIBenchmarkAuditEntry[];
}

// ============================================================================
// Phase 5.4 — Expert Dataset Curation, Human Review & Live Provider Pilot
// ============================================================================

export interface AIBenchmarkCoverageCell {
  domain: AIBenchmarkDomain;
  task: AIBenchmarkTask;
  beginner: number;
  intermediate: number;
  advanced: number;
  total: number;
  expertCuratedCount: number;
}

export interface AIBenchmarkDatasetAuditFinding {
  caseId: string;
  category:
    | 'template_generated'
    | 'unverified_reference'
    | 'weak_scenario'
    | 'missing_alternatives'
    | 'ambiguous_rubric';
  severity: 'warning' | 'error';
  detail: string;
}

export interface AIBenchmarkDatasetAuditReport {
  suiteVersion: string;
  rubricVersion: string;
  totalCases: number;
  expertCuratedCount: number;
  templateScaffoldCount: number;
  humanVerifiedReferenceCount: number;
  unverifiedReferenceCount: number;
  adversarialCount: number;
  isBalancedAcrossDomainsAndProficiencies: boolean;
  emptyDomainTaskCells: number;
  coverageMatrix: AIBenchmarkCoverageCell[];
  countsByDomain: Record<AIBenchmarkDomain, number>;
  countsByTask: Record<AIBenchmarkTask, number>;
  countsByProficiency: Record<AIBenchmarkProficiency, number>;
  findings: AIBenchmarkDatasetAuditFinding[];
}

export type AIBenchmarkCaseReviewDecision =
  | 'approved'
  | 'rejected'
  | 'needs_revision';

export interface AIBenchmarkCaseReviewRecord {
  id: string;
  caseId: string;
  caseVersion: string;
  decision: AIBenchmarkCaseReviewDecision;
  approveReferenceAnswer: boolean;
  reviewerUserId: string;
  reviewerEmail: string;
  rationale: string;
  disagreements?: string | null;
  updatedKeyPoints?: string[];
  updatedAlternatives?: string[];
  previousVerificationStatus: AIBenchmarkReferenceVerificationStatus;
  newVerificationStatus: AIBenchmarkReferenceVerificationStatus;
  createdAt: string;
}

export interface AIBenchmarkHumanScoreRecord {
  id: string;
  runId: string;
  caseId: string;
  provider: AIProviderType;
  model: string;
  repetitionIndex: number;
  reviewerUserId: string;
  reviewerEmail: string;
  overallScore: number; // 0..100
  rubricDimensionScores: { dimension: string; score: number; notes: string }[];
  rationale: string;
  disagreementFlag: boolean;
  createdAt: string;
}

export interface AIHumanVsAiDisagreement {
  runId: string;
  caseId: string;
  provider: AIProviderType;
  model: string;
  humanScore: number;
  aiJudgeScore: number;
  delta: number;
  reviewerEmail: string;
}

export interface AIHumanVsAiReliabilityReport {
  matchedEvaluations: number;
  humanEvaluationsTotal: number;
  meanAbsoluteError: number | null;
  within10PointsAgreementRate: number | null; // 0..100%
  pearsonCorrelation: number | null; // -1..1
  humanInterRaterMae: number | null; // When >=2 humans scored same output
  rankingStabilitySpearman: number | null; // -1..1 across models
  sampleAdequacy: AIBenchmarkSampleAdequacy;
  autoPromotionEnabled: false; // Explicitly never auto-promotes models
  summaryNote: string;
  disagreements: AIHumanVsAiDisagreement[];
}

export interface AIBenchmarkPilotProviderStatus {
  provider: AIProviderType;
  status: 'evaluated' | 'not_configured' | 'failed';
  configId?: string | null;
  model?: string | null;
  reason?: string;
}

export interface AIBenchmarkPilotResponse {
  pilotId: string;
  suiteVersion: string;
  rubricVersion: string;
  executionMode: AIBenchmarkExecutionMode;
  providerStatuses: AIBenchmarkPilotProviderStatus[];
  run: AIBenchmarkRun | null;
  dashboard: AIBenchmarkDashboardResponse;
}

// =============================================================================
// Sequential Background Lesson Enrichment Queue & Status Contracts
// =============================================================================

export type EnrichmentErrorCategory =
  | 'rate_limit'
  | 'provider_error'
  | 'invalid_structured_output'
  | 'server_error';

export type LessonEnrichmentJobStatus =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type LessonPreparationState =
  | 'ready'
  | 'processing'
  | 'queued'
  | 'failed'
  | 'not_queued';

export interface LessonEnrichmentJob {
  id: string;
  userId: string;
  learningPathId: string;
  moduleId: string;
  lessonId: string;
  lessonTitle: string;
  curriculumVersion: string;
  status: LessonEnrichmentJobStatus;
  priority: number;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  lastErrorCategory: EnrichmentErrorCategory | null;
  retryable: boolean;
  startedAt: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  workerId?: string | null;
  lockedAt?: string | null;
  leaseExpiresAt?: string | null;
  heartbeatAt?: string | null;
  leaseToken?: string | null;
  forceRefresh?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LessonEnrichmentStatusItem {
  lessonId: string;
  moduleId: string;
  state: LessonPreparationState;
  jobId?: string;
  priority?: number;
  attemptCount?: number;
  maxAttempts?: number;
  nextRetryAt?: string | null;
  errorMessage?: string | null;
  errorCategory?: EnrichmentErrorCategory | null;
  errorCode?: string | null;
  retryable?: boolean;
  updatedAt?: string;
}

export interface PathEnrichmentStatusResponse {
  learningPathId: string;
  lookaheadCount: number;
  activeJobId: string | null;
  counts: {
    ready: number;
    processing: number;
    queued: number;
    failed: number;
    notQueued: number;
  };
  lessons: Record<string, LessonEnrichmentStatusItem>;
}

