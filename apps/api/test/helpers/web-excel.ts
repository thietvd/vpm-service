import { readSheet } from 'read-excel-file/node';
import writeXlsxFile, { type Cell } from 'write-excel-file/node';

/** Giá trị một ô của sổ Excel dùng trong e2e. `e2e/real/fixture.ts` khai lại cùng kiểu này. */
export type ExcelCell = string | number | boolean | Date | null;

function toCell(value: ExcelCell): Cell {
  if (value === null) {
    return null;
  }
  if (typeof value === 'string') {
    // Ô kiểu Text, để mã có số 0 ở đầu không thành số.
    return { value, type: String, format: '@' };
  }
  if (typeof value === 'number') {
    return { value, type: Number };
  }
  if (typeof value === 'boolean') {
    return { value, type: Boolean };
  }
  return { value, type: Date, format: 'yyyy-mm-dd' };
}

export async function makeWorkbookBuffer(rows: readonly (readonly ExcelCell[])[]): Promise<Buffer> {
  return writeXlsxFile(rows.map((row) => row.map(toCell))).toBuffer();
}

export async function readWorkbookRows(file: Uint8Array): Promise<ExcelCell[][]> {
  return readSheet(Buffer.from(file), { trim: false });
}
