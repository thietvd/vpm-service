import { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { vi } from 'vitest';
import { MAIL_SOURCE_ERRORS } from '../../src/modules/m5-tickets/email/mail-source.js';
import * as fixtures from './email-fixtures.js';

const ID = String.raw`email_message\.id=[1-9]\d{0,6}`;
const SQLSTATE = String.raw`(?:[0-9A-Z]{5}|UNKNOWN)`;

/** Every message the email services may log. Anything else in the output is a leak. */
const ALLOWED_MESSAGES = [
  String.raw`Duplicate email skipped \(stored ${ID}\)`,
  String.raw`Unused email file not deleted \((?:stored ${ID}, )?code=EML_DELETE_FAILED\)`,
  String.raw`Email file kept \((?:stored ${ID}, code=EML_IN_USE|code=(?:EML_CHECK_FAILED|EML_RESULT_UNKNOWN), sqlstate=${SQLSTATE})\)`,
  String.raw`Email file not deleted \(${ID}, code=EML_DELETE_FAILED, sqlstate=${SQLSTATE}\)`,
  String.raw`Email file not deleted \(${ID}, code=(?:EML_KEY_MISMATCH|EML_KEY_SHARED)\)`,
  String.raw`Email files not listed \(code=EML_LIST_FAILED\)`,
  String.raw`Unused email file not checked \(code=EML_EXISTS_FAILED\)`,
  String.raw`Email file sweep stopped \(code=EML_SWEEP_LOCK_TIMEOUT\)`,
  String.raw`Email retention (?:finished|stopped early) \(deleted=\d+, failed=\d+, orphans=\d+\)`,
  String.raw`Email retention not recorded \(cutoff=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+07:00, deleted=\d+, failed=\d+, orphans=\d+, code=AUDIT_WRITE_FAILED, sqlstate=${SQLSTATE}\)`,
  String.raw`Email not stored \(${ID}, code=(?:EML_FETCH_FAILED|EML_STORE_FAILED)\)`,
  String.raw`Email too large \(${ID}, code=EML_TOO_LARGE\)`,
  String.raw`Email stored but not readable \(${ID}, code=EML_READ_FAILED\)`,
  String.raw`Email ingest failed \(code=(?:${SQLSTATE}|EML_ROW_TOO_LATE|EML_FILE_NOT_THERE|EML_FILE_NOT_CHECKED|EML_FILE_TOO_OLD)\)`,
  String.raw`Email processing failed \((?:${ID}, )?code=(?:EML_READ_FAILED|PARSE_FAILED|PROCESS_FAILED), sqlstate=${SQLSTATE}\)`,
  String.raw`Email failure not recorded \(${ID}, sqlstate=${SQLSTATE}\)`,
];

/** The only message of the service that shows mails to people. */
const QUERY_LINE = String.raw`\[EmailQueryService\] Email source not available \(${ID}, code=EMAIL_SOURCE_UNAVAILABLE\)`;

/** The messages of the service that scans the mailbox: the name of the source, counts and codes. */
const SWEEP_SOURCE = String.raw`source=[a-z0-9][a-z0-9-]{0,30}`;
const SWEEP_LINE = String.raw`\[MailSweepService\] (?:${[
  String.raw`Mail sweep done \(${SWEEP_SOURCE}, seen=\d+, saved=\d+, failed=\d+, error=(?:NONE|${MAIL_SOURCE_ERRORS.join('|')})\)`,
  String.raw`Mail sweep state not saved \(${SWEEP_SOURCE}, code=SWEEP_STATE_FAILED, sqlstate=${SQLSTATE}\)`,
  String.raw`Mail sweep still busy at shutdown \(${SWEEP_SOURCE}, code=SWEEP_STOP_TIMEOUT\)`,
].join('|')})`;

/** A test ends the connection of a transaction. */
const DB_LINE = String.raw`\[Db\] Checked-out PostgreSQL client error \(code=${SQLSTATE}\)`;

/** `[Nest] 123  - 12/26/2026, 6:18:57 PM    WARN `, in any date format. The service follows. */
const PREFIX = String.raw`\[Nest\] \d{1,7} {2}- (?:\d{1,4}[^\w@]{1,2}){5}\d{1,2}(?:\s[AP]M)? +(?:LOG|WARN|ERROR) `;
const ALLOWED_LINE = new RegExp(
  `^${PREFIX}(?:\\[Email(?:Ingest|Process|Retention)Service\\] (?:${ALLOWED_MESSAGES.join('|')})|${QUERY_LINE}|${SWEEP_LINE}|${DB_LINE})$`,
);

const NEST_PREFIX = new RegExp(`^${PREFIX}`);

/** The number of lines that are not exactly an allowed one. No line is left out. */
export function unexpectedLogLines(output: string): number {
  return stripVTControlCharacters(output)
    .split('\n')
    .filter((line) => line !== '' && !ALLOWED_LINE.test(line)).length;
}

/** Every non-empty log line without the Nest timestamp and level prefix. */
export function logMessagesOf(output: string): string[] {
  return stripVTControlCharacters(output)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.replace(NEST_PREFIX, ''));
}

/** Collects what `run` writes to stdout and stderr; the streams are restored in every case. */
export async function captureOutput(run: () => Promise<unknown>): Promise<string> {
  let output = '';
  const spies = [process.stdout, process.stderr].map((stream) =>
    vi.spyOn(stream, 'write').mockImplementation((chunk) => {
      output += String(chunk);
      return true;
    }),
  );
  try {
    await run();
  } finally {
    for (const spy of spies) {
      spy.mockRestore();
    }
  }
  return output;
}

const ERROR_CODES = ['EML_READ_FAILED', 'PARSE_FAILED', 'PROCESS_FAILED'];

/** `Object.<anonymous>`, `new Name`, `Type.method [as name]`: identifiers of the code only. */
const NAME = String.raw`[\w$<>]+(?:\.[\w$<>]+)*`;
const FUNCTION = String.raw`(?:async )?(?:new )?${NAME}(?: \[as ${NAME}\])?`;
const POSITION = String.raw`(?<file>\S.*):\d+:\d+`;
const STACK_FRAME = new RegExp(
  `^ {4}at (?:${FUNCTION} \\(${POSITION}\\)|(?:async )?${POSITION.replace('file', 'bare')})$`,
);

/** The only frame without a file that V8 writes here. */
const NATIVE_FRAME = '    at new Promise (<anonymous>)';

/**
 * Every text of `email-fixtures.ts`, at any depth. Left out: `source`, a code (`EMAIL`) that is also
 * in the paths of this module, and `N/A`, which is too short to look for.
 */
function textsIn(value: unknown): string[] {
  if (typeof value === 'string') {
    return value.trim().length > 3 ? [value.trim().toLowerCase()] : [];
  }
  return typeof value === 'object' && value !== null
    ? Object.entries(value).flatMap(([key, child]) => (key === 'source' ? [] : textsIn(child)))
    : [];
}
const FIXTURE_TEXTS = textsIn({ ...fixtures });
/**
 * The id of a made-up mail, an INC code, a phone number, an email address, SQL. The folders of pnpm
 * (`@scope+pkg@1.2.3`) do not look like an address, because no top-level domain is a number.
 */
const MAIL_DATA =
  /\bgm-|INC\d|(?<!\d)0\d{9}(?!\d)|[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}|\bselect\b.*\bfrom\b|\binsert\s+into\b|\bupdate\b.*\bset\b|\bdelete\s+from\b/i;

function isSourceFile(file: string): boolean {
  if (file.startsWith('node:')) {
    return isBuiltin(file) || /^node:internal(?:\/\w+)+$/.test(file);
  }
  try {
    const local = file.startsWith('file://') ? fileURLToPath(file) : file;
    return path.isAbsolute(local) && existsSync(local);
  } catch {
    return false;
  }
}

/** A frame may name only code: a function and a position in a file that exists. */
function isCleanFrame(frame: string): boolean {
  if (frame === NATIVE_FRAME) {
    return true;
  }
  const found = STACK_FRAME.exec(frame)?.groups;
  const file = found?.['file'] ?? found?.['bare'];
  const text = frame.toLowerCase();
  return (
    file !== undefined &&
    isSourceFile(file) &&
    !MAIL_DATA.test(frame) &&
    !FIXTURE_TEXTS.some((value) => text.includes(value))
  );
}

/** The code of the error, or a fixed label for what is wrong with it. Never the error itself. */
export async function errorCodeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'no error';
  } catch (err) {
    if (!(err instanceof Error) || !ERROR_CODES.includes(err.message)) {
      return 'not a bare code';
    }
    // `cause` would be an own property.
    if (!Object.getOwnPropertyNames(err).every((name) => ['stack', 'message'].includes(name))) {
      return 'has an extra property';
    }
    const [title, ...frames] = (err.stack ?? '').split('\n');
    return title === `Error: ${err.message}` && frames.length > 0 && frames.every(isCleanFrame)
      ? err.message
      : 'has something else in the stack';
  }
}
