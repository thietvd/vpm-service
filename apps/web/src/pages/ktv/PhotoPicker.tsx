import {
  ActionIcon,
  Alert,
  Box,
  Button,
  Card,
  Group,
  Modal,
  SimpleGrid,
  Stack,
  Text,
} from '@mantine/core';
import { IconCamera, IconTrash } from '@tabler/icons-react';
import {
  ApiRequestError,
  DEMO_PHOTO_SAMPLES,
  type DemoPhotoSample,
  type TicketFile,
} from '@vpm/api-client';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { DemoSlot } from '../../demo-bridge';
import { useAddPhoto, useDeletePhoto } from '../../queries/tickets';
import { tokens } from '../../theme/tokens.gen';

export interface PhotoPickerProps {
  ticketId: number;
  files: readonly TicketFile[];
  editable: boolean;
}

function isDemoPhotoSample(value: string): value is DemoPhotoSample {
  return (DEMO_PHOTO_SAMPLES as readonly string[]).includes(value);
}

export function PhotoPicker({ ticketId, files, editable }: PhotoPickerProps) {
  const { t } = useTranslation(['ktv', 'ticket', 'errors', 'common']);
  const addPhotoMutation = useAddPhoto();
  const deletePhotoMutation = useDeletePhoto();

  const [modalOpen, setModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<number | null>(null);
  const idemRef = useRef<{ sample: DemoPhotoSample; key: string } | null>(null);

  const handlePick = (sample: string) => {
    if (!isDemoPhotoSample(sample)) {
      return;
    }
    setErrorMessage(null);
    if (!idemRef.current || idemRef.current.sample !== sample) {
      idemRef.current = { sample, key: crypto.randomUUID() };
    }
    const idempotencyKey = idemRef.current.key;
    void (async () => {
      try {
        await addPhotoMutation.mutateAsync({
          id: ticketId,
          input: { kind: 'PHOTO', sample },
          idempotencyKey,
        });
        idemRef.current = null;
        setModalOpen(false);
      } catch (err) {
        if (err instanceof ApiRequestError) {
          if (err.code === 'CONFLICT' && err.details?.['field'] === 'sample') {
            idemRef.current = null;
            setErrorMessage(t('ktv:photos.duplicateError'));
          } else {
            setErrorMessage(t(`errors:${err.code}`, { defaultValue: t('errors:UNKNOWN') }));
          }
        } else {
          setErrorMessage(t('errors:UNKNOWN'));
        }
        setModalOpen(false);
      }
    })();
  };

  const handleDelete = async (fileId: number) => {
    setErrorMessage(null);
    setDeletingFileId(fileId);
    try {
      await deletePhotoMutation.mutateAsync({ id: ticketId, file_id: fileId });
    } catch (err) {
      const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
      setErrorMessage(t(`errors:${code}`, { defaultValue: t('errors:UNKNOWN') }));
    } finally {
      setDeletingFileId(null);
    }
  };

  return (
    <Card
      data-testid="ktv-photo-picker"
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
      }}
    >
      <Stack gap="md">
        <Group justify="space-between" align="center" wrap="wrap" gap="sm">
          <Text
            fw={tokens.typography['title-md'].fontWeight}
            style={{ fontSize: tokens.typography['title-md'].fontSize, color: tokens.colors.text }}
          >
            {t('ktv:photos.title')}
          </Text>

          {editable ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="vpm-touch-control"
              leftSection={<IconCamera size={16} aria-hidden="true" />}
              loading={addPhotoMutation.isPending}
              onClick={() => {
                setErrorMessage(null);
                setModalOpen(true);
              }}
            >
              {t('ticket:buttons.TAKE_PHOTO')}
            </Button>
          ) : null}
        </Group>

        {errorMessage ? (
          <Alert
            role="alert"
            radius="md"
            styles={{
              root: {
                backgroundColor: tokens.components['alert-danger'].backgroundColor,
                color: tokens.components['alert-danger'].textColor,
                padding: tokens.components['alert-danger'].padding,
              },
              message: {
                color: tokens.components['alert-danger'].textColor,
              },
            }}
          >
            {errorMessage}
          </Alert>
        ) : null}

        {files.length === 0 ? (
          <EmptyState message={t('ktv:photos.empty')} />
        ) : (
          <SimpleGrid cols={2} spacing="sm">
            {files.map((file, idx) => (
              <Box
                key={file.id}
                data-testid={`attached-photo-${file.sample}`}
                style={{
                  position: 'relative',
                  borderRadius: tokens.rounded.lg,
                  border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
                  overflow: 'hidden',
                  backgroundColor: tokens.colors.background,
                }}
              >
                <Box style={{ aspectRatio: '4 / 3', width: '100%' }}>
                  <img
                    src={file.url}
                    alt={t('ktv:photos.photoAlt', { index: idx + 1 })}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      display: 'block',
                    }}
                  />
                </Box>

                {editable ? (
                  <Group
                    justify="flex-end"
                    p="xs"
                    style={{ backgroundColor: tokens.colors.surface }}
                  >
                    <ActionIcon
                      type="button"
                      variant="outline"
                      color="red"
                      size="lg"
                      className="vpm-touch-control"
                      data-testid={`delete-photo-${file.sample}`}
                      loading={deletingFileId === file.id}
                      aria-label={t('ktv:photos.deletePhoto', { index: idx + 1 })}
                      onClick={() => {
                        void handleDelete(file.id);
                      }}
                    >
                      <IconTrash size={18} aria-hidden="true" />
                    </ActionIcon>
                  </Group>
                ) : null}
              </Box>
            ))}
          </SimpleGrid>
        )}

        <Modal
          opened={modalOpen}
          onClose={() => setModalOpen(false)}
          title={t('ktv:photos.modalTitle')}
          radius="lg"
          closeButtonProps={{
            'aria-label': t('common:close'),
            className: 'vpm-touch-control',
          }}
        >
          <DemoSlot name="photo-source" onPick={handlePick} />
        </Modal>
      </Stack>
    </Card>
  );
}
