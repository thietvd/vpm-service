import { Button, Card, Stack, Text, Title } from '@mantine/core';
import { hashKey, useQueryClient, type Query, type QueryClient } from '@tanstack/react-query';
import type { CustomerConfigDto } from '@vpm/shared';
import { useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import {
  customersKeys,
  useCustomerConfigMutation,
  useGetCustomerConfig,
} from '../../queries/customers';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { ConfigForm, type ConfigFailure } from './ConfigForm';
import {
  buildConfigInput,
  configErrorFields,
  draftFromConfig,
  isConfigDirty,
  type ConfigDraft,
} from './customer-config-form';
import { useReloadAck } from './useRecordModal';
import { SavedNotice } from './WriteFeedback';

/**
 * Một lần GET thành công. TanStack Query giữ nguyên tham chiếu khi nội dung không đổi, nên phải nhận
 * theo số lần cập nhật. Kèm chính truy vấn, vì cache bị xóa thì số này đếm lại từ 0.
 */
interface ConfigLoad {
  query: Query;
  count: number;
}

interface LoadedForm {
  draft: ConfigDraft;
  /** Bản gốc của nháp, nơi lấy `base_version`. */
  base: CustomerConfigDto;
  /** Lần GET gần nhất đã xét. `null` sau khi lưu, để GET kế tiếp luôn dựng lại nháp. */
  seen: ConfigLoad | null;
  /** Bản mới hơn `base` do GET nền trả về lúc đang có nháp. Nháp hết thay đổi thì chuyển sang bản này. */
  newer: CustomerConfigDto | null;
}

interface PanelState {
  /** Tăng mỗi khi dựng nháp mới hoặc bỏ nháp. Lời gọi mang số cũ bị bỏ. */
  draftSeq: number;
  /** Phiên, người dùng và khách hàng của nháp. */
  owner: string;
  form: LoadedForm | null;
  hasConflict: boolean;
  failure: ConfigFailure | null;
  isSaved: boolean;
}

type PanelStatus =
  'loading' | 'load_failed' | 'clean' | 'dirty' | 'writing' | 'conflict' | 'awaiting_reload';

function withForm(state: PanelState, form: LoadedForm | null): PanelState {
  return { ...state, draftSeq: state.draftSeq + 1, form, hasConflict: false, failure: null };
}

const loadedForm = (config: CustomerConfigDto, seen: ConfigLoad | null): LoadedForm => ({
  draft: draftFromConfig(config),
  base: config,
  seen,
  newer: null,
});

const markSeen = (state: PanelState, seen: ConfigLoad | null): PanelState =>
  state.form === null ? state : { ...state, form: { ...state.form, seen } };

function readLoad(
  queryClient: QueryClient,
  queryKey: ReturnType<typeof customersKeys.getConfig>,
): ConfigLoad | null {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  return query === undefined ? null : { query, count: query.state.dataUpdateCount };
}

const isSameLoad = (a: ConfigLoad | null, b: ConfigLoad | null): boolean =>
  a?.query === b?.query && a?.count === b?.count;

/**
 * Khối cấu hình thư báo và loại lỗi cần duyệt. Màn cha chỉ dựng khi có `customer.manage`, và đặt
 * `key` theo khách hàng.
 */
export function ConfigPanel({ customerId }: { customerId: number }) {
  const { t } = useTranslation(['customers', 'errors']);
  const { me } = useSession();
  const queryClient = useQueryClient();
  const mutation = useCustomerConfigMutation(customerId);
  const { syncState, scopeGenAtRender, deps } = mutation;

  const configKey = customersKeys.getConfig(me?.id ?? null, customerId);
  const denied = useDeniedQuery(configKey);
  const isDenied = denied.deniedError !== null;
  const configQuery = useGetCustomerConfig(customerId, !isDenied);
  const source = toSourceState(configQuery, denied);
  const { isFreshAfterWrite, needsReload } = useReloadAck({
    queryKey: configKey,
    query: configQuery,
    isDenied,
    write: mutation,
  });
  const latest = useLatestRecord<CustomerConfigDto, CustomerConfigDto>({
    queryKey: configKey,
    query: configQuery,
    pick: (data) => data,
  });

  const owner = hashKey([scopeGenAtRender, ...configKey]);
  const [storedState, setState] = useState<PanelState>({
    draftSeq: 0,
    owner,
    form: null,
    hasConflict: false,
    failure: null,
    isSaved: false,
  });
  const [isSaving, setIsSaving] = useState(false);

  const isAwaitingReload = syncState.phase === 'awaiting_reload';
  const isWriting = isSaving || (syncState.phase !== 'idle' && !isAwaitingReload);

  const statusOf = ({ form, hasConflict }: PanelState): PanelStatus => {
    if (form === null) {
      const isLoading =
        !isDenied &&
        (configQuery.fetchStatus === 'fetching' ||
          (configQuery.isPending && configQuery.fetchStatus === 'idle'));
      return isLoading ? 'loading' : 'load_failed';
    }
    if (isWriting) return 'writing';
    if (hasConflict) return 'conflict';
    if (isAwaitingReload) return 'awaiting_reload';
    return isConfigDirty(form.draft, form.base) ? 'dirty' : 'clean';
  };

  // Tính ngay trong lần dựng này, để dữ liệu bị từ chối hoặc của phiên trước không hiện thêm lần nào.
  let state = storedState;
  if (
    state.owner !== owner ||
    (isDenied && (state.form !== null || state.isSaved || state.failure !== null))
  ) {
    state = { ...withForm(state, null), owner, isSaved: false };
  }
  const { data } = source;
  const load = readLoad(queryClient, configKey);
  if (data !== undefined && !isSameLoad(state.form?.seen ?? null, load)) {
    if (state.form === null) {
      // Đã ghi mà chưa tải lại được thì bản trong cache là bản cũ, chưa được dựng thành nháp.
      if (!isAwaitingReload || isFreshAfterWrite) {
        state = withForm(state, loadedForm(data, load));
      }
    } else {
      const current = statusOf(state);
      if (current === 'clean' && data !== state.form.base) {
        state = withForm(state, loadedForm(data, load));
      } else if (current === 'clean') {
        state = markSeen(state, load);
      } else if (current === 'dirty') {
        const newer = data === state.form.base ? null : data;
        state = { ...state, form: { ...state.form, seen: load, newer } };
      }
    }
  }
  // Nháp vừa hết thay đổi (bỏ, hoặc tự gõ lại như cũ) mà GET nền đã có bản mới hơn thì theo bản mới.
  if (state.form !== null && state.form.newer !== null && statusOf(state) === 'clean') {
    state = withForm(state, loadedForm(state.form.newer, state.form.seen));
  }
  if (state !== storedState) {
    setState(state);
  }

  const { form, failure, hasConflict } = state;
  const status = statusOf(state);
  const canEdit = status === 'clean' || status === 'dirty';
  const canSave = status === 'dirty' || (status === 'clean' && form?.base.is_default === true);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const activeRef = useRef<{ state: PanelState; canEdit: boolean; canSave: boolean }>({
    state,
    canEdit: false,
    canSave: false,
  });
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useInsertionEffect(() => {
    activeRef.current = { state, canEdit, canSave };
  }, [state, canEdit, canSave]);

  const handleChange = (draftSeq: number, update: (draft: ConfigDraft) => ConfigDraft) => {
    if (!activeRef.current.canEdit || submittingRef.current) {
      return;
    }
    setState((prev) =>
      prev.draftSeq === draftSeq && prev.form !== null
        ? { ...prev, isSaved: false, form: { ...prev.form, draft: update(prev.form.draft) } }
        : prev,
    );
  };

  const handleDiscard = (draftSeq: number) => {
    if (!activeRef.current.canEdit || submittingRef.current) {
      return;
    }
    setState((prev) =>
      prev.draftSeq === draftSeq && prev.form !== null
        ? withForm(prev, { ...prev.form, draft: draftFromConfig(prev.form.base) })
        : prev,
    );
  };

  const handleLoadLatest = (draftSeq: number, config: CustomerConfigDto) => {
    setState((prev) =>
      prev.draftSeq === draftSeq && prev.hasConflict
        ? withForm(prev, loadedForm(config, prev.form?.seen ?? null))
        : prev,
    );
  };

  const handleSave = async (draftSeq: number): Promise<void> => {
    const expectedScope = scopeGenAtRender;
    const isCurrent = () =>
      mountedRef.current &&
      deps.getScopeGeneration() === expectedScope &&
      activeRef.current.state.draftSeq === draftSeq;
    const active = activeRef.current;
    const activeForm = active.state.form;
    if (submittingRef.current || !isCurrent() || activeForm === null || !active.canSave) {
      return;
    }
    // Bị từ chối thì cache mất ngay, còn nháp chỉ mất ở lần dựng sau.
    if (queryClient.getQueryData(configKey) === undefined) {
      return;
    }

    submittingRef.current = true;
    setIsSaving(true);
    setState((prev) => ({ ...prev, failure: null, isSaved: false }));
    try {
      const result = await mutation.update({
        input: buildConfigInput(activeForm.draft, activeForm.base),
        expectedScope,
      });
      if (!isCurrent()) {
        return;
      }
      if (result.status === 'succeeded') {
        setState((prev) => ({
          ...withForm(prev, loadedForm(result.data, null)),
          isSaved: true,
        }));
        return;
      }
      // Bản về trong lúc ghi không được áp vào nháp đang giữ lại, chỉ GET sau đó mới được.
      const skipped = readLoad(queryClient, configKey);
      setState((prev) => markSeen(prev, skipped));
      if (result.status === 'error') {
        const { error } = result;
        if (isStaleVersionError(error)) {
          // Đánh dấu cũ trước, để "Tải bản mới" không lấy nhầm bản đang có trong cache.
          void queryClient.invalidateQueries({ queryKey: configKey, exact: true });
          setState((prev) => ({ ...prev, hasConflict: true }));
        } else {
          const fields = configErrorFields(activeForm.draft);
          setState((prev) => ({ ...prev, failure: { error, fields } }));
        }
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const reloadAction = (
    <Button type="button" variant="default" className="vpm-touch-control" onClick={source.retry}>
      {t('customers:sync.reload')}
    </Button>
  );
  const mustReload = needsReload && !isDenied;

  const renderBody = () => {
    if (form !== null) {
      return (
        <>
          {canEdit && configQuery.isError ? (
            <AdminAlert variant="danger" action={reloadAction}>
              {translateApiError(t, configQuery.error)}
            </AdminAlert>
          ) : null}
          <ConfigForm
            key={state.draftSeq}
            draftSeq={state.draftSeq}
            draft={form.draft}
            isDefault={form.base.is_default}
            isLocked={!canEdit}
            isSaving={isWriting}
            canSave={canSave}
            canDiscard={status === 'dirty'}
            failure={failure}
            conflict={hasConflict ? latest : null}
            onChange={handleChange}
            onSave={(draftSeq) => void handleSave(draftSeq)}
            onDiscard={handleDiscard}
            onLoadLatest={handleLoadLatest}
          />
        </>
      );
    }
    if (status === 'loading') {
      return <LoadingState rows={4} />;
    }
    const error = denied.deniedError ?? configQuery.error;
    if (error !== null) {
      return <ErrorState error={error} onRetry={source.retry} />;
    }
    // Thông báo "đã lưu, chưa tải lại được" đã có nút Tải lại.
    return mustReload ? null : (
      <AdminAlert variant="danger" action={reloadAction}>
        {t('customers:config.loadFailed')}
      </AdminAlert>
    );
  };

  return (
    <Card
      component="section"
      aria-labelledby="customer-config-title"
      data-testid="customer-config"
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
        scrollMarginTop: `calc(${tokens.components.header.height} + ${tokens.spacing.md})`,
      }}
    >
      <Stack gap="md">
        <Stack gap={4}>
          <Title order={2} size="h3" id="customer-config-title">
            {t('customers:config.title')}
          </Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('customers:config.saveOnly')}
          </Text>
        </Stack>
        <SavedNotice
          name={state.isSaved ? t('customers:config.savedName') : null}
          needsReload={mustReload}
          onReload={source.retry}
          onDismiss={() => setState((prev) => ({ ...prev, isSaved: false }))}
        />
        {renderBody()}
      </Stack>
    </Card>
  );
}
