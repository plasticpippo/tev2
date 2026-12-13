// Import polyfills first for old browser compatibility
import './polyfills';

import React, { useState, useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import { i18nReady } from './src/i18n';

const LoadingFallback = () => (
  <div className="flex items-center justify-center min-h-screen bg-slate-900">
    <div className="text-center">
      <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-500 mx-auto"></div>
      <p className="mt-4 text-slate-400">Loading...</p>
    </div>
  </div>
);

const I18nLoader = ({ children }: { children: React.ReactNode }) => {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    i18nReady.then(() => setIsReady(true)).catch(() => setIsReady(true));
  }, []);

  if (!isReady) {
    return <LoadingFallback />;
  }

  return <>{children}</>;
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nLoader>
      <App />
    </I18nLoader>
  </React.StrictMode>,
);

// Offline app shell (contract §4): register /sw.js unless the kill switch is
// set. `?sw=off` skips registration AND unregisters any active SW, so a
// rollback redeploy takes effect without a new SW version.
if ('serviceWorker' in navigator) {
  if (window.location.search.indexOf('sw=off') !== -1) {
    navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => { void r.unregister(); }));
  } else {
    window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js'); });
  }
}