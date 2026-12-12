import { TMS_STEPS } from '@vpm/shared';
import { cellLines, extractTables, type Table } from './html.js';
import type { TableFields } from './types.js';

export type { TableFields } from './types.js';

export const FIELD_COLUMNS = [
  'ATM ID',
  'ATM NAME',
  'Address',
  'Contact',
  'Reference number',
  'Start Date',
  'Problem',
  'Tower',
  'Step',
] as const;

type FieldColumn = (typeof FIELD_COLUMNS)[number];

const EXPECTED_COLUMN_KEYS = FIELD_COLUMNS.map((col) => col.toLowerCase());

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const VALID_STEPS: ReadonlySet<string> = new Set(TMS_STEPS);

function emptyTableFields(): TableFields {
  return {
    hasFieldTable: false,
    terminalNo: null,
    referenceNo: null,
    machineType: '',
    locationTag: '',
    address: '',
    contacts: [],
    hasPrimaryContact: false,
    stepRaw: '',
    step: '',
    stepMultiLine: false,
    stepValid: false,
    problemLines: [],
    problemFirstLine: '',
    towerCell: '',
    events: [],
    eventsCount: 0,
    emailType: 'NGUOI_NHAP',
    faultStartTime: null,
  };
}

function matchFieldTable(table: Table): Map<string, number> | null {
  if (table.length < 2) {
    return null;
  }
  const headerRow = table[0];
  if (!headerRow || headerRow.length !== FIELD_COLUMNS.length) {
    return null;
  }

  const colIndexByKey = new Map<string, number>();
  for (let i = 0; i < headerRow.length; i += 1) {
    const key = (headerRow[i] ?? '').trim().toLowerCase();
    if (colIndexByKey.has(key)) {
      return null;
    }
    colIndexByKey.set(key, i);
  }

  for (const expectedKey of EXPECTED_COLUMN_KEYS) {
    if (!colIndexByKey.has(expectedKey)) {
      return null;
    }
  }

  return colIndexByKey;
}

function parseStartDate(raw: string): string | null {
  const firstLine = cellLines(raw)[0] ?? '';
  const match = /^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(firstLine);
  if (!match) {
    return null;
  }

  const dayStr = match[1] ?? '';
  const monthStr = (match[2] ?? '').toLowerCase();
  const yearStr = match[3] ?? '';
  const hourStr = match[4] ?? '';
  const minStr = match[5] ?? '';
  const secStr = match[6] ?? '';

  const month = MONTHS[monthStr];
  if (month === undefined) {
    return null;
  }

  const day = Number(dayStr);
  const year = Number(yearStr);
  const hour = Number(hourStr);
  const minute = Number(minStr);
  const second = Number(secStr);

  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) {
    return null;
  }

  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  const monthPadded = String(month).padStart(2, '0');
  return `${yearStr}-${monthPadded}-${dayStr}T${hourStr}:${minStr}:${secStr}+07:00`;
}

function isListEventsTable(table: Table): boolean {
  const firstCell = table[0]?.[0];
  if (firstCell === undefined) {
    return false;
  }
  return firstCell.trim() === 'List Events';
}

export function parseTableFields(html: string): TableFields {
  if (!html) {
    return emptyTableFields();
  }

  const tables = extractTables(html);

  let fieldTable: Table | null = null;
  let colMap: Map<string, number> | null = null;

  for (const table of tables) {
    const matched = matchFieldTable(table);
    if (matched) {
      fieldTable = table;
      colMap = matched;
      break;
    }
  }

  if (!fieldTable || !colMap) {
    return emptyTableFields();
  }

  const valueRow = fieldTable[1] ?? [];
  const getCell = (column: FieldColumn): string => {
    const idx = colMap.get(column.toLowerCase());
    if (idx === undefined) {
      return '';
    }
    return valueRow[idx] ?? '';
  };

  const atmIdFirst = cellLines(getCell('ATM ID'))[0] ?? '';
  const terminalNo = /^\d{8}$/.test(atmIdFirst) ? atmIdFirst : null;

  const refCell = getCell('Reference number');
  const refFirst = cellLines(refCell)[0] ?? '';
  const referenceNo = /^[A-Z]{1,4}\d{10,16}$/.test(refFirst)
    ? refFirst
    : (/\b([A-Z]{1,4}\d{10,16})\b/.exec(refCell)?.[1] ?? null);

  const atmNameFirst = cellLines(getCell('ATM NAME'))[0] ?? '';
  const atmNameTokens = atmNameFirst ? atmNameFirst.split(/\s+/) : [];
  const machineType = (atmNameTokens[0] ?? '').toUpperCase();
  const locationTag = atmNameTokens[1] ?? '';

  const address = cellLines(getCell('Address')).join('\n');

  const contacts = cellLines(getCell('Contact'));
  const hasPrimaryContact = contacts.some((line) => /(?<!\d)0\d{8,10}(?!\d)/.test(line));

  const stepLines = cellLines(getCell('Step'));
  const stepRaw = stepLines.join('\n');
  const step = stepLines[stepLines.length - 1] ?? '';
  const stepMultiLine = stepLines.length > 1;
  const stepValid = VALID_STEPS.has(step);

  const problemLines = cellLines(getCell('Problem'));
  const problemFirstLine = problemLines[0] ?? '';

  const towerCell = getCell('Tower');

  const events = tables.filter(isListEventsTable);
  const eventsCount = events.length;
  const emailType = eventsCount > 0 ? 'TU_DONG' : 'NGUOI_NHAP';

  const faultStartTime = parseStartDate(getCell('Start Date'));

  return {
    hasFieldTable: true,
    terminalNo,
    referenceNo,
    machineType,
    locationTag,
    address,
    contacts,
    hasPrimaryContact,
    stepRaw,
    step,
    stepMultiLine,
    stepValid,
    problemLines,
    problemFirstLine,
    towerCell,
    events,
    eventsCount,
    emailType,
    faultStartTime,
  };
}
