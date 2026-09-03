import React, { createContext, useContext, useState } from 'react';
import type { User } from '../../shared/types';
import * as api from '../services/apiService';
import { clearAllSubscribers } from '../services/apiBase';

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
  // Restore user session from localStorage on initial load
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const savedUser = localStorage.getItem('currentUser');
    if (savedUser) {
      try {
        return JSON.parse(savedUser);
      } catch (_e) {
        return null;
      }
    }
    return null;
  });
  const [assignedTillId, setAssignedTillId] = useState<number | null>(() => {
    const savedTill = localStorage.getItem('assignedTillId');
    return savedTill ? parseInt(savedTill, 10) : null;
  });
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
      clearAdminHash();
      setIsAdminPanelOpen(false);
    }
  };

  const handleTillSelect = (tillId: number) => {
    localStorage.setItem('assignedTillId', String(tillId));
    setAssignedTillId(tillId);
    // If the user is an admin, the data is already loaded, so we don't need to show loading.
    if (currentUser?.role === 'Admin') {
      setIsAdminPanelOpen(true);
    } else {
      // This case is for future use; currently, only admins can select a till.
    }
  };

  const handleAssignDevice = (tillId: number) => {
    localStorage.setItem('assignedTillId', String(tillId));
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