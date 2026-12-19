import { Alert, Button, Checkbox, Group, Modal, Stack, Text } from '@mantine/core';
import { IconAlertCircle, IconColumns3 } from '@tabler/icons-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { translateApiError } from '../i18n/api-error';
import { PreferencesNotReadyError, type ListPreferenceState } from '../queries/preferences';
import { tokens } from '../theme/tokens.gen';
import { ErrorState } from './ErrorState';
import { LoadingState } from './LoadingState';

export interface ListPreferenceOption {
  value: string;
  label: string;
}

export interface ListPreferencesProps {
  state: ListPreferenceState;
  options: readonly ListPreferenceOption[];
  filters: Record<string, unknown>;
  onReset: () => void;
}

export function ListPreferences({ state, options, filters, onReset }: ListPreferencesProps) {
  const { t } = useTranslation(['preferences', 'common', 'errors']);
  const [opened, setOpened] = useState(false);
  const [hasEditedDraft, setHasEditedDraft] = useState(false);
  const [draftColumns, setDraftColumns] = useState<string[]>([]);
  const [actionError, setActionError] = useState<unknown>(null);
  const [activeAction, setActiveAction] = useState<'save' | 'reset' | null>(null);
  const busyRef = useRef(false);

  const syncedColumns = useMemo(() => {
    const validSet = new Set(options.map((opt) => opt.value));
    const initial = state.columns.filter((col) => validSet.has(col));
    return initial.length > 0 ? initial : options.map((opt) => opt.value);
  }, [options, state.columns]);

  // Keep draft synchronized with latest loaded columns until the user manually edits checkboxes.
  const effectiveDraftColumns = hasEditedDraft ? draftColumns : syncedColumns;

  const openModal = () => {
    setHasEditedDraft(false);
    setDraftColumns(syncedColumns);
    setActionError(null);
    setOpened(true);
  };

  const closeModal = () => {
    if (busyRef.current || state.isSaving) {
      return;
    }
    setOpened(false);
    setHasEditedDraft(false);
    setActionError(null);
  };

  const toggleColumn = (value: string) => {
    const base = hasEditedDraft ? draftColumns : syncedColumns;
    let next: string[];
    if (base.includes(value)) {
      if (base.length <= 1) {
        return;
      }
      next = base.filter((item) => item !== value);
    } else {
      const nextSet = new Set([...base, value]);
      next = options.map((opt) => opt.value).filter((col) => nextSet.has(col));
    }
    setHasEditedDraft(true);
    setDraftColumns(next);
  };

  const isBusy = state.isSaving || activeAction !== null;
  const actionsDisabled = state.isPending || Boolean(state.error) || isBusy;

  const handleSave = async () => {
    if (actionsDisabled || busyRef.current || effectiveDraftColumns.length === 0) {
      return;
    }
    busyRef.current = true;
    setActiveAction('save');
    setActionError(null);
    try {
      await state.save(effectiveDraftColumns, filters);
      setOpened(false);
      setHasEditedDraft(false);
    } catch (err) {
      setActionError(err);
    } finally {
      busyRef.current = false;
      setActiveAction(null);
    }
  };

  const handleReset = async () => {
    if (actionsDisabled || busyRef.current) {
      return;
    }
    busyRef.current = true;
    setActiveAction('reset');
    setActionError(null);
    try {
      await state.reset();
      setOpened(false);
      setHasEditedDraft(false);
      onReset();
    } catch (err) {
      setActionError(err);
    } finally {
      busyRef.current = false;
      setActiveAction(null);
    }
  };

  const alertToken = tokens.components['alert-danger'];
  const translatedActionError =
    actionError instanceof PreferencesNotReadyError
      ? t('preferences:notReady')
      : actionError
        ? translateApiError(t, actionError)
        : null;

  return (
    <>
      <Button
        variant="default"
        leftSection={<IconColumns3 size={16} aria-hidden="true" />}
        className="vpm-touch-control"
        onClick={openModal}
      >
        {t('preferences:columns')}
      </Button>

      <Modal
        opened={opened}
        onClose={closeModal}
        title={t('preferences:columns')}
        centered
        radius="lg"
        closeButtonProps={{
          'aria-label': t('common:close'),
          className: 'vpm-touch-control',
        }}
      >
        <Stack gap="md">
          <Text size="sm" c={tokens.colors.muted}>
            {t('preferences:description')}
          </Text>

          {state.isPending ? (
            <LoadingState rows={4} />
          ) : state.error ? (
            <ErrorState error={state.error} onRetry={state.retry} />
          ) : (
            <Stack gap={0}>
              {options.map((opt) => {
                const checked = effectiveDraftColumns.includes(opt.value);
                const isLastChecked = checked && effectiveDraftColumns.length <= 1;
                return (
                  <Checkbox
                    key={opt.value}
                    label={opt.label}
                    checked={checked}
                    disabled={isBusy || isLastChecked}
                    onChange={() => toggleColumn(opt.value)}
                    styles={{
                      root: {
                        minHeight: tokens.spacing['touch-target'],
                        display: 'flex',
                        alignItems: 'center',
                      },
                      body: {
                        width: '100%',
                        alignItems: 'center',
                      },
                      labelWrapper: {
                        flex: 1,
                      },
                      label: {
                        display: 'flex',
                        alignItems: 'center',
                        minHeight: tokens.spacing['touch-target'],
                        width: '100%',
                        cursor: isBusy || isLastChecked ? 'not-allowed' : 'pointer',
                      },
                    }}
                  />
                );
              })}
              <Text size="xs" c={tokens.colors.muted} mt="xs">
                {t('preferences:minOneColumn')}
              </Text>
            </Stack>
          )}

          {translatedActionError ? (
            <Alert
              role="alert"
              radius="md"
              icon={<IconAlertCircle size={18} stroke={2} aria-hidden="true" />}
              styles={{
                root: {
                  backgroundColor: alertToken.backgroundColor,
                  color: alertToken.textColor,
                  borderRadius: alertToken.rounded,
                  padding: alertToken.padding,
                },
                message: {
                  color: alertToken.textColor,
                },
                icon: {
                  color: alertToken.textColor,
                },
              }}
            >
              <Text size="sm" style={{ color: alertToken.textColor }}>
                {translatedActionError}
              </Text>
            </Alert>
          ) : null}

          <Group justify="space-between" wrap="wrap" gap="sm">
            <Button
              variant="default"
              className="vpm-touch-control"
              disabled={actionsDisabled}
              loading={activeAction === 'reset'}
              onClick={() => {
                void handleReset();
              }}
            >
              {activeAction === 'reset' ? t('preferences:resetting') : t('preferences:reset')}
            </Button>

            <Button
              className="vpm-touch-control"
              disabled={actionsDisabled || effectiveDraftColumns.length === 0}
              loading={activeAction === 'save'}
              onClick={() => {
                void handleSave();
              }}
            >
              {activeAction === 'save' ? t('preferences:saving') : t('preferences:save')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}
