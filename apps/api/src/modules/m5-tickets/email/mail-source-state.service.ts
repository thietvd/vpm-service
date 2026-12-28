import { Inject, Injectable } from '@nestjs/common';
import { desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import type { MailSourceErrorCode } from './mail-source.js';
import { mailSourceStates, type MailSourceStateRow } from './schema.js';

/** The state of the connection to the mailbox. Technical data, so it has no audit log. */
@Injectable()
export class MailSourceStateService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * Safe to arrive late, after the result of the scan: it changes only `last_started_at`, and never
   * to an earlier time.
   */
  async markStarted(source: string, now: Date): Promise<void> {
    await this.db
      .insert(mailSourceStates)
      .values({ source, first_started_at: now, last_started_at: now })
      .onConflictDoUpdate({
        target: mailSourceStates.source,
        set: {
          last_started_at: sql`GREATEST(${mailSourceStates.last_started_at}, excluded.last_started_at)`,
        },
      });
  }

  async markSuccess(source: string, now: Date): Promise<void> {
    await this.db
      .update(mailSourceStates)
      .set({ last_success_at: now, last_error: null, last_error_at: null, failure_count: 0 })
      .where(eq(mailSourceStates.source, source));
  }

  async markFailure(source: string, code: MailSourceErrorCode, now: Date): Promise<void> {
    await this.db
      .update(mailSourceStates)
      .set({
        last_error: code,
        last_error_at: now,
        failure_count: sql`${mailSourceStates.failure_count} + 1`,
      })
      .where(eq(mailSourceStates.source, source));
  }

  /** The source that was scanned last, or null when there was no scan yet. */
  async get(tx: Db = this.db): Promise<MailSourceStateRow | null> {
    const [row] = await tx
      .select()
      .from(mailSourceStates)
      .orderBy(desc(mailSourceStates.last_started_at))
      .limit(1);
    return row ?? null;
  }
}
