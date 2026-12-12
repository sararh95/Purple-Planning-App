import { test, expect } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('two tabs refunding one BNPL plan record one refund', async ({ page, context, request }) => {
    test.setTimeout(90000); page.setDefaultTimeout(10000);
    await signUp(page, 'bnpl-refund');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    await data.set('accounts/cash', { id: 'cash', name: 'Refund cash', type: 'checking', balance: 1000 });
    await data.set('debts/provider', { id: 'provider', name: 'Synthetic provider', type: 'bnpl', balance: 200, rate: 0, minPayment: 200 });
    await data.set('debts/provider/bnpl_plans/plan', { id: 'plan', userId: data.uid, merchant: 'Refund purchase', totalAmount: 200, remainingBalance: 200,
        frequency: 'monthly', startDate: date, status: 'active', installments: [
            { id: 'paid', amount: 100, dueDate: date, status: 'pending' },
            { id: 'pending', amount: 100, dueDate: date, status: 'pending' }
        ] });
    await data.set('transactions/payment', { id: 'payment', date, amount: 100, category: 'Debt', description: 'Synthetic original payment', type: 'expense',
        linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'paid', sourceAccountId: 'cash' });
    await expect.poll(async () => [(await data.get('debts/provider/bnpl_plans/plan')).remainingBalance, (await data.get('accounts/cash')).balance], { timeout: 30000 }).toEqual([100, 900]);
    const other = await context.newPage(); other.setDefaultTimeout(10000);
    for (const tab of [page, other]) {
        await tab.goto('/#/expenses');
        await tab.getByRole('button', { name: 'Plan actions for Refund purchase', exact: true }).click();
        await tab.getByRole('button', { name: 'Refund', exact: true }).click();
        await expect(tab.getByRole('heading', { name: 'Refund Plan', exact: true })).toBeVisible();
        // B6: the payment came from Refund cash, so that is where it goes back.
        await expect(tab.getByText('$100.00 back to Refund cash', { exact: true })).toBeVisible();
    }
    await data.blockTransactionWrites(true);
    try {
        await page.getByRole('button', { name: 'Refund', exact: true }).click();
        await expect(page.getByText('Could not record refund. Please retry.', { exact: true })).toBeVisible();
        await expect(page.getByRole('heading', { name: 'Refund Plan', exact: true })).toBeVisible();
        expect((await data.list('transactions')).filter(row => row.isPlanRefund)).toHaveLength(0);
        expect((await data.get('debts/provider/bnpl_plans/plan')).status).toBe('active');
        expect((await data.get('accounts/cash')).balance).toBe(900);
    } finally { await data.blockTransactionWrites(false); }
    await Promise.all([page, other].map(tab => tab.getByRole('button', { name: 'Refund', exact: true }).click()));
    for (const tab of [page, other]) await expect(tab.getByRole('heading', { name: 'Refund Plan', exact: true })).toHaveCount(0);
    await expect.poll(async () => (await data.get('debts/provider/bnpl_plans/plan')).status, { timeout: 30000 }).toBe('refunded');
    const refunds = (await data.list('transactions')).filter(row => row.type === 'income');
    expect(refunds).toHaveLength(1);
    expect(refunds[0].amount).toBe(100);
    await expect.poll(async () => (await data.get('accounts/cash')).balance, { timeout: 30000 }).toBe(1000);
    await other.close();
    await page.reload();
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await expect(page.getByText('Refunded', { exact: true })).toBeVisible();
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
    await page.goto('/#/income');
    await page.getByText('BNPL Refund: Refund purchase', { exact: true }).locator('../..').getByRole('button').first().click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => [(await data.get('accounts/cash')).balance, (await data.get('debts/provider/bnpl_plans/plan')).remainingBalance], { timeout: 15000 }).toEqual([900, 100]);
    expect((await data.get('debts/provider/bnpl_plans/plan')).status).toBe('active');
    expect((await data.get('debts/provider/bnpl_plans/plan')).installments[1].status).toBe('pending');
});

test('zero-paid cancellation and completed-plan refund remain visible and reversible after reload', async ({ page, request }) => {
    test.setTimeout(90000); page.setDefaultTimeout(10000);
    await signUp(page, 'bnpl-history');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    await data.set('accounts/cash', { id: 'cash', name: 'History cash', type: 'checking', balance: 1000 });
    await data.set('debts/provider', { id: 'provider', name: 'History provider', type: 'bnpl', balance: 200, rate: 0, minPayment: 200 });
    await data.set('debts/provider/bnpl_plans/plan', { id: 'plan', userId: data.uid, merchant: 'History purchase', totalAmount: 200, remainingBalance: 200,
        frequency: 'monthly', startDate: date, status: 'active', installments: [{ id: 'one', amount: 200, dueDate: date, status: 'pending' }] });
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Plan actions for History purchase', exact: true }).click();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(page.getByText('You have not paid anything yet, so no money is credited back.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Refund Plan', exact: true })).toHaveCount(0);
    await expect.poll(async () => (await data.get('debts/provider')).balance, { timeout: 15000 }).toBe(0);
    expect((await data.list('transactions')).filter(row => row.type === 'income')).toHaveLength(0);
    expect((await data.get('accounts/cash')).balance).toBe(1000);
    await page.reload();
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Undo refund', exact: true }).click();
    await expect.poll(async () => (await data.get('debts/provider')).balance, { timeout: 15000 }).toBe(200);
    expect(await data.list('transactions')).toHaveLength(0);
    await data.set('transactions/payment', { id: 'payment', date, amount: 200, category: 'Debt', description: 'Synthetic completed payment', type: 'expense', linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'one', sourceAccountId: 'cash' });
    await expect.poll(async () => [(await data.get('accounts/cash')).balance, (await data.get('debts/provider/bnpl_plans/plan')).status], { timeout: 20000 }).toEqual([800, 'completed']);
    await page.reload();
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await expect(page.getByText('Completed', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Refund completed plan', exact: true }).click();
    await expect(page.getByText('$200.00 back to History cash', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect.poll(async () => [(await data.get('accounts/cash')).balance, (await data.get('debts/provider/bnpl_plans/plan')).status], { timeout: 20000 }).toEqual([1000, 'refunded']);
    expect((await data.list('transactions')).filter(row => row.type === 'income')).toHaveLength(1);
    await page.reload();
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await page.getByRole('button', { name: 'Undo refund', exact: true }).click();
    await expect.poll(async () => [(await data.get('accounts/cash')).balance, (await data.get('debts/provider/bnpl_plans/plan')).status], { timeout: 20000 }).toEqual([800, 'completed']);
    await page.reload();
    expect((await data.get('debts/provider')).balance).toBe(0);
    expect((await data.list('transactions')).filter(row => row.isPlanRefund)).toHaveLength(0);
});
