import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  BadRequestException,
  HttpException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiTags, type SchemaObject } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { approvalDecisionSchema, createProductSchema } from '@agentflow/contracts';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { principal } from '../auth/auth.guard.js';
import { TenantService } from './tenant.service.js';

class ProductDto {
  static readonly schema = createProductSchema;
  declare sku: string;
  declare name: string;
  declare description: string;
  declare unit: string;
  declare unitPrice: string;
  declare currency: string;
}
class DecisionDto {
  static readonly schema = approvalDecisionSchema;
  declare decision: 'APPROVE' | 'REJECT';
  declare reason: string;
}
function idempotency(value: string | undefined) {
  if (!value || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value))
    throw new BadRequestException({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
  return value;
}
@ApiTags('Tenant data')
@ApiBearerAuth()
@Controller('organizations/:organizationId')
export class TenantController {
  constructor(private readonly service: TenantService) {}
  @Get('products')
  async products(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.service.products(principal(req).userId, org) };
  }
  @Get('products/:id')
  async product(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.service.product(principal(req).userId, org, id) };
  }
  @Get('customers/:id')
  async customer(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return { data: await this.service.customer(principal(req).userId, org, id) };
  }
  @Post('products')
  @ApiBody({
    schema: z.toJSONSchema(createProductSchema, { target: 'openapi-3.0' }) as SchemaObject,
  })
  async create(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Body() body: ProductDto,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: AuthenticatedRequest,
  ) {
    return {
      data: await this.service.createProduct(
        principal(req).userId,
        org,
        body,
        idempotency(key),
        req.correlationId,
      ),
    };
  }
  @Get('approvals/:id')
  async approval(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.approval(principal(req).userId, org, id);
    res.setHeader('ETag', `"${result.version}"`);
    return { data: result };
  }
  @Post('approvals/:id/decision')
  @ApiBody({
    schema: z.toJSONSchema(approvalDecisionSchema, { target: 'openapi-3.0' }) as SchemaObject,
  })
  async decide(
    @Param('organizationId', ParseUUIDPipe) org: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DecisionDto,
    @Headers('if-match') match: string | undefined,
    @Headers('idempotency-key') key: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!match) throw new HttpException({ code: 'PRECONDITION_REQUIRED' }, 428);
    const version = /^"([1-9]\d*)"$/.exec(match)?.[1];
    if (!version || Number(version) > 2147483647)
      throw new BadRequestException({ code: 'INVALID_PRECONDITION' });
    const result = await this.service.decide(
      principal(req).userId,
      org,
      id,
      body,
      Number(version),
      idempotency(key),
      req.correlationId,
    );
    res.status(200).setHeader('ETag', `"${result.version}"`);
    return { data: result };
  }
}
