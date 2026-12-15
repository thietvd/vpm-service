import { Module } from '@nestjs/common';
import { BranchesService } from './branches.service.js';
import { ContactsService } from './contacts.service.js';
import { CustomerConfigService } from './customer-config.service.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';

@Module({
  controllers: [CustomersController],
  providers: [CustomersService, BranchesService, ContactsService, CustomerConfigService],
  exports: [CustomersService, BranchesService, ContactsService, CustomerConfigService],
})
export class M2Module {}
