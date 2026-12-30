// Import polyfills first for old browser compatibility
import '../../polyfills';

import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import I18nBootstrap from '../i18n/I18nBootstrap';
import { ToastProvider } from '../../contexts/ToastContext';
import ToastContainer from '../../components/ToastContainer';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nBootstrap>
      <ToastProvider>
        <App />
        <ToastContainer />
      </ToastProvider>
    </I18nBootstrap>
  </React.StrictMode>,
);
