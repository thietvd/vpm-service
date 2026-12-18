import { Body, Controller, Get, Param, Post, Put, Req } from '@nestjs/common';
import {
  createRoleSchema,
  updateRoleSchema,
  type CreateRoleInput,
  type RoleDto,
  type UpdateRoleInput,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { RequirePermission } from './core/require-permission.js';
import { RequireWebSession } from './core/web-session.guard.js';
import { RolesService } from './roles.service.js';

@RequirePermission('role.manage')
@Controller('roles')
export class RolesController {
  constructor(private readonly rolesService: RolesService) {}

  @Get()
  async list(): Promise<RoleDto[]> {
    return this.rolesService.list();
  }

  @RequireWebSession()
  @Post()
  async create(
    @Body(new ZodValidationPipe(createRoleSchema)) body: CreateRoleInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<RoleDto> {
    return this.rolesService.create(body, callerFrom(req));
  }

  @RequireWebSession()
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateRoleSchema)) body: UpdateRoleInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<RoleDto> {
    return this.rolesService.update(id, body, callerFrom(req));
  }
}
