import { Module } from '@nestjs/common';
import { EquipmentAuditScopeService } from './equipment-audit-scope.service.js';
import { EquipmentScopeService } from './equipment-scope.service.js';

@Module({
  providers: [EquipmentAuditScopeService, EquipmentScopeService],
  exports: [EquipmentAuditScopeService, EquipmentScopeService],
})
export class M3AuditScopeModule {}
