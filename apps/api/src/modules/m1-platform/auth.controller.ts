import { Body, Controller, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import {
  changePasswordSchema,
  loginSchema,
  type ChangePasswordInput,
  type LoginInput,
  type MeDto,
} from '@vpm/shared';
import type { CookieOptions, Response } from 'express';
import { ApiError } from '../../common/errors.js';
import { actorFrom, loginClientType } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { ENV, type Env } from '../../config/env.js';
import { AuthService } from './auth.service.js';
import {
  AllowWhenPasswordChangeRequired,
  Public,
  type AuthenticatedRequest,
} from './core/auth.guard.js';
import { LoginRateLimitGuard } from './core/login-rate-limit.js';
import { AllowAnyUser } from './core/require-permission.js';
import { SESSION_COOKIE_NAME } from './core/session.service.js';

function sessionCookieOptions(env: Env): CookieOptions {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: env.cookieSecure,
    path: '/api',
  };
}

@Controller('auth')
export class AuthController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly authService: AuthService,
  ) {}

  @Public()
  @UseGuards(LoginRateLimitGuard)
  @Post('login')
  @HttpCode(200)
  async login(
    @Body(new ZodValidationPipe(loginSchema)) body: LoginInput,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ user: MeDto }> {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const oldTokenRaw = cookies?.[SESSION_COOKIE_NAME];
    const oldSessionToken = typeof oldTokenRaw === 'string' ? oldTokenRaw : undefined;

    const rawUa = req.headers['user-agent'];
    const userAgent = typeof rawUa === 'string' ? rawUa : null;
    const ip = req.ip || req.socket.remoteAddress || null;
    const source = loginClientType(req);

    const { user, token } = await this.authService.login(body, {
      ip,
      userAgent,
      oldSessionToken,
      source,
    });

    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions(this.env));
    return { user };
  }

  @AllowAnyUser()
  @AllowWhenPasswordChangeRequired()
  @Post('logout')
  @HttpCode(204)
  async logout(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    if (!req.user || !req.authSession) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    await this.authService.logout(req.user.id, req.user.sessionId, actorFrom(req));
    res.clearCookie(SESSION_COOKIE_NAME, sessionCookieOptions(this.env));
  }

  @AllowAnyUser()
  @AllowWhenPasswordChangeRequired()
  @Post('password')
  @HttpCode(204)
  async changePassword(
    @Body(new ZodValidationPipe(changePasswordSchema)) body: ChangePasswordInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<void> {
    if (!req.user || !req.authSession) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    await this.authService.changePassword(req.user.id, req.user.sessionId, body, actorFrom(req));
  }
}
