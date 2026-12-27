import { getChildren, getName, type getElementsByTagName } from 'domutils';
import { ElementType } from 'htmlparser2';

export type DomNode = ReturnType<typeof getChildren>[number];
export type DomElement = ReturnType<typeof getElementsByTagName>[number];

/** Elements whose content a reader never sees, so it must not be shown or used to classify a table. */
export const SKIPPED: ReadonlySet<string> = new Set([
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

/** Elements that a reader sees on lines of their own. */
export const LINE_BREAKING: ReadonlySet<string> = new Set([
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

export function isElement(node: DomNode): node is DomElement {
  return ElementType.isTag(node);
}

/**
 * An element that a reader can see. The analysis and the view of a mail both use this in every walk,
 * also between `table`, `tr` and `td`: a table must not be one thing here and another thing there.
 */
export function isShown(node: DomNode): node is DomElement {
  return isElement(node) && !SKIPPED.has(getName(node));
}

export const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * The text of one cell with a line break where a reader sees one, and the tables inside the cell. The
 * text of such a table is not in the text of the cell; a line ends where it was.
 */
export function readCell(cell: DomElement): { text: string; tables: DomElement[] } {
  let text = '';
  const tables: DomElement[] = [];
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
        tables.push(node);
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
  return { text, tables };
}

/**
 * The names in the first row of a table, one for each cell, on one line. Only these names decide what
 * a table is. The analysis and the view of a mail must both take them from here: a table that the
 * analysis reads while the view hides it gives away what is in it.
 */
export function headerNames(row: DomElement): string[] {
  const names: string[] = [];
  const walk = (nodes: DomNode[]): void => {
    for (const node of nodes) {
      if (!isShown(node)) {
        continue;
      }
      const tag = getName(node);
      if (tag === 'td' || tag === 'th') {
        names.push(collapse(readCell(node).text));
      } else if (tag !== 'table') {
        walk(getChildren(node));
      }
    }
  };
  walk(getChildren(row));
  return names;
}
