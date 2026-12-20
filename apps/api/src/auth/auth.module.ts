import { Module } from '@nestjs/common';
import { DatabaseModule } from '../infrastructure/database.module.js';
import { AuthService } from './auth.service.js';
import { AuthGuard } from './auth.guard.js';
import { CsrfService, CsrfGuard } from './csrf.service.js';
import { AuthController, IdentityController } from './auth.controller.js';

@Module({
  imports: [DatabaseModule],
  providers: [AuthService, AuthGuard, CsrfService, CsrfGuard],
  controllers: [AuthController, IdentityController],
  exports: [AuthService, AuthGuard, CsrfGuard, CsrfService],
})
export class AuthModule {}
