import { ActionIcon, Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconX } from '@tabler/icons-react';
import { hashKey, useQueryClient, type Query, type QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import type { EmailMode, EmailTemplateDto, ReprocessEmailsInput } from '@vpm/shared';
import { useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert } from '../../components/admin/AdminAlert';
import { FormModalShell } from '../../components/admin/FormModalShell';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import {
  emailTemplatesKeys,
  useEmailTemplate,
  useEmailTemplateMutations,
} from '../../queries/email-templates';
import type { ScopedWriteResult } from '../../queries/scoped-write';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import { useReloadAck } from '../customers/useRecordModal';
import { EquipmentFacts, EquipmentPanelCard } from '../equipment/EquipmentInfoPanels';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { formatUserDateTime } from '../users/user-helpers';
import { EmailModeBadge } from './EmailModeBadge';
import { EmailTemplateForm, type TemplateFailure } from './EmailTemplateForm';
import { ModeModal } from './ModeModal';
import { ReprocessModal } from './ReprocessModal';
import {
  buildTemplateInput,
  isTemplateDirty,
  modeLabel,
  templateDraftFrom,
  templateErrorFields,
  type TemplateDraft,
} from './template-form';

const LIST_PATH = '/mau-email';

/** Một lần GET thành công, nhận theo số lần cập nhật như `ConfigPanel`. */
interface TemplateLoad {
  query: Query;
  count: number;
}

interface LoadedForm {
  draft: TemplateDraft;
  /** Bản gốc của nháp, nơi lấy `base_version`. */
  base: EmailTemplateDto;
  /** Lần GET gần nhất đã xét. `null` sau khi ghi, để GET kế tiếp luôn dựng lại nháp. */
  seen: TemplateLoad | null;
  /** Bản mới hơn `base` do GET nền trả về lúc đang có nháp. Nháp hết thay đổi thì chuyển sang bản này. */
  newer: EmailTemplateDto | null;
}

type CommandModal = 'mode' | 'reprocess';

type PageModal =
  | { kind: 'discard'; openSeq: number; next: CommandModal }
  | {
      kind: 'mode';
      openSeq: number;
      base: EmailTemplateDto;
      hasConflict: boolean;
      error: unknown;
    }
  | { kind: 'reprocess'; openSeq: number; error: unknown };

/** Lệnh vừa xong, để báo trên trang. */
type Notice =
  { kind: 'saved' } | { kind: 'mode'; mode: string } | { kind: 'queued'; count: number };

interface PageState {
  /** Tăng mỗi khi dựng nháp mới hoặc bỏ nháp. Lời gọi mang số cũ bị bỏ. */
  draftSeq: number;
  /** Tăng mỗi khi mở một hộp. */
  openSeq: number;
  /** Phiên, người dùng và mẫu của nháp. */
  owner: string;
  form: LoadedForm | null;
  hasConflict: boolean;
  failure: TemplateFailure | null;
  modal: PageModal | null;
  notice: Notice | null;
  /** Mẫu vừa bật lại từ `OFF`: gợi ý chạy lại thư nhận trong lúc tắt. */
  suggestsReprocess: boolean;
  /**
   * Máy chủ vừa báo mẫu đang hiện đã cũ (409, hoặc mẫu đã tắt). Khóa cả trang, chỉ bỏ cùng lúc với
   * việc áp bản GET mới vào biểu mẫu. Chỉ bật khi biểu mẫu sạch nên không mất nháp.
   */
  needsFreshTemplate: boolean;
}

type PageStatus =
  | 'loading'
  | 'load_failed'
  | 'clean'
  | 'dirty'
  | 'writing'
  | 'conflict'
  | 'awaiting_reload'
  | 'verifying';

type Command = 'save' | CommandModal;

function withForm(state: PageState, form: LoadedForm | null): PageState {
  return { ...state, draftSeq: state.draftSeq + 1, form, hasConflict: false, failure: null };
}

const loadedForm = (template: EmailTemplateDto, seen: TemplateLoad | null): LoadedForm => ({
  draft: templateDraftFrom(template),
  base: template,
  seen,
  newer: null,
});

const markSeen = (state: PageState, seen: TemplateLoad | null): PageState =>
  state.form === null ? state : { ...state, form: { ...state.form, seen } };

function openModal(state: PageState, kind: CommandModal, template: EmailTemplateDto): PageState {
  const openSeq = state.openSeq + 1;
  return {
    ...state,
    openSeq,
    modal:
      kind === 'mode'
        ? { kind, openSeq, base: template, hasConflict: false, error: null }
        : { kind, openSeq, error: null },
  };
}

function readLoad(
  queryClient: QueryClient,
  queryKey: ReturnType<typeof emailTemplatesKeys.detail>,
): TemplateLoad | null {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  return query === undefined ? null : { query, count: query.state.dataUpdateCount };
}

const isSameLoad = (a: TemplateLoad | null, b: TemplateLoad | null): boolean =>
  a?.query === b?.query && a?.count === b?.count;

const hasStatus = (error: unknown, status: number): boolean =>
  error instanceof ApiRequestError && error.status === status;

/** Đổi mẫu thì dựng lại cả cây, để nháp và hộp của mẫu trước không còn. */
export function EmailTemplateDetailPage() {
  const { id } = useParams();
  const templateId = Number(id);
  return <EmailTemplateDetail key={templateId} templateId={templateId} />;
}

function EmailTemplateDetail({ templateId }: { templateId: number }) {
  const { t } = useTranslation(['mailbox', 'common', 'errors', 'customers']);
  const navigate = useNavigate();
  const { me } = useSession();
  const queryClient = useQueryClient();
  const mutations = useEmailTemplateMutations(templateId);
  const { syncState, scopeGenAtRender, deps } = mutations;

  const userId = me?.id ?? null;
  const templateKey = emailTemplatesKeys.detail(userId, templateId);
  const denied = useDeniedQuery(templateKey);
  const isDenied = denied.deniedError !== null;
  const templateQuery = useEmailTemplate(templateId, !isDenied);
  const source = toSourceState(templateQuery, denied);
  const { isFreshAfterWrite, needsReload } = useReloadAck({
    queryKey: templateKey,
    query: templateQuery,
    isDenied,
    write: mutations,
  });
  const latest = useLatestRecord<EmailTemplateDto, EmailTemplateDto>({
    queryKey: templateKey,
    query: templateQuery,
    pick: (data) => data,
  });

  const owner = hashKey([scopeGenAtRender, ...templateKey]);
  const [storedState, setState] = useState<PageState>(() => ({
    draftSeq: 0,
    openSeq: 0,
    owner,
    form: null,
    hasConflict: false,
    failure: null,
    modal: null,
    notice: null,
    suggestsReprocess: false,
    // Rời trang lúc chưa tải lại được rồi quay lại: cache vẫn là bản đã biết là cũ.
    needsFreshTemplate: queryClient.getQueryState(templateKey)?.isInvalidated === true,
  }));
  /** Lệnh đang chạy từ lần dựng này của màn. */
  const [pending, setPending] = useState<Command | null>(null);

  const isAwaitingReload = syncState.phase === 'awaiting_reload';
  const isWriting = pending !== null || (syncState.phase !== 'idle' && !isAwaitingReload);

  const statusOf = ({ form, hasConflict, needsFreshTemplate }: PageState): PageStatus => {
    if (form === null) {
      const isLoading =
        !isDenied &&
        (templateQuery.fetchStatus === 'fetching' ||
          (templateQuery.isPending && templateQuery.fetchStatus === 'idle'));
      return isLoading ? 'loading' : 'load_failed';
    }
    if (isWriting) return 'writing';
    if (hasConflict) return 'conflict';
    if (isAwaitingReload) return 'awaiting_reload';
    if (needsFreshTemplate) return 'verifying';
    return isTemplateDirty(form.draft, form.base) ? 'dirty' : 'clean';
  };

  // Tính ngay trong lần dựng này, để dữ liệu bị từ chối hoặc của phiên trước không hiện thêm lần nào.
  let state = storedState;
  if (
    state.owner !== owner ||
    (isDenied && (state.form !== null || state.notice !== null || state.suggestsReprocess))
  ) {
    state = {
      ...withForm(state, null),
      owner,
      modal: null,
      notice: null,
      suggestsReprocess: false,
      needsFreshTemplate: false,
    };
  }
  const { data } = source;
  const load = readLoad(queryClient, templateKey);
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
  // Mở khóa và áp bản mới trong cùng một lượt. Bản giống hệt giữ nguyên tham chiếu nhưng vẫn phải mở.
  if (state.form !== null && latest.status === 'ready' && statusOf(state) === 'verifying') {
    const fresh = latest.record;
    state = {
      ...(fresh === state.form.base
        ? markSeen(state, load)
        : withForm(state, loadedForm(fresh, load))),
      needsFreshTemplate: false,
    };
  }
  // Nháp vừa hết thay đổi (bỏ, hoặc tự gõ lại như cũ) mà GET nền đã có bản mới hơn thì theo bản mới.
  if (state.form !== null && state.form.newer !== null && statusOf(state) === 'clean') {
    state = withForm(state, loadedForm(state.form.newer, state.form.seen));
  }
  if (state !== storedState) {
    setState(state);
  }

  const { form, failure, hasConflict, modal, notice } = state;
  const status = statusOf(state);
  const canEdit = status === 'clean' || status === 'dirty';

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const activeRef = useRef<{ state: PageState; status: PageStatus }>({ state, status: 'loading' });
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useInsertionEffect(() => {
    activeRef.current = { state, status };
  }, [state, status]);

  const canEditNow = () =>
    !submittingRef.current &&
    (activeRef.current.status === 'clean' || activeRef.current.status === 'dirty');

  const handleChange = (draftSeq: number, update: (draft: TemplateDraft) => TemplateDraft) => {
    if (!canEditNow()) {
      return;
    }
    setState((prev) =>
      prev.draftSeq === draftSeq && prev.form !== null
        ? { ...prev, notice: null, form: { ...prev.form, draft: update(prev.form.draft) } }
        : prev,
    );
  };

  const handleDiscard = (draftSeq: number) => {
    if (!canEditNow()) {
      return;
    }
    setState((prev) =>
      prev.draftSeq === draftSeq && prev.form !== null
        ? withForm(prev, { ...prev.form, draft: templateDraftFrom(prev.form.base) })
        : prev,
    );
  };

  const handleLoadLatest = (draftSeq: number, template: EmailTemplateDto) => {
    setState((prev) =>
      prev.draftSeq === draftSeq && prev.hasConflict
        ? withForm(prev, loadedForm(template, prev.form?.seen ?? null))
        : prev,
    );
  };

  /** Hai lệnh này dùng mẫu đã lưu, nên đang có nháp thì phải hỏi trước. */
  const handleOpen = (kind: CommandModal) => {
    if (!canEditNow()) {
      return;
    }
    const isDirty = activeRef.current.status === 'dirty';
    setState((prev) => {
      if (prev.form === null || prev.modal !== null) {
        return prev;
      }
      if (!isDirty) {
        return openModal(prev, kind, prev.form.base);
      }
      const openSeq = prev.openSeq + 1;
      return { ...prev, openSeq, modal: { kind: 'discard', openSeq, next: kind } };
    });
  };

  const handleDiscardAndOpen = (openSeq: number) => {
    if (!canEditNow()) {
      return;
    }
    const cached = queryClient.getQueryData<EmailTemplateDto>(templateKey);
    const seen = readLoad(queryClient, templateKey);
    setState((prev) => {
      if (prev.modal?.kind !== 'discard' || prev.modal.openSeq !== openSeq || prev.form === null) {
        return prev;
      }
      const template = cached ?? prev.form.base;
      return openModal(withForm(prev, loadedForm(template, seen)), prev.modal.next, template);
    });
  };

  const handleClose = (openSeq: number) => {
    if (submittingRef.current) {
      return;
    }
    setState((prev) => (prev.modal?.openSeq === openSeq ? { ...prev, modal: null } : prev));
  };

  /**
   * Phần chung của ba lệnh. Lần gửi đã cũ (đổi phiên, rời trang, đóng hộp, dựng nháp khác) thì không
   * báo gì và không điều hướng.
   */
  const run = async <T,>(
    command: Command,
    isTargetActive: () => boolean,
    send: (expectedScope: number) => Promise<ScopedWriteResult<T>>,
    { onSuccess, onError }: { onSuccess: (data: T) => void; onError: (error: unknown) => void },
  ): Promise<void> => {
    const expectedScope = scopeGenAtRender;
    const isCurrent = () =>
      mountedRef.current && deps.getScopeGeneration() === expectedScope && isTargetActive();
    if (submittingRef.current || !isCurrent()) {
      return;
    }
    // Bị từ chối thì cache mất ngay, còn nháp và hộp chỉ mất ở lần dựng sau.
    if (queryClient.getQueryData(templateKey) === undefined) {
      return;
    }

    submittingRef.current = true;
    setPending(command);
    try {
      const result = await send(expectedScope);
      if (!isCurrent()) {
        return;
      }
      if (result.status === 'succeeded') {
        onSuccess(result.data);
      } else if (result.status === 'error') {
        if (hasStatus(result.error, 404)) {
          void queryClient.invalidateQueries({ queryKey: emailTemplatesKeys.list(userId) });
          void navigate(LIST_PATH, { replace: true });
          return;
        }
        onError(result.error);
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setPending(null);
      }
    }
  };

  // Đánh dấu cũ trước, để "Tải bản mới" không lấy nhầm bản đang có trong cache.
  const reloadTemplate = () =>
    void queryClient.invalidateQueries({ queryKey: templateKey, exact: true });

  /** Tải lại và khóa cả trang tới khi có bản mới, kể cả khi đã đóng hộp. */
  const requireFreshTemplate = () => {
    reloadTemplate();
    setState((prev) => ({ ...prev, needsFreshTemplate: true }));
  };

  const handleSave = (draftSeq: number) => {
    const { state: active, status: activeStatus } = activeRef.current;
    if (active.form === null || activeStatus !== 'dirty' || submittingRef.current) {
      return;
    }
    const { draft, base } = active.form;
    const input = buildTemplateInput(draft, base);
    if (input === null) {
      return;
    }
    setState((prev) => ({ ...prev, failure: null, notice: null }));
    void run(
      'save',
      () => activeRef.current.state.draftSeq === draftSeq,
      (expectedScope) => mutations.update({ input, expectedScope }),
      {
        onSuccess: (template) =>
          setState((prev) => ({
            ...withForm(prev, loadedForm(template, null)),
            notice: { kind: 'saved' },
          })),
        onError: (error) => {
          // Bản về trong lúc ghi không được áp vào nháp đang giữ lại, chỉ GET sau đó mới được.
          const skipped = readLoad(queryClient, templateKey);
          const isStale = isStaleVersionError(error);
          if (isStale) {
            reloadTemplate();
          }
          setState((prev) => ({
            ...markSeen(prev, skipped),
            ...(isStale
              ? { hasConflict: true }
              : { failure: { error, fields: templateErrorFields(draft) } }),
          }));
        },
      },
    );
  };

  const isModalActive = (openSeq: number) => () =>
    activeRef.current.state.modal?.openSeq === openSeq;

  /** Sửa đúng hộp của lượt mở này. */
  const patchModal = (openSeq: number, patch: { error?: unknown; hasConflict?: boolean }) =>
    setState((prev) =>
      prev.modal?.openSeq === openSeq ? { ...prev, modal: { ...prev.modal, ...patch } } : prev,
    );

  const handleSetMode = (openSeq: number, base: EmailTemplateDto, mode: EmailMode) => {
    if (activeRef.current.status !== 'clean' || submittingRef.current) {
      return;
    }
    patchModal(openSeq, { error: null });
    void run(
      'mode',
      isModalActive(openSeq),
      (expectedScope) =>
        mutations.setMode({ input: { base_version: base.version, mode }, expectedScope }),
      {
        onSuccess: (template) =>
          setState((prev) => ({
            ...withForm(prev, loadedForm(template, null)),
            modal: null,
            notice: { kind: 'mode', mode: template.mode },
            suggestsReprocess: base.mode === 'OFF' && template.mode === 'CHAY_THU',
          })),
        onError: (error) => {
          if (isStaleVersionError(error)) {
            requireFreshTemplate();
            patchModal(openSeq, { hasConflict: true });
          } else {
            patchModal(openSeq, { error });
          }
        },
      },
    );
  };

  const handleModeLatest = (openSeq: number, template: EmailTemplateDto) =>
    setState((prev) =>
      prev.modal?.kind === 'mode' && prev.modal.openSeq === openSeq
        ? { ...prev, modal: { ...prev.modal, base: template, hasConflict: false, error: null } }
        : prev,
    );

  const handleReprocess = (openSeq: number, input: ReprocessEmailsInput) => {
    if (activeRef.current.status !== 'clean' || submittingRef.current) {
      return;
    }
    patchModal(openSeq, { error: null });
    void run(
      'reprocess',
      isModalActive(openSeq),
      (expectedScope) => mutations.reprocess({ input, expectedScope }),
      {
        onSuccess: ({ queued }) =>
          setState((prev) => ({
            ...prev,
            modal: null,
            notice: { kind: 'queued', count: queued },
            suggestsReprocess: false,
          })),
        onError: (error) => {
          if (error instanceof ApiRequestError && error.code === 'EMAIL_TEMPLATE_OFF') {
            requireFreshTemplate();
          }
          patchModal(openSeq, { error });
        },
      },
    );
  };

  const reloadAction = (
    <Button type="button" variant="default" className="vpm-touch-control" onClick={source.retry}>
      {t('customers:sync.reload')}
    </Button>
  );
  const dismissAction = (onDismiss: () => void) => (
    <ActionIcon
      type="button"
      variant="subtle"
      color="gray"
      className="vpm-touch-control"
      aria-label={t('common:close')}
      onClick={onDismiss}
    >
      <IconX size={16} aria-hidden="true" />
    </ActionIcon>
  );

  const noticeText = (current: Notice): string => {
    switch (current.kind) {
      case 'saved':
        return t('mailbox:templates.notice.saved');
      case 'mode':
        return t('mailbox:templates.notice.mode', { mode: modeLabel(t, current.mode) });
      case 'queued':
        return current.count === 0
          ? t('mailbox:templates.notice.queuedNone')
          : t('mailbox:templates.notice.queued', { count: current.count });
    }
  };
  const renderNotice = () => {
    const text = notice === null ? null : noticeText(notice);
    if (needsReload && !isDenied) {
      return (
        <AdminAlert variant="warning" action={reloadAction}>
          {text === null ? null : `${text} `}
          {t('mailbox:templates.notice.reloadFailed')}
        </AdminAlert>
      );
    }
    return text === null ? null : (
      <AdminAlert
        variant="success"
        action={dismissAction(() => setState((prev) => ({ ...prev, notice: null })))}
      >
        {text}
      </AdminAlert>
    );
  };

  if (form === null) {
    const error = denied.deniedError ?? templateQuery.error;
    if (status === 'loading') {
      return <LoadingState rows={6} />;
    }
    if (error !== null) {
      return <ErrorState error={error} onRetry={source.retry} />;
    }
    return (
      renderNotice() ?? (
        <AdminAlert variant="danger" action={reloadAction}>
          {t('mailbox:templates.loadFailed')}
        </AdminAlert>
      )
    );
  }

  const { base } = form;
  // Đang có nháp thì trang vẫn hiện bản gốc của nháp, nhưng chế độ thật có thể đã đổi.
  const currentMode = (form.newer ?? base).mode;
  const { condition, fields } = base.definition;
  const dash = t('mailbox:emptyValue');

  const renderModal = () => {
    if (modal === null) {
      return null;
    }
    const { openSeq } = modal;
    const close = () => handleClose(openSeq);
    switch (modal.kind) {
      case 'discard':
        return (
          <FormModalShell
            key={openSeq}
            opened
            title={t('mailbox:templates.discard.title')}
            isSubmitting={false}
            submitLabel={t('mailbox:templates.discard.submit')}
            cancelLabel={t('mailbox:templates.discard.stay')}
            onClose={close}
            onSubmit={() => handleDiscardAndOpen(openSeq)}
          >
            <Text>{t(`mailbox:templates.discard.${modal.next}`)}</Text>
          </FormModalShell>
        );
      case 'mode':
        return (
          <ModeModal
            key={openSeq}
            base={modal.base}
            isSubmitting={pending === 'mode'}
            submitDisabled={status !== 'clean'}
            error={modal.error}
            conflict={modal.hasConflict ? latest : null}
            onLoadLatest={(template) => handleModeLatest(openSeq, template)}
            onClose={close}
            onSubmit={(mode) => handleSetMode(openSeq, modal.base, mode)}
          />
        );
      case 'reprocess':
        return (
          <ReprocessModal
            key={openSeq}
            isOff={base.mode === 'OFF'}
            isSubmitting={pending === 'reprocess'}
            submitDisabled={status !== 'clean'}
            awaiting={state.needsFreshTemplate ? latest : null}
            error={modal.error}
            onEdit={() => patchModal(openSeq, { error: null })}
            onClose={close}
            onSubmit={(input) => handleReprocess(openSeq, input)}
          />
        );
    }
  };

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <Group gap="sm" wrap="wrap" style={{ minWidth: 0 }}>
          <Title order={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {base.name}
          </Title>
          <EmailModeBadge mode={base.mode} />
        </Group>
        <Group gap="sm" wrap="wrap">
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={!canEdit}
            onClick={() => handleOpen('mode')}
          >
            {t('mailbox:templates.mode.open')}
          </Button>
          <Button
            type="button"
            variant="default"
            className="vpm-touch-control"
            disabled={!canEdit}
            onClick={() => handleOpen('reprocess')}
          >
            {t('mailbox:templates.reprocess.open')}
          </Button>
        </Group>
      </Group>

      {renderNotice()}
      {canEdit && templateQuery.isError ? (
        <AdminAlert variant="danger" action={reloadAction}>
          {translateApiError(t, templateQuery.error)}
        </AdminAlert>
      ) : null}
      {status === 'verifying' && latest.status === 'loading' ? (
        <AdminAlert variant="warning" role="status">
          {t('mailbox:templates.reprocess.checking')}
        </AdminAlert>
      ) : null}
      {status === 'verifying' && latest.status === 'failed' ? (
        <AdminAlert variant="danger" action={reloadAction}>
          {t('mailbox:templates.reprocess.checkFailed')}
        </AdminAlert>
      ) : null}
      {state.suggestsReprocess && currentMode !== 'OFF' ? (
        <AdminAlert
          variant="warning"
          role="status"
          action={
            <Group gap="xs" wrap="nowrap">
              <Button
                type="button"
                variant="default"
                className="vpm-touch-control"
                disabled={!canEdit}
                onClick={() => handleOpen('reprocess')}
              >
                {t('mailbox:templates.suggest.open')}
              </Button>
              {dismissAction(() => setState((prev) => ({ ...prev, suggestsReprocess: false })))}
            </Group>
          }
        >
          {t('mailbox:templates.suggest.text')}
        </AdminAlert>
      ) : null}

      <Card
        data-testid="email-template-header"
        style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
      >
        <EquipmentFacts
          facts={[
            [t('mailbox:templates.fields.customer'), base.customer.name],
            [t('mailbox:templates.fields.mode'), modeLabel(t, base.mode)],
            [t('mailbox:templates.fields.version'), String(base.version)],
            [t('mailbox:templates.fields.updatedAt'), formatUserDateTime(base.updated_at, dash)],
          ]}
        />
      </Card>

      <EquipmentPanelCard testId="email-template-form" title={t('mailbox:templates.form.title')}>
        <EmailTemplateForm
          key={state.draftSeq}
          draftSeq={state.draftSeq}
          draft={form.draft}
          base={base}
          isLocked={!canEdit}
          isSaving={pending === 'save'}
          canSave={status === 'dirty'}
          canDiscard={status === 'dirty'}
          failure={failure}
          conflict={hasConflict ? latest : null}
          onChange={handleChange}
          onSave={handleSave}
          onDiscard={handleDiscard}
          onLoadLatest={handleLoadLatest}
        />
      </EquipmentPanelCard>

      <EquipmentPanelCard
        testId="email-template-advanced"
        title={t('mailbox:templates.advanced.title')}
      >
        <Text size="sm" c={tokens.colors.muted}>
          {t('mailbox:templates.advanced.hint')}
        </Text>
        <EquipmentFacts
          facts={[
            [t('mailbox:templates.advanced.subject'), condition.subject_hint_regex || dash],
            [t('mailbox:templates.advanced.terminal_no'), fields.terminal_no.regex || dash],
            [t('mailbox:templates.advanced.reference_no'), fields.reference_no.regex || dash],
          ]}
        />
      </EquipmentPanelCard>

      {renderModal()}
    </Stack>
  );
}
