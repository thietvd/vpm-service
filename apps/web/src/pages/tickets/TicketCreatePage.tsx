import {
  Alert,
  Button,
  Card,
  Checkbox,
  Divider,
  Group,
  Input,
  Loader,
  Radio,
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
  TICKET_TOWERS,
  type CreateTicketInput,
  type TicketTower,
} from '@vpm/api-client';
import {
  TICKET_TYPE,
  type EquipmentListItemDto,
  type ListEquipmentQuery,
  type TicketType,
} from '@vpm/shared';
import { missingCreateFields } from '@vpm/ticket-rules';
import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { useListEquipment } from '../../queries/equipment';
import { useCreateTicket } from '../../queries/tickets';
import { tokens } from '../../theme/tokens.gen';
import { formatVnDate } from './format';

type EquipmentLookupMode = 'serial_no' | 'terminal_no';

type FieldName =
  | 'equipment_id'
  | 'station_id'
  | 'ticket_type'
  | 'tower'
  | 'contact_name'
  | 'contact_phone'
  | 'fault_description';

type FieldErrors = Partial<Record<FieldName, string>>;

const EQUIPMENT_PAGE_SIZE = 20;
const MAX_CONTACT_NAME_LENGTH = 200;
const MAX_FAULT_DESCRIPTION_LENGTH = 2000;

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

  const [lookupMode, setLookupMode] = useState<EquipmentLookupMode>('serial_no');
  const [searchText, setSearchText] = useState('');
  const [lookupTerm, setLookupTerm] = useState('');
  const [eqPage, setEqPage] = useState(1);
  const [selectedEquipment, setSelectedEquipment] = useState<EquipmentListItemDto | null>(null);
  const [isEquipmentFocused, setIsEquipmentFocused] = useState(false);
  const [hasLoadedEquipmentOnce, setHasLoadedEquipmentOnce] = useState(false);
  const [paginationSnapshot, setPaginationSnapshot] = useState<{
    key: string;
    total: number;
  } | null>(null);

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
  const selectInputRef = useRef<HTMLInputElement | null>(null);
  const equipmentInputId = useId();

  const dash = t('ticket:emptyValue');

  const formatEquipmentOption = (eq: EquipmentListItemDto): string =>
    eq.terminal_no
      ? t('coord:create.equipmentOption', {
          serial: eq.serial_no,
          terminal: eq.terminal_no,
          type: eq.equipment_type,
          branch: eq.branch?.name ?? dash,
        })
      : t('coord:create.equipmentOptionNoTerminal', {
          serial: eq.serial_no,
          type: eq.equipment_type,
          branch: eq.branch?.name ?? dash,
        });

  const selectedOptionLabel = selectedEquipment ? formatEquipmentOption(selectedEquipment) : '';
  const showWrappedEquipmentValue =
    !isEquipmentFocused && selectedEquipment !== null && searchText === selectedOptionLabel;

  const trimmedLookup = lookupTerm.trim();
  const queryScopeKey = `${lookupMode}:${trimmedLookup}`;

  const equipmentQueryParams = useMemo<Partial<ListEquipmentQuery>>(() => {
    const q: Partial<ListEquipmentQuery> = {
      page: eqPage,
      page_size: EQUIPMENT_PAGE_SIZE,
    };
    if (trimmedLookup.length > 0) {
      if (lookupMode === 'serial_no') {
        q.serial_no = trimmedLookup;
      } else {
        q.terminal_no = trimmedLookup;
      }
    }
    return q;
  }, [eqPage, trimmedLookup, lookupMode]);

  const equipmentQuery = useListEquipment(equipmentQueryParams);
  const createMutation = useCreateTicket();

  const hasCurrentQueryResults =
    equipmentQuery.isSuccess &&
    !equipmentQuery.isFetching &&
    !equipmentQuery.isError &&
    equipmentQuery.data !== undefined;

  if (hasCurrentQueryResults) {
    if (!hasLoadedEquipmentOnce) {
      setHasLoadedEquipmentOnce(true);
    }
    if (
      paginationSnapshot?.key !== queryScopeKey ||
      paginationSnapshot.total !== equipmentQuery.data.total
    ) {
      setPaginationSnapshot({ key: queryScopeKey, total: equipmentQuery.data.total });
    }
  }

  const currentEquipmentItems = useMemo(
    () => (hasCurrentQueryResults ? equipmentQuery.data.items : []),
    [hasCurrentQueryResults, equipmentQuery.data],
  );
  const totalEquipments = hasCurrentQueryResults
    ? equipmentQuery.data.total
    : paginationSnapshot?.key === queryScopeKey
      ? paginationSnapshot.total
      : 0;

  const equipmentMap = useMemo(() => {
    const map = new Map<number, EquipmentListItemDto>();
    if (selectedEquipment && trimmedLookup.length === 0 && hasCurrentQueryResults) {
      map.set(selectedEquipment.id, selectedEquipment);
    }
    for (const eq of currentEquipmentItems) {
      map.set(eq.id, eq);
    }
    return map;
  }, [currentEquipmentItems, hasCurrentQueryResults, selectedEquipment, trimmedLookup]);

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
        equipment_id: searchText === selectedOptionLabel ? (selectedEquipment?.id ?? null) : null,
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

    if (!errors.contact_name && contactName.trim().length > MAX_CONTACT_NAME_LENGTH) {
      errors.contact_name = t('coord:create.errors.contact_name_too_long');
    }

    if (
      !errors.fault_description &&
      faultDescription.trim().length > MAX_FAULT_DESCRIPTION_LENGTH
    ) {
      errors.fault_description = t('coord:create.errors.fault_description_too_long');
    }

    return errors;
  };

  const mapServerIssueToMessage = (field: FieldName, code: string | undefined): string => {
    if (code === 'too_big') {
      if (field === 'contact_name') {
        return t('coord:create.errors.contact_name_too_long');
      }
      if (field === 'fault_description') {
        return t('coord:create.errors.fault_description_too_long');
      }
      return t('coord:create.errors.too_long');
    }

    if (code === 'too_small') {
      return t(`coord:create.errors.${field}`);
    }

    if (field === 'contact_phone') {
      return i18n.exists('demo:createErrors.contact_phone')
        ? i18n.t('demo:createErrors.contact_phone')
        : t('coord:create.errors.contact_phone');
    }

    if (field === 'contact_name' && contactName.trim().length > 0) {
      return i18n.exists('demo:createErrors.contact_name')
        ? i18n.t('demo:createErrors.contact_name')
        : t('coord:create.errors.invalid_format');
    }

    if (field === 'fault_description' && faultDescription.trim().length > 0) {
      return i18n.exists('demo:createErrors.fault_description')
        ? i18n.t('demo:createErrors.fault_description')
        : t('coord:create.errors.invalid_format');
    }

    return t(`coord:create.errors.${field}`, {
      defaultValue: t('coord:create.errors.invalid_format'),
    });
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
    if (nextVal === null) {
      setSelectedEquipment(null);
      setSearchText('');
      setLookupTerm('');
      setEqPage(1);
      setTouched((prev) => ({ ...prev, equipment_id: true }));
      setTower(null);
      resetAttempt('tower');
      return;
    }
    const nextEq = equipmentMap.get(Number(nextVal)) ?? null;
    if (!nextEq) {
      return;
    }
    setSelectedEquipment(nextEq);
    setSearchText(formatEquipmentOption(nextEq));
    setLookupTerm('');
    setEqPage(1);
    setTouched((prev) => ({ ...prev, equipment_id: true }));

    const nextNeedsTower = missingCreateFields(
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
    ).includes('tower');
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
          ? (err.details['issues'] as Array<{ path?: unknown[]; code?: string }>)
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
            mapped[rawField] = mapServerIssueToMessage(rawField, issue.code);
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
    const list: EquipmentListItemDto[] = [];
    const seen = new Set<number>();
    if (selectedEquipment && trimmedLookup.length === 0 && hasCurrentQueryResults) {
      seen.add(selectedEquipment.id);
      list.push(selectedEquipment);
    }
    for (const eq of currentEquipmentItems) {
      if (!seen.has(eq.id)) {
        seen.add(eq.id);
        list.push(eq);
      }
    }
    return list.map((eq) => ({
      value: String(eq.id),
      label: formatEquipmentOption(eq),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEquipmentItems, hasCurrentQueryResults, selectedEquipment, t, trimmedLookup]);

  const ticketTypeOptions = [
    { value: String(TICKET_TYPE.CORRECTIVE), label: t('coord:ticketTypes.1') },
    { value: String(TICKET_TYPE.PREVENTIVE), label: t('coord:ticketTypes.2') },
  ];

  const towerOptions = TICKET_TOWERS.map((tw) => ({
    value: tw,
    label: t(`coord:towers.${tw}`),
  }));

  const dangerToken = tokens.components['alert-danger'];

  const totalEqPages = Math.max(1, Math.ceil(totalEquipments / EQUIPMENT_PAGE_SIZE));

  if (equipmentQuery.isLoading && !hasLoadedEquipmentOnce && !selectedEquipment) {
    return <LoadingState rows={6} />;
  }

  if (equipmentQuery.isError && !hasLoadedEquipmentOnce && !selectedEquipment) {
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

              <Radio.Group
                label={t('coord:create.searchModeLabel')}
                value={lookupMode}
                onChange={(val) => {
                  if (val === 'serial_no' || val === 'terminal_no') {
                    setLookupMode(val);
                    setEqPage(1);
                  }
                }}
              >
                <Group gap="lg" mt="xs">
                  <Radio value="serial_no" label={t('coord:create.searchBySerial')} />
                  <Radio value="terminal_no" label={t('coord:create.searchByTerminal')} />
                </Group>
              </Radio.Group>

              <div>
                <Input.Wrapper
                  label={t('coord:create.equipmentLabel')}
                  required
                  labelProps={{ htmlFor: equipmentInputId }}
                >
                  <div style={{ display: 'grid', position: 'relative' }}>
                    <Select
                      id={equipmentInputId}
                      ref={selectInputRef}
                      placeholder={
                        lookupMode === 'serial_no'
                          ? t('coord:create.equipmentPlaceholderSerial')
                          : t('coord:create.equipmentPlaceholderTerminal')
                      }
                      nothingFoundMessage={
                        equipmentQuery.isFetching
                          ? t('coord:create.equipmentLoading')
                          : t('coord:create.equipmentNoResults')
                      }
                      data={equipmentOptions}
                      value={selectedEquipment ? String(selectedEquipment.id) : null}
                      searchValue={searchText}
                      onSearchChange={(val) => {
                        if (
                          selectInputRef.current !== null &&
                          document.activeElement !== selectInputRef.current
                        ) {
                          return;
                        }
                        setSearchText(val);
                        const nextTrimmed = val.trim();
                        const nextLookup =
                          selectedEquipment && nextTrimmed === selectedOptionLabel
                            ? ''
                            : nextTrimmed;
                        if (nextLookup !== lookupTerm) {
                          setLookupTerm(nextLookup);
                          setEqPage(1);
                        }
                      }}
                      filter={({ options }) => options}
                      rightSection={equipmentQuery.isFetching ? <Loader size="xs" /> : undefined}
                      rightSectionWidth={64}
                      searchable
                      clearable
                      required
                      error={Boolean(visibleError('equipment_id') || visibleError('station_id'))}
                      classNames={{ input: 'vpm-touch-input' }}
                      styles={{
                        root: { gridArea: '1 / 1' },
                        wrapper: { height: '100%' },
                        input: {
                          height: '100%',
                          fontSize: tokens.typography['body-lg'].fontSize,
                          ...(showWrappedEquipmentValue
                            ? { color: 'transparent', caretColor: tokens.colors.text }
                            : {}),
                        },
                        option: {
                          whiteSpace: 'normal',
                          overflowWrap: 'anywhere',
                          minHeight: '44px',
                        },
                      }}
                      onFocus={() => setIsEquipmentFocused(true)}
                      onBlur={() => setIsEquipmentFocused(false)}
                      onChange={handleEquipmentChange}
                    />
                    {showWrappedEquipmentValue ? (
                      <div
                        data-testid="selected-equipment-display"
                        aria-hidden="true"
                        style={{
                          gridArea: '1 / 1',
                          position: 'relative',
                          zIndex: 1,
                          pointerEvents: 'none',
                          display: 'flex',
                          alignItems: 'center',
                          padding: '10px 68px 10px 12px',
                          fontSize: tokens.typography['body-lg'].fontSize,
                          lineHeight: tokens.typography['body-lg'].lineHeight,
                          color: tokens.colors.text,
                          whiteSpace: 'normal',
                          overflowWrap: 'anywhere',
                          wordBreak: 'break-word',
                          minHeight: '100%',
                        }}
                      >
                        {selectedOptionLabel}
                      </div>
                    ) : null}
                  </div>
                </Input.Wrapper>
                <FieldErrorText
                  field="equipment_id"
                  message={visibleError('equipment_id') ?? visibleError('station_id')}
                />
              </div>

              {totalEqPages > 1 ? (
                <Group justify="space-between" align="center" wrap="wrap" gap="xs">
                  <Text size="xs" c={tokens.colors.muted}>
                    {t('coord:create.equipmentPageInfo', {
                      page: eqPage,
                      totalPages: totalEqPages,
                      total: totalEquipments,
                    })}
                  </Text>
                  <Group gap="xs">
                    <Button
                      size="xs"
                      variant="default"
                      className="vpm-touch-control"
                      disabled={eqPage <= 1 || equipmentQuery.isFetching}
                      onMouseDown={(e) => {
                        e.preventDefault();
                      }}
                      onClick={() => setEqPage((p) => Math.max(1, p - 1))}
                    >
                      {t('coord:create.prevPage')}
                    </Button>
                    <Button
                      size="xs"
                      variant="default"
                      className="vpm-touch-control"
                      disabled={eqPage >= totalEqPages || equipmentQuery.isFetching}
                      onMouseDown={(e) => {
                        e.preventDefault();
                      }}
                      onClick={() => setEqPage((p) => Math.min(totalEqPages, p + 1))}
                    >
                      {t('coord:create.nextPage')}
                    </Button>
                  </Group>
                </Group>
              ) : null}

              {equipmentQuery.isError && (hasLoadedEquipmentOnce || selectedEquipment) ? (
                <ErrorState
                  error={equipmentQuery.error}
                  onRetry={() => {
                    void equipmentQuery.refetch();
                  }}
                />
              ) : null}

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
                  <SimpleGrid
                    cols={{ base: 1, sm: 2, md: 3 }}
                    spacing="md"
                    data-testid="equipment-autofill-summary"
                  >
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.station_id')}
                      </Text>
                      <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
                        {selectedEquipment.station.name}
                      </Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.customer_name')}
                      </Text>
                      <Text size="sm">{selectedEquipment.customer.name}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.branch_name')}
                      </Text>
                      <Text size="sm">{selectedEquipment.branch?.name ?? dash}</Text>
                    </Stack>
                    <Stack gap={0}>
                      <Text size="xs" c={tokens.colors.muted}>
                        {t('ticket:fields.branch_address')}
                      </Text>
                      <Text size="sm">{selectedEquipment.branch?.address ?? dash}</Text>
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
                      <Text size="sm">{selectedEquipment.model ?? dash}</Text>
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
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={{ input: { fontSize: tokens.typography['body-lg'].fontSize } }}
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
                      classNames={{ input: 'vpm-touch-input' }}
                      styles={{ input: { fontSize: tokens.typography['body-lg'].fontSize } }}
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
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={{ input: { fontSize: tokens.typography['body-lg'].fontSize } }}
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
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={{ input: { fontSize: tokens.typography['body-lg'].fontSize } }}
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
                  classNames={{ input: 'vpm-touch-input' }}
                  styles={{ input: { fontSize: tokens.typography['body-lg'].fontSize } }}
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
