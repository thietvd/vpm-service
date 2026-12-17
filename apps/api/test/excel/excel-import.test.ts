import { describe, expect, it } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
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
    expect(rows).toEqual([
      {
        row: 2,
        cells: {
          serial_no: '00123',
          install_date: '2026-12-12',
        },
        errors: [],
      },
    ]);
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
    expect(detailed.rows).toHaveLength(1);
    expect(detailed.rows[0]).toEqual({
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
    });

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

    await expect(parseSheet(twoCellsRow1Buf, MODULE_IMPORT_COLUMNS)).rejects.toMatchObject({
      status: 400,
      code: 'MISSING_COLUMN',
    });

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

    await expect(parseSheet(missingRequiredRow2Buf, MODULE_IMPORT_COLUMNS)).rejects.toMatchObject({
      status: 400,
      code: 'MISSING_COLUMN',
    });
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

    await expect(parseSheet(dupBuf, MODULE_IMPORT_COLUMNS)).rejects.toMatchObject({
      status: 400,
      code: 'DUPLICATE_COLUMN',
    });

    // Row 1 = only Equipment S/N, Row 2 = data M1 -> 400 MISSING_COLUMN
    const singleColBuf = await buildXlsx([
      [{ value: 'Equipment S/N', type: String }],
      [{ value: 'M1', type: String }],
    ]);

    await expect(parseSheet(singleColBuf, MODULE_IMPORT_COLUMNS)).rejects.toMatchObject({
      status: 400,
      code: 'MISSING_COLUMN',
    });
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
      expect(kind.columns.filter((c) => c.textOnly).map((c) => c.key)).toEqual(
        kind.expectedTextOnlyKeys,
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

        expect(rows).toHaveLength(4);
        expect(rows[0]?.row).toBe(2);
        expect(rows[0]?.cells[targetKey]).toBeNull();
        expect(rows[0]?.errors).toEqual([
          expect.objectContaining({
            row: 2,
            column: targetKey,
            code: 'CELL_MUST_BE_TEXT',
          }),
        ]);
        expect(rows[1]?.cells[targetKey]).toBe('00123');
        expect(rows[1]?.errors).toEqual([]);
        expect(rows[2]?.cells[targetKey]).toBe('00123');
        expect(rows[2]?.errors).toEqual([]);
        // Single-pass normalizeText: "' 'SN01" -> "'SN01" (NOT "SN01")
        expect(rows[3]?.cells[targetKey]).toBe("'SN01");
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
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      row: 3,
      cells: { serial_no: 'SN01', bios_password: " 'abc " },
      errors: [],
    });
    expect(rows[1]).toEqual({
      row: 5,
      cells: { serial_no: 'SN02', bios_password: '1234' },
      errors: [],
    });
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

    await expect(parseSheetDetailed(buf, cols, { maxDataRows: 2 })).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_FAILED',
    });
    expect(EXCEL_MAX_DATA_ROWS).toBe(20_000);
  });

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
    expect(parsed).toEqual([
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
    ]);
  });

  it('assertSafeZipArchive rejects ZIP bombs (>50MB entry, >100MB total, >200 entries, encrypted, corrupt EOCD, ZIP64)', () => {
    function buildSyntheticZip(
      entries: Array<{ name: string; uncompressedSize: number; flags?: number; extra?: Buffer }>,
    ): Buffer {
      const localParts: Buffer[] = [];
      const cdParts: Buffer[] = [];
      let localOffset = 0;

      for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const extra = entry.extra ?? Buffer.alloc(0);
        const flags = entry.flags ?? 0;

        // Minimal local file header (30 bytes + name)
        const lfh = Buffer.alloc(30 + nameBuf.length);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(flags, 6);
        lfh.writeUInt32LE(entry.uncompressedSize, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(lfh, 30);
        localParts.push(lfh);

        // Central directory header (46 bytes + name + extra)
        const cdh = Buffer.alloc(46 + nameBuf.length + extra.length);
        cdh.writeUInt32LE(0x02014b50, 0);
        cdh.writeUInt16LE(20, 4);
        cdh.writeUInt16LE(20, 6);
        cdh.writeUInt16LE(flags, 8);
        cdh.writeUInt32LE(0, 20); // compressed size
        cdh.writeUInt32LE(entry.uncompressedSize, 24);
        cdh.writeUInt16LE(nameBuf.length, 28);
        cdh.writeUInt16LE(extra.length, 30);
        cdh.writeUInt16LE(0, 32);
        cdh.writeUInt32LE(localOffset, 42);
        nameBuf.copy(cdh, 46);
        extra.copy(cdh, 46 + nameBuf.length);
        cdParts.push(cdh);

        localOffset += lfh.length;
      }

      const cdBuf = Buffer.concat(cdParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(localOffset, 16);
      eocd.writeUInt16LE(0, 20);

      return Buffer.concat([...localParts, cdBuf, eocd]);
    }

    // Valid small ZIP passes
    const okZip = buildSyntheticZip([{ name: 'xl/workbook.xml', uncompressedSize: 1024 }]);
    expect(() => assertSafeZipArchive(okZip)).not.toThrow();

    // Entry > 50 MB -> 400 VALIDATION_FAILED
    const bigEntryZip = buildSyntheticZip([
      { name: 'xl/sheet1.xml', uncompressedSize: ZIP_MAX_ENTRY_UNCOMPRESSED_BYTES + 1 },
    ]);
    expect(() => assertSafeZipArchive(bigEntryZip)).toThrow(ApiError);
    try {
      assertSafeZipArchive(bigEntryZip);
    } catch (e) {
      expect(e).toMatchObject({ status: 400, code: 'VALIDATION_FAILED' });
    }

    // Total > 100 MB (3 × 40 MB = 120 MB) -> 400 VALIDATION_FAILED
    const bigTotalZip = buildSyntheticZip([
      { name: 'a.xml', uncompressedSize: 40 * 1024 * 1024 },
      { name: 'b.xml', uncompressedSize: 40 * 1024 * 1024 },
      { name: 'c.xml', uncompressedSize: 40 * 1024 * 1024 },
    ]);
    expect(ZIP_MAX_TOTAL_UNCOMPRESSED_BYTES).toBe(100 * 1024 * 1024);
    expect(() => assertSafeZipArchive(bigTotalZip)).toThrow(ApiError);

    // > 200 entries -> 400 VALIDATION_FAILED
    const tooManyEntriesZip = buildSyntheticZip(
      Array.from({ length: ZIP_MAX_ENTRIES + 1 }, (_, i) => ({
        name: `f${i}.xml`,
        uncompressedSize: 10,
      })),
    );
    expect(() => assertSafeZipArchive(tooManyEntriesZip)).toThrow(ApiError);

    // Encrypted entry -> 400 VALIDATION_FAILED
    const encryptedZip = buildSyntheticZip([
      { name: 'secret.xml', uncompressedSize: 100, flags: 0x0001 },
    ]);
    expect(() => assertSafeZipArchive(encryptedZip)).toThrow(ApiError);

    // ZIP64 extra field -> 400 VALIDATION_FAILED
    const zip64Extra = Buffer.alloc(12);
    zip64Extra.writeUInt16LE(0x0001, 0);
    zip64Extra.writeUInt16LE(8, 2);
    const zip64Zip = buildSyntheticZip([
      { name: 'z64.xml', uncompressedSize: 100, extra: zip64Extra },
    ]);
    expect(() => assertSafeZipArchive(zip64Zip)).toThrow(ApiError);

    // Missing / corrupt EOCD -> 400 VALIDATION_FAILED
    const corruptEocd = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(30)]);
    expect(() => assertSafeZipArchive(corruptEocd)).toThrow(ApiError);
  });
});
