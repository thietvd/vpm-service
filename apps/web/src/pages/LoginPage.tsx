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
import { DemoSlot } from '../demo-bridge';
import { canEnter } from '../routes/route-access';
import { landingFor } from '../session/landing';
import { safeNext } from '../session/safe-next';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

export function LoginPage() {
  const { t } = useTranslation(['auth', 'common', 'errors']);
  const { me, roles, status, signIn, signInSeq } = useSession();
  const [searchParams] = useSearchParams();
  const [initialSignInSeq] = useState(signInSeq);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  if (status === 'loading') {
    return (
      <Center mih="100vh" bg={tokens.colors.background}>
        <Loader />
      </Center>
    );
  }

  if (status === 'authenticated' && me) {
    const landing = landingFor(roles);
    const justSignedIn = signInSeq > initialSignInSeq;
    const destination = justSignedIn
      ? (() => {
          const candidate = safeNext(searchParams.get('next'), landing);
          return canEnter(candidate, me) ? candidate : landing;
        })()
      : landing;
    return <Navigate to={destination} replace />;
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = username.trim();
    if (!trimmed || !password) {
      setErrorMessage(t('auth:validationRequired'));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await signIn({ username: trimmed, password });
    } catch (err: unknown) {
      if (err instanceof ApiRequestError) {
        setErrorMessage(t(`errors:${err.code}`, { defaultValue: t('errors:UNKNOWN') }));
      } else {
        setErrorMessage(t('errors:UNKNOWN'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isDemo = import.meta.env.VITE_MOCK_API === '1';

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
            </Stack>
          </Paper>

          {isDemo && <DemoSlot name="login-accounts" />}
        </SimpleGrid>
      </Box>
    </Box>
  );
}
