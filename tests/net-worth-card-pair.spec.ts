import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test.use({ viewport: { width: 390, height: 844 } });

// One drifted old card pair: the debt says 600, its mirror account lags at -500.
const mirror = { id: 'visa-account', name: 'Visa', type: 'credit_card', balance: -500 };
const visaDebt = {
    id: 'visa', name: 'Visa', type: 'credit_card', balance: 600, rate: 18,
    minPayment: 25, dueDate: 12, linkedAccountId: 'visa-account',
};

async function seedPair(page: Page, request: Parameters<typeof financeEmulator>[1]) {
    const data = await financeEmulator(page, request);
    await data.set('accounts/visa-account', mirror);
    await data.set('debts/visa', visaDebt);
    return data;
}

test('Planning reads the debt balance for a drifted old card pair at 390px', async ({ page, request }) => {
    test.setTimeout(120000);
    await signUp(page, 'net-worth-pair');
    await seedPair(page, request);

    await page.goto('/#/planning');
    const netWorthLabel = page.locator('p').filter({ hasText: /^Net Worth$/ });
    await expect(netWorthLabel, 'Planning shows the Net Worth label').toBeVisible({ timeout: 30000 });
    const netWorthValue = netWorthLabel.locator('xpath=../..').locator('h3').first();
    const debtLabel = page.locator('p').filter({ hasText: /^Total Debt Balance$/ });
    await expect(debtLabel, 'Planning shows the Total Debt Balance label').toBeVisible({ timeout: 30000 });
    const debtValue = debtLabel.locator('xpath=..').locator('h2').first();

    // Planning prints whole dollars with toLocaleString: a negative net worth reads "$-600".
    await expect(netWorthValue, 'Planning Net Worth counts the debt (600), not the drifted mirror (500)')
        .toHaveText('$-600', { timeout: 30000 });
    await expect(debtValue, 'Planning Total Debt Balance counts the debt (600), not the drifted mirror (500)')
        .toHaveText('$600', { timeout: 30000 });
});

test('Manage Accounts shows the debt balance for the Visa pair at 390px', async ({ page, request }) => {
    test.setTimeout(120000);
    await signUp(page, 'net-worth-pair-list');
    await seedPair(page, request);

    await page.goto('/#/dashboard');
    const manage = page.getByRole('button', { name: 'Manage Accounts' });
    await expect(manage, 'Manage Accounts button is visible on the Dashboard').toBeVisible({ timeout: 30000 });
    await manage.click();
    const modal = page.getByRole('dialog', { name: 'Manage Accounts' });
    await expect(modal, 'Manage Accounts dialog opens').toBeVisible({ timeout: 30000 });

    // The modal items are plain divs: scope to the item that contains the text "Visa".
    const item = modal.locator('div.flex.items-center.justify-between.p-3').filter({ hasText: 'Visa' });
    await expect(item, 'exactly one Visa item (the debt; the mirror account is not listed)')
        .toHaveCount(1, { timeout: 30000 });
    await expect(item.getByText('$600', { exact: true }), 'the Visa item shows the debt balance $600')
        .toBeVisible({ timeout: 30000 });
    await expect(item.getByText('$500', { exact: true }), 'the Visa item does not show the mirror copy $500')
        .toHaveCount(0, { timeout: 30000 });
});
