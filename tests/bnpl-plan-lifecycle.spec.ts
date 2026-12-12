import { test, expect } from '@playwright/test';
import { createProviderWithPlan, firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * The BNPL plan lifecycle, end to end: create a provider and a plan, pay an
 * installment, then edit the plan and require that the payment survives.
 *
 * Three ledger entries meet here, and the order they were found in is the
 * reason this file exists:
 *
 * - `BL-O123` — the Pay button was unreachable. `/#/debt` passes
 *   `showPayButton={false}`, and `/#/expenses` gated its whole BNPL section on
 *   the LEGACY `bnplPlans` array, which is empty for every provider on the
 *   subcollection. This spec could not be written until that was fixed, which
 *   is how the bug surfaced at all.
 * - `BL-O106` — editing a plan rebuilt its installments with fresh ids and
 *   `status: 'pending'`, so Save un-paid whatever had been paid.
 * - `BL-O122` — the same save wrote `userId: 'temp'`, dropping the plan out of
 *   the collection-group query every dashboard view reads.
 *
 * Hermetic: playwright.config.ts boots the emulators and vite in emulator mode,
 * and each run signs up a throwaway user.
 *
 * Deliberately asserts only what the CLIENT owns. `remainingBalance` and the
 * provider's `minPayment` belong to the `onBNPLPlanWrite` / `onTransactionWrite`
 * cascades, which the trigger suite covers (`npm run test:functions`); asserting
 * them here would make this spec depend on the functions emulator for no gain.
 */

test('a BNPL installment can be paid, and an edit does not un-pay it', async ({ page, request }) => {
    // Signup, two modal flows, a payment, an edit and four navigations do not
    // fit the 30s default — and CI runners are slower than a dev box.
    test.setTimeout(150_000);

    await signUp(page);
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'BNPL cash', type: 'checking', balance: 1000 });

    // ── Create a provider and a 4-installment plan ───────────────────────────
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Buy Now Pay Later').click();
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Klarna');
    await page.getByRole('button', { name: 'Create Provider' }).click();

    await page.getByPlaceholder('e.g., Amazon, Nike').fill('Nike');
    await page.getByPlaceholder('499.00').fill('400');
    await page.locator('input[type="date"]').first().fill(firstOfThisMonth());
    // The schedule regenerates from these fields; let it settle before saving.
    await expect(page.locator('div.max-h-40 input[type="date"]')).toHaveCount(4);
    await page.getByRole('button', { name: 'Add Plan', exact: true }).click();

    await expect(page.getByText('Klarna').first()).toBeVisible({ timeout: 15000 });

    // ── BL-O123: the section exists on /#/expenses, and it offers a Pay button ─
    await page.goto('/#/expenses');
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 15000 });
    // `exact` matters: once a payment is logged, a "BNPL Payment: Nike"
    // transaction row appears on this page and a substring match becomes
    // ambiguous. Only the plan's merchant label is exactly "Nike".
    await page.getByText('Nike', { exact: true }).first().click();

    const payButtons = page.getByRole('button', { name: 'Pay', exact: true });
    await expect(payButtons).toHaveCount(4);

    // ── Pay the first installment ────────────────────────────────────────────
    await payButtons.first().click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toBeVisible();
    await page.getByLabel('Pay from account').selectOption('cash');
    await page.getByRole('button', { name: 'Confirm' }).click();

    // One fewer payable installment, and the paid one says so.
    await expect(payButtons).toHaveCount(3, { timeout: 15000 });

    // And the money actually moved. This is the one assertion here that leaves
    // client-owned state: `remainingBalance` belongs to `onTransactionWrite`,
    // which decrements it from the expense `payBNPLInstallment` logs
    // (BL-O71 — the trigger is its sole owner). $400 plan, $100 paid → $300.
    //
    // It is deliberately the *only* cascade assertion: it closes the gap where
    // nothing checked the client → trigger → aggregation chain end to end,
    // without making the rest of this spec depend on the functions emulator.
    // `playwright.config.ts` boots it, so this holds in CI and in a normal
    // `npm run test:e2e`.
    await expect(page.getByText('$300.00').first()).toBeVisible({ timeout: 30000 });

    // ── BL-O106: edit the plan, save it unchanged, and the payment stands ────
    await page.goto('/#/debt');
    await expect(page.getByText('Nike', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await page.locator('button:has(svg.lucide-ellipsis-vertical)').last().click();
    await page.getByRole('button', { name: 'Edit' }).click();

    // The editor knows which row is settled and will not let it be changed.
    await expect(page.getByText('Paid installments are locked')).toBeVisible();
    const scheduleDates = page.locator('div.max-h-40 input[type="date"]');
    await expect(scheduleDates).toHaveCount(4);
    await expect(scheduleDates.nth(0)).toBeDisabled();
    await expect(scheduleDates.nth(1)).toBeEnabled();

    await page.getByRole('button', { name: 'Update Plan' }).click();

    // Back on the payment screen: still 3 payable, not 4. Before the fix this
    // was 4 again — the save had marked every installment pending.
    await page.goto('/#/expenses');
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 15000 });
    // The collapsed summary already tells the story: it points at the SECOND
    // installment's amount, so the first is still settled.
    //
    // It reads "Next: $100 on …" or "Overdue: $100 since …" depending on
    // whether that second installment has passed its due date — which depends
    // on what day of the month this runs. Asserting only the "Next" wording
    // made this a date-dependent test, and it duly went red the first time it
    // ran after the 15th. The amount is the part that carries the meaning.
    await expect(page.getByText(/(Next|Overdue): \$100/)).toBeVisible();
    await page.getByText('Nike', { exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(3);

    // ── BL-O122: and the edited plan is still visible to the collection group ─
    //
    // The provider card reads the subcollection directly, so it showed the plan
    // even while the bug was live. The Dashboard is the honest witness: it reads
    // `allBNPLPlans`, the collection-group subscription filtered on
    // `userId == uid`, which is exactly what a saved `userId: 'temp'` fell out
    // of. Open the obligations breakdown and require the plan to be listed.
    await page.goto('/#/dashboard');
    const obligations = page.getByRole('heading', { name: 'Monthly Obligations' });
    await expect(obligations).toBeVisible({ timeout: 20000 });
    await obligations.click();
    await expect(page.getByText('Nike (Klarna)').first()).toBeVisible({ timeout: 10000 });

    // ── BL-O108: deleting the plan deletes the plan ──────────────────────────
    //
    // The old handler filtered the legacy `bnplPlans` array — `[]` for this
    // provider, and `[]` is truthy — so it wrote `balance: 0` and left the plan
    // exactly where it was, under a success toast. The plan surviving a delete
    // is the symptom to catch, so assert on the plan, not on the balance.
    await page.goto('/#/debt');
    await expect(page.getByText('Nike', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await page.locator('button:has(svg.lucide-ellipsis-vertical)').last().click();
    await page.getByRole('button', { name: 'Delete' }).click();
    // D1 (BL-O182): the delete asks first.
    await page.getByRole('dialog').getByRole('button', { name: 'Delete plan', exact: true }).click();
    await expect(page.getByText('Nike', { exact: true })).toHaveCount(0, { timeout: 15000 });
});

/**
 * BL-O109 — deleting a PROVIDER used to leave its plans behind.
 *
 * Firestore does not delete a subcollection with its parent, so the plans kept
 * matching the collection-group query the Dashboard reads and rendered forever
 * as "<merchant> (Unknown Provider)" — with no UI anywhere that could reach
 * them. The provider card is no witness here: it reads the subcollection under
 * a debt that no longer exists, so it shows nothing either way. The Dashboard
 * is where a ghost would surface, which is why the assertion lives there.
 */
test('deleting a BNPL provider takes its plans with it', async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page);

    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Buy Now Pay Later').click();
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Afterpay');
    await page.getByRole('button', { name: 'Create Provider' }).click();

    await page.getByPlaceholder('e.g., Amazon, Nike').fill('Adidas');
    await page.getByPlaceholder('499.00').fill('200');
    await page.locator('input[type="date"]').first().fill(firstOfThisMonth());
    await expect(page.locator('div.max-h-40 input[type="date"]')).toHaveCount(4);
    await page.getByRole('button', { name: 'Add Plan', exact: true }).click();
    await expect(page.getByText('Afterpay').first()).toBeVisible({ timeout: 15000 });

    // Precondition: the Dashboard can see it.
    await page.goto('/#/dashboard');
    const obligations = page.getByRole('heading', { name: 'Monthly Obligations' });
    await expect(obligations).toBeVisible({ timeout: 20000 });
    await obligations.click();
    await expect(page.getByText('Adidas (Afterpay)').first()).toBeVisible({ timeout: 10000 });
    await page.keyboard.press('Escape');

    // Delete the PROVIDER — the top-level card menu, not the plan's.
    await page.goto('/#/debt');
    await expect(page.getByText('Afterpay').first()).toBeVisible({ timeout: 15000 });
    await page.locator('button:has(svg.lucide-ellipsis-vertical)').first().click();
    await page.getByRole('button', { name: 'Delete' }).click();
    // D1 (BL-O182): the delete asks first, and names the plan it takes.
    await expect(page.getByRole('dialog')).toContainText('Delete Afterpay and its 1 plan (Adidas)?');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete provider', exact: true }).click();
    await expect(page.getByText('Afterpay')).toHaveCount(0, { timeout: 15000 });

    // No ghost. Before the fix the plan was still in the collection group, so
    // the breakdown listed it — under "Unknown Provider", since the debt it
    // named had just been deleted.
    await page.goto('/#/dashboard');
    await expect(obligations).toBeVisible({ timeout: 20000 });
    await obligations.click();
    await expect(page.getByText('Adidas', { exact: false })).toHaveCount(0, { timeout: 10000 });
    await expect(page.getByText('Unknown Provider')).toHaveCount(0);
});

/**
 * Spec `C4` — you return the thing you bought.
 *
 * The gap this closes: before refunds existed the only two moves were to keep
 * paying a plan for goods you no longer own, or to delete it — which erased the
 * payments you really did make and left the money unaccounted for. Neither is
 * true, so the app was wrong after every return.
 *
 * Refunding does three things, and this asserts all three:
 *
 * 1. Unpaid installments are cancelled, so the plan stops asking for money.
 * 2. What was already paid comes back as INCOME. `debtContribution` (BL-O107)
 *    is what makes that safe — income linked to a debt is recorded and shown
 *    and never moves the balance — and `spendContribution` (BL-O42) is what
 *    makes it net out of the budget it was spent from.
 * 3. The plan's status leaves `active`, which is the entire server-side story:
 *    `onBNPLPlanWrite`, the daily minimums refresh and the client's
 *    collection-group subscription all filter `status == 'active'`, so it drops
 *    out of the provider balance, Monthly Obligations and Safe-to-Spend in one
 *    write, with nothing left to keep in step.
 *
 * Unlike the first spec in this file, this one asserts NO cascade state — no
 * provider balance, no minimum. Every effect above is a client write or a
 * client-side query filter, so pulling the functions emulator into it would buy
 * nothing. The trigger half of (3) is that `aggregateBnplPlans` counts only
 * `pending` installments and `onBNPLPlanWrite` queries only `status == 'active'`
 * plans; both are pinned directly in `src/utils/__tests__/bnplAggregation.test.ts`.
 */
test('refunding a plan cancels what is owed and credits back what was paid', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page);
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'BNPL cash', type: 'checking', balance: 1000 });

    // ── A $400 plan in four $100 installments ────────────────────────────────
    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Buy Now Pay Later').click();
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Zip');
    await page.getByRole('button', { name: 'Create Provider' }).click();

    await page.getByPlaceholder('e.g., Amazon, Nike').fill('Sofa');
    await page.getByPlaceholder('499.00').fill('400');
    await page.locator('input[type="date"]').first().fill(firstOfThisMonth());
    await expect(page.locator('div.max-h-40 input[type="date"]')).toHaveCount(4);
    await page.getByRole('button', { name: 'Add Plan', exact: true }).click();
    await expect(page.getByText('Zip').first()).toBeVisible({ timeout: 15000 });

    // ── Pay one installment, so there is something to credit back ────────────
    await page.goto('/#/expenses');
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 15000 });
    await page.getByText('Sofa', { exact: true }).first().click();
    const payButtons = page.getByRole('button', { name: 'Pay', exact: true });
    await expect(payButtons).toHaveCount(4);
    await payButtons.first().click();
    await page.getByLabel('Pay from account').selectOption('cash');
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(payButtons).toHaveCount(3, { timeout: 15000 });

    // ── Refund it ────────────────────────────────────────────────────────────
    //
    // From /#/debt, where the plan menu also carries Edit and Delete. The last
    // ellipsis on the page is the plan's; the first is the provider's.
    await page.goto('/#/debt');
    await expect(page.getByText('Sofa', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await page.locator('button:has(svg.lucide-ellipsis-vertical)').last().click();
    await page.getByRole('button', { name: 'Refund' }).click();

    // The modal states the consequences before the click, not after: what comes
    // back, and what stops being owed.
    //
    // Scoped to the modal, because by this point "$100.00" is also on the
    // payment toast and on the provider's "1 overdue · $100.00" badge — a bare
    // getByText matched four elements. Everything asserted here is text this
    // modal owns.
    const refundModal = page.locator('div.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: 'Refund Plan' })
    });
    await expect(refundModal).toBeVisible();
    await expect(refundModal.getByText('$100.00').first()).toBeVisible();
    await expect(refundModal.getByText('coming back to you')).toBeVisible();
    await expect(refundModal.getByText('3 unpaid installments')).toBeVisible();
    await refundModal.getByRole('button', { name: 'Refund', exact: true }).click();

    // ── 1 + 3: the plan leaves the active set ────────────────────────────────
    await expect(page.getByText('Sofa', { exact: true })).toHaveCount(0, { timeout: 20000 });

    // Monthly Obligations is the collection-group witness, the same one the
    // delete specs above use: it reads `allBNPLPlans`, filtered on
    // `status == 'active'`. A refunded plan is gone from it, so it is gone from
    // the minimums and from Safe-to-Spend too.
    await page.goto('/#/dashboard');
    const obligations = page.getByRole('heading', { name: 'Monthly Obligations' });
    await expect(obligations).toBeVisible({ timeout: 20000 });
    await obligations.click();
    await expect(page.getByText('Sofa (Zip)')).toHaveCount(0, { timeout: 10000 });

    // ── 2: and the $100 came back, as income ─────────────────────────────────
    await page.goto('/#/income');
    await expect(page.getByText('BNPL Refund: Sofa').first()).toBeVisible({ timeout: 20000 });
});

/**
 * Spec `C5` — move one installment's date, and nothing else.
 *
 * Providers move a payment date when you ask them to. Before this the only way
 * to reflect that was Edit Plan, which regenerates the whole schedule from the
 * start date and frequency — so it moved every OTHER installment too, and before
 * `BL-O106` it un-paid the settled ones as well. One date could not be moved on
 * its own.
 *
 * The "nothing else" half is what this spec is really for, so it checks the
 * things that should NOT have changed as carefully as the one that should.
 *
 * Client-only: the write is one field on one installment. The provider's
 * `minPayment` re-deriving from it belongs to `onBNPLPlanWrite`, and
 * `aggregateBnplPlans` reading a moved installment correctly is pinned in
 * `src/utils/__tests__/bnplAggregation.test.ts`.
 */
test('one installment can be moved without disturbing the rest of the plan', async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, 'bnpl-move');

    await createProviderWithPlan(page, 'Klarna', 'Nike', '400');

    await page.goto('/#/expenses');
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 15000 });
    await page.getByText('Nike', { exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(4);

    // Dates before the move, so "nothing else changed" can be asserted against
    // something real rather than asserted in the abstract.
    const dueDates = page.locator('div.text-\\[10px\\]');
    const before = await dueDates.allTextContents();

    // With the plan expanded, the ellipsis buttons are [plan menu, #1..#4] —
    // /#/expenses passes no provider props, so there is no provider menu above
    // them. The last is installment #4's.
    await page.locator('button:has(svg.lucide-ellipsis-vertical)').last().click();
    await page.getByRole('button', { name: 'Reschedule' }).click();

    await expect(page.getByRole('heading', { name: 'Reschedule Installment' })).toBeVisible();
    // A fixed far-future date, so this reads the same whatever day it runs on.
    await page.locator('input[type="date"]').last().fill('2027-06-15');
    await page.getByRole('button', { name: 'Move Date' }).click();

    // ── The one thing that should have changed ───────────────────────────────
    await expect(page.getByText(/moved from/)).toBeVisible({ timeout: 15000 });
    // Matched on the YEAR alone, not a formatted date. `formatDateForDisplay`
    // calls `toLocaleDateString(undefined, …)`, so the exact rendering follows
    // whatever locale the browser is running under — "6/15/2027" here, something
    // else on a CI runner configured differently. The year is the part that is
    // locale-independent, and no other installment in this plan is in 2027.
    await expect(page.getByText(/2027/)).toBeVisible();

    // ── And everything that should not ───────────────────────────────────────
    //
    // Still four installments, still four payable, still one plan. Exactly one
    // row carries the "moved from" note: the other three were not touched.
    await expect(page.getByRole('button', { name: 'Pay', exact: true })).toHaveCount(4);
    await expect(page.getByText(/moved from/)).toHaveCount(1);

    // The first three due dates are byte-for-byte what they were.
    const after = await dueDates.allTextContents();
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
});

/**
 * Spec `C6` / `BL-O118` — an interest-bearing plan actually charges interest.
 *
 * `apr` had been on `BNPLPlan` and in `bnplPlanSchema` since the form was
 * written, and was read by nothing. Worse than that: the plan form had no APR
 * input at all, so the field could only ever be set by loading a plan that
 * already had one. Affirm's 3-to-60-month products — the entire non-pay-in-4
 * line — were captured and then modelled at 0%, showing the user the price of
 * the item as the amount they would pay.
 *
 * $1,200 at 15% over 12 monthly payments amortises to $108.31/mo: about $99.7
 * of interest. The exact arithmetic is pinned in
 * `src/utils/__tests__/bnplAmortisation.test.ts`; this spec's job is to prove
 * the number reaches the schedule, the saved plan and the card.
 */
test('an interest-bearing plan amortises and says what it costs', async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, 'bnpl-apr');

    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Buy Now Pay Later').click();
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Affirm');
    await page.getByRole('button', { name: 'Create Provider' }).click();

    await page.getByPlaceholder('e.g., Amazon, Nike').fill('Sofa');
    await page.getByPlaceholder('499.00').fill('1200');
    // `exact` matters: "499.00" also contains a 4.
    await page.getByPlaceholder('4', { exact: true }).fill('12');
    await page.locator('select').filter({ hasText: 'Bi-weekly' }).selectOption('monthly');
    await page.locator('input[type="date"]').first().fill(firstOfThisMonth());

    // Still an even split while the rate is 0 — the pay-in-4 path is untouched.
    const rows = page.locator('div.max-h-40 input[type="number"]');
    await expect(rows).toHaveCount(12);
    await expect(rows.first()).toHaveValue('100.00');

    // Now charge interest.
    await page.getByPlaceholder('0', { exact: true }).fill('15');

    // The payment rises, and the form says what the plan will cost before it is
    // saved — the schedule regenerating on an APR change is itself new: `apr`
    // used to be inert, so nothing depended on it.
    await expect(rows.first()).toHaveValue('108.31', { timeout: 10000 });
    await expect(page.getByText(/\+\$99\.\d\d interest/)).toBeVisible();

    await page.getByRole('button', { name: 'Add Plan', exact: true }).click();
    await expect(page.getByText('Affirm').first()).toBeVisible({ timeout: 15000 });

    // And it survives the round trip to Firestore and back onto the card.
    // The card can update before the saving modal closes. Wait for that boundary
    // so this assertion cannot match the form's identical interest estimate.
    await expect(page.getByRole('dialog', { name: 'Add BNPL Plan' })).toBeHidden({ timeout: 15000 });
    await expect(page.getByText(/\+\$99\.\d\d interest/)).toBeVisible({ timeout: 15000 });
});

/**
 * The other half of `C6`: editing an interest-bearing plan must not compound it.
 *
 * The form's "Total Amount" field is the PURCHASE PRICE — it is what the
 * amortisation is handed as principal. But an interest-bearing plan's stored
 * `totalAmount` is the total of the PAYMENTS, because that is what
 * `onTransactionWrite` has to decrement `remainingBalance` down to. Loading the
 * stored figure into that field therefore feeds the interest back in as
 * principal.
 *
 * Two consequences, and the milder one is what actually bites: a plain re-save
 * makes `payable > total` false, so `principalAmount` is dropped and the card
 * silently stops reporting the interest. If a regeneration ever fires during an
 * edit, the plan amortises 15% on top of the 15% already in it, and compounds
 * again on every subsequent save.
 *
 * Found by reading the edit path after the feature was already pushed — the
 * create-path spec above passes either way.
 */
test('editing an interest-bearing plan keeps its interest, and does not compound it', async ({ page }) => {
    test.setTimeout(150_000);
    await signUp(page, 'bnpl-apr-edit');

    await page.goto('/#/debt');
    await page.getByRole('button', { name: 'Add Debt' }).first().click();
    await page.getByText('Buy Now Pay Later').click();
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Affirm');
    await page.getByRole('button', { name: 'Create Provider' }).click();

    await page.getByPlaceholder('e.g., Amazon, Nike').fill('Sofa');
    await page.getByPlaceholder('499.00').fill('1200');
    await page.getByPlaceholder('4', { exact: true }).fill('12');
    await page.locator('select').filter({ hasText: 'Bi-weekly' }).selectOption('monthly');
    await page.locator('input[type="date"]').first().fill(firstOfThisMonth());
    await page.getByPlaceholder('0', { exact: true }).fill('15');
    await expect(page.locator('div.max-h-40 input[type="number"]').first()).toHaveValue('108.31', { timeout: 10000 });
    await page.getByRole('button', { name: 'Add Plan', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Add BNPL Plan', exact: true })).toHaveCount(0);
    await expect(page.getByText(/\+\$99\.\d\d interest/)).toBeVisible({ timeout: 15000 });

    // Reopen the editor. The amount field must show the PRICE, not the payable
    // total — that is the whole fix.
    //
    // Navigate first and wait for the plan to render, the same sequence the
    // BL-O106 edit test above uses: clicking straight after Add Plan can land
    // on the provider's menu rather than the plan's, and both offer "Edit".
    await page.goto('/#/debt');
    await expect(page.getByText('Sofa', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    await page.locator('button:has(svg.lucide-ellipsis-vertical)').last().click();
    await page.getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByRole('button', { name: 'Update Plan' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByPlaceholder('499.00')).toHaveValue('1200');
    await expect(page.getByPlaceholder('0', { exact: true })).toHaveValue('15');

    // Save it unchanged.
    await page.getByRole('button', { name: 'Update Plan' }).click();

    // Wait for the dialog to go: its own preview shows the same figure, and
    // asserting while both are on screen is ambiguous rather than wrong.
    await expect(page.getByLabel('Edit BNPL Plan')).toHaveCount(0, { timeout: 15000 });

    // The interest is still there, and it is the SAME interest — not 15% of
    // $1,299.70 layered on top of the original.
    await expect(page.getByText(/\+\$99\.\d\d interest/)).toBeVisible({ timeout: 15000 });
});
