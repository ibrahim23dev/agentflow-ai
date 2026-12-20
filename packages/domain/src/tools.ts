import { Prisma, type TenantContext } from '@agentflow/database';
import { z } from 'zod';
import { toolInputs, type ToolName, type PricingPolicy } from '@agentflow/ai';
import { RuntimeError, type Tx, type Lease, json } from './types.js';

const lineSchema = z.object({
  productId: z.uuid(),
  version: z.number().int(),
  sku: z.string(),
  description: z.string(),
  unit: z.string(),
  quantity: z.string(),
  unitPrice: z.string(),
  lineTotal: z.string(),
});
const calculationSchema = z.object({
  currency: z.string(),
  total: z.string(),
  lines: z.array(lineSchema).min(1).max(20),
});
type Calculation = z.infer<typeof calculationSchema>;
export interface ToolOutcome {
  output: unknown;
  trustedData?: unknown;
}
export function normalizedItems(items: { productId: string | null; quantity: string }[]) {
  return items.map((i) => ({
    productId: i.productId,
    quantity: new Prisma.Decimal(i.quantity).toString(),
  }));
}
function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b);
}
export async function calculate(
  tx: Tx,
  organizationId: string,
  policy: PricingPolicy,
  items: { productId: string; quantity: string }[],
): Promise<Calculation> {
  if (!items.length || new Set(items.map((i) => i.productId)).size !== items.length)
    throw new RuntimeError('AMBIGUOUS_QUOTATION_ITEMS', true);
  const lines: Calculation['lines'] = [];
  for (const item of items) {
    const product = await tx.product.findFirst({
      where: { organizationId, id: item.productId, active: true, deletedAt: null },
    });
    if (!product || product.currency !== policy.currency)
      throw new RuntimeError('PRODUCT_OR_CURRENCY_UNAVAILABLE', true);
    const quantity = new Prisma.Decimal(item.quantity);
    if (quantity.lte(0) || quantity.gt('999999999.999999'))
      throw new RuntimeError('INVALID_QUANTITY', true);
    if (
      policy.requireKnownInventory &&
      (product.availableQuantity === null || product.inventoryUpdatedAt === null)
    )
      throw new RuntimeError('INVENTORY_UNKNOWN', true);
    if (product.availableQuantity !== null && product.availableQuantity.lt(quantity))
      throw new RuntimeError('INSUFFICIENT_INVENTORY', true);
    const lineTotal = product.unitPrice
      .mul(quantity)
      .toDecimalPlaces(
        policy.roundingScale,
        policy.roundingMode === 'HALF_UP'
          ? Prisma.Decimal.ROUND_HALF_UP
          : Prisma.Decimal.ROUND_HALF_EVEN,
      );
    if (lineTotal.gt('999999999999999.9999')) throw new RuntimeError('QUOTATION_OVERFLOW', true);
    lines.push({
      productId: product.id,
      version: product.version,
      sku: product.sku,
      description: product.name,
      unit: product.unit,
      quantity: quantity.toString(),
      unitPrice: product.unitPrice.toFixed(4),
      lineTotal: lineTotal.toFixed(4),
    });
  }
  const total = lines.reduce((sum, line) => sum.plus(line.lineTotal), new Prisma.Decimal(0));
  if (total.gt('999999999999999.9999')) throw new RuntimeError('QUOTATION_OVERFLOW', true);
  return { currency: policy.currency, total: total.toFixed(4), lines };
}
export async function verifiedQuote(
  tx: Tx,
  lease: Lease,
): Promise<Prisma.QuotationGetPayload<{ include: { items: true } }>> {
  const id = lease.handoffs.QUOTATION?.quotationId;
  const quote = id
    ? await tx.quotation.findFirst({
        where: {
          id,
          organizationId: lease.actor.organizationId,
          idempotencyKey: `ai-quote:${lease.runId}`,
        },
        include: { items: { orderBy: { lineNumber: 'asc' } } },
      })
    : null;
  if (
    !quote ||
    quote.createdByMembershipId !== lease.actor.membershipId ||
    quote.customerId !== lease.handoffs.CRM?.customerId ||
    quote.leadId !== lease.handoffs.CRM?.leadId
  )
    throw new RuntimeError('QUOTATION_PROVENANCE_INVALID');
  const items = lease.handoffs.SALES?.items ?? [];
  const priced = await calculate(
    tx,
    lease.actor.organizationId,
    lease.config.pricing,
    items.map((i) => {
      if (!i.productId) throw new RuntimeError('PRODUCT_MISSING', true);
      return { productId: i.productId, quantity: i.quantity };
    }),
  );
  if (
    quote.currency !== priced.currency ||
    !quote.total.eq(priced.total) ||
    !quote.subtotal.eq(priced.total) ||
    quote.items.length !== priced.lines.length ||
    quote.items.some((line, i) => {
      const expected = priced.lines[i]!;
      return (
        line.productId !== expected.productId ||
        !line.quantity.eq(expected.quantity) ||
        !line.unitPrice.eq(expected.unitPrice) ||
        !line.lineTotal.eq(expected.lineTotal) ||
        line.currency !== priced.currency
      );
    })
  )
    throw new RuntimeError('QUOTATION_VALIDATION_FAILED', true);
  return quote;
}
export async function runTool(
  tx: Tx,
  lease: Lease,
  name: ToolName,
  input: unknown,
  toolId: string,
): Promise<ToolOutcome> {
  const org = lease.actor.organizationId;
  switch (name) {
    case 'searchProducts': {
      const args = toolInputs.searchProducts.parse(input);
      let products = await tx.product.findMany({
        where: {
          organizationId: org,
          active: true,
          deletedAt: null,
          OR: [
            { sku: { equals: args.query, mode: 'insensitive' } },
            { name: { equals: args.query, mode: 'insensitive' } },
          ],
        },
        select: { id: true, sku: true, name: true, unit: true },
        orderBy: { id: 'asc' },
        take: 10,
      });
      if (!products.length)
        products = await tx.product.findMany({
          where: {
            organizationId: org,
            active: true,
            deletedAt: null,
            name: { contains: args.query, mode: 'insensitive' },
          },
          select: { id: true, sku: true, name: true, unit: true },
          orderBy: { id: 'asc' },
          take: 10,
        });
      return { output: { products } };
    }
    case 'checkInventory': {
      const args = toolInputs.checkInventory.parse(input);
      const product = await tx.product.findFirst({
        where: { organizationId: org, id: args.productId, active: true, deletedAt: null },
      });
      if (!product) throw new RuntimeError('PRODUCT_NOT_FOUND', true);
      const known = product.availableQuantity !== null && product.inventoryUpdatedAt !== null;
      return {
        output: {
          productId: product.id,
          status: !known
            ? 'UNKNOWN'
            : product.availableQuantity!.gte(args.quantity)
              ? 'AVAILABLE'
              : 'INSUFFICIENT',
          availableQuantity: known ? product.availableQuantity!.toString() : null,
        },
      };
    }
    case 'findCustomer': {
      const args = toolInputs.findCustomer.parse(input);
      if (args.email.toLowerCase() !== lease.input.senderEmail.toLowerCase())
        throw new RuntimeError('CUSTOMER_QUERY_SCOPE_INVALID');
      const customers = await tx.customer.findMany({
        where: {
          organizationId: org,
          email: { equals: args.email, mode: 'insensitive' },
          deletedAt: null,
        },
        select: { id: true, name: true },
        take: 2,
      });
      return {
        output: {
          customerId: customers.length === 1 ? customers[0]!.id : null,
          name: customers.length === 1 ? customers[0]!.name : null,
        },
      };
    }
    case 'createLead': {
      const args = toolInputs.createLead.parse(input);
      const customers = await tx.customer.findMany({
        where: {
          organizationId: org,
          email: { equals: lease.input.senderEmail, mode: 'insensitive' },
          deletedAt: null,
        },
        take: 2,
      });
      const expected = customers.length === 1 ? customers[0]!.id : null;
      if (args.customerId !== expected) throw new RuntimeError('CUSTOMER_REFERENCE_INVALID');
      const lead = await tx.lead.upsert({
        where: {
          organizationId_idempotencyKey: {
            organizationId: org,
            idempotencyKey: `ai-lead:${lease.runId}`,
          },
        },
        create: {
          organizationId: org,
          customerId: expected,
          summary: args.summary,
          idempotencyKey: `ai-lead:${lease.runId}`,
        },
        update: {},
      });
      return { output: { leadId: lead.id, customerId: lead.customerId } };
    }
    case 'calculateQuotation': {
      const args = toolInputs.calculateQuotation.parse(input);
      if (!same(normalizedItems(args.items), normalizedItems(lease.handoffs.SALES?.items ?? [])))
        throw new RuntimeError('HANDOFF_ITEMS_CHANGED');
      const result = await calculate(tx, org, lease.config.pricing, args.items);
      return {
        output: { calculationId: toolId, currency: result.currency, total: result.total },
        trustedData: result,
      };
    }
    case 'createDraftQuotation': {
      const args = toolInputs.createDraftQuotation.parse(input);
      const calculation = await tx.toolCall.findFirst({
        where: {
          id: args.calculationId,
          organizationId: org,
          name: 'calculateQuotation',
          status: 'COMPLETED',
          agentStep: { agentRun: { workflowRunId: lease.runId } },
        },
      });
      const stored = calculationSchema.parse(
        (calculation?.result as { trustedData?: unknown } | null)?.trustedData,
      );
      const current = await calculate(
        tx,
        org,
        lease.config.pricing,
        stored.lines.map((i) => ({ productId: i.productId, quantity: i.quantity })),
      );
      if (!same(current, stored)) throw new RuntimeError('CATALOG_CHANGED', true);
      const crm = lease.handoffs.CRM;
      if (
        !crm?.customerId ||
        !crm.leadId ||
        !(await tx.customer.findFirst({
          where: { id: crm.customerId, organizationId: org, deletedAt: null },
        }))
      )
        throw new RuntimeError('CUSTOMER_SETUP_REQUIRED', true);
      const prior = await tx.quotation.findUnique({
        where: {
          organizationId_idempotencyKey: {
            organizationId: org,
            idempotencyKey: `ai-quote:${lease.runId}`,
          },
        },
      });
      if (prior) return { output: { quotationId: prior.id } };
      const quote = await tx.quotation.create({
        data: {
          organizationId: org,
          customerId: crm.customerId,
          leadId: crm.leadId,
          createdByMembershipId: lease.actor.membershipId,
          number: `AI-${lease.runId}`,
          currency: stored.currency,
          subtotal: stored.total,
          total: stored.total,
          idempotencyKey: `ai-quote:${lease.runId}`,
        },
      });
      await tx.quotationItem.createMany({
        data: stored.lines.map((line, i) => ({
          organizationId: org,
          quotationId: quote.id,
          productId: line.productId,
          lineNumber: i + 1,
          sku: line.sku,
          description: line.description,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          lineTotal: line.lineTotal,
          currency: stored.currency,
        })),
      });
      return { output: { quotationId: quote.id } };
    }
    case 'requestHumanApproval': {
      const args = toolInputs.requestHumanApproval.parse(input);
      if (args.quotationId !== lease.handoffs.QUOTATION?.quotationId)
        throw new RuntimeError('QUOTATION_REFERENCE_INVALID');
      let quote = await verifiedQuote(tx, lease);
      if (quote.status === 'DRAFT')
        quote = await tx.quotation.update({
          where: { id: quote.id },
          data: { status: 'PENDING_APPROVAL', version: { increment: 1 } },
          include: { items: { orderBy: { lineNumber: 'asc' } } },
        });
      if (quote.status !== 'PENDING_APPROVAL') throw new RuntimeError('QUOTATION_NOT_PENDING');
      const approval = await tx.approval.upsert({
        where: {
          organizationId_workflowRunId_quotationId: {
            organizationId: org,
            workflowRunId: lease.runId,
            quotationId: quote.id,
          },
        },
        create: {
          organizationId: org,
          workflowRunId: lease.runId,
          quotationId: quote.id,
          quotationVersion: quote.version,
          requestedByMembershipId: lease.actor.membershipId,
        },
        update: {},
      });
      if (approval.status !== 'PENDING') throw new RuntimeError('APPROVAL_NOT_PENDING');
      return { output: { approvalId: approval.id } };
    }
    case 'draftEmail': {
      const args = toolInputs.draftEmail.parse(input);
      if (
        args.quotationId !== lease.handoffs.QUOTATION?.quotationId ||
        lease.stage !== 'COMMUNICATION'
      )
        throw new RuntimeError('COMMUNICATION_REFERENCE_INVALID');
      const approval = await tx.approval.findFirst({
        where: {
          organizationId: org,
          workflowRunId: lease.runId,
          quotationId: args.quotationId,
          status: 'APPROVED',
        },
        include: {
          quotation: { include: { items: { orderBy: { lineNumber: 'asc' } }, customer: true } },
        },
      });
      if (
        !approval ||
        !approval.decidedByMembershipId ||
        approval.decidedByMembershipId === lease.actor.membershipId ||
        approval.quotation.status !== 'APPROVED' ||
        approval.quotation.version !== approval.quotationVersion + 1
      )
        throw new RuntimeError('HUMAN_APPROVAL_REQUIRED');
      const q = approval.quotation;
      if (
        q.customer.deletedAt ||
        !q.customer.email ||
        q.customer.email.toLowerCase() !== lease.input.senderEmail.toLowerCase()
      )
        throw new RuntimeError('CUSTOMER_CONTACT_CHANGED', true);
      const customer = q.customer.name.replace(/[\r\n]/g, ' ').slice(0, 200);
      const content = [
        `Dear ${customer},`,
        '',
        'Thank you for your enquiry. Please review the following quotation:',
        ...q.items.map(
          (line) =>
            `${line.sku}: ${line.quantity.toString()} ${line.description.replace(/[\r\n]/g, ' ')} at ${q.currency} ${line.unitPrice.toFixed(4)}; line total ${q.currency} ${line.lineTotal.toFixed(4)}.`,
        ),
        `Catalog total: ${q.currency} ${q.total.toFixed(4)}.`,
        'Tax, shipping and other unconfigured terms require separate confirmation. Availability is not reserved.',
        '',
        args.closing === 'THANK_YOU' ? 'Thank you for considering our quotation.' : 'Kind regards,',
        'Sales team',
      ].join('\n');
      const draft = await tx.message.upsert({
        where: {
          organizationId_externalReference: {
            organizationId: org,
            externalReference: `ai-draft:${lease.runId}`,
          },
        },
        create: {
          organizationId: org,
          conversationId: lease.conversationId,
          role: 'ASSISTANT',
          content,
          metadata: json({
            kind: 'EMAIL_DRAFT',
            subject: `Quotation ${q.number}`,
            quotationId: q.id,
            approvalId: approval.id,
            recipient: q.customer.email,
            sent: false,
          }),
          externalReference: `ai-draft:${lease.runId}`,
        },
        update: {},
      });
      return { output: { draftId: draft.id } };
    }
  }
}
export async function validateHandoff(
  tx: Tx,
  actor: TenantContext,
  lease: Lease,
  handoff: import('@agentflow/ai').Handoff,
  agentRunId: string,
): Promise<void> {
  const completed = await tx.toolCall.findMany({
    where: { organizationId: actor.organizationId, status: 'COMPLETED', agentStep: { agentRunId } },
    orderBy: { createdAt: 'asc' },
  });
  const outputs = (name: ToolName) =>
    completed
      .filter((c) => c.name === name)
      .map((c) => ({
        input: c.arguments as Record<string, unknown>,
        output: (c.result as { output: Record<string, unknown> }).output,
      }));
  if (handoff.missingInformation.length) return;
  switch (handoff.agent) {
    case 'ORCHESTRATOR':
      if (
        handoff.classification === 'SALES_REQUEST' &&
        !same(handoff.selectedAgents, [
          'SALES',
          'CRM',
          'QUOTATION',
          'VERIFICATION',
          'COMMUNICATION',
        ])
      )
        throw new RuntimeError('MODEL_ROUTE_INVALID');
      break;
    case 'SALES':
      if (!handoff.items.length) throw new RuntimeError('PRODUCTS_MISSING', true);
      for (const item of handoff.items) {
        const search = outputs('searchProducts').find((r) => r.input.query === item.query);
        const products = search?.output.products as { id: string }[] | undefined;
        if (
          !item.productId ||
          products?.length !== 1 ||
          products[0]?.id !== item.productId ||
          !outputs('checkInventory').some(
            (r) =>
              r.input.productId === item.productId &&
              new Prisma.Decimal(String(r.input.quantity)).eq(item.quantity) &&
              r.output.status !== 'INSUFFICIENT',
          )
        )
          throw new RuntimeError('PRODUCT_GROUNDING_FAILED', true);
      }
      break;
    case 'CRM':
      if (
        !outputs('findCustomer').some((r) => r.output.customerId === handoff.customerId) ||
        !outputs('createLead').some(
          (r) => r.output.leadId === handoff.leadId && r.output.customerId === handoff.customerId,
        ) ||
        !handoff.customerId ||
        !handoff.leadId
      )
        throw new RuntimeError('CUSTOMER_SETUP_REQUIRED', true);
      break;
    case 'QUOTATION':
      if (
        !outputs('createDraftQuotation').some((r) => r.output.quotationId === handoff.quotationId)
      )
        throw new RuntimeError('QUOTATION_PROVENANCE_INVALID');
      break;
    case 'VERIFICATION':
      if (!handoff.readyForApproval || handoff.findings.some((f) => f.severity === 'ERROR')) return;
      if (!outputs('requestHumanApproval').some((r) => r.output.approvalId === handoff.approvalId))
        throw new RuntimeError('APPROVAL_PROVENANCE_INVALID');
      break;
    case 'COMMUNICATION':
      if (!outputs('draftEmail').some((r) => r.output.draftId === handoff.draftId))
        throw new RuntimeError('DRAFT_PROVENANCE_INVALID');
      break;
  }
}
