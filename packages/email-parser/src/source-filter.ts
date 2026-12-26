import type { AuthResult, MailHeaders, ParserConfig, SourceFilterResult } from './types.js';

const RE_FW_SUBJECT_REGEX = /^\s*(re|fw|fwd|tl|tr)\s*:/i;
const LOOP_SUBJECT_REGEX = /In Progress T\d{12}|Đang xử lý T\d{12}/i;
// Not `\s`, which also takes a vertical tab, a form feed or a lone CR. A name that goes on with a dot
// is a server, for example `dmarc.example.com`.
const AUTH_METHOD_REGEX = /^[ \t]*(spf|dkim|dmarc)(?![a-z0-9_.-])/i;
/** The result must end at a space or at the end of the clause: `pass.other` is not `pass`. */
const AUTH_VALUE_REGEX = /^[ \t]*=[ \t]*([a-z0-9_-]+)(?:[ \t]|$)/i;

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

/**
 * Only a method at the start of a clause counts; a value inside `smtp.mailfrom=…` never does. The
 * first clause of a method decides: when it is malformed the result is null, and a later clause
 * does not replace it.
 */
export function parseAuthResults(value: string | null): AuthResult {
  const result: AuthResult = { spf: null, dkim: null, dmarc: null };
  const decided = new Set<string>();

  for (const clause of maskCommentsAndQuotes(value ?? '').split(';')) {
    const method = AUTH_METHOD_REGEX.exec(clause);
    const key = method?.[1]?.toLowerCase() as keyof AuthResult | undefined;
    if (!method || key === undefined) {
      continue;
    }
    if (!decided.has(key)) {
      decided.add(key);
      const found = clause.includes(UNCLOSED)
        ? null
        : AUTH_VALUE_REGEX.exec(clause.slice(method[0].length));
      result[key] = found?.[1]?.toLowerCase() ?? null;
    }
  }

  return result;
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
