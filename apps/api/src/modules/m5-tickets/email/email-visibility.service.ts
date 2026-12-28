import { Injectable } from '@nestjs/common';
import type { EmailListItemDto } from '@vpm/shared';
import { and, ne, notInArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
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

  /**
   * Condition for `GET /audit`. Undefined when nothing has to be filtered. A row of `email_retention`
   * counts the mails of every station, so only someone who handles all of them may read it.
   */
  buildAuditScopeCondition(
    scope: Pick<UserScope, 'allStations' | 'stationIds'>,
    canHandle: boolean,
    columns: { entity: AnyColumn; entityId: AnyColumn },
  ): SQL | undefined {
    // The `entity_id` of both is the id of the mail.
    const otherEntity = notInArray(columns.entity, ['email_message', 'email_review']);
    const notRetention = ne(columns.entity, 'email_retention');
    if (!canHandle) {
      return and(otherEntity, notRetention);
    }
    const m = alias(emailMessages, 'm');
    const h = alias(emailMessages, 'h');
    const visible = this.visibleCondition(scope, m, h);
    if (visible === undefined) {
      return undefined;
    }
    return and(
      notRetention,
      sql`(${otherEntity} OR EXISTS (SELECT 1 FROM ${emailMessages} ${m} LEFT JOIN ${emailMessages} ${h} ON ${h.id} = ${m.head_email_id} WHERE ${m.id}::text = ${columns.entityId} AND ${visible}))`,
    );
  }

  /**
   * Condition for one value of `GET /audit`: it is a device chosen by hand that is not at a station of
   * the reader. Undefined for "all stations".
   */
  buildAuditMaskCondition(
    scope: Pick<UserScope, 'allStations' | 'stationIds'>,
    columns: { entity: AnyColumn; field: AnyColumn; value: AnyColumn },
  ): SQL | undefined {
    if (scope.allStations) {
      return undefined;
    }
    // CASE, because PostgreSQL may cast before it checks another part of an AND. Text that is not an
    // id is at no station, so it is hidden as well.
    const equipmentId = sql`CASE WHEN ${columns.value} ~ '^[0-9]{1,10}$' THEN ${columns.value}::bigint END`;
    return sql`(${columns.entity} = 'email_message' AND ${columns.field} = 'manual_equipment_id' AND NOT ${this.equipmentScope.inStations(equipmentId, scope.stationIds)})`;
  }
}
