import { getChildren, getName } from 'domutils';
import { DomHandler, ElementType, Parser } from 'htmlparser2';
import { isElement, isShown, type DomElement, type DomNode } from './html-tree.js';

export type MailBlock =
  | { kind: 'text'; lines: string[] }
  | { kind: 'table'; rows: string[][] }
  | { kind: 'hidden_table'; row_count: number };

interface MailBlockLimits {
  blocks: number;
  /** Rows of one table. */
  rows: number;
  chars: number;
  /** Levels of nested HTML. */
  depth: number;
  /** Characters of HTML that are parsed. */
  input: number;
}

const DEFAULT_LIMITS: MailBlockLimits = {
  blocks: 200,
  rows: 200,
  chars: 200_000,
  depth: 200,
  input: 1_000_000,
};

/** Characters given to the HTML parser at a time. */
const PIECE_LENGTH = 16_384;

const LINE_BREAKING = new Set([
  'p',
  'div',
  'li',
  'ul',
  'ol',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
  'pre',
  'hr',
  'section',
  'article',
  'center',
]);

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
const linesOf = (text: string) => text.split('\n').map(collapse).filter(Boolean);

/** The elements that are not closed yet: an open element is always the last child of its parent. */
function openElements(roots: DomNode[], count: number): Set<DomElement> {
  const open = new Set<DomElement>();
  let last = roots.at(-1);
  while (open.size < count && last && isElement(last)) {
    open.add(last);
    last = getChildren(last).at(-1);
  }
  return open;
}

/**
 * Reads the HTML up to the first element nested deeper than `depth`. Nothing after it is kept. `open`
 * has the elements that were not closed when the reading stopped, there or at the end of the HTML. The
 * parser gets the text in pieces: each closing tag searches all the open elements, which takes seconds
 * when a mail opens 100 000 of them.
 */
function parseUpToDepth(
  html: string,
  depth: number,
): { nodes: DomNode[]; isTooDeep: boolean; open: ReadonlySet<DomElement> } {
  const dom = new DomHandler();
  let open = 0;
  let isTooDeep = false;
  const parser = new Parser(
    {
      onopentag(name, attribs) {
        isTooDeep ||= open >= depth;
        if (!isTooDeep) {
          open += 1;
          dom.onopentag(name, attribs);
        }
      },
      onclosetag() {
        if (!isTooDeep) {
          open -= 1;
          dom.onclosetag();
        }
      },
      ontext(data) {
        if (!isTooDeep) {
          dom.ontext(data);
        }
      },
    },
    { decodeEntities: true },
  );
  for (let start = 0; start < html.length && !isTooDeep; start += PIECE_LENGTH) {
    parser.write(html.slice(start, start + PIECE_LENGTH));
  }
  // Before `end`, which closes everything, and closes once too often after half an opening tag.
  const openAtEnd = openElements(dom.root.children, open);
  if (!isTooDeep) {
    parser.end();
  }
  return { nodes: dom.root.children, isTooDeep, open: openAtEnd };
}

/**
 * The text of one cell. A table inside the cell goes to `nested`, never into the text; a line ends
 * where it was.
 */
function cellText(cell: DomElement, nested: DomElement[]): string {
  let text = '';
  const walk = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (node.type === ElementType.ElementType.Text) {
        text += node.data.replace(/\s+/g, ' ');
        continue;
      }
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'table') {
        nested.push(node);
        text += '\n';
        continue;
      }
      if (tag === 'br') {
        text += '\n';
        continue;
      }
      if (LINE_BREAKING.has(tag)) {
        text += '\n';
      }
      walk(getChildren(node));
      if (LINE_BREAKING.has(tag)) {
        text += '\n';
      }
    }
  };
  walk(getChildren(cell));
  return linesOf(text).join('\n');
}

function readTable(table: DomElement): { rows: string[][]; nested: DomElement[] } {
  const rows: string[][] = [];
  const nested: DomElement[] = [];

  const walkCells = (nodes: DomNode[], cells: string[]): void => {
    for (const node of nodes) {
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'td' || tag === 'th') {
        cells.push(cellText(node, nested));
      } else if (tag === 'table') {
        nested.push(node);
      } else {
        walkCells(getChildren(node), cells);
      }
    }
  };
  const walkRows = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'table') {
        nested.push(node);
      } else if (tag === 'tr') {
        const cells: string[] = [];
        walkCells(getChildren(node), cells);
        rows.push(cells);
      } else {
        walkRows(getChildren(node));
      }
    }
  };

  walkRows(getChildren(table));
  return { rows, nested };
}

/** Only the table of fields and the table of events are shown. Money and card tables are not. */
function isKnownTable(rows: readonly string[][], columns: ReadonlySet<string>): boolean {
  const names = (rows[0] ?? []).map((cell) => collapse(cell).toLowerCase()).filter(Boolean);
  if (names.length === 1) {
    return names[0] === 'list events';
  }
  return (
    names.length >= 3 &&
    new Set(names).size === names.length &&
    names.every((name) => columns.has(name) || name === 'status')
  );
}

/**
 * Turns the HTML of a mail into plain text and tables, without any attribute or markup. A table that
 * is not recognised gives only its number of rows. `truncated` when a limit left something out, or
 * when `isCut`: the HTML itself is only the start of the one in the mail.
 */
export function mailBlocks(
  html: string,
  fieldColumns: readonly string[],
  { isCut = false, limits: ownLimits }: { isCut?: boolean; limits?: Partial<MailBlockLimits> } = {},
): { blocks: MailBlock[]; truncated: boolean } {
  const limits = { ...DEFAULT_LIMITS, ...ownLimits };
  const columns = new Set(fieldColumns.map((column) => collapse(column).toLowerCase()));
  const isTooLong = html.length > limits.input;
  const {
    nodes: roots,
    isTooDeep,
    open,
  } = parseUpToDepth(html.slice(0, limits.input), limits.depth);

  const blocks: MailBlock[] = [];
  let truncated = isCut || isTooLong || isTooDeep;
  // The first row decides whether a table is shown, so it must be whole. Another row shows that it is.
  const tablesCutAtEnd = truncated ? open : new Set<DomElement>();
  const lostItsHeader = (table: DomElement, rows: readonly string[][]): boolean =>
    rows.length < 2 && tablesCutAtEnd.has(table);
  // Stops every walk: a later block must not follow a cut one, as if nothing were missing between.
  let full = false;
  let chars = 0;
  let pendingText = '';

  const stop = (): void => {
    truncated = true;
    full = true;
  };
  const take = (text: string): string => {
    const room = limits.chars - chars;
    const kept = text.length > room ? text.slice(0, room) : text;
    if (kept.length < text.length) {
      stop();
    }
    chars += kept.length;
    return kept;
  };
  /** Call it only when something follows: a mail that ends exactly at a limit is not truncated. */
  const hasRoom = (isNewBlock: boolean): boolean => {
    if (!full && (chars >= limits.chars || (isNewBlock && blocks.length >= limits.blocks))) {
      stop();
    }
    return !full;
  };

  const flushText = (): void => {
    const lines = linesOf(pendingText);
    pendingText = '';
    if (lines.length === 0 || !hasRoom(true)) {
      return;
    }
    const kept: string[] = [];
    for (const line of lines) {
      if (!hasRoom(false)) {
        break;
      }
      kept.push(take(line));
    }
    blocks.push({ kind: 'text', lines: kept });
  };

  const addKnownTable = (rows: readonly string[][]): void => {
    const kept: string[][] = [];
    for (const row of rows) {
      if (!hasRoom(false)) {
        break;
      }
      if (kept.length >= limits.rows) {
        truncated = true;
        break;
      }
      kept.push(row.map((cell) => (full ? '' : take(cell))));
    }
    blocks.push({ kind: 'table', rows: kept });
  };

  const addTable = (table: DomElement): void => {
    const { rows, nested } = readTable(table);
    if (rows.length > 0 && hasRoom(true)) {
      if (isKnownTable(rows, columns) && !lostItsHeader(table, rows)) {
        addKnownTable(rows);
      } else {
        blocks.push({ kind: 'hidden_table', row_count: rows.length });
      }
    }
    for (const inner of nested) {
      if (full) {
        break;
      }
      addTable(inner);
    }
  };

  const walk = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (full) {
        return;
      }
      if (node.type === ElementType.ElementType.Text) {
        pendingText += node.data.replace(/\s+/g, ' ');
        continue;
      }
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'table') {
        flushText();
        if (!full) {
          addTable(node);
        }
        continue;
      }
      if (tag === 'br') {
        pendingText += '\n';
        continue;
      }
      if (LINE_BREAKING.has(tag)) {
        pendingText += '\n';
      }
      walk(getChildren(node));
      if (LINE_BREAKING.has(tag)) {
        pendingText += '\n';
      }
    }
  };

  walk(roots);
  flushText();
  return { blocks, truncated };
}

/** For a mail without HTML: one block of text, with the same limit of characters. */
export function textBlocks(text: string): { blocks: MailBlock[]; truncated: boolean } {
  const lines = linesOf(text.slice(0, DEFAULT_LIMITS.chars));
  return {
    blocks: lines.length > 0 ? [{ kind: 'text', lines }] : [],
    truncated: text.length > DEFAULT_LIMITS.chars,
  };
}
