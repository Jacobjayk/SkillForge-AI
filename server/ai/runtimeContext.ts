import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  AIUsageFundingSource,
  AIUsageRecord,
  AIUsageTaskType,
} from '../../shared/types';
import type { AIProviderError } from './providers/errors';
import type { AIProviderAdapter } from './providers/types';

export type UsageRecordInput = Omit<AIUsageRecord, 'id' | 'userId' | 'createdAt'>;

export type AIUsagePriority = 'interactive' | 'background';

export interface ActiveAIUsageHooks {
  taskType: AIUsageTaskType;
  fundingSource?: AIUsageFundingSource;
  priority?: AIUsagePriority;
  acquireGuardrail: () => Promise<() => void | Promise<void>>;
  recordUsage: (entry: UsageRecordInput) => Promise<void>;
}

interface ActiveAIContext {
  adapter?: AIProviderAdapter;
  error?: AIProviderError;
  userId?: string;
  usageHooks?: ActiveAIUsageHooks;
}

const aiContextStorage = new AsyncLocalStorage<ActiveAIContext>();

export function runWithActiveAIProvider<T>(
  adapter: AIProviderAdapter,
  fn: () => T,
  userId?: string,
  usageHooks?: ActiveAIUsageHooks
): T {
  return aiContextStorage.run({ adapter, userId, usageHooks }, fn);
}

/**
 * Binds a per-request provider resolution failure into AsyncLocalStorage so
 * non-AI routes (e.g. Settings) still succeed while AI routes fail explicitly
 * with the user's configuration error instead of silently falling back to a
 * central server API key.
 */
export function runWithActiveAIError<T>(
  error: AIProviderError,
  fn: () => T,
  userId?: string,
  usageHooks?: ActiveAIUsageHooks
): T {
  return aiContextStorage.run({ error, userId, usageHooks }, fn);
}

export function runWithActiveUsageHooks<T>(
  usageHooks: ActiveAIUsageHooks,
  fn: () => T,
  userId?: string
): T {
  return aiContextStorage.run({ userId, usageHooks }, fn);
}

export function getActiveAIProvider(): AIProviderAdapter | undefined {
  return aiContextStorage.getStore()?.adapter;
}

export function getActiveAIError(): AIProviderError | undefined {
  return aiContextStorage.getStore()?.error;
}

export function getActiveAIUsageHooks(): ActiveAIUsageHooks | undefined {
  return aiContextStorage.getStore()?.usageHooks;
}

export function getActiveAIContext(): ActiveAIContext | undefined {
  return aiContextStorage.getStore();
}
