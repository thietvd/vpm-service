import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MeController } from './me.controller.js';
import { PreferencesService } from './preferences.service.js';

@Module({
  controllers: [AuthController, MeController],
  providers: [AuthService, PreferencesService],
  exports: [AuthService, PreferencesService],
})
export class M1Module {}
