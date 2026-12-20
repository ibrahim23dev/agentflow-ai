import {
  ConflictException,
  Injectable,
  NotFoundException,
  PreconditionFailedException,
  ForbiddenException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@agentflow/database';
import type { z } from 'zod';
import type { createProductSchema, approvalDecisionSchema } from '@agentflow/contracts';
import { DatabaseService } from '../infrastructure/database.module.js';

const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const productSelect = {
  id: true,
  sku: true,
  name: true,
  description: true,
  unit: true,
  unitPrice: true,
  currency: true,
  active: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} as const;
@Injectable()
export class TenantService {
  constructor(private readonly database: DatabaseService) {}
  async products(userId: string, organizationId: string) {
    return this.database.tenants.withTenant(userId, organizationId, (tx) =>
      tx.product.findMany({
        where: { active: true, deletedAt: null },
        select: productSelect,
        take: 100,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
  }
  async product(userId: string, organizationId: string, id: string) {
    return this.database.tenants.withTenant(userId, organizationId, async (tx) => {
      const product = await tx.product.findFirst({
        where: { organizationId, id, deletedAt: null },
        select: productSelect,
      });
      if (!product) throw new NotFoundException();
      return product;
    });
  }
  async customer(userId: string, organizationId: string, id: string) {
    return this.database.tenants.withTenant(userId, organizationId, async (tx) => {
      const customer = await tx.customer.findFirst({
        where: { organizationId, id, deletedAt: null },
        select: { id: true, name: true, email: true, version: true },
      });
      if (!customer) throw new NotFoundException();
      return customer;
    });
  }
  async createProduct(
    userId: string,
    organizationId: string,
    input: z.infer<typeof createProductSchema>,
    key: string,
    correlationId: string,
  ) {
    const requestHash = fingerprint({ userId, input });
    const replay = async () =>
      this.database.tenants.withTenant(
        userId,
        organizationId,
        async (tx) => {
          const existing = await tx.product.findUnique({
            where: { organizationId_idempotencyKey: { organizationId, idempotencyKey: key } },
            select: { ...productSelect, requestHash: true },
          });
          if (!existing || existing.requestHash !== requestHash)
            throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT' });
          const { requestHash: ignored, ...product } = existing;
          void ignored;
          return product;
        },
        ['OWNER', 'ADMIN', 'MANAGER'],
      );
    try {
      return await this.database.tenants.withTenant(
        userId,
        organizationId,
        async (tx, actor) => {
          const prior = await tx.product.findUnique({
            where: { organizationId_idempotencyKey: { organizationId, idempotencyKey: key } },
          });
          if (prior) {
            if (prior.requestHash !== requestHash)
              throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT' });
            return tx.product.findUniqueOrThrow({ where: { id: prior.id }, select: productSelect });
          }
          const product = await tx.product.create({
            data: {
              ...input,
              organizationId: actor.organizationId,
              idempotencyKey: key,
              requestHash,
            },
            select: productSelect,
          });
          await tx.auditLog.create({
            data: {
              organizationId: actor.organizationId,
              actorMembershipId: actor.membershipId,
              action: 'product.created',
              metadata: { actorRole: actor.role },
              resourceType: 'Product',
              resourceId: product.id,
              correlationId,
            },
          });
          return product;
        },
        ['OWNER', 'ADMIN', 'MANAGER'],
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return replay();
      throw error;
    }
  }
  async approval(userId: string, organizationId: string, id: string) {
    return this.database.tenants.withTenant(userId, organizationId, async (tx) => {
      const approval = await tx.approval.findFirst({
        where: { organizationId, id },
        include: { quotation: { include: { items: true } } },
      });
      if (!approval) throw new NotFoundException();
      return approval;
    });
  }
  async decide(
    userId: string,
    organizationId: string,
    id: string,
    input: z.infer<typeof approvalDecisionSchema>,
    expectedVersion: number,
    key: string,
    correlationId: string,
  ) {
    const requestHash = fingerprint({ userId, id, input, expectedVersion });
    try {
      return await this.database.tenants.withTenant(
        userId,
        organizationId,
        async (tx, actor) => {
          const prior = await tx.approval.findUnique({
            where: { organizationId_decisionKey: { organizationId, decisionKey: key } },
          });
          if (prior) {
            if (prior.id !== id || prior.requestHash !== requestHash)
              throw new ConflictException({ code: 'IDEMPOTENCY_CONFLICT' });
            return prior;
          }
          const approval = await tx.approval.findFirst({
            where: { organizationId, id },
            include: { quotation: true, workflowRun: true },
          });
          if (!approval) throw new NotFoundException();
          if (approval.version !== expectedVersion)
            throw new PreconditionFailedException({ code: 'STALE_APPROVAL' });
          if (approval.status !== 'PENDING')
            throw new ConflictException({ code: 'APPROVAL_ALREADY_DECIDED' });
          if (
            approval.requestedByMembershipId === actor.membershipId ||
            approval.quotation.createdByMembershipId === actor.membershipId
          )
            throw new ForbiddenException({ code: 'SELF_APPROVAL_FORBIDDEN' });
          if (
            approval.quotation.version !== approval.quotationVersion ||
            approval.quotation.status !== 'PENDING_APPROVAL' ||
            approval.workflowRun.status !== 'WAITING_APPROVAL'
          )
            throw new ConflictException({ code: 'APPROVAL_CONTENT_CHANGED' });
          const status = input.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
          const changed = await tx.approval.updateMany({
            where: { organizationId, id, version: expectedVersion, status: 'PENDING' },
            data: {
              status,
              reason: input.reason,
              decisionKey: key,
              requestHash,
              decidedByMembershipId: actor.membershipId,
              decidedAt: new Date(),
              version: { increment: 1 },
            },
          });
          if (changed.count !== 1)
            throw new PreconditionFailedException({ code: 'STALE_APPROVAL' });
          const quote = await tx.quotation.updateMany({
            where: {
              organizationId,
              id: approval.quotationId,
              version: approval.quotationVersion,
              status: 'PENDING_APPROVAL',
            },
            data: { status, version: { increment: 1 } },
          });
          if (quote.count !== 1) throw new ConflictException({ code: 'APPROVAL_CONTENT_CHANGED' });
          const run = await tx.workflowRun.updateMany({
            where: {
              organizationId,
              id: approval.workflowRunId,
              version: approval.workflowRun.version,
              status: 'WAITING_APPROVAL',
            },
            data: {
              status: status === 'APPROVED' ? 'QUEUED' : 'REJECTED',
              ...(status === 'APPROVED' && approval.workflowRun.runtimeConfig
                ? { stage: 'COMMUNICATION' }
                : {}),
              version: { increment: 1 },
            },
          });
          if (run.count !== 1) throw new ConflictException({ code: 'APPROVAL_CONTENT_CHANGED' });
          await tx.auditLog.create({
            data: {
              organizationId,
              actorMembershipId: actor.membershipId,
              action: `approval.${status.toLowerCase()}`,
              metadata: { actorRole: actor.role, quotationVersion: approval.quotationVersion },
              resourceType: 'Approval',
              resourceId: id,
              correlationId,
            },
          });
          await tx.outboxEvent.create({
            data: {
              organizationId,
              workflowRunId: approval.workflowRunId,
              type: status === 'APPROVED' ? 'workflow.execute.v1' : 'approval.rejected.v1',
              aggregateId: approval.workflowRunId,
              aggregateVersion: approval.workflowRun.version + 1,
              idempotencyKey: `approval:${id}:${expectedVersion + 1}`,
              payload: { approvalId: id },
            },
          });
          return tx.approval.findUniqueOrThrow({
            where: { organizationId_id: { organizationId, id } },
          });
        },
        ['OWNER', 'ADMIN', 'MANAGER'],
      );
    } catch (error) {
      if (
        error instanceof PreconditionFailedException ||
        (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      ) {
        const prior = await this.database.tenants.withTenant(
          userId,
          organizationId,
          (tx) =>
            tx.approval.findUnique({
              where: { organizationId_decisionKey: { organizationId, decisionKey: key } },
            }),
          ['OWNER', 'ADMIN', 'MANAGER'],
        );
        if (prior?.id === id && prior.requestHash === requestHash) return prior;
      }
      throw error;
    }
  }
}
