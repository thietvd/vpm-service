import { fireEvent } from '@testing-library/react';
import type { ImportKind } from '@vpm/api-client';
import type { Permission } from '@vpm/shared';
import { beforeEach, describe, it, vi } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  apiError,
  changeLanguage,
  choice,
  chooseFile,
  dialogBox,
  dialogButton,
  fileInput,
  importSession,
  isOpenButton,
  makeCommitResult,
  makeErrors,
  makeImportResult,
  makeXlsxFile,
  mockImportApi,
  NOT_HANDLED,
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
  TEMPLATE_BLOB,
  textOf,
  waitForStage,
} from '../../../test/helpers/excel';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import { makeMe } from '../../../test/helpers/session';
import { saveBlob } from '../../api/save-blob';
import { buildManagementNavItems } from '../../layout/nav-items';
import { managementRoutes } from '../../routes/management';
import { canEnter, hasRouteAccess } from '../../routes/route-access';

vi.mock('../../api/save-blob', () => ({ saveBlob: vi.fn() }));
const saved = vi.mocked(saveBlob);

const KINDS: Record<ImportKind, string> = {
  equipment: 'Thiết bị',
  modules: 'Module',
  contacts: 'Liên hệ',
};
const STOP = 'Dừng, không nhập dòng nào';
const SKIP = 'Bỏ dòng lỗi, nhập phần còn lại';
const BRANCHES = 'Tạo chi nhánh chưa có';
const ACK = 'Tôi đã gom đủ mọi module của từng máy';
const MODULES_WARNING =
  'Toàn bộ cấu hình module của từng máy có trong tệp sẽ bị thay, kể cả phần người khác vừa nhập. Module không có trong tệp sẽ mất. Ô trống trong tệp sẽ thành trống.';
const SENSITIVE_HINT =
  'Bạn không có quyền nhập giá và mật khẩu BIOS. Tệp có tiêu đề các cột đó sẽ bị từ chối, kể cả khi cột để trống.';

const commits = (api: ReturnType<typeof mockImportApi>) =>
  api.posts().filter((item) => item.dryRun === 'false');

describe('EQ-03: màn nhập Excel', () => {
  setupImportTests();
  beforeEach(() => {
    saved.mockReset();
  });

  it.each<[string, Permission[], boolean]>([
    ['có equipment.manage', ['equipment.manage'], true],
    ['chỉ có equipment.view', ['equipment.view'], false],
  ])('14-N1: người %s vào màn và thấy menu đúng quyền', (_name, permissions, allowed) => {
    const me = makeMe({ roles: ['QL_MAU'], permissions });
    expectSafe(
      canEnter('/thiet-bi/nhap', me, managementRoutes) === allowed,
      'Vào màn phải theo equipment.manage',
    );
    const item = buildManagementNavItems(managementRoutes).find(
      ({ path }) => path === '/thiet-bi/nhap',
    );
    expectSafe(
      item?.order === 30 && hasRouteAccess(me, item.access) === allowed,
      'Mục menu phải ở thứ tự 30 và theo quyền vào màn',
    );
  });

  it.each<[string, () => void]>([
    ['tệp', () => chooseFile(makeXlsxFile('tep-khac.xlsx'))],
    ['loại', () => pickChoice('Liên hệ')],
    ['chế độ', () => pickChoice(SKIP)],
    ['tùy chọn chi nhánh', () => pickChoice(BRANCHES)],
  ])('14-N2: chạy thử xong mà đổi %s thì mất kết quả và nút nhập thật', async (name, change) => {
    mockImportApi();
    renderImport();
    await runCheck();
    expectSafe(isOpenButton(pageButton('Nhập thật')), 'Phải có nút nhập thật');
    change();
    expectSafe(stage() === null, 'Kết quả cũ phải mất');
    expectSafe(pageButton('Nhập thật') === undefined, 'Nút nhập thật phải mất');
    expectSafe(
      pageHas('tep-mau.xlsx') === (name === 'chế độ' || name === 'tùy chọn chi nhánh'),
      'Chỉ đổi loại hoặc đổi tệp mới bỏ tệp cũ',
    );
    expectSafe(
      pageHas('Chọn tệp .xlsx') === (name === 'loại'),
      'Đổi loại thì ô tệp phải trống, đổi thứ khác thì không',
    );
  });

  it('14-N3: chọn lại tệp cùng tên thì chạy thử lại được, ô tệp thật luôn được đặt về rỗng', async () => {
    const api = mockImportApi();
    renderImport();
    // jsdom luôn phát change, nên theo dõi thẳng `value` của ô tệp thật.
    let value = '';
    const input = fileInput();
    expectSafe(input !== null, 'Phải có ô tệp');
    Object.defineProperty(input, 'value', {
      configurable: true,
      get: () => value,
      set: (next: string) => {
        value = next;
      },
    });
    value = 'tep-mau.xlsx';
    await runCheck(makeXlsxFile('tep-mau.xlsx', new Uint8Array([1])));
    expectSafe(value === '', 'Chọn xong thì ô tệp thật phải về rỗng');

    value = 'tep-mau.xlsx';
    chooseFile(makeXlsxFile('tep-mau.xlsx', new Uint8Array([9])));
    expectSafe(value === '', 'Chọn lần sau thì ô tệp thật cũng phải về rỗng');
    expectSafe(stage() === null, 'Chọn lại tệp cùng tên phải xóa kết quả cũ');
    press(pageButton('Chạy thử'));
    await waitForStage('check');
    expectSafe(api.posts().length === 2, 'Phải chạy thử lại được');
    expectSafe((await api.posts()[1]?.bytes())?.[0] === 9, 'Lượt sau phải gửi tệp mới chọn');
  });

  it('14-N3: [Ca thêm] tệp sai thì báo tại ô và khóa chạy thử, bỏ chọn thì hết lỗi', async () => {
    mockImportApi();
    renderImport();
    expectSafe(!isOpenButton(pageButton('Chạy thử')), 'Chưa có tệp thì phải khóa');
    chooseFile(makeXlsxFile('tep-mau.csv'));
    await waitForSafe(() => pageHas('Chỉ nhận tệp .xlsx.'), 'Phải báo sai loại tệp');
    expectSafe(!isOpenButton(pageButton('Chạy thử')), 'Tệp sai thì phải khóa');
    press(pageButton('Bỏ chọn tệp'));
    expectSafe(!pageHas('Chỉ nhận tệp .xlsx.'), 'Bỏ tệp thì phải hết lỗi');
    expectSafe(!pageHas('tep-mau.csv'), 'Bỏ tệp thì ô phải trống');
  });

  it('14-N4: module: cảnh báo hiện trước khi chọn tệp, chưa xác nhận đủ thì không gửi được', async () => {
    const api = mockImportApi();
    renderImport();
    expectSafe(!pageHas(MODULES_WARNING), 'Loại thiết bị không có cảnh báo này');
    pickChoice(KINDS.modules);
    await waitForSafe(() => pageHas(MODULES_WARNING), 'Cảnh báo phải hiện ngay khi chọn loại');

    await runCheck();
    await openConfirm();
    expectSafe(choice(ACK)?.checked === false, 'Hộp mới mở thì chưa tích');
    expectSafe(dialogButton('Nhập thật')?.disabled === true, 'Chưa tích thì nút gửi phải khóa');
    submitConfirm();
    await settle();
    expectSafe(commits(api).length === 0, 'Chưa tích thì không được gửi POST');

    pickChoice(ACK);
    expectSafe(isOpenButton(dialogButton('Nhập thật')), 'Tích rồi thì nút gửi phải mở');
    press(dialogButton('Quay lại'));
    await waitForSafe(() => dialogBox() === null, 'Hộp phải đóng');
    await openConfirm();
    expectSafe(choice(ACK)?.checked === false, 'Mở lại hộp thì phải bỏ tích');
    pickChoice(ACK);
    submitConfirm();
    await waitForStage('commit');
    expectSafe(commits(api).length === 1, 'Tích rồi thì gửi đúng một POST');
  });

  it('14-N5: thiếu customer.manage thì ô tạo chi nhánh khóa, nêu đúng quyền, gửi false', async () => {
    const api = mockImportApi();
    renderImport({ session: importSession(['equipment.view', 'equipment.manage']) });
    expectSafe(choice(BRANCHES)?.disabled === true, 'Ô tạo chi nhánh phải khóa');
    expectSafe(
      pageHas('Thiếu quyền Quản lý khách hàng. Liên hệ quản trị viên để được cấp thêm.'),
      'Phải nêu đúng quyền còn thiếu',
    );
    pickChoice(BRANCHES);
    await runCheck();
    expectSafe(api.posts()[0]?.createMissingBranches === 'false', 'Phải gửi false');
  });

  it('14-N5: đủ quyền thì bật được, hai loại kia không có ô này và không gửi khóa này', async () => {
    const api = mockImportApi();
    renderImport();
    expectSafe(choice(BRANCHES)?.checked === false, 'Mặc định phải tắt');
    pickChoice(BRANCHES);
    await runCheck();
    expectSafe(api.posts()[0]?.createMissingBranches === 'true', 'Phải gửi true');
    for (const [index, kind] of (['modules', 'contacts'] as const).entries()) {
      pickChoice(KINDS[kind]);
      expectSafe(choice(BRANCHES) === undefined, 'Loại này không được có ô tạo chi nhánh');
      await runCheck();
      expectSafe(
        api.posts()[index + 1]?.keys.join() === 'dry_run,file,mode',
        'Loại này chỉ được gửi ba khóa',
      );
    }
  });

  it('14-N6: thiếu quyền xem giá, BIOS thì có lời nhắc ở loại thiết bị, hai loại kia không có', () => {
    mockImportApi();
    renderImport({
      session: importSession(['equipment.view', 'equipment.manage', 'customer.manage']),
    });
    expectSafe(pageHas(SENSITIVE_HINT), 'Loại thiết bị phải có lời nhắc');
    pickChoice(KINDS.modules);
    expectSafe(!pageHas(SENSITIVE_HINT), 'Loại module không được có lời nhắc');
    pickChoice(KINDS.contacts);
    expectSafe(!pageHas(SENSITIVE_HINT), 'Loại liên hệ không được có lời nhắc');
  });

  it('14-N6: đủ quyền xem giá, BIOS thì không có lời nhắc', () => {
    mockImportApi();
    renderImport();
    expectSafe(choice(KINDS.equipment)?.checked === true, 'Mặc định phải là loại thiết bị');
    expectSafe(!pageHas(SENSITIVE_HINT), 'Đủ quyền thì không được có lời nhắc');
  });

  const BLOCKS = [
    [
      'còn dòng lỗi',
      makeImportResult({ valid_rows: 1, errors: makeErrors(1) }),
      'Còn dòng lỗi. Sửa tệp rồi chạy thử lại, hoặc chọn chế độ bỏ dòng lỗi.',
    ],
    [
      'không có dòng nào',
      makeImportResult({ total_rows: 0, valid_rows: 0 }),
      'Tệp không có dòng dữ liệu nào.',
    ],
  ] as const;
  it.each(BLOCKS)(
    '14-N7: [Ca thêm] %s thì nút nhập thật khóa và có lý do',
    async (_name, result, reason) => {
      mockImportApi(() => result);
      renderImport();
      await runCheck();
      expectSafe(pageButton('Nhập thật')?.disabled === true, 'Nút nhập thật phải khóa');
      expectSafe(pageHas(reason), 'Phải nêu lý do khóa');
    },
  );

  const NOTES = {
    equipment: {
      vi: 'Ô có giá trị sẽ ghi đè thông tin đang có của máy, kể cả phần người khác vừa sửa. Ô trống không ghi đè.',
      en: "Cells with a value overwrite the machine's current information, including changes others have just made. Empty cells overwrite nothing.",
    },
    modules: {
      vi: MODULES_WARNING,
      en: 'The whole module configuration of every machine in the file will be replaced, including what others have just imported. Modules not in the file will be lost. Empty cells in the file become empty.',
    },
    contacts: {
      vi: 'Liên hệ đang gắn với máy được giữ. Chỉ thêm liên kết mới.',
      en: 'Contacts already linked to a machine are kept. Only new links are added.',
    },
  };
  it.each(['equipment', 'modules', 'contacts'] as const)(
    '14-N11: hộp xác nhận của loại %s đủ thông tin, câu riêng ở cả hai ngôn ngữ',
    async (kind) => {
      mockImportApi(() =>
        makeImportResult({
          total_rows: 9,
          valid_rows: 6,
          errors: makeErrors(3),
          branches_created:
            kind === 'equipment'
              ? [
                  { customer_name: 'Khách Mẫu', branch_name: 'Nhánh A' },
                  { customer_name: 'Khách Mẫu', branch_name: 'Nhánh B' },
                ]
              : [],
        }),
      );
      renderImport();
      pickChoice(KINDS[kind]);
      pickChoice(SKIP);
      pickChoice(BRANCHES);
      await runCheck();
      await openConfirm();
      const has = (text: string) => dialogBox()?.textContent?.includes(text) === true;
      expectSafe(has('Xác nhận nhập thật'), 'Phải có tiêu đề');
      expectSafe(has('Tệptep-mau.xlsx'), 'Phải có tên tệp');
      expectSafe(has(`Loại dữ liệu${KINDS[kind]}`), 'Phải có loại dữ liệu');
      expectSafe(has(`Khi có dòng lỗi${SKIP}`), 'Phải có chế độ');
      expectSafe(has('Số dòng sẽ nhập6'), 'Phải có số dòng sẽ nhập');
      expectSafe(has('Số dòng bị bỏ qua3'), 'Phải có số dòng bị bỏ qua');
      expectSafe(
        has('Bật, dự kiến 2 chi nhánh') === (kind === 'equipment'),
        'Chỉ loại thiết bị mới có số chi nhánh',
      );
      const hasOnlyNote = (language: 'vi' | 'en') =>
        Object.entries(NOTES).every(([key, note]) => has(note[language]) === (key === kind));
      expectSafe(hasOnlyNote('vi'), 'Phải có đúng câu riêng của loại');
      await changeLanguage('en');
      expectSafe(has('Confirm import'), 'Phải đổi sang tiếng Anh');
      expectSafe(hasOnlyNote('en'), 'Phải có đúng câu riêng của loại bằng tiếng Anh');
    },
  );

  it.each<[string, () => void]>([
    ['Escape', () => void fireEvent.keyDown(document.activeElement!, { key: 'Escape' })],
    ['nút Quay lại', () => press(dialogButton('Quay lại'))],
  ])('14-N15: đóng hộp bằng %s thì tiêu điểm về nút nhập thật', async (_name, close) => {
    const api = mockImportApi();
    renderImport();
    await runCheck();
    await openConfirm();
    close();
    await waitForSafe(() => dialogBox() === null, 'Hộp phải đóng');
    expectSafe(
      document.activeElement === pageButton('Nhập thật'),
      'Tiêu điểm phải về nút nhập thật',
    );
    expectSafe(commits(api).length === 0, 'Đóng hộp thì không được gửi');
  });

  it('14-N15: nhập xong thì tiêu điểm về tiêu đề màn', async () => {
    mockImportApi();
    renderImport();
    await runCheck();
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(dialogBox() === null, 'Hộp phải đóng');
    expectSafe(
      document.activeElement === document.querySelector('h1'),
      'Tiêu điểm phải về tiêu đề màn',
    );
  });

  it('14-N15: [Ca thêm] nhập xong có nút xem danh sách theo quyền và câu nhắc chạy thử lại', async () => {
    mockImportApi();
    const { location } = renderImport();
    await runCheck();
    expectSafe(pageButton('Xem danh sách thiết bị') === undefined, 'Chạy thử xong chưa có nút này');
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(pageButton('Nhập thật') === undefined, 'Nhập xong không còn nút nhập thật');
    expectSafe(pageHas('Muốn nhập tiếp, hãy chạy thử lại.'), 'Phải nhắc chạy thử lại');
    press(pageButton('Xem danh sách thiết bị'));
    expectSafe(location().pathname === '/thiet-bi', 'Phải sang danh sách thiết bị');
  });

  it('14-N15: [Ca thêm] thiếu equipment.view thì nhập xong không có nút xem danh sách', async () => {
    mockImportApi();
    renderImport({ session: importSession(['equipment.manage']) });
    await runCheck();
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(pageButton('Xem danh sách thiết bị') === undefined, 'Không được có nút này');
  });

  it('14-N12: tải mẫu ba loại gửi đúng loại, lưu đúng tên tệp', async () => {
    const api = mockImportApi();
    renderImport();
    for (const kind of ['equipment', 'modules', 'contacts'] as const) {
      pickChoice(KINDS[kind]);
      press(pageButton('Tải tệp mẫu'));
      await settle();
    }
    expectSafe(
      api.templates().join() === 'equipment,modules,contacts',
      'Mỗi loại phải tải đúng mẫu của mình',
    );
    expectSafe(
      saved.mock.calls.map(([, name]) => name).join() ===
        'vpm-equipment-template.xlsx,vpm-modules-template.xlsx,vpm-contacts-template.xlsx',
      'Tên tệp phải đúng theo loại',
    );
    expectSafe(
      saved.mock.calls.every(([blob]) => blob === TEMPLATE_BLOB),
      'Phải lưu đúng nội dung máy chủ trả',
    );
  });

  it('14-N12: tải mẫu lỗi 429 thì báo dưới nút, đổi ngôn ngữ thì câu đổi theo, tải lại hay đổi loại thì mất', async () => {
    let isBusy = true;
    mockImportApi(undefined, {
      onTemplate: () => {
        if (isBusy) throw apiError(429, 'RATE_LIMITED');
        return NOT_HANDLED;
      },
    });
    renderImport();
    const errorIs = (text: string) => textOf('import-template-error') === text;
    press(pageButton('Tải tệp mẫu'));
    await waitForSafe(
      () => errorIs('Hệ thống đang xử lý tệp của người khác. Thử lại sau giây lát.'),
      'Phải báo hệ thống bận dưới nút tải mẫu',
    );
    expectSafe(saved.mock.calls.length === 0, 'Lỗi thì không được lưu tệp');
    await changeLanguage('en');
    expectSafe(
      errorIs('The system is processing files for other users. Try again shortly.'),
      'Câu lỗi phải đổi sang tiếng Anh',
    );
    await changeLanguage('vi');
    pickChoice(KINDS.modules);
    expectSafe(textOf('import-template-error') === null, 'Đổi loại thì lỗi phải mất');

    press(pageButton('Tải tệp mẫu'));
    await waitForSafe(() => textOf('import-template-error') !== null, 'Phải báo lỗi lần hai');
    isBusy = false;
    press(pageButton('Tải tệp mẫu'));
    await settle();
    expectSafe(textOf('import-template-error') === null, 'Tải lại được thì lỗi phải mất');
    expectSafe(saved.mock.calls.length === 1, 'Tải lại phải lưu được tệp');
  });

  it('14-N13: [Hồi quy] nhập xong không để lại tên tệp hay nội dung ô ở URL, bộ nhớ trình duyệt, cache', async () => {
    const canary = 'CANARY_TEP_NHAP';
    const branches_created = [{ customer_name: canary, branch_name: canary }];
    mockImportApi(({ dryRun }) =>
      dryRun === 'true'
        ? makeImportResult({ branches_created })
        : makeCommitResult({ branches_created }),
    );
    const { location, queryClient } = renderImport();
    await runCheck(makeXlsxFile(`${canary}.xlsx`));
    await openConfirm();
    submitConfirm();
    await waitForStage('commit');
    expectSafe(pageHas(canary), 'Màn phải đang hiện dữ liệu này');
    const traces = [
      window.location.href,
      JSON.stringify(window.history.state),
      JSON.stringify(location()),
      ...[window.localStorage, window.sessionStorage].map((storage) => JSON.stringify(storage)),
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map(({ queryKey, state }) => [queryKey, state]),
      ),
      JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ state }) => state),
      ),
    ];
    expectSafe(
      traces.every((item) => !(item ?? '').includes(canary)),
      'Không được để lại dữ liệu của tệp',
    );
  });

  it('14-N14: không đụng ô chế độ thì gửi ALL_OR_NOTHING, đổi thì gửi VALID_ONLY, mở lại màn về mặc định', async () => {
    const api = mockImportApi();
    const { leave, comeBack } = renderImport();
    await runCheck();
    expectSafe(api.posts()[0]?.mode === 'ALL_OR_NOTHING', 'Mặc định phải là dừng khi có lỗi');
    pickChoice(SKIP);
    press(pageButton('Chạy thử'));
    await waitForStage('check');
    expectSafe(api.posts()[1]?.mode === 'VALID_ONLY', 'Đổi chế độ thì phải gửi chế độ mới');
    leave();
    comeBack();
    expectSafe(choice(STOP)?.checked === true, 'Mở lại màn phải về dừng khi có lỗi');
    expectSafe(choice(SKIP)?.checked === false, 'Không được nhớ lựa chọn cũ');
  });
});
