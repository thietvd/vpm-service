import { Alert, Button, Center, Paper, Stack, Text } from '@mantine/core';
import { ApiRequestError, getMe, login, logout } from '@vpm/api-client';
import type { LoginInput, MeDto, Permission, RoleCode } from '@vpm/shared';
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
  expectedGeneration?: number;
  broadcast?: 'switch' | 'refresh';
}

export interface RefreshSessionOptions {
  broadcast?: boolean;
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
  getSessionGeneration: () => number;
  can: (p: Permission) => boolean;
  signIn: (input: LoginInput) => Promise<void>;
  signOut: () => Promise<void>;
  replaceSession: (me: MeDto, opts?: ReplaceSessionOptions) => void;
  refreshSession: (opts?: RefreshSessionOptions) => Promise<MeDto | null>;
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
  const [logoutErrorCode, setLogoutErrorCode] = useState<string | null>(null);
  const [signInSeq, setSignInSeq] = useState(0);
  const [bootErrorCode, setBootErrorCode] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const statusRef = useRef<SessionStatus>('loading');
  const meRef = useRef<MeDto | null>(null);
  const isLoggingOutRef = useRef(false);
  const generationRef = useRef(0);
  const revalidateSeqRef = useRef(0);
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
      gen: number,
      opts: {
        bumpSignInSeq?: boolean;
        broadcast?: SessionBroadcastEvent['type'];
        expectedRevalidateSeq?: number;
      } = {},
    ): Promise<MeDto | null> => {
      const isStale = (): boolean =>
        !mountedRef.current ||
        generationRef.current !== gen ||
        (opts.expectedRevalidateSeq !== undefined &&
          revalidateSeqRef.current !== opts.expectedRevalidateSeq);

      if (isStale()) {
        return null;
      }

      const prevMe = meRef.current;
      const scopeChanged = prevMe !== null && hasScopeChanged(prevMe, nextMe);

      if (scopeChanged) {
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
      meRef.current = nextMe;
      statusRef.current = 'authenticated';
      setMe(nextMe);
      setEndReason(null);
      setLogoutErrorCode(null);
      setBootErrorCode(null);
      if (opts.bumpSignInSeq) {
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
        generationRef.current !== gen ||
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
      const gen = generationRef.current;
      const existing = revalidateInFlightRef.current;
      if (!opts.fresh && existing && existing.gen === gen) {
        if (opts.maskContent && !existing.maskContent) {
          existing.maskContent = true;
          setIsRevalidating(true);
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
        maskContent: Boolean(opts.maskContent),
        forPasswordChange: Boolean(opts.forPasswordChange),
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
            generationRef.current !== gen ||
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
            generationRef.current !== gen ||
            revalidateSeqRef.current !== seq
          ) {
            return null;
          }
          if (err instanceof ApiRequestError && err.status === 401) {
            await endSession(entry.endReasonOn401, gen, { expectedRevalidateSeq: seq });
            return null;
          }
          if (opts.rethrowError) {
            throw err;
          }
          if (statusRef.current === 'loading' || entry.maskContent) {
            const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
            setBootErrorCode(code);
          }
          return null;
        })
        .finally(() => {
          if (revalidateInFlightRef.current === entry) {
            revalidateInFlightRef.current = null;
          }
          if (
            mountedRef.current &&
            generationRef.current === gen &&
            revalidateSeqRef.current === seq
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
      if (statusRef.current !== 'authenticated' || isLoggingOutRef.current) {
        return;
      }
      const gen = generationRef.current + 1;
      generationRef.current = gen;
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
      if (statusRef.current !== 'authenticated' || isLoggingOutRef.current) {
        return;
      }
      if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
        const existing = revalidateInFlightRef.current;
        if (existing && existing.gen === generationRef.current && existing.forPasswordChange) {
          return;
        }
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

      const gen = generationRef.current + 1;
      generationRef.current = gen;
      revalidateInFlightRef.current = null;
      setLogoutErrorCode(null);

      void endSession(eventType === 'logout' ? 'logout' : 'expired', gen, {
        keepRevalidating: true,
      })
        .then(() => {
          if (!mountedRef.current || generationRef.current !== gen) {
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
      const gen = generationRef.current + 1;
      generationRef.current = gen;
      revalidateInFlightRef.current = null;
      await applyAuthenticatedSession(res.user, gen, {
        bumpSignInSeq: true,
        broadcast: 'login',
      });
    },
    [applyAuthenticatedSession],
  );

  const signOut = useCallback(async (): Promise<void> => {
    generationRef.current += 1;
    revalidateInFlightRef.current = null;
    isLoggingOutRef.current = true;
    setIsRevalidating(false);
    setIsLoggingOut(true);
    setLogoutErrorCode(null);
    try {
      await logout(http);
    } catch (err: unknown) {
      if (!(err instanceof ApiRequestError && err.status === 401)) {
        const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
        isLoggingOutRef.current = false;
        setIsLoggingOut(false);
        setLogoutErrorCode(code);
        return;
      }
    }

    const gen = generationRef.current + 1;
    generationRef.current = gen;
    revalidateInFlightRef.current = null;
    await endSession('logout', gen, { broadcast: 'logout' });
  }, [endSession]);

  const replaceSession = useCallback(
    (nextMe: MeDto, opts?: ReplaceSessionOptions): void => {
      if (opts?.expectedGeneration !== undefined) {
        if (
          statusRef.current !== 'authenticated' ||
          isLoggingOutRef.current ||
          generationRef.current !== opts.expectedGeneration ||
          meRef.current?.id !== nextMe.id
        ) {
          return;
        }
      }
      const gen = generationRef.current + 1;
      generationRef.current = gen;
      revalidateInFlightRef.current = null;
      void applyAuthenticatedSession(nextMe, gen, {
        broadcast: opts?.broadcast ?? 'switch',
      }).catch(() => {
        if (mountedRef.current && generationRef.current === gen) {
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

  const getSessionGeneration = useCallback(() => generationRef.current, []);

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

  const value = useMemo<SessionContextValue>(
    () => ({
      me,
      status,
      roles,
      endReason,
      endSeq,
      scopeSeq,
      isLoggingOut,
      isRevalidating,
      logoutErrorCode,
      signInSeq,
      clearLogoutError,
      getSessionGeneration,
      can,
      signIn,
      signOut,
      replaceSession,
      refreshSession,
    }),
    [
      me,
      status,
      roles,
      endReason,
      endSeq,
      scopeSeq,
      isLoggingOut,
      isRevalidating,
      logoutErrorCode,
      signInSeq,
      clearLogoutError,
      getSessionGeneration,
      can,
      signIn,
      signOut,
      replaceSession,
      refreshSession,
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
                generationRef.current += 1;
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
