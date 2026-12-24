import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { translateApiError } from '../../i18n/api-error';
import { useReadBiosPassword } from '../../queries/equipment-detail';
import { tokens } from '../../theme/tokens.gen';

export interface BiosPasswordDialogProps {
  equipmentId: number;
  onClose: () => void;
}

type BiosView =
  | { phase: 'idle' | 'loading' }
  | { phase: 'shown'; value: string | null }
  | { phase: 'failed'; error: unknown };

/** Đổi máy thì dựng lại hộp, để mật khẩu đang hiện hay về muộn của máy trước không còn chỗ hiện. */
export function BiosPasswordDialog({ equipmentId, onClose }: BiosPasswordDialogProps) {
  // Hộp được gỡ hẳn khi đóng, nên Mantine không trả tiêu điểm về nút mở.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    },
    [opener],
  );
  return <BiosDialog key={equipmentId} equipmentId={equipmentId} onClose={onClose} />;
}

/** Mật khẩu chỉ nằm trong state của hộp, nên đóng hộp là mất. Mỗi lần đọc ghi một dòng nhật ký. */
function BiosDialog({ equipmentId, onClose }: BiosPasswordDialogProps) {
  const { t } = useTranslation(['equipment-detail', 'common', 'errors']);
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });
  const { read, scopeGenAtRender } = useReadBiosPassword(equipmentId);
  const [view, setView] = useState<BiosView>({ phase: 'idle' });
  // Hai lần bấm có thể tới trước khi nút kịp khóa.
  const readingRef = useRef(false);

  // Nút vừa bấm bị khóa trong lúc đọc rồi mất khi đọc xong, tiêu điểm sẽ rơi ra ngoài hộp.
  const closeRef = useRef<HTMLButtonElement>(null);
  const revealRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (view.phase === 'shown') {
      closeRef.current?.focus();
    } else if (view.phase === 'failed') {
      revealRef.current?.focus();
    }
  }, [view.phase]);

  const reveal = async () => {
    if (readingRef.current) {
      return;
    }
    readingRef.current = true;
    setView({ phase: 'loading' });
    const result = await read({ expectedScope: scopeGenAtRender }).finally(() => {
      readingRef.current = false;
    });
    switch (result.status) {
      case 'succeeded':
        setView({ phase: 'shown', value: result.biosPassword });
        break;
      case 'error':
        setView({ phase: 'failed', error: result.error });
        break;
      case 'stale':
        // Phiên chưa sẵn sàng thì chưa đọc gì, nên cho bấm lại.
        setView({ phase: 'idle' });
        break;
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={t('equipment-detail:bios.title')}
      centered
      radius="lg"
      size={isDesktop ? 'md' : 'calc(100vw - 2rem)'}
      withCloseButton={false}
    >
      <Stack gap="md">
        <Text size="sm">{t('equipment-detail:bios.logged')}</Text>
        {view.phase === 'failed' ? (
          <AdminAlert variant="danger">{translateApiError(t, view.error)}</AdminAlert>
        ) : null}
        {view.phase === 'shown' ? (
          view.value === null ? (
            <Text>{t('equipment-detail:bios.none')}</Text>
          ) : (
            <Text
              component="pre"
              data-testid="bios-password"
              ff="monospace"
              size="lg"
              m={0}
              translate="no"
              style={{
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                backgroundColor: tokens.colors.background,
                border: `1px solid ${tokens.colors.border}`,
                borderRadius: tokens.rounded.sm,
                padding: tokens.spacing.sm,
              }}
            >
              {view.value}
            </Text>
          )
        ) : null}
        <Group justify="flex-end" wrap="wrap" gap="sm">
          <Button
            ref={closeRef}
            type="button"
            variant="default"
            className="vpm-touch-control"
            onClick={onClose}
          >
            {t('common:close')}
          </Button>
          {view.phase !== 'shown' ? (
            <Button
              ref={revealRef}
              type="button"
              className="vpm-touch-control"
              loading={view.phase === 'loading'}
              onClick={() => void reveal()}
            >
              {t(view.phase === 'failed' ? 'common:retry' : 'equipment-detail:bios.reveal')}
            </Button>
          ) : null}
        </Group>
      </Stack>
    </Modal>
  );
}
