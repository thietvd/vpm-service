import { describe, expect, it } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { expectSafeEqual, expectSafeRejects } from '../../../web/test/helpers/safe-expect.js';
import { writeSheet } from '../../src/common/excel/excel-export.js';
import {
  EXCEL_MAX_DATA_ROWS,
  parseSheet,
  parseSheetDetailed,
  type ColumnSpec,
} from '../../src/common/excel/excel-import.js';
import { ApiError } from '../../src/common/errors.js';
import {
  assertSafeZipArchive,
  ZIP_MAX_ENTRIES,
  ZIP_MAX_ENTRY_UNCOMPRESSED_BYTES,
  ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES,
} from '../../src/common/excel/upload.js';
import {
  CONTACT_IMPORT_COLUMNS,
  EQUIPMENT_IMPORT_COLUMNS,
  MODULE_IMPORT_COLUMNS,
} from '../../src/modules/m3-equipment/import-columns.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeMatch } from '../helpers/auth-assertions.js';

async function buildXlsx(rows: Row[]): Promise<Buffer> {
  return writeXlsxFile(rows).toBuffer();
}

describe('Shared Excel import/export (parseSheet & writeSheet)', () => {
  it('matches mixed key/Vietnamese header/aliases case-insensitively, trims headers, ignores unknown columns, formats dates', async () => {
    const columns: ColumnSpec[] = [
      { key: 'serial_no', header: 'Số seri (S/N)', required: true, textOnly: true },
      { key: 'install_date', header: 'Ngày lắp đặt', required: false },
    ];

    const buf = await buildXlsx([
      [
        { value: ' Serial_No ', type: String },
        { value: 'Ngày lắp đặt', type: String },
        { value: 'Lạ', type: String },
      ],
      [
        { value: '00123', type: String, format: '@' },
        { value: new Date(Date.UTC(2026, 11, 12)), type: Date, format: 'yyyy-mm-dd' },
        { value: 'X', type: String },
      ],
    ]);

    const rows = await parseSheet(buf, columns);
    expectSafeEqual(
      rows,
      [
        {
          row: 2,
          cells: {
            serial_no: '00123',
            install_date: '2026-12-12',
          },
          errors: [],
        },
      ],
      'rows must match the expected value (value withheld)',
    );
  });

  it('selects row 2 as header ONLY when row 1 has exactly 1 text cell and row 2 matches all required columns', async () => {
    // Row 1: only "Báo cáo". Row 2: Equipment S/N, sparepart_code, Mô tả.
    const validRow2Buf = await buildXlsx([
      [{ value: 'Báo cáo', type: String }],
      [
        { value: 'Equipment S/N', type: String },
        { value: 'sparepart_code', type: String },
        { value: 'Mô tả', type: String },
      ],
      [
        { value: '00123', type: String, format: '@' },
        { value: 'P01', type: String, format: '@' },
        { value: 'Bo nguon', type: String },
      ],
    ]);

    const detailed = await parseSheetDetailed(validRow2Buf, MODULE_IMPORT_COLUMNS);
    expect(detailed.headerRow).toBe(2);
    expect(detailed.rows.length).toBe(1);
    expectSafeEqual(
      detailed.rows[0],
      {
        row: 3,
        cells: {
          equipment_serial_no: '00123',
          sparepart_code: 'P01',
          serial_no: null,
          description: 'Bo nguon',
          brand: null,
          model_type: null,
          factory_serial_no: null,
          hardware_version: null,
          software_version: null,
          made_date: null,
          warranty_start: null,
          warranty_end: null,
        },
        errors: [],
      },
      'detailed.rows[0] must match the expected value (value withheld)',
    );

    // Adding a second cell "X" to row 1 -> selects row 1 -> 400 MISSING_COLUMN
    const twoCellsRow1Buf = await buildXlsx([
      [
        { value: 'Báo cáo', type: String },
        { value: 'X', type: String },
      ],
      [
        { value: 'Equipment S/N', type: String },
        { value: 'sparepart_code', type: String },
        { value: 'Mô tả', type: String },
      ],
      [
        { value: '00123', type: String, format: '@' },
        { value: 'P01', type: String, format: '@' },
        { value: 'Bo nguon', type: String },
      ],
    ]);

    await expectSafeRejects(
      parseSheet(twoCellsRow1Buf, MODULE_IMPORT_COLUMNS),
      {
        status: 400,
        code: 'MISSING_COLUMN',
      },
      'parseSheet twoCellsRow1Buf MODULE_IMPORT_COLUMNS must match the expected value (value withheld)',
    );

    // Dropping sparepart_code from row 2 -> selects row 1 -> 400 MISSING_COLUMN
    const missingRequiredRow2Buf = await buildXlsx([
      [{ value: 'Báo cáo', type: String }],
      [
        { value: 'Equipment S/N', type: String },
        { value: 'Mô tả', type: String },
      ],
      [
        { value: '00123', type: String, format: '@' },
        { value: 'Bo nguon', type: String },
      ],
    ]);

    await expectSafeRejects(
      parseSheet(missingRequiredRow2Buf, MODULE_IMPORT_COLUMNS),
      {
        status: 400,
        code: 'MISSING_COLUMN',
      },
      'parseSheet missingRequiredRow2Buf MODULE_IMPORT_COLUMNS must match the expected value (value withheld)',
    );
  });

  it('rejects duplicate columns on selected header row with 400 DUPLICATE_COLUMN and missing required with 400 MISSING_COLUMN', async () => {
    // Row 1 = Model, Row 2 = Equipment S/N, Part No., " sparepart_CODE " -> 400 DUPLICATE_COLUMN
    const dupBuf = await buildXlsx([
      [{ value: 'Model', type: String }],
      [
        { value: 'Equipment S/N', type: String },
        { value: 'Part No.', type: String },
        { value: ' sparepart_CODE ', type: String },
      ],
      [
        { value: 'M1', type: String },
        { value: 'P1', type: String },
        { value: 'P2', type: String },
      ],
    ]);

    await expectSafeRejects(
      parseSheet(dupBuf, MODULE_IMPORT_COLUMNS),
      {
        status: 400,
        code: 'DUPLICATE_COLUMN',
      },
      'parseSheet dupBuf MODULE_IMPORT_COLUMNS must match the expected value (value withheld)',
    );

    // Row 1 = only Equipment S/N, Row 2 = data M1 -> 400 MISSING_COLUMN
    const singleColBuf = await buildXlsx([
      [{ value: 'Equipment S/N', type: String }],
      [{ value: 'M1', type: String }],
    ]);

    await expectSafeRejects(
      parseSheet(singleColBuf, MODULE_IMPORT_COLUMNS),
      {
        status: 400,
        code: 'MISSING_COLUMN',
      },
      'parseSheet singleColBuf MODULE_IMPORT_COLUMNS must match the expected value (value withheld)',
    );
  });

  it('flags numeric cells in every hardcoded textOnly column of all 3 import kinds with CELL_MUST_BE_TEXT and normalizes strings once', async () => {
    // Hardcoded independently of import-columns.ts so removing textOnly from ANY column fails this test (Item 15).
    const kinds: Array<{
      name: string;
      columns: readonly ColumnSpec[];
      expectedTextOnlyKeys: readonly string[];
      requiredDefaults: Record<string, string>;
    }> = [
      {
        name: 'equipment',
        columns: EQUIPMENT_IMPORT_COLUMNS,
        expectedTextOnlyKeys: ['serial_no', 'terminal_no', 'contract_no'],
        requiredDefaults: {
          serial_no: 'SN001',
          customer_name: 'KH A',
          station_name: 'HN',
        },
      },
      {
        name: 'modules',
        columns: MODULE_IMPORT_COLUMNS,
        expectedTextOnlyKeys: ['equipment_serial_no', 'sparepart_code', 'serial_no'],
        requiredDefaults: {
          equipment_serial_no: 'SN001',
          sparepart_code: 'SP001',
        },
      },
      {
        name: 'contacts',
        columns: CONTACT_IMPORT_COLUMNS,
        expectedTextOnlyKeys: ['equipment_serial_no'],
        requiredDefaults: {
          equipment_serial_no: 'SN001',
          name: 'Nguyen A',
          gender: 'MALE',
          mobile_phone: '0900000123',
        },
      },
    ];

    for (const kind of kinds) {
      expectSafeEqual(
        kind.columns.filter((c) => c.textOnly).map((c) => c.key),
        kind.expectedTextOnlyKeys,
        'kind.columns.filter c must match the expected value (value withheld)',
      );

      for (const targetKey of kind.expectedTextOnlyKeys) {
        const headers = kind.columns.map((c) => ({ value: c.key, type: String }));
        const numRow: Row = kind.columns.map((c) => {
          if (c.key === targetKey) {
            return { value: 123, type: Number };
          }
          const def = kind.requiredDefaults[c.key];
          return def !== undefined ? { value: def, type: String, format: '@' } : null;
        });
        const strRow1: Row = kind.columns.map((c) => {
          if (c.key === targetKey) {
            return { value: '00123', type: String, format: '@' };
          }
          const def = kind.requiredDefaults[c.key];
          return def !== undefined ? { value: def, type: String, format: '@' } : null;
        });
        const strRow2: Row = kind.columns.map((c) => {
          if (c.key === targetKey) {
            return { value: "  ''00123 ", type: String, format: '@' };
          }
          const def = kind.requiredDefaults[c.key];
          return def !== undefined ? { value: def, type: String, format: '@' } : null;
        });
        const singlePassRow: Row = kind.columns.map((c) => {
          if (c.key === targetKey) {
            return { value: "' 'SN01", type: String, format: '@' };
          }
          const def = kind.requiredDefaults[c.key];
          return def !== undefined ? { value: def, type: String, format: '@' } : null;
        });

        const buf = await buildXlsx([headers, numRow, strRow1, strRow2, singlePassRow]);
        const rows = await parseSheet(buf, kind.columns);

        expect(rows.length).toBe(4);
        expect(rows[0]?.row).toBe(2);
        expectSafe(
          Object.is(rows[0]?.cells[targetKey], null),
          'rows[0].cells[targetKey] must match the expected value (value withheld)',
        );
        expectSafeEqual(
          rows[0]?.errors,
          [
            expect.objectContaining({
              row: 2,
              column: targetKey,
              code: 'CELL_MUST_BE_TEXT',
            }),
          ],
          'rows[0].errors must match the expected value (value withheld)',
        );
        expectSafe(
          Object.is(rows[1]?.cells[targetKey], '00123'),
          'rows[1].cells[targetKey] must match the expected value (value withheld)',
        );
        expectSafeEqual(
          rows[1]?.errors,
          [],
          'rows[1].errors must match the expected value (value withheld)',
        );
        expectSafe(
          Object.is(rows[2]?.cells[targetKey], '00123'),
          'rows[2].cells[targetKey] must match the expected value (value withheld)',
        );
        expectSafeEqual(
          rows[2]?.errors,
          [],
          'rows[2].errors must match the expected value (value withheld)',
        );
        // Single-pass normalizeText: "' 'SN01" -> "'SN01" (NOT "SN01")
        expectSafe(
          Object.is(rows[3]?.cells[targetKey], "'SN01"),
          'rows[3].cells[targetKey] must match the expected value (value withheld)',
        );
      }
    }
  });

  it('preserves real Excel row numbers when skipping blank rows and keeps bios_password verbatim', async () => {
    const columns: ColumnSpec[] = [
      { key: 'serial_no', header: 'Số seri', required: true, textOnly: true },
      { key: 'bios_password', header: 'Mật khẩu BIOS', required: false, verbatim: true },
    ];

    const buf = await buildXlsx([
      [
        { value: 'serial_no', type: String },
        { value: 'bios_password', type: String },
      ],
      [null, null],
      [
        { value: 'SN01', type: String, format: '@' },
        { value: " 'abc ", type: String },
      ],
      [
        { value: '   ', type: String },
        { value: '', type: String },
      ],
      [
        { value: 'SN02', type: String, format: '@' },
        { value: '1234', type: String },
      ],
    ]);

    const rows = await parseSheet(buf, columns);
    expect(rows.length).toBe(2);
    expectSafeEqual(
      rows[0],
      {
        row: 3,
        cells: { serial_no: 'SN01', bios_password: " 'abc " },
        errors: [],
      },
      'row 3 must keep bios_password verbatim',
    );
    expectSafeEqual(
      rows[1],
      {
        row: 5,
        cells: { serial_no: 'SN02', bios_password: '1234' },
        errors: [],
      },
      'row 5 must keep bios_password verbatim',
    );
  });

  it('throws 400 VALIDATION_FAILED when file is corrupted or exceeds maxDataRows', async () => {
    await expect(
      parseSheet(Buffer.from('not an xlsx zip'), MODULE_IMPORT_COLUMNS),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError && err.status === 400 && err.code === 'VALIDATION_FAILED',
    );

    const cols: ColumnSpec[] = [{ key: 'a', header: 'A', required: true }];
    const buf = await buildXlsx([
      [{ value: 'A', type: String }],
      [{ value: '1', type: String }],
      [{ value: '2', type: String }],
      [{ value: '3', type: String }],
    ]);

    await expectSafeRejects(
      parseSheetDetailed(buf, cols, { maxDataRows: 2 }),
      {
        status: 400,
        code: 'VALIDATION_FAILED',
      },
      'parseSheetDetailed buf cols maxDataRows 2 must match the expected value (value withheld)',
    );
    expect(EXCEL_MAX_DATA_ROWS).toBe(20_000);
  });

  it('T03-06: accepts 20,000 data rows interleaved with blank rows and rejects 20,001 data rows', async () => {
    const cols: ColumnSpec[] = [{ key: 'serial_no', header: 'Số seri', required: true }];
    const header: Row = [{ value: 'Số seri', type: String }];

    const rows20k: Row[] = [header];
    const expected20k: Array<{ row: number; serial: string }> = [];
    for (let i = 1; i <= EXCEL_MAX_DATA_ROWS; i += 1) {
      const serial = `SN${i}`;
      rows20k.push([{ value: serial, type: String, format: '@' }]);
      expected20k.push({ row: rows20k.length, serial });
      if (i % 1_000 === 0) {
        rows20k.push([i % 2_000 === 0 ? { value: '   ', type: String } : null]);
      }
    }

    const buf20k = await buildXlsx(rows20k);
    const parsed20k = await parseSheet(buf20k, cols);
    expect(parsed20k.length).toBe(EXCEL_MAX_DATA_ROWS);

    const firstMismatchIdx = expected20k.findIndex((exp, idx) => {
      const actual = parsed20k[idx];
      return (
        actual === undefined ||
        actual.row !== exp.row ||
        actual.cells['serial_no'] !== exp.serial ||
        Object.keys(actual.cells).length !== 1 ||
        actual.errors.length !== 0
      );
    });
    expect(firstMismatchIdx, `first mismatched row index: ${firstMismatchIdx}`).toBe(-1);

    const rows20kPlus1: Row[] = [
      ...rows20k,
      [{ value: `SN${EXCEL_MAX_DATA_ROWS + 1}`, type: String, format: '@' }],
    ];
    const buf20kPlus1 = await buildXlsx(rows20kPlus1);
    const overLimitErr = await parseSheet(buf20kPlus1, cols).then(
      () => null,
      (err: unknown) => err,
    );
    expect(overLimitErr).toBeInstanceOf(ApiError);
    expectSafeMatch(
      overLimitErr,
      {
        status: 400,
        code: 'VALIDATION_FAILED',
        message: `File exceeds maximum allowed ${EXCEL_MAX_DATA_ROWS} data rows`,
      },
      'overLimitErr must match the expected value (value withheld)',
    );
  }, 30_000);

  it('writeSheet writes Vietnamese headers and textOnly columns with Text format preserving leading zeros', async () => {
    const cols: ColumnSpec[] = [
      { key: 'serial_no', header: 'Số seri (S/N)', required: true, textOnly: true },
      { key: 'terminal_no', header: 'Mã máy (Terminal No.)', required: false, textOnly: true },
      { key: 'note', header: 'Ghi chú', required: false },
    ];

    const buf = await writeSheet(cols, [
      { serial_no: '00099', terminal_no: '00123', note: 'Máy mẫu' },
      { serial_no: '00100', terminal_no: null, note: null },
    ]);

    const parsed = await parseSheet(buf, cols);
    expectSafeEqual(
      parsed,
      [
        {
          row: 2,
          cells: { serial_no: '00099', terminal_no: '00123', note: 'Máy mẫu' },
          errors: [],
        },
        {
          row: 3,
          cells: { serial_no: '00100', terminal_no: null, note: null },
          errors: [],
        },
      ],
      'parsed must match the expected value (value withheld)',
    );
  });

  it('assertSafeZipArchive accepts writeSheet output and rejects ZIP bombs, LFH mismatches, prepended/gap data, ZIP64, and sentinels (Item 2)', async () => {
    interface SyntheticEntry {
      name: string;
      lfhName?: string;
      uncompressedSize: number;
      lfhUncompressedSize?: number;
      compressedSize?: number;
      lfhCompressedSize?: number;
      method?: number;
      lfhMethod?: number;
      flags?: number;
      lfhFlags?: number;
      lfhSignature?: number;
      extra?: Buffer;
      lfhExtra?: Buffer;
      comment?: Buffer;
      diskNumberStart?: number;
      overrideLocalOffset?: number;
      payload?: Buffer;
    }

    function buildSyntheticZip(
      entries: SyntheticEntry[],
      opts?: {
        prefix?: Buffer;
        gapBeforeEocd?: Buffer;
        overrideTotalEntries?: number;
        overrideCdSize?: number;
        overrideCdOffset?: number;
      },
    ): Buffer {
      const prefix = opts?.prefix ?? Buffer.alloc(0);
      const gapBeforeEocd = opts?.gapBeforeEocd ?? Buffer.alloc(0);
      const localParts: Buffer[] = [prefix];
      const cdParts: Buffer[] = [];
      let localOffset = prefix.length;

      for (const entry of entries) {
        const cdNameBuf = Buffer.from(entry.name, 'utf8');
        const lfhNameBuf = Buffer.from(entry.lfhName ?? entry.name, 'utf8');
        const cdExtra = entry.extra ?? Buffer.alloc(0);
        const comment = entry.comment ?? Buffer.alloc(0);
        const lfhExtra = entry.lfhExtra ?? Buffer.alloc(0);
        const cdFlags = entry.flags ?? 0;
        const lfhFlags = entry.lfhFlags ?? cdFlags;
        const cdMethod = entry.method ?? 0;
        const lfhMethod = entry.lfhMethod ?? cdMethod;
        const payload = entry.payload ?? Buffer.alloc(0);
        const cdCompSize = entry.compressedSize ?? payload.length;
        const lfhCompSize = entry.lfhCompressedSize ?? cdCompSize;
        const lfhUncompSize = entry.lfhUncompressedSize ?? entry.uncompressedSize;

        // Local file header (30 bytes + lfhName + lfhExtra) + payload
        const lfh = Buffer.alloc(30 + lfhNameBuf.length + lfhExtra.length);
        lfh.writeUInt32LE(entry.lfhSignature ?? 0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(lfhFlags, 6);
        lfh.writeUInt16LE(lfhMethod, 8);
        lfh.writeUInt32LE(lfhCompSize, 18);
        lfh.writeUInt32LE(lfhUncompSize, 22);
        lfh.writeUInt16LE(lfhNameBuf.length, 26);
        lfh.writeUInt16LE(lfhExtra.length, 28);
        lfhNameBuf.copy(lfh, 30);
        lfhExtra.copy(lfh, 30 + lfhNameBuf.length);
        localParts.push(lfh, payload);

        // Central directory header (46 bytes + cdName + cdExtra + comment)
        const cdh = Buffer.alloc(46 + cdNameBuf.length + cdExtra.length + comment.length);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(20, 4);
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(cdFlags, 8);
        cdh.writeUInt16LE(cdMethod, 10);
        cdh.writeUInt32LE(cdCompSize, 20);
        cdh.writeUInt32LE(entry.uncompressedSize, 24);
        cdh.writeUInt16LE(cdNameBuf.length, 28);
        cdh.writeUInt16LE(cdExtra.length, 30);
        cdh.writeUInt16LE(comment.length, 32);
        cdh.writeUInt16LE(entry.diskNumberStart ?? 0, 34);
        cdh.writeUInt32LE(entry.overrideLocalOffset ?? localOffset, 42);
        cdNameBuf.copy(cdh, 46);
        cdExtra.copy(cdh, 46 + cdNameBuf.length);
        comment.copy(cdh, 46 + cdNameBuf.length + cdExtra.length);
        cdParts.push(cdh);

        localOffset += lfh.length + payload.length;
      }

      const cdBuf = Buffer.concat(cdParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(opts?.overrideTotalEntries ?? entries.length, 8);
      eocd.writeUInt16LE(opts?.overrideTotalEntries ?? entries.length, 10);
      eocd.writeUInt32LE(opts?.overrideCdSize ?? cdBuf.length, 12);
      eocd.writeUInt32LE(opts?.overrideCdOffset ?? localOffset, 16);
      eocd.writeUInt16LE(0, 20);

      return Buffer.concat([...localParts, cdBuf, gapBeforeEocd, eocd]);
    }

    const expectValidationFailed = (buf: Buffer) => {
      let caught: unknown;
      try {
        assertSafeZipArchive(buf);
      } catch (err: unknown) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ApiError);
      expectSafeMatch(
        caught,
        { status: 400, code: 'VALIDATION_FAILED' },
        'caught must match the expected value (value withheld)',
      );
    };

    // 1. Real .xlsx produced by project's writeSheet MUST pass!
    const realWorkbook = await writeSheet(
      [
        { key: 'serial_no', header: 'Số seri (S/N)', required: true, textOnly: true },
        { key: 'note', header: 'Ghi chú', required: false },
      ],
      [{ serial_no: '00123', note: 'OK' }],
    );
    expect(() => assertSafeZipArchive(realWorkbook)).not.toThrow();

    // 2. With bit 3 set, each LFH size may be zero or match the central directory.
    const okZip = buildSyntheticZip([{ name: 'xl/workbook.xml', uncompressedSize: 1024 }]);
    expect(() => assertSafeZipArchive(okZip)).not.toThrow();

    const dataDescEntry = {
      name: 'xl/workbook.xml',
      flags: 0x0008,
      uncompressedSize: 1024,
      compressedSize: 4,
      payload: Buffer.alloc(4),
    };
    for (const lfhCompressedSize of [0, 4]) {
      for (const lfhUncompressedSize of [0, 1024]) {
        const zip = buildSyntheticZip([
          { ...dataDescEntry, lfhCompressedSize, lfhUncompressedSize },
        ]);
        expect(() => assertSafeZipArchive(zip)).not.toThrow();
      }
    }
    expectValidationFailed(
      buildSyntheticZip([{ ...dataDescEntry, lfhUncompressedSize: 60 * 1024 * 1024 }]),
    );
    expectValidationFailed(
      buildSyntheticZip([{ ...dataDescEntry, lfhCompressedSize: 0, lfhUncompressedSize: 1025 }]),
    );
    expectValidationFailed(
      buildSyntheticZip([{ ...dataDescEntry, lfhCompressedSize: 2, lfhUncompressedSize: 0 }]),
    );

    // 3. Entry > 50 MB -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([
        { name: 'xl/sheet1.xml', uncompressedSize: ZIP_MAX_ENTRY_UNCOMPRESSED_BYTES + 1 },
      ]),
    );

    // 4. Total > 100 MB (3 × 40 MB = 120 MB) -> 400 VALIDATION_FAILED
    expectSafe(
      Object.is(ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES, 100 * 1024 * 1024),
      'ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES must match the expected value (value withheld)',
    );
    expectValidationFailed(
      buildSyntheticZip([
        { name: 'a.xml', uncompressedSize: 40 * 1024 * 1024 },
        { name: 'b.xml', uncompressedSize: 40 * 1024 * 1024 },
        { name: 'c.xml', uncompressedSize: 40 * 1024 * 1024 },
      ]),
    );

    // 5. > 200 entries -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip(
        Array.from({ length: ZIP_MAX_ENTRIES + 1 }, (_, i) => ({
          name: `f${i}.xml`,
          uncompressedSize: 10,
        })),
      ),
    );

    // 6. Encrypted entry -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'secret.xml', uncompressedSize: 100, flags: 0x0001 }]),
    );

    // 7. ZIP64 extra field in CD AND in LFH -> 400 VALIDATION_FAILED
    const zip64Extra = Buffer.alloc(12);
    zip64Extra.writeUInt16LE(0x0001, 0);
    zip64Extra.writeUInt16LE(8, 2);
    expectValidationFailed(
      buildSyntheticZip([{ name: 'z64-cd.xml', uncompressedSize: 100, extra: zip64Extra }]),
    );
    expectValidationFailed(
      buildSyntheticZip([{ name: 'z64-lfh.xml', uncompressedSize: 100, lfhExtra: zip64Extra }]),
    );

    // 8. LFH bad signature -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10, lfhSignature: 0x12345678 }]),
    );

    // 9. LFH filename mismatch vs CD -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', lfhName: 'b.xml', uncompressedSize: 10 }]),
    );

    // 10. LFH compression method mismatch vs CD -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10, method: 8, lfhMethod: 0 }]),
    );

    // 11. LFH offset out of bounds -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10, overrideLocalOffset: 9999 }]),
    );

    // 12. Bit 3 OFF + LFH size mismatch (uncompressed AND compressed) -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([
        { name: 'a.xml', flags: 0, uncompressedSize: 100, lfhUncompressedSize: 999 },
      ]),
    );
    expectValidationFailed(
      buildSyntheticZip([
        {
          name: 'a.xml',
          flags: 0,
          uncompressedSize: 100,
          compressedSize: 4,
          lfhCompressedSize: 2,
          payload: Buffer.alloc(4),
        },
      ]),
    );

    // 13. Extra data prepended before first entry -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10 }], {
        prefix: Buffer.from('POLYGLOT_PREFIX'),
      }),
    );

    // 14. Extra data between CD and EOCD -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10 }], {
        gapBeforeEocd: Buffer.from('TRAILING_GAP_BYTES'),
      }),
    );

    // 15. The same signature at EOCD - 20 is harmless inside the last entry's comment.
    const zip64Locator = Buffer.alloc(20);
    zip64Locator.writeUInt32LE(0x07064b50, 0);
    zip64Locator.writeUInt32LE(1, 16); // Total number of disks
    const commentedZip = buildSyntheticZip([
      { name: 'a.xml', uncompressedSize: 10, comment: zip64Locator },
    ]);
    expect(() => assertSafeZipArchive(commentedZip)).not.toThrow();
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10 }], {
        gapBeforeEocd: zip64Locator,
      }),
    );
    // A real locator points to the ZIP64 EOCD immediately after the central directory.
    const baseZip = buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 0 }]);
    const eocd = baseZip.subarray(-22);
    const zip64Eocd = Buffer.alloc(56);
    zip64Eocd.writeUInt32LE(0x06064b50, 0);
    zip64Eocd.writeBigUInt64LE(44n, 4);
    zip64Eocd.writeUInt16LE(45, 12);
    zip64Eocd.writeUInt16LE(45, 14);
    zip64Eocd.writeBigUInt64LE(1n, 24);
    zip64Eocd.writeBigUInt64LE(1n, 32);
    zip64Eocd.writeBigUInt64LE(BigInt(eocd.readUInt32LE(12)), 40);
    zip64Eocd.writeBigUInt64LE(BigInt(eocd.readUInt32LE(16)), 48);
    zip64Locator.writeBigUInt64LE(BigInt(baseZip.length - eocd.length), 8);
    expectValidationFailed(
      Buffer.concat([baseZip.subarray(0, -22), zip64Eocd, zip64Locator, eocd]),
    );

    // 16. Sentinel fields (0xFFFFFFFF / 0xFFFF) -> 400 VALIDATION_FAILED
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10, overrideLocalOffset: 0xffffffff }]),
    );
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10, diskNumberStart: 0xffff }]),
    );
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10 }], {
        overrideTotalEntries: 0xffff,
      }),
    );
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10 }], {
        overrideCdSize: 0xffffffff,
      }),
    );
    expectValidationFailed(
      buildSyntheticZip([{ name: 'a.xml', uncompressedSize: 10 }], {
        overrideCdOffset: 0xffffffff,
      }),
    );

    // 17. Missing / corrupt EOCD -> 400 VALIDATION_FAILED
    const corruptEocd = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(30)]);
    expectValidationFailed(corruptEocd);
  });
});
