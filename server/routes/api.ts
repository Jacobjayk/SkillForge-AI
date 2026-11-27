import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type {
  AdaptiveAssessmentActionResponse,
  AdaptiveAssessmentSession,
  AdaptiveAssessmentStatus,
  AdaptiveAssessmentType,
  AdaptiveExplanationContextSummary,
  AssessmentResponseRecord,
  CompetencyEvidence,
  DiagnosticTurnResponse,
  ExplanationRequestMode,
  HumanReviewActionResponse,
  HumanReviewActor,
  HumanReviewDecision,
  HumanReviewDetailResponse,
  HumanReviewFilter,
  HumanReviewStatus,
  LabFile,
  LabLanguage,
  LearnerOrchestrationPlan,
  LearningPath,
  MentorMode,
  PersistedKnowledgeNode,
  PracticeAttemptRecord,
  PracticeMode,
  PracticeSession,
  PracticeSessionActionResponse,
  PracticeSessionStatus,
  PracticeSubmissionPayload,
  RetentionRevisionActionResponse,
  RetentionRevisionSession,
  RetentionRevisionSessionMode,
  RetentionRevisionSessionStatus,
  ReviewFormat,
  TeachingStrategyId,
  TutoringSession,
  TutoringSessionActionResponse,
  TutoringStage,
} from '../../shared/types';
import { classifyScheduleStatus } from '../../src/utils/retention';
import {
  AssessmentBlueprintError,
  buildAssessmentBlueprint,
  planAdaptiveAssessmentItems,
} from '../adaptive/assessmentBlueprintBuilder';
import { evaluateAdaptiveAssessmentSession } from '../adaptive/assessmentEvaluator';
import {
  AssessmentLifecycleError,
  assertValidAssessmentTransition,
  hasNonEmptySubmission,
  isAssessmentFinalized,
  isAssessmentSessionExpired,
  sanitizeAssessmentItemForLearner,
  sanitizeAssessmentSessionForClient,
} from '../adaptive/assessmentLifecycle';
import {
  buildAssessmentReviewReason,
  buildHumanReviewAssessmentDetail,
  HumanReviewError,
  sanitizeHumanReviewForLearner,
} from '../adaptive/humanReviewService';
import {
  AdaptiveContextError,
  buildAdaptiveLearnerContext,
  encodeAdaptiveExplanationLogSummary,
  isValidTeachingStrategyId,
} from '../adaptive/learnerContextBuilder';
import { buildAdaptiveLearningOrchestrationPlan } from '../adaptive/learningOrchestrator';
import { buildAdaptivePracticeContext } from '../adaptive/practiceContextBuilder';
import {
  evaluatePracticeSubmission,
  type PracticeSandboxRunnerFn,
} from '../adaptive/practiceEvaluator';
import {
  classifyPracticeAssistance,
  mapPracticeAttemptToEvidenceSpec,
  sanitizePracticeSessionForClient,
  selectAdaptivePractice,
} from '../adaptive/practiceSelector';
import {
  appendLearnerResponse,
  appendProcessedRequestId,
  appendTutoringHint,
  appendTutoringTurn,
  assertValidTutoringTransition,
  buildVerificationEvidenceInput,
  decideNextHintEscalation,
  decideNextSocraticStep,
  hasProcessedRequestId,
  InvalidTutoringTransitionError,
  isSubstantialAssistanceActive,
  mergeMisconceptionLabels,
} from '../adaptive/socraticTutorOrchestrator';
import { selectTeachingStrategy } from '../adaptive/strategySelector';
import { defaultSubjectAdapterRegistry } from '../adaptive/subjectAdapters';
import {
  createInitialTaskState,
  decideNextTeachingStep,
} from '../adaptive/teachingOrchestrator';
import { GeminiServiceError } from '../ai/client';
import { generateAdaptiveAssessmentItems } from '../ai/services/adaptiveAssessmentService';
import {
  generateAdaptiveExplanation,
  type AdaptiveGeminiClientLike,
} from '../ai/services/adaptiveExplanationService';
import {
  generateAdaptivePracticeExercise,
  type PracticeGeminiClientLike,
} from '../ai/services/adaptivePracticeService';
import {
  evaluateTutoringResponse,
  generateProgressiveHint,
  generateSocraticQuestion,
  generateVerificationQuestion,
  generateWorkedSolution,
  type TutoringGeminiClientLike,
} from '../ai/services/socraticTutorService';
import {
  evaluateAssessmentSubmission,
  generateModuleAssessment,
} from '../ai/services/assessmentService';
import { generateStructuredCurriculum } from '../ai/services/curriculumService';
import { runDiagnosticTurn } from '../ai/services/diagnosticService';
import { enrichLessonContent } from '../ai/services/lessonService';
import { runMentorTurn, searchDocumentation } from '../ai/services/mentorService';
import {
  buildRetentionPlan,
  buildRevisionSessionSlots,
  RetentionEngineError,
  sanitizeRetentionRevisionSessionForClient,
} from '../adaptive/retentionEngine';
import {
  evaluateRetentionAttempt,
  generateRetentionPrompt,
  generateRetentionRevisionItems,
} from '../ai/services/retentionService';
import { ConcurrentSessionUpdateError } from '../data/repository';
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

const SPOOFED_REVIEWER_KEYS = new Set([
  'reviewerId',
  'assignedReviewerId',
  'reviewerEmail',
  'reviewerDisplayName',
  'reviewerRole',
  'isReviewer',
  'isAdmin',
  'role',
  'actorUserId',
  'actorRole',
]);

const SPOOFED_REVIEWER_HEADER_KEYS = [
  'x-reviewer-id',
  'x-reviewer-role',
  'x-role',
  'x-user-role',
  'x-actor-id',
  'x-admin',
] as const;

function hasSpoofedReviewerIdentity(req: Request): boolean {
  for (const headerName of SPOOFED_REVIEWER_HEADER_KEYS) {
    if (req.headers[headerName] !== undefined) {
      return true;
    }
  }
  if (req.body && typeof req.body === 'object') {
    for (const key of Object.keys(req.body as Record<string, unknown>)) {
      if (SPOOFED_REVIEWER_KEYS.has(key)) {
        return true;
      }
    }
  }
  for (const key of Object.keys(req.query)) {
    if (SPOOFED_REVIEWER_KEYS.has(key)) {
      return true;
    }
  }
  return false;
}

function rejectSpoofedReviewerIdentity(req: Request, res: Response): boolean {
  if (hasCrossTenantSpoof(req)) {
    res.status(403).json({
      error: 'Cross-tenant userId override is forbidden.',
      code: 'CROSS_TENANT_FORBIDDEN',
    });
    return true;
  }
  if (hasSpoofedReviewerIdentity(req)) {
    res.status(403).json({
      error:
        'Client-supplied reviewer identity or privilege claims are forbidden.',
      code: 'SPOOFED_REVIEWER_IDENTITY_FORBIDDEN',
    });
    return true;
  }
  return false;
}

function requireReviewer(req: Request, res: Response): boolean {
  if (!req.learner?.isReviewer && !req.learner?.isAdmin) {
    res.status(403).json({
      error: 'Reviewer privileges required.',
      code: 'REVIEWER_REQUIRED',
    });
    return false;
  }
  return true;
}

function actorFromRequest(req: Request): HumanReviewActor {
  if (!req.learner) {
    throw new HumanReviewError(
      'Authentication required.',
      401,
      'AUTH_REQUIRED'
    );
  }
  return {
    uid: req.learner.uid,
    email: req.learner.email,
    displayName: req.learner.displayName,
    role: req.learner.isAdmin ? 'admin' : 'reviewer',
  };
}

function sendHumanReviewActionResponse(
  res: Response,
  result: {
    review: HumanReviewActionResponse['review'];
    auditEvents: HumanReviewActionResponse['auditEvents'];
    session: Parameters<typeof sanitizeAssessmentSessionForClient>[0];
    evidenceRecorded: NonNullable<HumanReviewActionResponse['evidenceRecorded']>;
    updatedKnowledgeNodes: NonNullable<
      HumanReviewActionResponse['updatedKnowledgeNodes']
    >;
    idempotentReplay: boolean;
  }
): void {
  res.json({
    review: result.review,
    auditEvents: result.auditEvents,
    session: sanitizeAssessmentSessionForClient(result.session),
    evidenceRecorded: result.evidenceRecorded,
    updatedKnowledgeNodes: result.updatedKnowledgeNodes,
    ...(result.idempotentReplay ? { idempotentReplay: true } : {}),
  } satisfies HumanReviewActionResponse);
}

const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export interface ApiRouterOptions extends AuthMiddlewareOptions {
  adaptiveExplanationAiClient?: AdaptiveGeminiClientLike;
  socraticTutorAiClient?: TutoringGeminiClientLike;
  practiceAiClient?: PracticeGeminiClientLike;
  practiceSandboxRunner?: PracticeSandboxRunnerFn;
  adaptiveAssessmentAiClient?: PracticeGeminiClientLike;
  adaptiveAssessmentSandboxRunner?: PracticeSandboxRunnerFn;
  retentionAiClient?: PracticeGeminiClientLike;
}

const PracticeModeSchema = z.enum([
  'foundational',
  'guided',
  'application',
  'misconception_targeted',
  'transfer',
  'challenge',
  'retention',
]);

const StartPracticeSchema = z.object({
  learningPathId: z.string().trim().min(1),
  moduleId: z.string().trim().min(1),
  lessonId: z.string().trim().min(1),
  competencyId: z.string().trim().min(1).optional(),
  preferredMode: PracticeModeSchema.optional(),
  forceNew: z.boolean().optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const NextPracticeSchema = z.object({
  preferredMode: PracticeModeSchema.optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const SubmitPracticeSchema = z.object({
  submission: z.object({
    textResponse: z.string().max(8000).optional(),
    selectedOptionIds: z.array(z.string().trim().min(1).max(16)).max(10).optional(),
    numericResponse: z.string().max(120).optional(),
    codeResponse: z.string().max(12000).optional(),
  }),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const AdaptiveAssessmentTypeSchema = z.enum([
  'diagnostic',
  'module',
  'competency',
  'learning_path',
  'retention',
  'transfer',
  'final_mastery',
]);

const AdaptiveAssessmentStatusSchema = z.enum([
  'created',
  'in_progress',
  'evaluating',
  'awaiting_review',
  'completed',
  'abandoned',
  'expired',
]);

const AssessmentSubmissionPayloadSchema = z.object({
  textResponse: z.string().max(8000).optional(),
  selectedOptionIds: z.array(z.string().trim().min(1).max(16)).max(10).optional(),
  numericResponse: z.string().max(120).optional(),
  codeResponse: z.string().max(12000).optional(),
});

const CreateAssessmentBlueprintSchema = z.object({
  learningPathId: z.string().trim().min(1),
  assessmentType: AdaptiveAssessmentTypeSchema,
  moduleId: z.string().trim().min(1).optional(),
  competencyId: z.string().trim().min(1).optional(),
  targetItemCount: z.number().int().min(2).max(12).optional(),
  timeLimitMinutes: z.number().int().min(5).max(180).optional(),
  hintsPermitted: z.boolean().optional(),
  referenceMaterialsPermitted: z.boolean().optional(),
});

const StartAdaptiveAssessmentSchema = z.object({
  blueprintId: z.string().trim().min(1).optional(),
  learningPathId: z.string().trim().min(1).optional(),
  assessmentType: AdaptiveAssessmentTypeSchema.optional(),
  moduleId: z.string().trim().min(1).optional(),
  competencyId: z.string().trim().min(1).optional(),
  targetItemCount: z.number().int().min(2).max(12).optional(),
  timeLimitMinutes: z.number().int().min(5).max(180).optional(),
  hintsPermitted: z.boolean().optional(),
  referenceMaterialsPermitted: z.boolean().optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const SaveAssessmentResponseSchema = z.object({
  itemId: z.string().trim().min(1),
  submission: AssessmentSubmissionPayloadSchema,
  currentItemIndex: z.number().int().min(0).max(20).optional(),
  referenceMaterialViewed: z.boolean().optional(),
  selfReportedAssisted: z.boolean().optional(),
  requestHint: z.boolean().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const SubmitAdaptiveAssessmentSchema = z.object({
  selfReportedAssisted: z.boolean().optional(),
  responses: z.record(z.string(), AssessmentSubmissionPayloadSchema).optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const UpdateAdaptiveAssessmentLifecycleSchema = z.object({
  action: z.enum(['abandon', 'resume']),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const HumanReviewStatusSchema = z.enum([
  'pending',
  'claimed',
  'in_review',
  'resolved',
  'dismissed',
  'cancelled',
]);

const HumanReviewDecisionSchema = z.enum([
  'accept_evaluation',
  'adjust_evaluation',
  'reject_evidence',
  'request_resubmission',
  'escalate',
]);

const HumanReviewItemAdjustmentSchema = z.object({
  itemId: z.string().trim().min(1),
  adjustedScorePercent: z.number().min(0).max(100),
  adjustedPassed: z.boolean().optional(),
  adjustmentNote: z.string().trim().max(500).optional(),
});

const ClaimHumanReviewSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const StartHumanReviewSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const ResolveHumanReviewSchema = z.object({
  decision: HumanReviewDecisionSchema,
  rationale: z.string().trim().min(3).max(2000),
  itemAdjustments: z.array(HumanReviewItemAdjustmentSchema).max(20).optional(),
  resubmissionInstructions: z.string().trim().max(2000).optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const RequestResubmissionSchema = z.object({
  rationale: z.string().trim().min(3).max(2000),
  resubmissionInstructions: z.string().trim().min(3).max(2000).optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const EscalateHumanReviewSchema = z.object({
  rationale: z.string().trim().min(3).max(2000),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const DismissOrCancelReviewSchema = z.object({
  rationale: z.string().trim().min(3).max(2000),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const PracticeHintSchema = z.object({
  requestWorkedSolution: z.boolean().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const PracticeStatusSchema = z.object({
  action: z.enum(['complete', 'abandon', 'resume']),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const StartTutoringSchema = z.object({
  learningPathId: z.string().trim().min(1),
  moduleId: z.string().trim().min(1),
  lessonId: z.string().trim().min(1),
  competencyId: z.string().trim().min(1).optional(),
  learnerQuestion: z.string().trim().max(500).optional(),
  forceNew: z.boolean().optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const RespondTutoringSchema = z.object({
  learnerResponse: z.string().trim().min(1).max(4000),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const MutationTutoringSchema = z.object({
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const UpdateTutoringStatusSchema = z.object({
  action: z.enum(['abandon', 'resume']),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const RetentionFormatSchema = z.enum([
  'multiple_choice',
  'multiple_select',
  'short_written',
  'extended_written',
  'numerical',
  'mathematical_derivation',
  'scenario',
  'error_identification',
  'code_writing',
  'debugging',
  'architecture_decision',
  'configuration_analysis',
  'practical_task',
]);

const CreateRetentionRevisionSessionSchema = z.object({
  learningPathId: z.string().trim().min(1),
  workflowMode: z.enum([
    'spaced_practice',
    'interleaved_revision',
    'overdue_review',
  ]),
  competencyIds: z.array(z.string().trim().min(1)).max(8).optional(),
  scheduleIds: z.array(z.string().trim().min(1)).max(8).optional(),
  targetItemCount: z.number().int().min(1).max(6).optional(),
  preferredFormats: z.array(RetentionFormatSchema).max(6).optional(),
  title: z.string().trim().min(3).max(200).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const RetentionHintSchema = z.object({
  slotIndex: z.number().int().min(0).max(7).optional(),
  requestWorkedSolution: z.boolean().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const SubmitRetentionRevisionSchema = z.object({
  slotIndex: z.number().int().min(0).max(7).optional(),
  submission: z.object({
    textResponse: z.string().max(8000).optional(),
    selectedOptionIds: z
      .array(z.string().trim().min(1).max(16))
      .max(10)
      .optional(),
    numericResponse: z.string().max(120).optional(),
    codeResponse: z.string().max(12000).optional(),
  }),
  assisted: z.boolean().optional(),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

const RetentionSessionStatusSchema = z.object({
  action: z.enum(['complete', 'abandon', 'resume']),
  expectedVersion: z.number().int().min(1).optional(),
  clientRequestId: z.string().trim().min(1).max(128).optional(),
});

export function createApiRouter(options?: ApiRouterOptions): Router {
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
    res.json({
      ...snapshot,
      capabilities: {
        isReviewer: Boolean(req.learner?.isReviewer),
        isAdmin: Boolean(req.learner?.isAdmin),
        authMode: req.learner?.authMode ?? 'local_workspace',
      },
    });
  })
);

const OrchestratorQuerySchema = z.object({
  learningPathId: z.string().trim().min(1).max(128).optional(),
  moduleId: z.string().trim().min(1).max(128).optional(),
  lessonId: z.string().trim().min(1).max(128).optional(),
  competencyId: z.string().trim().min(1).max(128).optional(),
});

apiRouter.get(
  '/orchestrator/recommendation',
  asyncHandler(async (req, res) => {
    const parsed = OrchestratorQuerySchema.safeParse({
      learningPathId:
        typeof req.query.learningPathId === 'string' &&
        req.query.learningPathId.trim()
          ? req.query.learningPathId.trim()
          : undefined,
      moduleId:
        typeof req.query.moduleId === 'string' && req.query.moduleId.trim()
          ? req.query.moduleId.trim()
          : undefined,
      lessonId:
        typeof req.query.lessonId === 'string' && req.query.lessonId.trim()
          ? req.query.lessonId.trim()
          : undefined,
      competencyId:
        typeof req.query.competencyId === 'string' &&
        req.query.competencyId.trim()
          ? req.query.competencyId.trim()
          : undefined,
    });

    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid orchestrator query parameters.',
        details: parsed.error.issues.map(
          (i) => `${i.path.join('.')}: ${i.message}`
        ),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();
    const { learningPathId, moduleId, lessonId, competencyId } = parsed.data;

    if (
      learningPathId &&
      !snapshot.learningPaths.some((p) => p.id === learningPathId)
    ) {
      res.status(404).json({
        error: 'Learning path not found for active learner.',
      });
      return;
    }

    let plan: LearnerOrchestrationPlan;
    if (
      !learningPathId &&
      !moduleId &&
      !lessonId &&
      !competencyId &&
      snapshot.orchestratorPlan
    ) {
      plan = snapshot.orchestratorPlan;
    } else {
      const hasReviewSessions = (snapshot.adaptiveAssessmentSessions ?? []).some(
        (s) => s.status === 'awaiting_review' || Boolean(s.humanReviewId)
      );
      const humanReviews = hasReviewSessions
        ? await repo.listHumanReviews({ learnerUserId: snapshot.user.id })
        : [];
      plan = buildAdaptiveLearningOrchestrationPlan(snapshot, {
        learningPathId,
        moduleId,
        lessonId,
        competencyId,
        humanReviews,
      });
    }

    res.json({ plan });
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
  '/lessons/explain',
  asyncHandler(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const learningPathId =
      typeof body.learningPathId === 'string' ? body.learningPathId.trim() : '';
    const moduleId =
      typeof body.moduleId === 'string' ? body.moduleId.trim() : '';
    const lessonId =
      typeof body.lessonId === 'string' ? body.lessonId.trim() : '';

    if (!learningPathId || !moduleId || !lessonId) {
      res.status(400).json({
        error: 'learningPathId, moduleId, and lessonId are required.',
      });
      return;
    }

    let competencyId: string | undefined;
    if (body.competencyId !== undefined && body.competencyId !== null) {
      if (typeof body.competencyId !== 'string' || !body.competencyId.trim()) {
        res.status(400).json({
          error: 'competencyId must be a non-empty string when provided.',
        });
        return;
      }
      competencyId = body.competencyId.trim();
    }

    let requestMode: ExplanationRequestMode = 'help_understand';
    if (body.requestMode !== undefined) {
      if (
        body.requestMode !== 'help_understand' &&
        body.requestMode !== 'explain_differently' &&
        body.requestMode !== 'practical_example'
      ) {
        res.status(400).json({
          error:
            'requestMode must be help_understand, explain_differently, or practical_example.',
        });
        return;
      }
      requestMode = body.requestMode;
    }

    let learnerQuestion: string | undefined;
    if (body.learnerQuestion !== undefined && body.learnerQuestion !== null) {
      if (typeof body.learnerQuestion !== 'string') {
        res.status(400).json({ error: 'learnerQuestion must be a string.' });
        return;
      }
      const trimmedQ = body.learnerQuestion.trim();
      if (trimmedQ.length > 500) {
        res.status(400).json({
          error: 'learnerQuestion must not exceed 500 characters.',
        });
        return;
      }
      if (trimmedQ.length > 0) {
        learnerQuestion = trimmedQ;
      }
    }

    let previousStrategyId: TeachingStrategyId | undefined;
    if (body.previousStrategyId !== undefined && body.previousStrategyId !== null) {
      if (!isValidTeachingStrategyId(body.previousStrategyId)) {
        res.status(400).json({ error: 'Invalid previousStrategyId.' });
        return;
      }
      previousStrategyId = body.previousStrategyId;
    }

    const markPreviousUnsuccessful = Boolean(body.markPreviousUnsuccessful);
    const sessionId =
      typeof body.sessionId === 'string' && body.sessionId.trim()
        ? body.sessionId.trim()
        : undefined;

    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();

    let context;
    try {
      context = buildAdaptiveLearnerContext({
        snapshot,
        learningPathId,
        moduleId,
        lessonId,
        competencyId,
      });
    } catch (err) {
      if (err instanceof AdaptiveContextError) {
        res.status(err.statusCode).json({
          error: err.message,
          code: err.code,
        });
        return;
      }
      throw err;
    }

    const effectivePrevStrategy = previousStrategyId ?? context.lastStrategyUsed;
    const strategyDecision = selectTeachingStrategy({
      context,
      requestMode,
      previousStrategyId: effectivePrevStrategy,
      markPreviousUnsuccessful,
    });

    const explanation = await generateAdaptiveExplanation({
      context,
      strategyDecision,
      requestMode,
      learnerQuestion,
      aiClient: options?.adaptiveExplanationAiClient,
    });

    const interaction = await repo.saveTeachingInteraction({
      competencyId: context.targetCompetency.id,
      learningPathId: context.learningPathId,
      sessionId,
      eventType: 'adaptive_explanation',
      activeTaskKind: strategyDecision.orchestratorDecision.recommendedTaskKind,
      ruleId: `${strategyDecision.orchestratorDecision.ruleId}:${strategyDecision.strategyId}`,
      action: strategyDecision.orchestratorDecision.action,
      misconceptionId: strategyDecision.targetMisconceptionIds[0],
      reasonSummary: encodeAdaptiveExplanationLogSummary({
        strategyId: strategyDecision.strategyId,
        requestMode,
        previousStrategyId: effectivePrevStrategy,
        markPreviousUnsuccessful:
          markPreviousUnsuccessful || requestMode === 'explain_differently',
        rationale: strategyDecision.rationale,
      }),
    });

    const contextSummary: AdaptiveExplanationContextSummary = {
      targetCompetencyCode: context.targetCompetency.code,
      targetCompetencyTitle: context.targetCompetency.title,
      proficiency: context.knowledgeState.proficiency,
      evidenceMaturity: context.knowledgeState.evidenceMaturity,
      transferStatus: context.knowledgeState.transferStatus,
      confidenceScore: context.knowledgeState.confidenceScore,
      freshnessStatus: context.knowledgeState.freshnessStatus,
      activeMisconceptionCount: context.activeMisconceptions.length,
      unhealthyPrerequisiteCount:
        context.prerequisiteHealth.unhealthyPrerequisites.length,
      objectiveOnlyOrLegacyLimited: !context.knowledgeState.hasVerifiedRichUnaidedPass,
    };

    res.json({
      explanation,
      strategyDecision,
      contextSummary,
      interaction,
    });
  })
);

// --- Phase 4.2: Socratic Tutoring & Progressive Hint Engine Routes ---

apiRouter.get(
  '/tutoring/sessions',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const statusParam =
      req.query.status === 'active' ||
      req.query.status === 'completed' ||
      req.query.status === 'abandoned'
        ? req.query.status
        : undefined;
    const sessions = await repo.listTutoringSessions({
      learningPathId:
        typeof req.query.learningPathId === 'string' &&
        req.query.learningPathId.trim()
          ? req.query.learningPathId.trim()
          : undefined,
      moduleId:
        typeof req.query.moduleId === 'string' && req.query.moduleId.trim()
          ? req.query.moduleId.trim()
          : undefined,
      lessonId:
        typeof req.query.lessonId === 'string' && req.query.lessonId.trim()
          ? req.query.lessonId.trim()
          : undefined,
      competencyId:
        typeof req.query.competencyId === 'string' &&
        req.query.competencyId.trim()
          ? req.query.competencyId.trim()
          : undefined,
      status: statusParam,
      limit: 20,
    });
    res.json({ sessions });
  })
);

apiRouter.get(
  '/tutoring/sessions/:sessionId',
  asyncHandler(async (req, res) => {
    const repo = getRepositoryForRequest(req);
    const session = await repo.getTutoringSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Tutoring session not found.' });
      return;
    }
    res.json({ session });
  })
);

apiRouter.post(
  '/tutoring/sessions',
  asyncHandler(async (req, res) => {
    const parsedBody = StartTutoringSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({
        error:
          parsedBody.error.issues[0]?.message ??
          'Invalid tutoring session request.',
      });
      return;
    }
    const {
      learningPathId,
      moduleId,
      lessonId,
      competencyId,
      learnerQuestion,
      forceNew,
      clientRequestId,
    } = parsedBody.data;

    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();

    let context;
    try {
      context = buildAdaptiveLearnerContext({
        snapshot,
        learningPathId,
        moduleId,
        lessonId,
        competencyId,
      });
    } catch (err) {
      if (err instanceof AdaptiveContextError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }

    // Resume active session for this lesson/competency unless forceNew is set
    const existingSessions = await repo.listTutoringSessions({
      learningPathId: context.learningPathId,
      moduleId: context.moduleId,
      lessonId: context.lessonId,
      competencyId: context.targetCompetency.id,
      status: 'active',
      limit: 5,
    });
    if (clientRequestId) {
      const replaySession = existingSessions.find((s) =>
        hasProcessedRequestId(s, clientRequestId)
      );
      if (replaySession) {
        res.json({
          session: replaySession,
          resumed: true,
          idempotentReplay: true,
        } satisfies TutoringSessionActionResponse);
        return;
      }
    }

    if (!forceNew && existingSessions.length > 0) {
      res.json({
        session: existingSessions[0],
        resumed: true,
      } satisfies TutoringSessionActionResponse);
      return;
    }

    const adapter = defaultSubjectAdapterRegistry.getAdapter(
      context.instructionalFormat
    );
    const strategyDecision = selectTeachingStrategy({
      context,
      requestMode: 'help_understand',
      adapterRegistry: defaultSubjectAdapterRegistry,
    });
    const nowOrchestratorIso = new Date().toISOString();
    const phase4Orchestrator = decideNextTeachingStep({
      node: {
        competencyId: context.targetCompetency.id,
        learningPathId: context.learningPathId,
        code: context.targetCompetency.code,
        title: context.targetCompetency.title,
        proficiency: context.knowledgeState.proficiency,
        evidenceMaturity: context.knowledgeState.evidenceMaturity,
        transferStatus: context.knowledgeState.transferStatus,
        confidenceScore: context.knowledgeState.confidenceScore,
        freshnessScale: context.knowledgeState.freshnessScale,
        retentionFailureStreak: context.knowledgeState.retentionFailureStreak,
        distinctRichUnaidedSessions: 0,
        activeMisconceptionIds: context.activeMisconceptions.map((m) => m.id),
        hasVerifiedRichUnaidedPass:
          context.knowledgeState.hasVerifiedRichUnaidedPass,
        appliedConfidenceCap: context.knowledgeState.appliedConfidenceCap,
        lastEvaluatedAt: context.knowledgeState.lastDemonstratedAt,
        legacyStatusProjection: 'practising',
      },
      taskState: createInitialTaskState({
        taskId: `tutor-${context.lessonId}-${context.targetCompetency.id}`,
        competencyId: context.targetCompetency.id,
        objectiveId: context.lessonObjectives[0]?.id,
        format: context.instructionalFormat,
        sessionId: `tutor-init-${Date.now()}`,
        nowIso: nowOrchestratorIso,
      }),
      prerequisiteHealth: context.prerequisiteHealth,
      misconceptions: context.activeMisconceptions.map((m) => ({
        id: m.id,
        competencyId: context.targetCompetency.id,
        label: m.label,
        description: m.description,
        severity: m.severity,
        status: m.status,
        occurrenceCount: m.occurrenceCount,
        detectedAt: nowOrchestratorIso,
        lastUpdatedAt: nowOrchestratorIso,
      })),
      adapterRegistry: defaultSubjectAdapterRegistry,
      nowIso: nowOrchestratorIso,
    });

    const initialPrompt = await generateSocraticQuestion({
      context,
      strategyDecision,
      adapter,
      learnerQuestion,
      aiClient: options?.socraticTutorAiClient,
    });

    const now = new Date().toISOString();
    assertValidTutoringTransition('initializing', 'questioning');

    const sessionId = `tutsess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const objective =
      context.lessonObjectives[0]?.statement || context.targetCompetency.description;

    const initialTurns = appendTutoringTurn([], {
      id: `turn-${Date.now()}-q`,
      role: 'tutor',
      kind: 'socratic_question',
      stage: 'questioning',
      hintLevel: 0,
      content: `${initialPrompt.openingContext}\n\n${initialPrompt.question}`,
      requestId: clientRequestId,
      createdAt: now,
    });

    const newSession: TutoringSession = {
      id: sessionId,
      userId: snapshot.user.id,
      learningPathId: context.learningPathId,
      moduleId: context.moduleId,
      lessonId: context.lessonId,
      competencyId: context.targetCompetency.id,
      competencyCode: context.targetCompetency.code,
      competencyTitle: context.targetCompetency.title,
      learningObjective: objective,
      subject: context.subject,
      instructionalFormat: context.instructionalFormat,
      selectedStrategyId: strategyDecision.strategyId,
      stage: 'questioning',
      status: 'active',
      currentHintLevel: 0,
      maxHintLevelReached: 0,
      substantialAssistanceUsed: false,
      currentQuestion: initialPrompt.question,
      learnerResponses: [],
      hintsProvided: [],
      misconceptionsIdentified: context.activeMisconceptions.map((m) => m.label),
      turns: initialTurns,
      attemptCount: 0,
      maxAttemptsBeforeWorkedSolution: 3,
      verificationAttemptsCount: 0,
      version: 1,
      processedRequestIds: appendProcessedRequestId([], clientRequestId),
      createdAt: now,
      updatedAt: now,
    };

    const created = await repo.createTutoringSession(newSession);
    const interaction = await repo.saveTeachingInteraction({
      competencyId: context.targetCompetency.id,
      learningPathId: context.learningPathId,
      sessionId: created.id,
      eventType: 'socratic_tutoring',
      activeTaskKind: phase4Orchestrator.recommendedTaskKind,
      ruleId: `${phase4Orchestrator.ruleId}:start`,
      action: phase4Orchestrator.action,
      reasonSummary: `Started Socratic tutoring (${strategyDecision.strategyId}) on "${initialPrompt.focusConcept}".`,
    });

    res.status(201).json({
      session: created,
      resumed: false,
      interaction,
    } satisfies TutoringSessionActionResponse);
  })
);

apiRouter.post(
  '/tutoring/sessions/:sessionId/respond',
  asyncHandler(async (req, res) => {
    const parsedBody = RespondTutoringSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({
        error:
          parsedBody.error.issues[0]?.message ??
          'learnerResponse is required.',
      });
      return;
    }
    const { learnerResponse, expectedVersion, clientRequestId } = parsedBody.data;
    const repo = getRepositoryForRequest(req);
    const session = await repo.getTutoringSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Tutoring session not found.' });
      return;
    }

    if (clientRequestId && hasProcessedRequestId(session, clientRequestId)) {
      res.json({
        session,
        idempotentReplay: true,
      } satisfies TutoringSessionActionResponse);
      return;
    }

    if (expectedVersion !== undefined && expectedVersion !== session.version) {
      res.status(409).json({
        error: `Tutoring session version mismatch: expected ${expectedVersion}, current ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }

    if (session.status !== 'active' || session.stage === 'completed' || session.stage === 'abandoned') {
      res.status(409).json({
        error: `Tutoring session is ${session.status} and cannot accept responses.`,
        code: 'INVALID_TUTORING_TRANSITION',
      });
      return;
    }
    if (session.stage === 'worked_solution') {
      res.status(409).json({
        error:
          'Worked explanation is active. Start the independent verification step before submitting an answer.',
        code: 'INVALID_TUTORING_TRANSITION',
      });
      return;
    }

    const snapshot = await repo.getSnapshot();
    const context = buildAdaptiveLearnerContext({
      snapshot,
      learningPathId: session.learningPathId,
      moduleId: session.moduleId,
      lessonId: session.lessonId,
      competencyId: session.competencyId,
    });
    const adapter = defaultSubjectAdapterRegistry.getAdapter(
      context.instructionalFormat
    );

    const evaluation = await evaluateTutoringResponse({
      context,
      session,
      learnerResponse,
      adapter,
      aiClient: options?.socraticTutorAiClient,
    });

    const step = decideNextSocraticStep({
      session,
      evaluation,
      adapter,
    });

    // Enforce validated state machine path via evaluating_response
    assertValidTutoringTransition(session.stage, 'evaluating_response');
    assertValidTutoringTransition('evaluating_response', step.nextStage);

    const now = new Date().toISOString();
    let updatedTurns = appendTutoringTurn(session.turns, {
      id: `turn-${Date.now()}-l`,
      role: 'learner',
      kind:
        session.stage === 'independent_verification'
          ? 'verification_submission'
          : 'learner_response',
      stage: session.stage,
      hintLevel: session.currentHintLevel,
      content: learnerResponse,
      requestId: clientRequestId,
      createdAt: now,
    });

    updatedTurns = appendTutoringTurn(updatedTurns, {
      id: `turn-${Date.now()}-e`,
      role: 'tutor',
      kind: step.askClarifyingOnly
        ? 'clarifying_question'
        : 'evaluation_feedback',
      stage: step.nextStage,
      hintLevel: step.nextHintLevel,
      content:
        step.askClarifyingOnly && evaluation.clarifiedAmbiguityQuestion
          ? `${evaluation.feedbackToLearner}\n\n${evaluation.clarifiedAmbiguityQuestion}`
          : evaluation.feedbackToLearner,
      evaluation,
      createdAt: now,
    });

    // Persist newly identified misconceptions without inflating competency mastery
    const existingMisc = await repo.listMisconceptions({
      competencyId: session.competencyId,
      learningPathId: session.learningPathId,
      includeResolved: true,
    });
    for (const detected of evaluation.identifiedMisconceptions) {
      const match = existingMisc.find(
        (m) => m.label.toLowerCase() === detected.label.toLowerCase()
      );
      await repo.saveMisconception({
        id:
          match?.id ??
          `mis-${session.competencyId}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        competencyId: session.competencyId,
        learningPathId: session.learningPathId,
        subject: session.subject,
        label: detected.label,
        description: detected.description,
        severity: detected.severity,
        status: match?.status === 'resolved' ? 'recurred' : match?.status ?? 'open',
        occurrenceCount: (match?.occurrenceCount ?? 0) + 1,
        detectedAt: match?.detectedAt ?? now,
        lastUpdatedAt: now,
        resolvedAt: null,
        recomputeNode: !step.shouldRecordVerificationEvidence,
      });
    }

    let updatedHints = session.hintsProvided;
    let updatedWorkedSolution = session.workedSolution;
    let updatedVerificationTask = session.verificationTask;

    if (step.shouldGenerateHint) {
      const hint = await generateProgressiveHint({
        context,
        session: {
          ...session,
          learnerResponses: appendLearnerResponse(
            session.learnerResponses,
            learnerResponse
          ),
        },
        targetHintLevel: step.nextHintLevel,
        adapter,
        latestEvaluation: evaluation,
        aiClient: options?.socraticTutorAiClient,
      });
      updatedHints = appendTutoringHint(updatedHints, hint);
      updatedTurns = appendTutoringTurn(updatedTurns, {
        id: `turn-${Date.now()}-h`,
        role: 'tutor',
        kind: step.nextStage === 'guided_practice' ? 'guided_step' : 'hint',
        stage: step.nextStage,
        hintLevel: hint.level,
        content: `${hint.guidance}\n\n${hint.prompt}`,
        createdAt: hint.createdAt,
      });
      if (session.stage === 'independent_verification' && updatedVerificationTask) {
        updatedVerificationTask = {
          ...updatedVerificationTask,
          verificationHintsUsed: updatedVerificationTask.verificationHintsUsed + 1,
        };
      }
    }

    if (step.shouldGenerateWorkedSolution) {
      updatedWorkedSolution = await generateWorkedSolution({
        context,
        session: {
          ...session,
          learnerResponses: appendLearnerResponse(
            session.learnerResponses,
            learnerResponse
          ),
          misconceptionsIdentified: mergeMisconceptionLabels(
            session.misconceptionsIdentified,
            evaluation.identifiedMisconceptions.map((m) => m.label)
          ),
        },
        adapter,
        aiClient: options?.socraticTutorAiClient,
      });
      updatedTurns = appendTutoringTurn(updatedTurns, {
        id: `turn-${Date.now()}-w`,
        role: 'tutor',
        kind: 'worked_solution',
        stage: 'worked_solution',
        hintLevel: 5,
        content: `${updatedWorkedSolution.summary}\n\nInvariant: ${updatedWorkedSolution.keyInvariant}`,
        createdAt: updatedWorkedSolution.createdAt,
      });
    }

    if (step.shouldGenerateVerification) {
      updatedVerificationTask = await generateVerificationQuestion({
        context,
        session: {
          ...session,
          workedSolution: updatedWorkedSolution,
          misconceptionsIdentified: mergeMisconceptionLabels(
            session.misconceptionsIdentified,
            evaluation.identifiedMisconceptions.map((m) => m.label)
          ),
        },
        adapter,
        aiClient: options?.socraticTutorAiClient,
      });
      updatedTurns = appendTutoringTurn(updatedTurns, {
        id: `turn-${Date.now()}-v`,
        role: 'tutor',
        kind: 'verification_prompt',
        stage: 'independent_verification',
        hintLevel: step.nextHintLevel,
        content: `${updatedVerificationTask.scenarioContext}\n\n${updatedVerificationTask.prompt}`,
        createdAt: updatedVerificationTask.generatedAt,
      });
    }

    let evidenceRecorded: CompetencyEvidence | undefined;
    let updatedKnowledgeNode: PersistedKnowledgeNode | undefined;

    if (step.shouldRecordVerificationEvidence && updatedVerificationTask) {
      const assistedDuringVerification = step.assistedDuringVerification;
      const evSpec = buildVerificationEvidenceInput({
        session,
        evaluation,
        passed: evaluation.outcome === 'correct',
        assistedDuringVerification,
        verificationTaskId: updatedVerificationTask.id,
      });

      if (evSpec.shouldRecord) {
        const evidenceResult = await repo.recordCompetencyEvidence({
          competencyId: session.competencyId,
          sourceType: evSpec.sourceType,
          sourceId: `${session.id}:${updatedVerificationTask.id}:attempt-${session.verificationAttemptsCount + 1}`,
          verificationType: evSpec.verificationType,
          assisted: evSpec.assisted,
          evidenceScope: evSpec.evidenceScope,
          dimension: 'explanation_reasoning',
          score: evSpec.score,
          passed: evSpec.passed,
          summary: evSpec.summary,
          sessionId: session.id,
          createdAt: now,
        });
        evidenceRecorded = evidenceResult.evidence;
        updatedKnowledgeNode = evidenceResult.knowledgeNode;

        updatedVerificationTask = {
          ...updatedVerificationTask,
          passed: evSpec.passed,
          assisted: evSpec.assisted,
          score: evSpec.score,
          evidenceId: evidenceResult.evidence.id,
          ...(step.nextStage === 'completed' ? { completedAt: now } : {}),
        };
      }
    }

    if (!updatedKnowledgeNode && evaluation.identifiedMisconceptions.length > 0) {
      updatedKnowledgeNode =
        (await repo.getKnowledgeNode(session.competencyId)) ?? undefined;
    }

    const nextHintMax = Math.max(
      session.maxHintLevelReached,
      step.nextHintLevel
    ) as typeof session.maxHintLevelReached;

    const updatedSessionPayload: TutoringSession = {
      ...session,
      stage: step.nextStage,
      status: step.status,
      currentHintLevel: step.nextHintLevel,
      maxHintLevelReached: nextHintMax,
      substantialAssistanceUsed: step.substantialAssistanceUsed,
      learnerResponses: appendLearnerResponse(
        session.learnerResponses,
        learnerResponse
      ),
      hintsProvided: updatedHints,
      misconceptionsIdentified: mergeMisconceptionLabels(
        session.misconceptionsIdentified,
        evaluation.identifiedMisconceptions.map((m) => m.label)
      ),
      turns: updatedTurns,
      workedSolution: updatedWorkedSolution,
      verificationTask: updatedVerificationTask,
      attemptCount: step.shouldIncrementAttempt
        ? session.attemptCount + 1
        : session.attemptCount,
      verificationAttemptsCount: step.shouldIncrementVerificationAttempt
        ? session.verificationAttemptsCount + 1
        : session.verificationAttemptsCount,
      processedRequestIds: appendProcessedRequestId(
        session.processedRequestIds,
        clientRequestId
      ),
      updatedAt: now,
      ...(step.status === 'completed' ? { completedAt: now } : {}),
    };

    const saved = await repo.updateTutoringSession(updatedSessionPayload, {
      expectedVersion: expectedVersion ?? session.version,
    });

    const interaction = await repo.saveTeachingInteraction({
      competencyId: session.competencyId,
      learningPathId: session.learningPathId,
      sessionId: session.id,
      eventType: 'socratic_tutoring',
      evidenceId: evidenceRecorded?.id,
      reasonSummary: `Stage=${saved.stage}; Outcome=${evaluation.outcome}; Reasoning=${evaluation.reasoningQuality}; HintLevel=${saved.currentHintLevel}; Assisted=${saved.substantialAssistanceUsed}.`,
    });

    res.json({
      session: saved,
      latestEvaluation: evaluation,
      evidenceRecorded,
      updatedKnowledgeNode,
      interaction,
    } satisfies TutoringSessionActionResponse);
  })
);

apiRouter.post(
  '/tutoring/sessions/:sessionId/hint',
  asyncHandler(async (req, res) => {
    const parsedBody = MutationTutoringSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid hint request payload.' });
      return;
    }
    const { expectedVersion, clientRequestId } = parsedBody.data;
    const repo = getRepositoryForRequest(req);
    const session = await repo.getTutoringSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Tutoring session not found.' });
      return;
    }
    if (clientRequestId && hasProcessedRequestId(session, clientRequestId)) {
      res.json({
        session,
        idempotentReplay: true,
      } satisfies TutoringSessionActionResponse);
      return;
    }
    if (expectedVersion !== undefined && expectedVersion !== session.version) {
      res.status(409).json({
        error: `Tutoring session version mismatch: expected ${expectedVersion}, current ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }

    const escalation = decideNextHintEscalation(session);
    const snapshot = await repo.getSnapshot();
    const context = buildAdaptiveLearnerContext({
      snapshot,
      learningPathId: session.learningPathId,
      moduleId: session.moduleId,
      lessonId: session.lessonId,
      competencyId: session.competencyId,
    });
    const adapter = defaultSubjectAdapterRegistry.getAdapter(
      context.instructionalFormat
    );

    const now = new Date().toISOString();
    let updatedTurns = session.turns;
    let updatedHints = session.hintsProvided;
    let updatedWorkedSolution = session.workedSolution;
    let updatedVerificationTask = session.verificationTask;
    let nextStage: TutoringStage = session.stage;

    if (escalation.escalateToWorkedSolution) {
      assertValidTutoringTransition(session.stage, 'worked_solution');
      nextStage = 'worked_solution';
      updatedWorkedSolution = await generateWorkedSolution({
        context,
        session,
        adapter,
        aiClient: options?.socraticTutorAiClient,
      });
      updatedTurns = appendTutoringTurn(updatedTurns, {
        id: `turn-${Date.now()}-w`,
        role: 'tutor',
        kind: 'worked_solution',
        stage: 'worked_solution',
        hintLevel: 5,
        content: `${updatedWorkedSolution.summary}\n\nInvariant: ${updatedWorkedSolution.keyInvariant}`,
        requestId: clientRequestId,
        createdAt: now,
      });
    } else {
      nextStage =
        session.stage === 'independent_verification'
          ? 'independent_verification'
          : 'hinting';
      if (nextStage !== session.stage) {
        assertValidTutoringTransition(session.stage, nextStage);
      }
      const hint = await generateProgressiveHint({
        context,
        session,
        targetHintLevel: escalation.targetHintLevel,
        adapter,
        aiClient: options?.socraticTutorAiClient,
      });
      updatedHints = appendTutoringHint(updatedHints, hint);
      updatedTurns = appendTutoringTurn(updatedTurns, {
        id: `turn-${Date.now()}-h`,
        role: 'tutor',
        kind: 'hint',
        stage: nextStage,
        hintLevel: hint.level,
        content: `${hint.guidance}\n\n${hint.prompt}`,
        requestId: clientRequestId,
        createdAt: hint.createdAt,
      });
      if (
        session.stage === 'independent_verification' &&
        updatedVerificationTask
      ) {
        updatedVerificationTask = {
          ...updatedVerificationTask,
          verificationHintsUsed:
            updatedVerificationTask.verificationHintsUsed + 1,
        };
      }
    }

    const nextHintLevel = escalation.targetHintLevel;
    const saved = await repo.updateTutoringSession(
      {
        ...session,
        stage: nextStage,
        currentHintLevel: nextHintLevel,
        maxHintLevelReached: Math.max(
          session.maxHintLevelReached,
          nextHintLevel
        ) as typeof session.maxHintLevelReached,
        substantialAssistanceUsed: isSubstantialAssistanceActive({
          currentHintLevel: nextHintLevel,
          maxHintLevelReached: Math.max(
            session.maxHintLevelReached,
            nextHintLevel
          ) as typeof session.maxHintLevelReached,
          hasWorkedSolution: Boolean(updatedWorkedSolution),
          priorSubstantialFlag: session.substantialAssistanceUsed,
        }),
        hintsProvided: updatedHints,
        turns: updatedTurns,
        workedSolution: updatedWorkedSolution,
        verificationTask: updatedVerificationTask,
        processedRequestIds: appendProcessedRequestId(
          session.processedRequestIds,
          clientRequestId
        ),
        updatedAt: now,
      },
      { expectedVersion: expectedVersion ?? session.version }
    );

    const interaction = await repo.saveTeachingInteraction({
      competencyId: session.competencyId,
      learningPathId: session.learningPathId,
      sessionId: session.id,
      eventType: 'socratic_tutoring',
      reasonSummary: escalation.reason,
    });

    res.json({
      session: saved,
      interaction,
    } satisfies TutoringSessionActionResponse);
  })
);

apiRouter.post(
  '/tutoring/sessions/:sessionId/explain',
  asyncHandler(async (req, res) => {
    const parsedBody = MutationTutoringSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid explain request payload.' });
      return;
    }
    const { expectedVersion, clientRequestId } = parsedBody.data;
    const repo = getRepositoryForRequest(req);
    const session = await repo.getTutoringSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Tutoring session not found.' });
      return;
    }
    if (clientRequestId && hasProcessedRequestId(session, clientRequestId)) {
      res.json({
        session,
        idempotentReplay: true,
      } satisfies TutoringSessionActionResponse);
      return;
    }
    if (expectedVersion !== undefined && expectedVersion !== session.version) {
      res.status(409).json({
        error: `Tutoring session version mismatch: expected ${expectedVersion}, current ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }
    if (session.stage === 'worked_solution' && session.workedSolution) {
      res.json({ session } satisfies TutoringSessionActionResponse);
      return;
    }

    assertValidTutoringTransition(session.stage, 'worked_solution');
    const snapshot = await repo.getSnapshot();
    const context = buildAdaptiveLearnerContext({
      snapshot,
      learningPathId: session.learningPathId,
      moduleId: session.moduleId,
      lessonId: session.lessonId,
      competencyId: session.competencyId,
    });
    const adapter = defaultSubjectAdapterRegistry.getAdapter(
      context.instructionalFormat
    );

    const worked = await generateWorkedSolution({
      context,
      session,
      adapter,
      aiClient: options?.socraticTutorAiClient,
    });
    const now = new Date().toISOString();

    const saved = await repo.updateTutoringSession(
      {
        ...session,
        stage: 'worked_solution',
        currentHintLevel: 5,
        maxHintLevelReached: 5,
        substantialAssistanceUsed: true,
        workedSolution: worked,
        turns: appendTutoringTurn(session.turns, {
          id: `turn-${Date.now()}-w`,
          role: 'tutor',
          kind: 'worked_solution',
          stage: 'worked_solution',
          hintLevel: 5,
          content: `${worked.summary}\n\nInvariant: ${worked.keyInvariant}`,
          requestId: clientRequestId,
          createdAt: now,
        }),
        processedRequestIds: appendProcessedRequestId(
          session.processedRequestIds,
          clientRequestId
        ),
        updatedAt: now,
      },
      { expectedVersion: expectedVersion ?? session.version }
    );

    const interaction = await repo.saveTeachingInteraction({
      competencyId: session.competencyId,
      learningPathId: session.learningPathId,
      sessionId: session.id,
      eventType: 'socratic_tutoring',
      reasonSummary:
        'Delivered full worked explanation (hint level 5, substantial assistance). Independent verification required next.',
    });

    res.json({
      session: saved,
      interaction,
    } satisfies TutoringSessionActionResponse);
  })
);

apiRouter.post(
  '/tutoring/sessions/:sessionId/verify',
  asyncHandler(async (req, res) => {
    const parsedBody = MutationTutoringSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid verification start payload.' });
      return;
    }
    const { expectedVersion, clientRequestId } = parsedBody.data;
    const repo = getRepositoryForRequest(req);
    const session = await repo.getTutoringSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Tutoring session not found.' });
      return;
    }
    if (clientRequestId && hasProcessedRequestId(session, clientRequestId)) {
      res.json({
        session,
        idempotentReplay: true,
      } satisfies TutoringSessionActionResponse);
      return;
    }
    if (expectedVersion !== undefined && expectedVersion !== session.version) {
      res.status(409).json({
        error: `Tutoring session version mismatch: expected ${expectedVersion}, current ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }

    assertValidTutoringTransition(session.stage, 'independent_verification');
    const snapshot = await repo.getSnapshot();
    const context = buildAdaptiveLearnerContext({
      snapshot,
      learningPathId: session.learningPathId,
      moduleId: session.moduleId,
      lessonId: session.lessonId,
      competencyId: session.competencyId,
    });
    const adapter = defaultSubjectAdapterRegistry.getAdapter(
      context.instructionalFormat
    );

    const verificationTask = await generateVerificationQuestion({
      context,
      session,
      adapter,
      aiClient: options?.socraticTutorAiClient,
    });
    const now = new Date().toISOString();

    const saved = await repo.updateTutoringSession(
      {
        ...session,
        stage: 'independent_verification',
        verificationTask,
        turns: appendTutoringTurn(session.turns, {
          id: `turn-${Date.now()}-v`,
          role: 'tutor',
          kind: 'verification_prompt',
          stage: 'independent_verification',
          hintLevel: session.currentHintLevel,
          content: `${verificationTask.scenarioContext}\n\n${verificationTask.prompt}`,
          requestId: clientRequestId,
          createdAt: now,
        }),
        processedRequestIds: appendProcessedRequestId(
          session.processedRequestIds,
          clientRequestId
        ),
        updatedAt: now,
      },
      { expectedVersion: expectedVersion ?? session.version }
    );

    const interaction = await repo.saveTeachingInteraction({
      competencyId: session.competencyId,
      learningPathId: session.learningPathId,
      sessionId: session.id,
      eventType: 'socratic_tutoring',
      reasonSummary:
        'Launched fresh independent verification challenge distinct from worked solution.',
    });

    res.json({
      session: saved,
      interaction,
    } satisfies TutoringSessionActionResponse);
  })
);

apiRouter.post(
  '/tutoring/sessions/:sessionId/status',
  asyncHandler(async (req, res) => {
    const parsedBody = UpdateTutoringStatusSchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid session status update payload.' });
      return;
    }
    const { action, expectedVersion, clientRequestId } = parsedBody.data;
    const repo = getRepositoryForRequest(req);
    const session = await repo.getTutoringSession(req.params.sessionId);
    if (!session) {
      res.status(404).json({ error: 'Tutoring session not found.' });
      return;
    }
    if (clientRequestId && hasProcessedRequestId(session, clientRequestId)) {
      res.json({
        session,
        idempotentReplay: true,
      } satisfies TutoringSessionActionResponse);
      return;
    }
    if (expectedVersion !== undefined && expectedVersion !== session.version) {
      res.status(409).json({
        error: `Tutoring session version mismatch: expected ${expectedVersion}, current ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }

    const now = new Date().toISOString();
    const targetStage: TutoringStage =
      action === 'abandon'
        ? 'abandoned'
        : session.verificationTask && !session.verificationTask.completedAt
          ? 'independent_verification'
          : 'questioning';

    assertValidTutoringTransition(session.stage, targetStage);

    const saved = await repo.updateTutoringSession(
      {
        ...session,
        stage: targetStage,
        status: action === 'abandon' ? 'abandoned' : 'active',
        turns: appendTutoringTurn(session.turns, {
          id: `turn-${Date.now()}-sys`,
          role: 'tutor',
          kind: 'system_note',
          stage: targetStage,
          hintLevel: session.currentHintLevel,
          content:
            action === 'abandon'
              ? 'Tutoring session paused and marked abandoned.'
              : 'Tutoring session resumed.',
          requestId: clientRequestId,
          createdAt: now,
        }),
        processedRequestIds: appendProcessedRequestId(
          session.processedRequestIds,
          clientRequestId
        ),
        updatedAt: now,
      },
      { expectedVersion: expectedVersion ?? session.version }
    );

    res.json({ session: saved } satisfies TutoringSessionActionResponse);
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
    const { answers, assisted, sessionId } = req.body ?? {};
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

    const normalizedSessionId =
      typeof sessionId === 'string' && sessionId.trim()
        ? sessionId.trim()
        : undefined;
    await repo.recordAssessmentResult(
      result,
      newGaps,
      normalizedSessionId ? { sessionId: normalizedSessionId } : undefined
    );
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

    const knowledgeNode = (snapshot.knowledgeNodes ?? []).find(
      (n) => n.competencyId === competency.id
    );
    const activeMisconceptions = (snapshot.misconceptions ?? []).filter(
      (m) =>
        m.competencyId === competency.id &&
        m.status !== 'resolved'
    );
    const openGaps = snapshot.knowledgeGaps.filter(
      (g) => !g.resolved && g.competencyId === competency.id
    );

    const reviewPrompt = await generateRetentionPrompt({
      schedule,
      competency,
      learningPath,
      format: requestedFormat,
      recentPrompts,
      knowledgeNode,
      activeMisconceptions,
      openGaps,
      client: options?.retentionAiClient,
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
      sessionId,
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
      client: options?.retentionAiClient,
    });

    const normalizedSessionId =
      typeof sessionId === 'string' && sessionId.trim()
        ? sessionId.trim()
        : undefined;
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
      ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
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

// --- Phase 4.6: Long-Term Retention, Interleaved Revision & Targeted Reassessment Routes ---

apiRouter.get(
  '/retention/plan',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    await repo.ensureReviewSchedules();
    const snapshot = await repo.getSnapshot();
    const learningPathId =
      typeof req.query.learningPathId === 'string' &&
      req.query.learningPathId.trim()
        ? req.query.learningPathId.trim()
        : undefined;

    if (
      learningPathId &&
      !snapshot.learningPaths.some((p) => p.id === learningPathId)
    ) {
      res.status(404).json({
        error: `Learning path ${learningPathId} was not found.`,
        code: 'LEARNING_PATH_NOT_FOUND',
      });
      return;
    }

    const plan = buildRetentionPlan(snapshot, { learningPathId });
    res.json(plan);
  })
);

apiRouter.post(
  '/retention/sessions',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = CreateRetentionRevisionSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid retention revision session request.',
        details: parsed.error.issues.map(
          (i) => `${i.path.join('.')}: ${i.message}`
        ),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const reqId = parsed.data.clientRequestId?.trim();
    if (reqId) {
      const existingList = await repo.listRetentionRevisionSessions({
        learningPathId: parsed.data.learningPathId,
        limit: 20,
      });
      const replay = existingList.find((s) =>
        s.processedRequestIds.includes(reqId)
      );
      if (replay) {
        res.json({
          session: sanitizeRetentionRevisionSessionForClient(replay),
          sessionCategory: 'ordinary_revision_exercise',
          idempotentReplay: true,
        } satisfies RetentionRevisionActionResponse);
        return;
      }
    }

    await repo.ensureReviewSchedules();
    const snapshot = await repo.getSnapshot();

    const planned = buildRevisionSessionSlots({
      snapshot,
      learningPathId: parsed.data.learningPathId,
      workflowMode: parsed.data.workflowMode,
      competencyIds: parsed.data.competencyIds,
      scheduleIds: parsed.data.scheduleIds,
      targetItemCount: parsed.data.targetItemCount,
      preferredFormats: parsed.data.preferredFormats,
    });

    const recentSessions = await repo.listRetentionRevisionSessions({
      learningPathId: parsed.data.learningPathId,
      limit: 6,
    });
    const recentFingerprints = Array.from(
      new Set(recentSessions.flatMap((s) => s.recentFingerprints ?? []))
    ).slice(0, 20);

    const pathCompetencies = snapshot.competencies.filter(
      (c) => c.learningPathId === planned.learningPath.id
    );

    const generated = await generateRetentionRevisionItems({
      learningPath: planned.learningPath,
      workflowMode: parsed.data.workflowMode,
      slots: planned.slots,
      competencies: pathCompetencies,
      recentFingerprints,
      client: options?.retentionAiClient ?? options?.practiceAiClient,
    });

    const now = new Date().toISOString();
    const session: RetentionRevisionSession = {
      id: `ret-sess-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      userId: snapshot.user.id,
      learningPathId: planned.learningPath.id,
      learningPathTitle: planned.learningPath.title,
      subject: planned.learningPath.subject,
      instructionalFormat: planned.adapter.format,
      title: parsed.data.title?.trim() || planned.title,
      workflowMode: parsed.data.workflowMode,
      sessionCategory: 'ordinary_revision_exercise',
      status: 'active',
      currentSlotIndex: 0,
      slots: generated.slots,
      attempts: [],
      recentFingerprints: generated.fingerprints,
      version: 1,
      processedRequestIds: reqId ? [reqId] : [],
      createdAt: now,
      updatedAt: now,
    };

    const saved = await repo.createRetentionRevisionSession(session);
    res.status(201).json({
      session: sanitizeRetentionRevisionSessionForClient(saved),
      sessionCategory: 'ordinary_revision_exercise',
      idempotentReplay: false,
    } satisfies RetentionRevisionActionResponse);
  })
);

apiRouter.get(
  '/retention/sessions',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const workflowMode =
      req.query.workflowMode === 'spaced_practice' ||
      req.query.workflowMode === 'interleaved_revision' ||
      req.query.workflowMode === 'overdue_review'
        ? (req.query.workflowMode as RetentionRevisionSessionMode)
        : undefined;
    const status =
      req.query.status === 'active' ||
      req.query.status === 'completed' ||
      req.query.status === 'abandoned'
        ? (req.query.status as RetentionRevisionSessionStatus)
        : undefined;
    const limitRaw =
      typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;

    const sessions = await repo.listRetentionRevisionSessions({
      learningPathId:
        typeof req.query.learningPathId === 'string'
          ? req.query.learningPathId
          : undefined,
      workflowMode,
      status,
      limit:
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.max(1, Math.min(50, Math.floor(limitRaw)))
          : 25,
    });

    res.json({
      sessions: sessions.map(sanitizeRetentionRevisionSessionForClient),
    });
  })
);

apiRouter.get(
  '/retention/sessions/:sessionId',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }
    const repo = getRepositoryForRequest(req);
    const session = await repo.getRetentionRevisionSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({
        error: 'Retention revision session not found.',
        code: 'RETENTION_SESSION_NOT_FOUND',
      });
      return;
    }
    res.json({
      session: sanitizeRetentionRevisionSessionForClient(session),
      sessionCategory: 'ordinary_revision_exercise',
    } satisfies RetentionRevisionActionResponse);
  })
);

apiRouter.post(
  '/retention/sessions/:sessionId/hint',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = RetentionHintSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid retention hint request.',
        details: parsed.error.issues.map(
          (i) => `${i.path.join('.')}: ${i.message}`
        ),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getRetentionRevisionSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({
        error: 'Retention revision session not found.',
        code: 'RETENTION_SESSION_NOT_FOUND',
      });
      return;
    }

    const reqId = parsed.data.clientRequestId?.trim();
    if (reqId && session.processedRequestIds.includes(reqId)) {
      res.json({
        session: sanitizeRetentionRevisionSessionForClient(session),
        sessionCategory: 'ordinary_revision_exercise',
        idempotentReplay: true,
      } satisfies RetentionRevisionActionResponse);
      return;
    }

    if (
      typeof parsed.data.expectedVersion === 'number' &&
      parsed.data.expectedVersion !== session.version
    ) {
      res.status(409).json({
        error: `Retention revision session version mismatch: expected ${parsed.data.expectedVersion}, found ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }

    if (session.status !== 'active') {
      res.status(409).json({
        error: `Cannot request hints when session is "${session.status}".`,
        code: 'RETENTION_SESSION_NOT_ACTIVE',
      });
      return;
    }

    const targetSlotIndex = parsed.data.slotIndex ?? session.currentSlotIndex;
    const slot = session.slots[targetSlotIndex];
    if (!slot || !slot.exercise) {
      res.status(400).json({
        error: `Revision slot ${targetSlotIndex} is unavailable.`,
        code: 'INVALID_RETENTION_SLOT',
      });
      return;
    }

    const nextHintCount = parsed.data.requestWorkedSolution
      ? slot.hintsRevealedCount
      : Math.min(slot.exercise.hints.length, slot.hintsRevealedCount + 1);
    const nextWorked =
      slot.workedSolutionRevealed || Boolean(parsed.data.requestWorkedSolution);

    const updatedSlots = session.slots.map((s) =>
      s.slotIndex === targetSlotIndex
        ? {
            ...s,
            hintsRevealedCount: nextHintCount,
            workedSolutionRevealed: nextWorked,
          }
        : s
    );

    const saved = await repo.updateRetentionRevisionSession(
      {
        ...session,
        slots: updatedSlots,
        processedRequestIds: reqId
          ? [...session.processedRequestIds, reqId]
          : session.processedRequestIds,
        updatedAt: new Date().toISOString(),
      },
      { expectedVersion: parsed.data.expectedVersion ?? session.version }
    );

    res.json({
      session: sanitizeRetentionRevisionSessionForClient(saved),
      sessionCategory: 'ordinary_revision_exercise',
      idempotentReplay: false,
    } satisfies RetentionRevisionActionResponse);
  })
);

apiRouter.post(
  '/retention/sessions/:sessionId/submit',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = SubmitRetentionRevisionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid retention revision submission payload.',
        details: parsed.error.issues.map(
          (i) => `${i.path.join('.')}: ${i.message}`
        ),
      });
      return;
    }

    const sub = parsed.data.submission as PracticeSubmissionPayload;
    const hasAnswer =
      Boolean(sub.textResponse?.trim()) ||
      Boolean(sub.numericResponse?.trim()) ||
      Boolean(sub.codeResponse?.trim()) ||
      Boolean(sub.selectedOptionIds && sub.selectedOptionIds.length > 0);
    if (!hasAnswer) {
      res.status(400).json({
        error:
          'Provide a response (textResponse, selectedOptionIds, numericResponse, or codeResponse) before submitting.',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getRetentionRevisionSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({
        error: 'Retention revision session not found.',
        code: 'RETENTION_SESSION_NOT_FOUND',
      });
      return;
    }

    const targetSlotIndex = parsed.data.slotIndex ?? session.currentSlotIndex;
    const reqId = parsed.data.clientRequestId?.trim();
    if (reqId && session.processedRequestIds.includes(reqId)) {
      const replayAttempt = [...session.attempts]
        .reverse()
        .find((a) => a.slotIndex === targetSlotIndex);
      res.json({
        session: sanitizeRetentionRevisionSessionForClient(session),
        sessionCategory: 'ordinary_revision_exercise',
        attempt: replayAttempt,
        idempotentReplay: true,
      } satisfies RetentionRevisionActionResponse);
      return;
    }

    if (
      typeof parsed.data.expectedVersion === 'number' &&
      parsed.data.expectedVersion !== session.version
    ) {
      res.status(409).json({
        error: `Retention revision session version mismatch: expected ${parsed.data.expectedVersion}, found ${session.version}.`,
        code: 'CONCURRENT_SESSION_UPDATE',
      });
      return;
    }

    if (session.status !== 'active') {
      res.status(409).json({
        error: `Cannot submit to revision session in status "${session.status}".`,
        code: 'RETENTION_SESSION_NOT_ACTIVE',
      });
      return;
    }

    const slot = session.slots[targetSlotIndex];
    if (!slot || !slot.exercise) {
      res.status(400).json({
        error: `Revision slot ${targetSlotIndex} does not have an active exercise.`,
        code: 'INVALID_RETENTION_SLOT',
      });
      return;
    }
    if (slot.submitted) {
      res.status(409).json({
        error: `Revision slot ${targetSlotIndex} has already been submitted.`,
        code: 'RETENTION_SLOT_ALREADY_SUBMITTED',
      });
      return;
    }

    const assistanceLevel = slot.workedSolutionRevealed
      ? 'worked_solution'
      : slot.hintsRevealedCount >= 2
        ? 'substantial_assistance'
        : slot.hintsRevealedCount === 1 || Boolean(parsed.data.assisted)
          ? 'small_hint'
          : 'independent';

    const evaluation = await evaluatePracticeSubmission({
      exercise: slot.exercise,
      submission: sub,
      subject: session.subject,
      attemptId: `ret-att-${Date.now()}-${targetSlotIndex}`,
      client: options?.retentionAiClient ?? options?.practiceAiClient,
      sandboxRunner: options?.practiceSandboxRunner,
    });

    const recorded = await repo.recordRevisionItemAttempt({
      sessionId: session.id,
      slotIndex: targetSlotIndex,
      submission: sub,
      evaluation,
      assistanceLevel,
      expectedVersion: parsed.data.expectedVersion ?? session.version,
      clientRequestId: reqId,
    });

    const requiresFormalReassessment = Boolean(
      recorded.knowledgeNode?.freshnessStatus === 'needs_reassessment' ||
        (recorded.competency?.retentionFailureStreak ?? 0) >= 2
    );

    res.json({
      session: sanitizeRetentionRevisionSessionForClient(recorded.session),
      sessionCategory: 'ordinary_revision_exercise',
      attempt: recorded.attempt,
      schedule: recorded.schedule,
      competency: recorded.competency,
      evidence: recorded.evidence,
      knowledgeNode: recorded.knowledgeNode,
      gapCreated: recorded.gapCreated,
      requiresFormalReassessment,
      idempotentReplay: recorded.idempotentReplay,
    } satisfies RetentionRevisionActionResponse);
  })
);

apiRouter.post(
  '/retention/sessions/:sessionId/status',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = RetentionSessionStatusSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid retention session status update.',
        details: parsed.error.issues.map(
          (i) => `${i.path.join('.')}: ${i.message}`
        ),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getRetentionRevisionSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({
        error: 'Retention revision session not found.',
        code: 'RETENTION_SESSION_NOT_FOUND',
      });
      return;
    }

    const reqId = parsed.data.clientRequestId?.trim();
    if (reqId && session.processedRequestIds.includes(reqId)) {
      res.json({
        session: sanitizeRetentionRevisionSessionForClient(session),
        sessionCategory: 'ordinary_revision_exercise',
        idempotentReplay: true,
      } satisfies RetentionRevisionActionResponse);
      return;
    }

    const nextStatus: RetentionRevisionSessionStatus =
      parsed.data.action === 'complete'
        ? 'completed'
        : parsed.data.action === 'abandon'
          ? 'abandoned'
          : 'active';

    const now = new Date().toISOString();
    const saved = await repo.updateRetentionRevisionSession(
      {
        ...session,
        status: nextStatus,
        processedRequestIds: reqId
          ? [...session.processedRequestIds, reqId]
          : session.processedRequestIds,
        updatedAt: now,
        ...(nextStatus === 'completed'
          ? { completedAt: session.completedAt ?? now }
          : {}),
      },
      { expectedVersion: parsed.data.expectedVersion ?? session.version }
    );

    res.json({
      session: sanitizeRetentionRevisionSessionForClient(saved),
      sessionCategory: 'ordinary_revision_exercise',
      idempotentReplay: false,
    } satisfies RetentionRevisionActionResponse);
  })
);

// --- Stage 5: Practical Sandboxed Coding Labs Routes ---

function normalizeOptionalLabContextId(
  raw: unknown,
  fieldName: string
): { value?: string; error?: string } {
  if (raw === undefined || raw === null) {
    return {};
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return { error: `${fieldName} must be a non-empty string when provided.` };
  }
  return { value: raw.trim() };
}

function resolveUniqueActiveLearningPathId(
  learningPaths: LearningPath[]
): string | undefined {
  const activePaths = learningPaths.filter((p) => p.status === 'active');
  if (activePaths.length === 1) {
    return activePaths[0].id;
  }
  if (activePaths.length === 0 && learningPaths.length === 1) {
    return learningPaths[0].id;
  }
  return undefined;
}

apiRouter.get(
  '/labs/exercises',
  asyncHandler(async (req, res) => {
    const pathIdQuery = normalizeOptionalLabContextId(
      req.query.learningPathId,
      'learningPathId'
    );
    if (pathIdQuery.error) {
      res.status(400).json({ error: pathIdQuery.error });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();
    const ownedPathsById = new Map(
      snapshot.learningPaths.map((p) => [p.id, p])
    );

    if (pathIdQuery.value && !ownedPathsById.has(pathIdQuery.value)) {
      res
        .status(404)
        .json({ error: 'Learning path not found for active learner.' });
      return;
    }

    const scopedPathId =
      pathIdQuery.value ?? resolveUniqueActiveLearningPathId(snapshot.learningPaths);
    const ownedCompetencies = snapshot.competencies.filter((c) =>
      ownedPathsById.has(c.learningPathId)
    );
    const candidateCompetencies = scopedPathId
      ? ownedCompetencies.filter((c) => c.learningPathId === scopedPathId)
      : ownedCompetencies;

    const publicExercises = getPublicLabExercises();
    const exercises = [];
    for (const ex of publicExercises) {
      if (!ex.competencyCode) {
        exercises.push(ex);
        continue;
      }
      const matches = candidateCompetencies.filter(
        (c) => c.code === ex.competencyCode
      );
      if (matches.length > 1 && pathIdQuery.value) {
        res.status(409).json({
          error: `Ambiguous target competency: multiple competencies share code "${ex.competencyCode}" in learning path "${pathIdQuery.value}".`,
        });
        return;
      }
      if (matches.length === 1) {
        exercises.push({
          ...ex,
          competencyId: matches[0].id,
          learningPathId: matches[0].learningPathId,
        });
      } else {
        // Leave unbound rather than silently choosing the first cross-path match
        exercises.push(ex);
      }
    }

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
      assisted,
      sessionId,
    } = (req.body ?? {}) as {
      exerciseId?: string;
      exerciseTitle?: string;
      language?: LabLanguage;
      files?: LabFile[];
      learningPathId?: string;
      competencyId?: string;
      assisted?: boolean;
      sessionId?: string;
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

    const pathIdInput = normalizeOptionalLabContextId(
      learningPathId,
      'learningPathId'
    );
    if (pathIdInput.error) {
      res.status(400).json({ error: pathIdInput.error });
      return;
    }
    const compIdInput = normalizeOptionalLabContextId(
      competencyId,
      'competencyId'
    );
    if (compIdInput.error) {
      res.status(400).json({ error: compIdInput.error });
      return;
    }

    const snapshot = await repo.getSnapshot();
    const ownedPathsById = new Map(
      snapshot.learningPaths.map((p) => [p.id, p])
    );
    const ownedCompetencies = snapshot.competencies.filter((c) =>
      ownedPathsById.has(c.learningPathId)
    );
    const ownedCompetenciesById = new Map(
      ownedCompetencies.map((c) => [c.id, c])
    );

    if (pathIdInput.value && !ownedPathsById.has(pathIdInput.value)) {
      res
        .status(404)
        .json({ error: 'Learning path not found for active learner.' });
      return;
    }

    const selectedComp = compIdInput.value
      ? ownedCompetenciesById.get(compIdInput.value)
      : undefined;
    if (compIdInput.value && !selectedComp) {
      res
        .status(404)
        .json({ error: 'Competency not found for active learner.' });
      return;
    }
    if (
      selectedComp &&
      pathIdInput.value &&
      selectedComp.learningPathId !== pathIdInput.value
    ) {
      res.status(400).json({
        error:
          'Selected competency does not belong to the specified learning path.',
      });
      return;
    }

    const exMeta = exerciseId ? findExerciseById(exerciseId) : undefined;
    let resolvedCompId = selectedComp?.id;
    let resolvedPathId = pathIdInput.value ?? selectedComp?.learningPathId;

    if (!resolvedCompId && exMeta?.competencyCode) {
      const targetPathId =
        pathIdInput.value ?? resolveUniqueActiveLearningPathId(snapshot.learningPaths);
      const candidates = targetPathId
        ? ownedCompetencies.filter(
            (c) =>
              c.learningPathId === targetPathId &&
              c.code === exMeta.competencyCode
          )
        : ownedCompetencies.filter((c) => c.code === exMeta.competencyCode);

      if (candidates.length > 1) {
        const distinctPaths = Array.from(
          new Set(candidates.map((c) => c.learningPathId))
        );
        res.status(409).json({
          error:
            distinctPaths.length > 1
              ? `Ambiguous target competency: code "${exMeta.competencyCode}" exists across multiple learning paths (${distinctPaths.join(', ')}). Specify learningPathId or competencyId.`
              : `Ambiguous target competency: multiple competencies share code "${exMeta.competencyCode}" in learning path "${distinctPaths[0]}". Specify competencyId explicitly.`,
        });
        return;
      }

      if (candidates.length === 1) {
        resolvedCompId = candidates[0].id;
        resolvedPathId = resolvedPathId ?? candidates[0].learningPathId;
      } else if (targetPathId) {
        resolvedPathId = resolvedPathId ?? targetPathId;
      }
    } else if (!resolvedPathId) {
      resolvedPathId = resolveUniqueActiveLearningPathId(snapshot.learningPaths);
    }

    const submissionId = `labsub-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    const executionResult = await executeLabInSandbox({
      submissionId,
      exerciseId: exerciseId || 'custom-lab',
      language,
      files,
    });

    const normalizedSessionId =
      typeof sessionId === 'string' && sessionId.trim()
        ? sessionId.trim()
        : undefined;
    const recorded = await repo.recordLabSubmission({
      exerciseId: exerciseId || 'custom-lab',
      exerciseTitle: exerciseTitle || exMeta?.title || 'Practical Lab Exercise',
      learningPathId: resolvedPathId,
      competencyId: resolvedCompId,
      language,
      files,
      executionResult,
      assisted: Boolean(assisted),
      ...(normalizedSessionId ? { sessionId: normalizedSessionId } : {}),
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

// ============================================================================
// Phase 4.3 — Adaptive Practice Engine API Routes
// ============================================================================

apiRouter.get(
  '/practice/sessions',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const statusRaw =
      typeof req.query.status === 'string' ? req.query.status : undefined;
    const validStatus: PracticeSessionStatus | undefined =
      statusRaw === 'active' ||
      statusRaw === 'completed' ||
      statusRaw === 'abandoned'
        ? statusRaw
        : undefined;
    const limitRaw =
      typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;

    const sessions = await repo.listPracticeSessions({
      learningPathId:
        typeof req.query.learningPathId === 'string'
          ? req.query.learningPathId
          : undefined,
      moduleId:
        typeof req.query.moduleId === 'string' ? req.query.moduleId : undefined,
      lessonId:
        typeof req.query.lessonId === 'string' ? req.query.lessonId : undefined,
      competencyId:
        typeof req.query.competencyId === 'string'
          ? req.query.competencyId
          : undefined,
      status: validStatus,
      limit:
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.max(1, Math.min(50, Math.floor(limitRaw)))
          : 20,
    });

    res.json({
      sessions: sessions.map(sanitizePracticeSessionForClient),
    });
  })
);

apiRouter.post(
  '/practice/sessions',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = StartPracticeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid practice session request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const input = parsed.data;
    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();
    const allSessions = await repo.listPracticeSessions({
      learningPathId: input.learningPathId,
      limit: 50,
    });

    let practiceContext;
    try {
      practiceContext = buildAdaptivePracticeContext(snapshot, {
        userId: snapshot.user.id,
        learningPathId: input.learningPathId,
        moduleId: input.moduleId,
        lessonId: input.lessonId,
        competencyId: input.competencyId,
        practiceSessions: allSessions,
      });
    } catch (err) {
      if (err instanceof AdaptiveContextError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      throw err;
    }

    const base = practiceContext.baseContext;

    // Idempotent replay or resume existing active session unless forceNew
    if (!input.forceNew) {
      const existingActive = allSessions.find(
        (s) =>
          s.status === 'active' &&
          s.learningPathId === base.learningPathId &&
          s.moduleId === base.moduleId &&
          s.lessonId === base.lessonId &&
          s.competencyId === base.targetCompetency.id &&
          s.currentExercise !== null
      );
      if (existingActive) {
        const resp: PracticeSessionActionResponse = {
          session: sanitizePracticeSessionForClient(existingActive),
          resumed: true,
        };
        res.json(resp);
        return;
      }
    }

    const nowIso = new Date().toISOString();
    const selectionDecision = selectAdaptivePractice(practiceContext, {
      preferredMode: input.preferredMode as PracticeMode | undefined,
      nowIso,
    });

    const recentPrompts = allSessions
      .filter((s) => s.competencyId === base.targetCompetency.id)
      .flatMap((s) => [
        ...(s.currentExercise ? [s.currentExercise.prompt] : []),
        ...s.attempts.map((a) => a.promptSummary),
      ])
      .slice(0, 8);

    const exercise = await generateAdaptivePracticeExercise({
      context: practiceContext,
      decision: selectionDecision,
      recentPrompts,
      client: options?.practiceAiClient,
      nowIso,
    });

    const newSession: PracticeSession = {
      id: `prac-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: base.userId,
      learningPathId: base.learningPathId,
      moduleId: base.moduleId,
      lessonId: base.lessonId,
      competencyId: base.targetCompetency.id,
      competencyCode: base.targetCompetency.code,
      competencyTitle: base.targetCompetency.title,
      subject: base.subject,
      instructionalFormat: base.instructionalFormat,
      status: 'active',
      currentMode: selectionDecision.mode,
      currentDifficulty: selectionDecision.difficulty,
      currentAssistanceLevel: 'independent',
      currentHintIndex: 0,
      workedSolutionRevealedForCurrent: false,
      currentExerciseSubmitted: false,
      currentExercise: exercise,
      attempts: [],
      recentFingerprints: [exercise.patternFingerprint],
      version: 1,
      processedRequestIds: input.clientRequestId ? [input.clientRequestId] : [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const saved = await repo.createPracticeSession(newSession);
    const interaction = await repo.saveTeachingInteraction({
      competencyId: saved.competencyId,
      learningPathId: saved.learningPathId,
      sessionId: saved.id,
      eventType: 'adaptive_practice',
      ruleId: selectionDecision.orchestratorDecision.ruleId,
      action: selectionDecision.orchestratorDecision.action,
      reasonSummary: `Started adaptive ${selectionDecision.mode} practice (${selectionDecision.difficulty}, ${selectionDecision.format}): ${selectionDecision.rationale}`,
      occurredAt: nowIso,
    });

    const resp: PracticeSessionActionResponse = {
      session: sanitizePracticeSessionForClient(saved),
      selectionDecision,
      resumed: false,
      interaction,
    };
    res.status(201).json(resp);
  })
);

apiRouter.get(
  '/practice/sessions/:sessionId',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }
    const repo = getRepositoryForRequest(req);
    const session = await repo.getPracticeSession(String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ error: 'Practice session not found.' });
      return;
    }
    res.json({ session: sanitizePracticeSessionForClient(session) });
  })
);

apiRouter.post(
  '/practice/sessions/:sessionId/next',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = NextPracticeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid next-exercise request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getPracticeSession(String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ error: 'Practice session not found.' });
      return;
    }

    if (
      parsed.data.clientRequestId &&
      session.processedRequestIds.includes(parsed.data.clientRequestId)
    ) {
      res.json({
        session: sanitizePracticeSessionForClient(session),
        idempotentReplay: true,
      } satisfies PracticeSessionActionResponse);
      return;
    }

    if (session.status !== 'active') {
      res.status(409).json({
        error: `Cannot generate next exercise while practice session is ${session.status}. Resume the session first.`,
        code: 'INVALID_PRACTICE_STATE',
      });
      return;
    }

    if (
      typeof parsed.data.expectedVersion === 'number' &&
      parsed.data.expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Practice session ${session.id} version mismatch: expected ${parsed.data.expectedVersion}, found ${session.version}.`
      );
    }

    const snapshot = await repo.getSnapshot();
    const allSessions = await repo.listPracticeSessions({
      learningPathId: session.learningPathId,
      limit: 50,
    });
    const practiceContext = buildAdaptivePracticeContext(snapshot, {
      userId: session.userId,
      learningPathId: session.learningPathId,
      moduleId: session.moduleId,
      lessonId: session.lessonId,
      competencyId: session.competencyId,
      practiceSessions: allSessions,
    });

    const nowIso = new Date().toISOString();
    const selectionDecision = selectAdaptivePractice(practiceContext, {
      preferredMode: parsed.data.preferredMode as PracticeMode | undefined,
      nowIso,
    });

    const recentPrompts = [
      ...(session.currentExercise ? [session.currentExercise.prompt] : []),
      ...session.attempts.map((a) => a.promptSummary),
    ].slice(0, 10);

    const exercise = await generateAdaptivePracticeExercise({
      context: practiceContext,
      decision: selectionDecision,
      recentPrompts,
      client: options?.practiceAiClient,
      nowIso,
    });

    const nextSession: PracticeSession = {
      ...session,
      currentMode: selectionDecision.mode,
      currentDifficulty: selectionDecision.difficulty,
      currentAssistanceLevel: 'independent',
      currentHintIndex: 0,
      workedSolutionRevealedForCurrent: false,
      currentExerciseSubmitted: false,
      currentExercise: exercise,
      recentFingerprints: [
        ...session.recentFingerprints,
        exercise.patternFingerprint,
      ],
      processedRequestIds: appendProcessedRequestId(
        session.processedRequestIds,
        parsed.data.clientRequestId
      ),
      updatedAt: nowIso,
    };

    const saved = await repo.updatePracticeSession(nextSession, {
      expectedVersion: parsed.data.expectedVersion ?? session.version,
    });
    const interaction = await repo.saveTeachingInteraction({
      competencyId: saved.competencyId,
      learningPathId: saved.learningPathId,
      sessionId: saved.id,
      eventType: 'adaptive_practice',
      ruleId: selectionDecision.orchestratorDecision.ruleId,
      action: selectionDecision.orchestratorDecision.action,
      reasonSummary: `Selected next ${selectionDecision.mode} exercise (${selectionDecision.difficulty}, ${selectionDecision.format}): ${selectionDecision.rationale}`,
      occurredAt: nowIso,
    });

    res.json({
      session: sanitizePracticeSessionForClient(saved),
      selectionDecision,
      interaction,
    } satisfies PracticeSessionActionResponse);
  })
);

apiRouter.post(
  '/practice/sessions/:sessionId/submit',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = SubmitPracticeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid practice answer submission.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getPracticeSession(String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ error: 'Practice session not found.' });
      return;
    }

    const { submission, expectedVersion, clientRequestId } = parsed.data;

    // Idempotent duplicate submission protection (prevents duplicate evidence & confidence inflation)
    if (
      clientRequestId &&
      session.processedRequestIds.includes(clientRequestId)
    ) {
      const matchingAttempt =
        session.attempts.find((a) => a.requestId === clientRequestId) ??
        session.attempts[session.attempts.length - 1];
      res.json({
        session: sanitizePracticeSessionForClient(session),
        latestAttempt: matchingAttempt,
        idempotentReplay: true,
      } satisfies PracticeSessionActionResponse);
      return;
    }

    if (session.status !== 'active') {
      res.status(409).json({
        error: `Practice session is ${session.status}. Resume the session before submitting.`,
        code: 'INVALID_PRACTICE_STATE',
      });
      return;
    }

    if (!session.currentExercise) {
      res.status(400).json({
        error: 'No active practice exercise to submit. Request the next exercise first.',
      });
      return;
    }

    if (session.currentExerciseSubmitted) {
      res.status(409).json({
        error:
          'This exercise has already been submitted. Request the next recommended exercise to continue.',
        code: 'EXERCISE_ALREADY_SUBMITTED',
      });
      return;
    }

    if (
      typeof expectedVersion === 'number' &&
      expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Practice session ${session.id} version mismatch: expected ${expectedVersion}, found ${session.version}.`
      );
    }

    const exercise = session.currentExercise;
    const hasAnswer =
      (exercise.format === 'multiple_choice' ||
        exercise.format === 'multiple_select')
        ? (submission.selectedOptionIds?.length ?? 0) > 0
        : exercise.format === 'numerical'
          ? Boolean((submission.numericResponse ?? submission.textResponse ?? '').trim())
          : exercise.format === 'code_writing' || exercise.format === 'debugging'
            ? Boolean((submission.codeResponse ?? submission.textResponse ?? '').trim())
            : Boolean((submission.textResponse ?? '').trim());

    if (!hasAnswer) {
      res.status(400).json({
        error: 'Please enter or select an answer before submitting.',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    const attemptId = `patt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const evaluation = await evaluatePracticeSubmission({
      exercise,
      submission,
      subject: session.subject,
      attemptId,
      client: options?.practiceAiClient,
      sandboxRunner: options?.practiceSandboxRunner,
      nowIso,
    });

    const assistanceLevel = classifyPracticeAssistance({
      hintsRevealedCount: session.currentHintIndex,
      workedSolutionViewed: session.workedSolutionRevealedForCurrent,
    });

    // Record detected misconceptions into the Phase 4.0 misconception store
    const misconceptionIdsRecorded: string[] = [];
    if (evaluation.detectedMisconceptions.length > 0) {
      const existingMisconceptions = await repo.listMisconceptions({
        competencyId: exercise.targetCompetencyId,
        includeResolved: true,
      });
      for (const detected of evaluation.detectedMisconceptions) {
        const match = existingMisconceptions.find(
          (m) => m.label.toLowerCase() === detected.label.toLowerCase()
        );
        if (match && match.status !== 'resolved') {
          const updated = await repo.saveMisconception({
            ...match,
            occurrenceCount: match.occurrenceCount + 1,
            lastUpdatedAt: nowIso,
            recomputeNode: true,
          });
          misconceptionIdsRecorded.push(updated.id);
        } else if (match && match.status === 'resolved') {
          const recurred = await repo.transitionMisconception(
            match.id,
            're_detect',
            nowIso
          );
          misconceptionIdsRecorded.push(recurred.id);
        } else {
          const created = await repo.saveMisconception({
            id: `mis-prac-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            competencyId: exercise.targetCompetencyId,
            learningPathId: session.learningPathId,
            subject: session.subject,
            label: detected.label,
            description: detected.description,
            severity: detected.severity,
            status: 'open',
            occurrenceCount: 1,
            detectedAt: nowIso,
            lastUpdatedAt: nowIso,
            recomputeNode: true,
          });
          misconceptionIdsRecorded.push(created.id);
        }
      }
    }

    // Record Phase 4.0 competency evidence ONLY when eligible under provenance rules
    const evidenceSpec = mapPracticeAttemptToEvidenceSpec({
      exercise,
      evaluation,
      assistanceLevel,
      attemptId,
    });

    let evidenceRecorded: CompetencyEvidence | undefined;
    let updatedKnowledgeNode: PersistedKnowledgeNode | undefined;

    if (evidenceSpec.shouldRecord) {
      const recorded = await repo.recordCompetencyEvidence({
        competencyId: evidenceSpec.competencyId,
        sourceType: evidenceSpec.sourceType,
        sourceId: attemptId,
        verificationType: evidenceSpec.verificationType,
        assisted: evidenceSpec.assisted,
        evidenceScope: evidenceSpec.evidenceScope,
        dimension: evidenceSpec.dimension,
        score: evidenceSpec.score,
        passed: evidenceSpec.passed,
        summary: evidenceSpec.summary,
        sessionId: session.id,
        createdAt: nowIso,
      });
      evidenceRecorded = recorded.evidence;
      updatedKnowledgeNode = recorded.knowledgeNode;
    }

    const attemptRecord: PracticeAttemptRecord = {
      id: attemptId,
      exerciseId: exercise.id,
      exerciseTitle: exercise.title,
      mode: exercise.mode,
      difficulty: exercise.difficulty,
      format: exercise.format,
      targetCompetencyId: exercise.targetCompetencyId,
      promptSummary: exercise.prompt.slice(0, 260),
      patternFingerprint: exercise.patternFingerprint,
      submission,
      assistanceLevel,
      hintsUsedCount: session.currentHintIndex,
      workedSolutionViewedBeforeSubmit: session.workedSolutionRevealedForCurrent,
      evaluation,
      evidenceRecorded: Boolean(evidenceRecorded),
      ...(evidenceRecorded ? { evidenceId: evidenceRecorded.id } : {}),
      evidenceReason: evidenceSpec.reason,
      misconceptionIdsRecorded,
      ...(clientRequestId ? { requestId: clientRequestId } : {}),
      submittedAt: nowIso,
    };

    const updatedSession: PracticeSession = {
      ...session,
      currentAssistanceLevel: assistanceLevel,
      currentExerciseSubmitted: true,
      attempts: [...session.attempts, attemptRecord],
      recentFingerprints: [
        ...session.recentFingerprints,
        exercise.patternFingerprint,
      ],
      processedRequestIds: appendProcessedRequestId(
        session.processedRequestIds,
        clientRequestId
      ),
      updatedAt: nowIso,
    };

    const saved = await repo.updatePracticeSession(updatedSession, {
      expectedVersion: expectedVersion ?? session.version,
    });

    const interaction = await repo.saveTeachingInteraction({
      competencyId: saved.competencyId,
      learningPathId: saved.learningPathId,
      sessionId: saved.id,
      eventType: 'adaptive_practice',
      evidenceId: evidenceRecorded?.id,
      reasonSummary: `Submitted ${exercise.mode} practice "${exercise.title}" (${evaluation.outcome}, ${evaluation.scorePercent}%, ${assistanceLevel}). ${evidenceSpec.reason}`,
      occurredAt: nowIso,
    });

    res.json({
      session: sanitizePracticeSessionForClient(saved),
      latestAttempt: attemptRecord,
      ...(evidenceRecorded ? { evidenceRecorded } : {}),
      ...(updatedKnowledgeNode ? { updatedKnowledgeNode } : {}),
      interaction,
    } satisfies PracticeSessionActionResponse);
  })
);

apiRouter.get(
  '/practice/sessions/:sessionId/attempts/:attemptId/feedback',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }
    const repo = getRepositoryForRequest(req);
    const session = await repo.getPracticeSession(String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ error: 'Practice session not found.' });
      return;
    }
    const attempt = session.attempts.find(
      (a) => a.id === String(req.params.attemptId)
    );
    if (!attempt) {
      res.status(404).json({ error: 'Practice attempt not found.' });
      return;
    }
    res.json({
      attempt,
      evaluation: attempt.evaluation,
    });
  })
);

apiRouter.post(
  '/practice/sessions/:sessionId/hint',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = PracticeHintSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid practice hint request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getPracticeSession(String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ error: 'Practice session not found.' });
      return;
    }

    const { requestWorkedSolution, expectedVersion, clientRequestId } = parsed.data;
    if (
      clientRequestId &&
      session.processedRequestIds.includes(clientRequestId)
    ) {
      res.json({
        session: sanitizePracticeSessionForClient(session),
        idempotentReplay: true,
      } satisfies PracticeSessionActionResponse);
      return;
    }

    if (session.status !== 'active' || !session.currentExercise) {
      res.status(409).json({
        error: 'No active exercise available for hints.',
        code: 'INVALID_PRACTICE_STATE',
      });
      return;
    }

    if (
      typeof expectedVersion === 'number' &&
      expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Practice session ${session.id} version mismatch: expected ${expectedVersion}, found ${session.version}.`
      );
    }

    const nowIso = new Date().toISOString();
    const totalHints = session.currentExercise.hints.length;
    let nextHintIndex = session.currentHintIndex;
    let workedRevealed = session.workedSolutionRevealedForCurrent;

    if (requestWorkedSolution || nextHintIndex >= totalHints) {
      workedRevealed = true;
      nextHintIndex = totalHints;
    } else {
      nextHintIndex = Math.min(totalHints, nextHintIndex + 1);
    }

    const nextAssistance = classifyPracticeAssistance({
      hintsRevealedCount: nextHintIndex,
      workedSolutionViewed: workedRevealed,
    });

    const updated: PracticeSession = {
      ...session,
      currentHintIndex: nextHintIndex,
      workedSolutionRevealedForCurrent: workedRevealed,
      currentAssistanceLevel: nextAssistance,
      processedRequestIds: appendProcessedRequestId(
        session.processedRequestIds,
        clientRequestId
      ),
      updatedAt: nowIso,
    };

    const saved = await repo.updatePracticeSession(updated, {
      expectedVersion: expectedVersion ?? session.version,
    });

    res.json({
      session: sanitizePracticeSessionForClient(saved),
    } satisfies PracticeSessionActionResponse);
  })
);

apiRouter.post(
  '/practice/sessions/:sessionId/status',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = PracticeStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid practice session status request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getPracticeSession(String(req.params.sessionId));
    if (!session) {
      res.status(404).json({ error: 'Practice session not found.' });
      return;
    }

    const { action, expectedVersion, clientRequestId } = parsed.data;
    if (
      clientRequestId &&
      session.processedRequestIds.includes(clientRequestId)
    ) {
      res.json({
        session: sanitizePracticeSessionForClient(session),
        idempotentReplay: true,
      } satisfies PracticeSessionActionResponse);
      return;
    }

    if (
      typeof expectedVersion === 'number' &&
      expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Practice session ${session.id} version mismatch: expected ${expectedVersion}, found ${session.version}.`
      );
    }

    const nowIso = new Date().toISOString();
    const nextStatus: PracticeSessionStatus =
      action === 'complete'
        ? 'completed'
        : action === 'abandon'
          ? 'abandoned'
          : 'active';

    const updated: PracticeSession = {
      ...session,
      status: nextStatus,
      completedAt: nextStatus === 'completed' ? nowIso : undefined,
      processedRequestIds: appendProcessedRequestId(
        session.processedRequestIds,
        clientRequestId
      ),
      updatedAt: nowIso,
    };

    const saved = await repo.updatePracticeSession(updated, {
      expectedVersion: expectedVersion ?? session.version,
    });

    res.json({
      session: sanitizePracticeSessionForClient(saved),
    } satisfies PracticeSessionActionResponse);
  })
);

// ============================================================================
// Phase 4.4 — Adaptive Assessment & Evidence-Based Mastery Verification Routes
// ============================================================================

async function expireAdaptiveSessionIfNeeded(
  repo: ReturnType<typeof getRepositoryForRequest>,
  session: AdaptiveAssessmentSession,
  nowIso: string
): Promise<AdaptiveAssessmentSession> {
  if (!isAssessmentSessionExpired(session, nowIso)) {
    return session;
  }
  const expiredSession: AdaptiveAssessmentSession = {
    ...session,
    status: 'expired',
    updatedAt: nowIso,
  };
  try {
    return await repo.updateAdaptiveAssessmentSession(expiredSession, {
      expectedVersion: session.version,
    });
  } catch {
    const reloaded = await repo.getAdaptiveAssessmentSession(session.id);
    return reloaded ?? expiredSession;
  }
}

apiRouter.post(
  '/adaptive-assessments/blueprints',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = CreateAssessmentBlueprintSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid assessment blueprint request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();
    const blueprint = buildAssessmentBlueprint(snapshot, parsed.data);
    const saved = await repo.createAssessmentBlueprint(blueprint);
    res.status(201).json({ blueprint: saved });
  })
);

apiRouter.get(
  '/adaptive-assessments/blueprints',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const typeParsed =
      typeof req.query.assessmentType === 'string'
        ? AdaptiveAssessmentTypeSchema.safeParse(req.query.assessmentType)
        : null;
    const limitRaw =
      typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;

    const blueprints = await repo.listAssessmentBlueprints({
      learningPathId:
        typeof req.query.learningPathId === 'string'
          ? req.query.learningPathId
          : undefined,
      moduleId:
        typeof req.query.moduleId === 'string' ? req.query.moduleId : undefined,
      competencyId:
        typeof req.query.competencyId === 'string'
          ? req.query.competencyId
          : undefined,
      assessmentType:
        typeParsed && typeParsed.success
          ? (typeParsed.data as AdaptiveAssessmentType)
          : undefined,
      limit:
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.max(1, Math.min(50, Math.floor(limitRaw)))
          : 25,
    });

    res.json({ blueprints });
  })
);

apiRouter.post(
  '/adaptive-assessments/sessions',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = StartAdaptiveAssessmentSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid adaptive assessment session request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const input = parsed.data;
    const repo = getRepositoryForRequest(req);
    const snapshot = await repo.getSnapshot();

    if (input.clientRequestId) {
      const existingSessions = await repo.listAdaptiveAssessmentSessions({
        limit: 50,
      });
      const replay = existingSessions.find((s) =>
        s.processedRequestIds.includes(input.clientRequestId!)
      );
      if (replay) {
        res.json({
          session: sanitizeAssessmentSessionForClient(replay),
          idempotentReplay: true,
        } satisfies AdaptiveAssessmentActionResponse);
        return;
      }
    }

    let blueprint = input.blueprintId
      ? await repo.getAssessmentBlueprint(input.blueprintId)
      : null;

    if (input.blueprintId && !blueprint) {
      res.status(404).json({
        error: 'Assessment blueprint not found.',
        code: 'BLUEPRINT_NOT_FOUND',
      });
      return;
    }

    if (!blueprint) {
      if (!input.learningPathId || !input.assessmentType) {
        res.status(400).json({
          error:
            'Either blueprintId or both learningPathId and assessmentType are required to start an assessment.',
          code: 'INVALID_ASSESSMENT_START',
        });
        return;
      }
      const built = buildAssessmentBlueprint(snapshot, {
        learningPathId: input.learningPathId,
        assessmentType: input.assessmentType,
        moduleId: input.moduleId,
        competencyId: input.competencyId,
        targetItemCount: input.targetItemCount,
        timeLimitMinutes: input.timeLimitMinutes,
        hintsPermitted: input.hintsPermitted,
        referenceMaterialsPermitted: input.referenceMaterialsPermitted,
      });
      blueprint = await repo.createAssessmentBlueprint(built);
    }

    const [priorAssessmentSessions, priorPracticeSessions] = await Promise.all([
      repo.listAdaptiveAssessmentSessions({
        learningPathId: blueprint.learningPathId,
        limit: 20,
      }),
      repo.listPracticeSessions({
        learningPathId: blueprint.learningPathId,
        limit: 20,
      }),
    ]);

    const { slots, avoidedFingerprints, recentPrompts } =
      planAdaptiveAssessmentItems({
        blueprint,
        snapshot,
        priorAssessmentSessions,
        priorPracticeSessions,
      });

    const nowIso = new Date().toISOString();
    const targetPath = snapshot.learningPaths.find(
      (p) => p.id === blueprint!.learningPathId
    );
    const lessonExcerptSummary = targetPath
      ? targetPath.milestones
          .flatMap((ms) => ms.modules)
          .filter(
            (m) => !blueprint!.moduleId || m.id === blueprint!.moduleId
          )
          .flatMap((m) => m.lessons)
          .slice(0, 4)
          .map((l) => l.summary || l.conceptualExplanation || l.title)
          .join(' ')
          .slice(0, 800)
      : '';

    const items = await generateAdaptiveAssessmentItems({
      blueprint,
      slots,
      recentPrompts,
      avoidedFingerprints,
      lessonExcerptSummary,
      client: options?.adaptiveAssessmentAiClient ?? options?.practiceAiClient,
      nowIso,
    });

    const expiresAt =
      typeof blueprint.conditions.timeLimitMinutes === 'number' &&
      blueprint.conditions.timeLimitMinutes > 0
        ? new Date(
            Date.parse(nowIso) + blueprint.conditions.timeLimitMinutes * 60_000
          ).toISOString()
        : undefined;

    const sessionId = `aasess-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 7)}`;

    const session: AdaptiveAssessmentSession = {
      id: sessionId,
      userId: snapshot.user.id,
      blueprintId: blueprint.id,
      learningPathId: blueprint.learningPathId,
      ...(blueprint.moduleId ? { moduleId: blueprint.moduleId } : {}),
      ...(blueprint.competencyId ? { competencyId: blueprint.competencyId } : {}),
      subject: blueprint.subject,
      assessmentType: blueprint.assessmentType,
      title: blueprint.title,
      status: 'in_progress',
      blueprint,
      items,
      responses: {},
      currentItemIndex: 0,
      hintsUsedByItem: {},
      selfReportedAssisted: false,
      evidenceIdsRecorded: [],
      version: 1,
      processedRequestIds: input.clientRequestId ? [input.clientRequestId] : [],
      createdAt: nowIso,
      startedAt: nowIso,
      ...(expiresAt ? { expiresAt } : {}),
      updatedAt: nowIso,
    };

    const saved = await repo.createAdaptiveAssessmentSession(session);
    res.status(201).json({
      session: sanitizeAssessmentSessionForClient(saved),
    } satisfies AdaptiveAssessmentActionResponse);
  })
);

apiRouter.get(
  '/adaptive-assessments/sessions',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const statusParsed =
      typeof req.query.status === 'string'
        ? AdaptiveAssessmentStatusSchema.safeParse(req.query.status)
        : null;
    const typeParsed =
      typeof req.query.assessmentType === 'string'
        ? AdaptiveAssessmentTypeSchema.safeParse(req.query.assessmentType)
        : null;
    const limitRaw =
      typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;

    const sessions = await repo.listAdaptiveAssessmentSessions({
      learningPathId:
        typeof req.query.learningPathId === 'string'
          ? req.query.learningPathId
          : undefined,
      moduleId:
        typeof req.query.moduleId === 'string' ? req.query.moduleId : undefined,
      competencyId:
        typeof req.query.competencyId === 'string'
          ? req.query.competencyId
          : undefined,
      status:
        statusParsed && statusParsed.success
          ? (statusParsed.data as AdaptiveAssessmentStatus)
          : undefined,
      assessmentType:
        typeParsed && typeParsed.success
          ? (typeParsed.data as AdaptiveAssessmentType)
          : undefined,
      limit:
        typeof limitRaw === 'number' && Number.isFinite(limitRaw)
          ? Math.max(1, Math.min(50, Math.floor(limitRaw)))
          : 25,
    });

    const nowIso = new Date().toISOString();
    const checked = await Promise.all(
      sessions.map((s) => expireAdaptiveSessionIfNeeded(repo, s, nowIso))
    );

    res.json({
      sessions: checked.map(sanitizeAssessmentSessionForClient),
    });
  })
);

apiRouter.get(
  '/adaptive-assessments/sessions/:sessionId',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const checked = await expireAdaptiveSessionIfNeeded(
      repo,
      session,
      new Date().toISOString()
    );
    res.json({
      session: sanitizeAssessmentSessionForClient(checked),
    });
  })
);

apiRouter.get(
  '/adaptive-assessments/sessions/:sessionId/next-item',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const rawSession = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!rawSession) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const session = await expireAdaptiveSessionIfNeeded(repo, rawSession, nowIso);
    if (session.status !== 'in_progress') {
      res.status(409).json({
        error: `Assessment session is "${session.status}" and cannot serve new items.`,
        code:
          session.status === 'expired'
            ? 'ASSESSMENT_EXPIRED'
            : 'ASSESSMENT_NOT_IN_PROGRESS',
      });
      return;
    }

    const firstUnansweredIdx = session.items.findIndex(
      (it) => !session.responses[it.id]?.answered
    );
    const targetIdx =
      firstUnansweredIdx >= 0
        ? firstUnansweredIdx
        : Math.min(
            Math.max(0, session.currentItemIndex),
            Math.max(0, session.items.length - 1)
          );
    const targetItem = session.items[targetIdx];
    if (!targetItem) {
      res.status(404).json({ error: 'No assessment items available.' });
      return;
    }

    const revealedHintsCount = session.hintsUsedByItem[targetItem.id] ?? 0;
    res.json({
      item: sanitizeAssessmentItemForLearner(targetItem, {
        hintsPermitted: session.blueprint.conditions.hintsPermitted,
        hintsUsedCount: revealedHintsCount,
      }),
      index: targetIdx,
      totalItems: session.items.length,
      allAnswered: firstUnansweredIdx === -1,
      response: session.responses[targetItem.id] ?? null,
    });
  })
);

apiRouter.post(
  '/adaptive-assessments/sessions/:sessionId/responses',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = SaveAssessmentResponseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid assessment response payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const rawSession = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!rawSession) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const {
      itemId,
      submission,
      currentItemIndex,
      referenceMaterialViewed,
      selfReportedAssisted,
      requestHint,
      expectedVersion,
      clientRequestId,
    } = parsed.data;

    if (
      clientRequestId &&
      rawSession.processedRequestIds.includes(clientRequestId)
    ) {
      res.json({
        session: sanitizeAssessmentSessionForClient(rawSession),
        idempotentReplay: true,
      } satisfies AdaptiveAssessmentActionResponse);
      return;
    }

    const nowIso = new Date().toISOString();
    const session = await expireAdaptiveSessionIfNeeded(repo, rawSession, nowIso);
    if (session.status === 'expired') {
      res.status(409).json({
        error: 'Assessment time limit has expired. Further edits are locked.',
        code: 'ASSESSMENT_EXPIRED',
      });
      return;
    }

    if (isAssessmentFinalized(session.status)) {
      res.status(409).json({
        error: 'Finalized assessments cannot be edited.',
        code: 'ASSESSMENT_FINALIZED',
      });
      return;
    }

    if (session.status !== 'in_progress') {
      res.status(409).json({
        error: `Assessment session is "${session.status}". Resume it before saving responses.`,
        code: 'ASSESSMENT_NOT_IN_PROGRESS',
      });
      return;
    }

    if (
      typeof expectedVersion === 'number' &&
      expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Adaptive assessment session ${session.id} version mismatch: expected ${expectedVersion}, found ${session.version}.`
      );
    }

    const targetItem = session.items.find((it) => it.id === itemId);
    if (!targetItem) {
      res.status(404).json({
        error: `Assessment item ${itemId} not found in this session.`,
      });
      return;
    }

    if (
      requestHint &&
      !session.blueprint.conditions.hintsPermitted
    ) {
      res.status(403).json({
        error: 'Hints are not permitted under this assessment blueprint.',
        code: 'HINTS_NOT_PERMITTED',
      });
      return;
    }

    const existingRecord = session.responses[itemId];
    const currentHintsUsed = session.hintsUsedByItem[itemId] ?? 0;
    const totalHintsAvailable = targetItem.hints?.length ?? 0;
    const nextHintsUsed =
      requestHint && session.blueprint.conditions.hintsPermitted
        ? Math.min(totalHintsAvailable, currentHintsUsed + 1)
        : currentHintsUsed;

    const answered = hasNonEmptySubmission(targetItem.format, submission);
    const updatedRecord: AssessmentResponseRecord = {
      itemId,
      submission,
      answered,
      hintsUsedCount: nextHintsUsed,
      referenceMaterialViewed: Boolean(
        referenceMaterialViewed || existingRecord?.referenceMaterialViewed
      ),
      selfReportedAssisted: Boolean(
        selfReportedAssisted || existingRecord?.selfReportedAssisted
      ),
      finalized: false,
      savedAt: nowIso,
    };

    const nextIndex =
      typeof currentItemIndex === 'number'
        ? session.blueprint.conditions.allowNavigation
          ? Math.max(0, Math.min(session.items.length - 1, currentItemIndex))
          : Math.max(
              session.currentItemIndex,
              Math.min(session.items.length - 1, currentItemIndex)
            )
        : session.currentItemIndex;

    const updatedSession: AdaptiveAssessmentSession = {
      ...session,
      responses: {
        ...session.responses,
        [itemId]: updatedRecord,
      },
      hintsUsedByItem: {
        ...session.hintsUsedByItem,
        [itemId]: nextHintsUsed,
      },
      selfReportedAssisted: Boolean(
        session.selfReportedAssisted || selfReportedAssisted
      ),
      currentItemIndex: nextIndex,
      processedRequestIds: appendProcessedRequestId(
        session.processedRequestIds,
        clientRequestId
      ),
      updatedAt: nowIso,
    };

    const saved = await repo.updateAdaptiveAssessmentSession(updatedSession, {
      expectedVersion: expectedVersion ?? session.version,
    });

    res.json({
      session: sanitizeAssessmentSessionForClient(saved),
    } satisfies AdaptiveAssessmentActionResponse);
  })
);

apiRouter.post(
  '/adaptive-assessments/sessions/:sessionId/submit',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = SubmitAdaptiveAssessmentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid assessment submission payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const rawSession = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!rawSession) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const {
      selfReportedAssisted,
      responses: inlineResponses,
      expectedVersion,
      clientRequestId,
    } = parsed.data;

    // Idempotent duplicate submit check — never record duplicate evidence
    if (
      clientRequestId &&
      rawSession.processedRequestIds.includes(clientRequestId)
    ) {
      const existingReview =
        rawSession.status === 'awaiting_review'
          ? await repo.getHumanReviewBySessionId(rawSession.id)
          : null;
      res.json({
        session: sanitizeAssessmentSessionForClient(rawSession),
        report: rawSession.report,
        ...(existingReview
          ? { humanReview: sanitizeHumanReviewForLearner(existingReview) }
          : {}),
        idempotentReplay: true,
      } satisfies AdaptiveAssessmentActionResponse);
      return;
    }

    const nowIso = new Date().toISOString();
    const session = await expireAdaptiveSessionIfNeeded(repo, rawSession, nowIso);

    if (session.status === 'expired') {
      res.status(409).json({
        error: 'Assessment time limit has expired. Late submissions are rejected.',
        code: 'ASSESSMENT_EXPIRED',
      });
      return;
    }

    if (isAssessmentFinalized(session.status)) {
      res.status(409).json({
        error: `Assessment session is already finalized (${session.status}).`,
        code: 'ASSESSMENT_ALREADY_FINALIZED',
      });
      return;
    }

    if (session.status !== 'in_progress') {
      res.status(409).json({
        error: `Assessment session cannot be submitted from status "${session.status}".`,
        code: 'INVALID_ASSESSMENT_TRANSITION',
      });
      return;
    }

    if (
      typeof expectedVersion === 'number' &&
      expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Adaptive assessment session ${session.id} version mismatch: expected ${expectedVersion}, found ${session.version}.`
      );
    }

    // Merge optional inline responses and freeze all response records
    const mergedResponses: Record<string, AssessmentResponseRecord> = {
      ...session.responses,
    };
    if (inlineResponses) {
      for (const item of session.items) {
        const sub = inlineResponses[item.id];
        if (!sub) continue;
        const existing = mergedResponses[item.id];
        mergedResponses[item.id] = {
          itemId: item.id,
          submission: sub,
          answered: hasNonEmptySubmission(item.format, sub),
          hintsUsedCount:
            session.hintsUsedByItem[item.id] ?? existing?.hintsUsedCount ?? 0,
          referenceMaterialViewed: Boolean(existing?.referenceMaterialViewed),
          selfReportedAssisted: Boolean(
            selfReportedAssisted || existing?.selfReportedAssisted
          ),
          finalized: true,
          savedAt: nowIso,
        };
      }
    }
    for (const key of Object.keys(mergedResponses)) {
      mergedResponses[key] = { ...mergedResponses[key], finalized: true };
    }

    // Acquire atomic evaluating lock (prevents double-submission race)
    assertValidAssessmentTransition(session.status, 'evaluating');
    const evaluatingSession = await repo.updateAdaptiveAssessmentSession(
      {
        ...session,
        status: 'evaluating',
        responses: mergedResponses,
        selfReportedAssisted: Boolean(
          session.selfReportedAssisted || selfReportedAssisted
        ),
        submittedAt: nowIso,
        updatedAt: nowIso,
      },
      { expectedVersion: expectedVersion ?? session.version }
    );

    try {
      const snapshot = await repo.getSnapshot();
      const evaluation = await evaluateAdaptiveAssessmentSession({
        session: evaluatingSession,
        snapshot,
        client: options?.adaptiveAssessmentAiClient ?? options?.practiceAiClient,
        sandboxRunner:
          options?.adaptiveAssessmentSandboxRunner ??
          options?.practiceSandboxRunner,
        timedOut: false,
        nowIso,
      });

      // Persist detected misconceptions into Phase 4.0 misconception store
      const seenMisKeys = new Set<string>();
      for (const mis of evaluation.report.identifiedMisconceptions) {
        const key = `${mis.competencyId}:${mis.label.toLowerCase()}`;
        if (seenMisKeys.has(key)) continue;
        seenMisKeys.add(key);
        const existingMis = (snapshot.misconceptions ?? []).find(
          (m) =>
            m.competencyId === mis.competencyId &&
            m.label.toLowerCase() === mis.label.toLowerCase()
        );
        await repo.saveMisconception({
          id:
            existingMis?.id ??
            `mis-aa-${Date.now().toString(36)}-${Math.random()
              .toString(36)
              .slice(2, 6)}`,
          competencyId: mis.competencyId,
          learningPathId: evaluatingSession.learningPathId,
          subject: evaluatingSession.subject,
          label: mis.label,
          description: mis.description,
          severity: mis.severity,
          status: existingMis ? 'recurred' : 'open',
          occurrenceCount: (existingMis?.occurrenceCount ?? 0) + 1,
          sourceEvidenceId: existingMis?.sourceEvidenceId ?? null,
          detectedAt: existingMis?.detectedAt ?? nowIso,
          lastUpdatedAt: nowIso,
          resolvedAt: null,
          recomputeNode: false,
        });
      }

      // Record Phase 4.0 evidence for each eligible competency
      const evidenceRecorded: CompetencyEvidence[] = [];
      const updatedKnowledgeNodes: PersistedKnowledgeNode[] = [];
      const evidenceIdsRecorded: string[] = [];

      const enrichedCompetencyResults = evaluation.report.competencyResults.map(
        (cr) => ({ ...cr })
      );

      for (const spec of evaluation.evidenceSpecs) {
        if (!spec.shouldRecord) continue;
        const recorded = await repo.recordCompetencyEvidence({
          competencyId: spec.competencyId,
          sourceType: spec.sourceType,
          sourceId: evaluatingSession.id,
          verificationType: spec.verificationType,
          assisted: spec.assisted,
          evidenceScope: spec.evidenceScope,
          dimension: spec.dimension,
          score: spec.score,
          passed: spec.passed,
          summary: spec.summary,
          sessionId: evaluatingSession.id,
          createdAt: nowIso,
        });
        evidenceRecorded.push(recorded.evidence);
        updatedKnowledgeNodes.push(recorded.knowledgeNode);
        evidenceIdsRecorded.push(recorded.evidence.id);

        const match = enrichedCompetencyResults.find(
          (c) => c.competencyId === spec.competencyId
        );
        if (match) {
          match.evidenceRecorded = true;
          match.evidenceId = recorded.evidence.id;
          match.resultingProficiency = recorded.knowledgeNode.proficiency;
          match.resultingEvidenceMaturity =
            recorded.knowledgeNode.evidenceMaturity;
          match.resultingTransferStatus = recorded.knowledgeNode.transferStatus;
          match.resultingConfidence = recorded.knowledgeNode.confidenceScore;
        }
      }

      const finalReport = {
        ...evaluation.report,
        competencyResults: enrichedCompetencyResults,
      };

      assertValidAssessmentTransition('evaluating', evaluation.nextStatus);
      const finalized = await repo.updateAdaptiveAssessmentSession(
        {
          ...evaluatingSession,
          status: evaluation.nextStatus,
          itemEvaluations: evaluation.itemEvaluations,
          report: finalReport,
          evidenceIdsRecorded,
          completedAt:
            evaluation.nextStatus === 'completed' ? nowIso : undefined,
          processedRequestIds: appendProcessedRequestId(
            evaluatingSession.processedRequestIds,
            clientRequestId
          ),
          updatedAt: nowIso,
        },
        { expectedVersion: evaluatingSession.version }
      );

      const primaryCompId =
        finalized.competencyId ??
        finalized.blueprint.competencies[0]?.competencyId ??
        '';
      if (primaryCompId) {
        await repo.saveTeachingInteraction({
          competencyId: primaryCompId,
          learningPathId: finalized.learningPathId,
          sessionId: finalized.id,
          eventType: 'adaptive_assessment',
          evidenceId: evidenceIdsRecorded[0],
          reasonSummary: `Adaptive ${finalized.assessmentType.replace(/_/g, ' ')} assessment (${finalized.status}): ${finalReport.overallScorePercent}% (${finalReport.passingCriteriaMet ? 'criteria met' : 'criteria not met'}). ${finalReport.evidenceQualitySummary}`,
          occurredAt: nowIso,
        });
      }

      let sessionForResponse = finalized;
      let createdHumanReview: ReturnType<typeof sanitizeHumanReviewForLearner> | undefined;
      if (finalized.status === 'awaiting_review') {
        const ensuredReview = await repo.ensureReviewForAssessmentSession({
          session: finalized,
          reviewReason: buildAssessmentReviewReason(finalReport),
          learnerEmail: req.learner?.email,
          learnerDisplayName: req.learner?.displayName,
          nowIso,
        });
        createdHumanReview = sanitizeHumanReviewForLearner(ensuredReview.review);
        sessionForResponse =
          (await repo.getAdaptiveAssessmentSession(finalized.id)) ?? {
            ...finalized,
            humanReviewId: ensuredReview.review.id,
            humanReviewStatus: ensuredReview.review.status,
          };
      }

      res.json({
        session: sanitizeAssessmentSessionForClient(sessionForResponse),
        report: finalReport,
        evidenceRecorded,
        updatedKnowledgeNodes,
        ...(createdHumanReview ? { humanReview: createdHumanReview } : {}),
      } satisfies AdaptiveAssessmentActionResponse);
    } catch (evalErr) {
      // Revert evaluating lock back to in_progress on transient evaluation failure
      await repo
        .updateAdaptiveAssessmentSession(
          {
            ...evaluatingSession,
            status: 'in_progress',
            updatedAt: new Date().toISOString(),
          },
          { expectedVersion: evaluatingSession.version }
        )
        .catch(() => undefined);
      throw evalErr;
    }
  })
);

apiRouter.get(
  '/adaptive-assessments/sessions/:sessionId/status',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const rawSession = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!rawSession) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const session = await expireAdaptiveSessionIfNeeded(repo, rawSession, nowIso);
    const answeredCount = session.items.filter(
      (it) => session.responses[it.id]?.answered
    ).length;
    const remainingSeconds = session.expiresAt
      ? Math.max(
          0,
          Math.floor((Date.parse(session.expiresAt) - Date.parse(nowIso)) / 1000)
        )
      : null;

    res.json({
      sessionId: session.id,
      status: session.status,
      version: session.version,
      answeredCount,
      totalItems: session.items.length,
      currentItemIndex: session.currentItemIndex,
      startedAt: session.startedAt ?? null,
      expiresAt: session.expiresAt ?? null,
      remainingSeconds,
      isExpired: session.status === 'expired',
      hasReport: Boolean(session.report),
    });
  })
);

apiRouter.get(
  '/adaptive-assessments/sessions/:sessionId/results',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    if (
      (session.status !== 'completed' &&
        session.status !== 'awaiting_review') ||
      !session.report
    ) {
      res.status(409).json({
        error: `Assessment results are not available while status is "${session.status}".`,
        code: 'ASSESSMENT_NOT_EVALUATED',
      });
      return;
    }

    res.json({
      session: sanitizeAssessmentSessionForClient(session),
      report: session.report,
      itemEvaluations: session.itemEvaluations ?? [],
    });
  })
);

apiRouter.post(
  '/adaptive-assessments/sessions/:sessionId/lifecycle',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const parsed = UpdateAdaptiveAssessmentLifecycleSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid assessment lifecycle action.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const rawSession = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!rawSession) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const { action, expectedVersion, clientRequestId } = parsed.data;
    if (
      clientRequestId &&
      rawSession.processedRequestIds.includes(clientRequestId)
    ) {
      res.json({
        session: sanitizeAssessmentSessionForClient(rawSession),
        idempotentReplay: true,
      } satisfies AdaptiveAssessmentActionResponse);
      return;
    }

    const nowIso = new Date().toISOString();
    const session = await expireAdaptiveSessionIfNeeded(repo, rawSession, nowIso);
    if (session.status === 'expired') {
      res.status(409).json({
        error: 'Expired assessment sessions cannot be resumed or modified.',
        code: 'ASSESSMENT_EXPIRED',
      });
      return;
    }

    if (
      typeof expectedVersion === 'number' &&
      expectedVersion !== session.version
    ) {
      throw new ConcurrentSessionUpdateError(
        `Adaptive assessment session ${session.id} version mismatch: expected ${expectedVersion}, found ${session.version}.`
      );
    }

    const nextStatus: AdaptiveAssessmentStatus =
      action === 'abandon' ? 'abandoned' : 'in_progress';

    if (action === 'resume' && session.status === 'in_progress') {
      res.json({
        session: sanitizeAssessmentSessionForClient(session),
      } satisfies AdaptiveAssessmentActionResponse);
      return;
    }

    assertValidAssessmentTransition(session.status, nextStatus, {
      allowResume: session.blueprint.conditions.allowResume,
    });

    const saved = await repo.updateAdaptiveAssessmentSession(
      {
        ...session,
        status: nextStatus,
        processedRequestIds: appendProcessedRequestId(
          session.processedRequestIds,
          clientRequestId
        ),
        updatedAt: nowIso,
      },
      { expectedVersion: expectedVersion ?? session.version }
    );

    res.json({
      session: sanitizeAssessmentSessionForClient(saved),
    } satisfies AdaptiveAssessmentActionResponse);
  })
);

// ============================================================================
// Phase 4.5B — Human Review Backend Routes
// ============================================================================

apiRouter.get(
  '/adaptive-assessments/sessions/:sessionId/review',
  asyncHandler(async (req, res) => {
    if (hasCrossTenantSpoof(req)) {
      res.status(403).json({
        error: 'Cross-tenant userId override is forbidden.',
        code: 'CROSS_TENANT_FORBIDDEN',
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const session = await repo.getAdaptiveAssessmentSession(
      String(req.params.sessionId)
    );
    if (!session) {
      res.status(404).json({ error: 'Adaptive assessment session not found.' });
      return;
    }

    const review = await repo.getHumanReviewBySessionId(session.id);
    res.json({
      sessionId: session.id,
      status: session.status,
      humanReview: review ? sanitizeHumanReviewForLearner(review) : null,
    });
  })
);

apiRouter.get(
  '/adaptive-assessments/reviews',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const filter: HumanReviewFilter = {};
    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      const parsedStatus = HumanReviewStatusSchema.safeParse(
        req.query.status.trim()
      );
      if (!parsedStatus.success) {
        res.status(400).json({ error: 'Invalid human review status filter.' });
        return;
      }
      filter.status = parsedStatus.data;
    }
    if (
      typeof req.query.learnerUserId === 'string' &&
      req.query.learnerUserId.trim()
    ) {
      const requestedLearnerId = req.query.learnerUserId.trim();
      if (requestedLearnerId === req.learner?.uid) {
        res.status(403).json({
          error: 'Learners cannot review their own assessments.',
          code: 'SELF_REVIEW_FORBIDDEN',
        });
        return;
      }
      filter.learnerUserId = requestedLearnerId;
    }
    if (
      typeof req.query.learningPathId === 'string' &&
      req.query.learningPathId.trim()
    ) {
      filter.learningPathId = req.query.learningPathId.trim();
    }
    if (
      typeof req.query.competencyId === 'string' &&
      req.query.competencyId.trim()
    ) {
      filter.competencyId = req.query.competencyId.trim();
    }
    if (
      typeof req.query.assessmentSessionId === 'string' &&
      req.query.assessmentSessionId.trim()
    ) {
      filter.assessmentSessionId = req.query.assessmentSessionId.trim();
    }
    if (req.query.escalated === 'true' || req.query.escalated === 'false') {
      filter.escalated = req.query.escalated === 'true';
    }
    if (req.query.assignedToMe === 'true' && req.learner) {
      filter.assignedReviewerId = req.learner.uid;
    }
    if (typeof req.query.limit === 'string') {
      const n = Number(req.query.limit);
      if (Number.isFinite(n) && n > 0) {
        filter.limit = Math.min(100, Math.floor(n));
      }
    }

    const repo = getRepositoryForRequest(req);
    const rawReviews = await repo.listHumanReviews(filter);
    // Defense-in-depth: never surface a reviewer's own learner assessments in queue
    const reviews = rawReviews.filter(
      (r) => r.learnerUserId !== req.learner?.uid
    );
    res.json({ reviews });
  })
);

apiRouter.get(
  '/adaptive-assessments/reviews/:reviewId',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const repo = getRepositoryForRequest(req);
    const reviewId = String(req.params.reviewId);
    const existing = await repo.getHumanReview(reviewId);
    if (!existing) {
      res.status(404).json({
        error: 'Human review not found.',
        code: 'REVIEW_NOT_FOUND',
      });
      return;
    }
    if (existing.learnerUserId === req.learner?.uid) {
      res.status(403).json({
        error: 'Learners cannot review their own assessments.',
        code: 'SELF_REVIEW_FORBIDDEN',
      });
      return;
    }

    const detail = await repo.getAdaptiveAssessmentSessionForReview(reviewId);
    const auditEvents = await repo.listHumanReviewAuditEvents(reviewId);
    res.json({
      review: detail?.review ?? existing,
      assessment: buildHumanReviewAssessmentDetail(detail?.session),
      auditEvents,
    } satisfies HumanReviewDetailResponse);
  })
);

apiRouter.get(
  '/adaptive-assessments/reviews/:reviewId/history',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const repo = getRepositoryForRequest(req);
    const reviewId = String(req.params.reviewId);
    const review = await repo.getHumanReview(reviewId);
    if (!review) {
      res.status(404).json({
        error: 'Human review not found.',
        code: 'REVIEW_NOT_FOUND',
      });
      return;
    }
    if (review.learnerUserId === req.learner?.uid) {
      res.status(403).json({
        error: 'Learners cannot inspect reviewer audit history for their own assessments.',
        code: 'SELF_REVIEW_FORBIDDEN',
      });
      return;
    }

    const auditEvents = await repo.listHumanReviewAuditEvents(review.id);
    res.json({
      reviewId: review.id,
      status: review.status,
      decision: review.decision,
      auditEvents,
    });
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/claim',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = ClaimHumanReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid claim review request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'claim',
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/start-review',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = StartHumanReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid start-review request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'start_review',
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/resolve',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = ResolveHumanReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid resolve review request.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'resolve',
      decision: parsed.data.decision,
      rationale: parsed.data.rationale,
      itemAdjustments: parsed.data.itemAdjustments,
      resubmissionInstructions: parsed.data.resubmissionInstructions,
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/request-resubmission',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = RequestResubmissionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid request-resubmission payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'request_resubmission',
      decision: 'request_resubmission',
      rationale: parsed.data.rationale,
      resubmissionInstructions: parsed.data.resubmissionInstructions,
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/escalate',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = EscalateHumanReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid escalate review payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'escalate',
      decision: 'escalate',
      rationale: parsed.data.rationale,
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/dismiss',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = DismissOrCancelReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid dismiss review payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'dismiss',
      rationale: parsed.data.rationale,
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
  })
);

apiRouter.post(
  '/adaptive-assessments/reviews/:reviewId/cancel',
  asyncHandler(async (req, res) => {
    if (rejectSpoofedReviewerIdentity(req, res)) return;
    if (!requireReviewer(req, res)) return;

    const parsed = DismissOrCancelReviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid cancel review payload.',
        details: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const repo = getRepositoryForRequest(req);
    const result = await repo.applyHumanReviewTransition({
      reviewId: String(req.params.reviewId),
      actor: actorFromRequest(req),
      action: 'cancel',
      rationale: parsed.data.rationale,
      expectedVersion: parsed.data.expectedVersion,
      clientRequestId: parsed.data.clientRequestId,
    });
    sendHumanReviewActionResponse(res, result);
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
    if (
      err instanceof ConcurrentSessionUpdateError ||
      err instanceof InvalidTutoringTransitionError ||
      err instanceof AssessmentBlueprintError ||
      err instanceof AssessmentLifecycleError ||
      err instanceof HumanReviewError ||
      err instanceof RetentionEngineError
    ) {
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
