// First: a module that creates a schema makes zod try `new Function`.
import './zod-config';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

async function bootstrap(): Promise<void> {
  if (import.meta.env.VITE_MOCK_API === '1') {
    const { startMockWorker } = await import('./mock/browser');
    await startMockWorker();
  }

  const rootEl = document.getElementById('root');
  if (!rootEl) {
    throw new Error('Root element #root not found');
  }

  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void bootstrap();
