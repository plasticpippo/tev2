import React, { useEffect } from 'react';
import { AppProvider } from './contexts/AppProvider';
import { VirtualKeyboardProvider } from './components/VirtualKeyboardContext';
import { LoginScreen } from './components/LoginScreen';
import { MainPOSInterface } from './components/MainPOSInterface';
import { useAppContext } from './contexts/AppContext';
import { useToast } from './contexts/ToastContext';
import ToastContainer from './components/ToastContainer';
import ErrorBoundary from './components/ErrorBoundary';
import VirtualKeyboardToggle from './components/VirtualKeyboardToggle';
import { VirtualKeyboard } from './components/VirtualKeyboard';
import { OfflineBanner } from './components/OfflineBanner';
import { setOfflinePumpNotifier, startOfflinePump } from './utils/offlinePump';
import './src/index.css';

// Wire the offline replay pump to the toast system and start its triggers
// (online event / focus / 60s timer — internal guards make this idempotent).
const OfflinePumpStarter: React.FC = () => {
  const { addToast } = useToast();
  useEffect(() => {
    setOfflinePumpNotifier(addToast);
    startOfflinePump();
  }, [addToast]);
  return null;
};

const AppContent: React.FC = () => {
  const { currentUser, assignedTillId, currentTillName, handleLogin } = useAppContext();

  if (!currentUser) {
    return <LoginScreen onLogin={handleLogin} assignedTillId={assignedTillId} currentTillName={currentTillName} />;
  }

  return (
    <>
      <OfflinePumpStarter />
      <OfflineBanner />
      <MainPOSInterface />
    </>
  );
};

function App() {
  return (
    <ErrorBoundary>
      <VirtualKeyboardProvider>
        <AppProvider>
          <AppContent />
          <ToastContainer />
        </AppProvider>
        <VirtualKeyboardToggle />
        <VirtualKeyboard />
      </VirtualKeyboardProvider>
    </ErrorBoundary>
  );
}

export default App;