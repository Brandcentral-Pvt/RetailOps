import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { App as AntApp, ConfigProvider } from 'antd';
import { AuthProvider, useAuth } from '/src/contexts/AuthContext.jsx';
import { HeaderProvider } from '/src/contexts/HeaderContext.jsx';
import { SocketProvider } from '/src/contexts/SocketContext.jsx';
import { ToastProvider } from '/src/contexts/ToastContext.jsx';
import SellersPage from '/src/pages/SellersPage.jsx';
import retailOpsTheme from '/src/theme/antdTheme';
import '/src/index.css';
import '/src/styles/global-overrides.css';
import '/src/App.css';

function AuthenticatedSellers() {
  const { loading, user } = useAuth();
  if (loading) return <p>Restoring test session...</p>;
  if (!user) return <p>Authentication required.</p>;
  return <SellersPage />;
}

// Render the real page and its providers. Only HTTP and socket transport are
// controlled by the browser test; no seller component is replaced by a stub.
createRoot(document.getElementById('root')).render(
  <MemoryRouter>
    <ConfigProvider theme={retailOpsTheme}>
      <AntApp>
        <AuthProvider>
          <SocketProvider>
            <ToastProvider>
              <HeaderProvider>
                <main><AuthenticatedSellers /></main>
              </HeaderProvider>
            </ToastProvider>
          </SocketProvider>
        </AuthProvider>
      </AntApp>
    </ConfigProvider>
  </MemoryRouter>
);
