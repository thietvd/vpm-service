/** Trình duyệt cần URL còn sống một lúc sau khi bấm thì mới bắt đầu tải. */
export const OBJECT_URL_TTL_MS = 1_000;

export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = fileName;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_TTL_MS);
  }
}
