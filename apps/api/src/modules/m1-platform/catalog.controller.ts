import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import {
  listCatalogQuerySchema,
  upsertCatalogSchema,
  type CatalogItemDto,
  type ListCatalogQuery,
  type UpsertCatalogInput,
} from '@vpm/shared';
import { callerFrom } from '../../common/request-context.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { CatalogService } from './core/catalog.service.js';
import { AllowAnyUser, RequirePermission } from './core/require-permission.js';

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  @AllowAnyUser()
  @Get(':group')
  async list(
    @Param('group') group: string,
    @Query(new ZodValidationPipe(listCatalogQuerySchema)) query: ListCatalogQuery,
  ): Promise<CatalogItemDto[]> {
    return this.catalogService.list(group, query.include_inactive);
  }

  @RequirePermission('catalog.manage')
  @Put(':group')
  async upsert(
    @Param('group') group: string,
    @Body(new ZodValidationPipe(upsertCatalogSchema)) body: UpsertCatalogInput,
    @Req() req: AuthenticatedRequest,
  ): Promise<CatalogItemDto[]> {
    return this.catalogService.upsertGroup(group, body, callerFrom(req));
  }
}
