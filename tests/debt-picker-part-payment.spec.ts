import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H4, `BL-O149`: on the Debt tab of Add Expense, a part payment must not read
 * as paid.
 *
 * The picker greyed a debt out, with a green check, when ANY payment linked to
 * it landed in the form's month. So $10 against a $25 minimum showed the card
 * as paid, while its debt card on Expenses said "Partly Paid" with $15 left
 * (`BL-O111`). The picker now uses `paymentStatusFor`, the rule the debt card
 * uses: only `paid` or `overpaid` greys a tile.
 *
 * Clicks through the real screens, reloads, and checks the tile after each
 * reload. Screenshots go to `audit_evidence/H4/` (gitignored) for the
 * coordinator. The tile is also pinned in `addExpenseDebtPicker.test.tsx`.
 */
const shot = (name: string) => ({ path: `audit_evidence/H4/${name}.png`, fullPage: true });

test('a part payment does not grey the debt out in the Add Expense picker', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'debt-picker-part-payment');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Checking', type: 'checking', balance: 1000 });
    await data.set('debts/amex', { id: 'amex', name: 'Amex', type: 'credit_card', balance: 2000, rate: 20, minPayment: 25, dueDate: 25 });

    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByText('$2,000', { exact: true }).first()).toBeVisible({ timeout: 20000 });

    const dialog = page.getByRole('dialog');
    const tile = () => dialog.locator('button').filter({ has: page.getByText('Amex', { exact: true }) });
    const openDebtTab = async () => {
        await page.getByRole('button', { name: 'Add Expense' }).first().click();
        await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
        await expect(tile()).toBeVisible({ timeout: 10000 });
    };
    const pay = async (amount: string) => {
        await openDebtTab();
        await tile().click();
        await dialog.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
        await dialog.getByPlaceholder('0.00').first().fill(amount);
        await page.locator('form button[type="submit"]').last().click();
        await expect(dialog).toHaveCount(0, { timeout: 15000 });
    };

    // Nothing paid yet: the tile is open.
    await openDebtTab();
    await expect(tile()).not.toHaveClass(/grayscale/);
    await page.screenshot(shot('01-debt-tab-unpaid'));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // ── Pay $10 of the $25 minimum ───────────────────────────────────────────
    await pay('10');
    await expect.poll(async () => {
        const row = (await data.list('transactions')).find(t => t.amount === 10);
        return row ? { type: row.type, linkedDebtId: row.linkedDebtId, sourceAccountId: row.sourceAccountId } : 'no $10 row yet';
    }, { timeout: 20000 }).toEqual({ type: 'expense', linkedDebtId: 'amex', sourceAccountId: 'cash' });
    await expect.poll(async () => (await data.get('debts/amex'))?.balance, { timeout: 30000 }).toBe(1990);

    // After reload, the debt card says partly paid, and the picker agrees.
    await page.reload();
    await expect(page.getByText('Partly Paid')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('$10 of $25 paid')).toBeVisible();
    await page.screenshot(shot('02-expenses-partly-paid'));
    await openDebtTab();
    await expect(tile()).not.toHaveClass(/grayscale/);   // THE FIX
    await page.screenshot(shot('03-debt-tab-after-part-payment'));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // ── Pay the other $15: now it is paid ────────────────────────────────────
    await pay('15');
    await expect.poll(async () => (await data.get('debts/amex'))?.balance, { timeout: 30000 }).toBe(1975);
    await page.reload();
    await expect(page.getByText('Paid $25')).toBeVisible({ timeout: 20000 });
    await openDebtTab();
    await expect(tile()).toHaveClass(/grayscale/);
    await page.screenshot(shot('04-debt-tab-after-full-payment'));
    await page.keyboard.press('Escape');

    expect((await data.list('transactions')).map(row => row.amount).sort((a, b) => Number(a) - Number(b))).toEqual([10, 15]);
    await expect.poll(async () => (await data.get('accounts/cash'))?.balance, { timeout: 30000 }).toBe(975);
});
