import { MantineProvider } from '@mantine/core';
import type { QueryClient } from '@tanstack/react-query';
import type { ContactDto, EquipmentDetailDto, Page, Permission } from '@vpm/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  advanceClock,
  dialog,
  hasButton,
  makeContact,
  queryIs,
  refetchInBackground,
  saveButton,
} from '../../../test/helpers/customers';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  equipmentSession,
  ME_ID,
  mockEquipmentApi,
  NOT_HANDLED,
  pageShows,
  settle,
  setupEquipmentTests,
  type Captured,
} from '../../../test/helpers/equipment';
import { cacheHolds, makeEquipmentDetail } from '../../../test/helpers/equipment-form';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';
import { customersKeys } from '../../queries/customers';
import { vpmTheme } from '../../theme/theme';
import {
  EquipmentContactsModal,
  type EquipmentContactsModalProps,
  type EquipmentContactsSubmitPayload,
} from './EquipmentContactsModal';

const PERMISSIONS: Permission[] = ['equipment.view', 'contact.manage', 'customer.view'];
const FIRST_PAGE = { page: 1, page_size: 50 };
const LIMIT_TEXT = 'Mỗi máy gắn tối đa 200 liên hệ.';

const person = (id: number, customer_id = 20): ContactDto =>
  makeContact({
    id,
    customer_id,
    name: `Người ${id}`,
    mobile_phone: `09${String(id).padStart(8, '0')}`,
  });
const people = (from: number, to: number, customer_id = 20) =>
  Array.from({ length: to - from + 1 }, (_, index) => person(from + index, customer_id));

/** Khách 20 có 60 liên hệ, đủ hai trang. Khách 21 có ba liên hệ. */
const DIRECTORY = [...people(101, 160), ...people(201, 203, 21)];
const machine = (contacts: ContactDto[], overrides: Partial<EquipmentDetailDto> = {}) =>
  makeEquipmentDetail({ contacts, version: 3, ...overrides });

const targetOf = (base: EquipmentDetailDto): EquipmentContactsModalProps['target'] => ({
  kind: 'edit',
  base,
  openSeq: 4,
  scope: 0,
});

interface ModalOptions {
  permissions?: Permission[];
  directory?: () => ContactDto[];
  /** Chạy trước khi trả danh sách, để ca ném lỗi hay giữ phản hồi. */
  intercept?: (request: Captured, serve: () => Page<ContactDto>) => unknown;
  queryClient?: QueryClient;
  props?: Partial<EquipmentContactsModalProps>;
}

function renderModal(
  base: EquipmentDetailDto,
  {
    permissions = PERMISSIONS,
    directory = () => DIRECTORY,
    intercept,
    queryClient = createTestQueryClient(),
    props: initial = {},
  }: ModalOptions = {},
) {
  const { requests } = mockEquipmentApi({
    handler: (request) => {
      const owner = Number(/^\/customers\/(\d+)\/contacts$/.exec(request.path)?.[1]);
      if (request.method !== 'GET' || !owner) return NOT_HANDLED;
      const serve = () => {
        advanceClock();
        const q = request.query['q'];
        const page = Number(request.query['page']);
        const found = directory().filter(
          (item) => item.customer_id === owner && (typeof q !== 'string' || item.name.includes(q)),
        );
        return { items: found.slice((page - 1) * 50, page * 50), total: found.length };
      };
      return intercept ? intercept(request, serve) : serve();
    },
  });
  const submits: EquipmentContactsSubmitPayload[] = [];
  const Wrapper = equipmentSession(permissions).createWrapper(queryClient);
  let props: EquipmentContactsModalProps = {
    target: targetOf(base),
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
          <EquipmentContactsModal {...props} />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>
  );
  const view = render(ui());
  return {
    submits,
    queryClient,
    gets: (customerId: number) =>
      requests.filter(({ path }) => path === `/customers/${customerId}/contacts`),
    /** Trang dựng lại hộp với prop mới, trong cùng một lượt mở. */
    update: (next: Partial<EquipmentContactsModalProps>) => {
      props = { ...props, ...next };
      view.rerender(ui());
    },
  };
}

const idsOf = (prefix: string) =>
  Array.from(dialog().querySelectorAll(`[data-testid^="${prefix}"]`), (row) =>
    Number(row.getAttribute('data-testid')!.replace(prefix, '')),
  );
const selectedIds = () => idsOf('contact-selected-');
const optionIds = () => idsOf('contact-option-');
const optionButton = (id: number) =>
  screen.getByTestId(`contact-option-${id}`).querySelector('button')!;
const add = (id: number) => fireEvent.click(optionButton(id));
const remove = (id: number) =>
  fireEvent.click(screen.getByTestId(`contact-selected-${id}`).querySelector('button')!);
const waitForOption = (id: number) =>
  waitForSafe(() => optionIds().includes(id), 'Danh sách tìm phải có liên hệ cần kiểm');

const searchBox = () => dialog().querySelector<HTMLInputElement>('input')!;
const click = (name: string) => fireEvent.click(within(dialog()).getByRole('button', { name }));
function search(text: string): void {
  fireEvent.change(searchBox(), { target: { value: text } });
  click('Tìm');
}
const save = () => fireEvent.click(saveButton());
const alertText = () => within(dialog()).queryByRole('alert')?.textContent ?? '';

describe('EquipmentContactsModal', () => {
  setupEquipmentTests();

  describe('lựa chọn', () => {
    it('13-K1: chọn ở trang 1, sang trang 2, tìm lại thì lựa chọn còn đủ', async () => {
      const { submits } = renderModal(machine([person(51)]));
      await waitForOption(101);
      add(101);
      click('Trang 2');
      await waitForOption(155);
      add(155);
      search('Người 102');
      await waitForOption(102);
      add(102);
      expectExactIdSet(selectedIds(), [51, 101, 155, 102], 'Liên hệ đã gắn trong hộp');
      save();
      expectExactIdSet(
        submits[0]?.input.contact_ids ?? [],
        [51, 101, 102, 155],
        'Tập liên hệ gửi đi',
      );
    });

    it('13-K2: bản gốc mới trong cùng lượt mở thì vẫn gửi tập đang chọn và tập id lúc mở', async () => {
      const opened = machine([person(51), person(52)]);
      const { submits, update } = renderModal(opened);
      await waitForOption(101);
      remove(52);
      add(101);
      update({ target: targetOf(machine([person(51), person(52), person(53)], { version: 4 })) });
      save();
      expect(submits.length).toBe(1);
      expectExactIdSet(submits[0]!.input.contact_ids, [51, 101], 'Tập liên hệ đang chọn');
      expectExactIdSet(submits[0]!.input.base_contact_ids, [51, 52], 'Tập id lúc mở hộp');
      expectSafe(
        submits[0]!.openSeq === 4 && submits[0]!.base === opened,
        'Phải gửi kèm đúng lượt mở và bản gốc của hộp',
      );
      expectExactIdSet(
        Object.keys(submits[0]!.input),
        ['contact_ids', 'base_contact_ids'],
        'Khóa của thân gửi',
      );
    });

    it('không đổi gì vẫn lưu được', () => {
      const { submits } = renderModal(machine([person(51)]));
      save();
      expectExactIdSet(submits[0]?.input.contact_ids ?? [], [51], 'Tập liên hệ gửi đi');
    });

    it('13-K4: đủ 200 liên hệ thì khóa nút thêm và báo, gỡ một thì mở lại', async () => {
      renderModal(machine(people(1001, 1199)));
      await waitForOption(101);
      expectSafe(!pageShows(LIMIT_TEXT), 'Chưa đủ thì không báo giới hạn');
      add(101);
      expect(selectedIds().length).toBe(200);
      expectSafe(optionButton(102).disabled, 'Đủ giới hạn thì nút thêm phải khóa');
      expectSafe(alertText().includes(LIMIT_TEXT), 'Đủ giới hạn thì phải có thông báo');
      remove(1001);
      expectSafe(!optionButton(102).disabled, 'Gỡ bớt thì thêm lại được');
    });

    it('còn một chỗ mà thêm hai người trong cùng một lượt dựng thì chỉ nhận một', async () => {
      renderModal(machine(people(1001, 1199)));
      await waitForOption(101);
      act(() => {
        add(101);
        add(102);
      });
      expect(selectedIds().length).toBe(200);
      expectSafe(
        selectedIds().includes(101) && !selectedIds().includes(102),
        'Chỉ người bấm trước được thêm',
      );
    });

    it('liên hệ đã chọn thì dòng của nó khóa nút và ghi "Đã chọn"', async () => {
      renderModal(machine([person(101)]));
      await waitForOption(101);
      expectSafe(
        optionButton(101).disabled && optionButton(101).textContent === 'Đã chọn',
        'Không được thêm lại liên hệ đã chọn',
      );
      expectSafe(!optionButton(102).disabled, 'Liên hệ chưa chọn phải thêm được');
    });
  });

  describe('tìm liên hệ', () => {
    it('13-K3: thiếu customer.view thì ẩn phần tìm, nêu quyền thiếu, vẫn gỡ được', async () => {
      const cached = person(901);
      const queryClient = createTestQueryClient();
      queryClient.setQueryData<Page<ContactDto>>(
        customersKeys.listContacts(ME_ID, 20, FIRST_PAGE),
        { items: [cached], total: 1 },
      );
      const { submits, gets } = renderModal(machine([person(51), person(52)]), {
        permissions: ['equipment.view', 'contact.manage'],
        queryClient,
      });
      await settle();
      expectSafe(
        !pageShows(cached.name) && !pageShows(cached.mobile_phone),
        'Không được hiện liên hệ chỉ có trong cache',
      );
      expectSafe(!pageShows('Tìm liên hệ'), 'Không được có phần tìm');
      expectSafe(pageShows('Thiếu quyền Xem khách hàng.'), 'Phải nêu quyền đang thiếu');
      // [Hồi quy] useListContacts tự kiểm quyền.
      expect(gets(20).length).toBe(0);
      remove(51);
      save();
      expectExactIdSet(submits[0]?.input.contact_ids ?? [], [52], 'Tập liên hệ sau khi gỡ');
    });

    it('Enter ở ô tìm chỉ tìm, không lưu hộp', async () => {
      const { submits, gets } = renderModal(machine([]));
      await waitForOption(101);
      fireEvent.change(searchBox(), { target: { value: ' Người 103 ' } });
      const isUncancelled = fireEvent.keyDown(searchBox(), { key: 'Enter' });
      expectSafe(!isUncancelled, 'Enter không được gửi biểu mẫu của hộp');
      await waitForSafe(() => optionIds().join() === '103', 'Phải tìm theo từ khóa đã cắt');
      expectSafe(
        queryIs(gets(20).at(-1)?.query, { ...FIRST_PAGE, q: 'Người 103' }),
        'Truy vấn phải có đúng từ khóa',
      );
      expect(submits.length).toBe(0);
    });

    it('trang đang xem vượt trang cuối thì về trang cuối', async () => {
      let directory = DIRECTORY;
      const { queryClient } = renderModal(machine([]), { directory: () => directory });
      await waitForOption(101);
      click('Trang 2');
      await waitForOption(155);
      directory = people(101, 110);
      refetchInBackground(queryClient, [
        'customers',
        'listContacts',
        ME_ID,
        20,
        { page: 2, page_size: 50 },
      ]);
      await waitForSafe(() => optionIds()[0] === 101, 'Phải về trang cuối còn dữ liệu');
    });

    it('khách chưa có liên hệ và tìm không thấy có câu riêng', async () => {
      renderModal(machine([], { customer_id: 22 }));
      await waitForSafe(
        () => pageShows('Khách hàng này chưa có liên hệ nào.'),
        'Phải báo khách chưa có liên hệ',
      );
      search('Không có');
      await waitForSafe(
        () => pageShows('Không có liên hệ nào khớp với từ khóa.'),
        'Phải báo không khớp từ khóa',
      );
    });

    it('đang gửi thì Thử lại của danh sách không đọc lại, gửi xong thì đọc được', async () => {
      let fail = true;
      const { gets, update } = renderModal(machine([]), {
        intercept: (_request, serve) => {
          if (fail) throw apiError(500, 'INTERNAL_ERROR');
          return serve();
        },
      });
      await waitForSafe(() => hasButton('Thử lại'), 'Phải báo lỗi có nút thử lại');
      fail = false;
      update({ isSubmitting: true });
      click('Thử lại');
      await settle();
      expect(gets(20).length).toBe(1);
      update({ isSubmitting: false });
      click('Thử lại');
      await waitForOption(101);
    });

    it('đang gửi thì Xóa bộ lọc không làm gì, gửi xong thì xóa được', async () => {
      const { update } = renderModal(machine([]));
      await waitForOption(101);
      search('Không có');
      await waitForSafe(() => hasButton('Xóa bộ lọc'), 'Phải có nút xóa bộ lọc');
      update({ isSubmitting: true });
      click('Xóa bộ lọc');
      expectSafe(searchBox().value === 'Không có', 'Từ khóa phải còn nguyên');
      update({ isSubmitting: false });
      click('Xóa bộ lọc');
      expectSafe(searchBox().value === '', 'Từ khóa phải được xóa');
      await waitForOption(101);
    });

    describe('danh sách bị từ chối', () => {
      const SHOWN = person(101);
      const leaks = (client: Parameters<typeof cacheHolds>[0]) =>
        [SHOWN.name, SHOWN.mobile_phone].some(
          (text) => pageShows(text) || cacheHolds(client, text),
        );

      async function denyAfterShown(retryAnswer: () => unknown) {
        let answers = 0;
        const modal = renderModal(machine([person(51)]), {
          intercept: (_request, serve) => {
            answers += 1;
            if (answers === 1) return serve();
            if (answers === 2) throw apiError(403, 'FORBIDDEN');
            return retryAnswer();
          },
        });
        await waitForOption(101);
        expectSafe(leaks(modal.queryClient), 'Trước khi bị từ chối thì phải đang hiện liên hệ');
        refetchInBackground(modal.queryClient, [
          'customers',
          'listContacts',
          ME_ID,
          20,
          FIRST_PAGE,
        ]);
        await waitForSafe(() => hasButton('Thử lại'), 'Phải báo lỗi có nút thử lại');
        return modal;
      }

      it('13-K6: 403 khi đã hiện thì DOM và cache hết tên, số của danh sách, phần đã gắn còn', async () => {
        const { queryClient } = await denyAfterShown(() => null);
        expectSafe(!leaks(queryClient), 'Không được còn tên hay số điện thoại của danh sách');
        expectExactIdSet(selectedIds(), [51], 'Liên hệ đã gắn');
        expectSafe(pageShows(person(51).name), 'Phần đã gắn phải còn nguyên');
      });

      it('13-K6: thử lại đang chờ rồi gặp 500 thì tên cũ không hiện lại', async () => {
        const reply = createDeferred<Page<ContactDto>>();
        const { queryClient } = await denyAfterShown(() => reply.promise);
        click('Thử lại');
        await settle();
        expectSafe(!leaks(queryClient), 'Đang thử lại thì không được hiện tên cũ');
        reply.reject(apiError(500, 'INTERNAL_ERROR'));
        await waitForSafe(() => hasButton('Thử lại'), 'Phải báo lỗi có nút thử lại');
        expectSafe(!leaks(queryClient), 'Thử lại lỗi thì không được hiện tên cũ');
      });
    });
  });

  describe('gửi và lệch bản gốc', () => {
    it('13-K5: tải bản mới của máy đã sang khách khác thì bỏ lựa chọn cũ, tìm theo khách mới', async () => {
      const onLatestLoaded = vi.fn();
      const record = machine([person(201, 21)], {
        customer_id: 21,
        customer: { id: 21, name: 'Khách Hai Mốt' },
        version: 9,
      });
      const { submits, gets, update } = renderModal(machine([person(51)]), {
        props: { onLatestLoaded },
      });
      await waitForOption(101);
      add(101);
      search('Người');
      await waitForSafe(() => gets(20).length === 2, 'Phải tìm theo từ khóa');
      await waitForSafe(() => hasButton('Trang 2'), 'Kết quả tìm phải có hai trang');
      click('Trang 2');
      await waitForOption(155);
      update({ conflict: { status: 'ready', record, reload: () => {} } });
      expectSafe(saveButton().disabled, 'Chưa tải bản mới thì nút Lưu phải khóa');
      const before = gets(20).length;

      click('Tải bản mới');
      expect(onLatestLoaded).toHaveBeenCalledTimes(1);
      update({ conflict: null });
      expectExactIdSet(selectedIds(), [201], 'Liên hệ đã gắn theo bản mới');
      expectSafe(searchBox().value === '', 'Ô tìm phải trống');
      await waitForSafe(() => gets(21).length > 0, 'Phải đọc liên hệ của khách mới');
      expectSafe(
        gets(21).every(({ query }) => queryIs(query, FIRST_PAGE)) && gets(20).length === before,
        'Phải tìm khách mới từ trang 1, không từ khóa, không đọc khách cũ nữa',
      );
      await waitForOption(202);
      add(202);
      save();
      expectExactIdSet(submits[0]?.input.contact_ids ?? [], [201, 202], 'Tập liên hệ gửi đi');
      expectExactIdSet(submits[0]?.input.base_contact_ids ?? [], [201], 'Tập id của bản mới');
    });

    it('đang gửi thì khóa mọi thao tác trong hộp', async () => {
      const { update } = renderModal(machine([person(51)]));
      await waitForOption(101);
      update({ isSubmitting: true });
      expectSafe(
        Array.from(dialog().querySelectorAll<HTMLInputElement>('button, input')).every(
          (item) => item.disabled,
        ),
        'Đang gửi thì không được thao tác gì',
      );
    });

    it('lỗi ghi hiện ở thông báo chung, theo vi và en, lựa chọn còn nguyên', async () => {
      const { update } = renderModal(machine([person(51)]));
      await waitForOption(101);
      add(101);
      update({ submitError: apiError(403, 'FORBIDDEN') });
      expectSafe(
        alertText().includes('Bạn không có quyền thực hiện thao tác này.'),
        'Thông báo chung phải đúng câu tiếng Việt',
      );
      expectExactIdSet(selectedIds(), [51, 101], 'Lựa chọn sau khi gửi lỗi');
      await act(() => i18n.changeLanguage('en'));
      expectSafe(
        alertText().includes('You do not have permission to perform this action.'),
        'Thông báo chung phải đúng câu tiếng Anh',
      );
    });
  });

  it('đổi sang tiếng Anh thì chữ của hộp đúng chỗ', async () => {
    renderModal(machine([person(51)]));
    await waitForOption(101);
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      dialog().querySelector('h2')?.textContent === 'Machine contacts' &&
        pageShows('1 contact attached'),
      'Tiêu đề và số liên hệ đã gắn phải là tiếng Anh',
    );
    expectSafe(
      optionButton(101).textContent === 'Add' &&
        optionButton(101).getAttribute('aria-label') === 'Add contact Người 101',
      'Nút thêm phải là tiếng Anh và nêu liên hệ',
    );
    remove(51);
    expectSafe(pageShows('No contacts attached.'), 'Phải báo chưa gắn ai bằng tiếng Anh');
  });
});
