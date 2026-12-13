import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditService } from './audit.service.js';
import { AuthGuard, MustChangePasswordGuard } from './auth.guard.js';
import { CsrfGuard, OriginCsrfGuard } from './csrf.guard.js';
import { LoginRateLimitGuard, LoginRateLimiter } from './login-rate-limit.js';
import { SessionService } from './session.service.js';
import { SettingsService } from './settings.service.js';

@Global()
@Module({
  providers: [
    AuditService,
    SettingsService,
    SessionService,
    LoginRateLimiter,
    LoginRateLimitGuard,
    // Global guard execution order strictly follows K4:
    // (1) Origin check on write methods -> (2) Session check -> (3) X-CSRF-Token check -> (4) must_change_password check
    {
      provide: APP_GUARD,
      useClass: OriginCsrfGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CsrfGuard,
    },
    {
      provide: APP_GUARD,
      useClass: MustChangePasswordGuard,
    },
  ],
  exports: [AuditService, SettingsService, SessionService, LoginRateLimiter, LoginRateLimitGuard],
})
export class CoreModule {}
