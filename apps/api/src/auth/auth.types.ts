import type { CorrelatedRequest } from '../common/correlation.js';
export type Principal = Readonly<{ userId: string; sessionId: string }>;
export interface AuthenticatedRequest extends CorrelatedRequest {
  principal?: Principal;
}
