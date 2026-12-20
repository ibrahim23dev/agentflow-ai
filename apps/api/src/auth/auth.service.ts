import {
  Inject,
  Injectable,
  UnauthorizedException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { hash, verify, argon2id } from 'argon2';
import { SignJWT, jwtVerify } from 'jose';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ApiEnvironment, AppLogger } from '@agentflow/config';
import type { Prisma } from '@agentflow/database';
import { DatabaseService } from '../infrastructure/database.module.js';
import { ENV, LOG } from '../infrastructure/runtime.module.js';
import type { Principal } from './auth.types.js';

const passwordOptions = { type: argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 } as const;
const dummyHash = hash(randomBytes(32).toString('hex'), passwordOptions);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function parseRefresh(token: string | undefined) {
  if (!token || token.length > 128) return null;
  const [id, secret, extra] = token.split('.');
  return id && uuid.test(id) && secret && /^[A-Za-z0-9_-]{43}$/.test(secret) && !extra
    ? { id, tokenHash: digest(token) }
    : null;
}
function equalHash(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
@Injectable()
export class AuthService {
  private readonly key;
  constructor(
    private readonly database: DatabaseService,
    @Inject(ENV) private readonly env: ApiEnvironment,
    @Inject(LOG) private readonly logger: AppLogger,
  ) {
    this.key = new TextEncoder().encode(env.AUTH_JWT_SECRET);
  }
  private async lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))`;
  }
  private newRefresh(
    userId: string,
    expiresAt: Date,
    familyId: string = randomUUID(),
    parentId?: string,
  ) {
    const id = randomUUID();
    const refreshToken = `${id}.${randomBytes(32).toString('base64url')}`;
    return {
      refreshToken,
      record: { id, userId, familyId, parentId, tokenHash: digest(refreshToken), expiresAt },
    };
  }
  private async access(
    userId: string,
    sessionId: string,
    passwordVersion: number,
  ): Promise<string> {
    return new SignJWT({ sid: sessionId, pv: passwordVersion })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer('agentflow-api')
      .setAudience('agentflow-client')
      .setIssuedAt()
      .setExpirationTime(`${this.env.AUTH_ACCESS_TTL_SECONDS}s`)
      .sign(this.key);
  }
  async login(email: string, password: string) {
    const user = await this.database.identity((tx) => tx.user.findUnique({ where: { email } }));
    let valid = false;
    try {
      valid = await verify(user?.passwordHash ?? (await dummyHash), password);
    } catch {
      /* same public authentication failure */
    }
    if (!user || !valid || user.disabledAt || user.deletedAt)
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS' });
    const expiresAt = new Date(Date.now() + this.env.AUTH_REFRESH_TTL_DAYS * 86400000);
    const next = this.newRefresh(user.id, expiresAt);
    await this.database.identity(async (tx) => {
      await this.lockUser(tx, user.id);
      const current = await tx.user.findUnique({ where: { id: user.id } });
      if (
        !current ||
        current.disabledAt ||
        current.deletedAt ||
        current.passwordHash !== user.passwordHash ||
        current.passwordVersion !== user.passwordVersion
      )
        throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS' });
      await tx.refreshSession.create({ data: next.record });
    });
    this.logger.info({ action: 'auth.login', userId: user.id }, 'Authentication event');
    return {
      accessToken: await this.access(user.id, next.record.id, user.passwordVersion),
      refreshToken: next.refreshToken,
      expiresAt,
      user: { id: user.id, email: user.email, name: user.name },
    };
  }
  async refresh(raw: string | undefined) {
    const supplied = parseRefresh(raw);
    if (!supplied) throw new UnauthorizedException({ code: 'SESSION_INVALID' });
    const result = await this.database.identity(async (tx) => {
      const initial = await tx.refreshSession.findUnique({ where: { id: supplied.id } });
      if (!initial || !equalHash(initial.tokenHash, supplied.tokenHash)) return null;
      await this.lockUser(tx, initial.userId);
      const session = await tx.refreshSession.findUniqueOrThrow({ where: { id: supplied.id } });
      const user = await tx.user.findUniqueOrThrow({ where: { id: session.userId } });
      if (session.rotatedAt || session.revokedAt) {
        // Return a failure marker after committing revocation; throwing here would roll it back.
        await tx.refreshSession.updateMany({
          where: { familyId: session.familyId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        return null;
      }
      if (session.expiresAt <= new Date() || user.disabledAt || user.deletedAt) return null;
      const next = this.newRefresh(user.id, session.expiresAt, session.familyId, session.id);
      await tx.refreshSession.update({
        where: { id: session.id },
        data: { rotatedAt: new Date() },
      });
      await tx.refreshSession.create({ data: next.record });
      return { next, passwordVersion: user.passwordVersion };
    });
    if (!result) {
      this.logger.warn({ action: 'auth.refresh_rejected' }, 'Authentication event');
      throw new UnauthorizedException({ code: 'SESSION_INVALID' });
    }
    return {
      accessToken: await this.access(
        result.next.record.userId,
        result.next.record.id,
        result.passwordVersion,
      ),
      refreshToken: result.next.refreshToken,
      expiresAt: result.next.record.expiresAt,
    };
  }
  async authenticate(token: string): Promise<Principal> {
    let claims: { userId: string; sessionId: string; passwordVersion: number };
    try {
      if (token.length > 4096) throw new Error();
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: 'agentflow-api',
        audience: 'agentflow-client',
        typ: 'JWT',
      });
      if (
        !payload.sub ||
        !uuid.test(payload.sub) ||
        typeof payload.sid !== 'string' ||
        !uuid.test(payload.sid) ||
        typeof payload.pv !== 'number'
      )
        throw new Error();
      claims = { userId: payload.sub, sessionId: payload.sid, passwordVersion: payload.pv };
    } catch {
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    }
    let session;
    try {
      session = await this.database.identity((tx) =>
        tx.refreshSession.findUnique({
          where: { id: claims.sessionId },
          select: {
            id: true,
            userId: true,
            revokedAt: true,
            rotatedAt: true,
            expiresAt: true,
            user: { select: { passwordVersion: true, disabledAt: true, deletedAt: true } },
          },
        }),
      );
    } catch {
      throw new ServiceUnavailableException({ code: 'AUTH_UNAVAILABLE' });
    }
    if (
      !session ||
      session.userId !== claims.userId ||
      session.revokedAt ||
      session.rotatedAt ||
      session.expiresAt <= new Date() ||
      session.user.disabledAt ||
      session.user.deletedAt ||
      session.user.passwordVersion !== claims.passwordVersion
    )
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    return Object.freeze({ userId: session.userId, sessionId: session.id });
  }
  async logout(raw: string | undefined): Promise<void> {
    const supplied = parseRefresh(raw);
    if (!supplied) return;
    await this.database.identity(async (tx) => {
      const session = await tx.refreshSession.findUnique({ where: { id: supplied.id } });
      if (!session || !equalHash(session.tokenHash, supplied.tokenHash)) return;
      await this.lockUser(tx, session.userId);
      await tx.refreshSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }
  async revokeAll(userId: string): Promise<void> {
    await this.database.identity(async (tx) => {
      await this.lockUser(tx, userId);
      await tx.refreshSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }
  async revokeSession(userId: string, id: string): Promise<void> {
    await this.database.identity(async (tx) => {
      await this.lockUser(tx, userId);
      const session = await tx.refreshSession.findFirst({ where: { id, userId } });
      if (!session) throw new NotFoundException();
      await tx.refreshSession.updateMany({
        where: { familyId: session.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });
  }
  async sessions(userId: string) {
    return this.database.identity((tx) =>
      tx.refreshSession.findMany({
        where: { userId, rotatedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        select: { id: true, createdAt: true, expiresAt: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
  }
  async me(userId: string) {
    return this.database.identity(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
      const user = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { id: true, email: true, name: true },
      });
      const memberships = await tx.membership.findMany({
        where: { userId, active: true },
        select: { id: true, role: true, organizationId: true },
      });
      const organizations = await tx.organization.findMany({
        where: { id: { in: memberships.map((m) => m.organizationId) }, deletedAt: null },
        select: { id: true, name: true },
      });
      return {
        ...user,
        memberships: memberships.flatMap((m) => {
          const org = organizations.find((o) => o.id === m.organizationId);
          return org ? [{ ...m, organizationName: org.name }] : [];
        }),
      };
    });
  }
}
