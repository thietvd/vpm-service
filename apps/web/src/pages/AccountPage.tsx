import {
  Alert,
  Badge,
  Button,
  Card,
  Divider,
  Group,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { IconLogout } from '@tabler/icons-react';
import type { UpdateMeInput, UserLocale } from '@vpm/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { LanguagePicker } from '../components/LanguagePicker';
import { extractFieldErrors, translateApiError } from '../i18n/api-error';
import { useUpdateMe } from '../queries/auth';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';
import { PasswordForm } from './PasswordForm';

type ProfileError = { kind: 'fullNameRequired' } | { kind: 'api'; error: unknown } | null;

export function AccountPage() {
  const { t } = useTranslation(['common', 'auth', 'errors']);
  const { me, signOut, replaceSession, scopeSeq } = useSession();
  const updateMeMutation = useUpdateMe();

  const [signingOut, setSigningOut] = useState(false);
  const [fullName, setFullName] = useState(me?.full_name ?? '');
  const [email, setEmail] = useState(me?.email ?? '');
  const [phone, setPhone] = useState(me?.phone ?? '');
  const [locale, setLocale] = useState<UserLocale>(me?.locale ?? 'vi');
  const [profileError, setProfileError] = useState<ProfileError>(null);
  const [profileSaved, setProfileSaved] = useState(false);

  const scopeSeqRef = useRef(scopeSeq);

  useEffect(() => {
    scopeSeqRef.current = scopeSeq;
  }, [scopeSeq]);

  useEffect(() => {
    if (!me) {
      return;
    }
    setFullName(me.full_name);
    setEmail(me.email ?? '');
    setPhone(me.phone ?? '');
    setLocale(me.locale);
  }, [me]);

  if (!me) {
    return null;
  }

  const isDemo = import.meta.env.VITE_MOCK_API === '1';

  const handleSignOut = () => {
    setSigningOut(true);
    void signOut().finally(() => setSigningOut(false));
  };

  // Forced password change mode (real mode only): only password form + sign-out
  if (!isDemo && me.must_change_password) {
    return (
      <Stack gap="lg">
        <Title order={1}>{t('common:account.forcedPasswordTitle')}</Title>

        <Card bg={tokens.colors.surface} withBorder style={{ borderColor: tokens.colors.border }}>
          <Stack gap="lg">
            <PasswordForm forced />

            <Divider color={tokens.colors.border} />

            <Group justify="flex-end">
              <Button
                variant="outline"
                color="red"
                loading={signingOut}
                leftSection={<IconLogout size={16} />}
                styles={{
                  root: {
                    minHeight: tokens.spacing['touch-target'],
                  },
                }}
                onClick={handleSignOut}
              >
                {t('common:account.signOut')}
              </Button>
            </Group>
          </Stack>
        </Card>
      </Stack>
    );
  }

  const stationSummary = me.stations.all
    ? t('common:account.allStations')
    : me.stations.ids.length > 0
      ? t('common:account.stationCount', { count: me.stations.ids.length })
      : t('common:account.noStations');

  // Demo mode: keep read-only profile view (no PUT /me in MSW)
  if (isDemo) {
    return (
      <Stack gap="lg">
        <Title order={1}>{t('common:account.title')}</Title>

        <Card bg={tokens.colors.surface} style={{ borderColor: tokens.colors.border }}>
          <Stack gap="md">
            <Group justify="space-between" wrap="wrap" gap="xs">
              <Text size="sm" c={tokens.colors.muted}>
                {t('common:account.fullName')}
              </Text>
              <Text fw={tokens.typography['label-md'].fontWeight}>{me.full_name}</Text>
            </Group>

            <Divider color={tokens.colors.border} />

            <Group justify="space-between" wrap="wrap" gap="xs">
              <Text size="sm" c={tokens.colors.muted}>
                {t('common:account.username')}
              </Text>
              <Text ff="monospace">{me.username}</Text>
            </Group>

            {me.email && (
              <>
                <Divider color={tokens.colors.border} />
                <Group justify="space-between" wrap="wrap" gap="xs">
                  <Text size="sm" c={tokens.colors.muted}>
                    {t('common:account.email')}
                  </Text>
                  <Text>{me.email}</Text>
                </Group>
              </>
            )}

            {me.phone && (
              <>
                <Divider color={tokens.colors.border} />
                <Group justify="space-between" wrap="wrap" gap="xs">
                  <Text size="sm" c={tokens.colors.muted}>
                    {t('common:account.phone')}
                  </Text>
                  <Text>{me.phone}</Text>
                </Group>
              </>
            )}

            <Divider color={tokens.colors.border} />

            <Group justify="space-between" wrap="wrap" gap="xs">
              <Text size="sm" c={tokens.colors.muted}>
                {t('common:account.roles')}
              </Text>
              <Group gap="xs" wrap="wrap">
                {me.roles.map((role) => (
                  <Badge key={role} variant="light" radius="xl">
                    {t(`common:account.roleLabels.${role}`, { defaultValue: role })}
                  </Badge>
                ))}
              </Group>
            </Group>

            <Divider color={tokens.colors.border} />

            <Group justify="space-between" wrap="wrap" gap="xs">
              <Text size="sm" c={tokens.colors.muted}>
                {t('common:account.stations')}
              </Text>
              <Text>{stationSummary}</Text>
            </Group>

            <Divider color={tokens.colors.border} />

            <Group justify="flex-end">
              <Button
                variant="outline"
                color="red"
                loading={signingOut}
                leftSection={<IconLogout size={16} />}
                styles={{
                  root: {
                    minHeight: tokens.spacing['touch-target'],
                  },
                }}
                onClick={handleSignOut}
              >
                {t('common:account.signOut')}
              </Button>
            </Group>
          </Stack>
        </Card>
      </Stack>
    );
  }

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setProfileSaved(false);

    const trimmedName = fullName.trim();
    if (!trimmedName) {
      setProfileError({ kind: 'fullNameRequired' });
      return;
    }

    const trimmedEmail = email.trim();
    const trimmedPhone = phone.trim();
    const payload: UpdateMeInput = {
      full_name: trimmedName,
      email: trimmedEmail.length === 0 ? null : trimmedEmail,
      phone: trimmedPhone.length === 0 ? null : trimmedPhone,
      locale,
    };

    const capturedScopeSeq = scopeSeqRef.current;
    setProfileError(null);

    try {
      const updated = await updateMeMutation.mutateAsync(payload);
      if (scopeSeqRef.current !== capturedScopeSeq) {
        return;
      }
      replaceSession(updated);
      setProfileSaved(true);
    } catch (err: unknown) {
      if (scopeSeqRef.current !== capturedScopeSeq) {
        return;
      }
      setProfileError({ kind: 'api', error: err });
    }
  };

  const fieldErrors =
    profileError?.kind === 'api' ? extractFieldErrors(t, profileError.error) : {};
  const profileAlertMessage =
    profileError === null || profileError.kind === 'fullNameRequired'
      ? null
      : translateApiError(t, profileError.error);

  const isSavingProfile = updateMeMutation.isPending;

  return (
    <Stack gap="lg">
      <Title order={1}>{t('common:account.title')}</Title>

      <Card bg={tokens.colors.surface} withBorder style={{ borderColor: tokens.colors.border }}>
        <Stack gap="md">
          <Title order={2}>{t('common:account.profileSection')}</Title>

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.username')}
            </Text>
            <Text ff="monospace">{me.username}</Text>
          </Group>

          <Divider color={tokens.colors.border} />

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.roles')}
            </Text>
            <Group gap="xs" wrap="wrap">
              {me.roles.map((role) => (
                <Badge key={role} variant="light" radius="xl">
                  {t(`common:account.roleLabels.${role}`, { defaultValue: role })}
                </Badge>
              ))}
            </Group>
          </Group>

          <Divider color={tokens.colors.border} />

          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm" c={tokens.colors.muted}>
              {t('common:account.stations')}
            </Text>
            <Text>{stationSummary}</Text>
          </Group>

          <Divider color={tokens.colors.border} />

          {profileSaved && (
            <Alert
              role="status"
              styles={{
                root: {
                  backgroundColor: tokens.colors['success-soft'],
                  color: tokens.colors.success,
                },
                message: {
                  color: tokens.colors.success,
                },
              }}
            >
              {t('common:account.profileSaved')}
            </Alert>
          )}

          {profileAlertMessage && (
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
              {profileAlertMessage}
            </Alert>
          )}

          <form
            onSubmit={(e) => {
              void handleSaveProfile(e);
            }}
          >
            <Stack gap="md">
              <TextInput
                label={t('common:account.fullName')}
                placeholder={t('common:account.fullNamePlaceholder')}
                value={fullName}
                onChange={(e) => setFullName(e.currentTarget.value)}
                disabled={isSavingProfile}
                error={
                  profileError?.kind === 'fullNameRequired'
                    ? t('common:account.fullNameRequired')
                    : fieldErrors['full_name']
                }
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
              />

              <TextInput
                label={t('common:account.email')}
                placeholder={t('common:account.emailPlaceholder')}
                value={email}
                onChange={(e) => setEmail(e.currentTarget.value)}
                disabled={isSavingProfile}
                error={fieldErrors['email']}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
              />

              <TextInput
                label={t('common:account.phone')}
                placeholder={t('common:account.phonePlaceholder')}
                value={phone}
                onChange={(e) => setPhone(e.currentTarget.value)}
                disabled={isSavingProfile}
                error={fieldErrors['phone']}
                classNames={{ input: 'vpm-touch-input' }}
                styles={{
                  input: {
                    fontSize: tokens.typography['body-lg'].fontSize,
                  },
                }}
              />

              <Stack gap="xs">
                <Text size="sm" fw={tokens.typography['label-md'].fontWeight}>
                  {t('common:account.language')}
                </Text>
                <BoxInline>
                  <LanguagePicker value={locale} onChange={setLocale} />
                </BoxInline>
              </Stack>

              <Group justify="flex-end">
                <Button
                  type="submit"
                  loading={isSavingProfile}
                  disabled={isSavingProfile}
                  styles={{
                    root: {
                      minHeight: tokens.spacing['touch-target'],
                    },
                  }}
                >
                  {isSavingProfile
                    ? t('common:account.savingProfile')
                    : t('common:account.saveProfile')}
                </Button>
              </Group>
            </Stack>
          </form>
        </Stack>
      </Card>

      <Card bg={tokens.colors.surface} withBorder style={{ borderColor: tokens.colors.border }}>
        <PasswordForm />
      </Card>

      <Group justify="flex-end">
        <Button
          variant="outline"
          color="red"
          loading={signingOut}
          leftSection={<IconLogout size={16} />}
          styles={{
            root: {
              minHeight: tokens.spacing['touch-target'],
            },
          }}
          onClick={handleSignOut}
        >
          {t('common:account.signOut')}
        </Button>
      </Group>
    </Stack>
  );
}

function BoxInline({ children }: { children: React.ReactNode }) {
  return <div style={{ display: 'inline-flex', maxWidth: '100%' }}>{children}</div>;
}
