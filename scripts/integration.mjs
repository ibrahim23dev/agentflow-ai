import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { Queue, QueueEvents } from 'bullmq';
import { createDatabase } from '@agentflow/database';
import {
  apiEnvironmentSchema,
  parseEnvironment,
  createRedis,
  redisOptions,
} from '@agentflow/config';
import { RateLimitGuard } from '../apps/api/dist/common/rate-limit.guard.js';
import { FOUNDATION_QUEUE } from '@agentflow/contracts';

if (!process.env.DATABASE_URL || !process.env.REDIS_URL)
  throw new Error('DATABASE_URL and REDIS_URL required; integration is not skipped');
const database = createDatabase(process.env.DATABASE_URL);
const prefix = `integration-${randomUUID()}`;
const connection = redisOptions(process.env.REDIS_URL);
const queue = new Queue(FOUNDATION_QUEUE, { connection, prefix });
const events = new QueueEvents(FOUNDATION_QUEUE, {
  connection: redisOptions(process.env.REDIS_URL, true),
  prefix,
});
queue.on('error', () => {});
events.on('error', () => {});
const children = [];
let rateRedis;
function start(app, overrides) {
  const child = spawn(process.execPath, [`apps/${app}/dist/main.js`], {
    env: { ...process.env, QUEUE_PREFIX: prefix, LOG_LEVEL: 'info', ...overrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const instance = { app, child, logs: '' };
  child.stdout.on('data', (chunk) => {
    instance.logs += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    instance.logs += chunk.toString();
  });
  children.push(instance);
  return instance;
}
async function waitFor(url, instance) {
  for (let i = 0; i < 60; i++) {
    if (instance.child.exitCode !== null)
      throw new Error(`${instance.app} exited before health check`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (response.ok) return;
    } catch {
      /* startup */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Service did not become healthy: ${url}`);
}
try {
  const result = await database.$queryRaw`SELECT 1 AS value`;
  assert.equal(result[0].value, 1);
  const privileges =
    await database.$queryRaw`SELECT rolsuper, rolbypassrls, rolcreatedb FROM pg_roles WHERE rolname = current_user`;
  assert.equal(privileges[0].rolsuper, false);
  assert.equal(privileges[0].rolbypassrls, false);
  assert.equal(privileges[0].rolcreatedb, false);
  console.log('PASS real Prisma adapter SELECT 1 and restricted runtime role');

  rateRedis = createRedis(process.env.REDIS_URL);
  rateRedis.on('error', () => {});
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Rate limit Redis connection timeout')),
      3000,
    );
    rateRedis.once('ready', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  const rateEnv = parseEnvironment(apiEnvironmentSchema, {
    ...process.env,
    QUEUE_PREFIX: prefix,
    RATE_LIMIT_MAX: '1',
  });
  const headers = {};
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({ path: '/integration-only', ip: '127.0.0.1' }),
      getResponse: () => ({
        setHeader: (name, value) => {
          headers[name] = value;
        },
      }),
    }),
  };
  await new RateLimitGuard(rateEnv, { redis: rateRedis }).canActivate(context);
  await assert.rejects(
    new RateLimitGuard(rateEnv, { redis: rateRedis }).canActivate(context),
    (error) => error.getStatus() === 429,
  );
  assert.ok(headers['Retry-After'] >= 1);
  await rateRedis.del(`${prefix}:rate:127.0.0.1`);
  console.log('PASS Redis rate limit shared across guard instances and Retry-After');

  const api = start('api', { API_PORT: '13001', SWAGGER_ENABLED: 'true' });
  const worker = start('worker', { WORKER_PORT: '13002' });
  await waitFor('http://127.0.0.1:13001/api/v1/health/ready', api);
  await waitFor('http://127.0.0.1:13002/health/ready', worker);
  for (const url of [
    'http://127.0.0.1:13001/api/v1/health/live',
    'http://127.0.0.1:13002/health/live',
  ]) {
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  }
  const trace = randomUUID();
  const correlated = await fetch('http://127.0.0.1:13001/api/v1/health/live', {
    headers: { 'X-Request-Id': trace },
  });
  assert.equal(correlated.headers.get('x-request-id'), trace);
  const openapi = await (await fetch('http://127.0.0.1:13001/api/openapi.json')).json();
  assert.ok(openapi.paths['/api/v1/health/ready']);
  assert.ok(openapi.components.schemas.Problem);
  console.log('PASS live API/worker liveness/readiness, HTTP correlation ID and OpenAPI');

  const unreachable = new URL(process.env.DATABASE_URL);
  unreachable.port = '1';
  const degraded = start('api', {
    API_PORT: '13003',
    DATABASE_URL: unreachable.href,
    SWAGGER_ENABLED: 'false',
  });
  await waitFor('http://127.0.0.1:13003/api/v1/health/live', degraded);
  const unavailable = await fetch('http://127.0.0.1:13003/api/v1/health/ready');
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'NOT_READY');
  console.log('PASS real API dependency failure: live=200, ready=503');

  await events.waitUntilReady();
  const correlationId = randomUUID();
  const job = await queue.add(
    'ping',
    { schemaVersion: 1, correlationId },
    { removeOnComplete: true, removeOnFail: true },
  );
  assert.deepEqual(await job.waitUntilFinished(events, 10000), { status: 'ok' });
  assert.ok(worker.logs.includes(correlationId), 'Worker logs must include job correlation ID');
  const invalid = await queue.add(
    'unknown',
    { schemaVersion: 1, correlationId },
    { attempts: 3, removeOnFail: true },
  );
  await assert.rejects(invalid.waitUntilFinished(events, 10000), /Unsupported infrastructure job/);
  console.log('PASS BullMQ round trip, job correlation log and invalid-job rejection');
} finally {
  try {
    for (const { app, child } of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        const [code, signal] = await exited;
        assert.ok(
          code === 0 || (app === 'api' && signal === 'SIGTERM'),
          `${app} must shut down cleanly`,
        );
      }
    }
    console.log('PASS API and worker SIGTERM shutdown');
  } finally {
    try {
      await queue.obliterate({ force: true });
    } finally {
      rateRedis?.disconnect();
      await Promise.allSettled([events.close(), queue.close(), database.$disconnect()]);
    }
  }
}
