import { test, expect } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('reschedule refusal and concurrent date changes preserve the persisted schedule', async ({ page, context, request }) => {
    test.setTimeout(90000); page.setDefaultTimeout(10000);
    await signUp(page, 'bnpl-reschedule');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    const planPath = 'debts/provider/bnpl_plans/plan';
    const plan = { id: 'plan', userId: data.uid, merchant: 'Reschedule purchase', totalAmount: 200, remainingBalance: 200,
        frequency: 'monthly', startDate: date, status: 'active', installments: [
            { id: 'one', amount: 100, dueDate: date, status: 'pending' }, { id: 'two', amount: 100, dueDate: `${date.slice(0, 7)}-15`, status: 'pending' }
        ] };
    await data.set('accounts/cash', { id: 'cash', name: 'Reschedule cash', type: 'checking', balance: 1000 });
    await data.set('debts/provider', { id: 'provider', name: 'Reschedule provider', type: 'bnpl', balance: 200, rate: 0, minPayment: 200 });
    await data.set(planPath, plan);
    const other = await context.newPage(); other.setDefaultTimeout(10000);
    // Relative to today: a fixed date breaks the month it equals the seeded due date.
    const monthsAhead = (n: number) => { const d = new Date(`${date}T00:00:00`); d.setMonth(d.getMonth() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`; };
    const nextDates = [monthsAhead(1), monthsAhead(2)];
    for (const [index, tab] of [page, other].entries()) {
        await tab.goto('/#/expenses');
        await tab.getByText('Reschedule purchase', { exact: true }).click();
        await tab.getByTitle('Installment options', { exact: true }).nth(index).click();
        await tab.getByRole('button', { name: 'Reschedule', exact: true }).click();
        await tab.getByLabel('New due date').fill(nextDates[index]);
    }
    // Going offline refuses the transaction without removing the plan from the
    // live userId query (changing ownership could unmount its open dialog).
    await context.setOffline(true);
    try {
        await page.getByRole('button', { name: 'Move Date', exact: true }).click();
        await expect(page.getByText('Could not reschedule that installment. Please retry.', { exact: true })).toBeVisible({ timeout: 20000 });
        await expect(page.getByRole('heading', { name: 'Reschedule Installment' })).toBeVisible();
        expect((await data.get(planPath)).installments).toEqual(plan.installments);
    } finally { await context.setOffline(false); }
    await Promise.all([page, other].map(tab => tab.getByRole('button', { name: 'Move Date', exact: true }).click()));
    for (const tab of [page, other]) await expect(tab.getByRole('heading', { name: 'Reschedule Installment' })).toHaveCount(0);
    await expect.poll(async () => (await data.get(planPath)).installments.map((row: any) => row.dueDate)).toEqual(nextDates);
    expect((await data.get(planPath)).installments.map((row: any) => row.originalDueDate)).toEqual([date, `${date.slice(0, 7)}-15`]);
    await other.close();
    await page.reload();
    expect((await data.get(planPath)).remainingBalance).toBe(200);
    expect((await data.get('debts/provider')).balance).toBe(200);
    expect((await data.get('accounts/cash')).balance).toBe(1000);
    expect(await data.list('transactions')).toHaveLength(0);
});
