import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import type { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import {
  MailSourceError,
  type MailOutcome,
  type MailSource,
  type MailSourceErrorCode,
  type SourceMail,
} from '../../src/modules/m5-tickets/email/mail-source.js';
import type { MailSourceStateService } from '../../src/modules/m5-tickets/email/mail-source-state.service.js';
import {
  MailSweepService,
  nextDelayMs,
} from '../../src/modules/m5-tickets/email/mail-sweep.service.js';
import { unexpectedLogLines } from '../helpers/email-log.js';

// The clock is fake here and the state is in memory: a fake clock would block PGlite. What reaches
// the database is in `mail-source-state.service.test.ts`.

const START = Date.UTC(2026, 11, 28, 1);
const LEAK = 'SECRET_MARKER box@example.com';
/** The real one: Node reports an unhandled rejection only after a real turn of the event loop. */
const { setImmediate: realSetImmediate } = globalThis;

type Next = () => Promise<IteratorResult<SourceMail>>;
type Outcome = Exclude<MailOutcome, 'THAT_BAI'>;

const seconds = () => (Date.now() - START) / 1_000;
const flush = () => vi.advanceTimersByTimeAsync(0);
const never = () => new Promise<never>(() => undefined);

const mailNamed = (sourceId: string): SourceMail => ({
  sourceId,
  threadId: null,
  receivedAt: new Date(START),
  headerBlock: Buffer.alloc(0),
  fetchRaw: () => Promise.reject(new Error('not used')),
});
const mail =
  (sourceId: string): Next =>
  () =>
    Promise.resolve({ done: false, value: mailNamed(sourceId) });
const fails =
  (error: Error): Next =>
  () =>
    Promise.reject(error);
const mails = (...ids: string[]) => ids.map(mail);

interface Options {
  /** One entry for each scan: what `next()` does, call by call. After the last one it is done. */
  scans?: Next[][];
  ingest?: (sourceId: string) => Promise<Outcome>;
  settle?: (sourceId: string) => Promise<void>;
  onReturn?: () => Promise<IteratorResult<SourceMail>>;
  /** Runs before each write of the state. */
  onWrite?: (write: string) => Promise<void>;
}

function setUp({ scans = [], ingest, settle, onReturn, onWrite }: Options = {}) {
  const seen = {
    lists: 0,
    returns: 0,
    ingested: [] as string[],
    settled: [] as string[],
    /** `started 0`: the write and its second. */
    writes: [] as string[],
  };
  const source: MailSource = {
    list: () => {
      const steps = [...(scans[seen.lists] ?? [])];
      seen.lists += 1;
      return {
        [Symbol.asyncIterator]: () => ({
          next: () => steps.shift()?.() ?? Promise.resolve({ done: true, value: undefined }),
          return: () => {
            seen.returns += 1;
            return onReturn?.() ?? Promise.resolve({ done: true, value: undefined });
          },
        }),
      };
    },
    settle: async ({ sourceId }, outcome) => {
      seen.settled.push(`${sourceId} ${outcome}`);
      await settle?.(sourceId);
    },
  };
  const write = async (what: string) => {
    seen.writes.push(`${what} ${seconds()}`);
    await onWrite?.(what);
  };
  const state: Pick<MailSourceStateService, 'markStarted' | 'markSuccess' | 'markFailure'> = {
    markStarted: () => write('started'),
    markSuccess: () => write('success'),
    markFailure: (_source: string, code: MailSourceErrorCode) => write(code),
  };
  const ingestService = {
    ingest: async ({ sourceId }: SourceMail) => {
      seen.ingested.push(sourceId);
      return { outcome: (await ingest?.(sourceId)) ?? 'DA_LUU', emailId: 1 };
    },
  };
  const sweep = new MailSweepService(
    { name: 'test-box', source },
    ingestService as unknown as EmailIngestService,
    state as MailSourceStateService,
  );
  return { seen, sweep };
}

/** Tells whether the promise has settled, without waiting for it. */
function watch(promise: Promise<unknown>) {
  const watched = { done: false };
  promise.then(
    () => {
      watched.done = true;
    },
    () => undefined,
  );
  return watched;
}

describe('MailSweepService', () => {
  let logged: string;
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: START });
    process.on('unhandledRejection', onUnhandled);
    logged = '';
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        logged += String(chunk);
        return true;
      });
    }
  });

  afterEach(async () => {
    await new Promise((resolve) => realSetImmediate(resolve));
    process.off('unhandledRejection', onUnhandled);
    vi.restoreAllMocks();
    vi.useRealTimers();
    expectSafe(unhandled.splice(0).length === 0, 'there must be no unhandled rejection');
    expectSafe(unexpectedLogLines(logged) === 0, 'the log may hold only counts and codes');
    expectSafe(!logged.includes('SECRET_MARKER'), 'the log must not hold the original error');
  });

  it('counts the mails, reports each outcome and logs one line; a scan without mail logs nothing', async () => {
    const { seen, sweep } = setUp({
      scans: [mails('a', 'b'), []],
      ingest: (id) => Promise.resolve(id === 'a' ? 'DA_LUU' : 'DA_CO'),
    });
    expect(await sweep.sweepOnce()).toEqual({ seen: 2, saved: 1, failed: 0, error: null });
    expect(seen.settled).toEqual(['a DA_LUU', 'b DA_CO']);
    expect(seen.writes).toEqual(['started 0', 'success 0']);
    const line = 'Mail sweep done (source=test-box, seen=2, saved=1, failed=0, error=NONE)';
    expectSafe(
      logged.includes(line) && logged.split('\n').length === 2,
      'the scan must log one line',
    );
    logged = '';
    expect(await sweep.sweepOnce()).toEqual({ seen: 0, saved: 0, failed: 0, error: null });
    expectSafe(logged === '', 'a scan without mail must not log');
    // The source has ended by itself, so it must not be closed again.
    expect(seen.returns).toBe(0);
  });

  it('a source without `settle` works', async () => {
    const { sweep } = setUp();
    const source: MailSource = {
      async *list() {
        yield await Promise.resolve(mailNamed('a'));
      },
    };
    Object.assign(sweep, { mailbox: { name: 'test-box', source } });
    expect(await sweep.sweepOnce()).toEqual({ seen: 1, saved: 1, failed: 0, error: null });
  });

  it.each([
    ['its own code', new MailSourceError('MAILBOX_AUTH_FAILED'), 'MAILBOX_AUTH_FAILED'],
    ['any other error', new Error(LEAK), 'MAILBOX_LIST_FAILED'],
  ])('the source fails with %s, in each way that it can', async (_name, error, code) => {
    const { seen, sweep } = setUp({ scans: [[mail('a'), fails(error)]] });
    expect(await sweep.sweepOnce()).toEqual({ seen: 1, saved: 1, failed: 0, error: code });
    expect(seen.writes).toEqual(['started 0', `${code} 0`]);

    const throwNow = () => {
      throw error;
    };
    for (const list of [throwNow, () => ({ [Symbol.asyncIterator]: () => ({ next: throwNow }) })]) {
      const broken = setUp();
      Object.assign(broken.sweep, { mailbox: { name: 'test-box', source: { list } } });
      expect((await broken.sweep.sweepOnce()).error).toBe(code);
      expect(broken.seen.writes).toEqual(['started 0', `${code} 0`]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  describe('T02-04: mails that all fail', () => {
    const scanOf = (bad: string) =>
      setUp({
        scans: [mails('1', '2', '3', '4', '5')],
        ingest: (id) =>
          bad.includes(id) ? Promise.reject(new Error(LEAK)) : Promise.resolve('DA_LUU'),
      });

    it('stops after three in a row', async () => {
      const { seen, sweep } = scanOf('12345');
      const error = 'MAIL_INGEST_FAILED';
      expect(await sweep.sweepOnce()).toEqual({ seen: 3, saved: 0, failed: 3, error });
      expect(seen.ingested).toEqual(['1', '2', '3']);
      expect(seen.settled).toEqual(['1 THAT_BAI', '2 THAT_BAI', '3 THAT_BAI']);
      expect(seen.writes).toEqual(['started 0', `${error} 0`]);
      expect(seen.returns).toBe(1);
    });

    it('goes on when a mail between them is stored', async () => {
      const { seen, sweep } = scanOf('1245');
      expect((await sweep.sweepOnce()).failed).toBe(4);
      expect(seen.ingested).toEqual(['1', '2', '3', '4', '5']);
    });
  });

  it('T02-05: a failed `settle` does not stop the scan, and the first error is the one recorded', async () => {
    const { seen, sweep } = setUp({
      scans: [[...mails('a', 'b', 'c'), fails(new MailSourceError('MAILBOX_UNREACHABLE'))]],
      settle: (id) => (id === 'a' ? Promise.reject(new Error(LEAK)) : Promise.resolve()),
    });
    const error = 'MAILBOX_SETTLE_FAILED';
    expect(await sweep.sweepOnce()).toEqual({ seen: 3, saved: 3, failed: 0, error });
    expect(seen.ingested).toEqual(['a', 'b', 'c']);
    expect(seen.writes).toEqual(['started 0', `${error} 0`]);
  });

  describe('T02-06: the pause between two scans', () => {
    it('nextDelayMs', () => {
      expect([0, 1, 2, 3, 4, 5].map(nextDelayMs)).toEqual([
        60_000, 60_000, 120_000, 240_000, 300_000, 300_000,
      ]);
    });

    it('starts 60 seconds after the end of a scan of 90 seconds, never during it', async () => {
      const slow = createDeferred<Outcome>();
      const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => slow.promise });
      sweep.start();
      await vi.advanceTimersByTimeAsync(90_000);
      expect(seen.lists).toBe(1);
      slow.resolve('DA_LUU');
      await vi.advanceTimersByTimeAsync(59_999);
      expect(seen.lists).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(seen.lists).toBe(2);
      await sweep.stop();
    });

    it('waits longer after each failure, and 60 seconds again after a success', async () => {
      const down = [fails(new MailSourceError('MAILBOX_UNREACHABLE'))];
      const { seen, sweep } = setUp({ scans: [down, down, down, [], down] });
      sweep.start();
      await vi.advanceTimersByTimeAsync(540_000);
      const code = 'MAILBOX_UNREACHABLE';
      expect(seen.writes.filter((write) => !write.startsWith('started'))).toEqual([
        `${code} 0`,
        `${code} 60`,
        `${code} 180`,
        'success 420',
        `${code} 480`,
        'success 540',
      ]);
      await sweep.stop();
    });
  });

  describe('T02-07: a scan of five minutes', () => {
    const scanFor5Minutes = async (onWrite?: Options['onWrite']) => {
      const slow = createDeferred<Outcome>();
      const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => slow.promise, onWrite });
      const scan = sweep.sweepOnce();
      await vi.advanceTimersByTimeAsync(300_000);
      slow.resolve('DA_LUU');
      expect((await scan).error).toBe(null);
      expect(vi.getTimerCount()).toBe(0);
      return seen.writes;
    };
    const beats = [0, 60, 120, 180, 240, 300].map((second) => `started ${second}`);

    it('renews last_started_at every 60 seconds, and no longer', async () => {
      expect(await scanFor5Minutes()).toEqual([...beats, 'success 300']);
    });

    it('goes on when a renewal fails', async () => {
      const fail = () => (seconds() === 0 ? Promise.resolve() : Promise.reject(new Error(LEAK)));
      const writes = await scanFor5Minutes((write) =>
        write === 'started' ? fail() : Promise.resolve(),
      );
      expect(writes).toEqual([...beats, 'success 300']);
    });

    it('does not start a second renewal while one hangs: each would hold a connection', async () => {
      const writes = await scanFor5Minutes(() => (seconds() === 60 ? never() : Promise.resolve()));
      expect(writes).toEqual(['started 0', 'started 60', 'success 300']);
    });
  });

  describe('T02-08: stop', () => {
    it('between two scans: at once, and the timer is gone', async () => {
      const { seen, sweep } = setUp();
      sweep.start();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(vi.getTimerCount()).toBe(1);
      const stop = watch(sweep.stop());
      await flush();
      expect(stop.done).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(600_000);
      expect([seen.lists, seconds()]).toEqual([1, 601]);
    });

    it('while `list` waits: at once, without waiting for `return()`', async () => {
      const next = createDeferred<IteratorResult<SourceMail>>();
      const { seen, sweep } = setUp({ scans: [[() => next.promise]], onReturn: never });
      sweep.start();
      await flush();
      const stop = watch(sweep.stop());
      await flush();
      expect(stop.done).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      next.resolve({ done: false, value: mailNamed('late') });
      await vi.advanceTimersByTimeAsync(600_000);
      // A scan that was cut short is neither a success nor a failure.
      expect(seen).toEqual({
        lists: 1,
        returns: 1,
        ingested: [],
        settled: [],
        writes: ['started 0'],
      });
    });

    it('when the next mail arrives in the same moment: the mail is not taken', async () => {
      const item = {
        done: false as const,
        // Read when the mail has won. The stop then comes before the scan goes on with the mail.
        get value() {
          void Promise.resolve().then(() => sweep.stop());
          return mailNamed('late');
        },
      };
      const { seen, sweep } = setUp({ scans: [[() => Promise.resolve(item)]] });
      sweep.start();
      await flush();
      expect(vi.getTimerCount()).toBe(0);
      expect([seen.returns, seen.ingested, seen.settled]).toEqual([1, [], []]);
    });

    it.each(['ingest', 'settle'] as const)(
      'during `%s`: after this mail, and the next one is not taken',
      async (phase) => {
        const work = createDeferred<void>();
        const { seen, sweep } = setUp({
          scans: [mails('a', 'b')],
          [phase]: () => work.promise,
        });
        sweep.start();
        await vi.advanceTimersByTimeAsync(1_000);
        const stop = watch(sweep.stop());
        await vi.advanceTimersByTimeAsync(5_000);
        expect(stop.done).toBe(false);
        work.resolve();
        await flush();
        expect(stop.done).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(600_000);
        expect(seen).toEqual({
          lists: 1,
          returns: 1,
          ingested: ['a'],
          settled: ['a DA_LUU'],
          writes: ['started 0'],
        });
      },
    );

    it('a mail that takes too long: after 8 seconds, with a line in the log', async () => {
      const work = createDeferred<Outcome>();
      const { seen, sweep } = setUp({ scans: [mails('a', 'b')], ingest: () => work.promise });
      sweep.start();
      await flush();
      const stop = watch(sweep.stop());
      await vi.advanceTimersByTimeAsync(7_999);
      expect(stop.done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(stop.done).toBe(true);
      const line = 'Mail sweep still busy at shutdown (source=test-box, code=SWEEP_STOP_TIMEOUT)';
      expectSafe(logged.split(line).length === 2, 'the timeout must be logged once');
      work.resolve('DA_LUU');
      await vi.advanceTimersByTimeAsync(600_000);
      expect([seen.lists, seen.ingested]).toEqual([1, ['a']]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('before the source is opened: the source stays closed', async () => {
      const started = createDeferred<void>();
      const { seen, sweep } = setUp({ scans: [mails('a')], onWrite: () => started.promise });
      sweep.start();
      const stop = sweep.stop();
      started.resolve();
      await stop;
      expect([seen.lists, seen.writes]).toEqual([0, ['started 0']]);
    });

    it('twice: both calls end at the same time, with one line in the log', async () => {
      const { sweep } = setUp({ scans: [mails('a')], ingest: never });
      sweep.start();
      await flush();
      const first = watch(sweep.stop());
      await vi.advanceTimersByTimeAsync(4_000);
      const second = watch(sweep.stop());
      await vi.advanceTimersByTimeAsync(4_000);
      expect([first.done, second.done]).toEqual([true, true]);
      await sweep.stop();
      expectSafe(logged.split('SWEEP_STOP_TIMEOUT').length === 2, 'the timeout is logged once');
    });
  });

  it('T02-10: the state cannot be written three times: the loop goes on by itself', async () => {
    let failures = 3;
    const { seen, sweep } = setUp({
      scans: [mails('a')],
      onWrite: () => {
        failures -= 1;
        return failures >= 0 ? Promise.reject(new Error(LEAK)) : Promise.resolve();
      },
    });
    sweep.start();
    await vi.advanceTimersByTimeAsync(420_000);
    expect(seen.writes).toEqual([
      'started 0',
      'started 60',
      'started 180',
      'started 420',
      'success 420',
    ]);
    expect(seen.ingested).toEqual(['a']);
    const line =
      'Mail sweep state not saved (source=test-box, code=SWEEP_STATE_FAILED, sqlstate=UNKNOWN)';
    expectSafe(logged.split(line).length === 4, 'each failure must be logged once');
    await sweep.stop();
  });

  describe('T02-13: start', () => {
    it('twice: one loop', async () => {
      const { seen, sweep } = setUp();
      sweep.start();
      sweep.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(seen.lists).toBe(2);
      await sweep.stop();
    });

    it.each([true, false])('after stop (started before: %s): no new loop', async (wasStarted) => {
      const { seen, sweep } = setUp();
      if (wasStarted) {
        sweep.start();
        await flush();
      }
      await sweep.stop();
      const { length } = seen.writes;
      sweep.start();
      await vi.advanceTimersByTimeAsync(600_000);
      expect([length, seen.writes.length]).toEqual(wasStarted ? [2, 2] : [0, 0]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('T02-14: `list` gives one mail and then hangs: the scan ends after 2 minutes', async () => {
    const { seen, sweep } = setUp({ scans: [[mail('a'), never]] });
    const scan = sweep.sweepOnce();
    const watched = watch(scan);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(watched.done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(watched.done).toBe(true);
    const error = 'MAILBOX_LIST_FAILED';
    expect(await scan).toEqual({ seen: 1, saved: 1, failed: 0, error });
    expect(seen.writes.at(-1)).toBe(`${error} 120`);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('T02-15: `list` fails after `stop` has returned: the error is swallowed', async () => {
    const next = createDeferred<IteratorResult<SourceMail>>();
    const { seen, sweep } = setUp({ scans: [[() => next.promise]] });
    sweep.start();
    await flush();
    await sweep.stop();
    next.reject(new Error(LEAK));
    await flush();
    // `afterEach` checks that there is no unhandled rejection.
    expect(seen.writes).toEqual(['started 0']);
  });

  it('T02-16: a mail that could not be downloaded is not an error of the connection', async () => {
    const { seen, sweep } = setUp({
      scans: [mails('a', 'b')],
      ingest: (id) => Promise.resolve(id === 'a' ? 'LOI' : 'DA_LUU'),
    });
    expect(await sweep.sweepOnce()).toEqual({ seen: 2, saved: 1, failed: 1, error: null });
    expect(seen.settled).toEqual(['a LOI', 'b DA_LUU']);
    expect(seen.writes).toEqual(['started 0', 'success 0']);
  });

  it.each([
    ['fails', (late: PromiseWithResolvers<Outcome>) => late.reject(new Error(LEAK))],
    ['succeeds', (late: PromiseWithResolvers<Outcome>) => late.resolve('DA_LUU')],
  ])('T02-17: `ingest` hangs for 10 minutes, then %s: only the timeout counts', async (_n, end) => {
    const late = createDeferred<Outcome>();
    const { seen, sweep } = setUp({
      scans: [mails('a', 'b')],
      ingest: (id) => (id === 'a' ? late.promise : Promise.resolve('DA_LUU')),
    });
    const scan = sweep.sweepOnce();
    await vi.advanceTimersByTimeAsync(599_999);
    expect(seen.settled).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    const error = 'MAIL_INGEST_FAILED';
    const expected = { seen: 2, saved: 1, failed: 1, error };
    expect(seen.settled).toEqual(['a THAT_BAI', 'b DA_LUU']);
    const result = await scan;
    expect(result).toEqual(expected);
    const { length } = seen.writes;
    end(late);
    await flush();
    expect(result).toEqual(expected);
    expect(seen.settled).toEqual(['a THAT_BAI', 'b DA_LUU']);
    expect([seen.writes.length, seen.writes.at(-1)]).toEqual([length, `${error} 600`]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('T02-18: `settle` hangs: the next mail is stored after 2 minutes', async () => {
    const { seen, sweep } = setUp({
      scans: [mails('a', 'b')],
      settle: (id) => (id === 'a' ? never() : Promise.resolve()),
    });
    const scan = sweep.sweepOnce();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(seen.ingested).toEqual(['a']);
    await vi.advanceTimersByTimeAsync(1);
    const error = 'MAILBOX_SETTLE_FAILED';
    expect(seen.settled).toEqual(['a DA_LUU', 'b DA_LUU']);
    expect(await scan).toEqual({ seen: 2, saved: 2, failed: 0, error });
    expect(seen.writes.at(-1)).toBe(`${error} 120`);
  });

  describe('T02-19: the source is closed once', () => {
    const rejects = () => Promise.reject(new Error(LEAK));
    const throws = () => {
      throw new Error(LEAK);
    };

    it.each([
      ['works', undefined],
      ['rejects', rejects],
      ['throws', throws],
    ])('`list` hangs, `return()` %s', async (_name, onReturn) => {
      const stopped = setUp({ scans: [[never]], onReturn });
      stopped.sweep.start();
      await flush();
      await stopped.sweep.stop();
      expect([stopped.seen.returns, stopped.seen.writes]).toEqual([1, ['started 0']]);

      const timedOut = setUp({ scans: [[never]], onReturn });
      const scan = timedOut.sweep.sweepOnce();
      await vi.advanceTimersByTimeAsync(120_000);
      expect((await scan).error).toBe('MAILBOX_LIST_FAILED');
      expect(timedOut.seen.returns).toBe(1);
    });
  });
});
