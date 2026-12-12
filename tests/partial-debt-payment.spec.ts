import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * `BL-O111` / spec `A5` — a part payment is a part payment.
 *
 * Every one of the six implementations of "was this debt paid this month" was a
 * BOOLEAN over a fuzzy match. So $50 against a $200 minimum rendered "Paid $50"
 * with a green tick and **removed the Pay button**, and the remaining $150 could
 * not be logged from the card at all. The obligations summary then credited the
 * *projected* $200 rather than the $50 actually paid, overstating the month.
 *
 * `paymentStatusFor` sums instead of testing existence, which is what makes
 * `partial` expressible. Its arithmetic is pinned in
 * `src/utils/__tests__/paymentStatus.test.ts`; this proves the card acts on it.
 */
test('a part payment leaves the rest payable instead of marking the month done', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'partial');

    // A card with a $200 monthly minimum.
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Credit Card', { exact: true }).click();
    await page.getByPlaceholder('e.g., Chase Sapphire').fill('Amex');
    await page.getByPlaceholder('0.00').first().fill('1000');
    await page.getByPlaceholder('24.99').fill('20');
    await page.getByPlaceholder('25').fill('200');
    await page.getByRole('button', { name: 'Add Credit Card' }).click();
    await expect(page.getByText('Amex').first()).toBeVisible({ timeout: 15000 });

    await page.goto('/#/expenses');
    const card = page.locator('div').filter({ hasText: /^Amex/ }).first();
    await expect(page.getByRole('button', { name: 'Pay Now' }).first()).toBeVisible({ timeout: 15000 });

    // ── Pay $50 of the $200 ──────────────────────────────────────────────────
    await page.getByRole('button', { name: 'Pay Now' }).first().click();
    const amount = page.getByPlaceholder('0.00').first();
    await expect(amount).toHaveValue('200', { timeout: 10000 });   // prefilled with the minimum
    await amount.fill('50');
    await page.locator('form button[type="submit"]').last().click();

    // ── The state that did not exist before ──────────────────────────────────
    await expect(page.getByText('$50 of $200 paid')).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Partly Paid')).toBeVisible();
    await expect(page.getByText('150', { exact: false }).first()).toBeVisible();

    // THE FIX. The button is still there, and it says what it will do.
    await expect(page.getByRole('button', { name: 'Pay Rest' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Pay Now' })).toHaveCount(0);

    // ── Pay the remaining $150 ───────────────────────────────────────────────
    await page.getByRole('button', { name: 'Pay Rest' }).first().click();
    const amount2 = page.getByPlaceholder('0.00').first();
    await expect(amount2).toHaveValue('150');
    await amount2.fill('150');
    await page.locator('form button[type="submit"]').last().click();

    // Now it really is settled: both payments summed, and no button left.
    await expect(page.getByText('Paid $200')).toBeVisible({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Pay Rest' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Pay Now' })).toHaveCount(0);
    const data = await financeEmulator(page, request);
    await expect.poll(async () => (await data.list('debts'))[0]?.balance, { timeout: 30000 }).toBe(800);
    expect((await data.list('transactions')).map(row => row.amount).sort((a, b) => Number(a) - Number(b))).toEqual([50, 150]);
    await page.reload();
    await expect(page.getByText('Paid $200')).toBeVisible({ timeout: 20000 });
});
