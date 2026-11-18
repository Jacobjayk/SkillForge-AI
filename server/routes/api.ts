import { Router, type NextFunction, type Request, type Response } from 'express';
import type {
  DiagnosticTurnResponse,
  LabFile,
  LabLanguage,
  LearningPath,
  MentorMode,
  ReviewFormat,
} from '../../shared/types';
import { classifyScheduleStatus } from '../../src/utils/retention';
import { GeminiServiceError } from '../ai/client';
import {
  evaluateAssessmentSubmission,
  generateModuleAssessment,
} from '../ai/services/assessmentService';
import { generateStructuredCurriculum } from '../ai/services/curriculumService';
import { runDiagnosticTurn } from '../ai/services/diagnosticService';
import { enrichLessonContent } from '../ai/services/lessonService';
import { runMentorTurn, searchDocumentation } from '../ai/services/mentorService';
import {
  evaluateRetentionAttempt,
  generateRetentionPrompt,
} from '../ai/services/retentionService';
import { getRepositoryForRequest } from '../data/repositoryFactory';
import {
  detectAvailableRuntimes,
  detectRuntimeCapabilities,
  findExerciseById,
  getPublicLabExercises,
} from '../labs/exercises';
import {
  detectContainerCapabilities,
  executeLabInSandbox,
} from '../labs/sandboxRunner';
import {
  createAuthMiddleware,
  isProductionEnvironment,
  shouldRequireAuthentication,
  type AuthMiddlewareOptions,
} from '../middleware/auth';

function hasCrossTenantSpoof(req: Request): boolean {
  const claimedUserId =
    (req.body && typeof req.body === 'object' && 'userId' in req.body
      ? String(req.body.userId)
      : undefined) ??
    (typeof req.query.userId === 'string' ? req.query.userId : undefined) ??
    (typeof req.params?.userId === 'string' ? req.params.userId : undefined);

  return Boolean(claimedUserId && req.learner && claimedUserId !== req.learner.uid);
}

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function createApiRouter(options?: AuthMiddlewareOptions): Router {
  const apiRouter = Router();

  apiRouter.get('/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'skillforge-api',
      environment: isProductionEnvironment() ? 'production' : process.env.NODE_ENV || 'development',
      authRequired: shouldRequireAuthentication(),
      geminiConfigured: Boolean(
        process.env.GEMINI_API_KEY &&
          process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
      ),
      labRuntimes: detectAvailableRuntimes(),
      labRuntimeCapabilities: detectRuntimeCapabilities(),
      sandboxCapabilities: detectContainerCapabilities(),
    });
  });

  apiRouter.use(createAuthMiddleware(options));

  apiRouter.use((req, res, next) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Forbidden: cross-user workspace access is denied.',
      });
      return;
    }
    next();
  });

apiRouter.get(
  '/workspace',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();
    res.json(snapshot);
  })
);

apiRouter.patch(
  '/profile',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { experienceLevel, primaryRole, weeklyHoursAvailable, preferredApproach } =
      req.body ?? {};
    const updated = await repo.updateProfile({
      ...(experienceLevel ? { experienceLevel } : {}),
      ...(primaryRole ? { primaryRole } : {}),
      ...(typeof weeklyHoursAvailable === 'number'
        ? { weeklyHoursAvailable: Math.max(1, Math.min(60, weeklyHoursAvailable)) }
        : {}),
      ...(preferredApproach ? { preferredApproach } : {}),
    });
    res.json(updated);
  })
);

apiRouter.post(
  '/workspace/reset',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.resetToSeed();
    res.json(snapshot);
  })
);

apiRouter.post(
  '/architect/diagnostic',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { history } = req.body ?? {};
    if (!Array.isArray(history) || history.length === 0) {
      res.status(400).json({ error: 'Diagnostic history is required.' });
      return;
    }
    const snapshot = await repo.getSnapshot();
    const turn = await runDiagnosticTurn({
      history,
      learnerProfile: snapshot.profile,
    });
    res.json(turn);
  })
);

apiRouter.post(
  '/architect/curriculum',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { diagnosticProfile, rawGoalPrompt } = req.body as {
      diagnosticProfile?: DiagnosticTurnResponse['collectedProfile'];
      rawGoalPrompt?: string;
    };

    if (!diagnosticProfile || !rawGoalPrompt?.trim()) {
      res
        .status(400)
        .json({ error: 'Diagnostic profile and goal prompt are required.' });
      return;
    }

    const snapshot = await repo.getSnapshot();
    const generated = await generateStructuredCurriculum({
      userId: snapshot.user.id,
      diagnosticProfile,
      rawGoalPrompt: rawGoalPrompt.trim(),
    });

    await repo.createGoal(generated.goal);
    await repo.saveLearningPath(
      generated.learningPath,
      generated.competencies,
      generated.assessments
    );

    res.status(201).json({
      learningPath: generated.learningPath,
      competencies: generated.competencies,
      assessment: generated.starterAssessment,
      assessments: generated.assessments,
      expectedCoverage: generated.learningPath.expectedCoverage,
    });
  })
);

apiRouter.put(
  '/paths/:pathId',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { pathId } = req.params;
    const patch = req.body as Partial<LearningPath> & { approve?: boolean };
    const snap = await repo.getSnapshot();
    if (!snap.learningPaths.some((p) => p.id === pathId)) {
      res.status(404).json({ error: 'Learning path not found for active learner.' });
      return;
    }

    const updated = await repo.updateLearningPath(pathId, (existing) => {
      const next: LearningPath = {
        ...existing,
        ...(patch.title ? { title: patch.title } : {}),
        ...(patch.overallObjective ? { overallObjective: patch.overallObjective } : {}),
        ...(patch.milestones ? { milestones: patch.milestones } : {}),
        ...(patch.status ? { status: patch.status } : {}),
      };
      if (patch.approve) {
        next.status = 'active';
        next.approvedAt = existing.approvedAt ?? new Date().toISOString();
      }
      return next;
    });

    res.json(updated);
  })
);

apiRouter.delete(
  '/paths/:pathId',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const snap = await repo.getSnapshot();
    if (!snap.learningPaths.some((p) => p.id === req.params.pathId)) {
      res.status(404).json({ error: 'Learning path not found for active learner.' });
      return;
    }
    await repo.deleteLearningPath(req.params.pathId);
    res.json({ deleted: true });
  })
);

apiRouter.post(
  '/lessons/enrich',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { pathId, moduleId, lessonId } = req.body ?? {};
    if (!pathId || !moduleId || !lessonId) {
      res.status(400).json({ error: 'pathId, moduleId, and lessonId are required.' });
      return;
    }
    const snapshot = await repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === pathId);
    const mod = pathObj?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === moduleId);
    const lesson = mod?.lessons.find((l) => l.id === lessonId);

    if (!pathObj || !mod || !lesson) {
      res.status(404).json({ error: 'Lesson not found.' });
      return;
    }

    const orderedLessons = pathObj.milestones
      .flatMap((m) => m.modules)
      .flatMap((m) => m.lessons);
    const currentIdx = orderedLessons.findIndex((l) => l.id === lessonId);
    const previousLessonTitles =
      currentIdx > 0
        ? orderedLessons.slice(Math.max(0, currentIdx - 3), currentIdx).map((l) => l.title)
        : [];
    const openKnowledgeGaps = snapshot.knowledgeGaps
      .filter((g) => !g.resolved && g.learningPathId === pathId)
      .map((g) => g.topic);

    const enriched = await enrichLessonContent({
      learningPath: pathObj,
      module: mod,
      lesson,
      previousLessonTitles,
      openKnowledgeGaps,
    });
    await repo.saveGeneratedLesson(pathId, moduleId, lessonId, enriched);
    res.json(enriched);
  })
);

apiRouter.post(
  '/lessons/progress',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { learningPathId, lessonId, completed, timeSpentMinutes } =
      req.body ?? {};
    if (!learningPathId || !lessonId || typeof completed !== 'boolean') {
      res
        .status(400)
        .json({ error: 'learningPathId, lessonId, and completed boolean are required.' });
      return;
    }
    const snap = await repo.getSnapshot();
    if (!snap.learningPaths.some((p) => p.id === learningPathId)) {
      res.status(404).json({ error: 'Learning path not found for active learner.' });
      return;
    }
    const record = await repo.toggleLessonComplete(
      learningPathId,
      lessonId,
      completed,
      timeSpentMinutes
    );
    res.json(record);
  })
);

apiRouter.post(
  '/bookmarks/toggle',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { learningPathId, moduleId, lessonId, lessonTitle, note } =
      req.body ?? {};
    if (!learningPathId || !moduleId || !lessonId || !lessonTitle) {
      res.status(400).json({ error: 'Lesson metadata is required.' });
      return;
    }
    const snap = await repo.getSnapshot();
    if (!snap.learningPaths.some((p) => p.id === learningPathId)) {
      res.status(404).json({ error: 'Learning path not found for active learner.' });
      return;
    }
    const result = await repo.toggleBookmark({
      learningPathId,
      moduleId,
      lessonId,
      lessonTitle,
      note,
    });
    res.json(result);
  })
);

apiRouter.post(
  '/assessments/generate',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { pathId, moduleId } = req.body ?? {};
    if (!pathId || !moduleId) {
      res.status(400).json({ error: 'pathId and moduleId are required.' });
      return;
    }
    const snapshot = await repo.getSnapshot();
    const pathObj = snapshot.learningPaths.find((p) => p.id === pathId);
    const mod = pathObj?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === moduleId);
    if (!pathObj || !mod) {
      res.status(404).json({ error: 'Module not found.' });
      return;
    }

    const assessment = await generateModuleAssessment({
      learningPath: pathObj,
      module: mod,
      competencies: snapshot.competencies.filter((c) => c.learningPathId === pathId),
    });
    await repo.saveAssessment(assessment);
    res.status(201).json(assessment);
  })
);

apiRouter.post(
  '/assessments/:assessmentId/submit',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { assessmentId } = req.params;
    const { answers, assisted } = req.body ?? {};
    if (!answers || typeof answers !== 'object') {
      res.status(400).json({ error: 'answers object is required.' });
      return;
    }
    const snapshot = await repo.getSnapshot();
    const assessment = snapshot.assessments.find((a) => a.id === assessmentId);
    if (!assessment) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }

    const { result, newGaps } = await evaluateAssessmentSubmission({
      userId: snapshot.user.id,
      assessment,
      answers,
      assisted: Boolean(assisted),
    });

    await repo.recordAssessmentResult(result, newGaps);
    res.json({ result, newGaps });
  })
);

apiRouter.patch(
  '/gaps/:gapId',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { resolved } = req.body ?? {};
    const snap = await repo.getSnapshot();
    if (!snap.knowledgeGaps.some((g) => g.id === req.params.gapId)) {
      res.status(404).json({ error: 'Knowledge gap not found for active learner.' });
      return;
    }
    const gaps = await repo.resolveKnowledgeGap(
      req.params.gapId,
      Boolean(resolved)
    );
    res.json(gaps);
  })
);

// --- Stage 3: Spaced Repetition & Retention Routes ---

apiRouter.get(
  '/reviews',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const schedules = await repo.ensureReviewSchedules();
    const snapshot = await repo.getSnapshot();
    const nowIso = new Date().toISOString();
    const enriched = schedules.map((s) => ({
      ...s,
      dueStatus: classifyScheduleStatus(s, nowIso),
    }));
    res.json({
      schedules: enriched,
      attempts: snapshot.reviewAttempts,
      dueCount: enriched.filter((s) => s.dueStatus !== 'scheduled').length,
      overdueCount: enriched.filter((s) => s.dueStatus === 'overdue').length,
    });
  })
);

apiRouter.post(
  '/reviews/:scheduleId/prompt',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { scheduleId } = req.params;
    const requestedFormat = req.body?.format as ReviewFormat | undefined;

    await repo.ensureReviewSchedules();
    const snapshot = await repo.getSnapshot();
    const schedule = snapshot.reviewSchedules.find((s) => s.id === scheduleId);
    if (!schedule) {
      res.status(404).json({ error: 'Review schedule not found.' });
      return;
    }
    const competency = snapshot.competencies.find(
      (c) => c.id === schedule.competencyId
    );
    if (!competency) {
      res.status(404).json({ error: 'Target competency not found.' });
      return;
    }
    const learningPath = snapshot.learningPaths.find(
      (p) => p.id === schedule.learningPathId
    );
    const recentPrompts = snapshot.reviewAttempts
      .filter((a) => a.scheduleId === scheduleId)
      .slice(0, 3)
      .map((a) => a.prompt);

    const reviewPrompt = await generateRetentionPrompt({
      schedule,
      competency,
      learningPath,
      format: requestedFormat,
      recentPrompts,
    });

    res.json(reviewPrompt);
  })
);

apiRouter.post(
  '/reviews/:scheduleId/submit',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { scheduleId } = req.params;
    const {
      format,
      prompt,
      expectedCriteria,
      rubric,
      learnerAnswer,
      assisted,
    } = req.body ?? {};

    if (!prompt || typeof learnerAnswer !== 'string') {
      res
        .status(400)
        .json({ error: 'prompt and learnerAnswer are required.' });
      return;
    }

    const snapshot = await repo.getSnapshot();
    const schedule = snapshot.reviewSchedules.find((s) => s.id === scheduleId);
    if (!schedule) {
      res.status(404).json({ error: 'Review schedule not found.' });
      return;
    }
    const competency = snapshot.competencies.find(
      (c) => c.id === schedule.competencyId
    );
    if (!competency) {
      res.status(404).json({ error: 'Target competency not found.' });
      return;
    }

    const validFormat: ReviewFormat =
      format === 'applied_scenario' ? 'applied_scenario' : 'quick_recall';

    const grade = await evaluateRetentionAttempt({
      competency,
      format: validFormat,
      prompt: String(prompt),
      expectedCriteria: Array.isArray(expectedCriteria)
        ? expectedCriteria.map(String)
        : [`Explain core invariant for ${competency.title}`],
      rubric:
        typeof rubric === 'string' && rubric.trim()
          ? rubric
          : 'Grade strictly on technical accuracy, invariants, and trade-offs.',
      learnerAnswer,
    });

    const recorded = await repo.recordRetentionReview({
      scheduleId,
      format: validFormat,
      prompt: String(prompt),
      learnerAnswer,
      scorePercent: grade.scorePercent,
      passed: grade.passed,
      assisted: Boolean(assisted),
      feedback: grade.feedback,
      criteriaMet: grade.criteriaMet,
      criteriaMissed: grade.criteriaMissed,
      dimensions: {
        conceptual_understanding: grade.conceptualScore,
        knowledge_retention: grade.retentionScore,
        transfer_unfamiliar: grade.transferScore,
        explanation_reasoning: grade.reasoningScore,
      },
    });

    res.json(recorded);
  })
);

// --- Stage 5: Practical Sandboxed Coding Labs Routes ---

apiRouter.get(
  '/labs/exercises',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();
    const exercises = getPublicLabExercises().map((ex) => {
      if (!ex.competencyCode) return ex;
      const compMatch = snapshot.competencies.find(
        (c) => c.code === ex.competencyCode
      );
      return compMatch
        ? {
            ...ex,
            competencyId: compMatch.id,
            learningPathId: compMatch.learningPathId,
          }
        : ex;
    });

    res.json({
      exercises,
      runtimes: detectAvailableRuntimes(),
      runtimeCapabilities: detectRuntimeCapabilities(),
      sandboxCapabilities: detectContainerCapabilities(),
      recentSubmissions: snapshot.labSubmissions.slice(0, 12),
    });
  })
);

apiRouter.post(
  '/labs/run',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const {
      exerciseId,
      exerciseTitle,
      language,
      files,
      learningPathId,
      competencyId,
    } = (req.body ?? {}) as {
      exerciseId?: string;
      exerciseTitle?: string;
      language?: LabLanguage;
      files?: LabFile[];
      learningPathId?: string;
      competencyId?: string;
    };

    const validLanguages: LabLanguage[] = [
      'javascript',
      'typescript',
      'python',
      'go',
      'csharp',
    ];
    if (!language || !validLanguages.includes(language)) {
      res.status(400).json({ error: 'Valid lab language is required.' });
      return;
    }
    if (!Array.isArray(files) || files.length === 0) {
      res.status(400).json({ error: 'At least one lab file is required.' });
      return;
    }

    const snapshot = await repo.getSnapshot();
    if (
      learningPathId &&
      !snapshot.learningPaths.some((p) => p.id === learningPathId)
    ) {
      res.status(404).json({ error: 'Learning path not found for active learner.' });
      return;
    }
    if (
      competencyId &&
      !snapshot.competencies.some((c) => c.id === competencyId)
    ) {
      res.status(404).json({ error: 'Competency not found for active learner.' });
      return;
    }

    const exMeta = exerciseId ? findExerciseById(exerciseId) : undefined;
    const submissionId = `labsub-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    const executionResult = await executeLabInSandbox({
      submissionId,
      exerciseId: exerciseId || 'custom-lab',
      language,
      files,
    });

    let resolvedCompId = competencyId;
    let resolvedPathId = learningPathId;
    if (!resolvedCompId && exMeta?.competencyCode) {
      const matched = snapshot.competencies.find(
        (c) => c.code === exMeta.competencyCode
      );
      if (matched) {
        resolvedCompId = matched.id;
        resolvedPathId = resolvedPathId ?? matched.learningPathId;
      }
    }

    const recorded = await repo.recordLabSubmission({
      exerciseId: exerciseId || 'custom-lab',
      exerciseTitle: exerciseTitle || exMeta?.title || 'Practical Lab Exercise',
      learningPathId: resolvedPathId,
      competencyId: resolvedCompId,
      language,
      files,
      executionResult,
    });

    res.json(recorded);
  })
);

apiRouter.post(
  '/labs/:submissionId/review',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const { submissionId } = req.params;
    const snapshot = await repo.getSnapshot();
    const submission = snapshot.labSubmissions.find(
      (s) => s.id === submissionId
    );
    if (!submission) {
      res.status(404).json({ error: 'Lab submission not found.' });
      return;
    }

    const codeBundle = submission.files
      .map((f) => `// File: ${f.name}\n${f.content}`)
      .join('\n\n');
    const mentorResp = await runMentorTurn({
      mode: 'review',
      message: `Provide advisory engineering code review for "${submission.exerciseTitle}" (${submission.language}). Note: Deterministic sandbox tests reported ${submission.executionResult.passedTests}/${submission.executionResult.totalTests} passed (${submission.executionResult.status}). Focus on algorithmic edge cases, maintainability, and concurrency/resource safety without overwriting deterministic test status.`,
      codeOrArtifact: codeBundle,
      errorOutput: submission.executionResult.stderr || undefined,
      useDocSearch: false,
      context: {
        competencies: snapshot.competencies.filter(
          (c) =>
            !submission.learningPathId ||
            c.learningPathId === submission.learningPathId
        ),
        knowledgeGaps: snapshot.knowledgeGaps.filter(
          (g) => !g.resolved
        ),
      },
      history: [],
    });

    const updated = await repo.attachLabAdvisoryReview(
      submissionId,
      mentorResp.reply
    );
    res.json({ submission: updated, advisoryReview: mentorResp.reply });
  })
);

// --- Stage 4: Reference Chunks (RAG / pgvector-ready) ---

apiRouter.get(
  '/reference-chunks',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const technology =
      typeof req.query.technology === 'string' ? req.query.technology : undefined;
    const subject =
      typeof req.query.subject === 'string' ? req.query.subject : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const allowKeywordFallback =
      req.query.allowKeywordFallback === 'true' ? true : undefined;
    const chunks = await repo.searchReferenceChunks({
      technology,
      subject,
      query: q,
      allowKeywordFallback,
      limit: 10,
    });
    res.json({ chunks });
  })
);

apiRouter.post(
  '/reference-chunks',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const chunks = Array.isArray(req.body?.chunks) ? req.body.chunks : [];
    if (chunks.length === 0) {
      res.status(400).json({ error: 'chunks array is required.' });
      return;
    }
    const saved = await repo.upsertReferenceChunks(chunks);
    res.status(201).json({ chunks: saved });
  })
);

apiRouter.post(
  '/mentor/chat',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const {
      conversationId,
      contextType,
      mode,
      message,
      codeOrArtifact,
      errorOutput,
      useDocSearch,
      learningPathId,
      moduleId,
      lessonId,
    } = req.body ?? {};

    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ error: 'A question or message is required.' });
      return;
    }

    const validMode: MentorMode =
      mode === 'hint' ||
      mode === 'explain' ||
      mode === 'debug' ||
      mode === 'review' ||
      mode === 'challenge' ||
      mode === 'solution'
        ? mode
        : 'hint';

    const snapshot = await repo.getSnapshot();
    if (
      learningPathId &&
      !snapshot.learningPaths.some((p) => p.id === learningPathId)
    ) {
      res.status(404).json({ error: 'Learning path not found for active learner.' });
      return;
    }
    const learningPath = snapshot.learningPaths.find(
      (p) => p.id === learningPathId
    );
    const mod = learningPath?.milestones
      .flatMap((m) => m.modules)
      .find((m) => m.id === moduleId);
    const lesson = mod?.lessons.find((l) => l.id === lessonId);

    if (
      conversationId &&
      !snapshot.conversations.some((c) => c.id === conversationId)
    ) {
      res.status(404).json({ error: 'Conversation not found for active learner.' });
      return;
    }
    const existingConv = conversationId
      ? snapshot.conversations.find((c) => c.id === conversationId)
      : undefined;

    const mentorResult = await runMentorTurn({
      mode: validMode,
      message: message.trim(),
      codeOrArtifact,
      errorOutput,
      useDocSearch: Boolean(useDocSearch),
      context: {
        learningPath,
        module: mod,
        lesson,
        competencies: snapshot.competencies.filter(
          (c) => !learningPathId || c.learningPathId === learningPathId
        ),
        knowledgeGaps: snapshot.knowledgeGaps.filter(
          (g) => !learningPathId || g.learningPathId === learningPathId
        ),
      },
      history:
        existingConv?.messages.map((m) => ({
          role: m.role,
          content: m.content,
        })) ?? [],
    });

    const now = new Date().toISOString();
    const savedConv = await repo.appendConversationMessage(
      {
        id: existingConv?.id,
        contextType: contextType || 'mentor',
        learningPathId,
        moduleId,
        lessonId,
        title: lesson
          ? `${lesson.title} (${validMode})`
          : `${learningPath?.subject ?? 'Engineering'} Mentor`,
      },
      [
        {
          id: `msg-${Date.now()}-u`,
          role: 'user',
          mode: validMode,
          content: message.trim(),
          createdAt: now,
        },
        {
          id: `msg-${Date.now()}-a`,
          role: 'assistant',
          mode: validMode,
          content: mentorResult.reply,
          citations: mentorResult.citations,
          toolActions: mentorResult.toolActions,
          createdAt: new Date().toISOString(),
        },
      ]
    );

    if (mentorResult.loggedGap && learningPathId) {
      await repo.addKnowledgeGap({
        id: `gap-${Date.now()}`,
        userId: snapshot.user.id,
        learningPathId,
        competencyId: mod?.competencyIds[0],
        topic: mentorResult.loggedGap.topic,
        description: mentorResult.loggedGap.description,
        severity: mentorResult.loggedGap.severity,
        recommendedAction: mentorResult.loggedGap.recommendedAction,
        resolved: false,
        createdAt: now,
      });
    }

    res.json({
      conversation: savedConv,
      reply: mentorResult.reply,
      citations: mentorResult.citations,
      toolActions: mentorResult.toolActions,
      loggedGap: mentorResult.loggedGap,
    });
  })
);

apiRouter.post(
  '/docs/search',
  asyncHandler(async (req, res) => {
    const { subject, query } = req.body ?? {};
    if (!query || typeof query !== 'string' || !query.trim()) {
      res.status(400).json({ error: 'Search query is required.' });
      return;
    }
    const result = await searchDocumentation({
      subject: subject || 'Software Engineering',
      query: query.trim(),
    });
    res.json(result);
  })
);

apiRouter.use(
  (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof GeminiServiceError) {
      res.status(err.statusCode).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    const message =
      err instanceof Error ? err.message : 'Unexpected server error';
    console.error('[API Error]', err);
    res.status(500).json({ error: message });
  }
);

  return apiRouter;
}

export const apiRouter = createApiRouter();
