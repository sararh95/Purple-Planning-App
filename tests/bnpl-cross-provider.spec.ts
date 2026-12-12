import { test, expect } from '@playwright/test';
import { signUp, createProviderWithPlan } from './helpers/bnpl';

/**
 * Spec `C8` — one BNPL schedule across every provider.
 *
 * This is the view that justifies tracking BNPL here at all. Klarna's app knows
 * Klarna's plans perfectly and has no idea Afterpay exists; the reason a user
 * ends up with four apps and no total is that none of them can produce one. The
 * app already held every plan — `allBNPLPlans` is a collection-group
 * subscription over all of them — and still only ever drew them grouped by
 * provider, which is the one arrangement that adds nothing.
 *
 * Client-only, so no functions emulator: the card reads the same subscription
 * the Dashboard does and does its own arithmetic. `buildBnplSchedule`'s rules —
 * arrears bypass the horizon, settled rows are excluded, ties sort stably — are
 * pinned in `src/utils/__tests__/bnplSchedule.test.ts`.
 *
 * ── On date-independence ────────────────────────────────────────────────────
 * Both plans start on the 1st and run bi-weekly, so their installments fall on
 * days 1, 15, 29 and 43 counted from the 1st. This test runs on an arbitrary day
 * of the month, so which of those are overdue and which are upcoming changes
 * from run to run — asserting on that split is how two assertions in `T0.5` went
 * red the first time CI ran them after the 15th.
 *
 * The 90-day horizon removes the question. Today is at most day 31, so the
 * horizon reaches at least day 121, and day 43 is comfortably inside it; arrears
 * are always included by rule. So all eight installments are in the list on
 * every possible run date, and $400 + $200 is always $600.
 */
test('every provider lands in one dated list with one total', async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, 'bnpl-x');

    await createProviderWithPlan(page, 'Klarna', 'Nike', '400');
    await createProviderWithPlan(page, 'Afterpay', 'Adidas', '200');

    await page.goto('/#/debt');
    // Scoped to the card's own root. `div` alone matches every wrapper between
    // the root and the heading, and `.last()` picks the innermost — the one that
    // holds the title and nothing else. `rounded-2xl` is the card shell's class,
    // and `.first()` on nested matches is the outermost in document order.
    const card = page.locator('div.rounded-2xl').filter({
        has: page.getByRole('heading', { name: 'Coming Up — All Providers' })
    }).first();
    await expect(card).toBeVisible({ timeout: 20000 });

    // Widen to 90 days so the set of rows is the same on every run date.
    await card.getByRole('button', { name: '90d' }).click();

    // The number none of the provider apps can show.
    await expect(card.getByText('8 installments across 2 providers')).toBeVisible({ timeout: 15000 });
    await expect(card.getByText('$600.00')).toBeVisible();

    // Both providers really are in the one list, named on their rows.
    await expect(card.getByText('Nike', { exact: false }).first()).toBeVisible();
    await expect(card.getByText('Adidas', { exact: false }).first()).toBeVisible();

    // Row ordering is `buildBnplSchedule`'s job and is pinned exhaustively in its
    // unit tests; what this spec is here to prove is that the card is wired to
    // the live collection-group data at all. So: narrowing the horizon can only
    // ever remove rows, never add them.
    //
    // Asserted as a RELATION rather than a number, because how many rows a
    // 30-day window holds genuinely depends on today's date — day 43 of a
    // bi-weekly schedule is inside 30 days from the 14th onward and outside it
    // before then. The first draft of this line asserted the count dropped, and
    // it duly failed on the 24th, when nothing drops. The relation holds on
    // every date; the number does not.
    const countAt = async (): Promise<number> => {
        const text = await card.getByText(/\d+ installments? across/).textContent();
        return Number(/(\d+) installment/.exec(text || '')?.[1] ?? -1);
    };
    const ninety = await countAt();
    await card.getByRole('button', { name: '30d' }).click();
    await expect(card.getByText('Due in 30 days')).toBeVisible();
    expect(await countAt()).toBeLessThanOrEqual(ninety);
});
