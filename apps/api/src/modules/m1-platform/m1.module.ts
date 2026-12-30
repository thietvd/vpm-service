import { Module } from '@nestjs/common';
import { M2Module } from '../m2-customers/m2.module.js';
import { M3AuditScopeModule } from '../m3-equipment/m3-audit-scope.module.js';
import { M5AuditScopeModule } from '../m5-tickets/email/m5-audit-scope.module.js';
import { AuditController } from './audit.controller.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { CatalogController } from './catalog.controller.js';
import { LOGIN_TIMING } from './core/login-timing.js';
import { MeController } from './me.controller.js';
import { PreferencesService } from './preferences.service.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';
import { SettingsController } from './settings.controller.js';
import { SettingsWriteService } from './settings-write.service.js';
import { StationsController } from './stations.controller.js';
import { StationsService } from './stations.service.js';
import { TeamsController } from './teams.controller.js';
import { TeamsService } from './teams.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  imports: [M2Module, M3AuditScopeModule, M5AuditScopeModule],
  controllers: [
    AuthController,
    MeController,
    RolesController,
    StationsController,
    UsersController,
    TeamsController,
    CatalogController,
    SettingsController,
    AuditController,
  ],
  providers: [
    AuthService,
    PreferencesService,
    RolesService,
    SettingsWriteService,
    StationsService,
    UsersService,
    TeamsService,
    { provide: LOGIN_TIMING, useValue: undefined },
  ],
  exports: [
    AuthService,
    PreferencesService,
    RolesService,
    SettingsWriteService,
    StationsService,
    UsersService,
    TeamsService,
  ],
})
export class M1Module {}
