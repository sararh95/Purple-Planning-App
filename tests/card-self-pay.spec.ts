import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H2, `BL-O148`: a card must not be able to pay itself.
 *
 * On the Debt tab of Add Expense, Paid From listed every credit card, including
 * the one being paid. Saved, that row names the same card twice: the trigger
 * charges it the full amount and pays it down by the principal, so the balance
 * does not move, while the card reads as paid for the month.
 *
 * Paying one card from a different card stays possible, and must move both.
 *
 * Clicks through the real screens, reloads, and checks the numbers after the
 * reload. Screenshots go to `audit_evidence/H2/` (gitignored) for the
 * coordinator. The option list is also pinned in `addExpensePaidFrom.test.tsx`.
 */
const shot = (name: string) => ({ path: `audit_evidence/H2/${name}.png`, fullPage: true });

test('a card cannot pay itself, and paying it from another card moves both balances', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'card-self-pay');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Checking', type: 'checking', balance: 1000 });
    await data.set('debts/amex', { id: 'amex', name: 'Amex', type: 'credit_card', balance: 2000, rate: 20, minPayment: 25, dueDate: 25 });
    await data.set('debts/visa', { id: 'visa', name: 'Visa', type: 'credit_card', balance: 500, rate: 18, minPayment: 25, dueDate: 25 });

    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByText('$2,000', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('$500', { exact: true }).first()).toBeVisible();

    const dialog = page.getByRole('dialog');
    const paidFrom = dialog.locator('select').filter({ hasText: 'No Account Linked' });
    const offered = (value: string) => paidFrom.locator(`option[value="${value}"]`);

    // ── The card's own Pay Now button (BL-O126 path) ─────────────────────────
    const amexCard = page.locator('div')
        .filter({ has: page.getByRole('heading', { name: /^Amex/ }) })
        .filter({ hasNot: page.getByRole('heading', { name: /^Visa/ }) });
    await amexCard.getByRole('button', { name: 'Pay Now' }).first().click();
    await expect(paidFrom).toBeVisible({ timeout: 10000 });
    await expect(offered('debt:amex')).toHaveCount(0);
    await expect(offered('debt:visa')).toHaveCount(1);
    await expect(offered('account:cash')).toHaveCount(1);
    await page.screenshot(shot('01-pay-now-paid-from'));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // ── Add Expense, Debt tab: the card chosen as Paid From, then paid ───────
    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    await expect(paidFrom).toBeVisible({ timeout: 10000 });
    // No debt picked yet, so every card is offered.
    await expect(offered('debt:amex')).toHaveCount(1);
    await expect(offered('debt:visa')).toHaveCount(1);
    await paidFrom.selectOption({ label: 'Amex (Credit)' });
    await expect(paidFrom).toHaveValue('debt:amex');

    const tile = (name: string) => dialog.locator('button').filter({ has: page.getByText(name, { exact: true }) });
    await tile('Amex').click();
    // The source it held is cleared, the card is no longer offered, and the
    // user is told to choose again.
    await expect(paidFrom).toHaveValue('');
    await expect(offered('debt:amex')).toHaveCount(0);
    await expect(offered('debt:visa')).toHaveCount(1);
    await expect(page.getByText('A card cannot pay itself. Choose where this payment comes from.')).toBeVisible();
    await page.screenshot(shot('02-debt-tab-source-cleared'));

    // ── Pay Amex $100 from Visa ──────────────────────────────────────────────
    await paidFrom.selectOption({ label: 'Visa (Credit)' });
    await expect(paidFrom).toHaveValue('debt:visa');
    await dialog.getByPlaceholder('0.00').first().fill('100');
    await page.screenshot(shot('03-pay-amex-from-visa'));
    await page.locator('form button[type="submit"]').last().click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => {
        const row = (await data.list('transactions')).find(t => t.amount === 100);
        return row ? { type: row.type, linkedDebtId: row.linkedDebtId, sourceDebtId: row.sourceDebtId ?? null, sourceAccountId: row.sourceAccountId ?? null } : 'no $100 row yet';
    }, { timeout: 20000 }).toEqual({ type: 'expense', linkedDebtId: 'amex', sourceDebtId: 'visa', sourceAccountId: null });
    const balances = async () => [(await data.get('debts/amex')).balance, (await data.get('debts/visa')).balance, (await data.get('accounts/cash')).balance];
    await expect.poll(balances, { timeout: 30000 }).toEqual([1900, 600, 1000]);

    // ── After reload: both balances moved, and the rule still holds ──────────
    await page.reload();
    await expect(page.getByText('$1,900', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('$600', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('$2,000', { exact: true })).toHaveCount(0);
    await page.screenshot(shot('04-expenses-after-reload'));

    await page.getByRole('button', { name: 'Add Expense' }).first().click();
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    await tile('Visa').click();
    await expect(paidFrom).toBeVisible({ timeout: 10000 });
    await expect(offered('debt:visa')).toHaveCount(0);
    await expect(offered('debt:amex')).toHaveCount(1);
    await page.screenshot(shot('05-debt-tab-after-reload'));
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    expect(await balances()).toEqual([1900, 600, 1000]);
    expect(await data.list('transactions')).toHaveLength(1);
});
