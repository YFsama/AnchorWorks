import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { installGlobalErrorHandlers } from './lib/errorLog.ts'
import { isTauri } from './lib/runtime.ts'
// Restore fabric v6 'left'/'top' origin defaults before any object is built.
import './lib/fabricDefaults'

// Global error capture must be attached BEFORE anything else runs, so
// boot-time failures (chunk load errors, module side-effect throws) land in
// the error log instead of vanishing into the console.
installGlobalErrorHandlers()

// Service-worker registration — `vite-plugin-pwa` injects the generated SW
// behind the `virtual:pwa-register` module. Wrapped in try/catch so dev
// builds (where the virtual module is a no-op) and SSR contexts don't blow up
// if registration fails or is unsupported.
//
// Browser (PWA) builds only. The desktop shell loads the same bundle from the
// app's own assets, where a worker has nothing to add — and a worker outlives
// an app upgrade: it goes on serving the previous version's precached shell
// from the WebView profile, so the new executable shows the old UI (0.21.0
// users did not see the printer tools for exactly this reason). The Rust side
// removes what earlier builds left behind (`purge_stale_webview_caches`).
if (!isTauri()) {
  try {
    // Dynamic import keeps the SW glue out of the critical path; failures are
    // silently swallowed (offline support is additive).
    void import('virtual:pwa-register').then(({ registerSW }) => {
      registerSW({ immediate: true })
    }).catch(() => { /* no-op: PWA support is best-effort */ })
  } catch {
    /* no-op: e.g. SSR / non-browser environments */
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
