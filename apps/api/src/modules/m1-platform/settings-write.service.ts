import { Inject, Injectable } from '@nestjs/common';
import type { SystemSettingsPatch, SystemSettingsResponse } from '@vpm/shared';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { CallerVerificationService } from './core/caller-verification.service.js';
import { SettingsService } from './core/settings.service.js';

@Injectable()
export class SettingsWriteService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly callerVerification: CallerVerificationService,
    private readonly settingsService: SettingsService,
  ) {}

  async update(values: SystemSettingsPatch, caller: WriteCaller): Promise<SystemSettingsResponse> {
    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      await this.callerVerification.verifyWriterInTx(tx, caller, 'settings.manage');
      await this.settingsService.setManyInTx(tx, caller.actor, values, {
        keepSessionId: caller.sessionId,
      });
      return this.settingsService.getAll(tx);
    });
  }
}
