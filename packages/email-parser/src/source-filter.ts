import type { AuthResult, MailHeaders, ParserConfig, SourceFilterResult } from './types.js';

const RE_FW_SUBJECT_REGEX = /^\s*(re|fw|fwd|tl|tr)\s*:/i;
const LOOP_SUBJECT_REGEX = /In Progress T\d{12}|Đang xử lý T\d{12}/i;
const AUTH_RESULT_REGEX = /\b(spf|dkim|dmarc)=([a-z0-9_-]+)/gi;
const ANGLE_EMAIL_REGEX = /<([^<>@\s]+@[^<>@\s]+)>/;
const BARE_EMAIL_REGEX = /([^\s<>@,;:"()]+@[^\s<>@,;:"()]+)/;

function extractSender(from: string): string {
  const angleMatch = ANGLE_EMAIL_REGEX.exec(from);
  if (angleMatch?.[1] !== undefined) {
    return angleMatch[1].trim().toLowerCase();
  }
  const bareMatch = BARE_EMAIL_REGEX.exec(from);
  if (bareMatch?.[1] !== undefined) {
    return bareMatch[1].trim().toLowerCase();
  }
  return from.trim().toLowerCase();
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

  for (const match of value.matchAll(AUTH_RESULT_REGEX)) {
    const key = match[1]?.toLowerCase();
    const val = match[2]?.toLowerCase();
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

  const sender = extractSender(h.from);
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
