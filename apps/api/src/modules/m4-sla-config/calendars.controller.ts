import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  createCalendarSchema,
  listHolidaysQuerySchema,
  updateCalendarSchema,
  updateHolidaysSchema,
  type CreateCalendarInput,
  type HolidayDto,
  type ListHolidaysQuery,
  type UpdateCalendarInput,
  type UpdateHolidaysInput,
  type WorkCalendarDto,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../m1-platform/core/require-permission.js';
import { CalendarsService } from './calendars.service.js';

@RequirePermission('sla.manage')
@Controller('sla')
export class CalendarsController {
  constructor(private readonly calendarsService: CalendarsService) {}

  @Get('calendars')
  async list(@Req() req: AuthenticatedRequest): Promise<WorkCalendarDto[]> {
    return this.calendarsService.list(callerFrom(req));
  }

  @Get('calendars/:id')
  async getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkCalendarDto> {
    return this.calendarsService.getById(id, callerFrom(req));
  }

  @Post('calendars')
  async create(
    @Body(new ZodValidationPipe(createCalendarSchema)) body: CreateCalendarInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkCalendarDto> {
    return this.calendarsService.create(body, callerFrom(req));
  }

  @Put('calendars/:id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateCalendarSchema)) body: UpdateCalendarInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkCalendarDto> {
    return this.calendarsService.update(id, body, callerFrom(req));
  }

  @Get('holidays')
  async listHolidays(
    @Query(new ZodValidationPipe(listHolidaysQuerySchema)) query: ListHolidaysQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<HolidayDto[]> {
    return this.calendarsService.listHolidays(query.calendar_id, callerFrom(req));
  }

  @Put('holidays')
  async updateHolidays(
    @Body(new ZodValidationPipe(updateHolidaysSchema)) body: UpdateHolidaysInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<WorkCalendarDto> {
    return this.calendarsService.updateHolidays(body, callerFrom(req));
  }
}
