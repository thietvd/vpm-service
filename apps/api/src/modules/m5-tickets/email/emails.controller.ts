import { Controller, Get, Param, Query, Req } from '@nestjs/common';
import {
  listEmailMessagesQuerySchema,
  listEmailQueueQuerySchema,
  type EmailDetailDto,
  type EmailListItemDto,
  type EmailSourceDto,
  type ListEmailMessagesQuery,
  type ListEmailQueueQuery,
  type Page,
} from '@vpm/shared';
import { callerFrom } from '../../../common/request-context.js';
import { ZodValidationPipe } from '../../../common/zod.pipe.js';
import { idParamSchema } from '../../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../../m1-platform/core/require-permission.js';
import { EmailQueryService } from './email-query.service.js';

@Controller('emails')
export class EmailsController {
  constructor(private readonly emailQueryService: EmailQueryService) {}

  @RequirePermission('email.handle')
  @Get()
  async list(
    @Query(new ZodValidationPipe(listEmailMessagesQuerySchema)) query: ListEmailMessagesQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<EmailListItemDto>> {
    return this.emailQueryService.list(query, callerFrom(req));
  }

  // Static routes MUST be declared before `:id` routes.
  @RequirePermission('email.handle')
  @Get('queue')
  async listQueue(
    @Query(new ZodValidationPipe(listEmailQueueQuerySchema)) query: ListEmailQueueQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<EmailListItemDto>> {
    return this.emailQueryService.listQueue(query, callerFrom(req));
  }

  @RequirePermission('email.handle')
  @Get(':id')
  async getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailDetailDto> {
    return this.emailQueryService.getById(id, callerFrom(req));
  }

  @RequirePermission('email.handle')
  @Get(':id/source')
  async getSource(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailSourceDto> {
    return this.emailQueryService.getSource(id, callerFrom(req));
  }
}
