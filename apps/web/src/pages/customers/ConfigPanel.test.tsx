import { act, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../e2e/helpers-core';
import {
  block,
  blockShows,
  box,
  CONFIG_PATH,
  configButton,
  configErrorOf,
  DISCARD,
  event,
  expectConfigBody,
  hasBox,
  inBlock,
  inputOf,
  mousePress,
  press,
  renderLoadedConfig,
  SAVE,
  SAVED_TEXT,
  typeIn,
  valuesOf,
} from '../../../test/helpers/customer-config';
import {
  apiError,
  choose,
  DEFAULT_CONFIG,
  ID_CANARY,
  makeConfig,
  NOT_HANDLED,
  pageShows,
  RAW_CANARY,
  settle,
  setupCustomerTests,
} from '../../../test/helpers/customers';
import { waitForSafe } from '../../../test/helpers/safe-dom';
import i18n from '../../i18n';

const DEFAULT_BADGE = 'Đang dùng mặc định, chưa lưu';
const EVENT_LABELS = [
  ['NEW', 'Tạo mới'],
  ['ASSIGN', 'Điều phối'],
  ['PAUSE', 'Tạm dừng'],
  ['ARRIVED', 'Đến nơi'],
  ['SOLVING', 'Bắt đầu sửa'],
  ['SOLVED', 'Đã giải quyết'],
  ['APPROVAL', 'Chờ duyệt'],
] as const;
const INVALID_VI = 'Dữ liệu nhập chưa hợp lệ. Vui lòng kiểm tra lại.';
const INVALID_EN = 'The submitted data is invalid. Please review and try again.';

describe('ConfigPanel', () => {
  setupCustomerTests();

  const saved = () => waitForSafe(() => pageShows(SAVED_TEXT), 'Phải báo đã lưu');

  it('10-7.1: cấu hình chưa lưu có nhãn mặc định, lưu ngay được dù chưa đổi ô nào', async () => {
    const { writes } = await renderLoadedConfig({ configs: {} });
    expectSafe(blockShows(DEFAULT_BADGE), 'Phải có nhãn mặc định');
    expect([configButton(SAVE).disabled, configButton(DISCARD).disabled]).toEqual([false, true]);
    press(SAVE);
    await saved();
    expect(writes().length).toBe(1);
    expectSafe(writes()[0]!.path === CONFIG_PATH, 'Phải gửi đúng khách hàng');
    expectConfigBody(
      writes()[0]!.body,
      inputOf(DEFAULT_CONFIG, null),
      'PUT phải đủ bộ mặc định, base_version là null',
    );
    await waitForSafe(() => !blockShows(DEFAULT_BADGE), 'Lưu xong phải hết nhãn mặc định');
  });

  it('10-7.2: đã lưu thì không có nhãn mặc định, có câu nói rõ không gửi thư', async () => {
    await renderLoadedConfig();
    expectSafe(
      !blockShows(DEFAULT_BADGE) && blockShows('Màn này chỉ lưu cấu hình, không gửi thư.'),
      'Phải nói rõ màn chỉ lưu cấu hình',
    );
  });

  it('10-7.3: bảy sự kiện hiện đúng thứ tự và đúng trạng thái', async () => {
    await renderLoadedConfig();
    const boxes = inBlock().getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((item) => item.labels?.[0]?.textContent)).toEqual(
      EVENT_LABELS.map(([, label]) => label),
    );
    expect(boxes.map((item) => item.checked)).toEqual([
      true,
      false,
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it.each(EVENT_LABELS)('10-7.4: đổi riêng sự kiện %s thì chỉ khóa đó đổi', async (code, label) => {
    const { writes } = await renderLoadedConfig();
    const before = makeConfig();
    const { events } = before.bank_notify_config;
    fireEvent.click(event(label));
    press(SAVE);
    await saved();
    expectConfigBody(
      writes()[0]?.body,
      inputOf(
        {
          ...before,
          bank_notify_config: {
            ...before.bank_notify_config,
            events: { ...events, [code]: !events[code] },
          },
        },
        1,
      ),
      'Chỉ một sự kiện được đổi',
    );
  });

  it.each([
    {
      list: 'to',
      row: 'Địa chỉ nhận',
      add: 'Thêm địa chỉ nhận',
      remove: 'Xóa địa chỉ nhận 2',
      label: /^Địa chỉ nhận/,
      rows: ['nhan.1@example.com', 'nhan.3@example.com', 'moi@example.com'],
    },
    {
      list: 'cc',
      row: 'Địa chỉ đồng gửi',
      add: 'Thêm địa chỉ đồng gửi',
      remove: 'Xóa địa chỉ đồng gửi 2',
      label: /^Địa chỉ đồng gửi/,
      rows: ['gui.1@example.com', 'gui.3@example.com', 'moi@example.com'],
    },
  ] as const)(
    '10-7.5: danh sách $list xóa dòng giữa, thêm dòng cuối, giữ đúng thứ tự, phần khác giữ nguyên',
    async ({ list, row, add, remove, label, rows }) => {
      const base = makeConfig({
        bank_notify_config: {
          ...makeConfig().bank_notify_config,
          cc: ['gui.1@example.com', 'gui.2@example.com', 'gui.3@example.com'],
        },
      });
      const { writes } = await renderLoadedConfig({ configs: { 20: base } });
      press(remove);
      press(add);
      typeIn(`${row} 3`, '  moi@example.com ');
      press(SAVE);
      await saved();
      expectConfigBody(
        writes()[0]?.body,
        inputOf(
          { ...base, bank_notify_config: { ...base.bank_notify_config, [list]: [...rows] } },
          1,
        ),
        'Chỉ danh sách vừa sửa được đổi, đúng thứ tự',
      );
      await waitForSafe(
        () => valuesOf(label).join() === rows.join() && !configButton(add).disabled,
        'Tải lại phải đúng giá trị và thứ tự',
      );
    },
  );

  it('10-7.6: thêm hai kiểu quy tắc, xóa quy tắc giữa, giữ đúng thứ tự', async () => {
    const { writes } = await renderLoadedConfig();
    press('Xóa quy tắc 2');
    press('Thêm quy tắc');
    typeIn('Mẫu của quy tắc 3', ' Quy tắc D ');
    press('Thêm quy tắc');
    choose(block(), 'Kiểu so khớp của quy tắc 4', 'Có chứa');
    typeIn('Mẫu của quy tắc 4', 'Quy tắc E');
    press(SAVE);
    await saved();
    expectConfigBody(
      writes()[0]?.body,
      inputOf(
        makeConfig({
          d10_review_rules: [
            { match: 'prefix', pattern: 'Quy tắc A' },
            { match: 'prefix', pattern: 'Quy tắc C' },
            { match: 'prefix', pattern: 'Quy tắc D' },
            { match: 'contains', pattern: 'Quy tắc E' },
          ],
        }),
        1,
      ),
      'Quy tắc phải đúng kiểu, mẫu và thứ tự',
    );
  });

  it('10-7.7: xóa hết địa chỉ và quy tắc thì có câu báo trống và lưu được', async () => {
    const { writes } = await renderLoadedConfig();
    for (const name of [
      'Xóa địa chỉ nhận 3',
      'Xóa địa chỉ nhận 2',
      'Xóa địa chỉ nhận 1',
      'Xóa địa chỉ đồng gửi 1',
      'Xóa quy tắc 3',
      'Xóa quy tắc 2',
      'Xóa quy tắc 1',
    ]) {
      press(name);
    }
    expect(
      ['Chưa có địa chỉ nhận nào.', 'Chưa có địa chỉ đồng gửi nào.', 'Chưa có quy tắc nào.'].filter(
        (text) => !blockShows(text),
      ),
    ).toEqual([]);
    press(SAVE);
    await saved();
    const base = makeConfig();
    expectConfigBody(
      writes()[0]?.body,
      inputOf(
        {
          ...base,
          bank_notify_config: { ...base.bank_notify_config, to: [], cc: [] },
          d10_review_rules: [],
        },
        1,
      ),
      'Danh sách trống phải gửi mảng rỗng',
    );
  });

  it('10-7.8: dòng trống, địa chỉ sai và mẫu trống báo tại đúng dòng, 0 lệnh ghi', async () => {
    const { writes } = await renderLoadedConfig();
    press('Thêm địa chỉ nhận');
    typeIn('Địa chỉ đồng gửi 1', 'sai-dinh-dang');
    typeIn('Mẫu của quy tắc 2', '  ');
    press(SAVE);
    expect(configErrorOf(box('Địa chỉ nhận 4'))).toBe('Vui lòng nhập trường này.');
    expect(configErrorOf(box('Địa chỉ đồng gửi 1'))).toBe('Email không đúng định dạng.');
    expect(configErrorOf(box('Mẫu của quy tắc 2'))).toBe('Vui lòng nhập trường này.');
    expect(configErrorOf(box('Địa chỉ nhận 1'))).toBe('');
    // Client cũng chặn thân sai schema, nên phải thấy khối không hề thử gửi.
    await settle();
    expect([writes().length, inBlock().queryAllByRole('alert').length]).toEqual([0, 0]);
  });

  it('10-7.9: 21 địa chỉ thì báo dưới danh sách, 0 lệnh ghi, xóa một dòng thì lưu được', async () => {
    const base = makeConfig();
    const { writes } = await renderLoadedConfig({
      configs: {
        20: {
          ...base,
          bank_notify_config: {
            ...base.bank_notify_config,
            to: Array.from({ length: 20 }, (_, index) => `nhan.${index}@example.com`),
          },
        },
      },
    });
    press('Thêm địa chỉ nhận');
    typeIn('Địa chỉ nhận 21', 'nhan.20@example.com');
    press(SAVE);
    expectSafe(blockShows('Tối đa 20 địa chỉ trong mỗi danh sách.'), 'Phải báo quá số dòng');
    expect(writes().length).toBe(0);
    press('Xóa địa chỉ nhận 1');
    expectSafe(!blockShows('Tối đa 20 địa chỉ'), 'Xóa dòng thì lỗi của danh sách phải mất');
    press(SAVE);
    await saved();
    expect(writes().length).toBe(1);
  });

  it('10-7.10: nút của khối không gửi biểu mẫu, mỗi nút đều là type=button', async () => {
    await renderLoadedConfig();
    const types = inBlock()
      .getAllByRole<HTMLButtonElement>('button')
      .map((item) => item.type);
    expect([...new Set(types)]).toEqual(['button']);
    expect(block().querySelector('form') === null).toBe(true);
  });

  it('10-7.11: khối hiện đủ chữ tiếng Anh khi đổi ngôn ngữ, nháp giữ nguyên', async () => {
    await renderLoadedConfig({ configs: {} });
    press('Thêm địa chỉ nhận');
    typeIn('Địa chỉ nhận 1', 'nhap@example.com');
    await act(() => i18n.changeLanguage('en'));
    expect(
      [
        'Using defaults, not saved yet',
        'This section only saves the settings. It does not send any email.',
        'Repair started',
      ].filter((text) => !blockShows(text)),
    ).toEqual([]);
    expectSafe(box('Recipient address 1').value === 'nhap@example.com', 'Nháp phải giữ nguyên');
  });

  /** Mỗi danh sách đủ ba dòng. */
  const threeRows = () => {
    const base = makeConfig();
    const cc = ['gui.1@example.com', 'gui.2@example.com', 'gui.3@example.com'];
    return { ...base, bank_notify_config: { ...base.bank_notify_config, cc } };
  };

  it.each([
    ['địa chỉ nhận', 'Địa chỉ nhận', 'Xóa địa chỉ nhận 1', 'nhan.2@example.com'],
    ['địa chỉ đồng gửi', 'Địa chỉ đồng gửi', 'Xóa địa chỉ đồng gửi 1', 'gui.2@example.com'],
    ['quy tắc', 'Mẫu của quy tắc', 'Xóa quy tắc 1', 'Quy tắc B'],
  ] as const)(
    '10-14.1: bấm chuột xóa %s dòng đầu khi con trỏ ở dòng hai thì giữ tiêu điểm và phần tử của dòng hai',
    async (_label, row, remove, value) => {
      await renderLoadedConfig({ configs: { 20: threeRows() } });
      const second = box(`${row} 2`);
      second.focus();
      mousePress(remove);
      expect(document.activeElement === second).toBe(true);
      expect([box(`${row} 1`) === second, hasBox(`${row} 3`)]).toEqual([true, false]);
      expectSafe(second.value === value, 'Dòng hai phải giữ giá trị');
    },
  );

  it('10-14.26: nút xóa dòng vẫn nhận tiêu điểm và xóa được bằng bàn phím', async () => {
    await renderLoadedConfig();
    const remove = configButton('Xóa địa chỉ nhận 1');
    remove.focus();
    expect(document.activeElement === remove).toBe(true);
    // Trình duyệt đổi phím Enter hay phím cách thành click khi nút đang có tiêu điểm.
    expect(fireEvent.keyDown(remove, { key: 'Enter' })).toBe(true);
    fireEvent.click(remove);
    expect(hasBox('Địa chỉ nhận 3')).toBe(false);
    expectSafe(box('Địa chỉ nhận 1').value === 'nhan.2@example.com', 'Phải xóa đúng dòng đầu');
  });

  /** Lỗi ở dòng hai nên sau khi xóa dòng một, chỉ số của lỗi vẫn còn ô. */
  describe.each([
    ['biểu mẫu', 'Email không đúng định dạng.'],
    ['máy chủ', INVALID_VI],
  ] as const)('lỗi do %s báo', (source, text) => {
    it.each([
      ['xóa', 'Xóa địa chỉ nhận 1', 2],
      ['thêm', 'Thêm địa chỉ nhận', 4],
    ] as const)(
      '10-14.2: %s một dòng thì lỗi của mọi dòng trong danh sách đó mất, lỗi danh sách khác còn',
      async (_label, button, rowCount) => {
        const issues = [
          { path: ['bank_notify_config', 'to', 1] },
          { path: ['bank_notify_config', 'cc', 0] },
        ];
        await renderLoadedConfig({
          handler: ({ method, path }) => {
            if (method === 'PUT' && path === CONFIG_PATH) {
              throw apiError(400, 'VALIDATION_FAILED', { issues });
            }
            return NOT_HANDLED;
          },
        });
        const value = source === 'biểu mẫu' ? 'sai-dinh-dang' : 'moi@example.com';
        typeIn('Địa chỉ nhận 2', value);
        typeIn('Địa chỉ đồng gửi 1', value);
        press(SAVE);
        const errorsOf = (label: RegExp) =>
          inBlock().getAllByRole('textbox', { name: label }).map(configErrorOf);
        await waitForSafe(
          () => errorsOf(/^Địa chỉ nhận/)[1] === text && !configButton(SAVE).disabled,
          'Dòng hai phải có lỗi',
        );
        press(button);
        expect(errorsOf(/^Địa chỉ nhận/)).toEqual(Array.from({ length: rowCount }, () => ''));
        expect(errorsOf(/^Địa chỉ đồng gửi/)).toEqual([text]);
      },
    );
  });

  it('10-14.3: sửa một dòng đang lỗi thì chỉ lỗi dòng đó mất', async () => {
    await renderLoadedConfig();
    typeIn('Địa chỉ nhận 1', 'sai-dinh-dang');
    typeIn('Địa chỉ nhận 2', 'sai-dinh-dang');
    press(SAVE);
    typeIn('Địa chỉ nhận 1', 'sai-dinh-dang-2');
    expect([configErrorOf(box('Địa chỉ nhận 1')), configErrorOf(box('Địa chỉ nhận 2'))]).toEqual([
      '',
      'Email không đúng định dạng.',
    ]);
  });

  describe('lỗi máy chủ', () => {
    async function submitWith(error: unknown) {
      const view = await renderLoadedConfig({
        handler: ({ method, path }) => {
          if (method === 'PUT' && path === CONFIG_PATH) throw error;
          return NOT_HANDLED;
        },
      });
      typeIn('Địa chỉ nhận 1', 'nhap@example.com');
      press(SAVE);
      await waitForSafe(
        () => view.writes().length === 1 && !configButton(SAVE).disabled,
        'Lỗi xong phải mở lại nút Lưu',
      );
      expectSafe(box('Địa chỉ nhận 1').value === 'nhap@example.com', 'Phải giữ nguyên nháp');
      expectSafe(
        !pageShows(RAW_CANARY) && !pageShows(String(ID_CANARY)) && !pageShows('Đã lưu'),
        'Không được hiện message, id hay báo đã lưu',
      );
      return view;
    }
    const alertText = () => inBlock().queryByRole('alert')?.textContent ?? '';
    const issues = (...paths: (string | number)[][]) =>
      apiError(400, 'VALIDATION_FAILED', { issues: paths.map((path) => ({ path })) });

    it.each([
      ['địa chỉ nhận', ['bank_notify_config', 'to', 1], 'Địa chỉ nhận 2', 'Recipient address 2'],
      ['địa chỉ đồng gửi', ['bank_notify_config', 'cc', 0], 'Địa chỉ đồng gửi 1', 'Copy address 1'],
      ['mẫu quy tắc', ['d10_review_rules', 2, 'pattern'], 'Mẫu của quy tắc 3', 'Pattern of rule 3'],
    ] as const)(
      '10-E1.10: 400 một ô (%s) thì lỗi ở đúng dòng, theo vi và en',
      async (_label, path, vi, en) => {
        await submitWith(issues([...path]));
        expect([configErrorOf(box(vi)), alertText()]).toEqual([INVALID_VI, '']);
        await act(() => i18n.changeLanguage('en'));
        expect([configErrorOf(box(en)), alertText()]).toEqual([INVALID_EN, '']);
      },
    );

    it('10-E1.11: 400 ở kiểu so khớp thì lỗi ở đúng ô chọn của quy tắc, theo vi và en', async () => {
      await submitWith(issues(['d10_review_rules', 1, 'match']));
      const errorsOf = () => inBlock().getAllByRole('combobox').map(configErrorOf);
      expect(errorsOf()).toEqual(['', INVALID_VI, '']);
      await act(() => i18n.changeLanguage('en'));
      expect(errorsOf()).toEqual(['', INVALID_EN, '']);
    });

    it.each([
      ['to', ['bank_notify_config', 'to'], 'config-list-to'],
      ['cc', ['bank_notify_config', 'cc'], 'config-list-cc'],
      ['quy tắc', ['d10_review_rules'], 'config-list-rules'],
    ] as const)(
      '10-E1.12: 400 cả danh sách %s thì lỗi nằm dưới danh sách đó, theo vi và en',
      async (_label, path, testId) => {
        await submitWith(issues([...path]));
        const listsWith = (text: string) =>
          ['config-list-to', 'config-list-cc', 'config-list-rules'].filter((id) =>
            inBlock().getByTestId(id).textContent?.includes(text),
          );
        expectExactIdSet(listsWith(INVALID_VI), [testId], 'Danh sách có lỗi');
        expect(inBlock().getAllByRole('alert').length).toBe(1);
        await act(() => i18n.changeLanguage('en'));
        expectExactIdSet(listsWith(INVALID_EN), [testId], 'Danh sách có lỗi, tiếng Anh');
        expect([listsWith(INVALID_VI).length, inBlock().getAllByRole('alert').length]).toEqual([
          0, 1,
        ]);
      },
    );

    it('10-E1.13: 400 nhiều ô thì mỗi dòng một lỗi, dòng khác không có, theo vi và en', async () => {
      await submitWith(
        issues(
          ['bank_notify_config', 'to', 0],
          ['bank_notify_config', 'cc', 0],
          ['d10_review_rules', 0, 'pattern'],
        ),
      );
      const errorsOf = (...names: string[]) => names.map((name) => configErrorOf(box(name)));
      expect(
        errorsOf(
          'Địa chỉ nhận 1',
          'Địa chỉ nhận 2',
          'Địa chỉ đồng gửi 1',
          'Mẫu của quy tắc 1',
          'Mẫu của quy tắc 2',
        ),
      ).toEqual([INVALID_VI, '', INVALID_VI, INVALID_VI, '']);
      await act(() => i18n.changeLanguage('en'));
      expect(
        errorsOf(
          'Recipient address 1',
          'Recipient address 2',
          'Copy address 1',
          'Pattern of rule 1',
          'Pattern of rule 2',
        ),
      ).toEqual([INVALID_EN, '', INVALID_EN, INVALID_EN, '']);
    });

    it.each([
      ['403', apiError(403, 'FORBIDDEN'), 'Bạn không có quyền', 'permission'],
      ['404', apiError(404, 'NOT_FOUND', { id: ID_CANARY }), 'Không tìm thấy dữ liệu', 'not found'],
      [
        '429 LOCK_TIMEOUT',
        apiError(429, 'RATE_LIMITED', { reason: 'LOCK_TIMEOUT' }),
        'Hệ thống đang bận',
        'busy',
      ],
    ] as const)(
      '10-E1.14: PUT trả %s thì báo ở thông báo chung, giữ nháp, theo vi và en',
      async (_label, error, vi, en) => {
        const { gets } = await submitWith(error);
        expectSafe(alertText().includes(vi), 'Thông báo chung phải đúng câu tiếng Việt');
        await act(() => i18n.changeLanguage('en'));
        expectSafe(
          alertText().toLowerCase().includes(en) && !alertText().includes(vi),
          'Thông báo chung phải đúng câu tiếng Anh',
        );
        expect(gets(CONFIG_PATH).length > 0).toBe(true);
      },
    );
  });
});
