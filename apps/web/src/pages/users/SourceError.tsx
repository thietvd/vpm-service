import { Box, Button } from '@mantine/core';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';

export interface SourceErrorProps {
  testId: string;
  onRetry: () => void;
  children: ReactNode;
}

/** Báo lỗi của một nguồn chọn, kèm nút thử lại đúng nguồn đó. */
export function SourceError({ testId, onRetry, children }: SourceErrorProps) {
  const { t } = useTranslation('common');
  return (
    <Box data-testid={testId}>
      <AdminAlert
        variant="danger"
        action={
          <Button type="button" variant="default" className="vpm-touch-control" onClick={onRetry}>
            {t('common:retry')}
          </Button>
        }
      >
        {children}
      </AdminAlert>
    </Box>
  );
}
