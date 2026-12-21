import 'dotenv/config';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { closePgPool, getPgDb, isPostgresConfigured, schema } from '../src/db/index.ts';
import { resolveDefaultDataDir } from '../server/data/repository';
import { PostgresAIProviderRepository } from '../server/ai/providerRepository';
import { migrateLocalProviderFilesToRepository } from '../server/ai/migrateProvidersToPostgres';

function parseArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1]) return process.argv[idx + 1];
  const eqArg = process.argv.find((a) => a.startsWith(`${flag}=`));
  return eqArg ? eqArg.slice(flag.length + 1) : undefined;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  const sourceDir =
    parseArg('--dir') ?? path.join(resolveDefaultDataDir(process.env), 'ai-providers');
  const userIdFilter = parseArg('--user-id');

  if (!isPostgresConfigured(process.env)) {
    console.error(
      'PostgreSQL is not configured. Set DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER.'
    );
    process.exit(1);
  }

  const targetRepo = new PostgresAIProviderRepository(process.env);
  const db = getPgDb(process.env);

  try {
    const report = await migrateLocalProviderFilesToRepository({
      sourceDir,
      targetRepo,
      verifyUserExists: async (userId) => {
        const rows = await db
          .select({ id: schema.users.id })
          .from(schema.users)
          .where(eq(schema.users.id, userId))
          .limit(1);
        return Boolean(rows[0]);
      },
      sourceEnv: { ...process.env, NODE_ENV: 'development' },
      targetEnv: process.env,
      dryRun,
      userIdFilter,
    });

    console.log(JSON.stringify(report, null, 2));
    if (report.totalConfigsFailed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await closePgPool();
  }
}

main().catch((err) => {
  console.error(
    'Provider migration failed:',
    err instanceof Error ? err.message : String(err)
  );
  process.exit(1);
});
