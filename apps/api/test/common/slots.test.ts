import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import { Slots, SlotsBusyError, type SlotLimits } from '../../src/common/slots.js';

/** A key for each call, unless the test is about one that calls several times. */
const LIMITS: SlotLimits = { running: 2, waiting: 4, perKey: 3, waitMs: 1_000 };

describe('Slots', () => {
  let slots: Slots<string>;
  let started: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    slots = new Slots(LIMITS);
    started = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** Lets everything run that does not wait for a job or for the clock. */
  const settle = () => vi.advanceTimersByTimeAsync(0);
  /** A job that runs until the test ends it; `outcome` is undefined until then. */
  const call = async (name: string, key = name) => {
    const { promise, resolve, reject } = createDeferred<void>();
    const job = {
      outcome: undefined as string | undefined,
      end: () => (resolve(), settle()),
      fail: () => (reject(new Error('the job failed')), settle()),
    };
    void slots
      .run(key, async () => {
        started.push(name);
        await promise;
        return `${name} ended`;
      })
      .then(
        (result) => (job.outcome = result),
        (err: unknown) =>
          (job.outcome = err instanceof SlotsBusyError ? 'busy' : (err as Error).message),
      );
    await settle();
    return job;
  };

  it('runs two at a time, the others in the order they came', async () => {
    const a = await call('a');
    const b = await call('b');
    await call('c');
    await call('d');
    expect(started).toEqual(['a', 'b']);
    await b.end();
    expect(b.outcome).toBe('b ended');
    expect(started).toEqual(['a', 'b', 'c']);
    await call('e');
    await a.end();
    expect(started).toEqual(['a', 'b', 'c', 'd']);
  });

  it('a new call cannot take the place of the next one, at whatever moment it comes', async () => {
    for (let ticks = 0; ticks < 20; ticks += 1) {
      slots = new Slots(LIMITS);
      started = [];
      const a = await call('a');
      await call('b');
      await call('next');
      const ended = a.end();
      for (let tick = 0; tick < ticks; tick += 1) {
        await Promise.resolve();
      }
      const late = call('late');
      await ended;
      await late;
      expect(started).toEqual(['a', 'b', 'next']);
    }
  });

  it('a job that fails gives its place to the next one', async () => {
    const a = await call('a');
    const b = await call('b');
    const c = await call('c');
    const d = await call('d');
    await a.fail();
    expect(a.outcome).toBe('the job failed');
    expect(started).toEqual(['a', 'b', 'c']);
    await b.fail();
    expect(started).toEqual(['a', 'b', 'c', 'd']);

    await c.end();
    await d.fail();
    for (const name of ['e', 'f', 'g']) {
      await call(name);
    }
    expect(started).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('gives up after the longest wait, and leaves the queue', async () => {
    const a = await call('a');
    const b = await call('b');
    const late = await call('late');
    await vi.advanceTimersByTimeAsync(500);
    const next = await call('next');
    await vi.advanceTimersByTimeAsync(499);
    expect(late.outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect([late.outcome, next.outcome]).toEqual(['busy', undefined]);

    await a.end();
    expect(started).toEqual(['a', 'b', 'next']);
    // The end of the wait that `next` no longer has must not take another one out of the queue.
    const last = await call('last');
    await vi.advanceTimersByTimeAsync(999);
    await b.end();
    expect(started).toEqual(['a', 'b', 'next', 'last']);
    // Only the wait has a limit, not the job.
    await vi.advanceTimersByTimeAsync(5_000);
    expect([next.outcome, last.outcome]).toEqual([undefined, undefined]);
    await next.end();
    await last.end();
    expect([b.outcome, next.outcome, last.outcome]).toEqual([
      'b ended',
      'next ended',
      'last ended',
    ]);
  });

  it('gives no place to a call that waited too long while its timer could not run', async () => {
    // The time goes on without the timers, as when something blocks the event loop.
    let now = 5_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);

    const a = await call('a');
    const b = await call('b');
    const late = [await call('late 1', 'late'), await call('late 2', 'late')];
    now += 1;
    const next = await call('next');
    const last = await call('last');
    now += 999;
    await a.end();
    expect(late.map(({ outcome }) => outcome)).toEqual(['busy', 'busy']);
    expect(started).toEqual(['a', 'b', 'next']);
    await b.end();
    expect(started).toEqual(['a', 'b', 'next', 'last']);
    await next.end();
    await last.end();

    // Both places are free again, and nothing of the refused caller is left.
    started = [];
    for (const name of ['1', '2', '3']) {
      expect((await call(name, 'late')).outcome).toBeUndefined();
    }
    expect((await call('4', 'late')).outcome).toBe('busy');
    expect(started).toEqual(['1', '2']);
  });

  it('refuses at once when the queue is full, until someone leaves it', async () => {
    const a = await call('a');
    await call('b');
    for (const name of ['c', 'd', 'e', 'f']) {
      expect((await call(name)).outcome).toBeUndefined();
    }
    expect((await call('g')).outcome).toBe('busy');
    await a.end();
    expect((await call('h')).outcome).toBeUndefined();
    expect((await call('i')).outcome).toBe('busy');
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await call('j')).outcome).toBeUndefined();
    expect(started).toEqual(['a', 'b', 'c']);
  });

  it('refuses the fourth call with the same key, running and waiting together', async () => {
    const x1 = await call('x1', 'x');
    const x2 = await call('x2', 'x');
    const x3 = await call('x3', 'x');
    expect((await call('x4', 'x')).outcome).toBe('busy');
    const y = await call('y1', 'y');
    expect([x3.outcome, y.outcome]).toEqual([undefined, undefined]);

    await x1.end();
    expect(started).toEqual(['x1', 'x2', 'x3']);
    const x5 = await call('x5', 'x');
    expect(x5.outcome).toBeUndefined();
    expect((await call('x6', 'x')).outcome).toBe('busy');

    await x2.fail();
    expect(started).toEqual(['x1', 'x2', 'x3', 'y1']);
    expect((await call('x7', 'x')).outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    // x5 and x7 gave up, so only x3 is left.
    for (const name of ['x8', 'x9']) {
      expect((await call(name, 'x')).outcome).toBeUndefined();
    }
    expect((await call('x10', 'x')).outcome).toBe('busy');
  });

  it('works as before after everything has ended', async () => {
    for (let round = 0; round < 3; round += 1) {
      started = [];
      const a = await call('a', 'x');
      const b = await call('b', 'x');
      const c = await call('c', 'x');
      const d = await call('d', 'y');
      expect(started).toEqual(['a', 'b']);
      await a.end();
      await b.fail();
      expect(started).toEqual(['a', 'b', 'c', 'd']);
      await c.end();
      await d.end();
      expect([c.outcome, d.outcome]).toEqual(['c ended', 'd ended']);
    }
  });
});
