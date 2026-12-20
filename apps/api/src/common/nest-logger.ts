import type { LoggerService } from '@nestjs/common';
import type { AppLogger } from '@agentflow/config';

export class NestLogger implements LoggerService {
  constructor(private readonly logger: AppLogger) {}
  log(message: unknown): void {
    this.logger.info({ context: 'Nest' }, typeof message === 'string' ? message : 'Nest event');
  }
  error(): void {
    this.logger.error({ code: 'NEST_ERROR' }, 'Nest operation failed');
  }
  warn(message: unknown): void {
    this.logger.warn(typeof message === 'string' ? message : 'Nest warning');
  }
  debug(message: unknown): void {
    this.logger.debug(typeof message === 'string' ? message : 'Nest debug');
  }
  verbose(message: unknown): void {
    this.logger.trace(typeof message === 'string' ? message : 'Nest trace');
  }
}
