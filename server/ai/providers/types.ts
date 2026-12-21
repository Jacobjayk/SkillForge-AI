import type {
  AIConnectionTestResult,
  AIProviderCapabilities,
  AIProviderType,
} from '../../../shared/types';

export interface AIMessagePart {
  type: 'text' | 'image_url';
  text?: string;
  imageUrl?: string;
  mimeType?: string;
}

export interface AIMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | AIMessagePart[];
}

export interface AIToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AIToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface AIRequest {
  model?: string;
  systemInstruction?: string;
  prompt?: string;
  messages?: AIMessage[];
  jsonMode?: boolean;
  jsonSchema?: Record<string, unknown>;
  tools?: AIToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  thinkingLevel?: 'low' | 'medium' | 'high';
  enableWebSearch?: boolean;
  requireImageInputs?: boolean;
  requireStreaming?: boolean;
  timeoutMs?: number;
}

export interface AIResponse {
  text: string;
  provider: AIProviderType;
  model: string;
  actualFundingSource?: 'platform' | 'byok';
  toolCalls?: AIToolCall[];
  citations?: { title: string; uri: string }[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    providerReportedCostUsd?: number;
  };
  fallbackMeta?: {
    requestedProvider: AIProviderType;
    requestedModel: string;
    fallbackUsed: boolean;
    fallbackReason: string | null;
    attemptNumber: number;
    ambiguousOutcome?: boolean;
  };
}

export interface ResolvedProviderConfig {
  provider: AIProviderType;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  label?: string;
  configId?: string;
  fundingSource?: 'platform' | 'byok';
}

export interface AIProviderAdapter {
  readonly provider: AIProviderType;
  readonly model: string;
  readonly baseUrl?: string;
  getCapabilities(model?: string): AIProviderCapabilities;
  generate(request: AIRequest): Promise<AIResponse>;
  testConnection(): Promise<AIConnectionTestResult>;
}
