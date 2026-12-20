import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import type { AppLogger } from '@agentflow/config';
import { RuntimeError } from '@agentflow/domain';
import { TenantAccessError, TenantRoleError, Prisma } from '@agentflow/database';
import type { CorrelatedRequest } from './correlation.js';

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  constructor(private readonly logger: AppLogger) {}
  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const request = context.getRequest<CorrelatedRequest>();
    const parserError =
      typeof exception === 'object' && exception !== null && 'type' in exception
        ? exception.type
        : undefined;
    const status =
      exception instanceof RuntimeError
        ? ['IDEMPOTENCY_CONFLICT', 'RUN_NOT_CANCELLABLE'].includes(exception.code)
          ? 409
          : 400
        : exception instanceof TenantAccessError
          ? 404
          : exception instanceof TenantRoleError
            ? 403
            : exception instanceof Prisma.PrismaClientKnownRequestError &&
                exception.code === 'P2002'
              ? 409
              : exception instanceof Prisma.PrismaClientKnownRequestError &&
                  exception.code === 'P2003'
                ? 422
                : exception instanceof HttpException
                  ? exception.getStatus()
                  : parserError === 'entity.too.large'
                    ? 413
                    : parserError === 'entity.parse.failed'
                      ? 400
                      : 500;
    const body =
      exception instanceof RuntimeError
        ? { code: exception.code }
        : exception instanceof HttpException
          ? exception.getResponse()
          : undefined;
    const details =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const titles: Record<number, string> = {
      400: 'Bad Request',
      401: 'Unauthorized',
      403: 'Forbidden',
      409: 'Conflict',
      412: 'Precondition Failed',
      422: 'Unprocessable Entity',
      428: 'Precondition Required',
      404: 'Not Found',
      413: 'Payload Too Large',
      429: 'Too Many Requests',
      503: 'Service Unavailable',
    };
    const title = titles[status] ?? (status >= 500 ? 'Internal Server Error' : 'Request Failed');
    if (status >= 500)
      this.logger.error(
        { requestId: request.correlationId, status, code: 'HTTP_SERVER_ERROR' },
        'Request failed',
      );
    response
      .status(status)
      .type('application/problem+json')
      .json({
        type: 'about:blank',
        title,
        status,
        code: typeof details.code === 'string' ? details.code : `HTTP_${status}`,
        detail: status >= 500 ? 'The service cannot complete this request.' : title,
        requestId: request.correlationId,
        ...(Array.isArray(details.errors) ? { errors: details.errors } : {}),
      });
  }
}
