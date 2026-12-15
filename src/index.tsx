import { installClientErrorReporter } from './utils/errorReporter';
import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';
import App from './App';

installClientErrorReporter();

// Bill reminders (Phase 4): the service worker only handles push events —
// no caching — so registering it in every environment is harmless.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      if (import.meta.env.DEV) console.warn('SW registration failed', err);
    });
  });
}

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
