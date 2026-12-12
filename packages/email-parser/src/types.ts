import type { ManualQueueReason, SkipReason } from '@vpm/shared';

export interface MailHeaders {
  from: string;
  subject: string;
  date: Date | null;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  autoSubmitted: string | null;
  xAutoreply: string | null;
  authenticationResults: string | null;
}

export interface RawMail {
  headers: MailHeaders;
  html: string;
}

export interface AuthResult {
  spf: string | null;
  dkim: string | null;
  dmarc: string | null;
}

export type FilterAction = 'DAT_LOC' | 'BO_QUA' | 'HANG_DOI_TAY';

export type SourceFilterReason =
  | Extract<SkipReason, 'RE_FW' | 'NGUOI_GUI_LA' | 'VONG_LAP'>
  | Extract<ManualQueueReason, 'XAC_THUC_THAT_BAI'>;

export interface SourceFilterResult {
  action: FilterAction;
  reason: SourceFilterReason | null;
  sender: string;
  senderOk: boolean;
  subjectOk: boolean;
  isReFw: boolean;
  auth: AuthResult;
}

export interface ReviewRule {
  match: 'prefix' | 'contains';
  pattern: string;
}

export interface ParserConfig {
  allowedSenders: string[];
  systemSenders: string[];
  subjectRegex: RegExp;
  requireDmarcPass: boolean;
  reviewRules: ReviewRule[];
  repeatWindowHours: number;
}

export interface InputMail {
  file: string;
  raw: Uint8Array;
}

export interface EmailOutcome {
  file: string;
  headerDate: Date | null;
  filter: SourceFilterResult;
}
