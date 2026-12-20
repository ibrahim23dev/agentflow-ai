import { z } from 'zod';

export const agentKinds = [
  'ORCHESTRATOR',
  'SALES',
  'CRM',
  'QUOTATION',
  'VERIFICATION',
  'COMMUNICATION',
] as const;
export const agentKindSchema = z.enum(agentKinds);
export type AgentKind = z.infer<typeof agentKindSchema>;
const quantity = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})(\.\d{1,6})?$/)
  .refine((v) => Number(v) > 0);
const missing = z.array(z.string().max(200)).max(20);
const decision = z.string().max(300);
export const requestedItemSchema = z.strictObject({
  query: z.string().min(1).max(100),
  quantity,
  productId: z.uuid().nullable(),
});
export const resultSchemas = {
  ORCHESTRATOR: z.strictObject({
    agent: z.literal('ORCHESTRATOR'),
    classification: z.enum(['SALES_REQUEST', 'OTHER']),
    selectedAgents: z.array(agentKindSchema).max(5),
    decision,
    missingInformation: missing,
  }),
  SALES: z.strictObject({
    agent: z.literal('SALES'),
    items: z.array(requestedItemSchema).max(20),
    decision,
    missingInformation: missing,
  }),
  CRM: z.strictObject({
    agent: z.literal('CRM'),
    customerId: z.uuid().nullable(),
    leadId: z.uuid().nullable(),
    customerProposal: z.strictObject({ name: z.string().max(200), email: z.email() }).nullable(),
    decision,
    missingInformation: missing,
  }),
  QUOTATION: z.strictObject({
    agent: z.literal('QUOTATION'),
    quotationId: z.uuid().nullable(),
    decision,
    missingInformation: missing,
  }),
  VERIFICATION: z.strictObject({
    agent: z.literal('VERIFICATION'),
    readyForApproval: z.boolean(),
    approvalId: z.uuid().nullable(),
    findings: z
      .array(
        z.strictObject({
          severity: z.enum(['INFO', 'ERROR']),
          code: z.string().max(60),
          message: z.string().max(200),
        }),
      )
      .max(20),
    decision,
    missingInformation: missing,
  }),
  COMMUNICATION: z.strictObject({
    agent: z.literal('COMMUNICATION'),
    draftId: z.uuid().nullable(),
    decision,
    missingInformation: missing,
  }),
} as const;
export type Handoff = { [K in AgentKind]: z.infer<(typeof resultSchemas)[K]> }[AgentKind];
export const handoffsSchema = z.object({
  ORCHESTRATOR: resultSchemas.ORCHESTRATOR.optional(),
  SALES: resultSchemas.SALES.optional(),
  CRM: resultSchemas.CRM.optional(),
  QUOTATION: resultSchemas.QUOTATION.optional(),
  VERIFICATION: resultSchemas.VERIFICATION.optional(),
  COMMUNICATION: resultSchemas.COMMUNICATION.optional(),
});
export type Handoffs = z.infer<typeof handoffsSchema>;
export const toolInputs = {
  searchProducts: z.strictObject({ query: z.string().min(1).max(100) }),
  checkInventory: z.strictObject({ productId: z.uuid(), quantity }),
  findCustomer: z.strictObject({ email: z.email().max(254) }),
  createLead: z.strictObject({
    customerId: z.uuid().nullable(),
    summary: z.string().min(1).max(1000),
  }),
  calculateQuotation: z.strictObject({
    items: z
      .array(z.strictObject({ productId: z.uuid(), quantity }))
      .min(1)
      .max(20),
  }),
  createDraftQuotation: z.strictObject({ calculationId: z.uuid() }),
  requestHumanApproval: z.strictObject({ quotationId: z.uuid() }),
  draftEmail: z.strictObject({
    quotationId: z.uuid(),
    tone: z.literal('PROFESSIONAL'),
    closing: z.enum(['THANK_YOU', 'REGARDS']),
  }),
} as const;
export type ToolName = keyof typeof toolInputs;
export const toolOutputs = {
  searchProducts: z.strictObject({
    products: z
      .array(
        z.strictObject({
          id: z.uuid(),
          sku: z.string().max(100),
          name: z.string().max(200),
          unit: z.string().max(50),
        }),
      )
      .max(10),
  }),
  checkInventory: z.strictObject({
    productId: z.uuid(),
    status: z.enum(['AVAILABLE', 'INSUFFICIENT', 'UNKNOWN']),
    availableQuantity: z.string().nullable(),
  }),
  findCustomer: z.strictObject({
    customerId: z.uuid().nullable(),
    name: z.string().max(200).nullable(),
  }),
  createLead: z.strictObject({ leadId: z.uuid(), customerId: z.uuid().nullable() }),
  calculateQuotation: z.strictObject({
    calculationId: z.uuid(),
    currency: z.string().length(3),
    total: z.string(),
  }),
  createDraftQuotation: z.strictObject({ quotationId: z.uuid() }),
  requestHumanApproval: z.strictObject({ approvalId: z.uuid() }),
  draftEmail: z.strictObject({ draftId: z.uuid() }),
} as const;
export const allowlists: Record<AgentKind, readonly ToolName[]> = {
  ORCHESTRATOR: [],
  SALES: ['searchProducts', 'checkInventory'],
  CRM: ['findCustomer', 'createLead'],
  QUOTATION: ['calculateQuotation', 'createDraftQuotation'],
  VERIFICATION: ['requestHumanApproval'],
  COMMUNICATION: ['draftEmail'],
};
export const pricingPolicySchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  roundingScale: z.number().int().min(0).max(4),
  roundingMode: z.enum(['HALF_UP', 'HALF_EVEN']),
  requireKnownInventory: z.boolean(),
});
export type PricingPolicy = z.infer<typeof pricingPolicySchema>;
export const limitsSchema = z.strictObject({
  maxToolCalls: z.number().int().min(1).max(100),
  maxToolCallsPerAgent: z.number().int().min(1).max(20),
  maxTurnsPerAgent: z.number().int().min(1).max(20),
  maxDurationMs: z.number().int().min(50).max(600000),
  tokenBudget: z.number().int().min(100).max(2000000),
  maxOutputTokens: z.number().int().min(64).max(8192),
  maxProviderAttempts: z.number().int().min(1).max(5),
  retryBaseMs: z.number().int().min(0).max(10000),
  maxInputBytes: z.number().int().min(1024).max(100000),
});
export type ExecutionLimits = z.infer<typeof limitsSchema>;
export const defaultLimits: ExecutionLimits = {
  maxToolCalls: 32,
  maxToolCallsPerAgent: 8,
  maxTurnsPerAgent: 10,
  maxDurationMs: 120000,
  tokenBudget: 250000,
  maxOutputTokens: 1024,
  maxProviderAttempts: 3,
  retryBaseMs: 200,
  maxInputBytes: 30000,
};
export const runtimeConfigSchema = z.strictObject({
  provider: z.enum(['mock', 'openai']),
  model: z.string().min(1).max(100),
  limits: limitsSchema,
  usageCurrency: z.string().regex(/^[A-Z]{3}$/),
  pricing: pricingPolicySchema,
  promptVersion: z.number().int().positive(),
});
export type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;
export const intakeSchema = z.strictObject({
  workflowId: z.uuid(),
  text: z.string().min(1).max(20000),
  senderEmail: z.email().max(254),
  untrustedContent: z
    .array(z.strictObject({ kind: z.enum(['upload', 'document']), text: z.string().max(10000) }))
    .max(3)
    .default([]),
});
export type Intake = z.infer<typeof intakeSchema>;
export const persistedInputSchema = intakeSchema.omit({ workflowId: true });
