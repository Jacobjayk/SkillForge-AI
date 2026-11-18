import type {
  AIConversation,
  Assessment,
  AssessmentResult,
  Bookmark,
  Competency,
  CompetencyEvidence,
  DiagnosticTurnResponse,
  KnowledgeGap,
  LabExercise,
  LabFile,
  LabLanguage,
  LabSubmission,
  LearnerProfile,
  LearnerProgressRecord,
  LearningPath,
  Lesson,
  MentorMode,
  ReviewAttempt,
  ReviewFormat,
  ReviewPrompt,
  ReviewSchedule,
  ReviewScheduleStatus,
  TopicCoverageReport,
  WorkspaceSnapshot,
} from '../../shared/types';

let tokenProvider: (() => Promise<string | null>) | null = null;

export function setAuthTokenProvider(provider: () => Promise<string | null>) {
  tokenProvider = provider;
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
    throw new Error(message);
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

  deletePath(pathId: string): Promise<{ deleted: boolean }> {
    return request(`/api/paths/${encodeURIComponent(pathId)}`, {
      method: 'DELETE',
    });
  },

  enrichLesson(payload: {
    pathId: string;
    moduleId: string;
    lessonId: string;
  }): Promise<Lesson> {
    return request<Lesson>('/api/lessons/enrich', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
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

  // --- Stage 5: Practical Sandboxed Coding Labs ---

  getLabExercises(): Promise<{
    exercises: LabExercise[];
    runtimes: Record<LabLanguage, boolean>;
    recentSubmissions: LabSubmission[];
  }> {
    return request('/api/labs/exercises');
  },

  runLabSubmission(payload: {
    exerciseId: string;
    exerciseTitle: string;
    language: LabLanguage;
    files: LabFile[];
    learningPathId?: string;
    competencyId?: string;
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
};
