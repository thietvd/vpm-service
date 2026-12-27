import { getChildren, getName } from 'domutils';
import { ElementType, parseDocument } from 'htmlparser2';
import { headerNames, isShown, type DomElement, type DomNode } from './html-tree.js';

export type Table = string[][];

/** One line of text that a reader sees. */
export interface VisibleLine {
  text: string;
  isInTable: boolean;
}

/** Elements that start a new line, besides the ones that end one. */
const TABLE_PARTS = new Set(['table', 'tr', 'td', 'th']);
const LINE_ENDING = new Set(['br', 'p', 'div', ...TABLE_PARTS]);

function collectDirectRows(table: DomElement): DomElement[] {
  const rows: DomElement[] = [];

  const visit = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'table') {
        continue;
      }
      if (tag === 'tr') {
        rows.push(node);
        continue;
      }
      visit(getChildren(node));
    }
  };

  visit(getChildren(table));
  return rows;
}

function collectDirectCells(row: DomElement): DomElement[] {
  const cells: DomElement[] = [];

  const visit = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'table' || tag === 'tr') {
        continue;
      }
      if (tag === 'td' || tag === 'th') {
        cells.push(node);
        continue;
      }
      visit(getChildren(node));
    }
  };

  visit(getChildren(row));
  return cells;
}

/**
 * Without the tables inside the cell: `extractTables` returns each of them on its own. A line ends
 * where such a table was, so that the texts around it do not become one word.
 */
function extractCellText(cell: DomElement): string {
  let out = '';

  const visit = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (node.type === ElementType.ElementType.Text) {
        out += node.data;
        continue;
      }
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'br' || tag === 'table') {
        out += '\n';
        continue;
      }
      visit(getChildren(node));
      if (tag === 'p' || tag === 'div') {
        out += '\n';
      }
    }
  };

  visit(getChildren(cell));
  return out;
}

/** In the order of the mail. Without recursion, because a mail can nest any number of elements. */
function shownTables(html: string): DomElement[] {
  const tables: DomElement[] = [];
  const todo: DomNode[] = parseDocument(html, { decodeEntities: true }).children.toReversed();
  for (let node = todo.pop(); node !== undefined; node = todo.pop()) {
    if (!isShown(node)) {
      continue;
    }
    if (getName(node) === 'table') {
      tables.push(node);
    }
    for (const child of getChildren(node).toReversed()) {
      todo.push(child);
    }
  }
  return tables;
}

/** Every table that a reader sees, also one inside a cell of another. Its first row is `headerNames`. */
export function extractTables(html: string): Table[] {
  if (!html) {
    return [];
  }
  return shownTables(html).map((tableEl) =>
    collectDirectRows(tableEl).map((rowEl, index) =>
      index === 0 ? headerNames(rowEl) : collectDirectCells(rowEl).map(extractCellText),
    ),
  );
}

export function cellLines(cell: string): string[] {
  return cell
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** The lines of the mail in order. A table, a row and a cell each start and end a line. */
export function visibleLines(html: string): VisibleLine[] {
  const lines: VisibleLine[] = [];
  let pending = '';
  let isPendingInTable = false;
  const endLine = (): void => {
    for (const text of cellLines(pending)) {
      lines.push({ text, isInTable: isPendingInTable });
    }
    pending = '';
  };

  // Without recursion, like `shownTables`. A step without a node ends a line.
  const todo: { node: DomNode | null; isInTable: boolean }[] = [];
  const addSteps = (nodes: DomNode[], isInTable: boolean): void => {
    for (const node of nodes.toReversed()) {
      todo.push({ node, isInTable });
    }
  };
  addSteps(parseDocument(html, { decodeEntities: true }).children, false);
  for (let step = todo.pop(); step !== undefined; step = todo.pop()) {
    const { node, isInTable } = step;
    if (node === null) {
      endLine();
    } else if (node.type === ElementType.ElementType.Text) {
      pending += node.data;
      isPendingInTable = isInTable;
    } else if (isShown(node)) {
      const tag = getName(node);
      if (TABLE_PARTS.has(tag)) {
        endLine();
      }
      if (LINE_ENDING.has(tag)) {
        todo.push({ node: null, isInTable });
      }
      addSteps(getChildren(node), isInTable || tag === 'table');
    }
  }
  endLine();
  return lines;
}
