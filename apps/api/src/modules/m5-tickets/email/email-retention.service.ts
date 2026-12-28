import { Inject, Injectable } from '@nestjs/common';
import { toVnIso } from '@vpm/shared';
import { and, asc, eq, gt, inArray, isNotNull, lt } from 'drizzle-orm';
import { AppLogger } from '../../../common/mask-pii.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import {
  EML_KEY_PREFIX,
  EML_STORE,
  emlMonthPrefixOf,
  isEmlKey,
  isEmlKeyOf,
  type EmlStore,
} from '../../../storage/eml-store.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { SettingsService } from '../../m1-platform/core/settings.service.js';
import { postgresSqlState } from './email-template.service.js';
import { emailMessages } from './schema.js';

/** Every night at 02:00, Vietnam time. */
export const EMAIL_RETENTION_CRON = '0 2 * * *';
export const RETENTION_BATCH = 200;
/** How often the audit row is tried, and the pause between two attempts. */
const RECORD_ATTEMPTS = 3;
const RECORD_PAUSE_MS = 500;

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** A run of the ingest writes its file before its row, so a newer file may still get one. */
const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

interface RetentionCounts {
  /** Mails that lost their file. */
  deleted: number;
  /** Mails and files that could not be handled, and a list of files that could not be read. */
  failed: number;
  /** Deleted files that no mail pointed at. */
  orphans: number;
}

interface ExpiredMail {
  id: number;
  gmail_message_id: string;
  eml_path: string;
}

/**
 * The same time `months` earlier on the calendar of `+07:00`, or on the last day of a shorter month.
 * In whole seconds, as `toVnIso` writes it.
 */
function monthsBefore(now: Date, months: number): Date {
  // The UTC fields of this date are the Vietnam ones, whatever the time zone of the server.
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  vn.setUTCMilliseconds(0);
  const day = vn.getUTCDate();
  vn.setUTCDate(1);
  vn.setUTCMonth(vn.getUTCMonth() - months);
  const lastDay = new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth() + 1, 0)).getUTCDate();
  vn.setUTCDate(Math.min(day, lastDay));
  return new Date(vn.getTime() - VN_OFFSET_MS);
}

/** Deletes the `.eml` files that are past `eml_retention_months`. The rows and `parsed` stay. */
@Injectable()
export class EmailRetentionService {
  private readonly logger = new AppLogger('EmailRetentionService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EML_STORE) private readonly emlStore: EmlStore,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Safe to stop at any point and to run again: a mail keeps its `eml_path` until its file is gone.
   * `signal` stops it before the next file; the run then fails like one that could not delete them all.
   */
  async purge(now = new Date(), signal?: AbortSignal): Promise<RetentionCounts> {
    const cutoff = monthsBefore(now, await this.settings.get('eml_retention_months'));
    const counts: RetentionCounts = { deleted: 0, failed: 0, orphans: 0 };
    let isDone = false;
    const errors: unknown[] = [];
    try {
      isDone =
        (await this.deleteExpired(cutoff, now, counts, signal)) &&
        (await this.deleteOrphans(cutoff, now, counts, signal));
    } catch (err) {
      errors.push(err);
    }
    if (errors.length === 0 && (!isDone || counts.failed > 0)) {
      errors.push(new Error('EMAIL_RETENTION_INCOMPLETE'));
    }
    try {
      // After an error as well: the files that are gone must be on record.
      await this.record(cutoff, now, counts, isDone);
    } catch (err) {
      errors.push(err);
    }
    if (errors.length > 0) {
      // The first one tells why the run is not complete.
      throw errors[0];
    }
    return counts;
  }

  /** Adds to `counts` as it goes. Returns false when `signal` stopped it. */
  private async deleteExpired(
    cutoff: Date,
    now: Date,
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    // A mail whose file cannot be deleted stays in the result, so each batch starts after the last id.
    let lastId = 0;
    for (;;) {
      if (signal?.aborted) {
        return false;
      }
      const batch = await this.nextBatch(cutoff, lastId);
      if (batch.length === 0) {
        // The stop may have come during the read.
        return !signal?.aborted;
      }
      for (const mail of batch) {
        if (signal?.aborted) {
          return false;
        }
        lastId = mail.id;
        // A key of another mail, for example after a wrong restore of the database, may be in use.
        if (!isEmlKeyOf(mail.eml_path, mail.gmail_message_id)) {
          counts.failed += 1;
          this.logger.warn(
            `Email file not deleted (email_message.id=${mail.id}, code=EML_KEY_MISMATCH)`,
          );
          continue;
        }
        try {
          if (await this.deleteFile(mail, now)) {
            counts.deleted += 1;
          }
        } catch (err) {
          counts.failed += 1;
          this.logger.warn(
            `Email file not deleted (email_message.id=${mail.id}, code=EML_DELETE_FAILED, sqlstate=${postgresSqlState(err)})`,
          );
        }
      }
    }
  }

  /**
   * Deletes the files that no row points at: a run of the ingest that stopped between the file and the
   * row leaves one. Adds to `counts` as it goes. Returns false when `signal` stopped it.
   */
  private async deleteOrphans(
    cutoff: Date,
    now: Date,
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    for await (const keys of this.oldKeys(cutoff, now, counts, signal)) {
      if (signal?.aborted) {
        return false;
      }
      const rows = await this.db
        .select({ eml_path: emailMessages.eml_path })
        .from(emailMessages)
        .where(inArray(emailMessages.eml_path, keys));
      const used = new Set(rows.map((row) => row.eml_path));
      for (const key of keys.filter((key) => !used.has(key))) {
        if (signal?.aborted) {
          return false;
        }
        try {
          await this.emlStore.delete(key);
          counts.orphans += 1;
        } catch {
          counts.failed += 1;
          this.logger.warn('Email file without a mail not deleted (code=EML_DELETE_FAILED)');
        }
      }
    }
    return !signal?.aborted;
  }

  /** In batches, the keys that are old enough to be deleted if no row points at them. */
  private async *oldKeys(
    cutoff: Date,
    now: Date,
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<string[]> {
    const end = emlMonthPrefixOf(cutoff);
    let keys: string[] = [];
    try {
      for await (const { key, modifiedAt } of this.emlStore.list(EML_KEY_PREFIX)) {
        // The keys come in order, so all the others are of this month or later as well.
        if (signal?.aborted || key >= end) {
          break;
        }
        if (isEmlKey(key) && now.getTime() - modifiedAt.getTime() > ORPHAN_MIN_AGE_MS) {
          keys.push(key);
        }
        if (keys.length === RETENTION_BATCH) {
          yield keys;
          keys = [];
        }
      }
    } catch {
      counts.failed += 1;
      this.logger.warn('Email files not listed (code=EML_LIST_FAILED)');
    }
    if (keys.length > 0) {
      yield keys;
    }
  }

  private async record(
    cutoff: Date,
    now: Date,
    { deleted, failed, orphans }: RetentionCounts,
    isDone: boolean,
  ): Promise<void> {
    const how = isDone ? 'finished' : 'stopped early';
    const summary = `deleted=${deleted}, failed=${failed}, orphans=${orphans}`;
    this.logger.log(`Email retention ${how} (${summary})`);
    if (deleted + failed + orphans === 0) {
      return;
    }
    const row = {
      entity: 'email_retention',
      entity_id: toVnIso(now).slice(0, 10),
      field: null,
      old_value: null,
      new_value: JSON.stringify({ cutoff: toVnIso(cutoff), deleted, failed, orphans }),
    };
    // The next run no longer finds these mails, so it cannot write this row for them.
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.audit.write(this.db, { userId: null, source: 'SYSTEM' }, [row]);
        return;
      } catch (err) {
        if (attempt === RECORD_ATTEMPTS) {
          this.logger.error(
            `Email retention not recorded (cutoff=${toVnIso(cutoff)}, ${summary}, code=AUDIT_WRITE_FAILED, sqlstate=${postgresSqlState(err)})`,
          );
          throw err;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, RECORD_PAUSE_MS));
    }
  }

  private async nextBatch(cutoff: Date, afterId: number): Promise<ExpiredMail[]> {
    const rows = await this.db
      .select({
        id: emailMessages.id,
        gmail_message_id: emailMessages.gmail_message_id,
        eml_path: emailMessages.eml_path,
      })
      .from(emailMessages)
      .where(
        and(
          isNotNull(emailMessages.eml_path),
          lt(emailMessages.received_at, cutoff),
          gt(emailMessages.id, afterId),
        ),
      )
      .orderBy(asc(emailMessages.id))
      .limit(RETENTION_BATCH);
    return rows as ExpiredMail[];
  }

  /**
   * The file goes first: when the row cannot be written, the next run deletes a file that is already
   * gone and completes the row. The other way round, a file could stay that no row points at.
   */
  private async deleteFile({ id, eml_path }: ExpiredMail, now: Date): Promise<boolean> {
    await this.emlStore.delete(eml_path);
    const updated = await this.db
      .update(emailMessages)
      .set({ eml_path: null, eml_deleted_at: now, updated_at: now })
      .where(and(eq(emailMessages.id, id), eq(emailMessages.eml_path, eml_path)))
      .returning({ id: emailMessages.id });
    return updated.length === 1;
  }
}
