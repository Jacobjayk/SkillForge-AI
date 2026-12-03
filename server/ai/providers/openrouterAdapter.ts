import type { AIProviderCapabilities } from '../../../shared/types';
import { OpenAIProviderAdapter } from './openaiAdapter';

export const OPENROUTER_DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1';

export const OPENROUTER_CAPABILITIES: AIProviderCapabilities = {
  structuredOutputs: true,
  toolCalling: true,
  streaming: false,
  imageInputs: true,
  webSearchGrounding: false,
  reasoningControl: false,
};

export class OpenRouterProviderAdapter extends OpenAIProviderAdapter {
  constructor(params: {
    apiKey: string;
    model: string;
    baseUrl?: string;
    appUrl?: string;
    fetchImpl?: typeof fetch;
    dnsLookup?: import('./errors').DnsLookupAllFn;
    env?: NodeJS.ProcessEnv;
  }) {
    super({
      provider: 'openrouter',
      apiKey: params.apiKey,
      model: params.model,
      baseUrl: params.baseUrl || OPENROUTER_DEFAULT_BASE_URL,
      requireApiKey: true,
      extraHeaders: {
        'HTTP-Referer': params.appUrl || process.env.APP_URL || 'https://skillforge.ai',
        'X-Title': 'SkillForge AI',
      },
      capabilities: OPENROUTER_CAPABILITIES,
      fetchImpl: params.fetchImpl,
      dnsLookup: params.dnsLookup,
      env: params.env,
    });
  }
}
