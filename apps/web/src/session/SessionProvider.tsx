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
import { useLocation, useNavigate } from 'react-router';
import { http } from '../api/http';
import { clearDemoActionOnSessionEnd } from '../demo-bridge';
import { queryClient } from '../queries/query-client';
import { tokens } from '../theme/tokens.gen';
import { extractRoleCodes } from './landing';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

export interface SessionContextValue {
  me: MeDto | null;
  status: SessionStatus;
  roles: RoleCode[];
  can: (p: Permission) => boolean;
  signIn: (input: LoginInput) => Promise<void>;
  signOut: () => Promise<void>;
  replaceSession: (me: MeDto) => void;
}

export const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation(['common', 'errors']);
  const navigate = useNavigate();
  const location = useLocation();

  const [me, setMe] = useState<MeDto | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [bootErrorCode, setBootErrorCode] = useState<string | null>(null);
  const [probeAttempt, setProbeAttempt] = useState(0);

  const statusRef = useRef<SessionStatus>('loading');
  const locationRef = useRef(location);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    locationRef.current = location;
  }, [location]);

  useEffect(() => {
    let cancelled = false;
    void getMe(http, { authProbe: true })
      .then((user) => {
        if (cancelled) {
          return;
        }
        http.setCsrfToken(user.csrf_token);
        statusRef.current = 'authenticated';
        setMe(user);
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

  useEffect(() => {
    return http.onUnauthorized(() => {
      if (statusRef.current !== 'authenticated') {
        return;
      }
      statusRef.current = 'anonymous';
      http.setCsrfToken(null);
      setMe(null);
      setStatus('anonymous');
      clearDemoActionOnSessionEnd();
      queryClient.clear();

      const currentLoc = locationRef.current;
      if (currentLoc.pathname !== '/dang-nhap') {
        const currentTarget = `${currentLoc.pathname}${currentLoc.search}${currentLoc.hash}`;
        void navigate(`/dang-nhap?next=${encodeURIComponent(currentTarget)}`, { replace: true });
      }
    });
  }, [navigate]);

  const signIn = useCallback(async (input: LoginInput): Promise<void> => {
    const res = await login(http, input);
    http.setCsrfToken(res.user.csrf_token);
    statusRef.current = 'authenticated';
    setMe(res.user);
    setStatus('authenticated');
  }, []);

  const signOut = useCallback(async (): Promise<void> => {
    await logout(http);
    http.setCsrfToken(null);
    statusRef.current = 'anonymous';
    setMe(null);
    setStatus('anonymous');
    clearDemoActionOnSessionEnd();
    queryClient.clear();
    void navigate('/dang-nhap', { replace: true });
  }, [navigate]);

  const replaceSession = useCallback((nextMe: MeDto): void => {
    http.setCsrfToken(nextMe.csrf_token);
    statusRef.current = 'authenticated';
    setMe(nextMe);
    setStatus('authenticated');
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
      can,
      signIn,
      signOut,
      replaceSession,
    }),
    [me, status, roles, can, signIn, signOut, replaceSession],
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
