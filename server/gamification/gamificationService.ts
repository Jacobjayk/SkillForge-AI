import fs from 'node:fs';
import path from 'node:path';
import type {
  AchievementBadge,
  GamificationSummaryResponse,
  LeaderboardEntry,
  WorkspaceSnapshot,
} from '../../shared/types';
import { isProductionEnvironment } from '../middleware/auth';

const XP_PER_LEVEL = 250;

export interface LearnerGamificationStats {
  userId: string;
  displayName: string;
  xp: number;
  level: number;
  xpIntoLevel: number;
  xpForNextLevel: number;
  streakDays: number;
  verifiedSkills: number;
  completedLessons: number;
  achievements: AchievementBadge[];
  unlockedCount: number;
}

/**
 * Pure deterministic calculation of learner Achievements and XP strictly from
 * real persisted learning records. Never modifies Phase 4.0 mastery decisions.
 */
export function computeLearnerGamification(
  snapshot: Pick<
    WorkspaceSnapshot,
    | 'user'
    | 'profile'
    | 'learningPaths'
    | 'competencies'
    | 'progressRecords'
    | 'assessmentResults'
    | 'reviewAttempts'
    | 'labSubmissions'
    | 'practiceSessions'
    | 'knowledgeNodes'
  >
): LearnerGamificationStats {
  const activePathsCount = (snapshot.learningPaths ?? []).filter(
    (p) => p.status === 'active' || p.status === 'completed'
  ).length;
  const completedLessons = (snapshot.progressRecords ?? []).filter(
    (r) => r.completed
  ).length;

  const practiceAttempts = (snapshot.practiceSessions ?? []).flatMap(
    (s) => s.attempts ?? []
  );
  const passedChallenges = practiceAttempts.filter(
    (a) => a.evaluation?.outcome === 'correct'
  );
  const independentPassedChallenges = passedChallenges.filter(
    (a) => a.assistanceLevel === 'independent'
  );

  const passedLabs = (snapshot.labSubmissions ?? []).filter(
    (l) => l.executionResult?.passed
  );
  const independentPassedLabs = passedLabs;

  const passedAssessments = (snapshot.assessmentResults ?? []).filter(
    (a) => a.passed
  );
  const passedRetention = (snapshot.reviewAttempts ?? []).filter(
    (r) => r.passed
  );

  const verifiedSkills = (snapshot.competencies ?? []).filter(
    (c) =>
      c.status === 'demonstrated_independently' ||
      c.status === 'demonstrated_repeatedly' ||
      c.status === 'mastered'
  ).length;

  const masteredSkills =
    (snapshot.knowledgeNodes ?? []).filter((n) => n.proficiency === 'mastered')
      .length ||
    (snapshot.competencies ?? []).filter((c) => c.status === 'mastered').length;

  const streakDays = Math.max(0, snapshot.profile?.currentStreakDays ?? 0);
  const independentWins =
    independentPassedChallenges.length + independentPassedLabs.length;

  const rawAchievements: Omit<AchievementBadge, 'unlocked'>[] = [
    {
      id: 'first_path',
      title: 'Pathfinder',
      description: 'Approve and activate your first personalized learning path.',
      category: 'milestones',
      xpReward: 50,
      progress: Math.min(1, activePathsCount),
      target: 1,
    },
    {
      id: 'first_lesson',
      title: 'First Step',
      description: 'Complete your first lesson in the Classroom.',
      category: 'milestones',
      xpReward: 25,
      progress: Math.min(1, completedLessons),
      target: 1,
    },
    {
      id: 'deep_learner',
      title: 'Deep Learner',
      description: 'Complete 5 lessons across your learning paths.',
      category: 'milestones',
      xpReward: 75,
      progress: Math.min(5, completedLessons),
      target: 5,
    },
    {
      id: 'first_challenge',
      title: 'Hands-On Builder',
      description: 'Pass your first interactive Lesson Challenge.',
      category: 'practice',
      xpReward: 50,
      progress: Math.min(1, passedChallenges.length),
      target: 1,
    },
    {
      id: 'independent_solver',
      title: 'Independent Thinker',
      description: 'Pass 3 Lesson Challenges or Coding Labs without using hints.',
      category: 'practice',
      xpReward: 100,
      progress: Math.min(3, independentWins),
      target: 3,
    },
    {
      id: 'sandbox_engineer',
      title: 'Sandbox Engineer',
      description: 'Pass an automated Coding Lab test suite in the sandbox.',
      category: 'practice',
      xpReward: 75,
      progress: Math.min(1, passedLabs.length),
      target: 1,
    },
    {
      id: 'memory_architect',
      title: 'Memory Architect',
      description: 'Pass 3 spaced-repetition retention checks.',
      category: 'consistency',
      xpReward: 75,
      progress: Math.min(3, passedRetention.length),
      target: 3,
    },
    {
      id: 'assessment_ace',
      title: 'Verified Under Pressure',
      description: 'Pass a formal module or adaptive assessment.',
      category: 'mastery',
      xpReward: 100,
      progress: Math.min(1, passedAssessments.length),
      target: 1,
    },
    {
      id: 'polymath',
      title: 'Multi-Track Polymath',
      description: 'Activate 2 or more distinct learning paths.',
      category: 'milestones',
      xpReward: 100,
      progress: Math.min(2, activePathsCount),
      target: 2,
    },
    {
      id: 'verified_mastery',
      title: 'True Mastery',
      description:
        'Reach verified Mastery on any competency through independent evidence and retention.',
      category: 'mastery',
      xpReward: 150,
      progress: Math.min(1, masteredSkills),
      target: 1,
    },
  ];

  const achievements: AchievementBadge[] = rawAchievements.map((a) => ({
    ...a,
    unlocked: a.progress >= a.target,
  }));

  const activityXp =
    activePathsCount * 25 +
    completedLessons * 25 +
    independentPassedChallenges.length * 40 +
    (passedChallenges.length - independentPassedChallenges.length) * 20 +
    passedLabs.length * 50 +
    passedAssessments.length * 75 +
    passedRetention.length * 30 +
    verifiedSkills * 100 +
    Math.min(30, streakDays) * 10;

  const badgeXp = achievements
    .filter((a) => a.unlocked)
    .reduce((sum, a) => sum + a.xpReward, 0);

  const xp = activityXp + badgeXp;
  const level = Math.floor(xp / XP_PER_LEVEL) + 1;
  const xpIntoLevel = xp % XP_PER_LEVEL;

  return {
    userId: snapshot.user?.id ?? 'local-user',
    displayName: snapshot.user?.displayName?.trim() || 'Learner',
    xp,
    level,
    xpIntoLevel,
    xpForNextLevel: XP_PER_LEVEL,
    streakDays,
    verifiedSkills,
    completedLessons,
    achievements,
    unlockedCount: achievements.filter((a) => a.unlocked).length,
  };
}

function collectLocalWorkspaceFiles(dataDir: string): string[] {
  const results: string[] = [];
  if (!dataDir || !fs.existsSync(dataDir)) return results;

  const rootDb = path.join(dataDir, 'db.json');
  if (fs.existsSync(rootDb)) {
    results.push(rootDb);
  }

  const usersDir = path.join(dataDir, 'users');
  if (fs.existsSync(usersDir)) {
    try {
      const entries = fs.readdirSync(usersDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isFile() && entry.name.endsWith('.json')) {
          results.push(path.join(usersDir, entry.name));
        } else if (entry.isDirectory()) {
          const nested = path.join(usersDir, entry.name, 'db.json');
          if (fs.existsSync(nested)) results.push(nested);
        }
      }
    } catch {
      // ignore unreadable directory
    }
  }
  return results;
}

/**
 * Builds the Achievements & Leaderboard payload from pre-loaded peer stats
 * (e.g. PostgreSQL query results). Performs zero local filesystem access.
 */
export function buildGamificationSummaryFromPeers(params: {
  currentSnapshot: WorkspaceSnapshot;
  peerStats: readonly LearnerGamificationStats[];
  scope: GamificationSummaryResponse['leaderboardScope'];
}): GamificationSummaryResponse {
  const currentStats = computeLearnerGamification(params.currentSnapshot);
  const byUserId = new Map<string, LearnerGamificationStats>();
  byUserId.set(currentStats.userId, currentStats);

  for (const peer of params.peerStats) {
    if (!peer.userId || byUserId.has(peer.userId)) continue;
    byUserId.set(peer.userId, peer);
  }

  const sorted = Array.from(byUserId.values()).sort((a, b) => {
    if (b.xp !== a.xp) return b.xp - a.xp;
    if (b.verifiedSkills !== a.verifiedSkills) {
      return b.verifiedSkills - a.verifiedSkills;
    }
    return b.completedLessons - a.completedLessons;
  });

  const leaderboard: LeaderboardEntry[] = sorted.map((item, idx) => ({
    rank: idx + 1,
    userId: item.userId,
    displayName: item.displayName,
    level: item.level,
    xp: item.xp,
    verifiedSkills: item.verifiedSkills,
    completedLessons: item.completedLessons,
    streakDays: item.streakDays,
    achievementsUnlocked: item.unlockedCount,
    isCurrentUser: item.userId === currentStats.userId,
  }));

  const currentUserRank =
    leaderboard.find((e) => e.isCurrentUser)?.rank ?? 1;

  return {
    xp: currentStats.xp,
    level: currentStats.level,
    xpIntoLevel: currentStats.xpIntoLevel,
    xpForNextLevel: currentStats.xpForNextLevel,
    streakDays: currentStats.streakDays,
    unlockedCount: currentStats.unlockedCount,
    totalAchievements: currentStats.achievements.length,
    achievements: currentStats.achievements,
    leaderboard,
    leaderboardScope: params.scope,
    currentUserRank,
  };
}

/**
 * Builds the Achievements & Leaderboard payload strictly from real persisted
 * workspaces (never fabricating fake leaderboard users).
 * In production, local JSON workspace scanning is strictly disabled — pass
 * PostgreSQL peer stats via `buildGamificationSummaryFromPeers` instead.
 */
export function buildGamificationSummary(params: {
  currentSnapshot: WorkspaceSnapshot;
  dataDir: string;
}): GamificationSummaryResponse {
  if (isProductionEnvironment()) {
    return buildGamificationSummaryFromPeers({
      currentSnapshot: params.currentSnapshot,
      peerStats: [],
      scope: 'self_only',
    });
  }

  const currentStats = computeLearnerGamification(params.currentSnapshot);
  const peerStats: LearnerGamificationStats[] = [];
  const seen = new Set<string>([currentStats.userId]);

  for (const filePath of collectLocalWorkspaceFiles(params.dataDir)) {
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<WorkspaceSnapshot>;
      if (!raw || typeof raw !== 'object' || !raw.user?.id) continue;
      if (seen.has(raw.user.id)) continue;
      seen.add(raw.user.id);
      peerStats.push(computeLearnerGamification(raw as WorkspaceSnapshot));
    } catch {
      // skip corrupted or unrelated JSON files
    }
  }

  return buildGamificationSummaryFromPeers({
    currentSnapshot: params.currentSnapshot,
    peerStats,
    scope: 'local_workspaces',
  });
}
