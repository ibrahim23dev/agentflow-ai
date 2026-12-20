import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  TenantDatabase,
  TenantAccessError,
  type TenantContext,
  type DatabaseClient,
  Prisma,
} from '@agentflow/database';
import {
  agentKindSchema,
  agentKinds,
  allowlists,
  resultSchemas,
  toolInputs,
  toolOutputs,
  prompts,
  PROMPT_VERSION,
  pricingPolicySchema,
  runtimeConfigSchema,
  persistedInputSchema,
  intakeSchema,
  handoffsSchema,
  type Handoff,
  type Intake,
  type PricingPolicy,
  type ToolName,
  type ToolResult,
  type ProviderRequest,
  ProviderError,
} from '@agentflow/ai';
import { RuntimeError, json, type RuntimeOptions, type Lease, type Tx } from './types.js';
import { handoffTransition } from './state-machine.js';
import { runTool, validateHandoff } from './tools.js';
const writable = ['OWNER', 'ADMIN', 'MANAGER', 'OPERATOR'] as const;
const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
export class AutomationRuntime {
  readonly tenants: TenantDatabase;
  constructor(
    private readonly database: DatabaseClient,
    private readonly options: RuntimeOptions,
  ) {
    this.tenants = new TenantDatabase(database);
  }
  async configure(
    userId: string,
    org: string,
    input: PricingPolicy,
  ): Promise<{ id: string; version: number }> {
    const pricing = pricingPolicySchema.parse(input);
    return this.tenants.withTenant(
      userId,
      org,
      async (tx, actor) => {
        for (const kind of agentKinds) {
          const agent = await tx.agent.upsert({
            where: { organizationId_key: { organizationId: org, key: `automation-${kind}` } },
            create: { organizationId: org, key: `automation-${kind}`, name: `${kind} Agent` },
            update: {},
          });
          await tx.promptVersion.upsert({
            where: {
              organizationId_agentId_version: {
                organizationId: org,
                agentId: agent.id,
                version: PROMPT_VERSION,
              },
            },
            create: {
              organizationId: org,
              agentId: agent.id,
              version: PROMPT_VERSION,
              systemPrompt: prompts[kind],
              schemaVersion: 1,
              model: this.options.model,
            },
            update: {},
          });
        }
        const prior = await tx.workflow.findFirst({
          where: { organizationId: org, key: 'sales-automation' },
          orderBy: { version: 'desc' },
        });
        const workflow = await tx.workflow.create({
          data: {
            organizationId: org,
            key: 'sales-automation',
            name: 'Auditable sales request',
            version: (prior?.version ?? 0) + 1,
            definition: json({ pricing, promptVersion: PROMPT_VERSION }),
          },
        });
        await this.audit(tx, actor, workflow.id, 'automation.configured', {
          workflowVersion: workflow.version,
        });
        return { id: workflow.id, version: workflow.version };
      },
      ['OWNER', 'ADMIN'],
    );
  }
  async submit(
    userId: string,
    org: string,
    raw: Intake,
    key: string,
  ): Promise<{ runId: string; status: string }> {
    const input = intakeSchema.parse(raw);
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) throw new RuntimeError('IDEMPOTENCY_KEY_REQUIRED');
    const hash = fingerprint({ userId, input });
    const operation = () =>
      this.tenants.withTenant(
        userId,
        org,
        async (tx, actor) => {
          const prior = await tx.workflowRun.findUnique({
            where: { organizationId_idempotencyKey: { organizationId: org, idempotencyKey: key } },
          });
          if (prior) {
            if (prior.requestHash !== hash) throw new RuntimeError('IDEMPOTENCY_CONFLICT');
            return { runId: prior.id, status: prior.status };
          }
          const workflow = await tx.workflow.findFirst({
            where: {
              id: input.workflowId,
              organizationId: org,
              key: 'sales-automation',
              active: true,
            },
          });
          if (!workflow) throw new TenantAccessError();
          const definition = z
            .object({ pricing: pricingPolicySchema, promptVersion: z.number().int().positive() })
            .parse(workflow.definition);
          const config = runtimeConfigSchema.parse({
            provider: this.options.provider.name,
            model: this.options.model,
            limits: this.options.limits,
            usageCurrency: this.options.usageCurrency,
            pricing: definition.pricing,
            promptVersion: definition.promptVersion,
          });
          const conversation = await tx.conversation.create({
            data: { organizationId: org, subject: 'Inbound sales enquiry' },
          });
          await tx.message.create({
            data: {
              organizationId: org,
              conversationId: conversation.id,
              role: 'USER',
              authorMembershipId: actor.membershipId,
              content: input.text,
            },
          });
          const run = await tx.workflowRun.create({
            data: {
              organizationId: org,
              workflowId: workflow.id,
              conversationId: conversation.id,
              initiatedByMembershipId: actor.membershipId,
              idempotencyKey: key,
              correlationId: randomUUID(),
              runtimeConfig: json(config),
              automationInput: json(
                persistedInputSchema.parse({
                  text: input.text,
                  senderEmail: input.senderEmail,
                  untrustedContent: input.untrustedContent,
                }),
              ),
              requestHash: hash,
            },
          });
          await this.event(tx, org, run.id, run.version);
          await this.audit(tx, actor, run.id, 'workflow.submitted', {
            provider: config.provider,
            workflowVersion: workflow.version,
          });
          return { runId: run.id, status: run.status };
        },
        writable,
      );
    try {
      return await operation();
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        return operation();
      throw error;
    }
  }
  async get(userId: string, org: string, runId: string): Promise<unknown> {
    return this.tenants.withTenant(userId, org, async (tx) => {
      const run = await tx.workflowRun.findFirst({
        where: { id: runId, organizationId: org, runtimeConfig: { not: Prisma.DbNull } },
        select: {
          id: true,
          status: true,
          stage: true,
          version: true,
          handoffs: true,
          lastError: true,
          activeDurationMs: true,
          tokensUsed: true,
          tokensReserved: true,
          toolCallsUsed: true,
          createdAt: true,
          updatedAt: true,
          leaseUntil: true,
        },
      });
      if (!run) throw new TenantAccessError();
      const agents = await tx.agentRun.findMany({
        where: { organizationId: org, workflowRunId: runId },
        select: {
          id: true,
          promptVersionId: true,
          status: true,
          model: true,
          startedAt: true,
          finishedAt: true,
          steps: {
            select: {
              id: true,
              key: true,
              attempt: true,
              status: true,
              output: true,
              toolCalls: { select: { id: true, name: true, status: true, result: true } },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      });
      const approvals = await tx.approval.findMany({
        where: { organizationId: org, workflowRunId: runId },
        select: { id: true, status: true, quotationId: true, version: true },
      });
      const draft =
        run.status === 'COMPLETED'
          ? await tx.message.findUnique({
              where: {
                organizationId_externalReference: {
                  organizationId: org,
                  externalReference: `ai-draft:${runId}`,
                },
              },
              select: { id: true, content: true, metadata: true },
            })
          : null;
      const usage = await tx.aIUsage.findMany({
        where: { organizationId: org, workflowRunId: runId },
        select: {
          provider: true,
          model: true,
          inputTokens: true,
          outputTokens: true,
          usageKnown: true,
          reservedTokens: true,
          providerRequestId: true,
        },
      });
      return { ...run, agents, approvals, draft, usage };
    });
  }
  async cancel(userId: string, org: string, runId: string): Promise<void> {
    await this.tenants.withTenant(
      userId,
      org,
      async (tx, actor) => {
        const changed = await tx.workflowRun.updateMany({
          where: {
            id: runId,
            organizationId: org,
            status: { in: ['QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'NEEDS_INPUT', 'FAILED'] },
            runtimeConfig: { not: Prisma.DbNull },
          },
          data: {
            status: 'CANCELLED',
            version: { increment: 1 },
            fencingToken: { increment: 1 },
            leaseOwner: null,
            leaseUntil: null,
          },
        });
        if (changed.count !== 1) throw new RuntimeError('RUN_NOT_CANCELLABLE');
        await tx.approval.updateMany({
          where: { organizationId: org, workflowRunId: runId, status: 'PENDING' },
          data: { status: 'INVALIDATED', version: { increment: 1 } },
        });
        await tx.agentRun.updateMany({
          where: { workflowRunId: runId, status: 'RUNNING' },
          data: { status: 'CANCELLED', finishedAt: new Date(), version: { increment: 1 } },
        });
        await tx.agentStep.updateMany({
          where: { agentRun: { workflowRunId: runId }, status: 'RUNNING' },
          data: { status: 'CANCELLED', output: json({ code: 'CANCELLED' }) },
        });
        await tx.toolCall.updateMany({
          where: { agentStep: { agentRun: { workflowRunId: runId } }, status: 'RUNNING' },
          data: {
            status: 'CANCELLED',
            version: { increment: 1 },
            result: json({ code: 'CANCELLED' }),
          },
        });
        await tx.outboxEvent.updateMany({
          where: {
            workflowRunId: runId,
            deliveryStatus: { in: ['PENDING', 'RUNNING'] },
            sendStartedAt: null,
          },
          data: { deliveryStatus: 'CANCELLED', leaseUntil: null, deliveryOwner: null },
        });
        await this.audit(tx, actor, runId, 'workflow.cancelled', {});
      },
      ['OWNER', 'ADMIN', 'MANAGER'],
    );
  }
  async pendingEvents(): Promise<string[]> {
    return (
      await this.database.$queryRaw<
        { id: string }[]
      >`SELECT id FROM public.af_pending_automation_events(50)`
    ).map((r) => r.id);
  }
  async markPublished(eventId: string): Promise<void> {
    try {
      await this.tenants.withExecution(eventId, async (tx) => {
        await tx.outboxEvent.update({ where: { id: eventId }, data: { publishedAt: new Date() } });
      });
    } catch (error) {
      if (!(error instanceof TenantAccessError)) throw error;
    }
  }
  async process(eventId: string, shutdown?: AbortSignal): Promise<{ state: string }> {
    const owner = randomUUID();
    let lease: Lease | null;
    try {
      lease = await this.tenants.withExecution(
        eventId,
        async (tx, actor): Promise<Lease | null> => {
          const run = await tx.workflowRun.findUniqueOrThrow({
            where: { id: actor.workflowRunId! },
          });
          if (!run.runtimeConfig || !run.conversationId) return null;
          const config = runtimeConfigSchema.parse(run.runtimeConfig);
          if (run.leaseUntil && run.leaseUntil > new Date()) return null;
          const elapsed = run.activeStartedAt
            ? Math.min(
                config.limits.maxDurationMs,
                Math.max(0, Date.now() - run.activeStartedAt.getTime()),
              )
            : 0;
          const remaining = config.limits.maxDurationMs - run.activeDurationMs - elapsed;
          const claim = await tx.workflowRun.updateMany({
            where: {
              id: run.id,
              version: run.version,
              fencingToken: run.fencingToken,
              OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }],
            },
            data: {
              status: 'RUNNING',
              leaseOwner: owner,
              leaseUntil: new Date(Date.now() + Math.max(1, remaining)),
              activeStartedAt: new Date(),
              activeDurationMs: { increment: elapsed },
              fencingToken: { increment: 1 },
            },
          });
          if (!claim.count) return null;
          return {
            runId: run.id,
            eventId,
            actor,
            owner,
            fence: run.fencingToken + 1,
            version: run.version,
            stage: agentKindSchema.parse(run.stage),
            startedAt: Date.now(),
            config,
            input: persistedInputSchema.parse(run.automationInput),
            handoffs: handoffsSchema.parse(run.handoffs),
            conversationId: run.conversationId,
          };
        },
      );
    } catch (error) {
      if (error instanceof TenantAccessError) return { state: 'IGNORED' };
      throw error;
    }
    if (!lease) return { state: 'BUSY_OR_IGNORED' };
    const current = lease;
    try {
      if (current.config.provider !== this.options.provider.name)
        throw new RuntimeError('PROVIDER_CONFIGURATION_CHANGED');
      const snapshot = await this.scoped(current, (tx) =>
        tx.workflowRun.findUniqueOrThrow({ where: { id: current.runId } }),
      );
      const remaining = current.config.limits.maxDurationMs - snapshot.activeDurationMs;
      if (remaining <= 0) throw new RuntimeError('EXECUTION_TIMEOUT');
      const signal = shutdown
        ? AbortSignal.any([shutdown, AbortSignal.timeout(remaining)])
        : AbortSignal.timeout(remaining);
      const agent = await this.scoped(current, async (tx) => {
        const definition = await tx.agent.findFirst({
          where: {
            organizationId: current.actor.organizationId,
            key: `automation-${current.stage}`,
            active: true,
          },
        });
        const prompt = definition
          ? await tx.promptVersion.findUnique({
              where: {
                organizationId_agentId_version: {
                  organizationId: current.actor.organizationId,
                  agentId: definition.id,
                  version: current.config.promptVersion,
                },
              },
            })
          : null;
        if (!definition || !prompt) throw new RuntimeError('PROMPT_VERSION_UNAVAILABLE');
        const run = await tx.agentRun.create({
          data: {
            organizationId: current.actor.organizationId,
            agentId: definition.id,
            promptVersionId: prompt.id,
            workflowRunId: current.runId,
            model: current.config.model,
            status: 'RUNNING',
            correlationId: randomUUID(),
            idempotencyKey: `ai-stage:${current.runId}:${current.stage}:v${current.version}`,
            startedAt: new Date(),
          },
        });
        return { id: run.id, prompt };
      });
      let state: unknown;
      let results: ToolResult[] = [];
      for (let turn = 0; turn < current.config.limits.maxTurnsPerAgent; turn++) {
        signal.throwIfAborted();
        const request: ProviderRequest = {
          agent: current.stage,
          model: current.config.model,
          system: agent.prompt.systemPrompt,
          data: { ...current.input, handoffs: current.handoffs },
          results,
          state,
          maxOutputTokens: current.config.limits.maxOutputTokens,
          signal,
        };
        const inputBytes = Buffer.byteLength(
          JSON.stringify({
            ...request,
            signal: undefined,
            tools: allowlists[current.stage].map((name) => ({
              name,
              schema: z.toJSONSchema(toolInputs[name]),
            })),
            outputSchema: z.toJSONSchema(resultSchemas[current.stage]),
          }),
        );
        if (inputBytes > current.config.limits.maxInputBytes)
          throw new RuntimeError('MODEL_INPUT_LIMIT', true);
        const reservation = inputBytes + 4096 + current.config.limits.maxOutputTokens;
        let response: Awaited<ReturnType<RuntimeOptions['provider']['respond']>> | undefined;
        let stepId = '';
        for (let attempt = 1; attempt <= current.config.limits.maxProviderAttempts; attempt++) {
          stepId = await this.scoped(current, async (tx) => {
            await this.fence(tx, current);
            const metered = await tx.workflowRun.updateMany({
              where: {
                id: current.runId,
                tokensUsed: { lte: current.config.limits.tokenBudget - reservation },
                tokensReserved: { lte: current.config.limits.tokenBudget - reservation },
              },
              data: { tokensReserved: { increment: reservation } },
            });
            if (!metered.count) throw new RuntimeError('TOKEN_BUDGET_EXCEEDED');
            const budget = await tx.workflowRun.findUniqueOrThrow({ where: { id: current.runId } });
            if (budget.tokensUsed + budget.tokensReserved > current.config.limits.tokenBudget)
              throw new RuntimeError('TOKEN_BUDGET_EXCEEDED');
            const step = await tx.agentStep.create({
              data: {
                organizationId: current.actor.organizationId,
                agentRunId: agent.id,
                key: `turn-${turn}`,
                position: turn,
                attempt,
                status: 'RUNNING',
                fencingToken: current.fence,
                leaseUntil: new Date(Date.now() + Math.max(1, remaining)),
                input: json({
                  stage: current.stage,
                  promptVersionId: agent.prompt.id,
                  allowedTools: allowlists[current.stage],
                  reservation,
                }),
              },
            });
            await tx.aIUsage.create({
              data: {
                organizationId: current.actor.organizationId,
                agentRunId: agent.id,
                workflowRunId: current.runId,
                provider: current.config.provider,
                model: current.config.model,
                providerRequestId: step.id,
                inputTokens: 0,
                outputTokens: 0,
                estimatedCost: current.config.provider === 'mock' ? '0' : null,
                currency: current.config.usageCurrency,
                usageKnown: false,
                reservedTokens: reservation,
              },
            });
            return step.id;
          });
          try {
            response = await this.withDeadline(this.options.provider.respond(request), signal);
            const usage = z
              .object({
                inputTokens: z.number().int().nonnegative(),
                outputTokens: z.number().int().nonnegative(),
              })
              .parse(response.usage);
            const total = usage.inputTokens + usage.outputTokens;
            await this.scoped(current, async (tx) => {
              await this.fence(tx, current);
              await tx.aIUsage.update({
                where: {
                  organizationId_provider_providerRequestId: {
                    organizationId: current.actor.organizationId,
                    provider: current.config.provider,
                    providerRequestId: stepId,
                  },
                },
                data: {
                  ...usage,
                  providerRequestId: response!.responseId.slice(0, 200),
                  usageKnown: true,
                  reservedTokens: 0,
                },
              });
              await tx.workflowRun.update({
                where: { id: current.runId },
                data: {
                  tokensReserved: { decrement: reservation },
                  tokensUsed: { increment: total },
                },
              });
            });
            if (total > reservation || usage.outputTokens > request.maxOutputTokens)
              throw new RuntimeError('PROVIDER_TOKEN_METER_OVERRUN');
            break;
          } catch (error) {
            await this.scoped(current, async (tx) => {
              await tx.agentStep.updateMany({
                where: { id: stepId, status: 'RUNNING' },
                data: { status: 'FAILED', output: json({ code: this.code(error) }) },
              });
            });
            if (
              !(error instanceof ProviderError) ||
              !error.transient ||
              attempt === current.config.limits.maxProviderAttempts ||
              signal.aborted
            )
              throw error;
            await delay(
              Math.max(
                error.retryAfterMs,
                current.config.limits.retryBaseMs * 2 ** (attempt - 1) +
                  Math.floor(Math.random() * current.config.limits.retryBaseMs),
              ),
              undefined,
              { signal },
            );
          }
        }
        if (!response) throw new RuntimeError('PROVIDER_NO_RESPONSE');
        state = response.state;
        if (response.calls.length && response.output !== null)
          throw new RuntimeError('MIXED_MODEL_OUTPUT');
        if (response.calls.length) {
          results = [];
          for (const proposed of response.calls) {
            if (!allowlists[current.stage].includes(proposed.name as ToolName))
              throw new RuntimeError('TOOL_NOT_ALLOWED');
            const name = proposed.name as ToolName;
            const input = toolInputs[name].parse(proposed.input);
            const key = `ai-tool:${fingerprint({ runId: current.runId, agent: current.stage, name, input })}`;
            const reserved = await this.scoped(current, async (tx) => {
              await this.fence(tx, current);
              const budget = await tx.workflowRun.findUniqueOrThrow({
                where: { id: current.runId },
              });
              const agentBudget = await tx.agentRun.findUniqueOrThrow({ where: { id: agent.id } });
              if (
                budget.toolCallsUsed >= current.config.limits.maxToolCalls ||
                agentBudget.toolCallsUsed >= current.config.limits.maxToolCallsPerAgent
              )
                throw new RuntimeError('TOOL_CALL_LIMIT');
              await tx.workflowRun.update({
                where: { id: current.runId },
                data: { toolCallsUsed: { increment: 1 } },
              });
              await tx.agentRun.update({
                where: { id: agent.id },
                data: { toolCallsUsed: { increment: 1 } },
              });
              const prior = await tx.toolCall.findUnique({
                where: {
                  organizationId_idempotencyKey: {
                    organizationId: current.actor.organizationId,
                    idempotencyKey: key,
                  },
                },
              });
              if (prior) {
                if (prior.status !== 'COMPLETED') throw new RuntimeError('TOOL_OUTCOME_UNCERTAIN');
                return {
                  callId: null,
                  cached: toolOutputs[name].parse((prior.result as { output: unknown }).output),
                };
              }
              const call = await tx.toolCall.create({
                data: {
                  organizationId: current.actor.organizationId,
                  agentStepId: stepId,
                  name,
                  arguments: json(input),
                  idempotencyKey: key,
                  status: 'RUNNING',
                },
              });
              return { callId: call.id, cached: null };
            });
            const output = reserved.callId
              ? await this.scoped(current, async (tx) => {
                  await this.fence(tx, current);
                  const outcome = await runTool(tx, current, name, input, reserved.callId!);
                  const validated = toolOutputs[name].parse(outcome.output);
                  await tx.toolCall.update({
                    where: { id: reserved.callId! },
                    data: {
                      status: 'COMPLETED',
                      version: { increment: 1 },
                      result: json({
                        output: validated,
                        ...(outcome.trustedData ? { trustedData: outcome.trustedData } : {}),
                      }),
                    },
                  });
                  await this.audit(tx, current.actor, reserved.callId!, 'agent.tool_completed', {
                    runId: current.runId,
                    agent: current.stage,
                    tool: name,
                  });
                  return validated;
                })
              : reserved.cached;
            results.push({ id: proposed.id, name, result: output });
          }
          await this.scoped(current, async (tx) => {
            await this.fence(tx, current);
            await tx.agentStep.update({
              where: { id: stepId },
              data: {
                status: 'COMPLETED',
                output: json({ kind: 'tool_results', tools: results.map((r) => r.name) }),
              },
            });
          });
          continue;
        }
        const handoff = resultSchemas[current.stage].parse(response.output) as Handoff;
        await this.scoped(current, async (tx) => {
          await this.fence(tx, current);
          await validateHandoff(tx, current.actor, current, handoff, agent.id);
          const needsInput =
            handoff.missingInformation.length > 0 ||
            (handoff.agent === 'ORCHESTRATOR' && handoff.classification === 'OTHER') ||
            (handoff.agent === 'VERIFICATION' &&
              (!handoff.readyForApproval ||
                handoff.findings.some((finding) => finding.severity === 'ERROR')));
          const transition = handoffTransition(current.stage, needsInput);
          const status = transition.status;
          await tx.agentStep.update({
            where: { id: stepId },
            data: { status: 'COMPLETED', output: json(handoff) },
          });
          await tx.agentRun.update({
            where: { id: agent.id },
            data: {
              status: needsInput ? 'NEEDS_INPUT' : 'COMPLETED',
              finishedAt: new Date(),
              version: { increment: 1 },
            },
          });
          const advanced = await tx.workflowRun.update({
            where: { id: current.runId },
            data: {
              status,
              stage: transition.stage,
              handoffs: json({ ...current.handoffs, [current.stage]: handoff }),
              leaseOwner: null,
              leaseUntil: null,
              activeStartedAt: null,
              activeDurationMs: { increment: Date.now() - current.startedAt },
              version: { increment: 1 },
              lastError: needsInput ? 'MISSING_INFORMATION' : null,
            },
          });
          if (status === 'QUEUED')
            await this.event(tx, current.actor.organizationId, current.runId, advanced.version);
          if (needsInput)
            await tx.approval.updateMany({
              where: { workflowRunId: current.runId, status: 'PENDING' },
              data: { status: 'INVALIDATED', version: { increment: 1 } },
            });
          await this.audit(tx, current.actor, current.runId, `workflow.${status.toLowerCase()}`, {
            agent: current.stage,
            decision: handoff.decision,
            version: advanced.version,
          });
        });
        this.options.log?.({ runId: current.runId, stage: current.stage, code: 'STAGE_COMPLETED' });
        return { state: 'ADVANCED' };
      }
      throw new RuntimeError('MODEL_TURN_LIMIT');
    } catch (error) {
      const code = this.code(error);
      try {
        await this.scoped(current, async (tx) => {
          const status =
            error instanceof RuntimeError && error.needsInput ? 'NEEDS_INPUT' : 'FAILED';
          const failed = await tx.workflowRun.updateMany({
            where: {
              id: current.runId,
              leaseOwner: current.owner,
              fencingToken: current.fence,
              status: 'RUNNING',
            },
            data: {
              status,
              lastError: code,
              version: { increment: 1 },
              leaseOwner: null,
              leaseUntil: null,
              activeStartedAt: null,
              activeDurationMs: { increment: Math.max(0, Date.now() - current.startedAt) },
            },
          });
          if (!failed.count) return;
          await tx.agentRun.updateMany({
            where: { workflowRunId: current.runId, status: 'RUNNING' },
            data: { status, finishedAt: new Date(), version: { increment: 1 } },
          });
          await tx.agentStep.updateMany({
            where: { agentRun: { workflowRunId: current.runId }, status: 'RUNNING' },
            data: { status: 'FAILED', output: json({ code }) },
          });
          await tx.toolCall.updateMany({
            where: { agentStep: { agentRun: { workflowRunId: current.runId } }, status: 'RUNNING' },
            data: { status: 'FAILED', version: { increment: 1 }, result: json({ code }) },
          });
          await tx.approval.updateMany({
            where: { workflowRunId: current.runId, status: 'PENDING' },
            data: { status: 'INVALIDATED', version: { increment: 1 } },
          });
          await this.audit(tx, current.actor, current.runId, `workflow.${status.toLowerCase()}`, {
            agent: current.stage,
            code,
          });
        });
      } catch (failure) {
        if (!(failure instanceof TenantAccessError)) throw failure;
      }
      this.options.log?.({ runId: current.runId, stage: current.stage, code });
      return { state: code };
    }
  }
  private scoped<T>(lease: Lease, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.tenants.withTenant(
      lease.actor.userId,
      lease.actor.organizationId,
      (tx) => fn(tx),
      writable,
    );
  }
  private async fence(tx: Tx, lease: Lease): Promise<void> {
    const result = await tx.workflowRun.updateMany({
      where: {
        id: lease.runId,
        leaseOwner: lease.owner,
        fencingToken: lease.fence,
        version: lease.version,
        status: 'RUNNING',
        leaseUntil: { gt: new Date() },
      },
      data: { fencingToken: { increment: 0 } },
    });
    if (!result.count) throw new RuntimeError('EXECUTION_LEASE_LOST');
  }
  private async event(tx: Tx, org: string, runId: string, version: number): Promise<void> {
    await tx.outboxEvent.create({
      data: {
        organizationId: org,
        workflowRunId: runId,
        type: 'workflow.execute.v1',
        schemaVersion: 1,
        aggregateId: runId,
        aggregateVersion: version,
        idempotencyKey: `ai-event:${runId}:${version}`,
        payload: {},
      },
    });
  }
  private async audit(
    tx: Tx,
    actor: TenantContext,
    id: string,
    action: string,
    metadata: unknown,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        organizationId: actor.organizationId,
        actorMembershipId: actor.membershipId,
        resourceType: 'Automation',
        resourceId: id,
        correlationId: randomUUID(),
        action,
        metadata: json(metadata),
      },
    });
  }
  private code(error: unknown): string {
    return error instanceof RuntimeError || error instanceof ProviderError
      ? error.code
      : error instanceof z.ZodError
        ? 'STRUCTURED_VALIDATION_FAILED'
        : error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
          ? 'EXECUTION_TIMEOUT'
          : 'EXECUTION_FAILED';
  }
  private async withDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    let handler: (() => void) | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          handler = () => reject(new ProviderError('EXECUTION_TIMEOUT'));
          signal.addEventListener('abort', handler, { once: true });
        }),
      ]);
    } finally {
      if (handler) signal.removeEventListener('abort', handler);
    }
  }
}
