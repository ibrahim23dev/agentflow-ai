import { Global, Module } from '@nestjs/common';
import {
  apiEnvironmentSchema,
  createLogger,
  loadEnvironment,
  parseEnvironment,
} from '@agentflow/config';

export const ENV = Symbol('environment');
export const LOG = Symbol('logger');
@Global()
@Module({
  providers: [
    {
      provide: ENV,
      useFactory: () => {
        loadEnvironment();
        return parseEnvironment(apiEnvironmentSchema, process.env);
      },
    },
    {
      provide: LOG,
      inject: [ENV],
      useFactory: (env: ReturnType<typeof apiEnvironmentSchema.parse>) =>
        createLogger('api', env.LOG_LEVEL),
    },
  ],
  exports: [ENV, LOG],
})
export class RuntimeModule {}
