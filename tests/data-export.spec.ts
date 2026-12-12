import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// Adapted from the coordinator's hunt-j10-export / hunt-j10-privacy cases.
// Synthetic emulator records only. Prepared here; coordinator owns execution.
test('[O224] Settings JSON retains equal plans, provider paths and every preference', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'safety-o224');
    const data = await financeEmulator(page, request);
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const preferences = {
        onboardingCompleted: true, currency: 'USD', theme: 'dark', emailNotifications: false,
        budgetActive: true, budgetStrategy: 'zero-based', debtStrategy: 'snowball',
        budgetIncomeByMonth: { [month]: { manualIncome: 3000 } }, futurePreference: { keep: false },
    };
    await data.set('settings/preferences', preferences);
    for (const provider of ['alpha', 'beta']) {
        await data.set(`debts/${provider}`, { id: provider, name: `Provider ${provider}`, type: 'bnpl', balance: 100, rate: 0, minPayment: 50 });
        await data.set(`debts/${provider}/bnpl_plans/plan`, {
            id: 'plan', userId: data.uid, merchant: 'Same shop', totalAmount: 100, remainingBalance: 100,
            frequency: 'monthly', startDate: `${month}-01`, status: 'active',
            installments: [{ id: 'one', amount: 50, dueDate: `${month}-20`, status: 'pending' },
                { id: 'two', amount: 50, dueDate: `${month}-28`, status: 'pending' }],
        });
    }
    await page.goto('/#/settings');
    await page.reload();
    const button = page.getByRole('button', { name: /Everything.*JSON/ });
    await expect(button).toBeVisible({ timeout: 20_000 });
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const file = JSON.parse(await readFile((await download.path())!, 'utf-8'));
    expect(file.bnplPlans).toHaveLength(2);
    expect(file.bnplPlans.map((plan: { id: string; debtId: string }) => [plan.id, plan.debtId]).sort()).toEqual([
        ['plan', 'alpha'], ['plan', 'beta'],
    ]);
    // Every stored key is kept. Opening Settings may save its own defaults too, such as microSavings.
    expect(file.settings).toMatchObject(preferences);
    expect(file.exportComplete).toBe(true);
    expect(file.failedReads).toEqual([]);
    await expect(page.getByText('Full data export downloaded', { exact: true })).toBeVisible();
    await page.screenshot({ path: 'audit_evidence/safety/settings-export.png', fullPage: true });
});

test('[O225] Sidebar and Settings send no identity to an outside avatar service', async ({ page, request }) => {
    test.setTimeout(90_000);
    const outside: string[] = [];
    page.on('request', outgoing => {
        const url = new URL(outgoing.url());
        if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) outside.push(`${outgoing.url()}\n${outgoing.postData() ?? ''}`);
    });
    await signUp(page, 'safety-o225');
    await financeEmulator(page, request); // Assert emulator project before reading auth.
    const identity = await page.evaluate(async () => {
        const modulePath = '/src/config/firebase.ts';
        const { auth } = await import(/* @vite-ignore */ modulePath);
        return { email: auth.currentUser?.email, name: auth.currentUser?.displayName };
    });
    await page.goto('/#/settings');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible();
    await expect(page.locator('[style*="ui-avatars"]')).toHaveCount(0);
    await page.goto('/#/dashboard');
    await expect(page.getByRole('heading', { name: /Welcome back/ })).toBeVisible();
    const leaks = outside.filter(raw => {
        const decoded = decodeURIComponent(raw.replace(/\+/g, ' ')).toLowerCase();
        return decoded.includes('ui-avatars.com') || [identity.email, identity.name]
            .filter(Boolean).some(value => decoded.includes(value.toLowerCase()));
    });
    expect(leaks).toEqual([]);
});

test('[O226] budget categories stay out of the console after reload', async ({ page, request }) => {
    test.setTimeout(90_000);
    const lines: string[] = [];
    page.on('console', message => lines.push(message.text()));
    await signUp(page, 'safety-o226');
    const data = await financeEmulator(page, request);
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    await data.set('settings/preferences', { onboardingCompleted: true, budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('budgets/private', { id: 'private', category: 'PrivateCategoryXYZ', month, limit: 100, spent: 0 });
    await page.goto(`/#/budget?month=${month}`);
    await page.reload();
    await expect(page.getByText('PrivateCategoryXYZ').first()).toBeVisible({ timeout: 20_000 });
    expect(lines.filter(line => line.includes('PrivateCategoryXYZ'))).toEqual([]);
});
