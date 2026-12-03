import { useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Compass,
  Lock,
  Plus,
  Sparkles,
} from 'lucide-react';
import type {
  NavSection,
  OrchestratorRecommendation,
  WorkspaceSnapshot,
} from '../../../shared/types';
import {
  getOrchestratorCtaLabel,
  getPriorityTierLabel,
  ORCHESTRATOR_ACTION_META,
} from '../../utils/orchestratorUi';
import {
  COMPETENCY_LABELS,
  calculatePathProgress,
  resolveAuthoritativeCompetencyStatus,
} from '../../utils/progression';
import { classifyScheduleStatus } from '../../utils/retention';

interface DashboardViewProps {
  workspace: WorkspaceSnapshot;
  onStartJourney: () => void;
  onOpenLesson: (pathId: string, moduleId: string, lessonId: string) => void;
  onOpenAssessment: (moduleId: string) => void;
  onNavigate: (section: NavSection) => void;
  onResolveGap: (gapId: string, resolved: boolean) => void;
  onOpenRetentionReview: (scheduleId?: string) => void;
  onExecuteRecommendation?: (rec: OrchestratorRecommendation) => void;
}

type FocusPanelTab = 'reviews' | 'skills' | 'gaps';

export function DashboardView({
  workspace,
  onStartJourney,
  onOpenLesson,
  onOpenAssessment,
  onNavigate,
  onResolveGap,
  onOpenRetentionReview,
  onExecuteRecommendation,
}: DashboardViewProps) {
  const [rightTab, setRightTab] = useState<FocusPanelTab>('reviews');

  const activePaths = workspace.learningPaths.filter(
    (p) => p.status === 'active'
  );
  const draftPaths = workspace.learningPaths.filter((p) => p.status === 'draft');
  const primaryPath = activePaths[0];
  const openGaps = workspace.knowledgeGaps.filter((g) => !g.resolved);
  const dueSchedules = (workspace.reviewSchedules ?? [])
    .map((s) => ({ schedule: s, dueStatus: classifyScheduleStatus(s) }))
    .filter((item) => item.dueStatus === 'overdue' || item.dueStatus === 'due')
    .sort((a, b) => a.schedule.nextDueAt.localeCompare(b.schedule.nextDueAt));

  const orchestratorPlan = workspace.orchestratorPlan;
  const primaryOrchestratorRec = orchestratorPlan?.primaryRecommendation ?? null;
  const orchestratorQueue = orchestratorPlan?.recommendations ?? [];
  const progressionGates = orchestratorPlan?.progressionGates ?? [];

  const demonstratedCount = workspace.competencies.filter((c) => {
    const effectiveStatus = resolveAuthoritativeCompetencyStatus(
      c,
      workspace.knowledgeNodes
    );
    return (
      effectiveStatus === 'demonstrated_independently' ||
      effectiveStatus === 'demonstrated_repeatedly' ||
      effectiveStatus === 'mastered' ||
      effectiveStatus === 'demonstrated_with_assistance' ||
      effectiveStatus === 'demonstrated_with_guidance'
    );
  }).length;
  const passedAssessmentsCount = workspace.assessmentResults.filter(
    (r) => r.passed
  ).length;

  const findNextLessonForPath = (path: NonNullable<typeof primaryPath>) => {
    const firstMod = path.milestones[0]?.modules[0];
    return (
      path.milestones
        .flatMap((ms) =>
          ms.modules.flatMap((mod) =>
            mod.lessons.map((les) => ({ mod, les }))
          )
        )
        .find(
          ({ les }) =>
            !workspace.progressRecords.some(
              (r) => r.lessonId === les.id && r.completed
            )
        ) ??
      (firstMod?.lessons[0]
        ? { mod: firstMod, les: firstMod.lessons[0] }
        : null)
    );
  };

  const primaryStats = primaryPath
    ? calculatePathProgress(
        primaryPath,
        workspace.progressRecords,
        workspace.assessmentResults
      )
    : null;
  const primaryNextLesson = primaryPath
    ? findNextLessonForPath(primaryPath)
    : null;

  const triggerRecommendation = (rec: OrchestratorRecommendation) => {
    if (onExecuteRecommendation) {
      onExecuteRecommendation(rec);
      return;
    }
    if (rec.actionTarget.scheduleId) {
      onOpenRetentionReview(rec.actionTarget.scheduleId);
    } else if (rec.lessonId && rec.moduleId) {
      onOpenLesson(rec.learningPathId, rec.moduleId, rec.lessonId);
    } else if (rec.moduleId) {
      onOpenAssessment(rec.moduleId);
    } else {
      onNavigate('progress');
    }
  };

  // Empty / onboarding state for a learner without any active learning path
  if (!primaryPath) {
    return (
      <div className="max-w-3xl space-y-8">
        <section className="space-y-2">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Welcome, {workspace.user.displayName}
          </h1>
          <p className="text-sm sm:text-base text-slate-400">
            Create a structured learning path in any technical or analytical subject to begin studying.
          </p>
        </section>

        <section className="p-6 sm:p-8 rounded-xl border border-white/10 bg-[#111622] space-y-5">
          <div className="space-y-2 max-w-[60ch]">
            <h2 className="font-display text-xl font-semibold text-white">
              Start Your First Learning Path
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Tell SkillForge AI what you want to learn and your current experience level. It calibrates prerequisites, generates lessons and practice exercises, and tracks your competence over time.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={onStartJourney}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Create Learning Path</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('explore')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-white/12 hover:bg-white/[0.04] text-sm font-medium text-slate-200 transition-colors whitespace-nowrap"
            >
              <Compass className="w-4 h-4" />
              <span>Explore Subjects</span>
            </button>
            {draftPaths.length > 0 && (
              <button
                type="button"
                onClick={() => onNavigate('paths')}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
              >
                <span>Review {draftPaths.length} draft path(s)</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </section>
      </div>
    );
  }

  const secondaryOrchestratorQueue = primaryOrchestratorRec
    ? orchestratorQueue.filter((r) => r.id !== primaryOrchestratorRec.id)
    : orchestratorQueue;

  return (
    <div className="space-y-7">
      {/* Greeting + Secondary Navigation */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white">
            Welcome back, {workspace.user.displayName}
          </h1>
          <p className="text-sm text-slate-400">
            Your next step is prioritized deterministically from verified evidence, prerequisites, and retention status.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('explore')}
          className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-white/12 bg-[#111622] hover:bg-white/[0.05] text-xs font-medium text-slate-200 transition-colors whitespace-nowrap self-start sm:self-auto"
        >
          <Compass className="w-3.5 h-3.5" />
          <span>Explore Subjects</span>
        </button>
      </section>

      {/* Primary Focal Card: Orchestrated Next Step */}
      {primaryStats && (
        <section
          aria-label="Recommended next learning activity"
          data-testid="dashboard-orchestrator-primary"
          className="p-6 rounded-xl border border-white/12 bg-[#111622] space-y-5"
        >
          {primaryOrchestratorRec ? (
            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
              <div className="space-y-2.5 min-w-0 max-w-3xl">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span
                    className={`font-medium ${
                      ORCHESTRATOR_ACTION_META[primaryOrchestratorRec.actionType]
                        .tone === 'critical'
                        ? 'text-red-300'
                        : ORCHESTRATOR_ACTION_META[
                              primaryOrchestratorRec.actionType
                            ].tone === 'amber'
                          ? 'text-amber-300'
                          : ORCHESTRATOR_ACTION_META[
                                primaryOrchestratorRec.actionType
                              ].tone === 'emerald'
                            ? 'text-emerald-300'
                            : 'text-blue-300'
                    }`}
                  >
                    {ORCHESTRATOR_ACTION_META[primaryOrchestratorRec.actionType].label}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {getPriorityTierLabel(primaryOrchestratorRec.priorityTier)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{primaryOrchestratorRec.learningPathTitle}</span>
                  {primaryOrchestratorRec.competencyCode && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-300">
                        {primaryOrchestratorRec.competencyCode}
                      </span>
                    </>
                  )}
                  {primaryOrchestratorRec.estimatedMinutes && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {primaryOrchestratorRec.estimatedMinutes} min
                      </span>
                    </>
                  )}
                </div>

                <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                  {primaryOrchestratorRec.title}
                </h2>

                <p className="text-sm text-slate-300 leading-relaxed">
                  <span className="font-medium text-slate-100">
                    Why this is next:{' '}
                  </span>
                  {primaryOrchestratorRec.rationale}
                </p>

                {primaryOrchestratorRec.explanationFactors.length > 0 && (
                  <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400 pt-0.5">
                    {primaryOrchestratorRec.explanationFactors
                      .slice(0, 3)
                      .map((factor, idx) => (
                        <li key={idx} className="flex items-center gap-1.5">
                          <span
                            className="w-1 h-1 rounded-full bg-slate-500 shrink-0"
                            aria-hidden="true"
                          />
                          <span>{factor}</span>
                        </li>
                      ))}
                  </ul>
                )}

                {primaryOrchestratorRec.evidenceIntegrityNote && (
                  <p className="text-xs text-amber-200/90 pt-0.5">
                    {primaryOrchestratorRec.evidenceIntegrityNote}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                {dueSchedules.length > 0 &&
                  primaryOrchestratorRec.actionType !== 'retention_revision' && (
                    <button
                      type="button"
                      onClick={() =>
                        onOpenRetentionReview(dueSchedules[0].schedule.id)
                      }
                      className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/15 text-amber-200 text-sm font-medium transition-colors whitespace-nowrap"
                    >
                      <Brain className="w-4 h-4 text-amber-300" />
                      <span className="tabular-nums">
                        Review Due ({dueSchedules.length})
                      </span>
                    </button>
                  )}

                <button
                  type="button"
                  data-testid="orchestrator-primary-cta"
                  onClick={() => triggerRecommendation(primaryOrchestratorRec)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{getOrchestratorCtaLabel(primaryOrchestratorRec)}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
              <div className="space-y-2 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                  <span className="text-blue-300 font-medium">
                    {primaryPath.subject}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{primaryPath.title}</span>
                  {primaryNextLesson && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {primaryNextLesson.les.estimatedMinutes} min
                      </span>
                    </>
                  )}
                </div>

                <h2 className="font-display text-xl sm:text-2xl font-bold text-white">
                  {primaryNextLesson
                    ? primaryNextLesson.les.title
                    : primaryPath.title}
                </h2>

                {primaryNextLesson && (
                  <p className="text-sm text-slate-400">
                    Module: {primaryNextLesson.mod.title}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 shrink-0">
                {primaryNextLesson && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenLesson(
                        primaryPath.id,
                        primaryNextLesson.mod.id,
                        primaryNextLesson.les.id
                      )
                    }
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium transition-colors whitespace-nowrap"
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>Continue Learning</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="pt-4 border-t border-white/8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex-1 max-w-md space-y-1.5">
              <div className="flex items-center justify-between gap-3 text-xs text-slate-400">
                <span className="tabular-nums">
                  {primaryStats.completedLessons}/{primaryStats.totalLessons} lessons
                  {' · '}
                  {primaryStats.passedAssessments}/{primaryStats.totalModules} assessments
                </span>
                <span className="font-mono font-medium text-slate-200 tabular-nums">
                  {primaryStats.overallPercent}%
                </span>
              </div>
              <div
                role="progressbar"
                aria-valuenow={primaryStats.overallPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Active path completion"
                className="h-1.5 rounded-full bg-white/8 overflow-hidden"
              >
                <div
                  className="h-full bg-blue-500 transition-all"
                  style={{ width: `${primaryStats.overallPercent}%` }}
                />
              </div>
            </div>

            {/* Quiet Secondary Stats Strip */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-400 tabular-nums">
              <span>
                Skills verified:{' '}
                <strong className="text-slate-200 font-mono">
                  {demonstratedCount}/{workspace.competencies.length}
                </strong>
              </span>
              <span>
                Quizzes passed:{' '}
                <strong className="text-slate-200 font-mono">
                  {passedAssessmentsCount}
                </strong>
              </span>
              <span>
                Streak:{' '}
                <strong className="text-slate-200 font-mono">
                  {workspace.profile.currentStreakDays}d
                </strong>
              </span>
            </div>
          </div>
        </section>
      )}

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Adaptive Up Next Queue & Progression Gates */}
        <section className="lg:col-span-7 space-y-4">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-display text-base font-semibold text-white">
                Up Next
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('paths')}
                className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
              >
                All paths ({workspace.learningPaths.length})
              </button>
            </div>

            {secondaryOrchestratorQueue.length === 0 &&
            (!orchestratorPlan || orchestratorQueue.length === 0) ? (
              workspace.recommendations.length === 0 ? (
                <div className="p-5 rounded-xl border border-white/10 bg-[#111622] text-sm text-slate-400">
                  You are caught up on lessons, assessments, and scheduled reviews.
                </div>
              ) : (
                <div className="divide-y divide-white/8 rounded-xl border border-white/10 bg-[#111622]">
                  {workspace.recommendations.slice(0, 4).map((rec) => (
                    <div
                      key={rec.id}
                      className="p-4 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs text-slate-400">
                          {rec.type === 'retention_review' && 'Spaced Review'}
                          {rec.type === 'remediation' && 'Skill Gap'}
                          {rec.type === 'lesson' && 'Next Lesson'}
                          {rec.type === 'assessment' && 'Module Quiz'}
                          {rec.type === 'project' && 'Project'}
                        </div>
                        <div className="text-sm font-medium text-slate-100 truncate">
                          {rec.title}
                        </div>
                        <div className="text-xs text-slate-400 truncate">
                          {rec.reason}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (rec.type === 'retention_review') {
                            onOpenRetentionReview(rec.scheduleId);
                          } else if (rec.lessonId && rec.moduleId) {
                            onOpenLesson(
                              rec.learningPathId,
                              rec.moduleId,
                              rec.lessonId
                            );
                          } else if (rec.type === 'assessment' && rec.moduleId) {
                            onOpenAssessment(rec.moduleId);
                          } else if (rec.type === 'remediation') {
                            onNavigate('mentor');
                          } else {
                            onNavigate('progress');
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:border-blue-500/40 hover:bg-white/[0.04] text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
                      >
                        <span>Open</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )
            ) : secondaryOrchestratorQueue.length === 0 ? (
              <div className="p-5 rounded-xl border border-white/10 bg-[#111622] text-sm text-slate-400">
                Focus on your primary recommended activity above—no conflicting secondary actions are pending.
              </div>
            ) : (
              <div
                data-testid="dashboard-orchestrator-queue"
                className="divide-y divide-white/8 rounded-xl border border-white/10 bg-[#111622]"
              >
                {secondaryOrchestratorQueue.slice(0, 5).map((rec) => {
                  const meta = ORCHESTRATOR_ACTION_META[rec.actionType];
                  return (
                    <div
                      key={rec.id}
                      className="p-4 flex items-start justify-between gap-4"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                          <span
                            className={`font-medium ${
                              meta.tone === 'critical'
                                ? 'text-red-300'
                                : meta.tone === 'amber'
                                  ? 'text-amber-300'
                                  : meta.tone === 'emerald'
                                    ? 'text-emerald-300'
                                    : 'text-blue-300'
                            }`}
                          >
                            {meta.label}
                          </span>
                          {rec.competencyCode && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-slate-300">
                                {rec.competencyCode}
                              </span>
                            </>
                          )}
                          {rec.estimatedMinutes && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="tabular-nums">
                                {rec.estimatedMinutes} min
                              </span>
                            </>
                          )}
                        </div>
                        <div className="text-sm font-medium text-slate-100">
                          {rec.title}
                        </div>
                        <p className="text-xs text-slate-400 leading-relaxed">
                          {rec.rationale}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => triggerRecommendation(rec)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/12 hover:border-blue-500/40 hover:bg-white/[0.04] text-xs font-medium text-slate-200 whitespace-nowrap shrink-0 mt-0.5"
                      >
                        <span>{getOrchestratorCtaLabel(rec)}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {progressionGates.length > 0 && (
            <section
              aria-label="Active progression locks"
              data-testid="dashboard-progression-gates"
              className="p-4 rounded-xl border border-amber-500/25 bg-[#111622] space-y-2.5"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-amber-300">
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span className="tabular-nums">
                  Progression Gates Active ({progressionGates.length})
                </span>
              </div>
              <ul className="space-y-1.5 text-xs text-slate-300">
                {progressionGates.slice(0, 3).map((gate) => (
                  <li
                    key={`${gate.scopeId}-${gate.blockingType}`}
                    className="flex flex-col gap-0.5"
                  >
                    <span className="font-medium text-slate-100">
                      {gate.scopeTitle}
                    </span>
                    <span className="text-slate-400">{gate.reason}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </section>

        {/* Right: Single Tabbed Focus Panel (Reviews / Skills / Gaps) */}
        <section className="lg:col-span-5 rounded-xl border border-white/10 bg-[#111622] overflow-hidden">
          <div
            role="tablist"
            aria-label="Quick status views"
            className="grid grid-cols-3 border-b border-white/8 bg-[#0E121B]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'reviews'}
              onClick={() => setRightTab('reviews')}
              className={`py-3 px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                rightTab === 'reviews'
                  ? 'text-white border-b-2 border-blue-500 bg-[#111622]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Reviews ({dueSchedules.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'skills'}
              onClick={() => setRightTab('skills')}
              className={`py-3 px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                rightTab === 'skills'
                  ? 'text-white border-b-2 border-blue-500 bg-[#111622]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Skills ({workspace.competencies.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={rightTab === 'gaps'}
              onClick={() => setRightTab('gaps')}
              className={`py-3 px-2 text-xs font-medium transition-colors whitespace-nowrap ${
                rightTab === 'gaps'
                  ? 'text-white border-b-2 border-blue-500 bg-[#111622]'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Gaps ({openGaps.length})
            </button>
          </div>

          <div className="p-5">
            {rightTab === 'reviews' && (
              <div className="space-y-3">
                {dueSchedules.length === 0 ? (
                  <div className="py-4 text-center space-y-2">
                    <p className="text-sm text-slate-300">
                      No reviews due right now.
                    </p>
                    {(workspace.reviewSchedules?.length ?? 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => onOpenRetentionReview()}
                        className="text-xs font-medium text-blue-400 hover:text-blue-300"
                      >
                        Practice a review early
                      </button>
                    )}
                  </div>
                ) : (
                  dueSchedules.slice(0, 4).map(({ schedule, dueStatus }) => (
                    <div
                      key={schedule.id}
                      className="flex items-center justify-between gap-3 py-2.5 border-b border-white/6 last:border-0"
                    >
                      <div className="min-w-0">
                        <div className="text-xs text-amber-400 font-medium">
                          {dueStatus === 'overdue' ? 'Overdue' : 'Due'} ·{' '}
                          <span className="font-mono text-slate-400 font-normal">
                            {schedule.competencyCode}
                          </span>
                        </div>
                        <div className="text-sm font-medium text-slate-100 truncate mt-0.5">
                          {schedule.competencyTitle}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenRetentionReview(schedule.id)}
                        className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap shrink-0"
                      >
                        Review
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {rightTab === 'skills' && (
              <div className="space-y-3.5">
                {workspace.competencies.slice(0, 5).map((comp) => (
                  <div key={comp.id} className="space-y-1.5">
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-slate-200 font-medium truncate">
                        {comp.title}
                      </span>
                      <span className="text-slate-400 shrink-0">
                        {COMPETENCY_LABELS[comp.status]}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/8 overflow-hidden">
                      <div
                        className="h-full bg-blue-500"
                        style={{ width: `${comp.confidenceScore}%` }}
                      />
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => onNavigate('progress')}
                  className="pt-1 inline-flex items-center gap-1 text-xs font-medium text-blue-400 hover:text-blue-300"
                >
                  <span>Full skill breakdown</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {rightTab === 'gaps' && (
              <div className="space-y-3">
                {openGaps.length === 0 ? (
                  <div className="text-sm text-slate-400 flex items-center gap-2 py-3">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>No open skill gaps right now.</span>
                  </div>
                ) : (
                  openGaps.map((gap) => (
                    <div
                      key={gap.id}
                      className="py-2.5 border-b border-white/6 last:border-0 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-amber-300 truncate">
                          {gap.topic}
                        </span>
                        <span className="font-mono text-slate-400 shrink-0">
                          {gap.severity}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 line-clamp-2">
                        {gap.description}
                      </p>
                      <div className="flex items-center justify-between pt-1 text-xs">
                        <button
                          type="button"
                          onClick={() => onNavigate('mentor')}
                          className="font-medium text-blue-400 hover:text-blue-300"
                        >
                          Practice with Mentor
                        </button>
                        <button
                          type="button"
                          onClick={() => onResolveGap(gap.id, true)}
                          className="text-slate-400 hover:text-slate-200"
                        >
                          Mark resolved
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
