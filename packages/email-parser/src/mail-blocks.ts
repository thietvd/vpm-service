import { getChildren, getName, type getElementsByTagName } from 'domutils';
import { ElementType, parseDocument } from 'htmlparser2';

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

type DomNode = ReturnType<typeof getChildren>[number];
type DomElement = ReturnType<typeof getElementsByTagName>[number];

/** Elements whose content a reader never sees, so it must not be shown or used to classify a table. */
const SKIPPED = new Set([
  'style',
  'script',
  'head',
  'title',
  'noscript',
  'template',
  'iframe',
  'object',
  'svg',
  'math',
]);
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

function isElement(node: DomNode): node is DomElement {
  return ElementType.isTag(node);
}

/** An element that a reader can see. Every walk uses this, also between `table`, `tr` and `td`. */
function isShown(node: DomNode): node is DomElement {
  return isElement(node) && !SKIPPED.has(getName(node));
}

/** Uses its own stack: a mail nested too deeply overflows the call stack of a recursive walk. */
function cutDeepNodes(root: ReturnType<typeof parseDocument>, depth: number): boolean {
  let cut = false;
  const stack: { node: DomNode | typeof root; level: number }[] = [{ node: root, level: 0 }];
  for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
    const { node, level } = next;
    if (!('children' in node) || node.children.length === 0) {
      continue;
    }
    if (level >= depth) {
      node.children = [];
      cut = true;
      continue;
    }
    for (const child of node.children) {
      stack.push({ node: child, level: level + 1 });
    }
  }
  return cut;
}

/** The text of one cell. A table inside the cell goes to `nested`, never into the text. */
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
 * is not recognised gives only its number of rows. `truncated` when a limit left something out.
 */
export function mailBlocks(
  html: string,
  fieldColumns: readonly string[],
  limits: MailBlockLimits = DEFAULT_LIMITS,
): { blocks: MailBlock[]; truncated: boolean } {
  const columns = new Set(fieldColumns.map((column) => collapse(column).toLowerCase()));
  const isTooLong = html.length > limits.input;
  const doc = parseDocument(isTooLong ? html.slice(0, limits.input) : html, {
    decodeEntities: true,
  });
  const isTooDeep = cutDeepNodes(doc, limits.depth);

  const blocks: MailBlock[] = [];
  let truncated = isTooLong || isTooDeep;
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
  const hasRoomForBlock = (): boolean => {
    if (!full && blocks.length >= limits.blocks) {
      stop();
    }
    return !full;
  };

  const flushText = (): void => {
    const lines = linesOf(pendingText);
    pendingText = '';
    if (lines.length === 0 || !hasRoomForBlock()) {
      return;
    }
    const kept: string[] = [];
    for (const line of lines) {
      kept.push(take(line));
      if (full) {
        break;
      }
    }
    // The first line is empty when the block before it used up exactly all the characters.
    if (kept[0] !== '') {
      blocks.push({ kind: 'text', lines: kept.filter(Boolean) });
    }
  };

  const addKnownTable = (rows: readonly string[][]): void => {
    const kept: string[][] = [];
    for (const row of rows) {
      if (full) {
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
    if (rows.length > 0 && hasRoomForBlock()) {
      if (isKnownTable(rows, columns)) {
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
        addTable(node);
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

  walk(doc.children);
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
