import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildGamificationSummary,
  computeLearnerGamification,
} from '../gamificationService';
import { createEmptyState, createSeedState } from '../../data/seedData';
import type { WorkspaceSnapshot } from '../../../shared/types';

function toSnapshot(db: ReturnType<typeof createSeedState>): WorkspaceSnapshot {
  return {
    ...db,
    practiceSessions: [],
    adaptiveAssessmentSessions: [],
    retentionRevisionSessions: [],
    recommendations: [],
    storageNotice: { engine: 'file', postgresqlReady: false, message: 'test' },
  };
}

test('computeLearnerGamification awards XP and unlocks achievements strictly from real progress', () => {
  const empty = toSnapshot(createEmptyState());
  const emptyStats = computeLearnerGamification(empty);
  assert.equal(emptyStats.xp, 0);
  assert.equal(emptyStats.level, 1);
  assert.equal(emptyStats.unlockedCount, 0);

  const seeded = toSnapshot(createSeedState());
  const seededStats = computeLearnerGamification(seeded);
  assert.ok(seededStats.xp > 0);
  assert.ok(seededStats.unlockedCount >= 1);
  assert.equal(
    seededStats.achievements.find((a) => a.id === 'first_path')?.unlocked,
    true
  );
});

test('buildGamificationSummary ranks real local workspaces without fabricating fake users', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skillforge-gamification-'));
  try {
    const alice = toSnapshot(createSeedState());
    alice.user = { ...alice.user, id: 'u-alice', displayName: 'Alice' };

    const bob = toSnapshot(createEmptyState());
    bob.user = { ...bob.user, id: 'u-bob', displayName: 'Bob' };

    fs.mkdirSync(path.join(tmpDir, 'users'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'users', 'u-alice.json'),
      JSON.stringify(alice),
      'utf8'
    );
    fs.writeFileSync(
      path.join(tmpDir, 'users', 'u-bob.json'),
      JSON.stringify(bob),
      'utf8'
    );

    const summary = buildGamificationSummary({
      currentSnapshot: bob,
      dataDir: tmpDir,
    });

    assert.equal(summary.leaderboard.length, 2);
    assert.equal(summary.leaderboard[0].displayName, 'Alice');
    assert.equal(summary.leaderboard[0].rank, 1);
    assert.equal(summary.leaderboard[1].displayName, 'Bob');
    assert.equal(summary.leaderboard[1].isCurrentUser, true);
    assert.equal(summary.currentUserRank, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
