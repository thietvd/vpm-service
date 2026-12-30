import { ActionIcon, Button, Card, Group, Stack, Text, Title } from '@mantine/core';
import { IconArrowLeft, IconEye, IconEyeOff, IconX } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  EmailActionResultDto,
  EmailDetailDto,
  EmailManualEditDto,
  IgnoreEmailInput,
  ParsedEmailV1,
  UpdateEmailManualInput,
} from '@vpm/shared';
import type { TFunction } from 'i18next';
import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert, type AdminAlertVariant } from '../../components/admin/AdminAlert';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import {
  getRevocations,
  isMailHiddenSince,
  subscribeMailHidden,
  useMailMarks,
  useRevocations,
} from '../../queries/mail-marks';
import {
  dropEquipmentSearches,
  hidesMore,
  isDeniedError,
  isOutdatedMailError,
  mailboxKeys,
  purgeMails,
  refreshMails,
  useEmailActions,
  useEmailMessage,
} from '../../queries/mailbox';
import { evictReviews } from '../../queries/review-cache';
import type { ScopedWriteResult } from '../../queries/scoped-write';
import { useSession } from '../../session/useSession';
import { tokens } from '../../theme/tokens.gen';
import {
  EquipmentFacts,
  EquipmentPanelCard,
  type EquipmentFact,
} from '../equipment/EquipmentInfoPanels';
import { toSourceState, useDeniedQuery } from '../users/useDeniedQuery';
import { useLatestRecord } from '../users/useLatestRecord';
import { formatUserDateTime } from '../users/user-helpers';
import { EmailActionBar, type EmailAction } from './EmailActionBar';
import { EmailIgnoreModal } from './EmailIgnoreModal';
import { EmailManualModal } from './EmailManualModal';
import { EmailSourcePanel } from './EmailSourcePanel';
import { EmailStateBadge } from './EmailStateBadge';
import { announceLeftScope, useMailReturn } from './mail-return';
import { codeLabel, repeatLabel } from './mailbox-format';

/** Đổi thư thì dựng lại cả cây, để khung thư gốc và lỗi của thư trước không còn. */
export function EmailDetailPage() {
  const { id } = useParams();
  const emailId = Number(id);
  return (
    <Stack gap="md">
      <BackToListButton />
      <EmailDetail key={emailId} emailId={emailId} />
    </Stack>
  );
}

function BackToListButton() {
  const { t } = useTranslation('mailbox');
  const { isFromQueue, returnToList } = useMailReturn();
  return (
    <Group>
      <Button
        type="button"
        variant="subtle"
        className="vpm-touch-control"
        leftSection={<IconArrowLeft size={16} aria-hidden="true" />}
        onClick={returnToList}
      >
        {t(`mailbox:return.${isFromQueue ? 'toQueue' : 'toMailbox'}`)}
      </Button>
    </Group>
  );
}

interface EmailModal {
  kind: 'EDIT' | 'IGNORE';
  openSeq: number;
  /** Bản gốc của nháp, nơi lấy `base_version`. */
  base: EmailDetailDto;
  hasConflict: boolean;
  error: unknown;
}

/** Kết quả của lệnh vừa xong, để báo trên trang. */
type Notice =
  | { kind: 'saved' | 'ignored' | 'handledElsewhere' | 'dataHidden' | 'scopeChanged' }
  | { kind: 'reprocessed'; state: string; reason: string | null }
  /** Chạy lại xong nhưng thư đã bị từ chối hoặc ẩn: không giữ `state`, `reason` của thư. */
  | { kind: 'reprocessedHidden' }
  | { kind: 'error'; error: unknown };

function EmailDetail({ emailId }: { emailId: number }) {
  const { t } = useTranslation(['mailbox', 'common', 'errors', 'customers']);
  const queryClient = useQueryClient();
  const { me } = useSession();
  const userId = me?.id ?? null;
  const detailKey = mailboxKeys.detail(userId, emailId);
  const { returnToList } = useMailReturn();

  const actions = useEmailActions(emailId);
  const { syncState, scopeGenAtRender, deps } = actions;
  const { hidden, openSeq, dismissHidden, isOutdated, clearOutdated } = useMailMarks(
    userId,
    scopeGenAtRender,
    emailId,
  );
  const revocations = useRevocations(userId);
  const [seenMailsRevoked, setSeenMailsRevoked] = useState(() => revocations.mails);
  const [seenDeniedRevoked, setSeenDeniedRevoked] = useState(() => revocations.denied);
  const isMailAllowedNow = () => getRevocations(userId).mails === seenMailsRevoked;
  /** Màn chỉ tắt truy vấn ở lần dựng sau, nên lượt đọc phải tự xem dấu ngay trước khi gửi. */
  const isMailShownNow = () => !isMailHiddenSince(userId, scopeGenAtRender, emailId, openSeq);
  /** Chi tiết có thể vừa bị dọn vì một thư khác, nên thư gốc phải chờ chi tiết mới. */
  const hasDetailNow = () => queryClient.getQueryData(detailKey) !== undefined;

  const [isSourceOpen, setIsSourceOpen] = useState(false);
  const [modal, setModal] = useState<EmailModal | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [pending, setPending] = useState<EmailAction | null>(null);
  /** Hộp có thể đã bị đóng khi lệnh ghi đang chờ, nên lúc có kết quả phải xem lại. */
  const isModalOpenRef = useRef(false);
  /** Tăng mỗi lần thư bị từ chối hoặc ẩn. Bấm thử lại xóa `isDenied` nhưng không giảm số này. */
  const deniedSeqRef = useRef(0);

  // Lệnh ghi bị từ chối thì đã tự dọn cache. Ở đây là GET của trang bị từ chối: dọn ngay lúc nhận, vì
  // trang có thể bị gỡ trước lần dựng kế tiếp.
  const onDetailDenied = useCallback(() => {
    deniedSeqRef.current += 1;
    isModalOpenRef.current = false;
    setModal(null);
    setIsSourceOpen(false);
    setNotice(null);
    purgeMails(queryClient, userId);
    dropEquipmentSearches(queryClient, userId);
    evictReviews(queryClient, userId);
    refreshMails(queryClient, { exceptId: emailId });
  }, [queryClient, userId, emailId]);

  const denied = useDeniedQuery(detailKey, onDetailDenied);
  const isDenied = denied.deniedError !== null || hidden !== null;
  const emailQuery = useEmailMessage(emailId, !isDenied, isMailShownNow);
  const source = toSourceState(emailQuery, denied);
  const email = isDenied ? undefined : source.data;
  const latest = useLatestRecord<EmailDetailDto, EmailDetailDto>({
    queryKey: detailKey,
    query: emailQuery,
    pick: (data) => data,
  });

  useLayoutEffect(() => {
    return subscribeMailHidden((event) => {
      if (
        event.userId === userId &&
        event.scope === scopeGenAtRender &&
        event.emailId === emailId
      ) {
        deniedSeqRef.current += 1;
        isModalOpenRef.current = false;
        setModal(null);
        setIsSourceOpen(false);
        setNotice(null);
      }
    });
  }, [userId, scopeGenAtRender, emailId]);
  /**
   * Máy chủ đã báo bản đang hiện là cũ: khóa ba nút tới khi có bản GET mới. Dấu và việc làm cũ cache
   * được đặt cùng lúc, nên bản GET xong từ trước dấu không còn là `ready`.
   */
  const hasFreshEmail = latest.status === 'ready';
  const needsFreshEmail = isOutdated && !hasFreshEmail;
  useEffect(() => {
    if (hasFreshEmail) {
      clearOutdated();
    }
  }, [hasFreshEmail, clearOutdated]);
  // Quyền hoặc phạm vi xem thư thay đổi từ luồng khác (403 hoặc 404 ở EM-03):
  // - 403 (`denied` tăng): đóng hộp, thư gốc và xóa thông báo ngay.
  // - 404 (chỉ `mails` tăng): đóng hộp (báo `scopeChanged`) và đóng thư gốc; không có hộp thì giữ thông báo đang có.
  if (revocations.mails > seenMailsRevoked) {
    const isDeniedBump = revocations.denied > seenDeniedRevoked;
    setSeenMailsRevoked(revocations.mails);
    if (isDeniedBump) {
      setSeenDeniedRevoked(revocations.denied);
    }
    if (isSourceOpen) {
      setIsSourceOpen(false);
    }
    if (modal !== null) {
      setModal(null);
    }
    if (isDeniedBump) {
      if (notice !== null) {
        setNotice(null);
      }
    } else if (modal !== null) {
      setNotice({ kind: 'scopeChanged' });
    }
  }
  // Thư vừa ra khỏi phạm vi: thư gốc và hộp luôn đóng mỗi khi `isDenied`.
  // Thông báo cũ đã được xóa ngay lúc sự kiện từ chối/ẩn tới (trong `onDetailDenied` và
  // `subscribeMailHidden`), nên kết quả lệnh đặt sau sự kiện đó luôn được giữ dù React gộp cập nhật.
  if (isDenied && (isSourceOpen || modal !== null)) {
    setIsSourceOpen(false);
    setModal(null);
  }
  if (modal !== null && email !== undefined && hidesMore(modal.base, email)) {
    setModal(null);
    setNotice({ kind: 'dataHidden' });
  }
  // Thư khác, danh sách và kết quả tìm máy có thể còn giữ phần vừa bị che, dù hộp có mở hay không.
  // Phải chừa chính thư này: bản đang hiện là bản mới nhất, bỏ nó thì trang trống.
  const lastEmailRef = useRef<EmailDetailDto>(undefined);
  useEffect(() => {
    if (email === undefined) {
      return;
    }
    const before = lastEmailRef.current;
    lastEmailRef.current = email;
    if (
      email.manual?.equipment_hidden === true ||
      (before !== undefined && hidesMore(before, email))
    ) {
      purgeMails(queryClient, userId, { keepId: emailId });
      dropEquipmentSearches(queryClient, userId);
    }
  }, [email, queryClient, userId, emailId]);

  const mountedRef = useRef(true);
  const submittingRef = useRef(false);
  const openSeqRef = useRef(0);
  useInsertionEffect(() => {
    isModalOpenRef.current = modal !== null;
  }, [modal]);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isLocked =
    pending !== null ||
    syncState.phase !== 'idle' ||
    needsFreshEmail ||
    modal?.hasConflict === true;

  const openModal = (kind: EmailModal['kind'], base: EmailDetailDto) => {
    openSeqRef.current += 1;
    setNotice(null);
    setModal({
      kind,
      openSeq: openSeqRef.current,
      base,
      hasConflict: false,
      error: null,
    });
  };
  const closeModal = () => {
    if (!submittingRef.current) {
      setModal(null);
    }
  };

  const handleError = (error: unknown) => {
    if (isDeniedError(error)) {
      // Trang đã ẩn thư và báo lỗi theo dấu của lệnh ghi.
      return;
    }
    const hasConflict = isStaleVersionError(error);
    if (
      !isModalOpenRef.current ||
      !isMailAllowedNow() ||
      (isOutdatedMailError(error) && !hasConflict)
    ) {
      setModal(null);
      setNotice({ kind: 'error', error });
    } else {
      const patch = hasConflict ? { hasConflict } : { error };
      setModal((prev) => (prev === null ? prev : { ...prev, ...patch }));
    }
  };

  /**
   * Phần chung của ba lệnh. Hộp không đóng được khi đang gửi và đổi thư thì cả cây bị dựng lại, nên
   * kết quả còn dùng được khi trang chưa bị gỡ và phiên chưa đổi.
   */
  const run = async (
    action: EmailAction,
    send: (expectedScope: number) => Promise<ScopedWriteResult<EmailActionResultDto>>,
    noticeOf: (saved: EmailDetailDto, wasDenied: boolean) => Notice,
  ): Promise<void> => {
    const expectedScope = scopeGenAtRender;
    const sentDenied = getRevocations(userId).denied;
    const sentDeniedSeq = deniedSeqRef.current;
    // Bị từ chối hoặc phạm vi vừa đổi thì cache mất ngay, còn nút và hộp chỉ mất ở lần dựng sau.
    if (
      submittingRef.current ||
      queryClient.getQueryData(detailKey) === undefined ||
      !isMailAllowedNow()
    ) {
      return;
    }
    submittingRef.current = true;
    setPending(action);
    setNotice(null);
    setModal((prev) => (prev === null ? prev : { ...prev, error: null }));
    try {
      const result = await send(expectedScope);
      if (
        !mountedRef.current ||
        deps.getScopeGeneration() !== expectedScope ||
        getRevocations(userId).denied !== sentDenied
      ) {
        return;
      }
      if (result.status === 'succeeded') {
        setModal(null);
        if (result.data.email === null) {
          announceLeftScope({ userId, scope: expectedScope });
          returnToList();
        } else {
          setNotice(noticeOf(result.data.email, deniedSeqRef.current !== sentDeniedSeq));
        }
      } else if (result.status === 'error') {
        handleError(result.error);
      }
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setPending(null);
      }
    }
  };

  const saveManual = (input: UpdateEmailManualInput) =>
    void run(
      'EDIT',
      (expectedScope) => actions.updateManual({ input, expectedScope }),
      () => ({ kind: 'saved' }),
    );
  const ignore = (input: IgnoreEmailInput) =>
    void run(
      'IGNORE',
      (expectedScope) => actions.ignore({ input, expectedScope }),
      () => ({ kind: 'ignored' }),
    );
  const reprocess = () =>
    void run(
      'REPROCESS',
      (expectedScope) => actions.reprocess({ expectedScope }),
      // `state`, `reason` là dữ liệu của thư: thư từng bị từ chối hoặc ẩn trong lúc chờ thì không giữ,
      // kể cả khi người dùng đã bấm thử lại. Bị từ chối sau lúc này thì thông báo bị xóa ngay.
      ({ state, reason }, wasDenied) =>
        wasDenied ? { kind: 'reprocessedHidden' } : { kind: 'reprocessed', state, reason },
    );

  const handleLoadLatest = (record: EmailDetailDto) => {
    if (modal !== null && !record.allowed_actions.includes(modal.kind)) {
      setModal(null);
      setNotice({ kind: 'handledElsewhere' });
      return;
    }
    setModal((prev) =>
      prev === null ? prev : { ...prev, base: record, hasConflict: false, error: null },
    );
  };

  const retry = () => {
    denied.retry();
    if (hidden !== null) {
      // Bật lại truy vấn là đủ để tải lại, vì cache đã bị xóa.
      dismissHidden();
    } else {
      source.retry();
    }
  };

  const noticeBar =
    notice === null ? null : <EmailNotice notice={notice} onDismiss={() => setNotice(null)} />;

  // Chỉ thay cả trang khi không có dữ liệu: chưa tải lần nào, hoặc vừa bị bỏ sau một lệnh ghi. Có
  // dữ liệu thì lỗi nền chỉ thêm dải báo.
  if (email === undefined) {
    // Dấu của lệnh ghi thắng lỗi của GET: GET bị từ chối trước đó chưa biết thư đã rời phạm vi.
    const error = hidden !== null ? hidden.error : (denied.deniedError ?? emailQuery.error);
    // Lượt đã gửi lệnh thì sắp về danh sách và báo ở đó. Lượt mở lại sau thì chỉ báo tại đây.
    if (error === null && hidden !== null && pending === null) {
      return <AdminAlert variant="warning">{t('mailbox:detail.outOfScope')}</AdminAlert>;
    }
    return (
      <Stack gap="lg">
        {noticeBar}
        {error !== null ? <ErrorState error={error} onRetry={retry} /> : <LoadingState rows={6} />}
      </Stack>
    );
  }

  const modalProps = {
    isSubmitting: pending !== null,
    isLocked,
    conflict: modal?.hasConflict ? latest : null,
    onLoadLatest: handleLoadLatest,
    onClose: closeModal,
  };
  const canReload = needsFreshEmail && latest.status === 'failed';

  const dash = t('mailbox:emptyValue');
  const { parsed, equipment, manual, ignored, auth_result: auth } = email;
  const missingSourceNote = email.source_deleted_at === null ? 'unavailable' : 'expired';
  const sourceNote = email.has_source ? 'hint' : missingSourceNote;
  const headerFacts: EquipmentFact[] = [
    ...(email.reason !== null
      ? [[t('mailbox:detail.reason'), codeLabel(t, 'reasons', email.reason)] as const]
      : []),
    [t('mailbox:detail.receivedAt'), formatUserDateTime(email.received_at, dash)],
    [t('mailbox:detail.sender'), email.sender || dash],
    [t('mailbox:detail.customer'), email.customer?.name ?? dash],
  ];

  return (
    <Stack gap="lg">
      <Group gap="sm" wrap="wrap">
        <Title order={1} style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {email.subject || t('mailbox:noSubject')}
        </Title>
        <EmailStateBadge state={email.state} />
      </Group>

      <EmailActionBar
        allowed={email.allowed_actions}
        isLocked={isLocked}
        running={pending}
        onAction={(action) => (action === 'REPROCESS' ? reprocess() : openModal(action, email))}
      />

      {noticeBar}
      {canReload ? (
        <AdminAlert
          variant="warning"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={source.retry}
            >
              {t('customers:sync.reload')}
            </Button>
          }
        >
          {t('mailbox:actions.notice.reloadFailed')}
        </AdminAlert>
      ) : source.isFailed ? (
        <AdminAlert
          variant="danger"
          action={
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={source.retry}
            >
              {t('common:retry')}
            </Button>
          }
        >
          {translateApiError(t, emailQuery.error)}
        </AdminAlert>
      ) : null}

      <Card
        data-testid="email-header"
        style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}
      >
        <EquipmentFacts facts={headerFacts} />
      </Card>

      <EquipmentPanelCard testId="email-parsed" title={t('mailbox:detail.parsed.title')}>
        {parsed === null ? (
          <Text>{t(`mailbox:detail.parsed.none.${noParsedKey(email)}`)}</Text>
        ) : (
          <EquipmentFacts facts={parsedFacts(t, parsed, email.lifecycle)} />
        )}
      </EquipmentPanelCard>

      <EquipmentPanelCard testId="email-equipment" title={t('mailbox:detail.equipment.title')}>
        {equipment === null ? (
          <Text>{t('mailbox:detail.equipment.none')}</Text>
        ) : (
          <EquipmentFacts
            facts={[
              [t('mailbox:detail.equipment.terminal_no'), equipment.terminal_no ?? dash],
              [t('mailbox:detail.equipment.serial_no'), equipment.serial_no],
              [t('mailbox:detail.equipment.station'), equipment.station.name],
              ...(email.equipment_from !== null
                ? [
                    [
                      t('mailbox:detail.equipment.from'),
                      codeLabel(t, 'equipmentFrom', email.equipment_from),
                    ] as const,
                  ]
                : []),
            ]}
          />
        )}
      </EquipmentPanelCard>

      <EquipmentPanelCard testId="email-contacts" title={t('mailbox:detail.contacts.title')}>
        {parsed === null || parsed.contacts.length === 0 ? (
          <Text>{t('mailbox:detail.contacts.none')}</Text>
        ) : (
          <Stack gap="xs">
            {parsed.contacts.map(({ raw }, index) => (
              <Text key={index} style={{ overflowWrap: 'anywhere' }}>
                {raw}
              </Text>
            ))}
          </Stack>
        )}
      </EquipmentPanelCard>

      {manual !== null ? (
        <EquipmentPanelCard testId="email-manual" title={t('mailbox:detail.manual.title')}>
          <EquipmentFacts facts={manualFacts(t, manual)} />
        </EquipmentPanelCard>
      ) : null}

      {ignored !== null ? (
        <EquipmentPanelCard testId="email-ignored" title={t('mailbox:detail.ignored.title')}>
          <EquipmentFacts
            facts={[
              [t('mailbox:detail.ignored.note'), ignored.note],
              [t('mailbox:detail.ignored.by'), ignored.by?.full_name ?? t('mailbox:unknown')],
              [t('mailbox:detail.ignored.at'), formatUserDateTime(ignored.at, dash)],
            ]}
          />
        </EquipmentPanelCard>
      ) : null}

      <EquipmentPanelCard testId="email-processing" title={t('mailbox:detail.processing.title')}>
        <EquipmentFacts
          facts={[
            [t('mailbox:detail.processing.spf'), auth?.spf ?? dash],
            [t('mailbox:detail.processing.dkim'), auth?.dkim ?? dash],
            [t('mailbox:detail.processing.dmarc'), auth?.dmarc ?? dash],
            [t('mailbox:detail.processing.retry_count'), String(email.retry_count)],
            [
              t('mailbox:detail.processing.last_error'),
              email.last_error === null
                ? t('mailbox:detail.processing.noError')
                : codeLabel(t, 'lastErrors', email.last_error),
            ],
          ]}
        />
      </EquipmentPanelCard>

      <EquipmentPanelCard
        testId="email-source"
        title={t('mailbox:detail.source.title')}
        actions={
          email.has_source ? (
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              aria-expanded={isSourceOpen}
              leftSection={
                isSourceOpen ? (
                  <IconEyeOff size={16} aria-hidden="true" />
                ) : (
                  <IconEye size={16} aria-hidden="true" />
                )
              }
              onClick={() => setIsSourceOpen((open) => !open)}
            >
              {t(`mailbox:detail.source.${isSourceOpen ? 'hide' : 'show'}`)}
            </Button>
          ) : null
        }
      >
        {email.has_source && isSourceOpen ? (
          <EmailSourcePanel
            emailId={emailId}
            isAllowedNow={() => isMailAllowedNow() && isMailShownNow() && hasDetailNow()}
          />
        ) : (
          <Text size="sm" c={tokens.colors.muted}>
            {t(`mailbox:detail.source.${sourceNote}`)}
          </Text>
        )}
      </EquipmentPanelCard>

      {modal?.kind === 'EDIT' ? (
        <EmailManualModal
          key={modal.openSeq}
          base={modal.base}
          error={modal.error}
          // Chi tiết vừa bị từ chối thì hộp chưa kịp đóng, tìm máy cũng không được tự đọc lại.
          isMailAllowedNow={() => isMailAllowedNow() && hasDetailNow()}
          {...modalProps}
          onSubmit={saveManual}
        />
      ) : null}
      {modal?.kind === 'IGNORE' ? (
        <EmailIgnoreModal
          key={modal.openSeq}
          base={modal.base}
          error={modal.error}
          {...modalProps}
          onSubmit={ignore}
        />
      ) : null}
    </Stack>
  );
}

function EmailNotice({ notice, onDismiss }: { notice: Notice; onDismiss: () => void }) {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const { variant, text } = noticeView(t, notice);
  return (
    <AdminAlert
      variant={variant}
      action={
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
      }
    >
      {text}
    </AdminAlert>
  );
}

function noticeView(t: TFunction, notice: Notice): { variant: AdminAlertVariant; text: string } {
  switch (notice.kind) {
    case 'saved':
    case 'ignored':
      return { variant: 'success', text: t(`mailbox:actions.notice.${notice.kind}`) };
    case 'handledElsewhere':
    case 'dataHidden':
    case 'scopeChanged':
      return { variant: 'warning', text: t(`mailbox:actions.notice.${notice.kind}`) };
    case 'error':
      return { variant: 'danger', text: translateApiError(t, notice.error) };
    case 'reprocessed':
      return reprocessedView(t, notice);
    case 'reprocessedHidden':
      return { variant: 'warning', text: `${t('mailbox:actions.notice.reprocessed.other')}.` };
  }
}

/** Chạy lại xong không có nghĩa là thư đã xử lý được: phải theo trạng thái máy chủ trả. */
function reprocessedView(
  t: TFunction,
  { state, reason }: { state: string; reason: string | null },
): { variant: AdminAlertVariant; text: string } {
  const text = (key: string) => t(`mailbox:actions.notice.reprocessed.${key}`);
  const withReason = (key: string) =>
    reason === null
      ? `${text(key)}.`
      : t('mailbox:actions.notice.withReason', {
          text: text(key),
          reason: codeLabel(t, 'reasons', reason),
        });
  switch (state) {
    case 'DA_PHAN_TICH':
      return { variant: 'success', text: `${text(state)}.` };
    case 'HANG_DOI_TAY':
    case 'BO_QUA':
      return { variant: 'warning', text: withReason(state) };
    case 'MOI':
      return { variant: 'warning', text: `${text(state)}.` };
    default:
      return { variant: 'warning', text: `${text('other')}.` };
  }
}

/** Vì sao chưa có kết quả đọc. */
function noParsedKey({ state, reason }: EmailDetailDto): string {
  switch (state) {
    case 'HANG_DOI_TAY':
      return reason === 'LOI_HE_THONG' ? reason : state;
    case 'BO_QUA':
      return reason === 'TU_CHOI_THU_CONG' ? reason : state;
    case 'MOI':
    case 'LOI':
      return state;
    default:
      return 'other';
  }
}

function parsedFacts(
  t: TFunction,
  parsed: ParsedEmailV1,
  lifecycle: string | null,
): EquipmentFact[] {
  const dash = t('mailbox:emptyValue');
  const label = (field: string) => t(`mailbox:detail.parsed.${field}`);
  const { atm_name: atm, tower, match, warning_flags: flags } = parsed;
  const towerName = codeLabel(t, 'towers', tower.tower);

  const facts: EquipmentFact[] = [
    [label('reference_no'), parsed.reference_no ?? dash],
    [label('step'), parsed.step || dash],
    [label('fault_start_time'), formatUserDateTime(parsed.fault_start_time, dash)],
    [label('terminal_no'), parsed.terminal_no ?? dash],
    [label('atm_name'), [atm.machine_type, atm.location_tag].filter(Boolean).join(' ') || dash],
    [label('address'), parsed.address || dash],
    [label('fault_description'), parsed.fault_description || dash],
    [
      label('tower'),
      tower.tower_inferred
        ? t('mailbox:detail.parsed.towerInferred', { tower: towerName })
        : towerName,
    ],
    [label('lifecycle'), lifecycle === null ? dash : codeLabel(t, 'lifecycles', lifecycle)],
    [label('repeat'), repeatLabel(t, parsed.repeat)],
  ];
  if (tower.tower_note) {
    facts.push([label('tower_note'), tower.tower_note]);
  }
  // Máy chủ bỏ trống hai mục này khi máy ngoài phạm vi, nên trống không có nghĩa là không có gì.
  if (match !== null) {
    facts.push([label('lookup'), codeLabel(t, 'lookupResults', match.result)]);
  }
  if (flags.length > 0) {
    facts.push([
      label('warning_flags'),
      flags.map((flag) => codeLabel(t, 'warningFlags', flag)).join('\n'),
    ]);
  }
  return facts;
}

/** Chỉ các trường đã sửa. `null` là giữ kết quả máy đọc. */
function manualFacts(t: TFunction, manual: EmailManualEditDto): EquipmentFact[] {
  const dash = t('mailbox:emptyValue');
  const { equipment } = manual;
  const edited: [label: string, value: string | null][] = [
    [
      t('mailbox:detail.manual.equipment'),
      manual.equipment_hidden
        ? t('mailbox:detail.manual.equipmentHidden')
        : equipment && `${equipment.terminal_no ?? equipment.serial_no}\n${equipment.station.name}`,
    ],
    [t('mailbox:detail.parsed.reference_no'), manual.reference_no],
    [
      t('mailbox:detail.parsed.fault_start_time'),
      manual.fault_start_time && formatUserDateTime(manual.fault_start_time, dash),
    ],
    [t('mailbox:detail.parsed.fault_description'), manual.fault_description],
    [t('mailbox:detail.parsed.tower'), manual.tower && codeLabel(t, 'towers', manual.tower)],
    [t('mailbox:detail.manual.contact_name'), manual.contact_name],
    [t('mailbox:detail.manual.contact_phone'), manual.contact_phone],
  ];
  return [
    ...edited.filter((fact): fact is [string, string] => fact[1] !== null),
    [t('mailbox:detail.manual.edited_by'), manual.edited_by?.full_name ?? t('mailbox:unknown')],
    [t('mailbox:detail.manual.edited_at'), formatUserDateTime(manual.edited_at, dash)],
  ];
}
