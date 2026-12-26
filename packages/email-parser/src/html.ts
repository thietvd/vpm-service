import { getChildren, getElementsByTagName, getName } from 'domutils';
import { decodeHTML } from 'entities';
import { ElementType, parseDocument } from 'htmlparser2';

export type Table = string[][];

type DomNode = ReturnType<typeof getChildren>[number];
type DomElement = ReturnType<typeof getElementsByTagName>[number];

function isElement(node: DomNode): node is DomElement {
  return ElementType.isTag(node);
}

function collectDirectRows(table: DomElement): DomElement[] {
  const rows: DomElement[] = [];

  const visit = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (!isElement(node)) {
        continue;
      }
      const tag = getName(node).toLowerCase();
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
      if (!isElement(node)) {
        continue;
      }
      const tag = getName(node).toLowerCase();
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

/** Without the tables inside the cell: `extractTables` returns each of them on its own. */
function extractCellText(cell: DomElement): string {
  let out = '';

  const visit = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (node.type === ElementType.ElementType.Text) {
        out += node.data;
        continue;
      }
      if (!isElement(node)) {
        continue;
      }
      const tag = getName(node).toLowerCase();
      if (tag === 'style' || tag === 'script' || tag === 'table') {
        continue;
      }
      if (tag === 'br') {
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

export function extractTables(html: string): Table[] {
  if (!html) {
    return [];
  }

  const doc = parseDocument(html, { decodeEntities: true });
  const tableElements = getElementsByTagName('table', doc, true);

  return tableElements.map((tableEl) =>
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
