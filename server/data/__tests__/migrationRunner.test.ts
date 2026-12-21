import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMigrationsWithClient,
  computeMigrationChecksum,
  loadOrderedMigrationFiles,
  type MigrationClientLike,
} from '../migrationRunner';

class FakeMigrationClient implements MigrationClientLike {
  events: string[] = [];
  appliedRows = new Map<string, string>();
  failOnSqlContains?: string;
  lockHeld = false;

  async query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[]; rowCount?: number | null }> {
    const trimmed = text.trim();
    if (trimmed.startsWith('SELECT pg_advisory_lock')) {
      this.lockHeld = true;
      this.events.push('LOCK');
      return { rows: [] };
    }
    if (trimmed.startsWith('SELECT pg_advisory_unlock')) {
      this.lockHeld = false;
      this.events.push('UNLOCK');
      return { rows: [] };
    }
    if (trimmed.startsWith('CREATE TABLE IF NOT EXISTS schema_migrations')) {
      this.events.push('ENSURE_TABLE');
      return { rows: [] };
    }
    if (trimmed.startsWith('SELECT filename, checksum FROM schema_migrations')) {
      const rows = Array.from(this.appliedRows.entries()).map(
        ([filename, checksum]) => ({ filename, checksum }) as unknown as R
      );
      return { rows };
    }
    if (trimmed === 'BEGIN') {
      this.events.push('BEGIN');
      return { rows: [] };
    }
    if (trimmed === 'COMMIT') {
      this.events.push('COMMIT');
      return { rows: [] };
    }
    if (trimmed === 'ROLLBACK') {
      this.events.push('ROLLBACK');
      return { rows: [] };
    }
    if (trimmed.startsWith('INSERT INTO schema_migrations')) {
      const [filename, checksum] = values as [string, string];
      this.appliedRows.set(filename, checksum);
      this.events.push(`RECORD:${filename}`);
      return { rows: [] };
    }
    if (this.failOnSqlContains && trimmed.includes(this.failOnSqlContains)) {
      throw new Error(`Simulated SQL error on ${this.failOnSqlContains}`);
    }
    this.events.push(`SQL:${trimmed}`);
    return { rows: [] };
  }
}

test('loadOrderedMigrationFiles returns repository drizzle SQL files in deterministic ascending order', () => {
  const files = loadOrderedMigrationFiles();
  assert.ok(files.length >= 12);
  assert.equal(files[0].filename, '0001_initial_skillforge.sql');
  assert.ok(
    files.some((f) => f.filename === '0011_ai_provider_storage.sql')
  );
  assert.ok(
    files.some(
      (f) => f.filename === '0012_distributed_enrichment_and_quota_reservations.sql'
    )
  );
  const names = files.map((f) => f.filename);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
});

test('applyMigrationsWithClient applies pending migrations, skips applied, detects checksum drift, and verifies idempotency', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-mig-test-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '0002_second.sql'), 'CREATE TABLE IF NOT EXISTS b (id INT);');
    fs.writeFileSync(path.join(tmpDir, '0001_first.sql'), 'CREATE TABLE IF NOT EXISTS a (id INT);');
    const migrations = loadOrderedMigrationFiles(tmpDir);
    const client = new FakeMigrationClient();

    // First run applies 0001 then 0002 in order under advisory lock
    const run1 = await applyMigrationsWithClient({ client, migrations });
    assert.deepEqual(run1.applied, ['0001_first.sql', '0002_second.sql']);
    assert.deepEqual(run1.skipped, []);
    assert.equal(client.lockHeld, false);

    // Second run skips both and verifies idempotent reapply cleanly
    const run2 = await applyMigrationsWithClient({
      client,
      migrations,
      verifyIdempotent: true,
    });
    assert.deepEqual(run2.applied, []);
    assert.deepEqual(run2.skipped, ['0001_first.sql', '0002_second.sql']);
    assert.deepEqual(run2.reappliedVerified, ['0001_first.sql', '0002_second.sql']);

    // Checksum mismatch on already-applied migration fails loudly
    const tampered = migrations.map((m) =>
      m.filename === '0001_first.sql'
        ? { ...m, sql: 'CREATE TABLE a (id INT);', checksum: computeMigrationChecksum('CREATE TABLE a (id INT);') }
        : m
    );
    await assert.rejects(
      () => applyMigrationsWithClient({ client, migrations: tampered }),
      /checksum mismatch/i
    );
    assert.equal(client.lockHeld, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyMigrationsWithClient rolls back and stops immediately on failure', async () => {
  const client = new FakeMigrationClient();
  client.failOnSqlContains = 'FAIL_ME';
  const migrations = [
    {
      filename: '0001_ok.sql',
      fullPath: '0001_ok.sql',
      sql: 'CREATE TABLE IF NOT EXISTS ok_t (id INT);',
      checksum: computeMigrationChecksum('CREATE TABLE IF NOT EXISTS ok_t (id INT);'),
    },
    {
      filename: '0002_bad.sql',
      fullPath: '0002_bad.sql',
      sql: 'FAIL_ME;',
      checksum: computeMigrationChecksum('FAIL_ME;'),
    },
    {
      filename: '0003_never.sql',
      fullPath: '0003_never.sql',
      sql: 'CREATE TABLE IF NOT EXISTS never_t (id INT);',
      checksum: computeMigrationChecksum('CREATE TABLE IF NOT EXISTS never_t (id INT);'),
    },
  ];

  await assert.rejects(
    () => applyMigrationsWithClient({ client, migrations }),
    /0002_bad\.sql/
  );
  assert.ok(client.appliedRows.has('0001_ok.sql'));
  assert.ok(!client.appliedRows.has('0002_bad.sql'));
  assert.ok(!client.appliedRows.has('0003_never.sql'));
  assert.ok(client.events.includes('ROLLBACK'));
  assert.equal(client.lockHeld, false);
});
