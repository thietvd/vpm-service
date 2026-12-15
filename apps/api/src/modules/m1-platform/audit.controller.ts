import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import {
  EQUIPMENT_SENSITIVE_FIELDS,
  listAuditQuerySchema,
  toVnIso,
  type AuditLogDto,
  type ListAuditQuery,
  type Page,
} from '@vpm/shared';
import { and, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { PermissionService } from './core/permission.service.js';
import { RequirePermission } from './core/require-permission.js';
import { auditLog } from './schema.js';

@RequirePermission('audit.view')
@Controller('audit')
export class AuditController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly permissionService: PermissionService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listAuditQuerySchema)) query: ListAuditQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<AuditLogDto>> {
    if (!req.user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    const callerUserId = req.user.id;

    return this.db.transaction(
      async (tx) => {
        const callerPerms = await this.permissionService.permissionsOf(callerUserId, tx);
        if (!callerPerms.includes('audit.view')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }

        const canViewEquipmentSensitive = callerPerms.includes('equipment.view_sensitive');
        const canViewCustomer = callerPerms.includes('customer.view');
        const canManageCustomer = callerPerms.includes('customer.manage');
        const canManageUser = callerPerms.includes('user.manage');

        const conditions: SQL[] = [];
        if (query.entity !== undefined) {
          conditions.push(eq(auditLog.entity, query.entity));
        }
        if (query.entity_id !== undefined) {
          conditions.push(eq(auditLog.entity_id, query.entity_id));
        }
        if (query.user_id !== undefined) {
          conditions.push(eq(auditLog.user_id, query.user_id));
        }
        if (query.from !== undefined) {
          conditions.push(gte(auditLog.at, query.from));
        }
        if (query.to !== undefined) {
          conditions.push(lte(auditLog.at, query.to));
        }

        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

        const [countRow] = await tx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(auditLog)
          .where(whereClause);

        const total = countRow?.total ?? 0;
        if (total === 0) {
          return { total: 0, items: [] };
        }

        // Server-side SQL masking: unpermitted values never leave PostgreSQL, while NULL stays NULL.
        const maskClauses: SQL[] = [];
        if (!canViewEquipmentSensitive) {
          const sensitiveFieldsSql = sql.join(
            EQUIPMENT_SENSITIVE_FIELDS.map((f) => sql`${f}`),
            sql`, `,
          );
          maskClauses.push(
            sql`(${auditLog.entity} = 'equipment' AND ${auditLog.field} IN (${sensitiveFieldsSql}))`,
          );
        }
        if (!canManageCustomer) {
          maskClauses.push(sql`(${auditLog.entity} = 'customer_config')`);
        }
        if (!canViewCustomer) {
          maskClauses.push(
            sql`(${auditLog.entity} = 'contact' AND ${auditLog.field} IN ('mobile_phone', 'office_phone', 'home_phone', 'email'))`,
          );
          maskClauses.push(
            sql`(${auditLog.entity} = 'customer' AND ${auditLog.field} IN ('email'))`,
          );
        }
        if (!canManageUser) {
          maskClauses.push(
            sql`(${auditLog.entity} = 'user' AND ${auditLog.field} IN ('email', 'phone'))`,
          );
        }

        const maskCondition = maskClauses.length > 0 ? sql.join(maskClauses, sql` OR `) : null;
        const oldValueSelect = maskCondition
          ? sql<
              string | null
            >`CASE WHEN ${auditLog.old_value} IS NOT NULL AND (${maskCondition}) THEN '***' ELSE ${auditLog.old_value} END`
          : auditLog.old_value;
        const newValueSelect = maskCondition
          ? sql<
              string | null
            >`CASE WHEN ${auditLog.new_value} IS NOT NULL AND (${maskCondition}) THEN '***' ELSE ${auditLog.new_value} END`
          : auditLog.new_value;

        const offset = (query.page - 1) * query.page_size;
        const rows = await tx
          .select({
            id: auditLog.id,
            entity: auditLog.entity,
            entity_id: auditLog.entity_id,
            field: auditLog.field,
            old_value: oldValueSelect,
            new_value: newValueSelect,
            user_id: auditLog.user_id,
            at: auditLog.at,
            source: auditLog.source,
          })
          .from(auditLog)
          .where(whereClause)
          .orderBy(desc(auditLog.at), desc(auditLog.id))
          .limit(query.page_size)
          .offset(offset);

        const items: AuditLogDto[] = rows.map((row) => ({
          id: Number(row.id),
          entity: row.entity,
          entity_id: row.entity_id,
          field: row.field,
          old_value: row.old_value,
          new_value: row.new_value,
          user_id: row.user_id,
          at: toVnIso(row.at),
          source: row.source as AuditLogDto['source'],
        }));

        return { total, items };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }
}
