import { z } from 'zod';

export const healthSchema = z.strictObject({ status: z.enum(['ok', 'not_ready']) });
export type Health = z.infer<typeof healthSchema>;
export const problemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  detail: z.string(),
  requestId: z.string(),
  errors: z.array(z.object({ path: z.string(), code: z.string(), message: z.string() })).optional(),
});
// An isolated infrastructure queue: never accepts business workflow jobs.
export const FOUNDATION_QUEUE = 'foundation';
export const infrastructureJobSchema = z.strictObject({
  schemaVersion: z.literal(1),
  correlationId: z.uuid(),
});
export type InfrastructureJob = z.infer<typeof infrastructureJobSchema>;

export const roleSchema = z.enum(['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER']);
export type Role = z.infer<typeof roleSchema>;
export const loginSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(1).max(1024),
});
export const createProductSchema = z.strictObject({
  sku: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).default(''),
  unit: z.string().trim().min(1).max(50),
  unitPrice: z.string().regex(/^(0|[1-9]\d{0,14})(\.\d{1,4})?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export const approvalDecisionSchema = z.strictObject({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().min(1).max(2000),
});
export const tenantProbeJobSchema = z.strictObject({ eventId: z.uuid() });
