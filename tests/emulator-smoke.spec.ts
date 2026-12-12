import { test, expect } from '@playwright/test';

/**
 * Hermetic Chrome smoke test — runs the REAL app against the Firebase
 * emulators (never production). playwright.config.ts boots both the
 * emulators and `vite --mode emulator` with VITE_SKIP_ONBOARDING=true.
 *
 * No credentials needed: each run signs up a fresh throwaway user in the
 * Auth emulator; all data evaporates when the emulators stop.
 */

test('login screen renders with both auth paths', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
    await expect(page.getByPlaceholder('name@example.com')).toBeVisible();
});

test('signup → dashboard → navigate core pages', async ({ page }) => {
    const email = `smoke-${Date.now()}@example.com`;
    const password = 'smoke-test-pw-123';

    await page.goto('/');

    // Toggle to "Create Account" mode (the toggle button, not the submit)
    await page.getByRole('button', { name: 'Create Account', exact: true }).first().click();
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();

    // Fresh user + VITE_SKIP_ONBOARDING → straight to the dashboard
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
    await expect(page.getByText('Financial Calendar')).toBeVisible({ timeout: 15000 });

    // Navigate to Income and verify the page renders
    await page.goto('/#/income');
    await expect(page.getByRole('heading', { name: 'Income Management' })).toBeVisible({ timeout: 15000 });

    // Budget page loads without crashing
    await page.goto('/#/budget');
    await expect(page).toHaveURL(/#\/budget/);

    // Settings shows the data-export card (bill reminders dormant by request)
    await page.goto('/#/settings');
    await expect(page.getByText('Export Your Data')).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('heading', { name: 'Bill Reminders' })).toBeHidden();

    // Goal creation actually persists (BL-030 regression: the schema used to
    // require a field no UI ever wrote, so every goal silently vanished)
    await page.goto('/#/goals');
    await page.getByRole('button', { name: /Create New Goal/i }).click();
    await page.getByPlaceholder('e.g., Dream Home, Hawaii Trip').fill('Smoke Goal');
    await page.locator('input[type="number"]').first().fill('500');
    await page.getByRole('button', { name: /Start Tracking Goal/ }).click();
    await expect(page.getByText('Smoke Goal')).toBeVisible({ timeout: 15000 });

    // Unknown routes fall back home instead of blank-screening (BL-004 guard)
    await page.goto('/#/no-such-page');
    await expect(page).toHaveURL(/#\/(dashboard)?$/, { timeout: 10000 });
});

test('forgot password: guides when email empty, sends when filled (BL-O9)', async ({ page }) => {
    await page.goto('/');

    // Without an email: inline guidance, no crash
    await page.getByRole('button', { name: 'Forgot Password?' }).click();
    await expect(page.getByText('Enter your email above first')).toBeVisible();

    // With an email: reset flow fires against the auth emulator
    await page.getByPlaceholder('name@example.com').fill(`reset-${Date.now()}@example.com`);
    await page.getByRole('button', { name: 'Forgot Password?' }).click();
    await expect(
        page.getByText(/reset (email sent|link is on its way)/i)
    ).toBeVisible({ timeout: 10000 });
});

test('legal pages are public and linked from login footer', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: 'Privacy Policy' }).click();
    await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();
    await expect(page.getByText('What we store')).toBeVisible();

    await page.goto('/#/terms');
    await expect(page.getByRole('heading', { name: 'Terms of Service' })).toBeVisible();
    await expect(page.getByText('Not financial advice')).toBeVisible();

    // Back link returns to the app
    await page.getByRole('link', { name: 'Back to app' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();
});

test('account deletion: full lifecycle — signup, delete, gone forever', async ({ page }) => {
    const email = `doomed-${Date.now()}@example.com`;
    const password = 'doomed-account-pw-123';

    // Create the account through the real UI
    await page.goto('/');
    await page.getByRole('button', { name: 'Create Account', exact: true }).first().click();
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });

    // Settings → Danger Zone → type-to-confirm deletion
    await page.goto('/#/settings');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    // The confirm button stays disabled until DELETE is typed exactly
    const confirmBtn = page.getByRole('button', { name: 'Permanently delete' });
    await expect(confirmBtn).toBeDisabled();
    await page.getByPlaceholder('DELETE').fill('DELETE');
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    // Server wipes everything; client signs out → back at the login screen
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible({ timeout: 30000 });

    // The credentials must be dead: logging in again fails
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();
    await expect(page.getByText(/No account found|Invalid email or password/)).toBeVisible({ timeout: 15000 });
});

test.describe('mobile viewport (375×812)', () => {
    test.use({ viewport: { width: 375, height: 812 } });

    test('app is usable on a phone-size screen + PWA assets served', async ({ page }) => {
        // PWA assets exist (the old /vite.svg favicon 404'd forever)
        for (const asset of ['/manifest.webmanifest', '/icon.svg']) {
            const resp = await page.request.get(asset);
            expect(resp.ok(), `${asset} should be served`).toBeTruthy();
        }

        // Login renders within the narrow viewport
        await page.goto('/');
        await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible();

        // Full signup flow on mobile
        await page.getByRole('button', { name: 'Create Account', exact: true }).first().click();
        await page.getByPlaceholder('name@example.com').fill(`mobile-${Date.now()}@example.com`);
        await page.getByPlaceholder('••••••••').fill('mobile-smoke-pw-123');
        await page.locator('button[type="submit"]').click();
        await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
        await expect(page.getByText('Financial Calendar')).toBeVisible({ timeout: 15000 });

        // Core pages render at phone width
        await page.goto('/#/income');
        await expect(page.getByRole('heading', { name: 'Income Management' })).toBeVisible({ timeout: 15000 });
        await page.goto('/#/settings');
        await expect(page.getByText('Export Your Data')).toBeVisible({ timeout: 15000 });
    });
});

test('logged-out users cannot reach protected routes', async ({ page }) => {
    await page.goto('/#/dashboard');
    // ProtectedRoute must bounce back to the login screen
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible({ timeout: 15000 });
});
