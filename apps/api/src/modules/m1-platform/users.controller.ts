import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  createUserSchema,
  listUsersQuerySchema,
  resetPasswordBodySchema,
  updateUserSchema,
  type CreateUserInput,
  type CreateUserResponse,
  type ListUsersQuery,
  type Page,
  type ResetPasswordBody,
  type ResetPasswordResponse,
  type UpdateUserInput,
  type UserDto,
} from '@vpm/shared';
import { ApiError } from '../../common/errors.js';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { RequirePermission } from './core/require-permission.js';
import { RequireWebSession } from './core/web-session.guard.js';
import { UsersService } from './users.service.js';

@RequirePermission('user.manage')
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listUsersQuerySchema)) query: ListUsersQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<UserDto>> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.usersService.list(query, req.user.id);
  }

  @Get(':id')
  async getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserDto> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.usersService.getById(id, req.user.id);
  }

  @RequireWebSession()
  @Post()
  async create(
    @Body(new ZodValidationPipe(createUserSchema)) body: CreateUserInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<CreateUserResponse> {
    return this.usersService.create(body, callerFrom(req));
  }

  @RequireWebSession()
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateUserSchema)) body: UpdateUserInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserDto> {
    return this.usersService.update(id, body, callerFrom(req));
  }

  @RequireWebSession()
  @Post(':id/reset-password')
  @HttpCode(200)
  async resetPassword(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(resetPasswordBodySchema)) _body: ResetPasswordBody,
    @Req() req: AuthenticatedRequest,
  ): Promise<ResetPasswordResponse> {
    return this.usersService.resetPassword(id, callerFrom(req));
  }
}
