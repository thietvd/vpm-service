import { Box, Checkbox, Stack, Text, TextInput } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';

const FILTER_THRESHOLD = 10;

export interface CheckboxPickerOption<V extends string | number> {
  value: V;
  label: string;
  /** Có giá trị thì khóa mục này và hiện lý do. */
  lockedReason?: string;
}

export interface CheckboxPickerProps<V extends string | number> {
  label: string;
  description?: string;
  options: readonly CheckboxPickerOption<V>[];
  value: readonly V[];
  onChange: (next: V[]) => void;
  disabled?: boolean;
  error?: string | null;
  'data-testid'?: string;
}

function normalizeText(value: string): string {
  return value.normalize('NFC').toLocaleLowerCase('vi').trim();
}

export function CheckboxPicker<V extends string | number>({
  label,
  description,
  options,
  value,
  onChange,
  disabled = false,
  error = null,
  'data-testid': testId,
}: CheckboxPickerProps<V>) {
  const { t } = useTranslation('users');
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });
  const baseId = useId();
  const [filter, setFilter] = useState('');

  const showFilter = options.length > FILTER_THRESHOLD;
  const keyword = showFilter ? normalizeText(filter) : '';
  const visibleOptions = keyword
    ? options.filter((option) => normalizeText(option.label).includes(keyword))
    : options;

  // Luôn tính từ toàn bộ giá trị đang chọn, vì có giá trị không nằm trong phần đang hiện.
  const toggle = (item: V, checked: boolean) => {
    const rest = value.filter((current) => current !== item);
    onChange(checked ? [...rest, item] : rest);
  };

  const labelId = `${baseId}-label`;
  const errorId = `${baseId}-error`;

  return (
    <Stack
      role="group"
      aria-labelledby={labelId}
      aria-describedby={error ? errorId : undefined}
      aria-disabled={disabled}
      data-testid={testId}
      gap="xs"
      style={{ minWidth: 0 }}
    >
      <Text id={labelId} size="sm" fw={tokens.typography['label-md'].fontWeight}>
        {label}
      </Text>
      {description ? (
        <Text size="xs" c={tokens.colors.muted}>
          {description}
        </Text>
      ) : null}

      {showFilter ? (
        <TextInput
          aria-label={t('picker.filterLabel', { label })}
          placeholder={t('picker.filterPlaceholder')}
          value={filter}
          classNames={{ input: 'vpm-touch-input' }}
          styles={{ input: { fontSize: tokens.typography['body-lg'].fontSize } }}
          onChange={(event) => setFilter(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
            }
          }}
        />
      ) : null}

      {visibleOptions.length === 0 ? (
        <Text size="sm" c={tokens.colors.muted}>
          {keyword ? t('picker.noMatches') : t('picker.empty')}
        </Text>
      ) : (
        <Box
          style={{
            border: `1px solid ${error ? tokens.colors.danger : tokens.colors.border}`,
            borderRadius: tokens.rounded.md,
            padding: tokens.spacing.xs,
            minWidth: 0,
            ...(isDesktop ? { maxHeight: '14rem', overflowY: 'auto' as const } : {}),
          }}
        >
          <Stack gap={2} style={{ minWidth: 0 }}>
            {visibleOptions.map((option) => {
              const locked = disabled || option.lockedReason !== undefined;
              return (
                <Checkbox
                  key={option.value}
                  label={option.label}
                  description={option.lockedReason}
                  checked={value.includes(option.value)}
                  disabled={locked}
                  onChange={(event) => toggle(option.value, event.currentTarget.checked)}
                  styles={{
                    root: {
                      minHeight: tokens.spacing['touch-target'],
                      display: 'flex',
                      alignItems: 'center',
                    },
                    body: { width: '100%', alignItems: 'center' },
                    labelWrapper: { flex: 1, minWidth: 0 },
                    label: {
                      display: 'flex',
                      alignItems: 'center',
                      minHeight: tokens.spacing['touch-target'],
                      minWidth: tokens.spacing['touch-target'],
                      width: '100%',
                      overflowWrap: 'anywhere',
                      cursor: locked ? 'not-allowed' : 'pointer',
                    },
                  }}
                />
              );
            })}
          </Stack>
        </Box>
      )}

      {value.length > 0 ? (
        <Text size="xs" c={tokens.colors.muted}>
          {t('picker.selectedCount', { count: value.length })}
        </Text>
      ) : null}
      {error ? (
        <Text id={errorId} size="xs" c={tokens.colors.danger}>
          {error}
        </Text>
      ) : null}
    </Stack>
  );
}
