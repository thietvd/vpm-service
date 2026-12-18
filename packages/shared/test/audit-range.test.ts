import { describe, expect, it } from 'vitest';
import {
  AUDIT_DEFAULT_RANGE_DAYS,
  AUDIT_MAX_RANGE_DAYS,
  M1_AUDIT_ERROR_CODES,
  listAuditQuerySchema,
  resolveAuditDateRange,
} from '../src/index.js';

describe('M1 audit error codes & date range resolution (Part D)', () => {
  it('exports AUDIT_RANGE_INVALID in M1_AUDIT_ERROR_CODES and range constants', () => {
    expect(M1_AUDIT_ERROR_CODES).toEqual(['AUDIT_RANGE_INVALID']);
    expect(AUDIT_DEFAULT_RANGE_DAYS).toBe(30);
    expect(AUDIT_MAX_RANGE_DAYS).toBe(366);
  });

  it('defaults to 30 calendar days in +07:00 (today - 29d 00:00 to end of today exclusive) when neither bound is provided', () => {
    // 2026-12-18 10:30:00+07:00
    const now = new Date('2026-12-18T03:30:00.000Z');
    const res = resolveAuditDateRange({}, now);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 2026-12-18 - 29 days = 2026-11-19 00:00:00+07:00 = 2026-11-18T17:00:00.000Z
    expect(res.range.from.toISOString()).toBe('2026-11-18T17:00:00.000Z');
    // End of 2026-12-18+07:00 exclusive = 2026-12-19 00:00:00+07:00 = 2026-12-18T17:00:00.000Z
    expect(res.range.to.toISOString()).toBe('2026-12-18T17:00:00.000Z');
    expect(res.range.toExclusive).toBe(true);
    expect(res.range.calendarDays).toBe(30);
  });

  it('computes default 30-day window accurately on both sides of +07:00 midnight', () => {
    // 2026-12-18 23:59:59+07:00 (still 2026-12-18 in VN, 16:59:59Z)
    const beforeMidnight = resolveAuditDateRange({}, new Date('2026-12-18T16:59:59.000Z'));
    expect(beforeMidnight.ok).toBe(true);
    if (beforeMidnight.ok) {
      expect(beforeMidnight.range.from.toISOString()).toBe('2026-11-18T17:00:00.000Z');
      expect(beforeMidnight.range.to.toISOString()).toBe('2026-12-18T17:00:00.000Z');
      expect(beforeMidnight.range.toExclusive).toBe(true);
      expect(beforeMidnight.range.calendarDays).toBe(30);
    }

    // 2026-12-19 00:00:00+07:00 (already 2026-12-19 in VN, 17:00:00Z on Dec 18 UTC)
    const atMidnight = resolveAuditDateRange({}, new Date('2026-12-18T17:00:00.000Z'));
    expect(atMidnight.ok).toBe(true);
    if (atMidnight.ok) {
      expect(atMidnight.range.from.toISOString()).toBe('2026-11-19T17:00:00.000Z');
      expect(atMidnight.range.to.toISOString()).toBe('2026-12-19T17:00:00.000Z');
      expect(atMidnight.range.toExclusive).toBe(true);
      expect(atMidnight.range.calendarDays).toBe(30);
    }
  });

  it('fills default upper bound when only from is provided (date-only and ISO)', () => {
    const fixedNow = new Date('2026-06-01T00:00:00.000Z');

    // Date-only from: 2026-12-01 -> day 30 is 2026-12-30, exclusive < 2026-12-31 00:00+07:00
    const dateOnly = resolveAuditDateRange({ from: '2026-12-01' }, fixedNow);
    expect(dateOnly.ok).toBe(true);
    if (dateOnly.ok) {
      expect(dateOnly.range.from.toISOString()).toBe('2026-11-30T17:00:00.000Z');
      expect(dateOnly.range.to.toISOString()).toBe('2026-12-30T17:00:00.000Z');
      expect(dateOnly.range.toExclusive).toBe(true);
      expect(dateOnly.range.calendarDays).toBe(30);
    }

    // ISO from: 2026-12-12T08:30:00+07:00 -> keeps exact from, day 30 is 2027-01-10, exclusive < 2027-01-11 00:00+07:00
    const iso = resolveAuditDateRange({ from: '2026-12-12T08:30:00+07:00' }, fixedNow);
    expect(iso.ok).toBe(true);
    if (iso.ok) {
      expect(iso.range.from.toISOString()).toBe('2026-12-12T01:30:00.000Z');
      expect(iso.range.to.toISOString()).toBe('2027-01-10T17:00:00.000Z');
      expect(iso.range.toExclusive).toBe(true);
      expect(iso.range.calendarDays).toBe(30);
    }

    // ISO from right across +07:00 midnight: 2026-12-01T17:00:00Z = 2026-12-02 00:00+07:00 -> day 30 is 2026-12-31
    const isoMidnight = resolveAuditDateRange({ from: '2026-12-01T17:00:00Z' }, fixedNow);
    expect(isoMidnight.ok).toBe(true);
    if (isoMidnight.ok) {
      expect(isoMidnight.range.from.toISOString()).toBe('2026-12-01T17:00:00.000Z');
      expect(isoMidnight.range.to.toISOString()).toBe('2026-12-31T17:00:00.000Z');
      expect(isoMidnight.range.toExclusive).toBe(true);
      expect(isoMidnight.range.calendarDays).toBe(30);
    }
  });

  it('fills default lower bound when only to is provided (date-only and ISO)', () => {
    const fixedNow = new Date('2026-06-01T00:00:00.000Z');

    // Date-only to: 2026-12-30 -> from = 2026-12-01 00:00+07:00, to exclusive < 2026-12-31 00:00+07:00
    const dateOnly = resolveAuditDateRange({ to: '2026-12-30' }, fixedNow);
    expect(dateOnly.ok).toBe(true);
    if (dateOnly.ok) {
      expect(dateOnly.range.from.toISOString()).toBe('2026-11-30T17:00:00.000Z');
      expect(dateOnly.range.to.toISOString()).toBe('2026-12-30T17:00:00.000Z');
      expect(dateOnly.range.toExclusive).toBe(true);
      expect(dateOnly.range.calendarDays).toBe(30);
    }

    // ISO to: 2026-12-30T15:00:00+07:00 -> from = 2026-12-01 00:00+07:00, to inclusive = exact timestamp
    const iso = resolveAuditDateRange({ to: '2026-12-30T15:00:00+07:00' }, fixedNow);
    expect(iso.ok).toBe(true);
    if (iso.ok) {
      expect(iso.range.from.toISOString()).toBe('2026-11-30T17:00:00.000Z');
      expect(iso.range.to.toISOString()).toBe('2026-12-30T08:00:00.000Z');
      expect(iso.range.toExclusive).toBe(false);
      expect(iso.range.calendarDays).toBe(30);
    }

    // ISO to across +07:00 midnight: 2026-12-30T17:00:00Z = 2026-12-31 00:00+07:00 -> from = 2026-12-02 00:00+07:00
    const isoMidnight = resolveAuditDateRange({ to: '2026-12-30T17:00:00Z' }, fixedNow);
    expect(isoMidnight.ok).toBe(true);
    if (isoMidnight.ok) {
      expect(isoMidnight.range.from.toISOString()).toBe('2026-12-01T17:00:00.000Z');
      expect(isoMidnight.range.to.toISOString()).toBe('2026-12-30T17:00:00.000Z');
      expect(isoMidnight.range.toExclusive).toBe(false);
      expect(isoMidnight.range.calendarDays).toBe(30);
    }
  });

  it('allows exactly 366 calendar days in +07:00 and rejects 367 calendar days with AUDIT_RANGE_INVALID', () => {
    // Non-leap year: 2026-01-01 .. 2027-01-01 = 366 days inclusive
    const exact366 = resolveAuditDateRange({ from: '2026-01-01', to: '2027-01-01' });
    expect(exact366.ok).toBe(true);
    if (exact366.ok) {
      expect(exact366.range.calendarDays).toBe(366);
      expect(exact366.range.toExclusive).toBe(true);
    }

    // Leap year: 2024-01-01 .. 2024-12-31 = 366 days inclusive
    const leap366 = resolveAuditDateRange({ from: '2024-01-01', to: '2024-12-31' });
    expect(leap366.ok).toBe(true);
    if (leap366.ok) {
      expect(leap366.range.calendarDays).toBe(366);
    }

    // 367 days inclusive -> rejected
    const over367 = resolveAuditDateRange({ from: '2026-01-01', to: '2027-01-02' });
    expect(over367).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'EXCEEDS_MAX_DAYS',
    });

    const leap367 = resolveAuditDateRange({ from: '2024-01-01', to: '2025-01-01' });
    expect(leap367).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'EXCEEDS_MAX_DAYS',
    });

    // +07:00 midnight boundary: 366 UTC days but 367 VN calendar days -> rejected
    const vnOver367 = resolveAuditDateRange({
      from: '2026-01-01T16:59:59Z', // 2026-01-01 23:59:59+07:00
      to: '2027-01-01T17:00:00Z', // 2027-01-02 00:00:00+07:00
    });
    expect(vnOver367).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'EXCEEDS_MAX_DAYS',
    });

    // +07:00 midnight boundary: 367 UTC days but 366 VN calendar days -> accepted
    const vnExact366 = resolveAuditDateRange({
      from: '2026-01-01T17:00:00Z', // 2026-01-02 00:00:00+07:00
      to: '2027-01-02T16:59:59Z', // 2027-01-02 23:59:59+07:00
    });
    expect(vnExact366.ok).toBe(true);
    if (vnExact366.ok) {
      expect(vnExact366.range.calendarDays).toBe(366);
      expect(vnExact366.range.toExclusive).toBe(false);
    }
  });

  it('rejects inverted ranges (from > to) across date-only and ISO combinations', () => {
    const invertedDateOnly = resolveAuditDateRange({ from: '2026-12-13', to: '2026-12-12' });
    expect(invertedDateOnly).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'INVERTED',
    });

    const invertedSameDayIso = resolveAuditDateRange({
      from: '2026-12-12T10:00:00+07:00',
      to: '2026-12-12T09:59:59+07:00',
    });
    expect(invertedSameDayIso).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'INVERTED',
    });

    const invertedIsoVsDateOnlyTo = resolveAuditDateRange({
      from: '2026-12-13T00:00:00+07:00',
      to: '2026-12-12',
    });
    expect(invertedIsoVsDateOnlyTo).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'INVERTED',
    });

    const invertedDateOnlyFromVsIsoTo = resolveAuditDateRange({
      from: '2026-12-12',
      to: '2026-12-11T23:59:59.999+07:00',
    });
    expect(invertedDateOnlyFromVsIsoTo).toEqual({
      ok: false,
      code: 'AUDIT_RANGE_INVALID',
      field: 'to',
      reason: 'INVERTED',
    });

    // Equal timestamps are valid
    const equalIso = resolveAuditDateRange({
      from: '2026-12-12T10:00:00+07:00',
      to: '2026-12-12T03:00:00Z',
    });
    expect(equalIso.ok).toBe(true);
    if (equalIso.ok) {
      expect(equalIso.range.calendarDays).toBe(1);
    }

    // ISO from at 23:59:59.999+07:00 with date-only to on same day is valid
    const sameDayIsoToDateOnly = resolveAuditDateRange({
      from: '2026-12-12T23:59:59.999+07:00',
      to: '2026-12-12',
    });
    expect(sameDayIsoToDateOnly.ok).toBe(true);
  });

  it('keeps syntax/calendar validation in listAuditQuerySchema (400 VALIDATION_FAILED)', () => {
    expect(() => listAuditQuerySchema.parse({ from: '2026-02-30' })).toThrow();
    expect(() => listAuditQuerySchema.parse({ to: 'not-a-date' })).toThrow();
    expect(() => listAuditQuerySchema.parse({ from: '2026-12-12T25:00:00Z' })).toThrow();
    expect(() => listAuditQuerySchema.parse({ from: '2026-12-12T10:00:00' })).toThrow();
    expect(() => listAuditQuerySchema.parse({ page_size: '201' })).toThrow();
  });
});
