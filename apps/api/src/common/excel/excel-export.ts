import writeXlsxFile, { type Cell, type Row } from 'write-excel-file/node';
import type { ColumnSpec } from './excel-import.js';

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function writeSheet(
  columns: readonly ColumnSpec[],
  rows: readonly Record<string, string | null>[],
): Promise<Buffer> {
  const headerRow: Row = columns.map((col) => ({
    value: col.header,
    type: String,
    fontWeight: 'bold' as const,
  }));

  const dataRows: Row[] = rows.map((row) =>
    columns.map((col): Cell => {
      const value = row[col.key] ?? null;
      if (value === null) {
        return null;
      }
      if (col.textOnly) {
        return {
          value,
          type: String,
          format: '@',
        };
      }
      return {
        value,
        type: String,
      };
    }),
  );

  return writeXlsxFile([headerRow, ...dataRows]).toBuffer();
}
