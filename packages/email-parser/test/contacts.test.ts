import { describe, expect, it } from 'vitest';
import { normalizePhone, parseContactLine, primaryContact } from '../src/contacts.js';

const NAME = 'Nguyễn Văn A01';
const EMAIL = 'a01@example.com';

describe('parseContactLine', () => {
  it.each<[string, { name?: string; phone: string | null; email?: string | null }]>([
    [`${NAME} - 0900 000 001 - ${EMAIL}`, { phone: '0900000001' }],
    [`${NAME} - 090.000.0001 - ${EMAIL}`, { phone: '0900000001' }],
    [`${NAME} - +84 900 000 001 - ${EMAIL}`, { phone: '0900000001' }],
    [`${NAME} - 0900000001`, { phone: '0900000001', email: null }],
    [`${NAME} - 0900000001 - `, { phone: '0900000001', email: null }],
    [`${NAME} - 0900000001 -`, { phone: '0900000001', email: null }],
    [`Hub - Miền Bắc - 0900000001 - ${EMAIL}`, { name: 'Hub - Miền Bắc', phone: '0900000001' }],
    [`${NAME} - N/A - 0900000001@example.com`, { phone: null, email: '0900000001@example.com' }],
    [`Phòng 0900000001 - N/A - ${EMAIL}`, { name: 'Phòng 0900000001', phone: null }],
    [`${NAME} - 09000000 - ${EMAIL}`, { phone: null }],
    [`${NAME} - 090000000123 - ${EMAIL}`, { phone: null }],
    [NAME, { phone: null, email: null }],
    // Two columns with an email, an empty phone column, and an email column that holds no address.
    [`${NAME} - ${EMAIL}`, { phone: null }],
    [`${NAME} -  - ${EMAIL}`, { phone: null }],
    [`${NAME} - - ${EMAIL}`, { phone: null }],
    [`${NAME} - 0900000001 - N/A`, { phone: '0900000001', email: null }],
    // An empty name column: `cellLines` trims the leading space, the phone must still be read.
    [`- 0900000001 - ${EMAIL}`, { name: '', phone: '0900000001' }],
    [`- 0900000001`, { name: '', phone: '0900000001', email: null }],
    // A dash without spaces on both sides belongs to the text.
    [`Phòng-GD 01 - 0900000001 - ${EMAIL}`, { name: 'Phòng-GD 01', phone: '0900000001' }],
  ])('T05-07 %j', (raw, want) => {
    expect(parseContactLine(raw)).toEqual({ raw, name: NAME, email: EMAIL, ...want });
  });
});

describe('normalizePhone', () => {
  it.each<[string, string | null]>([
    ['090000000', '090000000'],
    ['09000000001', '09000000001'],
    ['+84900000001', '0900000001'],
    ['84900000001', null],
    ['900000001', null],
    ['0900-000-001', null],
    ['0900000001 (Zalo)', null],
    ['', null],
  ])('%j becomes %j', (cell, want) => {
    expect(normalizePhone(cell)).toBe(want);
  });
});

describe('primaryContact', () => {
  it('T05-08 picks the first line with a valid phone', () => {
    const lines = [
      'Nguyễn Văn A01 - N/A - a01@example.com',
      'Nguyễn Văn A02 - 0900000002 - a02@example.com',
      'Nguyễn Văn A03 - 0900000003 - a03@example.com',
    ].map(parseContactLine);

    expect(primaryContact(lines)).toBe(lines[1]);
  });

  it('returns null when no line has a valid phone', () => {
    expect(primaryContact([])).toBeNull();
    expect(primaryContact([parseContactLine('Nguyễn Văn A01 - N/A - a01@example.com')])).toBeNull();
  });
});
