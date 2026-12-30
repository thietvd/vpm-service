import { Inject, Injectable } from '@nestjs/common';
import {
  SYSTEM_SETTINGS,
  systemSettingsPatchSchema,
  type SettingKey,
  type SettingValue,
  type SystemSettingsPatch,
  type SystemSettingsResponse,
} from '@vpm/shared';
import { and, eq, isNull, lt, ne } from 'drizzle-orm';
import { sanitizeErrorDetails } from '../../../common/error.filter.js';
import { ApiError } from '../../../common/errors.js';
import type { AuditActor } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { systemSettings, userSessions } from '../schema.js';
import { auditDiff, type AuditRow } from './audit-diff.js';
import { AuditService } from './audit.service.js';

const ORDERED_SETTING_KEYS = Object.keys(SYSTEM_SETTINGS) as SettingKey[];
// Bù thời gian giao dịch khi đổi hạn phiên; phiên sắp hết hạn trong 2 phút bị thu hồi sớm là chấp nhận được vì đổi cấu hình rất hiếm.
const REVOKE_GRACE_MS = 2 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

@Injectable()
export class SettingsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
  ) {}

  async get<K extends SettingKey>(key: K, tx: Db = this.db): Promise<SettingValue<K>> {
    const spec = SYSTEM_SETTINGS[key];
    const [row] = await tx
      .select({ value: systemSettings.value })
      .from(systemSettings)
      .where(eq(systemSettings.key, key))
      .limit(1);

    if (!row) {
      return spec.default as SettingValue<K>;
    }
    return spec.schema.parse(row.value) as SettingValue<K>;
  }

  async getAll(tx: Db = this.db): Promise<SystemSettingsResponse> {
    const rows = await tx
      .select({ key: systemSettings.key, value: systemSettings.value })
      .from(systemSettings);

    const byKey = new Map<string, unknown>(rows.map((r) => [r.key, r.value]));
    const result = {} as Record<SettingKey, { value: unknown; default: unknown }>;

    for (const key of ORDERED_SETTING_KEYS) {
      const spec = SYSTEM_SETTINGS[key];
      const raw = byKey.get(key);
      const value = raw === undefined ? spec.default : spec.schema.parse(raw);
      result[key] = {
        value,
        default: spec.default,
      };
    }

    return result as SystemSettingsResponse;
  }

  private parseEntries(values: SystemSettingsPatch): Array<[SettingKey, unknown]> {
    const parsed = systemSettingsPatchSchema.safeParse(values);
    if (!parsed.success) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        'Validation failed',
        sanitizeErrorDetails({ issues: parsed.error.issues }),
      );
    }

    const entries: Array<[SettingKey, unknown]> = [];
    for (const key of ORDERED_SETTING_KEYS) {
      const val = parsed.data[key];
      if (val !== undefined) {
        entries.push([key, val]);
      }
    }
    return entries;
  }

  private async revokeIdleExpiredSessionsInTx(
    tx: Db,
    oldIdleMinutes: number,
    keepSessionId?: string,
  ): Promise<void> {
    const revokeNow = new Date();
    const cutoff = new Date(revokeNow.getTime() - oldIdleMinutes * 60 * 1000 + REVOKE_GRACE_MS);
    const condition =
      keepSessionId !== undefined
        ? and(
            isNull(userSessions.revoked_at),
            lt(userSessions.last_seen_at, cutoff),
            ne(userSessions.id, keepSessionId),
          )
        : and(isNull(userSessions.revoked_at), lt(userSessions.last_seen_at, cutoff));
    await tx.update(userSessions).set({ revoked_at: revokeNow }).where(condition);
  }

  private async revokeAbsoluteExpiredSessionsInTx(
    tx: Db,
    oldHours: number,
    newHours: number,
  ): Promise<void> {
    const revokeNow = new Date();
    const cutoffMs =
      newHours < oldHours
        ? revokeNow.getTime() - newHours * HOUR_MS
        : revokeNow.getTime() - oldHours * HOUR_MS + REVOKE_GRACE_MS;
    const cutoff = new Date(cutoffMs);
    await tx
      .update(userSessions)
      .set({ revoked_at: revokeNow })
      .where(and(isNull(userSessions.revoked_at), lt(userSessions.created_at, cutoff)));
  }

  async setManyInTx(
    tx: Db,
    actor: AuditActor,
    values: SystemSettingsPatch,
    options?: { keepSessionId?: string },
  ): Promise<void> {
    const entries = this.parseEntries(values);
    if (entries.length === 0) {
      return;
    }

    const now = new Date();
    const auditRows: AuditRow[] = [];

    for (const [key, newValue] of entries) {
      let [existing] = await tx
        .select({ key: systemSettings.key, value: systemSettings.value })
        .from(systemSettings)
        .where(eq(systemSettings.key, key))
        .for('update');

      if (!existing) {
        const [created] = await tx
          .insert(systemSettings)
          .values({
            key,
            value: newValue,
            created_at: now,
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
          })
          .onConflictDoNothing({ target: systemSettings.key })
          .returning({ key: systemSettings.key });

        if (created) {
          auditRows.push(...auditDiff('system_setting', key, null, { value: newValue }));
          if (key === 'auth.session_idle_minutes') {
            const idleSpec = SYSTEM_SETTINGS['auth.session_idle_minutes'];
            const oldIdleMinutes = idleSpec.default;
            const newIdleMinutes = idleSpec.schema.parse(newValue);
            if (newIdleMinutes !== oldIdleMinutes) {
              await this.revokeIdleExpiredSessionsInTx(tx, oldIdleMinutes, options?.keepSessionId);
            }
          } else if (key === 'auth.session_absolute_hours') {
            const absSpec = SYSTEM_SETTINGS['auth.session_absolute_hours'];
            const oldHours = absSpec.default;
            const newHours = absSpec.schema.parse(newValue);
            if (newHours !== oldHours) {
              await this.revokeAbsoluteExpiredSessionsInTx(tx, oldHours, newHours);
            }
          }
          continue;
        }

        [existing] = await tx
          .select({ key: systemSettings.key, value: systemSettings.value })
          .from(systemSettings)
          .where(eq(systemSettings.key, key))
          .for('update');
      }

      if (!existing) {
        throw new Error(`Failed to lock existing setting: ${key}`);
      }

      const diff = auditDiff('system_setting', key, { value: existing.value }, { value: newValue });
      if (diff.length > 0) {
        await tx
          .update(systemSettings)
          .set({
            value: newValue,
            updated_at: now,
            updated_by: actor.userId,
          })
          .where(eq(systemSettings.key, key));
        auditRows.push(...diff);
        if (key === 'auth.session_idle_minutes') {
          const idleSpec = SYSTEM_SETTINGS['auth.session_idle_minutes'];
          const oldIdleMinutes = idleSpec.schema.parse(existing.value);
          const newIdleMinutes = idleSpec.schema.parse(newValue);
          if (newIdleMinutes !== oldIdleMinutes) {
            await this.revokeIdleExpiredSessionsInTx(tx, oldIdleMinutes, options?.keepSessionId);
          }
        } else if (key === 'auth.session_absolute_hours') {
          const absSpec = SYSTEM_SETTINGS['auth.session_absolute_hours'];
          const oldHours = absSpec.schema.parse(existing.value);
          const newHours = absSpec.schema.parse(newValue);
          if (newHours !== oldHours) {
            await this.revokeAbsoluteExpiredSessionsInTx(tx, oldHours, newHours);
          }
        }
      }
    }

    await this.auditService.write(tx, actor, auditRows);
  }

  async setMany(actor: AuditActor, values: SystemSettingsPatch): Promise<void> {
    const entries = this.parseEntries(values);
    if (entries.length === 0) {
      return;
    }

    await this.db.transaction(async (tx) => {
      await this.setManyInTx(tx, actor, values);
    });
  }
}
