import { Module } from '@nestjs/common';
import { DatabaseModule } from '../infrastructure/database.module.js';
import { TenantService } from './tenant.service.js';
import { TenantController } from './tenant.controller.js';
@Module({ imports: [DatabaseModule], providers: [TenantService], controllers: [TenantController] })
export class TenantModule {}
