import type { EmailTemplateFields, ManualQueueReason, SkipReason } from '@vpm/shared';
import type { ContactLine } from './contacts.js';
import type { Table } from './html.js';

export interface MailHeaders {
  from: string;
  /** The address itself, never the display name; null unless there is one `From` header with one address. */
  fromAddress: string | null;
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
  /** `To` then `Cc`, lowercase, no duplicates. */
  recipients: string[];
  hasAttachment: boolean;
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
  fields: EmailTemplateFields;
}

export interface InputMail {
  file: string;
  raw: Uint8Array;
}

export type EmailType = 'TU_DONG' | 'NGUOI_NHAP';

export interface TableFields {
  hasFieldTable: boolean;
  terminalNo: string | null;
  referenceNo: string | null;
  machineType: string;
  locationTag: string;
  address: string;
  contacts: string[];
  contactLines: ContactLine[];
  hasPrimaryContact: boolean;
  stepRaw: string;
  step: string;
  stepMultiLine: boolean;
  stepValid: boolean;
  problemLines: string[];
  problemFirstLine: string;
  towerCell: string;
  events: Table[];
  eventsCount: number;
  emailType: EmailType;
  faultStartTime: string | null;
}

export type TowerSide = 'LEFT' | 'RIGHT';

export type TowerRawKind = 'EXACT' | 'LEADING_WITH_NOTE' | 'EMPTY' | 'MIXED_TEXT';

export interface TowerResult {
  tower: TowerSide;
  towerNote: string | null;
  towerInferred: boolean;
  towerRawKind: TowerRawKind;
  towerKey: string;
}

export type IntroForm = 'a' | 'b' | 'c' | 'd';

export interface IntroResult {
  introText: string;
  introForm: IntroForm | null;
  introFaultName: string;
  faultCategory: string | null;
}

export type Lifecycle =
  | 'TAO_MOI'
  | 'LOAI_LOI_CAN_DUYET'
  | 'CAP_NHAT_GUI_LAI'
  | 'BO_TRUNG'
  | 'TMS_ARRIVED'
  | 'TMS_PENDING_ARRIVAL'
  | 'DONG_TMS'
  | 'TMS_KHONG_KHOP'
  | 'GAN_CHO'
  | 'BUOC_TMS_LA'
  | 'KHONG_KHOP_MAU'
  | 'THIEU_TRUONG_BAT_BUOC';

/** What the incident rules need; the API rebuilds it from a stored `parsed`. */
export type IncidentSource = Pick<
  TableFields,
  | 'hasFieldTable'
  | 'stepValid'
  | 'step'
  | 'referenceNo'
  | 'terminalNo'
  | 'faultStartTime'
  | 'problemLines'
>;

export type OwnReason = 'KHONG_KHOP_MAU' | 'BUOC_TMS_LA' | 'THIEU_TRUONG_BAT_BUOC';

export type MatchReason = 'KHONG_TIM_THAY_THIET_BI' | 'NHIEU_THIET_BI' | 'KHAC_KHACH_HANG';

export interface PriorTicket {
  referenceNo: string;
  faultStartTime: string;
  problemFirstLine: string;
}

export interface RepeatResult {
  repeat: boolean;
  sameProblem: boolean | null;
}

export interface EmailOutcome {
  file: string;
  headerDate: Date | null;
  filter: SourceFilterResult;
  table: TableFields;
  tower: TowerResult;
  intro: IntroResult;
  faultName: string;
  isReviewFault: boolean;
  lifecycle: Lifecycle | null;
  queueReason: ManualQueueReason | null;
  repeat: RepeatResult;
}
