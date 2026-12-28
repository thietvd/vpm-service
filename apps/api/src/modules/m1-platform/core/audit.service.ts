import { Injectable } from '@nestjs/common';
import { toVnIso, type AuditLogDto, type Page, type PageQuery } from '@vpm/shared';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { AuditActor } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { auditLog } from '../schema.js';
import { DEFAULT_AUDIT_SECRET_FIELDS, type AuditRow } from './audit-diff.js';

const DEFAULT_SECRET_SET = new Set<string>(DEFAULT_AUDIT_SECRET_FIELDS);

function maskRowValue(field: string | null, value: string | null): string | null {
  if (value === null) {
    return null;
  }
  return field !== null && DEFAULT_SECRET_SET.has(field) ? '***' : value;
}

@Injectable()
export class AuditService {
  async write(tx: Db, actor: AuditActor, rows: AuditRow[]): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    const at = new Date();
    await tx.insert(auditLog).values(
      rows.map((row) => ({
        entity: row.entity,
        entity_id: row.entity_id,
        field: row.field,
        old_value: maskRowValue(row.field, row.old_value),
        new_value: maskRowValue(row.field, row.new_value),
        user_id: actor.userId,
        at,
        source: actor.source,
      })),
    );
  }

  /**
   * Whether a row with this exact `new_value` is stored. For a write whose answer was lost, so the
   * value must hold something that no other row has.
   */
  async isWritten(
    tx: Db,
    row: { entity: string; entity_id: string; new_value: string },
  ): Promise<boolean> {
    const found = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.entity, row.entity),
          eq(auditLog.entity_id, row.entity_id),
          eq(auditLog.new_value, row.new_value),
        ),
      )
      .limit(1);
    return found.length > 0;
  }

  async listForEntities(
    tx: Db,
    filters: { entities: readonly string[]; entityId: string },
    page: PageQuery,
  ): Promise<Page<AuditLogDto>> {
    if (filters.entities.length === 0) {
      return { total: 0, items: [] };
    }

    const whereClause = and(
      inArray(auditLog.entity, [...filters.entities]),
      eq(auditLog.entity_id, filters.entityId),
    );

    const [countRow] = await tx
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(auditLog)
      .where(whereClause);

    const total = countRow?.total ?? 0;
    if (total === 0) {
      return { total: 0, items: [] };
    }

    const offset = (page.page - 1) * page.page_size;
    const rows = await tx
      .select({
        id: auditLog.id,
        entity: auditLog.entity,
        entity_id: auditLog.entity_id,
        field: auditLog.field,
        old_value: auditLog.old_value,
        new_value: auditLog.new_value,
        user_id: auditLog.user_id,
        at: auditLog.at,
        source: auditLog.source,
      })
      .from(auditLog)
      .where(whereClause)
      .orderBy(desc(auditLog.at), desc(auditLog.id))
      .limit(page.page_size)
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
  }
}
