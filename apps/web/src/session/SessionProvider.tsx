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

const SESSION_CHANNEL_NAME = 'vpm-session';
const VISIBILITY_REVALIDATE_MS = 60_000;

export interface SessionContextValue {
  me: MeDto | null;
  status: SessionStatus;
  roles: RoleCode[];
  endReason: SessionEndReason;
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
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [isRevalidating, setIsRevalidating] = useState(false);
  const [logoutErrorCode, setLogoutErrorCode] = useState<string | null>(null);
  const [signInSeq, setSignInSeq] = useState(0);
  const [bootErrorCode, setBootErrorCode] = useState<string | null>(null);
  const [probeAttempt, setProbeAttempt] = useState(0);

  const statusRef = useRef<SessionStatus>('loading');
  const lastVerifiedAtRef = useRef<number>(0);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const revalidateSeqRef = useRef<number>(0);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  // Initial session probe
  useEffect(() => {
    let cancelled = false;
    void getMe(http, { authProbe: true })
      .then((user) => {
        if (cancelled) {
          return;
        }
        http.setCsrfToken(user.csrf_token);
        lastVerifiedAtRef.current = Date.now();
        statusRef.current = 'authenticated';
        setMe(user);
        setEndReason(null);
        setStatus('authenticated');
        setBootErrorCode(null);
      })
      .catch((err: unknown) => {
        if (cancelled) {
          return;
        }
        if (err instanceof ApiRequestError && err.status === 401) {
          http.setCsrfToken(null);
          statusRef.current = 'anonymous';
          setMe(null);
          setEndReason(null);
          setStatus('anonymous');
          setBootErrorCode(null);
          return;
        }
        const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
        setBootErrorCode(code);
      });

    return () => {
      cancelled = true;
    };
  }, [probeAttempt]);

  // Unauthorized (401) listener — single redirect handled by ProtectedShell
  useEffect(() => {
    return http.onUnauthorized(() => {
      if (statusRef.current !== 'authenticated') {
        return;
      }
      statusRef.current = 'anonymous';
      http.setCsrfToken(null);
      clearDemoActionOnSessionEnd();
      queryClient.clear();
      setMe(null);
      setLogoutErrorCode(null);
      setEndReason('expired');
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

      const seq = revalidateSeqRef.current + 1;
      revalidateSeqRef.current = seq;

      http.setCsrfToken(null);
      clearDemoActionOnSessionEnd();
      queryClient.clear();
      setMe(null);
      setLogoutErrorCode(null);
      setIsRevalidating(true);

      void getMe(http, { authProbe: true })
        .then((user) => {
          if (revalidateSeqRef.current !== seq) {
            return;
          }
          http.setCsrfToken(user.csrf_token);
          lastVerifiedAtRef.current = Date.now();
          statusRef.current = 'authenticated';
          setMe(user);
          setEndReason(null);
          setStatus('authenticated');
          setIsRevalidating(false);
        })
        .catch((err: unknown) => {
          if (revalidateSeqRef.current !== seq) {
            return;
          }
          if (err instanceof ApiRequestError && err.status === 401) {
            http.setCsrfToken(null);
            statusRef.current = 'anonymous';
            setMe(null);
            setEndReason(eventType === 'logout' ? 'logout' : 'expired');
            setStatus('anonymous');
            setIsRevalidating(false);
            return;
          }
          const code = err instanceof ApiRequestError ? err.code : 'UNKNOWN';
          setIsRevalidating(false);
          setBootErrorCode(code);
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
  }, []);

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
      const seq = revalidateSeqRef.current + 1;
      revalidateSeqRef.current = seq;
      void getMe(http, { authProbe: true })
        .then((user) => {
          if (revalidateSeqRef.current !== seq) {
            return;
          }
          http.setCsrfToken(user.csrf_token);
          lastVerifiedAtRef.current = Date.now();
          statusRef.current = 'authenticated';
          setMe(user);
          setStatus('authenticated');
        })
        .catch((err: unknown) => {
          if (revalidateSeqRef.current !== seq) {
            return;
          }
          if (err instanceof ApiRequestError && err.status === 401) {
            http.setCsrfToken(null);
            clearDemoActionOnSessionEnd();
            queryClient.clear();
            statusRef.current = 'anonymous';
            setMe(null);
            setEndReason('expired');
            setStatus('anonymous');
          }
        });
    };

    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  const signIn = useCallback(async (input: LoginInput): Promise<void> => {
    const res = await login(http, input);
    http.setCsrfToken(res.user.csrf_token);
    lastVerifiedAtRef.current = Date.now();
    statusRef.current = 'authenticated';
    setMe(res.user);
    setEndReason(null);
    setLogoutErrorCode(null);
    setSignInSeq((n) => n + 1);
    setStatus('authenticated');
    postSessionEvent(channelRef.current, 'login');
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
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

    http.setCsrfToken(null);
    clearDemoActionOnSessionEnd();
    queryClient.clear();
    statusRef.current = 'anonymous';
    setMe(null);
    setEndReason('logout');
    setStatus('anonymous');
    setIsLoggingOut(false);
    postSessionEvent(channelRef.current, 'logout');
  }, []);

  const replaceSession = useCallback((nextMe: MeDto): void => {
    http.setCsrfToken(nextMe.csrf_token);
    lastVerifiedAtRef.current = Date.now();
    statusRef.current = 'authenticated';
    setMe(nextMe);
    setEndReason(null);
    setLogoutErrorCode(null);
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
                setBootErrorCode(null);
                setProbeAttempt((n) => n + 1);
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
