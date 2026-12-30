import { Inject, Injectable } from '@nestjs/common';
import {
  SYSTEM_SETTINGS,
  systemSettingsPatchSchema,
  type SettingKey,
  type SettingValue,
  type SystemSettingsPatch,
  type SystemSettingsResponse,
} from '@vpm/shared';
import { and, asc, eq, inArray, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import { sanitizeErrorDetails } from '../../../common/error.filter.js';
import { ApiError } from '../../../common/errors.js';
import type { AuditActor } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { toLockTimeoutApiError } from '../../../db/pg-utils.js';
import { systemSettings, userSessions } from '../schema.js';
import { auditDiff, type AuditRow } from './audit-diff.js';
import { AuditService } from './audit.service.js';

const ORDERED_SETTING_KEYS = Object.keys(SYSTEM_SETTINGS) as SettingKey[];
// Bù thời gian giao dịch khi đổi hạn phiên; phiên sắp hết hạn trong 2 phút bị thu hồi sớm là chấp nhận được vì đổi cấu hình rất hiếm.
const REVOKE_GRACE_MS = 2 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const SESSION_LOCK_POLL_MS = 25;
const DEFAULT_SESSION_LOCK_TIMEOUT_MS = 5_000;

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

  async getMany<K extends SettingKey>(
    keys: readonly K[],
    tx: Db = this.db,
  ): Promise<{ [P in K]: SettingValue<P> }> {
    const result = {} as Record<K, unknown>;
    if (keys.length === 0) {
      return result as { [P in K]: SettingValue<P> };
    }
    const rows = await tx
      .select({ key: systemSettings.key, value: systemSettings.value })
      .from(systemSettings)
      .where(inArray(systemSettings.key, [...keys]));
    const byKey = new Map<string, unknown>(rows.map((r) => [r.key, r.value]));
    for (const key of keys) {
      const spec = SYSTEM_SETTINGS[key];
      const raw = byKey.get(key);
      result[key] = raw === undefined ? spec.default : spec.schema.parse(raw);
    }
    return result as { [P in K]: SettingValue<P> };
  }

  /** Scalar subquery columns for session limits so callers read session + limits in one SQL snapshot. */
  sessionLimitColumns() {
    return {
      idle_minutes_raw: sql<unknown>`(SELECT jsonb_build_object('v', ${systemSettings.value}) FROM ${systemSettings} WHERE ${systemSettings.key} = 'auth.session_idle_minutes' LIMIT 1)`,
      absolute_hours_raw: sql<unknown>`(SELECT jsonb_build_object('v', ${systemSettings.value}) FROM ${systemSettings} WHERE ${systemSettings.key} = 'auth.session_absolute_hours' LIMIT 1)`,
    };
  }

  private parseWrappedSetting<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> {
    const spec = SYSTEM_SETTINGS[key];
    if (raw === null || raw === undefined) {
      return spec.default as SettingValue<K>;
    }
    const unwrapped = typeof raw === 'object' && 'v' in raw ? raw.v : raw;
    return spec.schema.parse(unwrapped) as SettingValue<K>;
  }

  parseSessionLimits(raw: { idle_minutes_raw: unknown; absolute_hours_raw: unknown }): {
    idleMinutes: number;
    absoluteHours: number;
  } {
    return {
      idleMinutes: this.parseWrappedSetting('auth.session_idle_minutes', raw.idle_minutes_raw),
      absoluteHours: this.parseWrappedSetting(
        'auth.session_absolute_hours',
        raw.absolute_hours_raw,
      ),
    };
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

  /**
   * Locks every matching session without ever queueing on a row lock, so no deadlock can pass
   * through here. Returns the locked IDs so the follow-up UPDATE only touches already-locked rows.
   *
   * Why skipping a session committed after the last scan is safe (no extra lock needed):
   * an uncommitted login transaction is bounded by `LOGIN_TX_TIMEOUT_MS` (30 s), so any session
   * not yet committed at the final scan is at most 30 s old; this settings transaction commits at
   * most `SETTINGS_TX_TIMEOUT_MS` (60 s) later, giving a maximum age of 90 s, strictly below the
   * smallest allowed idle limit of 5 minutes. Thus that session can never have expired under the
   * old limit, and not revoking it is correct. This assumes that the clock of the app server does
   * not jump ahead by more than a few minutes between the two transactions; after such a jump every
   * session limit is wrong, as it was before this method existed.
   */
  private async lockSessionsUnqueued(tx: Db, condition: SQL, timeoutMs: number): Promise<string[]> {
    const deadline = performance.now() + timeoutMs;
    const lockedIds = new Set<string>();
    for (;;) {
      const lockedRows = await tx
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(condition)
        .orderBy(asc(userSessions.id))
        .for('update', { skipLocked: true });
      for (const row of lockedRows) {
        lockedIds.add(row.id);
      }
      const visibleRows = await tx
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(condition);
      const left = deadline - performance.now();
      if (left <= 0) {
        throw toLockTimeoutApiError();
      }
      const hasUnlocked = visibleRows.some((row) => !lockedIds.has(row.id));
      if (!hasUnlocked) {
        return [...lockedIds];
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.min(SESSION_LOCK_POLL_MS, left)),
      );
    }
  }

  private async revokeIdleExpiredSessionsInTx(
    tx: Db,
    oldIdleMinutes: number,
    keepSessionId: string | undefined,
    lockTimeoutMs: number,
  ): Promise<void> {
    const cutoffNow = new Date();
    const cutoff = new Date(cutoffNow.getTime() - oldIdleMinutes * 60 * 1000 + REVOKE_GRACE_MS);
    const condition = (
      keepSessionId !== undefined
        ? and(
            isNull(userSessions.revoked_at),
            lt(userSessions.last_seen_at, cutoff),
            ne(userSessions.id, keepSessionId),
          )
        : and(isNull(userSessions.revoked_at), lt(userSessions.last_seen_at, cutoff))
    )!;
    const lockedIds = await this.lockSessionsUnqueued(tx, condition, lockTimeoutMs);
    if (lockedIds.length === 0) {
      return;
    }
    const revokeNow = new Date();
    await tx
      .update(userSessions)
      .set({ revoked_at: revokeNow })
      .where(and(sql`${userSessions.id} = ANY(${sql.param(lockedIds)}::uuid[])`, condition));
  }

  private async revokeAbsoluteExpiredSessionsInTx(
    tx: Db,
    oldHours: number,
    newHours: number,
    lockTimeoutMs: number,
  ): Promise<void> {
    const cutoffNow = new Date();
    const cutoffMs =
      newHours < oldHours
        ? cutoffNow.getTime() - newHours * HOUR_MS
        : cutoffNow.getTime() - oldHours * HOUR_MS + REVOKE_GRACE_MS;
    const cutoff = new Date(cutoffMs);
    const condition = and(isNull(userSessions.revoked_at), lt(userSessions.created_at, cutoff))!;
    const lockedIds = await this.lockSessionsUnqueued(tx, condition, lockTimeoutMs);
    if (lockedIds.length === 0) {
      return;
    }
    const revokeNow = new Date();
    await tx
      .update(userSessions)
      .set({ revoked_at: revokeNow })
      .where(and(sql`${userSessions.id} = ANY(${sql.param(lockedIds)}::uuid[])`, condition));
  }

  async setManyInTx(
    tx: Db,
    actor: AuditActor,
    values: SystemSettingsPatch,
    options?: { keepSessionId?: string; lockTimeoutMs?: number },
  ): Promise<void> {
    const entries = this.parseEntries(values);
    if (entries.length === 0) {
      return;
    }

    const now = new Date();
    const lockTimeoutMs = options?.lockTimeoutMs ?? DEFAULT_SESSION_LOCK_TIMEOUT_MS;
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
              await this.revokeIdleExpiredSessionsInTx(
                tx,
                oldIdleMinutes,
                options?.keepSessionId,
                lockTimeoutMs,
              );
            }
          } else if (key === 'auth.session_absolute_hours') {
            const absSpec = SYSTEM_SETTINGS['auth.session_absolute_hours'];
            const oldHours = absSpec.default;
            const newHours = absSpec.schema.parse(newValue);
            if (newHours !== oldHours) {
              await this.revokeAbsoluteExpiredSessionsInTx(tx, oldHours, newHours, lockTimeoutMs);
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
            await this.revokeIdleExpiredSessionsInTx(
              tx,
              oldIdleMinutes,
              options?.keepSessionId,
              lockTimeoutMs,
            );
          }
        } else if (key === 'auth.session_absolute_hours') {
          const absSpec = SYSTEM_SETTINGS['auth.session_absolute_hours'];
          const oldHours = absSpec.schema.parse(existing.value);
          const newHours = absSpec.schema.parse(newValue);
          if (newHours !== oldHours) {
            await this.revokeAbsoluteExpiredSessionsInTx(tx, oldHours, newHours, lockTimeoutMs);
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
