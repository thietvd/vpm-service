import { USER_LOCALES, type UserLocale } from '@vpm/shared';
import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

const LOCALE_STORAGE_KEY = 'vpm.locale';

const viModules = import.meta.glob<{ default: Record<string, unknown> }>('./vi/*.json', {
  eager: true,
});

const enModules = import.meta.glob<{ default: Record<string, unknown> }>('./en/*.json', {
  eager: true,
});

function collectResources(
  modules: Record<string, { default: Record<string, unknown> }>,
): Record<string, Record<string, unknown>> {
  const resources: Record<string, Record<string, unknown>> = {};
  for (const [filePath, mod] of Object.entries(modules)) {
    const match = /\/([^/]+)\.json$/.exec(filePath);
    const ns = match?.[1];
    if (ns) {
      resources[ns] = mod.default;
    }
  }
  return resources;
}

function readInitialLocale(): UserLocale {
  try {
    if (typeof globalThis.sessionStorage !== 'undefined') {
      const saved = globalThis.sessionStorage.getItem(LOCALE_STORAGE_KEY);
      if (saved && (USER_LOCALES as readonly string[]).includes(saved)) {
        return saved as UserLocale;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return 'vi';
}

function syncDocumentLang(lng: string): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = lng;
  }
}

const viResources = collectResources(viModules);
const enResources = collectResources(enModules);

if (!i18next.isInitialized) {
  const initialLocale = readInitialLocale();
  void i18next.use(initReactI18next).init({
    resources: {
      vi: viResources,
      en: enResources,
    },
    lng: initialLocale,
    fallbackLng: 'vi',
    defaultNS: 'common',
    ns: Object.keys(viResources),
    interpolation: {
      escapeValue: false,
    },
  });
  syncDocumentLang(initialLocale);
  i18next.on('languageChanged', syncDocumentLang);
}

export default i18next;
