import {
  Alert,
  Box,
  Button,
  Center,
  Group,
  Loader,
  Paper,
  PasswordInput,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { ApiRequestError } from '@vpm/api-client';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useSearchParams } from 'react-router';
import { LanguagePicker } from '../components/LanguagePicker';
import { DemoSlot } from '../demo-bridge';
import { extractFieldErrors, translateApiError } from '../i18n/api-error';
import { useActiveManagementRoutes } from '../routes/management';
import { canEnter } from '../routes/route-access';
import { landingFor } from '../session/landing';
import { safeNext } from '../session/safe-next';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

type LoginError = { kind: 'validation' } | { kind: 'api'; error: unknown } | null;

export function LoginPage() {
  const { t } = useTranslation(['auth', 'common', 'errors']);
  const { me, roles, status, signIn, signInSeq } = useSession();
  const activeRoutes = useActiveManagementRoutes();
  const [searchParams] = useSearchParams();
  const [initialSignInSeq] = useState(signInSeq);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<LoginError>(null);

  const isDemo = import.meta.env.VITE_MOCK_API === '1';

  if (status === 'loading') {
    return (
      <Center mih="100vh" bg={tokens.colors.background}>
        <Loader />
      </Center>
    );
  }

  if (status === 'authenticated' && me) {
    if (me.must_change_password) {
      return <Navigate to="/tai-khoan" replace />;
    }
    const landing = landingFor(roles);
    const justSignedIn = signInSeq > initialSignInSeq;
    const destination = justSignedIn
      ? (() => {
          const candidate = safeNext(searchParams.get('next'), landing, undefined, {
            stripQuery: !isDemo,
          });
          return canEnter(candidate, me, activeRoutes) ? candidate : landing;
        })()
      : landing;
    return <Navigate to={destination} replace />;
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = username.trim();
    if (!trimmed || !password) {
      setLoginError({ kind: 'validation' });
      return;
    }

    setSubmitting(true);
    setLoginError(null);
    try {
      await signIn({ username: trimmed, password });
      setPassword('');
    } catch (err: unknown) {
      setLoginError({ kind: 'api', error: err });
    } finally {
      setSubmitting(false);
    }
  };

  const errorMessage =
    loginError === null
      ? null
      : loginError.kind === 'validation'
        ? t('auth:validationRequired')
        : translateApiError(t, loginError.error);

  const isValidationApiError =
    loginError?.kind === 'api' &&
    loginError.error instanceof ApiRequestError &&
    (loginError.error.status === 400 ||
      loginError.error.status === 422 ||
      loginError.error.code === 'VALIDATION_FAILED');
  const fieldErrors = isValidationApiError ? extractFieldErrors(t, loginError.error) : {};

  return (
    <Box
      mih="100vh"
      bg={tokens.colors.background}
      py="xl"
      px="md"
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}
    >
      <Box w="100%" maw={isDemo ? 920 : 440}>
        <SimpleGrid cols={{ base: 1, md: isDemo ? 2 : 1 }} spacing="xl">
          <Paper
            withBorder
            p="xl"
            radius="lg"
            bg={tokens.colors.surface}
            h="100%"
            style={{ borderColor: tokens.colors.border }}
          >
            <Stack gap="lg">
              <Stack gap="xs">
                <Group justify="space-between" align="center" wrap="wrap" gap="sm">
                  <Group gap="sm" align="center">
                    <img
                      src="/logo-vpm.png"
                      alt={t('common:appName')}
                      style={{ height: tokens.components.logo.height, width: 'auto' }}
                    />
                    <Text fw={tokens.typography['headline-md'].fontWeight} size="lg">
                      {t('common:appName')}
                    </Text>
                  </Group>
                  <LanguagePicker />
                </Group>
                <Title order={1}>{t('auth:heading')}</Title>
                <Text size="sm" c={tokens.colors.muted}>
                  {t('auth:subtitle')}
                </Text>
              </Stack>

              {errorMessage && (
                <Alert
                  role="alert"
                  styles={{
                    root: {
                      backgroundColor: tokens.colors['danger-soft'],
                      color: tokens.colors.danger,
                    },
                    message: {
                      color: tokens.colors.danger,
                    },
                  }}
                >
                  {errorMessage}
                </Alert>
              )}

              <form
                onSubmit={(e) => {
                  void handleSubmit(e);
                }}
              >
                <Stack gap="md">
                  <TextInput
                    label={t('auth:usernameLabel')}
                    placeholder={t('auth:usernamePlaceholder')}
                    value={username}
                    onChange={(e) => setUsername(e.currentTarget.value)}
                    autoComplete="username"
                    disabled={submitting}
                    error={fieldErrors['username']}
                    classNames={{ input: 'vpm-touch-input' }}
                    styles={{
                      input: {
                        fontSize: tokens.typography['body-lg'].fontSize,
                      },
                    }}
                  />

                  <PasswordInput
                    label={t('auth:passwordLabel')}
                    placeholder={t('auth:passwordPlaceholder')}
                    value={password}
                    onChange={(e) => setPassword(e.currentTarget.value)}
                    autoComplete="current-password"
                    disabled={submitting}
                    error={fieldErrors['password']}
                    visibilityToggleFocusable
                    visibilityToggleButtonProps={{
                      'aria-label': t('auth:togglePasswordVisibility'),
                      className: 'vpm-touch-control',
                    }}
                    classNames={{
                      input: 'vpm-touch-input',
                      innerInput: 'vpm-touch-input',
                      wrapper: 'vpm-touch-password-wrapper',
                    }}
                    styles={{
                      input: {
                        fontSize: tokens.typography['body-lg'].fontSize,
                      },
                      innerInput: {
                        fontSize: tokens.typography['body-lg'].fontSize,
                      },
                    }}
                  />

                  <Button
                    type="submit"
                    fullWidth
                    loading={submitting}
                    styles={{
                      root: {
                        minHeight: tokens.spacing['touch-target'],
                      },
                    }}
                  >
                    {submitting ? t('auth:submitting') : t('auth:submit')}
                  </Button>
                </Stack>
              </form>

              <Text size="sm" c={tokens.colors.muted}>
                {t('auth:forgotPasswordHint')}
              </Text>
            </Stack>
          </Paper>

          {isDemo && <DemoSlot name="login-accounts" />}
        </SimpleGrid>
      </Box>
    </Box>
  );
}
