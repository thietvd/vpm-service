import { simpleParser } from 'mailparser';
import type { AddressObject, EmailAddress, HeaderValue, Headers, ParsedMail } from 'mailparser';
import { maskCommentsAndQuotes } from './source-filter.js';
import type { MailHeaders, RawMail } from './types.js';

/**
 * Parts nested hundreds of levels deep would block the process for seconds. The mail itself and each
 * multipart count as well.
 */
export const MAX_PARTS = 100;

function headerValueToString(value: HeaderValue | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    const first = value[0];
    if (first === undefined) {
      return null;
    }
    if (typeof first === 'string') {
      return first;
    }
    if ('text' in first && typeof first.text === 'string') {
      return first.text;
    }
    if ('value' in first && typeof first.value === 'string') {
      return first.value;
    }
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if ('text' in value && typeof value.text === 'string') {
    return value.text;
  }
  if ('value' in value && typeof value.value === 'string') {
    return value.value;
  }
  return null;
}

function firstHeader(headers: Headers, name: string): string | null {
  return headerValueToString(headers.get(name));
}

function normalizeReferences(value: string | string[] | undefined): string[] {
  if (Array.isArray(value)) {
    return value.filter((item) => item.trim() !== '');
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return [value];
  }
  return [];
}

/** Unfolded values of one header, as sent and in order. mailparser drops the empty ones. */
function rawHeaders(parsed: ParsedMail, key: string): string[] {
  return parsed.headerLines
    .filter((header) => header.key === key)
    .map(({ line }) => line.slice(line.indexOf(':') + 1).replace(/\r?\n(?=[ \t])/g, ''));
}

/** `address` or `name <address>`, after comments and quoted strings are masked. */
const ONE_MAILBOX_REGEX =
  /^(?:([^\s<>@,;:"]+@[^\s<>@,;:"]+)|[^<>@,;:]*<[ \t]*([^\s<>@,;:"]+@[^\s<>@,;:"]+)[ \t]*>)$/;

function hasOddCharacter(value: string): boolean {
  return !value.isWellFormed() || /\p{Cc}/u.test(value.replaceAll('\t', ''));
}

/**
 * mailparser decodes encoded words and punycode inside an address, takes an address out of a quoted
 * name, and keeps one of `<a@x> <b@y>`. So the raw header must hold exactly one mailbox, and that
 * mailbox must be the address mailparser returns.
 */
function onlyAddress(parsed: ParsedMail): string | null {
  const [bytes, ...others] = rawHeaders(parsed, 'from');
  const addresses = parsed.from?.value ?? [];
  const { address = '', name = '' } = addresses[0] ?? {};
  if (bytes === undefined || others.length > 0 || addresses.length !== 1) {
    return null;
  }
  // `headerLines` holds one character for each byte.
  const raw = Buffer.from(bytes, 'latin1').toString('utf8');
  const mailbox = ONE_MAILBOX_REGEX.exec(maskCommentsAndQuotes(raw).trim());
  const sent = mailbox?.[1] ?? mailbox?.[2];
  // An encoded word is plain ASCII in `raw`, so look at the decoded name as well.
  return sent?.toLowerCase() === address.toLowerCase() && ![raw, name].some(hasOddCharacter)
    ? address
    : null;
}

function addressesOf(entries: readonly EmailAddress[]): string[] {
  return entries.flatMap((entry) => [entry.address ?? '', ...addressesOf(entry.group ?? [])]);
}

function recipientsOf(parsed: ParsedMail): string[] {
  const all = [parsed.to, parsed.cc]
    .flatMap((header): (AddressObject | undefined)[] => (Array.isArray(header) ? header : [header]))
    .flatMap((header) => addressesOf(header?.value ?? []))
    // PostgreSQL rejects NUL and lone surrogates. Clean first, so that no duplicate appears later.
    .map((address) => address.replaceAll('\0', '').toWellFormed().trim().toLowerCase())
    .filter((address) => address !== '');
  return [...new Set(all)];
}

/** mailparser puts the current time in `date` when it cannot read the header, so compare with the raw one. */
function sentDate(parsed: ParsedMail): Date | null {
  const { date } = parsed;
  const isSent = rawHeaders(parsed, 'date').some(
    (value) => new Date(value.trim()).getTime() === date?.getTime(),
  );
  return date !== undefined && isSent ? date : null;
}

/** Fails for a mail with more than `MAX_PARTS` parts. */
export async function readEml(raw: Uint8Array): Promise<RawMail> {
  const parsed = await simpleParser(Buffer.from(raw), { maxChildNodes: MAX_PARTS });

  const date = sentDate(parsed);

  const headers: MailHeaders = {
    from: parsed.from?.text ?? '',
    fromAddress: onlyAddress(parsed),
    subject: (parsed.subject ?? '').normalize('NFC'),
    date,
    messageId: parsed.messageId?.trim() || null,
    inReplyTo: parsed.inReplyTo ?? null,
    references: normalizeReferences(parsed.references),
    autoSubmitted: firstHeader(parsed.headers, 'auto-submitted'),
    xAutoreply: firstHeader(parsed.headers, 'x-autoreply'),
    // The top one is written by the receiving server. A sender can add others below it, and those must
    // not be used when the top one is empty.
    authenticationResults: rawHeaders(parsed, 'authentication-results')[0] ?? null,
  };

  const html = typeof parsed.html === 'string' ? parsed.html.normalize('NFC') : '';

  return {
    headers,
    html,
    recipients: recipientsOf(parsed),
    hasAttachment: parsed.attachments.length > 0,
  };
}

/** Same `headers` and `recipients` as `readEml` on the whole message. */
export async function readHeaders(
  headerBlock: Uint8Array,
): Promise<{ headers: MailHeaders; recipients: string[] }> {
  const { headers, recipients } = await readEml(headerBlock);
  return { headers, recipients };
}
