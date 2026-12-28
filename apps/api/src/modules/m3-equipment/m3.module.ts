import { Module } from '@nestjs/common';
import { LOOKUP_MAX_ITEMS } from '@vpm/shared';
import { M1Module } from '../m1-platform/m1.module.js';
import { M2Module } from '../m2-customers/m2.module.js';
import { M4Module } from '../m4-sla-config/m4.module.js';
import {
  EQUIPMENT_EXPORT_MAX_CONCURRENT,
  EQUIPMENT_EXPORT_MAX_ROWS,
  EquipmentExportService,
  EXCEL_EXPORT_MAX_CONCURRENT,
  EXPORT_MAX_ROWS,
} from './equipment-export.service.js';
import {
  EQUIPMENT_IMPORT_MAX_CONCURRENT,
  EquipmentImportService,
  EXCEL_IMPORT_MAX_CONCURRENT,
} from './equipment-import.service.js';
import { EQUIPMENT_LOOKUP_MAX_ITEMS, EquipmentLookupService } from './equipment-lookup.service.js';
import { EquipmentController } from './equipment.controller.js';
import { EquipmentService } from './equipment.service.js';
import { M3AuditScopeModule } from './m3-audit-scope.module.js';

@Module({
  imports: [M1Module, M2Module, M4Module, M3AuditScopeModule],
  controllers: [EquipmentController],
  providers: [
    {
      provide: EQUIPMENT_LOOKUP_MAX_ITEMS,
      useValue: LOOKUP_MAX_ITEMS,
    },
    {
      provide: EQUIPMENT_EXPORT_MAX_ROWS,
      useValue: EXPORT_MAX_ROWS,
    },
    {
      provide: EQUIPMENT_EXPORT_MAX_CONCURRENT,
      useValue: EXCEL_EXPORT_MAX_CONCURRENT,
    },
    {
      provide: EQUIPMENT_IMPORT_MAX_CONCURRENT,
      useValue: EXCEL_IMPORT_MAX_CONCURRENT,
    },
    EquipmentService,
    EquipmentLookupService,
    EquipmentImportService,
    EquipmentExportService,
  ],
  exports: [
    M3AuditScopeModule,
    EquipmentService,
    EquipmentLookupService,
    EquipmentImportService,
    EquipmentExportService,
  ],
})
export class M3Module {}
