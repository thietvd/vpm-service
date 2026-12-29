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
  REVIEW_FIELDS,
  REVIEW_LINES,
  REVIEW_STATUSES,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type EmailReviewSummaryQuery,
  type ListEmailReviewsQuery,
  type Page,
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
  type SetStateAction,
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
  useEmailReviewSummary,
  useListEmailReviews,
  type EmailReviewHandle,
} from '../../queries/email-reviews';
import { useSession } from '../../session/useSession';
import { useSessionReady } from '../../session/useSessionReady';
import { tokens } from '../../theme/tokens.gen';
import { useSettledQuery } from '../users/useSettledQuery';
import {
  defaultReviewPeriod,
  isSameReviewDraft,
  reviewDraftFrom,
  toReviewInput,
  validateReviewPeriod,
  type ReviewDateError,
  type ReviewDraft,
} from './review-draft';
import { ReviewCard, type ReviewProblem } from './ReviewCard';
import { ReviewSummary } from './ReviewSummary';

const PAGE_SIZE = 10;
const INPUT_STYLES = { input: { fontSize: tokens.typography['body-lg'].fontSize } };

interface AppliedView {
  line: ReviewLine;
  from: string;
  to: string;
  status: ReviewStatus;
  page: number;
}

interface DraftEntry {
  seq: number;
  draft: ReviewDraft;
  item: EmailReviewItemDto;
  problem: ReviewProblem;
  ownerKey: string;
}

interface JustSavedEntry {
  item: EmailReviewItemDto;
  ownerKey: string;
  view: number;
}

type PageNotice =
  { kind: 'readingChanged' } | { kind: 'removedFromPage' } | { kind: 'error'; error: unknown };

type PendingIntent =
  | { kind: 'line'; line: ReviewLine }
  | { kind: 'dates'; from: string; to: string }
  | { kind: 'status'; status: ReviewStatus }
  | { kind: 'page'; page: number };

type FocusTarget = { kind: 'card'; id: number } | { kind: 'tab'; status: ReviewStatus };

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
  const queryClient = useQueryClient();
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

  const [view, setView] = useState<number>(() => nextReviewView());
  const [deniedError, setDeniedError] = useState<ApiRequestError | null>(null);
  const [applied, setApplied] = useState<AppliedView>(() => ({
    line: 'CRS',
    ...defaultReviewPeriod(),
    status: 'TODO',
    page: 1,
  }));
  const [dateDraft, setDateDraft] = useState<{ from: string; to: string }>(() => ({
    from: applied.from,
    to: applied.to,
  }));

  const [drafts, setDrafts] = useState<Record<number, DraftEntry>>({});
  const [missingWhenClean, setMissingWhenClean] = useState<Record<number, ReviewField[]>>({});
  const [savingById, setSavingById] = useState<Record<number, number>>({});
  const [justSaved, setJustSaved] = useState<Record<number, JustSavedEntry>>({});
  const [dismissed, setDismissed] = useState<{
    data: Page<EmailReviewItemDto> | undefined;
    ids: number[];
  }>({ data: undefined, ids: [] });
  const [openSourceIds, setOpenSourceIds] = useState<Record<number, boolean>>({});
  const [notice, setNotice] = useState<PageNotice | null>(null);
  const [pendingIntent, setPendingIntent] = useState<PendingIntent | null>(null);
  const [pendingFocus, setPendingFocus] = useState<FocusTarget | null>(null);

  const activeDrafts = useMemo(() => {
    const own: Record<number, DraftEntry> = {};
    for (const [idStr, entry] of Object.entries(drafts)) {
      if (entry.ownerKey === ownerKey) {
        own[Number(idStr)] = entry;
      }
    }
    return own;
  }, [drafts, ownerKey]);

  const hasAnyDraft = Object.keys(activeDrafts).length > 0;

  const savingRef = useRef<Set<number>>(new Set());
  const draftsRef = useRef<Record<number, DraftEntry>>(activeDrafts);
  const hasAnyDraftRef = useRef(hasAnyDraft);
  const viewRef = useRef(view);
  const ownerKeyRef = useRef(ownerKey);
  const appliedRef = useRef(applied);

  useInsertionEffect(() => {
    draftsRef.current = activeDrafts;
    hasAnyDraftRef.current = hasAnyDraft;
    viewRef.current = view;
    ownerKeyRef.current = ownerKey;
    appliedRef.current = applied;
  }, [activeDrafts, hasAnyDraft, view, ownerKey, applied]);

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
      hasAnyDraftRef.current &&
      isReadyNow(),
    [isReadyNow],
  );

  const blocker = useBlocker(shouldBlockNavigation);
  const blockerRef = useRef(blocker);
  useInsertionEffect(() => {
    blockerRef.current = blocker;
  }, [blocker]);

  const enterDenied = useCallback(
    (error: ApiRequestError) => {
      setDeniedError(error);
      draftsRef.current = {};
      hasAnyDraftRef.current = false;
      setDrafts({});
      setMissingWhenClean({});
      setSavingById({});
      savingRef.current.clear();
      setJustSaved({});
      setDismissed({ data: undefined, ids: [] });
      setOpenSourceIds({});
      setPendingIntent(null);
      setNotice(null);
      if (blockerRef.current.state === 'blocked') {
        blockerRef.current.reset();
      }
      void queryClient.cancelQueries({ queryKey: ['emailReviews'] });
      queryClient.removeQueries({ queryKey: ['emailReviews'] });
      void queryClient.cancelQueries({ queryKey: ['mailbox', 'source'] });
      queryClient.removeQueries({ queryKey: ['mailbox', 'source'] });
    },
    [queryClient],
  );

  useEffect(() => {
    if (blocker.state === 'blocked' && (!hasAnyDraft || !sessionReady)) {
      blocker.reset();
    }
  }, [blocker, hasAnyDraft, sessionReady]);

  if (pendingIntent !== null && (!hasAnyDraft || !sessionReady)) {
    setPendingIntent(null);
  }

  const applyIntent = (intent: PendingIntent) => {
    setNotice(null);
    setMissingWhenClean({});
    setOpenSourceIds({});
    switch (intent.kind) {
      case 'line':
        setApplied((prev) => ({ ...prev, line: intent.line, page: 1 }));
        break;
      case 'dates':
        setDateDraft({ from: intent.from, to: intent.to });
        setApplied((prev) => ({ ...prev, from: intent.from, to: intent.to, page: 1 }));
        break;
      case 'status':
        setApplied((prev) => ({ ...prev, status: intent.status, page: 1 }));
        break;
      case 'page':
        setApplied((prev) => ({ ...prev, page: intent.page }));
        break;
    }
  };

  const requestIntent = (intent: PendingIntent) => {
    if (hasAnyDraft) {
      setPendingIntent(intent);
    } else {
      applyIntent(intent);
    }
  };

  const handleStay = () => {
    if (blocker.state === 'blocked') {
      blocker.reset();
    }
    if (pendingIntent !== null) {
      if (pendingIntent.kind === 'dates') {
        setDateDraft({ from: applied.from, to: applied.to });
      }
      setPendingIntent(null);
    }
  };

  const handleDiscard = () => {
    draftsRef.current = {};
    hasAnyDraftRef.current = false;
    setDrafts({});
    setMissingWhenClean({});
    setNotice(null);
    if (blocker.state === 'blocked') {
      blocker.proceed();
      return;
    }
    if (pendingIntent !== null) {
      const intent = pendingIntent;
      setPendingIntent(null);
      applyIntent(intent);
    }
  };

  const handleDeniedRetry = () => {
    setView(nextReviewView());
    setDeniedError(null);
  };

  const isDiscardOpen = blocker.state === 'blocked' || pendingIntent !== null;

  if (deniedError !== null) {
    return (
      <Stack gap="lg">
        <Stack gap={4} style={{ minWidth: 0 }}>
          <Title order={1}>{t('mailbox:reviews.title')}</Title>
          <Text size="sm" c={tokens.colors.muted}>
            {t('mailbox:reviews.subtitle')}
          </Text>
        </Stack>
        <ErrorState error={deniedError} onRetry={handleDeniedRetry} />
      </Stack>
    );
  }

  return (
    <>
      <EmailReviewsBody
        view={view}
        userId={userId}
        ownerKey={ownerKey}
        applied={applied}
        setApplied={setApplied}
        dateDraft={dateDraft}
        setDateDraft={setDateDraft}
        activeDrafts={activeDrafts}
        hasAnyDraft={hasAnyDraft}
        setDrafts={setDrafts}
        missingWhenClean={missingWhenClean}
        setMissingWhenClean={setMissingWhenClean}
        savingById={savingById}
        setSavingById={setSavingById}
        justSaved={justSaved}
        setJustSaved={setJustSaved}
        dismissed={dismissed}
        setDismissed={setDismissed}
        openSourceIds={openSourceIds}
        setOpenSourceIds={setOpenSourceIds}
        notice={notice}
        setNotice={setNotice}
        pendingFocus={pendingFocus}
        setPendingFocus={setPendingFocus}
        savingRef={savingRef}
        draftsRef={draftsRef}
        viewRef={viewRef}
        ownerKeyRef={ownerKeyRef}
        appliedRef={appliedRef}
        requestIntent={requestIntent}
        onDenied={enterDenied}
      />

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
  view: number;
  userId: number | null;
  ownerKey: string;
  applied: AppliedView;
  setApplied: Dispatch<SetStateAction<AppliedView>>;
  dateDraft: { from: string; to: string };
  setDateDraft: Dispatch<SetStateAction<{ from: string; to: string }>>;
  activeDrafts: Record<number, DraftEntry>;
  hasAnyDraft: boolean;
  setDrafts: Dispatch<SetStateAction<Record<number, DraftEntry>>>;
  missingWhenClean: Record<number, ReviewField[]>;
  setMissingWhenClean: Dispatch<SetStateAction<Record<number, ReviewField[]>>>;
  savingById: Record<number, number>;
  setSavingById: Dispatch<SetStateAction<Record<number, number>>>;
  justSaved: Record<number, JustSavedEntry>;
  setJustSaved: Dispatch<SetStateAction<Record<number, JustSavedEntry>>>;
  dismissed: { data: Page<EmailReviewItemDto> | undefined; ids: number[] };
  setDismissed: Dispatch<
    SetStateAction<{ data: Page<EmailReviewItemDto> | undefined; ids: number[] }>
  >;
  openSourceIds: Record<number, boolean>;
  setOpenSourceIds: Dispatch<SetStateAction<Record<number, boolean>>>;
  notice: PageNotice | null;
  setNotice: Dispatch<SetStateAction<PageNotice | null>>;
  pendingFocus: FocusTarget | null;
  setPendingFocus: Dispatch<SetStateAction<FocusTarget | null>>;
  savingRef: MutableRefObject<Set<number>>;
  draftsRef: MutableRefObject<Record<number, DraftEntry>>;
  viewRef: MutableRefObject<number>;
  ownerKeyRef: MutableRefObject<string>;
  appliedRef: MutableRefObject<AppliedView>;
  requestIntent: (intent: PendingIntent) => void;
  onDenied: (error: ApiRequestError) => void;
}

/** Mounted only when not denied, so unmounting detaches both queries cleanly (gcTime: 0). */
function EmailReviewsBody({
  view,
  userId,
  ownerKey,
  applied,
  setApplied,
  dateDraft,
  setDateDraft,
  activeDrafts,
  hasAnyDraft,
  setDrafts,
  missingWhenClean,
  setMissingWhenClean,
  savingById,
  setSavingById,
  justSaved,
  setJustSaved,
  dismissed,
  setDismissed,
  openSourceIds,
  setOpenSourceIds,
  notice,
  setNotice,
  pendingFocus,
  setPendingFocus,
  savingRef,
  draftsRef,
  viewRef,
  ownerKeyRef,
  appliedRef,
  requestIntent,
  onDenied,
}: EmailReviewsBodyProps) {
  const { t } = useTranslation(['mailbox', 'common', 'errors']);
  const queryClient = useQueryClient();
  const isDesktop = useMediaQuery('(min-width: 48em)', false, { getInitialValueInEffect: false });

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
  const summaryKey = useMemo(
    () => emailReviewKeys.summary(userId, view, summaryQueryParams),
    [userId, view, summaryQueryParams],
  );
  const listKeyHash = hashKey(listKey);
  const summaryKeyHash = hashKey(summaryKey);

  const listQuery = useListEmailReviews(view, listQueryParams, true);
  const summaryQuery = useEmailReviewSummary(view, summaryQueryParams, true);
  const settledList = useSettledQuery<Page<EmailReviewItemDto>>(listKey);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  const visibleIdsRef = useRef<number[]>([]);
  const cardRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const tabRefs = useRef<Partial<Record<ReviewStatus, HTMLButtonElement | null>>>({});

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Any 403 on list or summary puts the whole screen in denied state and clears all data/drafts.
  useLayoutEffect(() => {
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type !== 'updated' ||
        event.action.type !== 'error' ||
        (event.query.queryHash !== listKeyHash && event.query.queryHash !== summaryKeyHash)
      ) {
        return;
      }
      if (is403(event.action.error)) {
        onDenied(event.action.error);
      }
    });
  }, [queryClient, listKeyHash, summaryKeyHash, onDenied]);

  const listData = listQuery.data;
  const summaryData: EmailReviewSummaryDto | undefined = summaryQuery.data;

  const effectiveItems = useMemo(() => {
    if (listData === undefined) {
      return [];
    }
    const dismissedSet =
      dismissed.data === listData ? new Set<number>(dismissed.ids) : new Set<number>();
    const result: EmailReviewItemDto[] = [];
    for (const serverItem of listData.items) {
      const id = serverItem.email.id;
      if (dismissedSet.has(id)) {
        continue;
      }
      const saved = justSaved[id];
      if (saved !== undefined && saved.ownerKey === ownerKey && saved.view === view) {
        const serverVer = serverItem.review?.version ?? 0;
        const savedVer = saved.item.review?.version ?? 0;
        if (serverVer < savedVer) {
          if (applied.status === 'DONE') {
            result.push(saved.item);
          }
          continue;
        }
      }
      result.push(serverItem);
    }
    return result;
  }, [listData, dismissed, justSaved, ownerKey, view, applied.status]);

  const visibleCards = useMemo(() => {
    const cards: EmailReviewItemDto[] = [];
    const seen = new Set<number>();
    for (const item of effectiveItems) {
      const id = item.email.id;
      const entry = activeDrafts[id];
      cards.push(entry?.problem === 'STALE_VERSION' ? entry.item : item);
      seen.add(id);
    }
    for (const entry of Object.values(activeDrafts)) {
      if (entry.problem === 'STALE_VERSION' && !seen.has(entry.item.email.id)) {
        cards.push(entry.item);
        seen.add(entry.item.email.id);
      }
    }
    return cards;
  }, [effectiveItems, activeDrafts]);

  useInsertionEffect(() => {
    visibleIdsRef.current = visibleCards.map((card) => card.email.id);
  }, [visibleCards]);

  const lastReconciledRef = useRef<{
    keyHash: string;
    data: Page<EmailReviewItemDto> | undefined;
  }>({ keyHash: '', data: undefined });

  useEffect(() => {
    if (!listQuery.isSuccess || listData === undefined) {
      return;
    }
    if (
      lastReconciledRef.current.keyHash === listKeyHash &&
      lastReconciledRef.current.data === listData
    ) {
      return;
    }
    lastReconciledRef.current = { keyHash: listKeyHash, data: listData };

    setJustSaved((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const serverItem of listData.items) {
        const id = serverItem.email.id;
        const saved = next[id];
        if (
          saved !== undefined &&
          saved.ownerKey === ownerKey &&
          saved.view === view &&
          (serverItem.review?.version ?? 0) >= (saved.item.review?.version ?? 0)
        ) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });

    const effectiveById = new Map(effectiveItems.map((item) => [item.email.id, item]));
    let nextNotice: PageNotice | null = null;
    for (const [idStr, entry] of Object.entries(draftsRef.current)) {
      const id = Number(idStr);
      if (entry.ownerKey !== ownerKey) {
        continue;
      }
      if (savingRef.current.has(id) || entry.problem === 'STALE_VERSION') {
        continue;
      }
      const fresh = effectiveById.get(id);
      if (fresh === undefined) {
        nextNotice = { kind: 'removedFromPage' };
        continue;
      }
      if (fresh.reading_hash !== entry.draft.reading_hash) {
        nextNotice = { kind: 'readingChanged' };
      }
    }
    setDrafts((prev) => {
      let changed = false;
      const next: Record<number, DraftEntry> = {};
      for (const [idStr, entry] of Object.entries(prev)) {
        const id = Number(idStr);
        if (entry.ownerKey !== ownerKey) {
          changed = true;
          continue;
        }
        if (savingRef.current.has(id) || entry.problem === 'STALE_VERSION') {
          next[id] = entry;
          continue;
        }
        const fresh = effectiveById.get(id);
        if (fresh === undefined || fresh.reading_hash !== entry.draft.reading_hash) {
          changed = true;
          continue;
        }
        if ((fresh.review?.version ?? 0) !== entry.draft.base_version) {
          changed = true;
          next[id] = { ...entry, problem: 'STALE_VERSION' };
          continue;
        }
        next[id] = entry;
      }
      return changed ? next : prev;
    });
    if (nextNotice !== null) {
      setNotice(nextNotice);
    }
  }, [
    listQuery.isSuccess,
    listData,
    listKeyHash,
    effectiveItems,
    ownerKey,
    view,
    setJustSaved,
    setDrafts,
    setNotice,
    draftsRef,
    savingRef,
  ]);

  useEffect(() => {
    if (pendingFocus === null) {
      return;
    }
    if (pendingFocus.kind === 'card') {
      cardRefs.current.get(pendingFocus.id)?.focus();
    } else {
      tabRefs.current[pendingFocus.status]?.focus();
    }
    setPendingFocus(null);
  }, [pendingFocus, visibleCards, setPendingFocus]);

  const hasConflictCard = Object.values(activeDrafts).some(
    (entry) => entry.problem === 'STALE_VERSION',
  );
  const totalPages = Math.max(1, Math.ceil((listData?.total ?? 0) / PAGE_SIZE));
  const isPastLastPage =
    listData !== undefined && applied.page > totalPages && !hasConflictCard && !hasAnyDraft;
  if (isPastLastPage && settledList !== undefined) {
    setApplied((prev) => ({ ...prev, page: totalPages }));
  }

  const updateDraft = useCallback(
    (item: EmailReviewItemDto, mutate: (current: ReviewDraft) => ReviewDraft) => {
      const id = item.email.id;
      if (savingRef.current.has(id)) {
        return;
      }
      setMissingWhenClean((prev) => {
        if (prev[id] === undefined) {
          return prev;
        }
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setDrafts((prev) => {
        const existing = prev[id];
        if (existing?.ownerKey === ownerKey && existing.problem === 'STALE_VERSION') {
          return prev;
        }
        const baseItem = existing?.ownerKey === ownerKey ? existing.item : item;
        const baseDraft = reviewDraftFrom(baseItem);
        const currentDraft = existing?.ownerKey === ownerKey ? existing.draft : baseDraft;
        const updated = mutate(currentDraft);
        if (isSameReviewDraft(updated, baseDraft)) {
          if (existing === undefined) {
            return prev;
          }
          const next = { ...prev };
          delete next[id];
          return next;
        }
        seqRef.current += 1;
        let nextProblem: ReviewProblem = null;
        if (
          existing?.ownerKey === ownerKey &&
          existing.problem !== null &&
          existing.problem !== 'STALE_VERSION' &&
          'missing' in existing.problem
        ) {
          const remaining = existing.problem.missing.filter((f) => updated.correct[f] === null);
          nextProblem = remaining.length > 0 ? { missing: remaining } : null;
        }
        return {
          ...prev,
          [id]: {
            seq: seqRef.current,
            draft: updated,
            item: baseItem,
            problem: nextProblem,
            ownerKey,
          },
        };
      });
    },
    [ownerKey, savingRef, setMissingWhenClean, setDrafts],
  );

  const handleChangeField = useCallback(
    (item: EmailReviewItemDto, field: ReviewField, value: boolean) => {
      updateDraft(item, (current) => ({
        ...current,
        correct: { ...current.correct, [field]: value },
      }));
    },
    [updateDraft],
  );

  const handleChangeNote = useCallback(
    (item: EmailReviewItemDto, note: string) => {
      updateDraft(item, (current) => ({ ...current, note }));
    },
    [updateDraft],
  );

  const handleMarkAllCorrect = useCallback(
    (item: EmailReviewItemDto) => {
      const allTrue = Object.fromEntries(REVIEW_FIELDS.map((field) => [field, true])) as Record<
        ReviewField,
        boolean
      >;
      updateDraft(item, (current) => ({ ...current, correct: allTrue }));
    },
    [updateDraft],
  );

  const handleLoadLatest = useCallback(
    (emailId: number) => {
      setDrafts((prev) => {
        if (prev[emailId] === undefined) {
          return prev;
        }
        const next = { ...prev };
        delete next[emailId];
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ['emailReviews'] });
    },
    [queryClient, setDrafts],
  );

  const handleSave = useCallback(
    async (
      item: EmailReviewItemDto,
      handle: EmailReviewHandle,
      focusMissing: (field: ReviewField) => void,
    ) => {
      const id = item.email.id;
      if (savingRef.current.has(id)) {
        return;
      }
      const existing = draftsRef.current[id];
      if (existing?.problem === 'STALE_VERSION') {
        return;
      }
      const draftToValidate = existing?.draft ?? reviewDraftFrom(item);
      const built = toReviewInput(draftToValidate);
      if (!built.ok) {
        if (existing !== undefined) {
          setDrafts((prev) => {
            const cur = prev[id];
            if (!cur) return prev;
            return { ...prev, [id]: { ...cur, problem: { missing: built.missing } } };
          });
        } else {
          setMissingWhenClean((prev) => ({ ...prev, [id]: built.missing }));
        }
        focusMissing(built.missing[0]!);
        return;
      }
      if (existing === undefined) {
        return;
      }

      const sentSeq = existing.seq;
      const sentView = viewRef.current;
      const sentOwnerKey = ownerKeyRef.current;
      const sentScope = handle.scopeGenAtRender;
      const sentStatus = appliedRef.current.status;

      savingRef.current.add(id);
      setSavingById((prev) => ({ ...prev, [id]: sentSeq }));
      setDrafts((prev) => {
        const cur = prev[id];
        if (!cur || cur.seq !== sentSeq) return prev;
        return { ...prev, [id]: { ...cur, problem: null } };
      });

      try {
        const result = await handle.save({ input: built.input, expectedScope: sentScope });

        if (result.status === 'succeeded') {
          handle.acknowledgeReload(sentScope);
        }

        if (
          !mountedRef.current ||
          handle.deps.getScopeGeneration() !== sentScope ||
          viewRef.current !== sentView ||
          ownerKeyRef.current !== sentOwnerKey
        ) {
          return;
        }

        if (result.status === 'succeeded') {
          const currentVisible = visibleIdsRef.current;
          const oldIndex = currentVisible.indexOf(id);
          const activeEl = document.activeElement;
          const cardEl = cardRefs.current.get(id);
          const shouldMoveFocus =
            appliedRef.current.status === sentStatus &&
            sentStatus !== 'DONE' &&
            (activeEl === null ||
              activeEl === document.body ||
              (cardEl !== undefined && cardEl.contains(activeEl)));

          setJustSaved((prev) => ({
            ...prev,
            [id]: { item: result.data, ownerKey: sentOwnerKey, view: sentView },
          }));

          const isSameDraft = draftsRef.current[id]?.seq === sentSeq;
          if (isSameDraft) {
            setDrafts((prev) => {
              if (prev[id]?.seq !== sentSeq) return prev;
              const next = { ...prev };
              delete next[id];
              return next;
            });
            setOpenSourceIds((prev) => {
              if (!prev[id]) return prev;
              const next = { ...prev };
              delete next[id];
              return next;
            });
            if (shouldMoveFocus) {
              const remaining = currentVisible.filter((cardId) => cardId !== id);
              if (remaining.length > 0) {
                const targetId = remaining[Math.min(Math.max(0, oldIndex), remaining.length - 1)]!;
                setPendingFocus({ kind: 'card', id: targetId });
              } else {
                setPendingFocus({ kind: 'tab', status: sentStatus });
              }
            }
          }
          return;
        }

        if (result.status === 'error') {
          const { error } = result;
          if (is403(error)) {
            onDenied(error);
            return;
          }
          if (draftsRef.current[id]?.seq !== sentSeq) {
            return;
          }
          if (isStaleVersionError(error)) {
            setDrafts((prev) => {
              const cur = prev[id];
              if (!cur || cur.seq !== sentSeq) return prev;
              return { ...prev, [id]: { ...cur, problem: 'STALE_VERSION' } };
            });
            return;
          }
          if (error instanceof ApiRequestError && error.code === 'EMAIL_READING_CHANGED') {
            setDrafts((prev) => {
              if (prev[id]?.seq !== sentSeq) return prev;
              const next = { ...prev };
              delete next[id];
              return next;
            });
            setNotice({ kind: 'error', error });
            void queryClient.invalidateQueries({ queryKey: ['emailReviews'] });
            return;
          }
          if (
            error instanceof ApiRequestError &&
            (error.code === 'EMAIL_STATE_NOT_ALLOWED' || error.status === 404)
          ) {
            setDrafts((prev) => {
              if (prev[id]?.seq !== sentSeq) return prev;
              const next = { ...prev };
              delete next[id];
              return next;
            });
            setDismissed((prev) => ({
              data: listData,
              ids: prev.data === listData ? [...prev.ids, id] : [id],
            }));
            setNotice({ kind: 'error', error });
            void queryClient.invalidateQueries({ queryKey: ['emailReviews'] });
            return;
          }
          setDrafts((prev) => {
            const cur = prev[id];
            if (!cur || cur.seq !== sentSeq) return prev;
            return { ...prev, [id]: { ...cur, problem: { error } } };
          });
        }
      } finally {
        savingRef.current.delete(id);
        if (mountedRef.current) {
          setSavingById((prev) => {
            if (prev[id] !== sentSeq) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
        }
      }
    },
    [
      onDenied,
      queryClient,
      listData,
      savingRef,
      draftsRef,
      viewRef,
      ownerKeyRef,
      appliedRef,
      setDrafts,
      setMissingWhenClean,
      setSavingById,
      setJustSaved,
      setOpenSourceIds,
      setPendingFocus,
      setDismissed,
      setNotice,
    ],
  );

  const handleLineChange = (value: string | null) => {
    if (!isLine(value) || value === applied.line) {
      return;
    }
    requestIntent({ kind: 'line', line: value });
  };

  const handleDateChange = (field: 'from' | 'to', value: string) => {
    const next = { ...dateDraft, [field]: value };
    setDateDraft(next);
    const checked = validateReviewPeriod(applied.line, next.from, next.to);
    if (checked.ok && (checked.from !== applied.from || checked.to !== applied.to)) {
      requestIntent({ kind: 'dates', from: checked.from, to: checked.to });
    }
  };

  const handleTabChange = (value: string | null) => {
    if (!isStatus(value) || value === applied.status) {
      return;
    }
    requestIntent({ kind: 'status', status: value });
  };

  const handlePageChange = (page: number) => {
    if (page === applied.page) {
      return;
    }
    requestIntent({ kind: 'page', page });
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
    notice === null
      ? null
      : notice.kind === 'error'
        ? { variant: 'danger', text: translateApiError(t, notice.error) }
        : { variant: 'warning', text: t(`mailbox:reviews.notice.${notice.kind}`) };

  return (
    <Stack gap="lg">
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
              onClick={() => setNotice(null)}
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
            isLoading={listQuery.isPending || isPastLastPage}
            error={listQuery.error}
            onRetry={retryAll}
            isEmpty={visibleCards.length === 0}
            emptyMessage={t(`mailbox:reviews.empty.${applied.status}`)}
            hasFilters={false}
          >
            <Stack gap="md">
              {visibleCards.map((item) => {
                const id = item.email.id;
                const entry = activeDrafts[id];
                const draft = entry?.draft ?? reviewDraftFrom(item);
                const problem = entry?.problem ?? null;
                const missingFields =
                  entry !== undefined
                    ? problem !== null && problem !== 'STALE_VERSION' && 'missing' in problem
                      ? problem.missing
                      : []
                    : (missingWhenClean[id] ?? []);
                return (
                  <ReviewCard
                    key={id}
                    item={item}
                    status={applied.status}
                    draft={draft}
                    hasDraft={entry !== undefined}
                    isSaving={savingById[id] !== undefined}
                    problem={problem}
                    missingFields={missingFields}
                    isSourceOpen={openSourceIds[id] === true}
                    cardRef={(el) => {
                      if (el === null) {
                        cardRefs.current.delete(id);
                      } else {
                        cardRefs.current.set(id, el);
                      }
                    }}
                    onToggleSource={(emailId) =>
                      setOpenSourceIds((prev) => ({ ...prev, [emailId]: !prev[emailId] }))
                    }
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
