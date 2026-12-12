import { describe, expect, it } from 'vitest';
import { TPBANK_TMS_CONFIG } from '../src/config.js';
import { filterSource, parseAuthResults } from '../src/source-filter.js';
import type { MailHeaders, ParserConfig } from '../src/types.js';

function makeHeaders(overrides: Partial<MailHeaders> = {}): MailHeaders {
  return {
    from: 'TMS Sender <support.vhml@tpb.com.vn>',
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
    const value =
      'mx.example.com; SPF=SoftFail smtp.mailfrom=a@example.com; DKIM=FAIL; dmarc=Fail; spf=pass; dmarc=pass';
    expect(parseAuthResults(value)).toEqual({
      spf: 'softfail',
      dkim: 'fail',
      dmarc: 'fail',
    });
  });
});

describe('filterSource', () => {
  it('skips Re: subject from unknown sender as RE_FW (checked before sender)', () => {
    const res = filterSource(
      makeHeaders({
        from: 'someone@example.com',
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
        from: 'VN.iService@grgbanking.com',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('NGUOI_GUI_LA');
    expect(res.sender).toBe('vn.iservice@grgbanking.com');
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
        from: '"Tên" <SUPPORT.VHML@TPB.COM.VN>',
      }),
      TPBANK_TMS_CONFIG,
    );
    expect(res.sender).toBe('support.vhml@tpb.com.vn');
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
  ])('skips reply/forward prefix %s as RE_FW', (subject) => {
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
      allowedSenders: ['Support.VHML@TPB.com.vn'],
    };

    const lowerFrom = filterSource(makeHeaders({ from: 'support.vhml@tpb.com.vn' }), mixedCfg);
    expect(lowerFrom.action).toBe('DAT_LOC');
    expect(lowerFrom.senderOk).toBe(true);

    const upperFrom = filterSource(makeHeaders({ from: 'SUPPORT.VHML@TPB.COM.VN' }), mixedCfg);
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
        authenticationResults: 'mx.example.com; spf=fail; dkim=fail; dmarc=fail',
      }),
      cfg,
    );
    expect(res.action).toBe('BO_QUA');
    expect(res.reason).toBe('VONG_LAP');
  });
});
