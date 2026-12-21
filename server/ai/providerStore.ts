import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AIEffectiveTaskRoute,
  AIFallbackChainConfig,
  AIModelRoutingConfig,
  AIModelRoutingOverviewResponse,
  AIModelRouteTarget,
  AIProviderConfigPublic,
  AIProviderType,
  AIRouteResolutionSource,
  AITaskRouteKey,
  AIUsageRecord,
} from '../../shared/types';
import { resolveDefaultDataDir } from '../data/repository';
import { isProductionEnvironment } from '../middleware/auth';
import {
  createDefaultFallbackChainConfig,
  normalizeFallbackChainConfig,
} from './fallbackChain';
import { getModelForRole } from './modelConfig';
import {
  AI_TASK_CATALOG,
  createDefaultModelRoutingConfig,
  isValidTaskRouteKey,
  validateModelForTask,
} from './modelRouting';
import {
  decryptApiKey,
  encryptApiKey,
  maskApiKeyFingerprint,
  type EncryptedSecretPayload,
} from './providerCrypto';
import {
  resolveAIProviderRepository,
  type AIProviderRepository,
  type StoredAIProviderRecord,
} from './providerRepository';
import {
  AIProviderError,
  redactSecretText,
  validateCustomEndpointUrl,
} from './providers/errors';
import {
  getCapabilitiesForProvider,
  getProviderCatalogEntry,
} from './providers/registry';
import type { ResolvedProviderConfig } from './providers/types';

export {
  decryptApiKey,
  encryptApiKey,
  maskApiKeyFingerprint,
  type EncryptedSecretPayload,
};

interface StoredAIProviderConfig extends StoredAIProviderRecord {}

interface UserProviderStoreFile {
  userId: string;
  configs: StoredAIProviderConfig[];
  routing?: AIModelRoutingConfig;
}

function sanitizeUid(uid: string): string {
  return uid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96) || 'user-primary';
}

function providersDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveDefaultDataDir(env), 'ai-providers');
}

function userStorePath(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  return path.join(providersDir(env), `${sanitizeUid(userId)}.json`);
}

function assertSyncFileStoreAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (isProductionEnvironment(env)) {
    throw new AIProviderError({
      statusCode: 500,
      code: 'PROVIDER_NOT_CONFIGURED',
      message:
        'Local JSON AI provider storage is forbidden in production. Use PostgreSQL-backed async provider APIs.',
    });
  }
}

function toPublicConfig(stored: StoredAIProviderConfig): AIProviderConfigPublic {
  return {
    id: stored.id,
    label: stored.label,
    provider: stored.provider,
    model: stored.model,
    ...(stored.baseUrl ? { baseUrl: stored.baseUrl } : {}),
    isActive: stored.isActive,
    hasApiKey: Boolean(stored.encryptedApiKey),
    keyFingerprint: stored.keyFingerprint,
    capabilities: getCapabilitiesForProvider(stored.provider, stored.model),
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt,
    lastTestedAt: stored.lastTestedAt ?? null,
    lastTestStatus: stored.lastTestStatus ?? null,
    lastTestMessage: stored.lastTestMessage ?? null,
  };
}

function readUserStore(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): UserProviderStoreFile {
  assertSyncFileStoreAllowed(env);
  const filePath = userStorePath(userId, env);
  if (!fs.existsSync(filePath)) {
    return { userId, configs: [] };
  }
  try {
    const parsed = JSON.parse(
      fs.readFileSync(filePath, 'utf-8')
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

function writeUserStore(
  store: UserProviderStoreFile,
  env: NodeJS.ProcessEnv = process.env
): void {
  assertSyncFileStoreAllowed(env);
  const dir = providersDir(env);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = userStorePath(store.userId, env);
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(store, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  fs.renameSync(tmpPath, filePath);
}

export function listUserAIProviderConfigs(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): AIProviderConfigPublic[] {
  const store = readUserStore(userId, env);
  return store.configs.map(toPublicConfig);
}

export function createUserAIProviderConfig(params: {
  userId: string;
  provider: AIProviderType;
  label: string;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  isActive?: boolean;
  env?: NodeJS.ProcessEnv;
}): AIProviderConfigPublic {
  const env = params.env ?? process.env;
  const catalogEntry = getProviderCatalogEntry(params.provider);
  const trimmedKey = (params.apiKey ?? '').trim();

  if (catalogEntry.requiresApiKey && !trimmedKey) {
    throw new AIProviderError({
      provider: params.provider,
      statusCode: 400,
      code: 'MISSING_API_KEY',
      message: `${catalogEntry.label} requires an API key.`,
    });
  }

  let normalizedBaseUrl: string | undefined;
  if (params.baseUrl?.trim()) {
    normalizedBaseUrl = validateCustomEndpointUrl(params.baseUrl, env);
  } else if (params.provider === 'openai_compatible') {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message:
        'A custom base URL is required for OpenAI-compatible endpoints.',
    });
  }

  const store = readUserStore(params.userId, env);
  const now = new Date().toISOString();
  const shouldActivate =
    params.isActive !== undefined ? params.isActive : store.configs.length === 0;

  if (shouldActivate) {
    for (const c of store.configs) {
      c.isActive = false;
    }
  }

  const stored: StoredAIProviderConfig = {
    id: `aiprov-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    userId: params.userId,
    label: params.label.trim() || `${catalogEntry.label} (${params.model})`,
    provider: params.provider,
    model: params.model.trim(),
    ...(normalizedBaseUrl ? { baseUrl: normalizedBaseUrl } : {}),
    isActive: shouldActivate,
    encryptedApiKey: trimmedKey ? encryptApiKey(trimmedKey, env) : null,
    keyFingerprint: maskApiKeyFingerprint(trimmedKey),
    createdAt: now,
    updatedAt: now,
    lastTestedAt: null,
    lastTestStatus: null,
    lastTestMessage: null,
  };

  store.configs.unshift(stored);
  writeUserStore(store, env);
  return toPublicConfig(stored);
}

export function updateUserAIProviderConfig(params: {
  userId: string;
  configId: string;
  label?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string | null;
  isActive?: boolean;
  env?: NodeJS.ProcessEnv;
}): AIProviderConfigPublic | null {
  const env = params.env ?? process.env;
  const store = readUserStore(params.userId, env);
  const target = store.configs.find((c) => c.id === params.configId);
  if (!target) return null;

  if (params.label !== undefined && params.label.trim()) {
    target.label = params.label.trim();
  }
  if (params.model !== undefined && params.model.trim()) {
    target.model = params.model.trim();
  }
  if (params.baseUrl !== undefined) {
    if (params.baseUrl === null || !params.baseUrl.trim()) {
      if (target.provider === 'openai_compatible') {
        throw new AIProviderError({
          provider: 'openai_compatible',
          statusCode: 400,
          code: 'INVALID_ENDPOINT',
          message:
            'A custom base URL is required for OpenAI-compatible endpoints.',
        });
      }
      delete target.baseUrl;
    } else {
      target.baseUrl = validateCustomEndpointUrl(params.baseUrl, env);
    }
  }
  if (params.apiKey !== undefined && params.apiKey.trim()) {
    const trimmedKey = params.apiKey.trim();
    target.encryptedApiKey = encryptApiKey(trimmedKey, env);
    target.keyFingerprint = maskApiKeyFingerprint(trimmedKey);
  }
  if (params.isActive === true) {
    for (const c of store.configs) {
      c.isActive = c.id === target.id;
    }
  } else if (params.isActive === false) {
    target.isActive = false;
  }

  target.updatedAt = new Date().toISOString();
  writeUserStore(store, env);
  return toPublicConfig(target);
}

export function deleteUserAIProviderConfig(
  userId: string,
  configId: string,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const store = readUserStore(userId, env);
  const idx = store.configs.findIndex((c) => c.id === configId);
  if (idx === -1) return false;
  const [removed] = store.configs.splice(idx, 1);
  if (removed.isActive && store.configs.length > 0) {
    store.configs[0].isActive = true;
  }
  writeUserStore(store, env);
  return true;
}

export function recordUserAIProviderTestResult(params: {
  userId: string;
  configId: string;
  ok: boolean;
  message: string;
  env?: NodeJS.ProcessEnv;
}): AIProviderConfigPublic | null {
  const env = params.env ?? process.env;
  const store = readUserStore(params.userId, env);
  const target = store.configs.find((c) => c.id === params.configId);
  if (!target) return null;
  target.lastTestedAt = new Date().toISOString();
  target.lastTestStatus = params.ok ? 'ok' : 'error';
  target.lastTestMessage = redactSecretText(params.message).slice(0, 300);
  target.updatedAt = target.lastTestedAt;
  writeUserStore(store, env);
  return toPublicConfig(target);
}

export function resolveSavedProviderConfigById(
  userId: string,
  configId: string,
  env: NodeJS.ProcessEnv = process.env
): ResolvedProviderConfig | null {
  const store = readUserStore(userId, env);
  const target = store.configs.find((c) => c.id === configId);
  if (!target) return null;
  const apiKey = target.encryptedApiKey
    ? decryptApiKey(target.encryptedApiKey, env)
    : undefined;
  return {
    configId: target.id,
    label: target.label,
    provider: target.provider,
    model: target.model,
    baseUrl: target.baseUrl,
    apiKey,
    fundingSource: 'byok',
  };
}

/**
 * Resolves the active AI provider configuration for a user:
 * 1. User's active BYOK provider configuration (decrypted server-side).
 * 2. Backward-compatible fallback to server GEMINI_API_KEY if configured.
 * 3. Returns null if neither is configured.
 */
export function resolveActiveProviderConfigForUser(
  userId?: string,
  env: NodeJS.ProcessEnv = process.env
): ResolvedProviderConfig | null {
  if (userId) {
    const store = readUserStore(userId, env);
    const active = store.configs.find((c) => c.isActive);
    if (active) {
      const apiKey = active.encryptedApiKey
        ? decryptApiKey(active.encryptedApiKey, env)
        : undefined;
      return {
        configId: active.id,
        label: active.label,
        provider: active.provider,
        model: active.model,
        baseUrl: active.baseUrl,
        apiKey,
        fundingSource: 'byok',
      };
    }
  }

  const serverGeminiKey = env.GEMINI_API_KEY?.trim();
  if (serverGeminiKey && serverGeminiKey !== 'MY_GEMINI_API_KEY') {
    return {
      provider: 'gemini',
      model: getModelForRole('diagnostic'),
      apiKey: serverGeminiKey,
      label: 'Server Gemini (Default)',
      fundingSource: 'platform',
    };
  }

  return null;
}

// ============================================================================
// Phase 5.1 — Per-User Task Model Routing & Capability Resolution
// ============================================================================

function normalizeRouteTarget(
  target: AIModelRouteTarget | null | undefined
): AIModelRouteTarget | null {
  if (!target || typeof target.configId !== 'string' || !target.configId.trim()) {
    return null;
  }
  const model =
    typeof target.model === 'string' && target.model.trim()
      ? target.model.trim().slice(0, 160)
      : undefined;
  return {
    configId: target.configId.trim(),
    ...(model ? { model } : {}),
  };
}

function normalizeRoutingConfig(
  raw: AIModelRoutingConfig | undefined
): AIModelRoutingConfig {
  const base = createDefaultModelRoutingConfig();
  if (!raw) return base;
  const taskOverrides: Partial<Record<AITaskRouteKey, AIModelRouteTarget>> = {};
  if (raw.taskOverrides && typeof raw.taskOverrides === 'object') {
    for (const [k, v] of Object.entries(raw.taskOverrides)) {
      if (!isValidTaskRouteKey(k)) continue;
      const norm = normalizeRouteTarget(v);
      if (norm) taskOverrides[k] = norm;
    }
  }
  return {
    defaultTarget: normalizeRouteTarget(raw.defaultTarget),
    taskOverrides,
    fallbackChain: normalizeFallbackChainConfig(raw.fallbackChain),
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
        ? raw.updatedAt
        : base.updatedAt,
  };
}

export function getUserAIModelRouting(
  userId: string,
  env: NodeJS.ProcessEnv = process.env
): AIModelRoutingConfig {
  const store = readUserStore(userId, env);
  return normalizeRoutingConfig(store.routing);
}

export function updateUserAIModelRouting(params: {
  userId: string;
  defaultTarget?: AIModelRouteTarget | null;
  taskOverrides?: Partial<Record<AITaskRouteKey, AIModelRouteTarget | null>>;
  fallbackChain?: Partial<AIFallbackChainConfig> | null;
  env?: NodeJS.ProcessEnv;
}): AIModelRoutingConfig {
  const env = params.env ?? process.env;
  const store = readUserStore(params.userId, env);
  const current = normalizeRoutingConfig(store.routing);

  const validateReferencedConfig = (target: AIModelRouteTarget | null, label: string) => {
    if (!target) return;
    const exists = store.configs.some((c) => c.id === target.configId);
    if (!exists) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'PROVIDER_NOT_CONFIGURED',
        message: `${label} references an unknown AI provider configuration ("${target.configId}"). Select a saved provider in Settings > AI Providers.`,
      });
    }
  };

  let nextDefault = current.defaultTarget;
  if (params.defaultTarget !== undefined) {
    nextDefault = normalizeRouteTarget(params.defaultTarget);
    validateReferencedConfig(nextDefault, 'Global default route');
  }

  const nextOverrides: Partial<Record<AITaskRouteKey, AIModelRouteTarget>> = {
    ...current.taskOverrides,
  };
  if (params.taskOverrides) {
    for (const [key, rawTarget] of Object.entries(params.taskOverrides)) {
      if (!isValidTaskRouteKey(key)) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message: `Unknown AI task "${key}".`,
        });
      }
      if (rawTarget === null) {
        delete nextOverrides[key];
      } else {
        const norm = normalizeRouteTarget(rawTarget);
        if (!norm) {
          delete nextOverrides[key];
        } else {
          validateReferencedConfig(norm, `Task override "${key}"`);
          nextOverrides[key] = norm;
        }
      }
    }
  }

  let nextFallback = current.fallbackChain ?? createDefaultFallbackChainConfig();
  if (params.fallbackChain !== undefined) {
    if (params.fallbackChain === null) {
      nextFallback = createDefaultFallbackChainConfig();
    } else {
      const merged = normalizeFallbackChainConfig({
        ...nextFallback,
        ...params.fallbackChain,
      });
      if (params.fallbackChain.enabled === true && !merged.consentAcknowledged) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message:
            'Explicit user consent (`consentAcknowledged: true`) is required before enabling fallback chains.',
        });
      }
      for (const fbTarget of merged.targets) {
        validateReferencedConfig(fbTarget, 'Fallback chain target');
      }
      nextFallback = merged;
    }
  }

  const saved: AIModelRoutingConfig = {
    defaultTarget: nextDefault,
    taskOverrides: nextOverrides,
    fallbackChain: nextFallback,
    updatedAt: new Date().toISOString(),
  };
  store.routing = saved;
  writeUserStore(store, env);
  return saved;
}

/**
 * Resolves the user's opted-in fallback provider configs for a task, excluding
 * duplicates of the primary target and any target incompatible with the task.
 * Returns an empty list if fallback is disabled or consent was not acknowledged.
 */
export function resolveFallbackConfigsForTask(params: {
  userId?: string;
  primary: ResolvedProviderConfig;
  task?: AITaskRouteKey | null;
  env?: NodeJS.ProcessEnv;
}): {
  fallbackChain: AIFallbackChainConfig;
  fallbackConfigs: ResolvedProviderConfig[];
} {
  const env = params.env ?? process.env;
  const disabled = createDefaultFallbackChainConfig();
  if (!params.userId) {
    return { fallbackChain: disabled, fallbackConfigs: [] };
  }
  const store = readUserStore(params.userId, env);
  const routing = normalizeRoutingConfig(store.routing);
  const chain = routing.fallbackChain ?? disabled;
  if (!chain.enabled || !chain.consentAcknowledged || chain.targets.length === 0) {
    return { fallbackChain: chain, fallbackConfigs: [] };
  }
  // Never mix user BYOK fallback configs onto a platform-funded primary request
  if (params.primary.fundingSource === 'platform') {
    return { fallbackChain: chain, fallbackConfigs: [] };
  }

  const seenKeys = new Set<string>([
    `${params.primary.configId ?? params.primary.provider}::${params.primary.model}`,
  ]);
  const fallbackConfigs: ResolvedProviderConfig[] = [];

  for (const target of chain.targets) {
    const cfg = store.configs.find((c) => c.id === target.configId);
    if (!cfg) continue;
    const resolved = decryptStoredConfig(cfg, target.model, env);
    if (
      params.primary.fundingSource &&
      resolved.fundingSource &&
      resolved.fundingSource !== params.primary.fundingSource
    ) {
      continue;
    }
    const dedupKey = `${resolved.configId ?? resolved.provider}::${resolved.model}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    if (params.task) {
      const caps = getCapabilitiesForProvider(resolved.provider, resolved.model);
      const compat = validateModelForTask({
        task: params.task,
        provider: resolved.provider,
        model: resolved.model,
        capabilities: caps,
      });
      if (!compat.compatible) continue;
    }

    fallbackConfigs.push(resolved);
  }

  return { fallbackChain: chain, fallbackConfigs };
}

export function resetUserAIModelTaskOverride(
  userId: string,
  task: AITaskRouteKey,
  env: NodeJS.ProcessEnv = process.env
): AIModelRoutingConfig {
  return updateUserAIModelRouting({
    userId,
    taskOverrides: { [task]: null },
    env,
  });
}

function decryptStoredConfig(
  target: StoredAIProviderConfig,
  modelOverride: string | undefined,
  env: NodeJS.ProcessEnv
): ResolvedProviderConfig {
  const apiKey = target.encryptedApiKey
    ? decryptApiKey(target.encryptedApiKey, env)
    : undefined;
  return {
    configId: target.id,
    label: target.label,
    provider: target.provider,
    model: modelOverride?.trim() || target.model,
    baseUrl: target.baseUrl,
    apiKey,
    fundingSource: 'byok',
  };
}

/**
 * Resolves the provider & model configuration for a specific user and AI task:
 * 1. Explicit per-task override (if set). Missing referenced config -> throws explicit error (no silent fallback).
 * 2. Global default routing target (if set). Missing referenced config -> throws explicit error (no silent fallback).
 * 3. User's active BYOK provider configuration (backward compatible).
 * 4. Server GEMINI_API_KEY fallback ONLY when the user has no saved routing or active BYOK config.
 *
 * When `task` is provided, also validates model capabilities against the task's requirements
 * and throws `UNSUPPORTED_CAPABILITY` (HTTP 400) if incompatible (never silently falls back).
 */
export function resolveProviderConfigForTask(
  userId?: string,
  task?: AITaskRouteKey | null,
  env: NodeJS.ProcessEnv = process.env
): ResolvedProviderConfig | null {
  let resolved: ResolvedProviderConfig | null = null;

  if (userId) {
    const store = readUserStore(userId, env);
    const routing = normalizeRoutingConfig(store.routing);

    if (task && routing.taskOverrides[task]) {
      const override = routing.taskOverrides[task]!;
      const cfg = store.configs.find((c) => c.id === override.configId);
      if (!cfg) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message: `The model override for "${task}" references a deleted or missing provider configuration. Update or reset it in Settings > Model Routing.`,
        });
      }
      resolved = decryptStoredConfig(cfg, override.model, env);
    } else if (routing.defaultTarget) {
      const def = routing.defaultTarget;
      const cfg = store.configs.find((c) => c.id === def.configId);
      if (!cfg) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message:
            'Your global default model route references a deleted or missing provider configuration. Update it in Settings > Model Routing.',
        });
      }
      resolved = decryptStoredConfig(cfg, def.model, env);
    } else {
      const active = store.configs.find((c) => c.isActive);
      if (active) {
        resolved = decryptStoredConfig(active, undefined, env);
      }
    }
  }

  if (!resolved) {
    const serverGeminiKey = env.GEMINI_API_KEY?.trim();
    if (serverGeminiKey && serverGeminiKey !== 'MY_GEMINI_API_KEY') {
      resolved = {
        provider: 'gemini',
        model: getModelForRole('diagnostic'),
        apiKey: serverGeminiKey,
        label: 'Server Gemini (Default)',
        fundingSource: 'platform',
      };
    }
  }

  if (resolved && task) {
    const caps = getCapabilitiesForProvider(resolved.provider, resolved.model);
    const compat = validateModelForTask({
      task,
      provider: resolved.provider,
      model: resolved.model,
      capabilities: caps,
    });
    if (!compat.compatible) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'UNSUPPORTED_CAPABILITY',
        provider: resolved.provider,
        retryable: false,
        message: `${compat.errors.join(' ')} Select a compatible model in Settings > Model Routing.`,
      });
    }
  }

  return resolved;
}

export function buildUserAIModelRoutingOverview(
  userId: string,
  recentUsageRecords: readonly AIUsageRecord[] = [],
  env: NodeJS.ProcessEnv = process.env
): AIModelRoutingOverviewResponse {
  const store = readUserStore(userId, env);
  const routing = normalizeRoutingConfig(store.routing);
  const activeConfig = store.configs.find((c) => c.isActive) ?? null;
  const serverGeminiAvailable = Boolean(
    env.GEMINI_API_KEY?.trim() && env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );

  // Index latest usage record per task
  const latestByTask = new Map<string, AIUsageRecord>();
  for (const rec of recentUsageRecords) {
    if (!latestByTask.has(rec.taskType)) {
      latestByTask.set(rec.taskType, rec);
    }
  }

  const effectiveRoutes: AIEffectiveTaskRoute[] = AI_TASK_CATALOG.map((meta) => {
    let source: AIRouteResolutionSource = 'unconfigured';
    let configId: string | null = null;
    let configLabel: string | null = null;
    let provider: AIProviderType | null = null;
    let model: string | null = null;
    let missingReferenceError: string | null = null;

    const override = routing.taskOverrides[meta.key];
    if (override) {
      source = 'task_override';
      const cfg = store.configs.find((c) => c.id === override.configId);
      if (cfg) {
        configId = cfg.id;
        configLabel = cfg.label;
        provider = cfg.provider;
        model = override.model?.trim() || cfg.model;
      } else {
        configId = override.configId;
        missingReferenceError = `Task override references missing provider config "${override.configId}". Reset or re-select a provider.`;
      }
    } else if (routing.defaultTarget) {
      source = 'global_default';
      const cfg = store.configs.find((c) => c.id === routing.defaultTarget!.configId);
      if (cfg) {
        configId = cfg.id;
        configLabel = cfg.label;
        provider = cfg.provider;
        model = routing.defaultTarget.model?.trim() || cfg.model;
      } else {
        configId = routing.defaultTarget.configId;
        missingReferenceError = `Global default references missing provider config "${routing.defaultTarget.configId}". Update your default route.`;
      }
    } else if (activeConfig) {
      source = 'active_provider';
      configId = activeConfig.id;
      configLabel = activeConfig.label;
      provider = activeConfig.provider;
      model = activeConfig.model;
    } else if (serverGeminiAvailable) {
      source = 'server_fallback';
      configLabel = 'Server Gemini (Default)';
      provider = 'gemini';
      model = getModelForRole('diagnostic');
    }

    const capabilities =
      provider && model ? getCapabilitiesForProvider(provider, model) : null;

    const compatibility = missingReferenceError
      ? { compatible: false, errors: [missingReferenceError], warnings: [] }
      : provider && model && capabilities
        ? validateModelForTask({
            task: meta.key,
            provider,
            model,
            capabilities,
          })
        : {
            compatible: false,
            errors: ['No AI provider configured for this task.'],
            warnings: [],
          };

    const latest = latestByTask.get(meta.key);
    return {
      task: meta.key,
      source,
      configId,
      configLabel,
      provider,
      model,
      capabilities,
      compatibility,
      lastHandledBy: latest
        ? {
            provider: latest.provider,
            model: latest.model,
            status: latest.status,
            createdAt: latest.createdAt,
          }
        : null,
    };
  });

  return {
    tasks: [...AI_TASK_CATALOG],
    routing,
    effectiveRoutes,
  };
}

// ============================================================================
// Phase 1B.1 — Async Repository-Backed Provider Storage & Routing API
// (Uses PostgreSQL whenever configured; fails closed in production without PG)
// ============================================================================

export interface ProviderRepoOptions {
  repository?: AIProviderRepository;
  env?: NodeJS.ProcessEnv;
}

function getRepo(opts?: ProviderRepoOptions): AIProviderRepository {
  return opts?.repository ?? resolveAIProviderRepository(opts?.env ?? process.env);
}

export async function listUserAIProviderConfigsAsync(
  userId: string,
  opts?: ProviderRepoOptions
): Promise<AIProviderConfigPublic[]> {
  const configs = await getRepo(opts).listConfigs(userId);
  return configs.map(toPublicConfig);
}

export async function createUserAIProviderConfigAsync(params: {
  userId: string;
  provider: AIProviderType;
  label: string;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  settings?: Record<string, unknown>;
  isActive?: boolean;
  repository?: AIProviderRepository;
  env?: NodeJS.ProcessEnv;
}): Promise<AIProviderConfigPublic> {
  const env = params.env ?? process.env;
  const repo = getRepo({ repository: params.repository, env });
  const catalogEntry = getProviderCatalogEntry(params.provider);
  const trimmedKey = (params.apiKey ?? '').trim();

  if (catalogEntry.requiresApiKey && !trimmedKey) {
    throw new AIProviderError({
      provider: params.provider,
      statusCode: 400,
      code: 'MISSING_API_KEY',
      message: `${catalogEntry.label} requires an API key.`,
    });
  }

  let normalizedBaseUrl: string | undefined;
  if (params.baseUrl?.trim()) {
    normalizedBaseUrl = validateCustomEndpointUrl(params.baseUrl, env);
  } else if (params.provider === 'openai_compatible') {
    throw new AIProviderError({
      provider: 'openai_compatible',
      statusCode: 400,
      code: 'INVALID_ENDPOINT',
      message:
        'A custom base URL is required for OpenAI-compatible endpoints.',
    });
  }

  const existing = await repo.listConfigs(params.userId);
  const now = new Date().toISOString();
  const shouldActivate =
    params.isActive !== undefined ? params.isActive : existing.length === 0;

  const record: StoredAIProviderRecord = {
    id: `aiprov-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    userId: params.userId,
    label: params.label.trim() || `${catalogEntry.label} (${params.model})`,
    provider: params.provider,
    model: params.model.trim(),
    ...(normalizedBaseUrl ? { baseUrl: normalizedBaseUrl } : {}),
    ...(params.settings ? { settings: params.settings } : {}),
    isActive: shouldActivate,
    encryptedApiKey: trimmedKey ? encryptApiKey(trimmedKey, env) : null,
    keyFingerprint: maskApiKeyFingerprint(trimmedKey),
    createdAt: now,
    updatedAt: now,
    lastTestedAt: null,
    lastTestStatus: null,
    lastTestMessage: null,
  };

  const saved = await repo.createConfig(params.userId, record);
  return toPublicConfig(saved);
}

export async function updateUserAIProviderConfigAsync(params: {
  userId: string;
  configId: string;
  label?: string;
  model?: string;
  apiKey?: string;
  baseUrl?: string | null;
  settings?: Record<string, unknown>;
  isActive?: boolean;
  repository?: AIProviderRepository;
  env?: NodeJS.ProcessEnv;
}): Promise<AIProviderConfigPublic | null> {
  const env = params.env ?? process.env;
  const repo = getRepo({ repository: params.repository, env });
  const updated = await repo.updateConfig(
    params.userId,
    params.configId,
    (target) => {
      const next: StoredAIProviderRecord = { ...target };
      if (params.label !== undefined && params.label.trim()) {
        next.label = params.label.trim();
      }
      if (params.model !== undefined && params.model.trim()) {
        next.model = params.model.trim();
      }
      if (params.baseUrl !== undefined) {
        if (params.baseUrl === null || !params.baseUrl.trim()) {
          if (next.provider === 'openai_compatible') {
            throw new AIProviderError({
              provider: 'openai_compatible',
              statusCode: 400,
              code: 'INVALID_ENDPOINT',
              message:
                'A custom base URL is required for OpenAI-compatible endpoints.',
            });
          }
          delete next.baseUrl;
        } else {
          next.baseUrl = validateCustomEndpointUrl(params.baseUrl, env);
        }
      }
      if (params.settings !== undefined) {
        next.settings = params.settings;
      }
      if (params.apiKey !== undefined && params.apiKey.trim()) {
        const trimmedKey = params.apiKey.trim();
        next.encryptedApiKey = encryptApiKey(trimmedKey, env);
        next.keyFingerprint = maskApiKeyFingerprint(trimmedKey);
      }
      if (params.isActive !== undefined) {
        next.isActive = params.isActive;
      }
      next.updatedAt = new Date().toISOString();
      return next;
    }
  );
  return updated ? toPublicConfig(updated) : null;
}

export async function deleteUserAIProviderConfigAsync(
  userId: string,
  configId: string,
  opts?: ProviderRepoOptions
): Promise<boolean> {
  return getRepo(opts).deleteConfig(userId, configId);
}

export async function recordUserAIProviderTestResultAsync(params: {
  userId: string;
  configId: string;
  ok: boolean;
  message: string;
  repository?: AIProviderRepository;
  env?: NodeJS.ProcessEnv;
}): Promise<AIProviderConfigPublic | null> {
  const repo = getRepo({ repository: params.repository, env: params.env });
  const now = new Date().toISOString();
  const updated = await repo.updateConfig(
    params.userId,
    params.configId,
    (target) => ({
      ...target,
      lastTestedAt: now,
      lastTestStatus: params.ok ? 'ok' : 'error',
      lastTestMessage: redactSecretText(params.message).slice(0, 300),
      updatedAt: now,
    })
  );
  return updated ? toPublicConfig(updated) : null;
}

export async function resolveSavedProviderConfigByIdAsync(
  userId: string,
  configId: string,
  opts?: ProviderRepoOptions
): Promise<ResolvedProviderConfig | null> {
  const env = opts?.env ?? process.env;
  const target = await getRepo(opts).getConfigById(userId, configId);
  if (!target) return null;
  return decryptStoredConfig(target, undefined, env);
}

export async function resolveActiveProviderConfigForUserAsync(
  userId?: string,
  opts?: ProviderRepoOptions
): Promise<ResolvedProviderConfig | null> {
  const env = opts?.env ?? process.env;
  if (userId) {
    const active = await getRepo(opts).getActiveConfig(userId);
    if (active) {
      return decryptStoredConfig(active, undefined, env);
    }
  }
  const serverGeminiKey = env.GEMINI_API_KEY?.trim();
  if (serverGeminiKey && serverGeminiKey !== 'MY_GEMINI_API_KEY') {
    return {
      provider: 'gemini',
      model: getModelForRole('diagnostic'),
      apiKey: serverGeminiKey,
      label: 'Server Gemini (Default)',
      fundingSource: 'platform',
    };
  }
  return null;
}

export async function getUserAIModelRoutingAsync(
  userId: string,
  opts?: ProviderRepoOptions
): Promise<AIModelRoutingConfig> {
  const raw = await getRepo(opts).getRouting(userId);
  return normalizeRoutingConfig(raw ?? undefined);
}

export async function updateUserAIModelRoutingAsync(params: {
  userId: string;
  defaultTarget?: AIModelRouteTarget | null;
  taskOverrides?: Partial<Record<AITaskRouteKey, AIModelRouteTarget | null>>;
  fallbackChain?: Partial<AIFallbackChainConfig> | null;
  repository?: AIProviderRepository;
  env?: NodeJS.ProcessEnv;
}): Promise<AIModelRoutingConfig> {
  const repo = getRepo({ repository: params.repository, env: params.env });
  const [configs, rawRouting] = await Promise.all([
    repo.listConfigs(params.userId),
    repo.getRouting(params.userId),
  ]);
  const current = normalizeRoutingConfig(rawRouting ?? undefined);

  const validateReferencedConfig = (
    target: AIModelRouteTarget | null,
    label: string
  ) => {
    if (!target) return;
    if (!configs.some((c) => c.id === target.configId)) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'PROVIDER_NOT_CONFIGURED',
        message: `${label} references an unknown AI provider configuration ("${target.configId}"). Select a saved provider in Settings > AI Providers.`,
      });
    }
  };

  let nextDefault = current.defaultTarget;
  if (params.defaultTarget !== undefined) {
    nextDefault = normalizeRouteTarget(params.defaultTarget);
    validateReferencedConfig(nextDefault, 'Global default route');
  }

  const nextOverrides: Partial<Record<AITaskRouteKey, AIModelRouteTarget>> = {
    ...current.taskOverrides,
  };
  if (params.taskOverrides) {
    for (const [key, rawTarget] of Object.entries(params.taskOverrides)) {
      if (!isValidTaskRouteKey(key)) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message: `Unknown AI task "${key}".`,
        });
      }
      if (rawTarget === null) {
        delete nextOverrides[key];
      } else {
        const norm = normalizeRouteTarget(rawTarget);
        if (!norm) {
          delete nextOverrides[key];
        } else {
          validateReferencedConfig(norm, `Task override "${key}"`);
          nextOverrides[key] = norm;
        }
      }
    }
  }

  let nextFallback = current.fallbackChain ?? createDefaultFallbackChainConfig();
  if (params.fallbackChain !== undefined) {
    if (params.fallbackChain === null) {
      nextFallback = createDefaultFallbackChainConfig();
    } else {
      const merged = normalizeFallbackChainConfig({
        ...nextFallback,
        ...params.fallbackChain,
      });
      if (params.fallbackChain.enabled === true && !merged.consentAcknowledged) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message:
            'Explicit user consent (`consentAcknowledged: true`) is required before enabling fallback chains.',
        });
      }
      for (const fbTarget of merged.targets) {
        validateReferencedConfig(fbTarget, 'Fallback chain target');
      }
      nextFallback = merged;
    }
  }

  const saved: AIModelRoutingConfig = {
    defaultTarget: nextDefault,
    taskOverrides: nextOverrides,
    fallbackChain: nextFallback,
    updatedAt: new Date().toISOString(),
  };
  return repo.saveRouting(params.userId, saved);
}

export async function resetUserAIModelTaskOverrideAsync(
  userId: string,
  task: AITaskRouteKey,
  opts?: ProviderRepoOptions
): Promise<AIModelRoutingConfig> {
  return updateUserAIModelRoutingAsync({
    userId,
    taskOverrides: { [task]: null },
    repository: opts?.repository,
    env: opts?.env,
  });
}

export async function resolveFallbackConfigsForTaskAsync(params: {
  userId?: string;
  primary: ResolvedProviderConfig;
  task?: AITaskRouteKey | null;
  repository?: AIProviderRepository;
  env?: NodeJS.ProcessEnv;
}): Promise<{
  fallbackChain: AIFallbackChainConfig;
  fallbackConfigs: ResolvedProviderConfig[];
}> {
  const env = params.env ?? process.env;
  const disabled = createDefaultFallbackChainConfig();
  if (!params.userId) {
    return { fallbackChain: disabled, fallbackConfigs: [] };
  }
  const repo = getRepo({ repository: params.repository, env });
  const [configs, rawRouting] = await Promise.all([
    repo.listConfigs(params.userId),
    repo.getRouting(params.userId),
  ]);
  const routing = normalizeRoutingConfig(rawRouting ?? undefined);
  const chain = routing.fallbackChain ?? disabled;
  if (!chain.enabled || !chain.consentAcknowledged || chain.targets.length === 0) {
    return { fallbackChain: chain, fallbackConfigs: [] };
  }
  if (params.primary.fundingSource === 'platform') {
    return { fallbackChain: chain, fallbackConfigs: [] };
  }

  const seenKeys = new Set<string>([
    `${params.primary.configId ?? params.primary.provider}::${params.primary.model}`,
  ]);
  const fallbackConfigs: ResolvedProviderConfig[] = [];

  for (const target of chain.targets) {
    const cfg = configs.find((c) => c.id === target.configId);
    if (!cfg) continue;
    const resolved = decryptStoredConfig(cfg, target.model, env);
    if (
      params.primary.fundingSource &&
      resolved.fundingSource &&
      resolved.fundingSource !== params.primary.fundingSource
    ) {
      continue;
    }
    const dedupKey = `${resolved.configId ?? resolved.provider}::${resolved.model}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    if (params.task) {
      const caps = getCapabilitiesForProvider(resolved.provider, resolved.model);
      const compat = validateModelForTask({
        task: params.task,
        provider: resolved.provider,
        model: resolved.model,
        capabilities: caps,
      });
      if (!compat.compatible) continue;
    }

    fallbackConfigs.push(resolved);
  }

  return { fallbackChain: chain, fallbackConfigs };
}

export async function resolveProviderConfigForTaskAsync(
  userId?: string,
  task?: AITaskRouteKey | null,
  opts?: ProviderRepoOptions
): Promise<ResolvedProviderConfig | null> {
  const env = opts?.env ?? process.env;
  let resolved: ResolvedProviderConfig | null = null;

  if (userId) {
    const repo = getRepo({ repository: opts?.repository, env });
    const [configs, rawRouting] = await Promise.all([
      repo.listConfigs(userId),
      repo.getRouting(userId),
    ]);
    const routing = normalizeRoutingConfig(rawRouting ?? undefined);

    if (task && routing.taskOverrides[task]) {
      const override = routing.taskOverrides[task]!;
      const cfg = configs.find((c) => c.id === override.configId);
      if (!cfg) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message: `The model override for "${task}" references a deleted or missing provider configuration. Update or reset it in Settings > Model Routing.`,
        });
      }
      resolved = decryptStoredConfig(cfg, override.model, env);
    } else if (routing.defaultTarget) {
      const def = routing.defaultTarget;
      const cfg = configs.find((c) => c.id === def.configId);
      if (!cfg) {
        throw new AIProviderError({
          statusCode: 400,
          code: 'PROVIDER_NOT_CONFIGURED',
          message:
            'Your global default model route references a deleted or missing provider configuration. Update it in Settings > Model Routing.',
        });
      }
      resolved = decryptStoredConfig(cfg, def.model, env);
    } else {
      const active = configs.find((c) => c.isActive);
      if (active) {
        resolved = decryptStoredConfig(active, undefined, env);
      }
    }
  }

  if (!resolved) {
    const serverGeminiKey = env.GEMINI_API_KEY?.trim();
    if (serverGeminiKey && serverGeminiKey !== 'MY_GEMINI_API_KEY') {
      resolved = {
        provider: 'gemini',
        model: getModelForRole('diagnostic'),
        apiKey: serverGeminiKey,
        label: 'Server Gemini (Default)',
        fundingSource: 'platform',
      };
    }
  }

  if (resolved && task) {
    const caps = getCapabilitiesForProvider(resolved.provider, resolved.model);
    const compat = validateModelForTask({
      task,
      provider: resolved.provider,
      model: resolved.model,
      capabilities: caps,
    });
    if (!compat.compatible) {
      throw new AIProviderError({
        statusCode: 400,
        code: 'UNSUPPORTED_CAPABILITY',
        provider: resolved.provider,
        retryable: false,
        message: `${compat.errors.join(' ')} Select a compatible model in Settings > Model Routing.`,
      });
    }
  }

  return resolved;
}

export async function buildUserAIModelRoutingOverviewAsync(
  userId: string,
  recentUsageRecords: readonly AIUsageRecord[] = [],
  opts?: ProviderRepoOptions
): Promise<AIModelRoutingOverviewResponse> {
  const env = opts?.env ?? process.env;
  const repo = getRepo({ repository: opts?.repository, env });
  const [configs, rawRouting] = await Promise.all([
    repo.listConfigs(userId),
    repo.getRouting(userId),
  ]);
  const routing = normalizeRoutingConfig(rawRouting ?? undefined);
  const activeConfig = configs.find((c) => c.isActive) ?? null;
  const serverGeminiAvailable = Boolean(
    env.GEMINI_API_KEY?.trim() && env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );

  const latestByTask = new Map<string, AIUsageRecord>();
  for (const rec of recentUsageRecords) {
    if (!latestByTask.has(rec.taskType)) {
      latestByTask.set(rec.taskType, rec);
    }
  }

  const effectiveRoutes: AIEffectiveTaskRoute[] = AI_TASK_CATALOG.map((meta) => {
    let source: AIRouteResolutionSource = 'unconfigured';
    let configId: string | null = null;
    let configLabel: string | null = null;
    let provider: AIProviderType | null = null;
    let model: string | null = null;
    let missingReferenceError: string | null = null;

    const override = routing.taskOverrides[meta.key];
    if (override) {
      source = 'task_override';
      const cfg = configs.find((c) => c.id === override.configId);
      if (cfg) {
        configId = cfg.id;
        configLabel = cfg.label;
        provider = cfg.provider;
        model = override.model?.trim() || cfg.model;
      } else {
        configId = override.configId;
        missingReferenceError = `Task override references missing provider config "${override.configId}". Reset or re-select a provider.`;
      }
    } else if (routing.defaultTarget) {
      source = 'global_default';
      const cfg = configs.find((c) => c.id === routing.defaultTarget!.configId);
      if (cfg) {
        configId = cfg.id;
        configLabel = cfg.label;
        provider = cfg.provider;
        model = routing.defaultTarget.model?.trim() || cfg.model;
      } else {
        configId = routing.defaultTarget.configId;
        missingReferenceError = `Global default references missing provider config "${routing.defaultTarget.configId}". Update your default route.`;
      }
    } else if (activeConfig) {
      source = 'active_provider';
      configId = activeConfig.id;
      configLabel = activeConfig.label;
      provider = activeConfig.provider;
      model = activeConfig.model;
    } else if (serverGeminiAvailable) {
      source = 'server_fallback';
      configLabel = 'Server Gemini (Default)';
      provider = 'gemini';
      model = getModelForRole('diagnostic');
    }

    const capabilities =
      provider && model ? getCapabilitiesForProvider(provider, model) : null;

    const compatibility = missingReferenceError
      ? { compatible: false, errors: [missingReferenceError], warnings: [] }
      : provider && model && capabilities
        ? validateModelForTask({
            task: meta.key,
            provider,
            model,
            capabilities,
          })
        : {
            compatible: false,
            errors: ['No AI provider configured for this task.'],
            warnings: [],
          };

    const latest = latestByTask.get(meta.key);
    return {
      task: meta.key,
      source,
      configId,
      configLabel,
      provider,
      model,
      capabilities,
      compatibility,
      lastHandledBy: latest
        ? {
            provider: latest.provider,
            model: latest.model,
            status: latest.status,
            createdAt: latest.createdAt,
          }
        : null,
    };
  });

  return {
    tasks: [...AI_TASK_CATALOG],
    routing,
    effectiveRoutes,
  };
}
