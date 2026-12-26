import { describe, expect, it } from 'vitest';
import { TERMINAL } from './email-fixtures.js';
import { errorCodeOf } from './email-log.js';

// Not in `email-fixtures.ts`: every text there is forbidden in a frame, which would hide the other rules.
const HERE = import.meta.filename;
/** Stack frames that hold mail data, each with a position at the end like a real one. */
const LEAKING_FRAMES = {
  'the id of the mail as the file': 'readEml (gm-m1:1:1)',
  'an address as the file': 'readEml (person@example.com:1:1)',
  'an address in an absolute path': 'readEml (/srv/person@example.com:1:1)',
  'SQL as the whole frame': 'select subject from email_message:1:1',
  'SQL before a real file': `select subject from email_message (${HERE}:1:1)`,
  'an INC code as the function': `INC000000000001 (${HERE}:1:1)`,
  'free text before a real file': `Some Person (${HERE}:1:1)`,
  'a text of the fixtures': `${TERMINAL} (${HERE}:1:1)`,
  'free text in an absolute path': 'readEml (/srv/Some Person:1:1)',
  'a position without a file': 'readEml (1:1)',
};

const failWith = (change: (err: Error) => void) => () => {
  const err = new Error('PROCESS_FAILED');
  change(err);
  return Promise.reject(err);
};

describe('errorCodeOf', () => {
  it('accepts the stack of a real error', async () => {
    expect(await errorCodeOf(failWith(() => {}))).toBe('PROCESS_FAILED');
  });

  it.each(Object.entries(LEAKING_FRAMES).map(([name, frame]) => ({ name, frame })))(
    'rejects a frame with $name',
    async ({ frame }) => {
      const run = failWith((err) => {
        err.stack += `\n    at ${frame}`;
      });
      expect(await errorCodeOf(run)).toBe('has something else in the stack');
    },
  );
});
