import { defineConfig, devices } from '@playwright/test';

/**
 * PRODUCTION walkthrough config — runs against the deployed site with the QA
 * account. Opt-in only (never in CI):
 *
 *   $env:QA_EMAIL = "..." ; $env:QA_PASS = "..."
 *   npm run test:prod
 *
 * Writes only to the QA user's own data.
 */
export default defineConfig({
    testDir: './tests/prod',
    fullyParallel: false,
    workers: 1,
    retries: 0,
    timeout: 120_000,
    reporter: 'list',
    use: {
        baseURL: 'https://purple-planning.web.app',
        trace: 'retain-on-failure',
    },
    projects: [
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    ],
});
