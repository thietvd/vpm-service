import { Inject, Injectable } from '@nestjs/common';
import type { UpsertPreferenceInput, UserPreferenceDto } from '@vpm/shared';
import { and, eq } from 'drizzle-orm';
import type { AuditActor } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { userPreferences } from './schema.js';

@Injectable()
export class PreferencesService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
  ) {}

  async get(userId: number, screenCode: string): Promise<UserPreferenceDto> {
    const [row] = await this.db
      .select({
        screen_code: userPreferences.screen_code,
        columns_json: userPreferences.columns_json,
        filters_json: userPreferences.filters_json,
      })
      .from(userPreferences)
      .where(and(eq(userPreferences.user_id, userId), eq(userPreferences.screen_code, screenCode)))
      .limit(1);

    if (!row) {
      return {
        screen_code: screenCode,
        columns_json: null,
        filters_json: null,
      };
    }

    return {
      screen_code: row.screen_code,
      columns_json: row.columns_json,
      filters_json: row.filters_json,
    };
  }

  async upsert(
    userId: number,
    input: UpsertPreferenceInput,
    actor: AuditActor,
  ): Promise<UserPreferenceDto> {
    return this.db.transaction(async (tx) => {
      const now = new Date();

      let [existing] = await tx
        .select()
        .from(userPreferences)
        .where(
          and(
            eq(userPreferences.user_id, userId),
            eq(userPreferences.screen_code, input.screen_code),
          ),
        )
        .for('update');

      if (!existing) {
        const [created] = await tx
          .insert(userPreferences)
          .values({
            user_id: userId,
            screen_code: input.screen_code,
            columns_json: input.columns_json,
            filters_json: input.filters_json,
            created_at: now,
            created_by: userId,
            updated_at: now,
            updated_by: userId,
          })
          .onConflictDoNothing({
            target: [userPreferences.user_id, userPreferences.screen_code],
          })
          .returning();

        if (created) {
          const diff = auditDiff('user_preference', created.id, null, { ...created });
          await this.auditService.write(tx, actor, diff);

          return {
            screen_code: created.screen_code,
            columns_json: created.columns_json,
            filters_json: created.filters_json,
          };
        }

        [existing] = await tx
          .select()
          .from(userPreferences)
          .where(
            and(
              eq(userPreferences.user_id, userId),
              eq(userPreferences.screen_code, input.screen_code),
            ),
          )
          .for('update');
      }

      if (!existing) {
        throw new Error('Failed to load existing user preference');
      }

      const [updated] = await tx
        .update(userPreferences)
        .set({
          columns_json: input.columns_json,
          filters_json: input.filters_json,
          updated_at: now,
          updated_by: userId,
        })
        .where(eq(userPreferences.id, existing.id))
        .returning();

      if (!updated) {
        throw new Error('Failed to update user preference');
      }

      const diff = auditDiff('user_preference', existing.id, { ...existing }, { ...updated });
      await this.auditService.write(tx, actor, diff);

      return {
        screen_code: updated.screen_code,
        columns_json: updated.columns_json,
        filters_json: updated.filters_json,
      };
    });
  }
}
