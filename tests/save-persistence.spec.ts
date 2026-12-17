import { test, expect, Page } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

async function editExpense(page: Page) {
    await page.getByText('Synthetic expense', { exact: true }).locator('../..').getByRole('button').first().click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
}

test('expense correction, payer change, unlink and deletion conserve persisted account balances', async ({ page, request }) => {
    test.setTimeout(120000);
    await signUp(page, 'save-payer');
    const data = await financeEmulator(page, request);
    await data.set('accounts/a', { id: 'a', name: 'Cash A', type: 'checking', balance: 1000 });
    await data.set('accounts/b', { id: 'b', name: 'Cash B', type: 'checking', balance: 1000 });
    await data.set('budgets/fixture', { id: 'fixture', category: 'General', month: firstOfThisMonth().slice(0, 7), limit: 1000, spent: 0 });
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    await page.getByPlaceholder('0.00').first().fill('100');
    await page.getByPlaceholder('Optional notes...').fill('Synthetic expense');
    const payer = page.locator('select').filter({ hasText: 'No Account Linked' });
    await payer.selectOption('account:a');
    await page.locator('form button[type="submit"]').last().click();
    await expect.poll(async () => (await data.get('accounts/a'))?.balance, { timeout: 30000 }).toBe(900);
    await editExpense(page);
    await expect(payer).toHaveValue('account:a');
    await payer.selectOption('account:b');
    await page.getByPlaceholder('0.00').first().fill('150');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(async () => [(await data.get('accounts/a'))?.balance, (await data.get('accounts/b'))?.balance, (await data.get('budgets/fixture'))?.spent], { timeout: 30000 }).toEqual([1000, 850, 150]);
    await editExpense(page);
    await payer.selectOption('');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(async () => (await data.get('accounts/b'))?.balance, { timeout: 30000 }).toBe(1000);
    expect((await data.list('transactions'))[0].sourceAccountId).toBeUndefined();
    await page.getByText('Synthetic expense', { exact: true }).locator('../..').getByRole('button').first().click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => (await data.get('budgets/fixture'))?.spent, { timeout: 30000 }).toBe(0);
    expect(await data.list('transactions')).toEqual([]);
});

test('editing an encoded budget preserves its persisted identity and delete removes that record', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'save-budget');
    const data = await financeEmulator(page, request);
    const month = firstOfThisMonth().slice(0, 7);
    const storedId = `Food%252FDining 10%2525_${month}`;
    await data.set(`budgets/${storedId}`, { id: `Food%2FDining 10%25_${month}`, category: 'Food/Dining 10%', month, type: 'need', limit: 100, spent: 0, dueDate: 5 });
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: '50-30-20', onboardingCompleted: true });
    await page.goto('/#/budget');
    await page.getByTitle('Edit Budget', { exact: true }).click();
    await page.getByPlaceholder('0.00').fill('150');
    await page.locator('select').filter({ hasText: 'No reminder' }).selectOption('');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(async () => (await data.get(`budgets/${storedId}`))?.limit).toBe(150);
    expect((await data.list('budgets')).length).toBe(1);
    expect((await data.get(`budgets/${storedId}`)).limit).toBe(150);
    expect((await data.get(`budgets/${storedId}`)).dueDate).toBeUndefined();
    await page.getByTitle('Delete Budget', { exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: /Delete|Confirm/ }).click();
    await expect.poll(async () => await data.list('budgets')).toEqual([]);
});


test('new case-variant budget saves update one physical document after reload', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'normalized-budget');
    const data = await financeEmulator(page, request);
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'envelope', onboardingCompleted: true });
    await page.goto('/#/budget');
    for (const [category, limit] of [['Food/Dining 10%', '100'], [' food/dining 10% ', '150']]) {
        await page.getByRole('button', { name: 'Add Need', exact: true }).click();
        await page.getByPlaceholder('e.g., Groceries, Rent, Entertainment').fill(category);
        await page.getByPlaceholder('0.00').fill(limit);
        await page.getByRole('dialog').getByRole('button', { name: 'Add Budget', exact: true }).click();
        if (limit === '100') {
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect.poll(async () => (await data.list('budgets'))[0]?.limit).toBe(Number(limit));
        } else {
            await expect(page.getByText('Food/Dining 10% already has a budget this month. Edit that row instead.', { exact: true })).toBeVisible();
            await expect(page.getByRole('dialog')).toBeVisible();
            await expect.poll(async () => (await data.list('budgets'))[0]?.limit).toBe(100);
        }
    }
    const month = firstOfThisMonth().slice(0, 7);
    await page.reload();
    const rows = await data.list('budgets');
    expect(rows.map(b => [b.id, b.limit])).toEqual([[`food%2Fdining 10%25_${month}`, 100]]);
    await expect(page.getByTitle('Edit Budget', { exact: true })).toHaveCount(1);
});
