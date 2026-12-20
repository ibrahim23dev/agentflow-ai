import type {
  AIProvider,
  RuntimeConfig,
  AgentKind,
  Handoffs,
  Intake,
  ExecutionLimits,
} from '@agentflow/ai';
import type { TenantContext, TenantTransaction } from '@agentflow/database';
export class RuntimeError extends Error {
  constructor(
    readonly code: string,
    readonly needsInput = false,
  ) {
    super(code);
  }
}
export type Tx = TenantTransaction;
export interface RuntimeOptions {
  provider: AIProvider;
  model: string;
  limits: ExecutionLimits;
  usageCurrency: string;
  log?: (event: { runId: string; stage: string; code: string }) => void;
}
export interface Lease {
  runId: string;
  eventId: string;
  actor: TenantContext;
  owner: string;
  fence: number;
  version: number;
  stage: AgentKind;
  startedAt: number;
  config: RuntimeConfig;
  input: Omit<Intake, 'workflowId'>;
  handoffs: Handoffs;
  conversationId: string;
}
export const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as import('@agentflow/database').Prisma.InputJsonValue;
