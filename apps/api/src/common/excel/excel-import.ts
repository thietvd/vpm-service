import { normalizeText, type ImportErrorItem } from '@vpm/shared';
import { readSheet, type CellValue, type Row } from 'read-excel-file/node';
import { ApiError } from '../errors.js';

export const EXCEL_MAX_DATA_ROWS = 20_000;

export interface ColumnSpec {
  key: string;
  header: string;
  aliases?: string[];
  required: boolean;
  textOnly?: boolean;
  verbatim?: boolean;
}

export interface ParsedRow {
  row: number;
  cells: Record<string, string | null>;
  errors: ImportErrorItem[];
}

export interface ParsedSheet {
  headerRow: number;
  presentColumns: Set<string>;
  rows: ParsedRow[];
}

export interface ParseSheetOptions {
  maxDataRows?: number;
  onHeadersParsed?: (presentColumns: ReadonlySet<string>) => void;
}

function normalizeHeader(value: string): string {
  return value.normalize('NFC').trim().toLowerCase();
}

function isEmptyRawCell(value: CellValue | null | undefined): boolean {
  if (value === null || value === undefined) {
    return true;
  }
  if (typeof value === 'string') {
    return value.trim().length === 0;
  }
  return false;
}

function hasExactlyOneTextCell(row: Row): boolean {
  let nonEmptyCount = 0;
  let singleIsText = false;
  for (const cell of row) {
    if (!isEmptyRawCell(cell)) {
      nonEmptyCount += 1;
      if (nonEmptyCount === 1 && typeof cell === 'string' && cell.trim().length > 0) {
        singleIsText = true;
      } else {
        singleIsText = false;
      }
    }
  }
  return nonEmptyCount === 1 && singleIsText;
}

function buildHeaderLookup(columns: readonly ColumnSpec[]): Map<string, ColumnSpec> {
  const map = new Map<string, ColumnSpec>();
  for (const col of columns) {
    map.set(normalizeHeader(col.header), col);
    map.set(normalizeHeader(col.key), col);
    if (col.aliases) {
      for (const alias of col.aliases) {
        map.set(normalizeHeader(alias), col);
      }
    }
  }
  return map;
}

function matchHeaderRow(
  row: Row,
  headerLookup: ReadonlyMap<string, ColumnSpec>,
): { matchedKeys: Set<string>; colIndexByKey: Map<string, number>; duplicateKey: string | null } {
  const matchedKeys = new Set<string>();
  const colIndexByKey = new Map<string, number>();
  let duplicateKey: string | null = null;

  for (let i = 0; i < row.length; i += 1) {
    const cell = row[i];
    if (typeof cell !== 'string') {
      continue;
    }
    const normalized = normalizeHeader(cell);
    if (normalized.length === 0) {
      continue;
    }
    const spec = headerLookup.get(normalized);
    if (!spec) {
      continue;
    }
    if (colIndexByKey.has(spec.key)) {
      if (duplicateKey === null) {
        duplicateKey = spec.key;
      }
    } else {
      colIndexByKey.set(spec.key, i);
      matchedKeys.add(spec.key);
    }
  }

  return { matchedKeys, colIndexByKey, duplicateKey };
}

function formatUtcDate(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    return 'INVALID_DATE';
  }
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isRowBlank(row: Row): boolean {
  for (const cell of row) {
    if (!isEmptyRawCell(cell)) {
      return false;
    }
  }
  return true;
}

export async function parseSheetDetailed(
  buf: Buffer,
  columns: readonly ColumnSpec[],
  opts?: ParseSheetOptions,
): Promise<ParsedSheet> {
  let rawRows: Row[];
  try {
    rawRows = await readSheet(buf, { trim: false });
  } catch {
    throw new ApiError(400, 'VALIDATION_FAILED', 'Unable to read Excel (.xlsx) file');
  }

  const maxDataRows = opts?.maxDataRows ?? EXCEL_MAX_DATA_ROWS;
  const headerLookup = buildHeaderLookup(columns);
  const requiredKeys = columns.filter((c) => c.required).map((c) => c.key);

  const row1: Row = rawRows[0] ?? [];
  const row2: Row | undefined = rawRows[1];

  let headerRowIndex = 0;
  let headerMatch = matchHeaderRow(row1, headerLookup);

  // Rule 2: Choose row 2 as header ONLY if row 1 has exactly 1 text cell (others empty)
  // AND row 2 matches all required columns.
  if (row2 !== undefined && hasExactlyOneTextCell(row1)) {
    const row2Match = matchHeaderRow(row2, headerLookup);
    const row2HasAllRequired = requiredKeys.every((k) => row2Match.matchedKeys.has(k));
    if (row2HasAllRequired) {
      headerRowIndex = 1;
      headerMatch = row2Match;
    }
  }

  if (headerMatch.duplicateKey !== null) {
    throw new ApiError(
      400,
      'DUPLICATE_COLUMN',
      `Duplicate column in header: ${headerMatch.duplicateKey}`,
      { column: headerMatch.duplicateKey },
    );
  }

  const missingRequired = requiredKeys.filter((k) => !headerMatch.matchedKeys.has(k));
  if (missingRequired.length > 0) {
    throw new ApiError(
      400,
      'MISSING_COLUMN',
      `Missing required column(s): ${missingRequired.join(', ')}`,
      { columns: missingRequired },
    );
  }

  opts?.onHeadersParsed?.(headerMatch.matchedKeys);

  const parsedRows: ParsedRow[] = [];

  for (let i = headerRowIndex + 1; i < rawRows.length; i += 1) {
    const rawRow = rawRows[i];
    if (!rawRow || isRowBlank(rawRow)) {
      continue;
    }

    if (parsedRows.length >= maxDataRows) {
      throw new ApiError(
        400,
        'VALIDATION_FAILED',
        `File exceeds maximum allowed ${maxDataRows} data rows`,
      );
    }

    const excelRow = i + 1;
    const cells: Record<string, string | null> = {};
    const errors: ImportErrorItem[] = [];

    for (const col of columns) {
      const colIndex = headerMatch.colIndexByKey.get(col.key);
      if (colIndex === undefined) {
        cells[col.key] = null;
        continue;
      }

      const rawCell = rawRow[colIndex];
      if (rawCell === null || rawCell === undefined) {
        cells[col.key] = null;
        continue;
      }

      if (typeof rawCell === 'number') {
        if (col.textOnly) {
          cells[col.key] = null;
          errors.push({
            row: excelRow,
            column: col.key,
            code: 'CELL_MUST_BE_TEXT',
            message: `Column '${col.key}' must be formatted as text`,
          });
        } else {
          cells[col.key] = String(rawCell);
        }
        continue;
      }

      if (rawCell instanceof Date) {
        cells[col.key] = formatUtcDate(rawCell);
        continue;
      }

      if (typeof rawCell === 'boolean') {
        cells[col.key] = rawCell ? 'true' : 'false';
        continue;
      }

      if (typeof rawCell === 'string') {
        if (col.verbatim) {
          cells[col.key] = rawCell.length === 0 ? null : rawCell;
        } else {
          cells[col.key] = normalizeText(rawCell);
        }
        continue;
      }

      cells[col.key] = null;
    }

    parsedRows.push({
      row: excelRow,
      cells,
      errors,
    });
  }

  return {
    headerRow: headerRowIndex + 1,
    presentColumns: headerMatch.matchedKeys,
    rows: parsedRows,
  };
}

export async function parseSheet(
  buf: Buffer,
  columns: readonly ColumnSpec[],
): Promise<ParsedRow[]> {
  const result = await parseSheetDetailed(buf, columns);
  return result.rows;
}
