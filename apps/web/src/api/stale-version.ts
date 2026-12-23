import { ApiRequestError } from '@vpm/api-client';

/** Máy chủ từ chối vì bản ghi đã được lưu ở nơi khác. Các lỗi 409 khác không tính. */
export function isStaleVersionError(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'STALE_VERSION';
}
