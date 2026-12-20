import assert from 'node:assert/strict';
import { TextEncoder } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createDatabase, TenantDatabase } from '@agentflow/database';
import { Queue, QueueEvents } from 'bullmq';
import { redisOptions } from '@agentflow/config';
import { FOUNDATION_QUEUE } from '@agentflow/contracts';
import { seedDemo } from './seed-demo.mjs';
import { SignJWT } from 'jose';

if (existsSync('.env.auth-test')) process.loadEnvFile('.env.auth-test');
const runtimeUrl = process.env.AUTH_TEST_DATABASE_URL;
const migrationUrl = process.env.AUTH_TEST_MIGRATION_DATABASE_URL;
if (!runtimeUrl || !migrationUrl)
  throw new Error(
    'Explicit AUTH_TEST_DATABASE_URL and AUTH_TEST_MIGRATION_DATABASE_URL required; tests are not skipped',
  );
const target = new URL(runtimeUrl);
const migrationTarget = new URL(migrationUrl);
if (
  !/^\/agentflow_auth_test_[a-zA-Z0-9_]+$/.test(target.pathname) ||
  target.pathname !== migrationTarget.pathname ||
  target.hostname !== migrationTarget.hostname ||
  target.port !== migrationTarget.port ||
  target.pathname === new URL(process.env.DATABASE_URL).pathname
)
  throw new Error('Refusing to test against a non-isolated database');
const migration = spawnSync('pnpm', ['--filter', '@agentflow/database', 'db:migrate'], {
  env: { ...process.env, DATABASE_URL: runtimeUrl, MIGRATION_DATABASE_URL: migrationUrl },
  stdio: 'inherit',
});
assert.equal(migration.status, 0, 'Additive test migration must succeed');
const namespace = `test-${randomUUID().slice(0, 8)}`;
const password = randomBytes(24).toString('base64url');
const [a, b] = await seedDemo(migrationUrl, password, namespace);
const admin = createDatabase(migrationUrl);
const runtime = createDatabase(runtimeUrl, 2);
const tenants = new TenantDatabase(runtime);
const origin = 'http://localhost:3000';
const base = 'http://127.0.0.1:13011/api/v1';
const prefix = `auth-${randomUUID().slice(0, 8)}`;
const children = [];
let groups = 0;
const pass = (message) => {
  groups++;
  console.log(`PASS ${message}`);
};
function start(app, overrides) {
  const child = spawn(process.execPath, [`apps/${app}/dist/main.js`], {
    env: {
      ...process.env,
      DATABASE_URL: runtimeUrl,
      QUEUE_PREFIX: prefix,
      RATE_LIMIT_MAX: '100000',
      AUTH_LOGIN_RATE_LIMIT: '100',
      API_PORT: '13011',
      WORKER_PORT: '13012',
      AUTH_COOKIE_SECURE: 'false',
      LOG_LEVEL: 'silent',
      ...overrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (data) => {
    output += data.toString();
  });
  child.stderr.on('data', (data) => {
    output += data.toString();
  });
  children.push({ child, app });
  return { child, output: () => output };
}
async function waitFor(url, instance) {
  for (let i = 0; i < 80; i++) {
    if (instance.child.exitCode !== null)
      throw new Error(`Service exited: ${instance.output().slice(-1000)}`);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(3000) })).ok) return;
    } catch {
      /* startup */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Service did not become healthy: ${url}`);
}
class Client {
  constructor(url = base) {
    this.base = url;
    this.jar = new Map();
    this.csrf = undefined;
    this.access = undefined;
  }
  clone() {
    const other = new Client(this.base);
    other.jar = new Map(this.jar);
    other.csrf = this.csrf;
    other.access = this.access;
    return other;
  }
  async send(
    path,
    {
      method = 'GET',
      body,
      withCsrf = true,
      requestOrigin = origin,
      headers = {},
      bearerOnly = false,
    } = {},
  ) {
    const outgoing = { ...headers };
    if (!bearerOnly && this.jar.size)
      outgoing.Cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (withCsrf && this.csrf && !bearerOnly) outgoing['X-CSRF-Token'] = this.csrf;
    if (requestOrigin) outgoing.Origin = requestOrigin;
    if (body !== undefined) outgoing['Content-Type'] = 'application/json';
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers: outgoing,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    const setCookies = response.headers.getSetCookie();
    if (!bearerOnly)
      for (const entry of setCookies) {
        const pair = entry.split(';')[0];
        const pos = pair.indexOf('=');
        const key = pair.slice(0, pos);
        const value = pair.slice(pos + 1);
        if (!value || /Max-Age=0/i.test(entry) || /Expires=Thu, 01 Jan 1970/i.test(entry))
          this.jar.delete(key);
        else this.jar.set(key, value);
      }
    const data = response.headers.get('content-type')?.includes('json')
      ? await response.json()
      : undefined;
    if (!bearerOnly && data?.data?.csrfToken) this.csrf = data.data.csrfToken;
    if (!bearerOnly && data?.data?.accessToken) this.access = data.data.accessToken;
    return { status: response.status, body: data, headers: response.headers, setCookies };
  }
}
const productBody = (tag) => ({
  sku: `TEST-${tag}`,
  name: 'Fictional integration product',
  description: 'Test data only',
  unit: 'unit',
  unitPrice: '12.3456',
  currency: 'MYR',
});
async function login(user, role = 'OWNER') {
  const client = new Client();
  assert.equal((await client.send('/auth/csrf')).status, 200);
  const response = await client.send('/auth/login', {
    method: 'POST',
    body: { email: user.users[role].email, password },
  });
  assert.equal(response.status, 200, `Login failed: ${JSON.stringify(response.body)}`);
  assert.ok(
    response.setCookies.some(
      (c) => c.startsWith('af_access=') && c.includes('HttpOnly') && /SameSite=Strict/i.test(c),
    ),
  );
  assert.ok(response.setCookies.some((c) => c.startsWith('af_refresh=') && c.includes('HttpOnly')));
  return client;
}
const scoped = (fixture, path) => `/organizations/${fixture.organization.id}${path}`;
let queue;
let events;
try {
  const api = start('api', { SWAGGER_ENABLED: 'true' });
  await waitFor(`${base}/health/ready`, api);
  const owner = await login(a);
  const otherOwner = await login(b);
  const manager = await login(a, 'MANAGER');
  const operator = await login(a, 'OPERATOR');
  const viewer = await login(a, 'VIEWER');
  const administrator = await login(a, 'ADMIN');
  const identity = await owner.send('/me');
  assert.equal(identity.status, 200);
  assert.equal(identity.body.data.memberships.length, 1);
  assert.equal(identity.body.data.memberships[0].organizationId, a.organization.id);
  assert.ok(!JSON.stringify(identity.body).includes('passwordHash'));
  const claims = JSON.parse(Buffer.from(owner.access.split('.')[1], 'base64url').toString());
  assert.ok(claims.exp - claims.iat <= 300);
  assert.equal(claims.organizationId, undefined);
  const userRecord = await admin.user.findUniqueOrThrow({ where: { id: a.users.OWNER.id } });
  assert.ok(userRecord.passwordHash.startsWith('$argon2id$v=19$m=65536,t=3,p=1$'));
  assert.notEqual(userRecord.passwordHash, password);
  await seedDemo(migrationUrl, password, namespace);
  assert.equal(
    (await admin.user.findUniqueOrThrow({ where: { id: userRecord.id } })).passwordHash,
    userRecord.passwordHash,
  );
  pass(
    'Argon2id login, short access lifetime, safe identity response and non-destructive idempotent seed',
  );

  const anonymous = new Client();
  assert.equal((await anonymous.send(scoped(a, '/products'))).status, 401);
  assert.equal(
    (
      await anonymous.send('/auth/login', {
        method: 'POST',
        body: { email: a.users.OWNER.email, password },
      })
    ).status,
    403,
  );
  await anonymous.send('/auth/csrf');
  for (const email of [a.users.OWNER.email, `missing-${namespace}@fictional.example`]) {
    const failed = await anonymous.send('/auth/login', {
      method: 'POST',
      body: { email, password: 'wrong-fictional-password' },
    });
    assert.equal(failed.status, 401);
    assert.equal(failed.body.code, 'INVALID_CREDENTIALS');
  }
  const tampered = owner.access.slice(0, -8) + 'tampered';
  assert.equal(
    (
      await anonymous.send('/me', {
        bearerOnly: true,
        headers: { Authorization: `Bearer ${tampered}` },
      })
    ).status,
    401,
  );
  const expiredAccess = await new SignJWT({ sid: claims.sid, pv: claims.pv })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer('agentflow-api')
    .setAudience('agentflow-client')
    .setExpirationTime(Math.floor(Date.now() / 1000) - 1)
    .sign(new TextEncoder().encode(process.env.AUTH_JWT_SECRET));
  assert.equal(
    (
      await anonymous.send('/me', {
        bearerOnly: true,
        headers: { Authorization: `Bearer ${expiredAccess}` },
      })
    ).status,
    401,
  );
  pass(
    'Unauthenticated access, login CSRF, unknown/wrong credentials, invalid and expired JWT rejection',
  );

  for (const [role, client, expected] of [
    ['OWNER', owner, 201],
    ['ADMIN', administrator, 201],
    ['MANAGER', manager, 201],
    ['OPERATOR', operator, 403],
    ['VIEWER', viewer, 403],
  ]) {
    assert.equal((await client.send(scoped(a, '/products'))).status, 200);
    assert.equal(
      (
        await client.send(scoped(a, '/products'), {
          method: 'POST',
          body: productBody(`${namespace}-${role}`),
          headers: { 'Idempotency-Key': `${namespace}-${role}` },
        })
      ).status,
      expected,
    );
    assert.equal((await client.send(scoped(b, '/products'))).status, 404);
  }
  pass('All five role permissions and organization membership checks');

  for (const path of [
    scoped(a, `/products/${b.product.id}`),
    scoped(a, `/customers/${b.customer.id}`),
    scoped(a, `/approvals/${b.approval.id}`),
    scoped(b, `/products/${b.product.id}`),
  ])
    assert.equal((await owner.send(path)).status, 404);
  const forged = await owner.send(scoped(a, '/products'), {
    method: 'POST',
    body: {
      ...productBody(`forged-${namespace}`),
      organizationId: b.organization.id,
      role: 'OWNER',
    },
    headers: { 'Idempotency-Key': `${namespace}-forged` },
  });
  assert.equal(forged.status, 400);
  const headerSelector = await owner.send(scoped(a, '/products'), {
    headers: { 'X-Organization-Id': b.organization.id },
  });
  assert.equal(headerSelector.status, 200);
  assert.ok(headerSelector.body.data.every((p) => p.id !== b.product.id));
  pass('Cross-tenant object IDs, nested tenant fields and forged organization headers fail safely');

  const write = {
    method: 'POST',
    body: productBody(`csrf-${namespace}`),
    headers: { 'Idempotency-Key': `${namespace}-csrf` },
  };
  assert.equal(
    (await owner.send(scoped(a, '/products'), { ...write, withCsrf: false })).status,
    403,
  );
  assert.equal(
    (
      await owner.send(scoped(a, '/products'), {
        ...write,
        requestOrigin: 'https://attacker.example',
      })
    ).status,
    403,
  );
  const forgedToken = owner.clone();
  forgedToken.csrf = 'not-a-valid-token';
  assert.equal((await forgedToken.send(scoped(a, '/products'), write)).status, 403);
  const bearer = await anonymous.send(scoped(a, '/products'), {
    method: 'POST',
    body: productBody(`bearer-${namespace}`),
    bearerOnly: true,
    headers: { Authorization: `Bearer ${owner.access}`, 'Idempotency-Key': `${namespace}-bearer` },
    requestOrigin: null,
  });
  assert.equal(bearer.status, 201);
  pass(
    'Cookie mutations require CSRF token and allowed Origin; bearer-only requests have explicit authorization',
  );

  const idemKey = `${namespace}-concurrent-product`;
  const command = {
    method: 'POST',
    body: productBody(idemKey),
    headers: { 'Idempotency-Key': idemKey },
  };
  const duplicated = await Promise.all([
    owner.send(scoped(a, '/products'), command),
    owner.send(scoped(a, '/products'), command),
  ]);
  assert.deepEqual(
    duplicated.map((r) => r.status),
    [201, 201],
  );
  assert.equal(duplicated[0].body.data.id, duplicated[1].body.data.id);
  const conflict = await owner.send(scoped(a, '/products'), {
    ...command,
    body: { ...command.body, name: 'Different fictional input' },
  });
  assert.equal(conflict.status, 409);
  assert.equal(
    await admin.auditLog.count({
      where: {
        organizationId: a.organization.id,
        action: 'product.created',
        resourceId: duplicated[0].body.data.id,
      },
    }),
    1,
  );
  pass('Concurrent idempotency and atomic product/audit writes');

  assert.equal(await runtime.product.count(), 0);
  assert.equal(await runtime.customer.count(), 0);
  assert.equal(await runtime.organization.count(), 0);
  const policies =
    await admin.$queryRaw`SELECT count(*)::int AS total FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity`;
  assert.equal(policies[0].total, 20);
  const missing = await runtime.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.organization_id', ${b.organization.id}, true), set_config('app.user_id', ${a.users.OWNER.id}, true)`;
    await tx.$executeRaw`SELECT set_config('app.execution_lookup', 'on', true)`;
    assert.equal(
      await tx.outboxEvent.count(),
      0,
      'Ordinary runtime role cannot enable execution-lookup bypass',
    );
    return tx.product.count();
  });
  assert.equal(missing, 0);
  await assert.rejects(
    tenants.withTenant(a.users.OWNER.id, a.organization.id, (tx) =>
      tx.lead.create({
        data: {
          organizationId: a.organization.id,
          customerId: b.customer.id,
          summary: 'Invalid cross-tenant link',
        },
      }),
    ),
  );
  await assert.rejects(
    tenants.withTenant(a.users.OWNER.id, a.organization.id, (tx) =>
      tx.product.create({
        data: { organizationId: b.organization.id, ...productBody(`rls-${namespace}`) },
      }),
    ),
  );
  const before = await tenants.withTenant(a.users.OWNER.id, a.organization.id, (tx) =>
    tx.product.count(),
  );
  await assert.rejects(
    tenants.withTenant(a.users.OWNER.id, a.organization.id, async (tx) => {
      await tx.product.create({
        data: { organizationId: a.organization.id, ...productBody(`rollback-${namespace}`) },
      });
      throw new Error('Rollback fixture');
    }),
  );
  assert.equal(
    await tenants.withTenant(a.users.OWNER.id, a.organization.id, (tx) => tx.product.count()),
    before,
  );
  for (let i = 0; i < 3; i++) {
    const lists = await Promise.all([
      tenants.withTenant(a.users.OWNER.id, a.organization.id, (tx) => tx.product.findMany()),
      tenants.withTenant(b.users.OWNER.id, b.organization.id, (tx) => tx.product.findMany()),
    ]);
    assert.ok(lists[0].every((p) => p.organizationId === a.organization.id));
    assert.ok(lists[1].every((p) => p.organizationId === b.organization.id));
    assert.equal(await runtime.product.count(), 0);
  }
  pass(
    '20 forced RLS tables, default deny, composite foreign keys, rollback and pooled connection isolation',
  );

  const approvalPath = scoped(a, `/approvals/${a.approval.id}/decision`);
  const decision = { decision: 'APPROVE', reason: 'Fictional integration review' };
  assert.equal(
    (
      await owner.send(approvalPath, {
        method: 'POST',
        body: decision,
        headers: { 'Idempotency-Key': `${namespace}-missing-version` },
      })
    ).status,
    428,
  );
  assert.equal(
    (
      await owner.send(approvalPath, {
        method: 'POST',
        body: decision,
        headers: { 'Idempotency-Key': `${namespace}-stale-version`, 'If-Match': '"9"' },
      })
    ).status,
    412,
  );
  assert.equal(
    (
      await viewer.send(approvalPath, {
        method: 'POST',
        body: decision,
        headers: { 'Idempotency-Key': `${namespace}-viewer-decision`, 'If-Match': '"1"' },
      })
    ).status,
    403,
  );
  const decisions = await Promise.all([
    owner.send(approvalPath, {
      method: 'POST',
      body: decision,
      headers: { 'Idempotency-Key': `${namespace}-approve`, 'If-Match': '"1"' },
    }),
    manager.send(approvalPath, {
      method: 'POST',
      body: { decision: 'REJECT', reason: 'Fictional alternative review' },
      headers: { 'Idempotency-Key': `${namespace}-reject`, 'If-Match': '"1"' },
    }),
  ]);
  assert.deepEqual(decisions.map((r) => r.status).sort(), [200, 412]);
  const winnerIndex = decisions.findIndex((r) => r.status === 200);
  const replay = await (winnerIndex === 0 ? owner : manager).send(approvalPath, {
    method: 'POST',
    body:
      winnerIndex === 0 ? decision : { decision: 'REJECT', reason: 'Fictional alternative review' },
    headers: {
      'Idempotency-Key': `${namespace}-${winnerIndex === 0 ? 'approve' : 'reject'}`,
      'If-Match': '"1"',
    },
  });
  assert.equal(replay.status, 200);
  assert.equal(
    await admin.outboxEvent.count({
      where: { organizationId: a.organization.id, workflowRunId: a.run.id },
    }),
    1,
  );
  assert.equal(
    await admin.auditLog.count({
      where: { organizationId: a.organization.id, resourceId: a.approval.id },
    }),
    1,
  );
  const saved = await admin.approval.findUniqueOrThrow({ where: { id: a.approval.id } });
  assert.equal(saved.version, 2);
  await assert.rejects(
    admin.approval.update({
      where: { id: saved.id },
      data: { reason: 'Historical tamper fixture', version: 3 },
    }),
  );
  await assert.rejects(
    admin.quotation.update({ where: { id: a.quotation.id }, data: { status: 'DRAFT' } }),
  );
  const approvedItem = await admin.quotationItem.findFirstOrThrow({
    where: { quotationId: a.quotation.id },
  });
  await assert.rejects(
    tenants.withTenant(a.users.OWNER.id, a.organization.id, (tx) =>
      tx.quotationItem.update({ where: { id: approvedItem.id }, data: { quantity: '3' } }),
    ),
  );
  await assert.rejects(
    admin.auditLog.update({
      where: {
        id: (
          await admin.auditLog.findFirstOrThrow({ where: { organizationId: a.organization.id } })
        ).id,
      },
      data: { action: 'tamper' },
    }),
  );
  pass(
    'Approval preconditions, role checks, single winning concurrent decision, replay and atomic audit/outbox',
  );

  const selfFixture = await admin.$transaction(async (tx) => {
    const q = await tx.quotation.create({
      data: {
        organizationId: a.organization.id,
        customerId: a.customer.id,
        createdByMembershipId: a.members.OWNER.id,
        number: `SELF-${namespace}`,
        currency: 'MYR',
        subtotal: '0',
        total: '0',
        status: 'PENDING_APPROVAL',
      },
    });
    const run = await tx.workflowRun.create({
      data: {
        organizationId: a.organization.id,
        workflowId: a.run.workflowId,
        initiatedByMembershipId: a.members.OWNER.id,
        status: 'WAITING_APPROVAL',
        idempotencyKey: `self-${namespace}`,
        correlationId: randomUUID(),
      },
    });
    return tx.approval.create({
      data: {
        organizationId: a.organization.id,
        workflowRunId: run.id,
        quotationId: q.id,
        quotationVersion: 1,
        requestedByMembershipId: a.members.OWNER.id,
      },
    });
  });
  assert.equal(
    (
      await owner.send(scoped(a, `/approvals/${selfFixture.id}/decision`), {
        method: 'POST',
        body: decision,
        headers: { 'Idempotency-Key': `${namespace}-self`, 'If-Match': '"1"' },
      })
    ).status,
    403,
  );
  const sameKey = `${namespace}-same-approval`;
  const repeatedDecision = {
    method: 'POST',
    body: decision,
    headers: { 'Idempotency-Key': sameKey, 'If-Match': '"1"' },
  };
  const sameDecision = await Promise.all([
    otherOwner.send(scoped(b, `/approvals/${b.approval.id}/decision`), repeatedDecision),
    otherOwner.send(scoped(b, `/approvals/${b.approval.id}/decision`), repeatedDecision),
  ]);
  assert.deepEqual(
    sameDecision.map((r) => r.status),
    [200, 200],
  );
  pass(
    'Self-approval denial, immutable financial/history records and concurrent approval idempotency',
  );

  const worker = start('worker', {});
  await waitFor('http://127.0.0.1:13012/health/ready', worker);
  queue = new Queue(FOUNDATION_QUEUE, { connection: redisOptions(process.env.REDIS_URL), prefix });
  events = new QueueEvents(FOUNDATION_QUEUE, {
    connection: redisOptions(process.env.REDIS_URL, true),
    prefix,
  });
  queue.on('error', () => {});
  events.on('error', () => {});
  await events.waitUntilReady();
  const job = await queue.add(
    'tenant-probe',
    { eventId: a.event.id },
    { removeOnComplete: true, removeOnFail: true },
  );
  assert.deepEqual(await job.waitUntilFinished(events, 10000), {
    status: 'ok',
    organizationId: a.organization.id,
  });
  const forgedJob = await queue.add(
    'tenant-probe',
    { eventId: a.event.id, organizationId: b.organization.id },
    { removeOnFail: true },
  );
  await assert.rejects(forgedJob.waitUntilFinished(events, 10000), /Invalid tenant job/);
  assert.equal(
    await tenants.withToolExecution(a.event.id, a.tool.id, ['catalog.read'], (tx) =>
      tx.product.count(),
    ),
    before,
  );
  let toolInvoked = false;
  await assert.rejects(
    tenants.withToolExecution(a.event.id, b.tool.id, ['catalog.read'], async () => {
      toolInvoked = true;
    }),
  );
  await assert.rejects(
    tenants.withToolExecution(a.event.id, a.tool.id, ['unregistered-tool'], async () => {
      toolInvoked = true;
    }),
  );
  assert.equal(toolInvoked, false);
  await admin.membership.update({
    where: { id: a.members.OPERATOR.id },
    data: { active: false, version: { increment: 1 } },
  });
  await assert.rejects(
    tenants.withExecution(a.event.id, async () => {
      toolInvoked = true;
    }),
  );
  const revokedJob = await queue.add(
    'tenant-probe',
    { eventId: a.event.id },
    { removeOnFail: true },
  );
  await assert.rejects(revokedJob.waitUntilFinished(events, 10000), /Tenant execution denied/);
  pass(
    'Real worker tenant resolution, forged envelope rejection, tool scoping and execution revocation',
  );

  const rotating = await login(a);
  const original = rotating.clone();
  const oldAccess = rotating.access;
  const oldRefresh = rotating.jar.get('af_refresh');
  assert.equal((await rotating.send('/auth/refresh', { method: 'POST' })).status, 200);
  assert.notEqual(rotating.jar.get('af_refresh'), oldRefresh);
  assert.equal(
    (
      await anonymous.send('/me', {
        bearerOnly: true,
        headers: { Authorization: `Bearer ${oldAccess}` },
      })
    ).status,
    401,
  );
  assert.equal((await original.send('/auth/refresh', { method: 'POST' })).status, 401);
  assert.equal((await rotating.send('/me')).status, 401);
  const concurrent = await login(a);
  const races = await Promise.all([
    concurrent.clone().send('/auth/refresh', { method: 'POST' }),
    concurrent.clone().send('/auth/refresh', { method: 'POST' }),
  ]);
  assert.deepEqual(races.map((r) => r.status).sort(), [200, 401]);
  const raceToken = races.find((r) => r.status === 200).body.data.accessToken;
  assert.equal(
    (
      await anonymous.send('/me', {
        bearerOnly: true,
        headers: { Authorization: `Bearer ${raceToken}` },
      })
    ).status,
    401,
  );
  pass(
    'Rotating refresh sessions, immediate old-access rejection, replay family revocation and concurrent refresh',
  );

  const expiredSession = await login(a);
  const expiringId = expiredSession.jar.get('af_refresh').split('.')[0];
  await admin.refreshSession.update({
    where: { id: expiringId },
    data: { createdAt: new Date(Date.now() - 86400000), expiresAt: new Date(Date.now() - 1000) },
  });
  assert.equal((await expiredSession.send('/me')).status, 401);
  assert.equal((await expiredSession.send('/auth/refresh', { method: 'POST' })).status, 401);
  pass('Expired refresh sessions cannot authenticate or rotate');

  const logout = await login(a);
  const sessionList = await logout.send('/auth/sessions');
  assert.equal(sessionList.status, 200);
  assert.ok(!JSON.stringify(sessionList.body).includes('tokenHash'));
  const otherSessions = await otherOwner.send('/auth/sessions');
  assert.equal(
    (await logout.send(`/auth/sessions/${otherSessions.body.data[0].id}`, { method: 'DELETE' }))
      .status,
    404,
  );
  assert.equal((await logout.send('/auth/logout', { method: 'POST' })).status, 204);
  assert.equal((await logout.send('/me')).status, 401);
  const allOne = await login(a);
  const allTwo = await login(a);
  assert.equal((await allOne.send('/auth/logout-all', { method: 'POST' })).status, 204);
  assert.equal((await allTwo.send('/me')).status, 401);
  await admin.membership.update({
    where: { id: a.members.VIEWER.id },
    data: { active: false, version: { increment: 1 } },
  });
  assert.equal((await viewer.send(scoped(a, '/products'))).status, 404);
  await admin.membership.update({
    where: { id: a.members.ADMIN.id },
    data: { role: 'VIEWER', version: { increment: 1 } },
  });
  assert.equal(
    (
      await administrator.send(scoped(a, '/products'), {
        method: 'POST',
        body: productBody(`downgraded-${namespace}`),
        headers: { 'Idempotency-Key': `${namespace}-downgraded` },
      })
    ).status,
    403,
  );
  await admin.user.update({ where: { id: a.users.MANAGER.id }, data: { disabledAt: new Date() } });
  assert.equal((await manager.send('/me')).status, 401);
  pass(
    'Session-owner revocation, logout/all-session revocation, current membership/role and disabled-user checks',
  );

  const limiter = start('api', {
    API_PORT: '13013',
    AUTH_LOGIN_RATE_LIMIT: '1',
    QUEUE_PREFIX: `${prefix}-limited`,
  });
  await waitFor('http://127.0.0.1:13013/api/v1/health/ready', limiter);
  const limited = new Client('http://127.0.0.1:13013/api/v1');
  await limited.send('/auth/csrf');
  const failedLogin = {
    method: 'POST',
    body: { email: b.users.OWNER.email, password: 'fictional-wrong-password' },
  };
  assert.equal((await limited.send('/auth/login', failedLogin)).status, 401);
  const exhausted = await limited.send('/auth/login', failedLogin);
  assert.equal(exhausted.status, 429);
  assert.ok(Number(exhausted.headers.get('retry-after')) > 0);
  pass('Real Redis login brute-force rate limiting and Retry-After');
  console.log(
    `Authentication integration: ${groups} groups passed. Test namespace ${namespace}; rows retained, no database reset or deletion.`,
  );
} finally {
  for (const { child } of children.reverse()) {
    if (child.exitCode === null && child.signalCode === null) {
      const ended = once(child, 'exit');
      child.kill('SIGTERM');
      await ended;
    }
  }
  if (queue) {
    try {
      await queue.obliterate({ force: true });
    } finally {
      await Promise.allSettled([events?.close(), queue.close()]);
    }
  }
  await Promise.allSettled([runtime.$disconnect(), admin.$disconnect()]);
}
