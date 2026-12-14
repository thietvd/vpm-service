import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Group,
  NumberInput,
  Select,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { IconMinus, IconPlus, IconTrash } from '@tabler/icons-react';
import {
  ApiRequestError,
  TICKET_PART_KINDS,
  type TicketPart,
  type TicketPartKind,
} from '@vpm/api-client';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState } from '../../components/EmptyState';
import { useAddPart, useDeletePart } from '../../queries/tickets';
import { tokens } from '../../theme/tokens.gen';

export interface PartsEditorProps {
  ticketId: number;
  parts: readonly TicketPart[];
  editable: boolean;
  disabled?: boolean;
}

export function PartsEditor({ ticketId, parts, editable, disabled = false }: PartsEditorProps) {
  const { t } = useTranslation(['ktv', 'ticket', 'errors']);
  const addPartMutation = useAddPart();
  const deletePartMutation = useDeletePart();

  const [formOpen, setFormOpen] = useState(false);
  const [kind, setKind] = useState<TicketPartKind>('REPLACE');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [qty, setQty] = useState<number>(1);
  const [serialNo, setSerialNo] = useState('');
  const [moduleLevel, setModuleLevel] = useState('');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [deletingPartId, setDeletingPartId] = useState<number | null>(null);

  const idemRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const isLocked = disabled || addPartMutation.isPending || deletingPartId !== null;

  const kindOptions = TICKET_PART_KINDS.map((k) => ({
    value: k,
    label: t(`ktv:parts.kind.${k}`),
  }));

  const inputStyles = {
    input: {
      fontSize: tokens.typography['body-lg'].fontSize,
    },
    label: {
      fontSize: tokens.typography['label-md'].fontSize,
      fontWeight: tokens.typography['label-md'].fontWeight,
      color: tokens.colors.text,
      marginBottom: tokens.spacing.xs,
    },
  };

  const resetForm = () => {
    setKind('REPLACE');
    setCode('');
    setDescription('');
    setQty(1);
    setSerialNo('');
    setModuleLevel('');
    setErrorCode(null);
    setValidationError(null);
    idemRef.current = null;
    setFormOpen(false);
  };

  const handleSavePart = async () => {
    if (isLocked) {
      return;
    }
    setErrorCode(null);
    setValidationError(null);

    const trimmedCode = code.trim();
    const trimmedDesc = description.trim();
    if (!trimmedCode || !trimmedDesc || !Number.isInteger(qty) || qty < 1) {
      setValidationError(t('ktv:process.requiredError'));
      return;
    }

    const input = {
      kind,
      sparepart_code: trimmedCode,
      description: trimmedDesc,
      qty,
      serial_no: serialNo.trim() || null,
      module_level: moduleLevel.trim() || null,
    };

    const fingerprint = JSON.stringify(input);
    if (!idemRef.current || idemRef.current.fingerprint !== fingerprint) {
      idemRef.current = { fingerprint, key: crypto.randomUUID() };
    }

    try {
      await addPartMutation.mutateAsync({
        id: ticketId,
        input,
        idempotencyKey: idemRef.current.key,
      });
      resetForm();
    } catch (err) {
      setErrorCode(err instanceof ApiRequestError ? err.code : 'UNKNOWN');
    }
  };

  const handleDeletePart = async (partId: number) => {
    if (isLocked) {
      return;
    }
    setErrorCode(null);
    setDeletingPartId(partId);
    try {
      await deletePartMutation.mutateAsync({ id: ticketId, part_id: partId });
    } catch (err) {
      setErrorCode(err instanceof ApiRequestError ? err.code : 'UNKNOWN');
    } finally {
      setDeletingPartId(null);
    }
  };

  return (
    <Card
      data-testid="ktv-parts-editor"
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
            {t('ktv:parts.title')}
          </Text>

          {editable && !formOpen ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="vpm-touch-control"
              disabled={isLocked}
              leftSection={<IconPlus size={16} aria-hidden="true" />}
              onClick={() => {
                setErrorCode(null);
                setValidationError(null);
                setFormOpen(true);
              }}
            >
              {t('ticket:buttons.ADD_PART')}
            </Button>
          ) : null}
        </Group>

        {errorCode ? (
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
            {t(`errors:${errorCode}`, { defaultValue: t('errors:UNKNOWN') })}
          </Alert>
        ) : null}

        {editable && formOpen ? (
          <Stack
            gap="sm"
            p="md"
            style={{
              backgroundColor: tokens.colors.background,
              borderRadius: tokens.rounded.md,
              border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
            }}
          >
            <Select
              label={t('ktv:parts.kindLabel')}
              data={kindOptions}
              value={kind}
              disabled={isLocked}
              allowDeselect={false}
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(val) => {
                if (val === 'FAULTY' || val === 'REPLACE') {
                  setKind(val);
                }
              }}
            />

            <TextInput
              label={t('ktv:parts.codeLabel')}
              placeholder={t('ktv:parts.codePlaceholder')}
              value={code}
              disabled={isLocked}
              withAsterisk
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(event) => setCode(event.currentTarget.value)}
            />

            <TextInput
              label={t('ktv:parts.descriptionLabel')}
              placeholder={t('ktv:parts.descriptionPlaceholder')}
              value={description}
              disabled={isLocked}
              withAsterisk
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(event) => setDescription(event.currentTarget.value)}
            />

            <Stack gap="xs">
              <Text
                component="label"
                htmlFor="ktv-part-qty-input"
                style={{
                  fontSize: tokens.typography['label-md'].fontSize,
                  fontWeight: tokens.typography['label-md'].fontWeight,
                  color: tokens.colors.text,
                }}
              >
                {t('ktv:parts.qtyLabel')}
              </Text>
              <Group gap="xs" align="center" wrap="nowrap">
                <ActionIcon
                  type="button"
                  variant="default"
                  size="lg"
                  className="vpm-touch-control"
                  disabled={isLocked || qty <= 1}
                  aria-label={t('ktv:parts.decreaseQty')}
                  onClick={() => setQty((prev) => Math.max(1, prev - 1))}
                >
                  <IconMinus size={18} aria-hidden="true" />
                </ActionIcon>

                <NumberInput
                  id="ktv-part-qty-input"
                  aria-label={t('ktv:parts.qtyLabel')}
                  value={qty}
                  min={1}
                  step={1}
                  allowDecimal={false}
                  hideControls
                  inputMode="numeric"
                  disabled={isLocked}
                  style={{ flex: 1 }}
                  classNames={{ input: 'vpm-touch-input' }}
                  styles={{
                    input: {
                      fontSize: tokens.typography['body-lg'].fontSize,
                      textAlign: 'center',
                      fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                    },
                  }}
                  onChange={(val) => {
                    const parsed = typeof val === 'number' ? val : Number(val);
                    if (Number.isFinite(parsed) && parsed >= 1) {
                      setQty(Math.trunc(parsed));
                    }
                  }}
                />

                <ActionIcon
                  type="button"
                  variant="default"
                  size="lg"
                  className="vpm-touch-control"
                  disabled={isLocked}
                  aria-label={t('ktv:parts.increaseQty')}
                  onClick={() => setQty((prev) => prev + 1)}
                >
                  <IconPlus size={18} aria-hidden="true" />
                </ActionIcon>
              </Group>
            </Stack>

            <TextInput
              label={t('ktv:parts.serialLabel')}
              placeholder={t('ktv:parts.serialPlaceholder')}
              value={serialNo}
              disabled={isLocked}
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(event) => setSerialNo(event.currentTarget.value)}
            />

            <TextInput
              label={t('ktv:parts.moduleLevelLabel')}
              placeholder={t('ktv:parts.moduleLevelPlaceholder')}
              value={moduleLevel}
              disabled={isLocked}
              classNames={{ input: 'vpm-touch-input' }}
              styles={inputStyles}
              onChange={(event) => setModuleLevel(event.currentTarget.value)}
            />

            {validationError ? (
              <Text
                style={{
                  fontSize: tokens.typography['body-sm'].fontSize,
                  color: tokens.colors.danger,
                }}
              >
                {validationError}
              </Text>
            ) : null}

            <Group justify="flex-end" gap="sm" wrap="wrap">
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                disabled={isLocked}
                onClick={resetForm}
              >
                {t('ktv:parts.cancel')}
              </Button>
              <Button
                type="button"
                className="vpm-touch-control"
                loading={addPartMutation.isPending}
                disabled={isLocked}
                onClick={() => {
                  void handleSavePart();
                }}
              >
                {t('ktv:parts.savePart')}
              </Button>
            </Group>
          </Stack>
        ) : null}

        {parts.length === 0 ? (
          <EmptyState message={t('ktv:parts.empty')} />
        ) : (
          <Stack gap="sm">
            {parts.map((part) => (
              <Group
                key={part.id}
                data-testid={`part-item-${part.sparepart_code}`}
                justify="space-between"
                align="flex-start"
                wrap="nowrap"
                p="sm"
                style={{
                  borderRadius: tokens.rounded.md,
                  border: `${tokens.components.divider.height} solid ${tokens.colors.border}`,
                }}
              >
                <Stack gap="xs" style={{ minWidth: 0, flex: 1 }}>
                  <Group gap="xs" wrap="wrap">
                    <Badge
                      variant="filled"
                      styles={{
                        root: {
                          backgroundColor:
                            part.kind === 'REPLACE'
                              ? tokens.colors['info-soft']
                              : tokens.colors['warning-soft'],
                          color:
                            part.kind === 'REPLACE' ? tokens.colors.info : tokens.colors.warning,
                          borderRadius: tokens.rounded.full,
                          textTransform: 'none',
                        },
                      }}
                    >
                      {t(`ktv:parts.kind.${part.kind}`)}
                    </Badge>
                    <Text
                      fw={tokens.typography['code-sm'].fontWeight}
                      style={{
                        fontFamily: tokens.typography['code-sm'].fontFamily,
                        fontSize: tokens.typography['code-sm'].fontSize,
                      }}
                    >
                      {part.sparepart_code}
                    </Text>
                    <Text
                      style={{
                        fontSize: tokens.typography['body-sm'].fontSize,
                        color: tokens.colors.muted,
                        fontFeatureSettings: tokens.typography['data-md'].fontFeature,
                      }}
                    >
                      {t('ktv:parts.qtyDisplay', { qty: part.qty })}
                    </Text>
                  </Group>
                  <Text style={{ fontSize: tokens.typography['body-md'].fontSize }}>
                    {part.description}
                  </Text>
                  {part.serial_no || part.module_level ? (
                    <Text
                      style={{
                        fontSize: tokens.typography['body-sm'].fontSize,
                        color: tokens.colors.muted,
                      }}
                    >
                      {[part.serial_no, part.module_level].filter(Boolean).join(' · ')}
                    </Text>
                  ) : null}
                </Stack>

                {editable ? (
                  <ActionIcon
                    type="button"
                    variant="outline"
                    color="red"
                    size="lg"
                    className="vpm-touch-control"
                    loading={deletingPartId === part.id}
                    disabled={isLocked}
                    aria-label={t('ktv:parts.deletePart', { code: part.sparepart_code })}
                    onClick={() => {
                      void handleDeletePart(part.id);
                    }}
                  >
                    <IconTrash size={18} aria-hidden="true" />
                  </ActionIcon>
                ) : null}
              </Group>
            ))}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
