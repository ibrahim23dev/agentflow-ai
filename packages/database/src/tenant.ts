import type { DatabaseClient } from './index.js';
import type { Prisma, Role } from './generated/prisma/client.js';

export class TenantAccessError extends Error {
  constructor() {
    super('Resource not found');
  }
}
export class TenantRoleError extends Error {
  constructor() {
    super('Action forbidden');
  }
}
export type TenantContext = Readonly<{
  organizationId: string;
  userId: string;
  membershipId: string;
  role: Role;
  workflowRunId?: string;
}>;
export type TenantTransaction = Pick<
  Prisma.TransactionClient,
  | 'customer'
  | 'lead'
  | 'product'
  | 'quotation'
  | 'quotationItem'
  | 'conversation'
  | 'message'
  | 'agent'
  | 'agentRun'
  | 'agentStep'
  | 'toolCall'
  | 'workflow'
  | 'workflowRun'
  | 'approval'
  | 'auditLog'
  | 'aIUsage'
  | 'promptVersion'
  | 'outboxEvent'
>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TenantDatabase {
  constructor(private readonly client: DatabaseClient) {}
  async withTenant<T>(
    userId: string,
    organizationSelector: string,
    callback: (tx: TenantTransaction, context: TenantContext) => Promise<T>,
    roles?: readonly Role[],
  ): Promise<T> {
    if (!uuid.test(userId) || !uuid.test(organizationSelector)) throw new TenantAccessError();
    return this.client.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true), set_config('app.organization_id', '', true), set_config('app.execution_lookup', 'off', true)`;
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { disabledAt: true, deletedAt: true },
        });
        const member = await tx.membership.findUnique({
          where: { organizationId_userId: { organizationId: organizationSelector, userId } },
        });
        const organization = await tx.organization.findUnique({
          where: { id: organizationSelector },
          select: { deletedAt: true },
        });
        if (
          !user ||
          user.disabledAt ||
          user.deletedAt ||
          !member?.active ||
          !organization ||
          organization.deletedAt
        )
          throw new TenantAccessError();
        if (roles && !roles.includes(member.role)) throw new TenantRoleError();
        await tx.$executeRaw`SELECT set_config('app.organization_id', ${member.organizationId}, true)`;
        return callback(
          tx,
          Object.freeze({
            organizationId: member.organizationId,
            userId,
            membershipId: member.id,
            role: member.role,
          }),
        );
      },
      { timeout: 10000, maxWait: 3000 },
    );
  }
  async withJob<T>(
    eventId: string,
    callback: (tx: TenantTransaction, context: TenantContext) => Promise<T>,
  ): Promise<T> {
    if (!uuid.test(eventId)) throw new TenantAccessError();
    const [route] = await this.client.$queryRaw<
      { organizationId: string; userId: string; workflowRunId: string }[]
    >`SELECT * FROM public.af_resolve_job(${eventId}::uuid)`;
    if (!route) throw new TenantAccessError();
    return this.withTenant(
      route.userId,
      route.organizationId,
      async (tx, actor) => {
        const event = await tx.outboxEvent.findUnique({ where: { id: eventId } });
        const run = await tx.workflowRun.findUnique({ where: { id: route.workflowRunId } });
        if (
          !event ||
          !run ||
          event.workflowRunId !== run.id ||
          event.aggregateId !== run.id ||
          event.schemaVersion !== 1 ||
          run.initiatedByMembershipId !== actor.membershipId ||
          !['workflow.execute.v1', 'sandbox.email.v1', 'followup.reminder.v1'].includes(event.type)
        )
          throw new TenantAccessError();
        return callback(tx, Object.freeze({ ...actor, workflowRunId: run.id }));
      },
      ['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR'],
    );
  }
  async withExecution<T>(
    eventId: string,
    callback: (tx: TenantTransaction, context: TenantContext) => Promise<T>,
  ): Promise<T> {
    if (!uuid.test(eventId)) throw new TenantAccessError();
    const rows = await this.client.$queryRaw<
      { organizationId: string; userId: string; membershipId: string; workflowRunId: string }[]
    >`SELECT * FROM public.af_resolve_execution(${eventId}::uuid)`;
    const route = rows[0];
    if (!route) throw new TenantAccessError();
    return this.withTenant(
      route.userId,
      route.organizationId,
      async (tx, context) => {
        const event = await tx.outboxEvent.findUnique({
          where: { organizationId_id: { organizationId: context.organizationId, id: eventId } },
        });
        const run = await tx.workflowRun.findUnique({
          where: {
            organizationId_id: { organizationId: context.organizationId, id: route.workflowRunId },
          },
        });
        if (
          !event ||
          !run ||
          !['QUEUED', 'RUNNING'].includes(run.status) ||
          event.type !== 'workflow.execute.v1' ||
          event.schemaVersion !== 1 ||
          event.aggregateId !== run.id ||
          event.aggregateVersion !== run.version ||
          event.workflowRunId !== run.id ||
          run.initiatedByMembershipId !== context.membershipId
        )
          throw new TenantAccessError();
        return callback(tx, Object.freeze({ ...context, workflowRunId: run.id }));
      },
      ['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR'],
    );
  }
  async withToolExecution<T>(
    eventId: string,
    toolCallId: string,
    allowedTools: readonly string[],
    callback: (tx: TenantTransaction, context: TenantContext) => Promise<T>,
  ): Promise<T> {
    if (!uuid.test(toolCallId)) throw new TenantAccessError();
    return this.withExecution(eventId, async (tx, context) => {
      const call = await tx.toolCall.findUnique({
        where: { organizationId_id: { organizationId: context.organizationId, id: toolCallId } },
        include: { agentStep: { include: { agentRun: true } } },
      });
      if (
        !call ||
        call.agentStep.agentRun.workflowRunId !== context.workflowRunId ||
        !allowedTools.includes(call.name) ||
        !['QUEUED', 'RUNNING'].includes(call.status)
      )
        throw new TenantAccessError();
      return callback(tx, context);
    });
  }
}
