import type { ImportKind } from '@vpm/api-client';
import type { ImportResult } from '@vpm/shared';
import { fireEvent } from '@testing-library/react';
import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  changeLanguage,
  makeCommitResult,
  makeErrors,
  makeImportResult,
  mockImportApi,
  openConfirm,
  pickChoice,
  RAW_CANARY,
  renderImport,
  runCheck,
  setupImportTests,
  submitConfirm,
  textOf,
  waitForStage,
} from '../../../test/helpers/excel';
import { waitForSafe } from '../../../test/helpers/safe-dom';

const KIND_LABELS: Record<ImportKind, string> = {
  equipment: 'Thiết bị',
  modules: 'Module',
  contacts: 'Liên hệ',
};
const SKIP_ERRORS = 'Bỏ dòng lỗi, nhập phần còn lại';

/** Chạy thử một tệp trên màn thật, trả `commit` để nhập tiếp. */
async function check(
  dryRunResult: ImportResult,
  commitResult: ImportResult = makeCommitResult(),
  kind: ImportKind = 'equipment',
) {
  mockImportApi(({ dryRun }) => (dryRun === 'true' ? dryRunResult : commitResult));
  renderImport();
  if (kind !== 'equipment') pickChoice(KIND_LABELS[kind]);
  pickChoice(SKIP_ERRORS);
  await runCheck();
  return async () => {
    await openConfirm();
    pickChoice('Tôi đã gom đủ mọi module của từng máy');
    submitConfirm();
    await waitForStage('commit');
  };
}

const stat = (field: string) => textOf(`import-stat-${field}`);
const issues = (group: 'errors' | 'warnings') =>
  Array.from(
    document.querySelectorAll(`[data-testid="import-${group}"] li`),
    (item) => item.textContent ?? '',
  );
function openIssuePage(label: string): void {
  const button = document.querySelector<HTMLButtonElement>(
    `[data-testid="import-errors"] button[aria-label="${label}"]`,
  );
  if (button !== null) fireEvent.click(button);
}

describe('EQ-03: kết quả', () => {
  setupImportTests();

  it('14-N7: chạy thử hiện ba số ghi là 0 của API, câu chưa ghi, chi nhánh ở nhóm "sẽ tạo"', async () => {
    const branches = [{ customer_name: 'Khách Mẫu', branch_name: 'Nhánh Mới' }];
    const commit = await check(
      makeImportResult({ total_rows: 7, valid_rows: 5, branches_created: branches }),
      makeImportResult({
        total_rows: 7,
        valid_rows: 5,
        imported_rows: 4,
        created: 3,
        updated: 1,
        branches_created: branches,
      }),
    );
    expectSafe(stat('total_rows') === 'Tổng số dòng7', 'Phải hiện tổng số dòng');
    expectSafe(stat('valid_rows') === 'Dòng hợp lệ5', 'Phải hiện số dòng hợp lệ');
    expectSafe(stat('imported_rows') === 'Dòng đã ghi0', 'Chạy thử phải hiện 0 dòng đã ghi');
    expectSafe(stat('created') === 'Thiết bị đã tạo0', 'Chạy thử phải hiện 0 máy đã tạo');
    expectSafe(stat('updated') === 'Thiết bị đã cập nhật0', 'Chạy thử phải hiện 0 máy cập nhật');
    const checked = textOf('import-result') ?? '';
    expectSafe(checked.includes('Chưa ghi gì vào hệ thống.'), 'Phải có câu chưa ghi');
    expectSafe(
      checked.includes('Chi nhánh sẽ tạo (1)') && checked.includes('Khách Mẫu – Nhánh Mới'),
      'Chi nhánh phải nằm ở nhóm sẽ tạo',
    );

    await commit();
    expectSafe(stat('imported_rows') === 'Dòng đã ghi4', 'Phải hiện số dòng đã ghi thật');
    expectSafe(stat('created') === 'Thiết bị đã tạo3', 'Phải hiện số máy đã tạo thật');
    expectSafe(stat('updated') === 'Thiết bị đã cập nhật1', 'Phải hiện số máy cập nhật thật');
    const imported = textOf('import-result') ?? '';
    expectSafe(!imported.includes('Chưa ghi gì vào hệ thống.'), 'Đã ghi thì bỏ câu chưa ghi');
    expectSafe(
      imported.includes('Chi nhánh đã tạo (1)') && !imported.includes('sẽ tạo'),
      'Chi nhánh phải nằm ở nhóm đã tạo',
    );
  });

  it.each([
    ['modules', 'Module đã tạo'],
    ['contacts', 'Liên hệ đã tạo'],
  ] as const)(
    '14-N7: loại %s có nhãn số đã tạo riêng, không có số cập nhật',
    async (kind, label) => {
      const commit = await check(makeImportResult(), makeCommitResult({ created: 6 }), kind);
      expectSafe(stat('updated') === null, 'Không được có số cập nhật');
      expectSafe(textOf('import-branches') === null, 'Không có chi nhánh thì không hiện khối');
      await commit();
      expectSafe(stat('created') === `${label}6`, 'Nhãn số đã tạo phải theo loại');
      expectSafe(stat('updated') === null, 'Không được có số cập nhật');
    },
  );

  it('14-N8: lỗi và cảnh báo đúng dòng, nhãn cột tiếng Việt ở cả hai ngôn ngữ, không có câu của máy chủ', async () => {
    await check(
      makeImportResult({
        errors: [
          { row: 5, column: 'serial_no', code: 'CELL_MUST_BE_TEXT', message: RAW_CANARY },
          { row: 6, column: null, code: 'EQUIPMENT_HAS_ERRORS', message: RAW_CANARY },
        ],
        warnings: [
          { row: 7, column: 'branch_address', code: 'BRANCH_VALUE_MISMATCH', message: RAW_CANARY },
        ],
      }),
    );
    const verify = (expected: { errors: string[]; warnings: string[]; titles: string[] }) => {
      const shown = textOf('import-result') ?? '';
      expectSafe(!shown.includes('serial_no'), 'Không được hiện key của cột');
      expectSafe(!shown.includes(RAW_CANARY), 'Không được hiện câu của máy chủ');
      expectSafe(issues('errors').join('|') === expected.errors.join('|'), 'Lỗi phải đúng câu');
      expectSafe(
        issues('warnings').join('|') === expected.warnings.join('|'),
        'Cảnh báo phải đúng câu',
      );
      expectSafe(
        expected.titles.every((title) => shown.includes(title)),
        'Hai khối phải có tiêu đề kèm số lượng',
      );
    };
    verify({
      errors: [
        'Dòng 5, cột Số seri (S/N): Ô dữ liệu phải ở định dạng văn bản (Text).',
        'Dòng 6: Thiết bị bị bỏ qua vì có dòng dữ liệu khác bị lỗi.',
      ],
      warnings: [
        'Dòng 7, cột Địa chỉ chi nhánh: Giá trị khác với dòng trước của cùng chi nhánh trong tệp. Hệ thống dùng giá trị đầu tiên.',
      ],
      titles: ['Dòng lỗi (2)', 'Cảnh báo (1)', 'Cảnh báo không chặn nhập.'],
    });
    await changeLanguage('en');
    const errorsEn = issues('errors');
    expectSafe(
      errorsEn[0]?.startsWith('Row 5, column Số seri (S/N): ') === true &&
        errorsEn[1]?.startsWith('Row 6: ') === true,
      'Bản tiếng Anh vẫn phải dùng tên cột trong tệp',
    );
    verify({
      errors: errorsEn,
      warnings: [
        'Row 7, column Địa chỉ chi nhánh: The value differs from an earlier row for the same branch in this file. The first value is used.',
      ],
      titles: ['Rows with errors (2)', 'Warnings (1)', 'Warnings do not block the import.'],
    });
  });

  it('14-N9: 120 lỗi thì trang 1 có 50, trang 3 có 20, có kết quả mới thì về trang 1', async () => {
    const errors = makeErrors(120);
    const commit = await check(
      makeImportResult({ total_rows: 122, errors }),
      makeCommitResult({ total_rows: 122, errors }),
    );
    const isFirstPage = () =>
      issues('errors').length === 50 && issues('errors')[0]?.startsWith('Dòng 2,') === true;
    expectSafe(isFirstPage(), 'Trang 1 phải có 50 dòng đầu');
    openIssuePage('Trang 3');
    await waitForSafe(() => issues('errors').length === 20, 'Trang 3 phải có 20 dòng');
    expectSafe(
      issues('errors')[0]?.startsWith('Dòng 102,') === true,
      'Trang 3 phải bắt đầu từ lỗi thứ 101',
    );
    await commit();
    expectSafe(isFirstPage(), 'Có kết quả mới thì phải về trang 1');
  });

  it('14-N9: [Ca thêm] lỗi và cảnh báo có trang riêng, khối trang có tên riêng', async () => {
    await check(
      makeImportResult({
        total_rows: 122,
        errors: makeErrors(60),
        warnings: makeErrors(60).map((item) => ({
          ...item,
          column: 'branch_address',
          code: 'BRANCH_VALUE_MISMATCH' as const,
        })),
      }),
    );
    openIssuePage('Trang 2');
    await waitForSafe(() => issues('errors').length === 10, 'Trang 2 của lỗi phải có 10 dòng');
    expectSafe(issues('warnings').length === 50, 'Cảnh báo phải giữ trang 1');
    expectSafe(
      document.querySelector(
        '[data-testid="import-errors"] [aria-label="Trang của danh sách lỗi"]',
      ) !== null &&
        document.querySelector(
          '[data-testid="import-warnings"] [aria-label="Trang của danh sách cảnh báo"]',
        ) !== null,
      'Mỗi khối trang phải có tên riêng',
    );
  });

  const OUTCOMES = {
    complete: 'Đã nhập xong.',
    partial: 'Đã nhập một phần. Các dòng lỗi bị bỏ qua.',
    nothing: 'Không có dòng nào được ghi.',
  };
  it.each([
    ['nothing', { imported_rows: 0, created: 0 }, 'alert'],
    ['partial', { imported_rows: 1, valid_rows: 1, errors: makeErrors(1) }, 'alert'],
    ['complete', {}, 'status'],
  ] as const)('14-N10: nhập thật ra %s thì có đúng tiêu đề', async (outcome, overrides, role) => {
    const commit = await check(
      makeImportResult(),
      makeCommitResult({
        ...overrides,
        errors: 'errors' in overrides ? [...overrides.errors] : [],
      }),
    );
    await commit();
    const shown = textOf('import-result') ?? '';
    expectSafe(shown.includes(OUTCOMES[outcome]), 'Phải có tiêu đề đúng kết quả');
    expectSafe(
      Object.entries(OUTCOMES).every(([key, text]) => key === outcome || !shown.includes(text)),
      'Không được có tiêu đề khác',
    );
    // AdminAlert: cảnh báo vàng có role alert, báo thành công xanh có role status.
    expectSafe(
      document
        .querySelector(`[data-testid="import-result"] [role="${role}"]`)
        ?.textContent?.includes(OUTCOMES[outcome]) === true,
      'Màu của tiêu đề phải theo kết quả',
    );
  });
});
