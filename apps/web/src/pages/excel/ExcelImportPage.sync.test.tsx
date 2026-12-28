import { act } from '@testing-library/react';
import type { ImportResult } from '@vpm/shared';
import type { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  changeLanguage,
  choice,
  chooseFile,
  dialogBox,
  isOpenButton,
  makeCommitResult,
  makeImportResult,
  makeXlsxFile,
  ME_ID,
  mockImportApi,
  openConfirm,
  pageButton,
  pageHas,
  pickChoice,
  press,
  renderImport,
  runCheck,
  settle,
  setupImportTests,
  stage,
  submitConfirm,
  textOf,
  waitForStage,
} from '../../../test/helpers/excel';
import { expectK7Invalidated, expectK7Untouched } from '../../../test/helpers/k7';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { clearScopedWriteState, runScopedWrite } from '../../queries/scoped-write';

const SKIP = 'Bỏ dòng lỗi, nhập phần còn lại';
const RUNNING = 'Lượt nhập trước vẫn đang chạy. Chờ xong rồi mới nhập tiếp.';
const DONE =
  'Lượt nhập trước đã kết thúc khi bạn rời trang. Kiểm danh sách thiết bị và nhật ký để biết dữ liệu đã được ghi chưa.';
const UNKNOWN_OUTCOME =
  'Mất kết nối khi đang nhập nên chưa rõ dữ liệu đã được ghi hay chưa. Kiểm danh sách thiết bị và nhật ký trước khi nhập lại.';

const UNKNOWN_ERRORS: [string, Error][] = [
  ['mất mạng', new TypeError('x')],
  ['502', apiError(502, 'INTERNAL_ERROR')],
  ['thân trả lời hỏng', new SyntaxError('x')],
];

const AFFECTED_KEYS = [
  ['equipment', 'getEquipment', ME_ID, 101],
  ['customers', 'listBranches', ME_ID, 7],
  ['audit', 'listAudit', ME_ID, null],
];
function seedCache(queryClient: QueryClient): void {
  for (const key of AFFECTED_KEYS) queryClient.setQueryData(key, { cu: true });
}

/** Chạy thử trả ngay, nhập thật giữ lại tới khi ca cho trả lời. */
function holdCommit() {
  const held = createDeferred<ImportResult>();
  const api = mockImportApi(({ dryRun }) =>
    dryRun === 'true' ? makeImportResult() : held.promise,
  );
  const commits = () => api.posts().filter((item) => item.dryRun === 'false');
  const checks = () => api.posts().filter((item) => item.dryRun === 'true');
  return { held, commits, checks };
}

/** Mở màn, chạy thử, xác nhận nhập thật rồi dừng lúc đang chờ máy chủ. */
async function startCommit() {
  const api = holdCommit();
  const view = renderImport();
  seedCache(view.queryClient);
  await runCheck();
  await openConfirm();
  submitConfirm();
  await waitForSafe(() => api.commits().length === 1, 'Phải gửi POST nhập thật');
  return { ...api, ...view };
}

const failure = () => textOf('import-failure');
const previous = () => textOf('import-previous');
/** Chữ mà trình đọc màn hình đọc kèm nút Chạy thử. `null`: nút không trỏ tới đâu. */
const checkReason = () => {
  const id = pageButton('Chạy thử')?.getAttribute('aria-describedby');
  return id ? (document.getElementById(id)?.textContent ?? 'trỏ sai') : null;
};

describe('EQ-03: bất đồng bộ', () => {
  setupImportTests();

  it('14-S1: bấm Chạy thử hai lần liền trong lúc còn đọc tệp thì chỉ 1 POST', async () => {
    const api = mockImportApi();
    renderImport();
    const file = makeXlsxFile();
    const reading = createDeferred<ArrayBuffer>();
    file.arrayBuffer = () => reading.promise;
    chooseFile(file);
    // Cùng một act, để màn chưa kịp dựng lại nút khóa giữa hai lần bấm.
    act(() => {
      press(pageButton('Chạy thử'));
      press(pageButton('Chạy thử'));
    });
    await settle();
    expectSafe(api.posts().length === 0, 'Chưa đọc xong tệp thì chưa được gửi');
    reading.resolve(new ArrayBuffer(3));
    await waitForStage('check');
    await settle();
    expectSafe(api.posts().length === 1, 'Hai lần bấm chỉ được gửi một POST');
  });

  it('14-S2: [Hồi quy] gửi hộp xác nhận hai lần liền thì chỉ 1 POST nhập thật', async () => {
    const { held, commits } = holdCommit();
    renderImport();
    await runCheck();
    await openConfirm();
    act(() => {
      submitConfirm();
      submitConfirm();
    });
    await settle();
    submitConfirm();
    held.resolve(makeCommitResult());
    await waitForStage('commit');
    expectSafe(commits().length === 1, 'Chỉ được gửi một POST nhập thật');
  });

  it('14-S3: rời màn khi chạy thử đang chờ thì hủy POST, không báo lỗi, không làm mới khóa', async () => {
    const held = createDeferred<ImportResult>();
    const api = mockImportApi(() => held.promise);
    const { queryClient, leave, comeBack } = renderImport();
    seedCache(queryClient);
    chooseFile(makeXlsxFile());
    press(pageButton('Chạy thử'));
    await waitForSafe(() => api.posts().length === 1, 'Phải gửi POST chạy thử');
    expectSafe(api.posts()[0]?.signal?.aborted === false, 'Đang chờ thì chưa được hủy');
    leave();
    expectSafe(api.posts()[0]?.signal?.aborted === true, 'Rời màn phải hủy POST');
    held.reject(new DOMException('x', 'AbortError'));
    await settle();
    comeBack();
    expectSafe(failure() === null && previous() === null, 'Mở lại màn không được báo gì');
    expectK7Untouched(queryClient, AFFECTED_KEYS, 'Chạy thử không được làm mới khóa');
  });

  /** Mở lại màn thấy lời báo lượt trước, bị khóa tới khi bấm "Đã hiểu", rồi chạy thử được. */
  async function expectPreviousDone(checks: () => unknown[]): Promise<void> {
    expectSafe(previous()?.includes(DONE) === true, 'Phải báo lượt trước đã kết thúc');
    const before = checks().length;
    chooseFile(makeXlsxFile());
    expectSafe(!isOpenButton(pageButton('Chạy thử')), 'Chưa bấm Đã hiểu thì phải khóa');
    press(pageButton('Chạy thử'));
    await settle();
    expectSafe(checks().length === before, 'Đang khóa thì không được gửi POST');
    press(pageButton('Đã hiểu'));
    expectSafe(previous() === null, 'Bấm Đã hiểu thì lời báo phải mất');
    await runCheck();
    expectSafe(checks().length === before + 1, 'Bấm Đã hiểu rồi thì phải chạy thử được');
  }

  it('14-S4: rời màn khi nhập thật đang chờ rồi máy chủ trả 200 thì làm mới ba nhóm khóa và báo khi mở lại', async () => {
    const { held, checks, queryClient, leave, comeBack } = await startCommit();
    leave();
    held.resolve(makeCommitResult());
    await settle();
    expectK7Invalidated(queryClient, AFFECTED_KEYS, 'Ba nhóm khóa phải bị đánh dấu cũ');
    comeBack();
    await expectPreviousDone(checks);
  });

  it('14-S5: mở lại màn trước khi có phản hồi thì báo đang chạy, khóa mọi ô, 0 POST', async () => {
    const { held, checks, commits, leave, comeBack } = await startCommit();
    leave();
    comeBack();
    expectSafe(previous() === RUNNING, 'Phải báo lượt trước đang chạy');
    expectSafe(
      Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]')).every(
        (input) => input.disabled,
      ) && choice('Tạo chi nhánh chưa có')?.disabled === true,
      'Mọi ô chọn phải khóa',
    );
    expectSafe(pageButton('Chọn tệp .xlsx')?.disabled === true, 'Ô tệp phải khóa');
    chooseFile(makeXlsxFile());
    press(pageButton('Chạy thử'));
    await settle();
    expectSafe(checks().length === 1, 'Không được gửi POST chạy thử mới');
    expectSafe(!isOpenButton(pageButton('Chạy thử')), 'Nút chạy thử phải khóa');
    expectSafe(checkReason() === RUNNING, 'Nút khóa phải trỏ tới lời báo đang chạy');

    held.resolve(makeCommitResult());
    await waitForSafe(
      () => previous()?.includes(DONE) === true,
      'Có phản hồi thì phải đổi sang đã kết thúc',
    );
    expectSafe(checkReason()?.includes(DONE) === true, 'Nút phải trỏ tới lời báo đã kết thúc');
    press(pageButton('Đã hiểu'));
    await waitForSafe(() => previous() === null, 'Bấm Đã hiểu thì lời báo phải mất');
    expectSafe(checkReason() === null, 'Hết lời báo thì nút không được trỏ tới đâu');
    expectSafe(commits().length === 1, 'Không được gửi POST nhập thật mới');
  });

  it.each(['chạy thử', 'nhập thật'])(
    '14-S6: [Hồi quy] đổi phạm vi khi %s đang chờ thì màn dựng lại trống, phản hồi cũ bị bỏ',
    async (step) => {
      const held = createDeferred<ImportResult>();
      const api = mockImportApi(({ dryRun }) =>
        step === 'nhập thật' && dryRun === 'true' ? makeImportResult() : held.promise,
      );
      const { session, queryClient } = renderImport();
      if (step === 'nhập thật') {
        await runCheck();
        await openConfirm();
        submitConfirm();
      } else {
        chooseFile(makeXlsxFile());
        press(pageButton('Chạy thử'));
      }
      const expected = step === 'nhập thật' ? 2 : 1;
      await waitForSafe(() => api.posts().length === expected, 'Phải gửi POST');
      act(() => {
        // Như SessionProvider khi đổi phạm vi.
        session.bumpScopeGeneration();
        clearScopedWriteState();
        queryClient.clear();
        session.update({ scopeSeq: 1 });
      });
      seedCache(queryClient);
      held.resolve(makeCommitResult());
      await settle();
      expectSafe(stage() === null && dialogBox() === null, 'Không được hiện kết quả cũ');
      expectSafe(!pageHas('tep-mau.xlsx'), 'Tệp cũ phải mất');
      expectSafe(failure() === null && previous() === null, 'Không được báo gì cho người mới');
      expectK7Untouched(queryClient, AFFECTED_KEYS, 'Không được làm mới khóa của người mới');
    },
  );

  it('14-S7: tệp trên đĩa hỏng sau khi chạy thử thì nhập thật vẫn gửi đúng nội dung đã thử', async () => {
    const { held, commits } = holdCommit();
    renderImport();
    const file = makeXlsxFile('tep-mau.xlsx', new Uint8Array([7, 8, 9]));
    await runCheck(file);
    file.arrayBuffer = () => Promise.reject(new Error('x'));
    await openConfirm();
    submitConfirm();
    await settle();
    expectSafe(commits().length === 1, 'Phải gửi POST nhập thật');
    expectSafe(
      commits()[0]?.fileName === 'tep-mau.xlsx' &&
        (await commits()[0]?.bytes())?.join() === '7,8,9',
      'Phải gửi đúng nội dung đã chạy thử',
    );
    held.resolve(makeCommitResult());
    await waitForStage('commit');
  });

  it('14-S8: không đọc được tệp khi bấm Chạy thử thì 0 POST và bảo chọn lại tệp', async () => {
    const api = mockImportApi();
    renderImport();
    const file = makeXlsxFile();
    file.arrayBuffer = () => Promise.reject(new Error('x'));
    chooseFile(file);
    press(pageButton('Chạy thử'));
    await waitForSafe(
      () =>
        failure() ===
        'Không đọc được tệp. Tệp có thể vừa bị sửa, đổi tên hoặc xóa. Hãy chọn lại tệp.',
      'Phải bảo chọn lại tệp',
    );
    expectSafe(api.posts().length === 0, 'Không được gửi POST');
    await runCheck();
    expectSafe(failure() === null, 'Chọn lại tệp tốt thì phải chạy thử được');
  });

  it('14-S8: [Ca thêm] chạy thử lỗi 400 thì báo tại khối lỗi, giữ các ô, chạy lại được', async () => {
    let isBroken = true;
    mockImportApi(() => {
      if (isBroken) throw apiError(400, 'VALIDATION_FAILED');
      return makeImportResult();
    });
    renderImport();
    chooseFile(makeXlsxFile());
    press(pageButton('Chạy thử'));
    await waitForSafe(
      () =>
        failure() ===
        'Không đọc được tệp. Tệp phải là .xlsx đúng định dạng và không quá 20.000 dòng.',
      'Phải báo không đọc được tệp',
    );
    expectSafe(pageHas('tep-mau.xlsx') && stage() === null, 'Phải giữ tệp, không có kết quả');
    isBroken = false;
    press(pageButton('Chạy thử'));
    await waitForStage('check');
    expectSafe(failure() === null, 'Chạy lại được thì lỗi phải mất');
  });

  it('14-S9: nhập thật bị 403 thì xóa kết quả, hiện câu riêng, giữ nguyên các ô', async () => {
    const { held } = holdCommit();
    renderImport();
    pickChoice(SKIP);
    await runCheck();
    await openConfirm();
    submitConfirm();
    held.reject(apiError(403, 'FORBIDDEN'));
    await waitForSafe(
      () =>
        failure() ===
        'Không được nhập tệp này. Tệp có cột giá hoặc mật khẩu BIOS mà bạn không có quyền, hoặc quyền của bạn vừa thay đổi.',
      'Phải hiện câu 403 của loại thiết bị',
    );
    expectSafe(dialogBox() === null, 'Hộp phải đóng');
    expectSafe(stage() === null, 'Kết quả chạy thử phải mất');
    expectSafe(pageButton('Nhập thật') === undefined, 'Nút nhập thật phải mất');
    expectSafe(
      choice('Thiết bị')?.checked === true && choice(SKIP)?.checked === true,
      'Loại và chế độ phải còn nguyên',
    );
    expectSafe(pageHas('tep-mau.xlsx'), 'Tệp phải còn nguyên');
    expectSafe(isOpenButton(pageButton('Chạy thử')), 'Phải chạy thử lại được');
  });

  it('T284-05: nhập thiết bị gặp 409 serial_no hiện câu riêng vi/en, bấm Chạy thử rồi nhập lại được không cần tải lại trang', async () => {
    let failConflict = true;
    const api = mockImportApi(({ dryRun }) => {
      if (dryRun === 'true') return makeImportResult();
      if (failConflict) {
        throw apiError(409, 'CONFLICT', { field: 'serial_no' });
      }
      return makeCommitResult();
    });
    renderImport();
    await runCheck();
    await openConfirm();
    submitConfirm();
    await waitForSafe(
      () =>
        failure() ===
        'Có S/N trong tệp vừa được người khác tạo. Chưa ghi dòng nào, hãy bấm Chạy thử rồi nhập lại.',
      'Phải hiện câu riêng tiếng Việt cho 409 serial_no',
    );
    expectSafe(
      dialogBox() === null && stage() === null,
      'Hộp phải đóng, kết quả chạy thử phải mất',
    );
    expectSafe(pageButton('Nhập thật') === undefined, 'Nút nhập thật phải mất');
    expectSafe(pageHas('tep-mau.xlsx'), 'Phải giữ nguyên tệp đã chọn');
    expectSafe(isOpenButton(pageButton('Chạy thử')), 'Nút Chạy thử phải mở ngay');

    await changeLanguage('en');
    expectSafe(
      failure() ===
        'A serial number in this file was just created by someone else. Nothing was saved. Run check again, then import it.',
      'Phải hiện câu riêng tiếng Anh cho 409 serial_no',
    );
    await changeLanguage('vi');

    failConflict = false;
    press(pageButton('Chạy thử'));
    await waitForStage('check');
    expectSafe(failure() === null, 'Chạy thử lại phải xóa lỗi cũ');
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(
      api.posts().filter((item) => item.dryRun === 'true').length === 2 &&
        api.posts().filter((item) => item.dryRun === 'false').length === 2,
      'Phải chạy thử lại và nhập lại thành công mà không cần tải lại trang',
    );
  });

  it.each([
    [
      '409 CONFLICT không có field',
      409,
      'CONFLICT',
      undefined,
      'Thao tác không phù hợp với trạng thái hiện tại.',
      'This action conflicts with the current state.',
    ],
    [
      '409 CONFLICT field khác',
      409,
      'CONFLICT',
      { field: 'other' },
      'Thao tác không phù hợp với trạng thái hiện tại.',
      'This action conflicts with the current state.',
    ],
    [
      '400 CONFLICT cùng trường serial_no (sai status)',
      400,
      'CONFLICT',
      { field: 'serial_no' },
      'Thao tác không phù hợp với trạng thái hiện tại.',
      'This action conflicts with the current state.',
    ],
    [
      '409 mã khác cùng trường serial_no',
      409,
      'NOT_FOUND',
      { field: 'serial_no' },
      'Không tìm thấy dữ liệu yêu cầu.',
      'The requested record was not found.',
    ],
  ])(
    'T284-05: nhập thiết bị gặp %s không hiện câu riêng 409 serial_no',
    async (_label, status, code, details, expectedVi, expectedEn) => {
      const { held } = holdCommit();
      renderImport();
      await runCheck();
      await openConfirm();
      submitConfirm();
      held.reject(apiError(status, code, details));
      await waitForSafe(
        () => failure() === expectedVi,
        'Lỗi không đủ điều kiện 409 serial_no phải hiện câu dịch theo lỗi gốc tiếng Việt',
      );
      await changeLanguage('en');
      expectSafe(
        failure() === expectedEn,
        'Lỗi không đủ điều kiện 409 serial_no phải hiện câu dịch theo lỗi gốc tiếng Anh',
      );
    },
  );

  it.each(UNKNOWN_ERRORS)(
    '14-S10: nhập thật gặp %s thì báo chưa rõ kết quả, làm mới ba nhóm khóa, phải chạy thử lại',
    async (_name, error) => {
      const { held, checks, queryClient } = await startCommit();
      held.reject(error);
      await waitForSafe(() => failure() !== null, 'Phải báo lỗi');
      expectSafe(failure() === UNKNOWN_OUTCOME, 'Phải nói chưa rõ đã ghi hay chưa');
      expectSafe(dialogBox() === null && stage() === null, 'Hộp phải đóng, kết quả phải mất');
      expectSafe(pageButton('Nhập thật') === undefined, 'Không được còn nút nhập thật');
      expectK7Invalidated(queryClient, AFFECTED_KEYS, 'Ba nhóm khóa phải bị đánh dấu cũ');
      expectSafe(previous() === null, 'Đang ở màn thì không báo lượt trước');
      press(pageButton('Chạy thử'));
      await waitForStage('check');
      expectSafe(checks().length === 2, 'Phải chạy thử lại được');
    },
  );

  it('14-S10: [Ca thêm] nhập xong khi còn ở màn thì không báo lượt trước, chạy thử lại được ngay', async () => {
    const { held, checks } = await startCommit();
    held.resolve(makeCommitResult());
    await waitForStage('commit');
    expectSafe(previous() === null, 'Không được báo lượt trước');
    press(pageButton('Chạy thử'));
    await waitForStage('check');
    expectSafe(checks().length === 2, 'Phải chạy thử lại được');
  });

  it('14-S10: [Ca thêm] StrictMode dựng, dọn rồi dựng lại vẫn chạy thử và nhập thật được', async () => {
    mockImportApi();
    renderImport({ reactStrictMode: true });
    await runCheck();
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(dialogBox() === null && previous() === null, 'Hộp phải đóng, không báo lượt trước');
  });

  it('14-S2: [Ca thêm] khóa ghi vừa bị lượt khác giữ thì 0 POST, báo bận, giữ kết quả', async () => {
    const { commits } = holdCommit();
    const { session, queryClient } = renderImport();
    await runCheck();
    await openConfirm();
    const other = createDeferred<null>();
    act(() => {
      void runScopedWrite(
        {
          queryClient,
          getScopeGeneration: session.getScopeGeneration,
          isSessionReady: () => true,
          refreshSession: () => Promise.resolve(null),
        },
        {
          ready: true,
          userId: ME_ID,
          expectedScope: 0,
          lockId: 'equipment-import',
          request: () => other.promise,
          cancelKeys: [],
          invalidateKeys: [],
        },
      );
      submitConfirm();
    });
    await waitForSafe(
      () => failure() === 'Một lượt nhập khác của bạn chưa kết thúc. Chờ xong rồi thử lại.',
      'Phải báo lượt khác chưa kết thúc',
    );
    expectSafe(commits().length === 0, 'Không được gửi POST nhập thật');
    expectSafe(dialogBox() === null && stage() === 'check', 'Hộp phải đóng, kết quả phải còn');
    other.resolve(null);
    await waitForSafe(
      () => previous()?.includes(DONE) === true,
      'Không được xác nhận thay lượt khác',
    );
  });

  it('14-S6: [Ca thêm] kết quả nhập thật bị bỏ khi màn chưa dựng lại thì hộp đóng, không báo gì', async () => {
    const { held, session } = await startCommit();
    session.bumpScopeGeneration();
    held.resolve(makeCommitResult());
    await waitForSafe(() => dialogBox() === null, 'Hộp phải đóng');
    expectSafe(stage() === 'check' && failure() === null, 'Không được hiện kết quả nhập thật');
  });

  it('14-S2: [Ca thêm] màn đã biết khóa ghi bận mà hộp còn mở thì bấm gửi phải đóng hộp và báo bận', async () => {
    const { commits } = holdCommit();
    const { session, queryClient } = renderImport();
    await runCheck();
    await openConfirm();
    const other = createDeferred<null>();
    act(() => {
      void runScopedWrite(
        {
          queryClient,
          getScopeGeneration: session.getScopeGeneration,
          isSessionReady: () => true,
          refreshSession: () => Promise.resolve(null),
        },
        {
          ready: true,
          userId: ME_ID,
          expectedScope: 0,
          lockId: 'equipment-import',
          request: () => other.promise,
          cancelKeys: [],
          invalidateKeys: [],
        },
      );
    });
    await waitForSafe(() => previous()?.includes(RUNNING) === true, 'Màn phải biết khóa đang bận');
    submitConfirm();
    await waitForSafe(
      () => failure() === 'Một lượt nhập khác của bạn chưa kết thúc. Chờ xong rồi thử lại.',
      'Phải báo lượt khác chưa kết thúc',
    );
    expectSafe(commits().length === 0, 'Không được gửi POST nhập thật');
    expectSafe(dialogBox() === null && stage() === 'check', 'Hộp phải đóng, kết quả phải còn');
    other.resolve(null);
    await settle();
  });

  describe('đưa kết quả vào tầm nhìn', () => {
    const scrolled: (string | undefined)[] = [];
    const install = () => {
      scrolled.length = 0;
      // jsdom không có hàm này.
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push((this as HTMLElement).dataset.testid);
      };
    };
    afterEach(() => {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    });

    it('14-U1: chạy thử xong và nhập xong đều cuộn tới khối kết quả', async () => {
      install();
      mockImportApi(({ dryRun }) => (dryRun === 'true' ? makeImportResult() : makeCommitResult()));
      renderImport();
      expectSafe(scrolled.length === 0, 'Mới mở màn thì không được cuộn');
      await runCheck();
      expectSafe(scrolled.join() === 'import-result-anchor', 'Chạy thử xong phải cuộn một lần');
      await openConfirm();
      submitConfirm();
      await waitForStage('commit');
      expectSafe(
        scrolled.join() === 'import-result-anchor,import-result-anchor',
        'Nhập xong phải cuộn thêm một lần',
      );
    });

    it('14-U1: nhập thật bị lỗi thì cuộn tới khối lỗi, không cuộn tới kết quả cũ', async () => {
      install();
      mockImportApi(({ dryRun }) => {
        if (dryRun === 'true') return makeImportResult();
        throw apiError(429, 'RATE_LIMITED');
      });
      renderImport();
      await runCheck();
      await openConfirm();
      submitConfirm();
      await waitForSafe(() => failure() !== null, 'Phải báo lỗi');
      expectSafe(
        scrolled.join() === 'import-result-anchor,import-failure',
        'Phải cuộn tới khối lỗi đúng một lần',
      );
    });
  });

  it('14-S12: 429 thì giữ kết quả, bấm lại gửi cùng tệp và tham số', async () => {
    let isBusy = true;
    const api = mockImportApi(({ dryRun }) => {
      if (dryRun === 'true') return makeImportResult();
      if (isBusy) throw apiError(429, 'RATE_LIMITED');
      return makeCommitResult();
    });
    renderImport();
    pickChoice(SKIP);
    pickChoice('Tạo chi nhánh chưa có');
    await runCheck(makeXlsxFile('tep-mau.xlsx', new Uint8Array([4, 5])));
    await openConfirm();
    submitConfirm();
    await waitForSafe(
      () => failure() === 'Hệ thống đang xử lý tệp của người khác. Thử lại sau giây lát.',
      'Phải báo hệ thống bận',
    );
    expectSafe(isOpenButton(pageButton('Nhập thật')), 'Nút nhập thật phải còn và mở');
    expectSafe(dialogBox() === null, 'Hộp phải đóng');
    expectSafe(stage() === 'check', 'Kết quả chạy thử phải còn');
    expectSafe(
      document.activeElement === pageButton('Nhập thật'),
      'Tiêu điểm phải về nút nhập thật để bấm lại',
    );

    isBusy = false;
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(failure() === null, 'Nhập được thì lỗi phải mất');
    const [, first, second] = api.posts();
    const summary = async (item: typeof first) =>
      [
        item?.path,
        item?.mode,
        item?.dryRun,
        item?.createMissingBranches,
        item?.fileName,
        (await item?.bytes())?.join(),
      ].join('|');
    const expected = '/equipment/import|VALID_ONLY|false|true|tep-mau.xlsx|4,5';
    expectSafe((await summary(first)) === expected, 'Lần đầu phải gửi đúng tham số');
    expectSafe((await summary(second)) === expected, 'Lần sau phải gửi y như lần đầu');
  });

  const isUnloadBlocked = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  it.each<[string, (held: PromiseWithResolvers<ImportResult>) => void]>([
    ['xong', (held) => held.resolve(makeCommitResult())],
    ['lỗi', (held) => held.reject(apiError(400, 'VALIDATION_FAILED'))],
  ])('14-S17: đang nhập thật thì hỏi lại khi đóng tab, %s thì thôi hỏi', async (_name, finish) => {
    const { held } = holdCommit();
    renderImport();
    await runCheck();
    await openConfirm();
    expectSafe(!isUnloadBlocked(), 'Chưa nhập thật thì không được hỏi');
    submitConfirm();
    await settle();
    expectSafe(isUnloadBlocked(), 'Đang nhập thật thì phải hỏi lại');
    finish(held);
    await waitForSafe(() => dialogBox() === null, 'Hộp phải đóng');
    expectSafe(!isUnloadBlocked(), 'Kết thúc rồi thì không được hỏi nữa');
  });

  it.each(UNKNOWN_ERRORS)(
    '14-S18: rời màn khi nhập thật đang chờ rồi gặp %s thì vẫn làm mới khóa và báo khi mở lại',
    async (_name, error) => {
      const { held, checks, queryClient, leave, comeBack } = await startCommit();
      leave();
      held.reject(error);
      await settle();
      expectK7Invalidated(queryClient, AFFECTED_KEYS, 'Ba nhóm khóa phải bị đánh dấu cũ');
      comeBack();
      await expectPreviousDone(checks);
    },
  );
});
