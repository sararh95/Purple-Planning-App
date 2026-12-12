import { test, expect } from '@playwright/test';

/**
 * Full production walkthrough with the QA account: login, every page, a real
 * write (goal creation), the AI surface, and logout. Skipped unless
 * QA_EMAIL/QA_PASS are provided.
 *
 * Writes only ever touch the QA user's own data — a goal is created and nothing
 * is deleted. It never signs in as, or reads, the owner's personal account.
 *
 * The AI step used to send a prompt and wait for a live Gemini reply. AI was
 * switched off in production on 2026-08-19 (BL-O94), so that step now asserts
 * the OFF state instead: proving the switch actually reached production is more
 * valuable than proving a model we are deliberately not paying for still talks.
 */
const QA_EMAIL = process.env.QA_EMAIL ?? '';
const QA_PASS = process.env.QA_PASS ?? '';

test.skip(!QA_EMAIL || !QA_PASS, 'Set QA_EMAIL and QA_PASS to run the production walkthrough');

test('PROD walkthrough: login → every page → goal write → AI off → restore off → logout', async ({ page }) => {
    // ── Login (email/password) ───────────────────────────────────────────────
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Welcome Back' })).toBeVisible({ timeout: 30000 });
    await page.getByPlaceholder('name@example.com').fill(QA_EMAIL);
    await page.getByPlaceholder('••••••••').fill(QA_PASS);
    await page.locator('form button[type="submit"]').click();
    await page.waitForURL(/#\/(dashboard|onboarding)/, { timeout: 45000 });

    // QA account may or may not have completed onboarding — normalize.
    if (page.url().includes('onboarding')) {
        console.log('QA user still in onboarding — walkthrough covers post-onboarding app; completing not scripted');
        test.fail(true, 'QA user has not completed onboarding');
    }
    await expect(page.getByText('Financial Calendar')).toBeVisible({ timeout: 30000 });
    console.log('✓ login + dashboard');

    // ── Every sidebar page renders ───────────────────────────────────────────
    const pages: Array<[string, () => Promise<void>]> = [
        ['#/income', async () => { await expect(page.getByRole('heading', { name: 'Income Management' })).toBeVisible({ timeout: 20000 }); }],
        ['#/expenses', async () => { await expect(page.getByRole('heading', { name: 'Expenses & Debt Management' })).toBeVisible({ timeout: 20000 }); }],
        ['#/budget', async () => { await expect(page).toHaveURL(/#\/budget/); }],
        ['#/goals', async () => { await expect(page.getByRole('button', { name: /Create New Goal/i })).toBeVisible({ timeout: 20000 }); }],
        ['#/debt', async () => { await expect(page).toHaveURL(/#\/debt/); }],
        ['#/sinking-funds', async () => { await expect(page).toHaveURL(/#\/sinking-funds/); }],
        ['#/subscriptions', async () => { await expect(page).toHaveURL(/#\/subscriptions/); }],
        ['#/ai-hub', async () => { await expect(page.getByRole('heading', { name: 'AI Hub' })).toBeVisible({ timeout: 20000 }); }],
        ['#/settings', async () => { await expect(page.getByText('Export Your Data')).toBeVisible({ timeout: 20000 }); }],
    ];
    for (const [hash, check] of pages) {
        await page.goto(`/${hash}`);
        await check();
        console.log(`✓ ${hash}`);
    }

    // ── Real write: create a goal through the UI ────────────────────────────
    const goalName = `QA Walkthrough ${Date.now()}`;
    await page.goto('/#/goals');
    await page.getByRole('button', { name: /Create New Goal/i }).click();
    await page.getByPlaceholder('e.g., Dream Home, Hawaii Trip').fill(goalName);
    // Total Amount — first numeric input in the modal (no placeholder)
    await page.locator('input[type="number"]').first().fill('500');
    await page.getByRole('button', { name: /Start Tracking Goal/ }).click();
    await expect(page.getByText(goalName)).toBeVisible({ timeout: 20000 });
    console.log('✓ goal created and visible (Firestore write wired)');

    // ── AI is switched OFF in production (BL-O94) ───────────────────────────
    await page.goto('/#/ai-hub');

    // The sample figures on this page are not the user's finances. The banner is
    // the stopgap that stops the page passing them off as real.
    await expect(page.getByText(/Example data .* not your finances/i)).toBeVisible({ timeout: 20000 });

    // The chat composer is disabled up front rather than accepting a question
    // and rejecting it after the round trip.
    await page.getByLabel('Open AI Chat').click();
    const composer = page.getByPlaceholder('AI is paused right now');
    await expect(composer).toBeVisible({ timeout: 20000 });
    await expect(composer).toBeDisabled();
    console.log('✓ AI is off in production: banner shown, chat composer disabled');

    // ── The dashboard's AI card is paused, not erroring ──────────────────────
    await page.goto('/#/dashboard');
    await expect(page.getByText('AI Financial Analyst is paused')).toBeVisible({ timeout: 20000 });
    console.log('✓ dashboard shows the paused card, no dead "Analyze Now" button');

    // ── Snapshot restore is switched off (BL-O48) ───────────────────────────
    await page.goto('/#/settings');
    await expect(page.getByText('Export Your Data')).toBeVisible({ timeout: 20000 });
    // Removed, not greyed — a disabled control invites a click, and this one
    // could leave the account in a state that never existed.
    await expect(page.getByRole('button', { name: /^Restore$/ })).toHaveCount(0);
    console.log('✓ snapshot Restore button is absent in production');

    // ── Logout ───────────────────────────────────────────────────────────────
    // (navigating away unmounts the chat drawer, which covers its own FAB)
    await page.goto('/#/dashboard');
    // Logout asks "Are you sure?" via window.confirm — accept it
    page.once('dialog', dialog => dialog.accept());
    await page.locator('button:has-text("Logout"):visible').first().click();
    await expect(page.getByRole('heading', { name: /Welcome Back|Get Started/ })).toBeVisible({ timeout: 20000 });
    console.log('✓ logout');
});

test('PROD: legal pages are live', async ({ page }) => {
    await page.goto('/#/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible({ timeout: 30000 });
    await page.goto('/#/terms');
    await expect(page.getByRole('heading', { name: 'Terms of Service' })).toBeVisible();
});
