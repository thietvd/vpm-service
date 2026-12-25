import { Button, Stack } from '@mantine/core';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { translateApiError } from '../../i18n/api-error';
import { EmptyState } from '../EmptyState';
import { ErrorState } from '../ErrorState';
import { LoadingState } from '../LoadingState';
import { AdminAlert } from './AdminAlert';

export interface ListStatesProps {
  isLoading: boolean;
  error?: unknown;
  onRetry: () => void;
  isEmpty: boolean;
  emptyMessage: string;
  hasFilters?: boolean;
  onClearFilters?: () => void;
  keepStaleData?: boolean;
  loadingRows?: number;
  children: ReactNode;
}

export function ListStates({
  isLoading,
  error,
  onRetry,
  isEmpty,
  emptyMessage,
  hasFilters,
  onClearFilters,
  keepStaleData = false,
  loadingRows = 5,
  children,
}: ListStatesProps) {
  const { t } = useTranslation(['errors', 'common']);
  const hasError = error !== null && error !== undefined;

  if (hasError) {
    if (keepStaleData && !isEmpty) {
      return (
        <Stack gap="md">
          <AdminAlert
            variant="danger"
            action={
              <Button variant="default" className="vpm-touch-control" onClick={onRetry}>
                {t('common:retry')}
              </Button>
            }
          >
            {translateApiError(t, error)}
          </AdminAlert>
          {children}
        </Stack>
      );
    }
    return <ErrorState error={error} onRetry={onRetry} />;
  }

  if (isLoading) {
    return <LoadingState rows={loadingRows} />;
  }

  if (isEmpty) {
    const clearHandler = hasFilters === false ? undefined : onClearFilters;
    return <EmptyState message={emptyMessage} onClear={clearHandler} />;
  }

  return <>{children}</>;
}
