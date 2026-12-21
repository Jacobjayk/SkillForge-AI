import fs from 'node:fs';
import path from 'node:path';
import type { AIModelRoutingConfig } from '../../shared/types';
import {
  decryptApiKey,
  encryptApiKey,
  type EncryptedSecretPayload,
} from './providerCrypto';
import type {
  AIProviderRepository,
  StoredAIProviderRecord,
} from './providerRepository';

export interface ProviderMigrationUserReport {
  userId: string;
  file: string;
  configsImported: number;
  configsSkippedDuplicate: number;
  configsFailed: number;
  routingImported: boolean;
  routingSkippedExisting: boolean;
  errors: string[];
}

export interface ProviderMigrationReport {
  dryRun: boolean;
  sourceDir: string;
  filesScanned: number;
  usersProcessed: number;
  usersSkippedMissingAccount: number;
  totalConfigsImported: number;
  totalConfigsSkippedDuplicate: number;
  totalConfigsFailed: number;
  totalRoutingImported: number;
  userReports: ProviderMigrationUserReport[];
}

interface RawLocalStoreFile {
  userId?: string;
  configs?: StoredAIProviderRecord[];
  routing?: AIModelRoutingConfig;
}

/**
 * Explicitly imports local JSON AI provider configs into the target repository
 * (PostgreSQL in production). Never called automatically on server startup.
 *
 * Guarantees:
 * - Dry-run validates JSON, ownership, encryption compatibility, and duplicates
 *   without writing anything to the target database.
 * - Verifies target user ownership via `verifyUserExists`.
 * - Decrypts with `sourceEnv` and re-encrypts with `targetEnv` (never leaks keys).
 * - Skips duplicate config IDs without overwriting existing DB credentials.
 */
export async function migrateLocalProviderFilesToRepository(options: {
  sourceDir: string;
  targetRepo: AIProviderRepository;
  verifyUserExists: (userId: string) => Promise<boolean>;
  sourceEnv?: NodeJS.ProcessEnv;
  targetEnv?: NodeJS.ProcessEnv;
  dryRun: boolean;
  userIdFilter?: string;
}): Promise<ProviderMigrationReport> {
  const sourceEnv = options.sourceEnv ?? process.env;
  const targetEnv = options.targetEnv ?? process.env;
  const report: ProviderMigrationReport = {
    dryRun: options.dryRun,
    sourceDir: options.sourceDir,
    filesScanned: 0,
    usersProcessed: 0,
    usersSkippedMissingAccount: 0,
    totalConfigsImported: 0,
    totalConfigsSkippedDuplicate: 0,
    totalConfigsFailed: 0,
    totalRoutingImported: 0,
    userReports: [],
  };

  if (!fs.existsSync(options.sourceDir)) {
    return report;
  }

  const entries = fs
    .readdirSync(options.sourceDir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.json'))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    report.filesScanned += 1;
    const filePath = path.join(options.sourceDir, entry.name);
    let raw: RawLocalStoreFile;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as RawLocalStoreFile;
    } catch {
      report.userReports.push({
        userId: entry.name.replace(/\.json$/, ''),
        file: entry.name,
        configsImported: 0,
        configsSkippedDuplicate: 0,
        configsFailed: 1,
        routingImported: false,
        routingSkippedExisting: false,
        errors: [`Failed to parse JSON in ${entry.name}.`],
      });
      report.totalConfigsFailed += 1;
      continue;
    }

    const userId = typeof raw.userId === 'string' ? raw.userId.trim() : '';
    if (!userId) {
      report.userReports.push({
        userId: entry.name.replace(/\.json$/, ''),
        file: entry.name,
        configsImported: 0,
        configsSkippedDuplicate: 0,
        configsFailed: 1,
        routingImported: false,
        routingSkippedExisting: false,
        errors: ['Missing userId ownership field in provider store JSON.'],
      });
      report.totalConfigsFailed += 1;
      continue;
    }

    if (options.userIdFilter && userId !== options.userIdFilter) {
      continue;
    }

    const userExists = await options.verifyUserExists(userId);
    if (!userExists) {
      report.usersSkippedMissingAccount += 1;
      report.userReports.push({
        userId,
        file: entry.name,
        configsImported: 0,
        configsSkippedDuplicate: 0,
        configsFailed: 0,
        routingImported: false,
        routingSkippedExisting: false,
        errors: [`Skipped: user "${userId}" does not exist in target database.`],
      });
      continue;
    }

    report.usersProcessed += 1;
    const userReport: ProviderMigrationUserReport = {
      userId,
      file: entry.name,
      configsImported: 0,
      configsSkippedDuplicate: 0,
      configsFailed: 0,
      routingImported: false,
      routingSkippedExisting: false,
      errors: [],
    };

    const existingConfigs = await options.targetRepo.listConfigs(userId);
    const existingIds = new Set(existingConfigs.map((c) => c.id));
    let hasActiveInTarget = existingConfigs.some((c) => c.isActive);

    const configs = Array.isArray(raw.configs) ? raw.configs : [];
    for (const cfg of configs) {
      if (!cfg || typeof cfg.id !== 'string' || !cfg.id.trim()) {
        userReport.configsFailed += 1;
        userReport.errors.push('Skipped config with missing id.');
        continue;
      }
      if (cfg.userId && cfg.userId !== userId) {
        userReport.configsFailed += 1;
        userReport.errors.push(
          `Ownership mismatch on config "${cfg.id}": record userId does not match file userId.`
        );
        continue;
      }
      if (existingIds.has(cfg.id)) {
        userReport.configsSkippedDuplicate += 1;
        continue;
      }

      // Verify encryption compatibility by decrypting with source key and
      // re-encrypting with target key (never storing plaintext or corrupt blobs).
      let reEncrypted: EncryptedSecretPayload | null = null;
      if (cfg.encryptedApiKey) {
        try {
          const plaintext = decryptApiKey(cfg.encryptedApiKey, sourceEnv);
          reEncrypted = encryptApiKey(plaintext, targetEnv);
        } catch (err) {
          userReport.configsFailed += 1;
          userReport.errors.push(
            `Encryption verification failed for config "${cfg.id}": ${
              err instanceof Error ? err.message : 'Unable to decrypt credential.'
            }`
          );
          continue;
        }
      }

      const isActive = Boolean(cfg.isActive && !hasActiveInTarget);
      if (isActive) hasActiveInTarget = true;

      if (!options.dryRun) {
        await options.targetRepo.createConfig(userId, {
          ...cfg,
          userId,
          isActive,
          encryptedApiKey: reEncrypted,
          createdAt: cfg.createdAt || new Date().toISOString(),
          updatedAt: cfg.updatedAt || new Date().toISOString(),
        });
      }
      existingIds.add(cfg.id);
      userReport.configsImported += 1;
    }

    if (raw.routing) {
      const existingRouting = await options.targetRepo.getRouting(userId);
      if (existingRouting) {
        userReport.routingSkippedExisting = true;
      } else {
        if (!options.dryRun) {
          await options.targetRepo.saveRouting(userId, raw.routing);
        }
        userReport.routingImported = true;
      }
    }

    report.totalConfigsImported += userReport.configsImported;
    report.totalConfigsSkippedDuplicate += userReport.configsSkippedDuplicate;
    report.totalConfigsFailed += userReport.configsFailed;
    if (userReport.routingImported) report.totalRoutingImported += 1;
    report.userReports.push(userReport);
  }

  return report;
}
