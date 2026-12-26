import { simpleParser } from 'mailparser';
import type { AddressObject, EmailAddress, HeaderValue, Headers, ParsedMail } from 'mailparser';
import { stripCommentsAndQuotes } from './source-filter.js';
import type { MailHeaders, RawMail } from './types.js';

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

/**
 * mailparser keeps only the first `From` header, takes an address out of a quoted name, and folds
 * `<a@x> <b@y>` into one address. So the raw header must also name exactly one address.
 */
function onlyAddress(parsed: ParsedMail): string | null {
  const lines = parsed.headerLines.filter((header) => header.key === 'from');
  const addresses = parsed.from?.value ?? [];
  const address = addresses[0]?.address?.trim() ?? '';
  if (lines.length !== 1 || addresses.length !== 1 || address === '') {
    return null;
  }
  const raw = lines[0]?.line ?? '';
  const named = stripCommentsAndQuotes(raw.slice(raw.indexOf(':') + 1))
    .toLowerCase()
    .split(/[\s<>,;:]+/)
    .filter((part) => part.includes('@'));
  return new Set(named).size === 1 ? address : null;
}

function addressesOf(entries: readonly EmailAddress[]): string[] {
  return entries.flatMap((entry) => [entry.address ?? '', ...addressesOf(entry.group ?? [])]);
}

function recipientsOf(parsed: ParsedMail): string[] {
  const all = [parsed.to, parsed.cc]
    .flatMap((header): (AddressObject | undefined)[] => (Array.isArray(header) ? header : [header]))
    .flatMap((header) => addressesOf(header?.value ?? []))
    .map((address) => address.trim().toLowerCase())
    .filter((address) => address !== '');
  return [...new Set(all)];
}

export async function readEml(raw: Uint8Array): Promise<RawMail> {
  const parsed = await simpleParser(Buffer.from(raw));

  const date =
    parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : null;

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
    authenticationResults: firstHeader(parsed.headers, 'authentication-results'),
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
