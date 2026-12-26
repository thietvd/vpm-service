export interface WorkCalendar {
  weekday: readonly [string, string];
  saturday: readonly [string, string] | null;
  sunday: readonly [string, string] | null;
  holidays: readonly string[];
}

const DAY = 86_400_000;
const OFFSET = 7 * 3_600_000;
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function clockMs(hhmm: string): number {
  const m = HHMM.exec(hhmm);
  if (m === null) {
    throw new RangeError('Invalid HH:mm');
  }
  return (Number(m[1]) * 60 + Number(m[2])) * 60_000;
}

function assertCalendar(cal: WorkCalendar): void {
  for (const hours of [cal.weekday, cal.saturday, cal.sunday]) {
    if (hours !== null && clockMs(hours[1]) <= clockMs(hours[0])) {
      throw new RangeError('Closing time must be after opening time');
    }
  }
  for (const date of cal.holidays) {
    const time = /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : Number.NaN;
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) {
      throw new RangeError('Invalid holiday date');
    }
  }
}

/** Working time in [from, to), +07:00. Returns 0 when to <= from. No rounding. */
export function workingMillisBetween(cal: WorkCalendar, from: Date, to: Date): number {
  assertCalendar(cal);
  const start = from.getTime() + OFFSET;
  const end = to.getTime() + OFFSET;
  if (Number.isNaN(start) || Number.isNaN(end)) {
    throw new RangeError('Invalid date');
  }
  const holidays = new Set(cal.holidays);
  let total = 0;
  for (let day = Math.floor(start / DAY) * DAY; day < end; day += DAY) {
    const d = new Date(day);
    if (holidays.has(d.toISOString().slice(0, 10))) {
      continue;
    }
    const dow = d.getUTCDay();
    const hours = dow === 0 ? cal.sunday : dow === 6 ? cal.saturday : cal.weekday;
    if (hours === null) {
      continue;
    }
    const open = Math.max(start, day + clockMs(hours[0]));
    const close = Math.min(end, day + clockMs(hours[1]));
    total += Math.max(0, close - open);
  }
  return total;
}
