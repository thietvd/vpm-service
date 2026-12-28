import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { TPBANK_TMS_CONFIG } from '../src/config.js';
import { readEml } from '../src/read-eml.js';
import { filterSource, parseAuthResults } from '../src/source-filter.js';
import type { MailHeaders, ParserConfig } from '../src/types.js';

const TMS_SENDER = 'support.vhml@tpb.com.vn';
const TMS_SENDER_UPPER = 'SUPPORT.VHML@TPB.COM.VN';
const TMS_SENDER_MIXED = 'Support.VHML@TPB.com.vn';
const ISERVICE_SENDER = 'vn.iservice@grgbanking.com';
const ISERVICE_SENDER_RAW = 'VN.iService@grgbanking.com';
const AUTH_RESULTS_MIXED =
  'mx.example.com; SPF=SoftFail smtp.mailfrom=a@example.com; DKIM=FAIL; dmarc=Fail; spf=pass; dmarc=pass';

function makeHeaders(overrides: Partial<MailHeaders> = {}): MailHeaders {
  return {
    from: 'TMS Sender <support.vhml@tpb.com.vn>',
    fromAddress: 'support.vhml@tpb.com.vn',
    subject: 'TPBank KPSC VTM HN CHI NHANH 01 00900001 Assigned',
    date: new Date('2026-12-09T10:00:00Z'),
    messageId: '<msg-001@example.invalid>',
    inReplyTo: null,
    references: [],
    autoSubmitted: null,
    xAutoreply: null,
    authenticationResults: 'mx.example.com; dkim=pass header.d=tpb.com.vn; spf=pass; dmarc=pass',
    ...overrides,
  };
}

describe('parseAuthResults', () => {
  it('returns null fields when header is null', () => {
    expect(parseAuthResults(null)).toEqual({ spf: null, dkim: null, dmarc: null });
  });

  it('extracts first occurrence of spf, dkim, dmarc in lowercase', () => {
    expectSafe(
      isDeepStrictEqual(parseAuthResults(AUTH_RESULTS_MIXED), {
        spf: 'softfail',
        dkim: 'fail',
        dmarc: 'fail',
      }),
      'parseAuthResults must extract first spf, dkim, dmarc in lowercase',
    );
  });
});

describe('T07-14 forged sender', () => {
  const TMS = 'support.vhml@tpb.com.vn';
  const OTHER = 'x@example.com';
  const UNICODE = 'cảnh.báo@example.com';
  const ENCODED_NUL = Buffer.from('\0support.vhml').toString('base64');
  const headersOf = async (from: string, auth: string) => {
    const raw = `Authentication-Results: ${auth}\r\nFrom: ${from}\r\nSubject: KPSC\r\n\r\nx`;
    return (await readEml(Buffer.from(raw, 'utf8'))).headers;
  };

  it.each([
    ['comment', 'mx; spf=pass (domain of dmarc=pass@example.com) x=y; dmarc=fail', 'fail'],
    ['nested comment', 'mx; spf=pass (a (b; dmarc=pass) ; dmarc=pass) x=y; dmarc=fail', 'fail'],
    ['property', 'mx; spf=pass smtp.mailfrom=dmarc=pass@example.com; dmarc=fail', 'fail'],
    ['quoted', 'mx; spf=pass smtp.mailfrom="a; dmarc=pass"@example.com; dmarc=fail', 'fail'],
    [
      'quoted pair',
      'mx; spf=pass smtp.mailfrom="a\\"; dmarc=pass"@example.com; dmarc=fail',
      'fail',
    ],
    ['unclosed comment', 'mx; spf=pass (a; dmarc=pass', null],
    // The first clause of a method decides, even when it is malformed.
    ...['pa"x"ss', 'pass.other', '"x"pass', 'pass"x"', 'pass"x', '"pass"', '', ';dmarc'].flatMap(
      (value): [string, string, null][] => [
        [`malformed value ${value}`, `mx; dmarc=${value}`, null],
        [`malformed value ${value}, then pass`, `mx; dmarc=${value}; dmarc=pass`, null],
      ],
    ),
    ['malformed method, then pass', 'mx; dmarc"x"=pass; dmarc=pass', null],
    ['method without a value, then pass', 'mx; dmarc; dmarc=pass', null],
    // The same without the name of the server in front.
    ['first clause without =', 'dmarc fail; dmarc=pass', null],
    ['first clause with a quoted =', 'dmarc"=fail"; dmarc=pass', null],
    // Only space and tab separate words. JavaScript `\s` also takes these.
    ['vertical tab after the value', 'mx; dmarc=pass\x0b.other', null],
    ['form feed after the value', 'mx; dmarc=pass\x0c.other', null],
    ['no-break space after the value', 'mx; dmarc=pass\u00a0.other', null],
    ['unclosed comment after the value', 'mx; dmarc=pass(', null],
    ['unclosed comment after a space', 'mx; dmarc=pass (a', null],
    ['unclosed string in the clause', 'mx; dmarc=pass x="a', null],
    // One part that is not understood rejects the whole header, so a later clause cannot win.
    ['vertical tab before the method', 'mx;\x0bdmarc=fail; dmarc=pass', null],
    ['form feed before the method', 'mx;\x0cdmarc=fail; dmarc=pass', null],
    ['lone CR before the method', 'mx; \rdmarc=fail; dmarc=pass', null],
    ['dot after the method', 'mx; dmarc.=fail; dmarc=pass', null],
    ['vertical tab at the end', 'mx; dmarc=pass\x0b', null],
    ['form feed at the end', 'mx; dmarc=pass\x0c', null],
    ['method alone in front', 'dmarc; dmarc=pass', null],
    ['method and a number in front', 'dmarc 1; dmarc=pass', null],
  ])('%s cannot supply the dmarc result', async (_name, auth, dmarc) => {
    const res = filterSource(await headersOf(`TMS <${TMS}>`, auth), TPBANK_TMS_CONFIG);
    expect([res.auth.dmarc, res.action, res.reason]).toEqual([
      dmarc,
      'HANG_DOI_TAY',
      'XAC_THUC_THAT_BAI',
    ]);
  });

  // The properties after a result must be well formed too, or no result of the header counts.
  it.each([
    ['stray ) in an earlier clause, version', 'mx; spf=pass dmarc=fail); dmarc/1=pass'],
    ['stray ) after the result', 'mx; spf=pass; dkim=pass; dmarc/1=pass header.from=e.com)'],
    ['stray ) in an earlier clause', 'mx; spf=pass dmarc=fail); dmarc=pass'],
    ['stray ) in a later clause', 'mx; dmarc=pass; dkim=pass header.d=example.com)'],
    ['stray ) in a property name', 'mx; spf=pass a)=b; dmarc=pass'],
    ['angle brackets in a property', 'mx; spf=pass a=<b>; dmarc=pass'],
    ['comma in a property', 'mx; spf=pass a=b,c; dmarc=pass'],
    ['backslash in a property', 'mx; spf=pass a=b\\c; dmarc=pass'],
    ['property without a name', 'mx; spf=pass =b; dmarc=pass'],
    ['string in the server name', 'm"x"; dmarc=pass'],
    ['unknown words after the result', 'mx; dmarc=pass or fail'],
    ['malformed clause after a pass', 'mx; dmarc=pass; spf'],
    ['empty clause between two', 'mx;; dmarc=pass'],
    ['text outside ASCII', 'mx; spf=fail \u00e9=1; dmarc=pass'],
    ['fail hidden by a missing ;', 'mx; spf=pass dmarc=fail; dmarc=pass'],
    ['fail with spaces hidden by a missing ;', 'mx; spf=pass dmarc = fail; dmarc=pass'],
    // `dmarc` may be mentioned once, however the other mention is written.
    ['fail glued to a string', 'mx; spf=pass reason="ok"dmarc=fail; dmarc=pass'],
    ['fail after a name with a dot', 'mx; spf=pass dmarc.=fail; dmarc=pass'],
    ['fail in a comment', 'mx; spf=pass (dmarc=fail); dmarc=pass'],
    ['fail in a string', 'mx; spf=pass reason="dmarc=fail"; dmarc=pass'],
    ['fail in upper case', 'mx; spf=pass reason="ok"DMARC=fail; dmarc=pass'],
    ['fail after the pass', 'mx; dmarc=pass; dmarc=fail'],
    ['fail of another method name', 'mx; dmarc-other=fail; dmarc=pass'],
    ['fail in a comment of the server name', 'mx (dmarc=fail); dmarc=pass'],
  ])('%s rejects the whole header', async (_name, auth) => {
    const res = filterSource(await headersOf(`TMS <${TMS}>`, auth), TPBANK_TMS_CONFIG);
    expect([res.auth.spf, res.auth.dkim, res.auth.dmarc, res.action, res.reason]).toEqual([
      null,
      null,
      null,
      'HANG_DOI_TAY',
      'XAC_THUC_THAT_BAI',
    ]);
  });

  it.each([
    'mx; dmarc=pass',
    'dmarc.example.com; dmarc=pass (p=REJECT) header.from=example.com',
    'mx; spf=pass smtp.mailfrom="a b"@example.com; DMARC = Pass\r\n header.from=example.com',
    'mx; dmarc=(a) pass(b)',
    'dmarc.example.com 1; spf=pass; dmarc=pass',
    'dmarc=pass',
    'mx.example.com 1; dkim=pass header.i=@a.b header.b="a/b="; dmarc/1=pass;',
    'mx;\r\n\tspf=pass (a b) smtp.mailfrom=a=b@example.com;\r\n\tdmarc=pass',
    'mx; spf=pass (a) x="c)"; dmarc=pass',
    'mx; spf=pass smtp.mailfrom="a+b@example.com" policy.ip=2001:db8::1; dmarc=pass (p=NONE)',
    'spf=pass (sender IP is 192.0.2.1) smtp.mailfrom=example.com;dmarc=pass action=none header.from=example.com;compauth=pass reason=100',
  ])('a well-formed pass is read (form %#)', async (auth) => {
    const { auth: result } = filterSource(await headersOf(`TMS <${TMS}>`, auth), TPBANK_TMS_CONFIG);
    expect(result.dmarc).toBe('pass');
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    ['malformed', 'mx; dmarc'],
    ['without dmarc', 'mx; spf=pass'],
  ])('a second Authentication-Results never replaces a first one that is %s', async (_n, first) => {
    const second = `${first}\r\nAuthentication-Results: mx; dmarc=pass`;
    const res = filterSource(await headersOf(`TMS <${TMS}>`, second), TPBANK_TMS_CONFIG);
    expect([res.auth.dmarc, res.action]).toEqual([null, 'HANG_DOI_TAY']);
  });

  it.each([
    // `From` holds one real address here, so that address is the sender, not null.
    ['display name', `"<${TMS}>" <${OTHER}>`, OTHER],
    ['two addresses', `${TMS}, ${OTHER}`, null],
    ['two headers', `${TMS}\r\nFrom: ${OTHER}`, null],
    ['name only', 'support.vhml', null],
    ['address only in a quoted name', `"${TMS}"`, null],
    ['two bracketed addresses', `<${TMS}> <${OTHER}>`, null],
    ['unquoted address as the name', `${TMS} <${OTHER}>`, null],
    ['unquoted same address as the name', `${TMS} <${TMS}>`, null],
    ['same bracketed address twice', `<${TMS}> <${TMS}>`, null],
    ['same address twice', `${TMS}, ${TMS}`, null],
    ['encoded address, then another', `<=?utf-8?Q?${TMS.replace('@', '=40')}?=> <${OTHER}>`, null],
    ['encoded local part', `<=?utf-8?Q?support.vhml?=@${TMS.split('@')[1]}>`, null],
    ['NUL in the header', `T\0 <${TMS}>`, null],
    ['control character in the header', `T\x01 <${TMS}>`, null],
    ['NUL in the address', `<=?utf-8?B?${ENCODED_NUL}?=@${TMS.split('@')[1]}>`, null],
    ['lone surrogate in the address', '<=?utf-16be?B?2AAAYQ==?=@example.com>', null],
    ['quoted local part', `"${TMS} "@example.com`, null],
    ['group', `TMS: ${TMS};`, null],
    ['unclosed comment after the address', `<${TMS}> (a, <${OTHER}>`, null],
    ['unclosed string after the address', `<${TMS}> "a, <${OTHER}>`, null],
    ['encoded NUL in the name', `=?UTF-8?Q?A=00B?= <${TMS}>`, null],
    ['encoded control character in the name', `=?UTF-8?Q?A=01B?= <${TMS}>`, null],
    ['encoded U+0080 in the name', `=?UTF-8?Q?A=C2=80B?= <${TMS}>`, null],
    ['encoded U+0085 in the name', `=?UTF-8?Q?A=C2=85B?= <${TMS}>`, null],
    ['encoded U+009F in the name', `=?UTF-8?Q?A=C2=9FB?= <${TMS}>`, null],
    ['raw U+0080 in the name', `X\u0080Y <${TMS}>`, null],
    ['encoded lone surrogate in the name', `=?utf-16be?B?2AAAYQ==?= <${TMS}>`, null],
  ])('%s cannot supply the sender', async (_name, from, address) => {
    const headers = await headersOf(from, 'mx; dmarc=pass');
    expect(filterSource(headers, TPBANK_TMS_CONFIG).reason).toBe('NGUOI_GUI_LA');
    expectSafe(headers.fromAddress === address, 'T07-14: wrong fromAddress');
  });

  it.each([
    TMS,
    `<${TMS}>`,
    `TMS <${TMS}>`,
    `TMS<${TMS.toUpperCase()}>`,
    `"${TMS}" <${TMS}>`,
    `TMS (HN) <${TMS}> (gửi tự động)`,
    `"Cảnh báo, ĐHTT: TMS" <${TMS}>`,
    `Cảnh báo ĐHTT <${TMS}>`,
    `=?UTF-8?B?${Buffer.from('Cảnh báo, <a@b>').toString('base64')}?=\r\n <${TMS}>`,
    `TMS < ${TMS} >`,
    `TMS <\r\n ${TMS}>`,
    `TMS <${TMS} (HQ)>`,
    `TMS <(HQ)\t${TMS}>`,
  ])('a genuine sender still passes (form %#)', async (from) => {
    const headers = await headersOf(from, 'mx; dmarc=pass');
    expect(filterSource(headers, TPBANK_TMS_CONFIG).action).toBe('DAT_LOC');
    expectSafe(headers.fromAddress?.toLowerCase() === TMS, 'T07-14: wrong fromAddress');
  });

  it('an address outside ASCII is compared as text, not as bytes', async () => {
    const headers = await headersOf(`TMS <${UNICODE}>`, 'mx; dmarc=pass');
    expectSafe(headers.fromAddress === UNICODE, 'T07-14: wrong fromAddress');
  });
});

describe('filterSource', () => {
  it('skips Re: subject from unknown sender as RE_FW (checked before sender)', () => {
    const res = filterSource(
      makeHeaders({
        from: 'someone@example.com',
        fromAddress: 'someone@example.com',
        subject: 'Re: KPSC VTM HN 00900001',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('RE_FW');
    expect(res.isReFw).toBe(true);
    expect(res.senderOk).toBe(false);
  });

  it('skips iService sender as NGUOI_GUI_LA', () => {
    const res = filterSource(
      makeHeaders({
        from: ISERVICE_SENDER_RAW,
        fromAddress: ISERVICE_SENDER_RAW,
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('NGUOI_GUI_LA');
    expectSafe(res.sender === ISERVICE_SENDER, 'sender must be normalized to lowercase');
    expect(res.senderOk).toBe(false);
  });

  it('skips TMS sender with Auto-Submitted: auto-generated as VONG_LAP', () => {
    const res = filterSource(
      makeHeaders({
        autoSubmitted: 'auto-generated',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });

  it('skips TMS sender with loop subject pattern as VONG_LAP', () => {
    const res = filterSource(
      makeHeaders({
        subject: 'KPSC In Progress T202612090001',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });

  it('routes TMS sender with dmarc=fail to HANG_DOI_TAY / XAC_THUC_THAT_BAI', () => {
    const res = filterSource(
      makeHeaders({
        authenticationResults: 'mx.example.com; spf=softfail; dkim=fail; dmarc=fail',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res).toMatchObject({
      action: 'HANG_DOI_TAY',
      reason: 'XAC_THUC_THAT_BAI',
      auth: { spf: 'softfail', dkim: 'fail', dmarc: 'fail' },
    });
  });

  it('normalizes display-name and uppercase From address to lowercase sender with senderOk=true', () => {
    const res = filterSource(
      makeHeaders({
        from: `"Tên" <${TMS_SENDER_UPPER}>`,
        fromAddress: TMS_SENDER_UPPER,
      }),
      TPBANK_TMS_CONFIG,
    );
    expectSafe(res.sender === TMS_SENDER, 'sender must be normalized to lowercase');
    expect(res.senderOk).toBe(true);
    expect(res.action).toBe('DAT_LOC');
    expect(res.reason).toBeNull();
  });

  it('skips sender in systemSenders as VONG_LAP before allowedSenders check', () => {
    const cfg: ParserConfig = {
      ...TPBANK_TMS_CONFIG,
      systemSenders: ['noreply@example.com'],
    };
    const res = filterSource(
      makeHeaders({
        from: 'VPM System <NoReply@EXAMPLE.COM>',
        fromAddress: 'NoReply@EXAMPLE.COM',
      }),
      cfg,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });

  it('routes TMS sender without Authentication-Results to HANG_DOI_TAY / XAC_THUC_THAT_BAI', () => {
    const res = filterSource(
      makeHeaders({
        authenticationResults: null,
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res).toMatchObject({
      action: 'HANG_DOI_TAY',
      reason: 'XAC_THUC_THAT_BAI',
      auth: { spf: null, dkim: null, dmarc: null },
    });
  });

  it('routes TMS sender with dmarc=none to HANG_DOI_TAY / XAC_THUC_THAT_BAI', () => {
    const res = filterSource(
      makeHeaders({
        authenticationResults: 'mx.example.com; spf=pass; dkim=pass; dmarc=none',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('HANG_DOI_TAY');
    expect(res.reason).toBe('XAC_THUC_THAT_BAI');
  });

  it('accepts TMS sender with dmarc=pass as DAT_LOC', () => {
    const res = filterSource(makeHeaders(), TPBANK_TMS_CONFIG);
    expect(res.action).toBe('DAT_LOC');
    expect(res.reason).toBeNull();
    expect(res.subjectOk).toBe(true);
  });

  it('does not treat Auto-Submitted: NO as VONG_LAP', () => {
    const res = filterSource(
      makeHeaders({
        autoSubmitted: 'NO',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('DAT_LOC');
    expect(res.reason).toBeNull();
  });

  it('skips normal subject with In-Reply-To header as RE_FW', () => {
    const res = filterSource(
      makeHeaders({
        inReplyTo: '<prev-001@example.invalid>',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('RE_FW');
    expect(res.isReFw).toBe(true);
  });

  it('skips normal subject with non-empty References header as RE_FW', () => {
    const res = filterSource(
      makeHeaders({
        references: ['<prev-001@example.invalid>'],
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('RE_FW');
    expect(res.isReFw).toBe(true);
  });

  it.each([
    'FW: KPSC VTM HN 00900001',
    '  Fwd: KPSC VTM HN 00900001',
    '  tl: KPSC VTM HN 00900001',
    '  TR : KPSC VTM HN 00900001',
  ])('skips reply/forward prefix (case %#) as RE_FW', (subject) => {
    const res = filterSource(makeHeaders({ subject }), TPBANK_TMS_CONFIG);
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('RE_FW');
    expect(res.isReFw).toBe(true);
  });

  it('skips TMS sender with X-Autoreply header as VONG_LAP', () => {
    const res = filterSource(
      makeHeaders({
        xAutoreply: 'yes',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });

  it('skips TMS sender with Vietnamese loop subject pattern as VONG_LAP', () => {
    const res = filterSource(
      makeHeaders({
        subject: 'KPSC Đang xử lý T202612090001',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });

  it('accepts valid TMS email without KPSC in subject as DAT_LOC with subjectOk=false', () => {
    const res = filterSource(
      makeHeaders({
        subject: 'TPBank VTM HN CHI NHANH 01 00900001 Assigned',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('DAT_LOC');
    expect(res.reason).toBeNull();
    expect(res.subjectOk).toBe(false);
  });

  it('matches allowedSenders case-insensitively in both directions', () => {
    const mixedCfg: ParserConfig = {
      ...TPBANK_TMS_CONFIG,
      allowedSenders: [TMS_SENDER_MIXED],
    };

    const lowerFrom = filterSource(makeHeaders({ fromAddress: TMS_SENDER }), mixedCfg);
    expect(lowerFrom.action).toBe('DAT_LOC');
    expect(lowerFrom.senderOk).toBe(true);

    const upperFrom = filterSource(makeHeaders({ fromAddress: TMS_SENDER_UPPER }), mixedCfg);
    expect(upperFrom.action).toBe('DAT_LOC');
    expect(upperFrom.senderOk).toBe(true);
  });

  it('prioritizes systemSenders (VONG_LAP) over DMARC failure', () => {
    const cfg: ParserConfig = {
      ...TPBANK_TMS_CONFIG,
      systemSenders: ['noreply@example.com'],
    };
    const res = filterSource(
      makeHeaders({
        from: 'VPM System <noreply@example.com>',
        fromAddress: 'noreply@example.com',
        authenticationResults: 'mx.example.com; spf=fail; dkim=fail; dmarc=fail',
      }),
      cfg,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });
});
