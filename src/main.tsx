import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import {ambience} from './audio/harmony';
import {synthEngine} from './audio/synthEngine';
import './index.css';

// Service workers are unavailable inside sandboxed frames (e.g. embedded previews).
let embedded = true;
try {
  embedded = window.self !== window.top;
} catch {
  embedded = true;
}
// The Android app (Capacitor) serves files locally, so it needs no service worker.
const isNativeApp = Boolean((window as unknown as {Capacitor?: {isNativePlatform?: () => boolean}}).Capacitor?.isNativePlatform?.());
if (!embedded && !isNativeApp && 'serviceWorker' in navigator) {
  try {
    registerSW({immediate: true});
  } catch {
    /* offline mode unavailable */
  }
}

// ?debug exposes the engine for automated tests.
if (new URLSearchParams(window.location.search).has('debug')) {
  (window as unknown as {__sonora: unknown}).__sonora = {synthEngine, ambience};
}

createRoot(document.getElementById('root')!).render(<App />);
