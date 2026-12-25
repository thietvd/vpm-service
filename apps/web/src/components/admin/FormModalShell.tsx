import { Button, Group, Modal, Stack } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useLayoutEffect, useRef, type FormEvent, type ReactNode } from 'react';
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
  /** Cảnh báo sinh ra khi lưu (xung đột, lưu dở dang). Không có thì truyền `null`. */
  notice?: ReactNode;
  onClose: () => void;
  onSubmit: () => void;
  children: ReactNode;
  size?: string | number;
}

const isFocusLost = () =>
  document.activeElement === null || document.activeElement === document.body;

/** Nút mở của hộp vừa bị gỡ, để hộp thay nó trong cùng lượt dựng nhận lại. */
let handedOverOpener: Element | null = null;

/** Đưa tiêu điểm về nút mở hộp, chỉ khi nó đã rơi về trang và không còn hộp nào khác. */
function returnFocusTo(opener: Element | null) {
  if (!isFocusLost()) {
    return;
  }
  if (document.querySelector('[role="dialog"]') !== null) {
    // Hết lượt dựng này thì quên, để hộp mở sau không nhận nhầm.
    handedOverOpener = opener;
    queueMicrotask(() => {
      handedOverOpener = null;
    });
    return;
  }
  if (!(opener instanceof HTMLElement) || !opener.isConnected) {
    return;
  }
  if (!opener.matches(':disabled')) {
    opener.focus({ preventScroll: true });
    return;
  }
  // Nút đang khóa (màn đang tải lại sau khi lưu) thì không nhận được tiêu điểm.
  const main = opener.closest('main');
  if (main === null) {
    return;
  }
  if (!main.hasAttribute('tabindex')) {
    main.setAttribute('tabindex', '-1');
  }
  main.style.outline = 'none';
  main.focus({ preventScroll: true });
}

export function FormModalShell({
  opened,
  title,
  isSubmitting,
  submitLabel,
  cancelLabel,
  submitDisabled = false,
  generalError = null,
  notice = null,
  onClose,
  onSubmit,
  children,
  size = 'md',
}: FormModalShellProps) {
  const { t } = useTranslation('common');
  const isDesktop = useMediaQuery('(min-width: 48em)', false, {
    getInitialValueInEffect: false,
  });

  const noticeRef = useRef<HTMLDivElement>(null);
  const wasSubmittingRef = useRef(false);

  // Hộp dài: người dùng bấm Lưu ở cuối, cảnh báo hiện ở đầu. Chỉ dời ở đúng lần dựng vừa lưu xong,
  // nên chạy sau mọi lần dựng thay vì theo danh sách phụ thuộc.
  useLayoutEffect(() => {
    const justSettled = wasSubmittingRef.current && !isSubmitting;
    wasSubmittingRef.current = isSubmitting;
    const region = noticeRef.current;
    if (!opened || !justSettled || region === null) {
      return;
    }
    region.focus({ preventScroll: true });
    // jsdom không có hàm này.
    if ('scrollIntoView' in region) {
      region.scrollIntoView({ block: 'center' });
    }
  });

  // Mantine chỉ trả tiêu điểm khi `opened` đổi. Màn gỡ hẳn hộp thì khung phải tự trả.
  // Dùng `useEffect`: lúc ghi thì Mantine chưa dời tiêu điểm vào hộp, lúc gỡ thì hộp đã rời trang.
  const openerRef = useRef<Element | null>(null);
  useEffect(() => {
    if (!opened) {
      openerRef.current = null;
      return;
    }
    openerRef.current = isFocusLost() ? handedOverOpener : document.activeElement;
  }, [opened]);
  useEffect(() => () => returnFocusTo(openerRef.current), []);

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
            {Boolean(generalError) || Boolean(notice) ? (
              <Stack gap="md" ref={noticeRef} tabIndex={-1} data-testid="form-modal-notice">
                {generalError ? <AdminAlert variant="danger">{generalError}</AdminAlert> : null}
                {notice}
              </Stack>
            ) : null}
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
