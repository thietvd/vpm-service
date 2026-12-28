import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import {
  emailReviewSummaryQuerySchema,
  listEmailReviewsQuerySchema,
  saveEmailReviewSchema,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type EmailReviewSummaryQuery,
  type ListEmailReviewsQuery,
  type Page,
  type SaveEmailReviewInput,
} from '@vpm/shared';
import { callerFrom } from '../../../common/request-context.js';
import { ZodValidationPipe } from '../../../common/zod.pipe.js';
import { idParamSchema } from '../../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../../m1-platform/core/require-permission.js';
import { EmailReviewService } from './email-review.service.js';

@Controller('emails')
export class EmailReviewsController {
  constructor(private readonly emailReviewService: EmailReviewService) {}

  @RequirePermission('email.handle')
  @Get('reviews')
  async list(
    @Query(new ZodValidationPipe(listEmailReviewsQuerySchema)) query: ListEmailReviewsQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<EmailReviewItemDto>> {
    return this.emailReviewService.list(query, callerFrom(req));
  }

  @RequirePermission('email.handle')
  @Get('reviews/summary')
  async summary(
    @Query(new ZodValidationPipe(emailReviewSummaryQuerySchema)) query: EmailReviewSummaryQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailReviewSummaryDto> {
    return this.emailReviewService.summary(query, callerFrom(req));
  }

  @RequirePermission('email.handle')
  @Put(':id/review')
  async save(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(saveEmailReviewSchema)) body: SaveEmailReviewInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailReviewItemDto> {
    return this.emailReviewService.save(id, body, callerFrom(req));
  }
}
