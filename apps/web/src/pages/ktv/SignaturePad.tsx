import { Alert, Box, Button, Group, Stack, Text } from '@mantine/core';
import { IconCheck, IconEraser, IconX } from '@tabler/icons-react';
import { isValidSignaturePath, MAX_SIGNATURE_PATH_LENGTH } from '@vpm/api-client';
import { useCallback, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';

const VIEWBOX_WIDTH = 600;
const VIEWBOX_HEIGHT = 240;

interface Point {
  x: number;
  y: number;
}

export interface SignaturePadProps {
  onDone: (path_d: string) => void;
  onCancel: () => void;
  onRetry?: () => void;
  submitting?: boolean;
}

function formatCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function strokesToPathD(strokes: readonly (readonly Point[])[]): string {
  const segments: string[] = [];
  for (const stroke of strokes) {
    if (stroke.length < 2) {
      continue;
    }
    const first = stroke[0]!;
    const commands: string[] = [`M ${formatCoord(first.x)} ${formatCoord(first.y)}`];
    let prev = first;
    for (let i = 1; i < stroke.length; i += 1) {
      const pt = stroke[i]!;
      if (pt.x !== prev.x || pt.y !== prev.y) {
        commands.push(`L ${formatCoord(pt.x)} ${formatCoord(pt.y)}`);
        prev = pt;
      }
    }
    if (commands.length >= 2) {
      segments.push(commands.join(' '));
    }
  }
  return segments.join(' ');
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function SignaturePad({ onDone, onCancel, onRetry, submitting = false }: SignaturePadProps) {
  const { t } = useTranslation(['ktv', 'common']);
  const locked = submitting || !!onRetry;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Point[][]>([]);
  const pathRef = useRef('');
  const activePointerRef = useRef<number | null>(null);

  const [pathD, setPathD] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [limitReached, setLimitReached] = useState(false);

  const padToken = tokens.components['signature-pad'];
  const demoHint = t('demo:signatureHint', { defaultValue: '' });

  const canSubmit = useMemo(() => isValidSignaturePath(pathD), [pathD]);

  const toViewBoxPoint = useCallback((event: PointerEvent<HTMLCanvasElement>): Point => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const width = rect.width > 0 ? rect.width : VIEWBOX_WIDTH;
    const height = rect.height > 0 ? rect.height : VIEWBOX_HEIGHT;
    const x = clamp(((event.clientX - rect.left) / width) * VIEWBOX_WIDTH, 0, VIEWBOX_WIDTH);
    const y = clamp(((event.clientY - rect.top) / height) * VIEWBOX_HEIGHT, 0, VIEWBOX_HEIGHT);
    return {
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
    };
  }, []);

  const syncPath = useCallback(() => {
    const next = strokesToPathD(strokesRef.current);
    pathRef.current = next;
    setPathD(next);
  }, []);

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (activePointerRef.current !== null || locked) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    activePointerRef.current = event.pointerId;
    try {
      canvas.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events or unsupported capture targets do not need capture
    }

    const pt = toViewBoxPoint(event);
    strokesRef.current = [...strokesRef.current, [pt]];
    setErrorMessage(null);

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.strokeStyle = padToken.textColor;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pt.x, pt.y);
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (locked || activePointerRef.current !== event.pointerId) {
      return;
    }
    const canvas = canvasRef.current;
    const currentStroke = strokesRef.current[strokesRef.current.length - 1];
    if (!canvas || !currentStroke) {
      return;
    }

    const pt = toViewBoxPoint(event);
    const last = currentStroke[currentStroke.length - 1];
    if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 1) {
      return;
    }

    const addedCommand =
      currentStroke.length === 1
        ? `M ${formatCoord(last!.x)} ${formatCoord(last!.y)} L ${formatCoord(pt.x)} ${formatCoord(pt.y)}`
        : `L ${formatCoord(pt.x)} ${formatCoord(pt.y)}`;
    const nextPath = pathRef.current ? `${pathRef.current} ${addedCommand}` : addedCommand;
    if (nextPath.length > MAX_SIGNATURE_PATH_LENGTH) {
      if (!limitReached) {
        setLimitReached(true);
      }
      return;
    }

    currentStroke.push(pt);
    pathRef.current = nextPath;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.strokeStyle = padToken.textColor;
      ctx.lineWidth = 2.5;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    }
    if (!canSubmit) {
      setPathD(nextPath);
    }
  };

  const endStroke = (event: PointerEvent<HTMLCanvasElement>) => {
    if (activePointerRef.current !== event.pointerId) {
      return;
    }
    activePointerRef.current = null;
    const canvas = canvasRef.current;
    try {
      if (canvas?.hasPointerCapture?.(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    } catch {
      // Ignore release errors for synthetic pointer events
    }
    syncPath();
  };

  const handleClear = () => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    ctx?.clearRect(0, 0, VIEWBOX_WIDTH, VIEWBOX_HEIGHT);
    strokesRef.current = [];
    pathRef.current = '';
    activePointerRef.current = null;
    setPathD('');
    setErrorMessage(null);
    setLimitReached(false);
  };

  const handleDone = () => {
    const currentPath = pathRef.current;
    if (!isValidSignaturePath(currentPath)) {
      setErrorMessage(t('ktv:signatures.pad.emptyError'));
      return;
    }
    setPathD(currentPath);
    onDone(currentPath);
  };

  return (
    <Stack gap="md">
      {demoHint ? (
        <Text
          data-testid="signature-demo-hint"
          fw={tokens.typography['label-sm'].fontWeight}
          style={{
            fontSize: tokens.typography['body-sm'].fontSize,
            color: tokens.colors.muted,
          }}
        >
          {demoHint}
        </Text>
      ) : null}

      <Box
        style={{
          backgroundColor: padToken.backgroundColor,
          border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
          borderRadius: padToken.rounded,
          overflow: 'hidden',
        }}
      >
        <canvas
          ref={canvasRef}
          width={VIEWBOX_WIDTH}
          height={VIEWBOX_HEIGHT}
          aria-label={t('ktv:signatures.pad.canvasAria')}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
          style={{
            width: '100%',
            aspectRatio: '600 / 240',
            maxHeight: padToken.height,
            display: 'block',
            touchAction: 'none',
            cursor: locked ? 'default' : 'crosshair',
          }}
        />
      </Box>

      {limitReached ? (
        <Alert
          role="status"
          radius="md"
          styles={{
            root: {
              backgroundColor: tokens.components['alert-warning'].backgroundColor,
              color: tokens.components['alert-warning'].textColor,
              padding: tokens.components['alert-warning'].padding,
            },
            message: {
              color: tokens.components['alert-warning'].textColor,
            },
          }}
        >
          {t('ktv:signatures.pad.limitReached')}
        </Alert>
      ) : null}

      {errorMessage ? (
        <Alert
          role="alert"
          radius="md"
          styles={{
            root: {
              backgroundColor: tokens.components['alert-danger'].backgroundColor,
              color: tokens.components['alert-danger'].textColor,
              padding: tokens.components['alert-danger'].padding,
            },
            message: {
              color: tokens.components['alert-danger'].textColor,
            },
          }}
        >
          {errorMessage}
        </Alert>
      ) : null}

      <Group justify="space-between" gap="sm" wrap="wrap">
        <Button
          type="button"
          variant="default"
          className="vpm-touch-control"
          disabled={locked}
          leftSection={<IconEraser size={18} aria-hidden="true" />}
          onClick={handleClear}
        >
          {t('ktv:signatures.pad.clear')}
        </Button>

        <Group gap="sm">
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={locked}
            leftSection={<IconX size={18} aria-hidden="true" />}
            onClick={onCancel}
          >
            {t('ktv:signatures.pad.cancel')}
          </Button>
          <Button
            type="button"
            className="vpm-touch-control"
            leftSection={<IconCheck size={18} aria-hidden="true" />}
            loading={submitting}
            disabled={submitting || (!onRetry && !canSubmit)}
            onClick={onRetry ?? handleDone}
          >
            {onRetry ? t('common:retry') : t('ktv:signatures.pad.done')}
          </Button>
        </Group>
      </Group>
    </Stack>
  );
}
