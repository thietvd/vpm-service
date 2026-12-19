import { Alert, Button, Center, Paper, Stack, Text } from '@mantine/core';
import { ApiRequestError, changePassword, getMe, login, logout, updateMe } from '@vpm/api-client';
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
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { http } from '../api/http';
import { clearDemoActionOnSessionEnd } from '../demo-bridge';
import i18n from '../i18n';
import { invalidateSelfAccountQueries } from '../queries/auth';
import { queryClient } from '../queries/query-client';
import { tokens } from '../theme/tokens.gen';
import { extractRoleCodes } from './landing';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';
export type SessionEndReason = 'logout' | 'expired' | null;

type SessionBroadcastEvent = { type: 'login' | 'logout' | 'switch' | 'refresh' };

interface InFlightRevalidation {
  gen: number;
  seq: number;
  maskContent: boolean;
  forPasswordChange: boolean;
  endReasonOn401: SessionEndReason;
  promise: Promise<MeDto | null>;
}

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
  if (prev.id !== next.id) {
    return true;
  }
  if (prev.csrf_token !== next.csrf_token) {
    return true;
  }
  if (prev.must_change_password !== next.must_change_password) {
    return true;
  }
  if (prev.stations.all !== next.stations.all) {
    return true;
  }
  if (!sameSet(prev.permissions, next.permissions)) {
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

export function SessionProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation(['common', 'errors']);

  const [me, setMe] = useState<MeDto | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [endReason, setEndReason] = useState<SessionEndReason>(null);
  const [endSeq, setEndSeq] = useState(0);
  const [scopeSeq, setScopeSeq] = useState(0);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isRevalidating, setIsRevalidating] = useState(false);
  const [passwordChangeLocked, setPasswordChangeLocked] = useState(false);
  const [logoutErrorCode, setLogoutErrorCode] = useState<string | null>(null);
  const [signInSeq, setSignInSeq] = useState(0);
  const [bootErrorCode, setBootErrorCode] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const statusRef = useRef<SessionStatus>('loading');
  const meRef = useRef<MeDto | null>(null);
  const isLoggingOutRef = useRef(false);
  const pendingUnauthorizedDuringLogoutRef = useRef(false);
  const pendingPcrDuringLogoutRef = useRef(false);
  const scopeGenerationRef = useRef(0);
  const profileUpdateSeqRef = useRef(0);
  const revalidateSeqRef = useRef(0);
  const lastAppliedRevalidateSeqRef = useRef(0);
  const passwordChangeLockRef = useRef(false);
  const passwordChangeLockSinceSeqRef = useRef(0);
  const lastVerifiedAtRef = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const revalidateInFlightRef = useRef<InFlightRevalidation | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    meRef.current = me;
  }, [me]);

  const applyAuthenticatedSession = useCallback(
    async (
      nextMe: MeDto,
      expectedScopeGen: number,
      opts: {
        bumpSignInSeq?: boolean;
        broadcast?: SessionBroadcastEvent['type'];
        expectedRevalidateSeq?: number;
      } = {},
    ): Promise<MeDto | null> => {
      let activeScopeGen = expectedScopeGen;
      const isStale = (): boolean =>
        !mountedRef.current ||
        scopeGenerationRef.current !== activeScopeGen ||
        (opts.expectedRevalidateSeq !== undefined &&
          revalidateSeqRef.current !== opts.expectedRevalidateSeq);

      if (isStale()) {
        return null;
      }

      const prevMe = meRef.current;
      const scopeChanged = prevMe !== null && hasScopeChanged(prevMe, nextMe);

      if (scopeChanged) {
        // L2-1: Bump scopeGeneration immediately BEFORE awaiting cancelQueries()
        // so any concurrent in-flight write from the previous scope is rejected at the provider.
        const nextScopeGen = scopeGenerationRef.current + 1;
        scopeGenerationRef.current = nextScopeGen;
        activeScopeGen = nextScopeGen;

        setIsRevalidating(true);
        http.setCsrfToken(nextMe.csrf_token);
        clearDemoActionOnSessionEnd();
        await queryClient.cancelQueries();
        if (isStale()) {
          return null;
        }
        queryClient.clear();
        setScopeSeq((n) => n + 1);
      } else if (prevMe === null) {
        http.setCsrfToken(nextMe.csrf_token);
      }

      lastVerifiedAtRef.current = Date.now();
      if (opts.expectedRevalidateSeq !== undefined) {
        lastAppliedRevalidateSeqRef.current = opts.expectedRevalidateSeq;
        if (
          passwordChangeLockRef.current &&
          opts.expectedRevalidateSeq > passwordChangeLockSinceSeqRef.current
        ) {
          passwordChangeLockRef.current = false;
          setPasswordChangeLocked(false);
        }
      }
      meRef.current = nextMe;
      statusRef.current = 'authenticated';
      setMe(nextMe);
      setEndReason(null);
      setLogoutErrorCode(null);
      setBootErrorCode(null);
      if (opts.bumpSignInSeq) {
        passwordChangeLockRef.current = false;
        setPasswordChangeLocked(false);
        setSignInSeq((n) => n + 1);
      }
      setStatus('authenticated');
      setIsRevalidating(false);
      syncRealSessionLocale(nextMe);
      if (opts.broadcast) {
        postSessionEvent(channelRef.current, opts.broadcast);
      }
      return nextMe;
    },
    [],
  );

  const endSession = useCallback(
    async (
      reason: SessionEndReason,
      gen: number,
      opts: {
        broadcast?: SessionBroadcastEvent['type'];
        keepRevalidating?: boolean;
        expectedRevalidateSeq?: number;
      } = {},
    ): Promise<void> => {
      const isStale = (): boolean =>
        !mountedRef.current ||
        scopeGenerationRef.current !== gen ||
        (opts.expectedRevalidateSeq !== undefined &&
          revalidateSeqRef.current !== opts.expectedRevalidateSeq);

      if (isStale()) {
        return;
      }

      const hadSession = meRef.current !== null;
      http.setCsrfToken(null);
      clearDemoActionOnSessionEnd();
      meRef.current = null;
      setMe(null);
      if (hadSession || opts.keepRevalidating) {
        setIsRevalidating(true);
      }

      await queryClient.cancelQueries();
      if (isStale()) {
        return;
      }
      queryClient.clear();
      if (hadSession) {
        setScopeSeq((n) => n + 1);
      }

      if (!opts.keepRevalidating) {
        statusRef.current = 'anonymous';
        isLoggingOutRef.current = false;
        pendingUnauthorizedDuringLogoutRef.current = false;
        pendingPcrDuringLogoutRef.current = false;
        passwordChangeLockRef.current = false;
        setPasswordChangeLocked(false);
        setEndReason(reason);
        setBootErrorCode(null);
        setLogoutErrorCode(null);
        setEndSeq((n) => n + 1);
        setStatus('anonymous');
        setIsRevalidating(false);
        setIsLoggingOut(false);
      }

      if (opts.broadcast) {
        postSessionEvent(channelRef.current, opts.broadcast);
      }
    },
    [],
  );

  const revalidate = useCallback(
    (
      opts: {
        maskContent?: boolean;
        endReasonOn401?: SessionEndReason;
        fresh?: boolean;
        forPasswordChange?: boolean;
        rethrowError?: boolean;
        broadcastOnSuccess?: SessionBroadcastEvent['type'];
      } = {},
    ): Promise<MeDto | null> => {
      const gen = scopeGenerationRef.current;
      const inheritsLock = passwordChangeLockRef.current;
      const effectiveMaskContent = Boolean(opts.maskContent) || inheritsLock;
      const effectiveForPasswordChange = Boolean(opts.forPasswordChange) || inheritsLock;

      const existing = revalidateInFlightRef.current;
      if (!opts.fresh && existing && existing.gen === gen) {
        if (effectiveMaskContent && !existing.maskContent) {
          existing.maskContent = true;
          setIsRevalidating(true);
        }
        if (effectiveForPasswordChange) {
          existing.forPasswordChange = true;
        }
        if (opts.endReasonOn401 === 'logout') {
          existing.endReasonOn401 = 'logout';
        }
        return existing.promise;
      }

      const seq = revalidateSeqRef.current + 1;
      revalidateSeqRef.current = seq;

      const entry: InFlightRevalidation = {
        gen,
        seq,
        maskContent: effectiveMaskContent,
        forPasswordChange: effectiveForPasswordChange,
        endReasonOn401: opts.endReasonOn401 ?? null,
        promise: Promise.resolve(null),
      };

      if (entry.maskContent) {
        setIsRevalidating(true);
      }

      entry.promise = getMe(http, { authProbe: true })
        .then((user) => {
          if (
            !mountedRef.current ||
            scopeGenerationRef.current !== gen ||
            revalidateSeqRef.current !== seq
          ) {
            return null;
          }
          return applyAuthenticatedSession(user, gen, {
            expectedRevalidateSeq: seq,
            broadcast: opts.broadcastOnSuccess,
          });
        })
        .catch(async (err: unknown) => {
          if (
            !mountedRef.current ||
            scopeGenerationRef.current !== gen ||
            revalidateSeqRef.current !== seq
          ) {
            return null;
          }
          if (err instanceof ApiRequestError && err.status === 401) {
            const endGen = scopeGenerationRef.current + 1;
            scopeGenerationRef.current = endGen;
            await endSession(entry.endReasonOn401, endGen, { expectedRevalidateSeq: seq });
            return null;
          }
          if (
            statusRef.current === 'loading' ||
            entry.maskContent ||
            passwordChangeLockRef.current
          ) {
            const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
            setBootErrorCode(code);
          }
          if (opts.rethrowError) {
            throw err;
          }
          return null;
        })
        .finally(() => {
          if (revalidateInFlightRef.current === entry) {
            revalidateInFlightRef.current = null;
          }
          if (
            mountedRef.current &&
            revalidateSeqRef.current === seq &&
            !passwordChangeLockRef.current
          ) {
            setIsRevalidating(false);
          }
        });

      revalidateInFlightRef.current = entry;
      return entry.promise;
    },
    [applyAuthenticatedSession, endSession],
  );

  // Initial session probe
  useEffect(() => {
    void revalidate({ maskContent: false, endReasonOn401: null });
  }, [revalidate]);

  // Unauthorized (401) listener — single redirect handled by ProtectedShell
  useEffect(() => {
    return http.onUnauthorized(() => {
      if (statusRef.current !== 'authenticated') {
        return;
      }
      if (isLoggingOutRef.current) {
        // L2-4: Record concurrent business 401 during logout so a failed logout still expires session
        pendingUnauthorizedDuringLogoutRef.current = true;
        return;
      }
      const gen = scopeGenerationRef.current + 1;
      scopeGenerationRef.current = gen;
      revalidateSeqRef.current += 1;
      revalidateInFlightRef.current = null;
      statusRef.current = 'anonymous';
      void endSession('expired', gen).catch(() => {
        // Handled inside SessionProvider
      });
    });
  }, [endSession]);

  // Forbidden (403 FORBIDDEN / PASSWORD_CHANGE_REQUIRED) listener
  useEffect(() => {
    return http.onForbidden((error) => {
      if (statusRef.current !== 'authenticated') {
        return;
      }
      if (isLoggingOutRef.current) {
        if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
          pendingPcrDuringLogoutRef.current = true;
        }
        return;
      }
      if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
        const existing = revalidateInFlightRef.current;
        if (
          passwordChangeLockRef.current &&
          existing &&
          existing.gen === scopeGenerationRef.current &&
          existing.forPasswordChange &&
          existing.seq > passwordChangeLockSinceSeqRef.current
        ) {
          return;
        }
        passwordChangeLockRef.current = true;
        setPasswordChangeLocked(true);
        passwordChangeLockSinceSeqRef.current = revalidateSeqRef.current;
        void revalidate({
          maskContent: true,
          fresh: true,
          forPasswordChange: true,
          endReasonOn401: 'expired',
        });
        return;
      }
      void revalidate({ maskContent: false, endReasonOn401: 'expired' });
    });
  }, [revalidate]);

  // Multi-tab BroadcastChannel synchronization
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') {
      return;
    }
    const channel = new BroadcastChannel(SESSION_CHANNEL_NAME);
    channelRef.current = channel;

    const handleMessage = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<SessionBroadcastEvent> | null;
      const eventType = data?.type;
      if (
        eventType !== 'login' &&
        eventType !== 'logout' &&
        eventType !== 'switch' &&
        eventType !== 'refresh'
      ) {
        return;
      }

      if (eventType === 'refresh') {
        if (statusRef.current !== 'authenticated' || isLoggingOutRef.current) {
          return;
        }
        void revalidate({
          maskContent: false,
          fresh: true,
          endReasonOn401: 'expired',
        });
        return;
      }

      const gen = scopeGenerationRef.current + 1;
      scopeGenerationRef.current = gen;
      revalidateSeqRef.current += 1;
      revalidateInFlightRef.current = null;
      passwordChangeLockRef.current = false;
      setPasswordChangeLocked(false);
      setLogoutErrorCode(null);

      void endSession(eventType === 'logout' ? 'logout' : 'expired', gen, {
        keepRevalidating: true,
      })
        .then(() => {
          if (!mountedRef.current || scopeGenerationRef.current !== gen) {
            return;
          }
          return revalidate({
            maskContent: true,
            endReasonOn401: eventType === 'logout' ? 'logout' : 'expired',
          });
        })
        .catch(() => {
          // Handled inside SessionProvider
        });
    };

    channel.addEventListener('message', handleMessage);
    return () => {
      channel.removeEventListener('message', handleMessage);
      channel.close();
      if (channelRef.current === channel) {
        channelRef.current = null;
      }
    };
  }, [endSession, revalidate]);

  // Visibility revalidation after 60s
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      if (statusRef.current !== 'authenticated' || isLoggingOutRef.current) {
        return;
      }
      if (Date.now() - lastVerifiedAtRef.current < VISIBILITY_REVALIDATE_MS) {
        return;
      }
      void revalidate({ maskContent: false, endReasonOn401: 'expired' });
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [revalidate]);

  const signIn = useCallback(
    async (input: LoginInput): Promise<void> => {
      const res = await login(http, input);
      const gen = scopeGenerationRef.current + 1;
      scopeGenerationRef.current = gen;
      revalidateSeqRef.current += 1;
      revalidateInFlightRef.current = null;
      await applyAuthenticatedSession(res.user, gen, {
        bumpSignInSeq: true,
        broadcast: 'login',
      });
    },
    [applyAuthenticatedSession],
  );

  const signOut = useCallback(async (): Promise<void> => {
    pendingUnauthorizedDuringLogoutRef.current = false;
    pendingPcrDuringLogoutRef.current = false;
    isLoggingOutRef.current = true;
    revalidateSeqRef.current += 1;
    revalidateInFlightRef.current = null;
    setIsRevalidating(false);
    setIsLoggingOut(true);
    setLogoutErrorCode(null);
    try {
      await logout(http);
    } catch (err: unknown) {
      if (!(err instanceof ApiRequestError && err.status === 401)) {
        const saw401 = pendingUnauthorizedDuringLogoutRef.current;
        const sawPcr = pendingPcrDuringLogoutRef.current;
        pendingUnauthorizedDuringLogoutRef.current = false;
        pendingPcrDuringLogoutRef.current = false;
        if (saw401) {
          // L2-4: Business request saw 401 while logout was pending -> expire session instead of reopening
          const gen = scopeGenerationRef.current + 1;
          scopeGenerationRef.current = gen;
          revalidateSeqRef.current += 1;
          revalidateInFlightRef.current = null;
          statusRef.current = 'anonymous';
          await endSession('expired', gen);
          return;
        }
        const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
        isLoggingOutRef.current = false;
        setIsLoggingOut(false);
        setLogoutErrorCode(code);
        if (sawPcr) {
          passwordChangeLockRef.current = true;
          setPasswordChangeLocked(true);
          passwordChangeLockSinceSeqRef.current = revalidateSeqRef.current;
          void revalidate({
            maskContent: true,
            fresh: true,
            forPasswordChange: true,
            endReasonOn401: 'expired',
          });
        }
        return;
      }
    }

    pendingUnauthorizedDuringLogoutRef.current = false;
    pendingPcrDuringLogoutRef.current = false;
    const gen = scopeGenerationRef.current + 1;
    scopeGenerationRef.current = gen;
    revalidateSeqRef.current += 1;
    revalidateInFlightRef.current = null;
    await endSession('logout', gen, { broadcast: 'logout' });
  }, [endSession, revalidate]);

  const replaceSession = useCallback(
    (nextMe: MeDto, opts?: ReplaceSessionOptions): void => {
      if (opts?.expectedScopeGeneration !== undefined) {
        if (
          statusRef.current !== 'authenticated' ||
          isLoggingOutRef.current ||
          passwordChangeLockRef.current ||
          scopeGenerationRef.current !== opts.expectedScopeGeneration ||
          meRef.current?.id !== nextMe.id
        ) {
          return;
        }
        const expectedGen = opts.expectedScopeGeneration;
        profileUpdateSeqRef.current += 1;
        void applyAuthenticatedSession(nextMe, expectedGen, {
          broadcast: opts.broadcast ?? 'refresh',
        }).catch(() => {
          if (mountedRef.current && !passwordChangeLockRef.current) {
            setIsRevalidating(false);
          }
        });
        return;
      }

      const gen = scopeGenerationRef.current + 1;
      scopeGenerationRef.current = gen;
      revalidateSeqRef.current += 1;
      revalidateInFlightRef.current = null;
      void applyAuthenticatedSession(nextMe, gen, {
        broadcast: opts?.broadcast ?? 'switch',
      }).catch(() => {
        if (mountedRef.current && !passwordChangeLockRef.current) {
          setIsRevalidating(false);
        }
      });
    },
    [applyAuthenticatedSession],
  );

  const refreshSession = useCallback(
    (opts?: RefreshSessionOptions): Promise<MeDto | null> => {
      return revalidate({
        maskContent: false,
        endReasonOn401: 'expired',
        fresh: true,
        rethrowError: true,
        broadcastOnSuccess: opts?.broadcast ? 'refresh' : undefined,
      });
    },
    [revalidate],
  );

  const updateProfile = useCallback(
    async (input: UpdateMeInput): Promise<MeDto | null> => {
      if (
        statusRef.current !== 'authenticated' ||
        isLoggingOutRef.current ||
        passwordChangeLockRef.current
      ) {
        return null;
      }
      const capturedScopeGen = scopeGenerationRef.current;
      const capturedUserId = meRef.current?.id;
      const profileReqSeq = profileUpdateSeqRef.current + 1;
      profileUpdateSeqRef.current = profileReqSeq;

      const updated = await updateMe(http, input);

      if (
        !mountedRef.current ||
        statusRef.current !== 'authenticated' ||
        isLoggingOutRef.current ||
        passwordChangeLockRef.current ||
        scopeGenerationRef.current !== capturedScopeGen ||
        meRef.current?.id !== capturedUserId ||
        meRef.current?.id !== updated.id ||
        profileUpdateSeqRef.current !== profileReqSeq
      ) {
        return null;
      }

      const applied = await applyAuthenticatedSession(updated, capturedScopeGen, {
        broadcast: 'refresh',
      });
      if (applied) {
        void invalidateSelfAccountQueries();
      }
      return applied;
    },
    [applyAuthenticatedSession],
  );

  const changeUserPassword = useCallback(
    async (
      input: ChangePasswordInput,
      opts?: { onPasswordUpdated?: () => void },
    ): Promise<PasswordChangeResult> => {
      if (statusRef.current !== 'authenticated' || isLoggingOutRef.current) {
        return { status: 'stale' };
      }
      const capturedScopeGen = scopeGenerationRef.current;

      await changePassword(http, input);

      // Clear local password inputs immediately after 204
      opts?.onPasswordUpdated?.();

      if (
        !mountedRef.current ||
        statusRef.current !== 'authenticated' ||
        isLoggingOutRef.current ||
        scopeGenerationRef.current !== capturedScopeGen
      ) {
        return { status: 'stale' };
      }

      // L2-5: Broadcast refresh and invalidate caches immediately after 204 without waiting for GET /me
      postSessionEvent(channelRef.current, 'refresh');
      void invalidateSelfAccountQueries();

      const seqBeforeRefresh = revalidateSeqRef.current;
      let updated: MeDto | null;
      try {
        updated = await revalidate({
          maskContent: false,
          endReasonOn401: 'expired',
          fresh: true,
          rethrowError: true,
        });
        while (
          updated === null &&
          mountedRef.current &&
          statusRef.current === 'authenticated' &&
          !isLoggingOutRef.current &&
          revalidateInFlightRef.current !== null &&
          revalidateInFlightRef.current.gen === scopeGenerationRef.current
        ) {
          updated = await revalidateInFlightRef.current.promise;
        }
      } catch (err: unknown) {
        return { status: 'refresh_failed', error: err };
      }

      if (updated) {
        return { status: 'succeeded', me: updated };
      }
      if (mountedRef.current && statusRef.current === 'authenticated' && !isLoggingOutRef.current) {
        if (lastAppliedRevalidateSeqRef.current > seqBeforeRefresh && meRef.current) {
          return { status: 'succeeded', me: meRef.current };
        }
        return { status: 'refresh_failed', error: null };
      }
      return { status: 'stale' };
    },
    [revalidate],
  );

  const getScopeGeneration = useCallback(() => scopeGenerationRef.current, []);

  const clearLogoutError = useCallback(() => {
    setLogoutErrorCode(null);
  }, []);

  const roles = useMemo(() => (me ? extractRoleCodes(me.roles) : []), [me]);

  const can = useCallback(
    (p: Permission): boolean => {
      if (!me) {
        return false;
      }
      return me.permissions.includes(p);
    },
    [me],
  );

  const effectiveIsRevalidating = isRevalidating || passwordChangeLocked;

  const value = useMemo<SessionContextValue>(
    () => ({
      me,
      status,
      roles,
      endReason,
      endSeq,
      scopeSeq,
      isLoggingOut,
      isRevalidating: effectiveIsRevalidating,
      logoutErrorCode,
      signInSeq,
      clearLogoutError,
      getScopeGeneration,
      can,
      signIn,
      signOut,
      replaceSession,
      refreshSession,
      updateProfile,
      changeUserPassword,
    }),
    [
      me,
      status,
      roles,
      endReason,
      endSeq,
      scopeSeq,
      isLoggingOut,
      effectiveIsRevalidating,
      logoutErrorCode,
      signInSeq,
      clearLogoutError,
      getScopeGeneration,
      can,
      signIn,
      signOut,
      replaceSession,
      refreshSession,
      updateProfile,
      changeUserPassword,
    ],
  );

  if (bootErrorCode !== null) {
    const translatedError = t(`errors:${bootErrorCode}`, {
      defaultValue: t('errors:UNKNOWN'),
    });
    return (
      <Center mih="100vh" p="lg" bg={tokens.colors.background}>
        <Paper p="xl" withBorder maw={440} w="100%">
          <Stack gap="md">
            <Alert color="red" title={t('common:sessionBootErrorTitle')}>
              <Text size="sm">{translatedError}</Text>
            </Alert>
            <Button
              onClick={() => {
                revalidateSeqRef.current += 1;
                revalidateInFlightRef.current = null;
                setBootErrorCode(null);
                void revalidate({ maskContent: true, fresh: true, endReasonOn401: null });
              }}
            >
              {t('common:retry')}
            </Button>
          </Stack>
        </Paper>
      </Center>
    );
  }

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
