import { Button, Card, Group, Stack, Text } from '@mantine/core';
import { useCallback, useInsertionEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { tokens } from '../../theme/tokens.gen';
import type { MergeConflict } from './sla-form';

export type StaleResolutionChoice = 'mine' | 'theirs';

export type StalePhase =
  | { kind: 'detected' }
  | { kind: 'loading' }
  | { kind: 'load_error' }
  | { kind: 'missing' }
  | { kind: 'loaded' }
  | {
      kind: 'resolving';
      conflicts: readonly MergeConflict[];
      choices: Readonly<Record<string, StaleResolutionChoice>>;
      /** Đã chọn hết rồi sửa tiếp nháp: lượt chọn kết thúc, khối chỉ còn để đối chiếu. */
      closed?: boolean;
    };

export interface StaleVersionPanelProps {
  phase: StalePhase;
  disabled?: boolean;
  onLoadLatest: () => void;
  onMerge: () => void;
  onDiscard: () => void;
  onResolveConflict: (path: string, choice: StaleResolutionChoice) => void;
  formatPath?: (path: string) => string;
  formatValue?: (path: string, value: string | null) => string;
}

const BOOLEAN_CONFLICT_PATHS = new Set<string>(['active', 'subtract_pause']);

export function isStalePhaseBlockingSave(phase: StalePhase | null): boolean {
  if (phase === null) {
    return false;
  }
  if (phase.kind !== 'resolving') {
    return true;
  }
  return phase.conflicts.some((c) => phase.choices[c.path] === undefined);
}

export function isStalePhaseReadOnly(phase: StalePhase | null): boolean {
  return isStalePhaseBlockingSave(phase);
}

/** `seq` bắt đầu từ 0 và chỉ tăng, nên giá trị này không trùng lượt nào. */
const UNMOUNTED_SEQ = -1;

interface StaleFlowState<T> {
  seq: number;
  phase: StalePhase | null;
  latest: T | null;
}

export interface StaleFlow<T> {
  phase: StalePhase | null;
  latest: T | null;
  /** Sai khi callback thuộc lượt nháp trước: trước 409, trước khi ghép hoặc bỏ phần sửa. */
  isCurrent: () => boolean;
  loadLatest: () => Promise<void>;
  /** Gọi sau khi đã thay bản gốc và nháp. Không còn xung đột thì hết trạng thái chặn. */
  finishReplace: (conflicts: readonly MergeConflict[]) => void;
  choose: (path: string, choice: StaleResolutionChoice) => void;
  /**
   * Gọi mỗi khi người dùng sửa nháp. Đã chọn hết xung đột thì kết thúc lượt chọn: nút chọn khóa và
   * mọi callback giữ từ trước hết tác dụng. Hàm ổn định giữa các lần dựng.
   */
  endChoices: () => void;
}

/**
 * Vòng đời xung đột của một hộp sửa. Mỗi lần chuyển pha tăng `seq`, nên mọi callback giữ từ
 * lượt trước đều hết tác dụng. `load` ném lỗi khi chưa có bản mới, trả null khi bản ghi không còn,
 * trả undefined khi lượt mở đã hết hiệu lực (hộp đóng, đổi phạm vi): khi đó không chuyển pha.
 * `checkLive` trả lời trước khi tải: lượt mở không còn hiệu lực thì giữ nguyên pha và lượt, không gọi `load`.
 */
export function useStaleFlow<T>(
  detectedSeq: number,
  load: () => Promise<T | null | undefined>,
  checkLive: () => boolean,
): StaleFlow<T> {
  const [state, setState] = useState<StaleFlowState<T>>({ seq: 0, phase: null, latest: null });
  const [handledSeq, setHandledSeq] = useState(detectedSeq);
  const liveSeqRef = useRef(0);

  if (detectedSeq !== handledSeq) {
    setHandledSeq(detectedSeq);
    setState((prev) => ({ seq: prev.seq + 1, phase: { kind: 'detected' }, latest: null }));
  }

  useInsertionEffect(() => {
    liveSeqRef.current = state.seq;
    // Gỡ hook thì mọi lượt hết hiệu lực, kể cả lượt đang tải. Gắn lại thì dòng trên đặt lại.
    return () => {
      liveSeqRef.current = UNMOUNTED_SEQ;
    };
  }, [state.seq]);

  const isCurrent = () => liveSeqRef.current === state.seq;

  const moveTo = (phase: StalePhase | null, latest: T | null) => {
    liveSeqRef.current += 1;
    setState({ seq: liveSeqRef.current, phase, latest });
  };

  const loadLatest = async () => {
    if (!isCurrent() || !checkLive()) {
      return;
    }
    moveTo({ kind: 'loading' }, null);
    const loadingSeq = liveSeqRef.current;
    // Trong lúc chờ, hộp có thể đã sang lượt khác (tải lại lần nữa, xung đột mới): bỏ kết quả cũ.
    const stillLoading = () => liveSeqRef.current === loadingSeq;
    try {
      const latest = await load();
      if (latest !== undefined && stillLoading()) {
        moveTo({ kind: latest === null ? 'missing' : 'loaded' }, latest);
      }
    } catch {
      if (stillLoading()) {
        moveTo({ kind: 'load_error' }, null);
      }
    }
  };

  const finishReplace = (conflicts: readonly MergeConflict[]) => {
    if (conflicts.length === 0) {
      moveTo(null, null);
    } else {
      moveTo({ kind: 'resolving', conflicts, choices: {} }, state.latest);
    }
  };

  const choose = (path: string, choice: StaleResolutionChoice) => {
    setState((prev) =>
      prev.phase?.kind === 'resolving' && prev.phase.closed !== true
        ? {
            ...prev,
            phase: { ...prev.phase, choices: { ...prev.phase.choices, [path]: choice } },
          }
        : prev,
    );
  };

  const endChoices = useCallback(() => {
    setState((prev) => {
      const { phase } = prev;
      if (
        phase?.kind !== 'resolving' ||
        phase.closed === true ||
        phase.conflicts.some((c) => phase.choices[c.path] === undefined)
      ) {
        return prev;
      }
      return { ...prev, seq: prev.seq + 1, phase: { ...phase, closed: true } };
    });
  }, []);

  return {
    phase: state.phase,
    latest: state.latest,
    isCurrent,
    loadLatest,
    finishReplace,
    choose,
    endChoices,
  };
}

export function StaleVersionPanel({
  phase,
  disabled = false,
  onLoadLatest,
  onMerge,
  onDiscard,
  onResolveConflict,
  formatPath,
  formatValue,
}: StaleVersionPanelProps) {
  const { t } = useTranslation(['sla', 'common']);

  const labelForPath = (path: string): string => {
    if (formatPath) {
      return formatPath(path);
    }
    return t(`sla:stale.paths.${path}`, { defaultValue: path });
  };

  const labelForValue = (path: string, value: string | null): string => {
    if (formatValue) {
      return formatValue(path, value);
    }
    if (value === null) {
      return t('sla:stale.labels.removedValue');
    }
    if (value === '') {
      return t('sla:stale.labels.emptyValue');
    }
    if (BOOLEAN_CONFLICT_PATHS.has(path)) {
      if (value === String(true)) {
        return t('sla:stale.labels.boolTrue');
      }
      if (value === String(false)) {
        return t('sla:stale.labels.boolFalse');
      }
    }
    return value;
  };

  const choicesLocked = disabled || (phase.kind === 'resolving' && phase.closed === true);

  const handleChoiceSelect = (path: string, choice: StaleResolutionChoice) => {
    if (choicesLocked) {
      return;
    }
    onResolveConflict(path, choice);
  };

  if (phase.kind === 'detected') {
    return (
      <Stack gap="xs" data-testid="stale-version-panel">
        <AdminAlert
          variant="warning"
          title={t('sla:stale.title')}
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              data-testid="stale-load-latest"
              onClick={onLoadLatest}
            >
              {t('sla:stale.actions.loadLatest')}
            </Button>
          }
        >
          {t('sla:stale.detectedMessage')}
        </AdminAlert>
      </Stack>
    );
  }

  if (phase.kind === 'loading') {
    return (
      <Stack gap="xs" data-testid="stale-version-panel">
        <AdminAlert
          variant="warning"
          title={t('sla:stale.title')}
          action={
            <Button type="button" variant="default" className="vpm-touch-control" loading disabled>
              {t('sla:stale.actions.loadLatest')}
            </Button>
          }
        >
          {t('sla:stale.loadingMessage')}
        </AdminAlert>
      </Stack>
    );
  }

  if (phase.kind === 'load_error') {
    return (
      <Stack gap="xs" data-testid="stale-version-panel">
        <AdminAlert
          variant="danger"
          title={t('sla:stale.title')}
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              data-testid="stale-retry-load"
              onClick={onLoadLatest}
            >
              {t('sla:stale.actions.retryLoad')}
            </Button>
          }
        >
          {t('sla:stale.loadErrorMessage')}
        </AdminAlert>
      </Stack>
    );
  }

  if (phase.kind === 'missing') {
    return (
      <Stack gap="xs" data-testid="stale-version-panel">
        <AdminAlert variant="danger" title={t('sla:stale.title')}>
          {t('sla:stale.missingMessage')}
        </AdminAlert>
      </Stack>
    );
  }

  if (phase.kind === 'loaded') {
    return (
      <Stack gap="xs" data-testid="stale-version-panel">
        <AdminAlert variant="warning" title={t('sla:stale.title')}>
          {t('sla:stale.loadedMessage')}
        </AdminAlert>
        <Group gap="sm" wrap="wrap">
          <Button
            type="button"
            variant="filled"
            className="vpm-touch-control"
            data-testid="stale-merge"
            onClick={onMerge}
          >
            {t('sla:stale.actions.merge')}
          </Button>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            data-testid="stale-discard"
            onClick={onDiscard}
          >
            {t('sla:stale.actions.discard')}
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack gap="sm" data-testid="stale-version-panel">
      <AdminAlert variant="warning" title={t('sla:stale.title')}>
        {t('sla:stale.resolvingMessage')}
      </AdminAlert>
      <Stack gap="xs">
        {phase.conflicts.map((conflict) => {
          const chosen = phase.choices[conflict.path];
          const item = labelForPath(conflict.path);
          return (
            <Card
              key={conflict.path}
              style={{
                backgroundColor: tokens.colors.surface,
                borderColor: tokens.colors.border,
              }}
            >
              <Stack gap="xs" style={{ minWidth: 0 }}>
                <Text
                  size="sm"
                  fw={tokens.typography['label-md'].fontWeight}
                  style={{ overflowWrap: 'anywhere' }}
                >
                  {item}
                </Text>
                <Group gap="md" wrap="wrap">
                  <Text size="sm" c={tokens.colors.text} style={{ overflowWrap: 'anywhere' }}>
                    {t('sla:stale.labels.mine')}: {labelForValue(conflict.path, conflict.mine)}
                  </Text>
                  <Text size="sm" c={tokens.colors.text} style={{ overflowWrap: 'anywhere' }}>
                    {t('sla:stale.labels.theirs')}: {labelForValue(conflict.path, conflict.theirs)}
                  </Text>
                </Group>
                <Group gap="xs" wrap="wrap" role="group" aria-label={item}>
                  <Button
                    type="button"
                    size="xs"
                    variant={chosen === 'mine' ? 'filled' : 'default'}
                    aria-pressed={chosen === 'mine'}
                    aria-label={t('sla:stale.actions.keepMineOf', { item })}
                    disabled={choicesLocked}
                    className="vpm-touch-control"
                    data-testid={`stale-choose-mine-${conflict.path}`}
                    onClick={() => handleChoiceSelect(conflict.path, 'mine')}
                  >
                    {t('sla:stale.actions.keepMine')}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={chosen === 'theirs' ? 'filled' : 'default'}
                    aria-pressed={chosen === 'theirs'}
                    aria-label={t('sla:stale.actions.useTheirsOf', { item })}
                    disabled={choicesLocked}
                    className="vpm-touch-control"
                    data-testid={`stale-choose-theirs-${conflict.path}`}
                    onClick={() => handleChoiceSelect(conflict.path, 'theirs')}
                  >
                    {t('sla:stale.actions.useTheirs')}
                  </Button>
                </Group>
              </Stack>
            </Card>
          );
        })}
      </Stack>
    </Stack>
  );
}
