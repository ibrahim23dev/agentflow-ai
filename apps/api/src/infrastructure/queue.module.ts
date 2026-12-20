import { Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import { createRedis, redisOptions, type ApiEnvironment, type AppLogger } from '@agentflow/config';
import { FOUNDATION_QUEUE } from '@agentflow/contracts';
import { ENV, LOG } from './runtime.module.js';

@Injectable()
export class QueueService implements OnApplicationShutdown {
  readonly redis;
  private readonly queue;
  constructor(@Inject(ENV) env: ApiEnvironment, @Inject(LOG) logger: AppLogger) {
    this.redis = createRedis(env.REDIS_URL);
    this.redis.on('error', () =>
      logger.warn({ code: 'REDIS_CONNECTION_ERROR' }, 'Redis unavailable'),
    );
    this.queue = new Queue(FOUNDATION_QUEUE, {
      connection: redisOptions(env.REDIS_URL),
      prefix: env.QUEUE_PREFIX,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    });
    this.queue.on('error', () =>
      logger.warn({ code: 'QUEUE_CONNECTION_ERROR' }, 'Queue unavailable'),
    );
  }
  async ping(): Promise<void> {
    await this.redis.ping();
  }
  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
    this.redis.disconnect();
  }
}
@Module({ providers: [QueueService], exports: [QueueService] })
export class QueueModule {}
