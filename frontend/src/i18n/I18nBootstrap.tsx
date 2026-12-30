import React, { useEffect, useState } from 'react';
import { i18nReady } from './index';

// Shared bootstrap gate for BOTH entries (POS index.tsx + platform console
// main.tsx): renders a full-screen spinner until i18next has loaded its
// resources, then mounts the app. Keep the SW-registration/offline-pump
// wiring in the POS entry only — that asymmetry is intentional.
const I18nBootstrap = ({ children }: { children: React.ReactNode }) => {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    i18nReady.then(() => setIsReady(true)).catch(() => setIsReady(true));
  }, []);

  if (!isReady) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-slate-900">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-amber-500 mx-auto"></div>
          <p className="mt-4 text-slate-400">Loading...</p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

export default I18nBootstrap;
