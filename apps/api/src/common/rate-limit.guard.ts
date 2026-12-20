import {
  Inject,
  Injectable,
  HttpException,
  ServiceUnavailableException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Response } from 'express';
import type { ApiEnvironment } from '@agentflow/config';
import type { CorrelatedRequest } from './correlation.js';
import { QueueService } from '../infrastructure/queue.module.js';
import { ENV } from '../infrastructure/runtime.module.js';

const script = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return {count, redis.call('PTTL', KEYS[1])}
`;
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    @Inject(ENV) private readonly env: ApiEnvironment,
    private readonly queue: QueueService,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<CorrelatedRequest>();
    // Probe endpoints are exempt so load balancers cannot exhaust their own budget.
    if (['/api/v1/health/live', '/api/v1/health/ready'].includes(req.path)) return true;
    const res = context.switchToHttp().getResponse<Response>();
    const login = req.path === '/api/v1/auth/login';
    const limit = login ? this.env.AUTH_LOGIN_RATE_LIMIT : this.env.RATE_LIMIT_MAX;
    const window = login ? 900 : this.env.RATE_LIMIT_WINDOW_SECONDS;
    let result: unknown;
    try {
      result = await this.queue.redis.eval(
        script,
        1,
        `${this.env.QUEUE_PREFIX}:rate:${login ? 'login:' : ''}${req.ip ?? 'unknown'}`,
        window * 1000,
      );
    } catch {
      throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
    }
    if (!Array.isArray(result) || typeof result[0] !== 'number' || typeof result[1] !== 'number')
      throw new ServiceUnavailableException({ code: 'RATE_LIMIT_UNAVAILABLE' });
    const [count, ttl] = result as [number, number];
    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, limit - count));
    if (count > limit) {
      res.setHeader('Retry-After', Math.max(1, Math.ceil(ttl / 1000)));
      throw new HttpException({ code: 'RATE_LIMIT_EXCEEDED' }, 429);
    }
    return true;
  }
}
