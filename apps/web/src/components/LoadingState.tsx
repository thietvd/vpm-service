import { Skeleton, Stack } from '@mantine/core';
import { tokens } from '../theme/tokens.gen';

export interface LoadingStateProps {
  rows: number;
}

export function LoadingState({ rows }: LoadingStateProps) {
  const count = Math.max(1, rows);
  return (
    <Stack gap="sm" aria-busy="true">
      {Array.from({ length: count }, (_, idx) => (
        <Skeleton
          key={idx}
          data-testid="loading-skeleton-row"
          height={tokens.components['table-row'].height}
          radius="md"
        />
      ))}
    </Stack>
  );
}
