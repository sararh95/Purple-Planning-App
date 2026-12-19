import { test, expect, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * B2, `BL-O142`: editing a debt in the Debt Manager.
 *
 * The edit form rebuilt `studentLoanDetails` without `lastInterestDate`, and
 * `updateDoc` replaces the whole map. On the next load the interest ticker found
 * no date and charged interest again from the disbursement date: about $1,000 on
 * a $10,000 loan at 5% disbursed two years ago. The form also sent the balance it
 * loaded, every time, so a rename could undo a payment that landed meanwhile.
 * Review finding: the first fix corrected the balance before the other fields
 * were checked, so an edit refused for its APR had already moved the balance.
 *
 * Clicks through the real screens, reloads, and checks the numbers after the
 * reload. Screenshots go to `audit_evidence/B2/` (gitignored) for the
 * coordinator.
 */
const shot = (name: string) => ({ path: `audit_evidence/B2/${name}.png`, fullPage: true });

/** Local calendar dates from the browser's own clock, the way the app reads them. */
const localDates = (page: Page) => page.evaluate(() => {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    return {
        today: iso(now),
        yesterday: iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)),
        twoYearsAgo: iso(new Date(now.getFullYear() - 2, now.getMonth(), Math.min(now.getDate(), 28))),
    };
});

/** What `DebtCard` prints for a balance. */
const shown = (page: Page, balance: number) => page.evaluate(value => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }), balance);

/** An in-school loan: $10,000 at 5%, disbursed two years ago. Made-up data. */
const studentLoan = (disbursementDate: string, lastInterestDate: string) => ({
    id: 'loan', name: 'Grad Loan', type: 'student_loan', balance: 10000, rate: 5, minPayment: 0, dueDate: 15, frequency: 'monthly',
    studentLoanDetails: { disbursementDate, status: 'in_school', originalPrincipal: 10000, lastInterestDate },
});

const openEdit = async (page: Page, name: string) => {
    await page.getByRole('button', { name: `Debt options for ${name}`, exact: true }).click();
    await page.getByRole('button', { name: 'Edit Details' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByPlaceholder('e.g., Chase Sapphire')).toHaveValue(name);
};
const balanceField = (page: Page) => page.getByRole('dialog').getByPlaceholder('0.00').first();
const aprField = (page: Page) => page.getByRole('dialog').getByPlaceholder('24.99');
const save = (page: Page) => page.getByRole('dialog').locator('button[type=submit]').click();

/**
 * The interest ticker runs once the debts load after a reload, and writes only
 * if it finds interest to charge. There is no signal for "it looked and charged
 * nothing", so wait long enough for its write to land if it was going to.
 */
const letTheTickerRun = (page: Page) => page.waitForTimeout(3000);

test('renaming an in-school student loan keeps its interest date and a payment that landed meanwhile', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'loan-rename');
    const data = await financeEmulator(page, request);
    const dates = await localDates(page);

    // The card's case: interest last charged yesterday.
    await data.set('debts/loan', studentLoan(dates.twoYearsAgo, dates.yesterday));

    // On load the ticker charges one day of interest and moves the date to today.
    await expect.poll(async () => (await data.get('debts/loan'))?.studentLoanDetails?.lastInterestDate, { timeout: 20000 }).toBe(dates.today);
    const accrued: number = (await data.get('debts/loan')).balance;
    expect(accrued).toBeGreaterThan(10000);
    expect(accrued).toBeLessThan(10002);

    await page.goto('/#/debt');
    await expect(page.getByText(await shown(page, accrued)).first()).toBeVisible({ timeout: 15000 });
    await page.screenshot(shot('01-loan-before-edit'));
    await openEdit(page, 'Grad Loan');

    // While the form is open, a $100 payment lands from another device.
    const afterPayment = Math.round((accrued - 100) * 100) / 100;
    await data.set('debts/loan', { ...(await data.get('debts/loan')), balance: afterPayment });

    // Rename only. The balance field still shows the balance the form loaded.
    await page.getByPlaceholder('e.g., Chase Sapphire').fill('Grad Loan Navient');
    await page.screenshot(shot('02-rename-form'));
    await save(page);
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => (await data.get('debts/loan')).name, { timeout: 20000 }).toBe('Grad Loan Navient');
    const renamed = await data.get('debts/loan');
    // The interest date survived the edit.
    expect(renamed.studentLoanDetails).toMatchObject({ lastInterestDate: dates.today, disbursementDate: dates.twoYearsAgo, status: 'in_school', originalPrincipal: 10000 });
    // The form's old balance was not sent, so the payment stands.
    expect(renamed.balance).toBe(afterPayment);
    // A rename is not a balance correction.
    expect(await data.list('transactions')).toHaveLength(0);

    // ── After reload: no second charge from the disbursement date ────────────
    await page.reload();
    await expect(page.getByRole('button', { name: 'Debt options for Grad Loan Navient', exact: true })).toBeVisible({ timeout: 20000 });
    await letTheTickerRun(page);
    const reloaded = await data.get('debts/loan');
    expect(reloaded.balance).toBe(afterPayment);
    expect(reloaded.studentLoanDetails.lastInterestDate).toBe(dates.today);
    await expect(page.getByText(await shown(page, afterPayment)).first()).toBeVisible();
    await page.screenshot(shot('03-after-reload'));
});

test('a balance typed on purpose goes through the checked correction, refuses a stale balance, and restarts the interest clock', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'loan-correct');
    const data = await financeEmulator(page, request);
    const dates = await localDates(page);

    // Interest already charged today, so this load charges none and the numbers stay round.
    await data.set('debts/loan', studentLoan(dates.twoYearsAgo, dates.today));
    await page.goto('/#/debt');
    await expect(page.getByText(await shown(page, 10000)).first()).toBeVisible({ timeout: 15000 });

    // The app has been open since yesterday: the ticker last ran then, and it
    // does not run again until the next load. The balance holds interest to yesterday.
    const loaded = await data.get('debts/loan');
    await data.set('debts/loan', { ...loaded, studentLoanDetails: { ...loaded.studentLoanDetails, lastInterestDate: dates.yesterday } });

    await openEdit(page, 'Grad Loan');
    await expect(balanceField(page)).toHaveValue('10000');

    // A refused edit changes nothing. APR 101 fails the check, so the new
    // balance typed beside it must not be saved either (B2 review finding 1).
    await balanceField(page).fill('9500');
    await aprField(page).fill('101');
    await save(page);
    await expect(page.getByText('Invalid update data: Interest rate must be between 0-100')).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot(shot('04a-invalid-apr-refused'));
    expect((await data.get('debts/loan')).balance).toBe(10000);
    expect(await data.list('transactions')).toHaveLength(0);
    await aprField(page).fill('5');

    // While the form is open, a $100 payment lands from another device.
    const paid = await data.get('debts/loan');
    await data.set('debts/loan', { ...paid, balance: 9900 });

    // She types the balance from her statement and saves.
    await balanceField(page).fill('9500');
    await save(page);

    // The stored balance moved since the form loaded: refused, says so, writes nothing.
    await expect(page.getByText('The balance changed. Cancel and reopen the editor to review it.')).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.screenshot(shot('04-stale-balance-refused'));
    expect((await data.get('debts/loan')).balance).toBe(9900);
    expect(await data.list('transactions')).toHaveLength(0);

    // ── Reopen: the form shows the new balance and asks again ────────────────
    // The dialog's Close button, not Escape. Modal hears Escape only while focus
    // is inside the panel, and Chrome drops focus to the page when the form
    // disables its fields during the save, so Escape does nothing here.
    await page.getByRole('dialog').getByRole('button', { name: 'Close dialog' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText(await shown(page, 9900)).first()).toBeVisible({ timeout: 15000 });
    await openEdit(page, 'Grad Loan');
    await expect(balanceField(page)).toHaveValue('9900');
    await balanceField(page).fill('9500');
    await page.screenshot(shot('05-correction-form'));
    await save(page);
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => (await data.get('debts/loan')).balance, { timeout: 20000 }).toBe(9500);
    // The number she typed already includes interest, so the clock restarts today.
    expect((await data.get('debts/loan')).studentLoanDetails).toMatchObject({ lastInterestDate: dates.today, disbursementDate: dates.twoYearsAgo, status: 'in_school' });
    // One audit row from the correction command. It moves no money.
    const rows = await data.list('transactions');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ type: 'transfer', category: 'Balance Reconciliation', amount: 400, date: dates.today });

    // ── After reload: the typed balance stands, with no interest charged on top ──
    await page.reload();
    await expect(page.getByRole('button', { name: 'Debt options for Grad Loan', exact: true })).toBeVisible({ timeout: 20000 });
    await letTheTickerRun(page);
    const reloaded = await data.get('debts/loan');
    expect(reloaded.balance).toBe(9500);
    expect(reloaded.studentLoanDetails.lastInterestDate).toBe(dates.today);
    await expect(page.getByText(await shown(page, 9500)).first()).toBeVisible();
    await page.screenshot(shot('06-after-reload'));
});
