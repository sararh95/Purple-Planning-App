import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * Spec `B8` / `DEBT_SPEC` Part 6 stage 2 — charging a purchase to a card.
 *
 * This worked before, but through the mirror: a liability *account* auto-created
 * a matching *debt*, the "Paid From" picker listed the ACCOUNT, and
 * `handleSourceAccountUpdate` moved that account's balance and cascaded the
 * opposite delta onto the debt. Two documents and a reverse-sign hop to express
 * one fact — and the reason "just delete the mirror" was never as simple as it
 * looked.
 *
 * The picker now lists the DEBT, and the transaction carries `sourceDebtId`.
 *
 * Asserts only what the CLIENT owns: which options the picker offers, and what
 * the saved transaction carries. The balance actually moving is
 * `handleSourceDebtUpdate`'s job, which needs the functions emulator; its two
 * rules are pinned in `src/utils/__tests__/transactionContributions.test.ts`.
 */

test('a purchase can be charged to a credit card, and carries the debt not an account', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'charge');
    const data = await financeEmulator(page, request);

    // ── A credit card, as a DEBT ─────────────────────────────────────────────
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Credit Card', { exact: true }).click();
    await page.getByPlaceholder('e.g., Chase Sapphire').fill('Amex');
    await page.getByPlaceholder('0.00').first().fill('500');
    await page.getByPlaceholder('24.99').fill('20');
    await page.getByPlaceholder('25').fill('25');
    await page.getByRole('button', { name: 'Add Credit Card' }).click();
    await expect(page.getByText('Amex').first()).toBeVisible({ timeout: 15000 });

    // ── Charge $60 to it ─────────────────────────────────────────────────────
    await page.goto('/#/expenses');
    await page.getByRole('button', { name: 'Add Expense' }).first().click();

    const picker = page.locator('select').filter({ hasText: 'No Account Linked' });
    await expect(picker).toBeVisible({ timeout: 10000 });

    // The card is offered as a DEBT. Before this, the same row was an account
    // that existed only to mirror this debt.
    await expect(picker.locator('optgroup[label="Credit Cards"] option')).toHaveText(['Amex (Credit)']);

    await page.getByPlaceholder('0.00').first().fill('60');
    await picker.selectOption({ label: 'Amex (Credit)' });

    // The hint changes, because the direction of the money changes.
    await expect(page.getByText('Charging this card raises what it owes.')).toBeVisible();

    await page.locator('form button[type="submit"]').last().click();

    // ── What actually got written ────────────────────────────────────────────
    await expect(page.getByText('Charging this card raises what it owes.')).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => {
        const docs = await data.list('transactions');
        const charge = docs.find(d => d.amount === 60);
        if (!charge) return 'no $60 transaction yet';
        return {
            sourceDebtId: !!charge.sourceDebtId,
            // The old path would have set this instead. It must be absent:
            // a charge names the liability, not a mirror of it.
            sourceAccountId: !!charge.sourceAccountId,
            type: charge.type
        };
    }, { timeout: 20000 }).toEqual({ sourceDebtId: true, sourceAccountId: false, type: 'expense' });
});
