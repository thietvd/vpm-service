import { Alert, Button, Center, Paper, Stack, Text } from '@mantine/core';
import { ApiRequestError, changePassword, login, logout, updateMe } from '@vpm/api-client';
import type {
  ChangePasswordInput,
  LoginInput,
  MeDto,
  Permission,
  RoleCode,
  UpdateMeInput,
} from '@vpm/shared';
import {
  createContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { http } from '../api/http';
import { startUserActivity } from '../api/user-activity';
import { clearDemoActionOnSessionEnd } from '../demo-bridge';
import i18n from '../i18n';
import { invalidateSelfAccountQueries } from '../queries/auth';
import { clearMailMarks } from '../queries/mail-marks';
import { queryClient } from '../queries/query-client';
import { clearScopedWriteState } from '../queries/scoped-write';
import { clearStationSyncState } from '../queries/stations';
import { tokens } from '../theme/tokens.gen';
import { extractRoleCodes } from './landing';
import { RestoreCover } from './RestoreCover';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';
export type SessionEndReason = 'logout' | 'expired' | null;

type SessionBroadcastEvent = { type: 'login' | 'logout' | 'switch' | 'refresh' };

const SESSION_CHANNEL_NAME = 'vpm-session';
const VISIBILITY_REVALIDATE_MS = 60_000;

export interface ReplaceSessionOptions {
  expectedScopeGeneration?: number;
  broadcast?: 'switch' | 'refresh';
}

export interface RefreshSessionOptions {
  broadcast?: boolean;
}

export type PasswordChangeResult =
  | { status: 'succeeded'; me: MeDto }
  | { status: 'refresh_failed'; error: unknown }
  | { status: 'stale' };

export interface LiveSessionSnapshot {
  connected: boolean;
  status: SessionStatus;
  me: MeDto | null;
  isLoggingOut: boolean;
  isRevalidating: boolean;
}

export interface SessionContextValue {
  me: MeDto | null;
  status: SessionStatus;
  roles: RoleCode[];
  endReason: SessionEndReason;
  endSeq: number;
  scopeSeq: number;
  isLoggingOut: boolean;
  isRevalidating: boolean;
  logoutErrorCode: string | null;
  signInSeq: number;
  clearLogoutError: () => void;
  getScopeGeneration: () => number;
  getLiveSession: () => LiveSessionSnapshot;
  can: (p: Permission) => boolean;
  signIn: (input: LoginInput) => Promise<void>;
  signOut: () => Promise<void>;
  replaceSession: (me: MeDto, opts?: ReplaceSessionOptions) => void;
  refreshSession: (opts?: RefreshSessionOptions) => Promise<MeDto | null>;
  updateProfile: (input: UpdateMeInput) => Promise<MeDto | null>;
  changeUserPassword: (
    input: ChangePasswordInput,
    opts?: { onPasswordUpdated?: () => void },
  ) => Promise<PasswordChangeResult>;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

function postSessionEvent(channel: BroadcastChannel | null, type: SessionBroadcastEvent['type']) {
  try {
    channel?.postMessage({ type } satisfies SessionBroadcastEvent);
  } catch {
    // Ignore closed channel errors during teardown
  }
}

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) {
    return false;
  }
  for (const item of setA) {
    if (!setB.has(item)) {
      return false;
    }
  }
  return true;
}

function hasScopeChanged(prev: MeDto, next: MeDto): boolean {
  if (!sameIdentity(prev, next) || prev.must_change_password !== next.must_change_password) {
    return true;
  }
  if (prev.stations.all !== next.stations.all) {
    return true;
  }
  if (!sameSet(prev.permissions, next.permissions)) {
    return true;
  }
  if (!sameSet(prev.roles, next.roles)) {
    return true;
  }
  if (!sameSet(prev.stations.ids, next.stations.ids)) {
    return true;
  }
  return false;
}

function syncRealSessionLocale(me: MeDto): void {
  if (import.meta.env.VITE_MOCK_API === '1') {
    return;
  }
  if (i18n.language !== me.locale) {
    void i18n.changeLanguage(me.locale);
  }
}

type ReconcileReason =
  | 'boot'
  | 'login'
  | 'switch'
  | 'logout'
  | 'refresh'
  | 'visibility'
  | 'forbidden'
  | 'passwordRequired'
  | 'write'
  | 'retry'
  | 'restore';

interface Batch {
  result: PromiseWithResolvers<MeDto | null>;
  request?: AbortController;
  reason: ReconcileReason;
  again: boolean;
  broadcast: boolean;
  on401: SessionEndReason;
}

interface Epoch {
  id: number;
  profileVersion: number;
  lock?: 'checking' | 'required';
  logout?: { unauthorized: boolean };
  batch?: Batch;
  clearing?: Promise<boolean>;
}

const initialState = {
  me: null as MeDto | null,
  status: 'loading' as SessionStatus,
  endReason: null as SessionEndReason,
  endSeq: 0,
  scopeSeq: 0,
  isLoggingOut: false,
  isRevalidating: false,
  logoutErrorCode: null as string | null,
  signInSeq: 0,
  bootErrorCode: null as string | null,
  verifiedCover: 0,
  restoreErrorCode: null as string | null,
};

function errorCode(error: unknown) {
  return error instanceof ApiRequestError ? error.code : 'UNKNOWN';
}

function sameIdentity(a: MeDto, b: MeDto) {
  return a.id === b.id && a.csrf_token === b.csrf_token;
}

// Mỗi provider có một bộ điều phối. Cập nhật ảnh chụp đồng bộ trước khi React dựng lại.
function createSession(publish: (state: typeof initialState) => void) {
  let state = initialState;
  let mounted = false;
  // Tăng mỗi lần ngắt, để lệnh đang chờ của lần nối trước không chạy tiếp ở lần nối sau.
  let connection = 0;
  let epoch: Epoch = { id: 0, profileVersion: 0 };
  let scopeGeneration = 0;
  let lastVerifiedAt = 0;
  let coverSeq = 0;
  let restoredSeq = 0;
  let awaitingPageShow = false;
  let httpCsrf: string | null = null;
  let resumed: PromiseWithResolvers<void> | undefined;
  let channel: BroadcastChannel | null = null;

  function patch(changes: Partial<typeof state>) {
    state = { ...state, ...changes };
    if (mounted) publish(state);
  }

  function closeHttpGeneration(token: string | null) {
    http.setCsrfToken(token);
    httpCsrf = token;
  }

  function syncCsrf(token: string | null) {
    if (token !== httpCsrf) {
      http.setCsrfToken(token);
      httpCsrf = token;
    }
  }

  function hasDomCover() {
    return 'vpmCovered' in document.documentElement.dataset;
  }

  function isCovered() {
    return state.verifiedCover !== coverSeq;
  }

  function cover() {
    coverSeq += 1;
    resumed ??= Promise.withResolvers<void>();
    document.documentElement.dataset.vpmCovered = '';
  }

  function showFailure(error: unknown) {
    if (isCovered()) {
      if (state.status === 'authenticated') {
        patch({ restoreErrorCode: errorCode(error) });
      } else {
        patch({
          verifiedCover: restoredSeq,
          ...(state.status === 'loading' || state.isRevalidating || epoch.lock
            ? { bootErrorCode: errorCode(error) }
            : {}),
        });
      }
    } else if (state.status === 'loading' || state.isRevalidating || epoch.lock) {
      patch({ bootErrorCode: errorCode(error) });
    }
  }

  function current(owner: Epoch) {
    return mounted && owner.id === epoch.id;
  }

  function advanceEpoch() {
    const previous = epoch;
    epoch = { id: previous.id + 1, profileVersion: 0 };
    previous.batch?.result.resolve(null);
    previous.batch?.request?.abort();
    return epoch;
  }

  // Đóng phạm vi ngay trước await, kể cả khi chỉ đổi quyền của cùng người.
  async function clearScope(owner: Epoch, next: MeDto | null) {
    const scope = ++scopeGeneration;
    const hadSession = state.me !== null;
    patch({ isRevalidating: true });
    closeHttpGeneration(next?.csrf_token ?? null);
    clearDemoActionOnSessionEnd();
    clearStationSyncState();
    clearScopedWriteState();
    clearMailMarks();
    await queryClient.cancelQueries();
    if (!current(owner) || scope !== scopeGeneration) return false;
    queryClient.clear();
    if (hadSession) patch({ scopeSeq: state.scopeSeq + 1 });
    return true;
  }

  async function reset(
    reason: SessionEndReason,
    probe?: 'login' | 'logout' | 'switch',
    broadcast = false,
  ) {
    const owner = advanceEpoch();
    patch({
      status: 'loading',
      isLoggingOut: false,
      isRevalidating: true,
      logoutErrorCode: null,
      bootErrorCode: null,
      restoreErrorCode: null,
    });
    if (!(await clearScope(owner, null)) || !current(owner)) return;
    if (probe) {
      patch({ me: null, status: 'loading' });
      background(probe);
      return;
    }
    patch({
      me: null,
      status: 'anonymous',
      endReason: reason,
      endSeq: state.endSeq + 1,
      isRevalidating: false,
      verifiedCover: restoredSeq,
    });
    if (broadcast) postSessionEvent(channel, 'logout');
  }

  async function apply(
    next: MeDto,
    source: 'login' | 'replace' | 'probe' | 'put',
    startGen = restoredSeq,
  ) {
    const prev = state.me;
    const changed = source === 'login' || (prev !== null && !sameIdentity(prev, next));
    const owner = changed ? advanceEpoch() : epoch;
    const scopeChanged = prev !== null && (source === 'login' || hasScopeChanged(prev, next));
    const needsEarlyCover = source !== 'probe' && hasDomCover() && restoredSeq === coverSeq;
    if (changed) {
      patch({
        isLoggingOut: false,
        logoutErrorCode: null,
        isRevalidating: true,
        ...(needsEarlyCover ? { verifiedCover: -1 } : {}),
      });
    } else if (needsEarlyCover && scopeChanged) {
      patch({ verifiedCover: -1 });
    }
    if (next.must_change_password) owner.lock = 'required';
    if (scopeChanged) {
      const clearing = clearScope(owner, next);
      owner.clearing = clearing;
      try {
        if (!(await clearing) || !current(owner) || owner.clearing !== clearing) return null;
      } catch (error) {
        if (owner.clearing === clearing) owner.clearing = undefined;
        if (current(owner)) {
          syncCsrf(state.me?.csrf_token ?? null);
          if (source === 'probe') {
            if (changed) showFailure(error);
          } else if (needsEarlyCover && restoredSeq === coverSeq) {
            background('restore');
          }
        }
        throw error;
      } finally {
        if (owner.clearing === clearing) owner.clearing = undefined;
      }
    }

    // Chỉ GET bắt đầu sau khi khóa mới có thể mở lại nghiệp vụ.
    if (source === 'probe' && !next.must_change_password && !owner.batch?.again) {
      owner.lock = undefined;
    }
    // Cổng công bố duy nhất: mọi đường đưa status thành authenticated đều đi qua đây.
    const fresh = startGen === coverSeq && (source === 'probe' || !hasDomCover());
    if (!fresh && restoredSeq === coverSeq) {
      document.documentElement.dataset.vpmCovered = '';
    }
    syncCsrf(next.csrf_token);
    lastVerifiedAt = Date.now();
    patch({
      me: next,
      status: 'authenticated',
      endReason: null,
      bootErrorCode: null,
      signInSeq: state.signInSeq + Number(source === 'login'),
      isRevalidating: Boolean(owner.lock && !next.must_change_password),
      ...(fresh
        ? source === 'probe'
          ? { verifiedCover: coverSeq, restoreErrorCode: null }
          : {}
        : restoredSeq === coverSeq
          ? { verifiedCover: -1, restoreErrorCode: null }
          : {}),
    });
    syncRealSessionLocale(next);
    if (!fresh && restoredSeq === coverSeq) {
      background('restore');
    }
    return next;
  }

  function reconcile(reason: ReconcileReason, broadcast = false): Promise<MeDto | null> {
    const owner = epoch;
    const existing = owner.batch;
    if (existing) {
      existing.broadcast ||= broadcast;
      if (reason === 'logout') existing.on401 = 'logout';
      // Các lỗi quyền đồng thời dùng chung một lần dò. Yêu cầu mới cần một GET sau nó.
      if (reason !== existing.reason || (reason !== 'forbidden' && reason !== 'visibility')) {
        existing.reason = reason;
        existing.again = true;
        // PUT vẫn cần xét phạm vi từ GET cũ. Với refresh, hủy và đợi GET kết thúc.
        if (reason !== 'write') existing.request?.abort();
      }
      return existing.result.promise;
    }

    const batch: Batch = {
      result: Promise.withResolvers<MeDto | null>(),
      reason,
      again: false,
      broadcast,
      on401: reason === 'logout' ? 'logout' : reason === 'boot' ? null : 'expired',
    };
    owner.batch = batch;

    async function drain() {
      try {
        while (current(owner)) {
          if (owner.clearing) {
            const pendingClear = owner.clearing;
            try {
              await pendingClear;
            } catch {
              if (owner.clearing === pendingClear) owner.clearing = undefined;
            }
            continue;
          }
          if (restoredSeq !== coverSeq) {
            await resumed?.promise;
            continue;
          }
          batch.again = false;
          const version = owner.profileVersion;
          const scope = scopeGeneration;
          const coverAtRequest = restoredSeq;
          batch.request = new AbortController();
          const { signal } = batch.request;
          try {
            let dto = await http.request<MeDto>('GET', '/me', { authProbe: true, signal });
            if (!current(owner)) return;
            if (coverAtRequest !== coverSeq) continue;
            if (signal.aborted || scope !== scopeGeneration) continue;
            if (batch.again && version === owner.profileVersion) continue;
            const saved = state.me;
            if (saved && sameIdentity(saved, dto) && version !== owner.profileVersion) {
              const { full_name, email, phone, locale } = saved;
              dto = { ...dto, full_name, email, phone, locale };
            }
            const applied = await apply(dto, 'probe', coverAtRequest);
            if (!current(owner)) return;
            if (!applied || batch.again) continue;
            if (batch.broadcast) postSessionEvent(channel, 'refresh');
            batch.result.resolve(applied);
            return;
          } catch (error) {
            if (!current(owner)) return;
            if (coverAtRequest !== coverSeq) continue;
            if (batch.again || signal.aborted) continue;
            if (error instanceof ApiRequestError && error.status === 401) {
              if (owner.logout && !isCovered()) owner.logout.unauthorized = true;
              else
                await reset(
                  owner.logout ? 'logout' : batch.on401,
                  undefined,
                  Boolean(owner.logout),
                );
              batch.result.resolve(null);
              return;
            }
            showFailure(error);
            batch.result.reject(error);
            return;
          }
        }
      } finally {
        if (owner.batch === batch) owner.batch = undefined;
      }
    }

    void drain().catch(batch.result.reject);
    return batch.result.promise;
  }

  function background(reason: ReconcileReason) {
    void reconcile(reason).catch(() => {
      // Lỗi khởi động hoặc đang khóa đã được đưa lên màn Thử lại.
    });
  }

  function onMessage({ data }: MessageEvent<SessionBroadcastEvent>) {
    const type = data?.type;
    if (type === 'refresh') {
      if (state.status === 'authenticated' || epoch.batch) background(type);
    } else if (type === 'logout' && epoch.logout) {
      // Cả hai tab cùng đăng xuất. Chỉ chuyển phiên nếu GET xác nhận danh tính khác.
      background(type);
    } else if (type === 'login' || type === 'switch' || type === 'logout') {
      void reset(null, type);
    }
  }

  function restore() {
    if (!isCovered() || restoredSeq === coverSeq) return;
    restoredSeq = coverSeq;
    resumed?.resolve();
    resumed = undefined;
    if (state.bootErrorCode !== null || (state.status === 'anonymous' && !epoch.batch)) {
      patch({ restoreErrorCode: null, verifiedCover: restoredSeq });
      return;
    }
    if (state.restoreErrorCode !== null) {
      patch({ restoreErrorCode: null });
    }
    if (state.status === 'loading' && !epoch.batch) {
      return;
    }
    background('restore');
  }

  function retryRestore() {
    if (!isCovered()) return;
    restoredSeq = 0;
    restore();
  }

  function onPageHide() {
    awaitingPageShow = true;
    cover();
  }

  function onPageShow(event: PageTransitionEvent) {
    if (!event.persisted) return;
    if (awaitingPageShow) {
      awaitingPageShow = false;
    } else {
      cover();
    }
    restore();
  }

  function onVisibility() {
    if (document.visibilityState !== 'visible') return;
    if (isCovered()) {
      restore();
      return;
    }
    if (
      state.status === 'authenticated' &&
      !epoch.logout &&
      Date.now() - lastVerifiedAt >= VISIBILITY_REVALIDATE_MS
    ) {
      background('visibility');
    }
  }

  function connect() {
    mounted = true;
    const off401 = http.onUnauthorized(() => {
      if (state.status !== 'authenticated') return;
      if (epoch.logout) epoch.logout.unauthorized = true;
      else void reset('expired');
    });
    const off403 = http.onForbidden((error) => {
      if (state.status !== 'authenticated') return;
      if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
        epoch.lock = 'checking';
        patch({ isRevalidating: true });
        background('passwordRequired');
      } else {
        background('forbidden');
      }
    });
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(SESSION_CHANNEL_NAME);
      channel.addEventListener('message', onMessage);
    }
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibility);
    const stopUserActivity = startUserActivity();
    const owner = epoch;
    queueMicrotask(() => {
      if (current(owner)) background('boot');
    });
    return () => {
      // Ngắt là bỏ hẳn phiên trong bộ nhớ, nối lại thì bắt đầu như mở trang mới.
      const hadSession = state.me !== null;
      connection += 1;
      advanceEpoch();
      // Lệnh còn chờ phản hồi thuộc thế hệ cũ, nên không ghi lại được những gì vừa dọn.
      scopeGeneration += 1;
      closeHttpGeneration(null);
      // `me` chỉ về null sau khi clearScope dọn xong, nên chưa có `me` thì không có gì của phiên cũ.
      // Lúc đó không dọn, để StrictMode không xóa truy vấn vừa bắt đầu.
      if (hadSession) {
        queryClient.clear();
        clearDemoActionOnSessionEnd();
        clearStationSyncState();
      }
      clearScopedWriteState();
      clearMailMarks();
      // Công bố trước khi ngắt, để màn đang ẩn không còn dữ liệu người cũ lúc hiện lại.
      patch({
        ...initialState,
        endSeq: state.endSeq,
        signInSeq: state.signInSeq,
        scopeSeq: state.scopeSeq + Number(hadSession),
        verifiedCover: coverSeq,
      });
      mounted = false;
      off401();
      off403();
      stopUserActivity();
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
      awaitingPageShow = false;
      restoredSeq = coverSeq;
      resumed?.resolve();
      resumed = undefined;
      delete document.documentElement.dataset.vpmCovered;
      channel?.removeEventListener('message', onMessage);
      channel?.close();
      channel = null;
    };
  }

  async function signIn(input: LoginInput) {
    const owner = epoch;
    const startGen = restoredSeq;
    let user: MeDto;
    try {
      user = (await login(http, input)).user;
    } catch (error) {
      if (!current(owner)) return;
      throw error;
    }
    if (!current(owner)) return;
    const applied = await apply(user, 'login', startGen);
    if (applied && state.me === applied) postSessionEvent(channel, 'login');
  }

  async function signOut() {
    const startConnection = connection;
    while (epoch.clearing) {
      const pendingClear = epoch.clearing;
      try {
        await pendingClear;
      } catch {
        // Chờ dọn phạm vi kết thúc trước khi gửi lệnh đăng xuất theo phiên hiện hành.
      }
      if (connection !== startConnection) return;
    }
    const owner = epoch;
    if (!state.me || owner.logout || state.status !== 'authenticated') return;
    const attempt = { unauthorized: false };
    owner.logout = attempt;
    patch({ isLoggingOut: true, logoutErrorCode: null });
    try {
      await logout(http);
    } catch (error) {
      if (!current(owner)) return;
      if (!(error instanceof ApiRequestError && error.status === 401)) {
        owner.logout = undefined;
        if (attempt.unauthorized) {
          await reset('expired');
        } else {
          patch({ isLoggingOut: false, logoutErrorCode: errorCode(error) });
        }
        return;
      }
    }
    if (current(owner)) await reset('logout', undefined, true);
  }

  function replaceSession(next: MeDto, opts?: ReplaceSessionOptions) {
    const expected = opts?.expectedScopeGeneration;
    if (
      expected !== undefined &&
      (expected !== scopeGeneration || epoch.logout || epoch.lock || state.me?.id !== next.id)
    ) {
      return;
    }
    const applied = apply(next, 'replace');
    const owner = epoch;
    void applied
      .then((dto) => {
        if (current(owner) && dto) {
          if (owner.lock && !dto.must_change_password) background('passwordRequired');
          postSessionEvent(
            channel,
            opts?.broadcast ?? (expected === undefined ? 'switch' : 'refresh'),
          );
        }
      })
      .catch((error: unknown) => {
        if (current(owner) && !isCovered()) patch({ bootErrorCode: errorCode(error) });
      });
  }

  // Không chờ logout hay component: nếu logout thất bại, việc sau ghi vẫn hoàn tất.
  function afterWrite(owner: Epoch) {
    if (!current(owner)) return Promise.resolve(null);
    void invalidateSelfAccountQueries();
    postSessionEvent(channel, 'refresh');
    return reconcile('write');
  }

  async function updateProfile(input: UpdateMeInput) {
    const owner = epoch;
    const scope = scopeGeneration;
    if (!state.me || owner.logout || owner.lock || state.isRevalidating) return null;
    let updated: MeDto;
    try {
      updated = await updateMe(http, input);
    } catch (error) {
      if (!current(owner) || scope !== scopeGeneration) return null;
      throw error;
    }
    if (!current(owner) || scope !== scopeGeneration) return null;
    owner.profileVersion++;
    if (!sameIdentity(state.me, updated)) {
      // Chỉ GET được xác nhận danh tính mới sau một phản hồi PUT bất thường.
      await afterWrite(owner).catch(() => null);
      return null;
    }
    const applied = apply(updated, 'put');
    const verified = afterWrite(owner).catch(() => null);
    const saved = await applied;
    const latest = await verified;
    return current(owner) ? (latest ?? saved) : null;
  }

  async function changeUserPassword(
    input: ChangePasswordInput,
    opts?: { onPasswordUpdated?: () => void },
  ): Promise<PasswordChangeResult> {
    const owner = epoch;
    if (!state.me || owner.logout || state.isRevalidating) return { status: 'stale' };
    try {
      await changePassword(http, input);
    } catch (error) {
      if (!current(owner)) return { status: 'stale' };
      throw error;
    }
    if (!current(owner)) return { status: 'stale' };
    opts?.onPasswordUpdated?.();
    try {
      const me = await afterWrite(owner);
      if (!current(owner) || !me) return { status: 'stale' };
      return { status: 'succeeded', me };
    } catch (error) {
      return current(owner) ? { status: 'refresh_failed', error } : { status: 'stale' };
    }
  }

  return {
    connect,
    getCoverSeq: () => coverSeq,
    retryRestore,
    retry: () => {
      patch({ bootErrorCode: null, isRevalidating: true });
      background('retry');
    },
    actions: {
      getScopeGeneration: () => scopeGeneration,
      getLiveSession: () => ({
        connected: mounted,
        status: state.status,
        me: state.me,
        isLoggingOut: state.isLoggingOut,
        isRevalidating: state.isRevalidating,
      }),
      clearLogoutError: () => patch({ logoutErrorCode: null }),
      refreshSession: (opts?: RefreshSessionOptions) => reconcile('refresh', opts?.broadcast),
      signIn,
      signOut,
      replaceSession,
      updateProfile,
      changeUserPassword,
    },
  };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation(['common', 'errors']);
  const [state, setState] = useState(initialState);
  const [session] = useState(() => createSession(setState));
  useEffect(() => session.connect(), [session]);
  useLayoutEffect(() => {
    if (state.verifiedCover === session.getCoverSeq()) {
      delete document.documentElement.dataset.vpmCovered;
    }
  }, [session, state]);
  const { bootErrorCode, me, restoreErrorCode } = state;
  const value = useMemo<SessionContextValue>(
    () => ({
      ...state,
      ...session.actions,
      roles: me ? extractRoleCodes(me.roles) : [],
      can: (permission) => me?.permissions.includes(permission) ?? false,
    }),
    [state, session, me],
  );

  const translatedBootError =
    bootErrorCode !== null
      ? t(`errors:${bootErrorCode}`, { defaultValue: t('errors:UNKNOWN') })
      : null;

  return (
    <>
      <RestoreCover errorCode={restoreErrorCode} onRetry={session.retryRestore} />
      {translatedBootError !== null ? (
        <Center mih="100vh" p="lg" bg={tokens.colors.background}>
          <Paper p="xl" withBorder maw={440} w="100%">
            <Stack gap="md">
              <Alert color="red" title={t('common:sessionBootErrorTitle')}>
                <Text size="sm">{translatedBootError}</Text>
              </Alert>
              <Button onClick={session.retry}>{t('common:retry')}</Button>
            </Stack>
          </Paper>
        </Center>
      ) : (
        <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
      )}
    </>
  );
}
