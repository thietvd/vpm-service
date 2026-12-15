import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './theme/touch.css';
import { MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router';
import './i18n';
import { queryClient } from './queries/query-client';
import { router } from './router';
import { vpmCssVariablesResolver, vpmTheme } from './theme/theme';

export function App() {
  return (
    <MantineProvider
      theme={vpmTheme}
      cssVariablesResolver={vpmCssVariablesResolver}
      forceColorScheme="light"
    >
      <Notifications position="top-right" />
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </MantineProvider>
  );
}
