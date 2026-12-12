import { test, expect, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// BL-O208–212, copied from the coordinator's J6 reproduction. Synthetic emulator data.
const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const month = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const earlier = new Date(now.getFullYear(), now.getMonth() - 1, 15);
const lastMonth = `${earlier.getFullYear()}-${pad(earlier.getMonth() + 1)}`;
const active = { budgetActive: true, budgetStrategy: 'zero-based' };
const money = (page: Page) => page.locator('main').getByText(/^-?\$[\d,]+(\.\d\d)?$/).allTextContents();

test('BL-O208: opening the inline editor keeps the limit saved in the dialog', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j6-o208');
    const data = await financeEmulator(page, request);
    await data.set('settings/preferences', active);
    await data.set(`budgets/food`, { id: 'food', category: 'Food', month, limit: 400, spent: 0 });
    await page.goto(`/#/budget?month=${month}`);
    await page.reload();
    await expect(page.getByText('Food').first()).toBeVisible({ timeout: 20000 });
    await page.getByTitle('Edit Budget').first().click({ force: true });
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByPlaceholder('0.00').first().fill('500');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await expect.poll(async () => (await data.get('budgets/food'))?.limit, { timeout: 15000 }).toBe(500);

    await page.getByText('Target', { exact: false }).first().click();
    const input = page.locator('input[type="number"]').first();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue('500');
    console.log(`O208 editor opens with ${await input.inputValue()}`);
    await page.getByText('Essential expenses for survival.').click();
    await page.waitForTimeout(2000);
    const limit = (await data.get('budgets/food'))?.limit;
    console.log(`O208 limit after click away=${limit}`);
    expect(limit).toBe(500);
});

test('BL-O209: the wizard counts debts, so it does not approve a deficit', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j6-o209');
    const data = await financeEmulator(page, request);
    await data.set('debts/loan', { id: 'loan', name: 'Car Loan', type: 'loan', balance: 10000, rate: 6, minPayment: 300, dueDate: 15 });
    await page.goto('/#/budget');
    await page.getByRole('heading', { name: /Zero/ }).first().click({ timeout: 20000 });
    await page.getByPlaceholder('Enter amount').fill('3000');
    await page.getByRole('button', { name: /Continue to Expenses/ }).click();
    await expect(page.getByText('Step 3 of 4')).toBeVisible({ timeout: 15000 });
    for (const [id, limit] of [['food', 400], ['rent', 2300], ['fun', 100]] as const) {
        await data.set(`budgets/${id}`, { id, category: id, month, limit, spent: 0 });
    }
    await expect(page.getByText('$3,100.00', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await page.waitForTimeout(1500);
    const figures = await money(page);
    const review = page.getByRole('button', { name: /Review Budget/ });
    console.log(`O209 figures=${JSON.stringify(figures)} reviewDisabled=${await review.isDisabled()}`);
    await page.screenshot({ path: 'audit_evidence/J6/O209-wizard.png', fullPage: true });
    expect(figures).toContain('-$100.00');
    await expect(review).toBeDisabled();
});

test('BL-O210: a deficit stops Finish & Save Budget', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j6-o210');
    const data = await financeEmulator(page, request);
    await data.set('settings/preferences', { ...active, budgetIncomeByMonth: { [month]: { manualIncome: 3000 } } });
    for (const [id, limit] of [['food', 400], ['rent', 2600], ['fun', 100]] as const) {
        await data.set(`budgets/${id}`, { id, category: id, month, limit, spent: 0 });
    }
    await page.goto(`/#/budget?month=${month}`);
    await page.reload();
    await expect(page.getByText('Budget Limit Exceeded')).toBeVisible({ timeout: 20000 });
    const finish = page.getByRole('button', { name: /Finish & Save Budget/ });
    await expect(finish).toBeVisible();
    const statusSeen = await page.evaluate(() => JSON.stringify(window.status));
    console.log(`O210 disabled=${await finish.isDisabled()} window.status=${statusSeen}`);
    await page.screenshot({ path: 'audit_evidence/J6/O210-deficit.png', fullPage: true });
    await expect(finish).toBeDisabled();
});

test('BL-O211: a budget row shows cents, including how much is over', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j6-o211');
    const data = await financeEmulator(page, request);
    await data.set('settings/preferences', active);
    await data.set('budgets/food', { id: 'food', category: 'Food', month, limit: 100.10, spent: 100.30 });
    await data.set('transactions/shop', { id: 'shop', description: 'Shop', amount: 100.30, type: 'expense', category: 'Food', date: `${month}-02`, isRecurring: false });
    await page.goto(`/#/budget?month=${month}`);
    await page.reload();
    await expect(page.getByText('Over Budget', { exact: false }).first()).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(1500);
    const over = await page.getByText(/ over$/).first().textContent();
    console.log(`O211 row says "${over}"`);
    await page.screenshot({ path: 'audit_evidence/J6/O211-cents.png', fullPage: true });
    expect(over).toBe('$0.20 over');
});

test('BL-O212: a past month\'s row counts and lists that month\'s activity', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j6-o212');
    const data = await financeEmulator(page, request);
    await data.set('settings/preferences', active);
    await data.set('budgets/food-old', { id: 'food-old', category: 'Food', month: lastMonth, limit: 200, spent: 50 });
    await data.set('budgets/food', { id: 'food', category: 'Food', month, limit: 200, spent: 80 });
    await data.set('transactions/a', { id: 'a', description: 'Earlier shop one', amount: 20, type: 'expense', category: 'Food', date: `${lastMonth}-10`, isRecurring: false });
    await data.set('transactions/b', { id: 'b', description: 'Earlier shop two', amount: 30, type: 'expense', category: 'Food', date: `${lastMonth}-11`, isRecurring: false });
    await data.set('transactions/c', { id: 'c', description: 'This month shop', amount: 80, type: 'expense', category: 'Food', date: `${month}-02`, isRecurring: false });
    await page.goto(`/#/budget?month=${lastMonth}`);
    await page.reload();
    const count = page.getByText(/^\d+ transactions?/).first();
    await expect(count).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(1500);
    const shown = await count.textContent();
    console.log(`O212 row says "${shown}" on ${lastMonth}`);
    await page.screenshot({ path: 'audit_evidence/J6/O212-month.png', fullPage: true });
    expect(shown?.trim().startsWith('2 transactions')).toBe(true);
});
