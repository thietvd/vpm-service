import { Module } from '@nestjs/common';
import { EquipmentAuditScopeService } from './equipment-audit-scope.service.js';

@Module({
  providers: [EquipmentAuditScopeService],
  exports: [EquipmentAuditScopeService],
})
export class M3AuditScopeModule {}
