import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type { EquipmentDetailDto, Permission, SlaLevelDto, StationDto } from '@vpm/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  advanceClock,
  bodyIs,
  dialog,
  hasFieldError,
  makeBranch,
  makeContact,
  makeCustomer,
  saveButton,
} from '../../../test/helpers/customers';
import {
  apiError,
  choose,
  equipmentSession,
  ME_ID,
  mockEquipmentApi,
  NOT_HANDLED,
  pageShows,
  settle,
  setupEquipmentTests,
  type CustomerHandler,
} from '../../../test/helpers/equipment';
import {
  biosCanary,
  makeEquipmentDetail,
  makeSensitiveDetail,
  PRICES,
  readyCatalogs,
} from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';
import { customersKeys } from '../../queries/customers';
import { slaKeys } from '../../queries/sla';
import { vpmTheme } from '../../theme/theme';
import {
  EquipmentFormModal,
  type EquipmentFormModalProps,
  type EquipmentFormSubmitPayload,
} from './EquipmentFormModal';

const BASIC: Permission[] = ['equipment.view', 'equipment.manage', 'customer.view', 'sla.manage'];
const SENSITIVE: Permission[] = [...BASIC, 'equipment.view_sensitive'];
const NEW_BIOS = 'Mật khẩu BIOS mới';
const CONFIRM_CLEAR = 'Tôi muốn xóa mật khẩu BIOS của máy này';
const NOT_FOUND_VI = 'Không tìm thấy dữ liệu yêu cầu.';

/** Máy có đủ 25 ô, mỗi ô một giá trị khác nhau. */
const FULL = makeEquipmentDetail({
  manufacturer: 'Hãng Mẫu',
  distributor: 'Nhà Mẫu',
  install_date: '2025-01-02',
  service_date: '2025-02-03',
  relocation_date: '2025-03-04',
  manufacture_date: '2024-04-05',
  ship_date: '2024-05-06',
  warranty_start: '2025-06-07',
  warranty_end: '2027-07-08',
  software_version: 'PM 1',
  firmware_version: 'FW 2',
  os: 'WIN10',
  os_version: 'HDH 3',
  note: 'Ghi chú mẫu',
  version: 7,
});

const FULL_SHOWN = [
  ['Số S/N', 'SN-0101'],
  ['Terminal No.', '00101'],
  ['Loại máy', 'Máy I60XL'],
  ['Model', 'Model Mẫu'],
  ['Hãng sản xuất', 'Hãng Mẫu'],
  ['Nhà phân phối', 'Nhà Mẫu'],
  ['Khách hàng', 'Khách Hai Mươi'],
  ['Chi nhánh', 'Nhánh Một'],
  ['Trạm', 'Trạm Cha'],
  ['Trạng thái thiết bị', 'Đang sử dụng'],
  ['Trạng thái dịch vụ', 'Đang phục vụ'],
  ['Mức SLA', 'Mức Bốn'],
  ['Số hợp đồng', 'HD-0101'],
  ['Ngày lắp đặt', '2025-01-02'],
  ['Ngày bắt đầu dịch vụ', '2025-02-03'],
  ['Ngày di dời', '2025-03-04'],
  ['Ngày sản xuất', '2024-04-05'],
  ['Ngày xuất hàng', '2024-05-06'],
  ['Bảo hành từ', '2025-06-07'],
  ['Bảo hành đến', '2027-07-08'],
  ['Phiên bản phần mềm', 'PM 1'],
  ['Phiên bản firmware', 'FW 2'],
  ['Hệ điều hành', 'Hệ Mười'],
  ['Phiên bản hệ điều hành', 'HDH 3'],
  ['Ghi chú', 'Ghi chú mẫu'],
] as const;

const FULL_BODY = {
  serial_no: 'SN-0101',
  terminal_no: '00101',
  equipment_type: 'I60XL',
  model: 'Model Mẫu',
  manufacturer: 'Hãng Mẫu',
  distributor: 'Nhà Mẫu',
  customer_id: 20,
  branch_id: 31,
  station_id: 1,
  equipment_status: 'IN_USE',
  service_status: 'IN_SERVICE',
  sla_level_id: 4,
  contract_no: 'HD-0101',
  install_date: '2025-01-02',
  service_date: '2025-02-03',
  relocation_date: '2025-03-04',
  manufacture_date: '2024-04-05',
  ship_date: '2024-05-06',
  warranty_start: '2025-06-07',
  warranty_end: '2027-07-08',
  software_version: 'PM 1',
  firmware_version: 'FW 2',
  os: 'WIN10',
  os_version: 'HDH 3',
  note: 'Ghi chú mẫu',
  base_version: 7,
};

/** Mock gốc chỉ có trạm còn dùng, một mức SLA đã ngừng, và không có GET một khách. */
const withInactiveSources: CustomerHandler = ({ method, path }, serve) => {
  if (method !== 'GET') return NOT_HANDLED;
  if (path === '/stations') {
    advanceClock();
    const stations = serve() as StationDto[];
    return [...stations, { ...stations[0]!, id: 5, name: 'Trạm Cũ', active: false }];
  }
  if (path === '/sla/levels') {
    advanceClock();
    const levels = serve() as SlaLevelDto[];
    return [...levels, { ...levels[0]!, id: 6, name: 'Mức Sáu', active: false }];
  }
  if (path === '/customers/21') {
    advanceClock();
    return makeCustomer({ id: 21, name: 'Khách Hai Mốt' });
  }
  return NOT_HANDLED;
};

const editTarget = (base: EquipmentDetailDto): EquipmentFormModalProps['target'] => ({
  kind: 'edit',
  base,
  openSeq: 1,
  scope: 0,
});
const CREATE_TARGET: EquipmentFormModalProps['target'] = { kind: 'create', openSeq: 1, scope: 0 };

interface FormOptions {
  permissions?: Permission[];
  handler?: CustomerHandler;
  /** Trạng thái phiên ngay khi hộp mở. */
  sessionState?: SessionPatch;
  queryClient?: QueryClient;
  props?: Partial<EquipmentFormModalProps>;
}
type SessionPatch = Parameters<ReturnType<typeof equipmentSession>['update']>[0];

function renderForm(
  target: EquipmentFormModalProps['target'],
  {
    permissions = BASIC,
    handler,
    sessionState = {},
    queryClient = createTestQueryClient(),
    props: initial = {},
  }: FormOptions = {},
) {
  const { requests } = mockEquipmentApi({
    handler: (request, serve) => {
      const handled = handler?.(request, serve) ?? NOT_HANDLED;
      return handled === NOT_HANDLED ? withInactiveSources(request, serve) : handled;
    },
  });
  const submits: EquipmentFormSubmitPayload[] = [];
  const session = equipmentSession(permissions);
  session.update(sessionState);
  const Wrapper = session.createWrapper(queryClient);
  let props: EquipmentFormModalProps = {
    target,
    ...readyCatalogs(),
    conflict: null,
    isSubmitting: false,
    submitError: null,
    onLatestLoaded: () => {},
    onClose: () => {},
    onSubmit: (payload) => submits.push(payload),
    ...initial,
  };
  const ui = () => (
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <EquipmentFormModal {...props} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>
  );
  const view = render(ui());
  return {
    submits,
    setSession: (patch: SessionPatch) => act(() => session.update(patch)),
    gets: (prefix: string) => requests.filter(({ path }) => path.startsWith(prefix)),
    /** Trang dựng lại hộp với prop mới, trong cùng một lượt mở. */
    update: (next: Partial<EquipmentFormModalProps>) => {
      props = { ...props, ...next };
      view.rerender(ui());
    },
  };
}

type Control = HTMLInputElement | HTMLTextAreaElement;

const controls = () =>
  Array.from(dialog().querySelectorAll<Control>('input:not([type="hidden"]), textarea'));
const labelOf = (item: Control) => (item.labels?.[0]?.textContent ?? '').replace(/\s*\*$/, '');

/** Tìm thẳng qua nhãn, vì hộp có hơn 25 ô làm getByRole rất chậm. */
function box(label: string): Control {
  const found = controls().find((item) => item.type !== 'radio' && labelOf(item) === label);
  if (found === undefined) throw new Error('Không tìm thấy ô cần kiểm');
  return found;
}
const describedBy = (label: string) =>
  (box(label).getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
const typeIn = (label: string, value: string) =>
  fireEvent.change(box(label), { target: { value } });
/** Chỉ chờ ô hết khóa. Mantine đổi chữ trong ô ở lượt dựng sau, nên phải chờ riêng `value`. */
const isOpen = (label: string) =>
  waitForSafe(() => !box(label).disabled, `Ô ${label} phải mở khi nguồn đã tải xong`);

async function pick(label: string, option: string): Promise<void> {
  await isOpen(label);
  choose(box(label).closest<HTMLElement>('.mantine-Select-root')!, label, option);
}
async function optionsOf(label: string): Promise<string[]> {
  await isOpen(label);
  fireEvent.click(box(label));
  const listbox = document.getElementById(box(label).getAttribute('aria-controls') ?? '');
  return Array.from(
    listbox?.querySelectorAll('[role="option"]') ?? [],
    (item) => item.textContent?.trim() ?? '',
  );
}

const radios = () => controls().filter((item) => item.type === 'radio');
const chooseBios = (label: string) =>
  fireEvent.click(radios().find((item) => labelOf(item) === label)!);
const checkedBios = () =>
  radios()
    .filter((item) => (item as HTMLInputElement).checked)
    .map(labelOf)
    .join();

const save = () => fireEvent.click(saveButton());
const clickRetry = (testId: string) =>
  fireEvent.click(within(screen.getByTestId(testId)).getByRole('button', { name: 'Thử lại' }));
const alertText = () => within(dialog()).queryByRole('alert')?.textContent ?? '';
const bodyOf = (submits: readonly EquipmentFormSubmitPayload[]) =>
  (submits.at(-1)?.input ?? {}) as Record<string, unknown>;

describe('EquipmentFormModal', () => {
  setupEquipmentTests();

  describe('mở và lưu', () => {
    it('13-M1: hộp sửa hiện đúng giá trị của 25 ô', async () => {
      renderForm(editTarget(FULL));
      for (const label of ['Khách hàng', 'Chi nhánh', 'Trạm', 'Mức SLA']) {
        await isOpen(label);
      }
      expect(FULL_SHOWN.length).toBe(25);
      await waitForSafe(
        () => FULL_SHOWN.every(([label, value]) => box(label).value === value),
        'Mỗi ô phải hiện đúng giá trị của máy',
      );
    });

    it('13-M1: lưu không sửa gì thì gửi đúng bản gốc', () => {
      const { submits } = renderForm(editTarget(FULL));
      save();
      expect(submits.length).toBe(1);
      expectSafe(
        submits[0]?.kind === 'edit' && submits[0].id === 101 && submits[0].openSeq === 1,
        'Phải gửi đúng máy và đúng lượt mở',
      );
      expectSafe(bodyIs(bodyOf(submits), FULL_BODY), 'Thân gửi phải đúng bằng bản gốc');
    });

    it('13-M14: dựng lại với bản gốc mới trong cùng lượt mở thì nháp và base_version không đổi', () => {
      const { submits, update } = renderForm(editTarget(FULL));
      typeIn('Model', 'Model Nháp');
      update({ target: editTarget({ ...FULL, version: 8, note: 'Người khác vừa sửa' }) });
      expectSafe(
        box('Model').value === 'Model Nháp' && box('Ghi chú').value === 'Ghi chú mẫu',
        'Nháp không được đổi theo bản gốc mới',
      );
      save();
      expectSafe(
        bodyIs(bodyOf(submits), { ...FULL_BODY, model: 'Model Nháp' }),
        'Lần lưu phải theo bản gốc lúc mở hộp',
      );
    });

    it('đang gửi thì mọi ô nhập đều khóa', async () => {
      const { update } = renderForm(editTarget(makeSensitiveDetail()), { permissions: SENSITIVE });
      for (const label of ['Khách hàng', 'Chi nhánh', 'Trạm', 'Mức SLA']) {
        await isOpen(label);
      }
      update({ isSubmitting: true });
      expectSafe(
        controls().every((item) => item.disabled),
        'Đang gửi thì không ô nào được sửa',
      );
    });
  });

  describe('quyền', () => {
    it.each([
      ['thiếu equipment.view_sensitive', BASIC, makeSensitiveDetail()],
      ['có quyền nhưng DTO không có khóa giá', SENSITIVE, makeEquipmentDetail()],
    ] as const)('13-M2: %s thì không có phần BIOS', (_label, permissions, base) => {
      const { submits } = renderForm(editTarget({ ...base, has_bios_password: true }), {
        permissions: [...permissions],
      });
      expectSafe(!pageShows('Mật khẩu BIOS'), 'Không được có nhóm mật khẩu BIOS');
      save();
      expectSafe(
        submits.length === 1 && !Object.hasOwn(bodyOf(submits), 'bios_password'),
        'Thân gửi không được có khóa BIOS',
      );
    });

    it('13-M3: thiếu customer.view thì khóa ô khách, chi nhánh, 0 GET, vẫn gửi id cũ', async () => {
      // Cache còn dữ liệu của lúc có quyền, trong đó có cả khách và chi nhánh của máy.
      const queryClient = createTestQueryClient();
      const customers = [
        makeCustomer({ name: 'Khách Trong Cache' }),
        makeCustomer({ id: 28, name: 'Khách Cache Khác' }),
      ];
      queryClient.setQueryData(customersKeys.listCustomers(ME_ID, { page: 1, page_size: 50 }), {
        items: customers,
        total: 2,
      });
      queryClient.setQueryData(customersKeys.getCustomer(ME_ID, 20), customers[0]);
      queryClient.setQueryData(customersKeys.listBranches(ME_ID, 20), [
        makeBranch({ name: 'Nhánh Trong Cache' }),
        makeBranch({ id: 38, name: 'Nhánh Cache Khác' }),
      ]);
      const { submits, gets } = renderForm(editTarget(FULL), {
        permissions: ['equipment.view', 'equipment.manage', 'sla.manage'],
        queryClient,
      });
      await isOpen('Trạm');
      await settle();
      expect(gets('/customers').length).toBe(0);
      fireEvent.click(box('Khách hàng'));
      fireEvent.click(box('Chi nhánh'));
      expectSafe(
        !pageShows('Trong Cache') && !pageShows('Cache Khác'),
        'Không được hiện khách hay chi nhánh chỉ có trong cache',
      );
      expectSafe(
        box('Khách hàng').disabled && box('Khách hàng').value === 'Khách Hai Mươi',
        'Ô khách phải khóa và hiện tên có sẵn',
      );
      expectSafe(
        box('Chi nhánh').disabled && box('Chi nhánh').value === 'Nhánh Một',
        'Ô chi nhánh phải khóa và hiện tên có sẵn',
      );
      for (const label of ['Khách hàng', 'Chi nhánh']) {
        expectSafe(
          describedBy(label).includes('Thiếu quyền Xem khách hàng.'),
          'Ô bị khóa phải nêu quyền đang thiếu',
        );
      }
      save();
      expectSafe(bodyIs(bodyOf(submits), FULL_BODY), 'Vẫn phải gửi lại khách và chi nhánh đang có');
    });

    it('13-M4: thiếu sla.manage thì không hiện mức SLA còn trong cache, 0 GET', async () => {
      const queryClient = createTestQueryClient();
      const level = {
        active: true,
        commitments: { without_part: null, with_part: null },
        created_at: '2026-12-20T08:00:00Z',
        updated_at: '2026-12-20T08:00:00Z',
      };
      queryClient.setQueryData<SlaLevelDto[]>(slaKeys.listSlaLevels(ME_ID), [
        { ...level, id: 4, name: 'Mức Trong Cache' },
        { ...level, id: 8, name: 'Mức Cache Khác' },
      ]);
      const { gets } = renderForm(editTarget(FULL), {
        permissions: ['equipment.view', 'equipment.manage', 'customer.view'],
        queryClient,
      });
      await isOpen('Trạm');
      await settle();
      expect(gets('/sla').length).toBe(0);
      fireEvent.click(box('Mức SLA'));
      expectSafe(
        !pageShows('Trong Cache') && !pageShows('Cache Khác'),
        'Không được hiện mức SLA chỉ có trong cache',
      );
    });

    it('13-M4: thiếu sla.manage thì nêu quyền thiếu, không báo đang tải, vẫn gửi mức cũ', async () => {
      const { submits, gets } = renderForm(editTarget(FULL), {
        permissions: ['equipment.view', 'equipment.manage', 'customer.view'],
      });
      await isOpen('Trạm');
      await settle();
      expectSafe(
        describedBy('Mức SLA').includes('Thiếu quyền Quản lý SLA và lịch làm việc.') &&
          !describedBy('Mức SLA').includes('Đang tải'),
        'Ô mức SLA phải nêu quyền đang thiếu, không báo đang tải',
      );
      // [Hồi quy] Hook tự kiểm quyền, và nguồn chưa sẵn sàng cũng khóa ô.
      expectSafe(
        box('Mức SLA').disabled && box('Mức SLA').value === 'Mức Bốn',
        'Ô mức SLA phải khóa và hiện mức đang gắn',
      );
      expect(gets('/sla').length).toBe(0);
      save();
      expectSafe(bodyOf(submits)['sla_level_id'] === 4, 'Vẫn phải gửi lại mức SLA đang có');
    });
  });

  describe('nguồn chọn', () => {
    it('13-M5: danh mục lỗi thì chỉ khóa ô đó, giữ giá trị, thử lại mở được', () => {
      const ready = readyCatalogs();
      const retry = vi.fn();
      const { submits, update } = renderForm(editTarget(FULL), {
        props: {
          catalogs: {
            ...ready.catalogs,
            EQUIPMENT_STATUS: {
              data: undefined,
              isPending: false,
              isReady: false,
              isFailed: true,
              retry,
            },
          },
        },
      });
      expectSafe(
        box('Trạng thái thiết bị').disabled &&
          !box('Trạng thái dịch vụ').disabled &&
          !box('Loại máy').disabled,
        'Chỉ ô có danh mục lỗi bị khóa',
      );
      save();
      expectSafe(bodyOf(submits)['equipment_status'] === 'IN_USE', 'Phải giữ giá trị đang có');

      const notice = screen.getByTestId('source-error-equipment_status');
      fireEvent.click(within(notice).getByRole('button', { name: 'Thử lại' }));
      expect(retry).toHaveBeenCalledTimes(1);
      update({ catalogs: ready.catalogs });
      expectSafe(
        !box('Trạng thái thiết bị').disabled && box('Trạng thái thiết bị').value === 'Đang sử dụng',
        'Tải lại được thì ô mở và hiện đúng nhãn',
      );
    });

    it.each([
      ['403', apiError(403, 'FORBIDDEN')],
      ['500', apiError(500, 'INTERNAL_ERROR')],
    ] as const)(
      '13-M5: danh sách trạm trả %s thì chỉ khóa ô trạm, giữ tên, thử lại mở được',
      async (_label, error) => {
        let fail = true;
        renderForm(editTarget(FULL), {
          handler: ({ path }) => {
            if (path === '/stations' && fail) throw error;
            return NOT_HANDLED;
          },
        });
        const notice = await screen.findByTestId('source-error-station_id');
        await isOpen('Chi nhánh');
        await isOpen('Mức SLA');
        expectSafe(
          box('Trạm').disabled && box('Trạm').value === 'Trạm Cha',
          'Ô trạm phải khóa và giữ tên trạm của máy',
        );
        fail = false;
        fireEvent.click(within(notice).getByRole('button', { name: 'Thử lại' }));
        await isOpen('Trạm');
        await waitForSafe(
          () => box('Trạm').value === 'Trạm Cha',
          'Thử lại xong phải còn trạm của máy',
        );
      },
    );

    it('đang gửi thì Thử lại của ô chọn không làm gì, gửi xong thì bấm được', () => {
      const ready = readyCatalogs();
      const retry = vi.fn();
      const failed = { data: undefined, isPending: false, isReady: false, isFailed: true, retry };
      const { update } = renderForm(editTarget(FULL), {
        props: { catalogs: { ...ready.catalogs, SERVICE_STATUS: failed }, isSubmitting: true },
      });
      clickRetry('source-error-service_status');
      expect(retry).toHaveBeenCalledTimes(0);
      update({ isSubmitting: false });
      clickRetry('source-error-service_status');
      expect(retry).toHaveBeenCalledTimes(1);
    });

    describe('phiên chưa sẵn sàng', () => {
      const SOURCES = ['Khách hàng', 'Chi nhánh', 'Trạm', 'Mức SLA'];
      const hasDraft = () => box('Model').value === 'Model Nháp';

      it.each([
        ['đang đọc lại phiên', { isRevalidating: true }, { isRevalidating: false }],
        ['đang đăng xuất', { isLoggingOut: true }, { isLoggingOut: false }],
      ] as const)(
        'mở hộp lúc %s thì 0 GET, sẵn sàng lại thì đọc đủ nguồn',
        async (_label, off, on) => {
          const { gets, setSession } = renderForm(editTarget(FULL), { sessionState: off });
          typeIn('Model', 'Model Nháp');
          await settle();
          expect(gets('/').length).toBe(0);
          setSession(on);
          for (const label of SOURCES) {
            await isOpen(label);
          }
          expectSafe(hasDraft(), 'Nháp phải còn nguyên');
        },
      );

      it('chọn hay tìm khách thì 0 GET mới, sẵn sàng lại thì đổi được', async () => {
        const { gets, setSession } = renderForm(editTarget(FULL));
        for (const label of SOURCES) {
          await isOpen(label);
        }
        typeIn('Model', 'Model Nháp');
        const before = gets('/').length;
        setSession({ isRevalidating: true });
        await pick('Khách hàng', 'Khách Hai Mốt');
        typeIn('Tìm khách hàng', 'Mốt');
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Tìm' }));
        await settle();
        expect(gets('/').length).toBe(before);
        setSession({ isRevalidating: false });
        await pick('Khách hàng', 'Khách Hai Mốt');
        await pick('Chi nhánh', 'Nhánh B');
        expectSafe(hasDraft(), 'Nháp phải còn nguyên');
      });

      it('tải bản mới đã sang khách khác thì chưa đọc chi nhánh, sẵn sàng lại mới đọc', async () => {
        const record = {
          ...FULL,
          version: 8,
          customer_id: 21,
          customer: { id: 21, name: 'Khách Hai Mốt' },
          branch_id: null,
          branch: null,
        };
        const { gets, setSession, update } = renderForm(editTarget(FULL));
        await isOpen('Chi nhánh');
        setSession({ isRevalidating: true });
        update({ conflict: { status: 'ready', record, reload: () => {} } });
        fireEvent.click(within(dialog()).getByRole('button', { name: 'Tải bản mới' }));
        update({ conflict: null });
        await settle();
        expect(gets('/customers/21').length).toBe(0);
        setSession({ isRevalidating: false });
        await pick('Chi nhánh', 'Nhánh B');
      });

      it('bấm Thử lại của ba nguồn thì 0 GET mới, sẵn sàng lại thì nguồn chạy tiếp', async () => {
        let fail = true;
        const { gets, setSession } = renderForm(editTarget(FULL), {
          handler: ({ path }) => {
            if (fail && path !== '/sla/levels') throw apiError(500, 'INTERNAL_ERROR');
            return NOT_HANDLED;
          },
        });
        const notices = [
          'source-error-customers',
          'source-error-branch_id',
          'source-error-station_id',
        ];
        for (const notice of notices) {
          await screen.findByTestId(notice);
        }
        typeIn('Model', 'Model Nháp');
        fail = false;
        const before = gets('/').length;
        setSession({ isRevalidating: true });
        notices.forEach(clickRetry);
        await settle();
        expect(gets('/').length).toBe(before);
        setSession({ isRevalidating: false });
        for (const label of SOURCES) {
          await isOpen(label);
        }
        expectSafe(hasDraft(), 'Nháp phải còn nguyên');
      });
    });

    const INACTIVE = [
      [
        'Loại máy',
        { equipment_type: 'CM200' },
        'Máy CM200 (đã ngừng dùng)',
        ['Máy I60XL', 'Máy CDMP5500'],
      ],
      [
        'Trạng thái thiết bị',
        { equipment_status: 'RETIRED' },
        'Đã thanh lý (đã ngừng dùng)',
        ['Không chọn', 'Đang sử dụng', 'Trong kho'],
      ],
      [
        'Trạng thái dịch vụ',
        { service_status: 'OUT_OF_SERVICE' },
        'Ngừng phục vụ (đã ngừng dùng)',
        ['Không chọn', 'Đang phục vụ'],
      ],
      [
        'Hệ điều hành',
        { os: 'WINXP' },
        'Hệ cũ (đã ngừng dùng)',
        ['Không chọn', 'Hệ Mười', 'Hệ Bảy'],
      ],
      [
        'Trạm',
        { station_id: 5, station: { id: 5, name: 'Trạm Cũ' } },
        'Trạm Cũ (đã ngừng dùng)',
        ['Trạm Cha', 'Trạm Con', 'Trạm Cháu', 'Trạm Ngoài'],
      ],
      [
        'Mức SLA',
        { sla_level_id: 5, sla_level: { id: 5, name: 'Mức Năm' } },
        'Mức Năm (đã ngừng dùng)',
        ['Chưa có mức SLA', 'Mức Bốn'],
      ],
    ] as const satisfies readonly (readonly [
      string,
      Partial<EquipmentDetailDto>,
      string,
      readonly string[],
    ])[];

    it.each(INACTIVE)(
      '13-M6: ô %s không có mục đã ngừng khi máy không dùng nó',
      async (label, _base, _inactive, active) => {
        renderForm(editTarget(FULL));
        expectExactIdSet(await optionsOf(label), [...active], `Lựa chọn của ô ${label}`);
      },
    );

    it.each(INACTIVE)(
      '13-M6: ô %s giữ mục đã ngừng mà máy đang dùng, có ghi chú',
      async (label, base, inactive, active) => {
        renderForm(editTarget({ ...FULL, ...base }));
        await isOpen(label);
        await waitForSafe(
          () => box(label).value === inactive,
          'Ô phải hiện mục đã ngừng kèm ghi chú',
        );
        expectExactIdSet(
          await optionsOf(label),
          [...active, inactive],
          `Lựa chọn của ô ${label} khi máy dùng mục đã ngừng`,
        );
      },
    );

    it('13-M12: máy gắn mức SLA đã ngừng vẫn lưu được ô khác, giữ nguyên mức', async () => {
      const { submits } = renderForm(
        editTarget({ ...FULL, sla_level_id: 5, sla_level: { id: 5, name: 'Mức Năm' } }),
      );
      await isOpen('Mức SLA');
      await waitForSafe(
        () => box('Mức SLA').value === 'Mức Năm (đã ngừng dùng)',
        'Ô phải hiện mức đang gắn kèm ghi chú',
      );
      expectSafe(
        !(await optionsOf('Mức SLA')).some((item) => item.includes('Mức Sáu')),
        'Mức đã ngừng khác không được có trong danh sách',
      );
      typeIn('Ghi chú', 'Ghi chú mới');
      save();
      expectSafe(
        bodyIs(bodyOf(submits), { ...FULL_BODY, sla_level_id: 5, note: 'Ghi chú mới' }),
        'Chỉ ghi chú được đổi, mức SLA phải giữ',
      );
    });

    it('chọn "Chưa có mức SLA" và "Không chọn" thì gửi null', async () => {
      const { submits } = renderForm(editTarget(FULL));
      await pick('Mức SLA', 'Chưa có mức SLA');
      await pick('Chi nhánh', 'Không chọn');
      await pick('Hệ điều hành', 'Không chọn');
      save();
      expectSafe(
        bodyIs(bodyOf(submits), { ...FULL_BODY, sla_level_id: null, branch_id: null, os: null }),
        'Lựa chọn để trống phải gửi null',
      );
    });
  });

  describe('khách hàng', () => {
    it('đổi khách thì bỏ chi nhánh cũ và lấy chi nhánh của khách mới', async () => {
      const { submits } = renderForm(editTarget(FULL));
      await pick('Khách hàng', 'Khách Hai Mốt');
      expectSafe(box('Chi nhánh').value === 'Không chọn', 'Phải bỏ chi nhánh của khách cũ');
      await pick('Chi nhánh', 'Nhánh B');
      save();
      expectSafe(
        bodyIs(bodyOf(submits), { ...FULL_BODY, customer_id: 21, branch_id: 41 }),
        'Phải gửi khách và chi nhánh mới',
      );
    });

    it('máy còn liên hệ thì có gợi ý gỡ liên hệ, ô khách không khóa', async () => {
      renderForm(editTarget({ ...FULL, contacts: [makeContact()] }));
      await isOpen('Khách hàng');
      expectSafe(
        pageShows('Máy đang có liên hệ. Phải gỡ hết liên hệ trước khi đổi khách hàng.'),
        'Phải có gợi ý khi máy còn liên hệ',
      );
    });

    it('13-M15: khách mới không còn trong danh sách tìm thì không hiện tên khách cũ', async () => {
      renderForm(editTarget(FULL), {
        handler: ({ path, query }) => {
          if (path !== '/customers' || query['q'] === undefined) return NOT_HANDLED;
          advanceClock();
          return { items: [makeCustomer()], total: 1 };
        },
      });
      await pick('Khách hàng', 'Khách Hai Mốt');
      typeIn('Tìm khách hàng', 'Mươi');
      fireEvent.click(within(dialog()).getByRole('button', { name: 'Tìm' }));
      await waitForSafe(
        () => !box('Khách hàng').disabled && box('Khách hàng').value !== 'Giá trị hiện tại',
        'Danh sách tìm phải tải xong',
      );
      await settle();
      expectSafe(
        box('Khách hàng').value !== 'Khách Hai Mươi',
        'Ô khách không được hiện tên khách cũ',
      );
      expectSafe(box('Khách hàng').value === 'Khách Hai Mốt', 'Ô khách phải hiện khách mới chọn');
    });
  });

  describe('lỗi', () => {
    it.each([
      [
        '400 VALIDATION_FAILED',
        apiError(400, 'VALIDATION_FAILED', { issues: [{ path: ['warranty_end'] }] }),
        'Bảo hành đến',
        'Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại.',
        'Warranty to',
        'The submitted data is invalid. Please review and try again.',
      ],
      [
        '409 CONFLICT của S/N',
        apiError(409, 'CONFLICT', { field: 'serial_no' }),
        'Số S/N',
        'Số S/N này đã có.',
        'Serial No.',
        'This S/N already exists.',
      ],
      [
        '422 CATALOG_CODE_UNKNOWN',
        apiError(422, 'CATALOG_CODE_UNKNOWN', { field: 'os' }),
        'Hệ điều hành',
        'Mã danh mục không tồn tại trong hệ thống.',
        'Operating system',
        'The catalog code does not exist.',
      ],
      [
        '422 CATALOG_CODE_INACTIVE',
        apiError(422, 'CATALOG_CODE_INACTIVE', { field: 'equipment_status' }),
        'Trạng thái thiết bị',
        'Mã danh mục đang ngừng sử dụng.',
        'Equipment status',
        'The catalog code is inactive.',
      ],
      [
        '422 EQUIPMENT_HAS_CONTACTS',
        apiError(422, 'EQUIPMENT_HAS_CONTACTS', { field: 'customer_id' }),
        'Khách hàng',
        'Hãy gỡ các liên hệ của máy trước khi đổi khách hàng.',
        'Customer',
        'Remove linked contacts from the equipment before changing its customer.',
      ],
      [
        '422 CUSTOMER_NOT_FOUND',
        apiError(422, 'CUSTOMER_NOT_FOUND'),
        'Khách hàng',
        'Không tìm thấy khách hàng yêu cầu.',
        'Customer',
        'The requested customer was not found.',
      ],
      [
        '422 BRANCH_NOT_OF_CUSTOMER',
        apiError(422, 'BRANCH_NOT_OF_CUSTOMER'),
        'Chi nhánh',
        'Chi nhánh được chọn không thuộc khách hàng này.',
        'Branch',
        'The selected branch does not belong to this customer.',
      ],
      [
        '422 SLA_LEVEL_INVALID',
        apiError(422, 'SLA_LEVEL_INVALID'),
        'Mức SLA',
        'Mức SLA được chọn không tồn tại hoặc không hợp lệ.',
        'SLA level',
        'The selected SLA level does not exist or is invalid.',
      ],
    ] as const)(
      '13-M7: %s thì lỗi ở đúng ô, theo vi và en',
      async (_label, error, label, text, labelEn, textEn) => {
        const { update } = renderForm(editTarget(FULL));
        save();
        update({ submitError: error });
        expectSafe(
          hasFieldError(label, text) && alertText() === '',
          'Lỗi phải ở đúng ô, không ở thông báo chung',
        );
        await act(() => i18n.changeLanguage('en'));
        expectSafe(
          hasFieldError(labelEn, textEn) && alertText() === '',
          'Tiếng Anh cũng phải đúng câu ở đúng ô',
        );
      },
    );

    it('13-M7: 403 khi ghi thì báo ở thông báo chung và giữ nháp', () => {
      const { update } = renderForm(editTarget(FULL));
      typeIn('Model', 'Model Nháp');
      save();
      update({ submitError: apiError(403, 'FORBIDDEN') });
      expectSafe(
        alertText().includes('Bạn không có quyền') && box('Model').value === 'Model Nháp',
        'Phải báo lỗi chung và giữ nháp',
      );
    });

    it('13-M8: 404 khi không đổi trạm thì báo lỗi chung', async () => {
      const { update } = renderForm(editTarget(FULL));
      await isOpen('Trạm');
      save();
      update({ submitError: apiError(404, 'NOT_FOUND') });
      expectSafe(
        alertText().includes(NOT_FOUND_VI) && !hasFieldError('Trạm', NOT_FOUND_VI),
        'Lỗi phải ở thông báo chung, không ở ô trạm',
      );
    });

    async function submitChangedStation() {
      const form = renderForm(editTarget(FULL));
      await pick('Trạm', 'Trạm Con');
      save();
      form.update({ submitError: apiError(404, 'NOT_FOUND') });
      expectSafe(
        hasFieldError('Trạm', NOT_FOUND_VI) && alertText() === '',
        'Vừa đổi trạm thì lỗi phải ở ô trạm',
      );
      return form;
    }

    it('13-M8: 404 khi vừa đổi trạm thì lỗi ở ô trạm, chọn lại trạm cũ thì hết lỗi', async () => {
      await submitChangedStation();
      await pick('Trạm', 'Trạm Cha');
      expectSafe(!hasFieldError('Trạm', NOT_FOUND_VI), 'Đổi trạm thì lỗi ở ô phải mất');
      expectSafe(alertText() === '', 'Lỗi cũ không được hiện lại thành lỗi chung');
    });

    it('13-M8: lần Lưu bị chặn vì lỗi nhập không làm 404 cũ hiện lại thành lỗi chung', async () => {
      const { submits } = await submitChangedStation();
      await pick('Trạm', 'Trạm Cha');
      typeIn('Số S/N', '');
      save();
      expectSafe(
        submits.length === 1 && hasFieldError('Số S/N', 'Vui lòng nhập trường này.'),
        'Lần Lưu này phải bị chặn tại màn',
      );
      expectSafe(alertText() === '', 'Lỗi cũ không được hiện lại thành lỗi chung');
    });

    it('13-M8: tạo máy gặp 404 thì lỗi ở ô trạm', async () => {
      const { submits, update } = renderForm(CREATE_TARGET);
      typeIn('Số S/N', ' SN-MOI ');
      await pick('Loại máy', 'Máy I60XL');
      await pick('Khách hàng', 'Khách Hai Mươi');
      await pick('Trạm', 'Trạm Con');
      save();
      expectSafe(
        submits[0]?.kind === 'create' &&
          submits[0].input.serial_no === 'SN-MOI' &&
          submits[0].input.customer_id === 20 &&
          submits[0].input.station_id === 2,
        'Phải gửi máy mới đã nhập',
      );
      update({ submitError: apiError(404, 'NOT_FOUND') });
      expectSafe(
        hasFieldError('Trạm', NOT_FOUND_VI) && alertText() === '',
        'Tạo máy thì 404 chỉ có thể là trạm',
      );
    });

    it('hộp tạo để trống thì báo đủ bốn ô bắt buộc, 0 lệnh ghi', async () => {
      const { submits } = renderForm(CREATE_TARGET);
      await isOpen('Trạm');
      save();
      for (const label of ['Số S/N', 'Loại máy', 'Khách hàng', 'Trạm']) {
        expectSafe(hasFieldError(label, 'Vui lòng nhập trường này.'), 'Mỗi ô bắt buộc phải có lỗi');
      }
      expect(submits.length).toBe(0);
    });

    it('13-M9: ngày nhập dở thì báo tại ô, 0 lệnh ghi', () => {
      const { submits } = renderForm(editTarget({ ...FULL, install_date: null }));
      Object.defineProperty(box('Ngày lắp đặt'), 'validity', {
        configurable: true,
        value: { badInput: true },
      });
      save();
      expectSafe(
        hasFieldError('Ngày lắp đặt', 'Ngày chưa đúng.') && submits.length === 0,
        'Ngày nhập dở phải bị báo tại ô và không được gửi',
      );
    });
  });

  describe('mật khẩu BIOS', () => {
    const WITH_BIOS = makeSensitiveDetail({ has_bios_password: true });
    const CONFIRM_ERROR = 'Đánh dấu xác nhận trước khi xóa.';
    const openWithBios = () => renderForm(editTarget(WITH_BIOS), { permissions: SENSITIVE });

    it('13-M10: chọn xóa mà chưa đánh dấu thì lỗi ở ô đánh dấu, 0 lệnh ghi', () => {
      const { submits } = openWithBios();
      chooseBios('Xóa');
      save();
      expectSafe(
        submits.length === 0 && hasFieldError(CONFIRM_CLEAR, CONFIRM_ERROR),
        'Chưa xác nhận thì phải báo tại ô đánh dấu và không gửi',
      );
    });

    it('13-M10: đổi sang "Giữ nguyên" thì lỗi mất, lưu không có khóa BIOS', () => {
      const { submits } = openWithBios();
      chooseBios('Xóa');
      save();
      chooseBios('Giữ nguyên');
      expectSafe(!pageShows(CONFIRM_ERROR), 'Đổi lựa chọn thì lỗi phải mất');
      save();
      expectSafe(
        submits.length === 1 && !Object.hasOwn(bodyOf(submits), 'bios_password'),
        'Giữ nguyên thì không được gửi khóa BIOS',
      );
    });

    it('13-M10: đổi từ xóa sang đặt mới thì ô mật khẩu không mang lỗi cũ', () => {
      openWithBios();
      chooseBios('Xóa');
      save();
      chooseBios('Đặt mới');
      expectSafe(!pageShows(CONFIRM_ERROR), 'Ô mật khẩu không được mang lỗi của ô đánh dấu');
    });

    it('13-M10: đã đánh dấu xóa thì gửi null', () => {
      const { submits } = openWithBios();
      chooseBios('Xóa');
      fireEvent.click(box(CONFIRM_CLEAR));
      save();
      expectSafe(
        submits.length === 1 && bodyOf(submits)['bios_password'] === null,
        'Xóa đã xác nhận phải gửi null',
      );
    });

    it('13-M10: máy chưa đặt mật khẩu thì không có lựa chọn xóa', () => {
      renderForm(editTarget(makeSensitiveDetail({ has_bios_password: false })), {
        permissions: SENSITIVE,
      });
      expectExactIdSet(radios().map(labelOf), ['Giữ nguyên', 'Đặt mới'], 'Lựa chọn BIOS');
    });

    it('đặt mới thì gửi nguyên văn, cả khoảng trắng hai đầu', () => {
      const { submits } = openWithBios();
      const canary = biosCanary();
      chooseBios('Đặt mới');
      typeIn(NEW_BIOS, canary);
      save();
      expectSafe(
        submits.length === 1 && bodyOf(submits)['bios_password'] === canary,
        'Mật khẩu mới phải được gửi nguyên văn',
      );
    });

    it('hộp tạo chỉ có không đặt và đặt mới, đặt mới để trống thì lỗi ở ô mật khẩu', () => {
      const { submits } = renderForm(CREATE_TARGET, { permissions: SENSITIVE });
      expectExactIdSet(radios().map(labelOf), ['Không đặt', 'Đặt mới'], 'Lựa chọn BIOS khi tạo');
      chooseBios('Đặt mới');
      save();
      expectSafe(
        submits.length === 0 && hasFieldError(NEW_BIOS, 'Nhập mật khẩu mới, hoặc chọn Không đặt.'),
        'Đặt mới để trống phải báo tại ô mật khẩu',
      );
    });
  });

  describe('lệch phiên bản', () => {
    it('13-M11: tải bản mới thì thay cả nháp lẫn base_version, BIOS về giữ nguyên', () => {
      const base = makeSensitiveDetail({ ...FULL, has_bios_password: true });
      const record: EquipmentDetailDto = { ...base, version: 9, note: 'Người khác vừa sửa' };
      const onLatestLoaded = vi.fn();
      const { submits, update } = renderForm(editTarget(base), {
        permissions: SENSITIVE,
        props: { onLatestLoaded },
      });
      typeIn('Model', 'Model Nháp');
      chooseBios('Đặt mới');
      update({ conflict: { status: 'ready', record, reload: () => {} } });
      expectSafe(saveButton().disabled, 'Chưa tải bản mới thì nút Lưu phải khóa');

      fireEvent.click(within(dialog()).getByRole('button', { name: 'Tải bản mới' }));
      expect(onLatestLoaded).toHaveBeenCalledTimes(1);
      update({ conflict: null });
      expectSafe(
        box('Model').value === 'Model Mẫu' && box('Ghi chú').value === 'Người khác vừa sửa',
        'Nháp phải theo bản mới',
      );
      expectSafe(checkedBios() === 'Giữ nguyên', 'BIOS phải về giữ nguyên');
      save();
      expectSafe(
        bodyIs(bodyOf(submits), { ...FULL_BODY, note: 'Người khác vừa sửa', base_version: 9 }),
        'Lần lưu sau phải theo bản mới',
      );
    });
  });

  describe('hiển thị', () => {
    it.each(['tạo', 'sửa'] as const)('13-M13: [Hồi quy] hộp %s không có giá', async (kind) => {
      // Số dài, để không trùng với ngày hay mã đang hiện.
      const digits = ['918273', '827364', '736455', '645546'];
      const prices = Object.fromEntries(
        Object.keys(PRICES).map((key, index) => [key, Number(digits[index])]),
      ) as typeof PRICES;
      renderForm(
        kind === 'tạo' ? CREATE_TARGET : editTarget(makeSensitiveDetail({ ...FULL, ...prices })),
        { permissions: SENSITIVE },
      );
      await isOpen('Trạm');
      await settle();
      expectSafe(radios().length > 0, 'Phiên này phải được dùng phần nhạy cảm');
      const shown = [document.body.innerHTML, ...controls().map((item) => item.value)].map((item) =>
        item.replace(/[.,\s]/g, ''),
      );
      expectSafe(
        digits.every((price) => shown.every((item) => !item.includes(price))),
        'Hộp không được chứa số giá',
      );
      expectSafe(
        !controls().some((item) => /giá|price/i.test(labelOf(item))),
        'Hộp không được có ô giá',
      );
    });

    it('đổi sang tiếng Anh thì chữ của hộp đúng chỗ', async () => {
      renderForm(editTarget(makeSensitiveDetail({ os: 'WINXP', has_bios_password: true })), {
        permissions: ['equipment.view', 'customer.view', 'equipment.view_sensitive'],
      });
      await act(() => i18n.changeLanguage('en'));
      expectSafe(
        dialog().querySelector('h2')?.textContent === 'Edit machine',
        'Tiêu đề hộp phải là tiếng Anh',
      );
      expectSafe(
        box('Operating system').value === 'Old system (inactive)',
        'Mục đã ngừng phải có ghi chú tiếng Anh',
      );
      expectSafe(
        describedBy('SLA level').startsWith('Missing permission '),
        'Ô mức SLA phải nêu quyền thiếu bằng tiếng Anh',
      );
      expectExactIdSet(radios().map(labelOf), ['Keep', 'Set new', 'Clear'], 'BIOS choices');
      chooseBios('Clear');
      save();
      expectSafe(
        hasFieldError(
          'I want to clear the BIOS password of this machine',
          'Tick the box before clearing.',
        ),
        'Lỗi của ô đánh dấu phải là tiếng Anh',
      );
    });
  });
});
