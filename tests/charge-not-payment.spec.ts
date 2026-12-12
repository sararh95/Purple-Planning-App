import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * B5, `BL-O139`: a purchase charged TO a card must not count as paying it.
 *
 * `isDebtPayment` fell back to "description names the debt, amount near the
 * minimum" for any unlinked expense, including charges (`sourceDebtId`). So a
 * $30 "Amex annual fee" charged to an Amex with a $25 minimum marked the card
 * paid, removed its Pay Now button, and released the $25 Safe-to-Spend was
 * holding for it, while the debt actually grew. The Debt tab of Add Expense had
 * its own copy of the guess and greyed the card out as paid.
 *
 * Clicks through the real screens, reloads, and checks the numbers after the
 * reload. Screenshots go to `audit_evidence/B5/` (gitignored) for the
 * coordinator. The rule itself is pinned in `paymentStatus.test.ts`.
 */
const shot = (name: string) => ({ path: `audit_evidence/B5/${name}.png`, fullPage: true });

test('a purchase charged to a card does not mark the card paid or raise Safe-to-Spend', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'charge-not-payment');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Checking', type: 'checking', balance: 1000 });

    // ── A card owing 2000, minimum 25 ────────────────────────────────────────
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Credit Card', { exact: true }).click();
    await page.getByPlaceholder('e.g., Chase Sapphire').fill('Amex');
    await page.getByPlaceholder('0.00').first().fill('2000');
    await page.getByPlaceholder('24.99').fill('20');
    await page.getByPlaceholder('25').fill('25');
    await page.getByRole('button', { name: 'Add Credit Card' }).click();
    await expect(page.getByText('Amex').first()).toBeVisible({ timeout: 15000 });
    await expect.poll(async () => (await data.list('debts')).find(d => d.name === 'Amex')?.balance, { timeout: 20000 }).toBe(2000);
    const cardId = (await data.list('debts')).find(d => d.name === 'Amex')!.id;

    const available = () => page.getByRole('region', { name: 'Safe To Spend' }).locator('p.text-4xl');
    await page.goto('/#/dashboard');
    await expect(available()).toHaveText('$975.00', { timeout: 15000 });
    await page.screenshot(shot('01-dashboard-before-charge'));

    // ── Charge a $30 fee to the card, with a description naming it ───────────
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    const picker = page.locator('select').filter({ hasText: 'No Account Linked' });
    await expect(picker).toBeVisible({ timeout: 10000 });
    await page.getByPlaceholder('0.00').first().fill('30');
    await page.getByPlaceholder('Optional notes...').fill('Amex annual fee');
    await picker.selectOption({ label: 'Amex (Credit)' });
    await expect(page.getByText('Charging this card raises what it owes.')).toBeVisible();
    await page.screenshot(shot('02-charge-form'));
    await page.locator('form button[type="submit"]').last().click();
    await expect(page.getByText('Charging this card raises what it owes.')).toHaveCount(0, { timeout: 15000 });

    // The row is a charge, not a payment, and the card's debt grows.
    await expect.poll(async () => {
        const row = (await data.list('transactions')).find(t => t.amount === 30);
        return row ? { type: row.type, sourceDebtId: row.sourceDebtId, linkedDebtId: row.linkedDebtId ?? null } : 'no $30 row yet';
    }, { timeout: 20000 }).toEqual({ type: 'expense', sourceDebtId: cardId, linkedDebtId: null });
    await expect.poll(async () => (await data.get(`debts/${cardId}`))?.balance, { timeout: 30000 }).toBe(2030);

    // ── After reload: the card is still unpaid ───────────────────────────────
    await page.reload();
    await expect(page.getByRole('button', { name: 'Pay Now' }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Paid $30')).toHaveCount(0);
    await expect(page.getByText('Amex annual fee').first()).toBeVisible();
    await page.screenshot(shot('03-expenses-after-reload'));

    // The Debt tab does not grey the card out as paid.
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    const tile = dialog.locator('button').filter({ has: page.getByText('Amex', { exact: true }) });
    await expect(tile).toBeVisible({ timeout: 10000 });
    await expect(tile).not.toHaveClass(/grayscale/);
    await page.screenshot(shot('04-debt-tab-after-reload'));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // Safe-to-Spend still holds the $25 minimum; the cash did not move.
    await page.goto('/#/dashboard');
    await page.reload();
    await expect(available()).toHaveText('$975.00', { timeout: 15000 });
    expect((await data.get('accounts/cash')).balance).toBe(1000);
    await page.screenshot(shot('05-dashboard-after-reload'));
});
