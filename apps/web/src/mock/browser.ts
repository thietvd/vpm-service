import { setupWorker } from 'msw/browser';
import { HttpNetworkFrame } from 'msw/experimental';
import i18next from '../i18n';
import { handlers } from './handlers';
import demoEn from './ui/en.json';
import demoVi from './ui/vi.json';

export const worker = setupWorker(...handlers);

export async function startMockWorker(): Promise<void> {
  if (!i18next.hasResourceBundle('vi', 'demo')) {
    i18next.addResourceBundle('vi', 'demo', demoVi, true, true);
  }
  if (!i18next.hasResourceBundle('en', 'demo')) {
    i18next.addResourceBundle('en', 'demo', demoEn, true, true);
  }
  await worker.start({
    serviceWorker: {
      url: '/mockServiceWorker.js',
    },
    quiet: true,
    onUnhandledFrame({ frame, defaults }) {
      if (frame instanceof HttpNetworkFrame) {
        const url = new URL(frame.data.request.url);
        if (url.pathname.startsWith('/api/v1/')) {
          defaults.error();
          return;
        }
      }
    },
  });
}
