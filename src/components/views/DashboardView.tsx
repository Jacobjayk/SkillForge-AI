import {
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Compass,
  Play,
  Plus,
  Sparkles,
  TerminalSquare,
} from 'lucide-react';
import type {
  NavSection,
  OrchestratorRecommendation,
  WorkspaceSnapshot,
} from '../../../shared/types';
import {
  getOrchestratorCtaLabel,
  ORCHESTRATOR_ACTION_META,
} from '../../utils/orchestratorUi';
import { calculatePathProgress } from '../../utils/progression';
import { classifyScheduleStatus } from '../../utils/retention';

interface DashboardViewProps {
  workspace: WorkspaceSnapshot;
  onStartJourney: (prefill?: string) => void;
  onOpenLesson: (pathId: string, moduleId: string, lessonId: string) => void;
  onOpenAssessment: (moduleId: string) => void;
  onNavigate: (section: NavSection) => void;
  onResolveGap: (gapId: string, resolved: boolean) => void;
  onOpenRetentionReview: (scheduleId?: string) => void;
  onExecuteRecommendation?: (rec: OrchestratorRecommendation) => void;
}

const STARTER_TOPICS = [
  'System Design & Distributed Systems',
  'TypeScript & React Architecture',
  'Python for Data & Backend',
  'C# & ASP.NET Core',
  'SQL & Database Internals',
  'Machine Learning Foundations',
];

export function DashboardView({
  workspace,
  onStartJourney,
  onOpenLesson,
  onOpenAssessment,
  onNavigate,
  onOpenRetentionReview,
  onExecuteRecommendation,
}: DashboardViewProps) {
  const activePaths = workspace.learningPaths.filter(
    (p) => p.status === 'active'
  );
  const allPaths = workspace.learningPaths;
  const primaryPath = activePaths[0] ?? allPaths[0] ?? null;

  const dueSchedules = (workspace.reviewSchedules ?? [])
    .map((s) => ({ schedule: s, dueStatus: classifyScheduleStatus(s) }))
    .filter((item) => item.dueStatus === 'overdue' || item.dueStatus === 'due');

  const orchestratorQueue = workspace.orchestratorPlan?.recommendations ?? [];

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

  const triggerRecommendation = (rec: OrchestratorRecommendation) => {
    if (onExecuteRecommendation) {
      onExecuteRecommendation(rec);
      return;
    }
    if (rec.actionType === 'retention_revision') {
      onOpenRetentionReview();
      return;
    }
    if (
      (rec.actionType === 'formal_assessment' ||
        rec.actionType === 'transfer_assessment') &&
      rec.moduleId
    ) {
      onOpenAssessment(rec.moduleId);
      return;
    }
    if (rec.learningPathId && rec.moduleId && rec.lessonId) {
      onOpenLesson(rec.learningPathId, rec.moduleId, rec.lessonId);
      return;
    }
    onNavigate('classroom');
  };

  // =========================================================================
  // Clean Start-From-Scratch Experience (No Pre-Loaded Courses)
  // =========================================================================
  if (allPaths.length === 0) {
    return (
      <div className="max-w-4xl mx-auto py-8 sm:py-14 space-y-10">
        <section className="rounded-2xl border border-white/10 bg-gradient-to-b from-[#131926] to-[#0E131D] p-8 sm:p-12 text-center space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/25 text-xs font-medium text-blue-300">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Your Personal Learning Workspace</span>
          </div>

          <div className="space-y-3 max-w-xl mx-auto">
            <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white">
              What do you want to master next?
            </h1>
            <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
              Build a tailored course from scratch with structured lessons, hands-on
              coding challenges, and verified mastery checks.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => onStartJourney()}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors shadow-lg shadow-blue-600/20"
            >
              <Plus className="w-4 h-4" />
              <span>Create Learning Path</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('labs')}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-white/12 hover:bg-white/5 text-slate-200 text-sm font-medium transition-colors"
            >
              <TerminalSquare className="w-4 h-4 text-emerald-400" />
              <span>Try Coding Labs</span>
            </button>
          </div>

          <div className="pt-4 border-t border-white/8 space-y-3">
            <p className="text-xs text-slate-500">Or pick a topic to start quickly</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {STARTER_TOPICS.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => onStartJourney(topic)}
                  className="px-3.5 py-1.5 rounded-lg border border-white/10 bg-white/[0.03] hover:bg-blue-500/10 hover:border-blue-500/30 text-xs text-slate-300 hover:text-white transition-colors"
                >
                  {topic}
                </button>
              ))}
            </div>
          </div>
        </section>

        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-5 rounded-xl border border-white/8 bg-[#111622] space-y-2">
            <Compass className="w-5 h-5 text-blue-400" />
            <h2 className="text-sm font-semibold text-white">1. Structured Path</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Quick diagnostic builds a focused syllabus tailored to your current level.
            </p>
          </div>
          <div className="p-5 rounded-xl border border-white/8 bg-[#111622] space-y-2">
            <TerminalSquare className="w-5 h-5 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">2. Practice &amp; Code</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Solve interactive challenges against real tests with optional AI tips.
            </p>
          </div>
          <div className="p-5 rounded-xl border border-white/8 bg-[#111622] space-y-2">
            <CheckCircle2 className="w-5 h-5 text-violet-400" />
            <h2 className="text-sm font-semibold text-white">3. Prove Mastery</h2>
            <p className="text-xs text-slate-400 leading-relaxed">
              Spaced reviews and assessments verify skills that actually stick.
            </p>
          </div>
        </section>
      </div>
    );
  }

  // =========================================================================
  // Clean Dometrain-Style Active Workspace
  // =========================================================================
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

  const upNextItems = orchestratorQueue.slice(0, 3);

  return (
    <div className="max-w-5xl mx-auto space-y-8 pb-10">
      {/* Continue Learning Hero Card */}
      {primaryPath && primaryStats && (
        <section className="rounded-2xl border border-white/10 bg-gradient-to-r from-[#131A29] to-[#101522] p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-3 min-w-0 flex-1">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-blue-400">
              <BookOpen className="w-3.5 h-3.5" />
              <span>Continue Learning</span>
            </div>

            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
              {primaryPath.title}
            </h1>

            {primaryNextLesson && (
              <p className="text-sm text-slate-400 truncate">
                Next up: <span className="text-slate-200">{primaryNextLesson.les.title}</span>
              </p>
            )}

            <div className="max-w-md pt-1 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>
                  {primaryStats.completedLessons} of {primaryStats.totalLessons} lessons completed
                </span>
                <span className="font-mono text-slate-200">
                  {primaryStats.overallPercent}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-white/8 overflow-hidden">
                <div
                  className="h-full rounded-full bg-blue-500 transition-all"
                  style={{ width: `${primaryStats.overallPercent}%` }}
                />
              </div>
            </div>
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
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Resume Course</span>
              </button>
            )}
            {dueSchedules.length > 0 && (
              <button
                type="button"
                onClick={() => onOpenRetentionReview(dueSchedules[0].schedule.id)}
                className="inline-flex items-center gap-2 px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/15 text-amber-200 text-sm font-medium transition-colors"
              >
                <Brain className="w-4 h-4" />
                <span>{dueSchedules.length} Due Review{dueSchedules.length > 1 ? 's' : ''}</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Up Next (Clean, Minimal Action Rows) */}
      {upNextItems.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Up Next</h2>
          </div>

          <div className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden">
            {upNextItems.map((rec) => {
              const meta = ORCHESTRATOR_ACTION_META[rec.actionType];
              return (
                <div
                  key={rec.id}
                  className="px-5 py-4 flex items-center justify-between gap-4 hover:bg-white/[0.02] transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <span className="font-medium text-blue-400">{meta.label}</span>
                      <span>·</span>
                      <span>{rec.estimatedMinutes} min</span>
                    </div>
                    <div className="text-sm font-medium text-white truncate">
                      {rec.title}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => triggerRecommendation(rec)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-white/12 hover:bg-white/5 text-xs font-medium text-slate-200 shrink-0 transition-colors"
                  >
                    <span>{getOrchestratorCtaLabel(rec)}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* My Courses Grid */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-white">
            My Learning Paths ({allPaths.length})
          </h2>
          <button
            type="button"
            onClick={() => onStartJourney()}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-400 hover:text-blue-300"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Path</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {allPaths.map((path) => {
            const stats = calculatePathProgress(
              path,
              workspace.progressRecords,
              workspace.assessmentResults
            );
            const next = findNextLessonForPath(path);
            return (
              <div
                key={path.id}
                className="p-5 rounded-xl border border-white/10 bg-[#111622] hover:border-white/20 transition-colors flex flex-col justify-between gap-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-blue-400 font-medium capitalize">
                      {path.status}
                    </span>
                    <span className="text-slate-400 font-mono">
                      {stats.overallPercent}%
                    </span>
                  </div>
                  <h3 className="font-display text-base font-semibold text-white">
                    {path.title}
                  </h3>
                  <div className="h-1.5 rounded-full bg-white/8 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-blue-500"
                      style={{ width: `${stats.overallPercent}%` }}
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs text-slate-400">
                    {stats.completedLessons}/{stats.totalLessons} lessons
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      next
                        ? onOpenLesson(path.id, next.mod.id, next.les.id)
                        : onNavigate('paths')
                    }
                    className="inline-flex items-center gap-1 text-xs font-medium text-white hover:text-blue-300"
                  >
                    <span>Open</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
