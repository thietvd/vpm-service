import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  createBranchSchema,
  createContactSchema,
  createCustomerSchema,
  listContactsQuerySchema,
  listCustomersQuerySchema,
  updateBranchSchema,
  updateContactSchema,
  updateCustomerConfigSchema,
  updateCustomerSchema,
  type BranchDto,
  type ContactDto,
  type CreateBranchInput,
  type CreateContactInput,
  type CreateCustomerInput,
  type CustomerConfigDto,
  type CustomerDto,
  type ListContactsQuery,
  type ListCustomersQuery,
  type Page,
  type UpdateBranchInput,
  type UpdateContactInput,
  type UpdateCustomerConfigInput,
  type UpdateCustomerInput,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../m1-platform/core/require-permission.js';
import { BranchesService } from './branches.service.js';
import { ContactsService } from './contacts.service.js';
import { CustomerConfigService } from './customer-config.service.js';
import { CustomersService } from './customers.service.js';

@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customersService: CustomersService,
    private readonly branchesService: BranchesService,
    private readonly contactsService: ContactsService,
    private readonly customerConfigService: CustomerConfigService,
  ) {}

  @RequirePermission('customer.view')
  @Get()
  async list(
    @Query(new ZodValidationPipe(listCustomersQuerySchema)) query: ListCustomersQuery,
  ): Promise<Page<CustomerDto>> {
    return this.customersService.list(query);
  }

  @RequirePermission('customer.view')
  @Get(':id')
  async getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
  ): Promise<CustomerDto> {
    return this.customersService.getById(id);
  }

  @RequirePermission('customer.manage')
  @Post()
  async create(
    @Body(new ZodValidationPipe(createCustomerSchema)) body: CreateCustomerInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<CustomerDto> {
    return this.customersService.create(body, callerFrom(req));
  }

  @RequirePermission('customer.manage')
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateCustomerSchema)) body: UpdateCustomerInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<CustomerDto> {
    return this.customersService.update(id, body, callerFrom(req));
  }

  // --- Branches ---

  @RequirePermission('customer.view')
  @Get(':id/branches')
  async listBranches(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
  ): Promise<BranchDto[]> {
    return this.branchesService.listByCustomer(id);
  }

  @RequirePermission('customer.manage')
  @Post(':id/branches')
  async createBranch(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(createBranchSchema)) body: CreateBranchInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<BranchDto> {
    return this.branchesService.create(id, body, callerFrom(req));
  }

  @RequirePermission('customer.manage')
  @Put(':id/branches/:branchId')
  async updateBranch(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Param('branchId', new ZodValidationPipe(idParamSchema)) branchId: number,
    @Body(new ZodValidationPipe(updateBranchSchema)) body: UpdateBranchInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<BranchDto> {
    return this.branchesService.update(id, branchId, body, callerFrom(req));
  }

  // --- Contacts ---

  @RequirePermission('customer.view')
  @Get(':id/contacts')
  async listContacts(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Query(new ZodValidationPipe(listContactsQuerySchema)) query: ListContactsQuery,
  ): Promise<Page<ContactDto>> {
    return this.contactsService.listByCustomer(id, query);
  }

  @RequirePermission('contact.manage')
  @Post(':id/contacts')
  async createContact(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(createContactSchema)) body: CreateContactInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<ContactDto> {
    return this.contactsService.create(id, body, callerFrom(req));
  }

  @RequirePermission('contact.manage')
  @Put(':id/contacts/:contactId')
  async updateContact(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Param('contactId', new ZodValidationPipe(idParamSchema)) contactId: number,
    @Body(new ZodValidationPipe(updateContactSchema)) body: UpdateContactInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<ContactDto> {
    return this.contactsService.update(id, contactId, body, callerFrom(req));
  }

  // --- Customer Config (read & write both require customer.manage) ---

  @RequirePermission('customer.manage')
  @Get(':id/config')
  async getConfig(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
  ): Promise<CustomerConfigDto> {
    return this.customerConfigService.getByCustomer(id);
  }

  @RequirePermission('customer.manage')
  @Put(':id/config')
  async updateConfig(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateCustomerConfigSchema)) body: UpdateCustomerConfigInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<CustomerConfigDto> {
    return this.customerConfigService.upsert(id, body, callerFrom(req));
  }
}
