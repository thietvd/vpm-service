import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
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
  type ImportResult,
  type ListEquipmentQuery,
  type LookupEquipmentQuery,
  type Page,
  type PageQuery,
  type UpdateEquipmentContactsInput,
  type UpdateEquipmentInput,
} from '@vpm/shared';
import { XLSX_MIME_TYPE } from '../../common/excel/excel-export.js';
import {
  baseImportFormSchema,
  EXCEL_UPLOAD_MULTER_OPTIONS,
  equipmentImportFormSchema,
  type BaseImportForm,
  type EquipmentImportForm,
} from '../../common/excel/upload.js';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import { idParamSchema } from '../../db/pg-utils.js';
import type { AuthenticatedRequest } from '../m1-platform/core/auth.guard.js';
import { RequirePermission } from '../m1-platform/core/require-permission.js';
import { ScopeService } from '../m1-platform/core/scope.service.js';
import {
  EquipmentExportService,
  exportEquipmentQuerySchema,
  templateKindQuerySchema,
  type ExportEquipmentQuery,
  type TemplateKindQuery,
} from './equipment-export.service.js';
import { EquipmentImportService } from './equipment-import.service.js';
import { EquipmentLookupService } from './equipment-lookup.service.js';
import { EquipmentService } from './equipment.service.js';

@Controller('equipment')
export class EquipmentController {
  constructor(
    private readonly equipmentService: EquipmentService,
    private readonly equipmentLookupService: EquipmentLookupService,
    private readonly equipmentImportService: EquipmentImportService,
    private readonly equipmentExportService: EquipmentExportService,
    private readonly scopeService: ScopeService,
  ) {}

  // Static routes MUST be declared before `:id` routes.
  @RequirePermission('equipment.view')
  @Get('lookup')
  async lookup(
    @Query(new ZodValidationPipe(lookupEquipmentQuerySchema)) query: LookupEquipmentQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<EquipmentLookupResponse> {
    const scope = await this.scopeService.forUser(callerFrom(req).userId);
    return this.equipmentLookupService.lookup(query.no_type, query.code, scope);
  }

  @RequirePermission('equipment.manage')
  @Get('import/template')
  async downloadImportTemplate(
    @Query(new ZodValidationPipe(templateKindQuerySchema)) query: TemplateKindQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<StreamableFile> {
    const buf = await this.equipmentExportService.generateTemplate(query.kind, callerFrom(req));
    return new StreamableFile(buf, {
      type: XLSX_MIME_TYPE,
      disposition: `attachment; filename="vpm-${query.kind}-template.xlsx"`,
    });
  }

  @RequirePermission('equipment.view')
  @Get('export')
  async exportEquipment(
    @Query(new ZodValidationPipe(exportEquipmentQuerySchema)) query: ExportEquipmentQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<StreamableFile> {
    const buf = await this.equipmentExportService.exportEquipment(query, callerFrom(req));
    return new StreamableFile(buf, {
      type: XLSX_MIME_TYPE,
      disposition: 'attachment; filename="vpm-equipment-export.xlsx"',
    });
  }

  @RequirePermission('equipment.manage')
  @Post('import')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_MULTER_OPTIONS))
  async importEquipment(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodValidationPipe(equipmentImportFormSchema)) body: EquipmentImportForm,
    @Req() req: AuthenticatedRequest,
  ): Promise<ImportResult> {
    return this.equipmentImportService.importEquipment(file, body, callerFrom(req));
  }

  @RequirePermission('equipment.manage')
  @Post('import-modules')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_MULTER_OPTIONS))
  async importModules(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodValidationPipe(baseImportFormSchema)) body: BaseImportForm,
    @Req() req: AuthenticatedRequest,
  ): Promise<ImportResult> {
    return this.equipmentImportService.importModules(file, body, callerFrom(req));
  }

  @RequirePermission('equipment.manage')
  @Post('import-contacts')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', EXCEL_UPLOAD_MULTER_OPTIONS))
  async importContacts(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodValidationPipe(baseImportFormSchema)) body: BaseImportForm,
    @Req() req: AuthenticatedRequest,
  ): Promise<ImportResult> {
    return this.equipmentImportService.importContacts(file, body, callerFrom(req));
  }

  @RequirePermission('equipment.view')
  @Get()
  async list(
    @Query(new ZodValidationPipe(listEquipmentQuerySchema)) query: ListEquipmentQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<EquipmentListItemDto>> {
    return this.equipmentService.list(query, callerFrom(req));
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
    return this.equipmentService.getLog(id, page, callerFrom(req));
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
    return this.equipmentService.getById(id, callerFrom(req));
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
