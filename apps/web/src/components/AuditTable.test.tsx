import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import type { AuditLogDto, Page } from '@vpm/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { vpmTheme } from '../theme/theme';
import { AUDIT_COLUMNS, AuditTable } from './AuditTable';

afterEach(async () => {
  vi.restoreAllMocks();
  await i18n.changeLanguage('vi');
});

function mockDesktopMatchMedia(isDesktop: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({
    matches: isDesktop,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));
}

function samplePage(): Page<AuditLogDto> {
  return {
    total: 75,
    items: [
      {
        id: 201,
        entity: 'user',
        entity_id: '15',
        field: 'username',
        old_value: '***',
        new_value: '<b>unsafe</b>',
        user_id: 7,
        at: '2026-12-18T17:30:00.000Z', // 2026-12-19 00:30 +07:00
        source: 'WEB',
      },
      {
        id: 200,
        entity: 'future_custom_entity',
        entity_id: '99',
        field: null,
        old_value: null,
        new_value: null,
        user_id: null,
        at: '2026-12-19T08:15:00+07:00',
        source: 'EMAIL',
      },
    ],
  };
}

describe('AuditTable', () => {
  it('exports AUDIT_COLUMNS in the exact specified order', () => {
    expect(AUDIT_COLUMNS).toEqual([
      'at',
      'user_id',
      'source',
      'entity',
      'entity_id',
      'field',
      'old_value',
      'new_value',
    ]);
  });

  it('renders passed data without issuing any fetch, shows null as dash, keeps *** intact, renders <b> as plain text, and formats +07:00', () => {
    mockDesktopMatchMedia(true);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const onPageChange = vi.fn();

    const { container } = render(
      <MantineProvider theme={vpmTheme}>
        <AuditTable
          data={samplePage()}
          page={1}
          pageSize={50}
          onPageChange={onPageChange}
          columns={AUDIT_COLUMNS}
        />
      </MantineProvider>,
    );

    expect(fetchSpy).not.toHaveBeenCalled();

    // +07:00 formatting across UTC midnight
    expect(screen.getByText('19/12/2026 00:30')).toBeTruthy();
    expect(screen.getByText('19/12/2026 08:15')).toBeTruthy();

    // user_id as #<id> vs null -> "—"
    expect(screen.getByText('#7')).toBeTruthy();

    // *** kept literally; null rendered as "—"
    expect(screen.getByText('***')).toBeTruthy();
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(4);

    // <b>unsafe</b> rendered as plain text, NOT as an HTML <b> element
    expect(screen.getByText('<b>unsafe</b>')).toBeTruthy();
    expect(container.querySelector('b')).toBeNull();

    // Unknown entity rendered raw without error
    expect(screen.getByText('future_custom_entity')).toBeTruthy();

    // Server total shown (75) and pagination triggers onPageChange(2)
    expect(screen.getByTestId('audit-table-total').textContent).toContain('75');
    fireEvent.click(screen.getByRole('button', { name: /2/ }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('renders only selected columns and updates labels when switching vi <-> en', async () => {
    mockDesktopMatchMedia(true);
    render(
      <MantineProvider theme={vpmTheme}>
        <AuditTable
          data={samplePage()}
          page={1}
          pageSize={50}
          onPageChange={vi.fn()}
          columns={['at', 'source', 'entity']}
        />
      </MantineProvider>,
    );

    const headersVi = screen.getAllByRole('columnheader').map((el) => el.textContent);
    expect(headersVi).toEqual(['Thời điểm', 'Nguồn', 'Thực thể']);
    expect(screen.getByText('Web')).toBeTruthy();
    expect(screen.getByText('Email')).toBeTruthy();
    expect(screen.getByText('Người dùng')).toBeTruthy();

    await i18n.changeLanguage('en');

    const headersEn = screen.getAllByRole('columnheader').map((el) => el.textContent);
    expect(headersEn).toEqual(['Timestamp', 'Source', 'Entity']);
    expect(screen.getByText('User')).toBeTruthy();
  });

  it('renders EmptyState with optional onClear callback when items is empty and mobile cards below 48em (Review #13)', () => {
    mockDesktopMatchMedia(false);
    const onClear = vi.fn();
    const { rerender } = render(
      <MantineProvider theme={vpmTheme}>
        <AuditTable
          data={{ total: 0, items: [] }}
          page={1}
          pageSize={50}
          onPageChange={vi.fn()}
          columns={AUDIT_COLUMNS}
          onClear={onClear}
        />
      </MantineProvider>,
    );

    expect(screen.getByText(/Chưa có nhật ký/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    expect(onClear).toHaveBeenCalledTimes(1);

    rerender(
      <MantineProvider theme={vpmTheme}>
        <AuditTable
          data={samplePage()}
          page={1}
          pageSize={50}
          onPageChange={vi.fn()}
          columns={['at', 'old_value', 'new_value']}
        />
      </MantineProvider>,
    );

    expect(screen.getAllByTestId('audit-log-card')).toHaveLength(2);
    expect(screen.getByText('<b>unsafe</b>')).toBeTruthy();
  });
});
