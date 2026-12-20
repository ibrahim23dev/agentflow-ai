import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { TextDecoder } from 'node:util';
import { createServer, connect } from 'node:net';
import { Queue } from 'bullmq';
import { createDatabase } from '@agentflow/database';
import { AutomationRuntime, WorkflowDelivery, routeQueue } from '@agentflow/domain';
import { DeterministicMockProvider, ProviderError, defaultLimits } from '@agentflow/ai';
import { redisOptions } from '@agentflow/config';
import { TenantService } from '../apps/api/dist/tenancy/tenant.service.js';
import { seedDemo } from './seed-demo.mjs';
import { Client } from './testing/http-client.mjs';
if (existsSync('.env.auth-test')) process.loadEnvFile('.env.auth-test');
const url = process.env.AUTH_TEST_DATABASE_URL,
  migrationUrl = process.env.AUTH_TEST_MIGRATION_DATABASE_URL;
if (
  !url ||
  !migrationUrl ||
  !/^\/agentflow_auth_test_[a-zA-Z0-9_]+$/.test(new URL(url).pathname) ||
  new URL(url).pathname === new URL(process.env.DATABASE_URL).pathname ||
  new URL(url).pathname !== new URL(migrationUrl).pathname
)
  throw new Error('Explicit isolated test database required');
assert.equal(
  spawnSync('pnpm', ['--filter', '@agentflow/database', 'db:migrate'], {
    env: { ...process.env, DATABASE_URL: url, MIGRATION_DATABASE_URL: migrationUrl },
    stdio: 'inherit',
  }).status,
  0,
);
const namespace = `async-${randomUUID().slice(0, 8)}`,
  password = randomBytes(24).toString('base64url');
const [a, b] = await seedDemo(migrationUrl, password, namespace);
const admin = createDatabase(migrationUrl),
  database = createDatabase(url);
const opts = {
  provider: new DeterministicMockProvider(),
  model: 'deterministic-mock-v1',
  limits: { ...defaultLimits, retryBaseMs: 1 },
  usageCurrency: 'USD',
};
const runtime = new AutomationRuntime(database, opts);
const deliveryOpts = {
  maxAttempts: 3,
  backoffMs: 20,
  timeoutMs: 500,
  sandboxEnabled: true,
  mailpitUrl: 'http://127.0.0.1:18025',
};
const delivery = new WorkflowDelivery(database, runtime, deliveryOpts);
const decision = new TenantService({ tenants: runtime.tenants });
const children = [],
  queues = [],
  sockets = new Set();
let interrupted = false;
const redisURL = new URL(process.env.REDIS_URL);
const proxy = createServer((socket) => {
  if (interrupted) {
    socket.destroy();
    return;
  }
  const remote = connect(Number(redisURL.port), redisURL.hostname);
  sockets.add(socket);
  sockets.add(remote);
  socket.on('error', () => remote.destroy());
  remote.on('error', () => socket.destroy());
  socket.on('close', () => {
    remote.destroy();
    sockets.delete(socket);
  });
  remote.on('close', () => sockets.delete(remote));
  socket.pipe(remote);
  remote.pipe(socket);
});
await new Promise((resolve) => proxy.listen(16480, '127.0.0.1', resolve));
const proxied = new URL(process.env.REDIS_URL);
proxied.hostname = '127.0.0.1';
proxied.port = '16480';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, label) {
  for (let i = 0; i < 250; i++) {
    const v = await fn();
    if (v) return v;
    await delay(100);
  }
  throw new Error(`Timeout: ${label}`);
}
function child(app, fault) {
  const proc = spawn(
    process.execPath,
    [fault ? 'scripts/testing/fault-worker.mjs' : `apps/${app}/dist/main.js`],
    {
      env: {
        ...process.env,
        DATABASE_URL: url,
        AI_PROVIDER: 'mock',
        OPENAI_API_KEY: '',
        API_PORT: '13031',
        WORKER_PORT: '13032',
        QUEUE_PREFIX: namespace,
        REDIS_URL: app === 'worker' ? proxied.toString() : process.env.REDIS_URL,
        LOG_LEVEL: 'silent',
        RATE_LIMIT_MAX: '100000',
        AUTH_LOGIN_RATE_LIMIT: '100',
        SANDBOX_EMAIL_ENABLED: 'true',
        TEST_FAULT: fault ?? '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  proc.stdout.on('data', (data) => (logs += data.toString()));
  proc.stderr.on('data', (data) => (logs += data.toString()));
  children.push(proc);
  return { proc, logs: () => logs };
}
async function stop(instance, signal = 'SIGTERM') {
  if (instance.proc.exitCode === null && instance.proc.signalCode === null) {
    const ended = once(instance.proc, 'exit');
    instance.proc.kill(signal);
    await ended;
  }
}
async function ready(instance, port) {
  await until(async () => {
    if (instance.proc.exitCode !== null) throw new Error(instance.logs());
    try {
      return (
        await fetch(`http://127.0.0.1:${port}/${port === 13031 ? 'api/v1/' : ''}health/ready`)
      ).ok;
    } catch {
      return false;
    }
  }, 'service ready');
}
const row = (id) => admin.workflowRun.findUniqueOrThrow({ where: { id } });
const event = async (id) => {
  const run = await row(id);
  return admin.outboxEvent.findFirstOrThrow({
    where: { workflowRunId: id, type: 'workflow.execute.v1', aggregateVersion: run.version },
  });
};
let workflow;
const request = () => ({
  workflowId: workflow.id,
  text: '2 x DEMO-001',
  senderEmail: 'customer@cedar.example',
  untrustedContent: [],
});
const submit = async (engine = runtime) =>
  (await engine.submit(a.users.OPERATOR.id, a.organization.id, request(), randomUUID())).runId;
async function drive(id, service = delivery) {
  for (let i = 0; i < 8; i++) {
    const run = await row(id);
    if (!['QUEUED', 'RUNNING'].includes(run.status)) return run;
    const job = await event(id);
    await service.process(job.id, routeQueue(job.type, run.stage));
  }
  throw new Error('Did not stop');
}
let groups = 0;
const pass = (message) => {
  groups++;
  console.log(`PASS ${message}`);
};
try {
  assert.ok(
    (await fetch('http://127.0.0.1:18025/api/v1/messages')).ok,
    'Start Mailpit sandbox profile',
  );
  workflow = await runtime.configure(a.users.OWNER.id, a.organization.id, {
    currency: 'MYR',
    roundingScale: 2,
    roundingMode: 'HALF_UP',
    requireKnownInventory: false,
  });
  const happy = await submit();
  const first = await event(happy);
  await Promise.all([
    delivery.process(first.id, 'inbound-requests'),
    delivery.process(first.id, 'inbound-requests'),
  ]);
  assert.equal((await drive(happy)).status, 'WAITING_APPROVAL');
  const approval = await admin.approval.findFirstOrThrow({ where: { workflowRunId: happy } });
  await decision.decide(
    a.users.OWNER.id,
    a.organization.id,
    approval.id,
    { decision: 'APPROVE', reason: 'Fictional sandbox review' },
    1,
    randomUUID(),
    randomUUID(),
  );
  assert.equal((await drive(happy)).status, 'COMPLETED');
  assert.equal(await admin.lead.count({ where: { idempotencyKey: `ai-lead:${happy}` } }), 1);
  assert.equal(await admin.quotation.count({ where: { idempotencyKey: `ai-quote:${happy}` } }), 1);
  await delivery.process(first.id, 'inbound-requests');
  pass('Five queue routes and concurrent/stale delivery preserve one lead and quotation');
  // Commit the workflow transition without the delivery callback, as if the worker died in between.
  const ackRun = await submit();
  const ackEvent = await event(ackRun);
  await runtime.process(ackEvent.id);
  assert.ok((await delivery.pending()).length <= 50);
  await delivery.process(ackEvent.id, 'inbound-requests');
  assert.equal(
    (await admin.outboxEvent.findUniqueOrThrow({ where: { id: ackEvent.id } })).deliveryStatus,
    'SUCCEEDED',
  );
  await runtime.cancel(a.users.OWNER.id, a.organization.id, ackRun);

  const send = await delivery.enqueue(
    a.users.OWNER.id,
    a.organization.id,
    happy,
    'sandbox.email.v1',
    {},
    randomUUID(),
  );
  const again = await delivery.enqueue(
    a.users.OWNER.id,
    a.organization.id,
    happy,
    'sandbox.email.v1',
    {},
    randomUUID(),
  );
  assert.equal(send.id, again.id);
  await Promise.all([
    delivery.process(send.id, 'notifications'),
    delivery.process(send.id, 'notifications'),
  ]);
  const captured = await admin.outboxEvent.findUniqueOrThrow({ where: { id: send.id } });
  assert.equal(captured.deliveryStatus, 'SUCCEEDED', captured.deliveryError);
  assert.ok(captured.sandboxReceipt);
  await delivery.process(send.id, 'notifications');
  const mail = await (
    await fetch(`http://127.0.0.1:18025/api/v1/message/${captured.sandboxReceipt}`)
  ).json();
  assert.equal(mail.To[0].Address, 'sandbox@agentflow.example');
  assert.equal(
    await admin.auditLog.count({ where: { resourceId: send.id, action: 'sandbox.send_started' } }),
    1,
  );
  await assert.rejects(
    delivery.retry(a.users.OWNER.id, a.organization.id, send.id, {
      version: (await row(happy)).version,
      reason: 'Unsafe resend',
    }),
    /RETRY_UNSAFE/,
  );
  const disabled = new WorkflowDelivery(database, runtime, {
    ...deliveryOpts,
    sandboxEnabled: false,
  });
  await assert.rejects(
    disabled.enqueue(
      a.users.OWNER.id,
      a.organization.id,
      happy,
      'sandbox.email.v1',
      {},
      randomUUID(),
    ),
    /SANDBOX_EMAIL_DISABLED/,
  );
  pass(
    'Mailpit captures once to fixed sandbox recipient; disabled delivery and sent-job retry are blocked',
  );
  const uncertainRun = await submit();
  await drive(uncertainRun);
  const uncertainApproval = await admin.approval.findFirstOrThrow({
    where: { workflowRunId: uncertainRun },
  });
  await decision.decide(
    a.users.OWNER.id,
    a.organization.id,
    uncertainApproval.id,
    { decision: 'APPROVE', reason: 'Fictional lost acknowledgment capture' },
    1,
    randomUUID(),
    randomUUID(),
  );
  await drive(uncertainRun);
  const uncertain = await delivery.enqueue(
    a.users.OWNER.id,
    a.organization.id,
    uncertainRun,
    'sandbox.email.v1',
    {},
    randomUUID(),
  );
  const originalFetch = globalThis.fetch;
  let captures = 0;
  globalThis.fetch = async (...args) => {
    captures++;
    const response = await originalFetch(...args);
    assert.ok(response.ok);
    throw new Error('Simulated acknowledgment loss after capture');
  };
  try {
    await assert.rejects(delivery.process(uncertain.id, 'notifications'));
  } finally {
    globalThis.fetch = originalFetch;
  }
  await delivery.process(uncertain.id, 'notifications');
  assert.equal(captures, 1);
  const uncertainJob = await admin.outboxEvent.findUniqueOrThrow({ where: { id: uncertain.id } });
  assert.equal(uncertainJob.deliveryStatus, 'DEAD');
  assert.equal(uncertainJob.deliveryError, 'DELIVERY_UNKNOWN');
  await assert.rejects(
    delivery.retry(a.users.OWNER.id, a.organization.id, uncertain.id, {
      version: (await row(uncertainRun)).version,
      reason: 'Never repeat uncertain delivery',
    }),
    /RETRY_UNSAFE/,
  );
  const uncertainQuote = await admin.quotation.findUniqueOrThrow({
    where: { id: uncertainApproval.quotationId },
  });
  const messages = await (await fetch('http://127.0.0.1:18025/api/v1/messages?limit=500')).json();
  assert.equal(
    messages.messages.filter((message) => message.Subject === `Quotation ${uncertainQuote.number}`)
      .length,
    1,
  );
  pass(
    'Lost Mailpit acknowledgment remains a durable unknown dead letter and is never automatically resent',
  );
  const reminder = await delivery.enqueue(
    a.users.MANAGER.id,
    a.organization.id,
    happy,
    'followup.reminder.v1',
    { at: new Date(Date.now() + 100).toISOString() },
    randomUUID(),
  );
  await delay(120);
  await delivery.process(reminder.id, 'follow-ups');
  await delivery.process(reminder.id, 'follow-ups');
  assert.equal(
    await admin.auditLog.count({ where: { resourceId: reminder.id, action: 'followup.ready' } }),
    1,
  );
  const cancelled = await delivery.enqueue(
    a.users.MANAGER.id,
    a.organization.id,
    happy,
    'followup.reminder.v1',
    { at: new Date(Date.now() + 10000).toISOString() },
    randomUUID(),
  );
  await delivery.cancel(a.users.MANAGER.id, a.organization.id, cancelled.id);
  assert.equal(
    (await admin.outboxEvent.findUniqueOrThrow({ where: { id: cancelled.id } })).deliveryStatus,
    'CANCELLED',
  );
  await assert.rejects(delivery.inspect(b.users.OWNER.id, b.organization.id, happy));
  await assert.rejects(
    delivery.retry(a.users.VIEWER.id, a.organization.id, cancelled.id, {
      version: 1,
      reason: 'Forbidden retry',
    }),
  );
  pass(
    'Delayed internal reminders are idempotent/cancellable and recovery inspection is tenant/role scoped',
  );
  class Timeout extends DeterministicMockProvider {
    async respond() {
      throw new ProviderError('EXECUTION_TIMEOUT');
    }
  }
  const timeoutEngine = new AutomationRuntime(database, { ...opts, provider: new Timeout() });
  const timeoutDelivery = new WorkflowDelivery(database, timeoutEngine, deliveryOpts);
  const timeout = await submit(timeoutEngine);
  await drive(timeout, timeoutDelivery);
  const dead = await admin.outboxEvent.findFirstOrThrow({
    where: { workflowRunId: timeout, type: 'workflow.execute.v1' },
  });
  assert.equal(dead.deliveryStatus, 'DEAD');
  assert.equal(dead.deliveryError, 'EXECUTION_TIMEOUT');
  const recovered = await delivery.retry(a.users.OWNER.id, a.organization.id, dead.id, {
    version: (await row(timeout)).version,
    reason: 'Synthetic provider timeout resolved',
  });
  assert.notEqual(recovered.id, dead.id);
  assert.equal((await drive(timeout)).status, 'WAITING_APPROVAL');
  assert.equal(await admin.lead.count({ where: { idempotencyKey: `ai-lead:${timeout}` } }), 1);
  pass(
    'Simulated OpenAI timeout dead-letters with unknown usage; controlled safe retry retains history and budgets',
  );
  class RateLimit extends DeterministicMockProvider {
    count = 0;
    async respond(req) {
      if (this.count++ === 0) throw new ProviderError('PROVIDER_REQUEST_FAILED', true, 10);
      return super.respond(req);
    }
  }
  const rateEngine = new AutomationRuntime(database, { ...opts, provider: new RateLimit() });
  const rate = await submit(rateEngine);
  await drive(rate, new WorkflowDelivery(database, rateEngine, deliveryOpts));
  assert.equal((await row(rate)).status, 'WAITING_APPROVAL');
  assert.ok((await row(rate)).tokensReserved > 0);
  pass('Simulated rate limit respects bounded retry and retains uncertain token reservation');
  class Invalid extends DeterministicMockProvider {
    async respond(req) {
      return { ...(await super.respond(req)), calls: [], output: { arbitrary: 'invalid' } };
    }
  }
  const invalidEngine = new AutomationRuntime(database, { ...opts, provider: new Invalid() });
  const invalid = await submit(invalidEngine);
  await drive(invalid, new WorkflowDelivery(database, invalidEngine, deliveryOpts));
  const invalidJob = await admin.outboxEvent.findFirstOrThrow({
    where: { workflowRunId: invalid },
  });
  assert.equal(invalidJob.deliveryStatus, 'DEAD');
  await assert.rejects(
    delivery.retry(a.users.OWNER.id, a.organization.id, invalidJob.id, {
      version: (await row(invalid)).version,
      reason: 'Do not regenerate invalid output',
    }),
    /RETRY_UNSAFE/,
  );
  pass('Invalid model output is inspectable and cannot enter uncontrolled regeneration');
  const rejected = await submit();
  await drive(rejected);
  const rejectApproval = await admin.approval.findFirstOrThrow({
    where: { workflowRunId: rejected },
  });
  await decision.decide(
    a.users.OWNER.id,
    a.organization.id,
    rejectApproval.id,
    { decision: 'REJECT', reason: 'Fictional rejection' },
    1,
    randomUUID(),
    randomUUID(),
  );
  assert.equal((await row(rejected)).status, 'REJECTED');
  await assert.rejects(
    delivery.enqueue(
      a.users.OWNER.id,
      a.organization.id,
      rejected,
      'sandbox.email.v1',
      {},
      randomUUID(),
    ),
  );
  assert.equal(
    await admin.message.count({ where: { externalReference: `ai-draft:${rejected}` } }),
    0,
  );
  pass('Approval rejection prevents notification scheduling and communication');
  const api = child('api');
  await ready(api, 13031);
  const owner = new Client('http://127.0.0.1:13031/api/v1');
  await owner.send('/auth/csrf');
  assert.equal(
    (
      await owner.send('/auth/login', {
        method: 'POST',
        body: { email: a.users.OWNER.email, password },
      })
    ).status,
    200,
  );
  const path = `/organizations/${a.organization.id}/automation`;
  assert.equal((await owner.send(`${path}/runs/${happy}/jobs`)).status, 200);
  assert.equal((await owner.send(`${path}/jobs/${send.id}`)).body.data.deliveryStatus, 'SUCCEEDED');
  await assert.rejects(delivery.inspectJob(b.users.OWNER.id, b.organization.id, send.id));
  const progress = await fetch(`http://127.0.0.1:13031/api/v1${path}/runs/${happy}/progress`, {
    headers: { Cookie: [...owner.jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(progress.status, 200);
  assert.match(progress.headers.get('content-type'), /text\/event-stream/);
  const reader = progress.body.getReader();
  let frame = '';
  while (!frame.includes('event: progress')) {
    const next = await reader.read();
    if (next.done) break;
    frame += new TextDecoder().decode(next.value);
  }
  assert.match(frame, /event: progress/);
  await reader.cancel();
  pass('Authenticated job inspection and SSE emit current workflow progress');
  let worker = child('worker');
  await ready(worker, 13032);
  interrupted = true;
  for (const socket of sockets) socket.destroy();
  await until(async () => {
    try {
      return (await fetch('http://127.0.0.1:13032/health/ready')).status === 503;
    } catch {
      return false;
    }
  }, 'Redis-down readiness');
  const accepted = await owner.send(`${path}/requests`, {
    method: 'POST',
    body: request(),
    headers: { 'Idempotency-Key': randomUUID() },
  });
  assert.equal(accepted.status, 202);
  const redisRun = accepted.body.data.runId;
  await delay(1200);
  assert.equal((await row(redisRun)).status, 'QUEUED');
  interrupted = false;
  await ready(worker, 13032);
  await until(
    async () => (await row(redisRun)).status === 'WAITING_APPROVAL',
    'Redis recovery execution',
  );
  const queue = new Queue('inbound-requests', {
    connection: redisOptions(process.env.REDIS_URL),
    prefix: namespace,
  });
  queues.push(queue);
  const inbound = await admin.outboxEvent.findFirstOrThrow({
    where: { workflowRunId: redisRun, aggregateVersion: 1 },
  });
  await queue.add('execute', { eventId: inbound.id }, { jobId: randomUUID() });
  await delay(500);
  assert.equal(await admin.lead.count({ where: { idempotencyKey: `ai-lead:${redisRun}` } }), 1);
  pass(
    'Real Redis connection interruption preserves SQL outbox; reconnect and duplicate BullMQ delivery create one lead',
  );
  await stop(worker);
  worker = child('worker', 'hang');
  await ready(worker, 13032);
  const restart = await submit();
  await until(() => worker.logs().includes('TEST_PROVIDER_STARTED'), 'active CRM provider');
  await stop(worker, 'SIGKILL');
  // Simulate elapsed wall time without waiting the full configured active deadline.
  await admin.workflowRun.update({
    where: { id: restart },
    data: { leaseUntil: new Date(0), activeStartedAt: new Date(Date.now() - 130000) },
  });
  await admin.outboxEvent.updateMany({
    where: { workflowRunId: restart, deliveryStatus: 'RUNNING' },
    data: { leaseUntil: new Date(0) },
  });
  worker = child('worker');
  await ready(worker, 13032);
  await until(async () => (await row(restart)).status === 'FAILED', 'restart fail-closed recovery');
  assert.equal((await row(restart)).lastError, 'EXECUTION_TIMEOUT');
  assert.equal(await admin.lead.count({ where: { idempotencyKey: `ai-lead:${restart}` } }), 0);
  assert.equal(
    await admin.quotation.count({ where: { idempotencyKey: `ai-quote:${restart}` } }),
    0,
  );
  pass(
    'SIGKILL during inference and actual worker restart reject expired work without repeating uncertain effects',
  );
  console.log(
    `Async integration: ${groups} groups passed; fixtures and Mailpit captures retained; no database reset or real email delivery.`,
  );
} finally {
  interrupted = false;
  for (const proc of children.reverse())
    if (proc.exitCode === null && proc.signalCode === null) {
      const ended = once(proc, 'exit');
      proc.kill('SIGTERM');
      await ended;
    }
  await Promise.allSettled(queues.map((queue) => queue.close()));
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => proxy.close(resolve));
  await Promise.allSettled([admin.$disconnect(), database.$disconnect()]);
}
