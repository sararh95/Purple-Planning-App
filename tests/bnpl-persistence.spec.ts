import { test, expect } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('BNPL generic payment retry, schedule edit and deletion preserve persisted money', async ({ page, request }) => {
    test.setTimeout(150000);
    page.setDefaultTimeout(10000);
    await signUp(page, 'bnpl-persistence');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    const planPath = 'debts/provider/bnpl_plans/plan';
    await data.set('accounts/cash', { id: 'cash', name: 'BNPL cash', type: 'checking', balance: 1000 });
    await data.set('debts/provider', { id: 'provider', name: 'Synthetic provider', type: 'bnpl', balance: 200, rate: 0, minPayment: 200 });
    await data.set(planPath, { id: 'plan', userId: data.uid, merchant: 'Synthetic purchase', totalAmount: 200, remainingBalance: 200,
        frequency: 'monthly', startDate: date, status: 'active', installments: [
            { id: 'first', amount: 100, dueDate: date, status: 'pending' },
            { id: 'second', amount: 100, dueDate: `${date.slice(0, 7)}-20`, originalDueDate: `${date.slice(0, 7)}-15`, status: 'pending' }
        ] });
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    await page.getByRole('button', { name: 'Debt', exact: true }).click();
    await page.getByRole('button', { name: /Synthetic provider/ }).click();
    await page.getByLabel('BNPL installment').selectOption('plan/first');
    await page.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
    await data.blockTransactionWrites(true);
    try {
        await page.getByRole('dialog').locator('button[type="submit"]').click();
        await expect(page.getByText('Could not record installment payment. Please retry.', { exact: true })).toBeVisible();
        expect(await data.list('transactions')).toEqual([]);
        expect((await data.get(planPath)).remainingBalance).toBe(200);
        expect((await data.get('accounts/cash')).balance).toBe(1000);
    } finally { await data.blockTransactionWrites(false); }
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect.poll(async () => [(await data.get(planPath)).remainingBalance, (await data.get('debts/provider')).balance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([100, 100, 900]);
    const payments = await data.list('transactions');
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ linkedInstallmentId: 'first', amount: 100 });
    await page.reload();
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Plan actions for Synthetic purchase', exact: true }).click();
    await page.getByRole('button', { name: /Edit$/ }).click();
    const amounts = page.locator('div.max-h-40 input[type="number"]');
    await expect(amounts.first()).toBeDisabled();
    await amounts.nth(1).fill('150');
    await page.getByRole('button', { name: 'Update Plan', exact: true }).click();
    await expect.poll(async () => [(await data.get(planPath)).remainingBalance, (await data.get('debts/provider')).balance], { timeout: 30000 }).toEqual([150, 150]);
    await expect(page.getByText('+$50.00 above purchase price', { exact: true })).toBeVisible();
    const edited = await data.get(planPath);
    expect(edited.totalAmount).toBe(250);
    expect(edited.installments[0]).toMatchObject({ id: 'first', status: 'paid', amount: 100 });
    expect(edited.installments[1]).toMatchObject({ id: 'second', amount: 150, originalDueDate: `${date.slice(0, 7)}-15` });
    await page.goto('/#/expenses');
    const menu = page.getByText(payments[0].description, { exact: true }).locator('../..').getByRole('button').first();
    await menu.click(); page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => [(await data.get(planPath)).remainingBalance, (await data.get('debts/provider')).balance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([250, 250, 1000]);
    await page.reload();
    expect((await data.get(planPath)).installments[0].status).toBe('pending');
    expect(await data.list('transactions')).toEqual([]);
});

test('two tabs paying one BNPL installment create one cash movement', async ({ page, context, request }) => {
    test.setTimeout(90000); page.setDefaultTimeout(10000);
    await signUp(page, 'bnpl-concurrent');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    await data.set('accounts/cash', { id: 'cash', name: 'BNPL cash', type: 'checking', balance: 1000 });
    await data.set('debts/provider', { id: 'provider', name: 'Synthetic provider', type: 'bnpl', balance: 100, rate: 0, minPayment: 100 });
    await data.set('debts/provider/bnpl_plans/plan', { id: 'plan', userId: data.uid, merchant: 'Concurrent purchase', totalAmount: 100, remainingBalance: 100,
        frequency: 'monthly', startDate: date, status: 'active', installments: [{ id: 'first', amount: 100, dueDate: date, status: 'pending' }] });
    const other = await context.newPage(); other.setDefaultTimeout(10000);
    for (const tab of [page, other]) {
        await tab.goto('/#/expenses');
        await tab.getByRole('button', { name: 'Add Expense' }).first().click();
        await tab.getByRole('button', { name: 'Debt', exact: true }).click();
        await tab.getByRole('button', { name: /Synthetic provider/ }).click();
        await tab.getByLabel('BNPL installment').selectOption('plan/first');
        await tab.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
    }
    await Promise.all([page, other].map(tab => tab.getByRole('dialog').locator('button[type="submit"]').click()));
    for (const tab of [page, other]) await expect(tab.getByRole('dialog')).toHaveCount(0, { timeout: 30000 });
    await expect.poll(async () => [(await data.get('debts/provider/bnpl_plans/plan')).remainingBalance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([0, 900]);
    expect(await data.list('transactions')).toHaveLength(1);
    expect((await data.get('debts/provider/bnpl_plans/plan')).status).toBe('completed');
    await page.reload();
    expect((await data.get('accounts/cash')).balance).toBe(900);
    await other.close();
});
