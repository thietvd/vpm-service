import type { AuthResult, MailHeaders, ParserConfig, SourceFilterResult } from './types.js';

const RE_FW_SUBJECT_REGEX = /^\s*(re|fw|fwd|tl|tr)\s*:/i;
const LOOP_SUBJECT_REGEX = /In Progress T\d{12}|Đang xử lý T\d{12}/i;
// Only the method at the start of a clause counts; a value inside `smtp.mailfrom=…` never does.
const AUTH_CLAUSE_REGEX = /^\s*(spf|dkim|dmarc)\s*=\s*([a-z0-9_-]+)/i;

/**
 * Drops RFC 8601 comments (nested) and quoted strings, both of which can carry text chosen by the
 * sender. An unclosed one swallows the rest, so the result is missing rather than forged.
 */
export function stripCommentsAndQuotes(value: string): string {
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
    } else {
      out += c;
    }
  }
  return out;
}

export function parseAuthResults(value: string | null): AuthResult {
  const result: AuthResult = {
    spf: null,
    dkim: null,
    dmarc: null,
  };

  if (value === null) {
    return result;
  }

  for (const clause of stripCommentsAndQuotes(value).split(';')) {
    const match = AUTH_CLAUSE_REGEX.exec(clause);
    const key = match?.[1]?.toLowerCase();
    const val = match?.[2]?.toLowerCase();
    if (val === undefined) {
      continue;
    }
    if (key === 'spf' && result.spf === null) {
      result.spf = val;
    } else if (key === 'dkim' && result.dkim === null) {
      result.dkim = val;
    } else if (key === 'dmarc' && result.dmarc === null) {
      result.dmarc = val;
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
