import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('creates Vacation separately after an expense changes Checking in another tab', async ({ page, context, request }) => {
    test.setTimeout(120000);
    await signUp(page, 'account-edit');
    const data = await financeEmulator(page, request);
    const checking = { id: 'checking', name: 'Checking', type: 'checking', balance: 1000 };
    await data.set('accounts/checking', checking);

    await page.getByRole('button', { name: 'Manage Accounts' }).click();
    const editor = page.getByRole('dialog', { name: 'Manage Accounts' });
    await editor.getByTitle('Edit Account', { exact: true }).click();
    const balance = editor.getByPlaceholder('0.00');
    await expect(balance).toHaveValue('1000');

    const expensePage = await context.newPage();
    try {
        await expensePage.goto('/#/expenses');
        await expensePage.getByRole('button', { name: 'Add Expense' }).first().click();
        const expense = expensePage.getByRole('dialog');
        await expense.getByPlaceholder('0.00').first().fill('200');
        await expense.getByPlaceholder('Optional notes...').fill('Synthetic account edit expense');
        await expense.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:checking');
        await expense.locator('form button[type="submit"]').click();
        await expect.poll(async () => (await data.get('accounts/checking'))?.balance, { timeout: 30000 }).toBe(800);
    } finally {
        await expensePage.close();
    }

    // Wait for this tab to receive the balance update as well as the server.
    const netWorth = page.getByRole('heading', { name: 'Net Worth', exact: true }).locator('../..');
    await expect(netWorth.getByText('$800.00', { exact: true })).toBeVisible();
    const cancel = editor.getByRole('button', { name: 'Cancel', exact: true });
    if (await cancel.isVisible()) await cancel.click();
    await editor.getByRole('button', { name: 'Add New Account' }).click();
    await editor.getByPlaceholder('e.g. Chase Sapphire, Klarna').fill('Vacation');
    await editor.locator('form select').selectOption('savings');
    await balance.fill('500');
    await editor.locator('form button[type="submit"]').click();
    await expect(editor.locator('form')).toHaveCount(0);

    expect.soft(await data.get('accounts/checking')).toEqual({ ...checking, balance: 800 });
    const accounts = await data.list('accounts');
    expect.soft(accounts).toHaveLength(2);
    expect(accounts.filter(account => account.id !== checking.id)).toEqual([
        expect.objectContaining({ name: 'Vacation', type: 'savings', balance: 500 }),
    ]);
});
