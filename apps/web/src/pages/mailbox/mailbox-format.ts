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

const MINUTE_MS = 60_000;

/** Thư đã chờ bao lâu tính tới `now`. Hai phần lớn nhất, phần bằng 0 thì bỏ. */
export function waitText(t: TFunction, receivedAt: string, now: number): string {
  const total = Math.floor((now - Date.parse(receivedAt)) / MINUTE_MS);
  if (total < 1) {
    return t('mailbox:queue.wait.under');
  }
  const days = Math.floor(total / (24 * 60));
  const hours = Math.floor(total / 60) % 24;
  const parts =
    days > 0
      ? ([
          ['days', days],
          ['hours', hours],
        ] as const)
      : ([
          ['hours', hours],
          ['minutes', total % 60],
        ] as const);
  return parts
    .filter(([, count]) => count > 0)
    .map(([unit, count]) => t(`mailbox:queue.wait.${unit}`, { count }))
    .join(' ');
}
