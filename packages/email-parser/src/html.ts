import { getChildren, getName } from 'domutils';
import { decodeHTML } from 'entities';
import { ElementType, parseDocument } from 'htmlparser2';
import { isShown, type DomElement, type DomNode } from './html-tree.js';

export type Table = string[][];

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

/** Every table that a reader sees, also one inside a cell of another. */
export function extractTables(html: string): Table[] {
  if (!html) {
    return [];
  }
  return shownTables(html).map((tableEl) =>
    collectDirectRows(tableEl).map((rowEl) =>
      collectDirectCells(rowEl).map((cellEl) => extractCellText(cellEl)),
    ),
  );
}

export function cellLines(cell: string): string[] {
  return cell
    .split(/\r\n|\r|\n/)
    .map((line) => line.replace(/^\s+|\s+$/g, ''))
    .filter((line) => line.length > 0);
}

export function documentLines(html: string): string[] {
  if (!html) {
    return [];
  }

  const withoutBlocks = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');

  // Also at each table and cell: the first line becomes the intro, which must not take in a whole row.
  const withLineBreaks = withoutBlocks.replace(
    /<br\s*\/?>|<table\b[^>]*>|<\/(?:p|div|tr|td|th)\s*>/gi,
    '\n',
  );
  const withoutTags = withLineBreaks.replace(/<[^>]+>/g, '');
  const decoded = decodeHTML(withoutTags);

  return cellLines(decoded);
}
