import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBody, ApiTags, type SchemaObject } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { loginSchema } from '@agentflow/contracts';
import { AuthService } from './auth.service.js';
import { CsrfService, cookies } from './csrf.service.js';
import { Public } from './public.js';
import { principal } from './auth.guard.js';
import type { AuthenticatedRequest } from './auth.types.js';

class LoginDto {
  static readonly schema = loginSchema;
  declare email: string;
  declare password: string;
}
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly csrf: CsrfService,
  ) {}
  @Public()
  @Get('csrf')
  token(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return { data: { csrfToken: this.csrf.issue(req, res) } };
  }
  @Public()
  @Post('login')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(loginSchema, { target: 'openapi-3.0' }) as SchemaObject })
  async login(
    @Body() body: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const session = await this.auth.login(body.email, body.password);
    const csrfToken = this.csrf.setSession(req, res, session);
    return { data: { accessToken: session.accessToken, user: session.user, csrfToken } };
  }
  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    try {
      const session = await this.auth.refresh(cookies(req)[this.csrf.names.refresh]);
      return {
        data: {
          accessToken: session.accessToken,
          csrfToken: this.csrf.setSession(req, res, session),
        },
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) this.csrf.clear(res);
      throw error;
    }
  }
  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(cookies(req)[this.csrf.names.refresh]);
    this.csrf.clear(res);
  }
  @Post('logout-all')
  @HttpCode(204)
  async logoutAll(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: Response) {
    await this.auth.revokeAll(principal(req).userId);
    this.csrf.clear(res);
  }
  @Get('sessions')
  async sessions(@Req() req: AuthenticatedRequest) {
    return { data: await this.auth.sessions(principal(req).userId) };
  }
  @Delete('sessions/:id')
  @HttpCode(204)
  async revoke(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthenticatedRequest) {
    await this.auth.revokeSession(principal(req).userId, id);
  }
}
@ApiTags('Identity')
@Controller('me')
export class IdentityController {
  constructor(private readonly auth: AuthService) {}
  @Get() async me(@Req() req: AuthenticatedRequest) {
    return { data: await this.auth.me(principal(req).userId) };
  }
}
