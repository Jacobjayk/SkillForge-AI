import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: process.env.DATABASE_URL
    ? { url: process.env.DATABASE_URL }
    : {
        host: process.env.SQL_HOST || '127.0.0.1',
        port: Number(process.env.SQL_PORT || 5432),
        database: process.env.SQL_DB_NAME || 'skillforge',
        user: process.env.SQL_ADMIN_USER || 'postgres',
        password: process.env.SQL_ADMIN_PASSWORD || '',
        ssl:
          process.env.SQL_SSL === 'true'
            ? { rejectUnauthorized: false }
            : false,
      },
});
