import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('Budget uses recurring obligations and V2 history, counting manual allocations once after reload', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'budget-debts'); const data = await financeEmulator(page, request);
    const month = '2026-09';
    const base = { rate: 0, minPayment: 50, balance: 2000, type: 'loan' };
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('budgets/food', { id: 'food', category: 'Food', month, limit: 0, spent: 0 });
    await data.set('debts/weekly', { ...base, id: 'weekly', name: 'Weekly loan', frequency: 'weekly', startDate: '2026-09-01' });
    await data.set('debts/future', { ...base, id: 'future', name: 'Future loan', frequency: 'weekly', startDate: '2027-01-01' });
    await data.set('debts/credit', { ...base, id: 'credit', name: 'Card credit', type: 'credit_card', balance: -50 });
    await page.goto(`/#/budget?month=${month}`); await page.reload();
    const allocated = page.getByText('Total Allocated', { exact: true }).locator('..').getByRole('heading');
    await expect(allocated).toContainText('$250.00');
    const installment = { id: 'inst', amount: 40, dueDate: `${month}-01`, status: 'paid', paidDate: `${month}-01` };
    const plan = { id: 'plan', debtId: 'provider', userId: data.uid, merchant: 'Purchase', totalAmount: 40, remainingBalance: 0, status: 'completed', startDate: `${month}-01`, frequency: 'monthly', installments: [installment] };
    await data.set('debts/provider', { ...base, id: 'provider', name: 'Provider', type: 'bnpl', bnplPlans: [{ ...plan, status: 'active', remainingBalance: 100, installments: [{ ...installment, amount: 100, status: 'pending' }] }] });
    await data.set('debts/provider/bnpl_plans/plan', plan);
    await expect(allocated).toContainText('$290.00');
    await data.set('budgets/weekly', { id: 'weekly', category: 'Weekly loan', type: 'debt', month, limit: 300, spent: 0 });
    await data.set('budgets/extra', { id: 'extra', category: 'Extra debt allowance', type: 'debt', month, limit: 30, spent: 0 });
    await expect(allocated).toContainText('$370.00');
    await expect(page.getByText('Provider', { exact: true })).toBeVisible();
    await page.reload(); await expect(allocated).toContainText('$370.00');
    expect((await data.get('debts/weekly')).minPayment).toBe(50);
    expect(await data.list('transactions')).toHaveLength(0);
});


test('manual budget income persists and adding the first category keeps setup open', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'budget-income');
    const data = await financeEmulator(page, request);
    await page.goto('/#/budget');
    await page.getByRole('heading', { name: 'The Envelope System' }).click();
    await page.getByPlaceholder('Enter amount').fill('2000');
    await page.getByRole('button', { name: /Continue to Expenses/ }).click();
    const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
    await expect.poll(async () => (await data.get('settings/preferences'))?.budgetIncomeByMonth?.[month]?.manualIncome).toBe(2000);
    await page.getByRole('button', { name: /Add Category/ }).click();
    await page.getByPlaceholder('e.g., Groceries, Rent, Entertainment').fill('Food');
    await page.getByPlaceholder('0.00').fill('100');
    await page.getByRole('dialog').getByRole('button', { name: 'Add Budget', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(async () => (await data.list('budgets')).find(b => b.category === 'Food')?.limit).toBe(100);
    await expect(page.getByText('Step 3 of 4')).toBeVisible();
    await page.reload();
    await expect(page.getByText('$2,000.00', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('$1,900.00', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Infinity/)).toHaveCount(0);
    await data.set('subscriptions/weekly', { id: 'weekly', name: 'Weekly service', cost: 10, category: 'Services', frequency: 'Weekly', renewalDate: `${month}-22`, usage: 'Medium' });
    await page.getByRole('button', { name: /Import Subs/ }).click();
    const importDialog = page.getByRole('dialog', { name: 'Import Subscriptions' });
    await importDialog.getByRole('heading', { name: 'Weekly service' }).click();
    await importDialog.getByRole('button', { name: 'Import 1 Item', exact: true }).click();
    await expect(importDialog).toHaveCount(0);
    await expect.poll(async () => (await data.list('budgets')).find(b => b.category === 'Weekly service')?.limit).toBe(43.33);
    await page.reload();
    await expect(page.getByText('$1,856.67', { exact: true }).first()).toBeVisible();

});


test('existing budget can edit its income basis without changing categories or activation', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'budget-edit-income');
    const data = await financeEmulator(page, request);
    const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'envelope', budgetIncomeByMonth: { [month]: { incomeSource: 'current', manualIncome: 2000 } } });
    await data.set('budgets/food', { id: 'food', category: 'Food', limit: 100, spent: 0, month });
    await page.goto('/#/budget');
    await page.getByRole('button', { name: 'Edit Income', exact: true }).click();
    await expect(page.getByPlaceholder('Enter amount')).toHaveValue('2000');
    await page.getByPlaceholder('Enter amount').fill('2500');
    await page.getByRole('button', { name: 'Save Income', exact: true }).click();
    await expect(page.getByText('$2,500.00', { exact: true }).first()).toBeVisible();
    await expect.poll(async () => (await data.get('settings/preferences'))?.budgetIncomeByMonth?.[month]?.manualIncome).toBe(2500);
    await page.reload();
    await expect(page.getByText('$2,400.00', { exact: true }).first()).toBeVisible();
    expect((await data.get('settings/preferences')).budgetActive).toBe(true);
    expect((await data.list('budgets')).map(b => [b.id, b.limit])).toEqual([['food', 100]]);
    await page.getByRole('button', { name: 'Edit Income', exact: true }).click();
    await page.getByPlaceholder('Enter amount').fill('9000');
    await page.getByRole('button', { name: /Back/ }).click();
    await expect(page.getByText('$2,500.00', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Change Strategy', exact: true }).click();
    await expect(page.getByText('Step 1 of 4')).toBeVisible();
    await page.getByRole('button', { name: 'chevron_right', exact: true }).click();
    await page.getByRole('button', { name: 'Start Fresh', exact: true }).click();
    await expect(page.getByText('Step 1 of 4')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Choose Your Budgeting Strategy' })).toBeVisible();

});
