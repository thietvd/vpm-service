import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MeController } from './me.controller.js';
import { PreferencesService } from './preferences.service.js';
import { RolesController } from './roles.controller.js';
import { RolesService } from './roles.service.js';
import { StationsController } from './stations.controller.js';
import { StationsService } from './stations.service.js';
import { UsersController } from './users.controller.js';
import { UsersService } from './users.service.js';

@Module({
  controllers: [AuthController, MeController, RolesController, StationsController, UsersController],
  providers: [AuthService, PreferencesService, RolesService, StationsService, UsersService],
  exports: [AuthService, PreferencesService, RolesService, StationsService, UsersService],
})
export class M1Module {}
