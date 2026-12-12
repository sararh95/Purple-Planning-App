import { expect, test } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/** H3 / BL-O152. Synthetic fixture records, real UI transaction saves.
 * Hand calculation (all in the selected current month):
 * dinner charged to card 30 + card interest (30 - 25) + loan 50 + BNPL 20 = 105 spending.
 * Card principal = 25, shown on Debt payments, never added to spending.
 * Income 200 - spending 105 = 95 Net Savings; 95 / 200 = 47.5%, displayed as 48%.
 * Full transaction amounts remain 30 + 30 + 50 + 20 = 130.
 * Cash starts 1000, receives 200, pays 30 + 50 + 20 = 100: ends 1100.
 * Card starts 100, charged 30, paid principal 25: ends 105.
 * Loan starts 500, paid principal 45: ends 455. BNPL 80 - 20 = 60.
 * Do not run against production. Screenshots are for Sara's browser review.
 */
const shot = (name: string) => ({ path: `audit_evidence/H3/${name}.png`, fullPage: true });

test('card principal has its own line after reload; purchases, interest, loans and BNPL count as spending', async ({ page, request }) => {
    test.setTimeout(180_000);
    await signUp(page, 'h3-card-payment');
    const data = await financeEmulator(page, request);
    const date = firstOfThisMonth();
    const anchor = new Date(`${date}T12:00:00`);
    const monthDate = (offset: number) => {
        const d = new Date(anchor.getFullYear(), anchor.getMonth() + offset, 1);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    };
    await data.set('accounts/cash', { id: 'cash', name: 'Mock Checking', type: 'checking', balance: 1000 });
    await data.set('debts/card', { id: 'card', name: 'Mock H3 Card', type: 'credit_card', balance: 100, rate: 0, minPayment: 30, dueDate: 1 });
    await data.set('debts/loan', { id: 'loan', name: 'Mock H3 Loan', type: 'loan', balance: 500, rate: 0, minPayment: 50, dueDate: 1 });
    await data.set('debts/bnpl', { id: 'bnpl', name: 'Mock H3 BNPL', type: 'bnpl', balance: 80, rate: 0, minPayment: 20 });
    await data.set('debts/bnpl/bnpl_plans/plan', {
        id: 'plan', debtId: 'bnpl', userId: data.uid, merchant: 'Mock H3 Shoes',
        totalAmount: 80, remainingBalance: 80, frequency: 'monthly', startDate: date, status: 'active',
        installments: [0, 1, 2, 3].map(i => ({ id: `installment-${i}`, dueDate: monthDate(i), amount: 20, status: 'pending' })),
    });
    await data.set('transactions/paycheck', {
        id: 'paycheck', type: 'income', amount: 200, category: 'Salary', description: 'Mock paycheck', date, sourceAccountId: 'cash',
    });
    await expect.poll(async () => (await data.get('accounts/cash'))?.balance, { timeout: 30000 }).toBe(1200);

    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    let dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('0.00').first().fill('30');
    await dialog.getByPlaceholder('Optional notes...').fill('Mock H3 dinner');
    await dialog.locator('input[type="date"]').fill(date);
    await dialog.locator('select').filter({ hasText: 'No Account Linked' }).selectOption({ label: 'Mock H3 Card (Credit)' });
    await dialog.locator('form button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await expect.poll(async () => (await data.get('debts/card'))?.balance, { timeout: 30000 }).toBe(130);
    await page.reload();
    await expect(page.locator('[aria-label="Expense totals"] h3')).toHaveText('$30', { timeout: 20000 });
    await expect(page.locator('[aria-label="Expense totals"]')).toContainText('Debt payments$0.00');
    await page.screenshot(shot('01-dinner-after-reload'));

    // Every payment goes through Add Expense's real Debt tab. No hand-made payment rows.
    for (const payment of [
        { name: 'Mock H3 Card', id: 'card', amount: '30', interest: '5', spending: '$35', principal: 25 },
        { name: 'Mock H3 Loan', id: 'loan', amount: '50', interest: '5', spending: '$85', principal: 45 },
        { name: 'Mock H3 BNPL', id: 'bnpl', amount: '20', interest: null, spending: '$105', principal: 20 },
    ]) {
        await page.getByRole('button', { name: 'Add Expense' }).first().click();
        dialog = page.getByRole('dialog');
        await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
        await dialog.locator('button').filter({ has: page.getByText(payment.name, { exact: true }) }).click();
        if (payment.interest === null) {
            await dialog.getByLabel('BNPL installment', { exact: true }).selectOption({ index: 1 });
        } else {
            await dialog.getByPlaceholder('0.00').first().fill(payment.amount);
            await dialog.getByPlaceholder('0.00').nth(1).fill(payment.interest);
        }
        await dialog.locator('input[type="date"]').fill(date);
        await dialog.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
        await dialog.locator('form button[type="submit"]').click();
        await expect(dialog).toHaveCount(0, { timeout: 15000 });
        await expect.poll(async () => {
            const row = (await data.list('transactions')).find(t => t.linkedDebtId === payment.id);
            return row ? { type: row.type, amount: row.amount, principal: row.principalAmount ?? row.amount, source: row.sourceAccountId } : null;
        }, { timeout: 30000 }).toEqual({ type: 'expense', amount: Number(payment.amount), principal: payment.principal, source: 'cash' });
        await page.reload();
        await expect(page.locator('[aria-label="Expense totals"] h3')).toHaveText(payment.spending, { timeout: 20000 });
        await expect(page.locator('[aria-label="Expense totals"]')).toContainText('Debt payments$25.00');
        await page.screenshot(shot(`02-${payment.id}-payment-after-reload`));
    }

    const spendingBreakdown = () => page.locator('div').filter({ has: page.getByRole('heading', { name: 'Spending Breakdown', exact: true }) }).filter({ has: page.getByText('Total', { exact: true }) }).last();
    await expect(spendingBreakdown()).toContainText('$105');
    await page.screenshot(shot('03-expenses-final-after-reload'));

    await page.goto('/#/dashboard');
    await page.reload();
    const stat = (label: string) => page.getByText(label, { exact: true }).locator('..').getByRole('heading');
    await expect(stat('Expenses in period')).toHaveText('$105', { timeout: 20000 });
    await expect(stat('Net Savings')).toHaveText('$95');
    await expect(page.locator('[aria-label="Debt payments"]')).toContainText('$25.00');
    await expect(page.getByText('Savings Rate', { exact: true }).locator('..')).toContainText('48%');
    await expect(spendingBreakdown()).toContainText('$105');
    // The rightmost Cash Flow point is this month. Hover its SVG area to read real data.
    const cashFlow = page.getByRole('heading', { name: 'Cash Flow Trend', exact: true }).locator('../../..');
    const plot = cashFlow.locator('.recharts-wrapper');
    await expect(plot).toBeVisible();
    const box = await plot.boundingBox();
    expect(box).not.toBeNull();
    await plot.hover({ position: { x: box!.width - 40, y: box!.height / 2 } });
    const tooltip = cashFlow.locator('.recharts-tooltip-wrapper');
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toContainText('$200');
    await expect(tooltip).toContainText('$105');
    await expect(tooltip).toContainText('$95');
    await page.screenshot(shot('04-dashboard-final-after-reload'));

    await page.goto('/#/ai-hub');
    await page.reload();
    await expect(page.getByText('48% of income saved this month', { exact: true })).toBeVisible({ timeout: 20000 });
    await page.screenshot(shot('05-ai-hub-after-reload'));

    // Display changes must not alter balances or stored transaction amounts.
    await expect.poll(async () => (await data.get('accounts/cash'))?.balance, { timeout: 30000 }).toBe(1100);
    await expect.poll(async () => (await data.get('debts/card'))?.balance).toBe(105);
    await expect.poll(async () => (await data.get('debts/loan'))?.balance).toBe(455);
    await expect.poll(async () => (await data.get('debts/bnpl'))?.balance).toBe(60);
    const rows = await data.list('transactions');
    expect(rows.filter(t => t.type === 'expense').map(t => t.amount).sort((a, b) => a - b)).toEqual([20, 30, 30, 50]);
    const dinner = rows.find(t => t.description === 'Mock H3 dinner')!;
    expect(dinner.sourceDebtId).toBe('card');
    expect(dinner.linkedDebtId).toBeUndefined();
});
