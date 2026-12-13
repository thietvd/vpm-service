import { Injectable } from '@nestjs/common';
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
}
