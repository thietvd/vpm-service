import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import {
  createEquipmentSchema,
  listEquipmentQuerySchema,
  lookupEquipmentQuerySchema,
  pageQuerySchema,
  updateEquipmentContactsSchema,
  updateEquipmentSchema,
  type AuditLogDto,
  type ContactDto,
  type CreateEquipmentInput,
  type EquipmentBiosPasswordDto,
  type EquipmentDetailDto,
  type EquipmentListItemDto,
  type EquipmentLookupResponse,
  type EquipmentModuleNodeDto,
  type ListEquipmentQuery,
  type LookupEquipmentQuery,
  type Page,
  type PageQuery,
  type UpdateEquipmentContactsInput,
  type UpdateEquipmentInput,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../m1-platform/core/require-permission.js';
import { ScopeService } from '../m1-platform/core/scope.service.js';
import { EquipmentLookupService } from './equipment-lookup.service.js';
import { EquipmentService } from './equipment.service.js';

@Controller('equipment')
export class EquipmentController {
  constructor(
    private readonly equipmentService: EquipmentService,
    private readonly equipmentLookupService: EquipmentLookupService,
    private readonly scopeService: ScopeService,
  ) {}

  // Static route MUST be declared before `:id` routes.
  @RequirePermission('equipment.view')
  @Get('lookup')
  async lookup(
    @Query(new ZodValidationPipe(lookupEquipmentQuerySchema)) query: LookupEquipmentQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentLookupResponse> {
    const scope = await this.scopeService.forUser(callerFrom(req).userId);
    return this.equipmentLookupService.lookup(query.no_type, query.code, scope);
  }

  @RequirePermission('equipment.view')
  @Get()
  async list(
    @Query(new ZodValidationPipe(listEquipmentQuerySchema)) query: ListEquipmentQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<EquipmentListItemDto>> {
    return this.equipmentService.list(query, callerFrom(req).userId);
  }

  @RequirePermission('equipment.manage')
  @Post()
  async create(
    @Body(new ZodValidationPipe(createEquipmentSchema)) body: CreateEquipmentInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentDetailDto> {
    return this.equipmentService.create(body, callerFrom(req));
  }

  @RequirePermission('equipment.view_sensitive')
  @Get(':id/bios-password')
  async getBiosPassword(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentBiosPasswordDto> {
    return this.equipmentService.getBiosPassword(id, callerFrom(req));
  }

  @RequirePermission('equipment.view')
  @Get(':id/modules')
  async getModules(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentModuleNodeDto[]> {
    return this.equipmentService.getModules(id, callerFrom(req).userId);
  }

  @RequirePermission('equipment.view')
  @Get(':id/contacts')
  async getContacts(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<ContactDto[]> {
    return this.equipmentService.getContacts(id, callerFrom(req).userId);
  }

  @RequirePermission('contact.manage')
  @Put(':id/contacts')
  async setContacts(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateEquipmentContactsSchema)) body: UpdateEquipmentContactsInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<ContactDto[]> {
    return this.equipmentService.setContacts(id, body, callerFrom(req));
  }

  @RequirePermission('equipment.view')
  @Get(':id/log')
  async getLog(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Query(new ZodValidationPipe(pageQuerySchema)) page: PageQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<AuditLogDto>> {
    return this.equipmentService.getLog(id, page, callerFrom(req).userId);
  }

  @RequirePermission('equipment.view')
  @Get(':id/tickets')
  async getTickets(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Query(new ZodValidationPipe(pageQuerySchema)) _page: PageQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<never>> {
    return this.equipmentService.getTickets(id, callerFrom(req).userId);
  }

  @RequirePermission('equipment.view')
  @Get(':id')
  async getById(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentDetailDto> {
    return this.equipmentService.getById(id, callerFrom(req).userId);
  }

  @RequirePermission('equipment.manage')
  @Put(':id')
  async update(
    @Param('id', new ZodValidationPipe(idParamSchema)) id: number,
    @Body(new ZodValidationPipe(updateEquipmentSchema)) body: UpdateEquipmentInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentDetailDto> {
    return this.equipmentService.update(id, body, callerFrom(req));
  }
}
