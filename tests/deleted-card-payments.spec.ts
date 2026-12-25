import { expect, test, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/** BL-O449. A deleted card's old payments stay card payments.
 * Last month: income 1000, groceries 600 on the card, card payment 600. Spending 600, carry 400.
 * This month: income 200, lunch 50 on the card, card payment 55 with 5 interest. Spending 55.
 * Before the fix the delete turned both payments into spending: 1200 last month, carry -200, 105 this month.
 */
const pad = (value: number) => String(value).padStart(2, '0');
const month = (offset: number) => {
    const now = new Date(); const date = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
};
type Data = Awaited<ReturnType<typeof financeEmulator>>;

/** A linked card account is shown as its debt, with no Delete. A linked checking account has one. */
async function seed(page: Page, request: Parameters<typeof financeEmulator>[1], linkedAccount: boolean) {
    await signUp(page, linkedAccount ? 'deleted-card-linked' : 'deleted-card');
    const data = await financeEmulator(page, request);
    await data.set('settings/preferences', { onboardingCompleted: true, budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 1000 });
    if (linkedAccount) await data.set('accounts/visa-account', { id: 'visa-account', name: 'QA Visa account', type: 'checking', balance: 0 });
    await data.set('debts/visa', { id: 'visa', name: 'QA Visa', type: 'credit_card', balance: 0, rate: 0, minPayment: 25, ...(linkedAccount ? { linkedAccountId: 'visa-account' } : {}) });
    const rows = [
        { id: 'last-pay', type: 'income', amount: 1000, date: `${month(-1)}-01`, category: 'Salary', description: 'QA last pay', sourceAccountId: 'checking' },
        { id: 'last-buy', type: 'expense', amount: 600, date: `${month(-1)}-01`, category: 'Food', description: 'QA groceries', sourceDebtId: 'visa' },
        { id: 'last-card', type: 'expense', amount: 600, principalAmount: 600, date: `${month(-1)}-01`, category: 'Debt Repayment', description: 'QA card payment', linkedDebtId: 'visa', sourceAccountId: 'checking' },
        { id: 'this-pay', type: 'income', amount: 200, date: `${month(0)}-01`, category: 'Salary', description: 'QA this pay', sourceAccountId: 'checking' },
        { id: 'this-buy', type: 'expense', amount: 50, date: `${month(0)}-01`, category: 'Food', description: 'QA lunch', sourceDebtId: 'visa' },
        { id: 'this-card', type: 'expense', amount: 55, principalAmount: 50, date: `${month(0)}-01`, category: 'Debt Repayment', description: 'QA card payment two', linkedDebtId: 'visa', sourceAccountId: 'checking' },
    ];
    for (const row of rows) await data.set(`transactions/${row.id}`, row);
    await expect.poll(async () => [(await data.get('accounts/checking'))?.balance, (await data.get('debts/visa'))?.balance], { timeout: 120000 }).toEqual([1545, 0]);
    return { data, rows };
}

async function expectSameNumbers(page: Page, when: string) {
    await page.goto('/#/dashboard'); await page.reload();
    const stat = (label: string) => page.getByText(label, { exact: true }).locator('..').getByRole('heading');
    await expect(stat('Expenses in period'), `Dashboard spending ${when}`).toHaveText('$55', { timeout: 20000 });
    await expect(page.locator('[aria-label="Debt payments"]'), `Dashboard card payments ${when}`).toContainText('$50.00');
    await page.goto('/#/expenses');
    await expect(page.locator('[aria-label="Expense totals"] h3'), `Expenses spending ${when}`).toHaveText('$55', { timeout: 20000 });
    await page.goto('/#/budget');
    await page.getByRole('button', { name: 'Edit Income', exact: true }).click();
    const carry = page.getByRole('heading', { name: /from Last Month/ }).locator('../../..');
    await expect(carry, `Budget carry ${when}`).toContainText('Rollover from Last Month', { timeout: 20000 });
    await expect(carry, `Budget carry ${when}`).toContainText('+$400.00');
}

async function expectDeleted(data: Data, rows: { id: string }[], linkedAccount: boolean) {
    await expect.poll(() => data.get('debts/visa'), { timeout: 30000 }).toBeNull();
    if (linkedAccount) expect(await data.get('accounts/visa-account')).toBeNull();
    expect(await data.get('deletedCards/visa')).toEqual({ id: 'visa', type: 'credit_card' });
    for (const row of rows) expect(await data.get(`transactions/${row.id}`)).toMatchObject(row);
    expect((await data.get('accounts/checking')).balance).toBe(1545);
}

test('spending and the carry stay the same after a paid card is deleted on Debts (BL-O449)', async ({ page, request }) => {
    test.setTimeout(240_000); page.setDefaultTimeout(20000);
    const { data, rows } = await seed(page, request, false);
    await expectSameNumbers(page, 'before the delete');
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Debt options for QA Visa', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Debt', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect.soft(dialog).toContainText('Its past payments still do not count as spending, except for interest.');
    await dialog.getByRole('button', { name: 'Delete debt', exact: true }).click();
    await expect.poll(() => data.get('debts/visa'), { timeout: 30000 }).toBeNull();
    await expectSameNumbers(page, 'after the delete');
    await expectDeleted(data, rows, false);
});

test('spending and the carry stay the same after a card is deleted with its account (BL-O449)', async ({ page, request }) => {
    test.setTimeout(240_000); page.setDefaultTimeout(20000);
    const { data, rows } = await seed(page, request, true);
    await expectSameNumbers(page, 'before the delete');
    await page.goto('/#/dashboard');
    await page.getByRole('button', { name: 'Manage Accounts', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Manage Accounts' });
    let question = '';
    page.once('dialog', async dialog => { question = dialog.message(); await dialog.accept(); });
    await page.screenshot({ path: test.info().outputPath('accounts.png') });
    await modal.getByText('QA Visa account', { exact: true }).locator('../../..').getByTitle('Delete Account', { exact: true }).click();
    await expect.poll(() => data.get('debts/visa'), { timeout: 30000 }).toBeNull();
    expect.soft(question).toContain('Its past payments still do not count as spending, except for interest.');
    await expectSameNumbers(page, 'after the delete');
    await expectDeleted(data, rows, true);
});

test('deleting an account linked to a pay later provider names the plans and takes them too', async ({ page, request }) => {
    test.setTimeout(120_000); page.setDefaultTimeout(20000);
    await signUp(page, 'deleted-provider-linked');
    const data = await financeEmulator(page, request);
    await data.set('accounts/later', { id: 'later', name: 'QA Later account', type: 'checking', balance: 10 });
    await data.set('debts/later', { id: 'later', name: 'QA Later', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, linkedAccountId: 'later' });
    await data.set('debts/later/bnpl_plans/boots', { id: 'boots', debtId: 'later', userId: data.uid, merchant: 'QA Boots', totalAmount: 50, remainingBalance: 50,
        frequency: 'monthly', startDate: `${month(0)}-01`, status: 'active', installments: [{ id: 'one', amount: 50, dueDate: `${month(1)}-01`, status: 'pending' }] });
    await page.goto('/#/dashboard'); await page.reload();
    await page.getByRole('button', { name: 'Manage Accounts', exact: true }).click();
    let question = '';
    page.once('dialog', async dialog => { question = dialog.message(); await dialog.accept(); });
    await page.getByRole('dialog', { name: 'Manage Accounts' }).getByText('QA Later account', { exact: true }).locator('../../..').getByTitle('Delete Account', { exact: true }).click();
    await expect.poll(async () => [await data.get('accounts/later'), await data.get('debts/later'), await data.get('debts/later/bnpl_plans/boots')], { timeout: 30000 }).toEqual([null, null, null]);
    expect(question).toContain('QA Later and all its pay later plans go with it.');
    expect(await data.get('deletedCards/later')).toBeNull();
});
