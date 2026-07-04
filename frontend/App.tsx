import React from 'react';
import { AppProvider } from './contexts/AppProvider';
import { VirtualKeyboardProvider } from './components/VirtualKeyboardContext';
import { LoginScreen } from './components/LoginScreen';
import { MainPOSInterface } from './components/MainPOSInterface';
import { useAppContext } from './contexts/AppContext';
import ToastContainer from './components/ToastContainer';
import ErrorBoundary from './components/ErrorBoundary';
import VirtualKeyboardToggle from './components/VirtualKeyboardToggle';
import { VirtualKeyboard } from './components/VirtualKeyboard';
import './src/index.css';

const AppContent: React.FC = () => {
  const { currentUser, assignedTillId, currentTillName, handleLogin } = useAppContext();

  if (!currentUser) {
    return <LoginScreen onLogin={handleLogin} assignedTillId={assignedTillId} currentTillName={currentTillName} />;
  }

  return <MainPOSInterface />;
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