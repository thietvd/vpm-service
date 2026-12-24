import {
  Button,
  Card,
  Group,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import {
  LOOKUP_MAX_ITEMS,
  type EquipmentLookupResponse,
  type LookupEquipmentQuery,
  type LookupItem,
} from '@vpm/shared';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminAlert } from '../../components/admin/AdminAlert';
import {
  ResponsiveRecords,
  type ResponsiveRecordColumn,
} from '../../components/admin/ResponsiveRecords';
import { ErrorState } from '../../components/ErrorState';
import { equipmentKeys, useEquipmentLookup } from '../../queries/equipment';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { catalogLabel, formatDateOnly } from './equipment-filters';
import type { EquipmentCatalogs } from './useEquipmentCatalogs';
import { SerialText } from './SerialText';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const SEGMENT_STYLES = {
  root: { minHeight: tokens.spacing['touch-target'] },
  label: {
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
};

export interface EquipmentLookupProps {
  catalogs: EquipmentCatalogs;
  /** Có thì mỗi máy trong kết quả có nút mở chi tiết. */
  onOpen?: (equipmentId: number) => void;
}

interface LookupResultProps extends EquipmentLookupProps {
  response: EquipmentLookupResponse;
}

/** Hiện theo `result` của máy chủ, không tự suy lại từ trạng thái hay số máy. */
function LookupResult({ response: { result, items }, catalogs, onOpen }: LookupResultProps) {
  const { t, i18n } = useTranslation('equipment');
  const dash = t('equipment:emptyValue');
  const statusLabel = (code: string | null | undefined, fallback: string) =>
    code === null || code === undefined
      ? fallback
      : catalogLabel(catalogs.EQUIPMENT_STATUS.data, code, i18n.language);
  const warrantyText = ({ warranty_start: start, warranty_end: end }: LookupItem) =>
    start === null && end === null
      ? dash
      : t('equipment:lookup.warrantyRange', {
          start: formatDateOnly(start, dash),
          end: formatDateOnly(end, dash),
        });

  const column = (
    field: string,
    render: ResponsiveRecordColumn<LookupItem>['render'],
    mobile: ResponsiveRecordColumn<LookupItem>['mobile'] = 'meta',
  ): ResponsiveRecordColumn<LookupItem> => ({
    key: field,
    header: t(`equipment:fields.${field}`),
    mobile,
    render,
  });
  const columns = [
    column('serial_no', (item) => <SerialText value={item.serial_no} />, 'title'),
    column('terminal_no', (item) => item.terminal_no ?? dash),
    column('customer', (item) => item.customer.name),
    column('branch', (item) => item.branch?.name ?? dash),
    column('branch_address', (item) => item.branch?.address ?? dash),
    column('equipment_type', (item) =>
      catalogLabel(catalogs.EQUIPMENT_TYPE.data, item.equipment_type, i18n.language),
    ),
    column('model', (item) => item.model ?? dash),
    column('station', (item) => item.station.name),
    column('equipment_status', (item) => statusLabel(item.equipment_status, dash)),
    column('warranty', warrantyText),
    column('sla_level', (item) => item.sla_level?.name ?? t('equipment:list.noSla')),
  ];

  return (
    <Stack gap="sm" data-testid="lookup-result" data-result={result}>
      <AdminAlert variant={result === 'TIM_THAY' ? 'success' : 'warning'}>
        {t(`equipment:lookup.result.${result}`, {
          status: statusLabel(items[0]?.equipment_status, t('equipment:lookup.noStatus')),
        })}
      </AdminAlert>
      {result === 'KHONG_TIM_THAY' ? null : (
        <ResponsiveRecords
          records={items}
          getKey={(item) => item.equipment_id}
          getTestId={(item) => `lookup-item-${item.equipment_id}`}
          columns={columns}
          minTableWidth={1620}
          {...(onOpen
            ? {
                actionsHeader: t('equipment:lookup.actionsHeader'),
                actions: [
                  {
                    key: 'open',
                    label: t('equipment:lookup.open'),
                    ariaLabel: (item: LookupItem) =>
                      t('equipment:lookup.openItem', { serial: item.serial_no }),
                    onClick: (item: LookupItem) => onOpen(item.equipment_id),
                  },
                ],
              }
            : {})}
        />
      )}
      {result === 'NHIEU_KET_QUA' && items.length === LOOKUP_MAX_ITEMS ? (
        <Text size="sm" c={tokens.colors.muted}>
          {t('equipment:lookup.limit', { max: LOOKUP_MAX_ITEMS })}
        </Text>
      ) : null}
    </Stack>
  );
}

/** Tra đúng một mã S/N hoặc Terminal No., độc lập với bộ lọc và danh sách. */
export function EquipmentLookup({ catalogs, onOpen }: EquipmentLookupProps) {
  const { t } = useTranslation('equipment');
  const queryClient = useQueryClient();
  const { me } = useSession();
  const noTypeLabelId = useId();

  const [noType, setNoType] = useState<LookupEquipmentQuery['no_type']>(1);
  const [code, setCode] = useState('');
  const [submitted, setSubmitted] = useState<LookupEquipmentQuery | null>(null);

  const lookupKey = equipmentKeys.lookupEquipment(me?.id ?? null, submitted);
  const denied = useDeniedQuery(lookupKey);
  const lookup = useEquipmentLookup(submitted, denied.deniedError === null);
  const source = toSourceState(lookup, denied);

  // Bị từ chối thì cache đã xóa nên truy vấn báo đang chờ: xét từ chối trước, nếu không nút khóa mãi.
  // Mất mạng thì truy vấn tạm dừng, vẫn là đang tra, không được hiện kết quả của lần trước.
  const isLoading =
    submitted !== null &&
    denied.deniedError === null &&
    (lookup.isPending || lookup.isFetching || lookup.isPaused);
  const error = isLoading ? null : (denied.deniedError ?? lookup.error);
  const isCodeInvalid = error instanceof ApiRequestError && error.status === 400;

  // Kết quả và lỗi chỉ thuộc về mã đã gửi. Xóa cả dấu từ chối, để gõ lại đúng mã đó vẫn có GET mới.
  const clearSubmitted = () => {
    setSubmitted(null);
    denied.retry();
  };
  const send = () => {
    if (submitted === null) {
      setSubmitted({ no_type: noType, code });
      return;
    }
    // Đọc trạng thái sống, vì hai lần gửi liền nhau có thể tới trước khi màn dựng lại.
    const live = queryClient.getQueryState(lookupKey);
    if (live !== undefined && live.fetchStatus !== 'idle') {
      return;
    }
    source.retry();
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };

  return (
    <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
      <Stack gap="md">
        <Title order={2} size="h4">
          {t('equipment:lookup.title')}
        </Title>
        <form onSubmit={handleSubmit}>
          <Stack gap="sm">
            <Stack gap={4} align="flex-start">
              <Text id={noTypeLabelId} size="sm" fw={tokens.typography['label-md'].fontWeight}>
                {t('equipment:lookup.noType')}
              </Text>
              <SegmentedControl
                aria-labelledby={noTypeLabelId}
                value={String(noType)}
                radius="md"
                data={[
                  { value: '1', label: t('equipment:lookup.serial') },
                  { value: '2', label: t('equipment:lookup.terminal') },
                ]}
                styles={SEGMENT_STYLES}
                onChange={(next) => {
                  setNoType(next === '2' ? 2 : 1);
                  clearSubmitted();
                }}
              />
            </Stack>
            {/* Không đặt maxLength: trình duyệt cắt chuỗi dán vào rồi tra nhầm sang mã khác. */}
            <TextInput
              label={t('equipment:lookup.code')}
              description={t('equipment:lookup.hint')}
              value={code}
              error={isCodeInvalid ? t('equipment:lookup.codeInvalid') : null}
              classNames={{ input: 'vpm-touch-input' }}
              styles={INPUT_STYLES}
              onChange={(event) => {
                setCode(event.currentTarget.value);
                clearSubmitted();
              }}
            />
            <Group>
              <Button
                type="submit"
                variant="default"
                className="vpm-touch-control"
                disabled={isLoading}
                leftSection={<IconSearch size={16} aria-hidden="true" />}
              >
                {t('equipment:lookup.submit')}
              </Button>
            </Group>
          </Stack>
        </form>
        <div aria-live="polite">
          {isLoading ? (
            <Text size="sm" c={tokens.colors.muted}>
              {t('equipment:lookup.loading')}
            </Text>
          ) : error !== null ? (
            isCodeInvalid ? null : (
              <ErrorState error={error} onRetry={send} />
            )
          ) : source.data !== undefined ? (
            <LookupResult
              response={source.data}
              catalogs={catalogs}
              {...(onOpen ? { onOpen } : {})}
            />
          ) : null}
        </div>
      </Stack>
    </Card>
  );
}
