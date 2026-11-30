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

// Exercise the real workspace inside a constrained application shell. HTTP
// and socket transports are mocked by Playwright, not the seller components.
createRoot(document.getElementById('root')).render(
  <MemoryRouter initialEntries={['/sellers']}>
    <ConfigProvider theme={retailOpsTheme}>
      <AntApp>
        <AuthProvider>
          <SocketProvider>
            <ToastProvider>
              <HeaderProvider>
                <style>{`
                  body { margin: 0; }
                  .seller-test-shell { display: flex; width: 100%; min-height: 100vh; }
                  .seller-test-sidebar { width: 220px; flex: 0 0 220px; padding: 24px 16px; box-sizing: border-box; border-right: 1px solid #e2e8f0; background: #fff; }
                  .seller-test-sidebar strong { color: #172033; }
                  .seller-test-main { flex: 1 1 0; min-width: 0; }
                  .seller-test-header { height: 60px; padding: 0 24px; display: flex; align-items: center; border-bottom: 1px solid #e2e8f0; background: #fff; color: #64748b; }
                  @media (max-width: 1100px) { .seller-test-sidebar { width: 72px; flex-basis: 72px; padding: 24px 8px; } .seller-test-sidebar span { display: none; } }
                  @media (max-width: 600px) { .seller-test-sidebar { display: none; } .seller-test-header { height: 52px; padding: 0 16px; } }
                `}</style>
                <div className="seller-test-shell">
                  <aside aria-label="Test application sidebar" className="seller-test-sidebar"><strong>R<span>etailOps</span></strong></aside>
                  <main className="seller-test-main" data-testid="seller-shell-content">
                    <header className="seller-test-header">RetailOps / Sellers</header>
                    <AuthenticatedSellers />
                  </main>
                </div>
              </HeaderProvider>
            </ToastProvider>
          </SocketProvider>
        </AuthProvider>
      </AntApp>
    </ConfigProvider>
  </MemoryRouter>
);
