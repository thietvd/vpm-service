import { Body, Controller, Get, HttpCode, Param, Post, Put, Req } from '@nestjs/common';
import {
  reprocessEmailsSchema,
  setEmailTemplateModeSchema,
  updateEmailTemplateSchema,
  type EmailTemplateDto,
  type ReprocessEmailsInput,
  type SetEmailTemplateModeInput,
  type UpdateEmailTemplateInput,
} from '@vpm/shared';
import { callerFrom } from '../../../common/request-context.js';
import { ZodValidationPipe } from '../../../common/zod.pipe.js';
import { idParamSchema } from '../../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../../m1-platform/core/require-permission.js';
import { EmailReprocessService } from './email-reprocess.service.js';
import { EmailTemplateService } from './email-template.service.js';

@Controller('emails/templates')
export class EmailTemplatesController {
  constructor(
    private readonly templates: EmailTemplateService,
    private readonly emailReprocess: EmailReprocessService,
  ) {}

  @RequirePermission('email_template.manage')
  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<EmailTemplateDto[]> {
    return this.templates.list(callerFrom(req));
  }

  @RequirePermission('email_template.manage')
  @Get(':id')
  async getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailTemplateDto> {
    return this.templates.getDto(id, callerFrom(req));
  }

  @RequirePermission('email_template.manage')
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateEmailTemplateSchema)) body: UpdateEmailTemplateInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailTemplateDto> {
    return this.templates.update(id, body, callerFrom(req));
  }

  @RequirePermission('email_template.manage')
  @Put(':id/mode')
  async setMode(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(setEmailTemplateModeSchema)) body: SetEmailTemplateModeInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EmailTemplateDto> {
    return this.templates.setModeByUser(id, body, callerFrom(req));
  }

  @RequirePermission('email_template.manage')
  @Post(':id/reprocess')
  @HttpCode(200)
  async reprocess(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(reprocessEmailsSchema)) body: ReprocessEmailsInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ queued: number }> {
    return this.emailReprocess.reprocessTemplate(id, body, callerFrom(req));
  }
}
