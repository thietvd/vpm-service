import { Controller, Get, Req } from '@nestjs/common';
import type { EmailHealthDto } from '@vpm/shared';
import { callerFrom } from '../../../common/request-context.js';
import type { AuthenticatedRequest } from '../../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../../m1-platform/core/require-permission.js';
import { EmailHealthService } from './email-health.service.js';

@Controller('emails/health')
export class EmailHealthController {
  constructor(private readonly health: EmailHealthService) {}

  @RequirePermission('email_template.manage')
  @Get()
  async get(@Req() req: AuthenticatedRequest): Promise<EmailHealthDto> {
    return this.health.get(callerFrom(req));
  }
}
