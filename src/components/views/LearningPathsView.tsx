import { useState } from 'react';
import {
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { LearningPath, WorkspaceSnapshot } from '../../../shared/types';
import { calculatePathProgress } from '../../utils/progression';
import { classifyScheduleStatus } from '../../utils/retention';

interface LearningPathsViewProps {
  workspace: WorkspaceSnapshot;
  onStartJourney: () => void;
  onReviewDraft?: (path: LearningPath) => void;
  onApprovePath: (pathId: string) => Promise<void>;
  onArchivePath: (pathId: string, status: LearningPath['status']) => Promise<void>;
  onDeletePath: (pathId: string) => Promise<void>;
  onOpenLesson: (pathId: string, moduleId: string, lessonId: string) => void;
  onOpenRetentionReview: (scheduleId?: string) => void;
}

export function LearningPathsView({
  workspace,
  onStartJourney,
  onReviewDraft,
  onApprovePath,
  onArchivePath,
  onDeletePath,
  onOpenLesson,
  onOpenRetentionReview,
}: LearningPathsViewProps) {
  const [filter, setFilter] = useState<'all' | 'active' | 'draft' | 'archived'>(
    'all'
  );
  const [expandedPathId, setExpandedPathId] = useState<string | null>(null);

  const filtered = workspace.learningPaths.filter((p) =>
    filter === 'all' ? true : p.status === filter
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Learning Paths
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Review what each path covers, prerequisites, and expected outcomes before opening its curriculum.
          </p>
        </div>

        <button
          type="button"
          onClick={onStartJourney}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>New Path</span>
        </button>
      </div>

      {/* Segmented filter */}
      <div
        role="tablist"
        aria-label="Filter learning paths"
        className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/8"
      >
        {(['all', 'active', 'draft', 'archived'] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            role="tab"
            aria-selected={filter === tab}
            onClick={() => setFilter(tab)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap ${
              filter === tab
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="p-8 rounded-xl border border-white/10 bg-[#111622] text-center space-y-3">
          <p className="text-sm text-slate-300">
            No learning paths match this filter.
          </p>
          <button
            type="button"
            onClick={onStartJourney}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Create Learning Path</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((path) => {
            const stats = calculatePathProgress(
              path,
              workspace.progressRecords,
              workspace.assessmentResults
            );
            const isExpanded = expandedPathId === path.id;
            const pathDue = (workspace.reviewSchedules ?? []).filter((s) => {
              if (s.learningPathId !== path.id) return false;
              const st = classifyScheduleStatus(s);
              return st === 'overdue' || st === 'due';
            });
            const firstLessonEntry = (() => {
              const mod = path.milestones[0]?.modules[0];
              const les = mod?.lessons[0];
              return mod && les ? { mod, les } : null;
            })();

            return (
              <div
                key={path.id}
                className="rounded-xl border border-white/10 bg-[#111622] overflow-hidden"
              >
                <div className="p-5 sm:p-6 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span
                          className={
                            path.status === 'active'
                              ? 'text-emerald-400 font-medium'
                              : path.status === 'draft'
                                ? 'text-amber-400 font-medium'
                                : 'text-slate-400'
                          }
                        >
                          {path.status === 'active'
                            ? 'Active'
                            : path.status === 'draft'
                              ? 'Draft'
                              : 'Archived'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{path.subject}</span>
                        {path.suggestedDurationWeeks > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              ~{path.suggestedDurationWeeks} weeks estimated
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {stats.overallPercent}% complete
                        </span>
                      </div>

                      <h2 className="font-display text-lg font-semibold text-white">
                        {path.title}
                      </h2>
                      <p className="text-sm text-slate-300 max-w-[68ch] leading-relaxed">
                        {path.overallObjective}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {firstLessonEntry && path.status === 'active' && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenLesson(
                              path.id,
                              firstLessonEntry.mod.id,
                              firstLessonEntry.les.id
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                          <span>Study</span>
                        </button>
                      )}

                      {pathDue.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onOpenRetentionReview(pathDue[0].id)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/15 text-amber-200 text-xs font-medium whitespace-nowrap"
                        >
                          <Brain className="w-3.5 h-3.5" />
                          <span>Review ({pathDue.length})</span>
                        </button>
                      )}

                      {path.status === 'draft' && (
                        <>
                          {onReviewDraft && (
                            <button
                              type="button"
                              onClick={() => onReviewDraft(path)}
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/15 text-cyan-200 text-xs font-medium whitespace-nowrap"
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>Review &amp; Refine</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onApprovePath(path.id)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Approve &amp; Start</span>
                          </button>
                        </>
                      )}

                      {path.status === 'active' && (
                        <button
                          type="button"
                          onClick={() => onArchivePath(path.id, 'archived')}
                          className="px-3 py-2 rounded-lg border border-white/10 hover:bg-white/5 text-xs text-slate-300 whitespace-nowrap"
                        >
                          Archive
                        </button>
                      )}

                      {path.status === 'archived' && (
                        <button
                          type="button"
                          onClick={() => onArchivePath(path.id, 'active')}
                          className="px-3 py-2 rounded-lg border border-white/10 hover:bg-white/5 text-xs text-slate-300 whitespace-nowrap"
                        >
                          Restore
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setExpandedPathId(isExpanded ? null : path.id)
                        }
                        aria-expanded={isExpanded}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 hover:bg-white/5 text-xs font-medium text-slate-200 whitespace-nowrap"
                      >
                        {isExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                        <span>Curriculum ({stats.totalLessons})</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onDeletePath(path.id)}
                        aria-label={`Delete learning path '${path.title}'`}
                        className="p-2 rounded-lg border border-white/10 hover:border-red-500/40 hover:text-red-400 text-slate-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Discovery Summary Row: Audience, Prerequisites, Expected Outcome */}
                  <dl className="pt-4 border-t border-white/8 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                    <div className="space-y-1">
                      <dt className="text-slate-400">Suitable For</dt>
                      <dd className="text-slate-200">
                        {path.startingProficiency} → {path.desiredProficiency}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-slate-400">Assumed Prerequisites</dt>
                      <dd className="text-slate-200">
                        {path.prerequisites.length > 0
                          ? path.prerequisites.map((pr) => pr.title).join(', ')
                          : 'None — starts from core concepts'}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-slate-400">Target Outcome</dt>
                      <dd className="text-slate-200">
                        {path.completionCriteria[0] ||
                          `Demonstrate ${path.desiredProficiency} competence in ${path.subject}`}
                      </dd>
                    </div>
                  </dl>
                </div>

                {/* Expandable Full Curriculum */}
                {isExpanded && (
                  <div className="border-t border-white/8 bg-[#0D111A] p-5 sm:p-6 space-y-6">
                    {path.completionCriteria.length > 1 && (
                      <div className="space-y-1.5">
                        <div className="text-xs font-medium text-slate-400">
                          What You Will Be Able To Do Afterwards
                        </div>
                        <ul className="list-disc pl-5 text-xs text-slate-300 space-y-1">
                          {path.completionCriteria.map((crit, idx) => (
                            <li key={idx}>{crit}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {path.milestones.map((ms) => (
                      <div key={ms.id} className="space-y-3">
                        <div className="flex items-baseline justify-between gap-2 pb-2 border-b border-white/8">
                          <div>
                            <h3 className="font-display text-sm font-semibold text-white">
                              {ms.title}
                            </h3>
                            <p className="text-xs text-slate-400 mt-0.5">
                              {ms.outcome}
                            </p>
                          </div>
                          <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                            {ms.estimatedHours} hrs
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          {ms.modules.map((mod) => (
                            <div key={mod.id} className="space-y-2 py-1">
                              <div className="flex items-baseline justify-between gap-2">
                                <div className="text-sm font-semibold text-slate-100">
                                  {mod.title}
                                </div>
                                <span className="text-xs text-slate-400 tabular-nums shrink-0">
                                  {mod.estimatedMinutes}m
                                </span>
                              </div>

                              <div className="space-y-1">
                                {mod.lessons.map((les) => {
                                  const done = workspace.progressRecords.some(
                                    (r) => r.lessonId === les.id && r.completed
                                  );
                                  return (
                                    <button
                                      key={les.id}
                                      type="button"
                                      onClick={() =>
                                        onOpenLesson(path.id, mod.id, les.id)
                                      }
                                      className="w-full text-left flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg hover:bg-white/[0.04] text-xs text-slate-200 transition-colors"
                                    >
                                      <span className="flex items-center gap-2 min-w-0">
                                        <BookOpen className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                                        <span className="truncate">
                                          {les.title}
                                        </span>
                                      </span>
                                      <span
                                        className={`shrink-0 ${
                                          done
                                            ? 'text-emerald-400'
                                            : 'text-slate-400'
                                        }`}
                                      >
                                        {done ? 'Completed' : 'Open'}
                                      </span>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
