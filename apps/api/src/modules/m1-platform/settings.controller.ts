import { Body, Controller, Get, Put, Req } from '@nestjs/common';
import {
  systemSettingsPatchSchema,
  type SystemSettingsPatch,
  type SystemSettingsResponse,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { RequirePermission } from './core/require-permission.js';
import { SettingsService } from './core/settings.service.js';
import { RequireWebSession } from './core/web-session.guard.js';
import { SettingsWriteService } from './settings-write.service.js';

@RequirePermission('settings.manage')
@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settingsService: SettingsService,
    private readonly settingsWriteService: SettingsWriteService,
  ) {}

  @Get()
  async getAll(): Promise<SystemSettingsResponse> {
    return this.settingsService.getAll();
  }

  @RequireWebSession()
  @Put()
  async update(
    @Body(new ZodValidationPipe(systemSettingsPatchSchema)) body: SystemSettingsPatch,
    @Req() req: AuthenticatedRequest,
  ): Promise<SystemSettingsResponse> {
    return this.settingsWriteService.update(body, callerFrom(req));
  }
}
