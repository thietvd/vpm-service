import 'reflect-metadata';
import { inspect } from 'node:util';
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
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';

// The clock is fake here and the state is in memory: a fake clock would block PGlite. What reaches
// the database is in `mail-source-state.service.test.ts`.

const START = Date.UTC(2026, 11, 28, 1);
const NAME = 'test-box';
/** What an error of a mailbox may hold. Only for the cases of T02-12, which never print it. */
const LEAKS = ['box@example.com', 'imap.example.com', 'PASSWORD_MARKER', 'SUBJECT_MARKER'];
/** The real one: Node reports an unhandled rejection only after a real turn of the event loop. */
const { setImmediate: realSetImmediate } = globalThis;

type Next = () => Promise<IteratorResult<SourceMail>>;
type Outcome = Exclude<MailOutcome, 'THAT_BAI'>;

const seconds = (time = Date.now()) => (time - START) / 1_000;
const flush = () => vi.advanceTimersByTimeAsync(0);
const never = () => new Promise<never>(() => undefined);
/** Holds nothing to protect, so a test that fails may print it. */
const failure = () => new Error('test failure');
const rejects = () => Promise.reject(failure());
const throws = () => {
  throw failure();
};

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
  /** `DA_LUU` when it gives nothing. */
  ingest?: (sourceId: string) => Promise<Outcome | undefined>;
  settle?: (sourceId: string) => Promise<void>;
  onReturn?: () => Promise<IteratorResult<SourceMail>>;
  /** Runs during each write of the state. */
  onWrite?: (write: string) => Promise<void>;
  /** Replaces the whole source. */
  source?: MailSource;
  /** Gives the name each time that the service reads it. */
  name?: () => unknown;
}

function setUp({ scans = [], ingest, settle, onReturn, onWrite, ...mailbox }: Options = {}) {
  const { name = () => NAME } = mailbox;
  const seen = {
    lists: 0,
    returns: 0,
    ingested: [] as string[],
    settled: [] as string[],
    /** `started 0`: the write and the second that it was given. */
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
  const write = async (what: string, to: string, now: Date) => {
    seen.writes.push(to === NAME ? `${what} ${seconds(now.getTime())}` : 'wrong source');
    await onWrite?.(what);
  };
  const state: Pick<MailSourceStateService, 'markStarted' | 'markSuccess' | 'markFailure'> = {
    markStarted: (to, now) => write('started', to, now),
    markSuccess: (to, now) => write('success', to, now),
    markFailure: (to: string, code: MailSourceErrorCode, now) => write(code, to, now),
  };
  const ingestService = {
    ingest: async ({ sourceId }: SourceMail) => {
      seen.ingested.push(sourceId);
      return { outcome: (await ingest?.(sourceId)) ?? 'DA_LUU', emailId: 1 };
    },
  };
  const sweep = new MailSweepService(
    {
      source: mailbox.source ?? source,
      get name() {
        return name() as string;
      },
    },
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

const EMPTY = { seen: 0, saved: 0, failed: 0, error: null };
const TIMEOUT_LINE = 'Mail sweep still busy at shutdown (source=test-box, code=SWEEP_STOP_TIMEOUT)';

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
    expectSafe(!LEAKS.some((leak) => logged.includes(leak)), 'the log must not hold the error');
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
    expect(await sweep.sweepOnce()).toEqual(EMPTY);
    expectSafe(logged === '', 'a scan without mail must not log');
    // The source has ended by itself, so it must not be closed again.
    expect(seen.returns).toBe(0);
  });

  it('a source without `settle` works', async () => {
    const { sweep } = setUp({
      source: {
        async *list() {
          yield await Promise.resolve(mailNamed('a'));
        },
      },
    });
    expect(await sweep.sweepOnce()).toEqual({ seen: 1, saved: 1, failed: 0, error: null });
  });

  it.each([
    ['its own code', new MailSourceError('MAILBOX_AUTH_FAILED'), 'MAILBOX_AUTH_FAILED'],
    ['any other error', failure(), 'MAILBOX_LIST_FAILED'],
  ])('the source fails with %s, in each way that it can', async (_name, error, code) => {
    const { seen, sweep } = setUp({ scans: [[mail('a'), fails(error)]] });
    expect(await sweep.sweepOnce()).toEqual({ seen: 1, saved: 1, failed: 0, error: code });
    expect(seen.writes).toEqual(['started 0', `${code} 0`]);

    const throwNow = () => {
      throw error;
    };
    const unreadable = {
      done: false as const,
      get value(): SourceMail {
        throw error;
      },
    };
    for (const list of [
      throwNow,
      () => ({ [Symbol.asyncIterator]: () => ({ next: throwNow }) }),
      () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve(unreadable) }) }),
    ]) {
      const broken = setUp({ source: { list } });
      expect((await broken.sweep.sweepOnce()).error).toBe(code);
      expect(broken.seen.writes).toEqual(['started 0', `${code} 0`]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  describe('T02-04: mails that all fail', () => {
    const scanOf = (bad: string) =>
      setUp({
        scans: [mails('1', '2', '3', '4', '5')],
        ingest: (id) => (bad.includes(id) ? rejects() : Promise.resolve('DA_LUU')),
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
      settle: (id) => (id === 'a' ? rejects() : Promise.resolve()),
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
      const slow = createDeferred<undefined>();
      const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => slow.promise });
      sweep.start();
      await vi.advanceTimersByTimeAsync(90_000);
      expect(seen.lists).toBe(1);
      slow.resolve(undefined);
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

  describe('T02-06: one scan at a time', () => {
    it('two calls during a scan share it, and a later call opens a new one', async () => {
      const slow = createDeferred<undefined>();
      const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => slow.promise });
      const first = sweep.sweepOnce();
      expect(sweep.sweepOnce() === first).toBe(true);
      await flush();
      expect(sweep.sweepOnce() === first).toBe(true);
      slow.resolve(undefined);
      await first;
      expect([seen.lists, seen.ingested]).toEqual([1, ['a']]);
      expect(await sweep.sweepOnce()).toEqual(EMPTY);
      expect(seen.lists).toBe(2);
    });

    it.each(['the loop', 'a direct call'])(
      '%s opens the scan, and the other joins',
      async (who) => {
        const slow = createDeferred<undefined>();
        const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => slow.promise });
        const direct: Promise<unknown>[] = [];
        const steps = [() => sweep.start(), () => direct.push(sweep.sweepOnce())];
        for (const step of who === 'the loop' ? steps : steps.reverse()) {
          step();
          await flush();
        }
        expect([seen.lists, seen.ingested]).toEqual([1, ['a']]);
        slow.resolve(undefined);
        expect(await direct[0]).toEqual({ seen: 1, saved: 1, failed: 0, error: null });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(seen.lists).toBe(2);
        await sweep.stop();
      },
    );

    it('a scan whose state cannot be written does not block the next one', async () => {
      let isDown = true;
      const { seen, sweep } = setUp({
        onWrite: () => (isDown ? rejects() : Promise.resolve()),
      });
      await expect(sweep.sweepOnce()).rejects.toThrow('test failure');
      isDown = false;
      expect(await sweep.sweepOnce()).toEqual(EMPTY);
      expect(seen.writes).toEqual(['started 0', 'started 0', 'success 0']);
    });
  });

  describe('T02-07: a scan of five minutes', () => {
    const scanFor5Minutes = async (onWrite?: Options['onWrite']) => {
      const slow = createDeferred<undefined>();
      const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => slow.promise, onWrite });
      const scan = sweep.sweepOnce();
      await vi.advanceTimersByTimeAsync(300_000);
      slow.resolve(undefined);
      expect((await scan).error).toBe(null);
      expect(vi.getTimerCount()).toBe(0);
      return seen.writes;
    };
    const beats = [0, 60, 120, 180, 240, 300].map((second) => `started ${second}`);

    it('renews last_started_at every 60 seconds with the time of the renewal, and no longer', async () => {
      expect(await scanFor5Minutes()).toEqual([...beats, 'success 300']);
    });

    it('goes on when a renewal fails', async () => {
      const writes = await scanFor5Minutes((write) =>
        write === 'started' && seconds() > 0 ? rejects() : Promise.resolve(),
      );
      expect(writes).toEqual([...beats, 'success 300']);
    });

    it('does not start a second renewal while one hangs, also not in the next scan', async () => {
      const hung = createDeferred<void>();
      const { seen, sweep } = setUp({
        scans: [mails('a'), mails('b')],
        ingest: () => new Promise((resolve) => setTimeout(resolve, mailMs, undefined)),
        onWrite: () => (seconds() === 60 ? hung.promise : Promise.resolve()),
      });
      const mailMs = 150_000;
      const first = sweep.sweepOnce();
      await vi.advanceTimersByTimeAsync(mailMs);
      await first;
      const second = sweep.sweepOnce();
      await vi.advanceTimersByTimeAsync(90_000);
      // Without the renewals of the seconds 120 and 210.
      const writes = ['started 0', 'started 60', 'success 150', 'started 150'];
      expect(seen.writes).toEqual(writes);
      hung.resolve();
      await vi.advanceTimersByTimeAsync(60_000);
      await second;
      expect(seen.writes).toEqual([...writes, 'started 270', 'success 300']);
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

    it('at any moment of a scan: no mail is taken after it', async () => {
      const taken = new Set<number>();
      for (let turns = 0; turns < 100; turns += 1) {
        const { seen, sweep } = setUp({ scans: [mails('a', 'b')] });
        sweep.start();
        for (let turn = 0; turn < turns; turn += 1) {
          await Promise.resolve();
        }
        const { length } = seen.ingested;
        const stop = sweep.stop();
        await flush();
        await stop;
        expect(seen.ingested.length).toBe(length);
        expect(seen.settled.length).toBe(length);
        taken.add(length);
      }
      // The stop came before, between and after the two mails.
      expect([...taken]).toEqual([0, 1, 2]);
    });

    /** Each phase that `stop` waits for, held open by `work`. */
    const PHASES: [string, (work: () => Promise<undefined>) => Options, Partial<Seen>][] = [
      [
        'ingest',
        (work) => ({ scans: [mails('a', 'b')], ingest: work }),
        { ingested: ['a'], settled: ['a DA_LUU'], returns: 1 },
      ],
      [
        'settle',
        (work) => ({ scans: [mails('a', 'b')], settle: work }),
        { ingested: ['a'], settled: ['a DA_LUU'], returns: 1 },
      ],
      ['markStarted', (work) => ({ scans: [mails('a')], onWrite: work }), { lists: 0 }],
      [
        'markSuccess',
        (work) => ({ onWrite: (write) => (write === 'success' ? work() : Promise.resolve()) }),
        { writes: ['started 0', 'success 0'] },
      ],
      [
        'markFailure',
        (work) => ({
          scans: [[fails(failure())]],
          onWrite: (write) => (write === 'started' ? Promise.resolve() : work()),
        }),
        { returns: 1, writes: ['started 0', 'MAILBOX_LIST_FAILED 0'] },
      ],
    ];
    type Seen = ReturnType<typeof setUp>['seen'];
    const NOTHING: Seen = {
      lists: 1,
      returns: 0,
      ingested: [],
      settled: [],
      writes: ['started 0'],
    };

    describe.each(PHASES)('during `%s`', (phase, optionsOf, expected) => {
      it.each(['start', 'sweepOnce'] as const)(
        'opened by `%s`: waits for it, and nothing new begins',
        async (opened) => {
          const work = createDeferred<undefined>();
          const { seen, sweep } = setUp(optionsOf(() => work.promise));
          void sweep[opened]();
          await flush();
          const stop = watch(sweep.stop());
          await vi.advanceTimersByTimeAsync(7_999);
          expect(stop.done).toBe(false);
          work.resolve(undefined);
          await flush();
          expect(stop.done).toBe(true);
          expect(vi.getTimerCount()).toBe(0);
          await vi.advanceTimersByTimeAsync(3_600_000);
          expect(seen).toEqual({ ...NOTHING, ...expected });
          expectSafe(!logged.includes('SWEEP_STOP_TIMEOUT'), 'there was no timeout');
        },
      );

      it.each([
        ['start', 'succeeds'],
        ['start', 'fails'],
        ['sweepOnce', 'succeeds'],
        ['sweepOnce', 'fails'],
      ] as const)(
        'opened by `%s`: gives up after 8 seconds, and what then %s is ignored',
        async (opened, end) => {
          const work = createDeferred<undefined>();
          const { seen, sweep } = setUp(optionsOf(() => work.promise));
          void sweep[opened]();
          await flush();
          let timersAtEnd = -1;
          void sweep.stop().then(() => {
            timersAtEnd = vi.getTimerCount();
          });
          await vi.advanceTimersByTimeAsync(7_999);
          expect(timersAtEnd).toBe(-1);
          await vi.advanceTimersByTimeAsync(1);
          expect(timersAtEnd).toBe(0);
          expectSafe(logged.split(TIMEOUT_LINE).length === 2, 'the timeout must be logged once');

          const before = structuredClone(seen);
          const { length } = logged;
          // The hung call of `ingest` has not reached `settle`.
          const settled = phase === 'ingest' ? { settled: [] } : {};
          expect(before).toEqual({ ...NOTHING, ...expected, ...settled });
          if (end === 'succeeds') {
            work.resolve(undefined);
          } else {
            work.reject(failure());
          }
          await vi.advanceTimersByTimeAsync(3_600_000);
          expect(seen).toEqual(before);
          expect(vi.getTimerCount()).toBe(0);
          expectSafe(logged.length === length, 'nothing may be logged after the timeout');
        },
      );
    });

    it.each([
      ['ingest', { seen: 1, saved: 0, failed: 0, error: null }],
      ['settle', { seen: 1, saved: 1, failed: 0, error: null }],
    ])(
      'a mail that was given up during `%s` does not count as a failure',
      async (phase, result) => {
        const { sweep } = setUp({ scans: [mails('a')], [phase]: never });
        const scan = sweep.sweepOnce();
        await flush();
        void sweep.stop();
        await vi.advanceTimersByTimeAsync(8_000);
        expect(await scan).toEqual(result);
        expectSafe(!logged.includes('Mail sweep done'), 'the scan was not done');
      },
    );

    describe('another timer ends in the same moment as the 8 seconds, and runs first', () => {
      const ingestMs = 100_000;
      const slowIngest = () =>
        new Promise<undefined>((resolve) => setTimeout(resolve, ingestMs, undefined));

      it.each<[string, number, Options, saved: number]>([
        ['the renewal', 52, { ingest: never }, 0],
        ['the result of `ingest`', 92, { ingest: slowIngest }, 0],
        ['the limit of `settle`', 112, { settle: never }, 1],
        ['the limit of `ingest`', 592, { ingest: never }, 0],
      ])('%s: nothing new begins', async (_name, second, options, saved) => {
        const { seen, sweep } = setUp({ scans: [mails('a', 'b')], ...options });
        const scan = sweep.sweepOnce();
        await vi.advanceTimersByTimeAsync(second * 1_000);
        const before = structuredClone(seen);
        let timersAtEnd = -1;
        void sweep.stop().then(() => {
          timersAtEnd = vi.getTimerCount();
        });
        await vi.advanceTimersByTimeAsync(7_999);
        expect(timersAtEnd).toBe(-1);
        await vi.advanceTimersByTimeAsync(1);
        expect([timersAtEnd, vi.getTimerCount()]).toEqual([0, 0]);
        expect(await scan).toEqual({ seen: 1, saved, failed: 0, error: null });
        await vi.advanceTimersByTimeAsync(3_600_000);
        expect(seen).toEqual({ ...before, returns: 1 });
        expectSafe(
          logged.includes(TIMEOUT_LINE) && logged.split('\n').length === 2,
          'the timeout must be the only line in the log',
        );
      });

      it('`ingest` ends 1 ms before it: the source is still told', async () => {
        const work = createDeferred<undefined>();
        const { seen, sweep } = setUp({ scans: [mails('a', 'b')], ingest: () => work.promise });
        const scan = sweep.sweepOnce();
        await vi.advanceTimersByTimeAsync(592_000);
        const stop = watch(sweep.stop());
        await vi.advanceTimersByTimeAsync(7_999);
        work.resolve(undefined);
        await flush();
        expect(stop.done).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
        expect(await scan).toEqual({ seen: 1, saved: 1, failed: 0, error: null });
        expect([seen.ingested, seen.settled]).toEqual([['a'], ['a DA_LUU']]);
        expectSafe(!logged.includes('SWEEP_STOP_TIMEOUT'), 'there was no timeout');
      });
    });

    it.each(['succeeds', 'fails'])(
      'a hung renewal does not hold it, and when that %s later there is no warning',
      async (end) => {
        const [work, renewal] = [createDeferred<undefined>(), createDeferred<void>()];
        const { sweep } = setUp({
          scans: [mails('a')],
          ingest: () => work.promise,
          onWrite: () => (seconds() === 60 ? renewal.promise : Promise.resolve()),
        });
        const scan = sweep.sweepOnce();
        await vi.advanceTimersByTimeAsync(70_000);
        const stop = watch(sweep.stop());
        work.resolve(undefined);
        await flush();
        expect(stop.done).toBe(true);
        expect((await scan).saved).toBe(1);
        const { length } = logged;
        await vi.advanceTimersByTimeAsync(8_000);
        if (end === 'succeeds') {
          renewal.resolve();
        } else {
          renewal.reject(failure());
        }
        await flush();
        expectSafe(logged.length === length, 'nothing may be logged after a clean stop');
      },
    );

    it('before the source is opened: the source stays closed', async () => {
      const started = createDeferred<void>();
      const { seen, sweep } = setUp({ scans: [mails('a')], onWrite: () => started.promise });
      sweep.start();
      const stop = sweep.stop();
      started.resolve();
      await stop;
      expect([seen.lists, seen.writes]).toEqual([0, ['started 0']]);
    });

    it('twice: the same promise, with one line in the log', async () => {
      const { sweep } = setUp({ scans: [mails('a')], ingest: never });
      sweep.start();
      await flush();
      const first = sweep.stop();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(sweep.stop() === first).toBe(true);
      const watched = watch(first);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(watched.done).toBe(true);
      expect(sweep.stop() === first).toBe(true);
      expectSafe(logged.split(TIMEOUT_LINE).length === 2, 'the timeout is logged once');
    });

    it.each(['during the scan', 'after it'])(
      '`sweepOnce` once `stop` was called, %s: an empty result, and nothing is written',
      async (when) => {
        const work = createDeferred<undefined>();
        const { seen, sweep } = setUp({ scans: [mails('a')], ingest: () => work.promise });
        const running = sweep.sweepOnce();
        await flush();
        const stop = sweep.stop();
        if (when === 'after it') {
          work.resolve(undefined);
          await stop;
        }
        const before = structuredClone(seen);
        expect(await sweep.sweepOnce()).toEqual(EMPTY);
        expect(seen).toEqual(before);
        work.resolve(undefined);
        expect((await running).saved).toBe(1);
        await stop;
      },
    );
  });

  it('T02-10: the state cannot be written three times: the loop goes on by itself', async () => {
    let failures = 3;
    const { seen, sweep } = setUp({
      scans: [mails('a')],
      onWrite: () => {
        failures -= 1;
        return failures >= 0 ? rejects() : Promise.resolve();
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

  describe('T02-12: nothing of the mailbox or of the original error gets out', () => {
    const leaking = () =>
      Object.assign(new Error(LEAKS.join(' '), { cause: new Error(LEAKS.join(' ')) }), {
        code: LEAKS[1],
      });
    const isClean = (value: unknown) => !LEAKS.some((leak) => inspect(value).includes(leak));

    it('each kind of line in the log, the result and the state hold only codes', async () => {
      // The three lines, in the order of the scans: a list, a write of the state, a stop.
      const { seen, sweep } = setUp({
        scans: [[fails(leaking())], mails('a'), mails('b')],
        ingest: (id) => (id === 'a' ? Promise.reject(leaking()) : never()),
        settle: () => Promise.reject(leaking()),
        onWrite: (write) =>
          write === 'MAIL_INGEST_FAILED' ? Promise.reject(leaking()) : Promise.resolve(),
      });
      sweep.start();
      await vi.advanceTimersByTimeAsync(180_000);
      const stop = watch(sweep.stop());
      await vi.advanceTimersByTimeAsync(8_000);
      expectSafe(stop.done && isClean(seen), 'the state must hold only codes');
      expectSafe(
        ['error=MAILBOX_LIST_FAILED)', 'code=SWEEP_STATE_FAILED', TIMEOUT_LINE].every((text) =>
          logged.includes(text),
        ),
        'each kind of line must be there',
      );
      expectSafe(!/\[email\]|MARKER|example/.test(logged), 'the log must hold only codes');
    });

    it('a code that is not in the list becomes MAILBOX_LIST_FAILED', async () => {
      const error = Object.assign(new MailSourceError('MAILBOX_AUTH_FAILED'), { code: LEAKS[1] });
      const { seen, sweep } = setUp({ scans: [[fails(error)]] });
      const result = await awaitSensitiveDb('sweepOnce', sweep.sweepOnce());
      expectSafe(
        result.error === 'MAILBOX_LIST_FAILED' &&
          seen.writes.join() === 'started 0,MAILBOX_LIST_FAILED 0',
        'only a code of the list may be used',
      );
      expectSafe(logged.includes('error=MAILBOX_LIST_FAILED)'), 'only a code may be logged');
    });

    it('a name that is not a key is refused at once, with a fixed code', () => {
      // A regular expression turns the last four into the text of a valid key.
      const notText = [undefined, null, 7, ['box']];
      for (const name of [...LEAKS, '', '-box', 'Box', 'box\n', 'a'.repeat(32), ...notText]) {
        let error: unknown;
        try {
          setUp({ name: () => name });
        } catch (err) {
          error = err;
        }
        expectSafe(
          error instanceof Error && error.message === 'MAIL_SOURCE_NAME_INVALID',
          'the name must be refused',
        );
        expectSafe(
          isClean(error) && (error as Error).cause === undefined,
          'the error must not hold the name',
        );
      }
      for (const name of ['0', 'gmail-main', `a${'-'.repeat(30)}`]) {
        const { sweep } = setUp({ name: () => name });
        expectSafe(sweep instanceof MailSweepService, 'the name must be accepted');
      }
      expectSafe(logged === '', 'nothing may be logged');
    });

    it.each(['the constructor', 'the first read'])(
      'the name of the mailbox changes after %s: the log and the state keep the checked one',
      async (after) => {
        let name = NAME;
        const { seen, sweep } = setUp({
          name: () => {
            const current = name;
            name = after === 'the first read' ? LEAKS[1]! : name;
            return current;
          },
          scans: [mails('a'), mails('b')],
          ingest: (id) => (id === 'a' ? Promise.resolve('DA_LUU') : never()),
          onWrite: (write) => (write === 'success' ? rejects() : Promise.resolve()),
        });
        name = LEAKS[1]!;
        sweep.start();
        await vi.advanceTimersByTimeAsync(60_000);
        const stop = watch(sweep.stop());
        await vi.advanceTimersByTimeAsync(8_000);
        expectSafe(stop.done, 'the service must have stopped');
        expectSafe(
          seen.writes.join() === 'started 0,success 0,started 60',
          'the state must get the checked name',
        );
        expectSafe(
          logged.includes('(source=test-box, code=SWEEP_STATE_FAILED') &&
            logged.includes('(source=test-box, seen=1') &&
            logged.includes(TIMEOUT_LINE) &&
            logged.split('\n').length === 4,
          'the log must hold the checked name',
        );
      },
    );
  });

  describe('T02-13: start', () => {
    it('twice: one loop', async () => {
      const { seen, sweep } = setUp();
      sweep.start();
      sweep.start();
      await vi.advanceTimersByTimeAsync(60_000);
      // Two loops would share each scan, and each would have its own timer.
      expect([seen.lists, vi.getTimerCount()]).toEqual([2, 1]);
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
      const pause = vi.spyOn(globalThis, 'setTimeout');
      sweep.start();
      await vi.advanceTimersByTimeAsync(600_000);
      expect([length, seen.writes.length]).toEqual(wasStarted ? [2, 2] : [0, 0]);
      expect([vi.getTimerCount(), pause.mock.calls.length]).toEqual([0, 0]);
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

  describe('T02-15: `list` fails after the wait for it is over: the error is swallowed', () => {
    // `afterEach` checks that there is no unhandled rejection.
    it.each([
      ['rejects', (next: PromiseWithResolvers<unknown>) => next.reject(failure())],
      [
        'gives a mail that cannot be read',
        (next: PromiseWithResolvers<unknown>) =>
          next.resolve({
            done: false,
            get value() {
              return throws();
            },
          }),
      ],
      [
        'gives a result that cannot be read',
        (next: PromiseWithResolvers<unknown>) =>
          next.resolve({
            get done() {
              return throws();
            },
          }),
      ],
    ])('it %s', async (_name, end) => {
      const late = createDeferred<unknown>();
      const scans = [[() => late.promise as ReturnType<Next>]];
      const stopped = setUp({ scans });
      stopped.sweep.start();
      await flush();
      await stopped.sweep.stop();
      const timedOut = setUp({ scans });
      const scan = timedOut.sweep.sweepOnce();
      await vi.advanceTimersByTimeAsync(120_000);
      expect((await scan).error).toBe('MAILBOX_LIST_FAILED');

      end(late);
      await flush();
      expect(stopped.seen.writes).toEqual(['started 0']);
      const writes = ['started 0', 'started 60', 'MAILBOX_LIST_FAILED 120'];
      expect(timedOut.seen.writes).toEqual(writes);
    });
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
    ['fails', (late: PromiseWithResolvers<undefined>) => late.reject(failure())],
    ['succeeds', (late: PromiseWithResolvers<undefined>) => late.resolve(undefined)],
  ])('T02-17: `ingest` hangs for 10 minutes, then %s: only the timeout counts', async (_n, end) => {
    const late = createDeferred<undefined>();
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
