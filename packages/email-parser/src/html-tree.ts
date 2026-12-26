import { getName, type getChildren, type getElementsByTagName } from 'domutils';
import { ElementType } from 'htmlparser2';

export type DomNode = ReturnType<typeof getChildren>[number];
export type DomElement = ReturnType<typeof getElementsByTagName>[number];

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
