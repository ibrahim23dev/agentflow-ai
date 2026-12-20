import type { AIProvider } from '@agentflow/ai';
import {
  AutomationRuntime,
  runtimeOptions,
  WorkflowDelivery,
  workflowQueues,
  deliveryOptions,
} from '@agentflow/domain';
import { createServer, type Server } from 'node:http';
import { Worker, Queue, UnrecoverableError } from 'bullmq';
import {
  createRedis,
  redisOptions,
  type AppLogger,
  type WorkerEnvironment,
} from '@agentflow/config';
import {
  FOUNDATION_QUEUE,
  infrastructureJobSchema,
  tenantProbeJobSchema,
} from '@agentflow/contracts';
import {
  createDatabase,
  TenantDatabase,
  TenantAccessError,
  TenantRoleError,
} from '@agentflow/database';

export async function startWorker(
  env: WorkerEnvironment,
  logger: AppLogger,
  provider?: AIProvider,
) {
  const database = createDatabase(env.DATABASE_URL, env.DATABASE_POOL_SIZE);
  const tenants = new TenantDatabase(database);
  const probe = createRedis(env.REDIS_URL);
  probe.on('error', () =>
    logger.warn({ code: 'REDIS_CONNECTION_ERROR' }, 'Worker dependency unavailable'),
  );
  const worker = new Worker(
    FOUNDATION_QUEUE,
    async (job) => {
      if (job.name === 'tenant-probe') {
        const execution = tenantProbeJobSchema.safeParse(job.data);
        if (!execution.success) throw new UnrecoverableError('Invalid tenant job');
        try {
          return await tenants.withExecution(execution.data.eventId, async (_tx, context) => {
            void _tx;
            logger.info(
              {
                jobId: job.id,
                organizationId: context.organizationId,
                workflowRunId: context.workflowRunId,
              },
              'Authorized tenant execution',
            );
            return { status: 'ok', organizationId: context.organizationId };
          });
        } catch (error) {
          if (error instanceof TenantAccessError || error instanceof TenantRoleError)
            throw new UnrecoverableError('Tenant execution denied');
          throw error;
        }
      }
      const parsed = infrastructureJobSchema.safeParse(job.data);
      if (job.name !== 'ping' || !parsed.success)
        throw new UnrecoverableError('Unsupported infrastructure job');
      logger.info(
        { jobId: job.id, correlationId: parsed.data.correlationId },
        'Infrastructure job completed',
      );
      return { status: 'ok' };
    },
    {
      connection: redisOptions(env.REDIS_URL, true),
      prefix: env.QUEUE_PREFIX,
      concurrency: env.WORKER_CONCURRENCY,
    },
  );
  worker.on('error', () =>
    logger.error({ code: 'WORKER_CONNECTION_ERROR' }, 'Worker connection error'),
  );
  worker.on('failed', (job) =>
    logger.warn({ jobId: job?.id, code: 'JOB_FAILED' }, 'Infrastructure job failed'),
  );
  const shutdown = new AbortController();
  const options = runtimeOptions(env);
  if (provider) options.provider = provider;
  options.log = (event) => logger.info(event, 'Agent runtime event');
  const automation = new AutomationRuntime(database, options);
  const delivery = new WorkflowDelivery(database, automation, deliveryOptions(env));
  const concurrencies = [
    env.INBOUND_CONCURRENCY,
    env.AGENT_CONCURRENCY,
    env.QUOTATION_CONCURRENCY,
    env.NOTIFICATIONS_CONCURRENCY,
    env.FOLLOW_UPS_CONCURRENCY,
  ];
  const queues = workflowQueues.map((name) => {
    const queue = new Queue(name, {
      connection: redisOptions(env.REDIS_URL),
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions: {
        attempts: env.JOB_MAX_ATTEMPTS,
        backoff: { type: 'exponential', delay: env.JOB_BACKOFF_MS, jitter: 0.5 },
        removeOnComplete: 100,
        removeOnFail: false,
      },
    });
    queue.on('error', () =>
      logger.warn({ queue: name, code: 'QUEUE_UNAVAILABLE' }, 'Workflow queue unavailable'),
    );
    return queue;
  });
  const workers = workflowQueues.map((name, index) => {
    const instance = new Worker(
      name,
      async (job) => {
        const input = tenantProbeJobSchema.safeParse(job.data);
        if (job.name !== 'execute' || !input.success)
          throw new UnrecoverableError('Invalid workflow event');
        const result = await delivery.process(input.data.eventId, name, shutdown.signal);
        logger.info(
          { jobId: job.id, queue: name, code: result.state },
          'Workflow delivery completed',
        );
        await job.updateProgress({ state: result.state });
        return result;
      },
      {
        connection: redisOptions(env.REDIS_URL, true),
        prefix: env.QUEUE_PREFIX,
        concurrency: concurrencies[index],
        maxStalledCount: 1,
      },
    );
    instance.on('error', () =>
      logger.error({ queue: name, code: 'WORKFLOW_WORKER_ERROR' }, 'Workflow worker error'),
    );
    instance.on('failed', (job) =>
      logger.warn(
        { queue: name, jobId: job?.id, code: 'WORKFLOW_JOB_FAILED' },
        'Workflow job failed; durable ledger retained',
      ),
    );
    return instance;
  });
  let closing = false;
  let dispatching = false;
  const dispatch = async () => {
    if (closing || dispatching) return;
    dispatching = true;
    try {
      for (const eventId of await delivery.pending()) {
        const route = await delivery.route(eventId);
        const queue = queues[workflowQueues.indexOf(route.queue)]!;
        const jobId = `${eventId}-${route.deliveryAttempt}-${route.manualRetries}`;
        const old = await queue.getJob(jobId);
        if (old && ['completed', 'failed'].includes(await old.getState())) await old.remove();
        await queue.add('execute', { eventId }, { jobId });
        await delivery.published(eventId);
        logger.info(
          { eventId, queue: route.queue, correlationId: route.correlationId },
          'Outbox event published',
        );
      }
    } catch {
      logger.warn({ code: 'AUTOMATION_DISPATCH_UNAVAILABLE' }, 'Automation dispatch deferred');
    } finally {
      dispatching = false;
    }
  };
  let dispatchTask: Promise<void> | undefined;
  const dispatcher = setInterval(() => {
    dispatchTask = dispatch();
  }, 1000);
  dispatcher.unref();
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'GET' || !['/health/live', '/health/ready'].includes(req.url ?? '')) {
        res.writeHead(404).end();
        return;
      }
      let ready = !closing;
      if (req.url === '/health/ready') {
        const results = await Promise.allSettled([database.$queryRaw`SELECT 1`, probe.ping()]);
        ready =
          ready &&
          workers.every((instance) => instance.isRunning()) &&
          worker.isRunning() &&
          results.every((r) => r.status === 'fulfilled');
      }
      res.writeHead(ready ? 200 : 503, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ status: ready ? 'ok' : 'not_ready' }));
    })().catch(() => {
      if (!res.headersSent) res.writeHead(503);
      res.end();
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(env.WORKER_PORT, env.WORKER_HOST, resolve);
    });
  } catch (error) {
    clearInterval(dispatcher);
    shutdown.abort();
    await Promise.all(workers.map((instance) => instance.close(true)));
    await Promise.all(queues.map((queue) => queue.close()));
    await worker.close(true);
    probe.disconnect();
    await database.$disconnect();
    throw error;
  }
  logger.info({ port: env.WORKER_PORT }, 'Worker probe server listening');
  const closeServer = (instance: Server) =>
    new Promise<void>((resolve) => {
      instance.close(() => resolve());
      instance.closeIdleConnections();
    });
  return {
    worker,
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(dispatcher);
      shutdown.abort();
      await dispatchTask;
      await closeServer(server);
      await Promise.all([worker.close(), ...workers.map((instance) => instance.close())]);
      await Promise.all(queues.map((queue) => queue.close()));
      probe.disconnect();
      await database.$disconnect();
    },
  };
}
