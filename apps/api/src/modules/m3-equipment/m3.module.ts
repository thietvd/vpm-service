import { Module } from '@nestjs/common';
import { LOOKUP_MAX_ITEMS } from '@vpm/shared';
import { M1Module } from '../m1-platform/m1.module.js';
import { M2Module } from '../m2-customers/m2.module.js';
import { M4Module } from '../m4-sla-config/m4.module.js';
import { EQUIPMENT_LOOKUP_MAX_ITEMS, EquipmentLookupService } from './equipment-lookup.service.js';
import { EquipmentController } from './equipment.controller.js';
import { EquipmentService } from './equipment.service.js';

@Module({
  imports: [M1Module, M2Module, M4Module],
  controllers: [EquipmentController],
  providers: [
    {
      provide: EQUIPMENT_LOOKUP_MAX_ITEMS,
      useValue: LOOKUP_MAX_ITEMS,
    },
    EquipmentService,
    EquipmentLookupService,
  ],
  exports: [EquipmentService, EquipmentLookupService],
})
export class M3Module {}
