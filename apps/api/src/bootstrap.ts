import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule, type SchemaObject } from '@nestjs/swagger';
import { json, urlencoded } from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { z } from 'zod';
import { healthSchema, problemSchema } from '@agentflow/contracts';
import type { ApiEnvironment, AppLogger } from '@agentflow/config';
import { AppModule } from './app.module.js';
import { ENV, LOG } from './infrastructure/runtime.module.js';
import { correlationMiddleware } from './common/correlation.js';
import { GlobalExceptionFilter } from './common/exception.filter.js';
import { ZodValidationPipe } from './common/validation.pipe.js';
import { NestLogger } from './common/nest-logger.js';

export function configureApplication(
  app: NestExpressApplication,
  env: ApiEnvironment,
  logger: AppLogger,
): void {
  app.useLogger(new NestLogger(logger));
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  app.use(correlationMiddleware(logger));
  app.use(helmet());
  app.use(cookieParser());
  app.enableCors({
    origin: env.CORS_ORIGINS,
    credentials: env.CORS_CREDENTIALS,
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'X-Request-Id',
      'X-CSRF-Token',
      'Idempotency-Key',
      'If-Match',
    ],
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'ETag'],
  });
  app.use(json({ limit: '128kb' }));
  app.use(urlencoded({ extended: false, limit: '128kb' }));
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ZodValidationPipe());
  app.useGlobalFilters(new GlobalExceptionFilter(logger));
  app.enableShutdownHooks();
  if (env.SWAGGER_ENABLED) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('AgentFlow AI')
        .setDescription('Authentication, tenant-scoped data and approval concurrency foundation.')
        .setVersion('0.2.0')
        .addBearerAuth()
        .build(),
    );
    document.components ??= {};
    document.components.schemas = {
      ...document.components.schemas,
      Health: z.toJSONSchema(healthSchema, { target: 'openapi-3.0' }) as SchemaObject,
      Problem: z.toJSONSchema(problemSchema, { target: 'openapi-3.0' }) as SchemaObject,
    };
    SwaggerModule.setup('api/docs', app, document, {
      jsonDocumentUrl: '/api/openapi.json',
      swaggerOptions: { persistAuthorization: false },
    });
  }
}
export async function createApplication(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    bodyParser: false,
    abortOnError: false,
  });
  configureApplication(app, app.get<ApiEnvironment>(ENV), app.get<AppLogger>(LOG));
  return app;
}
