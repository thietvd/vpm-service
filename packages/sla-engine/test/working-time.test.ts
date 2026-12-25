import { expect, it } from 'vitest';
import { workingMillisBetween as w, type WorkCalendar } from '../src/index.js';

const cal: WorkCalendar = {
  weekday: ['08:30', '18:00'],
  saturday: ['08:30', '12:00'],
  sunday: null,
  holidays: ['2027-01-01'],
};

const t = (s: string) => new Date(`${s}+07:00`);

const coreCases: ReadonlyArray<readonly [string, string, string, number]> = [
  ['T06-01 same day', '2026-12-21T09:00:00', '2026-12-21T09:15:00', 15],
  ['T06-02 overnight', '2026-12-21T17:50:00', '2026-12-22T08:35:00', 15],
  ['T06-03 across Sunday', '2026-12-26T11:50:00', '2026-12-28T08:40:00', 20],
  ['T06-04 across holiday', '2026-12-31T17:55:00', '2027-01-02T08:40:00', 15],
];

it.each<readonly [string, string, string, number]>([
  ...coreCases,
  ['T06-05 Sunday full day', '2026-12-27T00:00:00', '2026-12-28T00:00:00', 0],
  ['before opening', '2026-12-21T06:00:00', '2026-12-21T08:30:00', 0],
  ['T06-06 full week', '2026-12-21T00:00:00', '2026-12-28T00:00:00', 5 * 570 + 210],
  ['T06-07 reversed range', '2026-12-21T09:15:00', '2026-12-21T09:00:00', 0],
])('%s (%s -> %s)', (_label, a, b, min) => {
  expect(w(cal, t(a), t(b))).toBe(min * 60_000);
});

it('T06-08 returns exact milliseconds without rounding (30s and sub-second)', () => {
  expect(w(cal, t('2026-12-21T09:00:00'), t('2026-12-21T09:00:30'))).toBe(30_000);
  expect(w(cal, t('2026-12-21T09:00:00.123'), t('2026-12-21T09:00:00.456'))).toBe(333);
});

it('counts working time on Sunday when Sunday has working hours', () => {
  const sundayWorkingCal: WorkCalendar = {
    ...cal,
    sunday: ['08:00', '12:00'],
  };
  expect(w(sundayWorkingCal, t('2026-12-27T09:00:00'), t('2026-12-27T09:15:00'))).toBe(900_000);
});

it.each(['UTC', 'America/New_York'])('T06-09 produces same results under TZ=%s', (tz) => {
  const prevTz = process.env.TZ;
  process.env.TZ = tz;
  try {
    for (const [, a, b, min] of coreCases) {
      expect(w(cal, t(a), t(b))).toBe(min * 60_000);
    }
  } finally {
    if (prevTz === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = prevTz;
    }
  }
});

it.each<[string, Partial<WorkCalendar>]>([
  ['bad hour', { weekday: ['99:99', '18:00'] }],
  ['unused bad hour', { sunday: ['8:00', '12:00'] }],
  ['closing before opening', { saturday: ['12:00', '08:30'] }],
  ['bad holiday', { holidays: ['2027-02-30'] }],
])('T06-14 rejects %s even when no time passes', (_n, o) => {
  const at = t('2026-12-27T00:00:00');
  expect(() => w({ ...cal, ...o }, at, at)).toThrow(RangeError);
});

it('T06-14 rejects an invalid date', () => {
  expect(() => w(cal, new Date(Number.NaN), t('2026-12-21T09:00:00'))).toThrow(RangeError);
  expect(() => w(cal, t('2026-12-21T09:00:00'), new Date(Number.NaN))).toThrow(RangeError);
});
