import { updateHolidaysSchema, type HolidayInput, type WorkCalendarDto } from '@vpm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCalendarCreate,
  buildCalendarUpdate,
  buildHolidaysUpdate,
  calendarScope,
  carryEffectiveChoice,
  defaultEffectiveChoice,
  draftFromHours,
  earliestEffectiveLocal,
  expireKeep,
  formatYmd,
  isKeepExpired,
  mergeHolidays,
  mergeHoursDraft,
  resolveEffectiveFrom,
  scopeKey,
  type HolidayRow,
  type HoursDraft,
} from './calendar-form';

const FIXED_NOW = new Date('2026-12-23T10:00:00+07:00');

function makeCalendar(overrides: Partial<WorkCalendarDto> = {}): WorkCalendarDto {
  return {
    id: 41,
    customer_id: 22,
    station_id: null,
    weekday_start: '08:30',
    weekday_end: '18:00',
    saturday_start: '08:30',
    saturday_end: '12:00',
    sunday_start: null,
    sunday_end: null,
    timezone: '+07:00',
    version: 3,
    effective_from: '2026-12-01T08:00:00+07:00',
    holidays: [
      {
        id: 100,
        calendar_id: 41,
        date: '2027-01-01',
        name: 'Tết Dương lịch',
        created_at: '2026-12-01T08:00:00+07:00',
        updated_at: '2026-12-01T08:00:00+07:00',
      },
    ],
    can_edit: true,
    created_at: '2026-12-01T08:00:00+07:00',
    updated_at: '2026-12-01T08:00:00+07:00',
    ...overrides,
  };
}

describe('pages/sla/calendar-form (11-F7 to 11-F10)', () => {
  it('11-F7: defaultEffectiveChoice and resolveEffectiveFrom enforce pending-base and sub-minute rules', () => {
    const activeBase = makeCalendar({ effective_from: '2026-12-01T08:00:00+07:00' });
    const pendingBase = makeCalendar({ effective_from: '2027-01-10T08:00:30+07:00' });
    const pendingZeroSec = makeCalendar({ effective_from: '2027-01-10T08:00:00+07:00' });

    expect(defaultEffectiveChoice(null, FIXED_NOW)).toStrictEqual({ mode: 'now' });
    expect(defaultEffectiveChoice(activeBase, FIXED_NOW)).toStrictEqual({ mode: 'now' });
    expect(defaultEffectiveChoice(pendingBase, FIXED_NOW)).toStrictEqual({ mode: 'keep' });

    // Create / active base
    expect(resolveEffectiveFrom({ mode: 'now' }, null, FIXED_NOW)).toStrictEqual({
      ok: true,
      value: undefined,
    });
    expect(resolveEffectiveFrom({ mode: 'now' }, activeBase, FIXED_NOW)).toStrictEqual({
      ok: true,
      value: undefined,
    });
    expect(
      resolveEffectiveFrom({ mode: 'at', local: '2027-01-05T09:30' }, null, FIXED_NOW),
    ).toStrictEqual({
      ok: true,
      value: '2027-01-05T09:30:00+07:00',
    });

    // Pending base with odd seconds (08:00:30)
    expect(resolveEffectiveFrom({ mode: 'keep' }, pendingBase, FIXED_NOW)).toStrictEqual({
      ok: true,
      value: '2027-01-10T08:00:30+07:00',
    });

    // 'now' on pending base must fail even if UI hides the option
    const nowOnPending = resolveEffectiveFrom({ mode: 'now' }, pendingBase, FIXED_NOW);
    expect(nowOnPending.ok).toBe(false);

    // 'at' same minute (08:00:00 < 08:00:30) must be rejected
    const sameMinute = resolveEffectiveFrom(
      { mode: 'at', local: '2027-01-10T08:00' },
      pendingBase,
      FIXED_NOW,
    );
    expect(sameMinute.ok).toBe(false);

    // 'at' earlier than base must be rejected
    const earlier = resolveEffectiveFrom(
      { mode: 'at', local: '2026-12-24T08:00' },
      pendingBase,
      FIXED_NOW,
    );
    expect(earlier.ok).toBe(false);

    // 'at' next minute (08:01:00 > 08:00:30) allowed
    expect(
      resolveEffectiveFrom({ mode: 'at', local: '2027-01-10T08:01' }, pendingBase, FIXED_NOW),
    ).toStrictEqual({
      ok: true,
      value: '2027-01-10T08:01:00+07:00',
    });

    // 'at' equal to base with zero seconds allowed
    expect(
      resolveEffectiveFrom({ mode: 'at', local: '2027-01-10T08:00' }, pendingZeroSec, FIXED_NOW),
    ).toStrictEqual({
      ok: true,
      value: '2027-01-10T08:00:00+07:00',
    });

    // Scope helpers
    expect(calendarScope({ customer_id: 2, station_id: 5 })).toBe('CUSTOMER_STATION');
    expect(calendarScope({ customer_id: 2, station_id: null })).toBe('CUSTOMER');
    expect(calendarScope({ customer_id: null, station_id: 5 })).toBe('STATION');
    expect(calendarScope({ customer_id: null, station_id: null })).toBe('DEFAULT');
    expect(scopeKey({ customer_id: 2, station_id: null })).toBe('2:-');
    expect(scopeKey({ customer_id: null, station_id: null })).toBe('-:-');
  });

  it('11-F8: buildCalendarCreate, buildCalendarUpdate, and mergeHoursDraft handle keys, day-off nulls, keep, validation, changed, and merge', () => {
    const hoursWithLeftover: HoursDraft = {
      weekday_start: '08:30',
      weekday_end: '18:00',
      saturdayOff: true,
      saturday_start: '09:00',
      saturday_end: '12:00',
      sundayOff: true,
      sunday_start: '08:00',
      sunday_end: '11:00',
    };

    // Create: no timezone, no holidays; always has customer_id and station_id; off days send null pair
    const created = buildCalendarCreate(
      { scope: 'STATION', customer_id: 99, station_id: 7 },
      hoursWithLeftover,
      { mode: 'now' },
      FIXED_NOW,
    );
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.changed).toBe(true);
      expect(Object.hasOwn(created.input, 'timezone')).toBe(false);
      expect(Object.hasOwn(created.input, 'holidays')).toBe(false);
      expect(Object.hasOwn(created.input, 'effective_from')).toBe(false);
      expect(Object.hasOwn(created.input, 'customer_id')).toBe(true);
      expect(Object.hasOwn(created.input, 'station_id')).toBe(true);
      expect(created.input.customer_id).toBeNull();
      expect(created.input.station_id).toBe(7);
      expect(created.input.saturday_start).toBeNull();
      expect(created.input.saturday_end).toBeNull();
      expect(created.input.sunday_start).toBeNull();
      expect(created.input.sunday_end).toBeNull();
    }

    // Update with pending base and 'keep': no holidays/customer_id/station_id/timezone; keeps exact effective_from
    const pendingBase = makeCalendar({ effective_from: '2027-02-01T08:00:30+07:00', version: 5 });
    const updatedKeep = buildCalendarUpdate(
      { ...draftFromHours(pendingBase), weekday_end: '17:30' },
      pendingBase,
      { mode: 'keep' },
      FIXED_NOW,
    );
    expect(updatedKeep.ok).toBe(true);
    if (updatedKeep.ok) {
      expect(updatedKeep.changed).toBe(true);
      expect(Object.hasOwn(updatedKeep.input, 'holidays')).toBe(false);
      expect(Object.hasOwn(updatedKeep.input, 'customer_id')).toBe(false);
      expect(Object.hasOwn(updatedKeep.input, 'station_id')).toBe(false);
      expect(Object.hasOwn(updatedKeep.input, 'timezone')).toBe(false);
      expect(updatedKeep.input.base_version).toBe(5);
      expect(updatedKeep.input.effective_from).toBe('2027-02-01T08:00:30+07:00');
    }

    // changed: only effective_from changed -> true; nothing changed -> false
    const activeBase = makeCalendar();
    const onlyEffective = buildCalendarUpdate(
      draftFromHours(activeBase),
      activeBase,
      { mode: 'at', local: '2027-01-15T00:00' },
      FIXED_NOW,
    );
    expect(onlyEffective.ok).toBe(true);
    if (onlyEffective.ok) {
      expect(onlyEffective.changed).toBe(true);
    }

    const noChange = buildCalendarUpdate(
      draftFromHours(activeBase),
      activeBase,
      { mode: 'now' },
      FIXED_NOW,
    );
    expect(noChange.ok).toBe(true);
    if (noChange.ok) {
      expect(noChange.changed).toBe(false);
    }

    // Validation: end <= start and half-filled pair
    const badHours = buildCalendarUpdate(
      {
        weekday_start: '18:00',
        weekday_end: '18:00',
        saturdayOff: false,
        saturday_start: '08:30',
        saturday_end: '',
        sundayOff: false,
        sunday_start: '12:00',
        sunday_end: '11:00',
      },
      activeBase,
      { mode: 'now' },
      FIXED_NOW,
    );
    expect(badHours.ok).toBe(false);
    if (!badHours.ok) {
      expect(badHours.errors['weekday_end']).toBeTruthy();
      expect(badHours.errors['saturday_end']).toBeTruthy();
      expect(badHours.errors['sunday_end']).toBeTruthy();
    }

    // mergeHoursDraft: I changed Saturday, other changed weekday -> both kept, 0 conflicts
    const oldHours = draftFromHours(activeBase);
    const mineHours: HoursDraft = { ...oldHours, saturdayOff: true };
    const newHours: HoursDraft = { ...oldHours, weekday_start: '08:00', weekday_end: '17:30' };
    const merged = mergeHoursDraft(mineHours, oldHours, newHours);
    expect(merged.conflicts).toHaveLength(0);
    expect(merged.merged.weekday_start).toBe('08:00');
    expect(merged.merged.weekday_end).toBe('17:30');
    expect(merged.merged.saturdayOff).toBe(true);
  });

  it('11-F9: buildHolidaysUpdate validates all rows, duplicates on later row, calendar dates, empty list, and 500/501 cap', () => {
    const base = makeCalendar({ id: 77, version: 4 });

    // Valid rows produce only { date, name } and pass updateHolidaysSchema
    const valid = buildHolidaysUpdate(
      [{ key: 'r1', date: '2027-04-30', name: '  Giải phóng miền Nam  ' }],
      base,
      { mode: 'now' },
      FIXED_NOW,
    );
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.changed).toBe(true);
      expect(valid.input.calendar_id).toBe(77);
      expect(valid.input.base_version).toBe(4);
      expect(valid.input.holidays).toStrictEqual([
        { date: '2027-04-30', name: 'Giải phóng miền Nam' },
      ]);
      expect(updateHolidaysSchema.safeParse(valid.input).success).toBe(true);
    }

    // Deleting all rows sends holidays: []
    const cleared = buildHolidaysUpdate([], base, { mode: 'now' }, FIXED_NOW);
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(cleared.changed).toBe(true);
      expect(Object.hasOwn(cleared.input, 'holidays')).toBe(true);
      expect(cleared.input.holidays).toStrictEqual([]);
    }

    // Duplicate date reported on LATER row; invalid Feb 31 blocked; row 0 bad date & row 2 empty name both reported
    const badRows: HolidayRow[] = [
      { key: 'a', date: '2027-02-31', name: 'Ngày không tồn tại' },
      { key: 'b', date: '2027-01-01', name: 'Lễ 1' },
      { key: 'c', date: '2027-05-01', name: '   ' },
      { key: 'd', date: '2027-01-01', name: 'Trùng ngày' },
    ];
    const badRes = buildHolidaysUpdate(badRows, base, { mode: 'now' }, FIXED_NOW);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.errors['holidays.0.date']).toBeTruthy();
      expect(badRes.errors['holidays.2.name']).toBeTruthy();
      expect(badRes.errors['holidays.1.date']).toBeUndefined();
      expect(badRes.errors['holidays.3.date']).toBeTruthy();
    }

    // 500 rows allowed, 501 rows rejected
    const makeRows = (count: number): HolidayRow[] =>
      Array.from({ length: count }, (_, idx) => {
        const dt = new Date(Date.UTC(2027, 0, 1 + idx));
        const y = dt.getUTCFullYear();
        const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const d = String(dt.getUTCDate()).padStart(2, '0');
        return { key: `k-${idx}`, date: `${y}-${m}-${d}`, name: `Lễ ${idx + 1}` };
      });

    const ok500 = buildHolidaysUpdate(makeRows(500), base, { mode: 'now' }, FIXED_NOW);
    expect(ok500.ok).toBe(true);
    const bad501 = buildHolidaysUpdate(makeRows(501), base, { mode: 'now' }, FIXED_NOW);
    expect(bad501.ok).toBe(false);
    if (!bad501.ok) {
      expect(bad501.errors['holidays']).toBeTruthy();
    }
  });

  it('11-F10: mergeHolidays merges non-overlapping edits and flags exact per-date conflicts without duplicates', () => {
    const oldBase: HolidayInput[] = [
      { date: '2027-01-01', name: 'Tết' },
      { date: '2027-04-30', name: 'Lễ Y cũ' },
      { date: '2027-05-01', name: 'Lễ Z' },
    ];

    // (1) I added X (02-01), renamed Y (04-30), deleted Z (05-01); other added W (09-02) -> X, Y new, W, no Z, 0 conflicts
    const mine1: HolidayRow[] = [
      { key: '1', date: '2027-01-01', name: 'Tết' },
      { key: '2', date: '2027-02-01', name: 'Lễ X' },
      { key: '3', date: '2027-04-30', name: 'Lễ Y mới' },
    ];
    const new1: HolidayInput[] = [...oldBase, { date: '2027-09-02', name: 'Lễ W' }];
    const r1 = mergeHolidays(mine1, oldBase, new1);
    expect(r1.conflicts).toHaveLength(0);
    expect(r1.merged.map((r) => ({ date: r.date, name: r.name }))).toStrictEqual([
      { date: '2027-01-01', name: 'Tết' },
      { date: '2027-02-01', name: 'Lễ X' },
      { date: '2027-04-30', name: 'Lễ Y mới' },
      { date: '2027-09-02', name: 'Lễ W' },
    ]);

    // (2) I deleted X (01-01), other renamed X -> 1 conflict on 2027-01-01
    const mine2: HolidayRow[] = [
      { key: '2', date: '2027-04-30', name: 'Lễ Y cũ' },
      { key: '3', date: '2027-05-01', name: 'Lễ Z' },
    ];
    const new2: HolidayInput[] = [
      { date: '2027-01-01', name: 'Tết Dương lịch' },
      { date: '2027-04-30', name: 'Lễ Y cũ' },
      { date: '2027-05-01', name: 'Lễ Z' },
    ];
    const r2 = mergeHolidays(mine2, oldBase, new2);
    expect(r2.conflicts).toStrictEqual([
      { path: '2027-01-01', mine: null, theirs: 'Tết Dương lịch' },
    ]);
    expect(new Set(r2.merged.map((r) => r.date)).size).toBe(r2.merged.length);

    // (3) Both added 2027-03-08 with different names -> 1 conflict on 2027-03-08, no duplicate dates
    const mine3: HolidayRow[] = [
      ...oldBase.map((h, i) => ({ key: `m-${i}`, ...h })),
      { key: 'm-new', date: '2027-03-08', name: 'Tên của tôi' },
    ];
    const new3: HolidayInput[] = [...oldBase, { date: '2027-03-08', name: 'Tên người khác' }];
    const r3 = mergeHolidays(mine3, oldBase, new3);
    expect(r3.conflicts).toStrictEqual([
      { path: '2027-03-08', mine: 'Tên của tôi', theirs: 'Tên người khác' },
    ]);
    expect(new Set(r3.merged.map((r) => r.date)).size).toBe(r3.merged.length);

    // (4) I moved X (05-01) to Y (05-02), other just added Y (05-02) with different name -> 1 conflict on 2027-05-02, no duplicate
    const mine4: HolidayRow[] = [
      { key: '1', date: '2027-01-01', name: 'Tết' },
      { key: '2', date: '2027-04-30', name: 'Lễ Y cũ' },
      { key: '3', date: '2027-05-02', name: 'Lễ Z chuyển ngày' },
    ];
    const new4: HolidayInput[] = [
      ...oldBase,
      { date: '2027-05-02', name: 'Lễ mới của người khác' },
    ];
    const r4 = mergeHolidays(mine4, oldBase, new4);
    expect(r4.conflicts).toStrictEqual([
      { path: '2027-05-02', mine: 'Lễ Z chuyển ngày', theirs: 'Lễ mới của người khác' },
    ]);
    expect(r4.merged.some((r) => r.date === '2027-05-01')).toBe(false);
    expect(new Set(r4.merged.map((r) => r.date)).size).toBe(r4.merged.length);

    // (5) R-14: I moved 2027-01-01 (with key h-2027-01-01) to 2027-01-02 while other renamed 2027-01-01 -> unique row keys
    const mine5: HolidayRow[] = [
      { key: 'h-2027-01-01', date: '2027-01-02', name: 'Tết' },
      { key: 'h-2027-04-30', date: '2027-04-30', name: 'Lễ Y cũ' },
      { key: 'h-2027-05-01', date: '2027-05-01', name: 'Lễ Z' },
    ];
    const new5: HolidayInput[] = [
      { date: '2027-01-01', name: 'Tết Dương lịch mới' },
      { date: '2027-04-30', name: 'Lễ Y cũ' },
      { date: '2027-05-01', name: 'Lễ Z' },
    ];
    const r5 = mergeHolidays(mine5, oldBase, new5);
    expect(r5.conflicts).toStrictEqual([
      { path: '2027-01-01', mine: null, theirs: 'Tết Dương lịch mới' },
    ]);
    expect(new Set(r5.merged.map((r) => r.date)).size).toBe(r5.merged.length);
    expect(new Set(r5.merged.map((r) => r.key)).size).toBe(r5.merged.length);
  });

  it('11-11.6: carryEffectiveChoice giữ lựa chọn còn dùng được, đưa lựa chọn hỏng về mặc định của bản mới', () => {
    const active = makeCalendar({ effective_from: '2026-12-10T08:00:00+07:00' });
    const pending = makeCalendar({ effective_from: '2027-02-01T08:00:00+07:00' });
    const atEarlier = { mode: 'at', local: '2027-01-15T08:00' } as const;
    const atLater = { mode: 'at', local: '2027-03-01T08:00' } as const;
    const carry = (choice: Parameters<typeof carryEffectiveChoice>[0], latest: typeof active) =>
      carryEffectiveChoice(choice, active, latest, FIXED_NOW);

    expect(carry({ mode: 'now' }, active)).toStrictEqual({ choice: { mode: 'now' }, reset: false });
    expect(carry({ mode: 'now' }, pending)).toStrictEqual({
      choice: { mode: 'keep' },
      reset: true,
    });
    expect(carry(atEarlier, active)).toStrictEqual({ choice: atEarlier, reset: false });
    expect(carry(atEarlier, pending)).toStrictEqual({ choice: { mode: 'keep' }, reset: true });
    expect(carry(atLater, pending)).toStrictEqual({ choice: atLater, reset: false });
  });

  it('R-02: "giữ" chỉ còn giữ khi bản mới hẹn đúng mốc cũ theo timestamp, khác mốc hoặc đã hiệu lực thì báo', () => {
    const oldBase = makeCalendar({ effective_from: '2027-02-01T08:00:30+07:00' });
    const keep = { mode: 'keep' } as const;
    const carry = (effective_from: string) =>
      carryEffectiveChoice(keep, oldBase, makeCalendar({ effective_from }), FIXED_NOW);

    expect(carry('2027-02-01T01:00:30.000Z')).toStrictEqual({ choice: keep, reset: false });
    expect(carry('2027-03-01T08:00:30+07:00')).toStrictEqual({ choice: keep, reset: true });
    expect(carry('2027-01-20T08:00:30+07:00')).toStrictEqual({ choice: keep, reset: true });
    expect(carry('2027-02-01T08:00:31+07:00')).toStrictEqual({ choice: keep, reset: true });
    expect(carry('2026-12-10T08:00:00+07:00')).toStrictEqual({
      choice: { mode: 'now' },
      reset: true,
    });
  });

  it('R-02: "giữ" mà mốc chung của hai bản đã qua thì về áp dụng ngay và báo', () => {
    const base = makeCalendar({ effective_from: '2026-12-20T08:00:30+07:00' });
    const latest = makeCalendar({ effective_from: '2026-12-20T01:00:30.000Z', version: 4 });
    expect(carryEffectiveChoice({ mode: 'keep' }, base, latest, FIXED_NOW)).toStrictEqual({
      choice: { mode: 'now' },
      reset: true,
    });
  });

  it('R-12: expireKeep chỉ đổi lựa chọn thời điểm đã hết hạn, giữ phần nháp khác', () => {
    const base = makeCalendar({ effective_from: '2026-12-20T08:00:30+07:00' });
    const draft = { base, choice: { mode: 'keep' }, choiceReset: false, note: 'sửa thêm' } as const;
    expect(expireKeep(draft, FIXED_NOW)).toStrictEqual({
      base,
      choice: { mode: 'now' },
      choiceReset: true,
      note: 'sửa thêm',
    });
    const chosen = { ...draft, choice: { mode: 'at', local: '2027-01-15T08:00' } } as const;
    expect(expireKeep(chosen, FIXED_NOW)).toBe(chosen);
    expect(expireKeep(draft, new Date('2026-12-20T08:00:29+07:00'))).toBe(draft);
  });

  it('R-02: isKeepExpired chỉ đúng khi đang giữ mà bản gốc đã tới mốc', () => {
    const base = makeCalendar({ effective_from: '2027-02-01T08:00:30+07:00' });
    const at = (iso: string) => new Date(iso);
    expect(isKeepExpired({ mode: 'keep' }, base, at('2027-02-01T08:00:29+07:00'))).toBe(false);
    expect(isKeepExpired({ mode: 'keep' }, base, at('2027-02-01T08:00:30+07:00'))).toBe(true);
    expect(isKeepExpired({ mode: 'now' }, base, at('2027-02-01T08:00:30+07:00'))).toBe(false);
    expect(isKeepExpired({ mode: 'keep' }, null, FIXED_NOW)).toBe(true);
  });

  it('11-9: phút sớm nhất theo +07:00, làm tròn lên khi có giây lẻ; ngày thuần không qua múi giờ', () => {
    const at = (effective_from: string) => earliestEffectiveLocal(makeCalendar({ effective_from }));
    expect(at('2027-01-10T08:00:00+07:00')).toBe('2027-01-10T08:00');
    expect(at('2027-01-10T08:00:30+07:00')).toBe('2027-01-10T08:01');
    expect(at('2026-12-31T17:30:00Z')).toBe('2027-01-01T00:30');
    expect(formatYmd('2027-01-01')).toBe('01/01/2027');
  });
});

describe('pages/sla/calendar-form trên máy ở múi giờ New York', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('11-9: thời điểm nhập là giờ +07:00, gửi đúng chuỗi +07:00, không theo múi giờ của máy', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(new Date('2027-01-15T08:00').toISOString()).toBe('2027-01-15T13:00:00.000Z');
    const base = makeCalendar();
    const built = buildCalendarUpdate(
      draftFromHours(base),
      base,
      { mode: 'at', local: '2027-01-15T08:00' },
      FIXED_NOW,
    );
    expect(built.ok && built.input.effective_from).toBe('2027-01-15T08:00:00+07:00');
  });
});
