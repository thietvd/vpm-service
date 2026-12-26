import { Injectable } from '@nestjs/common';
import type { EmailListItemDto } from '@vpm/shared';
import { ne, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { alias, type BuildAliasTable } from 'drizzle-orm/pg-core';
import type { UserScope } from '../../m1-platform/core/scope.service.js';
import { EquipmentScopeService } from '../../m3-equipment/equipment-scope.service.js';
import { emailMessages } from './schema.js';

/** `m` is the mail, `h` the first assignment of its incident: `alias(emailMessages, 'h')`. */
export type EmailMessageAlias =
  typeof emailMessages | BuildAliasTable<typeof emailMessages, string>;

/** A device chosen by hand counts only while the mail itself has not matched one. */
function manualEquipmentId(mail: EmailMessageAlias): SQL {
  return sql`CASE WHEN ${mail.state} = 'DA_PHAN_TICH' THEN NULL ELSE ${mail.manual_equipment_id} END`;
}

/** Who may see a mail (K2). Builds SQL only, so that every reader uses the same rule. */
@Injectable()
export class EmailVisibilityService {
  constructor(private readonly equipmentScope: EquipmentScopeService) {}

  /** The device that decides who sees the mail. Null when no device is known. */
  effectiveEquipmentId(m: EmailMessageAlias, h: EmailMessageAlias): SQL<number | null> {
    return sql<
      number | null
    >`COALESCE(${manualEquipmentId(m)}, ${m.equipment_id}, ${manualEquipmentId(h)}, ${h.equipment_id})`;
  }

  /** Which value of `effectiveEquipmentId` is used. The order must stay the same as there. */
  effectiveEquipmentFrom(
    m: EmailMessageAlias,
    h: EmailMessageAlias,
  ): SQL<EmailListItemDto['equipment_from']> {
    return sql<
      EmailListItemDto['equipment_from']
    >`CASE WHEN ${manualEquipmentId(m)} IS NOT NULL THEN 'MANUAL' WHEN ${m.equipment_id} IS NOT NULL THEN 'MAIL' WHEN ${this.effectiveEquipmentId(m, h)} IS NOT NULL THEN 'INCIDENT' END`;
  }

  /** Undefined for "all stations". The caller must left join `h` on `m.head_email_id`. */
  visibleCondition(
    scope: Pick<UserScope, 'allStations' | 'stationIds'>,
    m: EmailMessageAlias,
    h: EmailMessageAlias,
  ): SQL | undefined {
    if (scope.allStations) {
      return undefined;
    }
    const equipmentId = this.effectiveEquipmentId(m, h);
    return sql`(${equipmentId} IS NULL OR ${this.equipmentScope.inStations(equipmentId, scope.stationIds)})`;
  }

  /** Condition for `GET /audit`. Undefined when nothing has to be filtered. */
  buildAuditScopeCondition(
    scope: Pick<UserScope, 'allStations' | 'stationIds'>,
    canHandle: boolean,
    columns: { entity: AnyColumn; entityId: AnyColumn },
  ): SQL | undefined {
    const otherEntity = ne(columns.entity, 'email_message');
    if (!canHandle) {
      return otherEntity;
    }
    const m = alias(emailMessages, 'm');
    const h = alias(emailMessages, 'h');
    const visible = this.visibleCondition(scope, m, h);
    if (visible === undefined) {
      return undefined;
    }
    return sql`(${otherEntity} OR EXISTS (SELECT 1 FROM ${emailMessages} ${m} LEFT JOIN ${emailMessages} ${h} ON ${h.id} = ${m.head_email_id} WHERE ${m.id}::text = ${columns.entityId} AND ${visible}))`;
  }
}
