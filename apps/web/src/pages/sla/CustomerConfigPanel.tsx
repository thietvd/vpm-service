import {
  Badge,
  Button,
  Card,
  Checkbox,
  Group,
  Modal,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import type { SlaConfigDto } from '@vpm/shared';
import {
  useEffect,
  useId,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert, type AdminAlertVariant } from '../../components/admin/AdminAlert';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import { mapApiErrorToForm } from '../../i18n/form-errors';
import { readSettledQuery } from '../../queries/settled-query';
import { slaKeys, useGetSlaConfig, useSlaConfigMutation } from '../../queries/sla';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { CustomerField } from '../users/CustomerField';
import { useDeniedQuery } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import {
  buildConfigUpdate,
  draftFromConfig,
  isConfigDraftDirty,
  mergeConfigDraft,
  type ConfigDraft,
} from './sla-form';
import { formatMinutesAsHours, missingPermissionText } from './sla-helpers';
import {
  isStalePhaseBlockingSave,
  isStalePhaseReadOnly,
  StaleVersionPanel,
  type StalePhase,
  type StaleResolutionChoice,
} from './StaleVersionPanel';
import { useReloadFocus } from './useReloadFocus';

const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };
const CHECKBOX_STYLES = {
  root: { minHeight: tokens.spacing['touch-target'], display: 'flex', alignItems: 'center' },
  body: { width: '100%', alignItems: 'center' },
  labelWrapper: { flex: 1, minWidth: 0 },
  label: {
    display: 'flex',
    alignItems: 'center',
    minHeight: tokens.spacing['touch-target'],
    minWidth: tokens.spacing['touch-target'],
    width: '100%',
  },
} as const;

const CONFIG_FIELDS = [
  'feedback_threshold_minutes',
  'early_arrival_warn_minutes',
  'subtract_pause',
  'running_hours_per_day',
] as const;

/** Khối này không nằm trong hộp, nên lúc nút Thử lại bị khóa thì cả khối giữ tiêu điểm. */
const findPanel = (button: HTMLButtonElement) =>
  button.closest<HTMLElement>('[data-reload-focus-holder]');

interface ConfigFormState {
  draftSeq: number;
  customerId: number;
  draft: ConfigDraft;
  base: SlaConfigDto;
}

interface StaleConfigState {
  phase: StalePhase;
  latest: SlaConfigDto | null;
  oldBaseDraft: ConfigDraft | null;
  mineDraft: ConfigDraft | null;
}

function applyConfigFieldFromSource(
  draft: ConfigDraft,
  source: ConfigDraft,
  path: string,
): ConfigDraft {
  if (path === 'feedback_threshold_minutes') {
    return { ...draft, feedback_threshold_minutes: source.feedback_threshold_minutes };
  }
  if (path === 'early_arrival_warn_minutes') {
    return { ...draft, early_arrival_warn_minutes: source.early_arrival_warn_minutes };
  }
  if (path === 'subtract_pause') {
    return { ...draft, subtract_pause: source.subtract_pause };
  }
  if (path === 'running_hours_per_day') {
    return { ...draft, running_hours_per_day: source.running_hours_per_day };
  }
  return draft;
}

export function CustomerConfigPanel() {
  const { t } = useTranslation(['sla', 'common', 'errors']);
  const { can } = useSession();
  const queryClient = useQueryClient();
  const { ready: sessionReady, userId } = useSessionReady({ permission: 'sla.manage' });

  const headingId = useId();
  const canViewCustomers = can('customer.view');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [pendingCustomerId, setPendingCustomerId] = useState<number | null>(null);
  const [form, setForm] = useState<ConfigFormState | null>(null);
  const [clientErrors, setClientErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<unknown>(null);
  const [savedNoticeCustomerId, setSavedNoticeCustomerId] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [staleState, setStaleState] = useState<StaleConfigState | null>(null);
  const [lastDeniedError, setLastDeniedError] = useState<unknown>(null);
  const [draftSeq, setDraftSeq] = useState(0);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const activeDraftSeqRef = useRef(0);
  const loadSeqRef = useRef(0);

  const bumpDraftSeqInHandler = (): number => {
    const nextSeq = activeDraftSeqRef.current + 1;
    activeDraftSeqRef.current = nextSeq;
    setDraftSeq(nextSeq);
    return nextSeq;
  };

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const mutation = useSlaConfigMutation(selectedCustomerId);
  const { syncState, acknowledgeReload, scopeGenAtRender } = mutation;
  const sourcesEnabled = sessionReady && canViewCustomers;
  const [lastScopeGen, setLastScopeGen] = useState(scopeGenAtRender);

  const configKey = slaKeys.getSlaConfig(userId, selectedCustomerId);
  const configDenied = useDeniedQuery(configKey);
  const isConfigDenied = configDenied.deniedError !== null;
  const configQuery = useGetSlaConfig(
    selectedCustomerId,
    sourcesEnabled && selectedCustomerId !== null && !isConfigDenied,
  );
  const settledConfig = useSettledQuery<SlaConfigDto>(configKey);
  const activeSettled =
    selectedCustomerId !== null &&
    configQuery.status === 'success' &&
    !configQuery.isFetching &&
    settledConfig?.customer_id === selectedCustomerId
      ? settledConfig
      : undefined;

  useInsertionEffect(() => {
    activeDraftSeqRef.current = draftSeq;
  }, [draftSeq]);

  // Khi vừa lưu xong và GET mới về với dataUpdatedAt > writeCompletedAt thì đồng bộ biểu mẫu và mở khóa.
  const isConfigFreshAfterWrite =
    syncState.phase === 'awaiting_reload' &&
    selectedCustomerId !== null &&
    !isConfigDenied &&
    configQuery.status === 'success' &&
    !configQuery.isFetching &&
    queryClient.getQueryState(configKey)?.isInvalidated === false &&
    configQuery.dataUpdatedAt > syncState.writeCompletedAt;

  // Đổi thế hệ phiên: tăng mã lượt nháp và xóa toàn bộ trạng thái lượt cũ.
  if (scopeGenAtRender !== lastScopeGen) {
    setLastScopeGen(scopeGenAtRender);
    setDraftSeq((prev) => prev + 1);
    setForm(null);
    setPendingCustomerId(null);
    setClientErrors({});
    setSubmitError(null);
    setStaleState(null);
    setSavedNoticeCustomerId(null);
  } else if (isConfigDenied) {
    // Nguồn bị 403/404: đóng hộp hỏi bỏ nháp, xóa nháp/lỗi/xung đột/thông báo và tăng mã lượt nháp.
    if (configDenied.deniedError !== lastDeniedError) {
      setLastDeniedError(configDenied.deniedError);
      setDraftSeq((prev) => prev + 1);
      setForm(null);
      setPendingCustomerId(null);
      setClientErrors({});
      setSubmitError(null);
      setStaleState(null);
      setSavedNoticeCustomerId(null);
    }
  } else {
    if (lastDeniedError !== null) {
      setLastDeniedError(null);
    }
    const needsPostWriteSync =
      isConfigFreshAfterWrite &&
      activeSettled !== undefined &&
      selectedCustomerId !== null &&
      (form === null || form.customerId !== selectedCustomerId || form.base !== activeSettled);
    const needsInitialDraft =
      selectedCustomerId !== null &&
      activeSettled !== undefined &&
      (form === null || form.customerId !== selectedCustomerId);

    // Chốt nháp cho khách hàng vừa chọn một lần (S2) hoặc đồng bộ bản mới sau ghi (R-06).
    if (
      selectedCustomerId !== null &&
      activeSettled !== undefined &&
      (needsPostWriteSync || needsInitialDraft)
    ) {
      const nextSeq = draftSeq + 1;
      setDraftSeq(nextSeq);
      setForm({
        draftSeq: nextSeq,
        customerId: selectedCustomerId,
        draft: draftFromConfig(activeSettled),
        base: activeSettled,
      });
      setClientErrors({});
      setSubmitError(null);
      setStaleState(null);
    }
  }

  useEffect(() => {
    if (isConfigFreshAfterWrite) {
      acknowledgeReload(scopeGenAtRender);
    }
  }, [isConfigFreshAfterWrite, acknowledgeReload, scopeGenAtRender]);

  const awaitingFreshConfig = syncState.phase === 'awaiting_reload' && !isConfigFreshAfterWrite;

  const activeForm =
    form !== null && selectedCustomerId !== null && form.customerId === selectedCustomerId
      ? form
      : null;

  const isDirty = activeForm !== null && isConfigDraftDirty(activeForm.draft, activeForm.base);
  const hasUnsavedWork = isDirty || staleState !== null;

  const stalePhase = staleState?.phase ?? null;
  const inputsReadOnly =
    isSaving ||
    awaitingFreshConfig ||
    syncState.phase === 'writing' ||
    isStalePhaseReadOnly(stalePhase);
  const staleBlocksSave = isStalePhaseBlockingSave(stalePhase);

  const liveBuild = useMemo(() => {
    if (activeForm === null) {
      return null;
    }
    return buildConfigUpdate(activeForm.draft, activeForm.base);
  }, [activeForm]);

  const unchanged = liveBuild !== null && liveBuild.ok && !liveBuild.changed;

  const serverMapped = useMemo<{
    fieldErrors: Record<string, string>;
    general: string | null;
  }>(() => {
    if (submitError === null || submitError === undefined) {
      return { fieldErrors: {}, general: null };
    }
    return mapApiErrorToForm(t, submitError, { fields: CONFIG_FIELDS });
  }, [t, submitError]);

  const fieldError = (key: string): string | undefined => {
    const clientKey = clientErrors[key];
    if (clientKey !== undefined) {
      return t(`sla:${clientKey}`);
    }
    return serverMapped.fieldErrors[key];
  };

  const clearFieldError = (key: string) => {
    if (Object.hasOwn(clientErrors, key)) {
      setClientErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (submitError !== null) {
      setSubmitError(null);
    }
  };

  const switchCustomerNow = (nextId: number) => {
    loadSeqRef.current += 1;
    bumpDraftSeqInHandler();
    setSelectedCustomerId(nextId);
    setPendingCustomerId(null);
    setForm(null);
    setClientErrors({});
    setSubmitError(null);
    setStaleState(null);
    setSavedNoticeCustomerId(null);
  };

  const handleSelectCustomer = (nextId: number) => {
    if (nextId === selectedCustomerId) {
      return;
    }
    if (hasUnsavedWork) {
      setPendingCustomerId(nextId);
      return;
    }
    switchCustomerNow(nextId);
  };

  const capturedDraftSeq = activeForm?.draftSeq ?? null;
  const capturedCustomerId = activeForm?.customerId ?? null;
  const capturedBase = activeForm?.base ?? null;
  const capturedDraft = activeForm?.draft ?? null;

  // Mã lượt nháp đã bao gồm khách hàng: đổi khách hàng luôn tăng mã ngay (switchCustomerNow).
  const isCapturedDraftCurrent = () =>
    capturedDraftSeq !== null &&
    capturedCustomerId !== null &&
    mutation.deps.getScopeGeneration() === scopeGenAtRender &&
    activeDraftSeqRef.current === capturedDraftSeq;

  const handleLoadLatest = async () => {
    if (
      activeForm === null ||
      capturedBase === null ||
      capturedDraft === null ||
      capturedCustomerId === null ||
      !isCapturedDraftCurrent()
    ) {
      return;
    }
    loadSeqRef.current += 1;
    const seq = loadSeqRef.current;
    const targetKey = slaKeys.getSlaConfig(userId, capturedCustomerId);
    setStaleState((prev) => ({
      phase: { kind: 'loading' },
      latest: prev?.latest ?? null,
      oldBaseDraft: prev?.oldBaseDraft ?? null,
      mineDraft: prev?.mineDraft ?? null,
    }));
    try {
      // Không chờ giữa hai lệnh: GET mới phải chụp trạng thái đã đánh dấu cũ để khi bị hủy
      // thì cache trở về trạng thái đó, không về bản trước 409.
      void queryClient.invalidateQueries({
        queryKey: targetKey,
        exact: true,
        refetchType: 'none',
      });
      await configQuery.refetch();
      if (!mountedRef.current || loadSeqRef.current !== seq || !isCapturedDraftCurrent()) {
        return;
      }
      const settled = readSettledQuery<SlaConfigDto>(queryClient, targetKey);
      if (settled === undefined || settled.customer_id !== capturedCustomerId) {
        setStaleState({
          phase: { kind: 'load_error' },
          latest: null,
          oldBaseDraft: null,
          mineDraft: null,
        });
        return;
      }
      setStaleState({
        phase: { kind: 'loaded' },
        latest: settled,
        oldBaseDraft: draftFromConfig(capturedBase),
        mineDraft: capturedDraft,
      });
    } catch {
      if (!mountedRef.current || loadSeqRef.current !== seq || !isCapturedDraftCurrent()) {
        return;
      }
      setStaleState({
        phase: { kind: 'load_error' },
        latest: null,
        oldBaseDraft: null,
        mineDraft: null,
      });
    }
  };

  const handleMergeLatest = () => {
    if (
      activeForm === null ||
      !isCapturedDraftCurrent() ||
      !staleState ||
      staleState.latest === null ||
      staleState.oldBaseDraft === null ||
      staleState.mineDraft === null
    ) {
      return;
    }
    const newBaseDraft = draftFromConfig(staleState.latest);
    const merged = mergeConfigDraft(staleState.mineDraft, staleState.oldBaseDraft, newBaseDraft);
    // Ghép là một lượt nháp mới: callback giữ từ trước khi ghép không còn tác dụng.
    const nextSeq = bumpDraftSeqInHandler();
    setForm({
      draftSeq: nextSeq,
      customerId: activeForm.customerId,
      draft: merged.merged,
      base: staleState.latest,
    });
    setClientErrors({});
    setSubmitError(null);
    if (merged.conflicts.length === 0) {
      setStaleState(null);
    } else {
      setStaleState({
        ...staleState,
        phase: { kind: 'resolving', conflicts: merged.conflicts, choices: {} },
      });
    }
  };

  const handleDiscardChanges = () => {
    if (
      activeForm === null ||
      !isCapturedDraftCurrent() ||
      !staleState ||
      staleState.latest === null
    ) {
      return;
    }
    const nextSeq = bumpDraftSeqInHandler();
    setForm({
      draftSeq: nextSeq,
      customerId: activeForm.customerId,
      draft: draftFromConfig(staleState.latest),
      base: staleState.latest,
    });
    setClientErrors({});
    setSubmitError(null);
    setStaleState(null);
  };

  const handleResolveConflict = (path: string, choice: StaleResolutionChoice) => {
    if (
      isSaving ||
      awaitingFreshConfig ||
      syncState.phase === 'writing' ||
      activeForm === null ||
      !isCapturedDraftCurrent() ||
      !staleState ||
      staleState.phase.kind !== 'resolving' ||
      staleState.latest === null ||
      staleState.mineDraft === null
    ) {
      return;
    }
    const source = choice === 'mine' ? staleState.mineDraft : draftFromConfig(staleState.latest);
    setForm((prev) =>
      prev && prev.draftSeq === activeForm.draftSeq
        ? { ...prev, draft: applyConfigFieldFromSource(prev.draft, source, path) }
        : prev,
    );
    setStaleState((prev) => {
      if (!prev || prev.phase.kind !== 'resolving') {
        return prev;
      }
      return {
        ...prev,
        phase: {
          ...prev.phase,
          choices: { ...prev.phase.choices, [path]: choice },
        },
      };
    });
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (
      capturedCustomerId === null ||
      capturedBase === null ||
      capturedDraft === null ||
      capturedDraftSeq === null
    ) {
      return;
    }
    const expectedScope = scopeGenAtRender;
    const { getScopeGeneration } = mutation.deps;
    // Không so id: mã lượt nháp đã bao gồm khách hàng.
    const isStillCurrent = () =>
      getScopeGeneration() === expectedScope && activeDraftSeqRef.current === capturedDraftSeq;

    if (
      !mountedRef.current ||
      submittingRef.current ||
      staleBlocksSave ||
      awaitingFreshConfig ||
      !isStillCurrent()
    ) {
      return;
    }

    const targetKey = slaKeys.getSlaConfig(userId, capturedCustomerId);
    const liveSettled = readSettledQuery<SlaConfigDto>(queryClient, targetKey);
    if (liveSettled?.customer_id !== capturedCustomerId) {
      return;
    }

    /** Sau mỗi lần chờ: màn còn, vẫn lượt nháp và thế hệ này, nguồn chưa bị xóa vì mất quyền. */
    const canApplyResult = () =>
      mountedRef.current && isStillCurrent() && queryClient.getQueryData(targetKey) !== undefined;

    const built = buildConfigUpdate(capturedDraft, capturedBase);
    if (!built.ok) {
      setClientErrors(built.errors);
      return;
    }
    if (!built.changed) {
      return;
    }

    submittingRef.current = true;
    setIsSaving(true);
    setClientErrors({});
    setSubmitError(null);
    setSavedNoticeCustomerId(null);

    try {
      const result = await mutation.update({
        customerId: capturedCustomerId,
        input: built.input,
        expectedScope,
      });
      const isStale = result.status === 'error' && isStaleVersionError(result.error);
      // Thế hệ đã đổi thì khóa này có thể đã dựng lại cho phạm vi mới: không đụng vào cache.
      // Chỉ màn hay lượt đổi thì vẫn đánh dấu, vì bản trên máy chủ đã đổi thật.
      if (isStale && getScopeGeneration() === expectedScope) {
        // GET nền phát trước 409 về sau sẽ xóa dấu cũ. Hủy nó trước, vì hủy đưa cache về trạng
        // thái lúc GET bắt đầu, rồi mới đánh dấu cũ. Vẫn giữ khóa gửi trong lúc chờ.
        await queryClient.cancelQueries({ queryKey: targetKey, exact: true });
        if (getScopeGeneration() === expectedScope) {
          // Chưa có dữ liệu thì GET vừa bị hủy phải được phát lại, không thì màn kẹt ở đang tải.
          void queryClient.invalidateQueries({
            queryKey: targetKey,
            exact: true,
            refetchType: queryClient.getQueryData(targetKey) === undefined ? 'active' : 'none',
          });
        }
      }
      if (!canApplyResult()) {
        return;
      }
      if (result.status === 'succeeded') {
        setForm({
          draftSeq: capturedDraftSeq,
          customerId: capturedCustomerId,
          draft: draftFromConfig(result.data),
          base: result.data,
        });
        setStaleState(null);
        setSavedNoticeCustomerId(capturedCustomerId);
      } else if (result.status === 'error') {
        if (isStale) {
          setStaleState({
            phase: { kind: 'detected' },
            latest: null,
            oldBaseDraft: null,
            mineDraft: null,
          });
        } else {
          setSubmitError(result.error);
        }
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setIsSaving(false);
      }
    }
  };

  const isConfigSettled = activeSettled !== undefined;
  // GET bị hủy đưa truy vấn về trạng thái dừng mà không có lỗi và không tự tải lại. Truy vấn đang bị
  // tắt (phiên chưa sẵn sàng) hoặc tạm dừng (mất mạng) thì sẽ tự tải nên vẫn là đang tải.
  const isConfigStopped = configQuery.isEnabled && configQuery.fetchStatus === 'idle';
  // Bị từ chối thì truy vấn cũng bị tắt, nhưng đã có kết quả chứ không phải đang tải.
  const isReloading =
    selectedCustomerId !== null && !isConfigDenied && !isConfigSettled && !isConfigStopped;
  const retryButtonRef = useReloadFocus(isReloading, findPanel);

  if (!canViewCustomers) {
    return (
      <Card
        data-testid="sla-config-panel"
        style={{
          backgroundColor: tokens.colors.surface,
          borderColor: tokens.colors.border,
        }}
      >
        <Stack gap="sm">
          <Title order={2}>{t('sla:config.sectionTitle')}</Title>
          <AdminAlert variant="warning">{missingPermissionText(t, 'customer.view')}</AdminAlert>
        </Stack>
      </Card>
    );
  }

  const feedbackHours = activeForm
    ? formatMinutesAsHours(activeForm.draft.feedback_threshold_minutes)
    : null;
  const warnHours = activeForm
    ? formatMinutesAsHours(activeForm.draft.early_arrival_warn_minutes)
    : null;

  const isConfigIdle = configQuery.isSuccess && !isConfigDenied && !configQuery.isFetching;
  const showAwaitingReloadAlert = awaitingFreshConfig && (configQuery.isError || isConfigIdle);
  const renderReload = (
    message: string,
    variant: AdminAlertVariant = 'warning',
    onRetry: () => void = () => void configQuery.refetch(),
  ) => (
    <AdminAlert
      variant={variant}
      action={
        <Button
          ref={retryButtonRef}
          type="button"
          variant="default"
          className="vpm-touch-control"
          data-testid="sla-config-retry-base"
          loading={isReloading}
          disabled={isReloading}
          onClick={onRetry}
        >
          {t('common:retry')}
        </Button>
      }
    >
      {isReloading ? t('common:loading') : message}
    </AdminAlert>
  );
  const saveDisabled =
    activeForm === null ||
    isSaving ||
    awaitingFreshConfig ||
    syncState.phase === 'writing' ||
    !isConfigSettled ||
    staleBlocksSave ||
    unchanged;

  return (
    <Card
      component="section"
      aria-labelledby={headingId}
      data-testid="sla-config-panel"
      data-reload-focus-holder
      tabIndex={-1}
      style={{
        backgroundColor: tokens.colors.surface,
        borderColor: tokens.colors.border,
      }}
    >
      <Stack gap="md">
        <Stack gap={4}>
          <Title order={2} id={headingId}>
            {t('sla:config.sectionTitle')}
          </Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('sla:config.subtitle')}
          </Text>
        </Stack>

        <form onSubmit={(e) => void handleSubmit(e)} noValidate data-testid="sla-config-form">
          <Stack gap="md">
            <CustomerField
              value={selectedCustomerId}
              onChange={handleSelectCustomer}
              canView={canViewCustomers}
              sourcesEnabled={sourcesEnabled}
              disabled={isSaving}
            />

            {selectedCustomerId === null ? (
              <Text size="sm" c={tokens.colors.muted}>
                {t('sla:config.selectPrompt')}
              </Text>
            ) : isConfigDenied ? (
              renderReload(
                translateApiError(t, configDenied.deniedError),
                'danger',
                configDenied.retry,
              )
            ) : showAwaitingReloadAlert ? (
              <AdminAlert
                variant="warning"
                action={
                  <Button
                    type="button"
                    variant="default"
                    className="vpm-touch-control"
                    data-testid="sla-config-retry-reload"
                    onClick={() => void configQuery.refetch()}
                  >
                    {t('sla:config.actions.reload')}
                  </Button>
                }
              >
                {t('sla:config.awaitingReload')}
              </AdminAlert>
            ) : activeForm === null ? (
              configQuery.isError ? (
                renderReload(translateApiError(t, configQuery.error), 'danger')
              ) : isConfigStopped ? (
                renderReload(t('sla:config.baseUnavailable'))
              ) : (
                <LoadingState rows={3} />
              )
            ) : (
              <Stack gap="md">
                <Group gap="sm" wrap="wrap" align="center">
                  {activeForm.base.is_default ? (
                    <Badge
                      component="span"
                      variant="light"
                      radius="xl"
                      data-testid="sla-config-default-badge"
                      styles={{
                        root: {
                          backgroundColor: tokens.colors['warning-soft'],
                          color: tokens.colors.warning,
                          textTransform: 'none',
                        },
                      }}
                    >
                      {t('sla:config.defaultBadge')}
                    </Badge>
                  ) : (
                    <Text size="sm" c={tokens.colors.muted} data-testid="sla-config-version">
                      {t('sla:config.savedVersion', { version: activeForm.base.rule_version })}
                    </Text>
                  )}
                </Group>

                {savedNoticeCustomerId === selectedCustomerId && !isConfigDenied ? (
                  <div data-testid="sla-config-saved-notice">
                    <AdminAlert variant="success">{t('sla:config.savedNotice')}</AdminAlert>
                  </div>
                ) : null}

                {serverMapped.general ? (
                  <AdminAlert variant="danger">{serverMapped.general}</AdminAlert>
                ) : null}

                {stalePhase !== null ? (
                  <StaleVersionPanel
                    phase={stalePhase}
                    disabled={isSaving || awaitingFreshConfig || syncState.phase === 'writing'}
                    onLoadLatest={() => void handleLoadLatest()}
                    onMerge={handleMergeLatest}
                    onDiscard={handleDiscardChanges}
                    onResolveConflict={handleResolveConflict}
                  />
                ) : null}
                {!isConfigSettled &&
                !awaitingFreshConfig &&
                (stalePhase === null || stalePhase.kind === 'resolving')
                  ? renderReload(t('sla:config.baseUnavailable'))
                  : null}

                <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
                  <TextInput
                    label={t('sla:config.fields.feedbackThresholdMinutes')}
                    description={
                      feedbackHours !== null
                        ? t('sla:config.hoursEquivalent', { hours: feedbackHours })
                        : undefined
                    }
                    inputMode="numeric"
                    value={activeForm.draft.feedback_threshold_minutes}
                    readOnly={inputsReadOnly}
                    error={fieldError('feedback_threshold_minutes')}
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={INPUT_STYLES}
                    data-testid="sla-config-feedback"
                    onChange={(e) => {
                      clearFieldError('feedback_threshold_minutes');
                      const val = e.currentTarget.value;
                      setForm((prev) =>
                        prev
                          ? {
                              ...prev,
                              draft: { ...prev.draft, feedback_threshold_minutes: val },
                            }
                          : prev,
                      );
                    }}
                  />

                  <TextInput
                    label={t('sla:config.fields.earlyArrivalWarnMinutes')}
                    description={
                      warnHours !== null
                        ? t('sla:config.hoursEquivalent', { hours: warnHours })
                        : undefined
                    }
                    inputMode="numeric"
                    value={activeForm.draft.early_arrival_warn_minutes}
                    readOnly={inputsReadOnly}
                    error={fieldError('early_arrival_warn_minutes')}
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={INPUT_STYLES}
                    data-testid="sla-config-warn"
                    onChange={(e) => {
                      clearFieldError('early_arrival_warn_minutes');
                      const val = e.currentTarget.value;
                      setForm((prev) =>
                        prev
                          ? {
                              ...prev,
                              draft: { ...prev.draft, early_arrival_warn_minutes: val },
                            }
                          : prev,
                      );
                    }}
                  />

                  <TextInput
                    label={t('sla:config.fields.runningHoursPerDay')}
                    inputMode="decimal"
                    value={activeForm.draft.running_hours_per_day}
                    readOnly={inputsReadOnly}
                    error={fieldError('running_hours_per_day')}
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={INPUT_STYLES}
                    data-testid="sla-config-running-hours"
                    onChange={(e) => {
                      clearFieldError('running_hours_per_day');
                      const val = e.currentTarget.value;
                      setForm((prev) =>
                        prev
                          ? { ...prev, draft: { ...prev.draft, running_hours_per_day: val } }
                          : prev,
                      );
                    }}
                  />
                </SimpleGrid>

                <Checkbox
                  label={t('sla:config.fields.subtractPause')}
                  checked={activeForm.draft.subtract_pause}
                  disabled={inputsReadOnly}
                  styles={CHECKBOX_STYLES}
                  data-testid="sla-config-subtract-pause"
                  onChange={(e) => {
                    clearFieldError('subtract_pause');
                    const checked = e.currentTarget.checked;
                    setForm((prev) =>
                      prev ? { ...prev, draft: { ...prev.draft, subtract_pause: checked } } : prev,
                    );
                  }}
                />

                <Group justify="flex-end" wrap="wrap">
                  <Button
                    type="submit"
                    className="vpm-touch-control"
                    loading={isSaving}
                    disabled={saveDisabled}
                    data-testid="sla-config-save"
                  >
                    {t('sla:config.actions.save')}
                  </Button>
                </Group>
              </Stack>
            )}
          </Stack>
        </form>
      </Stack>

      <Modal
        opened={pendingCustomerId !== null}
        onClose={() => setPendingCustomerId(null)}
        title={t('sla:config.unsaved.title')}
        centered
        closeButtonProps={{ 'aria-label': t('common:close'), className: 'vpm-touch-control' }}
      >
        <Stack gap="md">
          <Text size="sm">{t('sla:config.unsaved.message')}</Text>
          <Group justify="flex-end" wrap="wrap" gap="sm">
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              data-testid="sla-config-unsaved-stay"
              onClick={() => setPendingCustomerId(null)}
            >
              {t('sla:config.unsaved.stay')}
            </Button>
            <Button
              type="button"
              variant="filled"
              className="vpm-touch-control"
              data-testid="sla-config-unsaved-confirm"
              onClick={() => {
                if (pendingCustomerId !== null) {
                  switchCustomerNow(pendingCustomerId);
                }
              }}
            >
              {t('sla:config.unsaved.discardAndSwitch')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Card>
  );
}
