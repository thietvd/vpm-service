import i18next from 'i18next';
import { initReactI18next } from 'react-i18next';

const viModules = import.meta.glob<{ default: Record<string, unknown> }>('./vi/*.json', {
  eager: true,
});

const viResources: Record<string, Record<string, unknown>> = {};

for (const [filePath, mod] of Object.entries(viModules)) {
  const match = /\/([^/]+)\.json$/.exec(filePath);
  const ns = match?.[1];
  if (ns) {
    viResources[ns] = mod.default;
  }
}

if (!i18next.isInitialized) {
  void i18next.use(initReactI18next).init({
    resources: {
      vi: viResources,
    },
    lng: 'vi',
    fallbackLng: 'vi',
    defaultNS: 'common',
    ns: Object.keys(viResources),
    interpolation: {
      escapeValue: false,
    },
  });
}

export default i18next;
