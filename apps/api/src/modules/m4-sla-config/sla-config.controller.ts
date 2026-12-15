import { Body, Controller, Get, Param, Put, Req } from '@nestjs/common';
import { updateSlaConfigSchema, type SlaConfigDto, type UpdateSlaConfigInput } from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../m1-platform/core/require-permission.js';
import { SlaConfigService } from './sla-config.service.js';

@RequirePermission('sla.manage')
@Controller('customers')
export class SlaConfigController {
  constructor(private readonly slaConfigService: SlaConfigService) {}

  @Get(':id/sla-config')
  async getByCustomer(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
  ): Promise<SlaConfigDto> {
    return this.slaConfigService.getByCustomer(id);
  }

  @Put(':id/sla-config')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateSlaConfigSchema)) body: UpdateSlaConfigInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<SlaConfigDto> {
    return this.slaConfigService.update(id, body, callerFrom(req));
  }
}
