import { defineConfig, devices } from '@playwright/test';

const ignoredSpecs = ['**/legacy/**', '**/prod/**'];
const signinDataSpec = '**/{signin-data-failure,r7-diagnose}.spec.ts';
const onboardingPort = 3001;
const onboardingURL = `http://localhost:${onboardingPort}`;
const emulatorEnv = {
    VITE_USE_EMULATORS: 'true',
    VITE_FIREBASE_PROJECT_ID: 'demo-purple-planning', VITE_FIREBASE_API_KEY: 'fake-emulator-key',
    VITE_FIREBASE_AUTH_DOMAIN: 'demo-purple-planning.firebaseapp.com',
    VITE_FIREBASE_STORAGE_BUCKET: 'demo-purple-planning.appspot.com',
    VITE_FIREBASE_MESSAGING_SENDER_ID: '123', VITE_FIREBASE_APP_ID: '1:123:web:test',
};

// The Vite CLI only allows one dev process per project and mode.
// Start the onboarding app through the API with its own optimizer cache.
const onboardingServer = [
    'node --input-type=module -e "',
    "import { createServer } from 'vite';",
    "const server = await createServer({ mode: 'emulator', cacheDir: 'node_modules/.vite-onboarding',",
    `server: { port: ${onboardingPort}, strictPort: true } });`,
    'await server.listen(); server.printUrls();"',
].join(' ');

/**
 * E2E tests run HERMETICALLY against the Firebase emulators — never against
 * production. Both servers are booted automatically:
 *   1. Firebase emulators (auth + firestore + functions; functions built first)
 *   2. Vite in emulator mode, with a separate app for sign-in and setup checks
 *
 * tests/legacy/** holds the pre-2026-07 specs written against production
 * sessions; they are excluded from default runs (see BUG_LEDGER coverage notes).
 */
export default defineConfig({
    testDir: './tests',
    testMatch: '**/*.spec.ts',
    testIgnore: ignoredSpecs,
    fullyParallel: false, // shared emulator state — keep runs deterministic
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    workers: 1,
    reporter: process.env.CI ? 'list' : 'html',
    use: {
        baseURL: 'http://localhost:3000',
        trace: 'on-first-retry',
    },

    projects: [
        {
            name: 'chromium',
            testIgnore: [...ignoredSpecs, signinDataSpec],
            use: { ...devices['Desktop Chrome'] },
        },
        {
            name: 'chromium-onboarding',
            testMatch: signinDataSpec,
            use: { ...devices['Desktop Chrome'], baseURL: onboardingURL },
        },
    ],

    webServer: [
        {
            command:
                'npm --prefix functions run build && firebase emulators:start --only auth,firestore,functions,storage --project demo-purple-planning',
            url: 'http://localhost:9099',
            reuseExistingServer: true,
            timeout: 180_000,
        },
        {
            command: 'npm run dev:emulator',
            url: 'http://localhost:3000',
            reuseExistingServer: false, // never reuse a server that may be in PROD mode
            timeout: 120_000,
            env: { ...emulatorEnv, VITE_SKIP_ONBOARDING: 'true' },
        },
        {
            command: onboardingServer,
            url: onboardingURL,
            reuseExistingServer: false,
            timeout: 120_000,
            env: { ...emulatorEnv, VITE_SKIP_ONBOARDING: 'false' },
        },
    ],
});
