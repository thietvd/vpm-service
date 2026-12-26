import type { AuthResult, MailHeaders, ParserConfig, SourceFilterResult } from './types.js';

const RE_FW_SUBJECT_REGEX = /^\s*(re|fw|fwd|tl|tr)\s*:/i;
const LOOP_SUBJECT_REGEX = /In Progress T\d{12}|Đang xử lý T\d{12}/i;
/** The name of the receiving server, with an optional version: `mx.example.com 1`. */
const AUTH_SERVER_REGEX = /^ *[a-z0-9.-]+(?: +\d+)? *$/i;
/**
 * `method=result`, then any number of `property=value`. A property named like a method is a clause
 * whose `;` is missing.
 */
const AUTH_CLAUSE_REGEX =
  /^ *([a-z][a-z0-9-]*)(?:\/\d+)? *= *([a-z][a-z0-9-]*)(?: +(?!(?:spf|dkim|dmarc) *=)[a-z][a-z0-9._-]* *= *[^ ()<>,\\]+)* *$/i;
/** Not a server name but a method without `=`: `dmarc`, `dmarc 1`. */
const AUTH_BARE_METHOD_REGEX = /^ *(?:spf|dkim|dmarc)(?: |$)/i;

/** Ends a masked value whose comment or quoted string never closes. */
const UNCLOSED = '\0';

/**
 * Replaces RFC 8601 comments (nested) by a space and quoted strings by `""`: both can carry text
 * chosen by the sender. The `""` keeps `pa"x"ss` from becoming `pass`. An unclosed one swallows the
 * rest and leaves `UNCLOSED`, so that the text before it is rejected too.
 */
export function maskCommentsAndQuotes(value: string): string {
  let out = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i];
    if (c === '\\' && (quoted || depth > 0)) {
      i += 1;
    } else if (quoted) {
      quoted = c !== '"';
    } else if (c === '(') {
      depth += 1;
    } else if (depth > 0) {
      depth -= c === ')' ? 1 : 0;
      out += depth === 0 ? ' ' : '';
    } else if (c === '"') {
      quoted = true;
      out += '""';
    } else {
      out += c;
    }
  }
  return quoted || depth > 0 ? out + UNCLOSED : out;
}

function countDmarc(text: string): number {
  return text.match(/dmarc/gi)?.length ?? 0;
}

/**
 * A DMARC `fail` must never be hidden behind a `pass`. So a `pass` counts only when `dmarc` is mentioned
 * once, comments and strings included, apart from the server name; this holds however the other mention
 * is written. The syntax is checked as well, but not every rule of RFC 8601. When either check fails,
 * every result is null and the message goes to the manual queue. The first clause of a method decides.
 */
export function parseAuthResults(value: string | null): AuthResult {
  const none: AuthResult = { spf: null, dkim: null, dmarc: null };
  if (value === null || /[^\t\x20-\x7e]/.test(value)) {
    return none;
  }
  const masked = maskCommentsAndQuotes(value).replaceAll('\t', ' ');
  if (masked.endsWith(UNCLOSED)) {
    return none;
  }

  const clauses = masked.split(';');
  if (clauses.length > 1 && clauses.at(-1)?.trim() === '') {
    clauses.pop();
  }
  const first = clauses[0] ?? '';
  let mentions = countDmarc(value);
  if (AUTH_SERVER_REGEX.test(first) && !AUTH_BARE_METHOD_REGEX.test(first)) {
    clauses.shift();
    mentions -= countDmarc(first);
  }

  const results = new Map<string, string>();
  for (const clause of clauses) {
    const [, method, result] = AUTH_CLAUSE_REGEX.exec(clause) ?? [];
    if (method === undefined || result === undefined) {
      return none;
    }
    const key = method.toLowerCase();
    if (!results.has(key)) {
      results.set(key, result.toLowerCase());
    }
  }
  if (mentions > 1 && results.get('dmarc') === 'pass') {
    return none;
  }
  return {
    spf: results.get('spf') ?? null,
    dkim: results.get('dkim') ?? null,
    dmarc: results.get('dmarc') ?? null,
  };
}

export function filterSource(h: MailHeaders, cfg: ParserConfig): SourceFilterResult {
  const subject = h.subject.normalize('NFC');
  const isReFw =
    RE_FW_SUBJECT_REGEX.test(subject) ||
    (h.inReplyTo !== null && h.inReplyTo.trim() !== '') ||
    h.references.length > 0;

  const sender = (h.fromAddress ?? '').trim().toLowerCase();
  const allowedSenders = new Set(cfg.allowedSenders.map((item) => item.trim().toLowerCase()));
  const systemSenders = new Set(cfg.systemSenders.map((item) => item.trim().toLowerCase()));

  const senderOk = allowedSenders.has(sender);
  const subjectOk = cfg.subjectRegex.test(subject);
  const auth = parseAuthResults(h.authenticationResults);

  const base = {
    sender,
    senderOk,
    subjectOk,
    isReFw,
    auth,
  };

  if (isReFw) {
    return { ...base, action: 'BO_QUA', reason: 'RE_FW' };
  }

  if (systemSenders.has(sender)) {
    return { ...base, action: 'BO_QUA', reason: 'VONG_LAP' };
  }

  if (!senderOk) {
    return { ...base, action: 'BO_QUA', reason: 'NGUOI_GUI_LA' };
  }

  const hasAutoSubmittedLoop =
    h.autoSubmitted !== null && h.autoSubmitted.trim().toLowerCase() !== 'no';
  const hasXAutoreply = h.xAutoreply !== null;
  const hasLoopSubject = LOOP_SUBJECT_REGEX.test(subject);

  if (hasAutoSubmittedLoop || hasXAutoreply || hasLoopSubject) {
    return { ...base, action: 'BO_QUA', reason: 'VONG_LAP' };
  }

  if (cfg.requireDmarcPass && auth.dmarc !== 'pass') {
    return { ...base, action: 'HANG_DOI_TAY', reason: 'XAC_THUC_THAT_BAI' };
  }

  return { ...base, action: 'DAT_LOC', reason: null };
}
