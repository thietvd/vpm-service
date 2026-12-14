import {
  Alert,
  Button,
  Card,
  Checkbox,
  Divider,
  Group,
  Select,
  SimpleGrid,
  Stack,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertCircle, IconArrowLeft } from '@tabler/icons-react';
import {
  ApiRequestError,
  hasForbiddenContactData,
  MASKED_PHONE_RE,
  TICKET_TOWERS,
  type CreateTicketInput,
  type EquipmentItem,
  type TicketTower,
} from '@vpm/api-client';
import { TICKET_TYPE, type TicketType } from '@vpm/shared';
import { missingCreateFields } from '@vpm/ticket-rules';
import { useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { useListEquipment } from '../../queries/equipment';
import { useCreateTicket } from '../../queries/tickets';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDate } from './format';

type FieldName =
  | 'equipment_id'
  | 'station_id'
  | 'ticket_type'
  | 'tower'
  | 'contact_name'
  | 'contact_phone'
  | 'fault_description';

type FieldErrors = Partial<Record<FieldName, string>>;

function FieldErrorText({ field, message }: { field: FieldName; message?: string }) {
  if (!message) {
    return null;
  }
  return (
    <Text size="xs" c={tokens.colors.danger} data-field-error={field} role="alert" mt="xs">
      {message}
    </Text>
  );
}

export function TicketCreatePage() {
  const { t, i18n } = useTranslation(['coord', 'ticket', 'common', 'errors']);
  const navigate = useNavigate();

  const defaultPhone = i18n.exists('demo:phone') ? i18n.t('demo:phone') : '';

  const [equipmentIdStr, setEquipmentIdStr] = useState<string | null>(null);
  const [ticketType, setTicketType] = useState<TicketType>(TICKET_TYPE.CORRECTIVE);
  const [tower, setTower] = useState<TicketTower | null>(null);
  const [contactName, setContactName] = useState('');
  const [contactPhone, setContactPhone] = useState(defaultPhone);
  const [isPhoneCall, setIsPhoneCall] = useState(false);
  const [faultDescription, setFaultDescription] = useState('');

  const [touched, setTouched] = useState<Partial<Record<FieldName, boolean>>>({});
  const [submittedOnce, setSubmittedOnce] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [formAlert, setFormAlert] = useState<string | null>(null);

  const idempotencyKeyRef = useRef<string | null>(null);

  const equipmentQuery = useListEquipment({ page_size: 200 });
  const createMutation = useCreateTicket();

  const equipmentMap = useMemo(() => {
    const map = new Map<number, EquipmentItem>();
    for (const eq of equipmentQuery.data?.items ?? []) {
      map.set(eq.id, eq);
    }
    return map;
  }, [equipmentQuery.data?.items]);

  const selectedEquipment: EquipmentItem | null = useMemo(() => {
    if (!equipmentIdStr) {
      return null;
    }
    const id = Number(equipmentIdStr);
    return equipmentMap.get(id) ?? null;
  }, [equipmentIdStr, equipmentMap]);

  const requiresTower = useMemo(() => {
    if (!selectedEquipment) {
      return false;
    }
    return missingCreateFields(
      {
        equipment_id: selectedEquipment.id,
        station_id: selectedEquipment.station_id,
        contact_name: 'x',
        ticket_type: ticketType,
        fault_description: 'x',
        equipment_type: selectedEquipment.equipment_type,
        tower: null,
      },
      { manual: true },
    ).includes('tower');
  }, [selectedEquipment, ticketType]);

  const resetAttempt = (clearField?: FieldName) => {
    idempotencyKeyRef.current = null;
    setFormAlert(null);
    if (clearField) {
      setServerErrors((prev) => {
        if (!(clearField in prev)) {
          return prev;
        }
        const next = { ...prev };
        delete next[clearField];
        return next;
      });
    }
  };

  const computeValidationErrors = (): FieldErrors => {
    const errors: FieldErrors = {};
    const missing = missingCreateFields(
      {
        equipment_id: selectedEquipment?.id ?? null,
        station_id: selectedEquipment?.station_id ?? null,
        contact_name: contactName,
        contact_phone: contactPhone,
        ticket_type: ticketType,
        fault_description: faultDescription,
        equipment_type: selectedEquipment?.equipment_type ?? null,
        tower: requiresTower ? tower : null,
      },
      { manual: true },
    );

    for (const key of missing) {
      if (
        key === 'equipment_id' ||
        key === 'station_id' ||
        key === 'ticket_type' ||
        key === 'contact_name' ||
        key === 'fault_description' ||
        key === 'tower'
      ) {
        errors[key] = t(`coord:create.errors.${key}`);
      }
    }

    const trimmedPhone = contactPhone.trim();
    if (trimmedPhone.length > 0 && !MASKED_PHONE_RE.test(trimmedPhone)) {
      errors.contact_phone = t('coord:create.errors.contact_phone');
    }

    if (contactName.trim().length > 0 && hasForbiddenContactData(contactName)) {
      errors.contact_name = t('coord:create.errors.forbiddenContact');
    }

    if (faultDescription.trim().length > 0 && hasForbiddenContactData(faultDescription)) {
      errors.fault_description = t('coord:create.errors.forbiddenContact');
    }

    return errors;
  };

  const clientErrors = computeValidationErrors();

  const visibleError = (field: FieldName): string | undefined => {
    if (serverErrors[field]) {
      return serverErrors[field];
    }
    if (submittedOnce || touched[field]) {
      return clientErrors[field];
    }
    return undefined;
  };

  const handleEquipmentChange = (nextVal: string | null) => {
    resetAttempt('equipment_id');
    setEquipmentIdStr(nextVal);
    setTouched((prev) => ({ ...prev, equipment_id: true }));

    const nextEq = nextVal ? (equipmentMap.get(Number(nextVal)) ?? null) : null;
    const nextNeedsTower = nextEq
      ? missingCreateFields(
          {
            equipment_id: nextEq.id,
            station_id: nextEq.station_id,
            contact_name: 'x',
            ticket_type: ticketType,
            fault_description: 'x',
            equipment_type: nextEq.equipment_type,
            tower: null,
          },
          { manual: true },
        ).includes('tower')
      : false;
    if (!nextNeedsTower) {
      setTower(null);
      resetAttempt('tower');
    }
  };

  const handleTicketTypeChange = (nextVal: string | null) => {
    const parsed = Number(nextVal);
    if (parsed !== TICKET_TYPE.CORRECTIVE && parsed !== TICKET_TYPE.PREVENTIVE) {
      return;
    }
    resetAttempt('ticket_type');
    setTicketType(parsed);
    const nextNeedsTower = selectedEquipment
      ? missingCreateFields(
          {
            equipment_id: selectedEquipment.id,
            station_id: selectedEquipment.station_id,
            contact_name: 'x',
            ticket_type: parsed,
            fault_description: 'x',
            equipment_type: selectedEquipment.equipment_type,
            tower: null,
          },
          { manual: true },
        ).includes('tower')
      : false;
    if (!nextNeedsTower) {
      setTower(null);
      resetAttempt('tower');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmittedOnce(true);
    setServerErrors({});
    setFormAlert(null);

    const errors = computeValidationErrors();
    if (Object.keys(errors).length > 0 || !selectedEquipment) {
      return;
    }

    const payload: CreateTicketInput = {
      equipment_id: selectedEquipment.id,
      contact_name: contactName.trim(),
      contact_phone: contactPhone.trim().length > 0 ? contactPhone.trim() : null,
      ticket_type: ticketType,
      fault_description: faultDescription.trim(),
      tower: requiresTower ? tower : null,
      source: isPhoneCall ? 'PHONE' : 'MANUAL',
    };

    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = crypto.randomUUID();
    }

    try {
      const created = await createMutation.mutateAsync({
        input: payload,
        idempotencyKey: idempotencyKeyRef.current,
      });
      notifications.show({
        color: 'green',
        message: t('coord:create.success', { ticketNo: created.ticket_no }),
      });
      void navigate(`/ticket/${created.id}`);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError) {
        const issues = Array.isArray(err.details?.['issues'])
          ? (err.details['issues'] as Array<{ path?: unknown[] }>)
          : [];
        const mapped: FieldErrors = {};
        for (const issue of issues) {
          const rawField = issue.path?.[0];
          if (
            rawField === 'equipment_id' ||
            rawField === 'station_id' ||
            rawField === 'ticket_type' ||
            rawField === 'tower' ||
            rawField === 'contact_name' ||
            rawField === 'contact_phone' ||
            rawField === 'fault_description'
          ) {
            mapped[rawField] = t(`coord:create.errors.${rawField}`);
          }
        }
        if (Object.keys(mapped).length > 0) {
          setServerErrors(mapped);
          return;
        }
        setFormAlert(t(`errors:${err.code}`, { defaultValue: t('errors:UNKNOWN') }));
      } else {
        setFormAlert(t('errors:UNKNOWN'));
      }
    }
  };

  const equipmentOptions = useMemo(() => {
    return (equipmentQuery.data?.items ?? []).map((eq) => ({
      value: String(eq.id),
      label: eq.terminal_no
        ? t('coord:create.equipmentOption', {
            serial: eq.serial_no,
            terminal: eq.terminal_no,
            type: eq.equipment_type,
            branch: eq.branch_name,
          })
        : t('coord:create.equipmentOptionNoTerminal', {
            serial: eq.serial_no,
            type: eq.equipment_type,
            branch: eq.branch_name,
          }),
    }));
  }, [equipmentQuery.data?.items, t]);

  const ticketTypeOptions = [
    { value: String(TICKET_TYPE.CORRECTIVE), label: t('coord:ticketTypes.1') },
    { value: String(TICKET_TYPE.PREVENTIVE), label: t('coord:ticketTypes.2') },
  ];

  const towerOptions = TICKET_TOWERS.map((tw) => ({
    value: tw,
    label: t(`coord:towers.${tw}`),
  }));

  const dash = t('ticket:emptyValue');
  const dangerToken = tokens.components['alert-danger'];

  if (equipmentQuery.isLoading) {
    return <LoadingState rows={6} />;
  }

  if (equipmentQuery.isError) {
    return (
      <ErrorState
        error={equipmentQuery.error}
        onRetry={() => {
          void equipmentQuery.refetch();
        }}
      />
    );
  }

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Stack gap={0}>
          <Title order={1}>{t('coord:create.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('coord:create.subtitle')}
          </Text>
        </Stack>

        <Button
          component={Link}
          to="/ticket"
          variant="default"
          leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
          className="vpm-touch-control"
        >
          {t('coord:tickets.actions.back')}
        </Button>
      </Group>

      <form
        noValidate
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <Stack gap="lg">
          {formAlert ? (
            <Alert
              role="alert"
              icon={<IconAlertCircle size={18} aria-hidden="true" />}
              styles={{
                root: {
                  backgroundColor: dangerToken.backgroundColor,
                  color: dangerToken.textColor,
                  borderRadius: dangerToken.rounded,
                  padding: dangerToken.padding,
                },
                message: { color: dangerToken.textColor },
                icon: { color: dangerToken.textColor },
              }}
            >
              {formAlert}
            </Alert>
          ) : null}

          <Card
            style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
          >
            <Stack gap="md">
              <Title order={3}>{t('coord:create.equipmentSection')}</Title>

              <div>
                <Select
                  label={t('coord:create.equipmentLabel')}
                  placeholder={t('coord:create.equipmentPlaceholder')}
                  data={equipmentOptions}
                  value={equipmentIdStr}
                  searchable
                  clearable
                  required
                  error={Boolean(visibleError('equipment_id') || visibleError('station_id'))}
                  onChange={handleEquipmentChange}
                />
                <FieldErrorText
                  field="equipment_id"
                  message={visibleError('equipment_id') ?? visibleError('station_id')}
                />
              </div>

              {selectedEquipment ? (
                <>
                  <Divider color={tokens.colors.border} />
                  <Text
                    size="xs"
                    fw={tokens.typography['label-sm'].fontWeight}
                    c={tokens.colors.muted}
                  >
                    {t('coord:create.equipmentAutoFilled')}
                  </Text>
                  <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="md">
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.station_id')}
                      </Text>
                      <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
                        {selectedEquipment.station_name}
                      </Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.customer_name')}
                      </Text>
                      <Text size="sm">{selectedEquipment.customer_name}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.branch_name')}
                      </Text>
                      <Text size="sm">{selectedEquipment.branch_name}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.branch_address')}
                      </Text>
                      <Text size="sm">{selectedEquipment.branch_address}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.equipment_type')}
                      </Text>
                      <Text size="sm">{selectedEquipment.equipment_type}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('coord:create.equipmentModel')}
                      </Text>
                      <Text size="sm">{selectedEquipment.model}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.serial_no')}
                      </Text>
                      <Text
                        size="sm"
                        style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}
                      >
                        {selectedEquipment.serial_no}
                      </Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.terminal_no')}
                      </Text>
                      <Text
                        size="sm"
                        style={{ fontFamily: tokens.typography['code-sm'].fontFamily }}
                      >
                        {selectedEquipment.terminal_no ?? dash}
                      </Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.warranty_end')}
                      </Text>
                      <Text
                        size="sm"
                        style={{ fontFeatureSettings: tokens.typography['data-md'].fontFeature }}
                      >
                        {formatVnDate(selectedEquipment.warranty_end, dash)}
                      </Text>
                    </Stack>
                  </SimpleGrid>
                </>
              ) : null}
            </Stack>
          </Card>

          <Card
            style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
          >
            <Stack gap="md">
              <Title order={3}>{t('coord:create.ticketSection')}</Title>

              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                <div>
                  <Select
                    label={t('coord:create.ticketTypeLabel')}
                    data={ticketTypeOptions}
                    value={String(ticketType)}
                    allowDeselect={false}
                    required
                    error={Boolean(visibleError('ticket_type'))}
                    onChange={handleTicketTypeChange}
                  />
                  <FieldErrorText field="ticket_type" message={visibleError('ticket_type')} />
                </div>

                {requiresTower ? (
                  <div>
                    <Select
                      label={t('coord:create.towerLabel')}
                      placeholder={t('coord:create.towerPlaceholder')}
                      description={t('coord:create.towerDescription')}
                      data={towerOptions}
                      value={tower}
                      required
                      error={Boolean(visibleError('tower'))}
                      onChange={(val) => {
                        resetAttempt('tower');
                        setTower(val === 'LEFT' || val === 'RIGHT' ? val : null);
                        setTouched((prev) => ({ ...prev, tower: true }));
                      }}
                    />
                    <FieldErrorText field="tower" message={visibleError('tower')} />
                  </div>
                ) : null}
              </SimpleGrid>

              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                <div>
                  <TextInput
                    label={t('coord:create.contactNameLabel')}
                    placeholder={t('coord:create.contactNamePlaceholder')}
                    value={contactName}
                    required
                    error={Boolean(visibleError('contact_name'))}
                    onChange={(e) => {
                      resetAttempt('contact_name');
                      setContactName(e.currentTarget.value);
                      setTouched((prev) => ({ ...prev, contact_name: true }));
                    }}
                  />
                  <FieldErrorText field="contact_name" message={visibleError('contact_name')} />
                </div>

                <div>
                  <TextInput
                    label={t('coord:create.contactPhoneLabel')}
                    placeholder={t('coord:create.contactPhonePlaceholder')}
                    value={contactPhone}
                    error={Boolean(visibleError('contact_phone'))}
                    onChange={(e) => {
                      resetAttempt('contact_phone');
                      setContactPhone(e.currentTarget.value);
                      setTouched((prev) => ({ ...prev, contact_phone: true }));
                    }}
                  />
                  <FieldErrorText field="contact_phone" message={visibleError('contact_phone')} />
                </div>
              </SimpleGrid>

              <Checkbox
                label={t('coord:create.phoneSourceLabel')}
                checked={isPhoneCall}
                onChange={(e) => {
                  resetAttempt();
                  setIsPhoneCall(e.currentTarget.checked);
                }}
              />

              <div>
                <Textarea
                  label={t('coord:create.faultDescriptionLabel')}
                  placeholder={t('coord:create.faultDescriptionPlaceholder')}
                  minRows={4}
                  value={faultDescription}
                  required
                  error={Boolean(visibleError('fault_description'))}
                  onChange={(e) => {
                    resetAttempt('fault_description');
                    setFaultDescription(e.currentTarget.value);
                    setTouched((prev) => ({ ...prev, fault_description: true }));
                  }}
                />
                <FieldErrorText
                  field="fault_description"
                  message={visibleError('fault_description')}
                />
              </div>

              <Group justify="flex-end" gap="sm">
                <Button
                  component={Link}
                  to="/ticket"
                  variant="default"
                  disabled={createMutation.isPending}
                  className="vpm-touch-control"
                >
                  {t('coord:create.cancel')}
                </Button>
                <Button
                  type="submit"
                  loading={createMutation.isPending}
                  className="vpm-touch-control"
                >
                  {t('coord:create.submit')}
                </Button>
              </Group>
            </Stack>
          </Card>
        </Stack>
      </form>
    </Stack>
  );
}
