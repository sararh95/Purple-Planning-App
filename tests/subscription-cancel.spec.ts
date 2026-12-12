import { test, expect } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * Cancelling a subscription has to mean the same thing everywhere.
 *
 * `endDate` existed for a long time and was respected by exactly ONE consumer —
 * `checkRecurring`, which stops auto-logging the payment. Its own helper text
 * said so: *"Auto-log will stop checking after this date."* Everything that
 * states money ignored it, so cancelling stopped the bookkeeping and left the
 * advice untouched: Safe-to-Spend kept subtracting the cost, the calendar kept
 * projecting the renewal, and the page kept it in the monthly total — forever.
 *
 * Cancel KEEPS the record. It is deliberately not Remove, which deletes the
 * subscription and its history. What it stops is the counting.
 */
test('cancelling stops the money everywhere, and keeps the record', async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, 'subs');

    // ── One $50/mo subscription ──────────────────────────────────────────────
    await page.goto('/#/subscriptions');
    await page.getByRole('button', { name: 'New Subscription' }).first().click();
    await page.getByPlaceholder('e.g. Netflix, Spotify').fill('Streamly');
    await page.getByPlaceholder('0.00').first().fill('50');
    await page.locator('form button[type="submit"], button:has-text("Add Subscription")').last().click();

    await expect(page.getByText('Streamly').first()).toBeVisible({ timeout: 15000 });

    // The figure that matters is the TOTAL, not the row's own price — the row
    // keeps showing what the thing cost either way, which is the point of
    // keeping the record.
    // The three stat tiles each render one `.text-4xl`, in source order:
    // Total Monthly Spend, Active Subs, Potential Savings.
    const monthlyTotal = () => page.locator('div.text-4xl').first();
    const activeCount = () => page.locator('div.text-4xl').nth(1);
    await expect(page.getByText('Total Monthly Spend')).toBeVisible({ timeout: 10000 });
    await expect(monthlyTotal()).toHaveText('$50.00', { timeout: 10000 });
    await expect(activeCount()).toHaveText('1');

    // ── Cancel it, straight from the row ─────────────────────────────────────
    //
    // This button did not exist. Cancelling meant opening Edit and finding a
    // field called "End Date (Optional)" — not a name anyone looks for when
    // they want to cancel something.
    await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
    const confirmation = page.getByRole('dialog', { name: 'Cancel subscription?' });
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Keep subscription' }).click();
    await expect(monthlyTotal()).toHaveText('$50.00');
    await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
    await confirmation.getByRole('button', { name: 'Cancel subscription', exact: true }).click();

    // ── The record survives, and says what it is ─────────────────────────────
    await expect(page.getByText('Streamly').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByText(/Cancelled/).first()).toBeVisible();
    // And it can be undone.
    await expect(page.getByRole('button', { name: 'Reactivate' }).first()).toBeVisible();

    // ── But it stops counting ────────────────────────────────────────────────
    //
    // The row still shows "$50.00 per month" — that is the record. What must
    // change is the total, which used to keep the cancelled cost in it forever.
    await expect(monthlyTotal()).toHaveText('$0.00', { timeout: 15000 });
    // And it is no longer one of your active subscriptions.
    await expect(activeCount()).toHaveText('0');

    // Safe-to-Spend on the dashboard no longer subtracts it either. Before this,
    // a cancelled subscription was deducted every month, forever.
    await page.goto('/#/dashboard');
    await expect(page.getByText('Streamly')).toHaveCount(0, { timeout: 20000 });

    // ── Reactivating puts it back ────────────────────────────────────────────
    await page.goto('/#/subscriptions');
    await page.getByRole('button', { name: 'Reactivate' }).first().click();
    await expect(monthlyTotal()).toHaveText('$50.00', { timeout: 15000 });
    await expect(activeCount()).toHaveText('1');
    await expect(page.getByRole('button', { name: 'Cancel', exact: true }).first()).toBeVisible();
});


test('subscription pause and resume persist inactive history and a tracked start', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'subscription-pause'); const data = await financeEmulator(page, request);
    await page.goto('/#/subscriptions');
    await page.getByRole('button', { name: 'New Subscription' }).first().click();
    await page.getByPlaceholder('e.g. Netflix, Spotify').fill('Weekly tracked');
    await page.getByPlaceholder('0.00').first().fill('10');
    await page.locator('form select').nth(1).selectOption('Weekly');
    await page.locator('form button[type=submit]').click();
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await expect(page.getByPlaceholder('e.g. Netflix, Spotify')).toHaveCount(0);
    await expect.poll(async () => (await data.list('subscriptions')).length).toBe(1);
    const rows = await data.list('subscriptions');
    const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
    expect(rows[0].startDate).toBe(today);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await page.getByRole('dialog', { name: 'Pause subscription?' }).getByRole('button', { name: 'Pause subscription', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
    expect((await data.get(`subscriptions/${rows[0].id}`)).inactivePeriods).toEqual([{ startDate: today, reason: 'paused' }]);
    await expect(page.locator('div.text-4xl').first()).toHaveText('$0.00');
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator('div.text-4xl').first()).toHaveText('$43.33');
    expect((await data.get(`subscriptions/${rows[0].id}`)).inactivePeriods).toEqual([{ startDate: today, endDate: today, reason: 'paused' }]);
    await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel subscription', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goto('/#/dashboard');
    await expect(page.getByRole('region', { name: 'Safe To Spend' }).locator('p.text-4xl')).toHaveText('$0.00');
});
