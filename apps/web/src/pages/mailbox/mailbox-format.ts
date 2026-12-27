import type { EmailState, ParsedEmailV1 } from '@vpm/shared';
import type { TFunction } from 'i18next';
import { tokens } from '../../theme/tokens.gen';

export function getEmailStateStyle(state: EmailState): { bg: string; color: string } {
  switch (state) {
    case 'DA_TAO_TICKET':
    case 'DA_CAP_NHAT_TICKET':
      return { bg: tokens.colors['success-soft'], color: tokens.colors.success };
    case 'HANG_DOI_TAY':
    case 'CHO_XAC_NHAN':
    case 'TMS_KHONG_KHOP':
      return { bg: tokens.colors['warning-soft'], color: tokens.colors.warning };
    case 'LOI':
      return { bg: tokens.colors['danger-soft'], color: tokens.colors.danger };
    case 'BO_QUA':
    case 'TRUNG':
      return { bg: tokens.colors.background, color: tokens.colors.muted };
    default:
      return { bg: tokens.colors['info-soft'], color: tokens.colors.info };
  }
}

export type MailboxCodeGroup =
  | 'states'
  | 'reasons'
  | 'lifecycles'
  | 'equipmentFrom'
  | 'warningFlags'
  | 'lastErrors'
  | 'lookupResults'
  | 'towers';

/** Mã chưa có nhãn (máy chủ mới hơn màn) thì hiện "Không rõ", không hiện mã thô. */
export function codeLabel(t: TFunction, group: MailboxCodeGroup, code: string): string {
  return t(`mailbox:${group}.${code}`, { defaultValue: t('mailbox:unknown') });
}

export function repeatLabel(t: TFunction, { repeat, same_problem: same }: ParsedEmailV1['repeat']) {
  if (!repeat) {
    return t('mailbox:repeat.no');
  }
  return t(`mailbox:repeat.${same === null ? 'yes' : same ? 'same' : 'different'}`);
}
