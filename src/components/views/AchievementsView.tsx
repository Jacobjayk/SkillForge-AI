import { useEffect, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Flame,
  Loader2,
  Lock,
  Medal,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react';
import type {
  AchievementCategory,
  GamificationSummaryResponse,
} from '../../../shared/types';
import { apiClient } from '../../services/apiClient';

type AchievementsTab = 'achievements' | 'leaderboard';
type BadgeFilter = 'all' | 'unlocked' | 'in_progress';

const CATEGORY_LABELS: Record<AchievementCategory, string> = {
  milestones: 'Milestones',
  practice: 'Practice',
  mastery: 'Mastery',
  consistency: 'Consistency',
};

export function AchievementsView() {
  const [activeTab, setActiveTab] = useState<AchievementsTab>('achievements');
  const [filter, setFilter] = useState<BadgeFilter>('all');
  const [data, setData] = useState<GamificationSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    apiClient
      .getGamification()
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Failed to load achievements and leaderboard.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <div className="p-8 rounded-xl border border-white/10 bg-[#111622] flex items-center gap-3 text-sm text-slate-300">
        <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
        <span>Loading achievements &amp; leaderboard...</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div
        role="alert"
        className="p-6 rounded-xl border border-red-500/30 bg-red-500/10 text-sm text-red-200"
      >
        {error ?? 'Could not load gamification summary.'}
      </div>
    );
  }

  const levelPct = Math.round((data.xpIntoLevel / data.xpForNextLevel) * 100);
  const filteredAchievements = data.achievements.filter((a) => {
    if (filter === 'unlocked') return a.unlocked;
    if (filter === 'in_progress') return !a.unlocked;
    return true;
  });

  return (
    <div className="space-y-6">
      {/* Header + Tabs */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-white">
            Achievements &amp; Leaderboard
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Earned strictly from completed lessons, verified challenges, labs, assessments, and retention checks.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Achievements and Leaderboard tabs"
          className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#111622] border border-white/10 shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'achievements'}
            onClick={() => setActiveTab('achievements')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
              activeTab === 'achievements'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <Trophy className="w-3.5 h-3.5" />
            <span>
              Achievements ({data.unlockedCount}/{data.totalAchievements})
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'leaderboard'}
            onClick={() => setActiveTab('leaderboard')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
              activeTab === 'leaderboard'
                ? 'bg-blue-600 text-white'
                : 'text-slate-400 hover:text-slate-100'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>Leaderboard ({data.leaderboard.length})</span>
          </button>
        </div>
      </div>

      {/* Top Level & XP Summary Strip */}
      <section className="p-5 rounded-xl border border-white/10 bg-[#111622] grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
        <div className="md:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-blue-500/15 border border-blue-500/35 text-xs font-semibold text-blue-200">
                <Sparkles className="w-3.5 h-3.5 text-blue-400" />
                Level {data.level}
              </span>
              <span className="font-mono text-sm font-semibold text-white tabular-nums">
                {data.xp.toLocaleString()} XP
              </span>
            </div>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              {data.xpIntoLevel} / {data.xpForNextLevel} XP to Lv.{' '}
              {data.level + 1}
            </span>
          </div>
          <div className="h-2 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-blue-500 transition-all"
              style={{ width: `${levelPct}%` }}
            />
          </div>
        </div>

        <div className="md:col-span-6 grid grid-cols-3 gap-3">
          <div className="p-3 rounded-lg bg-[#0B0E14] border border-white/8">
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Trophy className="w-3.5 h-3.5 text-amber-400" />
              Badges
            </div>
            <div className="font-mono text-lg font-bold text-white mt-0.5 tabular-nums">
              {data.unlockedCount}/{data.totalAchievements}
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#0B0E14] border border-white/8">
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Flame className="w-3.5 h-3.5 text-orange-400" />
              Streak
            </div>
            <div className="font-mono text-lg font-bold text-white mt-0.5 tabular-nums">
              {data.streakDays}d
            </div>
          </div>

          <div className="p-3 rounded-lg bg-[#0B0E14] border border-white/8">
            <div className="text-[11px] text-slate-400 flex items-center gap-1">
              <Medal className="w-3.5 h-3.5 text-emerald-400" />
              Rank
            </div>
            <div className="font-mono text-lg font-bold text-white mt-0.5 tabular-nums">
              #{data.currentUserRank}
            </div>
          </div>
        </div>
      </section>

      {/* Tab Content */}
      {activeTab === 'achievements' ? (
        <div className="space-y-4">
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'unlocked', label: `Unlocked (${data.unlockedCount})` },
                {
                  id: 'in_progress',
                  label: `In Progress (${data.totalAchievements - data.unlockedCount})`,
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  filter === opt.id
                    ? 'bg-white/12 text-white'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-white/[0.04]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {filteredAchievements.map((badge) => {
              const pct = Math.min(
                100,
                Math.round((badge.progress / Math.max(1, badge.target)) * 100)
              );
              return (
                <article
                  key={badge.id}
                  className={`p-4 rounded-xl border transition-colors space-y-3 ${
                    badge.unlocked
                      ? 'border-emerald-500/35 bg-emerald-500/[0.05]'
                      : 'border-white/10 bg-[#111622]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 border ${
                          badge.unlocked
                            ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                            : 'bg-white/[0.04] border-white/10 text-slate-500'
                        }`}
                      >
                        {badge.unlocked ? (
                          <Award className="w-5 h-5" />
                        ) : (
                          <Lock className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="font-display text-sm font-semibold text-white">
                            {badge.title}
                          </h2>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-slate-400">
                            {CATEGORY_LABELS[badge.category]}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                          {badge.description}
                        </p>
                      </div>
                    </div>

                    <span className="font-mono text-xs font-semibold text-amber-300 shrink-0">
                      +{badge.xpReward} XP
                    </span>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span
                        className={
                          badge.unlocked
                            ? 'text-emerald-300 font-medium inline-flex items-center gap-1'
                            : 'text-slate-400'
                        }
                      >
                        {badge.unlocked ? (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Unlocked
                          </>
                        ) : (
                          'Progress'
                        )}
                      </span>
                      <span className="font-mono text-slate-300 tabular-nums">
                        {badge.progress}/{badge.target}
                      </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/8 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          badge.unlocked ? 'bg-emerald-400' : 'bg-blue-500'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 bg-[#111622] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-white/10 bg-[#0D111A] text-slate-400">
                    <th className="py-3 px-4 font-medium w-16">Rank</th>
                    <th className="py-3 px-4 font-medium">Learner</th>
                    <th className="py-3 px-4 font-medium text-right">Level</th>
                    <th className="py-3 px-4 font-medium text-right">
                      Verified Skills
                    </th>
                    <th className="py-3 px-4 font-medium text-right">Lessons</th>
                    <th className="py-3 px-4 font-medium text-right">Badges</th>
                    <th className="py-3 px-4 font-medium text-right">XP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/8">
                  {data.leaderboard.map((row) => (
                    <tr
                      key={row.userId}
                      className={
                        row.isCurrentUser
                          ? 'bg-blue-500/10 text-white'
                          : 'text-slate-300 hover:bg-white/[0.02]'
                      }
                    >
                      <td className="py-3 px-4 font-mono font-bold tabular-nums">
                        <span
                          className={
                            row.rank === 1
                              ? 'text-amber-300'
                              : row.rank === 2
                                ? 'text-slate-200'
                                : row.rank === 3
                                  ? 'text-orange-300'
                                  : 'text-slate-400'
                          }
                        >
                          #{row.rank}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-medium">
                        <div className="flex items-center gap-2">
                          <span>{row.displayName}</span>
                          {row.isCurrentUser && (
                            <span className="px-1.5 py-0.5 rounded bg-blue-500/25 border border-blue-400/40 text-[10px] font-semibold text-blue-200">
                              You
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        Lv. {row.level}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {row.verifiedSkills}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {row.completedLessons}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums">
                        {row.achievementsUnlocked}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-white tabular-nums">
                        {row.xp.toLocaleString()} XP
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {data.leaderboard.length <= 1 && (
            <p className="text-xs text-slate-400 px-1">
              Showing real learners in this SkillForge instance. Additional signed-in accounts on this workspace will appear here automatically — no simulated bot scores are added.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
