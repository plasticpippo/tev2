// Import polyfills first for old browser compatibility
import './polyfills';

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.tsx';
import I18nBootstrap from './src/i18n/I18nBootstrap';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nBootstrap>
      <App />
    </I18nBootstrap>
  </React.StrictMode>,
);

// Offline app shell (contract §4): register /sw.js unless the kill switch is
// set. `?sw=off` skips registration AND unregisters any active SW, so a
// rollback redeploy takes effect without a new SW version. POS entry only —
// the platform console has no offline shell.
if ('serviceWorker' in navigator) {
  if (window.location.search.indexOf('sw=off') !== -1) {
    navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => { void r.unregister(); }));
  } else {
    window.addEventListener('load', () => { void navigator.serviceWorker.register('/sw.js'); });
  }
}
