import type { EmailHealthDto } from '@vpm/shared';
import type { TFunction } from 'i18next';

/** Hai ngưỡng độ trễ của thiết kế bộ đọc email §13. Đúng bằng ngưỡng thì chưa cảnh báo. */
const MAX_P99_MS = 60_000;
const MAX_DELAY_MS = 5 * 60_000;

export function isDelayTooLong({ p99, max }: EmailHealthDto['last_24h']['delay_ms']): boolean {
  return (p99 ?? 0) > MAX_P99_MS || (max ?? 0) > MAX_DELAY_MS;
}

/** Bỏ phần lẻ chứ không làm tròn lên, để 59,96 giây không thành "60 giây". */
export function formatDuration(t: TFunction, language: string, ms: number): string {
  if (ms < 1000) {
    return t('mailbox:health.duration.ms', { value: ms });
  }
  if (ms < 60_000) {
    const tenths = Math.floor(ms / 100) / 10;
    return t('mailbox:health.duration.seconds', {
      value: new Intl.NumberFormat(language).format(tenths),
    });
  }
  const seconds = Math.floor(ms / 1000);
  return t('mailbox:health.duration.minutes', {
    minutes: Math.floor(seconds / 60),
    seconds: seconds % 60,
  });
}

/** Luôn một chữ số thập phân. */
export function formatRate(language: string, rate: number): string {
  return new Intl.NumberFormat(language, {
    style: 'percent',
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(rate);
}
