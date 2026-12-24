import { describe, it } from 'vitest';
import { expectSafe } from '../../../e2e/helpers-core';
import {
  CATALOG_ITEMS,
  control,
  FIRST_PAGE,
  mockEquipmentApi,
  NOT_HANDLED,
  pick,
  queryIs,
  renderEquipment,
  rowIds,
  settle,
  setupEquipmentTests,
  waitForRows,
} from '../../../test/helpers/equipment';
import { waitForSafe } from '../../../test/helpers/safe-dom';

/** Mã danh mục hợp lệ theo `CATALOG_CODE_RE`, dễ trùng với giá trị nội bộ của lựa chọn "Tất cả". */
const ODD_CODE = '__all__';
const ODD_LABEL = 'Mục Mã Lạ';

describe('EQ-01 EquipmentFilters, danh mục có mã "__all__"', () => {
  setupEquipmentTests();

  const FIELDS = [
    ['Loại máy', 'EQUIPMENT_TYPE', 'equipment_type'],
    ['Dòng máy', 'EQUIPMENT_LINE', 'equipment_line'],
  ] as const;

  async function renderWithOddCode(group: (typeof FIELDS)[number][1]) {
    const api = mockEquipmentApi({
      handler: ({ path }) =>
        path === `/catalog/${group}`
          ? [
              ...CATALOG_ITEMS[group],
              { ...CATALOG_ITEMS[group][0]!, id: 99, code: ODD_CODE, label_vi: ODD_LABEL },
            ]
          : NOT_HANDLED,
    });
    // Mantine ném lỗi khi hai lựa chọn trùng giá trị, cả màn mất theo.
    let isBroken = false;
    try {
      renderEquipment();
      await settle();
      await settle();
    } catch {
      isBroken = true;
    }
    expectSafe(!isBroken && rowIds().join() === '101', 'Màn phải dựng được và hiện danh sách');
    return api;
  }

  it.each(FIELDS)('12-2: ô %s có mã "__all__" thì màn vẫn dựng được', async (label, group) => {
    await renderWithOddCode(group);
    expectSafe(control(label).value === 'Tất cả', 'Chưa lọc thì ô phải hiện "Tất cả"');
  });

  it.each(FIELDS)(
    '12-2: ô %s chọn mã "__all__" thì gửi đúng mã đó',
    async (label, group, field) => {
      const { gets } = await renderWithOddCode(group);
      const before = gets('/equipment').length;
      await pick(label, ODD_LABEL);
      await waitForSafe(() => gets('/equipment').length > before, 'Phải gửi GET mới');
      expectSafe(
        queryIs(gets('/equipment')[before]?.query, { ...FIRST_PAGE, [field]: ODD_CODE }),
        'GET phải lọc theo đúng mã đã chọn',
      );
      expectSafe(control(label).value === ODD_LABEL, 'Ô phải hiện mục đã chọn');
    },
  );

  it.each(FIELDS)(
    '12-2: ô %s đang lọc mã "__all__", chọn "Tất cả" thì bỏ khóa lọc',
    async (label, group, field) => {
      const { gets } = await renderWithOddCode(group);
      await pick(label, ODD_LABEL);
      await waitForSafe(
        () => gets('/equipment').at(-1)?.query[field] === ODD_CODE,
        'Phải đang lọc theo mã đã chọn',
      );
      const before = gets('/equipment').length;
      await pick(label, 'Tất cả');
      await waitForSafe(() => gets('/equipment').length > before, 'Phải gửi GET mới');
      expectSafe(
        queryIs(gets('/equipment')[before]?.query, FIRST_PAGE),
        'GET không được còn khóa lọc',
      );
      await waitForRows([101]);
      expectSafe(control(label).value === 'Tất cả', 'Ô phải về "Tất cả"');
    },
  );
});
