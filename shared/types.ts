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

export interface Exercise {
  id: string;
  lessonId: string;
  title: string;
  type: 'guided' | 'independent' | 'debugging' | 'design';
  prompt: string;
  starterCode?: string;
  language?: string;
  acceptanceCriteria: string[];
  hints: string[];
  verificationMode: 'deterministic_js' | 'ai_rubric' | 'sandbox_execution';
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
  | 'unavailable_runtime';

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
  sandboxIsolation: {
    mode?: 'dev_subprocess' | 'container_sandbox';
    productionMultiTenantSafe?: boolean;
    containerUnavailableReason?: string;
    separateProcess: boolean;
    strippedEnv: boolean;
    ephemeralWorkspaceCleaned: boolean;
    networkGuardApplied: boolean;
    timeoutMs: number;
    maxOutputBytes: number;
  };
  executedAt: string;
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
  recommendations: NextActivityRecommendation[];
  authMode?: 'local_workspace' | 'firebase_authenticated';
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
  | 'progress'
  | 'mentor'
  | 'settings';
