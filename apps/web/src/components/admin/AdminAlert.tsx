import { Alert, Group, Text } from '@mantine/core';
import { IconAlertCircle, IconAlertTriangle, IconCheck } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { tokens } from '../../theme/tokens.gen';

export type AdminAlertVariant = 'danger' | 'warning' | 'success';

export interface AdminAlertProps {
  variant: AdminAlertVariant;
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  role?: 'alert' | 'status';
}

const ALERT_TOKEN_MAP = {
  danger: tokens.components['alert-danger'],
  warning: tokens.components['alert-warning'],
  success: tokens.components['alert-success'],
} as const;

function renderVariantIcon(variant: AdminAlertVariant): ReactNode {
  switch (variant) {
    case 'danger':
      return <IconAlertCircle size={18} stroke={2} aria-hidden="true" />;
    case 'warning':
      return <IconAlertTriangle size={18} stroke={2} aria-hidden="true" />;
    case 'success':
      return <IconCheck size={18} stroke={2} aria-hidden="true" />;
  }
}

export function AdminAlert({ variant, title, children, action, role }: AdminAlertProps) {
  const alertToken = ALERT_TOKEN_MAP[variant];
  // Chữ dài không có dấu cách (S/N, tên tệp) phải xuống dòng trong khung, không đẩy tràn màn hẹp.
  const textStyle = { color: alertToken.textColor, overflowWrap: 'anywhere' } as const;
  const resolvedRole = role ?? (variant === 'success' ? 'status' : 'alert');

  return (
    <Alert
      role={resolvedRole}
      radius="md"
      title={title}
      icon={renderVariantIcon(variant)}
      styles={{
        root: {
          backgroundColor: alertToken.backgroundColor,
          color: alertToken.textColor,
          borderRadius: alertToken.rounded,
          padding: alertToken.padding,
        },
        title: {
          color: alertToken.textColor,
        },
        message: {
          color: alertToken.textColor,
        },
        icon: {
          color: alertToken.textColor,
        },
      }}
    >
      {action ? (
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Text size="sm" style={textStyle}>
            {children}
          </Text>
          {action}
        </Group>
      ) : (
        <Text size="sm" style={textStyle}>
          {children}
        </Text>
      )}
    </Alert>
  );
}
