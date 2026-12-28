import { ApiRequestError, IMPORT_KINDS, type ImportKind } from '@vpm/api-client';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import i18n from '../../i18n';
import { describeImportError, describeTemplateError, importColumnLabel } from './import-errors';

const CANARY = 'CANARY_MAY_CHU';
const vi = i18n.getFixedT('vi');
const en = i18n.getFixedT('en');
const failWith = (status: number, code: string, details?: Record<string, unknown>) =>
  new ApiRequestError(status, code, CANARY, details);

type Step = 'check' | 'commit';
const BOTH: Step[] = ['check', 'commit'];
const ALL_KINDS: readonly ImportKind[] = IMPORT_KINDS;

const NETWORK = {
  vi: 'Không thể kết nối tới máy chủ. Vui lòng kiểm tra mạng và thử lại.',
  en: 'Unable to reach the server. Please check your connection and try again.',
};
const UNKNOWN = {
  vi: 'Đã xảy ra lỗi không xác định. Vui lòng thử lại.',
  en: 'An unexpected error occurred. Please try again.',
};
const SERVER = {
  vi: 'Máy chủ gặp sự cố. Vui lòng thử lại sau.',
  en: 'The server encountered an error. Please try again later.',
};
const LOCKED = {
  vi: 'Hệ thống đang bận xử lý dữ liệu liên quan. Vui lòng thử lại sau giây lát.',
  en: 'The system is busy processing related data. Please try again shortly.',
};
const FORBIDDEN = {
  vi: 'Bạn không có quyền thực hiện thao tác này.',
  en: 'You do not have permission to perform this action.',
};
const UNKNOWN_OUTCOME = {
  vi: 'Mất kết nối khi đang nhập nên chưa rõ dữ liệu đã được ghi hay chưa. Kiểm danh sách thiết bị và nhật ký trước khi nhập lại.',
  en: 'The connection was lost during the import, so it is unclear whether data was saved. Check the equipment list and the audit log before importing again.',
};
const TOO_LARGE = {
  vi: 'Tệp lớn hơn 10 MB. Tách tệp rồi thử lại.',
  en: 'The file is larger than 10 MB. Split it and try again.',
};
const BUSY = {
  vi: 'Hệ thống đang xử lý tệp của người khác. Thử lại sau giây lát.',
  en: 'The system is processing files for other users. Try again shortly.',
};
const FORBIDDEN_EQUIPMENT = {
  vi: 'Không được nhập tệp này. Tệp có cột giá hoặc mật khẩu BIOS mà bạn không có quyền, hoặc quyền của bạn vừa thay đổi.',
  en: 'This file cannot be imported. It has price or BIOS password columns you are not allowed to use, or your permissions have just changed.',
};
const UNREADABLE = {
  vi: 'Không đọc được tệp. Tệp phải là .xlsx đúng định dạng và không quá 20.000 dòng.',
  en: 'The file could not be read. It must be a valid .xlsx file with at most 20,000 rows.',
};
const MISSING = {
  vi: 'Tệp thiếu cột bắt buộc: Số seri (S/N), Khách hàng.',
  en: 'The file is missing required columns: Số seri (S/N), Khách hàng.',
};
const DUPLICATE = {
  vi: 'Cột Số seri module xuất hiện nhiều lần trong tệp.',
  en: 'Column Số seri module appears more than once in the file.',
};
const MISSING_PLAIN = {
  vi: 'Tệp thiếu cột bắt buộc.',
  en: 'The file is missing a required column.',
};
const DUPLICATE_PLAIN = {
  vi: 'Tệp có nhiều cột bị trùng tiêu đề.',
  en: 'The file contains duplicate column headers.',
};
const NOT_FOUND = {
  vi: 'Không tìm thấy dữ liệu yêu cầu.',
  en: 'The requested record was not found.',
};
const CONFLICT = {
  vi: 'Thao tác không phù hợp với trạng thái hiện tại.',
  en: 'This action conflicts with the current state.',
};
const SERIAL_NO_CONFLICT = {
  vi: 'Có S/N trong tệp vừa được người khác tạo. Chưa ghi dòng nào, hãy bấm Chạy thử rồi nhập lại.',
  en: 'A serial number in this file was just created by someone else. Nothing was saved. Run check again, then import it.',
};

interface Row {
  name: string;
  error: unknown;
  steps: Step[];
  kinds: readonly ImportKind[];
  text: { vi: string; en: string };
}
const ROWS: Row[] = [
  {
    name: 'nhập thật mất mạng',
    error: new TypeError(CANARY),
    steps: ['commit'],
    kinds: ALL_KINDS,
    text: UNKNOWN_OUTCOME,
  },
  {
    name: 'nhập thật 502',
    error: failWith(502, 'INTERNAL_ERROR'),
    steps: ['commit'],
    kinds: ALL_KINDS,
    text: UNKNOWN_OUTCOME,
  },
  {
    name: 'nhập thật thân hỏng',
    error: new SyntaxError(CANARY),
    steps: ['commit'],
    kinds: ALL_KINDS,
    text: UNKNOWN_OUTCOME,
  },
  {
    name: 'chạy thử mất mạng',
    error: new TypeError(CANARY),
    steps: ['check'],
    kinds: ALL_KINDS,
    text: NETWORK,
  },
  {
    name: 'chạy thử 500',
    error: failWith(500, 'INTERNAL_ERROR'),
    steps: ['check'],
    kinds: ALL_KINDS,
    text: SERVER,
  },
  {
    name: 'chạy thử thân hỏng',
    error: new SyntaxError(CANARY),
    steps: ['check'],
    kinds: ALL_KINDS,
    text: UNKNOWN,
  },
  {
    name: '413',
    error: failWith(413, 'PAYLOAD_TOO_LARGE'),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: TOO_LARGE,
  },
  {
    name: '413 thân không phải JSON',
    error: failWith(413, 'INTERNAL_ERROR'),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: TOO_LARGE,
  },
  {
    name: '429 chờ khóa quá lâu',
    error: failWith(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' }),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: LOCKED,
  },
  {
    name: '429 hết chỗ',
    error: failWith(429, 'RATE_LIMITED'),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: BUSY,
  },
  {
    name: '403 khi nhập thiết bị',
    error: failWith(403, 'FORBIDDEN'),
    steps: BOTH,
    kinds: ['equipment'],
    text: FORBIDDEN_EQUIPMENT,
  },
  {
    name: '403 khi nhập module, liên hệ',
    error: failWith(403, 'FORBIDDEN'),
    steps: BOTH,
    kinds: ['modules', 'contacts'],
    text: FORBIDDEN,
  },
  {
    name: '400 thiếu cột',
    error: failWith(400, 'MISSING_COLUMN', { columns: ['serial_no', 'customer_name'] }),
    steps: BOTH,
    kinds: ['equipment'],
    text: MISSING,
  },
  {
    name: '400 trùng cột',
    error: failWith(400, 'DUPLICATE_COLUMN', { column: 'serial_no' }),
    steps: BOTH,
    kinds: ['modules'],
    text: DUPLICATE,
  },
  {
    name: '400 không đọc được tệp',
    error: failWith(400, 'VALIDATION_FAILED'),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: UNREADABLE,
  },
  {
    name: 'T284-05: 409 trùng S/N khi nhập thiết bị',
    error: failWith(409, 'CONFLICT', { field: 'serial_no' }),
    steps: BOTH,
    kinds: ['equipment'],
    text: SERIAL_NO_CONFLICT,
  },
  {
    name: 'T284-05: 409 trùng S/N ở module, liên hệ dùng câu cũ',
    error: failWith(409, 'CONFLICT', { field: 'serial_no' }),
    steps: BOTH,
    kinds: ['modules', 'contacts'],
    text: CONFLICT,
  },
  {
    name: 'T284-05: 409 CONFLICT không có field dùng câu cũ',
    error: failWith(409, 'CONFLICT'),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: CONFLICT,
  },
  {
    name: 'T284-05: 409 CONFLICT field khác dùng câu cũ',
    error: failWith(409, 'CONFLICT', { field: 'other' }),
    steps: BOTH,
    kinds: ['equipment'],
    text: CONFLICT,
  },
  {
    name: 'T284-05: đúng mã và trường nhưng sai status (400) dùng câu cũ',
    error: failWith(400, 'CONFLICT', { field: 'serial_no' }),
    steps: BOTH,
    kinds: ['equipment'],
    text: CONFLICT,
  },
  {
    name: 'T284-05: 409 mã khác cùng trường serial_no dịch theo mã gốc',
    error: failWith(409, 'NOT_FOUND', { field: 'serial_no' }),
    steps: BOTH,
    kinds: ['equipment'],
    text: NOT_FOUND,
  },
  {
    name: 'mã khác',
    error: failWith(404, 'NOT_FOUND'),
    steps: BOTH,
    kinds: ALL_KINDS,
    text: NOT_FOUND,
  },
];

const describeBoth = (error: unknown, kind: ImportKind, step: Step) => ({
  vi: describeImportError(vi, error, { kind, step }),
  en: describeImportError(en, error, { kind, step }),
});

describe('describeImportError', () => {
  it.each(ROWS)('14-R9: $name', ({ error, steps, kinds, text }) => {
    for (const step of steps) {
      for (const kind of kinds) {
        const actual = describeBoth(error, kind, step);
        const both = `${actual.vi} ${actual.en}`;
        expectSafe(!both.includes('serial_no'), 'Không được lộ key tiếng Anh của cột');
        expectSafe(!both.includes(CANARY), 'Không được hiện câu của máy chủ');
        expectSafe(actual.vi === text.vi, 'Câu tiếng Việt phải đúng');
        expectSafe(actual.en === text.en, 'Câu tiếng Anh phải đúng');
      }
    }
  });

  it.each([
    ['thiếu details', 'MISSING_COLUMN', undefined, MISSING_PLAIN],
    ['columns không phải mảng', 'MISSING_COLUMN', { columns: 'serial_no' }, MISSING_PLAIN],
    ['columns rỗng', 'MISSING_COLUMN', { columns: [] }, MISSING_PLAIN],
    ['columns có phần tử lạ', 'MISSING_COLUMN', { columns: ['serial_no', 7] }, MISSING_PLAIN],
    ['thiếu details', 'DUPLICATE_COLUMN', undefined, DUPLICATE_PLAIN],
    ['column không phải chuỗi', 'DUPLICATE_COLUMN', { column: 7 }, DUPLICATE_PLAIN],
  ])('14-R10: %s ở %s thì ra câu chung', (_name, code, details, text) => {
    const tryDescribe = () => {
      try {
        return describeBoth(failWith(400, code, details), 'equipment', 'check');
      } catch {
        return null;
      }
    };
    const actual = tryDescribe();
    expectSafe(actual !== null, 'Không được ném lỗi');
    expectSafe(actual?.vi === text.vi, 'Câu tiếng Việt phải là câu chung');
    expectSafe(actual?.en === text.en, 'Câu tiếng Anh phải là câu chung');
  });
});

describe('describeTemplateError', () => {
  it.each([
    ['429 hết chỗ', failWith(429, 'RATE_LIMITED'), BUSY],
    ['429 chờ khóa', failWith(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' }), LOCKED],
    ['403', failWith(403, 'FORBIDDEN'), FORBIDDEN],
    ['mất mạng', new TypeError(CANARY), NETWORK],
  ])('14-R9: [Ca thêm] tải tệp mẫu lỗi %s', (_name, error, text) => {
    expectSafe(describeTemplateError(vi, error) === text.vi, 'Câu tiếng Việt phải đúng');
    expectSafe(describeTemplateError(en, error) === text.en, 'Câu tiếng Anh phải đúng');
  });
});

describe('importColumnLabel', () => {
  it('14-R9: [Ca thêm] cùng một key thì nhãn theo loại tệp, giống nhau ở hai ngôn ngữ', () => {
    for (const t of [vi, en]) {
      expectSafe(
        importColumnLabel(t, 'equipment', 'serial_no') === 'Số seri (S/N)' &&
          importColumnLabel(t, 'modules', 'serial_no') === 'Số seri module' &&
          importColumnLabel(t, 'contacts', 'equipment_serial_no') === 'Số seri thiết bị',
        'Nhãn phải là tiêu đề cột trong tệp',
      );
    }
  });

  it('14-R9: [Ca thêm] key lạ thì giữ nguyên', () => {
    expectSafe(importColumnLabel(vi, 'contacts', 'cot_la') === 'cot_la', 'Phải giữ nguyên key lạ');
  });
});

describe('câu cảnh báo BRANCH_VALUE_MISMATCH', () => {
  it('14-R9: [Ca thêm] nói về dòng trước trong tệp, không nói về dữ liệu đã có (D52)', () => {
    expectSafe(
      vi('errors:BRANCH_VALUE_MISMATCH') ===
        'Giá trị khác với dòng trước của cùng chi nhánh trong tệp. Hệ thống dùng giá trị đầu tiên.',
      'Câu tiếng Việt phải đúng nghĩa',
    );
    expectSafe(
      en('errors:BRANCH_VALUE_MISMATCH') ===
        'The value differs from an earlier row for the same branch in this file. The first value is used.',
      'Câu tiếng Anh phải đúng nghĩa',
    );
  });
});
