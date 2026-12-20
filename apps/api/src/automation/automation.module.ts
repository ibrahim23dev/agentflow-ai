import {
  Module,
  Sse,
  Controller,
  Body,
  Get,
  Post,
  Param,
  Headers,
  Req,
  HttpCode,
  ParseUUIDPipe,
  BadRequestException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags, type SchemaObject } from '@nestjs/swagger';
import { z } from 'zod';
import { followUpSchema, recoverySchema } from '@agentflow/domain';
import { timer, exhaustMap, map, take } from 'rxjs';
import { AuthService } from '../auth/auth.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { CsrfService, cookies } from '../auth/csrf.service.js';
import { intakeSchema, pricingPolicySchema } from '@agentflow/ai';
import { DatabaseService, DatabaseModule } from '../infrastructure/database.module.js';
import { principal } from '../auth/auth.guard.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';

class FollowUpDto {
  static readonly schema = followUpSchema;
  declare at: string;
}
class RecoveryDto {
  static readonly schema = recoverySchema;
  declare reason: string;
  declare version: number;
}
class EmptyDto {
  static readonly schema = z.strictObject({});
}
class PolicyDto {
  static readonly schema = pricingPolicySchema;
  declare currency: string;
  declare roundingScale: number;
  declare roundingMode: 'HALF_UP' | 'HALF_EVEN';
  declare requireKnownInventory: boolean;
}
class IntakeDto {
  static readonly schema = intakeSchema;
  declare workflowId: string;
  declare text: string;
  declare senderEmail: string;
  declare untrustedContent: { kind: 'upload' | 'document'; text: string }[];
}
@ApiTags('Automation')
@ApiBearerAuth()
@Controller('organizations/:organizationId/automation')
export class AutomationController {
  constructor(
    private readonly database: DatabaseService,
    private readonly auth: AuthService,
    private readonly csrf: CsrfService,
  ) {}
  @Post('configurations')
  @ApiBody({
    schema: z.toJSONSchema(pricingPolicySchema, { target: 'openapi-3.0' }) as SchemaObject,
  })
  async configure(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body() body: PolicyDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.database.automation.configure(principal(req).userId, org, body) };
  }
  @Post('requests')
  @HttpCode(202)
  @ApiBody({
    schema: z.toJSONSchema(intakeSchema, { target: 'openapi-3.0', io: 'input' }) as SchemaObject,
  })
  async submit(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body() body: IntakeDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    if (!key) throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
    return { data: await this.database.automation.submit(principal(req).userId, org, body, key) };
  }
  @Get('runs/:id')
  async get(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.database.automation.get(principal(req).userId, org, id) };
  }
  @Get('runs/:id/jobs')
  async jobs(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.database.delivery.inspect(principal(req).userId, org, id) };
  }
  @Sse('runs/:id/progress')
  progress(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    const header = req.get('authorization');
    const token = header?.startsWith('Bearer ')
      ? header.slice(7)
      : cookies(req)[this.csrf.names.access];
    return timer(0, 1000).pipe(
      take(30),
      exhaustMap(async () => {
        const actor = await this.auth.authenticate(token!);
        return {
          run: await this.database.automation.get(actor.userId, org, id),
          jobs: await this.database.delivery.inspect(actor.userId, org, id),
        };
      }),
      map((data) => ({ type: 'progress', data })),
    );
  }
  @ApiBody({ schema: { type: 'object', additionalProperties: false } })
  @Post('runs/:id/sandbox-email')
  @HttpCode(202)
  async sandbox(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EmptyDto,
    @Headers('idempotency-key') key: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return {
      data: await this.database.delivery.enqueue(
        principal(req).userId,
        org,
        id,
        'sandbox.email.v1',
        body,
        key ?? '',
      ),
    };
  }
  @ApiBody({ schema: z.toJSONSchema(followUpSchema, { target: 'openapi-3.0' }) as SchemaObject })
  @Post('runs/:id/follow-ups')
  @HttpCode(202)
  async followup(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: FollowUpDto,
    @Headers('idempotency-key') key: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return {
      data: await this.database.delivery.enqueue(
        principal(req).userId,
        org,
        id,
        'followup.reminder.v1',
        body,
        key ?? '',
      ),
    };
  }
  @Get('jobs/:id')
  async job(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.database.delivery.inspectJob(principal(req).userId, org, id) };
  }
  @ApiBody({ schema: z.toJSONSchema(recoverySchema, { target: 'openapi-3.0' }) as SchemaObject })
  @Post('jobs/:id/retry')
  @HttpCode(202)
  async retry(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecoveryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.database.delivery.retry(principal(req).userId, org, id, body) };
  }
  @Post('jobs/:id/cancel')
  @HttpCode(204)
  async cancelJob(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.database.delivery.cancel(principal(req).userId, org, id);
  }
  @Post('runs/:id/cancel')
  @HttpCode(204)
  async cancel(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.database.automation.cancel(principal(req).userId, org, id);
  }
}
@Module({ imports: [DatabaseModule, AuthModule], controllers: [AutomationController] })
export class AutomationModule {}
