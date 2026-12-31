import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { workingMillisBetween, type WorkCalendar } from '../src/index.js';

const SEED = 20270101;
const NUM_RUNS = 500;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const OFFSET_MS = 7 * 3_600_000;
const T0 = Date.parse('2027-01-10T00:00:00+07:00');

function hhmm(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function dateOf(dayIndex: number): string {
  return new Date(T0 + dayIndex * DAY_MS + OFFSET_MS).toISOString().slice(0, 10);
}

function parseMinutes(clock: string): number {
  const [h, m] = clock.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function dayHours(cal: WorkCalendar, d: number): readonly [number, number] | null {
  if (cal.holidays.includes(dateOf(d))) {
    return null;
  }
  const dow = new Date(T0 + d * DAY_MS + OFFSET_MS).getUTCDay();
  const hours = dow === 0 ? cal.sunday : dow === 6 ? cal.saturday : cal.weekday;
  if (hours === null) {
    return null;
  }
  return [parseMinutes(hours[0]), parseMinutes(hours[1])];
}

const HOURS = fc
  .tuple(fc.integer({ min: 0, max: 1439 }), fc.integer({ min: 0, max: 1439 }))
  .filter(([open, close]) => open < close)
  .map(([open, close]): readonly [string, string] => [hhmm(open), hhmm(close)]);

const CALENDAR: fc.Arbitrary<WorkCalendar> = fc.record({
  weekday: HOURS,
  saturday: fc.option(HOURS),
  sunday: fc.option(HOURS),
  holidays: fc.uniqueArray(fc.integer({ min: 0, max: 22 }).map(dateOf), { maxLength: 5 }),
});

function stampFor(cal: WorkCalendar): fc.Arbitrary<number> {
  return fc.oneof(
    fc.integer({ min: T0, max: T0 + 21 * DAY_MS - 1 }),
    fc.tuple(fc.integer({ min: 0, max: 20 }), fc.boolean()).map(([d, atClose]) => {
      const h = dayHours(cal, d);
      if (h === null) {
        return T0 + d * DAY_MS;
      }
      return T0 + d * DAY_MS + (atClose ? h[1] : h[0]) * MINUTE_MS;
    }),
  );
}

const GEN_T07_01 = CALENDAR.chain((cal) =>
  fc.tuple(fc.constant(cal), stampFor(cal), stampFor(cal), stampFor(cal)).map(([c, t1, t2, t3]) => {
    const [a, b, end] = [t1, t2, t3].sort((x, y) => x - y) as [number, number, number];
    return { cal: c, a, b, c: end };
  }),
);

const GEN_T07_02 = CALENDAR.chain((cal) =>
  fc
    .tuple(fc.constant(cal), stampFor(cal), stampFor(cal), fc.integer({ min: 0, max: 9 }))
    .map(([c, a, rawB, pick]) => ({
      cal: c,
      a,
      b: pick === 0 ? a : rawB,
    })),
);

const GEN_T07_03 = fc
  .tuple(CALENDAR, fc.integer({ min: 0, max: 20 }))
  .map(([cal, d]) => ({ cal, d }));

const GEN_T07_04 = fc
  .tuple(CALENDAR, fc.integer({ min: 0, max: 18 * 1440 }), fc.integer({ min: 0, max: 3 * 1440 }))
  .map(([cal, startMin, spanMin]) => ({
    cal,
    a: T0 + startMin * MINUTE_MS,
    b: T0 + (startMin + spanMin) * MINUTE_MS,
  }));

const GEN_T07_05 = CALENDAR.chain((cal) =>
  fc
    .tuple(fc.constant(cal), stampFor(cal), stampFor(cal), fc.integer({ min: 0, max: 20 }))
    .map(([c, t1, t2, d]) => ({
      cal: c,
      a: Math.min(t1, t2),
      b: Math.max(t1, t2),
      d,
    })),
);

function countByMinute(cal: WorkCalendar, aMs: number, bMs: number): number {
  const holidaySet = new Set(cal.holidays);
  let total = 0;
  let cachedDay = -1;
  let cachedHours: readonly [number, number] | null = null;

  for (let t = aMs; t < bMs; t += MINUTE_MS) {
    const relMin = Math.floor((t - T0) / MINUTE_MS);
    const d = Math.floor(relMin / 1440);
    const minuteOfDay = relMin - d * 1440;
    if (d !== cachedDay) {
      cachedDay = d;
      if (holidaySet.has(dateOf(d))) {
        cachedHours = null;
      } else {
        const dow = new Date(T0 + d * DAY_MS + OFFSET_MS).getUTCDay();
        const h = dow === 0 ? cal.sunday : dow === 6 ? cal.saturday : cal.weekday;
        cachedHours = h === null ? null : [parseMinutes(h[0]), parseMinutes(h[1])];
      }
    }
    if (cachedHours !== null && minuteOfDay >= cachedHours[0] && minuteOfDay < cachedHours[1]) {
      total += MINUTE_MS;
    }
  }
  return total;
}

describe('workingMillisBetween properties (M4)', () => {
  it('T07-01 is additive across any split point a <= b <= c', async () => {
    await fc.assert(
      fc.property(GEN_T07_01, ({ cal, a, b, c }) => {
        const total = workingMillisBetween(cal, new Date(a), new Date(c));
        const left = workingMillisBetween(cal, new Date(a), new Date(b));
        const right = workingMillisBetween(cal, new Date(b), new Date(c));
        expect(total).toBe(left + right);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-02 is bounded by [0, b - a] when a < b and 0 when b <= a', async () => {
    await fc.assert(
      fc.property(GEN_T07_02, ({ cal, a, b }) => {
        const res = workingMillisBetween(cal, new Date(a), new Date(b));
        if (a < b) {
          expect(res).toBeGreaterThanOrEqual(0);
          expect(res).toBeLessThanOrEqual(b - a);
        } else {
          expect(res).toBe(0);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-03 returns 0 on off-days and matches overnight boundary +/- 1 minute', async () => {
    await fc.assert(
      fc.property(GEN_T07_03, ({ cal, d }) => {
        const h0 = dayHours(cal, d);
        if (h0 === null) {
          expect(
            workingMillisBetween(cal, new Date(T0 + d * DAY_MS), new Date(T0 + (d + 1) * DAY_MS)),
          ).toBe(0);
          return;
        }
        const h1 = dayHours(cal, d + 1);
        if (h1 !== null) {
          const closeMs = T0 + d * DAY_MS + h0[1] * MINUTE_MS;
          const nextOpenMs = T0 + (d + 1) * DAY_MS + h1[0] * MINUTE_MS;
          expect(workingMillisBetween(cal, new Date(closeMs), new Date(nextOpenMs))).toBe(0);
          expect(
            workingMillisBetween(cal, new Date(closeMs - MINUTE_MS), new Date(nextOpenMs)),
          ).toBe(MINUTE_MS);
          expect(
            workingMillisBetween(cal, new Date(closeMs), new Date(nextOpenMs + MINUTE_MS)),
          ).toBe(MINUTE_MS);
        }
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-04 matches minute-by-minute reference count up to 3 days', async () => {
    await fc.assert(
      fc.property(GEN_T07_04, ({ cal, a, b }) => {
        expect(workingMillisBetween(cal, new Date(a), new Date(b))).toBe(countByMinute(cal, a, b));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('T07-05 adding holiday d reduces working time by exactly day d contribution', async () => {
    await fc.assert(
      fc.property(GEN_T07_05, ({ cal, a, b, d }) => {
        const holidayDate = dateOf(d);
        const withHoliday: WorkCalendar = {
          ...cal,
          holidays: cal.holidays.includes(holidayDate)
            ? cal.holidays
            : [...cal.holidays, holidayDate],
        };
        const before = workingMillisBetween(cal, new Date(a), new Date(b));
        const after = workingMillisBetween(withHoliday, new Date(a), new Date(b));
        const partStart = Math.max(a, T0 + d * DAY_MS);
        const partEnd = Math.min(b, T0 + (d + 1) * DAY_MS);
        const contribution = workingMillisBetween(cal, new Date(partStart), new Date(partEnd));

        if (partStart >= partEnd || dayHours(cal, d) === null) {
          expect(after).toBe(before);
        }
        expect(before - after).toBe(contribution);
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('generators cover all required boundary categories at least 5 times', async () => {
    const s1 = await fc.sample(GEN_T07_01, { seed: SEED, numRuns: NUM_RUNS });
    let bInWork = 0;
    let bOutWork = 0;
    let bAtOpen = 0;
    let bAtClose = 0;
    for (const { cal, b } of s1) {
      const d = Math.floor((b - T0) / DAY_MS);
      const offset = b - (T0 + d * DAY_MS);
      const h = dayHours(cal, d);
      if (h !== null && offset === h[0] * MINUTE_MS) {
        bAtOpen++;
      } else if (h !== null && offset === h[1] * MINUTE_MS) {
        bAtClose++;
      } else if (h !== null && offset > h[0] * MINUTE_MS && offset < h[1] * MINUTE_MS) {
        bInWork++;
      } else {
        bOutWork++;
      }
    }
    expect(bInWork).toBeGreaterThanOrEqual(5);
    expect(bOutWork).toBeGreaterThanOrEqual(5);
    expect(bAtOpen).toBeGreaterThanOrEqual(5);
    expect(bAtClose).toBeGreaterThanOrEqual(5);

    const s2 = await fc.sample(GEN_T07_02, { seed: SEED, numRuns: NUM_RUNS });
    let aLtB = 0;
    let bLtA = 0;
    let bEqA = 0;
    for (const { a, b } of s2) {
      if (a < b) aLtB++;
      else if (b < a) bLtA++;
      else bEqA++;
    }
    expect(aLtB).toBeGreaterThanOrEqual(5);
    expect(bLtA).toBeGreaterThanOrEqual(5);
    expect(bEqA).toBeGreaterThanOrEqual(5);

    const s3 = await fc.sample(GEN_T07_03, { seed: SEED, numRuns: NUM_RUNS });
    let bothWorking = 0;
    let holidayDay = 0;
    let weekendOff = 0;
    for (const { cal, d } of s3) {
      const isHoliday = cal.holidays.includes(dateOf(d));
      const h0 = dayHours(cal, d);
      const h1 = dayHours(cal, d + 1);
      if (h0 !== null && h1 !== null) bothWorking++;
      if (isHoliday) holidayDay++;
      if (!isHoliday && h0 === null) weekendOff++;
    }
    expect(bothWorking).toBeGreaterThanOrEqual(5);
    expect(holidayDay).toBeGreaterThanOrEqual(5);
    expect(weekendOff).toBeGreaterThanOrEqual(5);

    const s4 = await fc.sample(GEN_T07_04, { seed: SEED, numRuns: NUM_RUNS });
    let crossesMidnight = 0;
    let crossesHoliday = 0;
    let crossesSaturday = 0;
    let crossesSunday = 0;
    let crossesBothWeekend = 0;
    for (const { cal, a, b } of s4) {
      if (a >= b) continue;
      const startDay = Math.floor((a - T0) / DAY_MS);
      const endDay = Math.floor((b - 1 - T0) / DAY_MS);
      if (endDay > startDay) crossesMidnight++;
      let hasHoliday = false;
      let hasSat = false;
      let hasSun = false;
      for (let d = startDay; d <= endDay; d++) {
        if (cal.holidays.includes(dateOf(d))) hasHoliday = true;
        const dow = new Date(T0 + d * DAY_MS + OFFSET_MS).getUTCDay();
        if (dow === 6) hasSat = true;
        if (dow === 0) hasSun = true;
      }
      if (hasHoliday) crossesHoliday++;
      if (hasSat) crossesSaturday++;
      if (hasSun) crossesSunday++;
      if (hasSat && hasSun) crossesBothWeekend++;
    }
    expect(crossesMidnight).toBeGreaterThanOrEqual(5);
    expect(crossesHoliday).toBeGreaterThanOrEqual(5);
    expect(crossesSaturday).toBeGreaterThanOrEqual(5);
    expect(crossesSunday).toBeGreaterThanOrEqual(5);
    expect(crossesBothWeekend).toBeGreaterThanOrEqual(5);

    const s5 = await fc.sample(GEN_T07_05, { seed: SEED, numRuns: NUM_RUNS });
    let dOutside = 0;
    let dReduces = 0;
    for (const { cal, a, b, d } of s5) {
      const dayStart = T0 + d * DAY_MS;
      const dayEnd = T0 + (d + 1) * DAY_MS;
      if (dayEnd <= a || dayStart >= b) {
        dOutside++;
      } else {
        const h = dayHours(cal, d);
        if (h !== null) {
          const openMs = Math.max(a, dayStart + h[0] * MINUTE_MS);
          const closeMs = Math.min(b, dayStart + h[1] * MINUTE_MS);
          if (closeMs > openMs) dReduces++;
        }
      }
    }
    expect(dOutside).toBeGreaterThanOrEqual(5);
    expect(dReduces).toBeGreaterThanOrEqual(5);
  });
});
