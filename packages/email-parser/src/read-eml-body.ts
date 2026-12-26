import { simpleParser } from 'mailparser';

export const EML_VIEW_MAX_BYTES = 5_000_000;
const MAX_MULTIPARTS = 50;

/** Also counts the word in a text, because finding only the real parts would take a parser. */
function hasTooManyParts(raw: Buffer): boolean {
  const multipart = /multipart\//gi;
  const text = raw.toString('latin1');
  for (let count = 0; count <= MAX_MULTIPARTS; count += 1) {
    if (!multipart.test(text)) {
      return false;
    }
  }
  return true;
}

/**
 * The body of a mail, only to show it to a person; the analysis uses `readEml`. Anyone can send a
 * mail, so only the first `EML_VIEW_MAX_BYTES` bytes are read, and a mail with too many `multipart/`
 * is refused: parts nested hundreds of levels deep would block the process for seconds. A missing
 * part is an empty string.
 */
export async function readEmlBody(
  raw: Uint8Array,
): Promise<{ html: string; text: string; truncated: boolean }> {
  const head = Buffer.from(raw.subarray(0, EML_VIEW_MAX_BYTES));
  if (hasTooManyParts(head)) {
    throw new Error('EML_TOO_MANY_PARTS');
  }
  const { html, text } = await simpleParser(head, {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  return {
    // `html` is false when the mail has no HTML part.
    html: typeof html === 'string' ? html.normalize('NFC') : '',
    text: (text ?? '').normalize('NFC'),
    truncated: raw.byteLength > EML_VIEW_MAX_BYTES,
  };
}
