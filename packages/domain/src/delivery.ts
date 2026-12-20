import { randomUUID, createHash } from 'node:crypto';
import { z } from 'zod';
import {
  TenantDatabase,
  TenantAccessError,
  type DatabaseClient,
  type TenantContext,
} from '@agentflow/database';
import { AutomationRuntime } from './runtime.js';
import { RuntimeError, json, type Tx } from './types.js';
export const workflowQueues = [
  'inbound-requests',
  'agent-execution',
  'quotation-processing',
  'notifications',
  'follow-ups',
] as const;
export type WorkflowQueue = (typeof workflowQueues)[number];
export const followUpSchema = z.strictObject({ at: z.iso.datetime() });
export const recoverySchema = z.strictObject({
  reason: z.string().trim().min(3).max(300),
  version: z.number().int().positive(),
});
export interface DeliveryOptions {
  maxAttempts: number;
  backoffMs: number;
  timeoutMs: number;
  sandboxEnabled: boolean;
  mailpitUrl: string;
}
const managers = ['OWNER', 'ADMIN', 'MANAGER'] as const;
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function routeQueue(type: string, stage: string): WorkflowQueue {
  if (type === 'sandbox.email.v1') return 'notifications';
  if (type === 'followup.reminder.v1') return 'follow-ups';
  if (type !== 'workflow.execute.v1') throw new RuntimeError('UNSUPPORTED_JOB');
  return stage === 'ORCHESTRATOR'
    ? 'inbound-requests'
    : stage === 'QUOTATION'
      ? 'quotation-processing'
      : 'agent-execution';
}
export class WorkflowDelivery {
  private readonly tenants: TenantDatabase;
  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: AutomationRuntime,
    private readonly options: DeliveryOptions,
  ) {
    this.tenants = new TenantDatabase(database);
  }
  async pending(): Promise<string[]> {
    return (
      await this.database.$queryRaw<{ id: string }[]>`SELECT id FROM public.af_pending_jobs(50)`
    ).map((r) => r.id);
  }
  async route(id: string) {
    return this.tenants.withJob(id, async (tx, actor) => {
      const event = await tx.outboxEvent.findUniqueOrThrow({ where: { id } });
      const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: actor.workflowRunId! } });
      return {
        queue: routeQueue(event.type, run.stage),
        correlationId: run.correlationId,
        deliveryAttempt: event.attempts,
        manualRetries: event.manualRetries,
      };
    });
  }
  async published(id: string) {
    return this.tenants.withJob(id, async (tx) => {
      await tx.outboxEvent.update({ where: { id }, data: { publishedAt: new Date() } });
    });
  }
  async inspect(user: string, org: string, runId: string) {
    return this.tenants.withTenant(user, org, async (tx) => {
      if (!(await tx.workflowRun.findUnique({ where: { id: runId } })))
        throw new TenantAccessError();
      return tx.outboxEvent.findMany({
        where: {
          workflowRunId: runId,
          type: { in: ['workflow.execute.v1', 'sandbox.email.v1', 'followup.reminder.v1'] },
        },
        select: {
          id: true,
          type: true,
          aggregateVersion: true,
          deliveryStatus: true,
          deliveryError: true,
          attempts: true,
          manualRetries: true,
          availableAt: true,
          leaseUntil: true,
          publishedAt: true,
          sendStartedAt: true,
          sandboxReceipt: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
        take: 200,
      });
    });
  }
  async inspectJob(user: string, org: string, id: string) {
    return this.tenants.withTenant(user, org, async (tx) => {
      const event = await tx.outboxEvent.findUnique({
        where: { id },
        select: {
          id: true,
          workflowRunId: true,
          type: true,
          aggregateVersion: true,
          deliveryStatus: true,
          deliveryError: true,
          attempts: true,
          manualRetries: true,
          availableAt: true,
          leaseUntil: true,
          publishedAt: true,
          sendStartedAt: true,
          sandboxReceipt: true,
          createdAt: true,
        },
      });
      if (!event) throw new TenantAccessError();
      return event;
    });
  }
  async enqueue(
    user: string,
    org: string,
    runId: string,
    kind: 'sandbox.email.v1' | 'followup.reminder.v1',
    raw: unknown,
    key: string,
  ) {
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(key)) throw new RuntimeError('IDEMPOTENCY_KEY_REQUIRED');
    const input =
      kind === 'followup.reminder.v1' ? followUpSchema.parse(raw) : z.strictObject({}).parse(raw);
    if (kind === 'sandbox.email.v1' && !this.options.sandboxEnabled)
      throw new RuntimeError('SANDBOX_EMAIL_DISABLED');
    return this.tenants.withTenant(
      user,
      org,
      async (tx, actor) => {
        const run = await tx.workflowRun.findUnique({ where: { id: runId } });
        if (!run?.runtimeConfig) throw new TenantAccessError();
        const unique =
          kind === 'sandbox.email.v1' ? `sandbox:${runId}` : `reminder:${runId}:${key}`;
        const previous = await tx.outboxEvent.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: org, idempotencyKey: unique } },
        });
        if (previous) {
          if ((previous.payload as { inputHash?: string }).inputHash !== digest(input))
            throw new RuntimeError('IDEMPOTENCY_CONFLICT');
          return { id: previous.id };
        }
        if (kind === 'sandbox.email.v1' && run.status !== 'COMPLETED')
          throw new RuntimeError('APPROVED_DRAFT_REQUIRED');
        if (
          kind === 'followup.reminder.v1' &&
          !['WAITING_APPROVAL', 'COMPLETED'].includes(run.status)
        )
          throw new RuntimeError('REMINDER_STATE_INVALID');
        let draftHash: string | undefined;
        if (kind === 'sandbox.email.v1') draftHash = digest(await this.approvedDraft(tx, runId));
        const at = 'at' in input ? new Date(input.at) : new Date();
        if (
          'at' in input &&
          (at.getTime() < Date.now() || at.getTime() > Date.now() + 30 * 86400000)
        )
          throw new RuntimeError('REMINDER_TIME_INVALID');
        const event = await tx.outboxEvent.create({
          data: {
            organizationId: org,
            workflowRunId: runId,
            type: kind,
            aggregateId: runId,
            aggregateVersion: run.version,
            idempotencyKey: unique,
            availableAt: at,
            payload: json({ inputHash: digest(input), draftHash, requestedBy: actor.membershipId }),
          },
        });
        await this.audit(tx, actor, event.id, 'job.requested', { kind });
        return { id: event.id };
      },
      managers,
    );
  }
  async cancel(user: string, org: string, id: string) {
    const event = await this.tenants.withTenant(
      user,
      org,
      async (tx) => tx.outboxEvent.findUnique({ where: { id } }),
      managers,
    );
    if (!event?.workflowRunId) throw new TenantAccessError();
    if (event.type === 'workflow.execute.v1')
      await this.runtime.cancel(user, org, event.workflowRunId);
    await this.tenants.withTenant(
      user,
      org,
      async (tx, actor) => {
        const changed = await tx.outboxEvent.updateMany({
          where: {
            id,
            deliveryStatus: { in: ['PENDING', 'RUNNING', 'CANCELLED'] },
            sendStartedAt: null,
          },
          data: { deliveryStatus: 'CANCELLED', deliveryOwner: null, leaseUntil: null },
        });
        if (!changed.count) throw new RuntimeError('JOB_NOT_CANCELLABLE');
        await this.audit(tx, actor, id, 'job.cancelled', {});
      },
      managers,
    );
  }
  async retry(user: string, org: string, id: string, raw: unknown) {
    const input = recoverySchema.parse(raw);
    return this.tenants.withTenant(
      user,
      org,
      async (tx, actor) => {
        const event = await tx.outboxEvent.findUnique({ where: { id } });
        if (!event?.workflowRunId) throw new TenantAccessError();
        if (event.deliveryStatus !== 'DEAD' || event.sendStartedAt || event.manualRetries >= 3)
          throw new RuntimeError('RETRY_UNSAFE');
        const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: event.workflowRunId } });
        if (run.version !== input.version) throw new RuntimeError('RECOVERY_VERSION_CONFLICT');
        if (event.type === 'workflow.execute.v1') {
          if (run.version !== event.aggregateVersion + (run.status === 'FAILED' ? 1 : 0))
            throw new RuntimeError('STALE_JOB');
          if (run.status === 'FAILED') {
            const config = run.runtimeConfig as {
              limits: { maxDurationMs: number; tokenBudget: number };
            };
            const tools = await tx.toolCall.count({
              where: {
                status: 'COMPLETED',
                agentStep: {
                  agentRun: { workflowRunId: run.id, agent: { key: `automation-${run.stage}` } },
                },
              },
            });
            if (
              ![
                'PROVIDER_REQUEST_FAILED',
                'PROVIDER_CONNECTION_FAILED',
                'EXECUTION_TIMEOUT',
              ].includes(run.lastError ?? '') ||
              tools ||
              run.activeDurationMs >= config.limits.maxDurationMs ||
              run.tokensUsed + run.tokensReserved >= config.limits.tokenBudget
            )
              throw new RuntimeError('RETRY_UNSAFE');
            const changed = await tx.workflowRun.updateMany({
              where: { id: run.id, version: input.version, status: 'FAILED' },
              data: {
                status: 'QUEUED',
                version: { increment: 1 },
                fencingToken: { increment: 1 },
                leaseUntil: null,
                leaseOwner: null,
                activeStartedAt: null,
                lastError: null,
              },
            });
            if (!changed.count) throw new RuntimeError('RECOVERY_VERSION_CONFLICT');
            await tx.agentRun.updateMany({
              where: { workflowRunId: run.id, status: 'RUNNING' },
              data: { status: 'FAILED', finishedAt: new Date() },
            });
            const next = await tx.outboxEvent.create({
              data: {
                organizationId: org,
                workflowRunId: run.id,
                type: event.type,
                aggregateId: run.id,
                aggregateVersion: run.version + 1,
                idempotencyKey: `ai-event:${run.id}:${run.version + 1}`,
                payload: {},
              },
            });
            // Keep the original dead letter; its audit history is never erased.
            await tx.outboxEvent.update({
              where: { id },
              data: { manualRetries: { increment: 1 } },
            });
            await this.audit(tx, actor, id, 'job.recovered', {
              reason: input.reason,
              nextEventId: next.id,
            });
            return { id: next.id };
          }
          if (run.status !== 'QUEUED') throw new RuntimeError('RETRY_UNSAFE');
        }
        const changed = await tx.outboxEvent.updateMany({
          where: {
            id,
            deliveryStatus: 'DEAD',
            manualRetries: event.manualRetries,
            sendStartedAt: null,
          },
          data: {
            deliveryStatus: 'PENDING',
            deliveryError: null,
            attempts: 0,
            manualRetries: { increment: 1 },
            availableAt: new Date(),
            leaseUntil: null,
            deliveryOwner: null,
          },
        });
        if (!changed.count) throw new RuntimeError('RECOVERY_VERSION_CONFLICT');
        await this.audit(tx, actor, id, 'job.retry_requested', { reason: input.reason });
        return { id };
      },
      managers,
    );
  }
  async process(
    id: string,
    queue: WorkflowQueue,
    shutdown?: AbortSignal,
  ): Promise<{ state: string }> {
    const owner = randomUUID();
    let claimed;
    try {
      claimed = await this.tenants.withJob(id, async (tx, actor) => {
        const event = await tx.outboxEvent.findUniqueOrThrow({ where: { id } });
        const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: actor.workflowRunId! } });
        if (['SUCCEEDED', 'DEAD', 'CANCELLED'].includes(event.deliveryStatus)) return null;
        if (event.type === 'workflow.execute.v1' && event.aggregateVersion !== run.version) {
          const dead =
            ['FAILED', 'NEEDS_INPUT'].includes(run.status) &&
            run.version === event.aggregateVersion + 1;
          const changed = await tx.outboxEvent.updateMany({
            where: { id, deliveryStatus: { in: ['PENDING', 'RUNNING'] } },
            data: {
              deliveryStatus: dead
                ? 'DEAD'
                : run.status === 'CANCELLED'
                  ? 'CANCELLED'
                  : 'SUCCEEDED',
              deliveryError: dead ? run.lastError : null,
              deliveryOwner: null,
              leaseUntil: null,
            },
          });
          if (changed.count)
            await this.audit(tx, actor, id, 'job.reconciled', { workflowVersion: run.version });
          return null;
        }
        if (routeQueue(event.type, run.stage) !== queue) throw new RuntimeError('WRONG_QUEUE');
        if ((event.leaseUntil && event.leaseUntil > new Date()) || event.availableAt > new Date())
          return null;
        if (event.deliveryStatus === 'SENDING') {
          await tx.outboxEvent.update({
            where: { id },
            data: {
              deliveryStatus: 'DEAD',
              deliveryError: 'DELIVERY_UNKNOWN',
              deliveryOwner: null,
              leaseUntil: null,
            },
          });
          return null;
        }
        if (event.attempts >= this.options.maxAttempts) {
          await tx.outboxEvent.update({
            where: { id },
            data: { deliveryStatus: 'DEAD', deliveryError: 'ATTEMPTS_EXHAUSTED', leaseUntil: null },
          });
          return null;
        }
        if (
          (event.type === 'workflow.execute.v1' &&
            (event.aggregateVersion !== run.version ||
              !['QUEUED', 'RUNNING'].includes(run.status))) ||
          (event.type !== 'workflow.execute.v1' &&
            ['CANCELLED', 'REJECTED', 'FAILED'].includes(run.status))
        ) {
          await tx.outboxEvent.update({
            where: { id },
            data: { deliveryStatus: 'CANCELLED', leaseUntil: null },
          });
          return null;
        }
        const changed = await tx.outboxEvent.updateMany({
          where: {
            id,
            deliveryStatus: event.deliveryStatus,
            attempts: event.attempts,
            OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
          },
          data: {
            deliveryStatus: 'RUNNING',
            deliveryOwner: owner,
            attempts: { increment: 1 },
            leaseUntil: new Date(
              Date.now() +
                (event.type === 'workflow.execute.v1'
                  ? (run.runtimeConfig as { limits: { maxDurationMs: number } }).limits
                      .maxDurationMs
                  : this.options.timeoutMs) +
                10000,
            ),
          },
        });
        if (!changed.count) return null;
        return { ...event, actor, correlationId: run.correlationId };
      });
    } catch (error) {
      if (error instanceof TenantAccessError) return { state: 'IGNORED' };
      throw error;
    }
    if (!claimed) return { state: 'IGNORED' };
    try {
      if (claimed.type === 'workflow.execute.v1') {
        const result = await this.runtime.process(id, shutdown);
        await this.tenants.withJob(id, async (tx, actor) => {
          const run = await tx.workflowRun.findUniqueOrThrow({
            where: { id: actor.workflowRunId! },
          });
          const dead = run.status === 'FAILED' || run.status === 'NEEDS_INPUT';
          const busy = result.state === 'BUSY_OR_IGNORED';
          await tx.outboxEvent.updateMany({
            where: { id, deliveryOwner: owner, deliveryStatus: 'RUNNING' },
            data: {
              deliveryStatus: dead ? 'DEAD' : busy ? 'PENDING' : 'SUCCEEDED',
              deliveryError: dead ? run.lastError : null,
              deliveryOwner: null,
              leaseUntil: null,
              availableAt: new Date(Date.now() + (busy ? 1000 : 0)),
            },
          });
          if (dead) await this.audit(tx, actor, id, 'job.dead_lettered', { code: run.lastError });
        });
      } else if (claimed.type === 'followup.reminder.v1') {
        await this.tenants.withJob(id, async (tx, actor) => {
          const changed = await tx.outboxEvent.updateMany({
            where: { id, deliveryOwner: owner, deliveryStatus: 'RUNNING' },
            data: { deliveryStatus: 'SUCCEEDED', deliveryOwner: null, leaseUntil: null },
          });
          if (changed.count)
            await this.audit(tx, actor, id, 'followup.ready', { runId: actor.workflowRunId });
        });
      } else {
        if (!this.options.sandboxEnabled) throw new RuntimeError('SANDBOX_EMAIL_DISABLED');
        // Allow only our local capture service. No real SMTP/HTTP delivery endpoint is supported.
        if (
          !['http://127.0.0.1:18025', 'http://localhost:18025', 'http://mailpit:8025'].includes(
            this.options.mailpitUrl,
          )
        )
          throw new RuntimeError('UNSAFE_EMAIL_PROVIDER');
        const draft = await this.tenants.withJob(id, async (tx, actor) => {
          const value = await this.approvedDraft(tx, actor.workflowRunId!);
          if (digest(value) !== (claimed.payload as { draftHash: string }).draftHash)
            throw new RuntimeError('DRAFT_CHANGED');
          const changed = await tx.outboxEvent.updateMany({
            where: { id, deliveryOwner: owner, deliveryStatus: 'RUNNING' },
            data: { deliveryStatus: 'SENDING', sendStartedAt: new Date() },
          });
          if (!changed.count) throw new RuntimeError('DELIVERY_LEASE_LOST');
          await this.audit(tx, actor, id, 'sandbox.send_started', {});
          return value;
        });
        const signal = shutdown
          ? AbortSignal.any([shutdown, AbortSignal.timeout(this.options.timeoutMs)])
          : AbortSignal.timeout(this.options.timeoutMs);
        const response = await fetch(`${this.options.mailpitUrl}/api/v1/send`, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            From: { Email: 'agentflow@agentflow.example', Name: 'AgentFlow sandbox' },
            To: [{ Email: 'sandbox@agentflow.example' }],
            Subject: draft.metadata.subject,
            Text: draft.content,
            Headers: { 'X-AgentFlow-Delivery-Id': id },
          }),
        });
        if (!response.ok) throw new RuntimeError('SANDBOX_DELIVERY_UNKNOWN');
        const receipt = z.object({ ID: z.string().min(1).max(200) }).parse(await response.json());
        await this.tenants.withJob(id, async (tx, actor) => {
          const changed = await tx.outboxEvent.updateMany({
            where: { id, deliveryOwner: owner, deliveryStatus: 'SENDING' },
            data: {
              deliveryStatus: 'SUCCEEDED',
              sandboxReceipt: receipt.ID,
              deliveryOwner: null,
              leaseUntil: null,
            },
          });
          if (changed.count)
            await this.audit(tx, actor, id, 'sandbox.captured', { receipt: receipt.ID });
        });
      }
      return { state: 'PROCESSED' };
    } catch (error) {
      const code = error instanceof RuntimeError ? error.code : 'JOB_DEPENDENCY_FAILURE';
      await this.tenants.withJob(id, async (tx, actor) => {
        const event = await tx.outboxEvent.findUniqueOrThrow({ where: { id } });
        const dead =
          !!event.sendStartedAt ||
          event.attempts >= this.options.maxAttempts ||
          error instanceof RuntimeError;
        await tx.outboxEvent.updateMany({
          where: { id, deliveryOwner: owner, deliveryStatus: { in: ['RUNNING', 'SENDING'] } },
          data: {
            deliveryStatus: dead ? 'DEAD' : 'PENDING',
            deliveryError: event.sendStartedAt ? 'DELIVERY_UNKNOWN' : code,
            deliveryOwner: null,
            leaseUntil: null,
            availableAt: new Date(
              Date.now() +
                this.options.backoffMs *
                  2 ** Math.max(0, event.attempts - 1) *
                  (0.5 + Math.random() * 0.5),
            ),
          },
        });
        await this.audit(tx, actor, id, dead ? 'job.dead_lettered' : 'job.retry_scheduled', {
          code,
        });
      });
      throw new RuntimeError(code);
    }
  }
  private async approvedDraft(tx: Tx, runId: string) {
    const run = await tx.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    const message = await tx.message.findUnique({
      where: {
        organizationId_externalReference: {
          organizationId: run.organizationId,
          externalReference: `ai-draft:${runId}`,
        },
      },
    });
    if (run.status !== 'COMPLETED' || !message) throw new RuntimeError('APPROVED_DRAFT_REQUIRED');
    const metadata = z
      .object({
        kind: z.literal('EMAIL_DRAFT'),
        subject: z.string().max(500),
        quotationId: z.uuid(),
        approvalId: z.uuid(),
        recipient: z.email(),
        sent: z.literal(false),
      })
      .parse(message.metadata);
    const approval = await tx.approval.findFirst({
      where: {
        id: metadata.approvalId,
        workflowRunId: runId,
        quotationId: metadata.quotationId,
        status: 'APPROVED',
      },
      include: { quotation: true },
    });
    if (
      !approval?.decidedByMembershipId ||
      approval.decidedByMembershipId === run.initiatedByMembershipId ||
      approval.quotation.status !== 'APPROVED' ||
      approval.quotation.version !== approval.quotationVersion + 1
    )
      throw new RuntimeError('HUMAN_APPROVAL_REQUIRED');
    return { content: message.content, metadata };
  }
  private async audit(tx: Tx, actor: TenantContext, id: string, action: string, metadata: unknown) {
    const run = await tx.workflowRun.findUniqueOrThrow({
      where: {
        id:
          actor.workflowRunId ??
          (await tx.outboxEvent.findUniqueOrThrow({ where: { id } })).workflowRunId!,
      },
    });
    await tx.auditLog.create({
      data: {
        organizationId: actor.organizationId,
        actorMembershipId: actor.membershipId,
        resourceType: 'WorkflowJob',
        resourceId: id,
        action,
        correlationId: run.correlationId,
        metadata: json(metadata),
      },
    });
  }
}
