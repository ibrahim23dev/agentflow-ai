import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

export function createDatabase(connectionString: string, poolSize = 5): PrismaClient {
  const adapter = new PrismaPg({
    connectionString,
    max: poolSize,
    connectionTimeoutMillis: 2000,
    idleTimeoutMillis: 10000,
    statement_timeout: 2000,
    query_timeout: 2500,
  });
  return new PrismaClient({ adapter, log: [] });
}

export type DatabaseClient = ReturnType<typeof createDatabase>;

export { Prisma, Role } from './generated/prisma/client.js';
export type { TenantContext, TenantTransaction } from './tenant.js';
export { TenantDatabase, TenantAccessError, TenantRoleError } from './tenant.js';
