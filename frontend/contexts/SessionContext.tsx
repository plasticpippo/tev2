import React, { createContext, useContext, useEffect, useState } from 'react';
import type { User } from '../../shared/types';
import * as api from '../services/apiService';
import { clearAllSubscribers } from '../services/apiBase';
import { loadPersistedState, updatePersistedState, onCrossTabLogout } from '../utils/persistState';
import { wipeOfflineCatalogOnly } from '../utils/offlineStore';

interface SessionContextType {
  currentUser: User | null;
  setCurrentUser: React.Dispatch<React.SetStateAction<User | null>>;
  assignedTillId: number | null;
  setAssignedTillId: React.Dispatch<React.SetStateAction<number | null>>;
  isAdminPanelOpen: boolean;
  setIsAdminPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;
  handleLogin: (user: User) => void;
  handleLogout: () => void;
  handleTillSelect: (tillId: number) => void;
 handleAssignDevice: (tillId: number) => void;
}

const SessionContext = createContext<SessionContextType | undefined>(undefined);

// Silently drop an admin-route hash ("#/...") when leaving the admin panel, so a
// reload afterwards boots into the POS instead of re-opening the admin panel.
// replaceState fires no hashchange/popstate, so the unmounting HashRouter ignores it.
const clearAdminHash = () => {
  if (window.location.hash.startsWith('#/')) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
};

interface SessionProviderProps {
  children: React.ReactNode;
}

export const SessionProvider: React.FC<SessionProviderProps> = ({ children }) => {
  // Restore user session from the persisted-state envelope on initial load
  // (validated; falls back to fresh state on corrupt data)
  const [currentUser, setCurrentUser] = useState<User | null>(() => loadPersistedState().currentUser);
  const [assignedTillId, setAssignedTillId] = useState<number | null>(() => loadPersistedState().assignedTillId);
  // Deep links: when the URL hash targets an admin route ("#/..."), boot straight
  // into the admin panel; the hash is only consumed once the HashRouter mounts.
  const [isAdminPanelOpen, setIsAdminPanelOpen] = useState(
    () => currentUser?.role === 'Admin' && window.location.hash.startsWith('#/')
  );

  const handleLogin = async (user: User) => {
    setCurrentUser(user);
    // User is already stored in localStorage by the login API function
  };

  const handleLogout = async () => {
    // Capture the tenant before auth is wiped — the catalog snapshot wipe
    // (audit 055) is keyed by slug. Pending offline sales are KEPT: they
    // replay after the next login; deleting them would drop real money.
    const slugForWipe = loadPersistedState().tenantSlug;
    // Always clear localStorage and reset state, regardless of API call success
    // This ensures robust logout even if CSRF token is missing/expired
    try {
      if (currentUser) {
        const result = await api.updateOrderSessionStatus('logout');
        if (!result) {
          console.warn('Order session logout status update failed or user not authenticated');
        }
      }
    } catch (error) {
      // Log the error but continue with logout - CSRF token might be missing/expired
      console.warn('Failed to update order session status on logout (this is expected if session expired):', error);
    } finally {
      // Always clear all subscribers and reset state
      clearAllSubscribers();
      setCurrentUser(null);
      // Clear stored user from localStorage using API service
      await api.logout();
      void wipeOfflineCatalogOnly(slugForWipe).catch(() => { /* best-effort */ });
      clearAdminHash();
      setIsAdminPanelOpen(false);
    }
  };

  // Cross-tab logout: another tab wiping the envelope must reset THIS tab's
  // session instead of letting it fail request-by-request (audit 055).
  useEffect(() => onCrossTabLogout(() => {
    setCurrentUser(null);
    setAssignedTillId(null);
    setIsAdminPanelOpen(false);
  }), []);

  const handleTillSelect = (tillId: number) => {
    updatePersistedState({ assignedTillId: tillId });
    setAssignedTillId(tillId);
    // Fresh logins land in the POS, not the Admin Panel — the panel stays one
    // click away via the header gear dropdown. Persisted admin-route restore
    // ("#/..." boot) is handled separately in the isAdminPanelOpen initializer.
  };

  const handleAssignDevice = (tillId: number) => {
    updatePersistedState({ assignedTillId: tillId });
    setAssignedTillId(tillId);
    // Log the user out and return to the login screen to reflect the change,
    // avoiding a full page reload which can cause a blank screen flicker.
    setCurrentUser(null);
    // Clear stored user from localStorage using API service. Surface (rather
    // than silently drop) a failure — SessionProvider renders above
    // ToastProvider, so the console is the only channel available here.
    api.logout().catch((error) => {
      console.warn('Failed to clear stored user on device reassignment:', error);
    });
    clearAdminHash();
    setIsAdminPanelOpen(false);
 };

  const value: SessionContextType = {
    currentUser,
    setCurrentUser,
    assignedTillId,
    setAssignedTillId,
    isAdminPanelOpen,
    setIsAdminPanelOpen,
    handleLogin,
    handleLogout,
    handleTillSelect,
    handleAssignDevice
  };

  return (
    <SessionContext.Provider value={value}>
      {children}
    </SessionContext.Provider>
  );
};

export const useSessionContext = () => {
  const context = useContext(SessionContext);
  if (context === undefined) {
    throw new Error('useSessionContext must be used within a SessionProvider');
  }
  return context;
};