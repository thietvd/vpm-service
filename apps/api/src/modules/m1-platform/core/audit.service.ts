import { Injectable } from '@nestjs/common';
import type { AuditActor } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { auditLog } from '../schema.js';
import type { AuditRow } from './audit-diff.js';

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
        old_value: row.old_value,
        new_value: row.new_value,
        user_id: actor.userId,
        at,
        source: actor.source,
      })),
    );
  }
}
