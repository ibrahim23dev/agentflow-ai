import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';
import { pino } from 'pino';
import { Redis, type RedisOptions } from 'ioredis';
import { z } from 'zod';

const integer = (fallback: number, max = 65535) =>
  z.coerce.number().int().positive().max(max).default(fallback);
const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((v) => v === 'true');
const url = (protocols: string[]) =>
  z.url().refine((value) => {
    try {
      return protocols.includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, 'Unsupported URL protocol');
const commonShape = {
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: url(['postgres:', 'postgresql:']),
  DATABASE_POOL_SIZE: integer(5, 50),
  REDIS_URL: url(['redis:', 'rediss:']).refine((value) => {
    try {
      return /^\/?(\d+)?$/.test(new URL(value).pathname);
    } catch {
      return false;
    }
  }, 'Invalid Redis database'),
  SANDBOX_EMAIL_ENABLED: bool(false),
  MAILPIT_URL: z
    .enum(['http://127.0.0.1:18025', 'http://localhost:18025', 'http://mailpit:8025'])
    .default('http://127.0.0.1:18025'),
  JOB_MAX_ATTEMPTS: integer(3, 10),
  JOB_BACKOFF_MS: integer(1000, 60000),
  JOB_TIMEOUT_MS: integer(15000, 60000),
  AI_PROVIDER: z.enum(['mock', 'openai']).default('mock'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().max(100).optional(),
  AI_TOKEN_BUDGET: integer(250000, 2000000),
  AI_MAX_OUTPUT_TOKENS: integer(1024, 8192),
  AI_MAX_TOOL_CALLS: integer(32, 100),
  AI_MAX_TOOL_CALLS_PER_AGENT: integer(8, 20),
  AI_MAX_TURNS_PER_AGENT: integer(10, 20),
  AI_MAX_DURATION_MS: integer(120000, 600000),
  AI_MAX_PROVIDER_ATTEMPTS: integer(3, 5),
  AI_RETRY_BASE_MS: z.coerce.number().int().min(0).max(10000).default(200),
  AI_MAX_INPUT_BYTES: integer(30000, 100000),
  AI_USAGE_CURRENCY: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .default('USD'),
  QUEUE_PREFIX: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .default('agentflow'),
};
const corsOrigins = z
  .string()
  .default('http://localhost:3000')
  .transform((value, ctx) => {
    const values = value
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    for (const value of values) {
      try {
        const parsed = new URL(value);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== value)
          throw new Error();
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'CORS_ORIGINS must contain exact HTTP(S) origins',
        });
        return z.NEVER;
      }
    }
    return values;
  });
export const apiEnvironmentSchema = z
  .object({
    ...commonShape,
    AUTH_JWT_SECRET: z.string().min(64),
    CSRF_SECRET: z.string().min(64),
    AUTH_ACCESS_TTL_SECONDS: integer(300, 900),
    AUTH_REFRESH_TTL_DAYS: integer(7, 30),
    AUTH_COOKIE_SECURE: bool(true),
    AUTH_LOGIN_RATE_LIMIT: integer(10, 100),
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: integer(3001),
    CORS_ORIGINS: corsOrigins,
    CORS_CREDENTIALS: bool(false),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    SWAGGER_ENABLED: bool(false),
    RATE_LIMIT_MAX: integer(100, 100000),
    RATE_LIMIT_WINDOW_SECONDS: integer(60, 3600),
  })
  .superRefine((env, ctx) => {
    if (env.AUTH_JWT_SECRET === env.CSRF_SECRET)
      ctx.addIssue({ code: 'custom', path: ['CSRF_SECRET'], message: 'Use separate secrets' });
    if (
      env.NODE_ENV === 'production' &&
      (!env.AUTH_COOKIE_SECURE ||
        env.AUTH_JWT_SECRET.startsWith('replace') ||
        env.CSRF_SECRET.startsWith('replace'))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['AUTH_COOKIE_SECURE'],
        message: 'Production requires secure cookies and real secrets',
      });
  });
export const workerEnvironmentSchema = z.object({
  ...commonShape,
  WORKER_HOST: z.string().min(1).default('127.0.0.1'),
  WORKER_PORT: integer(3002),
  WORKER_CONCURRENCY: integer(5, 50),
  INBOUND_CONCURRENCY: integer(2, 50),
  AGENT_CONCURRENCY: integer(5, 50),
  QUOTATION_CONCURRENCY: integer(2, 50),
  NOTIFICATIONS_CONCURRENCY: integer(2, 50),
  FOLLOW_UPS_CONCURRENCY: integer(2, 50),
});
export type ApiEnvironment = z.infer<typeof apiEnvironmentSchema>;
export type WorkerEnvironment = z.infer<typeof workerEnvironmentSchema>;
export function parseEnvironment<T>(schema: z.ZodType<T>, source: NodeJS.ProcessEnv): T {
  const result = schema.safeParse(source);
  if (!result.success)
    throw new Error(
      `Invalid environment variables: ${[...new Set(result.error.issues.map((i) => i.path.join('.')))].join(', ')}`,
    );
  const config = result.data as T & {
    AI_PROVIDER?: string;
    OPENAI_API_KEY?: string;
    OPENAI_MODEL?: string;
  };
  if (
    config.AI_PROVIDER === 'openai' &&
    (!config.OPENAI_API_KEY?.trim() || !config.OPENAI_MODEL?.trim())
  )
    throw new Error('OpenAI mode requires OPENAI_API_KEY and OPENAI_MODEL');
  return result.data;
}
export function loadEnvironment(): void {
  config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });
}
export function createLogger(service: string, level = 'info') {
  return pino({
    level,
    base: { service },
    redact: {
      paths: [
        'password',
        'passwordHash',
        'refreshToken',
        'accessToken',
        'csrfToken',
        'apiKey',
        'authorization',
        'cookie',
        'req.headers.authorization',
        'req.headers.cookie',
      ],
      censor: '[REDACTED]',
    },
  });
}
export type AppLogger = ReturnType<typeof createLogger>;
export function redisOptions(connectionString: string, worker = false): RedisOptions {
  const parsed = new URL(connectionString);
  return {
    host: parsed.hostname,
    port: Number(parsed.port || 6379),
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    db: Number(parsed.pathname.slice(1) || 0),
    ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
    maxRetriesPerRequest: worker ? null : 1,
    connectTimeout: 2000,
    enableOfflineQueue: worker,
    ...(worker ? {} : { commandTimeout: 2000 }),
    retryStrategy: (attempt: number) => Math.min(attempt * 200, 2000),
  };
}
export function createRedis(connectionString: string): Redis {
  return new Redis(redisOptions(connectionString));
}
