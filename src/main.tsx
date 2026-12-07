import React from 'react';
import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import 'leaflet/dist/leaflet.css';
import App from './App.tsx';
import './index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends React.Component<
  {children: React.ReactNode},
  ErrorBoundaryState
> {
  constructor(props: {children: React.ReactNode}) {
    super(props);
    this.state = {hasError: false, message: ''};
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error',
    };
  }

  componentDidCatch(error: Error) {
    console.error('Wayfinder UI recovery boundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-[100dvh] w-full flex-col items-center justify-center bg-slate-50 p-6 text-center">
          <div className="max-w-sm rounded-2xl border border-slate-200 bg-white p-6 shadow-lg">
            <h1 className="font-display text-lg font-bold text-slate-900">
              Map screen needs a quick refresh
            </h1>
            <p className="mt-2 text-xs text-slate-600">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 min-h-[44px] w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-indigo-700 transition"
            >
              Reload Map
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

if (import.meta.env.PROD) {
  registerSW({
    immediate: true,
  });
} else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  // Ensure stale dev Workbox SW never serves mismatched cached modules, while keeping lightweight nav-notify-sw.js
  void navigator.serviceWorker.getRegistrations().then(async (regs) => {
    let hadDevSw = false;
    let hasNotifySw = false;
    for (const reg of regs) {
      const url = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
      if (url.includes('nav-notify-sw.js')) {
        hasNotifySw = true;
        continue;
      }
      if (url.includes('dev-sw.js')) {
        hadDevSw = true;
      }
      await reg.unregister();
    }
    if (hadDevSw && 'caches' in window) {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.includes('workbox')).map((n) => caches.delete(n))
      );
      window.location.reload();
      return;
    }
    if (!hasNotifySw) {
      void navigator.serviceWorker.register('/nav-notify-sw.js', {scope: '/'}).catch(() => {});
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
