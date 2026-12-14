import { MantineProvider } from '@mantine/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { isValidSignaturePath, SIGNATURE_PATH_RE } from '@vpm/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '../../i18n';
import { vpmTheme } from '../../theme/theme';
import { SignaturePad } from './SignaturePad';

function renderWithMantine(ui: React.ReactNode) {
  return render(<MantineProvider theme={vpmTheme}>{ui}</MantineProvider>);
}

function createMockCanvasContext() {
  return {
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    clearRect: vi.fn(),
    lineWidth: 2.5,
    lineCap: 'round',
    lineJoin: 'round',
    strokeStyle: '#111827',
  };
}

describe('SignaturePad', () => {
  let mockCtx: ReturnType<typeof createMockCanvasContext>;

  beforeEach(() => {
    mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      mockCtx as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 300,
      height: 120,
      right: 300,
      bottom: 120,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (i18next.hasResourceBundle('vi', 'demo')) {
      i18next.removeResourceBundle('vi', 'demo');
    }
  });

  it('disables Done button when canvas is empty and calls onCancel on Cancel click', () => {
    const onDone = vi.fn();
    const onCancel = vi.fn();

    renderWithMantine(<SignaturePad onDone={onDone} onCancel={onCancel} />);

    const doneBtn = screen.getByRole('button', { name: 'Xong' });
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true);

    const cancelBtn = screen.getByRole('button', { name: 'Hủy' });
    fireEvent.click(cancelBtn);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('captures two strokes via Pointer Events scaled to 600x240 viewBox matching W14', () => {
    const onDone = vi.fn();
    const onCancel = vi.fn();

    renderWithMantine(<SignaturePad onDone={onDone} onCancel={onCancel} />);

    const canvas = screen.getByLabelText('Khung vẽ chữ ký tay');

    // Stroke 1: (15, 24) -> (90, 60) in 300x120 rect => (30, 48) -> (180, 120) in 600x240 viewBox
    fireEvent.pointerDown(canvas, { clientX: 15, clientY: 24, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 90, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 90, clientY: 60, pointerId: 1 });

    // Stroke 2: (120, 30) -> (210, 90) in 300x120 rect => (240, 60) -> (420, 180) in 600x240 viewBox
    fireEvent.pointerDown(canvas, { clientX: 120, clientY: 30, pointerId: 2 });
    fireEvent.pointerMove(canvas, { clientX: 210, clientY: 90, pointerId: 2 });
    fireEvent.pointerUp(canvas, { clientX: 210, clientY: 90, pointerId: 2 });

    const doneBtn = screen.getByRole('button', { name: 'Xong' });
    expect((doneBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(doneBtn);
    expect(onDone).toHaveBeenCalledTimes(1);

    const pathD = onDone.mock.calls[0]?.[0] as string;
    expect(typeof pathD).toBe('string');
    expect(SIGNATURE_PATH_RE.test(pathD)).toBe(true);
    expect(isValidSignaturePath(pathD)).toBe(true);

    // Must contain two M commands (two strokes) and L segments scaled to 600x240
    const mMatches = pathD.match(/\bM\b/g);
    expect(mMatches).toHaveLength(2);
    expect(pathD).toContain('M 30 48');
    expect(pathD).toContain('L 180 120');
    expect(pathD).toContain('M 240 60');
    expect(pathD).toContain('L 420 180');
  });

  it('clears strokes and disables Done button when Clear is clicked', () => {
    const onDone = vi.fn();
    const onCancel = vi.fn();

    renderWithMantine(<SignaturePad onDone={onDone} onCancel={onCancel} />);

    const canvas = screen.getByLabelText('Khung vẽ chữ ký tay');
    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 100, clientY: 80, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 100, clientY: 80, pointerId: 1 });

    const doneBtn = screen.getByRole('button', { name: 'Xong' });
    expect((doneBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Xóa nét' }));
    expect(mockCtx.clearRect).toHaveBeenCalled();
    expect((doneBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('renders demo signature hint when demo namespace is loaded', () => {
    i18next.addResourceBundle(
      'vi',
      'demo',
      { signatureHint: 'Dữ liệu mẫu, chỉ vẽ nét thử' },
      true,
      true,
    );

    renderWithMantine(<SignaturePad onDone={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText('Dữ liệu mẫu, chỉ vẽ nét thử')).toBeTruthy();
  });
});
