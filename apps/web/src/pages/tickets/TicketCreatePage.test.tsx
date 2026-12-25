import { MantineProvider } from '@mantine/core';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { EquipmentListItemDto } from '@vpm/shared';
import { http as mswHttp, HttpResponse } from 'msw';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSession } from '../../../test/helpers/session';
import i18next from '../../i18n';
import coordVi from '../../i18n/vi/coord.json';
import { MOCK_ACCOUNTS, toMeDto } from '../../mock/db/accounts';
import { server } from '../../mock/node';
import { vpmTheme } from '../../theme/theme';
import { TicketCreatePage } from './TicketCreatePage';

const mockUseSession = vi.fn();

vi.mock('../../session/useSession', () => ({
  useSession: () => mockUseSession() as unknown,
}));

const FIXED_ISO = '2026-12-14T15:00:00+07:00';

function makeEquipmentDto(
  overrides: Partial<EquipmentListItemDto> & {
    id: number;
    serial_no: string;
    equipment_type: string;
  },
): EquipmentListItemDto {
  return {
    terminal_no: null,
    equipment_line: null,
    model: null,
    manufacturer: null,
    distributor: null,
    customer_id: 1,
    customer: { id: 1, name: 'Ngân hàng A' },
    branch_id: 1,
    branch: { id: 1, name: 'Chi nhánh NHA-MB-01', address: 'Số 10 Đường Mẫu' },
    station_id: 1,
    station: { id: 1, name: 'Trạm Miền Bắc' },
    equipment_status: 'IN_USE',
    service_status: 'IN_SERVICE',
    sla_level_id: 1,
    sla_level: { id: 1, name: 'Service Level A' },
    contract_no: null,
    install_date: null,
    service_date: null,
    relocation_date: null,
    manufacture_date: null,
    ship_date: null,
    warranty_start: null,
    warranty_end: '2027-01-28',
    software_version: null,
    firmware_version: null,
    os: 'WIN10',
    os_version: null,
    note: null,
    has_bios_password: false,
    module_count: 0,
    version: 1,
    created_at: FIXED_ISO,
    updated_at: FIXED_ISO,
    ...overrides,
  };
}

const EQ_PAGE1: EquipmentListItemDto = makeEquipmentDto({
  id: 1,
  serial_no: 'ATM-001',
  terminal_no: '0001',
  equipment_type: 'ATM',
  model: 'VPM-A100',
});

const EQ_PAGE2: EquipmentListItemDto = makeEquipmentDto({
  id: 21,
  serial_no: 'ATM-021',
  terminal_no: '0021',
  equipment_type: 'ATM',
  model: 'VPM-A100',
});

const EQ_ITEM_201: EquipmentListItemDto = makeEquipmentDto({
  id: 201,
  serial_no: 'VTM-201',
  terminal_no: '0201',
  equipment_type: 'VTM',
  model: 'VPM-V200',
  branch_id: 2,
  branch: { id: 2, name: 'Chi nhánh NHA-MB-02', address: 'Số 20 Đường Mẫu' },
  warranty_end: '2028-06-28',
});

const EQ_NULL_FIELDS: EquipmentListItemDto = makeEquipmentDto({
  id: 305,
  serial_no: 'ATM-NULL-305',
  terminal_no: null,
  equipment_type: 'ATM',
  model: null,
  branch_id: null,
  branch: null,
  sla_level_id: null,
  sla_level: null,
  warranty_end: null,
});

function renderCreatePage() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <MantineProvider theme={vpmTheme}>
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/ticket/moi']}>
          <Routes>
            <Route path="/ticket/moi" element={<TicketCreatePage />} />
            <Route path="/ticket/:id" element={<div data-testid="created-detail" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </MantineProvider>,
  );
}

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});

afterAll(() => {
  server.close();
});

beforeEach(() => {
  const coord = MOCK_ACCOUNTS.find((a) => a.user.username === 'dieuphoi.mb')!;
  const session = createFakeSession({ me: toMeDto(coord, 'csrf-test') });
  mockUseSession.mockReturnValue({ ...session.getValue(), roles: ['COORD'] });
  if (i18next.hasResourceBundle('vi', 'demo')) {
    i18next.removeResourceBundle('vi', 'demo');
  }
});

afterEach(() => {
  server.resetHandlers();
});

describe('TicketCreatePage (M2 paginated search, M3 length/400 mapping, M7 no demo rules in prod)', () => {
  it('queries GET /equipment with pagination, serial_no, or terminal_no (keeping leading zeros) to find item #201', async () => {
    const requestedUrls: URL[] = [];
    server.use(
      mswHttp.get('*/api/v1/equipment', ({ request }) => {
        const url = new URL(request.url);
        requestedUrls.push(url);
        const serial = url.searchParams.get('serial_no');
        const terminal = url.searchParams.get('terminal_no');
        const page = Number(url.searchParams.get('page') ?? '1');
        if (serial && serial.includes('VTM-201')) {
          return HttpResponse.json({ total: 1, items: [EQ_ITEM_201] });
        }
        if (terminal === '0201') {
          return HttpResponse.json({ total: 1, items: [EQ_ITEM_201] });
        }
        if (page === 2) {
          return HttpResponse.json({ total: 201, items: [EQ_PAGE2] });
        }
        return HttpResponse.json({ total: 201, items: [EQ_PAGE1] });
      }),
    );

    renderCreatePage();

    const combobox = await screen.findByRole('combobox', { name: 'Thiết bị' });
    // Initial request uses paginated page_size (20, not hardcoded 200)
    expect(requestedUrls[0]?.searchParams.get('page_size')).toBe('20');

    // Pagination button loads page 2 from server
    const nextBtn = screen.getByRole('button', { name: 'Trang sau' });
    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.searchParams.get('page') === '2')).toBe(true);
    });

    // Search by serial_no finds item #201 beyond first 200
    combobox.focus();
    fireEvent.change(combobox, { target: { value: 'VTM-201' } });
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.searchParams.get('serial_no') === 'VTM-201')).toBe(true);
    });
    expect(await screen.findByText(/VTM-201/)).toBeTruthy();

    // Switch lookup mode to Terminal No. and keep leading zero "0201"
    const terminalModeRadio = screen.getByRole('radio', { name: /Terminal/i });
    fireEvent.click(terminalModeRadio);
    combobox.focus();
    fireEvent.change(combobox, { target: { value: '0201' } });
    await waitFor(() => {
      expect(requestedUrls.some((u) => u.searchParams.get('terminal_no') === '0201')).toBe(true);
    });
  });

  it('validates max lengths (200 / 2000) and maps API 400 too_big to length error without claiming field is empty', async () => {
    server.use(
      mswHttp.get('*/api/v1/equipment', () => HttpResponse.json({ total: 1, items: [EQ_PAGE1] })),
      mswHttp.post('*/api/v1/tickets', () =>
        HttpResponse.json(
          {
            code: 'VALIDATION_FAILED',
            message: 'Validation failed',
            details: {
              issues: [
                { path: ['contact_name'], code: 'too_big' },
                { path: ['fault_description'], code: 'too_big' },
              ],
            },
          },
          { status: 400 },
        ),
      ),
    );

    renderCreatePage();
    const combobox = await screen.findByRole('combobox', { name: 'Thiết bị' });
    combobox.focus();
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByText(/ATM-001/));

    const contactInput = screen.getByRole('textbox', { name: 'Người liên hệ' });
    const faultInput = screen.getByRole('textbox', { name: 'Mô tả lỗi' });

    // Client-side max length checks (201 / 2001 chars)
    const longContact = 'A'.repeat(201);
    const longFault = 'B'.repeat(2001);
    fireEvent.change(contactInput, { target: { value: longContact } });
    fireEvent.change(faultInput, { target: { value: longFault } });

    const contactErr = await screen.findByText(/200/);
    expect(contactErr.textContent).not.toContain('Vui lòng nhập');
    const faultErr = await screen.findByText(/2\.000|2000/);
    expect(faultErr.textContent).not.toContain('Vui lòng nhập');
    expect((contactInput as HTMLInputElement).value).toBe(longContact);
    expect((faultInput as HTMLTextAreaElement).value).toBe(longFault);

    // Server-side 400 too_big mapping also shows length error and preserves text
    fireEvent.change(contactInput, { target: { value: 'Cán bộ chi nhánh' } });
    fireEvent.change(faultInput, { target: { value: 'Mô tả lỗi hợp lệ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ticket' }));

    expect(await screen.findByText(/tối đa 200 ký tự/i)).toBeTruthy();
    expect(await screen.findByText(/tối đa 2\.000 ký tự/i)).toBeTruthy();
    expect((contactInput as HTMLInputElement).value).toBe('Cán bộ chi nhánh');
    expect((faultInput as HTMLTextAreaElement).value).toBe('Mô tả lỗi hợp lệ');
  });

  it('does not enforce demo masked-phone or example.com email constraints in production mode and maps API 400 per field', async () => {
    // Production coord.json must not contain demo strings
    const serializedCoord = JSON.stringify(coordVi);
    expect(serializedCoord).not.toContain('09xx');
    expect(serializedCoord).not.toContain('example.com');

    let submittedBody: unknown = null;
    server.use(
      mswHttp.get('*/api/v1/equipment', () => HttpResponse.json({ total: 1, items: [EQ_PAGE1] })),
      mswHttp.post('*/api/v1/tickets', async ({ request }) => {
        submittedBody = await request.json();
        return HttpResponse.json(
          {
            code: 'VALIDATION_FAILED',
            message: 'Validation failed',
            details: {
              issues: [{ path: ['contact_phone'], code: 'invalid_format' }],
            },
          },
          { status: 400 },
        );
      }),
    );

    renderCreatePage();
    const combobox = await screen.findByRole('combobox', { name: 'Thiết bị' });
    combobox.focus();
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByText(/ATM-001/));

    const phoneInput = screen.getByRole('textbox', { name: 'Điện thoại liên hệ' });
    // Production mode has no demo namespace -> empty default phone, no "09xx" placeholder
    expect((phoneInput as HTMLInputElement).value).toBe('');
    expect(phoneInput.getAttribute('placeholder') ?? '').not.toContain('09xx');

    // Non-masked synthetic phone (allowed by pre-commit) and non-example.com email reach the API
    fireEvent.change(screen.getByRole('textbox', { name: 'Người liên hệ' }), {
      target: { value: 'Cán bộ A' },
    });
    fireEvent.change(phoneInput, { target: { value: '0900001234' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Mô tả lỗi' }), {
      target: { value: 'Liên hệ support@example.org khi đến nơi' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lưu ticket' }));

    await waitFor(() => {
      expect(submittedBody).not.toBeNull();
    });

    const phoneErr = await screen.findByText(/định dạng/i);
    expect(phoneErr.textContent).not.toContain('09xx');
    expect((phoneInput as HTMLInputElement).value).toBe('0900001234');
  });

  it('R2-Bug2: never allows selecting stale machine A while terminal query for machine B is pending or errored', async () => {
    let bAttempts = 0;
    let releaseDelayedB!: () => void;
    const delayedB = new Promise<void>((resolve) => {
      releaseDelayedB = resolve;
    });

    server.use(
      mswHttp.get('*/api/v1/equipment', async ({ request }) => {
        const url = new URL(request.url);
        const terminal = url.searchParams.get('terminal_no');
        if (terminal === '0201') {
          bAttempts += 1;
          if (bAttempts === 1) {
            await delayedB;
            return HttpResponse.json(
              { code: 'INTERNAL_ERROR', message: 'Temporary error' },
              { status: 500 },
            );
          }
          return HttpResponse.json({ total: 1, items: [EQ_ITEM_201] });
        }
        return HttpResponse.json({ total: 1, items: [EQ_PAGE1] });
      }),
    );

    renderCreatePage();
    const combobox = await screen.findByRole('combobox', { name: 'Thiết bị' });
    combobox.focus();
    fireEvent.click(combobox);
    // Initially machine A is shown
    expect(await screen.findByText(/ATM-001/)).toBeTruthy();

    // Switch to terminal lookup and type machine B's terminal while response is slow
    fireEvent.click(screen.getByRole('radio', { name: /Terminal/i }));
    combobox.focus();
    fireEvent.change(combobox, { target: { value: '0201' } });

    // While pending: machine A must NOT be shown/selectable
    await waitFor(() => {
      expect(screen.queryByText(/ATM-001/)).toBeNull();
    });

    // Finish delayed request with 500 error: machine A must STILL not be selectable
    releaseDelayedB();
    const retryBtn = await screen.findByRole('button', { name: /Thử lại/i });
    expect(screen.queryByText(/ATM-001/)).toBeNull();

    // Retry succeeds -> machine B appears and machine A does not
    fireEvent.click(retryBtn);
    expect(await screen.findByText(/VTM-201/)).toBeTruthy();
    expect(screen.queryByText(/ATM-001/)).toBeNull();
  });

  it('R3: blocks saving A after typing terminal B and tabbing out, then posts only the selected B', async () => {
    const bodies: unknown[] = [];
    server.use(
      mswHttp.get('*/api/v1/equipment', ({ request }) => {
        const terminal = new URL(request.url).searchParams.get('terminal_no');
        return HttpResponse.json({
          total: 1,
          items: [terminal === EQ_PAGE2.terminal_no ? EQ_PAGE2 : EQ_PAGE1],
        });
      }),
      mswHttp.post('*/api/v1/tickets', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: 42, ticket_no: 'VPM-20261214-0042' }, { status: 201 });
      }),
    );

    renderCreatePage();
    const combobox = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Thiết bị' });
    fireEvent.click(screen.getByRole('radio', { name: /Terminal/i }));
    combobox.focus();
    fireEvent.click(await screen.findByText(/ATM-001/));
    expect(combobox.value).toContain(EQ_PAGE1.serial_no);
    const contact = screen.getByRole('textbox', { name: 'Người liên hệ' });
    fireEvent.change(contact, { target: { value: 'Cán bộ A' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Mô tả lỗi' }), {
      target: { value: 'Máy báo lỗi' },
    });

    combobox.focus();
    fireEvent.change(combobox, { target: { value: EQ_PAGE2.terminal_no } });
    await screen.findByText(/ATM-021/);
    fireEvent.keyDown(combobox, { key: 'Tab', code: 'Tab' });
    contact.focus();
    expect(combobox.value).toBe(EQ_PAGE2.terminal_no);
    const save = screen.getByRole('button', { name: 'Lưu ticket' });
    fireEvent.click(save);
    const error = await screen.findByText(coordVi.create.errors.equipment_id);
    expect(error.getAttribute('data-field-error')).toBe('equipment_id');
    expect(bodies).toHaveLength(0);

    combobox.focus();
    fireEvent.click(await screen.findByText(/ATM-021/));
    expect(combobox.value).toContain(EQ_PAGE2.serial_no);
    fireEvent.click(save);
    await screen.findByTestId('created-detail');
    expect(bodies).toEqual([expect.objectContaining({ equipment_id: EQ_PAGE2.id })]);
  });

  it('R2-Bug3: preserves search term on Tab blur and paginates within the same query on Enter', async () => {
    const requestedUrls: URL[] = [];
    server.use(
      mswHttp.get('*/api/v1/equipment', ({ request }) => {
        const url = new URL(request.url);
        requestedUrls.push(url);
        const serial = url.searchParams.get('serial_no');
        const page = Number(url.searchParams.get('page') ?? '1');
        if (serial === 'ATM') {
          return HttpResponse.json({
            total: 25,
            items: page === 2 ? [EQ_PAGE2] : [EQ_PAGE1],
          });
        }
        if (serial === 'VTM') {
          return HttpResponse.json({
            total: 25,
            items: [EQ_ITEM_201],
          });
        }
        return HttpResponse.json({ total: 1, items: [EQ_PAGE1] });
      }),
    );

    renderCreatePage();
    const combobox = await screen.findByRole<HTMLInputElement>('combobox', {
      name: 'Thiết bị',
    });

    // 1. Search "ATM" -> 2 pages -> Tab to "Trang sau" -> Enter
    combobox.focus();
    fireEvent.change(combobox, { target: { value: 'ATM' } });
    const nextBtn = await screen.findByRole('button', { name: 'Trang sau' });

    // Simulate Tab moving focus from combobox to "Trang sau" (triggers combobox blur)
    nextBtn.focus();
    expect(combobox.value).toBe('ATM');

    fireEvent.click(nextBtn);
    await waitFor(() => {
      expect(
        requestedUrls.some(
          (u) => u.searchParams.get('serial_no') === 'ATM' && u.searchParams.get('page') === '2',
        ),
      ).toBe(true);
    });
    expect(combobox.value).toBe('ATM');

    // 2. Select ATM-021, then type new multi-page query "VTM" -> Tab to "Trang sau" -> Enter
    combobox.focus();
    fireEvent.click(await screen.findByText(/ATM-021/));
    combobox.focus();
    fireEvent.change(combobox, { target: { value: 'VTM' } });
    const nextBtn2 = await screen.findByRole('button', { name: 'Trang sau' });

    nextBtn2.focus();
    expect(combobox.value).toBe('VTM');

    fireEvent.click(nextBtn2);
    await waitFor(() => {
      expect(
        requestedUrls.some(
          (u) => u.searchParams.get('serial_no') === 'VTM' && u.searchParams.get('page') === '2',
        ),
      ).toBe(true);
    });
  });

  it('renders and submits equipment with null branch, model, terminal_no, and SLA cleanly', async () => {
    const bodies: unknown[] = [];
    server.use(
      mswHttp.get('*/api/v1/equipment', () =>
        HttpResponse.json({ total: 1, items: [EQ_NULL_FIELDS] }),
      ),
      mswHttp.post('*/api/v1/tickets', async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ id: 55, ticket_no: 'T202612140055' }, { status: 201 });
      }),
    );

    renderCreatePage();
    const combobox = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Thiết bị' });
    combobox.focus();
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByText(/ATM-NULL-305/));

    // Verify each auto-filled field individually by its label inside the auto-filled summary grid
    const summaryGrid = screen.getByTestId('equipment-autofill-summary');
    const readSummaryField = (label: string): string | null => {
      const labelNode = Array.from(summaryGrid.querySelectorAll('p')).find(
        (el) => el.textContent === label,
      );
      return labelNode?.nextElementSibling?.textContent ?? null;
    };
    expect(readSummaryField('Trạm dịch vụ')).toBe('Trạm Miền Bắc');
    expect(readSummaryField('Khách hàng')).toBe('Ngân hàng A');
    expect(readSummaryField('Chi nhánh')).toBe('—');
    expect(readSummaryField('Địa chỉ')).toBe('—');
    expect(readSummaryField('Dòng máy')).toBe('ATM');
    expect(readSummaryField('Model')).toBe('—');
    expect(readSummaryField('Số S/N')).toBe('ATM-NULL-305');
    expect(readSummaryField('Mã Terminal')).toBe('—');
    expect(readSummaryField('Hạn bảo hành')).toBe('—');

    fireEvent.change(screen.getByRole('textbox', { name: 'Người liên hệ' }), {
      target: { value: 'Cán bộ chi nhánh A' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Mô tả lỗi' }), {
      target: { value: 'Máy báo lỗi màn hình' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ticket' }));

    await screen.findByTestId('created-detail');
    expect(bodies).toEqual([expect.objectContaining({ equipment_id: EQ_NULL_FIELDS.id })]);
  });

  it('hides wrapped equipment overlay while combobox is focused or typing and shows it on blur after selection', async () => {
    server.use(
      mswHttp.get('*/api/v1/equipment', () => HttpResponse.json({ total: 1, items: [EQ_PAGE1] })),
    );

    renderCreatePage();
    const combobox = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Thiết bị' });

    // Select equipment while combobox is focused -> overlay MUST stay hidden so input caret/selection align
    act(() => {
      combobox.focus();
    });
    fireEvent.click(combobox);
    fireEvent.click(await screen.findByText(/ATM-001/));
    expect(screen.queryByTestId('selected-equipment-display')).toBeNull();

    // Blur combobox after selecting equipment -> wrapped overlay appears with full option text
    act(() => {
      combobox.blur();
    });
    const overlay = screen.getByTestId('selected-equipment-display');
    expect(overlay.textContent).toBe('ATM-001 · Terminal 0001 · ATM – Chi nhánh NHA-MB-01');

    // Focus combobox again -> overlay hides immediately
    act(() => {
      combobox.focus();
    });
    expect(screen.queryByTestId('selected-equipment-display')).toBeNull();

    // Type a search term and blur without selecting -> overlay remains hidden
    fireEvent.change(combobox, { target: { value: 'ATM' } });
    act(() => {
      combobox.blur();
    });
    expect(screen.queryByTestId('selected-equipment-display')).toBeNull();
  });
});
