import type {
  CodeExecutionResult,
  ExecutionTestFixture,
} from '../../shared/executionContract';
import type {
  AdaptiveAssessmentActionResponse,
  AdaptiveAssessmentSessionPublic,
  AdaptiveAssessmentStatus,
  AdaptiveAssessmentType,
  AIConversation,
  AIConnectionTestResult,
  AIProviderConfigPublic,
  AIProvidersOverviewResponse,
  AIProviderType,
  AIFallbackChainConfig,
  AIModelCompatibilityResult,
  AIModelRoutingOverviewResponse,
  AIModelRouteTarget,
  AIBenchmarkCase,
  AIBenchmarkCaseReviewDecision,
  AIBenchmarkCaseReviewRecord,
  AIBenchmarkDashboardResponse,
  AIBenchmarkDatasetAuditReport,
  AIBenchmarkDomain,
  AIBenchmarkExecutionMode,
  AIBenchmarkHumanScoreRecord,
  AIBenchmarkPilotResponse,
  AIBenchmarkPreRunEstimate,
  AIBenchmarkRun,
  AIBenchmarkTask,
  AIHumanVsAiReliabilityReport,
  AITaskRouteKey,
  AIUsageDashboardResponse,
  AIUsageQuotaConfig,
  AdaptiveExplanationRequest,
  AdaptiveExplanationResponse,
  Assessment,
  AssessmentBlueprint,
  AssessmentEvaluationReport,
  AssessmentItemEvaluation,
  AssessmentItemPublic,
  AssessmentResponseRecord,
  AssessmentResult,
  Bookmark,
  Competency,
  CompetencyEvidence,
  CreateAssessmentBlueprintRequest,
  CreateRetentionRevisionSessionRequest,
  DiagnosticTurnResponse,
  DraftRefineResponse,
  EnrichmentErrorCategory,
  HumanReviewActionResponse,
  HumanReviewAuditEvent,
  HumanReviewDecision,
  HumanReviewDetailResponse,
  HumanReviewItemAdjustment,
  HumanReviewLearnerStatusSummary,
  HumanReviewRecord,
  HumanReviewStatus,
  KnowledgeGap,
  LabExercise,
  LabFile,
  LabHintLevel,
  LabHintResponse,
  LabLanguage,
  LabRuntimeCapability,
  LabSubmission,
  LearnerOrchestrationPlan,
  LearnerProfile,
  LearnerProgressRecord,
  LearningPath,
  Lesson,
  LessonEnrichmentJob,
  MentorMode,
  Milestone,
  NextPracticeExerciseRequest,
  PathEnrichmentStatusResponse,
  PracticeAttemptRecord,
  PracticeEvaluationResult,
  PracticeSessionActionResponse,
  PracticeSessionPublic,
  PracticeSessionStatus,
  RequestPracticeHintRequest,
  RetentionPlanResponse,
  RetentionRevisionActionResponse,
  RetentionRevisionSessionMode,
  RetentionRevisionSessionPublic,
  RetentionRevisionSessionStatus,
  ReviewAttempt,
  ReviewFormat,
  ReviewPrompt,
  ReviewSchedule,
  ReviewScheduleStatus,
  SandboxExecutionPolicyInfo,
  SaveAssessmentResponseRequest,
  StartAdaptiveAssessmentRequest,
  StartPracticeSessionRequest,
  StartTutoringSessionRequest,
  SubmitAdaptiveAssessmentRequest,
  SubmitPracticeAnswerRequest,
  SubmitRetentionRevisionRequest,
  SubmitTutoringResponseRequest,
  TopicCoverageReport,
  TutoringSession,
  TutoringSessionActionResponse,
  TutoringSessionMutationRequest,
  TutoringSessionStatus,
  UpdateAdaptiveAssessmentLifecycleRequest,
  UpdatePracticeSessionStatusRequest,
  UpdateTutoringSessionStatusRequest,
  WorkspaceSnapshot,
} from '../../shared/types';

let tokenProvider: (() => Promise<string | null>) | null = null;

export function setAuthTokenProvider(provider: () => Promise<string | null>) {
  tokenProvider = provider;
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly errorCategory?: EnrichmentErrorCategory;
  readonly retryable?: boolean;
  readonly retryAfterMs?: number;
  constructor(
    message: string,
    status: number,
    code?: string,
    extra?: {
      errorCategory?: EnrichmentErrorCategory;
      retryable?: boolean;
      retryAfterMs?: number;
    }
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
    this.errorCategory = extra?.errorCategory;
    this.retryable = extra?.retryable;
    this.retryAfterMs = extra?.retryAfterMs;
  }
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const token = tokenProvider ? await tokenProvider().catch(() => null) : null;
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options?.headers ?? {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof data?.error === 'string'
        ? data.error
        : `Request failed with status ${res.status}`;
    const code = typeof data?.code === 'string' ? data.code : undefined;
    const errorCategory =
      typeof data?.errorCategory === 'string'
        ? (data.errorCategory as EnrichmentErrorCategory)
        : undefined;
    const retryable =
      typeof data?.retryable === 'boolean' ? data.retryable : undefined;
    const retryAfterMs =
      typeof data?.retryAfterMs === 'number' ? data.retryAfterMs : undefined;
    throw new ApiRequestError(message, res.status, code, {
      errorCategory,
      retryable,
      retryAfterMs,
    });
  }
  return data as T;
}

export const apiClient = {
  getWorkspace(): Promise<WorkspaceSnapshot> {
    return request<WorkspaceSnapshot>('/api/workspace');
  },

  updateProfile(patch: Partial<LearnerProfile>): Promise<LearnerProfile> {
    return request<LearnerProfile>('/api/profile', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  resetWorkspace(): Promise<WorkspaceSnapshot> {
    return request<WorkspaceSnapshot>('/api/workspace/reset', {
      method: 'POST',
    });
  },

  runDiagnosticTurn(
    history: { role: 'user' | 'assistant'; content: string }[]
  ): Promise<DiagnosticTurnResponse> {
    return request<DiagnosticTurnResponse>('/api/architect/diagnostic', {
      method: 'POST',
      body: JSON.stringify({ history }),
    });
  },

  generateCurriculum(payload: {
    diagnosticProfile: DiagnosticTurnResponse['collectedProfile'];
    rawGoalPrompt: string;
  }): Promise<{
    learningPath: LearningPath;
    competencies: Competency[];
    assessment: Assessment;
    assessments?: Assessment[];
    expectedCoverage?: TopicCoverageReport;
  }> {
    return request('/api/architect/curriculum', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updatePath(
    pathId: string,
    patch: Partial<LearningPath> & { approve?: boolean }
  ): Promise<LearningPath> {
    return request<LearningPath>(`/api/paths/${encodeURIComponent(pathId)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  refineCurriculumDraft(
    pathId: string,
    payload: {
      message: string;
      history?: { role: 'user' | 'assistant'; content: string }[];
      baseVersionId?: string;
      baseDraft?: {
        title?: string;
        overallObjective?: string;
        suggestedDurationWeeks?: number;
        milestones?: Milestone[];
      };
    }
  ): Promise<DraftRefineResponse> {
    return request<DraftRefineResponse>(
      `/api/architect/curriculum/${encodeURIComponent(pathId)}/refine`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  deletePath(pathId: string): Promise<{ deleted: boolean }> {
    return request(`/api/paths/${encodeURIComponent(pathId)}`, {
      method: 'DELETE',
    });
  },

  enrichLesson(payload: {
    pathId: string;
    moduleId: string;
    lessonId: string;
    mode?: 'standard' | 'simplified';
    force?: boolean;
  }): Promise<Lesson> {
    return request<Lesson>('/api/lessons/enrich', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getPathEnrichmentStatus(pathId: string): Promise<PathEnrichmentStatusResponse> {
    return request<PathEnrichmentStatusResponse>(
      `/api/paths/${encodeURIComponent(pathId)}/enrichment-status`
    );
  },

  prioritizeLessonEnrichment(
    pathId: string,
    payload: { moduleId: string; lessonId: string }
  ): Promise<{
    status: PathEnrichmentStatusResponse;
    job: LessonEnrichmentJob | null;
  }> {
    return request(
      `/api/paths/${encodeURIComponent(pathId)}/enrichment-queue/prioritize`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  retryLessonEnrichment(
    pathId: string,
    payload: { moduleId: string; lessonId: string }
  ): Promise<{
    status: PathEnrichmentStatusResponse;
    job: LessonEnrichmentJob | null;
  }> {
    return request(
      `/api/paths/${encodeURIComponent(pathId)}/enrichment-queue/retry`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  explainLesson(
    payload: AdaptiveExplanationRequest
  ): Promise<AdaptiveExplanationResponse> {
    return request<AdaptiveExplanationResponse>('/api/lessons/explain', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listTutoringSessions(params?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: TutoringSessionStatus;
  }): Promise<{ sessions: TutoringSession[] }> {
    const qs = new URLSearchParams();
    if (params?.learningPathId) qs.set('learningPathId', params.learningPathId);
    if (params?.moduleId) qs.set('moduleId', params.moduleId);
    if (params?.lessonId) qs.set('lessonId', params.lessonId);
    if (params?.competencyId) qs.set('competencyId', params.competencyId);
    if (params?.status) qs.set('status', params.status);
    const queryStr = qs.toString();
    return request<{ sessions: TutoringSession[] }>(
      `/api/tutoring/sessions${queryStr ? `?${queryStr}` : ''}`
    );
  },

  getTutoringSession(sessionId: string): Promise<{ session: TutoringSession }> {
    return request<{ session: TutoringSession }>(
      `/api/tutoring/sessions/${encodeURIComponent(sessionId)}`
    );
  },

  startTutoringSession(
    payload: StartTutoringSessionRequest
  ): Promise<TutoringSessionActionResponse> {
    return request<TutoringSessionActionResponse>('/api/tutoring/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  respondTutoringSession(
    sessionId: string,
    payload: SubmitTutoringResponseRequest
  ): Promise<TutoringSessionActionResponse> {
    return request<TutoringSessionActionResponse>(
      `/api/tutoring/sessions/${encodeURIComponent(sessionId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  requestTutoringHint(
    sessionId: string,
    payload?: TutoringSessionMutationRequest
  ): Promise<TutoringSessionActionResponse> {
    return request<TutoringSessionActionResponse>(
      `/api/tutoring/sessions/${encodeURIComponent(sessionId)}/hint`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  requestTutoringWorkedExplanation(
    sessionId: string,
    payload?: TutoringSessionMutationRequest
  ): Promise<TutoringSessionActionResponse> {
    return request<TutoringSessionActionResponse>(
      `/api/tutoring/sessions/${encodeURIComponent(sessionId)}/explain`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  startTutoringVerification(
    sessionId: string,
    payload?: TutoringSessionMutationRequest
  ): Promise<TutoringSessionActionResponse> {
    return request<TutoringSessionActionResponse>(
      `/api/tutoring/sessions/${encodeURIComponent(sessionId)}/verify`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  updateTutoringSessionStatus(
    sessionId: string,
    payload: UpdateTutoringSessionStatusRequest
  ): Promise<TutoringSessionActionResponse> {
    return request<TutoringSessionActionResponse>(
      `/api/tutoring/sessions/${encodeURIComponent(sessionId)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  // --- Phase 4.3: Adaptive Practice Engine ---

  listPracticeSessions(filter?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
    status?: PracticeSessionStatus;
    limit?: number;
  }): Promise<{ sessions: PracticeSessionPublic[] }> {
    const params = new URLSearchParams();
    if (filter?.learningPathId) params.set('learningPathId', filter.learningPathId);
    if (filter?.moduleId) params.set('moduleId', filter.moduleId);
    if (filter?.lessonId) params.set('lessonId', filter.lessonId);
    if (filter?.competencyId) params.set('competencyId', filter.competencyId);
    if (filter?.status) params.set('status', filter.status);
    if (typeof filter?.limit === 'number') params.set('limit', String(filter.limit));
    const qs = params.toString();
    return request<{ sessions: PracticeSessionPublic[] }>(
      `/api/practice/sessions${qs ? `?${qs}` : ''}`
    );
  },

  startPracticeSession(
    payload: StartPracticeSessionRequest
  ): Promise<PracticeSessionActionResponse> {
    return request<PracticeSessionActionResponse>('/api/practice/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getPracticeSession(
    sessionId: string
  ): Promise<{ session: PracticeSessionPublic }> {
    return request<{ session: PracticeSessionPublic }>(
      `/api/practice/sessions/${encodeURIComponent(sessionId)}`
    );
  },

  nextPracticeExercise(
    sessionId: string,
    payload?: NextPracticeExerciseRequest
  ): Promise<PracticeSessionActionResponse> {
    return request<PracticeSessionActionResponse>(
      `/api/practice/sessions/${encodeURIComponent(sessionId)}/next`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  submitPracticeAnswer(
    sessionId: string,
    payload: SubmitPracticeAnswerRequest
  ): Promise<PracticeSessionActionResponse> {
    return request<PracticeSessionActionResponse>(
      `/api/practice/sessions/${encodeURIComponent(sessionId)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  getPracticeAttemptFeedback(
    sessionId: string,
    attemptId: string
  ): Promise<{
    attempt: PracticeAttemptRecord;
    evaluation: PracticeEvaluationResult;
  }> {
    return request(
      `/api/practice/sessions/${encodeURIComponent(sessionId)}/attempts/${encodeURIComponent(attemptId)}/feedback`
    );
  },

  requestPracticeHint(
    sessionId: string,
    payload?: RequestPracticeHintRequest
  ): Promise<PracticeSessionActionResponse> {
    return request<PracticeSessionActionResponse>(
      `/api/practice/sessions/${encodeURIComponent(sessionId)}/hint`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  updatePracticeSessionStatus(
    sessionId: string,
    payload: UpdatePracticeSessionStatusRequest
  ): Promise<PracticeSessionActionResponse> {
    return request<PracticeSessionActionResponse>(
      `/api/practice/sessions/${encodeURIComponent(sessionId)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  toggleLessonProgress(payload: {
    learningPathId: string;
    lessonId: string;
    completed: boolean;
    timeSpentMinutes?: number;
  }): Promise<LearnerProgressRecord> {
    return request<LearnerProgressRecord>('/api/lessons/progress', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  toggleBookmark(payload: {
    learningPathId: string;
    moduleId: string;
    lessonId: string;
    lessonTitle: string;
    note?: string;
  }): Promise<{ bookmarked: boolean; bookmarks: Bookmark[] }> {
    return request('/api/bookmarks/toggle', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  generateAssessment(payload: {
    pathId: string;
    moduleId: string;
  }): Promise<Assessment> {
    return request<Assessment>('/api/assessments/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  submitAssessment(
    assessmentId: string,
    payload: {
      answers: Record<string, string | string[]>;
      assisted: boolean;
    }
  ): Promise<{ result: AssessmentResult; newGaps: KnowledgeGap[] }> {
    return request(
      `/api/assessments/${encodeURIComponent(assessmentId)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  // --- Phase 4.4: Adaptive Assessment & Mastery Verification Engine ---

  createAssessmentBlueprint(
    payload: CreateAssessmentBlueprintRequest
  ): Promise<{ blueprint: AssessmentBlueprint }> {
    return request('/api/adaptive-assessments/blueprints', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listAssessmentBlueprints(params?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<{ blueprints: AssessmentBlueprint[] }> {
    const qs = new URLSearchParams();
    if (params?.learningPathId) qs.set('learningPathId', params.learningPathId);
    if (params?.moduleId) qs.set('moduleId', params.moduleId);
    if (params?.competencyId) qs.set('competencyId', params.competencyId);
    if (params?.assessmentType) qs.set('assessmentType', params.assessmentType);
    if (typeof params?.limit === 'number') qs.set('limit', String(params.limit));
    const query = qs.toString();
    return request(
      `/api/adaptive-assessments/blueprints${query ? `?${query}` : ''}`
    );
  },

  startAdaptiveAssessment(
    payload: StartAdaptiveAssessmentRequest
  ): Promise<AdaptiveAssessmentActionResponse> {
    return request('/api/adaptive-assessments/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listAdaptiveAssessmentSessions(params?: {
    learningPathId?: string;
    moduleId?: string;
    competencyId?: string;
    status?: AdaptiveAssessmentStatus;
    assessmentType?: AdaptiveAssessmentType;
    limit?: number;
  }): Promise<{ sessions: AdaptiveAssessmentSessionPublic[] }> {
    const qs = new URLSearchParams();
    if (params?.learningPathId) qs.set('learningPathId', params.learningPathId);
    if (params?.moduleId) qs.set('moduleId', params.moduleId);
    if (params?.competencyId) qs.set('competencyId', params.competencyId);
    if (params?.status) qs.set('status', params.status);
    if (params?.assessmentType) qs.set('assessmentType', params.assessmentType);
    if (typeof params?.limit === 'number') qs.set('limit', String(params.limit));
    const query = qs.toString();
    return request(
      `/api/adaptive-assessments/sessions${query ? `?${query}` : ''}`
    );
  },

  getAdaptiveAssessmentSession(
    sessionId: string
  ): Promise<{ session: AdaptiveAssessmentSessionPublic }> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}`
    );
  },

  getNextAdaptiveAssessmentItem(sessionId: string): Promise<{
    item: AssessmentItemPublic;
    index: number;
    totalItems: number;
    allAnswered: boolean;
    response: AssessmentResponseRecord | null;
  }> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/next-item`
    );
  },

  saveAdaptiveAssessmentResponse(
    sessionId: string,
    payload: SaveAssessmentResponseRequest
  ): Promise<AdaptiveAssessmentActionResponse> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/responses`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  submitAdaptiveAssessment(
    sessionId: string,
    payload?: SubmitAdaptiveAssessmentRequest
  ): Promise<AdaptiveAssessmentActionResponse> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  getAdaptiveAssessmentStatus(sessionId: string): Promise<{
    sessionId: string;
    status: AdaptiveAssessmentStatus;
    version: number;
    answeredCount: number;
    totalItems: number;
    currentItemIndex: number;
    startedAt: string | null;
    expiresAt: string | null;
    remainingSeconds: number | null;
    isExpired: boolean;
    hasReport: boolean;
  }> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/status`
    );
  },

  getAdaptiveAssessmentResults(sessionId: string): Promise<{
    session: AdaptiveAssessmentSessionPublic;
    report: AssessmentEvaluationReport;
    itemEvaluations: AssessmentItemEvaluation[];
  }> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/results`
    );
  },

  updateAdaptiveAssessmentLifecycle(
    sessionId: string,
    payload: UpdateAdaptiveAssessmentLifecycleRequest
  ): Promise<AdaptiveAssessmentActionResponse> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/lifecycle`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  // --- Phase 4.5B: Human Review Backend ---

  getAssessmentSessionReview(sessionId: string): Promise<{
    sessionId: string;
    status: AdaptiveAssessmentStatus;
    humanReview: HumanReviewLearnerStatusSummary | null;
  }> {
    return request(
      `/api/adaptive-assessments/sessions/${encodeURIComponent(sessionId)}/review`
    );
  },

  listHumanReviews(filter?: {
    status?: HumanReviewStatus;
    learnerUserId?: string;
    learningPathId?: string;
    competencyId?: string;
    assessmentSessionId?: string;
    escalated?: boolean;
    assignedToMe?: boolean;
    limit?: number;
  }): Promise<{ reviews: HumanReviewRecord[] }> {
    const qs = new URLSearchParams();
    if (filter?.status) qs.set('status', filter.status);
    if (filter?.learnerUserId) qs.set('learnerUserId', filter.learnerUserId);
    if (filter?.learningPathId) qs.set('learningPathId', filter.learningPathId);
    if (filter?.competencyId) qs.set('competencyId', filter.competencyId);
    if (filter?.assessmentSessionId) {
      qs.set('assessmentSessionId', filter.assessmentSessionId);
    }
    if (typeof filter?.escalated === 'boolean') {
      qs.set('escalated', String(filter.escalated));
    }
    if (filter?.assignedToMe) {
      qs.set('assignedToMe', 'true');
    }
    if (typeof filter?.limit === 'number') {
      qs.set('limit', String(filter.limit));
    }
    const query = qs.toString();
    return request(`/api/adaptive-assessments/reviews${query ? `?${query}` : ''}`);
  },

  getHumanReviewDetail(reviewId: string): Promise<HumanReviewDetailResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}`
    );
  },

  getHumanReviewHistory(reviewId: string): Promise<{
    reviewId: string;
    status: HumanReviewStatus;
    decision: HumanReviewDecision | null;
    auditEvents: HumanReviewAuditEvent[];
  }> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/history`
    );
  },

  claimHumanReview(
    reviewId: string,
    payload?: { expectedVersion?: number; clientRequestId?: string }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/claim`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  startHumanReview(
    reviewId: string,
    payload?: { expectedVersion?: number; clientRequestId?: string }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/start-review`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  resolveHumanReview(
    reviewId: string,
    payload: {
      decision: HumanReviewDecision;
      rationale: string;
      itemAdjustments?: HumanReviewItemAdjustment[];
      resubmissionInstructions?: string;
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/resolve`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  requestHumanReviewResubmission(
    reviewId: string,
    payload: {
      rationale: string;
      resubmissionInstructions?: string;
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/request-resubmission`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  escalateHumanReview(
    reviewId: string,
    payload: {
      rationale: string;
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/escalate`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  dismissHumanReview(
    reviewId: string,
    payload: {
      rationale: string;
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/dismiss`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  cancelHumanReview(
    reviewId: string,
    payload: {
      rationale: string;
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<HumanReviewActionResponse> {
    return request(
      `/api/adaptive-assessments/reviews/${encodeURIComponent(reviewId)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  resolveGap(gapId: string, resolved: boolean): Promise<KnowledgeGap[]> {
    return request<KnowledgeGap[]>(
      `/api/gaps/${encodeURIComponent(gapId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ resolved }),
      }
    );
  },

  // --- Stage 3: Spaced Repetition & Retention ---

  getReviews(): Promise<{
    schedules: (ReviewSchedule & { dueStatus: ReviewScheduleStatus })[];
    attempts: ReviewAttempt[];
    dueCount: number;
    overdueCount: number;
  }> {
    return request('/api/reviews');
  },

  generateReviewPrompt(
    scheduleId: string,
    format?: ReviewFormat
  ): Promise<ReviewPrompt> {
    return request(
      `/api/reviews/${encodeURIComponent(scheduleId)}/prompt`,
      {
        method: 'POST',
        body: JSON.stringify({ format }),
      }
    );
  },

  submitReviewAttempt(
    scheduleId: string,
    payload: {
      format: ReviewFormat;
      prompt: string;
      expectedCriteria: string[];
      rubric: string;
      learnerAnswer: string;
      assisted: boolean;
    }
  ): Promise<{
    schedule: ReviewSchedule;
    attempt: ReviewAttempt;
    competency: Competency;
    evidence: CompetencyEvidence;
    gapCreated?: KnowledgeGap;
  }> {
    return request(
      `/api/reviews/${encodeURIComponent(scheduleId)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  // --- Phase 4.6: Long-Term Retention & Adaptive Reassessment ---

  getRetentionPlan(learningPathId?: string): Promise<RetentionPlanResponse> {
    const qs = new URLSearchParams();
    if (learningPathId) qs.set('learningPathId', learningPathId);
    const query = qs.toString();
    return request<RetentionPlanResponse>(
      `/api/retention/plan${query ? `?${query}` : ''}`
    );
  },

  createRetentionRevisionSession(
    payload: CreateRetentionRevisionSessionRequest
  ): Promise<RetentionRevisionActionResponse> {
    return request<RetentionRevisionActionResponse>('/api/retention/sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  listRetentionRevisionSessions(filter?: {
    learningPathId?: string;
    workflowMode?: RetentionRevisionSessionMode;
    status?: RetentionRevisionSessionStatus;
    limit?: number;
  }): Promise<{ sessions: RetentionRevisionSessionPublic[] }> {
    const qs = new URLSearchParams();
    if (filter?.learningPathId) qs.set('learningPathId', filter.learningPathId);
    if (filter?.workflowMode) qs.set('workflowMode', filter.workflowMode);
    if (filter?.status) qs.set('status', filter.status);
    if (typeof filter?.limit === 'number') {
      qs.set('limit', String(filter.limit));
    }
    const query = qs.toString();
    return request<{ sessions: RetentionRevisionSessionPublic[] }>(
      `/api/retention/sessions${query ? `?${query}` : ''}`
    );
  },

  getRetentionRevisionSession(
    sessionId: string
  ): Promise<RetentionRevisionActionResponse> {
    return request<RetentionRevisionActionResponse>(
      `/api/retention/sessions/${encodeURIComponent(sessionId)}`
    );
  },

  requestRetentionRevisionHint(
    sessionId: string,
    payload?: {
      slotIndex?: number;
      requestWorkedSolution?: boolean;
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<RetentionRevisionActionResponse> {
    return request<RetentionRevisionActionResponse>(
      `/api/retention/sessions/${encodeURIComponent(sessionId)}/hint`,
      {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      }
    );
  },

  submitRetentionRevisionAttempt(
    sessionId: string,
    payload: SubmitRetentionRevisionRequest
  ): Promise<RetentionRevisionActionResponse> {
    return request<RetentionRevisionActionResponse>(
      `/api/retention/sessions/${encodeURIComponent(sessionId)}/submit`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  updateRetentionRevisionSessionStatus(
    sessionId: string,
    payload: {
      action: 'complete' | 'abandon' | 'resume';
      expectedVersion?: number;
      clientRequestId?: string;
    }
  ): Promise<RetentionRevisionActionResponse> {
    return request<RetentionRevisionActionResponse>(
      `/api/retention/sessions/${encodeURIComponent(sessionId)}/status`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  // --- Stage 5: Practical Sandboxed Coding Labs ---

  getGamification(): Promise<import('../../shared/types').GamificationSummaryResponse> {
    return request('/api/gamification');
  },

  getLabExercises(): Promise<{
    exercises: LabExercise[];
    runtimes: Record<LabLanguage, boolean>;
    recentSubmissions: LabSubmission[];
  }> {
    return request('/api/labs/exercises');
  },

  getLabRuntimes(): Promise<{
    runtimes: Record<LabLanguage, boolean>;
    runtimeCapabilities: Record<LabLanguage, LabRuntimeCapability>;
    sandboxCapabilities: {
      productionMultiTenantIsolated: boolean;
      recommendedProductionBackend: string;
      unavailableReason?: string;
    };
    sandboxPolicy?: SandboxExecutionPolicyInfo;
  }> {
    return request('/api/labs/runtimes');
  },

  quickRunCode(payload: {
    language: LabLanguage;
    code: string;
    entryFileName?: string;
    executionId?: string;
    practiceSessionId?: string;
    fixtures?: ExecutionTestFixture[];
  }): Promise<CodeExecutionResult & { unavailableReason?: string }> {
    return request('/api/labs/quick-run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  runLabSubmission(payload: {
    exerciseId: string;
    exerciseTitle: string;
    language: LabLanguage;
    files: LabFile[];
    learningPathId?: string;
    competencyId?: string;
    assisted?: boolean;
  }): Promise<{
    submission: LabSubmission;
    evidence?: CompetencyEvidence;
    competency?: Competency;
  }> {
    return request('/api/labs/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  requestLabAdvisoryReview(submissionId: string): Promise<{
    submission: LabSubmission;
    advisoryReview: string;
  }> {
    return request(
      `/api/labs/${encodeURIComponent(submissionId)}/review`,
      {
        method: 'POST',
      }
    );
  },

  requestLabHint(payload: {
    exerciseId: string;
    language: LabLanguage;
    files: LabFile[];
    hintLevel: LabHintLevel;
    previousHints?: string[];
    failedTestNames?: string[];
    latestErrorOutput?: string;
    learnerQuestion?: string;
  }): Promise<{ hint: LabHintResponse }> {
    return request<{ hint: LabHintResponse }>('/api/labs/hint', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  sendMentorMessage(payload: {
    conversationId?: string;
    contextType?: AIConversation['contextType'];
    mode: MentorMode;
    message: string;
    codeOrArtifact?: string;
    errorOutput?: string;
    useDocSearch?: boolean;
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
  }): Promise<{
    conversation: AIConversation;
    reply: string;
    citations: { title: string; uri: string }[];
    toolActions: string[];
    loggedGap?: {
      topic: string;
      description: string;
      severity: 'low' | 'medium' | 'high';
      recommendedAction: string;
    };
  }> {
    return request('/api/mentor/chat', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  searchDocs(payload: {
    subject: string;
    query: string;
  }): Promise<{
    summary: string;
    citations: { title: string; uri: string }[];
  }> {
    return request('/api/docs/search', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  getOrchestratorPlan(params?: {
    learningPathId?: string;
    moduleId?: string;
    lessonId?: string;
    competencyId?: string;
  }): Promise<{ plan: LearnerOrchestrationPlan }> {
    const qs = new URLSearchParams();
    if (params?.learningPathId) qs.set('learningPathId', params.learningPathId);
    if (params?.moduleId) qs.set('moduleId', params.moduleId);
    if (params?.lessonId) qs.set('lessonId', params.lessonId);
    if (params?.competencyId) qs.set('competencyId', params.competencyId);
    const query = qs.toString();
    return request<{ plan: LearnerOrchestrationPlan }>(
      `/api/orchestrator/recommendation${query ? `?${query}` : ''}`
    );
  },

  getAIProviders(): Promise<AIProvidersOverviewResponse> {
    return request<AIProvidersOverviewResponse>('/api/ai/providers');
  },

  createAIProvider(payload: {
    provider: AIProviderType;
    label: string;
    model: string;
    apiKey?: string;
    baseUrl?: string;
    isActive?: boolean;
  }): Promise<{ config: AIProviderConfigPublic }> {
    return request<{ config: AIProviderConfigPublic }>('/api/ai/providers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  updateAIProvider(
    configId: string,
    payload: {
      label?: string;
      model?: string;
      apiKey?: string;
      baseUrl?: string | null;
      isActive?: boolean;
    }
  ): Promise<{ config: AIProviderConfigPublic }> {
    return request<{ config: AIProviderConfigPublic }>(
      `/api/ai/providers/${encodeURIComponent(configId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },

  activateAIProvider(
    configId: string
  ): Promise<{ config: AIProviderConfigPublic }> {
    return request<{ config: AIProviderConfigPublic }>(
      `/api/ai/providers/${encodeURIComponent(configId)}/activate`,
      {
        method: 'POST',
      }
    );
  },

  deleteAIProvider(configId: string): Promise<{ deleted: boolean }> {
    return request<{ deleted: boolean }>(
      `/api/ai/providers/${encodeURIComponent(configId)}`,
      {
        method: 'DELETE',
      }
    );
  },

  testAIProviderConnection(payload: {
    configId?: string;
    provider?: AIProviderType;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
  }): Promise<{ result: AIConnectionTestResult }> {
    return request<{ result: AIConnectionTestResult }>('/api/ai/providers/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  fetchAIProviderModels(payload: {
    configId?: string;
    provider?: AIProviderType;
    apiKey?: string;
    baseUrl?: string;
  }): Promise<{
    models: { id: string; label: string }[];
    source: 'live_endpoint';
  }> {
    return request('/api/ai/providers/models', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- Phase 5.0: AI Usage, Cost Tracking & Resource Guardrails ---

  getAIUsage(): Promise<AIUsageDashboardResponse> {
    return request<AIUsageDashboardResponse>('/api/ai/usage');
  },

  updateAIUsageQuota(
    patch: Partial<
      Omit<import('../../shared/types').PersonalByokSafetyLimits, 'updatedAt'>
    >
  ): Promise<{
    quota: AIUsageQuotaConfig;
    personalByokLimits?: import('../../shared/types').PersonalByokSafetyLimits;
    platformLimits?: import('../../shared/types').PlatformAIUsageLimits;
    effectiveLimits?: {
      platform: import('../../shared/types').EffectiveAIUsageLimits;
      byok: import('../../shared/types').EffectiveAIUsageLimits;
    };
  }> {
    return request('/api/ai/usage/quota', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  // --- Phase 5.1: Provider-Aware Model Routing & Capability Management ---

  getAIModelRouting(): Promise<AIModelRoutingOverviewResponse> {
    return request<AIModelRoutingOverviewResponse>('/api/ai/routing');
  },

  updateAIModelRouting(payload: {
    defaultTarget?: AIModelRouteTarget | null;
    taskOverrides?: Partial<Record<AITaskRouteKey, AIModelRouteTarget | null>>;
    fallbackChain?: Partial<AIFallbackChainConfig> | null;
  }): Promise<AIModelRoutingOverviewResponse> {
    return request<AIModelRoutingOverviewResponse>('/api/ai/routing', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  resetAIModelTaskOverride(
    task: AITaskRouteKey
  ): Promise<AIModelRoutingOverviewResponse> {
    return request<AIModelRoutingOverviewResponse>(
      `/api/ai/routing/overrides/${encodeURIComponent(task)}`,
      { method: 'DELETE' }
    );
  },

  testAIModelRoute(payload: {
    task: AITaskRouteKey;
    configId?: string;
    model?: string;
  }): Promise<{
    result: AIConnectionTestResult;
    compatibility: AIModelCompatibilityResult;
  }> {
    return request('/api/ai/routing/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- Phase 5.2: Cross-Provider AI Quality Evaluation & Benchmarking ---

  getAIBenchmarks(
    mode?: AIBenchmarkExecutionMode
  ): Promise<AIBenchmarkDashboardResponse> {
    const q = mode ? `?mode=${encodeURIComponent(mode)}` : '';
    return request<AIBenchmarkDashboardResponse>(`/api/ai/benchmarks${q}`);
  },

  estimateAIBenchmark(payload: {
    targets: { configId: string; model?: string }[];
    caseIds?: string[];
    domains?: AIBenchmarkDomain[];
    tasks?: AIBenchmarkTask[];
    adversarialOnly?: boolean;
    limit?: number;
    repetitions?: number;
    judgeTarget?: { configId: string; model?: string } | null;
    judgeTargets?: { configId: string; model?: string }[];
  }): Promise<{ estimate: AIBenchmarkPreRunEstimate }> {
    return request('/api/ai/benchmarks/estimate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  runAIBenchmark(payload: {
    targets: { configId: string; model?: string }[];
    caseIds?: string[];
    domains?: AIBenchmarkDomain[];
    tasks?: AIBenchmarkTask[];
    adversarialOnly?: boolean;
    limit?: number;
    repetitions?: number;
    executionMode?: AIBenchmarkExecutionMode;
    confirmLiveExecution?: boolean;
    judgeTarget?: { configId: string; model?: string } | null;
    judgeTargets?: { configId: string; model?: string }[];
  }): Promise<{
    run: AIBenchmarkRun;
    dashboard: AIBenchmarkDashboardResponse;
  }> {
    return request('/api/ai/benchmarks/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // --- Phase 5.4: Dataset Audit, Expert Review, Human Scoring & Live Pilot ---

  getAIBenchmarkAudit(): Promise<{ audit: AIBenchmarkDatasetAuditReport }> {
    return request('/api/ai/benchmarks/audit');
  },

  getAIBenchmarkReviews(): Promise<{
    caseReviews: AIBenchmarkCaseReviewRecord[];
    humanScores: AIBenchmarkHumanScoreRecord[];
    reliability: AIHumanVsAiReliabilityReport;
  }> {
    return request('/api/ai/benchmarks/reviews');
  },

  reviewAIBenchmarkCase(
    caseId: string,
    payload: {
      decision: AIBenchmarkCaseReviewDecision;
      approveReferenceAnswer: boolean;
      rationale: string;
      disagreements?: string | null;
      updatedKeyPoints?: string[];
      updatedAlternatives?: string[];
    }
  ): Promise<{
    review: AIBenchmarkCaseReviewRecord;
    updatedCase: AIBenchmarkCase;
    audit: AIBenchmarkDatasetAuditReport;
  }> {
    return request(`/api/ai/benchmarks/cases/${encodeURIComponent(caseId)}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  submitAIBenchmarkHumanScore(
    runId: string,
    payload: {
      caseId: string;
      provider: AIProviderType;
      model: string;
      repetitionIndex?: number;
      overallScore: number;
      rubricDimensionScores?: { dimension: string; score: number; notes: string }[];
      rationale: string;
      disagreementFlag?: boolean;
    }
  ): Promise<{
    humanScore: AIBenchmarkHumanScoreRecord;
    reliability: AIHumanVsAiReliabilityReport;
  }> {
    return request(
      `/api/ai/benchmarks/runs/${encodeURIComponent(runId)}/human-score`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },

  runAIBenchmarkPilot(payload: {
    caseIds?: string[];
    domains?: AIBenchmarkDomain[];
    limit?: number;
    repetitions?: number;
    curatedOnly?: boolean;
    executionMode?: AIBenchmarkExecutionMode;
    confirmLiveExecution?: boolean;
    judgeTarget?: { configId: string; model?: string } | null;
  }): Promise<AIBenchmarkPilotResponse> {
    return request('/api/ai/benchmarks/pilot', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
};
