import { isDeepStrictEqual } from 'node:util';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { TPBANK_TMS_CONFIG } from '../src/config.js';
import { filterSource } from '../src/source-filter.js';
import type { MailHeaders, ParserConfig, SourceFilterResult } from '../src/types.js';

const ALLOWED = 'alerts@example.com';
const SYSTEM = 'noreply@example.com';
const STRANGER = 'someone@example.com';

const CONFIG: ParserConfig = {
  ...TPBANK_TMS_CONFIG,
  allowedSenders: ['second@example.com', ALLOWED],
  systemSenders: ['robot@example.com', SYSTEM],
  requireDmarcPass: true,
};

const AUTH_PASS = 'mx.example.com; spf=softfail; dkim=neutral; dmarc=pass';
const AUTH_FAIL = 'mx.example.com; spf=softfail; dkim=neutral; dmarc=fail';

function headersOf(overrides: Partial<MailHeaders>): MailHeaders {
  return {
    from: ALLOWED,
    fromAddress: ALLOWED,
    subject: 'KPSC VTM HN 00900001 Assigned',
    date: new Date('2026-12-09T10:00:00Z'),
    messageId: '<order-001@example.com>',
    inReplyTo: null,
    references: [],
    autoSubmitted: null,
    xAutoreply: null,
    authenticationResults: AUTH_PASS,
    ...overrides,
  };
}

/** Compares every field of the result, without printing an address. */
function expectResult(
  overrides: Partial<MailHeaders>,
  expected: Partial<SourceFilterResult> & Pick<SourceFilterResult, 'action' | 'reason'>,
  message: string,
): void {
  const whole: SourceFilterResult = {
    sender: ALLOWED,
    senderOk: true,
    subjectOk: true,
    isReFw: false,
    auth: { spf: 'softfail', dkim: 'neutral', dmarc: 'pass' },
    ...expected,
  };
  expectSafe(isDeepStrictEqual(filterSource(headersOf(overrides), CONFIG), whole), message);
}

const ACCEPTED = { action: 'DAT_LOC', reason: null } as const;
const LOOP = { action: 'BO_QUA', reason: 'VONG_LAP' } as const;
const UNKNOWN_SENDER = { action: 'BO_QUA', reason: 'NGUOI_GUI_LA' } as const;
const DMARC_FAILED = {
  action: 'HANG_DOI_TAY',
  reason: 'XAC_THUC_THAT_BAI',
  auth: { spf: 'softfail', dkim: 'neutral', dmarc: 'fail' },
} as const;

const AUTO_SIGNS: [string, Partial<MailHeaders>][] = [
  ['Auto-Submitted', { autoSubmitted: 'auto-generated' }],
  ['X-Autoreply', { xAutoreply: 'yes' }],
];

describe('T376 order of the source filter', () => {
  it.each<[string, Partial<MailHeaders>]>([
    ['subject', { subject: 'Re: KPSC VTM HN 00900001 Assigned' }],
    ['In-Reply-To', { inReplyTo: '<before-001@example.com>' }],
    ['References', { references: ['<before-001@example.com>'] }],
  ])('T376-79 a reply from an address of VPM is RE_FW, known by its %s', (_sign, reply) => {
    const system = { fromAddress: SYSTEM };
    expectResult(
      { ...system, ...reply },
      { action: 'BO_QUA', reason: 'RE_FW', sender: SYSTEM, senderOk: false, isReFw: true },
      'T376-79: a reply from an address of VPM must be RE_FW',
    );
    expectResult(
      system,
      { ...LOOP, sender: SYSTEM, senderOk: false },
      'T376-79: the same mail that is no reply must be VONG_LAP',
    );
  });

  it.each(AUTO_SIGNS)(
    'T376-80 an automatic mail from outside the list is NGUOI_GUI_LA: %s',
    (_sign, auto) => {
      expectResult(
        { fromAddress: STRANGER, ...auto },
        { ...UNKNOWN_SENDER, sender: STRANGER, senderOk: false },
        'T376-80: an automatic mail from outside the list must be NGUOI_GUI_LA',
      );
      expectResult(auto, LOOP, 'T376-80: the same mail from the list must be VONG_LAP');
    },
  );

  it.each<[string, Partial<MailHeaders>]>([
    ...AUTO_SIGNS,
    ['subject of iService', { subject: 'KPSC In Progress T202612090001' }],
  ])('T376-81 a loop that also fails DMARC is VONG_LAP: %s', (_sign, loop) => {
    expectResult(
      { ...loop, authenticationResults: AUTH_FAIL },
      { ...LOOP, auth: { spf: 'softfail', dkim: 'neutral', dmarc: 'fail' } },
      'T376-81: a loop that fails DMARC must be VONG_LAP',
    );
    expectResult(
      { authenticationResults: AUTH_FAIL },
      DMARC_FAILED,
      'T376-81: the same mail without the sign must fail DMARC',
    );
  });
});

describe('T376 sender close to one of the list', () => {
  it.each([
    ['text in front', `x${ALLOWED}`],
    ['domain with a tail', `${ALLOWED}.other.example.com`],
    ['text on both sides', `x${ALLOWED}.other.example.com`],
    ['first character missing', ALLOWED.slice(1)],
    ['last character missing', ALLOWED.slice(0, -1)],
  ])('T376-82 is NGUOI_GUI_LA: %s', (_name, near) => {
    expectResult(
      { fromAddress: near },
      { ...UNKNOWN_SENDER, sender: near, senderOk: false },
      'T376-82: an address close to one of the list must be NGUOI_GUI_LA',
    );
    expectResult({}, ACCEPTED, 'T376-82: the address of the list itself must be accepted');
  });
});

describe('T376 boundaries of a loop', () => {
  it.each([
    ['In Progress, 11 digits', 'KPSC In Progress T20261209001', false],
    ['In Progress, 12 digits', 'KPSC In Progress T202612090001', true],
    ['In Progress, 13 digits', 'KPSC In Progress T2026120900012', true],
    ['Vietnamese, 11 digits', 'KPSC Đang xử lý T20261209001', false],
    ['Vietnamese, 12 digits', 'KPSC Đang xử lý T202612090001', true],
    ['Vietnamese, 13 digits', 'KPSC Đang xử lý T2026120900012', true],
  ])('T376-83 number of digits in the subject: %s', (_name, subject, isLoop) => {
    expectResult({ subject }, isLoop ? LOOP : ACCEPTED, 'T376-83: wrong result for the subject');
  });

  it.each([
    ['auto-generated', true],
    ['auto-replied', true],
    ['auto-notified', true],
    ['no', false],
  ])('T376-83 value of Auto-Submitted: %s', (autoSubmitted, isLoop) => {
    expectResult(
      { autoSubmitted },
      isLoop ? LOOP : ACCEPTED,
      'T376-83: wrong result for the value of Auto-Submitted',
    );
  });
});
