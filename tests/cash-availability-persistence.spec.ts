import { test, expect } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('Upcoming Bills excludes paid and credited debts and shows the remaining partial payment after reload', async ({ page, request }) => {
    test.setTimeout(60000);
    await signUp(page, 'upcoming-paid'); const data = await financeEmulator(page, request);
    const today = new Date(); const date = firstOfThisMonth();
    const dueDate = Math.min(today.getDate() + 1, new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate());
    const dueLabel = dueDate === today.getDate() ? 'Today' : 'Tomorrow';
    await data.set('debts/credit', { id: 'credit', name: 'Credited card', type: 'credit_card', balance: -60, minPayment: 500, rate: 0, dueDate });
    await data.set('debts/paid', { id: 'paid', name: 'Paid loan', type: 'loan', balance: 525, minPayment: 150, rate: 0, dueDate });
    await data.set('debts/partial', { id: 'partial', name: 'Partial loan', type: 'loan', balance: 500, minPayment: 100, rate: 0, dueDate });
    for (const [id, amount] of [['paid', 175], ['partial', 75]] as const) await data.set(`transactions/${id}`, { id, type: 'expense', linkedDebtId: id, amount, date, category: 'Debt', description: 'Synthetic payment' });
    await page.goto('/#/dashboard');
    const upcoming = page.getByRole('heading', { name: 'Upcoming Bills', exact: true }).locator('../..');
    await expect(upcoming.getByText('Partial loan', { exact: true }).locator('../..').filter({ hasText: dueLabel })).toContainText('$25');
    await expect(upcoming.getByText('Credited card', { exact: true })).toHaveCount(0);
    // Tomorrow is this month's due date; a paid loan must not be billed again.
    await expect(upcoming.getByText('Paid loan', { exact: true }).locator('../..').filter({ hasText: dueLabel })).toHaveCount(0);
    await page.reload(); await expect(upcoming.getByText('Credited card', { exact: true })).toHaveCount(0);
    await expect(upcoming.getByText('Partial loan', { exact: true }).locator('../..').filter({ hasText: dueLabel })).toContainText('$25');
    await data.set('goals/goal', { id: 'goal', name: 'Small goal', targetAmount: 500, savedAmount: 80, monthlyContribution: 0, type: 'short-term' });
    await page.goto('/#/goals'); await expect(page.getByText('of $500', { exact: true })).toBeVisible();
});

test('settled V2 plans do not revive an embedded legacy cash reservation', async ({ page, request }) => {
    test.setTimeout(60000);
    await signUp(page, 'settled-reservation'); const data = await financeEmulator(page, request);
    const plan = { id: 'plan', debtId: 'provider', userId: data.uid, merchant: 'Synthetic purchase', totalAmount: 100,
        remainingBalance: 100, status: 'active', startDate: firstOfThisMonth(), frequency: 'monthly',
        installments: [{ id: 'installment', amount: 100, dueDate: firstOfThisMonth(), status: 'pending' }] };
    await data.set('accounts/cash', { id: 'cash', name: 'Cash', type: 'checking', balance: 1000 });
    await data.set('debts/provider', { id: 'provider', name: 'Provider', type: 'bnpl', balance: 100, rate: 0, minPayment: 100, bnplPlans: [plan] });
    await data.set('debts/provider/bnpl_plans/plan', plan);
    await page.goto('/#/dashboard');
    const available = () => page.getByRole('region', { name: 'Safe To Spend' }).locator('p.text-4xl');
    await expect(available()).toHaveText('$900.00');
    for (const status of ['completed', 'refunded']) {
        await data.set('debts/provider/bnpl_plans/plan', { ...plan, status, remainingBalance: 0,
            installments: [{ ...plan.installments[0], status: status === 'completed' ? 'paid' : 'cancelled' }] });
        await expect(available()).toHaveText('$1,000.00');
        await page.reload();
        await expect(available()).toHaveText('$1,000.00');
    }
});

test('available cash agrees across pages after debt payment, earmarking and correction', async ({ page, request }) => {
    test.setTimeout(90000); page.setDefaultTimeout(10000);
    await signUp(page, 'available-cash'); const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    await data.set('accounts/cash', { id: 'cash', name: 'Available cash', type: 'checking', balance: 1175.25 });
    await data.set('debts/loan', { id: 'loan', name: 'Available loan', type: 'loan', balance: 500, rate: 0, minPayment: 150 });
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Pay Now', exact: true }).click();
    await page.getByPlaceholder('0.00').first().fill('175');
    await page.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
    await page.getByRole('dialog').locator('button[type=submit]').click();
    await expect.poll(async () => (await data.get('accounts/cash')).balance, { timeout: 20000 }).toBe(1000.25);
    const available = () => page.getByText(/Safe to Spend/).locator('../..');
    await expect(available().getByRole('heading', { name: '$1,000.25', exact: true })).toBeVisible();
    await expect(page.getByText('No budget set', { exact: true })).toBeVisible();
    await page.reload();
    await expect(available().getByRole('heading', { name: '$1,000.25', exact: true })).toBeVisible();
    await data.set('goals/goal', { id: 'goal', name: 'Earmarked cash', type: 'short-term', targetAmount: 500, savedAmount: 100, monthlyContribution: 50 });
    await expect(available().getByRole('heading', { name: '$900.25', exact: true })).toBeVisible();
    expect((await data.get('accounts/cash')).balance).toBe(1000.25);
    await page.goto('/#/dashboard');
    await expect(page.getByRole('region', { name: 'Safe To Spend' }).getByText('$900.25', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('region', { name: 'Safe To Spend' }).getByText('$900.25', { exact: true })).toBeVisible();
    await page.goto('/#/expenses');
    const payment = (await data.list('transactions'))[0];
    await page.getByText(payment.description, { exact: true }).locator('../..').getByRole('button').first().click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByPlaceholder('0.00').first().fill('200');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(async () => (await data.get('accounts/cash')).balance, { timeout: 20000 }).toBe(975.25);
    await expect(available().getByRole('heading', { name: '$875.25', exact: true })).toBeVisible();
    expect((await data.get('goals/goal')).savedAmount).toBe(100);
    expect(await data.list('transactions')).toHaveLength(1);
});

test('monthly budget balance uses selected budgets and keeps an overspend negative', async ({ page, request }) => {
    test.setTimeout(60000); page.setDefaultTimeout(10000);
    await signUp(page, 'budget-left'); const data = await financeEmulator(page, request);
    const date = firstOfThisMonth(); const month = date.slice(0, 7);
    await data.set('budgets/global', { id: 'global', category: 'Food', limit: 999, spent: 0 });
    await data.set('budgets/current', { id: 'current', category: 'Food', month, limit: 50, spent: 0 });
    await data.set('budgets/old', { id: 'old', category: 'Food', month: '2020-01', limit: 900, spent: 0 });
    await data.set('transactions/expense', { id: 'expense', amount: 75, date, type: 'expense', description: 'Food purchase', category: 'Food' });
    await data.set('transactions/refund', { id: 'refund', amount: 10, date, type: 'income', description: 'Food refund', category: 'Food' });
    await page.goto('/#/expenses');
    const card = () => page.getByText('Monthly Budget Left', { exact: true }).locator('../..');
    await expect(card().getByText('-$15.00', { exact: true })).toBeVisible();
    await expect(card().getByText('of $50.00', { exact: true })).toBeVisible();
    await page.reload();
    await expect(card().getByText('-$15.00', { exact: true })).toBeVisible();
});
