import { hash, argon2id } from 'argon2';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createDatabase } from '@agentflow/database';

/** Append-only/idempotent development fixtures. Existing rows and passwords are never overwritten. */
export async function seedDemo(connectionString, password, namespace = 'demo') {
  if (!password || password.length < 12 || password.length > 128)
    throw new Error('DEMO_PASSWORD must contain 12–128 characters');
  if (!/^[a-z0-9-]{1,40}$/.test(namespace)) throw new Error('Invalid fixture namespace');
  const db = createDatabase(connectionString);
  const fixtures = [];
  try {
    for (const [key, name] of [
      ['cedar', 'Cedar Demo Supplies'],
      ['maple', 'Maple Demo Trading'],
    ]) {
      const organization = await db.organization.upsert({
        where: { slug: `${namespace}-${key}` },
        create: { name: `${name} (${namespace})`, slug: `${namespace}-${key}` },
        update: {},
      });
      const users = {};
      const members = {};
      for (const role of ['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR', 'VIEWER']) {
        const email = `${role.toLowerCase()}-${namespace}@${key}.example`;
        const user =
          (await db.user.findUnique({ where: { email } })) ??
          (await db.user.create({
            data: {
              email,
              name: `Fictional ${key} ${role.toLowerCase()}`,
              passwordHash: await hash(password, {
                type: argon2id,
                memoryCost: 65536,
                timeCost: 3,
                parallelism: 1,
              }),
            },
          }));
        users[role] = { id: user.id, email: user.email };
        members[role] = await db.membership.upsert({
          where: { organizationId_userId: { organizationId: organization.id, userId: user.id } },
          create: { organizationId: organization.id, userId: user.id, role },
          update: {},
        });
      }
      // Seed uses a migration/fixture identity, never the runtime role. One transaction per organization.
      const result = await db.$transaction(
        async (tx) => {
          const org = { organizationId: organization.id };
          const customer = await tx.customer.upsert({
            where: {
              organizationId_externalReference: { ...org, externalReference: 'fictional-customer' },
            },
            create: {
              ...org,
              externalReference: 'fictional-customer',
              name: `Fictional ${key} customer`,
              email: `customer@${key}.example`,
            },
            update: {},
          });
          const lead = await tx.lead.upsert({
            where: { organizationId_idempotencyKey: { ...org, idempotencyKey: 'seed-lead' } },
            create: {
              ...org,
              customerId: customer.id,
              summary: 'Fictional demonstration enquiry; not a real sales request.',
              idempotencyKey: 'seed-lead',
            },
            update: {},
          });
          const product = await tx.product.upsert({
            where: { organizationId_sku: { ...org, sku: 'DEMO-001' } },
            create: {
              ...org,
              sku: 'DEMO-001',
              name: `Fictional ${key} sample product`,
              unit: 'unit',
              unitPrice: '125.5000',
              currency: 'MYR',
            },
            update: {},
          });
          const conversation =
            (await tx.conversation.findFirst({
              where: { ...org, subject: 'Fictional demo conversation' },
            })) ??
            (await tx.conversation.create({
              data: {
                ...org,
                customerId: customer.id,
                leadId: lead.id,
                subject: 'Fictional demo conversation',
              },
            }));
          await tx.message.upsert({
            where: {
              organizationId_externalReference: { ...org, externalReference: 'seed-message' },
            },
            create: {
              ...org,
              conversationId: conversation.id,
              role: 'USER',
              content: 'Fictional enquiry for demonstration only.',
              externalReference: 'seed-message',
            },
            update: {},
          });
          const workflow = await tx.workflow.upsert({
            where: { organizationId_key_version: { ...org, key: 'demo-sales', version: 1 } },
            create: {
              ...org,
              key: 'demo-sales',
              name: 'Fictional demo workflow',
              definition: { fixture: true },
            },
            update: {},
          });
          const makeRun = async (idempotencyKey, status) =>
            tx.workflowRun.upsert({
              where: { organizationId_idempotencyKey: { ...org, idempotencyKey } },
              create: {
                ...org,
                workflowId: workflow.id,
                conversationId: conversation.id,
                initiatedByMembershipId: members.OPERATOR.id,
                correlationId: randomUUID(),
                idempotencyKey,
                status,
              },
              update: {},
            });
          const run = await makeRun('seed-approval-run', 'WAITING_APPROVAL');
          const execution = await makeRun('seed-execution-run', 'QUEUED');
          const agent = await tx.agent.upsert({
            where: { organizationId_key: { ...org, key: 'demo-intake' } },
            create: { ...org, key: 'demo-intake', name: 'Fictional intake agent' },
            update: {},
          });
          const prompt = await tx.promptVersion.upsert({
            where: { organizationId_agentId_version: { ...org, agentId: agent.id, version: 1 } },
            create: {
              ...org,
              agentId: agent.id,
              version: 1,
              systemPrompt: 'Fictional fixture. No live AI invocation is configured.',
            },
            update: {},
          });
          const agentRun = await tx.agentRun.upsert({
            where: { organizationId_idempotencyKey: { ...org, idempotencyKey: 'seed-agent-run' } },
            create: {
              ...org,
              agentId: agent.id,
              promptVersionId: prompt.id,
              workflowRunId: execution.id,
              correlationId: randomUUID(),
              idempotencyKey: 'seed-agent-run',
            },
            update: {},
          });
          const step = await tx.agentStep.upsert({
            where: {
              organizationId_agentRunId_key_attempt: {
                ...org,
                agentRunId: agentRun.id,
                key: 'retrieve',
                attempt: 1,
              },
            },
            create: { ...org, agentRunId: agentRun.id, key: 'retrieve', position: 0 },
            update: {},
          });
          const tool = await tx.toolCall.upsert({
            where: { organizationId_idempotencyKey: { ...org, idempotencyKey: 'seed-tool-call' } },
            create: {
              ...org,
              agentStepId: step.id,
              name: 'catalog.read',
              arguments: { productId: product.id },
              idempotencyKey: 'seed-tool-call',
            },
            update: {},
          });
          await tx.aIUsage.upsert({
            where: {
              organizationId_provider_providerRequestId: {
                ...org,
                provider: 'fictional',
                providerRequestId: 'seed-usage',
              },
            },
            create: {
              ...org,
              agentRunId: agentRun.id,
              workflowRunId: execution.id,
              provider: 'fictional',
              providerRequestId: 'seed-usage',
              model: 'fixture-only',
              inputTokens: 0,
              outputTokens: 0,
              estimatedCost: '0',
              currency: 'MYR',
            },
            update: {},
          });
          let quotation = await tx.quotation.findUnique({
            where: { organizationId_idempotencyKey: { ...org, idempotencyKey: 'seed-quotation' } },
          });
          if (!quotation) {
            quotation = await tx.quotation.create({
              data: {
                ...org,
                customerId: customer.id,
                leadId: lead.id,
                createdByMembershipId: members.OPERATOR.id,
                number: 'DEMO-Q-001',
                currency: 'MYR',
                subtotal: '251.0000',
                total: '251.0000',
                idempotencyKey: 'seed-quotation',
              },
            });
            await tx.quotationItem.create({
              data: {
                ...org,
                quotationId: quotation.id,
                productId: product.id,
                lineNumber: 1,
                sku: product.sku,
                description: product.name,
                quantity: '2',
                unitPrice: product.unitPrice,
                lineTotal: '251',
                currency: 'MYR',
              },
            });
            quotation = await tx.quotation.update({
              where: { id: quotation.id },
              data: { status: 'PENDING_APPROVAL' },
            });
          }
          const approval = await tx.approval.upsert({
            where: {
              organizationId_workflowRunId_quotationId: {
                ...org,
                workflowRunId: run.id,
                quotationId: quotation.id,
              },
            },
            create: {
              ...org,
              workflowRunId: run.id,
              quotationId: quotation.id,
              quotationVersion: quotation.version,
              requestedByMembershipId: members.OPERATOR.id,
            },
            update: {},
          });
          const event = await tx.outboxEvent.upsert({
            where: {
              organizationId_idempotencyKey: { ...org, idempotencyKey: 'seed-execution-event' },
            },
            create: {
              ...org,
              workflowRunId: execution.id,
              type: 'workflow.execute.v1',
              aggregateId: execution.id,
              aggregateVersion: execution.version,
              idempotencyKey: 'seed-execution-event',
              payload: {},
            },
            update: {},
          });
          const seedAudit = await tx.auditLog.findFirst({
            where: { ...org, action: 'demo.seeded', resourceId: organization.id },
          });
          if (!seedAudit)
            await tx.auditLog.create({
              data: {
                ...org,
                actorMembershipId: members.OWNER.id,
                action: 'demo.seeded',
                resourceType: 'Organization',
                resourceId: organization.id,
                correlationId: randomUUID(),
                metadata: { fictional: true },
              },
            });
          return {
            customer,
            lead,
            product,
            quotation,
            approval,
            event,
            tool,
            run,
            execution,
            agentRun,
            step,
            conversation,
          };
        },
        { timeout: 15000 },
      );
      fixtures.push({ organization, users, members, ...result });
    }
    return fixtures;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.NODE_ENV === 'production' || process.env.ALLOW_DEMO_SEED !== 'true')
    throw new Error('Demo seed requires non-production NODE_ENV and ALLOW_DEMO_SEED=true');
  if (!process.env.MIGRATION_DATABASE_URL)
    throw new Error('Explicit MIGRATION_DATABASE_URL required for demo provisioning');
  const result = await seedDemo(process.env.MIGRATION_DATABASE_URL, process.env.DEMO_PASSWORD);
  console.log(
    JSON.stringify(
      result.map((f) => ({
        organization: f.organization.name,
        organizationId: f.organization.id,
        users: f.users,
      })),
      null,
      2,
    ),
  );
}
