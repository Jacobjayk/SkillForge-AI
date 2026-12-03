import { useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  Brain,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ShieldCheck,
} from 'lucide-react';
import type {
  CompetencyStatus,
  EvidenceDimension,
  WorkspaceSnapshot,
} from '../../../shared/types';
import {
  COMPETENCY_LABELS,
  EVIDENCE_DIMENSION_LABELS,
  createDefaultDimensionScores,
  resolveAuthoritativeCompetencyStatus,
} from '../../utils/progression';
import { classifyScheduleStatus } from '../../utils/retention';

interface ProgressSkillsViewProps {
  workspace: WorkspaceSnapshot;
  onResolveGap: (gapId: string, resolved: boolean) => void;
  onOpenLesson: (pathId: string, moduleId: string, lessonId: string) => void;
  onOpenRetentionReview: (scheduleId?: string) => void;
  onOpenRetentionStudio?: () => void;
}

const ORDERED_DIMENSIONS: EvidenceDimension[] = [
  'conceptual_understanding',
  'practical_implementation',
  'independent_problem_solving',
  'explanation_reasoning',
  'knowledge_retention',
  'transfer_unfamiliar',
];

type ProgressTab = 'skills' | 'reviews' | 'history';

function getImprovementGuidance(status: CompetencyStatus): string {
  switch (status) {
    case 'not_started':
      return 'Next: Study the related lesson in Classroom to introduce this skill.';
    case 'attempted':
    case 'introduced':
      return 'Next: Practise with an exercise or take the module quiz to build evidence.';
    case 'practising':
    case 'demonstrated_with_guidance':
    case 'demonstrated_with_assistance':
      return 'Next: Pass a quiz, coding lab, or retention check without hints to verify independently.';
    case 'demonstrated_independently':
    case 'demonstrated_repeatedly':
      return 'Next: Pass another independent transfer check or retention review to reach Mastered.';
    case 'mastered':
      return 'Verified across independent and retained demonstrations. Keep sharp with scheduled reviews.';
  }
}

export function ProgressSkillsView({
  workspace,
  onResolveGap,
  onOpenLesson,
  onOpenRetentionReview,
  onOpenRetentionStudio,
}: ProgressSkillsViewProps) {
  const [activeTab, setActiveTab] = useState<ProgressTab>('skills');
  const [expandedCompId, setExpandedCompId] = useState<string | null>(null);

  const schedules = [...(workspace.reviewSchedules ?? [])].sort((a, b) =>
    a.nextDueAt.localeCompare(b.nextDueAt)
  );
  const openGapCount = workspace.knowledgeGaps.filter((g) => !g.resolved).length;
  const dueReviewCount = schedules.filter((s) => {
    const st = classifyScheduleStatus(s);
    return st === 'overdue' || st === 'due';
  }).length;

  const verifiedCount = workspace.competencies.filter((c) => {
    const effectiveStatus = resolveAuthoritativeCompetencyStatus(
      c,
      workspace.knowledgeNodes
    );
    return (
      effectiveStatus === 'demonstrated_independently' ||
      effectiveStatus === 'demonstrated_repeatedly' ||
      effectiveStatus === 'mastered'
    );
  }).length;
  const verifiedPercent =
    workspace.competencies.length > 0
      ? Math.round((verifiedCount / workspace.competencies.length) * 100)
      : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Progress &amp; Skills
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Skills advance only through verified quizzes, labs, and unassisted recall — never passive reading alone.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Progress sections"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/8 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'skills'}
            onClick={() => setActiveTab('skills')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              activeTab === 'skills'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Skills ({workspace.competencies.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'reviews'}
            onClick={() => setActiveTab('reviews')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              activeTab === 'reviews'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Reviews ({schedules.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'history'}
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
              activeTab === 'history'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            Gaps &amp; Log ({openGapCount})
          </button>
        </div>
      </div>

      {/* Simple Visual Summary First */}
      <section
        aria-label="Readiness overview"
        className="p-5 rounded-xl border border-white/10 bg-[#111622] flex flex-col md:flex-row md:items-center justify-between gap-5"
      >
        <div className="space-y-2 flex-1 max-w-lg">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="font-medium text-slate-200">
              Independent Verification Progress
            </span>
            <span className="font-mono tabular-nums text-slate-300">
              {verifiedCount} of {workspace.competencies.length} verified ({verifiedPercent}%)
            </span>
          </div>
          <div
            role="progressbar"
            aria-valuenow={verifiedPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Independent skill verification progress"
            className="h-2 rounded-full bg-white/8 overflow-hidden"
          >
            <div
              className="h-full bg-emerald-500 transition-all"
              style={{ width: `${verifiedPercent}%` }}
            />
          </div>
          <p className="text-xs text-slate-400">
            Measures how many skills you have demonstrated without hints across quizzes, coding labs, or retention checks.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs shrink-0">
          <div>
            <div className="text-slate-400">Due Reviews</div>
            <div className="font-mono text-base font-semibold text-white tabular-nums mt-0.5">
              {dueReviewCount}
            </div>
          </div>
          <div className="h-8 w-px bg-white/10 hidden sm:block" aria-hidden="true" />
          <div>
            <div className="text-slate-400">Open Gaps</div>
            <div className="font-mono text-base font-semibold text-white tabular-nums mt-0.5">
              {openGapCount}
            </div>
          </div>
          {dueReviewCount > 0 && (
            <button
              type="button"
              onClick={() => onOpenRetentionReview(schedules[0]?.id)}
              className="px-3.5 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
            >
              Clear Due Review
            </button>
          )}
        </div>
      </section>

      {/* TAB 1: SKILLS MATRIX */}
      {activeTab === 'skills' && (
        <section className="rounded-xl border border-white/10 bg-[#111622] divide-y divide-white/8 overflow-hidden">
          {workspace.competencies.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-400">
              Approve a learning path to begin tracking individual competencies.
            </div>
          ) : (
            workspace.competencies.map((comp) => {
              const effectiveStatus = resolveAuthoritativeCompetencyStatus(
                comp,
                workspace.knowledgeNodes
              );
              const dims = {
                ...createDefaultDimensionScores(0),
                ...(comp.dimensionScores ?? {}),
              };
              const isExpanded = expandedCompId === comp.id;
              const isStrong =
                effectiveStatus === 'mastered' ||
                effectiveStatus === 'demonstrated_repeatedly' ||
                effectiveStatus === 'demonstrated_independently';
              const isDeveloping =
                effectiveStatus === 'practising' ||
                effectiveStatus === 'demonstrated_with_assistance' ||
                effectiveStatus === 'demonstrated_with_guidance';

              return (
                <div key={comp.id} className="p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-mono text-slate-400">
                          {comp.code}
                        </span>
                        <span className="text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <span
                          className={
                            isStrong
                              ? 'text-emerald-400 font-medium'
                              : isDeveloping
                                ? 'text-blue-300 font-medium'
                                : 'text-slate-400'
                          }
                        >
                          {COMPETENCY_LABELS[effectiveStatus]}
                        </span>
                      </div>
                      <h2 className="text-base font-semibold text-white">
                        {comp.title}
                      </h2>
                      <p className="text-xs text-slate-300 max-w-2xl">
                        {comp.description}
                      </p>
                      <p className="text-xs text-slate-400">
                        {getImprovementGuidance(effectiveStatus)}
                      </p>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-left sm:text-right">
                        <div className="text-xs text-slate-400">
                          Evidence Score
                        </div>
                        <div className="font-mono text-lg font-semibold text-white tabular-nums">
                          {comp.confidenceScore}%
                        </div>
                      </div>

                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedCompId(isExpanded ? null : comp.id)
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 hover:bg-white/[0.04] text-xs font-medium text-slate-200 whitespace-nowrap"
                      >
                        <span>
                          {isExpanded ? 'Hide Evidence' : 'Evidence Details'}
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 transition-transform ${
                            isExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="pt-4 border-t border-white/8 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
                        {ORDERED_DIMENSIONS.map((dim) => {
                          const val = dims[dim] ?? 0;
                          return (
                            <div key={dim} className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="text-slate-300 truncate">
                                  {EVIDENCE_DIMENSION_LABELS[dim]}
                                </span>
                                <span className="font-mono tabular-nums text-slate-200">
                                  {val}%
                                </span>
                              </div>
                              <div className="h-1.5 rounded-full bg-white/8 overflow-hidden">
                                <div
                                  className={`h-full ${
                                    val >= 80
                                      ? 'bg-emerald-500'
                                      : val >= 50
                                        ? 'bg-blue-500'
                                        : 'bg-slate-500'
                                  }`}
                                  style={{ width: `${val}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {comp.lastTransitionReason && (
                        <p className="text-xs text-slate-400 pt-1">
                          Latest evaluation: {comp.lastTransitionReason}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </section>
      )}

      {/* TAB 2: RETENTION SCHEDULE */}
      {activeTab === 'reviews' && (
        <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <Brain className="w-4 h-4 text-blue-400" />
                <h2 className="font-display text-base font-semibold text-white">
                  Spaced Repetition Schedule
                </h2>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Passing fresh recall checks lengthens review intervals; missing checks shortens intervals to reinforce memory.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenRetentionStudio && (
                <button
                  type="button"
                  onClick={onOpenRetentionStudio}
                  className="px-3.5 py-1.5 rounded-lg border border-white/12 hover:bg-white/5 text-slate-200 text-xs font-medium whitespace-nowrap"
                >
                  Open Retention Studio
                </button>
              )}
              {schedules.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOpenRetentionReview(schedules[0].id)}
                  className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium whitespace-nowrap"
                >
                  Start Next Review
                </button>
              )}
            </div>
          </div>

          {schedules.length === 0 ? (
            <p className="text-sm text-slate-400 py-4">
              Complete a lesson or pass a quiz to schedule spaced repetition reviews.
            </p>
          ) : (
            <div className="divide-y divide-white/8">
              {schedules.map((sched) => {
                const dueStatus = classifyScheduleStatus(sched);
                return (
                  <div
                    key={sched.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono text-slate-400">
                          {sched.competencyCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={
                            dueStatus === 'overdue'
                              ? 'text-amber-400 font-medium'
                              : dueStatus === 'due'
                                ? 'text-blue-300 font-medium'
                                : 'text-emerald-400'
                          }
                        >
                          {dueStatus === 'overdue'
                            ? 'Overdue'
                            : dueStatus === 'due'
                              ? 'Due Today'
                              : 'Scheduled'}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 text-slate-400 tabular-nums">
                          <CalendarClock className="w-3 h-3" />
                          Every {sched.intervalDays}d
                        </span>
                      </div>
                      <div className="text-sm font-medium text-white">
                        {sched.competencyTitle}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenRetentionReview(sched.id)}
                      className="px-3.5 py-1.5 rounded-lg border border-white/12 hover:border-blue-500/40 hover:bg-white/[0.04] text-xs font-medium text-slate-200 whitespace-nowrap shrink-0"
                    >
                      Practice Now
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: GAPS, EVIDENCE LOG & BOOKMARKS */}
      {activeTab === 'history' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-semibold text-white">
                Knowledge Gaps
              </h2>
              <span className="text-xs font-mono tabular-nums text-amber-400">
                {openGapCount} open
              </span>
            </div>

            {workspace.knowledgeGaps.length === 0 ? (
              <p className="text-sm text-slate-400">No gaps recorded yet.</p>
            ) : (
              <div className="divide-y divide-white/8">
                {workspace.knowledgeGaps.map((gap) => (
                  <div key={gap.id} className="py-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-medium text-slate-100">
                        {gap.resolved ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        )}
                        <span>{gap.topic}</span>
                      </div>
                      <span className="font-mono text-slate-400">
                        {gap.resolved ? 'Resolved' : gap.severity}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">{gap.description}</p>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-xs text-slate-400 truncate max-w-xs">
                        {gap.recommendedAction}
                      </span>
                      <button
                        type="button"
                        onClick={() => onResolveGap(gap.id, !gap.resolved)}
                        className="text-xs font-medium text-blue-400 hover:text-blue-300 shrink-0 ml-2"
                      >
                        {gap.resolved ? 'Reopen' : 'Mark Resolved'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <div className="space-y-6">
            <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-3">
              <h2 className="font-display text-base font-semibold text-white">
                Evidence &amp; Verification Log
              </h2>
              {workspace.competencyEvidence.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Complete quizzes, labs, or retention checks to record verification evidence.
                </p>
              ) : (
                <div className="divide-y divide-white/8">
                  {workspace.competencyEvidence.slice(0, 6).map((ev) => {
                    const isUnexecutedCodeReview =
                      ev.verificationType === 'ai_rubric' &&
                      /code\s+(?:was\s+)?not\s+executed/i.test(ev.summary);
                    const typeLabel =
                      ev.verificationType === 'sandbox_execution'
                        ? 'Sandbox execution'
                        : ev.verificationType === 'deterministic'
                          ? 'Deterministic check'
                          : ev.verificationType === 'ai_rubric'
                            ? isUnexecutedCodeReview
                              ? 'AI static review (unexecuted)'
                              : 'AI rubric'
                            : 'Self-check (unverified)';
                    const scopeLabel =
                      ev.evidenceScope === 'objective_only'
                        ? 'Objective-only'
                        : ev.evidenceScope === 'mixed_or_practical'
                          ? 'Substantive / Practical'
                          : 'Legacy / Unscoped';
                    const isUnverifiedSelfCheck =
                      ev.verificationType === 'self_check';
                    const passedFlag =
                      typeof ev.passed === 'boolean'
                        ? ev.passed
                        : ev.score >= 75;
                    const isVerifiedPass = !isUnverifiedSelfCheck && passedFlag;
                    const outcomeLabel = isUnverifiedSelfCheck
                      ? 'Unverified'
                      : passedFlag
                        ? 'Passed'
                        : 'Not passed';

                    return (
                      <div key={ev.id} className="py-3 text-xs space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-slate-200 font-medium min-w-0">
                            {isVerifiedPass ? (
                              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            )}
                            <span className="truncate">
                              {typeLabel} ·{' '}
                              {ev.assisted ? 'Assisted' : 'Independent'}
                            </span>
                          </span>
                          <span
                            className={`font-mono tabular-nums shrink-0 ${
                              isVerifiedPass
                                ? 'text-emerald-300'
                                : 'text-amber-300'
                            }`}
                          >
                            {outcomeLabel} · {ev.score}%
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">
                          {scopeLabel}
                        </p>
                        <p className="text-slate-300">{ev.summary}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="p-5 rounded-xl border border-white/10 bg-[#111622] space-y-3">
              <h2 className="font-display text-base font-semibold text-white">
                Saved Lessons
              </h2>
              {workspace.bookmarks.length === 0 ? (
                <p className="text-sm text-slate-400">
                  Save lessons in the Classroom to revisit them quickly.
                </p>
              ) : (
                <div className="divide-y divide-white/8">
                  {workspace.bookmarks.map((bm) => (
                    <button
                      key={bm.id}
                      type="button"
                      onClick={() =>
                        onOpenLesson(bm.learningPathId, bm.moduleId, bm.lessonId)
                      }
                      className="w-full text-left flex items-center justify-between gap-3 py-2.5 hover:text-white text-xs"
                    >
                      <span className="flex items-center gap-2 text-slate-200 truncate">
                        <Bookmark className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                        <span className="truncate">{bm.lessonTitle}</span>
                      </span>
                      <span className="text-blue-400 shrink-0">Open</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
