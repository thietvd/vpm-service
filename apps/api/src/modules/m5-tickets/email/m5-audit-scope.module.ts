import { Module } from '@nestjs/common';
import { M3AuditScopeModule } from '../../m3-equipment/m3-audit-scope.module.js';
import { EmailVisibilityService } from './email-visibility.service.js';

/** `M1Module` imports this module, so it must not import `M1Module`. */
@Module({
  imports: [M3AuditScopeModule],
  providers: [EmailVisibilityService],
  exports: [EmailVisibilityService],
})
export class M5AuditScopeModule {}
