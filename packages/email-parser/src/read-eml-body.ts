import { simpleParser } from 'mailparser';

/** Bytes of a mail that are read to show it. */
export const EML_VIEW_MAX_BYTES = 5_000_000;
/** The mail itself and each multipart count as well. */
const MAX_PARTS = 100;

/**
 * The body of a mail, only to show it to a person; the analysis uses `readEml`. Anyone can send a
 * mail, so only the first `EML_VIEW_MAX_BYTES` bytes are read, and a mail with more than `MAX_PARTS`
 * parts is refused with an error: parts nested hundreds of levels deep would block the process for
 * seconds. A missing part is an empty string.
 */
export async function readEmlBody(
  raw: Uint8Array,
): Promise<{ html: string; text: string; truncated: boolean }> {
  const { html, text } = await simpleParser(Buffer.from(raw.subarray(0, EML_VIEW_MAX_BYTES)), {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
    maxChildNodes: MAX_PARTS,
  });
  return {
    // `html` is false when the mail has no HTML part.
    html: typeof html === 'string' ? html.normalize('NFC') : '',
    text: (text ?? '').normalize('NFC'),
    truncated: raw.byteLength > EML_VIEW_MAX_BYTES,
  };
}
