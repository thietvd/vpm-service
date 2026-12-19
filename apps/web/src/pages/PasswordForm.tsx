import { Alert, Button, Group, PasswordInput, Stack, Text, Title } from '@mantine/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { extractFieldErrors, translateApiError } from '../i18n/api-error';
import { useSession } from '../session/useSession';
import { tokens } from '../theme/tokens.gen';

export interface PasswordFormProps {
  forced?: boolean;
}

type PasswordFormError =
  | { kind: 'required' }
  | { kind: 'mismatch' }
  | { kind: 'api'; error: unknown }
  | { kind: 'refresh'; error: unknown }
  | null;

export function PasswordForm({ forced = false }: PasswordFormProps) {
  const { t } = useTranslation(['auth', 'common', 'errors']);
  const { changeUserPassword, refreshSession, scopeSeq, getScopeGeneration } = useSession();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pendingRefresh, setPendingRefresh] = useState(false);
  const [retryingRefresh, setRetryingRefresh] = useState(false);
  const [formError, setFormError] = useState<PasswordFormError>(null);
  const [succeeded, setSucceeded] = useState(false);

  const scopeSeqRef = useRef(scopeSeq);
  const mountedRef = useRef(true);

  useEffect(() => {
    scopeSeqRef.current = scopeSeq;
  }, [scopeSeq]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Never re-POST /auth/password while waiting for post-204 GET /me verification
    if (submitting || retryingRefresh || pendingRefresh) {
      return;
    }
    setSucceeded(false);

    if (!currentPassword || !newPassword || !confirmPassword) {
      setFormError({ kind: 'required' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFormError({ kind: 'mismatch' });
      return;
    }

    const capturedScopeSeq = scopeSeqRef.current;
    const capturedScopeGen = getScopeGeneration();
    setSubmitting(true);
    setFormError(null);

    try {
      const result = await changeUserPassword(
        {
          current_password: currentPassword,
          new_password: newPassword,
        },
        {
          onPasswordUpdated: () => {
            if (mountedRef.current) {
              // Clear password fields from local memory and lock form immediately after 204
              setCurrentPassword('');
              setNewPassword('');
              setConfirmPassword('');
              setPendingRefresh(true);
            }
          },
        },
      );

      if (!mountedRef.current) {
        return;
      }

      if (result.status === 'succeeded') {
        setPendingRefresh(false);
        setFormError(null);
        setSucceeded(true);
      } else if (result.status === 'refresh_failed') {
        setPendingRefresh(true);
        setFormError({ kind: 'refresh', error: result.error });
      } else {
        setPendingRefresh(false);
      }
    } catch (err: unknown) {
      if (
        mountedRef.current &&
        scopeSeqRef.current === capturedScopeSeq &&
        getScopeGeneration() === capturedScopeGen
      ) {
        setFormError({ kind: 'api', error: err });
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleRetryRefresh = async () => {
    const capturedScopeSeq = scopeSeqRef.current;
    const capturedScopeGen = getScopeGeneration();
    setRetryingRefresh(true);
    try {
      const updated = await refreshSession();
      if (
        !mountedRef.current ||
        scopeSeqRef.current !== capturedScopeSeq ||
        getScopeGeneration() !== capturedScopeGen
      ) {
        return;
      }
      if (updated) {
        setPendingRefresh(false);
        setFormError(null);
        setSucceeded(true);
      } else {
        setFormError({ kind: 'refresh', error: null });
      }
    } catch (err: unknown) {
      if (
        !mountedRef.current ||
        scopeSeqRef.current !== capturedScopeSeq ||
        getScopeGeneration() !== capturedScopeGen
      ) {
        return;
      }
      setFormError({ kind: 'refresh', error: err });
    } finally {
      if (mountedRef.current) {
        setRetryingRefresh(false);
      }
    }
  };

  const fieldErrors = formError?.kind === 'api' ? extractFieldErrors(t, formError.error) : {};

  const confirmError =
    formError?.kind === 'mismatch' ? t('auth:password.confirmMismatch') : undefined;

  const alertMessage =
    formError === null || formError.kind === 'mismatch'
      ? null
      : formError.kind === 'required'
        ? t('auth:password.requiredFields')
        : formError.kind === 'refresh'
          ? t('auth:password.refreshFailed')
          : translateApiError(t, formError.error);

  const busy = submitting || retryingRefresh || pendingRefresh;

  const passwordInputStyles = {
    input: {
      fontSize: tokens.typography['body-lg'].fontSize,
    },
    innerInput: {
      fontSize: tokens.typography['body-lg'].fontSize,
    },
  };

  return (
    <Stack gap="md">
      {!forced && <Title order={2}>{t('auth:password.sectionTitle')}</Title>}

      {forced && (
        <Alert
          role="note"
          color="orange"
          styles={{
            root: {
              backgroundColor: tokens.colors['warning-soft'],
              color: tokens.colors.warning,
            },
            message: {
              color: tokens.colors.text,
            },
          }}
        >
          <Text size="sm">{t('auth:password.forcedNotice')}</Text>
        </Alert>
      )}

      {succeeded && !forced && (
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
          {t('auth:password.success')}
        </Alert>
      )}

      {alertMessage && (
        <Alert
          role="alert"
          data-testid="password-error-alert"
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
          <Group justify="space-between" align="center" wrap="wrap" gap="sm">
            <Text size="sm" c={tokens.colors.danger}>
              {alertMessage}
            </Text>
            {formError?.kind === 'refresh' && (
              <Button
                size="xs"
                variant="outline"
                color="red"
                loading={retryingRefresh}
                className="vpm-touch-control"
                onClick={() => {
                  void handleRetryRefresh();
                }}
              >
                {t('common:retry')}
              </Button>
            )}
          </Group>
        </Alert>
      )}

      <form
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
      >
        <Stack gap="md">
          <PasswordInput
            label={t('auth:password.currentLabel')}
            placeholder={t('auth:password.currentPlaceholder')}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.currentTarget.value)}
            autoComplete="current-password"
            disabled={busy}
            error={fieldErrors['current_password']}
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
            styles={passwordInputStyles}
          />

          <PasswordInput
            label={t('auth:password.newLabel')}
            placeholder={t('auth:password.newPlaceholder')}
            value={newPassword}
            onChange={(e) => setNewPassword(e.currentTarget.value)}
            autoComplete="new-password"
            disabled={busy}
            error={fieldErrors['new_password']}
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
            styles={passwordInputStyles}
          />

          <PasswordInput
            label={t('auth:password.confirmLabel')}
            placeholder={t('auth:password.confirmPlaceholder')}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.currentTarget.value)}
            autoComplete="new-password"
            disabled={busy}
            error={confirmError}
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
            styles={passwordInputStyles}
          />

          <Group justify="flex-end">
            <Button
              type="submit"
              loading={submitting}
              disabled={busy}
              styles={{
                root: {
                  minHeight: tokens.spacing['touch-target'],
                },
              }}
            >
              {submitting ? t('auth:password.submitting') : t('auth:password.submit')}
            </Button>
          </Group>
        </Stack>
      </form>
    </Stack>
  );
}
