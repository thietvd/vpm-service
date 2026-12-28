import { Body, Controller, Get, Param, Post, Put, Req } from '@nestjs/common';
import {
  createStationSchema,
  updateStationSchema,
  type CreateStationInput,
  type StationDto,
  type UpdateStationInput,
} from '@vpm/shared';
import { ApiError } from '../../common/errors.js';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { AllowAnyUser, RequirePermission } from './core/require-permission.js';
import { RequireWebSession } from './core/web-session.guard.js';
import { StationsService } from './stations.service.js';

@Controller('stations')
export class StationsController {
  constructor(private readonly stationsService: StationsService) {}

  @AllowAnyUser()
  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<StationDto[]> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.stationsService.listForUser(req.user.id);
  }

  @RequirePermission('station.manage')
  @RequireWebSession()
  @Post()
  async create(
    @Body(new ZodValidationPipe(createStationSchema)) body: CreateStationInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<StationDto> {
    return this.stationsService.create(body, callerFrom(req));
  }

  @RequirePermission('station.manage')
  @RequireWebSession()
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateStationSchema)) body: UpdateStationInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<StationDto> {
    return this.stationsService.update(id, body, callerFrom(req));
  }
}
