// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../e2e/helpers-core';
import { OBJECT_URL_TTL_MS, saveBlob } from './save-blob';

const FILE_URL = 'blob:tep-mau';
const FILE = new Blob(['x']);

/** jsdom không có hai hàm này. */
const createObjectURL = vi.fn<typeof URL.createObjectURL>();
const revokeObjectURL = vi.fn<typeof URL.revokeObjectURL>();

const revokedOnce = () =>
  revokeObjectURL.mock.calls.length === 1 && revokeObjectURL.mock.calls[0]?.[0] === FILE_URL;

describe('saveBlob', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    createObjectURL.mockReset().mockReturnValue(FILE_URL);
    revokeObjectURL.mockReset();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(URL, 'createObjectURL');
    Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  it('14-B1: bấm thẻ tải đúng một lần, gỡ thẻ, thu hồi URL đúng lúc', () => {
    const clicked: { download: string; href: string; attached: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push({ download: this.download, href: this.href, attached: this.isConnected });
    });

    saveBlob(FILE, 'tep-mau.xlsx');

    expectSafe(clicked.length === 1, 'Phải bấm thẻ tải đúng một lần');
    expectSafe(clicked[0]?.download === 'tep-mau.xlsx', 'Thẻ tải phải có đúng tên tệp');
    expectSafe(
      clicked[0]?.href === FILE_URL && clicked[0].attached,
      'Thẻ tải phải nằm trong trang và trỏ đúng tệp',
    );
    expectSafe(
      createObjectURL.mock.calls.length === 1 && createObjectURL.mock.calls[0]?.[0] === FILE,
      'Phải tạo URL từ đúng tệp nhận được',
    );
    expectSafe(document.querySelector('a') === null, 'Thẻ tải phải được gỡ');

    vi.advanceTimersByTime(OBJECT_URL_TTL_MS - 1);
    expectSafe(revokeObjectURL.mock.calls.length === 0, 'Chưa tới hạn thì chưa được thu hồi URL');
    vi.advanceTimersByTime(1);
    expectSafe(revokedOnce(), 'Tới hạn phải thu hồi đúng URL, một lần');
    vi.advanceTimersByTime(OBJECT_URL_TTL_MS * 10);
    expectSafe(revokedOnce(), 'Không được thu hồi lần hai');
  });

  it('14-B2: bấm thẻ bị lỗi thì vẫn ném lỗi, gỡ thẻ và thu hồi URL', () => {
    const failure = new Error('click');
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      throw failure;
    });
    let caught: unknown = null;
    try {
      saveBlob(FILE, 'tep-mau.xlsx');
    } catch (error) {
      caught = error;
    }
    vi.advanceTimersByTime(OBJECT_URL_TTL_MS);
    expectSafe(revokedOnce(), 'Bấm lỗi vẫn phải thu hồi URL');
    expectSafe(caught === failure, 'Phải ném lại đúng lỗi');
    expectSafe(document.querySelector('a') === null, 'Thẻ tải phải được gỡ');
  });
});
