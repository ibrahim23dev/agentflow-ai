import { AutomationModule } from './automation/automation.module.js';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RuntimeModule } from './infrastructure/runtime.module.js';
import { QueueModule } from './infrastructure/queue.module.js';
import { HealthModule } from './health/health.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AuthGuard } from './auth/auth.guard.js';
import { CsrfGuard } from './auth/csrf.service.js';
import { TenantModule } from './tenancy/tenant.module.js';
import { RateLimitGuard } from './common/rate-limit.guard.js';

@Module({
  imports: [RuntimeModule, QueueModule, HealthModule, AuthModule, TenantModule, AutomationModule],
  providers: [
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_GUARD, useExisting: CsrfGuard },
  ],
})
export class AppModule {}
