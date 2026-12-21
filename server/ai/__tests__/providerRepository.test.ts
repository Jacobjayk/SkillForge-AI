import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AIModelRoutingConfig } from '../../../shared/types';
import {
  decryptApiKey,
  encryptApiKey,
  maskApiKeyFingerprint,
} from '../providerCrypto';
import {
  FileAIProviderRepository,
  resolveAIProviderRepository,
  type AIProviderRepository,
  type StoredAIProviderRecord,
} from '../providerRepository';
import {
  createUserAIProviderConfigAsync,
  deleteUserAIProviderConfigAsync,
  getUserAIModelRoutingAsync,
  listUserAIProviderConfigsAsync,
  resolveFallbackConfigsForTaskAsync,
  resolveProviderConfigForTaskAsync,
  resolveSavedProviderConfigByIdAsync,
  updateUserAIModelRoutingAsync,
  updateUserAIProviderConfigAsync,
} from '../providerStore';
import { migrateLocalProviderFilesToRepository } from '../migrateProvidersToPostgres';

class InMemoryAIProviderRepository implements AIProviderRepository {
  readonly backend = 'postgres' as const;
  private readonly configs = new Map<string, StoredAIProviderRecord[]>();
  private readonly routing = new Map<string, AIModelRoutingConfig>();

  async listConfigs(userId: string): Promise<StoredAIProviderRecord[]> {
    return (this.configs.get(userId) ?? []).map((c) => ({ ...c }));
  }

  async getConfigById(
    userId: string,
    configId: string
  ): Promise<StoredAIProviderRecord | null> {
    const found = (this.configs.get(userId) ?? []).find((c) => c.id === configId);
    return found ? { ...found } : null;
  }

  async getActiveConfig(userId: string): Promise<StoredAIProviderRecord | null> {
    const found = (this.configs.get(userId) ?? []).find((c) => c.isActive);
    return found ? { ...found } : null;
  }

  async createConfig(
    userId: string,
    record: StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord> {
    const list = this.configs.get(userId) ?? [];
    const saved: StoredAIProviderRecord = { ...record, userId };
    if (saved.isActive) {
      for (const c of list) c.isActive = false;
    }
    list.unshift(saved);
    this.configs.set(userId, list);
    return { ...saved };
  }

  async updateConfig(
    userId: string,
    configId: string,
    updater: (existing: StoredAIProviderRecord) => StoredAIProviderRecord
  ): Promise<StoredAIProviderRecord | null> {
    const list = this.configs.get(userId) ?? [];
    const idx = list.findIndex((c) => c.id === configId);
    if (idx === -1) return null;
    const next = { ...updater({ ...list[idx] }), userId, id: configId };
    if (next.isActive) {
      for (const c of list) c.isActive = c.id === configId;
    }
    list[idx] = next;
    this.configs.set(userId, list);
    return { ...next };
  }

  async deleteConfig(userId: string, configId: string): Promise<boolean> {
    const list = this.configs.get(userId) ?? [];
    const idx = list.findIndex((c) => c.id === configId);
    if (idx === -1) return false;
    const [removed] = list.splice(idx, 1);
    if (removed.isActive && list.length > 0) {
      list[0].isActive = true;
    }
    this.configs.set(userId, list);
    return true;
  }

  async getRouting(userId: string): Promise<AIModelRoutingConfig | null> {
    return this.routing.get(userId) ?? null;
  }

  async saveRouting(
    userId: string,
    routing: AIModelRoutingConfig
  ): Promise<AIModelRoutingConfig> {
    this.routing.set(userId, routing);
    return routing;
  }

  rawConfigs(userId: string): StoredAIProviderRecord[] {
    return this.configs.get(userId) ?? [];
  }
}

test('providerCrypto: AES-256-GCM round-trip, wrong key sanitized failure, missing key in prod fails closed', () => {
  const secretEnv = {
    NODE_ENV: 'production',
    AI_CREDENTIALS_SECRET: 'master-secret-key-alpha-123456',
  };
  const wrongEnv = {
    NODE_ENV: 'production',
    AI_CREDENTIALS_SECRET: 'completely-different-secret-beta-999',
  };
  const missingEnv = {
    NODE_ENV: 'production',
  };

  const plain = 'sk-proj-super-secret-api-key-9876';
  const encrypted = encryptApiKey(plain, secretEnv);
  assert.equal(encrypted.alg, 'aes-256-gcm');
  assert.equal(encrypted.keyVersion, 'v1');
  assert.ok(!JSON.stringify(encrypted).includes(plain));
  assert.equal(decryptApiKey(encrypted, secretEnv), plain);
  assert.equal(maskApiKeyFingerprint(plain), '••••9876');

  // Wrong encryption key must fail with sanitized message (no secret/ciphertext leakage)
  assert.throws(
    () => decryptApiKey(encrypted, wrongEnv),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.match(msg, /Failed to decrypt stored AI provider API key/i);
      assert.ok(!msg.includes(plain));
      assert.ok(!msg.includes(encrypted.ciphertext));
      assert.ok(!msg.includes(wrongEnv.AI_CREDENTIALS_SECRET));
      return true;
    }
  );

  // Missing encryption secret in production fails closed (never generates .keyring)
  assert.throws(
    () => encryptApiKey(plain, missingEnv),
    /AI_CREDENTIALS_SECRET/i
  );
  assert.throws(
    () => decryptApiKey(encrypted, missingEnv),
    /AI_CREDENTIALS_SECRET/i
  );
});

test('Async provider store: CRUD, decryption, tenant isolation, active promotion, routing, fallback consent, and fundingSource', async () => {
  const repo = new InMemoryAIProviderRepository();
  const env = {
    NODE_ENV: 'production',
    AI_CREDENTIALS_SECRET: 'prod-test-secret-0123456789',
    GEMINI_API_KEY: 'platform-shared-gemini-key',
  };

  // 1. User A creates OpenAI (auto-active) and Anthropic configs
  const aliceOpenAI = await createUserAIProviderConfigAsync({
    userId: 'user-alice',
    provider: 'openai',
    label: 'Alice OpenAI',
    model: 'gpt-4o-mini',
    apiKey: 'sk-alice-openai-1111',
    repository: repo,
    env,
  });
  assert.equal(aliceOpenAI.isActive, true);
  assert.equal(aliceOpenAI.hasApiKey, true);
  assert.equal(aliceOpenAI.keyFingerprint, '••••1111');
  assert.ok(!JSON.stringify(aliceOpenAI).includes('sk-alice-openai-1111'));

  const aliceAnthropic = await createUserAIProviderConfigAsync({
    userId: 'user-alice',
    provider: 'anthropic',
    label: 'Alice Anthropic',
    model: 'claude-3-5-sonnet-latest',
    apiKey: 'sk-ant-alice-2222',
    repository: repo,
    env,
  });
  assert.equal(aliceAnthropic.isActive, false);

  // Stored record contains encrypted payload only (never plaintext)
  const rawStored = repo.rawConfigs('user-alice');
  assert.ok(!JSON.stringify(rawStored).includes('sk-alice-openai-1111'));
  assert.ok(!JSON.stringify(rawStored).includes('sk-ant-alice-2222'));

  // Decryption round-trip succeeds and stamps fundingSource: 'byok'
  const resolvedOpenAI = await resolveSavedProviderConfigByIdAsync(
    'user-alice',
    aliceOpenAI.id,
    { repository: repo, env }
  );
  assert.equal(resolvedOpenAI?.apiKey, 'sk-alice-openai-1111');
  assert.equal(resolvedOpenAI?.fundingSource, 'byok');

  // 2. Cross-user isolation: User B cannot read, update, or delete User A's config
  assert.equal((await listUserAIProviderConfigsAsync('user-bob', { repository: repo, env })).length, 0);
  assert.equal(
    await resolveSavedProviderConfigByIdAsync('user-bob', aliceOpenAI.id, {
      repository: repo,
      env,
    }),
    null
  );
  assert.equal(
    await updateUserAIProviderConfigAsync({
      userId: 'user-bob',
      configId: aliceOpenAI.id,
      label: 'Hijacked',
      repository: repo,
      env,
    }),
    null
  );
  assert.equal(
    await deleteUserAIProviderConfigAsync('user-bob', aliceOpenAI.id, {
      repository: repo,
      env,
    }),
    false
  );

  // User B with no BYOK config falls back to platform Gemini with fundingSource: 'platform'
  const bobFallback = await resolveProviderConfigForTaskAsync('user-bob', 'mentor', {
    repository: repo,
    env,
  });
  assert.equal(bobFallback?.provider, 'gemini');
  assert.equal(bobFallback?.fundingSource, 'platform');

  // 3. Fallback chain requires explicit user consent
  await assert.rejects(
    () =>
      updateUserAIModelRoutingAsync({
        userId: 'user-alice',
        fallbackChain: {
          enabled: true,
          consentAcknowledged: false,
          targets: [{ configId: aliceAnthropic.id }],
        },
        repository: repo,
        env,
      }),
    /consentAcknowledged/i
  );

  // Valid routing + consented fallback chain persist cleanly
  await updateUserAIModelRoutingAsync({
    userId: 'user-alice',
    defaultTarget: { configId: aliceOpenAI.id },
    taskOverrides: { curriculum: { configId: aliceAnthropic.id } },
    fallbackChain: {
      enabled: true,
      consentAcknowledged: true,
      targets: [{ configId: aliceAnthropic.id }],
    },
    repository: repo,
    env,
  });
  const routing = await getUserAIModelRoutingAsync('user-alice', {
    repository: repo,
    env,
  });
  assert.equal(routing.defaultTarget?.configId, aliceOpenAI.id);
  assert.equal(routing.taskOverrides.curriculum?.configId, aliceAnthropic.id);
  assert.equal(routing.fallbackChain?.enabled, true);

  const fbResult = await resolveFallbackConfigsForTaskAsync({
    userId: 'user-alice',
    primary: resolvedOpenAI!,
    task: 'mentor',
    repository: repo,
    env,
  });
  assert.equal(fbResult.fallbackConfigs.length, 1);
  assert.equal(fbResult.fallbackConfigs[0].configId, aliceAnthropic.id);
  assert.equal(fbResult.fallbackConfigs[0].fundingSource, 'byok');

  // Update model and key on Alice OpenAI
  const updated = await updateUserAIProviderConfigAsync({
    userId: 'user-alice',
    configId: aliceOpenAI.id,
    model: 'gpt-4.1',
    apiKey: 'sk-alice-openai-9999',
    repository: repo,
    env,
  });
  assert.equal(updated?.model, 'gpt-4.1');
  assert.equal(updated?.keyFingerprint, '••••9999');

  // Deleting active provider promotes remaining provider cleanly
  const deleted = await deleteUserAIProviderConfigAsync(
    'user-alice',
    aliceOpenAI.id,
    { repository: repo, env }
  );
  assert.equal(deleted, true);
  const remaining = await listUserAIProviderConfigsAsync('user-alice', {
    repository: repo,
    env,
  });
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, aliceAnthropic.id);
  assert.equal(remaining[0].isActive, true);
});

test('Production mode rejects local JSON AI provider storage (fail-closed)', () => {
  assert.throws(
    () => new FileAIProviderRepository({ env: { NODE_ENV: 'production' } }),
    /Local JSON AI provider storage is forbidden in production/i
  );
  assert.throws(
    () => resolveAIProviderRepository({ NODE_ENV: 'production' }),
    /PostgreSQL must be configured/i
  );
});

test('migrateLocalProviderFilesToRepository: dry-run, duplicate skip, ownership check, encryption check, and re-encryption import', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-prov-mig-'));
  const sourceEnv = { NODE_ENV: 'development', AI_CREDENTIALS_SECRET: 'old-local-secret' };
  const targetEnv = { NODE_ENV: 'production', AI_CREDENTIALS_SECRET: 'new-prod-secret' };
  const targetRepo = new InMemoryAIProviderRepository();

  try {
    const encryptedAlice = encryptApiKey('sk-migrated-alice-4321', sourceEnv);
    const badEncrypted = encryptApiKey('sk-bad-key-0000', {
      NODE_ENV: 'development',
      AI_CREDENTIALS_SECRET: 'wrong-key-secret',
    });

    // Valid Alice file with 1 valid config + 1 bad-key config + routing
    fs.writeFileSync(
      path.join(tmpDir, 'u-alice.json'),
      JSON.stringify({
        userId: 'u-alice',
        configs: [
          {
            id: 'cfg-good',
            userId: 'u-alice',
            label: 'Alice OpenAI',
            provider: 'openai',
            model: 'gpt-4o-mini',
            isActive: true,
            encryptedApiKey: encryptedAlice,
            keyFingerprint: '••••4321',
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 'cfg-bad-enc',
            userId: 'u-alice',
            label: 'Unreadable Key',
            provider: 'openai',
            model: 'gpt-4o-mini',
            isActive: false,
            encryptedApiKey: badEncrypted,
            keyFingerprint: '••••0000',
            createdAt: '2026-12-01T00:00:00.000Z',
            updatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        routing: {
          defaultTarget: { configId: 'cfg-good' },
          taskOverrides: {},
          fallbackChain: {
            enabled: false,
            consentAcknowledged: false,
            targets: [],
            maxAttempts: 3,
            totalDeadlineMs: 90_000,
            cooldownMs: 30_000,
          },
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      }),
      'utf-8'
    );

    // Ghost user file (not in target users table)
    fs.writeFileSync(
      path.join(tmpDir, 'u-ghost.json'),
      JSON.stringify({ userId: 'u-ghost', configs: [] }),
      'utf-8'
    );

    // 1. Dry-run writes nothing
    const dryReport = await migrateLocalProviderFilesToRepository({
      sourceDir: tmpDir,
      targetRepo,
      verifyUserExists: async (uid) => uid === 'u-alice',
      sourceEnv,
      targetEnv,
      dryRun: true,
    });
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.usersSkippedMissingAccount, 1);
    assert.equal(dryReport.totalConfigsImported, 1);
    assert.equal(dryReport.totalConfigsFailed, 1);
    assert.equal((await targetRepo.listConfigs('u-alice')).length, 0);

    // 2. Real import re-encrypts with targetEnv secret
    const applyReport = await migrateLocalProviderFilesToRepository({
      sourceDir: tmpDir,
      targetRepo,
      verifyUserExists: async (uid) => uid === 'u-alice',
      sourceEnv,
      targetEnv,
      dryRun: false,
    });
    assert.equal(applyReport.totalConfigsImported, 1);
    assert.equal(applyReport.totalRoutingImported, 1);
    const decryptedWithTarget = await resolveSavedProviderConfigByIdAsync(
      'u-alice',
      'cfg-good',
      { repository: targetRepo, env: targetEnv }
    );
    assert.equal(decryptedWithTarget?.apiKey, 'sk-migrated-alice-4321');

    // 3. Re-running skips duplicate without overwriting
    const rerunReport = await migrateLocalProviderFilesToRepository({
      sourceDir: tmpDir,
      targetRepo,
      verifyUserExists: async (uid) => uid === 'u-alice',
      sourceEnv,
      targetEnv,
      dryRun: false,
    });
    assert.equal(rerunReport.totalConfigsImported, 0);
    assert.equal(rerunReport.totalConfigsSkippedDuplicate, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
