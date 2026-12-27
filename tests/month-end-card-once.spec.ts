import { expect, test } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('G6 Month End saves a zero carry after a card purchase and its payment', async ({ page, request }) => {
    test.setTimeout(90000);
    const now = new Date();
    const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const month = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
    const purchaseDate = `${month}-10`;
    const paymentDate = `${month}-15`;

    await signUp(page, 'month-end-card');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Checking', type: 'checking', balance: 1000 });
    await data.set('debts/card', { id: 'card', name: 'Test Card', type: 'credit_card', balance: 0, rate: 0, minPayment: 100, dueDate: 20 });
    await data.set('budgets/groceries', { id: 'groceries', month, category: 'Groceries', limit: 100, spent: 0 });
    await data.set('transactions/paycheck', { id: 'paycheck', date: `${month}-05`, amount: 100, type: 'income', category: 'Salary', description: 'Paycheck' });

    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    const dialog = page.getByRole('dialog');
    const date = dialog.locator('input[type="date"]');
    const paidFrom = dialog.locator('select').filter({ hasText: 'No Account Linked' });
    const submit = dialog.locator('form button[type="submit"]');
    await dialog.getByPlaceholder('0.00').first().fill('100');
    await date.fill(purchaseDate);
    await dialog.getByRole('button', { name: /Groceries/ }).click();
    await paidFrom.selectOption('debt:card');
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await data.get('debts/card'))?.balance, { timeout: 20000 }).toBe(100);

    await page.getByRole('button', { name: 'Pay Now', exact: true }).first().click();
    await dialog.getByPlaceholder('0.00').first().fill('100');
    await dialog.getByPlaceholder('0.00').nth(1).fill('0');
    await date.fill(paymentDate);
    await paidFrom.selectOption('account:checking');
    await submit.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => [
        (await data.get('debts/card'))?.balance,
        (await data.get('accounts/checking'))?.balance,
    ], { timeout: 20000 }).toEqual([0, 900]);

    const rows = await data.list('transactions');
    expect(rows).toHaveLength(3);
    const purchase = rows.find(row => row.category === 'Groceries');
    const payment = rows.find(row => row.linkedDebtId === 'card');
    expect(purchase).toMatchObject({ type: 'expense', amount: 100, date: purchaseDate, sourceDebtId: 'card' });
    expect(purchase?.linkedDebtId).toBeUndefined();
    expect(payment).toMatchObject({ type: 'expense', amount: 100, date: paymentDate, linkedDebtId: 'card', sourceAccountId: 'checking', principalAmount: 100 });
    expect(payment?.sourceDebtId).toBeUndefined();

    await page.goto('/#/planning');
    await page.getByRole('button', { name: 'Previous Month' }).click();
    await page.getByRole('button', { name: /Close Month$/ }).click();
    for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
        await page.getByRole('button', { name }).click();
    }
    const totalSpend = await page.getByText('Total Spend', { exact: true }).locator('xpath=following-sibling::div[1]').innerText();
    const netResult = await page.getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]').innerText();
    console.log(`G6 browser Financial Health ${month}: Total Spend ${totalSpend}, Income less spending ${netResult}`);
    expect.soft(totalSpend, 'Total Spend').toBe('$100.00');
    expect.soft(netResult, 'Income less spending').toBe('+$0.00');

    // BASE offers a deduction instead. Finish that path to inspect the saved amounts too.
    const rollover = page.getByRole('button', { name: /Rollover Surplus/ });
    if (await rollover.isVisible()) {
        await rollover.click();
    } else {
        await page.getByRole('button', { name: /Deduct from Next Month/ }).click();
    }
    await page.getByRole('button', { name: /Next: Prepare Budgets/ }).click();
    await page.getByRole('button', { name: /Create & Review/ }).click();
    await page.getByRole('button', { name: /Confirm & Close Month/ }).click();
    const closurePath = `monthlyClosures/${month}`;
    await expect.poll(async () => (await data.get(closurePath))?.status).toBe('finalized');
    const { status, selectedAction, totalSpend: savedSpend, surplus, carryAmount } = await data.get(closurePath);
    console.log(`G6 browser closure ${month}: ${JSON.stringify({ status, selectedAction, totalSpend: savedSpend, surplus, carryAmount })}`);
    expect({ status, selectedAction, totalSpend: savedSpend, surplus, carryAmount }).toEqual({
        status: 'finalized', selectedAction: 'rollover', totalSpend: 100, surplus: 0, carryAmount: 0,
    });
});
