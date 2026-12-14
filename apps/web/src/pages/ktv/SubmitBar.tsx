import { Box, Button } from '@mantine/core';
import { tokens } from '../../theme/tokens.gen';

export interface SubmitBarProps {
  label: string;
  loading?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export function SubmitBar({ label, loading = false, disabled = false, onClick }: SubmitBarProps) {
  const primaryToken = tokens.components['button-ktv-primary'];

  return (
    <Box
      data-testid="ktv-submit-bar"
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: `calc(${tokens.components['bottom-nav-ktv'].height} + env(safe-area-inset-bottom))`,
        zIndex: 95,
        backgroundColor: tokens.colors.surface,
        borderTop: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
        padding: `${tokens.spacing.sm} ${tokens.spacing.md}`,
      }}
    >
      <Box
        w="100%"
        mx="auto"
        style={{
          maxWidth: tokens.spacing['ktv-column'],
        }}
      >
        <Button
          type="button"
          fullWidth
          radius="lg"
          loading={loading}
          disabled={disabled}
          className="vpm-touch-control"
          data-testid="ktv-primary-action"
          onClick={onClick}
          styles={{
            root: {
              minHeight: primaryToken.height,
              height: primaryToken.height,
              borderRadius: primaryToken.rounded,
              fontSize: primaryToken.typography.fontSize,
              fontWeight: primaryToken.typography.fontWeight,
            },
          }}
        >
          {label}
        </Button>
      </Box>
    </Box>
  );
}
