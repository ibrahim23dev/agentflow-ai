import type { AgentKind } from '@agentflow/ai';
export const stageTransitions = {
  ORCHESTRATOR: { stage: 'SALES', status: 'QUEUED' },
  SALES: { stage: 'CRM', status: 'QUEUED' },
  CRM: { stage: 'QUOTATION', status: 'QUEUED' },
  QUOTATION: { stage: 'VERIFICATION', status: 'QUEUED' },
  VERIFICATION: { stage: 'VERIFICATION', status: 'WAITING_APPROVAL' },
  COMMUNICATION: { stage: 'COMMUNICATION', status: 'COMPLETED' },
} as const;
export function handoffTransition(
  stage: AgentKind,
  missing: boolean,
): { stage: AgentKind; status: 'QUEUED' | 'NEEDS_INPUT' | 'WAITING_APPROVAL' | 'COMPLETED' } {
  return missing ? { stage, status: 'NEEDS_INPUT' } : stageTransitions[stage];
}
