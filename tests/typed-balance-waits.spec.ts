import { expect, test, type APIRequestContext } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/** BL-O448. A typed balance waits for payments that the server still counts.
 * A card payment of 100 is counted: card 400, checking 900. It is changed to 200, and the server
 * has not counted that yet. The person types what the bank says: card 300, checking 790.
 * Before the fix the app saved it, and the server then took the 100 off again: card 200, checking 690.
 */
async function backgroundTriggers(request: APIRequestContext, action: 'enable' | 'disable') {
    expect((await request.put(`http://127.0.0.1:4400/functions/${action}BackgroundTriggers`)).ok()).toBe(true);
}

test('a balance typed in the debt form or the account form waits for a payment that is still being counted (BL-O448)', async ({ page, request }) => {
    test.setTimeout(300000); page.setDefaultTimeout(20000);
    await signUp(page, 'typed-waits');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 1000 });
    await data.set('debts/visa', { id: 'visa', name: 'QA Visa', type: 'credit_card', balance: 500, rate: 0, minPayment: 25, dueDate: 18, frequency: 'monthly' });
    const today = new Date(); const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`;
    const payment = { id: 'pay', type: 'expense', amount: 100, principalAmount: 100, date, category: 'Debt Repayment', description: 'QA card payment', linkedDebtId: 'visa', sourceAccountId: 'checking' };
    const balances = async () => [(await data.get('debts/visa')).balance, (await data.get('accounts/checking')).balance];
    await data.set('transactions/pay', payment);
    await expect.poll(balances, { timeout: 120000 }).toEqual([400, 900]);

    const debt = page.getByRole('dialog', { name: 'Edit Debt' }), debtBalance = debt.getByPlaceholder('0.00', { exact: true });
    const openDebt = async (balance: string) => {
        await page.goto('/#/debt'); await page.reload();
        await page.getByRole('button', { name: 'Debt options for QA Visa', exact: true }).click();
        await page.getByRole('button', { name: 'Edit Details' }).click();
        await expect(debtBalance).toHaveValue(balance);
    };
    const accounts = page.getByRole('dialog', { name: 'Manage Accounts' }), accountBalance = accounts.getByPlaceholder('0.00');
    const openAccount = async (balance: string) => {
        await page.goto('/#/dashboard'); await page.reload();
        await page.getByRole('button', { name: 'Manage Accounts' }).click();
        await accounts.getByTitle('Edit Account', { exact: true }).click();
        await expect(accountBalance).toHaveValue(balance);
    };
    const refused = page.getByText('A payment is still being counted. This balance was not saved. Try again in a minute.', { exact: true });

    await backgroundTriggers(request, 'disable');
    try {
        await data.set('transactions/pay', { ...payment, amount: 200, principalAmount: 200 });
        await openDebt('400'); await debtBalance.fill('300');
        await debt.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect(refused).toBeVisible({ timeout: 60000 });
        await expect(debtBalance, 'the form stays open with the typed number').toHaveValue('300');

        await openAccount('900'); await accountBalance.fill('790');
        await accounts.locator('form button[type="submit"]').click();
        await expect(refused).toBeVisible({ timeout: 60000 });
        await expect(accountBalance).toHaveValue('790');
        expect(await balances(), 'nothing was saved').toEqual([400, 900]);
    } finally {
        await backgroundTriggers(request, 'enable');
    }

    // The server counts the payment while the account form is still open. The form must not hide that.
    await data.set('transactions/pay', { ...payment, amount: 200, principalAmount: 200, category: 'Debt' });
    await expect.poll(balances, { timeout: 60000 }).toEqual([300, 800]);
    await accounts.locator('form button[type="submit"]').click();
    await expect(page.getByText('The balance changed. Cancel and reopen the editor to review it.', { exact: true })).toBeVisible({ timeout: 30000 });
    expect(await balances()).toEqual([300, 800]);

    // Nothing waits: the typed numbers are saved and stay. A later change moves them by the difference only.
    await openAccount('800'); await accountBalance.fill('790');
    await accounts.locator('form button[type="submit"]').click();
    await expect(accounts.locator('form')).toHaveCount(0, { timeout: 30000 });
    await openDebt('300'); await debtBalance.fill('310');
    await debt.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByText('QA Visa updated successfully!', { exact: true })).toBeVisible({ timeout: 30000 });
    expect(await balances()).toEqual([310, 790]);
    await data.set('transactions/pay', { ...payment, amount: 250, principalAmount: 250, category: 'Debt' });
    await expect.poll(balances, { timeout: 60000 }).toEqual([260, 740]);
});
