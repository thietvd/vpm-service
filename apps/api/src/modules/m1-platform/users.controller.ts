import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  createUserSchema,
  listUsersQuerySchema,
  updateUserSchema,
  type CreateUserInput,
  type CreateUserResponse,
  type ListUsersQuery,
  type Page,
  type ResetPasswordResponse,
  type UpdateUserInput,
  type UserDto,
} from '@vpm/shared';
import { ApiError } from '../../common/errors.js';
import { actorFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { RequirePermission } from './core/require-permission.js';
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

  @Post()
  async create(
    @Body(new ZodValidationPipe(createUserSchema)) body: CreateUserInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<CreateUserResponse> {
    return this.usersService.create(body, actorFrom(req));
  }

  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateUserSchema)) body: UpdateUserInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserDto> {
    return this.usersService.update(id, body, actorFrom(req));
  }

  @Post(':id/reset-password')
  @HttpCode(200)
  async resetPassword(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<ResetPasswordResponse> {
    return this.usersService.resetPassword(id, actorFrom(req));
  }
}
