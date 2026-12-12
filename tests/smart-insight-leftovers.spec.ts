import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H5, `BL-O150`: three leftovers on the Expenses Smart Insight card.
 *
 * 1. "View Savings Opportunity" had no click handler, so it did nothing. It now
 *    opens the Debt Manager (`#/debt`), where the payoff simulator is.
 * 2. The sentence said "card" for every debt. A loan is called a loan.
 * 3. It named the highest-APR debt even when that debt owed nothing, and read
 *    "$0.00/day ... save you $0.00". It names only a debt that owes money, and
 *    hides when none does.
 *
 * Clicks through the real screens and checks after each reload. Screenshots go
 * to `audit_evidence/H5/` (gitignored) for the coordinator. The sentence is also
 * pinned in `expensesSmartInsight.test.tsx`.
 */
const shot = (name: string) => ({ path: `audit_evidence/H5/${name}.png`, fullPage: true });

test('the Smart Insight names a debt that owes money, calls a loan a loan, and its button opens the Debt Manager', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'smart-insight-leftovers');
    const data = await financeEmulator(page, request);
    // A paid-off card at a higher APR than the loan that still owes money.
    await data.set('debts/store', { id: 'store', name: 'Mock Store Card', type: 'credit_card', balance: 0, rate: 29.99, minPayment: 0, dueDate: 25 });
    await data.set('debts/auto', { id: 'auto', name: 'Mock Auto', type: 'loan', balance: 8000, rate: 6, minPayment: 250, dueDate: 15 });

    const insight = page.getByText(/^Your debt interest on the/);

    // ── After reload: the sentence names the loan, as a loan ─────────────────
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByText('SMART INSIGHT', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(insight).toContainText('Mock Auto loan is accruing at $1.32/day');
    await expect(insight).toContainText('could save you $0.50 in interest this month');
    await expect(insight).not.toContainText('Mock Store Card');
    await expect(insight).not.toContainText('$0.00');
    await page.screenshot(shot('01-insight-names-the-loan'));

    // ── The button opens the Debt Manager ────────────────────────────────────
    await page.getByText('View Savings Opportunity').click();
    await expect(page).toHaveURL(/#\/debt$/, { timeout: 10000 });
    await expect(page.getByRole('heading', { name: 'Debt Payoff Calculator' })).toBeVisible({ timeout: 15000 });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Debt Payoff Calculator' })).toBeVisible({ timeout: 20000 });
    await page.screenshot(shot('02-debt-manager-after-click'));

    // ── Nothing owes money: no card at all ───────────────────────────────────
    await data.set('debts/auto', { id: 'auto', name: 'Mock Auto', type: 'loan', balance: 0, rate: 6, minPayment: 250, dueDate: 15 });
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByText('Mock Auto').first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('SMART INSIGHT', { exact: true })).toHaveCount(0);
    await expect(page.getByText('View Savings Opportunity')).toHaveCount(0);
    await page.screenshot(shot('03-no-insight-when-nothing-owed'));
});
