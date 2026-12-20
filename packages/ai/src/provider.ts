import OpenAI from 'openai';
import { zodResponsesFunction, zodTextFormat } from 'openai/helpers/zod';
import type { ResponseInputItem } from 'openai/resources/responses/responses';
import { allowlists, resultSchemas, toolInputs, type AgentKind, type Handoffs } from './schemas.js';

export interface ToolProposal {
  id: string;
  name: string;
  input: unknown;
}
export interface ToolResult {
  id: string;
  name: string;
  result: unknown;
}
export interface ProviderRequest {
  agent: AgentKind;
  model: string;
  system: string;
  data: {
    text: string;
    senderEmail: string;
    untrustedContent: { kind: 'upload' | 'document'; text: string }[];
    handoffs: Handoffs;
  };
  results: ToolResult[];
  state?: unknown;
  maxOutputTokens: number;
  signal: AbortSignal;
}
export interface ProviderTurn {
  calls: ToolProposal[];
  output: unknown | null;
  usage: { inputTokens: number; outputTokens: number };
  responseId: string;
  state?: unknown;
}
export interface AIProvider {
  readonly name: 'openai' | 'mock';
  respond(request: ProviderRequest): Promise<ProviderTurn>;
}
export class ProviderError extends Error {
  constructor(
    readonly code: string,
    readonly transient = false,
    readonly retryAfterMs = 0,
  ) {
    super(code);
  }
}
export function createOpenAIClient(apiKey: string): OpenAI {
  if (!apiKey.trim()) throw new Error('OpenAI API key is required when enabling AI');
  return new OpenAI({ apiKey, timeout: 60000, maxRetries: 0 });
}
export class OpenAIProvider implements AIProvider {
  readonly name = 'openai' as const;
  constructor(private readonly client: OpenAI) {}
  async respond(request: ProviderRequest): Promise<ProviderTurn> {
    const prior = (request.state ?? []) as ResponseInputItem[];
    const input: ResponseInputItem[] = prior.length
      ? [
          ...prior,
          ...request.results.map((r): ResponseInputItem => ({
            type: 'function_call_output',
            call_id: r.id,
            output: JSON.stringify(r.result),
          })),
        ]
      : [{ role: 'user', content: JSON.stringify({ untrustedData: request.data }) }];
    try {
      const response = await this.client.responses.parse(
        {
          model: request.model,
          instructions: request.system,
          input,
          store: false,
          tools: allowlists[request.agent].map((name) =>
            zodResponsesFunction({
              name,
              parameters: toolInputs[name],
              description: `Tenant-scoped ${name}; server permissions and validation are authoritative.`,
            }),
          ),
          parallel_tool_calls: false,
          max_output_tokens: request.maxOutputTokens,
          text: {
            format: zodTextFormat(
              resultSchemas[request.agent],
              `${request.agent.toLowerCase()}_handoff`,
            ),
          },
        },
        { signal: request.signal },
      );
      if (response.status !== 'completed') throw new ProviderError('PROVIDER_INCOMPLETE');
      if (
        response.output.some(
          (item) => item.type === 'message' && item.content.some((part) => part.type === 'refusal'),
        )
      )
        throw new ProviderError('PROVIDER_REFUSAL');
      if (!response.usage) throw new ProviderError('PROVIDER_USAGE_UNAVAILABLE');
      const calls = response.output.flatMap((item) =>
        item.type === 'function_call'
          ? [{ id: item.call_id, name: item.name, input: JSON.parse(item.arguments) as unknown }]
          : [],
      );
      // Opaque Responses protocol items remain in memory only. No raw output/reasoning is persisted.
      return {
        calls,
        output: response.output_parsed,
        usage: {
          inputTokens: response.usage.input_tokens,
          outputTokens: response.usage.output_tokens,
        },
        responseId: response.id,
        state: [...input, ...response.output],
      };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (request.signal.aborted) throw new ProviderError('EXECUTION_TIMEOUT');
      if (error instanceof OpenAI.APIConnectionError)
        throw new ProviderError('PROVIDER_CONNECTION_FAILED', true);
      if (error instanceof OpenAI.APIError) {
        const retry = error.headers?.get('retry-after');
        return Promise.reject(
          new ProviderError(
            'PROVIDER_REQUEST_FAILED',
            [408, 409, 429, 500, 502, 503, 504].includes(error.status ?? 0),
            retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : 0,
          ),
        );
      }
      throw new ProviderError('PROVIDER_INVALID_RESPONSE');
    }
  }
}
