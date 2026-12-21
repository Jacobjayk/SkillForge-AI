import 'dotenv/config';
import { closePgPool, isPostgresConfigured } from '../src/db/index.ts';
import { runDatabaseMigrations } from '../server/data/migrationRunner';

async function main() {
  if (!isPostgresConfigured()) {
    console.error(
      '[migrate] FATAL: PostgreSQL is not configured. Set DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER.'
    );
    process.exit(1);
  }

  const verifyIdempotent = process.argv.includes('--verify-idempotent');
  const dirFlagIdx = process.argv.indexOf('--dir');
  const migrationsDir =
    dirFlagIdx !== -1 && process.argv[dirFlagIdx + 1]
      ? process.argv[dirFlagIdx + 1]
      : undefined;

  const result = await runDatabaseMigrations({
    migrationsDir,
    verifyIdempotent,
    onLog: (msg) => console.log(msg),
  });

  console.log(
    `[migrate] Complete: total=${result.totalFiles}, applied=${result.applied.length}, skipped=${result.skipped.length}, idempotentVerified=${result.reappliedVerified.length}`
  );
  await closePgPool();
}

void main().catch(async (err) => {
  console.error(
    '[migrate] FATAL:',
    err instanceof Error ? err.message : String(err)
  );
  await closePgPool().catch(() => undefined);
  process.exit(1);
});
