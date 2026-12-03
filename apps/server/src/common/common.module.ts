import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { config } from '../config';
import { DbService } from '../db/client';
import { AuthGuard } from './auth';
import { ApprovalService, AuditService, NodeService, SequenceService, SettingsService } from './services';

@Global()
@Module({
  imports: [JwtModule.register({ secret: config.jwtSecret, global: true })],
  providers: [DbService, AuthGuard, SequenceService, AuditService, SettingsService, NodeService, ApprovalService],
  exports: [DbService, AuthGuard, SequenceService, AuditService, SettingsService, NodeService, ApprovalService, JwtModule],
})
export class CommonModule {}
