import { test, expect } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('BNPL Pay debits selected cash once across tabs, date edits, refund undo and payment deletion', async ({ page, context, request }) => {
    test.setTimeout(150000); page.setDefaultTimeout(15000);
    await signUp(page, 'bnpl-cash');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    const next = new Date(); next.setDate(1); next.setMonth(next.getMonth() + 1);
    const nextDate = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}-05`;
    await data.set('accounts/cash', { id: 'cash', name: 'QA Checking', type: 'checking', balance: 990.25 });
    await data.set('accounts/other', { id: 'other', name: 'Other cash', type: 'savings', balance: 0 });
    await data.set('goals/goal', { id: 'goal', name: 'QA reserve', targetAmount: 500, savedAmount: 80, monthlyContribution: 0, type: 'short-term' });
    await data.set('debts/provider', { id: 'provider', name: 'QA BNPL', type: 'bnpl', balance: 120, rate: 0, minPayment: 60 });
    await data.set('debts/provider/bnpl_plans/plan', { id: 'plan', userId: data.uid, merchant: 'QA Laptop', totalAmount: 120, remainingBalance: 120,
        frequency: 'monthly', startDate: date, status: 'active', installments: [
            { id: 'one', amount: 60, dueDate: date, status: 'pending' }, { id: 'two', amount: 60, dueDate: nextDate, status: 'pending' }
        ] });
    const available = () => page.getByRole('region', { name: 'Safe To Spend', exact: true });
    await page.goto('/#/dashboard'); await expect(available().getByText('$850.25', { exact: true })).toBeVisible();
    const other = await context.newPage();
    for (const tab of [page, other]) {
        await tab.goto('/#/expenses');
        await tab.getByText('QA Laptop', { exact: true }).click();
        await tab.getByRole('button', { name: 'Pay', exact: true }).first().click();
        await expect(tab.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled();
        await tab.getByLabel('Pay from account').selectOption('cash');
    }
    await Promise.all([page, other].map(tab => tab.getByRole('button', { name: 'Confirm', exact: true }).click()));
    for (const tab of [page, other]) await expect(tab.getByRole('heading', { name: 'Record Payment' })).toHaveCount(0);
    await expect.poll(async () => (await data.list('transactions')).length, { timeout: 30000 }).toBe(1);
    const balances = async () => [(await data.get('accounts/cash')).balance, (await data.get('accounts/other')).balance, (await data.get('debts/provider/bnpl_plans/plan')).remainingBalance];
    await expect.poll(balances, { timeout: 30000 }).toEqual([930.25, 0, 60]);
    const payments = await data.list('transactions'); expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ amount: 60, sourceAccountId: 'cash', linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'one' });
    await other.close();
    await page.goto('/#/dashboard'); await page.reload();
    await expect(available().getByText('$850.25', { exact: true })).toBeVisible();
    await page.goto('/#/expenses');
    const menu = () => page.getByText('BNPL Payment: QA Laptop', { exact: true }).locator('../..').getByRole('button').first();
    await menu().click(); await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('dialog').locator('input[type="date"]').fill(`${date.slice(0, 7)}-02`);
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(async () => (await data.get(`transactions/${payments[0].id}`)).date).toBe(`${date.slice(0, 7)}-02`);
    expect((await data.get(`transactions/${payments[0].id}`)).sourceAccountId).toBe('cash');
    await expect.poll(balances).toEqual([930.25, 0, 60]);
    for (const [account, expected] of [['other', [990.25, -60, 60]], ['cash', [930.25, 0, 60]]] as const) {
        await menu().click(); await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await page.getByRole('dialog').locator('select').filter({ hasText: 'No Account Linked' }).selectOption(`account:${account}`);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(balances, { timeout: 30000 }).toEqual([...expected]);
        expect((await data.get(`transactions/${payments[0].id}`)).sourceAccountId).toBe(account);
        expect(await data.list('transactions')).toHaveLength(1);
    }
    await page.getByRole('button', { name: 'Plan actions for QA Laptop', exact: true }).click();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(page.getByText('$60.00 back to QA Checking', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect.poll(balances, { timeout: 30000 }).toEqual([990.25, 0, 0]);
    await page.reload(); await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await page.getByRole('button', { name: 'Undo refund', exact: true }).click();
    await expect.poll(balances, { timeout: 30000 }).toEqual([930.25, 0, 60]);
    await menu().click(); page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(balances, { timeout: 30000 }).toEqual([990.25, 0, 120]);
    expect(await data.list('transactions')).toHaveLength(0);
    expect((await data.get('debts/provider/bnpl_plans/plan')).installments[0].status).toBe('pending');
    await page.goto('/#/dashboard'); await page.reload();
    await expect(available().getByText('$850.25', { exact: true })).toBeVisible();
});
