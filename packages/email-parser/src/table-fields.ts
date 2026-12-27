import { columnKey, type EmailTemplateFields } from '@vpm/shared';
import { parseContactLine, primaryContact } from './contacts.js';
import { cellLines, extractTables, type Table } from './html.js';
import type { TableFields } from './types.js';

export type { TableFields } from './types.js';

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

function emptyTableFields(): TableFields {
  return {
    hasFieldTable: false,
    terminalNo: null,
    referenceNo: null,
    machineType: '',
    locationTag: '',
    address: '',
    contacts: [],
    contactLines: [],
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

function matchFieldTable(
  table: Table,
  expectedKeys: readonly string[],
): Map<string, number> | null {
  if (table.length < 2) {
    return null;
  }
  const headerRow = table[0];
  if (!headerRow || headerRow.length !== expectedKeys.length) {
    return null;
  }

  const colIndexByKey = new Map<string, number>();
  for (let i = 0; i < headerRow.length; i += 1) {
    const key = columnKey(headerRow[i] ?? '');
    if (colIndexByKey.has(key)) {
      return null;
    }
    colIndexByKey.set(key, i);
  }

  for (const expectedKey of expectedKeys) {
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

/** The title must be alone in its row: a table with other columns can hold anything. */
function isListEventsTable(table: Table): boolean {
  const titles = (table[0] ?? []).filter(Boolean);
  return titles.length === 1 && titles[0] === 'List Events';
}

function matchCode(text: string, rule: { regex: string; group: number }): string | null {
  const value = new RegExp(rule.regex, 'u').exec(text)?.[rule.group]?.trim() ?? '';
  return value === '' ? null : value;
}

export function parseTableFields(html: string, fields: EmailTemplateFields): TableFields {
  if (!html) {
    return emptyTableFields();
  }

  const tables = extractTables(html);
  const expectedKeys = Object.values(fields).map((f) => columnKey(f.column));
  // With two equal keys, a table with a strange column in place of one of them would be read.
  if (new Set(expectedKeys).size !== expectedKeys.length) {
    return emptyTableFields();
  }

  let fieldTable: Table | null = null;
  let colMap: Map<string, number> | null = null;

  for (const table of tables) {
    const matched = matchFieldTable(table, expectedKeys);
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
  const getCell = (column: string): string => {
    const idx = colMap.get(columnKey(column));
    if (idx === undefined) {
      return '';
    }
    return valueRow[idx] ?? '';
  };

  const terminalNo = matchCode(
    cellLines(getCell(fields.terminal_no.column))[0] ?? '',
    fields.terminal_no,
  );
  const referenceNo = matchCode(
    cellLines(getCell(fields.reference_no.column)).join('\n'),
    fields.reference_no,
  );

  const atmNameFirst = cellLines(getCell(fields.atm_name.column))[0] ?? '';
  const atmNameTokens = atmNameFirst ? atmNameFirst.split(/\s+/) : [];
  const machineType = (atmNameTokens[0] ?? '').toUpperCase();
  const locationTag = atmNameTokens[1] ?? '';

  const address = cellLines(getCell(fields.address.column)).join('\n');

  const contacts = cellLines(getCell(fields.contacts.column));
  const contactLines = contacts.map(parseContactLine);
  const hasPrimaryContact = primaryContact(contactLines) !== null;

  const stepLines = cellLines(getCell(fields.step.column));
  const stepRaw = stepLines.join('\n');
  const step = stepLines[stepLines.length - 1] ?? '';
  const stepMultiLine = stepLines.length > 1;
  const stepValid = (fields.step.allowed as readonly string[]).includes(step);

  const problemLines = cellLines(getCell(fields.fault_description.column));
  const problemFirstLine = problemLines[0] ?? '';

  const towerCell = getCell(fields.tower.column);

  const events = tables.filter(isListEventsTable);
  const eventsCount = events.length;
  const emailType = eventsCount > 0 ? 'TU_DONG' : 'NGUOI_NHAP';

  const faultStartTime = parseStartDate(getCell(fields.fault_start_time.column));

  return {
    hasFieldTable: true,
    terminalNo,
    referenceNo,
    machineType,
    locationTag,
    address,
    contacts,
    contactLines,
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
