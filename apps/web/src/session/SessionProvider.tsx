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
import { queryClient } from '../queries/query-client';
import { tokens } from '../theme/tokens.gen';
import { extractRoleCodes } from './landing';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';
export type SessionEndReason = 'logout' | 'expired' | null;

type SessionBroadcastEvent = { type: 'login' | 'logout' | 'switch' };

interface InFlightRevalidation {
  gen: number;
  maskContent: boolean;
  endReasonOn401: SessionEndReason;
  promise: Promise<void>;
}

const SESSION_CHANNEL_NAME = 'vpm-session';
const VISIBILITY_REVALIDATE_MS = 60_000;

export interface SessionContextValue {
  me: MeDto | null;
  status: SessionStatus;
  roles: RoleCode[];
  endReason: SessionEndReason;
  endSeq: number;
  isLoggingOut: boolean;
  isRevalidating: boolean;
  logoutErrorCode: string | null;
  signInSeq: number;
  clearLogoutError: () => void;
  can: (p: Permission) => boolean;
  signIn: (input: LoginInput) => Promise<void>;
  signOut: () => Promise<void>;
  replaceSession: (me: MeDto) => void;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

function postSessionEvent(channel: BroadcastChannel | null, type: SessionBroadcastEvent['type']) {
  try {
    channel?.postMessage({ type } satisfies SessionBroadcastEvent);
  } catch {
    // Ignore closed channel errors during teardown
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation(['common', 'errors']);

  const [me, setMe] = useState<MeDto | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [endReason, setEndReason] = useState<SessionEndReason>(null);
  const [endSeq, setEndSeq] = useState(0);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isRevalidating, setIsRevalidating] = useState(false);
  const [logoutErrorCode, setLogoutErrorCode] = useState<string | null>(null);
  const [signInSeq, setSignInSeq] = useState(0);
  const [bootErrorCode, setBootErrorCode] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const statusRef = useRef<SessionStatus>('loading');
  const meRef = useRef<MeDto | null>(null);
  const generationRef = useRef(0);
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

  const revalidate = useCallback(
    (opts: { maskContent?: boolean; endReasonOn401?: SessionEndReason } = {}): Promise<void> => {
      const gen = generationRef.current;
      const existing = revalidateInFlightRef.current;
      if (existing && existing.gen === gen) {
        if (opts.maskContent && !existing.maskContent) {
          existing.maskContent = true;
          setIsRevalidating(true);
        }
        if (opts.endReasonOn401 === 'logout') {
          existing.endReasonOn401 = 'logout';
        }
        return existing.promise;
      }

      const entry: InFlightRevalidation = {
        gen,
        maskContent: Boolean(opts.maskContent),
        endReasonOn401: opts.endReasonOn401 ?? null,
        promise: Promise.resolve(),
      };

      if (entry.maskContent) {
        setIsRevalidating(true);
      }

      entry.promise = getMe(http, { authProbe: true })
        .then((user) => {
          if (!mountedRef.current || generationRef.current !== gen) {
            return;
          }
          const prevUserId = meRef.current?.id ?? null;
          if (prevUserId !== null && prevUserId !== user.id) {
            clearDemoActionOnSessionEnd();
            queryClient.clear();
          }
          http.setCsrfToken(user.csrf_token);
          lastVerifiedAtRef.current = Date.now();
          meRef.current = user;
          statusRef.current = 'authenticated';
          setMe(user);
          setEndReason(null);
          setBootErrorCode(null);
          setStatus('authenticated');
        })
        .catch((err: unknown) => {
          if (!mountedRef.current || generationRef.current !== gen) {
            return;
          }
          if (err instanceof ApiRequestError && err.status === 401) {
            http.setCsrfToken(null);
            clearDemoActionOnSessionEnd();
            queryClient.clear();
            meRef.current = null;
            statusRef.current = 'anonymous';
            setMe(null);
            setEndReason(entry.endReasonOn401);
            setBootErrorCode(null);
            setEndSeq((n) => n + 1);
            setStatus('anonymous');
            return;
          }
          if (statusRef.current === 'loading' || entry.maskContent) {
            const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
            setBootErrorCode(code);
          }
        })
        .finally(() => {
          if (revalidateInFlightRef.current === entry) {
            revalidateInFlightRef.current = null;
          }
          if (mountedRef.current && generationRef.current === gen) {
            setIsRevalidating(false);
          }
        });

      revalidateInFlightRef.current = entry;
      return entry.promise;
    },
    [],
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
      generationRef.current += 1;
      revalidateInFlightRef.current = null;
      statusRef.current = 'anonymous';
      meRef.current = null;
      http.setCsrfToken(null);
      clearDemoActionOnSessionEnd();
      queryClient.clear();
      setIsRevalidating(false);
      setMe(null);
      setLogoutErrorCode(null);
      setEndReason('expired');
      setEndSeq((n) => n + 1);
      setStatus('anonymous');
    });
  }, []);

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
      if (eventType !== 'login' && eventType !== 'logout' && eventType !== 'switch') {
        return;
      }

      generationRef.current += 1;
      revalidateInFlightRef.current = null;
      http.setCsrfToken(null);
      clearDemoActionOnSessionEnd();
      queryClient.clear();
      meRef.current = null;
      setMe(null);
      setLogoutErrorCode(null);

      void revalidate({
        maskContent: true,
        endReasonOn401: eventType === 'logout' ? 'logout' : 'expired',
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
  }, [revalidate]);

  // Visibility revalidation after 60s
  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      if (statusRef.current !== 'authenticated') {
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

  const signIn = useCallback(async (input: LoginInput): Promise<void> => {
    const res = await login(http, input);
    generationRef.current += 1;
    revalidateInFlightRef.current = null;
    http.setCsrfToken(res.user.csrf_token);
    lastVerifiedAtRef.current = Date.now();
    meRef.current = res.user;
    statusRef.current = 'authenticated';
    setIsRevalidating(false);
    setMe(res.user);
    setEndReason(null);
    setLogoutErrorCode(null);
    setBootErrorCode(null);
    setSignInSeq((n) => n + 1);
    setStatus('authenticated');
    postSessionEvent(channelRef.current, 'login');
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    generationRef.current += 1;
    revalidateInFlightRef.current = null;
    setIsRevalidating(false);
    setIsLoggingOut(true);
    setLogoutErrorCode(null);
    try {
      await logout(http);
    } catch (err: unknown) {
      if (!(err instanceof ApiRequestError && err.status === 401)) {
        const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
        setIsLoggingOut(false);
        setLogoutErrorCode(code);
        return;
      }
    }

    generationRef.current += 1;
    revalidateInFlightRef.current = null;
    setIsRevalidating(false);
    http.setCsrfToken(null);
    clearDemoActionOnSessionEnd();
    queryClient.clear();
    meRef.current = null;
    statusRef.current = 'anonymous';
    setMe(null);
    setEndReason('logout');
    setEndSeq((n) => n + 1);
    setStatus('anonymous');
    setIsLoggingOut(false);
    postSessionEvent(channelRef.current, 'logout');
  }, []);

  const replaceSession = useCallback((nextMe: MeDto): void => {
    generationRef.current += 1;
    revalidateInFlightRef.current = null;
    http.setCsrfToken(nextMe.csrf_token);
    lastVerifiedAtRef.current = Date.now();
    meRef.current = nextMe;
    statusRef.current = 'authenticated';
    setIsRevalidating(false);
    setMe(nextMe);
    setEndReason(null);
    setLogoutErrorCode(null);
    setBootErrorCode(null);
    setStatus('authenticated');
    postSessionEvent(channelRef.current, 'switch');
  }, []);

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
      isLoggingOut,
      isRevalidating,
      logoutErrorCode,
      signInSeq,
      clearLogoutError,
      can,
      signIn,
      signOut,
      replaceSession,
    }),
    [
      me,
      status,
      roles,
      endReason,
      endSeq,
      isLoggingOut,
      isRevalidating,
      logoutErrorCode,
      signInSeq,
      clearLogoutError,
      can,
      signIn,
      signOut,
      replaceSession,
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
                void revalidate({ maskContent: true, endReasonOn401: null });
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
