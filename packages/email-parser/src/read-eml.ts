import { simpleParser } from 'mailparser';
import type { HeaderValue, Headers } from 'mailparser';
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

export async function readEml(raw: Uint8Array): Promise<RawMail> {
  const parsed = await simpleParser(Buffer.from(raw));

  const date =
    parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : null;

  const headers: MailHeaders = {
    from: parsed.from?.text ?? '',
    subject: (parsed.subject ?? '').normalize('NFC'),
    date,
    messageId: parsed.messageId ?? null,
    inReplyTo: parsed.inReplyTo ?? null,
    references: normalizeReferences(parsed.references),
    autoSubmitted: firstHeader(parsed.headers, 'auto-submitted'),
    xAutoreply: firstHeader(parsed.headers, 'x-autoreply'),
    authenticationResults: firstHeader(parsed.headers, 'authentication-results'),
  };

  const html = typeof parsed.html === 'string' ? parsed.html.normalize('NFC') : '';

  return { headers, html };
}
