import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { toVnIso } from '@vpm/shared';
import { and, asc, count, eq, gt, inArray, isNotNull, lt } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import { AppLogger } from '../../../common/mask-pii.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { acquireAdvisoryXactLockUnqueued, ADVISORY_LOCKS } from '../../../db/pg-utils.js';
import {
  EML_ROOT_PREFIX,
  EML_STORE,
  emlMonthPrefixOf,
  isEmlKey,
  isEmlKeyOf,
  type EmlStore,
} from '../../../storage/eml-store.js';
import { AuditService } from '../../m1-platform/core/audit.service.js';
import { SettingsService } from '../../m1-platform/core/settings.service.js';
import { postgresSqlState } from './email-template.service.js';
import { EmlFilesInUse } from './eml-files-in-use.js';
import { emailMessages } from './schema.js';

/** Every night at 02:00, Vietnam time. */
export const EMAIL_RETENTION_CRON = '0 2 * * *';
export const RETENTION_BATCH = 200;
/** How often the audit row is tried, and the pause between two attempts. */
const RECORD_ATTEMPTS = 3;
const RECORD_PAUSE_MS = 500;

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * A file without a row must be older than this, by the clock of the store. The ingest goes by the same
 * clock and never writes a row for a file over half this age, so no row can come for such a file any
 * more, not even while the store carries out a deletion long after it was asked for.
 */
export const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;
/** How long the sweep waits, at each file, for the transactions that are writing mails. */
const SWEEP_LOCK_TIMEOUT_MS = 5_000;

const YEAR_RE = /^\d{4}$/;
const MONTH_RE = /^(?:0[1-9]|1[0-2])$/;

interface RetentionCounts {
  /** Mails that lost their file. */
  deleted: number;
  /** Mails, files and folders that could not be handled. */
  failed: number;
  /** Deleted files that no mail pointed at. */
  orphans: number;
}

interface ExpiredMail {
  id: number;
  gmail_message_id: string;
  eml_path: string;
}

const isOldEnough = (modifiedAt: Date, now: Date): boolean =>
  now.getTime() - modifiedAt.getTime() > ORPHAN_MIN_AGE_MS;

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

/**
 * Deletes the `.eml` files that are past `eml_retention_months`: first the ones of the mails, whose
 * rows and `parsed` stay, then the ones that no mail points at.
 */
@Injectable()
export class EmailRetentionService {
  private readonly logger = new AppLogger('EmailRetentionService');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(EML_STORE) private readonly emlStore: EmlStore,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly filesInUse: EmlFilesInUse,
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
      if (signal?.aborted) {
        return false;
      }
      const shared = await this.sharedKeys(
        batch
          .filter((mail) => isEmlKeyOf(mail.eml_path, mail.gmail_message_id))
          .map((mail) => mail.eml_path),
      );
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
        if (shared.has(mail.eml_path)) {
          counts.failed += 1;
          this.logger.warn(
            `Email file not deleted (email_message.id=${mail.id}, code=EML_KEY_SHARED)`,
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
   * Deletes the files that no row points at: an ingest that stopped between the file and the row leaves
   * one. A key tells only the month of its mail, so the month of the cutoff waits for the next one.
   * Adds to `counts` as it goes. Returns false when `signal` or a busy lock stopped it.
   */
  private async deleteOrphans(
    cutoff: Date,
    now: Date,
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    const end = emlMonthPrefixOf(cutoff);
    if (signal?.aborted) {
      return false;
    }
    const years = await this.listed(counts, signal, () =>
      this.emlStore.listDirs(EML_ROOT_PREFIX, signal),
    );
    for (const year of (years ?? []).filter((name) => YEAR_RE.test(name))) {
      const yearPrefix = `${EML_ROOT_PREFIX}${year}/`;
      if (yearPrefix > end) {
        break;
      }
      if (signal?.aborted) {
        return false;
      }
      const months = await this.listed(counts, signal, () =>
        this.emlStore.listDirs(yearPrefix, signal),
      );
      for (const month of (months ?? []).filter((name) => MONTH_RE.test(name))) {
        const prefix = `${yearPrefix}${month}/`;
        if (prefix >= end) {
          break;
        }
        if (!(await this.sweepMonth(prefix, now, counts, signal))) {
          return false;
        }
      }
    }
    return !signal?.aborted;
  }

  /** Returns false when `signal` or a busy lock stopped it, not when a page could not be read. */
  private async sweepMonth(
    prefix: string,
    now: Date,
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    let cursor: string | undefined;
    do {
      if (signal?.aborted) {
        return false;
      }
      const page = await this.listed(counts, signal, () =>
        this.emlStore.listFiles(prefix, { cursor, signal }),
      );
      const keys = (page?.files ?? [])
        .filter(
          ({ key, modifiedAt }) =>
            // The month of the prefix is the one that was compared with the cutoff.
            key.startsWith(prefix) && isEmlKey(key) && isOldEnough(modifiedAt, now),
        )
        .map(({ key }) => key);
      for (let start = 0; start < keys.length; start += RETENTION_BATCH) {
        if (signal?.aborted) {
          return false;
        }
        for (const key of await this.withoutRow(keys.slice(start, start + RETENTION_BATCH))) {
          if (signal?.aborted) {
            return false;
          }
          if (!(await this.deleteOrphan(key, now, counts, signal))) {
            return false;
          }
        }
      }
      cursor = page?.next ?? undefined;
    } while (cursor !== undefined);
    return true;
  }

  /** Null when the store could not answer, or when `signal` cut it short, which is not a failure. */
  private async listed<T>(
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
    read: () => Promise<T>,
  ): Promise<T | null> {
    try {
      return await read();
    } catch {
      if (!signal?.aborted) {
        counts.failed += 1;
        this.logger.warn('Email files not listed (code=EML_LIST_FAILED)');
      }
      return null;
    }
  }

  private async withoutRow(keys: string[]): Promise<string[]> {
    const rows = await this.db
      .select({ eml_path: emailMessages.eml_path })
      .from(emailMessages)
      .where(inArray(emailMessages.eml_path, keys));
    const used = new Set(rows.map((row) => row.eml_path));
    return keys.filter((key) => !used.has(key));
  }

  /**
   * Holds the lock that every writer of `eml_path` holds shared, so a row that was being written is
   * there to see, and another run cannot count the same file. Returns false when `signal` stopped it
   * before the deletion, or when the lock stayed busy.
   *
   * The lock is gone once the connection is lost, and the store may take long to answer. So the read
   * comes after that answer, right before the deletion: without a connection it throws.
   */
  private async deleteOrphan(
    key: string,
    now: Date,
    counts: RetentionCounts,
    signal: AbortSignal | undefined,
  ): Promise<boolean> {
    try {
      return await this.db.transaction(
        async (tx) => {
          await acquireAdvisoryXactLockUnqueued(
            tx,
            ADVISORY_LOCKS.M5_EMAIL_FILES,
            SWEEP_LOCK_TIMEOUT_MS,
          );
          if (signal?.aborted) {
            return false;
          }
          if (!(await this.isStillOld(key, now, counts))) {
            return true;
          }
          if (signal?.aborted) {
            return false;
          }
          // Before the read: a run that has ended by now has its row to see.
          if (this.filesInUse.keys.has(key)) {
            return true;
          }
          const [row] = await tx
            .select({ id: emailMessages.id })
            .from(emailMessages)
            .where(eq(emailMessages.eml_path, key))
            .limit(1);
          if (row === undefined) {
            // Counts in here: the file is gone even if the end of the transaction fails.
            await this.deleteUnusedFile(key, counts);
          }
          return true;
        },
        // The read must see a row that was committed during the wait for the lock. A higher level, which
        // a server may have as its default, reads as of the first question for the lock.
        { isolationLevel: 'read committed' },
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'RATE_LIMITED') {
        counts.failed += 1;
        this.logger.warn('Email file sweep stopped (code=EML_SWEEP_LOCK_TIMEOUT)');
        return false;
      }
      throw err;
    }
  }

  /**
   * `delete` also succeeds without a file, so only this tells whether another run was first. The list
   * may be out of date as well, so the age is checked again. False, and a failure, when the store
   * cannot tell.
   */
  private async isStillOld(key: string, now: Date, counts: RetentionCounts): Promise<boolean> {
    try {
      const modifiedAt = await this.emlStore.modifiedAt(key);
      return modifiedAt !== null && isOldEnough(modifiedAt, now);
    } catch {
      counts.failed += 1;
      this.logger.warn('Unused email file not checked (code=EML_EXISTS_FAILED)');
      return false;
    }
  }

  private async deleteUnusedFile(key: string, counts: RetentionCounts): Promise<void> {
    try {
      await this.emlStore.delete(key);
      counts.orphans += 1;
    } catch {
      counts.failed += 1;
      this.logger.warn('Unused email file not deleted (code=EML_DELETE_FAILED)');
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
      // `run` tells this row from the one of another run with the same counts.
      new_value: JSON.stringify({
        cutoff: toVnIso(cutoff),
        deleted,
        failed,
        orphans,
        run: randomUUID(),
      }),
    };
    // The next run no longer finds these mails, so it cannot write this row for them.
    for (let attempt = 1; ; attempt += 1) {
      try {
        // An earlier attempt may have written the row and lost only the answer.
        if (attempt === 1 || !(await this.audit.isWritten(this.db, row))) {
          await this.audit.write(this.db, { userId: null, source: 'SYSTEM' }, [row]);
        }
        return;
      } catch (err) {
        if (attempt === RECORD_ATTEMPTS) {
          this.logger.error(
            `Email retention not recorded (cutoff=${toVnIso(cutoff)}, ${summary}, code=AUDIT_WRITE_FAILED, sqlstate=${postgresSqlState(err)})`,
          );
          throw err;
        }
      }
      await this.pause(RECORD_PAUSE_MS);
    }
  }

  /** On its own, so that a test can skip the wait without a change to the timers of the driver. */
  private async pause(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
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
   * Keys in this batch that more than one `email_message` row points at, for example after a wrong
   * restore of the database. One query per batch because `eml_path` has no index.
   */
  private async sharedKeys(keys: string[]): Promise<Set<string>> {
    const unique = [...new Set(keys)];
    if (unique.length === 0) {
      return new Set();
    }
    const rows = await this.db
      .select({ eml_path: emailMessages.eml_path })
      .from(emailMessages)
      .where(inArray(emailMessages.eml_path, unique))
      .groupBy(emailMessages.eml_path)
      .having(gt(count(), 1));
    return new Set(rows.flatMap((row) => row.eml_path ?? []));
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
