import { stripVTControlCharacters } from 'node:util';
import { vi } from 'vitest';

const ID = String.raw`email_message\.id=[1-9]\d{0,6}`;
const SQLSTATE = String.raw`(?:[0-9A-Z]{5}|UNKNOWN)`;

/** Every message the email services may log. Anything else in the output is a leak. */
const ALLOWED_MESSAGES = [
  String.raw`Duplicate email skipped \(stored ${ID}\)`,
  String.raw`Email not stored \(${ID}, code=(?:EML_FETCH_FAILED|EML_STORE_FAILED)\)`,
  String.raw`Email ingest failed \(code=${SQLSTATE}\)`,
  String.raw`Email processing failed \((?:${ID}, )?code=(?:EML_READ_FAILED|PARSE_FAILED|PROCESS_FAILED), sqlstate=${SQLSTATE}\)`,
  String.raw`Email failure not recorded \(${ID}, sqlstate=${SQLSTATE}\)`,
];

/** `[Nest] 123  - 12/26/2026, 6:18:57 PM    WARN [EmailProcessService] `, in any date format. */
const PREFIX = String.raw`\[Nest\] \d{1,7} {2}- (?:\d{1,4}[^\w@]{1,2}){5}\d{1,2}(?:\s[AP]M)? +(?:LOG|WARN|ERROR) \[Email(?:Ingest|Process)Service\] `;
const ALLOWED_LINE = new RegExp(`^${PREFIX}(?:${ALLOWED_MESSAGES.join('|')})$`);

/** The number of lines that are not exactly an allowed one. No line is left out. */
export function unexpectedLogLines(output: string): number {
  return stripVTControlCharacters(output)
    .split('\n')
    .filter((line) => line !== '' && !ALLOWED_LINE.test(line)).length;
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
/** A stack frame ends with a position in a file, so it cannot hold free text there. */
const STACK_FRAME = /^ {4}at (?:[\w.$<>[\] ]+ \()?(?:<anonymous>|[^\s()][^()\n]*:\d+:\d+)\)?$/;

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
    return title === `Error: ${err.message}` && frames.every((frame) => STACK_FRAME.test(frame))
      ? err.message
      : 'has something else in the stack';
  }
}
