import { Module } from '@nestjs/common';
import { M2Module } from '../../m2-customers/m2.module.js';
import { EmailTemplateService } from './email-template.service.js';

@Module({
  imports: [M2Module],
  providers: [EmailTemplateService],
  exports: [EmailTemplateService],
})
export class EmailModule {}
