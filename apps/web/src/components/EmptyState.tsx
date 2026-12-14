import { Button, Paper, Stack, Text } from '@mantine/core';
import { IconInbox } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

export interface EmptyStateProps {
  message: string;
  onClear?: () => void;
}

export function EmptyState({ message, onClear }: EmptyStateProps) {
  const { t } = useTranslation('common');

  return (
    <Paper
      withBorder
      p="xl"
      radius="lg"
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
      }}
    >
      <Stack align="center" gap="sm">
        <IconInbox size={32} stroke={1.5} color={tokens.colors.muted} aria-hidden="true" />
        <Text size="sm" c="dimmed" ta="center">
          {message}
        </Text>
        {onClear ? (
          <Button variant="default" className="vpm-touch-control" onClick={onClear}>
            {t('clearFilters')}
          </Button>
        ) : null}
      </Stack>
    </Paper>
  );
}
