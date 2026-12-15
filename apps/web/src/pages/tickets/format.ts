const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export function formatVnDateTime(iso: string | null | undefined, fallback = '—'): string {
  if (!iso) {
    return fallback;
  }
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    return iso;
  }
  const shifted = new Date(ms + VN_OFFSET_MS);
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const min = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}

export function formatVnDate(dateStr: string | null | undefined, fallback = '—'): string {
  if (!dateStr) {
    return fallback;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  return formatVnDateTime(dateStr, fallback);
}
