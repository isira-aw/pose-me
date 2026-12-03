import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import './index.css';
import { ConfirmHost, Toaster } from './components/ui';
import { PosApp } from './pos/PosApp';
import { CustomerDisplay } from './pos/CustomerDisplay';
import { AdminApp } from './admin/AdminApp';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 15_000 } } });

// Hash routing works the same from the server and from a file inside the
// desktop app, so one build serves both.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={qc}>
      <HashRouter>
        <Routes>
          <Route path="/pos" element={<PosApp />} />
          <Route path="/display" element={<CustomerDisplay />} />
          <Route path="/admin/*" element={<AdminApp />} />
          <Route path="*" element={<Navigate to={localStorage.getItem('pos.session')?.includes('"terminalToken":"') ? '/pos' : '/admin'} replace />} />
        </Routes>
      </HashRouter>
      <Toaster />
      <ConfirmHost />
    </QueryClientProvider>
  </React.StrictMode>,
);
