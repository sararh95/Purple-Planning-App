import { test, expect, Page, Locator } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H9, `BL-O183` (bug hunt J2, finding F3): one click on the Debt tab, while it
 * was already open, cleared the debt the form had chosen.
 *
 * - Editing a card payment: Save then removed the row's link to the card. The
 *   trigger put the card back up by the payment, the cash stayed gone, and the
 *   form said "Transaction updated successfully".
 * - A new payment from Pay Now: it saved as an ordinary expense. Cash left, the
 *   card did not go down.
 *
 * Now a click on the open tab does nothing, and the Debt tab refuses a save
 * with no debt chosen, new or edit. Clicks through the real screens, reloads,
 * and checks the numbers after the reload. Screenshots go to
 * `audit_evidence/H9/` (gitignored). The payloads the form sends are pinned in
 * `src/utils/__tests__/addExpenseSave.test.tsx`.
 *
 * Made-up data, the J2 user: Checking 2,400, Savings 5,000, Visa Rewards owes
 * 640 (minimum 35), Store Card owes 180 (minimum 25).
 */
const shot = (page: Page, name: string) => page.screenshot({ path: `audit_evidence/H9/${name}.png`, fullPage: true });

type Data = Awaited<ReturnType<typeof financeEmulator>>;

async function seed(data: Data) {
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2400 });
    await data.set('accounts/savings', { id: 'savings', name: 'Rainy Day Savings', type: 'savings', balance: 5000 });
    await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 640, rate: 22.99, minPayment: 35, dueDate: 12, creditLimit: 3000 });
    await data.set('debts/store', { id: 'store', name: 'Store Card', type: 'credit_card', balance: 180, rate: 26.99, minPayment: 25, dueDate: 20, creditLimit: 800 });
}

/** [Visa, Store, Checking, Savings] as stored. */
const balances = async (data: Data) => [
    (await data.get('debts/visa'))?.balance ?? null,
    (await data.get('debts/store'))?.balance ?? null,
    (await data.get('accounts/checking'))?.balance ?? null,
    (await data.get('accounts/savings'))?.balance ?? null,
];

/** One DebtCard on /#/expenses, the same way `card-self-pay.spec.ts` finds it. */
const card = (page: Page, name: string, other: string): Locator => page.locator('div')
    .filter({ has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) })
    .filter({ hasNot: page.getByRole('heading', { name: new RegExp(`^${other}`) }) });
const expensesSafeToSpend = (page: Page) => page.getByText(/Safe to Spend/).locator('../..').getByRole('heading').first();
const REFUSED = 'Choose the debt this payment is for. To save it as an ordinary expense, use the Expense tab.';

async function openExpenses(page: Page) {
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByRole('heading', { name: /^Visa Rewards/ }).first()).toBeVisible({ timeout: 20000 });
}

test('a click on the open Debt tab while editing a card payment keeps it a payment', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'h9-edit');
    const data = await financeEmulator(page, request);
    await seed(data);
    await openExpenses(page);
    const dialog = page.getByRole('dialog');

    // Pay the Visa minimum, $35, from Checking, with its own Pay Now button.
    await card(page, 'Visa Rewards', 'Store Card').getByRole('button', { name: 'Pay Now' }).first().click();
    await expect(dialog.getByPlaceholder('0.00').first()).toHaveValue('35', { timeout: 10000 });
    await dialog.getByPlaceholder('0.00').nth(1).fill('0');
    await dialog.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:checking');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await expect.poll(() => balances(data), { timeout: 30000 }).toEqual([605, 180, 2365, 5000]);
    const [row] = await data.list('transactions');
    expect(row).toMatchObject({ amount: 35, linkedDebtId: 'visa', sourceAccountId: 'checking' });

    // Reload, edit it, click the Debt tab that is already open, change the amount to 40.
    await openExpenses(page);
    await page.getByText(row.description, { exact: true }).first().locator('../..').getByRole('button').first().click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Save Changes' })).toBeVisible({ timeout: 10000 });
    const visaTile = dialog.locator('button').filter({ has: page.getByText('Visa Rewards', { exact: true }) });
    await expect(visaTile).toHaveAttribute('style', /background/);
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    // Still chosen: on main this click cleared it.
    await expect(visaTile).toHaveAttribute('style', /background/);
    await dialog.getByPlaceholder('0.00').first().fill('40');
    await shot(page, '01-edit-after-tab-click');
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });

    // Still a Visa payment, and Visa and Checking agree with it.
    await expect.poll(async () => {
        const current = await data.get(`transactions/${row.id}`);
        return { amount: current.amount, principalAmount: current.principalAmount ?? null, linkedDebtId: current.linkedDebtId ?? null, sourceAccountId: current.sourceAccountId ?? null };
    }, { timeout: 20000 }).toEqual({ amount: 40, principalAmount: 40, linkedDebtId: 'visa', sourceAccountId: 'checking' });
    await expect.poll(() => balances(data), { timeout: 30000 }).toEqual([600, 180, 2360, 5000]);

    // After reload: Visa owes 600 and reads "Paid $40". On main it went back to 640.
    await openExpenses(page);
    const visa = card(page, 'Visa Rewards', 'Store Card');
    await expect(visa.getByText('$600', { exact: true }).first()).toBeVisible();
    await expect(visa.getByText('Paid $40', { exact: true }).first()).toBeVisible();
    // 7,360 cash - 0 Visa (paid) - 25 Store = 7,335.
    await expect(expensesSafeToSpend(page)).toHaveText('$7,335.00');
    await shot(page, '02-expenses-after-reload');
    // Net worth: 7,360 cash - 600 - 180 = 6,580. On main it read 6,540.
    await page.goto('/#/dashboard');
    await page.reload();
    await expect(page.getByText('$6,580.00', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await shot(page, '03-dashboard-after-reload');
    expect(await data.list('transactions')).toHaveLength(1);
    expect(await balances(data)).toEqual([600, 180, 2360, 5000]);
});

test('a new payment: the open Debt tab keeps the card, and no debt chosen is refused', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'h9-new');
    const data = await financeEmulator(page, request);
    await seed(data);
    await openExpenses(page);
    const dialog = page.getByRole('dialog');
    const paidFrom = dialog.locator('select').filter({ hasText: 'No Account Linked' });

    // Add Expense, Debt tab, no debt chosen, $40 from Checking: refused, nothing written.
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    await dialog.getByPlaceholder('0.00').first().fill('40');
    await paidFrom.selectOption('account:checking');
    await dialog.locator('button[type="submit"]').click();
    await expect(page.getByText(REFUSED).first()).toBeVisible({ timeout: 10000 });
    await expect(dialog).toHaveCount(1);
    await shot(page, '04-new-no-debt-refused');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(3000);
    expect(await data.list('transactions')).toEqual([]);
    expect(await balances(data)).toEqual([640, 180, 2400, 5000]);

    // Pay Now on Visa, then click the Debt tab that is already open: still a Visa payment.
    await openExpenses(page);
    await card(page, 'Visa Rewards', 'Store Card').getByRole('button', { name: 'Pay Now' }).first().click();
    await expect(dialog.getByPlaceholder('0.00').first()).toHaveValue('35', { timeout: 10000 });
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    await expect(dialog.locator('button').filter({ has: page.getByText('Visa Rewards', { exact: true }) })).toHaveAttribute('style', /background/);
    await dialog.getByPlaceholder('0.00').nth(1).fill('0');
    await paidFrom.selectOption('account:checking');
    await shot(page, '05-pay-now-after-tab-click');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => {
        const rows = await data.list('transactions');
        return rows.map(t => ({ amount: t.amount, linkedDebtId: t.linkedDebtId ?? null, sourceAccountId: t.sourceAccountId ?? null }));
    }, { timeout: 20000 }).toEqual([{ amount: 35, linkedDebtId: 'visa', sourceAccountId: 'checking' }]);
    await expect.poll(() => balances(data), { timeout: 30000 }).toEqual([605, 180, 2365, 5000]);

    // After reload: Visa owes 605 and reads "Paid $35". 7,365 - 0 - 25 = 7,340.
    await openExpenses(page);
    const visa = card(page, 'Visa Rewards', 'Store Card');
    await expect(visa.getByText('$605', { exact: true }).first()).toBeVisible();
    await expect(visa.getByText('Paid $35', { exact: true }).first()).toBeVisible();
    await expect(expensesSafeToSpend(page)).toHaveText('$7,340.00');
    await shot(page, '06-expenses-after-reload');
    expect(await balances(data)).toEqual([605, 180, 2365, 5000]);
});
