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

const DIALOG = '[role="dialog"]';

/** Phần tử đang giữ tiêu điểm, `null` khi tiêu điểm đã rơi về trang. */
const focusedElement = () =>
  document.activeElement === document.body ? null : document.activeElement;

/** Nút mở của hộp vừa bị gỡ, để hộp thay nó trong cùng lượt dựng nhận lại. */
let handover: { opener: Element } | null = null;

function handOver(opener: Element) {
  const current = { opener };
  handover = current;
  // Hết lượt dựng này thì quên, để hộp mở sau không nhận nhầm. Lượt sau đã bàn giao thì để yên.
  queueMicrotask(() => {
    if (handover === current) {
      handover = null;
    }
  });
}

/** Cho `main` giữ tiêu điểm tạm, rời đi thì trả `tabindex` và viền như trước. */
function focusMain(main: HTMLElement) {
  // Đã có `tabindex`: của màn, hoặc của lần dự phòng trước chưa kịp trả.
  if (main.hasAttribute('tabindex')) {
    main.focus({ preventScroll: true });
    return;
  }
  const { outline } = main.style;
  const restore = () => {
    // Chuyển sang cửa sổ khác cũng phát `blur`, nhưng trang vẫn giữ tiêu điểm ở đây.
    if (focusedElement() === main) {
      return;
    }
    main.removeEventListener('blur', restore);
    main.removeAttribute('tabindex');
    main.style.outline = outline;
  };
  main.setAttribute('tabindex', '-1');
  main.style.outline = 'none';
  main.addEventListener('blur', restore);
  main.focus({ preventScroll: true });
  // `main` không nhận được tiêu điểm thì trả luôn, vì sẽ không có `blur`.
  restore();
}

/** Hộp bị gỡ: đưa tiêu điểm về nút mở, chỉ khi nó đã rơi về trang và không còn hộp nào khác. */
function returnFocusTo(opener: Element | null) {
  if (opener === null) {
    return;
  }
  // Luôn bàn giao: Portal dựng nội dung hộp thay thế ở lần sau, nên lúc này chưa chắc thấy hộp đó.
  handOver(opener);
  if (focusedElement() !== null || document.querySelector(DIALOG) !== null) {
    return;
  }
  if (!(opener instanceof HTMLElement) || !opener.isConnected) {
    return;
  }
  opener.focus({ preventScroll: true });
  if (focusedElement() === opener) {
    return;
  }
  // Nút đang khóa (màn tải lại sau khi lưu), bị ẩn hoặc `inert` thì không nhận được tiêu điểm.
  const main = opener.closest('main');
  if (main !== null) {
    focusMain(main);
  }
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
    // Người dùng đã sang chỗ khác ngoài hộp trong lúc lưu thì không giành lại.
    const focused = focusedElement();
    if (focused !== null && region.closest(DIALOG)?.contains(focused) !== true) {
      return;
    }
    region.focus({ preventScroll: true });
    // jsdom không có hàm này.
    if ('scrollIntoView' in region) {
      region.scrollIntoView({ block: 'center' });
    }
  });

  // Mantine chỉ trả tiêu điểm khi `opened` đổi. Màn gỡ hẳn hộp thì khung phải tự trả.
  // Ghi nút mở ở layout effect, vì tới effect thụ động thì tiêu điểm có thể đã vào hộp.
  const formRef = useRef<HTMLFormElement>(null);
  const openerRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!opened) {
      openerRef.current = null;
      return;
    }
    // StrictMode chạy lại effect khi nội dung hộp có thể đã giữ tiêu điểm: giữ nút đã ghi.
    const focused = focusedElement();
    const ownDialog = formRef.current?.closest(DIALOG);
    if (focused !== null && ownDialog?.contains(focused) !== true) {
      openerRef.current = focused;
    }
  }, [opened]);
  // Hộp trước bàn giao lúc dọn effect thụ động, tức là ngay trước effect này.
  useEffect(() => {
    if (opened) {
      openerRef.current ??= handover?.opener ?? null;
    }
  }, [opened]);
  // Trả ở effect thụ động: lúc đó hộp đã rời trang và hook riêng của màn đã chạy xong.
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
        // Vùng bấm 48px, biểu tượng giữ cỡ thường. Mặc định biểu tượng to theo vùng bấm.
        iconSize: isDesktop ? undefined : 20,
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
        ref={formRef}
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
              <Stack
                gap="md"
                ref={noticeRef}
                role="group"
                aria-label={t('common:formNotice')}
                tabIndex={-1}
                data-testid="form-modal-notice"
              >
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
