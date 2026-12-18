import { SegmentedControl } from '@mantine/core';
import { USER_LOCALES, type UserLocale } from '@vpm/shared';
import { useTranslation } from 'react-i18next';
import { tokens } from '../theme/tokens.gen';

const LOCALE_STORAGE_KEY = 'vpm.locale';

export interface LanguagePickerProps {
  value?: UserLocale;
  onChange?: (locale: UserLocale) => void;
}

function isUserLocale(value: string): value is UserLocale {
  return (USER_LOCALES as readonly string[]).includes(value);
}

function normalizeLocale(lng: string | undefined): UserLocale {
  if (!lng) {
    return 'vi';
  }
  const base = lng.split('-')[0]?.toLowerCase() ?? 'vi';
  return isUserLocale(base) ? base : 'vi';
}

function saveSessionLocale(locale: UserLocale): void {
  try {
    if (typeof globalThis.sessionStorage !== 'undefined') {
      globalThis.sessionStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // Ignore storage quota or security errors
  }
}

export function LanguagePicker({ value, onChange }: LanguagePickerProps) {
  const { t, i18n } = useTranslation('auth');
  const currentValue: UserLocale =
    onChange !== undefined && value !== undefined ? value : normalizeLocale(i18n.language);

  const handleChange = (next: string) => {
    if (!isUserLocale(next)) {
      return;
    }
    if (onChange) {
      onChange(next);
      return;
    }
    saveSessionLocale(next);
    void i18n.changeLanguage(next);
  };

  return (
    <SegmentedControl
      data-testid="language-picker"
      aria-label={t('language.label')}
      value={currentValue}
      onChange={handleChange}
      radius="md"
      data={[
        { value: 'vi', label: t('language.vi') },
        { value: 'en', label: t('language.en') },
      ]}
      styles={{
        root: {
          minHeight: tokens.spacing['touch-target'],
        },
        label: {
          minHeight: tokens.spacing['touch-target'],
          minWidth: tokens.spacing['touch-target'],
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        },
      }}
    />
  );
}
