import { MantineProvider } from '@mantine/core';
import { onlineManager } from '@tanstack/react-query';
import type { EquipmentLookupResponse, EquipmentLookupResult, LookupItem } from '@vpm/shared';
import { act, fireEvent, render } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, it, vi } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import { createDeferred } from '../../../test/helpers/deferred';
import {
  apiError,
  buttons,
  cell,
  chooseNoType,
  control,
  describedBy,
  equipmentSession,
  FIRST_PAGE,
  LOOKUP_KEY,
  lookUp,
  lookupIds,
  lookupResult,
  makeLookupItem,
  mockEquipmentApi,
  NOT_HANDLED,
  pageShows,
  queryIs,
  range,
  renderEquipment,
  settle,
  setupEquipmentTests,
  submitLookup,
  typeText,
  waitForLookup,
  waitForRows,
  type Captured,
} from '../../../test/helpers/equipment';
import { createTestQueryClient } from '../../../test/helpers/query';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { EquipmentLookup } from './EquipmentLookup';
import { useEquipmentCatalogs } from './useEquipmentCatalogs';

const PATH = '/equipment/lookup';
const found = (...items: LookupItem[]): EquipmentLookupResponse => ({ result: 'TIM_THAY', items });
const MACHINE_A = makeLookupItem();
const MACHINE_B = makeLookupItem({ equipment_id: 202, serial_no: 'SN-0202' });
const keyOf = (code: string) => [...LOOKUP_KEY, { no_type: 1, code }];
const isLookup = ({ path }: Captured) => path === PATH;
const hasErrorState = () => buttons('Thử lại').length > 0;

/** Chỉ dựng khối tra, với danh mục đọc như ở trang. */
function renderLookup(onOpen?: (equipmentId: number) => void) {
  const queryClient = createTestQueryClient();
  const Wrapper = equipmentSession().createWrapper(queryClient);
  function Host() {
    const catalogs = useEquipmentCatalogs(true);
    return <EquipmentLookup catalogs={catalogs} {...(onOpen ? { onOpen } : {})} />;
  }
  render(
    <I18nextProvider i18n={i18n}>
      <MantineProvider env="test" theme={vpmTheme}>
        <Wrapper>
          <Host />
        </Wrapper>
      </MantineProvider>
    </I18nextProvider>,
  );
  return { queryClient };
}

/** Trả lần lượt từng câu trả lời cho mỗi GET tra mã, hết thì lặp câu cuối. */
function mockAnswers(...answers: (() => unknown)[]) {
  let index = 0;
  const api = mockEquipmentApi({
    handler: (request) => {
      if (!isLookup(request)) return NOT_HANDLED;
      const answer = answers[Math.min(index, answers.length - 1)]!;
      index += 1;
      return answer();
    },
  });
  return { ...api, count: () => api.gets(PATH).length };
}
const fail = (status: number) => () => {
  throw apiError(status, status === 400 ? 'VALIDATION_FAILED' : 'INTERNAL_ERROR');
};

describe('EQ-01 EquipmentLookup', () => {
  setupEquipmentTests();
  afterEach(() => onlineManager.setOnline(true));

  const twoMachines = [MACHINE_A, MACHINE_B];
  /** S/N là duy nhất, nên máy chủ chỉ trả nhiều máy khi tra theo Terminal No. */
  function lookUpTerminal(code: string): void {
    chooseNoType('Terminal No.');
    lookUp(code);
  }

  it.each([
    ['TIM_THAY', 1, [MACHINE_A], 'Đã tìm thấy máy đang sử dụng.', 'Found a machine in use.'],
    [
      'KHONG_CON_SU_DUNG',
      1,
      [makeLookupItem({ equipment_status: 'IN_STOCK' })],
      'Máy này không ở trạng thái đang sử dụng: Trong kho.',
      'This machine is not in use: In stock.',
    ],
    [
      'NHIEU_KET_QUA',
      2,
      twoMachines,
      'Có nhiều máy cùng mã này.',
      'Several machines share this code.',
    ],
    [
      'KHONG_TIM_THAY',
      1,
      [],
      'Không tìm thấy máy có mã này trong phạm vi trạm của bạn.',
      'No machine with this code was found within your stations.',
    ],
  ] satisfies [EquipmentLookupResult, 1 | 2, LookupItem[], string, string][])(
    '12-L1: kết quả %s (loại mã %i) hiện đúng câu và đúng số máy, theo vi và en',
    async (result, noType, items, vietnamese, english) => {
      const { gets } = mockEquipmentApi({ lookup: { result, items } });
      renderLookup();
      (noType === 2 ? lookUpTerminal : lookUp)('00101');
      await waitForLookup(result);
      expectSafe(
        queryIs(gets(PATH)[0]?.query, { no_type: noType, code: '00101' }),
        'Phải tra đúng loại mã',
      );
      await waitForSafe(() => pageShows(vietnamese), 'Phải hiện đúng câu tiếng Việt');
      expectExactIdSet(
        lookupIds(),
        items.map((item) => item.equipment_id),
        'Máy trong kết quả tra',
        { ordered: true },
      );
      await act(() => i18n.changeLanguage('en'));
      expectSafe(pageShows(english), 'Phải hiện đúng câu tiếng Anh');
      expectSafe(!pageShows(vietnamese), 'Không được còn câu tiếng Việt');
    },
  );

  it('12-L1: máy trống trạng thái thì ghi "chưa khai trạng thái", theo vi và en', async () => {
    mockEquipmentApi({
      lookup: { result: 'KHONG_CON_SU_DUNG', items: [makeLookupItem({ equipment_status: null })] },
    });
    renderLookup();
    lookUp('00101');
    await waitForLookup('KHONG_CON_SU_DUNG');
    expectSafe(
      pageShows('Máy này không ở trạng thái đang sử dụng: chưa khai trạng thái.'),
      'Phải nói chưa khai trạng thái',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      pageShows('This machine is not in use: no status set.'),
      'Phải nói chưa khai trạng thái bằng tiếng Anh',
    );
  });

  it('12-L1: thẻ máy hiện đủ thông tin, chi nhánh và địa chỉ là hai cột riêng', async () => {
    mockEquipmentApi({ lookup: found(MACHINE_A) });
    renderLookup();
    lookUp('00101');
    await waitForLookup('TIM_THAY');
    await waitForSafe(
      () => cell(101, 'Loại máy', 'lookup-item') === 'Máy I60XL',
      'Loại máy phải hiện nhãn',
    );
    const shown = [
      ['Số S/N', 'SN-0101'],
      ['Terminal No.', '00101'],
      ['Khách hàng', 'Khách Hai Mươi'],
      ['Chi nhánh', 'Nhánh Một'],
      ['Địa chỉ chi nhánh', 'Số 31 Đường Mẫu'],
      ['Model', 'Model Mẫu'],
      ['Trạm', 'Trạm Cha'],
      ['Trạng thái thiết bị', 'Đang sử dụng'],
      ['Bảo hành', '05/12/2025 – 05/12/2026'],
      ['Mức SLA', 'Mức Bốn'],
    ] as const;
    expectSafe(
      shown.every(([header, text]) => cell(101, header, 'lookup-item') === text),
      'Từng cột của thẻ máy phải đúng',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      cell(101, 'Machine type', 'lookup-item') === 'I60XL machine' &&
        cell(101, 'Equipment status', 'lookup-item') === 'In use' &&
        cell(101, 'Branch address', 'lookup-item') === 'Số 31 Đường Mẫu',
      'Tiêu đề và nhãn danh mục phải theo tiếng Anh',
    );
  });

  it('12-L1: trường trống hiện gạch ngang, thiếu mức SLA có nhãn riêng', async () => {
    mockEquipmentApi({
      lookup: found(
        makeLookupItem({
          terminal_no: null,
          branch: null,
          model: null,
          warranty_start: null,
          warranty_end: null,
          sla_level: null,
        }),
      ),
    });
    renderLookup();
    lookUp('00101');
    await waitForLookup('TIM_THAY');
    expectSafe(
      ['Terminal No.', 'Chi nhánh', 'Địa chỉ chi nhánh', 'Model'].every(
        (header) => cell(101, header, 'lookup-item') === '—',
      ),
      'Trường trống phải hiện gạch ngang',
    );
    expectSafe(
      cell(101, 'Bảo hành', 'lookup-item') === '—',
      'Trống cả hai đầu bảo hành thì chỉ một gạch ngang',
    );
    expectSafe(
      cell(101, 'Mức SLA', 'lookup-item') === 'Chưa có mức SLA',
      'Thiếu mức SLA phải có nhãn riêng',
    );
  });

  it('12-L1: bảo hành trống một đầu thì đầu đó hiện gạch ngang', async () => {
    mockEquipmentApi({ lookup: found(makeLookupItem({ warranty_end: null })) });
    renderLookup();
    lookUp('00101');
    await waitForLookup('TIM_THAY');
    expectSafe(
      cell(101, 'Bảo hành', 'lookup-item') === '05/12/2025 – —',
      'Đầu có ngày phải còn, đầu trống là gạch ngang',
    );
  });

  it('12-L2: mã gửi nguyên khoảng trắng biên và số 0 ở đầu, là chuỗi, loại mã mặc định là S/N', async () => {
    const { gets } = mockEquipmentApi();
    renderLookup();
    lookUp('  00123 ');
    await waitForSafe(() => gets(PATH).length === 1, 'Phải gửi GET tra mã');
    expectSafe(
      queryIs(gets(PATH)[0]?.query, { no_type: 1, code: '  00123 ' }),
      'Phải gửi đúng chuỗi đã gõ',
    );
  });

  it('12-L2: chọn Terminal No. thì gửi loại mã 2', async () => {
    const { gets } = mockEquipmentApi();
    renderLookup();
    chooseNoType('Terminal No.');
    lookUp('00123');
    await waitForSafe(() => gets(PATH).length === 1, 'Phải gửi GET tra mã');
    expectSafe(
      queryIs(gets(PATH)[0]?.query, { no_type: 2, code: '00123' }),
      'Phải gửi loại mã Terminal No.',
    );
  });

  it('12-L3: không truyền onOpen thì không có nút mở', async () => {
    mockEquipmentApi({ lookup: found(MACHINE_A) });
    renderLookup();
    lookUp('00101');
    await waitForLookup('TIM_THAY');
    expectSafe(buttons('Mở chi tiết máy SN-0101').length === 0, 'Không được có nút mở chi tiết');
    expectSafe(!pageShows('Thao tác'), 'Không được có cột thao tác');
  });

  it('12-L3: có onOpen thì nút mở gọi đúng máy, nhãn theo vi và en', async () => {
    const { gets } = mockEquipmentApi({ lookup: { result: 'NHIEU_KET_QUA', items: twoMachines } });
    const onOpen = vi.fn<(equipmentId: number) => void>();
    renderLookup(onOpen);
    lookUpTerminal('00101');
    await waitForLookup('NHIEU_KET_QUA');
    expectSafe(gets(PATH)[0]?.query['no_type'] === 2, 'Phải tra theo Terminal No.');
    expectSafe(buttons('Mở chi tiết máy SN-0202').length === 1, 'Phải có nút mở từng máy');
    fireEvent.click(buttons('Mở chi tiết máy SN-0202')[0]!);
    expectSafe(
      onOpen.mock.calls.length === 1 && onOpen.mock.calls[0]?.[0] === 202,
      'Phải mở đúng máy đã bấm, đúng một lần',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      buttons('Open details of machine SN-0202').length === 1,
      'Nhãn nút mở phải theo tiếng Anh',
    );
  });

  it.each([
    [50, true],
    [49, false],
  ] as const)('12-L4: %i máy cùng mã thì câu giới hạn hiện: %s', async (count, isShown) => {
    const { gets } = mockEquipmentApi({
      lookup: {
        result: 'NHIEU_KET_QUA',
        items: range(1, count).map((id) =>
          makeLookupItem({ equipment_id: id, serial_no: `SN-${id}` }),
        ),
      },
    });
    renderLookup();
    lookUpTerminal('00101');
    await waitForLookup('NHIEU_KET_QUA');
    expectSafe(gets(PATH)[0]?.query['no_type'] === 2, 'Phải tra theo Terminal No.');
    expectSafe(lookupIds().length === count, 'Phải hiện đủ máy máy chủ trả');
    expectSafe(
      pageShows('Chỉ hiện tối đa 50 máy.') === isShown,
      'Câu giới hạn chỉ hiện khi đủ 50 máy',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      pageShows('Showing at most 50 machines.') === isShown,
      'Câu giới hạn tiếng Anh chỉ hiện khi đủ 50 máy',
    );
  });

  it('12-L5: API trả 400 thì lỗi gắn vào ô mã, không có khối lỗi chung, theo vi và en', async () => {
    mockAnswers(fail(400));
    renderLookup();
    lookUp('00101');
    await waitForSafe(
      () => control('Mã thiết bị').getAttribute('aria-invalid') === 'true' || hasErrorState(),
      'Phải báo lỗi',
    );
    expectSafe(!hasErrorState(), 'Không được hiện khối lỗi chung');
    expectSafe(
      describedBy('Mã thiết bị').includes('Mã không hợp lệ hoặc quá dài.'),
      'Lỗi phải gắn vào ô mã',
    );
    await act(() => i18n.changeLanguage('en'));
    expectSafe(
      describedBy('Equipment code').includes('The code is invalid or too long.'),
      'Lỗi ở ô mã phải theo tiếng Anh',
    );
  });

  it('12-L5: sửa mã thì lỗi 400 ở ô mã mất', async () => {
    mockAnswers(fail(400));
    renderLookup();
    lookUp('00101');
    const hasFieldError = () => describedBy('Mã thiết bị').includes('Mã không hợp lệ');
    await waitForSafe(hasFieldError, 'Phải báo lỗi ở ô mã');
    typeText('Mã thiết bị', '00102');
    await settle();
    expectSafe(!hasFieldError(), 'Sửa mã thì lỗi phải mất');
  });

  it('12-L5: lỗi 500 hiện khối lỗi, không gắn vào ô mã, thử lại gửi đúng một GET', async () => {
    const { count } = mockAnswers(fail(500), () => found(MACHINE_A));
    renderLookup();
    lookUp('00101');
    await waitForSafe(hasErrorState, 'Phải hiện khối lỗi');
    expectSafe(
      control('Mã thiết bị').getAttribute('aria-invalid') !== 'true',
      'Lỗi máy chủ không phải lỗi của ô mã',
    );
    expectSafe(!pageShows('CANARY_CUSTOMER_RAW'), 'Không được hiện câu của máy chủ');
    fireEvent.click(buttons('Thử lại')[0]!);
    await waitForLookup('TIM_THAY');
    expectSafe(count() === 2, 'Thử lại chỉ được gửi một GET');
  });

  it('12-L6: [Hồi quy] Enter ở ô mã chỉ gửi GET tra mã, không đọc lại danh sách', async () => {
    const { gets } = mockEquipmentApi({ lookup: found(MACHINE_A) });
    renderEquipment();
    await waitForRows([101]);
    typeText('Số S/N', '00099');
    lookUp('00101');
    await waitForLookup('TIM_THAY');
    await settle();
    expectSafe(gets(PATH).length === 1, 'Phải gửi đúng một GET tra mã');
    expectSafe(
      gets('/equipment').length === 1 && queryIs(gets('/equipment')[0]?.query, FIRST_PAGE),
      'Không được đọc lại danh sách',
    );
  });

  describe('bất đồng bộ', () => {
    it.each([
      ['sửa mã', () => typeText('Mã thiết bị', '00202')],
      ['đổi loại mã', () => chooseNoType('Terminal No.')],
    ] as const)('12-S6a: %s mà chưa tra thì kết quả cũ mất', async (_label, change) => {
      const { count } = mockAnswers(() => found(MACHINE_A));
      renderLookup();
      lookUp('00101');
      await waitForLookup('TIM_THAY');
      change();
      await settle();
      expectSafe(lookupResult() === null, 'Kết quả của mã cũ phải mất');
      expectSafe(count() === 1, 'Chưa bấm Tra thì không được gửi GET');
    });

    it('12-S6b: [Hồi quy] mã A về sau mã B thì chỉ hiện kết quả của B', async () => {
      const heldA = createDeferred<EquipmentLookupResponse>();
      const heldB = createDeferred<EquipmentLookupResponse>();
      const { count } = mockAnswers(
        () => heldA.promise,
        () => heldB.promise,
      );
      renderLookup();
      lookUp('00101');
      await waitForSafe(() => count() === 1, 'GET của mã A phải đang chờ');
      lookUp('00202');
      await waitForSafe(() => count() === 2, 'GET của mã B phải đang chờ');
      heldB.resolve(found(MACHINE_B));
      await waitForLookup('TIM_THAY');
      heldA.resolve(found(MACHINE_A));
      await settle();
      expectExactIdSet(lookupIds(), [202], 'Máy của mã B');
    });

    it('12-S7a: tra lại đúng mã vừa có kết quả thì gửi thêm đúng một GET', async () => {
      const { count } = mockAnswers(
        () => found(MACHINE_A),
        () => ({ result: 'KHONG_CON_SU_DUNG', items: [MACHINE_A] }),
      );
      renderLookup();
      lookUp('00101');
      await waitForLookup('TIM_THAY');
      submitLookup();
      await settle();
      expectSafe(count() === 2, 'Tra lại phải gửi thêm đúng một GET');
      await waitForLookup('KHONG_CON_SU_DUNG');
    });

    it('12-S7b: đang tra lại thì hiện "Đang tra", không hiện kết quả cũ, theo vi và en', async () => {
      const held = createDeferred<EquipmentLookupResponse>();
      const { count } = mockAnswers(
        () => found(MACHINE_A),
        () => held.promise,
      );
      renderLookup();
      lookUp('00101');
      await waitForLookup('TIM_THAY');
      submitLookup();
      await waitForSafe(() => count() === 2, 'GET thứ hai phải đang chờ');
      await settle();
      expectSafe(lookupResult() === null, 'Không được hiện kết quả cũ');
      expectSafe(pageShows('Đang tra...'), 'Phải báo đang tra');
      expectSafe(buttons('Tra mã')[0]?.disabled === true, 'Nút Tra mã phải khóa');
      await act(() => i18n.changeLanguage('en'));
      expectSafe(pageShows('Looking up...'), 'Phải báo đang tra bằng tiếng Anh');
      held.resolve(found(MACHINE_A));
      await waitForLookup('TIM_THAY');
    });

    it('12-S7b: mất mạng khi tra lại thì cũng không hiện kết quả cũ', async () => {
      const { count } = mockAnswers(() => found(MACHINE_A));
      renderLookup();
      lookUp('00101');
      await waitForLookup('TIM_THAY');
      act(() => onlineManager.setOnline(false));
      submitLookup();
      await settle();
      expectSafe(count() === 1, 'Mất mạng thì GET phải tạm dừng');
      expectSafe(lookupResult() === null, 'Không được hiện kết quả cũ');
      expectSafe(pageShows('Đang tra...'), 'Phải báo đang tra');
    });

    describe.each([403, 404])('tra lại bị từ chối %i', (status) => {
      /**
       * Đã có kết quả của mã A, tra lại thì bị từ chối. Mặc định GET thứ ba đứng chờ mãi, để GET tự
       * phát (nếu có) đếm được.
       */
      async function renderDenied(
        next: () => unknown = () => createDeferred<EquipmentLookupResponse>().promise,
      ) {
        const api = mockAnswers(() => found(MACHINE_A), fail(status), next);
        const view = renderLookup();
        lookUp('00101');
        await waitForLookup('TIM_THAY');
        view.queryClient.setQueryData(keyOf('00202'), OTHER_ANSWER);
        submitLookup();
        await waitForSafe(hasErrorState, 'Phải báo bị từ chối');
        return { ...api, ...view };
      }
      /** Kết quả của mã khác còn trong cache, phải còn nguyên khi mã đang tra bị từ chối. */
      const OTHER_ANSWER = found(MACHINE_B);

      it('12-S8: kết quả mất và cache của đúng mã đó bị xóa', async () => {
        const { queryClient } = await renderDenied();
        await settle();
        expectSafe(lookupResult() === null, 'Kết quả cũ phải mất');
        expectSafe(
          queryClient.getQueryData(keyOf('00101')) === undefined,
          'Cache của mã bị từ chối phải bị xóa',
        );
      });

      it('12-S8: cache của mã khác còn nguyên', async () => {
        const { queryClient } = await renderDenied();
        await settle();
        expectSafe(
          queryClient.getQueryData(keyOf('00202')) === OTHER_ANSWER,
          'Cache của mã khác không được bị xóa theo',
        );
      });

      it('12-S8: không tự gửi lại GET', async () => {
        const { count } = await renderDenied();
        await settle();
        expectSafe(count() === 2, 'Bị từ chối thì không được tự gửi lại');
      });

      it.each(['Tra mã', 'Thử lại'])('12-S8: bấm "%s" thì gửi thêm đúng một GET', async (name) => {
        const { count } = await renderDenied(() => found(MACHINE_B));
        await settle();
        const before = count();
        fireEvent.click(buttons(name)[0]!);
        await settle();
        expectSafe(count() === before + 1, 'Phải gửi thêm đúng một GET');
        await waitForLookup('TIM_THAY');
        expectExactIdSet(lookupIds(), [202], 'Máy của lần đọc mới');
      });

      it('12-S8: [Ca thêm] thử lại đang chờ rồi lỗi 500 thì kết quả cũ không hiện lại', async () => {
        const held = createDeferred<EquipmentLookupResponse>();
        const { count } = await renderDenied(() => held.promise);
        fireEvent.click(buttons('Thử lại')[0]!);
        await waitForSafe(() => count() === 3, 'GET thử lại phải đang chờ');
        await settle();
        expectSafe(lookupIds().length === 0, 'Đang thử lại thì không được hiện kết quả cũ');
        held.reject(apiError(500, 'INTERNAL_ERROR'));
        await waitForSafe(hasErrorState, 'Phải báo lỗi của lần thử lại');
        expectSafe(lookupIds().length === 0, 'Thử lại lỗi thì không được hiện kết quả cũ');
      });
    });

    it('12-S8b: bị từ chối rồi gõ lại đúng mã đó và tra thì gửi thêm đúng một GET', async () => {
      const { count } = mockAnswers(fail(403), () => found(MACHINE_A));
      renderLookup();
      lookUp('00101');
      await waitForSafe(hasErrorState, 'Phải báo bị từ chối');
      typeText('Mã thiết bị', '0010');
      expectSafe(!hasErrorState(), 'Sửa mã thì lỗi phải mất');
      lookUp('00101');
      await settle();
      expectSafe(count() === 2, 'Phải gửi thêm đúng một GET');
      await waitForLookup('TIM_THAY');
      expectSafe(!hasErrorState(), 'Lỗi cũ không được hiện lại');
    });

    it('12-S9: đang tra lại mà gửi thêm lần nữa thì không có GET thứ ba', async () => {
      const held = createDeferred<EquipmentLookupResponse>();
      const { count } = mockAnswers(
        () => found(MACHINE_A),
        () => held.promise,
      );
      renderLookup();
      lookUp('00101');
      await waitForLookup('TIM_THAY');
      submitLookup();
      await waitForSafe(() => count() === 2, 'GET thứ hai phải đang chờ');
      await settle();
      submitLookup();
      await settle();
      expectSafe(count() === 2, 'Đang tra thì không được gửi thêm GET');
      held.resolve(found(MACHINE_A));
      await waitForLookup('TIM_THAY');
    });

    it('12-S9: hai lần gửi liền nhau, màn chưa kịp dựng lại, cũng chỉ một GET', async () => {
      const { count } = mockAnswers(() => found(MACHINE_A));
      renderLookup();
      lookUp('00101');
      await waitForLookup('TIM_THAY');
      act(() => {
        submitLookup();
        submitLookup();
      });
      await settle();
      expectSafe(count() === 2, 'Hai lần gửi liền nhau chỉ được thêm một GET');
    });
  });
});
