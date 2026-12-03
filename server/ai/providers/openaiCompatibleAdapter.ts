import type { AIProviderCapabilities } from '../../../shared/types';
import { validateCustomEndpointUrl, type DnsLookupAllFn } from './errors';
import { OpenAIProviderAdapter } from './openaiAdapter';

export const OPENAI_COMPATIBLE_CAPABILITIES: AIProviderCapabilities = {
  structuredOutputs: true,
  toolCalling: true,
  streaming: false,
  imageInputs: false,
  webSearchGrounding: false,
  reasoningControl: false,
};

export class OpenAICompatibleProviderAdapter extends OpenAIProviderAdapter {
  constructor(params: {
    apiKey?: string;
    model: string;
    baseUrl: string;
    capabilities?: Partial<AIProviderCapabilities>;
    fetchImpl?: typeof fetch;
    dnsLookup?: DnsLookupAllFn;
    env?: NodeJS.ProcessEnv;
  }) {
    const validatedUrl = validateCustomEndpointUrl(params.baseUrl, params.env);
    super({
      provider: 'openai_compatible',
      apiKey: params.apiKey,
      model: params.model,
      baseUrl: validatedUrl,
      requireApiKey: false,
      capabilities: {
        ...OPENAI_COMPATIBLE_CAPABILITIES,
        ...(params.capabilities ?? {}),
      },
      fetchImpl: params.fetchImpl,
      dnsLookup: params.dnsLookup,
      env: params.env,
    });
  }
}
