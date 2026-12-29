import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  ignoreEmailSchema,
  listEmailMessagesQuerySchema,
  listEmailQueueQuerySchema,
  updateEmailManualSchema,
  type EmailActionResultDto,
  type EmailDetailDto,
  type EmailListItemDto,
  type EmailQueueAlertDto,
  type EmailSourceDto,
  type IgnoreEmailInput,
  type ListEmailMessagesQuery,
  type ListEmailQueueQuery,
  type Page,
  type UpdateEmailManualInput,
} from '@vpm/shared';
import { z } from 'zod';
import { callerFrom } from '../../../common/request-context.js';
import { ZodValidationPipe } from '../../../common/zod.pipe.js';
import { idParamSchema } from '../../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../../m1-platform/core/require-permission.js';
import { EmailActionService } from './email-action.service.js';
import { EmailAlertService } from './email-alert.service.js';
import { EmailQueryService } from './email-query.service.js';

/** No body or an empty object. */
const reprocessBodySchema = z.preprocess(
  (val) => (val === undefined ? {} : val),
  z.strictObject({}),
);

@Controller('emails')
export class EmailsController {
  constructor(
    private readonly emailQueryService: EmailQueryService,
    private readonly emailActionService: EmailActionService,
    private readonly emailAlertService: EmailAlertService,
  ) {}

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
  @Get('queue/alert')
  async queueAlert(@Req() req: AuthenticatedRequest): Promise<EmailQueueAlertDto> {
    const now = new Date();
    return this.emailQueryService.inReadTx(callerFrom(req), (tx, scope) =>
      this.emailAlertService.queueAlert(tx, scope, now),
    );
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

  @RequirePermission('email.handle')
  @Put(':id/manual')
  async updateManual(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateEmailManualSchema)) body: UpdateEmailManualInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailActionResultDto> {
    return this.emailActionService.updateManual(id, body, callerFrom(req));
  }

  @RequirePermission('email.handle')
  @Post(':id/ignore')
  @HttpCode(200)
  async ignore(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(ignoreEmailSchema)) body: IgnoreEmailInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailActionResultDto> {
    return this.emailActionService.ignore(id, body, callerFrom(req));
  }

  @RequirePermission('email.handle')
  @Post(':id/reprocess')
  @HttpCode(200)
  async reprocess(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(reprocessBodySchema)) _body: z.infer<typeof reprocessBodySchema>,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailActionResultDto> {
    return this.emailActionService.reprocess(id, callerFrom(req));
  }
}
