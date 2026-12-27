import { Controller, Get, Inject, Query, Req } from '@nestjs/common';
import {
  AUDIT_MAX_RANGE_DAYS,
  EQUIPMENT_SENSITIVE_FIELDS,
  listAuditQuerySchema,
  resolveAuditDateRange,
  toVnIso,
  type AuditLogDto,
  type ListAuditQuery,
  type Page,
} from '@vpm/shared';
import {
  and,
  desc,
  eq,
  gte,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { ZodValidationPipe } from '../../common/zod.pipe.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { EquipmentAuditScopeService } from '../m3-equipment/equipment-audit-scope.service.js';
import { EmailVisibilityService } from '../m5-tickets/email/email-visibility.service.js';
import type { AuthenticatedRequest } from './core/auth.guard.js';
import { PermissionService } from './core/permission.service.js';
import { RequirePermission } from './core/require-permission.js';
import { ScopeService } from './core/scope.service.js';
import { auditLog } from './schema.js';

// Broad email-shaped username matcher (PostgreSQL ARE, evaluated per side in SQL).
const EMAIL_VALUE_PG_REGEX = '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$';

// User audit fields that expose account lock / failed-login state (require audit.view_auth).
const USER_AUTH_AUDIT_FIELDS = ['failed_login_count', 'locked_until', 'locked'] as const;

@RequirePermission('audit.view')
@Controller('audit')
export class AuditController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly permissionService: PermissionService,
    private readonly scopeService: ScopeService,
    private readonly equipmentAuditScopeService: EquipmentAuditScopeService,
    private readonly emailVisibilityService: EmailVisibilityService,
  ) {}

  @Get()
  async list(
    @Query(new ZodValidationPipe(listAuditQuerySchema)) query: ListAuditQuery,
    @Req() req: AuthenticatedRequest,
  ): Promise<Page<AuditLogDto>> {
    if (!req.user || !req.authSession) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    const callerUserId = req.user.id;
    const callerClientType = req.authSession.clientType;

    const rangeResult = resolveAuditDateRange(query);
    if (!rangeResult.ok) {
      throw new ApiError(
        422,
        rangeResult.code,
        rangeResult.reason === 'INVERTED'
          ? 'from must be less than or equal to to'
          : `Date range must not exceed ${AUDIT_MAX_RANGE_DAYS} days`,
        { field: rangeResult.field },
      );
    }
    const { range } = rangeResult;

    return this.db.transaction(
      async (tx) => {
        const callerPerms = await this.permissionService.permissionsOf(callerUserId, tx);
        if (!callerPerms.includes('audit.view')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }

        const callerScope = await this.scopeService.forUser(callerUserId, tx);

        const canViewAuthAudit = callerPerms.includes('audit.view_auth');
        const canViewEquipmentSensitive =
          callerClientType === 'WEB' && callerPerms.includes('equipment.view_sensitive');
        const canViewCustomer = callerPerms.includes('customer.view');
        const canManageCustomer = callerPerms.includes('customer.manage');
        const canManageUser = callerPerms.includes('user.manage');
        const canHandleEmail = callerPerms.includes('email.handle');
        const canManageEmailTemplate = callerPerms.includes('email_template.manage');

        const conditions: SQL[] = [
          gte(auditLog.at, range.from),
          range.toExclusive ? lt(auditLog.at, range.to) : lte(auditLog.at, range.to),
        ];
        if (!canViewAuthAudit) {
          conditions.push(ne(auditLog.entity, 'auth'));
          const userAuthFieldExclusion = or(
            ne(auditLog.entity, 'user'),
            isNull(auditLog.field),
            notInArray(auditLog.field, [...USER_AUTH_AUDIT_FIELDS]),
          );
          if (userAuthFieldExclusion !== undefined) {
            conditions.push(userAuthFieldExclusion);
          }
        }
        if (query.entity !== undefined) {
          conditions.push(eq(auditLog.entity, query.entity));
        }
        if (query.entity_id !== undefined) {
          conditions.push(eq(auditLog.entity_id, query.entity_id));
        }
        if (query.user_id !== undefined) {
          conditions.push(eq(auditLog.user_id, query.user_id));
        }

        const auditColumns = { entity: auditLog.entity, entityId: auditLog.entity_id };
        for (const scopeCondition of [
          this.equipmentAuditScopeService.buildAuditScopeCondition(callerScope, auditColumns),
          this.emailVisibilityService.buildAuditScopeCondition(
            callerScope,
            canHandleEmail,
            auditColumns,
          ),
        ]) {
          if (scopeCondition !== undefined) {
            conditions.push(scopeCondition);
          }
        }

        const whereClause = and(...conditions);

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
        // Một lần xuất gồm máy của nhiều trạm, bộ lọc có thể chứa S/N, số hợp đồng ngoài phạm vi người xem.
        if (!canViewEquipmentSensitive || !callerScope.allStations) {
          maskClauses.push(sql`(${auditLog.entity} = 'equipment_export')`);
        }
        if (!canManageCustomer) {
          maskClauses.push(sql`(${auditLog.entity} = 'customer_config')`);
        }
        if (!canManageEmailTemplate) {
          maskClauses.push(sql`(${auditLog.entity} = 'email_template')`);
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

        const oldMaskClauses: SQL[] = [...maskClauses];
        const newMaskClauses: SQL[] = [...maskClauses];
        if (!canManageUser) {
          oldMaskClauses.push(
            sql`(${auditLog.entity} = 'user' AND ${auditLog.field} = 'username' AND ${auditLog.old_value} ~ ${EMAIL_VALUE_PG_REGEX})`,
          );
          newMaskClauses.push(
            sql`(${auditLog.entity} = 'user' AND ${auditLog.field} = 'username' AND ${auditLog.new_value} ~ ${EMAIL_VALUE_PG_REGEX})`,
          );
        }

        // Each value on its own: a mail may go from a device the reader sees to one they do not.
        for (const [clauses, value] of [
          [oldMaskClauses, auditLog.old_value],
          [newMaskClauses, auditLog.new_value],
        ] as const) {
          const clause = this.emailVisibilityService.buildAuditMaskCondition(callerScope, {
            entity: auditLog.entity,
            field: auditLog.field,
            value,
          });
          if (clause !== undefined) {
            clauses.push(clause);
          }
        }

        const oldMaskCondition =
          oldMaskClauses.length > 0 ? sql.join(oldMaskClauses, sql` OR `) : null;
        const newMaskCondition =
          newMaskClauses.length > 0 ? sql.join(newMaskClauses, sql` OR `) : null;
        const oldValueSelect = oldMaskCondition
          ? sql<
              string | null
            >`CASE WHEN ${auditLog.old_value} IS NOT NULL AND (${oldMaskCondition}) THEN '***' ELSE ${auditLog.old_value} END`
          : auditLog.old_value;
        const newValueSelect = newMaskCondition
          ? sql<
              string | null
            >`CASE WHEN ${auditLog.new_value} IS NOT NULL AND (${newMaskCondition}) THEN '***' ELSE ${auditLog.new_value} END`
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
