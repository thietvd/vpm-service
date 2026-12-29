import { MantineProvider } from '@mantine/core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ApiRequestError } from '@vpm/api-client';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMediaWidth } from '../../../test/helpers/media';
import i18n from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { AdminAlert } from './AdminAlert';
import { FormModalShell } from './FormModalShell';
import { ListStates } from './ListStates';
import {
  ResponsiveRecords,
  type ResponsiveRecordAction,
  type ResponsiveRecordColumn,
} from './ResponsiveRecords';

function renderWithMantine(ui: ReactNode) {
  return render(<MantineProvider theme={vpmTheme}>{ui}</MantineProvider>);
}

afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

describe('Admin UI components (KC-17)', () => {
  it('KC-17 (AdminAlert): renders danger, warning, and success variants with role attributes', () => {
    renderWithMantine(
      <div>
        <AdminAlert variant="danger">Danger msg</AdminAlert>
        <AdminAlert variant="warning">Warning msg</AdminAlert>
        <AdminAlert variant="success">Success msg</AdminAlert>
      </div>,
    );

    expect(screen.getByText('Danger msg')).toBeTruthy();
    expect(screen.getByText('Warning msg')).toBeTruthy();
    expect(screen.getByText('Success msg')).toBeTruthy();
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('147-A: chữ dài không có dấu cách thì xuống dòng trong khung cảnh báo', () => {
    renderWithMantine(
      <div>
        <AdminAlert variant="danger">khong-nut</AdminAlert>
        <AdminAlert variant="warning" action={<button type="button">nut</button>}>
          co-nut
        </AdminAlert>
      </div>,
    );
    for (const text of ['khong-nut', 'co-nut']) {
      expect(screen.getByText(text).style.overflowWrap).toBe('anywhere');
    }
  });

  it.each([
    [40, 'calc(1.25rem * var(--mantine-scale))'],
    [80, ''],
  ])('147-B: hộp rộng %d em thì dấu × có cỡ biểu tượng "%s"', (width, iconSize) => {
    const media = mockMediaWidth(width);
    try {
      renderWithMantine(
        <FormModalShell
          opened
          title="Hộp"
          isSubmitting={false}
          submitLabel="Lưu"
          cancelLabel="Hủy"
          onClose={vi.fn()}
          onSubmit={vi.fn()}
        >
          <div />
        </FormModalShell>,
      );
      const close = screen.getByRole('button', { name: i18n.t('common:close') });
      expect(close.style.getPropertyValue('--cb-icon-size')).toBe(iconSize);
    } finally {
      media.restore();
    }
  });

  it('KC-17 (FormModalShell): blocks X, Esc, backdrop click, and Cancel while submitting, then allows all 4 paths once idle', () => {
    mockMediaWidth(60);
    const onClose = vi.fn();
    const onSubmit = vi.fn();

    const { rerender } = renderWithMantine(
      <FormModalShell
        opened
        title="Sửa bản ghi"
        isSubmitting
        submitLabel="Lưu lại"
        cancelLabel="Hủy bỏ"
        generalError="Lỗi chung thử nghiệm"
        onClose={onClose}
        onSubmit={onSubmit}
      >
        <input aria-label="Tên" defaultValue="Bản ghi 1" />
      </FormModalShell>,
    );

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Lỗi chung thử nghiệm')).toBeTruthy();

    // Path 1: X close button while submitting
    const closeX = within(dialog).getByRole('button', { name: i18n.t('common:close') });
    fireEvent.click(closeX);
    expect(onClose).toHaveBeenCalledTimes(0);

    // Path 2: Escape key while submitting
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape', code: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(0);

    // Path 3: Overlay backdrop click while submitting
    const overlay = document.querySelector('.mantine-Modal-overlay');
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay!);
    expect(onClose).toHaveBeenCalledTimes(0);

    // Path 4: Cancel button while submitting
    const cancelBtn = within(dialog).getByRole('button', { name: 'Hủy bỏ' });
    fireEvent.click(cancelBtn);
    expect(onClose).toHaveBeenCalledTimes(0);

    // Now finish submitting -> every single close path must fire onClose
    rerender(
      <MantineProvider theme={vpmTheme}>
        <FormModalShell
          opened
          title="Sửa bản ghi"
          isSubmitting={false}
          submitLabel="Lưu lại"
          cancelLabel="Hủy bỏ"
          onClose={onClose}
          onSubmit={onSubmit}
        >
          <input aria-label="Tên" defaultValue="Bản ghi 1" />
        </FormModalShell>
      </MantineProvider>,
    );

    // Path 1: X close button when idle
    fireEvent.click(within(dialog).getByRole('button', { name: i18n.t('common:close') }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Path 2: Escape key when idle
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Path 3: Overlay backdrop click when idle
    const overlayIdle = document.querySelector('.mantine-Modal-overlay');
    expect(overlayIdle).not.toBeNull();
    fireEvent.click(overlayIdle!);
    expect(onClose).toHaveBeenCalledTimes(3);

    // Path 4: Cancel button when idle
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy bỏ' }));
    expect(onClose).toHaveBeenCalledTimes(4);

    // Submit form works when idle
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu lại' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('KC-17 (ResponsiveRecords): renders table at >=48em, stacked cards without hidden columns below 48em, and supports vi/en action labels', async () => {
    interface SampleRow {
      id: number;
      name: string;
      station: string;
      internalNote: string;
    }

    const records: SampleRow[] = [
      { id: 1, name: 'Nhóm miền Bắc', station: 'Trạm Hà Nội', internalNote: 'Ghi chú ẩn 1' },
      { id: 2, name: 'Nhóm miền Nam', station: 'Trạm TP.HCM', internalNote: 'Ghi chú ẩn 2' },
    ];

    const onEdit = vi.fn();

    const makeProps = (lng: 'vi' | 'en') => {
      const columns: ResponsiveRecordColumn<SampleRow>[] = [
        {
          key: 'name',
          header: lng === 'vi' ? 'Tên nhóm' : 'Team name',
          render: (r) => r.name,
          mobile: 'title',
        },
        {
          key: 'station',
          header: lng === 'vi' ? 'Trạm' : 'Station',
          render: (r) => r.station,
          mobile: 'meta',
        },
        {
          key: 'note',
          header: lng === 'vi' ? 'Ghi chú' : 'Note',
          render: (r) => r.internalNote,
          mobile: 'hidden',
        },
      ];
      const actions: ResponsiveRecordAction<SampleRow>[] = [
        {
          key: 'edit',
          label: lng === 'vi' ? 'Sửa' : 'Edit',
          ariaLabel: (r) => (lng === 'vi' ? `Sửa ${r.name}` : `Edit ${r.name}`),
          onClick: onEdit,
        },
      ];
      return {
        records,
        getKey: (r: SampleRow) => r.id,
        columns,
        actions,
        actionsHeader: lng === 'vi' ? 'Thao tác' : 'Actions',
      };
    };

    // Exactly at 48em -> desktop table with hidden column visible, no internal key attribute in DOM
    const media = mockMediaWidth(48);
    const view = renderWithMantine(<ResponsiveRecords {...makeProps('vi')} />);
    expect(document.querySelector('table')).not.toBeNull();
    const tableRows = Array.from(document.querySelectorAll('tbody tr'));
    expect(tableRows).toHaveLength(2);
    for (const row of tableRows) {
      const keyLeakAttrs = Array.from(row.attributes).filter(
        (attr) => attr.name.startsWith('data-') && (attr.value === '1' || attr.value === '2'),
      );
      expect(keyLeakAttrs).toEqual([]);
    }
    expect(document.querySelector('[data-testid]')).toBeNull();
    expect(screen.getByText('Ghi chú ẩn 1')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sửa Nhóm miền Bắc' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa Nhóm miền Bắc' }));
    expect(onEdit).toHaveBeenCalledWith(records[0]);

    // Just below 48em (47.99em) -> mobile cards, hidden column omitted, no internal key attribute in DOM
    act(() => media.setWidth(47.99));
    expect(document.querySelector('table')).toBeNull();
    const mobileCards = Array.from(document.querySelectorAll('.mantine-Card-root'));
    expect(mobileCards).toHaveLength(2);
    for (const card of mobileCards) {
      const keyLeakAttrs = Array.from(card.attributes).filter(
        (attr) => attr.name.startsWith('data-') && (attr.value === '1' || attr.value === '2'),
      );
      expect(keyLeakAttrs).toEqual([]);
    }
    expect(document.querySelector('[data-testid]')).toBeNull();
    expect(screen.getByText('Nhóm miền Bắc')).toBeTruthy();
    expect(screen.getByText('Trạm Hà Nội')).toBeTruthy();
    expect(screen.queryByText('Ghi chú ẩn 1')).toBeNull();
    expect(screen.queryByText('Ghi chú ẩn 2')).toBeNull();

    // Optional getTestId renders data-testid only when explicitly supplied (both mobile & desktop)
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <ResponsiveRecords {...makeProps('vi')} getTestId={(r) => `row-card-${r.id}`} />
      </MantineProvider>,
    );
    expect(screen.getByTestId('row-card-1')).toBeTruthy();
    expect(screen.getByTestId('row-card-2')).toBeTruthy();
    act(() => media.setWidth(48));
    expect(screen.getByTestId('row-card-1')).toBeTruthy();
    expect(screen.getByTestId('row-card-2')).toBeTruthy();
    act(() => media.setWidth(47.99));

    // Switch labels to English -> action aria-label updates
    await i18n.changeLanguage('en');
    view.rerender(
      <MantineProvider theme={vpmTheme}>
        <ResponsiveRecords {...makeProps('en')} />
      </MantineProvider>,
    );
    expect(screen.getByRole('button', { name: 'Edit Nhóm miền Bắc' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sửa Nhóm miền Bắc' })).toBeNull();
  });

  it('#298 (ResponsiveRecords): hidden bỏ nút theo từng dòng, thẻ không còn nút thì không có vạch ngăn', () => {
    interface Row {
      id: number;
      hidden: string[];
    }
    const records: Row[] = [
      { id: 1, hidden: [] },
      { id: 2, hidden: ['edit'] },
      { id: 3, hidden: ['edit', 'lock'] },
    ];
    const action = (key: string): ResponsiveRecordAction<Row> => ({
      key,
      label: key,
      hidden: (row) => row.hidden.includes(key),
      onClick: vi.fn(),
    });
    const media = mockMediaWidth(48);
    renderWithMantine(
      <ResponsiveRecords
        records={records}
        getKey={(row) => row.id}
        getTestId={(row) => `row-${row.id}`}
        columns={[{ key: 'id', header: 'Mã', render: (row) => row.id, mobile: 'title' }]}
        actions={[action('edit'), action('lock')]}
      />,
    );
    const rows = () => records.map((row) => within(screen.getByTestId(`row-${row.id}`)));
    const labels = () =>
      rows().map((row) => row.queryAllByRole('button').map((item) => item.textContent));
    const expected = [['edit', 'lock'], ['lock'], []];

    expect(labels()).toEqual(expected);
    expect(rows().map((row) => row.getAllByRole('cell').length)).toEqual([2, 2, 2]);
    act(() => media.setWidth(47.99));
    expect(labels()).toEqual(expected);
    expect(rows().map((row) => row.queryAllByRole('separator').length)).toEqual([1, 1, 0]);
  });

  it('KC-17 (ListStates): hides stale data on error by default, keeps stale data with AdminAlert only when keepStaleData=true, supports retry and clearFilters', () => {
    const onRetry = vi.fn();
    const onClearFilters = vi.fn();
    const apiErr = new ApiRequestError(500, 'INTERNAL_ERROR', 'Server down');

    // 1. Default keepStaleData (omitted = false): error with existing data must render ZERO stale rows in DOM
    const { rerender } = renderWithMantine(
      <ListStates
        isLoading={false}
        error={apiErr}
        onRetry={onRetry}
        isEmpty={false}
        emptyMessage="Không có bản ghi"
      >
        <div data-testid="stale-row">Dòng dữ liệu cũ</div>
      </ListStates>,
    );

    expect(screen.queryByTestId('stale-row')).toBeNull();
    expect(screen.queryByText('Dòng dữ liệu cũ')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common:retry') }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    // 2. keepStaleData=true: error keeps stale rows alongside AdminAlert + retry button
    rerender(
      <MantineProvider theme={vpmTheme}>
        <ListStates
          isLoading={false}
          error={apiErr}
          onRetry={onRetry}
          isEmpty={false}
          emptyMessage="Không có bản ghi"
          keepStaleData
        >
          <div data-testid="stale-row">Dòng dữ liệu cũ</div>
        </ListStates>
      </MantineProvider>,
    );

    expect(screen.getByTestId('stale-row')).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common:retry') }));
    expect(onRetry).toHaveBeenCalledTimes(2);

    // 3. Empty state with filters -> shows clearFilters button
    rerender(
      <MantineProvider theme={vpmTheme}>
        <ListStates
          isLoading={false}
          error={null}
          onRetry={onRetry}
          isEmpty
          emptyMessage="Không có bản ghi"
          hasFilters
          onClearFilters={onClearFilters}
        >
          <div data-testid="stale-row">Dòng dữ liệu cũ</div>
        </ListStates>
      </MantineProvider>,
    );

    expect(screen.getByText('Không có bản ghi')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common:clearFilters') }));
    expect(onClearFilters).toHaveBeenCalledTimes(1);

    // 4. Loading state
    rerender(
      <MantineProvider theme={vpmTheme}>
        <ListStates
          isLoading
          error={null}
          onRetry={onRetry}
          isEmpty
          emptyMessage="Không có bản ghi"
          loadingRows={3}
        >
          <div data-testid="stale-row">Dòng dữ liệu cũ</div>
        </ListStates>
      </MantineProvider>,
    );

    expect(screen.getAllByTestId('loading-skeleton-row')).toHaveLength(3);
  });
});
