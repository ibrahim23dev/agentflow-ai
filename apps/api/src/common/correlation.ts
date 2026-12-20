import { randomUUID } from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { AppLogger } from '@agentflow/config';

export interface CorrelatedRequest extends Request {
  correlationId: string;
}
export function correlationMiddleware(logger: AppLogger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.headers['x-request-id'];
    const requestId =
      typeof incoming === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(incoming)
        ? incoming
        : randomUUID();
    (req as CorrelatedRequest).correlationId = requestId;
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('Cache-Control', 'no-store');
    const started = performance.now();
    res.once('finish', () => {
      // Path only: query strings and bodies may contain PII or secrets.
      logger.info(
        {
          requestId,
          method: req.method,
          path: req.path,
          statusCode: res.statusCode,
          durationMs: Math.round(performance.now() - started),
        },
        'HTTP request',
      );
    });
    next();
  };
}
