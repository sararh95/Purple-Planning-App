import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('a paid-off debt has no new monthly payment after reload', async ({ page, request }) => {
    test.setTimeout(60000);
    await signUp(page, 'debt-paid-off');
    const data = await financeEmulator(page, request);
    await data.set('debts/settled', { id: 'settled', name: 'Synthetic settled loan', type: 'loan', balance: 0, rate: 0, minPayment: 200, dueDate: 15 });
    await page.goto('/#/expenses');
    await expect(page.getByText('No payment due', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay Now', exact: true })).toHaveCount(0);
    await page.goto('/#/dashboard');
    await expect(page.getByText('Synthetic settled loan Payment', { exact: true })).toHaveCount(0);
    await page.reload();
    expect((await data.get('debts/settled')).balance).toBe(0);
    expect(await data.list('transactions')).toEqual([]);
});

test('one debt payment includes interest, validates it, and reverses as one record', async ({ page, request }) => {
    test.setTimeout(120000); page.setDefaultTimeout(10000);
    await signUp(page, 'debt-principal');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'Synthetic loan', type: 'loan', balance: 1000, rate: 0, minPayment: 150 });
    await data.set('accounts/cash', { id: 'cash', name: 'Payment cash', type: 'checking', balance: 1000 });
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Pay Now', exact: true }).first().click();
    const amount = page.getByPlaceholder('0.00').first();
    const interest = page.getByPlaceholder('0.00').nth(1);
    await expect(amount).toHaveValue('150');
    await interest.fill('151');
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect(page.getByText('Interest and fees must be between zero and the payment total.', { exact: true })).toBeVisible();
    expect(await data.list('transactions')).toEqual([]);
    await interest.fill('50');
    await page.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
    await data.blockTransactionWrites(true);
    try {
        await page.getByRole('dialog').locator('button[type="submit"]').click();
        await expect(page.getByText('The server refused this save. If the month is closed, reopen it and try again.', { exact: true })).toBeVisible();
        expect(await data.list('transactions')).toEqual([]);
        expect((await data.get('debts/loan')).balance).toBe(1000);
        expect((await data.get('accounts/cash')).balance).toBe(1000);
    } finally { await data.blockTransactionWrites(false); }
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect.poll(async () => [(await data.get('debts/loan')).balance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([900, 850]);
    await expect(page.getByText('Paid $150', { exact: true })).toBeVisible();
    const rows = await data.list('transactions');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 150, principalAmount: 100, linkedDebtId: 'loan' });
    await page.reload();
    const menu = () => page.getByText(rows[0].description, { exact: true }).locator('../..').getByRole('button').first();
    await menu().click(); await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(interest).toHaveValue('50');
    await amount.fill('200'); await interest.fill('75');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(async () => [(await data.get('debts/loan')).balance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([875, 800]);
    await menu().click(); page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => [(await data.get('debts/loan')).balance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([1000, 1000]);
    expect(await data.list('transactions')).toEqual([]);
});
