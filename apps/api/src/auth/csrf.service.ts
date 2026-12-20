import {
  Inject,
  Injectable,
  ForbiddenException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { doubleCsrf } from 'csrf-csrf';
import type { ApiEnvironment } from '@agentflow/config';
import { ENV } from '../infrastructure/runtime.module.js';

export function cookies(req: Request): Record<string, string> {
  const parsed: unknown = req.cookies;
  if (!parsed || typeof parsed !== 'object') return {};
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}
@Injectable()
export class CsrfService {
  readonly names;
  readonly options;
  private readonly protection;
  constructor(@Inject(ENV) private readonly env: ApiEnvironment) {
    const prefix = env.AUTH_COOKIE_SECURE ? '__Host-af_' : 'af_';
    this.names = {
      access: `${prefix}access`,
      refresh: `${prefix}refresh`,
      csrf: `${prefix}csrf`,
      binding: `${prefix}binding`,
    };
    this.options = {
      httpOnly: true,
      secure: env.AUTH_COOKIE_SECURE,
      sameSite: 'strict' as const,
      path: '/',
    };
    this.protection = doubleCsrf({
      getSecret: () => env.CSRF_SECRET,
      getSessionIdentifier: (req) =>
        cookies(req)[this.names.refresh]?.split('.')[0] ?? cookies(req)[this.names.binding] ?? '',
      cookieName: this.names.csrf,
      cookieOptions: { ...this.options, maxAge: env.AUTH_REFRESH_TTL_DAYS * 86400000 },
      getCsrfTokenFromRequest: (req) => req.get('X-CSRF-Token'),
    });
  }
  issue(req: Request, res: Response): string {
    if (!cookies(req)[this.names.binding]) {
      const binding = randomUUID();
      req.cookies = { ...cookies(req), [this.names.binding]: binding };
      res.cookie(this.names.binding, binding, { ...this.options, maxAge: 3600000 });
    }
    return this.protection.generateCsrfToken(req, res, { overwrite: true });
  }
  validate(req: Request): void {
    const origin = req.get('origin');
    if (!origin || !this.env.CORS_ORIGINS.includes(origin) || !this.protection.validateRequest(req))
      throw new ForbiddenException({ code: 'CSRF_INVALID' });
  }
  setSession(
    req: Request,
    res: Response,
    session: { accessToken: string; refreshToken: string; expiresAt: Date },
  ): string {
    res.cookie(this.names.access, session.accessToken, {
      ...this.options,
      maxAge: this.env.AUTH_ACCESS_TTL_SECONDS * 1000,
    });
    res.cookie(this.names.refresh, session.refreshToken, {
      ...this.options,
      expires: session.expiresAt,
    });
    req.cookies = { ...cookies(req), [this.names.refresh]: session.refreshToken };
    return this.issue(req, res);
  }
  clear(res: Response): void {
    for (const name of Object.values(this.names)) res.clearCookie(name, this.options);
  }
}
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(private readonly csrf: CsrfService) {}
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
    const tokenCookies = cookies(req);
    // Bearer-only requests do not use ambient browser credentials. Auth cookie routes always require CSRF.
    const cookieAuth = Boolean(
      tokenCookies[this.csrf.names.access] || tokenCookies[this.csrf.names.refresh],
    );
    const authCookieRoute = [
      '/api/v1/auth/login',
      '/api/v1/auth/refresh',
      '/api/v1/auth/logout',
    ].includes(req.path);
    if (!cookieAuth && !authCookieRoute && req.get('authorization')?.startsWith('Bearer '))
      return true;
    this.csrf.validate(req);
    return true;
  }
}
