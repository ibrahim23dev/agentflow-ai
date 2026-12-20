import 'reflect-metadata';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { Test } from '@nestjs/testing';
import { Controller, Get, Post, Body } from '@nestjs/common';
import request from 'supertest';
import {
  apiEnvironmentSchema,
  parseEnvironment,
  redisOptions,
  createLogger,
} from '@agentflow/config';
import { createOpenAIClient } from '@agentflow/ai';
import { infrastructureJobSchema, problemSchema } from '@agentflow/contracts';
import { AppModule } from '../apps/api/dist/app.module.js';
import { DatabaseService } from '../apps/api/dist/infrastructure/database.module.js';
import { QueueService } from '../apps/api/dist/infrastructure/queue.module.js';
import { ENV, LOG } from '../apps/api/dist/infrastructure/runtime.module.js';
import { configureApplication } from '../apps/api/dist/bootstrap.js';
import { Public } from '../apps/api/dist/auth/public.js';
import { CsrfService, CsrfGuard } from '../apps/api/dist/auth/csrf.service.js';
import { ZodValidationPipe } from '../apps/api/dist/common/validation.pipe.js';

const source = {
  DATABASE_URL: 'postgresql://user:secret@localhost:15432/test',
  REDIS_URL: 'redis://localhost:16379/0',
  LOG_LEVEL: 'silent',
  AUTH_JWT_SECRET: 'unit-jwt-secret-'.repeat(5),
  CSRF_SECRET: 'unit-csrf-secret-'.repeat(5),
  AUTH_COOKIE_SECURE: 'false',
};
const env = (overrides = {}) => parseEnvironment(apiEnvironmentSchema, { ...source, ...overrides });
let app;
afterEach(async () => {
  if (app) {
    await app.close();
    app = undefined;
  }
});

class TestController {
  value() {
    return { ok: true };
  }
  error() {
    throw new Error('private-provider-secret');
  }
  body(value) {
    return value;
  }
}
Controller('test-only')(TestController);
Public()(TestController);
for (const [name, route] of [
  ['value', 'value'],
  ['error', 'error'],
])
  Get(route)(
    TestController.prototype,
    name,
    Object.getOwnPropertyDescriptor(TestController.prototype, name),
  );
Post('body')(
  TestController.prototype,
  'body',
  Object.getOwnPropertyDescriptor(TestController.prototype, 'body'),
);
Body()(TestController.prototype, 'body', 0);

async function setup(overrides = {}, dependencies = {}) {
  const database = { ping: jest.fn().mockResolvedValue(undefined), ...dependencies.database };
  const queue = {
    ping: jest.fn().mockResolvedValue(undefined),
    redis: { eval: jest.fn().mockResolvedValue([1, 1000]) },
    ...dependencies.queue,
  };
  const config = env(overrides);
  const logger = createLogger('test', 'silent');
  const module = await Test.createTestingModule({
    imports: [AppModule],
    controllers: [TestController],
  })
    .overrideProvider(ENV)
    .useValue(config)
    .overrideProvider(LOG)
    .useValue(logger)
    .overrideProvider(DatabaseService)
    .useValue(database)
    .overrideProvider(QueueService)
    .useValue(queue)
    .overrideProvider(CsrfGuard)
    .useValue({ canActivate: () => true })
    .compile();
  app = module.createNestApplication({ bodyParser: false });
  configureApplication(app, config, logger);
  await app.init();
  return { database, queue };
}

describe('configuration boundaries', () => {
  it('requires secure host-only cookies in production and separate validated secrets', () => {
    expect(() => env({ NODE_ENV: 'production', AUTH_COOKIE_SECURE: 'false' })).toThrow();
    expect(() => env({ AUTH_JWT_SECRET: 'short' })).toThrow();
    const secure = new CsrfService(env({ NODE_ENV: 'production', AUTH_COOKIE_SECURE: 'true' }));
    const req = { cookies: {} };
    const res = { cookie: jest.fn() };
    secure.issue(req, res);
    expect(Object.values(secure.names).every((name) => name.startsWith('__Host-'))).toBe(true);
    expect(
      res.cookie.mock.calls.every(
        (call) =>
          call[2].secure &&
          call[2].httpOnly &&
          call[2].sameSite === 'strict' &&
          call[2].path === '/',
      ),
    ).toBe(true);
  });

  it('parses explicit false correctly and supplies bounded defaults', () => {
    expect(env({ CORS_CREDENTIALS: 'false' }).CORS_CREDENTIALS).toBe(false);
    expect(env().API_PORT).toBe(3001);
    expect(() => env({ API_PORT: '0' })).toThrow('API_PORT');
    expect(() => env({ RATE_LIMIT_MAX: '-1' })).toThrow('RATE_LIMIT_MAX');
  });
  it('rejects wildcard CORS and unsafe protocols without leaking secret values', () => {
    expect(() => env({ CORS_ORIGINS: '*' })).toThrow('CORS_ORIGINS');
    expect(() => env({ DATABASE_URL: 'https://secret-value.invalid' })).toThrow('DATABASE_URL');
    try {
      env({ DATABASE_URL: 'secret-value' });
    } catch (error) {
      expect(error.message).not.toContain('secret-value');
    }
    expect(() => env({ REDIS_URL: 'redis://localhost/not-a-db' })).toThrow('REDIS_URL');
  });
  it('uses bounded producers and persistent worker Redis connections', () => {
    expect(redisOptions('rediss://user:pass@localhost:6380/2')).toMatchObject({
      db: 2,
      port: 6380,
      tls: {},
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    expect(redisOptions('redis://localhost', true).maxRetriesPerRequest).toBeNull();
  });
  it('validates infrastructure jobs and creates server-only Responses SDK without a network call', () => {
    expect(
      infrastructureJobSchema.safeParse({ schemaVersion: 1, correlationId: 'bad' }).success,
    ).toBe(false);
    expect(() => createOpenAIClient('')).toThrow();
    expect(typeof createOpenAIClient('test-not-a-real-key').responses.create).toBe('function');
  });
  it('rejects invalid input through the shared Zod pipe', () => {
    class JobDto {
      static schema = infrastructureJobSchema;
    }
    expect(() =>
      new ZodValidationPipe().transform({ schemaVersion: 1 }, { type: 'body', metatype: JobDto }),
    ).toThrow();
  });
});

describe('Nest HTTP foundation', () => {
  it('boots ESM dependency injection and serves dependency-independent liveness', async () => {
    const { database } = await setup();
    const result = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('X-Request-Id', 'trace-123')
      .expect(200);
    expect(result.body).toEqual({ status: 'ok' });
    expect(result.headers['x-request-id']).toBe('trace-123');
    expect(database.ping).not.toHaveBeenCalled();
  });
  it('validates probe query objects and emits safe problem details', async () => {
    await setup();
    const result = await request(app.getHttpServer())
      .get('/api/v1/health/live?unknown=value')
      .expect(400);
    expect(problemSchema.safeParse(result.body).success).toBe(true);
    expect(result.body.code).toBe('VALIDATION_ERROR');
  });
  it('returns 503 on readiness failure without exposing topology', async () => {
    await setup(
      {},
      { database: { ping: jest.fn().mockRejectedValue(new Error('private-db-host')) } },
    );
    const result = await request(app.getHttpServer()).get('/api/v1/health/ready').expect(503);
    expect(result.body.code).toBe('NOT_READY');
    expect(JSON.stringify(result.body)).not.toContain('private-db-host');
  });
  it('generates a bounded request ID for an invalid incoming value', async () => {
    await setup();
    const result = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('X-Request-Id', '!invalid!')
      .expect(200);
    expect(result.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
  });
  it('enforces CORS allowlist and emits security headers', async () => {
    await setup({ CORS_ORIGINS: 'https://allowed.example' });
    const allowed = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('Origin', 'https://allowed.example')
      .expect(200);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://allowed.example');
    expect(allowed.headers['x-content-type-options']).toBe('nosniff');
    const preflight = await request(app.getHttpServer())
      .options('/api/v1/health/live')
      .set('Origin', 'https://allowed.example')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'authorization')
      .expect(204);
    expect(preflight.headers['access-control-allow-headers'].toLowerCase()).toContain(
      'authorization',
    );
    const denied = await request(app.getHttpServer())
      .get('/api/v1/health/live')
      .set('Origin', 'https://denied.example');
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
  });
  it('returns 429 with Retry-After and fails closed when Redis fails', async () => {
    const { queue } = await setup({ RATE_LIMIT_MAX: '1' });
    queue.redis.eval.mockResolvedValueOnce([2, 1500]);
    const result = await request(app.getHttpServer()).get('/api/v1/test-only/value').expect(429);
    expect(result.headers['retry-after']).toBe('2');
    queue.redis.eval.mockRejectedValueOnce(new Error('private-redis-host'));
    const failed = await request(app.getHttpServer()).get('/api/v1/test-only/value').expect(503);
    expect(failed.body.code).toBe('RATE_LIMIT_UNAVAILABLE');
  });
  it('normalizes uncaught errors, malformed JSON and oversized bodies', async () => {
    await setup();
    const result = await request(app.getHttpServer()).get('/api/v1/test-only/error').expect(500);
    expect(JSON.stringify(result.body)).not.toContain('private-provider-secret');
    await request(app.getHttpServer())
      .post('/api/v1/test-only/body')
      .set('Content-Type', 'application/json')
      .send('{')
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/v1/test-only/body')
      .send({ value: 'x'.repeat(140000) })
      .expect(413);
  });
  it('publishes OpenAPI only when explicitly enabled', async () => {
    await setup({ SWAGGER_ENABLED: 'true' });
    const result = await request(app.getHttpServer()).get('/api/openapi.json').expect(200);
    expect(result.body.paths['/api/v1/health/ready']).toBeDefined();
    expect(result.body.components.schemas.Problem).toBeDefined();
    await app.close();
    app = undefined;
    await setup();
    await request(app.getHttpServer()).get('/api/openapi.json').expect(404);
  });
});
