import { test, expect, Page } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * B3, `BL-O143`: any BNPL plan edit, even a rename, reset the plan's balance.
 *
 * `reconcileBnplPlanEdit` always set `remainingBalance` to the sum of the
 * pending installments, and the form sends its installments on every save. So
 * on a plan whose stored balance had drifted from its schedule, renaming the
 * merchant moved the balance, and the provider's balance followed, with no
 * payment. The rule now: a save that changes no installment keeps the stored
 * money fields; a schedule change on a drifted plan is refused, with a reason.
 *
 * Clicks through the real screens, reloads, and checks the numbers after the
 * reload. Screenshots go to `audit_evidence/B3/` (gitignored) for the
 * coordinator. The rule itself is pinned in `bnplPlanEdit.test.ts`.
 */
const shot = (name: string) => ({ path: `audit_evidence/B3/${name}.png`, fullPage: true });

/** The 15th of the month `offset` months from this one. */
const dayInMonth = (offset: number) => {
    const [year, month] = firstOfThisMonth().split('-').map(Number);
    const d = new Date(year, month - 1 + offset, 15);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-15`;
};

const planPath = 'debts/provider/bnpl_plans/desk';

/**
 * The card's case, made up: $80 in three payments, the first paid. The pending
 * two sum to $56, but the stored balance is $48. Drift like this is what R3
 * will resolve; until then an edit must not paper over it.
 */
const seedDriftedPlan = async (data: Awaited<ReturnType<typeof financeEmulator>>) => {
    await data.set('debts/provider', { id: 'provider', name: 'Synthetic BNPL', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    await data.set(planPath, { id: 'desk', userId: data.uid, merchant: 'Desk', totalAmount: 80, remainingBalance: 48,
        frequency: 'monthly', startDate: dayInMonth(-1), status: 'active', installments: [
            { id: 'one', amount: 24, dueDate: dayInMonth(-1), paidDate: dayInMonth(-1), status: 'paid' },
            { id: 'two', amount: 28, dueDate: dayInMonth(1), status: 'pending' },
            { id: 'three', amount: 28, dueDate: dayInMonth(2), status: 'pending' }
        ] });
    // onBNPLPlanWrite sums the active plans into the provider.
    await expect.poll(async () => (await data.get('debts/provider')).balance, { timeout: 30000 }).toBe(48);
};

const openPlanEdit = async (page: Page, merchant: string) => {
    await page.getByRole('button', { name: `Plan actions for ${merchant}`, exact: true }).click();
    await page.getByRole('button', { name: /Edit$/ }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByPlaceholder('e.g., Amazon, Nike')).toHaveValue(merchant);
};

/** What the plan row prints for its balance. */
const planRemaining = (page: Page, value: string) => page.getByText(value, { exact: true }).first();

test('renaming a BNPL plan keeps its stored balance, and the provider balance does not move', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'bnpl-plan-rename');
    const data = await financeEmulator(page, request);
    await seedDriftedPlan(data);

    await page.goto('/#/debt');
    await expect(planRemaining(page, '$48.00')).toBeVisible({ timeout: 20000 });
    await page.screenshot(shot('01-plan-before-rename'));

    await openPlanEdit(page, 'Desk');
    await page.getByPlaceholder('e.g., Amazon, Nike').fill('Standing desk');
    await page.screenshot(shot('02-rename-form'));

    // Zero the provider so the trigger's next recompute is visible: only
    // onBNPLPlanWrite puts a figure back, and it sums the plans as saved.
    await data.set('debts/provider', { ...(await data.get('debts/provider')), balance: 0 });

    await page.getByRole('button', { name: 'Update Plan', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => (await data.get(planPath)).merchant, { timeout: 20000 }).toBe('Standing desk');
    const renamed = await data.get(planPath);
    expect(renamed.remainingBalance).toBe(48);
    expect(renamed.totalAmount).toBe(80);
    expect(renamed.status).toBe('active');
    expect(renamed.installments.map((row: any) => [row.id, row.amount, row.status])).toEqual([['one', 24, 'paid'], ['two', 28, 'pending'], ['three', 28, 'pending']]);
    await expect.poll(async () => (await data.get('debts/provider')).balance, { timeout: 30000 }).not.toBe(0);
    expect((await data.get('debts/provider')).balance).toBe(48);
    // A rename moves no money.
    expect(await data.list('transactions')).toHaveLength(0);

    // ── After reload: the plan and the provider still show $48 ───────────────
    await page.reload();
    await expect(page.getByText('Standing desk', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await expect(planRemaining(page, '$48.00')).toBeVisible();
    await expect(page.getByText('$56.00', { exact: true })).toHaveCount(0);
    expect((await data.get(planPath)).remainingBalance).toBe(48);
    expect((await data.get('debts/provider')).balance).toBe(48);
    await page.screenshot(shot('03-after-reload'));
});

test('changing the schedule of a plan whose balance has drifted is refused and changes nothing', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'bnpl-plan-drift');
    const data = await financeEmulator(page, request);
    await seedDriftedPlan(data);
    const before = await data.get(planPath);

    await page.goto('/#/debt');
    await expect(planRemaining(page, '$48.00')).toBeVisible({ timeout: 20000 });
    await openPlanEdit(page, 'Desk');

    // Payment #2 from $28 to $30. #1 is paid, so its input is locked.
    const amounts = page.locator('div.max-h-40 input[type="number"]');
    await expect(amounts.first()).toBeDisabled();
    await amounts.nth(1).fill('30');
    await page.getByRole('button', { name: 'Update Plan', exact: true }).click();

    await expect(page.getByText("This plan's balance ($48.00) does not match its unpaid installments ($56.00)", { exact: false })).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot(shot('04-schedule-change-refused'));
    expect(await data.get(planPath)).toEqual(before);
    expect((await data.get('debts/provider')).balance).toBe(48);

    // The dialog's Close button, not Escape: Modal hears Escape only while focus
    // is inside the panel, and the save disables the form's fields (see B2).
    await page.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // ── After reload: nothing moved ───────────────────────────────────────────
    await page.reload();
    await expect(planRemaining(page, '$48.00')).toBeVisible({ timeout: 20000 });
    expect(await data.get(planPath)).toEqual(before);
    expect((await data.get('debts/provider')).balance).toBe(48);
    expect(await data.list('transactions')).toHaveLength(0);
    await page.screenshot(shot('05-after-reload'));
});
