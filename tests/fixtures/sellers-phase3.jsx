import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '/src/components/ui/tooltip';
import 'rsuite/dist/rsuite-no-reset.min.css';
import '/src/styles/rsuite-overrides.css';
import '/src/styles/tokens.css';
import '/src/index.css';
import '/src/styles/global-overrides.css';
import App from '/src/App.jsx';

// Mount the production app, including its actual AppLayout, Sidebar,
// GlobalHeader and scrolling ancestors. Keep global CSS in main.jsx order.
// Playwright replaces only HTTP/socket transports and session setup.
const queryClient = new QueryClient();

createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={['/sellers']}>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <App />
      </TooltipProvider>
    </QueryClientProvider>
  </MemoryRouter>
);
