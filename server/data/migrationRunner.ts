import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { getPgPool } from '../../src/db/index.ts';

export interface MigrationFile {
  filename: string;
  fullPath: string;
  sql: string;
  checksum: string;
}

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
  reappliedVerified: string[];
  totalFiles: number;
}

export interface MigrationClientLike {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: R[]; rowCount?: number | null }>;
}

export const MIGRATION_ADVISORY_LOCK_KEY = 'skillforge_schema_migrations';

export function computeMigrationChecksum(sql: string): string {
  const normalized = sql.replace(/\r\n/g, '\n').trim();
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export function loadOrderedMigrationFiles(
  migrationsDir = path.resolve(process.cwd(), 'drizzle')
): MigrationFile[] {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }
  const entries = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));

  return entries.map((filename) => {
    const fullPath = path.join(migrationsDir, filename);
    const sql = fs.readFileSync(fullPath, 'utf8');
    return {
      filename,
      fullPath,
      sql,
      checksum: computeMigrationChecksum(sql),
    };
  });
}

export async function applyMigrationsWithClient(params: {
  client: MigrationClientLike;
  migrations: MigrationFile[];
  verifyIdempotent?: boolean;
  onLog?: (msg: string) => void;
}): Promise<MigrationRunResult> {
  const { client, migrations, verifyIdempotent = false, onLog } = params;
  const log = onLog ?? (() => undefined);

  await client.query(`SELECT pg_advisory_lock(hashtext($1))`, [
    MIGRATION_ADVISORY_LOCK_KEY,
  ]);
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         filename TEXT PRIMARY KEY,
         checksum TEXT NOT NULL,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`
    );

    const existingRes = await client.query<{
      filename: string;
      checksum: string;
    }>(`SELECT filename, checksum FROM schema_migrations ORDER BY filename ASC`);
    const existingByFile = new Map(
      existingRes.rows.map((row) => [row.filename, row.checksum])
    );

    const applied: string[] = [];
    const skipped: string[] = [];
    const reappliedVerified: string[] = [];

    for (const mig of migrations) {
      const priorChecksum = existingByFile.get(mig.filename);
      if (priorChecksum !== undefined) {
        if (priorChecksum !== mig.checksum) {
          throw new Error(
            `Migration checksum mismatch for ${mig.filename}: recorded=${priorChecksum.slice(0, 12)} current=${mig.checksum.slice(0, 12)}. Do not edit already-applied migrations; add a new migration file.`
          );
        }
        skipped.push(mig.filename);
        log(`[migrate] skip ${mig.filename} (already applied)`);
        continue;
      }

      log(`[migrate] applying ${mig.filename}...`);
      await client.query('BEGIN');
      try {
        await client.query(mig.sql);
        await client.query(
          `INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)`,
          [mig.filename, mig.checksum]
        );
        await client.query('COMMIT');
        applied.push(mig.filename);
        log(`[migrate] applied ${mig.filename}`);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(
          `Migration failed and was rolled back (${mig.filename}): ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (verifyIdempotent) {
      for (const mig of migrations) {
        log(`[migrate] verifying idempotent reapply ${mig.filename}...`);
        await client.query('BEGIN');
        try {
          await client.query(mig.sql);
          await client.query('COMMIT');
          reappliedVerified.push(mig.filename);
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw new Error(
            `Idempotent reapplication failed (${mig.filename}): ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
    }

    return {
      applied,
      skipped,
      reappliedVerified,
      totalFiles: migrations.length,
    };
  } finally {
    await client
      .query(`SELECT pg_advisory_unlock(hashtext($1))`, [
        MIGRATION_ADVISORY_LOCK_KEY,
      ])
      .catch(() => undefined);
  }
}

export async function runDatabaseMigrations(options?: {
  pool?: Pool;
  migrationsDir?: string;
  verifyIdempotent?: boolean;
  onLog?: (msg: string) => void;
}): Promise<MigrationRunResult> {
  const pool = options?.pool ?? getPgPool();
  const migrations = loadOrderedMigrationFiles(options?.migrationsDir);
  const client: PoolClient = await pool.connect();
  try {
    return await applyMigrationsWithClient({
      client,
      migrations,
      verifyIdempotent: options?.verifyIdempotent,
      onLog: options?.onLog,
    });
  } finally {
    client.release();
  }
}
