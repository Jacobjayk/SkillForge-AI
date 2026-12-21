import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { and, desc, eq, ne } from 'drizzle-orm';
import type {
  AIFallbackChainConfig,
  AIModelRouteTarget,
  AIModelRoutingConfig,
  AIProviderType,
  AITaskRouteKey,
} from '../../shared/types';
import { getPgDb, isPostgresConfigured, schema } from '../../src/db/index.ts';
import { resolveDefaultDataDir } from '../data/repository';
import { isProductionEnvironment } from '../middleware/auth';
import { createDefaultFallbackChainConfig } from './fallbackChain';
import type { EncryptedSecretPayload } from './providerCrypto';
import { AIProviderError } from './providers/errors';

export interface StoredAIProviderRecord {
  id: string;
  userId: string;
  label: string;
  provider: AIProviderType;
  model: string;
  baseUrl?: string;
  settings?: Record<string, unknown>;
  isActive: boolean;
  encryptedApiKey: EncryptedSecretPayload | null;
  keyFingerprint: string;
  createdAt: string;
  updatedAt: string;
  lastTestedAt?: string | null;
  lastTestStatus?: 'ok' | 'error' | null;
  lastTestMessage?: string | null;
}

export interface AIProviderRepository {
  readonly backend: 'postgres' | 'file';
  listConfigs(userId: string): Promise<StoredAIProviderRecord[]>;
  getConfigById(
    userId: string,
    configId: string
  ): Promise<StoredAIProviderRecord | null>;
  getActiveConfig(userId: string): Promise<StoredAIProviderRecord | null>;
  createConfig(
    userId: string,
    record: StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord>;
  updateConfig(
    userId: string,
    configId: string,
    updater: (existing: StoredAIProviderRecord) => StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord | null>;
  deleteConfig(userId: string, configId: string): Promise<boolean>;
  getRouting(userId: string): Promise<AIModelRoutingConfig | null>;
  saveRouting(
    userId: string,
    routing: AIModelRoutingConfig
  ): Promise<AIModelRoutingConfig>;
}

function mapPgProviderRow(
  row: typeof schema.userAiProviders.$inferSelect
): StoredAIProviderRecord {
  return {
    id: row.id,
    userId: row.userId,
    label: row.label,
    provider: row.provider as AIProviderType,
    model: row.model,
    ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
    ...(row.settings && typeof row.settings === 'object'
      ? { settings: row.settings }
      : {}),
    isActive: Boolean(row.isActive),
    encryptedApiKey: row.encryptedApiKey ?? null,
    keyFingerprint: row.keyFingerprint ?? '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastTestedAt: row.lastTestedAt ?? null,
    lastTestStatus:
      row.lastTestStatus === 'ok' || row.lastTestStatus === 'error'
        ? row.lastTestStatus
        : null,
    lastTestMessage: row.lastTestMessage ?? null,
  };
}

/**
 * Production PostgreSQL persistence backend for per-user AI provider configs,
 * encrypted BYOK credentials, model routing, and fallback chain preferences.
 * Never falls back to local JSON on error.
 */
export class PostgresAIProviderRepository implements AIProviderRepository {
  readonly backend = 'postgres' as const;
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = env;
  }

  private db() {
    return getPgDb(this.env);
  }

  async listConfigs(userId: string): Promise<StoredAIProviderRecord[]> {
    const rows = await this.db()
      .select()
      .from(schema.userAiProviders)
      .where(eq(schema.userAiProviders.userId, userId))
      .orderBy(desc(schema.userAiProviders.createdAt));
    return rows.map(mapPgProviderRow);
  }

  async getConfigById(
    userId: string,
    configId: string
  ): Promise<StoredAIProviderRecord | null> {
    const rows = await this.db()
      .select()
      .from(schema.userAiProviders)
      .where(
        and(
          eq(schema.userAiProviders.userId, userId),
          eq(schema.userAiProviders.id, configId)
        )
      )
      .limit(1);
    return rows[0] ? mapPgProviderRow(rows[0]) : null;
  }

  async getActiveConfig(userId: string): Promise<StoredAIProviderRecord | null> {
    const rows = await this.db()
      .select()
      .from(schema.userAiProviders)
      .where(
        and(
          eq(schema.userAiProviders.userId, userId),
          eq(schema.userAiProviders.isActive, true)
        )
      )
      .limit(1);
    return rows[0] ? mapPgProviderRow(rows[0]) : null;
  }

  async createConfig(
    userId: string,
    record: StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord> {
    const saved: StoredAIProviderRecord = { ...record, userId };
    return this.db().transaction(async (tx) => {
      if (saved.isActive) {
        await tx
          .update(schema.userAiProviders)
          .set({ isActive: false, updatedAt: saved.updatedAt })
          .where(
            and(
              eq(schema.userAiProviders.userId, userId),
              eq(schema.userAiProviders.isActive, true)
            )
          );
      }
      const rows = await tx
        .insert(schema.userAiProviders)
        .values({
          id: saved.id,
          userId,
          label: saved.label,
          provider: saved.provider,
          model: saved.model,
          baseUrl: saved.baseUrl ?? null,
          settings: saved.settings ?? {},
          isActive: saved.isActive,
          encryptedApiKey: saved.encryptedApiKey,
          encryptionAlg: saved.encryptedApiKey?.alg ?? null,
          encryptionKeyVersion: saved.encryptedApiKey?.keyVersion ?? null,
          keyFingerprint: saved.keyFingerprint,
          lastTestedAt: saved.lastTestedAt ?? null,
          lastTestStatus: saved.lastTestStatus ?? null,
          lastTestMessage: saved.lastTestMessage ?? null,
          createdAt: saved.createdAt,
          updatedAt: saved.updatedAt,
        })
        .returning();
      return rows[0] ? mapPgProviderRow(rows[0]) : saved;
    });
  }

  async updateConfig(
    userId: string,
    configId: string,
    updater: (existing: StoredAIProviderRecord) => StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord | null> {
    return this.db().transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(schema.userAiProviders)
        .where(
          and(
            eq(schema.userAiProviders.userId, userId),
            eq(schema.userAiProviders.id, configId)
          )
        )
        .limit(1)
        .for('update');
      if (!rows[0]) return null;
      const current = mapPgProviderRow(rows[0]);
      const next = { ...updater(current), userId, id: configId };
      if (next.isActive) {
        await tx
          .update(schema.userAiProviders)
          .set({ isActive: false, updatedAt: next.updatedAt })
          .where(
            and(
              eq(schema.userAiProviders.userId, userId),
              ne(schema.userAiProviders.id, configId),
              eq(schema.userAiProviders.isActive, true)
            )
          );
      }
      const updated = await tx
        .update(schema.userAiProviders)
        .set({
          label: next.label,
          provider: next.provider,
          model: next.model,
          baseUrl: next.baseUrl ?? null,
          settings: next.settings ?? {},
          isActive: next.isActive,
          encryptedApiKey: next.encryptedApiKey,
          encryptionAlg: next.encryptedApiKey?.alg ?? null,
          encryptionKeyVersion: next.encryptedApiKey?.keyVersion ?? null,
          keyFingerprint: next.keyFingerprint,
          lastTestedAt: next.lastTestedAt ?? null,
          lastTestStatus: next.lastTestStatus ?? null,
          lastTestMessage: next.lastTestMessage ?? null,
          updatedAt: next.updatedAt,
        })
        .where(
          and(
            eq(schema.userAiProviders.userId, userId),
            eq(schema.userAiProviders.id, configId)
          )
        )
        .returning();
      return updated[0] ? mapPgProviderRow(updated[0]) : next;
    });
  }

  async deleteConfig(userId: string, configId: string): Promise<boolean> {
    return this.db().transaction(async (tx) => {
      const deleted = await tx
        .delete(schema.userAiProviders)
        .where(
          and(
            eq(schema.userAiProviders.userId, userId),
            eq(schema.userAiProviders.id, configId)
          )
        )
        .returning();
      if (!deleted[0]) return false;

      if (deleted[0].isActive) {
        const remaining = await tx
          .select()
          .from(schema.userAiProviders)
          .where(eq(schema.userAiProviders.userId, userId))
          .orderBy(desc(schema.userAiProviders.createdAt))
          .limit(1);
        if (remaining[0]) {
          await tx
            .update(schema.userAiProviders)
            .set({ isActive: true, updatedAt: new Date().toISOString() })
            .where(
              and(
                eq(schema.userAiProviders.userId, userId),
                eq(schema.userAiProviders.id, remaining[0].id)
              )
            );
        }
      }
      return true;
    });
  }

  async getRouting(userId: string): Promise<AIModelRoutingConfig | null> {
    const rows = await this.db()
      .select()
      .from(schema.userAiRouting)
      .where(eq(schema.userAiRouting.userId, userId))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    const rawFallback = (row.fallbackChain ??
      createDefaultFallbackChainConfig()) as AIFallbackChainConfig;
    return {
      defaultTarget: (row.defaultTarget as AIModelRouteTarget | null) ?? null,
      taskOverrides:
        (row.taskOverrides as Partial<
          Record<AITaskRouteKey, AIModelRouteTarget>
        >) ?? {},
      fallbackChain: {
        ...rawFallback,
        consentAcknowledged: Boolean(
          row.fallbackConsentAcknowledged && rawFallback.consentAcknowledged
        ),
        enabled: Boolean(
          row.fallbackConsentAcknowledged && rawFallback.enabled
        ),
      },
      updatedAt: row.updatedAt,
    };
  }

  async saveRouting(
    userId: string,
    routing: AIModelRoutingConfig
  ): Promise<AIModelRoutingConfig> {
    const nowIso = routing.updatedAt || new Date().toISOString();
    const fallbackChain =
      routing.fallbackChain ?? createDefaultFallbackChainConfig();
    const consent = Boolean(fallbackChain.consentAcknowledged);
    await this.db()
      .insert(schema.userAiRouting)
      .values({
        userId,
        defaultTarget: routing.defaultTarget ?? null,
        taskOverrides: routing.taskOverrides ?? {},
        fallbackChain,
        fallbackConsentAcknowledged: consent,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: schema.userAiRouting.userId,
        set: {
          defaultTarget: routing.defaultTarget ?? null,
          taskOverrides: routing.taskOverrides ?? {},
          fallbackChain,
          fallbackConsentAcknowledged: consent,
          updatedAt: nowIso,
        },
      });
    return {
      ...routing,
      fallbackChain,
      updatedAt: nowIso,
    };
  }
}

interface UserProviderStoreFile {
  userId: string;
  configs: StoredAIProviderRecord[];
  routing?: AIModelRoutingConfig;
}

function sanitizeUid(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96) || 'user-primary';
}

function assertFileProviderStorageAllowed(env: NodeJS.ProcessEnv): void {
  if (isProductionEnvironment(env)) {
    throw new AIProviderError({
      statusCode: 500,
      code: 'PROVIDER_NOT_CONFIGURED',
      message:
        'Local JSON AI provider storage is forbidden in production. Configure PostgreSQL (DATABASE_URL or SQL_* variables).',
    });
  }
}

/**
 * Local JSON provider storage strictly for development and automated tests.
 * Fails closed whenever NODE_ENV === 'production'.
 */
export class FileAIProviderRepository implements AIProviderRepository {
  readonly backend = 'file' as const;
  private readonly env: NodeJS.ProcessEnv;
  private readonly dirOverride?: string;

  constructor(options?: { env?: NodeJS.ProcessEnv; dir?: string }) {
    this.env = options?.env ?? process.env;
    this.dirOverride = options?.dir;
    assertFileProviderStorageAllowed(this.env);
  }

  private dir(): string {
    assertFileProviderStorageAllowed(this.env);
    return (
      this.dirOverride ?? path.join(resolveDefaultDataDir(this.env), 'ai-providers')
    );
  }

  private filePath(userId: string): string {
    return path.join(this.dir(), `${sanitizeUid(userId)}.json`);
  }

  private readStore(userId: string): UserProviderStoreFile {
    assertFileProviderStorageAllowed(this.env);
    const fp = this.filePath(userId);
    if (!fs.existsSync(fp)) {
      return { userId, configs: [] };
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(fp, 'utf-8')
      ) as UserProviderStoreFile;
      return {
        userId,
        configs: Array.isArray(parsed.configs) ? parsed.configs : [],
        ...(parsed.routing ? { routing: parsed.routing } : {}),
      };
    } catch {
      return { userId, configs: [] };
    }
  }

  private writeStore(store: UserProviderStoreFile): void {
    const dir = this.dir();
    fs.mkdirSync(dir, { recursive: true });
    const fp = this.filePath(store.userId);
    const tmp = `${fp}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
    fs.renameSync(tmp, fp);
  }

  async listConfigs(userId: string): Promise<StoredAIProviderRecord[]> {
    return this.readStore(userId).configs.map((c) => ({ ...c }));
  }

  async getConfigById(
    userId: string,
    configId: string
  ): Promise<StoredAIProviderRecord | null> {
    const found = this.readStore(userId).configs.find((c) => c.id === configId);
    return found ? { ...found } : null;
  }

  async getActiveConfig(userId: string): Promise<StoredAIProviderRecord | null> {
    const found = this.readStore(userId).configs.find((c) => c.isActive);
    return found ? { ...found } : null;
  }

  async createConfig(
    userId: string,
    record: StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord> {
    const store = this.readStore(userId);
    const saved: StoredAIProviderRecord = { ...record, userId };
    if (saved.isActive) {
      for (const c of store.configs) c.isActive = false;
    }
    store.configs.unshift(saved);
    this.writeStore(store);
    return { ...saved };
  }

  async updateConfig(
    userId: string,
    configId: string,
    updater: (existing: StoredAIProviderRecord) => StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord | null> {
    const store = this.readStore(userId);
    const idx = store.configs.findIndex((c) => c.id === configId);
    if (idx === -1) return null;
    const next = {
      ...updater({ ...store.configs[idx] }),
      userId,
      id: configId,
    };
    if (next.isActive) {
      for (const c of store.configs) {
        c.isActive = c.id === configId;
      }
    }
    store.configs[idx] = next;
    this.writeStore(store);
    return { ...next };
  }

  async deleteConfig(userId: string, configId: string): Promise<boolean> {
    const store = this.readStore(userId);
    const idx = store.configs.findIndex((c) => c.id === configId);
    if (idx === -1) return false;
    const [removed] = store.configs.splice(idx, 1);
    if (removed.isActive && store.configs.length > 0) {
      store.configs[0].isActive = true;
    }
    this.writeStore(store);
    return true;
  }

  async getRouting(userId: string): Promise<AIModelRoutingConfig | null> {
    return this.readStore(userId).routing ?? null;
  }

  async saveRouting(
    userId: string,
    routing: AIModelRoutingConfig
  ): Promise<AIModelRoutingConfig> {
    const store = this.readStore(userId);
    store.routing = routing;
    this.writeStore(store);
    return routing;
  }
}

/**
 * Resolves the active AI provider persistence backend:
 * - PostgreSQL whenever configured (production source of truth).
 * - In production without PostgreSQL: fails closed (NEVER falls back to local JSON).
 * - In non-production dev/test without PostgreSQL: local JSON file store.
 */
export function resolveAIProviderRepository(
  env: NodeJS.ProcessEnv = process.env
): AIProviderRepository {
  if (isPostgresConfigured(env)) {
    return new PostgresAIProviderRepository(env);
  }
  if (isProductionEnvironment(env)) {
    throw new AIProviderError({
      statusCode: 500,
      code: 'PROVIDER_NOT_CONFIGURED',
      message:
        'PostgreSQL must be configured for AI provider storage in production. Local JSON fallback is disabled.',
    });
  }
  return new FileAIProviderRepository({ env });
}
