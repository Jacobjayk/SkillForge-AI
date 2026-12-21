import type {
  AIConversation,
  AIUsageQuotaConfig,
  AIUsageRecord,
  AdaptiveAssessmentSession,
  Assessment,
  AssessmentBlueprint,
  Bookmark,
  Competency,
  CompetencyEvidence,
  HumanReviewAuditEvent,
  HumanReviewRecord,
  KnowledgeGap,
  LabSubmission,
  LearnerProfile,
  LearnerProgressRecord,
  LearningGoal,
  LearningPath,
  LessonEnrichmentJob,
  AssessmentResult,
  PersistedKnowledgeNode,
  PersistedMisconceptionRecord,
  PracticeSession,
  ReferenceDocumentChunk,
  RetentionRevisionSession,
  ReviewAttempt,
  ReviewSchedule,
  TeachingInteractionLog,
  TutoringSession,
  User,
} from '../../shared/types';

export interface DatabaseState {
  user: User;
  profile: LearnerProfile;
  goals: LearningGoal[];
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
  referenceChunks: ReferenceDocumentChunk[];
  knowledgeNodes?: PersistedKnowledgeNode[];
  misconceptions?: PersistedMisconceptionRecord[];
  teachingInteractions?: TeachingInteractionLog[];
  tutoringSessions?: TutoringSession[];
  practiceSessions?: PracticeSession[];
  assessmentBlueprints?: AssessmentBlueprint[];
  adaptiveAssessmentSessions?: AdaptiveAssessmentSession[];
  humanReviews?: HumanReviewRecord[];
  humanReviewAuditEvents?: HumanReviewAuditEvent[];
  retentionRevisionSessions?: RetentionRevisionSession[];
  aiUsageRecords?: AIUsageRecord[];
  aiUsageQuota?: AIUsageQuotaConfig;
  personalByokLimits?: import('../../shared/types').PersonalByokSafetyLimits;
  platformAIUsageOverride?: import('../ai/usageGuardrails').PlatformAIUsageLimitOverride | null;
  lessonEnrichmentJobs?: LessonEnrichmentJob[];
}

export function isAutomatedTestRuntime(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.SKILLFORGE_SEED_DEMO === 'true') return true;
  if (env.SKILLFORGE_EMPTY_START === 'true') return false;
  if (env.NODE_ENV === 'test') return true;
  if (
    process.argv.some((a) => a === '--test' || a.endsWith('.test.ts')) ||
    process.execArgv.some((a) => a === '--test')
  ) {
    return true;
  }
  return false;
}

/**
 * Clean, empty workspace for new learners starting from scratch (no pre-loaded C# demo course).
 */
export function createEmptyState(overrideUser?: Partial<User>): DatabaseState {
  const now = new Date().toISOString();
  const userId = overrideUser?.id || 'user-primary';

  return {
    user: {
      id: userId,
      email: overrideUser?.email || 'learner@skillforge.local',
      displayName: overrideUser?.displayName || 'Learner',
      createdAt: now,
      updatedAt: now,
    },
    profile: {
      id: `profile-${userId}`,
      userId,
      experienceLevel: 'intermediate',
      primaryRole: 'Learner',
      weeklyHoursAvailable: 6,
      preferredApproach: 'hands_on_first',
      currentStreakDays: 0,
      lastActiveDate: now.slice(0, 10),
      createdAt: now,
      updatedAt: now,
    },
    goals: [],
    learningPaths: [],
    competencies: [],
    competencyEvidence: [],
    assessments: [],
    assessmentResults: [],
    progressRecords: [],
    knowledgeGaps: [],
    bookmarks: [],
    conversations: [],
    reviewSchedules: [],
    reviewAttempts: [],
    labSubmissions: [],
    referenceChunks: [],
    knowledgeNodes: [],
    misconceptions: [],
    teachingInteractions: [],
    tutoringSessions: [],
    practiceSessions: [],
    assessmentBlueprints: [],
    adaptiveAssessmentSessions: [],
    humanReviews: [],
    humanReviewAuditEvents: [],
    retentionRevisionSessions: [],
    aiUsageRecords: [],
    lessonEnrichmentJobs: [],
  };
}

/**
 * Returns the initial workspace state: empty for real learners starting from scratch,
 * or the seeded fixture when running automated test suites.
 */
export function createInitialWorkspaceState(
  overrideUser?: Partial<User>,
  env: NodeJS.ProcessEnv = process.env
): DatabaseState {
  return isAutomatedTestRuntime(env)
    ? createSeedState(overrideUser)
    : createEmptyState(overrideUser);
}

export function createSeedState(overrideUser?: Partial<User>): DatabaseState {
  const now = '2026-11-16T10:30:00.000Z';
  const userId = overrideUser?.id || 'user-primary';
  const pathId = 'path-aspnet-prod';
  const goalId = 'goal-aspnet-prod';

  const user: User = {
    id: userId,
    email: overrideUser?.email || 'learner@skillforge.local',
    displayName: overrideUser?.displayName || 'Alex Rivera',
    createdAt: '2026-11-10T09:00:00.000Z',
    updatedAt: now,
  };

  const profile: LearnerProfile = {
    id: `profile-${userId}`,
    userId,
    experienceLevel: 'intermediate',
    primaryRole: 'Backend Software Engineer',
    weeklyHoursAvailable: 8,
    preferredApproach: 'hands_on_first',
    currentStreakDays: 4,
    lastActiveDate: '2026-11-16',
    createdAt: '2026-11-10T09:00:00.000Z',
    updatedAt: now,
  };

  const goals: LearningGoal[] = [
    {
      id: goalId,
      userId,
      subject: 'ASP.NET Core Web APIs & Production Architecture',
      rawGoalPrompt:
        'Become proficient at building, testing, securing, and operating production-ready ASP.NET Core services.',
      targetProficiency: 'Production engineering independence',
      existingKnowledge: ['HTTP fundamentals', 'Basic C# syntax', 'Relational SQL'],
      practicalOutcomes: [
        'Design resilient request pipelines and dependency injection graphs',
        'Implement integration-tested minimal & controller APIs',
        'Secure endpoints with JWT auth and structured observability',
      ],
      weeklyHours: 8,
      createdAt: '2026-11-10T09:05:00.000Z',
    },
  ];

  const competencies: Competency[] = [
    {
      id: 'comp-di-lifetimes',
      learningPathId: pathId,
      code: 'ASP-101',
      title: 'Dependency Injection & Service Lifetimes',
      description:
        'Configure Transient, Scoped, and Singleton lifetimes safely without captive dependencies.',
      status: 'practising',
      confidenceScore: 62,
      lastEvaluatedAt: '2026-11-15T18:20:00.000Z',
      dimensionScores: {
        conceptual_understanding: 70,
        practical_implementation: 64,
        independent_problem_solving: 55,
        explanation_reasoning: 66,
        knowledge_retention: 58,
        transfer_unfamiliar: 52,
      },
      independentDemonstrationsCount: 0,
      retentionFailureStreak: 0,
      lastTransitionReason:
        'Practising after assisted debugging exercise on IServiceScopeFactory (pending independent verification).',
    },
    {
      id: 'comp-middleware-pipeline',
      learningPathId: pathId,
      code: 'ASP-102',
      title: 'HTTP Middleware Pipeline Ordering',
      description:
        'Compose exception handling, authentication, routing, and rate limiting in the correct execution order.',
      status: 'introduced',
      confidenceScore: 35,
      lastEvaluatedAt: '2026-11-14T15:00:00.000Z',
      dimensionScores: {
        conceptual_understanding: 42,
        practical_implementation: 30,
        independent_problem_solving: 25,
        explanation_reasoning: 38,
        knowledge_retention: 32,
        transfer_unfamiliar: 25,
      },
      independentDemonstrationsCount: 0,
      retentionFailureStreak: 0,
      lastTransitionReason:
        'Introduced via structured lesson study; awaiting practical verification.',
    },
    {
      id: 'comp-integration-testing',
      learningPathId: pathId,
      code: 'ASP-201',
      title: 'WebApplicationFactory Integration Testing',
      description:
        'Write isolated HTTP integration tests with overridden test doubles and deterministic assertions.',
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
      dimensionScores: {
        conceptual_understanding: 0,
        practical_implementation: 0,
        independent_problem_solving: 0,
        explanation_reasoning: 0,
        knowledge_retention: 0,
        transfer_unfamiliar: 0,
      },
      independentDemonstrationsCount: 0,
      retentionFailureStreak: 0,
    },
    {
      id: 'comp-resilience-observability',
      learningPathId: pathId,
      code: 'ASP-202',
      title: 'Structured Logging & Health Checks',
      description:
        'Instrument OpenTelemetry spans, readiness vs liveness probes, and ProblemDetails responses.',
      status: 'not_started',
      confidenceScore: 0,
      lastEvaluatedAt: null,
      dimensionScores: {
        conceptual_understanding: 0,
        practical_implementation: 0,
        independent_problem_solving: 0,
        explanation_reasoning: 0,
        knowledge_retention: 0,
        transfer_unfamiliar: 0,
      },
      independentDemonstrationsCount: 0,
      retentionFailureStreak: 0,
    },
  ];

  const learningPaths: LearningPath[] = [
    {
      id: pathId,
      userId,
      goalId,
      title: 'Production ASP.NET Core Engineering',
      subject: 'ASP.NET Core',
      overallObjective:
        'Master the ASP.NET Core execution model, dependency injection safety, automated integration testing, and production readiness.',
      startingProficiency: 'Intermediate C# developer familiar with SQL and HTTP',
      desiredProficiency: 'Production-ready backend architect',
      suggestedDurationWeeks: 4,
      status: 'active',
      approvedAt: '2026-11-10T09:12:00.000Z',
      prerequisites: [
        {
          id: 'pre-1',
          title: 'C# Async/Await & Interfaces',
          description: 'Comfort with Task<T>, CancellationToken, and interface-based contracts.',
          verified: true,
        },
        {
          id: 'pre-2',
          title: 'HTTP Semantics',
          description: 'Understanding of verbs, status codes, headers, and idempotency.',
          verified: true,
        },
      ],
      completionCriteria: [
        'Pass every module assessment at or above 75% without unresolved high-severity gaps',
        'Complete the multi-service Order Fulfillment API capstone with integration tests',
      ],
      milestones: [
        {
          id: 'ms-aspnet-1',
          learningPathId: pathId,
          orderIndex: 0,
          title: 'Milestone 1: Request Pipeline & DI Container Safety',
          outcome:
            'Build predictable request pipelines and avoid lifetime mismatch bugs under concurrent load.',
          completionCriteria: [
            'Diagnose and resolve a captive dependency bug',
            'Design middleware ordering for auth, exception handling, and correlation IDs',
          ],
          estimatedHours: 8,
          modules: [
            {
              id: 'mod-aspnet-di',
              milestoneId: 'ms-aspnet-1',
              orderIndex: 0,
              title: 'Dependency Injection Internals & Lifetimes',
              rationale:
                'Almost every runtime memory leak or concurrency bug in ASP.NET Core APIs originates from misunderstanding Scoped vs Singleton lifetimes.',
              estimatedMinutes: 90,
              format: 'coding_and_debugging',
              competencyIds: ['comp-di-lifetimes'],
              practicalAssignment: {
                id: 'pa-di-1',
                title: 'Fix Captive Dependency in Tenant Context Service',
                scenario:
                  'A Singleton pricing cache accidentally injects a Scoped DbContext, causing stale reads and ObjectDisposedException under load.',
                deliverables: [
                  'Refactored service registration using IServiceScopeFactory',
                  'Short architectural note explaining why ValidateScopes catches this in Development',
                ],
                acceptanceCriteria: [
                  'No Scoped service is injected directly into any Singleton',
                  'Scope is disposed deterministically after cache refresh',
                ],
              },
              lessons: [
                {
                  id: 'les-di-lifetimes',
                  moduleId: 'mod-aspnet-di',
                  orderIndex: 0,
                  title: 'Transient, Scoped, and Singleton Lifetimes Under Load',
                  estimatedMinutes: 35,
                  format: 'coding_and_debugging',
                  objectives: [
                    {
                      id: 'obj-1',
                      statement:
                        'Differentiate Transient, Scoped, and Singleton object graphs at runtime',
                      measurableCriteria:
                        'Predict instance reuse across sequential vs concurrent HTTP requests',
                    },
                    {
                      id: 'obj-2',
                      statement: 'Identify and eliminate captive dependencies',
                      measurableCriteria:
                        'Refactor a Singleton depending on a Scoped resource using IServiceScopeFactory',
                    },
                  ],
                  prerequisites: [
                    'Basic C# constructor injection',
                    'Understanding of HTTP request boundaries',
                  ],
                  motivation:
                    'In a single-threaded CLI tool, object lifetime bugs rarely surface. In a multi-threaded web server handling thousands of concurrent requests, holding a request-scoped database connection inside a process-wide singleton creates data corruption and intermittent crashes.',
                  conceptualExplanation:
                    'ASP.NET Core builds a root IServiceProvider at startup and creates a child IServiceScope per incoming HTTP request. Transient services are instantiated every time they are requested from a container; Scoped services are instantiated once per request scope and disposed when the HTTP response completes; Singleton services are instantiated once for the lifetime of the root provider.',
                  internalMechanics:
                    'When Microsoft.Extensions.DependencyInjection resolves a service graph, each CallSite records its ResultCache location (Root, Scope, or Dispose). If a Root-cached Singleton captures a Scope-cached dependency, the dependency is promoted into the Singleton and never disposed between requests—this is a captive dependency. Enabling ValidateScopes in Development walks the call-site tree on resolution and throws InvalidOperationException immediately.',
                  tradeoffsAndAlternatives: [
                    {
                      approach: 'IServiceScopeFactory inside Singleton',
                      pros: 'Preserves singleton state while creating short-lived scopes safely on demand.',
                      cons: 'Slightly more verbose; requires explicit using var scope = factory.CreateScope().',
                      whenToUse: 'Background workers, hosted services, or caches needing periodic DB access.',
                    },
                    {
                      approach: 'Keep consumer Scoped',
                      pros: 'Zero boilerplate; container manages disposal automatically at end of request.',
                      cons: 'Cannot share in-memory state across requests without an external store.',
                      whenToUse: 'Request handlers, domain services, and unit-of-work orchestration.',
                    },
                  ],
                  diagram: {
                    title: 'Service Provider Scope Hierarchy',
                    nodes: [
                      { id: 'root', label: 'Root IServiceProvider', role: 'Holds Singletons for app lifetime' },
                      { id: 'req1', label: 'Request Scope #104', role: 'Created per HTTP request' },
                      { id: 'db1', label: 'AppDbContext (Scoped)', role: 'Disposed when Request #104 ends' },
                      { id: 'bg', label: 'Background Worker (Singleton)', role: 'Uses IServiceScopeFactory' },
                    ],
                    edges: [
                      { from: 'root', to: 'req1', label: 'CreateScope() per request' },
                      { from: 'req1', to: 'db1', label: 'Resolves & tracks IDisposable' },
                      { from: 'root', to: 'bg', label: 'Root lifetime' },
                      { from: 'bg', to: 'req1', label: 'Explicit CreateAsyncScope()' },
                    ],
                  },
                  codeExamples: [
                    {
                      id: 'ex-di-1',
                      title: 'Safe Scoped Resolution from a Singleton Background Service',
                      language: 'csharp',
                      engineeringContext:
                        'Used in production order-outbox processors where a long-lived worker polls a scoped EF Core DbContext.',
                      code: `public sealed class OutboxProcessor(
    IServiceScopeFactory scopeFactory,
    ILogger<OutboxProcessor> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(5));
        while (await timer.WaitForNextTickAsync(stoppingToken))
        {
            await using AsyncServiceScope scope = scopeFactory.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<OrderDbContext>();
            var pending = await db.OutboxMessages
                .Where(m => m.ProcessedAt == null)
                .Take(25)
                .ToListAsync(stoppingToken);

            logger.LogInformation("Dispatched {Count} outbox events", pending.Count);
        }
    }
}`,
                      explanation:
                        'CreateAsyncScope() isolates each polling iteration so DbContext change trackers do not accumulate unbounded memory and connections return to the pool promptly.',
                    },
                  ],
                  practicalDemonstration:
                    'Register builder.Host.UseDefaultServiceProvider(o => { o.ValidateScopes = true; o.ValidateOnBuild = true; }) so invalid dependency graphs fail fast on startup rather than failing under production traffic.',
                  exercises: [
                    {
                      id: 'exe-di-1',
                      lessonId: 'les-di-lifetimes',
                      title: 'Diagnose Captive Dependency',
                      type: 'debugging',
                      prompt:
                        'Given a Singleton RateLimitPolicy that injects a Scoped ITenantConfigRepository, explain what fails in Production vs Development and write the corrected constructor + lookup method.',
                      starterCode: `public class RateLimitPolicy(ITenantConfigRepository repo)
{
    public Task<int> GetLimitAsync(string tenantId) => repo.FetchLimitAsync(tenantId);
}`,
                      language: 'csharp',
                      acceptanceCriteria: [
                        'Replaces direct scoped injection with IServiceScopeFactory',
                        'Explains ValidateScopes behavior in Development',
                      ],
                      hints: [
                        'Check how long RateLimitPolicy lives compared to ITenantConfigRepository.',
                        'Use CreateAsyncScope() inside GetLimitAsync rather than storing the repository on the class.',
                      ],
                      verificationMode: 'ai_rubric',
                    },
                  ],
                  summary:
                    'Match consumer lifetimes to dependency lifetimes, never inject Scoped services into Singletons, and enable ValidateOnBuild to catch graph errors at startup.',
                  resources: [
                    {
                      id: 'res-ms-di',
                      title: 'Microsoft Docs: Dependency injection in ASP.NET Core',
                      url: 'https://learn.microsoft.com/en-us/aspnet/core/fundamentals/dependency-injection',
                      sourceType: 'official_docs',
                      note: 'Authoritative reference on service lifetimes and scope validation.',
                    },
                  ],
                  acceptanceCriteria: [
                    'Can trace instance creation across Transient, Scoped, and Singleton registrations',
                    'Can refactor a captive dependency using IServiceScopeFactory',
                  ],
                },
                {
                  id: 'les-middleware-order',
                  moduleId: 'mod-aspnet-di',
                  orderIndex: 1,
                  title: 'Middleware Pipeline & Short-Circuiting Mechanics',
                  estimatedMinutes: 30,
                  format: 'architecture_and_design',
                  objectives: [
                    {
                      id: 'obj-mw-1',
                      statement: 'Order ASP.NET Core middleware components accurately',
                      measurableCriteria:
                        'Place exception handling, HSTS, routing, auth, and endpoints in valid sequence',
                    },
                  ],
                  prerequisites: ['Transient, Scoped, and Singleton Lifetimes Under Load'],
                  motivation:
                    'Placing authorization before routing or exception handling after endpoint execution silently bypasses security checks or leaks stack traces to clients.',
                  conceptualExplanation:
                    'The ASP.NET Core pipeline is a Russian-doll chain of RequestDelegate functions. Each middleware runs code before calling await next(context), passes control inward, and then optionally inspects or modifies the response on the way back out.',
                  internalMechanics:
                    'Middleware components registered via UseMiddleware<T> are constructed once as Singletons at app startup! Per-request Scoped dependencies must therefore be passed as parameters to InvokeAsync(HttpContext ctx, IScopedService svc) rather than the middleware constructor.',
                  tradeoffsAndAlternatives: [
                    {
                      approach: 'Convention-based Middleware vs IMiddleware',
                      pros: 'IMiddleware is resolved per request from DI and supports constructor-injected Scoped services cleanly.',
                      cons: 'IMiddleware requires explicit builder.Services.AddTransient<MyMiddleware>() registration.',
                      whenToUse: 'Use IMiddleware when middleware relies heavily on scoped services or needs strict typing.',
                    },
                  ],
                  codeExamples: [
                    {
                      id: 'ex-mw-1',
                      title: 'Production Middleware Ordering with ProblemDetails',
                      language: 'csharp',
                      engineeringContext:
                        'Ensures unhandled exceptions become RFC 9457 ProblemDetails without leaking internals.',
                      code: `app.UseExceptionHandler();
app.UseStatusCodePages();
app.UseRouting();
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();
app.MapControllers();`,
                      explanation:
                        'UseExceptionHandler wraps the entire downstream pipeline; UseRouting populates Endpoint metadata before UseRateLimiter and UseAuthorization inspect it.',
                    },
                  ],
                  practicalDemonstration:
                    'Trace a 401 challenge when UseAuthorization precedes UseAuthentication: the user principal is never hydrated before the policy evaluates.',
                  exercises: [
                    {
                      id: 'exe-mw-1',
                      lessonId: 'les-middleware-order',
                      title: 'Fix Misordered Pipeline',
                      type: 'independent',
                      prompt:
                        'A team reports that [Authorize] attributes always return 401 even with valid Bearer tokens, and correlation IDs are missing on 500 error responses. Reorder the middleware calls and explain why.',
                      acceptanceCriteria: [
                        'Correlation ID & ExceptionHandler placed before Routing',
                        'UseAuthentication precedes UseAuthorization',
                      ],
                      hints: ['Consider the inward vs outward path of RequestDelegate.'],
                      verificationMode: 'ai_rubric',
                    },
                  ],
                  summary:
                    'Middleware order defines security and observability guarantees. Always wrap outer concerns (correlation, exceptions) before routing and auth.',
                  resources: [
                    {
                      id: 'res-ms-mw',
                      title: 'Microsoft Docs: ASP.NET Core Middleware',
                      url: 'https://learn.microsoft.com/en-us/aspnet/core/fundamentals/middleware/',
                      sourceType: 'official_docs',
                      note: 'Includes official middleware ordering diagram.',
                    },
                  ],
                  acceptanceCriteria: [
                    'Correctly sequences exception handling, routing, auth, and endpoints',
                  ],
                },
              ],
            },
            {
              id: 'mod-aspnet-testing',
              milestoneId: 'ms-aspnet-1',
              orderIndex: 1,
              title: 'Integration Testing & Contract Verification',
              rationale:
                'Unit tests alone miss DI registration errors, model binding failures, and middleware ordering bugs. In-memory integration testing verifies the real pipeline.',
              estimatedMinutes: 75,
              format: 'coding_and_debugging',
              competencyIds: ['comp-integration-testing'],
              practicalAssignment: {
                id: 'pa-test-1',
                title: 'Build WebApplicationFactory Test Harness',
                scenario:
                  'Verify an Orders endpoint end-to-end with an isolated database and deterministic clock.',
                deliverables: ['CustomWebApplicationFactory.cs', 'OrdersEndpointTests.cs'],
                acceptanceCriteria: [
                  'Tests assert HTTP status codes, ProblemDetails payloads, and persisted state',
                ],
              },
              lessons: [
                {
                  id: 'les-web-app-factory',
                  moduleId: 'mod-aspnet-testing',
                  orderIndex: 0,
                  title: 'Testing the Real HTTP Pipeline with WebApplicationFactory',
                  estimatedMinutes: 35,
                  format: 'coding_and_debugging',
                  objectives: [
                    {
                      id: 'obj-test-1',
                      statement: 'Spin up TestServer via WebApplicationFactory<Program>',
                      measurableCriteria: 'Override production dependencies cleanly in ConfigureWebHost',
                    },
                  ],
                  prerequisites: ['Middleware Pipeline & Short-Circuiting Mechanics'],
                  motivation:
                    'Mocking controllers directly skips serialization, validation filters, and auth policies. WebApplicationFactory exercises the entire stack in milliseconds.',
                  conceptualExplanation:
                    'WebApplicationFactory<TEntryPoint> boots your actual Program.cs inside an in-memory TestServer and exposes an HttpClient wired directly to the pipeline without opening a TCP socket.',
                  internalMechanics:
                    'ConfigureWebHost runs after Program.cs registers services, allowing ConfigureTestServices to replace external gateways (payment providers, queues) while keeping routing, validation, and DI intact.',
                  tradeoffsAndAlternatives: [
                    {
                      approach: 'Testcontainers (real Postgres) vs EF InMemory',
                      pros: 'Real Postgres catches constraint violations, JSONB queries, and transaction isolation issues.',
                      cons: 'Requires Docker daemon and adds ~1.5s container boot overhead per suite.',
                      whenToUse: 'Always prefer Testcontainers for repositories; use InMemory only for pure domain prototyping.',
                    },
                  ],
                  codeExamples: [
                    {
                      id: 'ex-waf-1',
                      title: 'Overriding External Dependencies in WebApplicationFactory',
                      language: 'csharp',
                      engineeringContext: 'Replaces a real email sender with an in-memory spy during API integration tests.',
                      code: `public sealed class ApiFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IEmailGateway>();
            services.AddSingleton<IEmailGateway, RecordingEmailGateway>();
        });
    }
}`,
                      explanation:
                        'ConfigureTestServices executes deterministically after application registration, preventing accidental production email sends during CI.',
                    },
                  ],
                  practicalDemonstration:
                    'Combine IClassFixture<ApiFactory> with Respawn or per-test schemas to prevent test state leakage across parallel test classes.',
                  exercises: [
                    {
                      id: 'exe-waf-1',
                      lessonId: 'les-web-app-factory',
                      title: 'Write a 422 Validation Integration Test',
                      type: 'guided',
                      prompt:
                        'Write an xUnit test using ApiFactory that posts an invalid order quantity (-3) and asserts both HTTP 400/422 and the presence of RFC 9457 validation error keys.',
                      acceptanceCriteria: [
                        'Uses HttpClient from WebApplicationFactory',
                        'Parses HttpValidationProblemDetails',
                      ],
                      hints: ['Use PostAsJsonAsync and ReadFromJsonAsync<ValidationProblemDetails>().'],
                      verificationMode: 'ai_rubric',
                    },
                  ],
                  summary:
                    'WebApplicationFactory validates your real DI graph, routing, auth, and serialization without brittle controller mocks.',
                  resources: [
                    {
                      id: 'res-ms-waf',
                      title: 'Microsoft Docs: Integration tests in ASP.NET Core',
                      url: 'https://learn.microsoft.com/en-us/aspnet/core/test/integration-tests',
                      sourceType: 'official_docs',
                      note: 'Official guide to WebApplicationFactory and ConfigureTestServices.',
                    },
                  ],
                  acceptanceCriteria: ['Can isolate external services via ConfigureTestServices'],
                },
              ],
            },
          ],
        },
        {
          id: 'ms-aspnet-2',
          learningPathId: pathId,
          orderIndex: 1,
          title: 'Milestone 2: Production Observability & Hardening',
          outcome:
            'Instrument services with health probes, structured logging, and resilient external HTTP calls.',
          completionCriteria: [
            'Pass Module 3 assessment',
            'Complete Capstone Order Fulfillment API Architecture Review',
          ],
          estimatedHours: 6,
          modules: [
            {
              id: 'mod-aspnet-obs',
              milestoneId: 'ms-aspnet-2',
              orderIndex: 0,
              title: 'Health Checks, OpenTelemetry & Resilient Clients',
              rationale:
                'Production APIs must signal readiness to orchestrators and handle downstream latency spikes gracefully.',
              estimatedMinutes: 60,
              format: 'cloud_and_operations',
              competencyIds: ['comp-resilience-observability'],
              practicalAssignment: {
                id: 'pa-obs-1',
                title: 'Separate /health/live and /health/ready Probes',
                scenario:
                  'Prevent Kubernetes from restarting healthy pods when a downstream database experiences brief maintenance.',
                deliverables: ['Program.cs health check tags', 'Custom dependency probe'],
                acceptanceCriteria: ['Liveness excludes DB checks; readiness enforces DB check'],
              },
              lessons: [
                {
                  id: 'les-health-probes',
                  moduleId: 'mod-aspnet-obs',
                  orderIndex: 0,
                  title: 'Liveness vs Readiness Probes & Graceful Degradation',
                  estimatedMinutes: 30,
                  format: 'cloud_and_operations',
                  objectives: [
                    {
                      id: 'obj-hc-1',
                      statement: 'Separate liveness and readiness health endpoints using tags',
                      measurableCriteria: 'Configure tagged MapHealthChecks filters accurately',
                    },
                  ],
                  prerequisites: ['Middleware Pipeline & Short-Circuiting Mechanics'],
                  motivation:
                    'Putting database checks on a Kubernetes liveness probe causes cascading pod restarts whenever the DB has a 2-second failover.',
                  conceptualExplanation:
                    'Liveness answers "Is the process deadlocked and needing a restart?" Readiness answers "Should the load balancer route traffic to this instance right now?"',
                  internalMechanics:
                    'ASP.NET Core HealthCheckOptions accepts a Predicate delegate filtering HealthCheckRegistration.Tags so a single registration catalog serves distinct /health/live and /health/ready endpoints.',
                  tradeoffsAndAlternatives: [
                    {
                      approach: 'Cached Readiness Checks vs Live Queries per Probe',
                      pros: 'Caching probe results for 5 seconds prevents probe storms from overloading the database.',
                      cons: 'Up to 5s delay before load balancer notices recovery.',
                      whenToUse: 'High-replica services behind frequent load-balancer polling.',
                    },
                  ],
                  codeExamples: [
                    {
                      id: 'ex-hc-1',
                      title: 'Tagged Readiness and Liveness Endpoints',
                      language: 'csharp',
                      engineeringContext: 'Standard Kubernetes probe pattern for .NET services.',
                      code: `app.MapHealthChecks("/health/live", new HealthCheckOptions
{
    Predicate = _ => false // Process liveness only
});

app.MapHealthChecks("/health/ready", new HealthCheckOptions
{
    Predicate = check => check.Tags.Contains("ready")
});`,
                      explanation:
                        'Returning HTTP 200 on /health/live keeps the container alive while /health/ready temporarily removes the pod from Service endpoints during DB maintenance.',
                    },
                  ],
                  practicalDemonstration:
                    'Simulate DB outage and verify /health/ready returns 503 Service Unavailable while /health/live remains 200 OK.',
                  exercises: [
                    {
                      id: 'exe-hc-1',
                      lessonId: 'les-health-probes',
                      title: 'Design Probe Failure Matrix',
                      type: 'design',
                      prompt:
                        'Map how /health/live and /health/ready should respond when Redis cache is down vs when PostgreSQL primary is unreachable.',
                      acceptanceCriteria: [
                        'Distinguishes critical vs degradable dependencies',
                      ],
                      hints: ['Can the API still serve cached/fallback responses without Redis?'],
                      verificationMode: 'ai_rubric',
                    },
                  ],
                  summary:
                    'Never attach external dependency checks to liveness probes; reserve dependency checks for tagged readiness endpoints.',
                  resources: [
                    {
                      id: 'res-ms-hc',
                      title: 'Microsoft Docs: Health checks in ASP.NET Core',
                      url: 'https://learn.microsoft.com/en-us/aspnet/core/host-and-deploy/health-checks',
                      sourceType: 'official_docs',
                      note: 'Covers tag filtering and publisher patterns.',
                    },
                  ],
                  acceptanceCriteria: ['Separates liveness and readiness predicates properly'],
                },
              ],
            },
          ],
        },
      ],
      projects: [
        {
          id: 'proj-order-api',
          learningPathId: pathId,
          milestoneId: 'ms-aspnet-2',
          title: 'Order Fulfillment Gateway API',
          description:
            'Build an idempotent order intake service with DI-safe outbox dispatching, RFC 9457 error handling, tagged health probes, and WebApplicationFactory integration tests.',
          realWorldScenario:
            'Production checkout backend handling concurrent requests during flash traffic.',
          requirements: [
            'Clean Scoped repository + Singleton cache via IServiceScopeFactory',
            'Ordered security + ProblemDetails middleware pipeline',
            'Automated integration test suite verifying 201, 400, and 503 probe states',
          ],
          evaluationCriteria: [
            'Zero captive dependencies under ValidateScopes',
            'Deterministic test suite passes independently',
          ],
          status: 'in_progress',
        },
      ],
      createdAt: '2026-11-10T09:05:00.000Z',
      updatedAt: now,
    },
  ];

  const assessments: Assessment[] = [
    {
      id: 'assess-aspnet-di',
      learningPathId: pathId,
      moduleId: 'mod-aspnet-di',
      title: 'DI Lifetimes & Middleware Ordering Assessment',
      learningObjectives: [
        'Distinguish Transient, Scoped, and Singleton lifetimes',
        'Identify captive dependencies and safe resolution strategies',
        'Sequence ASP.NET Core middleware accurately',
      ],
      passThresholdPercent: 75,
      createdAt: '2026-11-10T09:12:00.000Z',
      questions: [
        {
          id: 'q-di-1',
          assessmentId: 'assess-aspnet-di',
          orderIndex: 0,
          type: 'multiple_choice',
          competencyId: 'comp-di-lifetimes',
          difficulty: 'foundational',
          prompt:
            'A Singleton service injects an EF Core DbContext registered with AddDbContext (Scoped by default). What happens when ValidateScopes is enabled in Development?',
          options: [
            {
              id: 'opt-a',
              text: 'The container automatically upgrades the DbContext to Singleton safely.',
            },
            {
              id: 'opt-b',
              text: 'The container throws an InvalidOperationException detecting a captive dependency.',
            },
            {
              id: 'opt-c',
              text: 'A new DbContext is created on every method invocation inside the Singleton.',
            },
            {
              id: 'opt-d',
              text: 'The HTTP request hangs until the Singleton is garbage collected.',
            },
          ],
          correctOptionIds: ['opt-b'],
          expectedCriteria: [
            'Recognizes that ValidateScopes throws InvalidOperationException when resolving a Scoped service from Root scope',
          ],
          rubric: 'Deterministic exact option match.',
          maxPoints: 25,
        },
        {
          id: 'q-di-2',
          assessmentId: 'assess-aspnet-di',
          orderIndex: 1,
          type: 'multiple_select',
          competencyId: 'comp-middleware-pipeline',
          difficulty: 'applied',
          prompt:
            'Select ALL statements that are true about ASP.NET Core middleware execution and lifetime.',
          options: [
            {
              id: 'opt-m1',
              text: 'Convention-based middleware classes are constructed once as Singletons at startup.',
            },
            {
              id: 'opt-m2',
              text: 'UseAuthentication() must be registered before UseAuthorization() for user claims to populate.',
            },
            {
              id: 'opt-m3',
              text: 'Scoped services should be injected into convention-based middleware constructors.',
            },
            {
              id: 'opt-m4',
              text: 'UseExceptionHandler() should wrap downstream routing and endpoint middleware.',
            },
          ],
          correctOptionIds: ['opt-m1', 'opt-m2', 'opt-m4'],
          expectedCriteria: [
            'Convention-based middleware is Singleton; scoped services belong in InvokeAsync',
            'AuthN precedes AuthZ; ExceptionHandler wraps downstream pipeline',
          ],
          rubric: 'Deterministic multi-select scoring with false-positive penalty.',
          maxPoints: 25,
        },
        {
          id: 'q-di-3',
          assessmentId: 'assess-aspnet-di',
          orderIndex: 2,
          type: 'debugging',
          competencyId: 'comp-di-lifetimes',
          difficulty: 'production',
          prompt:
            'Explain why injecting IServiceScopeFactory into a BackgroundService fixes memory leaks and stale data, and write the pattern for safely resolving a Scoped repository inside the loop.',
          codeSnippet: `public class SyncWorker(IOrderRepository orders) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken ct) { /* ... */ }
}`,
          language: 'csharp',
          expectedCriteria: [
            'Identifies IOrderRepository as a captive dependency inside BackgroundService (Singleton)',
            'Uses IServiceScopeFactory.CreateAsyncScope() inside the execution loop',
            'Disposes scope deterministically per iteration',
          ],
          rubric:
            'Award full points if learner explains captive dependency risk and demonstrates CreateScope/CreateAsyncScope with proper disposal.',
          maxPoints: 50,
        },
      ],
    },
  ];

  const progressRecords: LearnerProgressRecord[] = [
    {
      id: 'prog-1',
      userId,
      learningPathId: pathId,
      lessonId: 'les-di-lifetimes',
      completed: true,
      completedAt: '2026-11-15T18:00:00.000Z',
      lastStudiedAt: '2026-11-15T18:00:00.000Z',
      timeSpentMinutes: 38,
    },
  ];

  const competencyEvidence: CompetencyEvidence[] = [
    {
      id: 'ev-1',
      userId,
      competencyId: 'comp-di-lifetimes',
      sourceType: 'exercise',
      sourceId: 'exe-di-1',
      verificationType: 'ai_rubric',
      assisted: true,
      summary:
        'Correctly identified captive dependency in RateLimitPolicy with one hint on CreateAsyncScope.',
      score: 78,
      createdAt: '2026-11-15T18:20:00.000Z',
    },
  ];

  const knowledgeGaps: KnowledgeGap[] = [
    {
      id: 'gap-di-1',
      userId,
      learningPathId: pathId,
      competencyId: 'comp-di-lifetimes',
      topic: 'Scoped vs Transient Disposal Timing',
      description:
        'Understands Singleton captive dependencies conceptually, but needs independent practice verifying when Transient IDisposables are disposed vs Scoped.',
      severity: 'medium',
      recommendedAction:
        'Complete the DI Lifetimes & Middleware Ordering Assessment independently without hints.',
      resolved: false,
      createdAt: '2026-11-15T18:25:00.000Z',
    },
  ];

  const bookmarks: Bookmark[] = [
    {
      id: 'bm-1',
      userId,
      learningPathId: pathId,
      moduleId: 'mod-aspnet-di',
      lessonId: 'les-di-lifetimes',
      lessonTitle: 'Transient, Scoped, and Singleton Lifetimes Under Load',
      note: 'Review IServiceScopeFactory pattern before starting the Outbox capstone.',
      createdAt: '2026-11-15T18:05:00.000Z',
    },
  ];

  const conversations: AIConversation[] = [
    {
      id: 'conv-seed-1',
      userId,
      contextType: 'mentor',
      learningPathId: pathId,
      moduleId: 'mod-aspnet-di',
      lessonId: 'les-di-lifetimes',
      title: 'DI Lifetime Clarification',
      createdAt: '2026-11-15T17:45:00.000Z',
      updatedAt: '2026-11-15T17:47:00.000Z',
      messages: [
        {
          id: 'msg-1',
          conversationId: 'conv-seed-1',
          role: 'user',
          mode: 'explain',
          content:
            'Why does ASP.NET Core not just create a new instance every time instead of having Scoped?',
          createdAt: '2026-11-15T17:45:00.000Z',
        },
        {
          id: 'msg-2',
          conversationId: 'conv-seed-1',
          role: 'assistant',
          mode: 'explain',
          content:
            'Scoped lifetimes give you a shared boundary per HTTP request—critical for patterns like the Unit of Work (DbContext) and per-request correlation context. If DbContext were Transient, a controller and a domain service in the same HTTP request would hold two separate database connections and fail to commit in a single atomic transaction.',
          createdAt: '2026-11-15T17:47:00.000Z',
        },
      ],
    },
  ];

  const reviewSchedules: ReviewSchedule[] = [
    {
      id: 'revsched-comp-di-lifetimes',
      userId,
      learningPathId: pathId,
      moduleId: 'mod-aspnet-di',
      competencyId: 'comp-di-lifetimes',
      competencyCode: 'ASP-101',
      competencyTitle: 'Dependency Injection & Service Lifetimes',
      intervalDays: 2,
      easeFactor: 2.3,
      repetitions: 1,
      retentionFailureCount: 0,
      lastReviewedAt: '2026-11-15T18:20:00.000Z',
      nextDueAt: '2026-11-17T10:00:00.000Z',
      lastScore: 78,
      preferredFormat: 'applied_scenario',
      createdAt: '2026-11-15T18:20:00.000Z',
      updatedAt: '2026-11-15T18:20:00.000Z',
    },
    {
      id: 'revsched-comp-middleware-pipeline',
      userId,
      learningPathId: pathId,
      moduleId: 'mod-aspnet-di',
      competencyId: 'comp-middleware-pipeline',
      competencyCode: 'ASP-102',
      competencyTitle: 'HTTP Middleware Pipeline Ordering',
      intervalDays: 2,
      easeFactor: 2.2,
      repetitions: 0,
      retentionFailureCount: 0,
      lastReviewedAt: '2026-11-14T15:00:00.000Z',
      nextDueAt: '2026-11-16T15:00:00.000Z',
      lastScore: null,
      preferredFormat: 'quick_recall',
      createdAt: '2026-11-14T15:00:00.000Z',
      updatedAt: '2026-11-14T15:00:00.000Z',
    },
  ];

  const referenceChunks: ReferenceDocumentChunk[] = [
    {
      id: 'ref-aspnet-di-1',
      technology: 'ASP.NET Core',
      title: 'Dependency injection in ASP.NET Core — Service lifetimes',
      section: 'Captive Dependencies & Scope Validation',
      sourceUrl:
        'https://learn.microsoft.com/en-us/aspnet/core/fundamentals/dependency-injection',
      versionOrDate: '.NET 8 / 9',
      content:
        'Never resolve a Scoped service from a Singleton directly. Use IServiceScopeFactory.CreateAsyncScope() inside background workers or singleton caches and always validate scopes in Development.',
      embeddingModel: 'pgvector-ready',
      embeddingDimensions: 768,
      embeddingVector: null,
      createdAt: now,
    },
  ];

  return {
    user,
    profile,
    goals,
    learningPaths,
    competencies,
    competencyEvidence,
    assessments,
    assessmentResults: [],
    progressRecords,
    knowledgeGaps,
    bookmarks,
    conversations,
    reviewSchedules,
    reviewAttempts: [],
    labSubmissions: [],
    referenceChunks,
    knowledgeNodes: [],
    misconceptions: [],
    teachingInteractions: [],
    tutoringSessions: [],
    practiceSessions: [],
    assessmentBlueprints: [],
    adaptiveAssessmentSessions: [],
    humanReviews: [],
    humanReviewAuditEvents: [],
    lessonEnrichmentJobs: [],
  };
}
