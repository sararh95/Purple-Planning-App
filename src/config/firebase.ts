import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, connectAuthEmulator } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager } from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { getStorage, connectStorageEmulator } from 'firebase/storage';

const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID
};

// Single source of truth for the Functions region.
// Must match the region set in functions/src (us-west3 = Salt Lake City).
export const FUNCTIONS_REGION = 'us-west3';

const app = initializeApp(firebaseConfig);

/**
 * App Check — MONITORING MODE (Phase 4 rollout, step 1 of 2).
 *
 * Runs only when VITE_APPCHECK_SITE_KEY is defined, which happens solely in
 * production builds (.env.production). Dev, emulator, and staging builds skip
 * this entirely — no debug tokens needed, no local noise.
 *
 * ⚠️ Enforcement is deliberately OFF for all services. Nothing is blocked yet;
 * Firebase is only collecting verified/unverified request metrics. Flip
 * enforcement (Console → App Check) only after the metrics show ~100%
 * verified traffic for a few days — enforcing early can lock the app out of
 * its own database.
 */
const APPCHECK_SITE_KEY = import.meta.env.VITE_APPCHECK_SITE_KEY;
if (APPCHECK_SITE_KEY) {
    // BL-O86: this had a `.then` and no `.catch`, so a failure to load or start
    // App Check surfaced as an unhandled promise rejection at boot rather than a
    // log line. The only finding of the 32 that was a real gap rather than a
    // deliberate fire-and-forget. `void` marks the intent; the catch keeps a
    // reCAPTCHA hiccup from looking like an app crash.
    void import('firebase/app-check')
        .then(({ initializeAppCheck, ReCaptchaEnterpriseProvider }) => {
            initializeAppCheck(app, {
                provider: new ReCaptchaEnterpriseProvider(APPCHECK_SITE_KEY),
                isTokenAutoRefreshEnabled: true
            });
        })
        .catch((error) => {
            // Non-fatal: App Check is in metrics-only mode (see above), so the app
            // still works. Enforcement is what would make this fatal, and that is
            // a Console setting, not a code path.
            console.error('[firebase] App Check failed to initialise', error);
        });
}

export const auth = getAuth(app);
// PWA (Phase 4): persistent IndexedDB cache — data stays readable offline
// once loaded, and writes queue until the connection returns. Multi-tab
// manager keeps several open tabs consistent.
export const db = initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
});
export const functions = getFunctions(app, FUNCTIONS_REGION);
export const storage = getStorage(app);
export const googleProvider = new GoogleAuthProvider();

/**
 * Emulator wiring — OPT-IN ONLY.
 *
 * The old code hardcoded FORCE_EMULATORS = true, which silently pointed every
 * dev session at localhost. When the emulators weren't running the app hung on
 * the loading spinner forever, and any data you created lived only inside the
 * emulator (wiped on shutdown) — the #1 suspect for "my data disappeared when
 * I deployed."
 *
 * New rule: emulators are used ONLY when you explicitly run with
 *   VITE_USE_EMULATORS=true  (see .env.emulator)
 * e.g.  npm run dev:emulator   (after `npm run emulators` in another terminal)
 */
const useEmulators =
    import.meta.env.DEV && import.meta.env.VITE_USE_EMULATORS === 'true';

if (useEmulators) {
    connectAuthEmulator(auth, 'http://localhost:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, 'localhost', 8080);
    connectFunctionsEmulator(functions, 'localhost', 5001);
    connectStorageEmulator(storage, 'localhost', 9199);
    console.info('[firebase] Using LOCAL EMULATORS (data is ephemeral unless exported)');
} else if (import.meta.env.DEV) {
    console.info('[firebase] Dev server connected to PRODUCTION Firebase — changes are real.');
}

export default app;
