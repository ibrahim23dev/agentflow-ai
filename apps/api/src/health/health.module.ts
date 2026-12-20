import { Controller, Get, Module, Query, ServiceUnavailableException } from '@nestjs/common';
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Public } from '../auth/public.js';
import type { Health } from '@agentflow/contracts';
import { DatabaseModule, DatabaseService } from '../infrastructure/database.module.js';
import { QueueModule, QueueService } from '../infrastructure/queue.module.js';

class ProbeQuery {
  static readonly schema = z.strictObject({});
}
@Public()
@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly database: DatabaseService,
    private readonly queue: QueueService,
  ) {}
  @Get('live')
  @ApiOkResponse({
    description: 'Process is alive',
    schema: { $ref: '#/components/schemas/Health' },
  })
  live(@Query() query: ProbeQuery): Health {
    void query;
    return { status: 'ok' };
  }
  @Get('ready')
  @ApiOkResponse({
    description: 'PostgreSQL and Redis are reachable',
    schema: { $ref: '#/components/schemas/Health' },
  })
  @ApiServiceUnavailableResponse({
    description: 'A required dependency is unavailable',
    schema: { $ref: '#/components/schemas/Problem' },
  })
  async ready(@Query() query: ProbeQuery): Promise<Health> {
    void query;
    const results = await Promise.allSettled([this.database.ping(), this.queue.ping()]);
    if (results.some((result) => result.status === 'rejected'))
      throw new ServiceUnavailableException({ code: 'NOT_READY' });
    return { status: 'ok' };
  }
}
@Module({ imports: [DatabaseModule, QueueModule], controllers: [HealthController] })
export class HealthModule {}
