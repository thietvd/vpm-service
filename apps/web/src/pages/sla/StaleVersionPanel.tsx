import { Button, Card, Group, Stack, Text } from '@mantine/core';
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

  const handleChoiceSelect = (path: string, choice: StaleResolutionChoice) => {
    if (disabled) {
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
                  {labelForPath(conflict.path)}
                </Text>
                <Group gap="md" wrap="wrap">
                  <Text size="sm" c={tokens.colors.text} style={{ overflowWrap: 'anywhere' }}>
                    {t('sla:stale.labels.mine')}: {labelForValue(conflict.path, conflict.mine)}
                  </Text>
                  <Text size="sm" c={tokens.colors.text} style={{ overflowWrap: 'anywhere' }}>
                    {t('sla:stale.labels.theirs')}: {labelForValue(conflict.path, conflict.theirs)}
                  </Text>
                </Group>
                <Group gap="xs" wrap="wrap">
                  <Button
                    type="button"
                    size="xs"
                    variant={chosen === 'mine' ? 'filled' : 'default'}
                    aria-pressed={chosen === 'mine'}
                    disabled={disabled}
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
                    disabled={disabled}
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
