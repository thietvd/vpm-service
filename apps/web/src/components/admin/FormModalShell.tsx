import { Button, Group, Modal, Stack } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import type { FormEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { tokens } from '../../theme/tokens.gen';
import { AdminAlert } from './AdminAlert';

export interface FormModalShellProps {
  opened: boolean;
  title: string;
  isSubmitting: boolean;
  submitLabel: string;
  cancelLabel: string;
  submitDisabled?: boolean;
  generalError?: string | null;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
  size?: string | number;
}

export function FormModalShell({
  opened,
  title,
  isSubmitting,
  submitLabel,
  cancelLabel,
  submitDisabled = false,
  generalError = null,
  onClose,
  onSubmit,
  children,
  size = 'md',
}: FormModalShellProps) {
  const { t } = useTranslation('common');
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || submitDisabled) {
      return;
    }
    onSubmit();
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={title}
      centered={isDesktop}
      fullScreen={!isDesktop}
      radius={isDesktop ? 'lg' : 0}
      size={size}
      closeOnEscape={!isSubmitting}
      closeOnClickOutside={!isSubmitting}
      closeButtonProps={{
        'aria-label': t('common:close'),
        className: 'vpm-touch-control',
        disabled: isSubmitting,
        style: isDesktop
          ? undefined
          : {
              minWidth: tokens.spacing['touch-target'],
              minHeight: tokens.spacing['touch-target'],
            },
      }}
      styles={
        isDesktop
          ? undefined
          : {
              content: {
                display: 'flex',
                flexDirection: 'column',
                height: '100dvh',
                maxHeight: '100dvh',
              },
              body: {
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                minHeight: 0,
                overflow: 'hidden',
                paddingBottom: tokens.spacing.lg,
              },
            }
      }
    >
      <form
        onSubmit={handleFormSubmit}
        noValidate
        style={
          isDesktop
            ? undefined
            : {
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                minHeight: 0,
              }
        }
      >
        {/* Phần cuộn bọc ngoài cột flex. Gộp làm một thì khối có `overflow: hidden` bị ép thấp lại. */}
        <div
          style={
            isDesktop
              ? undefined
              : {
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  paddingBottom: tokens.spacing.lg,
                }
          }
        >
          <Stack gap="md">
            {generalError ? <AdminAlert variant="danger">{generalError}</AdminAlert> : null}
            {children}
          </Stack>
        </div>

        <Group
          justify="flex-end"
          wrap="wrap"
          gap="sm"
          mt="md"
          pt="sm"
          style={{
            flexShrink: 0,
            borderTop: `1px solid ${tokens.colors.border}`,
          }}
        >
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={isSubmitting}
            style={
              isDesktop
                ? undefined
                : {
                    minHeight: tokens.spacing['touch-target'],
                    minWidth: tokens.spacing['touch-target'],
                  }
            }
            onClick={onClose}
          >
            {cancelLabel}
          </Button>
          <Button
            type="submit"
            className="vpm-touch-control"
            disabled={isSubmitting || submitDisabled}
            loading={isSubmitting}
            style={
              isDesktop
                ? undefined
                : {
                    minHeight: tokens.spacing['touch-target'],
                    minWidth: tokens.spacing['touch-target'],
                  }
            }
          >
            {submitLabel}
          </Button>
        </Group>
      </form>
    </Modal>
  );
}
