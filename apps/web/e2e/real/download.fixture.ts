import type { Page as PwPage } from '@playwright/test';
import { expectSafe } from '../helpers';
import { safely } from './users.fixture';

const DOWNLOAD_TIMEOUT = 30_000;

export interface CapturedDownload {
  fileName: string;
  file: Buffer;
}

/**
 * Làm một thao tác tải tệp trên màn rồi lấy tên và nội dung tệp. `apiPath` không kèm query. Không lọc
 * mã trạng thái khi chờ phản hồi, để máy chủ từ chối thì ca báo ngay, không treo chờ tệp.
 */
export async function captureDownload(
  page: PwPage,
  apiPath: string,
  action: () => Promise<void>,
): Promise<CapturedDownload> {
  const pathname = `/api/v1${apiPath}`;
  const downloading = page.waitForEvent('download', { timeout: DOWNLOAD_TIMEOUT });
  // Dừng sớm ở dưới thì lời chờ này còn dở. Bắt lỗi ở đây để không thành lỗi không ai xử lý.
  downloading.catch(() => undefined);

  const [response] = await safely(
    () =>
      Promise.all([
        page.waitForResponse(
          (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === pathname,
          { timeout: DOWNLOAD_TIMEOUT },
        ),
        action(),
      ]),
    'Màn phải gửi GET tải tệp',
  );
  expectSafe(response.status() === 200, 'GET tải tệp phải trả 200');

  return safely(async () => {
    const [file, download] = await Promise.all([response.body(), downloading]);
    const fileName = download.suggestedFilename();
    await download.delete();
    return { fileName, file };
  }, 'Không nhận được tệp tải về');
}
