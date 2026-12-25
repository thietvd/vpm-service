import { XLSX_MIME_TYPE } from '@vpm/api-client';

export const IMPORT_MAX_FILE_BYTES = 10 * 1024 * 1024;

export type ImportFileProblem = 'extension' | 'size' | 'empty';

/** Chỉ để báo sớm tại ô. Máy chủ vẫn là nơi quyết định. */
export function checkImportFile(file: File): ImportFileProblem | null {
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    return 'extension';
  }
  if (file.size === 0) {
    return 'empty';
  }
  return file.size > IMPORT_MAX_FILE_BYTES ? 'size' : null;
}

/**
 * Chép nội dung vào bộ nhớ, để lượt nhập thật gửi đúng nội dung đã chạy thử dù tệp trên đĩa vừa bị
 * sửa hoặc xóa. Không đọc được tệp thì ném lỗi.
 */
export async function snapshotImportFile(file: File): Promise<File> {
  return new File([await file.arrayBuffer()], file.name, { type: XLSX_MIME_TYPE });
}
