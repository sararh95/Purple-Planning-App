import { test, expect, Page, Locator } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H13, `BL-O186`: the app asks only for what a debt owes (Sara, Nov 4).
 * Hunt J2 finding F1, `docs/bug-hunt/hunts/J2-cards.md`.
 *
 * The month's ask was `max(minimum, target)` with no cap at the balance. A card
 * owing $20 with a $25 minimum asked for $25 on every screen; a card owing $220
 * with a $300 target asked for $300, and after a $100 payment Pay Rest offered
 * $200 when $120 was owed.
 *
 * Made-up data from the hunt report: Checking 2,400, Savings 5,000, Visa owes
 * 640 (minimum 35, due the 12th), Store Card minimum 25, due the 20th. Clicks
 * through Expenses, Dashboard and Budget, reloads, and checks the numbers after
 * each reload. Screenshots go to `audit_evidence/H13/` (gitignored) for the
 * coordinator. The rule itself is pinned in `onlyWhatIsOwed.test.ts`.
 */
const shot = (page: Page, name: string) => page.screenshot({ path: `audit_evidence/H13/${name}.png`, fullPage: true });

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const thisMonth = () => ymd(new Date()).slice(0, 7);
const lastMonth = () => { const now = new Date(); return ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)).slice(0, 7); };

type Data = Awaited<ReturnType<typeof financeEmulator>>;

async function seed(data: Data, store: Record<string, unknown>) {
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('budgets/food', { id: 'food', category: 'Food', month: thisMonth(), limit: 0, spent: 0 });
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2400 });
    await data.set('accounts/savings', { id: 'savings', name: 'Rainy Day Savings', type: 'savings', balance: 5000 });
    await data.set('debts/visa', { id: 'visa', name: 'Visa Rewards', type: 'credit_card', balance: 640, rate: 22.99, minPayment: 35, dueDate: 12, creditLimit: 3000 });
    await data.set('debts/store', { id: 'store', name: 'Store Card', type: 'credit_card', rate: 26.99, minPayment: 25, dueDate: 20, creditLimit: 800, ...store });
}

/** [Visa, Store, Checking, Savings] as stored. */
const balances = async (data: Data) => [
    (await data.get('debts/visa'))?.balance ?? null,
    (await data.get('debts/store'))?.balance ?? null,
    (await data.get('accounts/checking'))?.balance ?? null,
    (await data.get('accounts/savings'))?.balance ?? null,
];

/** One DebtCard on /#/expenses, the way `card-self-pay.spec.ts` finds it. */
const storeCard = (page: Page): Locator => page.locator('div')
    .filter({ has: page.getByRole('heading', { name: /^Store Card/ }) })
    .filter({ hasNot: page.getByRole('heading', { name: /^Visa Rewards/ }) });
const expensesSafeToSpend = (page: Page) => page.getByText(/Safe to Spend/).locator('../..').getByRole('heading').first();
const dashboardSafeToSpend = (page: Page) => page.getByRole('region', { name: 'Safe To Spend' }).locator('p.text-4xl');
const upcomingStore = (page: Page) => page.getByRole('heading', { name: 'Upcoming Bills', exact: true }).locator('../..')
    .getByText('Store Card', { exact: true }).locator('../..');
const budgetTarget = (page: Page, name: string) => page.locator('div.border-l-4')
    .filter({ has: page.getByRole('heading', { name, exact: true }) }).getByText('Target', { exact: true }).locator('..');

async function openExpenses(page: Page) {
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByRole('heading', { name: /^Store Card/ }).first()).toBeVisible({ timeout: 20000 });
}
async function openDashboard(page: Page) {
    await page.goto('/#/dashboard');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Upcoming Bills', exact: true })).toBeVisible({ timeout: 20000 });
}
/** The Budget page reads `?month=` once, on mount, so reload after the hash changes. */
async function openBudget(page: Page, month: string) {
    await page.goto(`/#/budget?month=${month}`);
    await page.reload();
    await expect(page.getByText('Priority Payments (Auto-Calculated)')).toBeVisible({ timeout: 20000 });
}

/** Open Pay Now or Pay Rest on the Store Card and return the prefilled amount. */
async function openPay(page: Page, label: 'Pay Now' | 'Pay Rest') {
    await storeCard(page).getByRole('button', { name: label, exact: true }).first().click();
    const amount = page.getByRole('dialog').getByPlaceholder('0.00').first();
    await expect(amount).toBeVisible({ timeout: 10000 });
    return amount;
}

test('[F1a] a card that owes $20 with a $25 minimum asks for $20 on every screen', async ({ page, request }) => {
    test.setTimeout(180_000);
    await signUp(page, 'h13-f1a');
    const data = await financeEmulator(page, request);
    await seed(data, { balance: 20 });

    // Expenses: 7,400 cash - 35 Visa - 20 Store = 7,345. Pay Now offers 20.
    await openExpenses(page);
    await expect(expensesSafeToSpend(page)).toHaveText('$7,345.00');
    await expect(await openPay(page, 'Pay Now')).toHaveValue('20');
    await shot(page, 'F1a-01-pay-now-prefill');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Dashboard: the same Safe-to-Spend, and one Store bill of $20.
    await openDashboard(page);
    await expect(dashboardSafeToSpend(page)).toHaveText('$7,345.00');
    await expect(upcomingStore(page)).toHaveCount(1);
    await expect(upcomingStore(page).getByText('$20', { exact: true })).toBeVisible();
    await shot(page, 'F1a-02-dashboard-after-reload');

    // Budget, this month: the Store row's limit is $20; with Visa, $55.
    await openBudget(page, thisMonth());
    await expect(budgetTarget(page, 'Store Card')).toHaveText(/Target\s*\$20$/);
    await expect(page.getByText('Total: $55.00', { exact: true })).toBeVisible();
    await shot(page, 'F1a-03-budget-this-month');

    // Budget, last month: a past month keeps its plan. Today's balance does not change it.
    await openBudget(page, lastMonth());
    await expect(budgetTarget(page, 'Store Card')).toHaveText(/Target\s*\$25$/);
    await shot(page, 'F1a-04-budget-last-month');

    // Reload Expenses once more: nothing moved, nothing was written.
    await openExpenses(page);
    await expect(expensesSafeToSpend(page)).toHaveText('$7,345.00');
    await shot(page, 'F1a-05-expenses-after-reload');
    expect(await balances(data)).toEqual([640, 20, 2400, 5000]);
    expect(await data.list('transactions')).toHaveLength(0);
});

test('[F1b] a card that owes $220 with a $300 target asks for $220, then the $120 left after paying $100', async ({ page, request }) => {
    test.setTimeout(180_000);
    await signUp(page, 'h13-f1b');
    const data = await financeEmulator(page, request);
    await seed(data, { balance: 220, targetPayment: 300 });

    // Before: 7,400 - 35 - 220 = 7,145. Upcoming Bills and Budget say $220.
    await openDashboard(page);
    await expect(dashboardSafeToSpend(page)).toHaveText('$7,145.00');
    await expect(upcomingStore(page)).toHaveCount(1);
    await expect(upcomingStore(page).getByText('$220', { exact: true })).toBeVisible();
    await openBudget(page, thisMonth());
    await expect(budgetTarget(page, 'Store Card')).toHaveText(/Target\s*\$220$/);
    await shot(page, 'F1b-01-budget-before');

    // Pay Now offers $220. Pay $100 of it from Checking, no interest.
    await openExpenses(page);
    await expect(expensesSafeToSpend(page)).toHaveText('$7,145.00');
    const amount = await openPay(page, 'Pay Now');
    await expect(amount).toHaveValue('220');
    await amount.fill('100');
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('0.00').nth(1).fill('0');
    await dialog.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:checking');
    await shot(page, 'F1b-02-pay-100');
    await dialog.locator('button[type="submit"]').click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await expect.poll(() => balances(data), { timeout: 30000 }).toEqual([640, 120, 2300, 5000]);
    const rows = await data.list('transactions');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ amount: 100, linkedDebtId: 'store', sourceAccountId: 'checking' });

    // After reload: 7,300 - 35 - 120 = 7,145. The card says $120 left, and Pay Rest offers $120, not $200.
    await openExpenses(page);
    await expect(expensesSafeToSpend(page)).toHaveText('$7,145.00');
    await expect(storeCard(page).getByText(/\$100 of \$220 paid/).first()).toBeVisible();
    await expect(await openPay(page, 'Pay Rest')).toHaveValue('120');
    await shot(page, 'F1b-03-pay-rest-prefill-after-reload');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Dashboard after reload: the same Safe-to-Spend, and one Store bill of $120.
    await openDashboard(page);
    await expect(dashboardSafeToSpend(page)).toHaveText('$7,145.00');
    await expect(upcomingStore(page)).toHaveCount(1);
    await expect(upcomingStore(page).getByText('$120', { exact: true })).toBeVisible();
    await shot(page, 'F1b-04-dashboard-after-reload');

    // Budget after reload: the month asked $220 in all, $100 of it paid.
    await openBudget(page, thisMonth());
    await expect(budgetTarget(page, 'Store Card')).toHaveText(/Target\s*\$220$/);
    await shot(page, 'F1b-05-budget-after-reload');
    expect(await balances(data)).toEqual([640, 120, 2300, 5000]);
    expect(await data.list('transactions')).toHaveLength(1);
});
