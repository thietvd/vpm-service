import {
  ActionIcon,
  Button,
  Card,
  Group,
  Modal,
  Pagination,
  Select,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { IconX } from '@tabler/icons-react';
import { hashKey, useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@vpm/api-client';
import {
  EMAIL_REVIEW_MAX_DAYS,
  REVIEW_LINES,
  REVIEW_STATUSES,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type EmailReviewSummaryQuery,
  type ListEmailReviewsQuery,
  type ReviewField,
  type ReviewLine,
  type ReviewStatus,
} from '@vpm/shared';
import {
  useCallback,
  useEffect,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { isStaleVersionError } from '../../api/stale-version';
import { AdminAlert, type AdminAlertVariant } from '../../components/admin/AdminAlert';
import { ListStates } from '../../components/admin/ListStates';
import { ErrorState } from '../../components/ErrorState';
import { LoadingState } from '../../components/LoadingState';
import { translateApiError } from '../../i18n/api-error';
import {
  emailReviewKeys,
  nextReviewView,
  refreshReviewsAfterCancel,
  subscribeReviewAccess,
  useEmailReviewSummary,
  useListEmailReviews,
  type EmailReviewHandle,
  type ReviewListPage,
} from '../../queries/email-reviews';
import { currentMarkSeq, subscribeMailHidden } from '../../queries/mail-marks';
import { mailboxKeys } from '../../queries/mailbox';
import { subscribeReviewsEvicted } from '../../queries/review-cache';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { useKeepDenial } from '../users/useDeniedQuery';
import { useSettledQuery } from '../users/useSettledQuery';
import {
  reviewDraftFrom,
  toReviewInput,
  validateReviewPeriod,
  type ReviewDateError,
} from './review-draft';
import {
  createInitialReviewState,
  isReadingWithheld,
  reviewReducer,
  visibleReviewCards,
  type FocusTarget,
  type ReviewEdit,
  type ReviewEvent,
  type ReviewState,
  type SaveOutcome,
} from './review-state';
import { ReviewCard } from './ReviewCard';
import { ReviewSummary } from './ReviewSummary';

const PAGE_SIZE = 10;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

const is403 = (error: unknown): error is ApiRequestError =>
  error instanceof ApiRequestError && error.status === 403;

const isLine = (value: unknown): value is ReviewLine => REVIEW_LINES.some((code) => code === value);

const isStatus = (value: unknown): value is ReviewStatus =>
  REVIEW_STATUSES.some((code) => code === value);

function dateErrorText(
  t: ReturnType<typeof useTranslation<'mailbox'>>['t'],
  error: ReviewDateError | null,
): string | null {
  if (error === null) {
    return null;
  }
  return error === 'rangeTooLarge'
    ? t('mailbox:reviews.filters.rangeTooLarge', { days: EMAIL_REVIEW_MAX_DAYS })
    : t(`mailbox:reviews.filters.${error}`);
}

export function EmailReviewsPage() {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const {
    ready: sessionReady,
    userId,
    isReadyNow,
  } = useSessionReady({
    permission: 'email.handle',
  });
  const { getScopeGeneration } = useSession();
  const scopeGen = getScopeGeneration();
  const ownerKey = `${userId ?? 'anon'}:${scopeGen}`;

  const [state, setState] = useState<ReviewState>(() =>
    createInitialReviewState(ownerKey, nextReviewView()),
  );
  const stateRef = useRef<ReviewState>(state);
  const dispatch = useCallback((event: ReviewEvent) => {
    const next = reviewReducer(stateRef.current, event);
    if (next !== stateRef.current) {
      stateRef.current = next;
      setState(next);
    }
  }, []);

  const hasAnyDraft = Object.keys(state.entries).length > 0;

  const shouldBlockNavigation = useCallback(
    ({
      currentLocation,
      nextLocation,
    }: {
      currentLocation: { pathname: string; search: string };
      nextLocation: { pathname: string; search: string };
    }) =>
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search) &&
      Object.keys(stateRef.current.entries).length > 0 &&
      isReadyNow(),
    [isReadyNow],
  );

  const blocker = useBlocker(shouldBlockNavigation);
  const blockerRef = useRef(blocker);
  useInsertionEffect(() => {
    blockerRef.current = blocker;
  }, [blocker]);

  useLayoutEffect(() => {
    if (state.ownerKey !== ownerKey) {
      dispatch({ type: 'ownerChanged', ownerKey, view: nextReviewView() });
    }
  }, [state.ownerKey, ownerKey, dispatch]);

  useLayoutEffect(() => {
    return subscribeReviewAccess((event) => {
      if (event.userId !== userId) {
        return;
      }
      if (blockerRef.current.state === 'blocked') {
        blockerRef.current.reset();
      }
      dispatch({ type: 'denied', error: event.error });
    });
  }, [userId, dispatch]);

  useLayoutEffect(() => {
    return subscribeMailHidden((event) => {
      if (event.userId !== userId || stateRef.current.denied !== null) {
        return;
      }
      dispatch({ type: 'mailGone', id: event.emailId, seq: event.seq });
    });
  }, [userId, dispatch]);

  useLayoutEffect(() => {
    return subscribeReviewsEvicted((evictedUserId) => {
      if (evictedUserId === userId) {
        dispatch({ type: 'readingRevoked' });
      }
    });
  }, [userId, dispatch]);

  useEffect(() => {
    if (!sessionReady && state.intent !== null) {
      dispatch({ type: 'sessionNotReady' });
    }
  }, [sessionReady, state.intent, dispatch]);

  useEffect(() => {
    if (blocker.state === 'blocked' && (!hasAnyDraft || !sessionReady)) {
      blocker.reset();
    }
  }, [blocker, hasAnyDraft, sessionReady]);

  const handleStay = () => {
    if (blocker.state === 'blocked') {
      blocker.reset();
    }
    if (state.intent !== null) {
      dispatch({ type: 'intentCancelled' });
    }
  };

  const handleDiscard = () => {
    if (blocker.state === 'blocked') {
      dispatch({ type: 'draftsDiscarded' });
      blocker.proceed();
      return;
    }
    if (state.intent !== null) {
      dispatch({ type: 'intentConfirmed' });
    }
  };

  const handleDeniedRetry = () => {
    dispatch({ type: 'deniedRetry', view: nextReviewView() });
  };

  if (state.ownerKey !== ownerKey) {
    return null;
  }

  if (state.denied !== null) {
    return (
      <Stack gap="lg">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('mailbox:reviews.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('mailbox:reviews.subtitle')}
          </Text>
        </Stack>
        <ErrorState error={state.denied} onRetry={handleDeniedRetry} />
      </Stack>
    );
  }

  const isDiscardOpen = blocker.state === 'blocked' || state.intent !== null;

  return (
    <>
      <EmailReviewsBody userId={userId} state={state} stateRef={stateRef} dispatch={dispatch} />

      <Modal
        opened={isDiscardOpen}
        onClose={handleStay}
        title={t('mailbox:reviews.discard.title')}
        centered
        closeButtonProps={{ 'aria-label': t('common:close'), className: 'vpm-touch-control' }}
      >
        <Stack gap="md">
          <Text size="sm">{t('mailbox:reviews.discard.body')}</Text>
          <Group justify="flex-end" gap="sm">
            <Button
              type="button"
              variant="default"
              className="vpm-touch-control"
              onClick={handleStay}
            >
              {t('mailbox:reviews.discard.stay')}
            </Button>
            <Button type="button" color="red" className="vpm-touch-control" onClick={handleDiscard}>
              {t('mailbox:reviews.discard.confirm')}
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

interface EmailReviewsBodyProps {
  userId: number | null;
  state: ReviewState;
  stateRef: MutableRefObject<ReviewState>;
  dispatch: Dispatch<ReviewEvent>;
}

/**
 * Nhớ thư gốc đang mở từng bị từ chối, chừng nào người dùng chưa đóng nó. Nằm ngoài `ListStates` vì thẻ
 * bị che, bị gỡ hoặc bị dựng lại khi danh sách lỗi hay trống.
 */
function SourceDenialKeeper({ userId, emailId }: { userId: number | null; emailId: number }) {
  useKeepDenial(mailboxKeys.source(userId, emailId));
  return null;
}

/** Mounted only when not denied, so unmounting detaches both queries cleanly (gcTime: 0). */
function EmailReviewsBody({ userId, state, stateRef, dispatch }: EmailReviewsBodyProps) {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });

  const { view, ownerKey, applied, dateDraft } = state;
  const dateValidation = validateReviewPeriod(applied.line, dateDraft.from, dateDraft.to);

  const listQueryParams: ListEmailReviewsQuery = useMemo(
    () => ({
      line: applied.line,
      from: applied.from,
      to: applied.to,
      status: applied.status,
      page: applied.page,
      page_size: PAGE_SIZE,
    }),
    [applied.line, applied.from, applied.to, applied.status, applied.page],
  );
  const summaryQueryParams: EmailReviewSummaryQuery = useMemo(
    () => ({
      line: applied.line,
      from: applied.from,
      to: applied.to,
    }),
    [applied.line, applied.from, applied.to],
  );

  const listKey = useMemo(
    () => emailReviewKeys.list(userId, view, listQueryParams),
    [userId, view, listQueryParams],
  );
  const listKeyHash = hashKey(listKey);

  const listQuery = useListEmailReviews(view, listQueryParams, true);
  const summaryQuery = useEmailReviewSummary(view, summaryQueryParams, true);
  const settledList = useSettledQuery<ReviewListPage>(listKey);

  const mountedRef = useRef(true);
  const savingIdsRef = useRef<Set<number>>(new Set());
  const visibleIdsRef = useRef<number[]>([]);
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const tabRefs = useRef<Partial<Record<ReviewStatus, HTMLButtonElement | null>>>({});

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Listen to QueryCache directly: `success` for the current list key (non-orphan) -> `listLoaded`,
  // which fires even when the data reference is shared. A 403 is handled where it arrives, by
  // `useReviewForbidden`, so it still revokes after this screen is gone.
  useLayoutEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated') {
        return;
      }
      const { queryHash } = event.query;
      if (event.action.type === 'success' && !event.action.manual && queryHash === listKeyHash) {
        if (queryClient.getQueryCache().get(queryHash) !== event.query) {
          return;
        }
        const data = event.action.data as ReviewListPage | undefined;
        if (data !== undefined) {
          dispatch({
            type: 'listLoaded',
            ownerKey,
            view,
            items: data.items,
            startedSeq: data.startedSeq,
          });
        }
      }
    });
  }, [queryClient, listKeyHash, ownerKey, view, dispatch]);

  const listData = listQuery.data;
  const summaryData: EmailReviewSummaryDto | undefined = summaryQuery.data;

  const visibleCards = useMemo(
    () => visibleReviewCards(state, listData?.items ?? []),
    [state, listData],
  );

  useInsertionEffect(() => {
    visibleIdsRef.current = visibleCards.map((card) => card.email.id);
  }, [visibleCards]);

  useEffect(() => {
    if (state.focus === null) {
      return;
    }
    if (state.focus.kind === 'card') {
      cardRefs.current.get(state.focus.id)?.focus();
    } else {
      tabRefs.current[state.focus.status]?.focus();
    }
    dispatch({ type: 'focusDone' });
  }, [state.focus, visibleCards, dispatch]);

  const hasAnyDraft = Object.keys(state.entries).length > 0;
  const hasSaving = Object.keys(state.saving).length > 0;
  const hasConflictCard = Object.values(state.entries).some(
    (entry) => entry.problem === 'STALE_VERSION',
  );
  const totalPages = Math.max(1, Math.ceil((listData?.total ?? 0) / PAGE_SIZE));
  const isPastLastPage =
    listData !== undefined &&
    applied.page > totalPages &&
    !hasConflictCard &&
    !hasAnyDraft &&
    !hasSaving;

  useEffect(() => {
    if (isPastLastPage && settledList !== undefined) {
      dispatch({ type: 'pageClamped', page: totalPages });
    }
  }, [isPastLastPage, settledList, totalPages, dispatch]);

  const editDraft = useCallback(
    (item: EmailReviewItemDto, edit: ReviewEdit) => {
      dispatch({
        type: 'edited',
        ownerKey,
        view,
        applied,
        item,
        edit,
      });
    },
    [ownerKey, view, applied, dispatch],
  );

  const handleChangeField = useCallback(
    (item: EmailReviewItemDto, field: ReviewField, value: boolean) => {
      editDraft(item, { field, value });
    },
    [editDraft],
  );

  const handleChangeNote = useCallback(
    (item: EmailReviewItemDto, note: string) => {
      editDraft(item, { note });
    },
    [editDraft],
  );

  const handleMarkAllCorrect = useCallback(
    (item: EmailReviewItemDto) => {
      editDraft(item, { allCorrect: true });
    },
    [editDraft],
  );

  const handleLoadLatest = useCallback(
    (emailId: number) => {
      dispatch({ type: 'loadLatest', id: emailId });
      refreshReviewsAfterCancel(queryClient, userId);
    },
    [dispatch, queryClient, userId],
  );

  const computePostSaveFocus = useCallback(
    (id: number, sentStatus: ReviewStatus): FocusTarget | null => {
      if (stateRef.current.applied.status !== sentStatus || sentStatus === 'DONE') {
        return null;
      }
      const activeEl = document.activeElement;
      const cardEl = cardRefs.current.get(id);
      const shouldMoveFocus =
        activeEl === null ||
        activeEl === document.body ||
        (cardEl !== undefined && cardEl.contains(activeEl));
      if (!shouldMoveFocus) {
        return null;
      }
      const currentVisible = visibleIdsRef.current;
      const oldIndex = currentVisible.indexOf(id);
      const remaining = currentVisible.filter((cardId) => cardId !== id);
      if (remaining.length > 0) {
        return {
          kind: 'card',
          id: remaining[Math.min(Math.max(0, oldIndex), remaining.length - 1)]!,
        };
      }
      return { kind: 'tab', status: sentStatus };
    },
    [stateRef],
  );

  const handleSave = useCallback(
    async (
      item: EmailReviewItemDto,
      handle: EmailReviewHandle,
      focusMissing: (field: ReviewField) => void,
    ) => {
      const current = stateRef.current;
      if (current.ownerKey !== ownerKey || current.view !== view || current.applied !== applied) {
        return;
      }
      const id = item.email.id;
      if (savingIdsRef.current.has(id)) {
        return;
      }
      if (current.saving[id] !== undefined) {
        return;
      }
      const existing = current.entries[id];
      if (existing?.problem === 'STALE_VERSION') {
        return;
      }
      const draftToValidate = existing?.draft ?? reviewDraftFrom(item);
      const built = toReviewInput(draftToValidate);
      if (!built.ok) {
        dispatch({ type: 'saveBlocked', id, missing: built.missing });
        focusMissing(built.missing[0]!);
        return;
      }
      if (existing === undefined) {
        return;
      }

      const sentSeq = existing.seq;
      const sentView = current.view;
      const sentOwnerKey = current.ownerKey;
      const sentScope = handle.scopeGenAtRender;
      const sentStatus = current.applied.status;

      savingIdsRef.current.add(id);
      dispatch({ type: 'saveStarted', id, seq: sentSeq });

      try {
        const result = await handle.save({ input: built.input, expectedScope: sentScope });

        if (result.status === 'succeeded') {
          handle.acknowledgeReload(sentScope);
        }

        if (result.status === 'error' && is403(result.error)) {
          return;
        }

        if (!mountedRef.current) {
          return;
        }

        if (result.status === 'busy' || result.status === 'stale') {
          dispatch({
            type: 'saveFinished',
            ownerKey: sentOwnerKey,
            view: sentView,
            id,
            seq: sentSeq,
            markSeq: currentMarkSeq(),
            outcome: { kind: 'dropped' },
          });
          return;
        }

        if (result.status === 'succeeded') {
          const focus = computePostSaveFocus(id, sentStatus);
          dispatch({
            type: 'saveFinished',
            ownerKey: sentOwnerKey,
            view: sentView,
            id,
            seq: sentSeq,
            markSeq: currentMarkSeq(),
            outcome: { kind: 'succeeded', item: result.data, focus },
          });
          return;
        }

        if (result.status === 'error') {
          const { error } = result;
          let outcome: SaveOutcome;
          if (isStaleVersionError(error)) {
            outcome = { kind: 'staleVersion' };
          } else if (error instanceof ApiRequestError && error.code === 'EMAIL_READING_CHANGED') {
            outcome = { kind: 'readingChanged', error };
            refreshReviewsAfterCancel(queryClient, userId);
          } else if (
            error instanceof ApiRequestError &&
            (error.code === 'EMAIL_STATE_NOT_ALLOWED' || error.status === 404)
          ) {
            outcome = { kind: 'gone', error };
            if (error.status !== 404) {
              refreshReviewsAfterCancel(queryClient, userId);
            }
          } else {
            outcome = { kind: 'failed', error };
          }
          dispatch({
            type: 'saveFinished',
            ownerKey: sentOwnerKey,
            view: sentView,
            id,
            seq: sentSeq,
            markSeq: currentMarkSeq(),
            outcome,
          });
          return;
        }

        dispatch({
          type: 'saveFinished',
          ownerKey: sentOwnerKey,
          view: sentView,
          id,
          seq: sentSeq,
          markSeq: currentMarkSeq(),
          outcome: { kind: 'failed', error: result.error },
        });
      } finally {
        savingIdsRef.current.delete(id);
      }
    },
    [ownerKey, view, applied, stateRef, dispatch, queryClient, userId, computePostSaveFocus],
  );

  const handleLineChange = (value: string | null) => {
    if (!isLine(value) || value === applied.line) {
      return;
    }
    dispatch({ type: 'intentRequested', intent: { kind: 'line', line: value } });
  };

  const handleDateChange = (field: 'from' | 'to', value: string) => {
    const next = { ...dateDraft, [field]: value };
    dispatch({ type: 'dateTyped', from: next.from, to: next.to });
    const checked = validateReviewPeriod(applied.line, next.from, next.to);
    if (checked.ok && (checked.from !== applied.from || checked.to !== applied.to)) {
      dispatch({
        type: 'intentRequested',
        intent: { kind: 'dates', from: checked.from, to: checked.to },
      });
    }
  };

  const handleTabChange = (value: string | null) => {
    if (!isStatus(value) || value === applied.status) {
      return;
    }
    dispatch({ type: 'intentRequested', intent: { kind: 'status', status: value } });
  };

  const handlePageChange = (page: number) => {
    if (page === applied.page) {
      return;
    }
    dispatch({ type: 'intentRequested', intent: { kind: 'page', page } });
  };

  const retryAll = () => {
    void listQuery.refetch();
    void summaryQuery.refetch();
  };

  const tabCountOf = (status: ReviewStatus): number | null => {
    if (summaryData === undefined) {
      return null;
    }
    switch (status) {
      case 'TODO':
        return summaryData.unreviewed;
      case 'DONE':
        return summaryData.reviewed;
      case 'STALE':
        return summaryData.stale;
    }
  };

  const noticeProps: { variant: AdminAlertVariant; text: string } | null =
    state.notice === null
      ? null
      : state.notice.kind === 'error'
        ? { variant: 'danger', text: translateApiError(t, state.notice.error) }
        : { variant: 'warning', text: t(`mailbox:reviews.notice.${state.notice.kind}`) };

  return (
    <Stack gap="lg">
      {Object.keys(state.openSource).map((id) => (
        <SourceDenialKeeper key={id} userId={userId} emailId={Number(id)} />
      ))}
      <Stack gap={4} style={{ minWidth: 0 }}>
        <Title order={1}>{t('mailbox:reviews.title')}</Title>
        <Text size="sm" c={tokens.colors.muted}>
          {t('mailbox:reviews.subtitle')}
        </Text>
      </Stack>

      <Card style={{ backgroundColor: tokens.colors.surface, borderColor: tokens.colors.border }}>
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
          <Select
            label={t('mailbox:reviews.filters.line')}
            data={REVIEW_LINES.map((code) => ({ value: code, label: code }))}
            value={applied.line}
            allowDeselect={false}
            classNames={{ input: 'vpm-touch-input', option: 'vpm-touch-control' }}
            styles={INPUT_STYLES}
            onChange={handleLineChange}
          />
          <TextInput
            type="date"
            label={t('mailbox:reviews.filters.from')}
            value={dateDraft.from}
            error={!dateValidation.ok ? dateErrorText(t, dateValidation.fromError) : null}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            onChange={(event) => handleDateChange('from', event.currentTarget.value)}
          />
          <TextInput
            type="date"
            label={t('mailbox:reviews.filters.to')}
            value={dateDraft.to}
            error={!dateValidation.ok ? dateErrorText(t, dateValidation.toError) : null}
            classNames={{ input: 'vpm-touch-input' }}
            styles={INPUT_STYLES}
            onChange={(event) => handleDateChange('to', event.currentTarget.value)}
          />
        </SimpleGrid>
      </Card>

      {summaryQuery.isError ? (
        <ErrorState error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} />
      ) : summaryData === undefined ? (
        <LoadingState rows={3} />
      ) : (
        <ReviewSummary summary={summaryData} />
      )}

      {noticeProps !== null ? (
        <AdminAlert
          variant={noticeProps.variant}
          action={
            <ActionIcon
              type="button"
              variant="subtle"
              color="gray"
              className="vpm-touch-control"
              aria-label={t('common:close')}
              onClick={() => dispatch({ type: 'noticeClosed' })}
            >
              <IconX size={16} aria-hidden="true" />
            </ActionIcon>
          }
        >
          {noticeProps.text}
        </AdminAlert>
      ) : null}

      <Tabs
        value={applied.status}
        classNames={{ tab: 'vpm-touch-control' }}
        onChange={handleTabChange}
      >
        <Tabs.List aria-label={t('mailbox:reviews.tabs.label')}>
          {REVIEW_STATUSES.map((status) => {
            const label = t(`mailbox:reviews.tabs.${status}`);
            const count = tabCountOf(status);
            return (
              <Tabs.Tab
                key={status}
                ref={(el) => {
                  tabRefs.current[status] = el;
                }}
                value={status}
                data-testid={`review-tab-${status}`}
              >
                {count === null
                  ? label
                  : t('mailbox:reviews.tabs.withTotal', { label, total: count })}
              </Tabs.Tab>
            );
          })}
        </Tabs.List>

        <Tabs.Panel value={applied.status} pt="lg">
          <ListStates
            isLoading={(listQuery.isPending && visibleCards.length === 0) || isPastLastPage}
            error={listQuery.error}
            onRetry={retryAll}
            isEmpty={visibleCards.length === 0}
            emptyMessage={t(`mailbox:reviews.empty.${applied.status}`)}
            hasFilters={false}
            keepStaleData
          >
            <Stack gap="md">
              {visibleCards.map((item) => {
                const id = item.email.id;
                const entry = state.entries[id];
                const draft = entry?.draft ?? reviewDraftFrom(item);
                const problem = entry?.problem ?? null;
                const missingFields =
                  entry !== undefined
                    ? problem !== null && problem !== 'STALE_VERSION' && 'missing' in problem
                      ? problem.missing
                      : []
                    : (state.missing[id] ?? []);
                return (
                  <ReviewCard
                    key={`${id}:${state.goneGen[id] ?? 0}`}
                    item={item}
                    view={view}
                    status={applied.status}
                    draft={draft}
                    hasDraft={entry !== undefined}
                    isSaving={state.saving[id] !== undefined}
                    problem={problem}
                    missingFields={missingFields}
                    isSourceOpen={state.openSource[id] === true}
                    isReadingWithheld={isReadingWithheld(state, id)}
                    isKnownNow={() => {
                      const { isRevoked, known } = stateRef.current;
                      return !isRevoked && (known === null || known[id] !== undefined);
                    }}
                    cardRef={(el) => {
                      if (el === null) {
                        cardRefs.current.delete(id);
                      } else {
                        cardRefs.current.set(id, el);
                      }
                    }}
                    onToggleSource={(emailId) => dispatch({ type: 'sourceToggled', id: emailId })}
                    onChangeField={handleChangeField}
                    onChangeNote={handleChangeNote}
                    onMarkAllCorrect={handleMarkAllCorrect}
                    onSave={(target, handle, focusMissing) =>
                      void handleSave(target, handle, focusMissing)
                    }
                    onLoadLatest={handleLoadLatest}
                  />
                );
              })}

              {totalPages > 1 ? (
                <Group justify={isDesktop ? 'flex-end' : 'center'}>
                  <Pagination
                    total={totalPages}
                    value={applied.page}
                    siblings={isDesktop ? 1 : 0}
                    classNames={{ control: 'vpm-touch-control' }}
                    getControlProps={(control) => ({
                      'aria-label': t(`mailbox:list.pagination.${control}`),
                    })}
                    getItemProps={(item) => ({
                      'aria-label': t('mailbox:list.pagination.page', { page: item }),
                    })}
                    onChange={handlePageChange}
                  />
                </Group>
              ) : null}
            </Stack>
          </ListStates>
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}
