import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

export const VECTOR_DIMENSIONS = 768;

export function isPostgresConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.DATABASE_URL && env.DATABASE_URL.trim().length > 0) {
    return true;
  }
  return Boolean(env.SQL_HOST && env.SQL_DB_NAME && env.SQL_ADMIN_USER);
}

export function formatVectorLiteral(
  vector: number[],
  dimensions = VECTOR_DIMENSIONS
): string {
  if (!Array.isArray(vector) || vector.length !== dimensions) {
    throw new Error(
      `Expected ${dimensions}-dimension embedding vector, received ${Array.isArray(vector) ? vector.length : typeof vector}.`
    );
  }
  for (let i = 0; i < vector.length; i++) {
    if (typeof vector[i] !== 'number' || !Number.isFinite(vector[i])) {
      throw new Error(`Invalid non-finite vector component at index ${i}.`);
    }
  }
  return `[${vector.join(',')}]`;
}

let cachedPool: Pool | null = null;
let cachedDb: ReturnType<typeof drizzle<typeof schema>> | null = null;

export function getPgPool(env: NodeJS.ProcessEnv = process.env): Pool {
  if (!cachedPool) {
    if (!isPostgresConfigured(env)) {
      throw new Error(
        'PostgreSQL is not configured. Set DATABASE_URL or SQL_HOST/SQL_DB_NAME/SQL_ADMIN_USER.'
      );
    }
    const ssl =
      env.SQL_SSL === 'true' ? { rejectUnauthorized: false } : undefined;
    cachedPool = env.DATABASE_URL
      ? new Pool({
          connectionString: env.DATABASE_URL,
          ssl,
          max: 10,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
        })
      : new Pool({
          host: env.SQL_HOST,
          port: Number(env.SQL_PORT || 5432),
          database: env.SQL_DB_NAME,
          user: env.SQL_ADMIN_USER,
          password: env.SQL_ADMIN_PASSWORD || '',
          ssl,
          max: 10,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 5_000,
        });
  }
  return cachedPool;
}

export function getPgDb(env: NodeJS.ProcessEnv = process.env) {
  if (!cachedDb) {
    cachedDb = drizzle(getPgPool(env), { schema });
  }
  return cachedDb;
}

export async function closePgPool(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
    cachedDb = null;
  }
}

export { schema };
