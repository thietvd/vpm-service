import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import {
  preferenceQuerySchema,
  updateMeSchema,
  upsertPreferenceSchema,
  type MeDto,
  type PreferenceQuery,
  type UpdateMeInput,
  type UpsertPreferenceInput,
  type UserPreferenceDto,
} from '@vpm/shared';
import { ApiError } from '../../common/errors.js';
import { actorFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { AuthService } from './auth.service.js';
import { AllowWhenPasswordChangeRequired, type AuthenticatedRequest } from './core/auth.guard.js';
import { AllowAnyUser } from './core/require-permission.js';
import { PreferencesService } from './preferences.service.js';

@Controller('me')
export class MeController {
  constructor(
    private readonly authService: AuthService,
    private readonly preferencesService: PreferencesService,
  ) {}

  @AllowAnyUser()
  @AllowWhenPasswordChangeRequired()
  @Get()
  async getMe(@Req() req: AuthenticatedRequest): Promise<MeDto> {
    if (!req.user || !req.authSession) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.authService.getMe(req.user.id, req.authSession.csrfToken);
  }

  @AllowAnyUser()
  @Put()
  async updateMe(
    @Body(new ZodValidationPipe(updateMeSchema)) body: UpdateMeInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<MeDto> {
    if (!req.user || !req.authSession) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.authService.updateMe(req.user.id, req.authSession.csrfToken, body, actorFrom(req));
  }

  @AllowAnyUser()
  @Get('preferences')
  async getPreference(
    @Query(new ZodValidationPipe(preferenceQuerySchema)) query: PreferenceQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserPreferenceDto> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.preferencesService.get(req.user.id, query.screen_code);
  }

  @AllowAnyUser()
  @Put('preferences')
  async upsertPreference(
    @Body(new ZodValidationPipe(upsertPreferenceSchema)) body: UpsertPreferenceInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<UserPreferenceDto> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.preferencesService.upsert(req.user.id, body, actorFrom(req));
  }
}
