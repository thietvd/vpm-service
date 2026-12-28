import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { expectSafe } from '../../../apps/web/e2e/helpers-core.js';
import { TPBANK_TMS_CONFIG, TPBANK_TMS_TEMPLATE } from '../src/config.js';
import { processBatch } from '../src/process-batch.js';
import { readEml } from '../src/read-eml.js';
import { parseTableFields } from '../src/table-fields.js';

const FIELD_COLUMNS = Object.values(TPBANK_TMS_TEMPLATE.fields).map((f) => f.column);
const EMAILS_DIR = new URL('../../../docs/test-emails/emails/', import.meta.url);

async function parseSample(filename: string) {
  const raw = readFileSync(new URL(filename, EMAILS_DIR));
  const mail = await readEml(raw);
  return parseTableFields(mail.html, TPBANK_TMS_TEMPLATE.fields);
}

function buildFieldTableHtml(
  overrides: Partial<Record<(typeof FIELD_COLUMNS)[number], string>> = {},
  headers: readonly string[] = FIELD_COLUMNS,
  extraHtml = '',
): string {
  const defaults: Record<string, string> = {
    'atm id': '00900001',
    'atm name': 'VTM HN CHI NHANH 01',
    address: 'So 1 Duong Mau 01, Phuong Mau, Ha Noi',
    contact: 'Nguyen Van A01 - 0900000001 - contact01@example.com',
    'reference number': 'INC26110490000001',
    'start date': '04-Nov-2026 22:22:34',
    problem: 'Card Reader - Error',
    tower: 'Left',
    step: 'Assigned',
  };

  for (const [k, v] of Object.entries(overrides)) {
    if (v !== undefined) {
      defaults[k.toLowerCase()] = v;
    }
  }

  const headerCells = headers.map((h) => `<td>&nbsp;${h}</td>`).join('');
  const valueCells = headers
    .map((h) => `<td>&nbsp;${defaults[h.toLowerCase()] ?? ''}</td>`)
    .join('');

  return `<html><body><table><tr>${headerCells}</tr><tr>${valueCells}</tr></table>${extraHtml}</body></html>`;
}

describe('parseTableFields', () => {
  describe('sample emails', () => {
    it('extracts fields from sample-023-cdm-assigned.eml', async () => {
      const fields = await parseSample('sample-023-cdm-assigned.eml');

      expect(fields.hasFieldTable).toBe(true);
      expect(fields.terminalNo).toBe('60900014');
      expect(fields.referenceNo).toBe('INC26110490000014');
      expect(fields.machineType).toBe('CDM');
      expect(fields.locationTag).toBe('HCM');
      expect(fields.step).toBe('Assigned');
      expect(fields.stepRaw).toBe('Assigned');
      expect(fields.stepMultiLine).toBe(false);
      expect(fields.stepValid).toBe(true);
      expect(fields.contacts).toHaveLength(2);
      expect(fields.hasPrimaryContact).toBe(true);
      expect(fields.eventsCount).toBe(0);
      expect(fields.emailType).toBe('NGUOI_NHAP');
      expect(fields.faultStartTime).toBe('2026-11-04T22:22:34+07:00');
    });

    it('extracts multi-line Step from sample-016-vtm-in-progress.eml', async () => {
      const fields = await parseSample('sample-016-vtm-in-progress.eml');

      expect(fields.stepRaw).toBe('Assigned\nIn Progress');
      expect(fields.step).toBe('In Progress');
      expect(fields.stepMultiLine).toBe(true);
      expect(fields.stepValid).toBe(true);
    });

    it('marks unknown Step Opening as invalid in sample-013-vtm-opening.eml', async () => {
      const fields = await parseSample('sample-013-vtm-opening.eml');

      expect(fields.step).toBe('Opening');
      expect(fields.stepValid).toBe(false);
    });

    it('extracts List Events tables and TU_DONG type from sample-001-vtm-arrived.eml', async () => {
      const fields = await parseSample('sample-001-vtm-arrived.eml');

      expect(fields.eventsCount).toBe(2);
      expect(fields.events).toHaveLength(2);
      expect(fields.emailType).toBe('TU_DONG');
      expect(fields.contacts).toHaveLength(3);
    });

    it('sets hasPrimaryContact=false when contacts lack valid phone in sample-002-vtm-assigned.eml', async () => {
      const fields = await parseSample('sample-002-vtm-assigned.eml');

      expect(fields.hasPrimaryContact).toBe(false);
    });

    it('returns empty result when 9-column table is missing in sample-006-device-no-table.eml', async () => {
      const fields = await parseSample('sample-006-device-no-table.eml');

      expect(fields.hasFieldTable).toBe(false);
      expect(fields.terminalNo).toBeNull();
      expect(fields.referenceNo).toBeNull();
      expect(fields.faultStartTime).toBeNull();
      expect(fields.eventsCount).toBe(0);
      expect(fields.emailType).toBe('NGUOI_NHAP');
    });
  });

  describe('synthetic edge cases', () => {
    it('recognizes 9-column table with different header casing and column order', () => {
      const reorderedHeaders = [
        'Step',
        'Tower',
        'Problem',
        'Start Date',
        'Reference Number',
        'Contact',
        'Address',
        'atm name',
        'ATM ID',
      ];
      const html = buildFieldTableHtml(
        {
          'ATM ID': '00901234',
          'ATM NAME': 'eKYC TPBank CHI NHANH 05',
          'Reference number': 'INC26120190000099',
          Step: 'Arrived',
        },
        reorderedHeaders,
      );

      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.hasFieldTable).toBe(true);
      expect(fields.terminalNo).toBe('00901234');
      expect(fields.referenceNo).toBe('INC26120190000099');
      expect(fields.machineType).toBe('EKYC');
      expect(fields.locationTag).toBe('TPBank');
      expect(fields.step).toBe('Arrived');
      expect(fields.stepValid).toBe(true);
    });

    it('returns faultStartTime=null for invalid format, unknown month, impossible date, or out-of-range time', () => {
      const badDates = [
        '31-Foo-2026 10:00:00',
        '31-Feb-2026 10:00:00',
        '04-Nov-2026 24:00:00',
        '04-Nov-2026 10:60:00',
        '04-Nov-2026 10:00:60',
        '29-Feb-2026 10:00:00',
        '2026-11-04 10:00:00',
        '',
      ];

      for (const badDate of badDates) {
        const html = buildFieldTableHtml({ 'Start Date': badDate });
        const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
        expect(fields.faultStartTime, `expected null for Start Date "${badDate}"`).toBeNull();
      }
    });

    it('parses valid leap day and case-insensitive month names', () => {
      const html = buildFieldTableHtml({ 'Start Date': '29-feb-2024 00:00:00' });
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.faultStartTime).toBe('2024-02-29T00:00:00+07:00');
    });

    it('validates terminalNo as exactly 8 digits preserving leading zero', () => {
      expect(
        parseTableFields(buildFieldTableHtml({ 'ATM ID': '00000001' }), TPBANK_TMS_TEMPLATE.fields)
          .terminalNo,
      ).toBe('00000001');
      expect(
        parseTableFields(buildFieldTableHtml({ 'ATM ID': '1234567' }), TPBANK_TMS_TEMPLATE.fields)
          .terminalNo,
      ).toBeNull();
      expect(
        parseTableFields(buildFieldTableHtml({ 'ATM ID': '123456789' }), TPBANK_TMS_TEMPLATE.fields)
          .terminalNo,
      ).toBeNull();
      expect(
        parseTableFields(buildFieldTableHtml({ 'ATM ID': 'ABC12345' }), TPBANK_TMS_TEMPLATE.fields)
          .terminalNo,
      ).toBeNull();
    });

    it('falls back to regex search inside Reference number cell when first line is not an exact match', () => {
      const html = buildFieldTableHtml({
        'Reference number': 'Ticket ref: INC26120590000042 (urgent)',
      });
      expect(parseTableFields(html, TPBANK_TMS_TEMPLATE.fields).referenceNo).toBe(
        'INC26120590000042',
      );

      const missingHtml = buildFieldTableHtml({ 'Reference number': 'N/A' });
      expect(parseTableFields(missingHtml, TPBANK_TMS_TEMPLATE.fields).referenceNo).toBeNull();
    });

    it('detects primary contact phone with 9 to 11 digits starting with 0', () => {
      const validHtml = buildFieldTableHtml({
        Contact: 'A - N/A - a@example.com<br>B - 0900000001 - b@example.com',
      });
      const validFields = parseTableFields(validHtml, TPBANK_TMS_TEMPLATE.fields);
      expect(validFields.contacts).toHaveLength(2);
      expect(validFields.hasPrimaryContact).toBe(true);

      const tooShortHtml = buildFieldTableHtml({
        Contact: 'A - 01234567 - a@example.com',
      });
      expect(parseTableFields(tooShortHtml, TPBANK_TMS_TEMPLATE.fields).hasPrimaryContact).toBe(
        false,
      );

      const tooLongHtml = buildFieldTableHtml({
        Contact: 'A - 012345678901 - a@example.com',
      });
      expect(parseTableFields(tooLongHtml, TPBANK_TMS_TEMPLATE.fields).hasPrimaryContact).toBe(
        false,
      );
    });

    it('T05-07 keeps the phone when the email column is empty', () => {
      const html = buildFieldTableHtml({
        Contact: 'Nguyễn Văn A01 - 0900000001 - <br>Phòng 0900000002 - N/A - a02@example.com',
      });
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);

      expect(fields.contactLines).toEqual([
        {
          raw: 'Nguyễn Văn A01 - 0900000001 -',
          name: 'Nguyễn Văn A01',
          phone: '0900000001',
          email: null,
        },
        {
          raw: 'Phòng 0900000002 - N/A - a02@example.com',
          name: 'Phòng 0900000002',
          phone: null,
          email: 'a02@example.com',
        },
      ]);
      expect(fields.hasPrimaryContact).toBe(true);
    });

    it('T05-07 looks for the phone only in the phone column', () => {
      const html = buildFieldTableHtml({ Contact: 'Phòng 0900000001 - N/A - a01@example.com' });
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.hasPrimaryContact).toBe(false);
    });

    it('ignores List Events tables when 9-column field table is absent', () => {
      const html = '<table><tr><td>List Events</td></tr><tr><td>Event 1</td></tr></table>';
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.hasFieldTable).toBe(false);
      expect(fields.events).toEqual([]);
      expect(fields.eventsCount).toBe(0);
      expect(fields.emailType).toBe('NGUOI_NHAP');
    });

    /** `500000` stands for an amount of money. */
    const MONEY =
      '<table><tr><td>DENOM</td><td>AMT</td></tr><tr><td>500000</td><td>9</td></tr></table>';
    const eventsTable = (...rows: string[][]) =>
      `<table>${rows
        .map((cells) => `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`)
        .join('')}</table>`;

    it.each([
      ['Problem', buildFieldTableHtml({ Problem: `Line 1${MONEY}Line 2` })],
      ['Contact', buildFieldTableHtml({ Contact: `N/A${MONEY}` })],
      ['Address, inside a div', buildFieldTableHtml({ Address: `<div>1 Street${MONEY}</div>` })],
      [
        'the table of events',
        buildFieldTableHtml({}, FIELD_COLUMNS, eventsTable(['List Events'], [`Event 1${MONEY}`])),
      ],
    ])('keeps a table nested in %s out of the fields', (_name, html) => {
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.hasFieldTable).toBe(true);
      expectSafe(!JSON.stringify(fields).includes('500000'), 'the nested table is in the fields');
    });

    it('keeps the text around a nested table, as two lines', () => {
      const html = buildFieldTableHtml({
        'ATM ID': `0090${MONEY}0001`,
        Problem: `Line 1${MONEY}Line 2`,
      });
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expectSafe(
        isDeepStrictEqual(fields.problemLines, ['Line 1', 'Line 2']),
        'the lines are different',
      );
      expectSafe(fields.terminalNo === null, 'two halves of a code were joined');
    });

    it('knows a header by its words, whatever the lines and spaces between them', () => {
      const wrapped = FIELD_COLUMNS.map((column) => `<p>${column.replace(' ', '\r\n  ')}</p>`);
      const values = FIELD_COLUMNS.map(
        (column) => `<td>${column === 'ATM ID' ? '00900001' : ''}</td>`,
      );
      const html = `<table><tr>${wrapped.map((cell) => `<td>${cell}</td>`).join('')}</tr><tr>${values.join('')}</tr></table>`;
      const events = '<table><tr><td><div>&nbsp;List<br>Events</div></td></tr></table>';
      const fields = parseTableFields(html + events, TPBANK_TMS_TEMPLATE.fields);
      expect([fields.hasFieldTable, fields.eventsCount]).toEqual([true, 1]);
      expectSafe(fields.terminalNo === '00900001', 'the code of the device is different');
    });

    it('compares the name of a column in the template in the same way', () => {
      const { fields } = structuredClone(TPBANK_TMS_TEMPLATE);
      fields.terminal_no.column = ' ATM  ID ';
      const { terminalNo } = parseTableFields(buildFieldTableHtml(), fields);
      expectSafe(terminalNo === '00900001', 'the column was not found');
    });

    it('does not see "List Events" when a reader does not', () => {
      const rows = '<tr><td>DENOM</td></tr><tr><td>500000</td></tr>';
      const { eventsCount } = parseTableFields(
        buildFieldTableHtml(
          {},
          FIELD_COLUMNS,
          `<table><template><tr><td>List Events</td></tr></template>${rows}</table>`,
        ),
        TPBANK_TMS_TEMPLATE.fields,
      );
      expect(eventsCount).toBe(0);
    });

    it('takes a table as events only when "List Events" is alone in the first row', () => {
      const countWith = (...rows: string[][]) =>
        parseTableFields(
          buildFieldTableHtml({}, FIELD_COLUMNS, eventsTable(...rows)),
          TPBANK_TMS_TEMPLATE.fields,
        ).eventsCount;
      expect(countWith(['List Events'], ['Event 1'])).toBe(1);
      expect(countWith(['&nbsp;', ' List Events ', ''], ['Event 1'])).toBe(1);
      expect(countWith(['List Events', 'AMT'], ['DENOM', '500000'])).toBe(0);
      expect(countWith(['Events'], ['List Events'])).toBe(0);
    });

    it('treats a 9-column header table with fewer than 2 rows as missing field table', () => {
      const headers = FIELD_COLUMNS.map((c) => `<th>${c}</th>`).join('');
      const html = `<table><tr>${headers}</tr></table>`;
      expect(parseTableFields(html, TPBANK_TMS_TEMPLATE.fields).hasFieldTable).toBe(false);
    });

    it('handles missing ATM NAME tokens and preserves raw towerCell and problemLines', () => {
      const html = buildFieldTableHtml({
        'ATM NAME': 'crs',
        Address: 'Line 1<br>Line 2',
        Problem: 'First problem line<br>Second note line',
        Tower: '  Left note  ',
      });
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.machineType).toBe('CRS');
      expect(fields.locationTag).toBe('');
      expect(fields.address).toBe('Line 1\nLine 2');
      expect(fields.problemLines).toEqual(['First problem line', 'Second note line']);
      expect(fields.problemFirstLine).toBe('First problem line');
      expect(fields.towerCell).toContain('Left note');
    });

    it('handles empty Step and empty Contact cells', () => {
      const html = buildFieldTableHtml({ Step: '&nbsp;  ', Contact: '' });
      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);

      expect(fields.hasFieldTable).toBe(true);
      expect(fields.step).toBe('');
      expect(fields.stepRaw).toBe('');
      expect(fields.stepMultiLine).toBe(false);
      expect(fields.stepValid).toBe(false);
      expect(fields.contacts).toEqual([]);
      expect(fields.hasPrimaryContact).toBe(false);
    });

    it('rejects a table whose header row contains duplicate column names', () => {
      const duplicateHeaders = [
        'ATM ID',
        'ATM ID',
        'Address',
        'Contact',
        'Reference number',
        'Start Date',
        'Problem',
        'Tower',
        'Step',
      ];
      const html = buildFieldTableHtml({}, duplicateHeaders);

      expect(parseTableFields(html, TPBANK_TMS_TEMPLATE.fields).hasFieldTable).toBe(false);
    });

    it('recognizes the 9-column field table even when preceded by another table', () => {
      const fieldTableOnly = buildFieldTableHtml({
        'ATM ID': '60900099',
        'Reference number': 'INC26120990000099',
      })
        .replace('<html><body>', '')
        .replace('</body></html>', '');
      const html = [
        '<html><body>',
        '<table><tr><td>Banner</td><td>Notice</td></tr><tr><td>Info</td><td>Value</td></tr></table>',
        fieldTableOnly,
        '</body></html>',
      ].join('');

      const fields = parseTableFields(html, TPBANK_TMS_TEMPLATE.fields);
      expect(fields.hasFieldTable).toBe(true);
      expect(fields.terminalNo).toBe('60900099');
      expect(fields.referenceNo).toBe('INC26120990000099');
    });

    it('still extracts table fields in processBatch when filter_action is HANG_DOI_TAY (e.g. DMARC fail)', async () => {
      const htmlBody = buildFieldTableHtml({
        'ATM ID': '80900077',
        'ATM NAME': 'VTM HCM CHI NHANH 77',
        'Reference number': 'INC26120990000077',
        Step: 'Assigned',
      });
      const raw = Buffer.from(
        [
          'From: TMS Sender <support.vhml@tpb.com.vn>',
          'To: alerts@example.com',
          'Subject: TPBank KPSC VTM HCM 80900077 synthetic dmarc fail',
          'Date: Wed, 09 Dec 2026 10:00:00 +0700',
          'Authentication-Results: mx.example.com; spf=softfail; dkim=fail; dmarc=fail',
          'MIME-Version: 1.0',
          'Content-Type: text/html; charset=UTF-8',
          '',
          htmlBody,
        ].join('\r\n'),
        'utf8',
      );

      const [outcome] = await processBatch([{ file: 'synth-dmarc.eml', raw }], TPBANK_TMS_CONFIG);
      expect(outcome).toBeDefined();
      expect(outcome?.filter.action).toBe('HANG_DOI_TAY');
      expect(outcome?.filter.reason).toBe('XAC_THUC_THAT_BAI');
      expect(outcome?.table.hasFieldTable).toBe(true);
      expect(outcome?.table.terminalNo).toBe('80900077');
      expect(outcome?.table.referenceNo).toBe('INC26120990000077');
      expect(outcome?.table.machineType).toBe('VTM');
      expect(outcome?.table.locationTag).toBe('HCM');
      expect(outcome?.table.step).toBe('Assigned');
    });
  });
});

describe('parseTableFields theo cấu hình mẫu', () => {
  const renamedFields = () => {
    const fields = structuredClone(TPBANK_TMS_TEMPLATE.fields);
    fields.terminal_no.column = 'Terminal';
    return fields;
  };
  const renamedHeaders = FIELD_COLUMNS.map((c) => (c === 'ATM ID' ? 'Terminal' : c));

  it('T04-03 reads terminalNo from the column named by the template', () => {
    const html = buildFieldTableHtml({ Terminal: '00900001' }, renamedHeaders);
    const fields = parseTableFields(html, renamedFields());

    expect(fields.hasFieldTable).toBe(true);
    expect(fields.terminalNo).toBe('00900001');
  });

  it('T04-04 rejects a table that still uses the old column name', () => {
    const fields = parseTableFields(buildFieldTableHtml(), renamedFields());

    expect(fields.hasFieldTable).toBe(false);
    expect(fields.terminalNo).toBeNull();
  });

  it('T04-05a reads terminalNo with the regex of the template', () => {
    const template = structuredClone(TPBANK_TMS_TEMPLATE.fields);
    template.terminal_no.regex = '^(\\d{6})$';

    const six = parseTableFields(buildFieldTableHtml({ 'ATM ID': '900001' }), template);
    const eight = parseTableFields(buildFieldTableHtml({ 'ATM ID': '00900001' }), template);

    expect(six.terminalNo).toBe('900001');
    expect(eight.hasFieldTable).toBe(true);
    expect(eight.terminalNo).toBeNull();
  });

  it('T04-05b turns an empty referenceNo capture into null', () => {
    const template = structuredClone(TPBANK_TMS_TEMPLATE.fields);
    template.reference_no.regex = '^(X?)';

    const fields = parseTableFields(buildFieldTableHtml({ 'Reference number': 'N/A' }), template);

    expect(fields.hasFieldTable).toBe(true);
    expect(fields.referenceNo).toBeNull();
  });

  it('T04-05c reads referenceNo with the regex and group of the template', () => {
    const template = structuredClone(TPBANK_TMS_TEMPLATE.fields);
    const html = buildFieldTableHtml({ 'Reference number': 'X123' });

    template.reference_no.regex = '^(X?)';
    expect(parseTableFields(html, template).referenceNo).toBe('X');

    template.reference_no.regex = '^(X)(\\d+)$';
    template.reference_no.group = 2;
    expect(parseTableFields(html, template).referenceNo).toBe('123');
  });

  it('T04-06 checks the step against the allowed list of the template', () => {
    const template = structuredClone(TPBANK_TMS_TEMPLATE.fields);
    template.step.allowed = template.step.allowed.filter((step) => step !== 'Arrived');
    const html = buildFieldTableHtml({ Step: 'Arrived' });

    expect(parseTableFields(html, TPBANK_TMS_TEMPLATE.fields).stepValid).toBe(true);
    const fields = parseTableFields(html, template);
    expect(fields.step).toBe('Arrived');
    expect(fields.stepValid).toBe(false);
  });

  it('T04-08 [Hồi quy] reads referenceNo from the second line of the cell', () => {
    const html = buildFieldTableHtml({ 'Reference number': 'Ghi chu<br>INC26120590000042' });

    expect(parseTableFields(html, TPBANK_TMS_TEMPLATE.fields).referenceNo).toBe(
      'INC26120590000042',
    );
  });
});
