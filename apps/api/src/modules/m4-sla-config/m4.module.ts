import { Module } from '@nestjs/common';
import { M1Module } from '../m1-platform/m1.module.js';
import { M2Module } from '../m2-customers/m2.module.js';
import { CalendarsController } from './calendars.controller.js';
import { CalendarsService } from './calendars.service.js';
import { SlaConfigController } from './sla-config.controller.js';
import { SlaConfigService } from './sla-config.service.js';
import { SlaLevelsController } from './sla-levels.controller.js';
import { SlaLevelsService } from './sla-levels.service.js';

@Module({
  imports: [M1Module, M2Module],
  controllers: [SlaLevelsController, CalendarsController, SlaConfigController],
  providers: [SlaLevelsService, CalendarsService, SlaConfigService],
  exports: [SlaLevelsService, CalendarsService, SlaConfigService],
})
export class M4Module {}
