import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { asc, sql } from 'drizzle-orm';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { emailMessages, type EmailMessageRow } from '../../src/modules/m5-tickets/email/schema.js';
import { logMessagesOf } from './email-log.js';
import type { MemoryQueue } from './email-module.js';
import type { MemoryEmlStore } from './memory-eml-store.js';

const MATCHER = Symbol('emailStateColumnMatcher');
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export type AuditLogRow = typeof auditLog.$inferSelect;

export interface ColumnMatcher<T> {
  readonly [MATCHER]: true;
  readonly match: (actual: T, before: T | undefined) => boolean;
}

export type ColumnExpectation<T> = T | ColumnMatcher<T>;

export function matchValue<T>(
  match: (actual: T, before: T | undefined) => boolean,
): ColumnMatcher<T> {
  return { [MATCHER]: true, match };
}

function isMatcher<T>(value: ColumnExpectation<T>): value is ColumnMatcher<T> {
  return typeof value === 'object' && value !== null && MATCHER in value;
}

function matches<T>(actual: T, expected: ColumnExpectation<T>, before: T | undefined): boolean {
  return isMatcher(expected) ? expected.match(actual, before) : isDeepStrictEqual(actual, expected);
}

export function sha256Hex(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

export interface EmailStateSources {
  readonly db: Db;
  readonly store: MemoryEmlStore;
  readonly queue?: MemoryQueue;
  readonly logs: () => string;
}

export interface EmailState {
  readonly rows: Map<number, EmailMessageRow>;
  readonly files: Map<string, string>;
  readonly storeOps: { readonly gets: number; readonly puts: number; readonly deletes: number };
  readonly queueIds: readonly number[];
  readonly testJobs: readonly number[];
  readonly audits: Map<number, AuditLogRow>;
  readonly logs: readonly string[];
}

/** Captures every `email_message` row (all columns), stored file hash, queue job, audit row and log line. */
export async function captureEmailState(sources: EmailStateSources): Promise<EmailState> {
  const rowList = await sources.db.select().from(emailMessages).orderBy(asc(emailMessages.id));
  const auditList = await sources.db.select().from(auditLog).orderBy(asc(auditLog.id));
  const testJobs =
    sources.queue === undefined
      ? []
      : extractRows<{ email_id: number }>(
          await sources.db.execute(sql`SELECT email_id FROM test_job ORDER BY email_id`),
        ).map((row) => Number(row.email_id));
  return {
    rows: new Map(rowList.map((row) => [row.id, structuredClone(row)])),
    files: new Map([...sources.store.stored.entries()].map(([key, buf]) => [key, sha256Hex(buf)])),
    storeOps: {
      gets: sources.store.gets,
      puts: sources.store.puts,
      deletes: sources.store.deletes,
    },
    queueIds: sources.queue ? [...sources.queue.ids] : [],
    testJobs,
    audits: new Map(auditList.map((row) => [row.id, structuredClone(row)])),
    logs: logMessagesOf(sources.logs()),
  };
}

export type EmailRowColumnChanges = {
  [K in keyof EmailMessageRow]?: ColumnExpectation<EmailMessageRow[K]>;
};

export type ExpectedEmailRow = {
  [K in keyof EmailMessageRow]: ColumnExpectation<EmailMessageRow[K]>;
};

export type ExpectedAuditRow = {
  [K in keyof AuditLogRow]: ColumnExpectation<AuditLogRow[K]>;
};

export interface ExpectedAddedFile {
  readonly key: string | ((key: string) => boolean);
  readonly hash: string;
}

export interface ExpectedModifiedFile {
  readonly key: string;
  readonly hash: string;
}

export interface AllowedEmailStateChanges {
  readonly updatedRows?: Readonly<Record<number, EmailRowColumnChanges>>;
  readonly addedRows?: readonly ExpectedEmailRow[];
  readonly deletedRowIds?: readonly number[];
  readonly files?: {
    readonly added?: readonly ExpectedAddedFile[];
    readonly deleted?: readonly string[];
    readonly modified?: readonly ExpectedModifiedFile[];
  };
  readonly storeOps?: {
    readonly gets?: number;
    readonly puts?: number;
    readonly deletes?: number;
  };
  readonly queuedIds?: readonly number[];
  readonly audits?: readonly ExpectedAuditRow[];
  readonly logs?: readonly string[];
}

/** Handwritten baseline for a newly inserted `email_message` row: every nullable column is null. */
export function expectedNewEmailRow(
  overrides: Partial<ExpectedEmailRow> &
    Pick<
      ExpectedEmailRow,
      | 'id'
      | 'gmail_message_id'
      | 'sender'
      | 'subject'
      | 'received_at'
      | 'state'
      | 'created_at'
      | 'updated_at'
    >,
): ExpectedEmailRow {
  return {
    rfc_message_id: null,
    gmail_thread_id: null,
    recipients: [],
    header_date: null,
    auth_result: null,
    eml_path: null,
    eml_deleted_at: null,
    has_attachment: null,
    reason: null,
    customer_id: null,
    template_id: null,
    template_version: null,
    reference_no: null,
    step: null,
    lifecycle: null,
    head_email_id: null,
    equipment_id: null,
    fault_start_time: null,
    parsed: null,
    retry_count: 0,
    last_error: null,
    processed_at: null,
    first_processed_at: null,
    version: 1,
    manual_equipment_id: null,
    manual_edit: null,
    manual_edited_by: null,
    manual_edited_at: null,
    ignored_note: null,
    ignored_by: null,
    ignored_at: null,
    ...overrides,
  };
}

/** Handwritten expectation for one `email_retention` audit row with a unique UUID `run`. */
export function expectedRetentionAudit(
  expected: {
    readonly day: string;
    readonly cutoff: string;
    readonly deleted: number;
    readonly failed: number;
    readonly orphans: number;
  },
  seenRuns: Set<string> = new Set(),
): ExpectedAuditRow {
  return {
    id: matchValue((id) => Number.isSafeInteger(id) && id > 0),
    entity: 'email_retention',
    entity_id: expected.day,
    field: null,
    old_value: null,
    new_value: matchValue((raw) => {
      if (typeof raw !== 'string') {
        return false;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return false;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return false;
      }
      const { run, ...rest } = parsed as Record<string, unknown>;
      if (typeof run !== 'string' || !UUID_RE.test(run) || seenRuns.has(run)) {
        return false;
      }
      seenRuns.add(run);
      return isDeepStrictEqual(rest, {
        cutoff: expected.cutoff,
        deleted: expected.deleted,
        failed: expected.failed,
        orphans: expected.orphans,
      });
    }),
    user_id: null,
    at: matchValue((value) => value instanceof Date),
    source: 'SYSTEM',
  };
}

function checkRows(
  before: EmailState,
  after: EmailState,
  allowed: AllowedEmailStateChanges,
  issues: string[],
): void {
  const deletedSet = new Set(allowed.deletedRowIds ?? []);
  const updatedRows = allowed.updatedRows ?? {};

  for (const id of deletedSet) {
    if (!before.rows.has(id) || after.rows.has(id)) {
      issues.push(`row id=${id}: expected deletion did not happen`);
    }
  }
  for (const rawId of Object.keys(updatedRows)) {
    const id = Number(rawId);
    if (!before.rows.has(id)) {
      issues.push(`row id=${id}: declared in updatedRows but absent before`);
    }
  }

  for (const [id, beforeRow] of before.rows) {
    if (deletedSet.has(id)) {
      continue;
    }
    const afterRow = after.rows.get(id);
    if (afterRow === undefined) {
      issues.push(`row id=${id}: unexpectedly deleted`);
      continue;
    }
    const changes = updatedRows[id] ?? {};
    const cols = new Set([
      ...Object.keys(beforeRow),
      ...Object.keys(afterRow),
      ...Object.keys(changes),
    ]) as Set<keyof EmailMessageRow>;
    for (const col of cols) {
      if (Object.prototype.hasOwnProperty.call(changes, col)) {
        const expected = changes[col] as ColumnExpectation<EmailMessageRow[typeof col]>;
        if (!matches(afterRow[col], expected, beforeRow[col])) {
          issues.push(`row id=${id}: column ${col} mismatch`);
        }
      } else if (!isDeepStrictEqual(afterRow[col], beforeRow[col])) {
        issues.push(`row id=${id}: unexpected change in column ${col}`);
      }
    }
  }

  const addedRows = [...after.rows.values()].filter((row) => !before.rows.has(row.id));
  const expectedAdded = allowed.addedRows ?? [];
  if (addedRows.length !== expectedAdded.length) {
    issues.push(`added rows: expected ${expectedAdded.length}, actual ${addedRows.length}`);
    return;
  }
  for (let i = 0; i < addedRows.length; i += 1) {
    const actualRow = addedRows[i]!;
    const expectedRow = expectedAdded[i]!;
    const cols = new Set([...Object.keys(actualRow), ...Object.keys(expectedRow)]) as Set<
      keyof EmailMessageRow
    >;
    for (const col of cols) {
      if (!Object.prototype.hasOwnProperty.call(expectedRow, col)) {
        issues.push(`added row id=${actualRow.id}: unexpected column ${col}`);
        continue;
      }
      const expected = expectedRow[col] as ColumnExpectation<EmailMessageRow[typeof col]>;
      if (!matches(actualRow[col], expected, undefined)) {
        issues.push(`added row id=${actualRow.id}: column ${col} mismatch`);
      }
    }
  }
}

function checkFiles(
  before: EmailState,
  after: EmailState,
  allowed: AllowedEmailStateChanges,
  issues: string[],
): void {
  const expectedDeleted = allowed.files?.deleted ?? [];
  const expectedDeletedSet = new Set(expectedDeleted);
  const actualDeleted = [...before.files.keys()].filter((key) => !after.files.has(key));
  if (
    actualDeleted.length !== expectedDeletedSet.size ||
    actualDeleted.some((key) => !expectedDeletedSet.has(key)) ||
    expectedDeleted.some((key) => !before.files.has(key) || after.files.has(key))
  ) {
    issues.push(
      `files: deleted count expected ${expectedDeletedSet.size}, actual ${actualDeleted.length}`,
    );
  }

  const expectedModified = new Map(
    (allowed.files?.modified ?? []).map((item) => [item.key, item.hash]),
  );
  let unexpectedModified = 0;
  let wrongModified = 0;
  for (const [key, beforeHash] of before.files) {
    if (!after.files.has(key)) {
      continue;
    }
    const afterHash = after.files.get(key)!;
    if (expectedModified.has(key)) {
      if (afterHash !== expectedModified.get(key)) {
        wrongModified += 1;
      }
    } else if (afterHash !== beforeHash) {
      unexpectedModified += 1;
    }
  }
  for (const key of expectedModified.keys()) {
    if (!before.files.has(key) || !after.files.has(key)) {
      wrongModified += 1;
    }
  }
  if (unexpectedModified > 0) {
    issues.push(`files: unexpectedly modified existing file count=${unexpectedModified}`);
  }
  if (wrongModified > 0) {
    issues.push(`files: modified file hash mismatch count=${wrongModified}`);
  }

  const actualAdded = [...after.files.entries()].filter(([key]) => !before.files.has(key));
  const expectedAdded = allowed.files?.added ?? [];
  if (actualAdded.length !== expectedAdded.length) {
    issues.push(
      `files: added count expected ${expectedAdded.length}, actual ${actualAdded.length}`,
    );
  } else {
    const used = new Set<number>();
    for (let i = 0; i < expectedAdded.length; i += 1) {
      const spec = expectedAdded[i]!;
      const idx = actualAdded.findIndex(([key, hash], candidate) => {
        if (used.has(candidate)) {
          return false;
        }
        const keyOk = typeof spec.key === 'string' ? key === spec.key : spec.key(key);
        return keyOk && hash === spec.hash;
      });
      if (idx === -1) {
        issues.push(`files: added file #${i} key or content hash mismatch`);
      } else {
        used.add(idx);
      }
    }
  }

  const ops = allowed.storeOps ?? {};
  for (const op of ['gets', 'puts', 'deletes'] as const) {
    const expectedDelta = ops[op] ?? 0;
    const actualDelta = after.storeOps[op] - before.storeOps[op];
    if (actualDelta !== expectedDelta) {
      issues.push(`storeOps.${op}: expected ${expectedDelta}, actual ${actualDelta}`);
    }
  }
}

function checkQueue(
  before: EmailState,
  after: EmailState,
  allowed: AllowedEmailStateChanges,
  issues: string[],
): void {
  const expectedQueued = allowed.queuedIds ?? [];
  const expectedQueueIds = [...before.queueIds, ...expectedQueued];
  if (!isDeepStrictEqual(after.queueIds, expectedQueueIds)) {
    issues.push(
      `queue.ids: expected count ${expectedQueueIds.length}, actual ${after.queueIds.length}`,
    );
  }
  const expectedTestJobs = [...before.testJobs, ...expectedQueued].sort((a, b) => a - b);
  if (!isDeepStrictEqual(after.testJobs, expectedTestJobs)) {
    issues.push(
      `test_job: expected count ${expectedTestJobs.length}, actual ${after.testJobs.length}`,
    );
  }
}

function checkAudits(
  before: EmailState,
  after: EmailState,
  allowed: AllowedEmailStateChanges,
  issues: string[],
): void {
  for (const [id, beforeAudit] of before.audits) {
    const afterAudit = after.audits.get(id);
    if (afterAudit === undefined || !isDeepStrictEqual(afterAudit, beforeAudit)) {
      issues.push(`audits: existing row id=${id} changed or deleted`);
    }
  }
  const addedAudits = [...after.audits.values()].filter((row) => !before.audits.has(row.id));
  const expectedAudits = allowed.audits ?? [];
  if (addedAudits.length !== expectedAudits.length) {
    issues.push(`audits: expected ${expectedAudits.length} added, actual ${addedAudits.length}`);
    return;
  }
  for (let i = 0; i < addedAudits.length; i += 1) {
    const actualAudit = addedAudits[i]!;
    const expectedAudit = expectedAudits[i]!;
    const cols = new Set([...Object.keys(actualAudit), ...Object.keys(expectedAudit)]) as Set<
      keyof AuditLogRow
    >;
    for (const col of cols) {
      if (!Object.prototype.hasOwnProperty.call(expectedAudit, col)) {
        issues.push(`audits: added row #${i} unexpected column ${col}`);
        continue;
      }
      const expected = expectedAudit[col] as ColumnExpectation<AuditLogRow[typeof col]>;
      if (!matches(actualAudit[col], expected, undefined)) {
        issues.push(`audits: added row #${i} column ${col} mismatch`);
      }
    }
  }
}

function checkLogs(
  before: EmailState,
  after: EmailState,
  allowed: AllowedEmailStateChanges,
  issues: string[],
): void {
  if (
    after.logs.length < before.logs.length ||
    before.logs.some((line, i) => after.logs[i] !== line)
  ) {
    issues.push(
      `logs: existing prefix changed (before=${before.logs.length}, after=${after.logs.length})`,
    );
    return;
  }
  const newLogs = after.logs.slice(before.logs.length);
  const expectedLogs = allowed.logs ?? [];
  if (newLogs.length !== expectedLogs.length) {
    issues.push(`logs: expected ${expectedLogs.length} added, actual ${newLogs.length}`);
    return;
  }
  for (let i = 0; i < expectedLogs.length; i += 1) {
    if (newLogs[i] !== expectedLogs[i]) {
      issues.push(`logs: mismatch at index ${i}`);
    }
  }
}

/**
 * Compares full before/after state via `expectSafe`. Failure messages name only label, row/audit
 * ids, column names and counts — never values, file contents, keys or log text.
 */
export function expectEmailStateChanges(
  before: EmailState,
  after: EmailState,
  allowed: AllowedEmailStateChanges,
  label: string,
): void {
  const issues: string[] = [];
  checkRows(before, after, allowed, issues);
  checkFiles(before, after, allowed, issues);
  checkQueue(before, after, allowed, issues);
  checkAudits(before, after, allowed, issues);
  checkLogs(before, after, allowed, issues);
  const summary = issues.length === 0 ? '' : `${label}: ${issues.join('; ')}`;
  expectSafe(issues.length === 0, summary);
}
