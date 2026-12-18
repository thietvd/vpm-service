import { Body, Controller, Get, Param, Post, Put, Req } from '@nestjs/common';
import {
  createSlaLevelSchema,
  updateSlaLevelSchema,
  type CreateSlaLevelInput,
  type SlaLevelDto,
  type UpdateSlaLevelInput,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../m1-platform/core/require-permission.js';
import { SlaLevelsService } from './sla-levels.service.js';

@RequirePermission('sla.manage')
@Controller('sla/levels')
export class SlaLevelsController {
  constructor(private readonly slaLevelsService: SlaLevelsService) {}

  @Get()
  async list(): Promise<SlaLevelDto[]> {
    return this.slaLevelsService.list();
  }

  @Post()
  async create(
    @Body(new ZodValidationPipe(createSlaLevelSchema)) body: CreateSlaLevelInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<SlaLevelDto> {
    return this.slaLevelsService.create(body, callerFrom(req));
  }

  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateSlaLevelSchema)) body: UpdateSlaLevelInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<SlaLevelDto> {
    return this.slaLevelsService.update(id, body, callerFrom(req));
  }
}
