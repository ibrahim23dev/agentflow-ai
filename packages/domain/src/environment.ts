import {
  createOpenAIClient,
  OpenAIProvider,
  DeterministicMockProvider,
  limitsSchema,
} from '@agentflow/ai';
import type { RuntimeOptions } from './types.js';
export interface AIEnvironment {
  AI_PROVIDER: 'mock' | 'openai';
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  AI_TOKEN_BUDGET: number;
  AI_MAX_OUTPUT_TOKENS: number;
  AI_MAX_TOOL_CALLS: number;
  AI_MAX_TOOL_CALLS_PER_AGENT: number;
  AI_MAX_TURNS_PER_AGENT: number;
  AI_MAX_DURATION_MS: number;
  AI_MAX_PROVIDER_ATTEMPTS: number;
  AI_RETRY_BASE_MS: number;
  AI_MAX_INPUT_BYTES: number;
  AI_USAGE_CURRENCY: string;
}
export function runtimeOptions(env: AIEnvironment): RuntimeOptions {
  if (env.AI_PROVIDER === 'openai' && (!env.OPENAI_API_KEY || !env.OPENAI_MODEL))
    throw new Error('OpenAI configuration required');
  return {
    provider:
      env.AI_PROVIDER === 'mock'
        ? new DeterministicMockProvider()
        : new OpenAIProvider(createOpenAIClient(env.OPENAI_API_KEY!)),
    model: env.AI_PROVIDER === 'mock' ? 'deterministic-mock-v1' : env.OPENAI_MODEL!,
    usageCurrency: env.AI_USAGE_CURRENCY,
    limits: limitsSchema.parse({
      tokenBudget: env.AI_TOKEN_BUDGET,
      maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
      maxToolCalls: env.AI_MAX_TOOL_CALLS,
      maxToolCallsPerAgent: env.AI_MAX_TOOL_CALLS_PER_AGENT,
      maxTurnsPerAgent: env.AI_MAX_TURNS_PER_AGENT,
      maxDurationMs: env.AI_MAX_DURATION_MS,
      maxProviderAttempts: env.AI_MAX_PROVIDER_ATTEMPTS,
      retryBaseMs: env.AI_RETRY_BASE_MS,
      maxInputBytes: env.AI_MAX_INPUT_BYTES,
    }),
  };
}

export function deliveryOptions(env: {
  JOB_MAX_ATTEMPTS: number;
  JOB_BACKOFF_MS: number;
  JOB_TIMEOUT_MS: number;
  AI_MAX_DURATION_MS: number;
  SANDBOX_EMAIL_ENABLED: boolean;
  MAILPIT_URL: string;
}) {
  return {
    maxAttempts: env.JOB_MAX_ATTEMPTS,
    backoffMs: env.JOB_BACKOFF_MS,
    timeoutMs: env.JOB_TIMEOUT_MS,
    sandboxEnabled: env.SANDBOX_EMAIL_ENABLED,
    mailpitUrl: env.MAILPIT_URL,
  };
}
