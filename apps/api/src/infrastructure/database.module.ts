import { Inject, Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { createDatabase, TenantDatabase, type Prisma } from '@agentflow/database';
import type { ApiEnvironment } from '@agentflow/config';
import {
  AutomationRuntime,
  runtimeOptions,
  WorkflowDelivery,
  deliveryOptions,
} from '@agentflow/domain';
import { ENV } from './runtime.module.js';

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly client;
  readonly tenants: TenantDatabase;
  readonly automation: AutomationRuntime;
  readonly delivery: WorkflowDelivery;
  constructor(@Inject(ENV) env: ApiEnvironment) {
    this.client = createDatabase(env.DATABASE_URL, env.DATABASE_POOL_SIZE);
    this.tenants = new TenantDatabase(this.client);
    this.automation = new AutomationRuntime(this.client, runtimeOptions(env));
    this.delivery = new WorkflowDelivery(this.client, this.automation, deliveryOptions(env));
  }
  async identity<T>(callback: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.client.$transaction(callback, { timeout: 10000, maxWait: 3000 });
  }
  async ping(): Promise<void> {
    await this.client.$queryRaw`SELECT 1`;
  }
  async onApplicationShutdown(): Promise<void> {
    await this.client.$disconnect();
  }
}
@Module({ providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
