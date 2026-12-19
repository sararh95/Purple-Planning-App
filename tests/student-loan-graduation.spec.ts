import { test, expect, Page, Route } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * B7, `BL-O146`: auto-graduation of an in-school student loan.
 *
 * When a loan's graduation date had come, `FinanceContext` saved the whole debt
 * from the browser's copy, with the status changed to repayment. That copy
 * includes the balance and the whole `studentLoanDetails` map, so anything that
 * reached the server after the copy was read and before the save landed was
 * undone: a payment from another device, or another device's interest ticker
 * (balance and `lastInterestDate`). Graduation now changes one field,
 * `studentLoanDetails.status`, decided again from the stored loan.
 *
 * Clicks through the real screens, reloads, and checks the numbers after the
 * reload. Screenshots go to `audit_evidence/B7/` (gitignored) for the
 * coordinator. The rule itself is pinned in `debtCorrection.test.ts`.
 */
const shot = (name: string) => ({ path: `audit_evidence/B7/${name}.png`, fullPage: true });

/** Local calendar dates from the browser's own clock, the way the app reads them. */
const localDates = (page: Page) => page.evaluate(() => {
    const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const now = new Date();
    return {
        today: iso(now),
        yesterday: iso(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)),
        nextYear: iso(new Date(now.getFullYear() + 1, now.getMonth(), Math.min(now.getDate(), 28))),
        twoYearsAgo: iso(new Date(now.getFullYear() - 2, now.getMonth(), Math.min(now.getDate(), 28))),
    };
});

/** What `DebtCard` prints for a balance. */
const shown = (page: Page, balance: number) => page.evaluate(value => value.toLocaleString('en-US', { style: 'currency', currency: 'USD' }), balance);

/**
 * An in-school loan: $10,000 at 5%, disbursed two years ago. Made-up data.
 * Interest was already charged today, so the interest ticker charges nothing
 * on load and the numbers stay round.
 */
const studentLoan = (dates: Awaited<ReturnType<typeof localDates>>, graduationDate: string) => ({
    id: 'loan', name: 'Grad Loan', type: 'student_loan', balance: 10000, rate: 5, minPayment: 0, dueDate: 15, frequency: 'monthly',
    studentLoanDetails: { disbursementDate: dates.twoYearsAgo, graduationDate, status: 'in_school', originalPrincipal: 10000, originationFee: 50, lastInterestDate: dates.today },
});

const graduatedToast = (page: Page) => page.getByText(/1 Student Loan graduated to Repayment/).first();

test('graduation moves the loan to repayment and keeps its balance and other details', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'loan-graduate');
    const data = await financeEmulator(page, request);
    const dates = await localDates(page);
    const seeded = studentLoan(dates, dates.yesterday);
    await data.set('debts/loan', seeded);

    await page.goto('/#/debt');
    await expect(graduatedToast(page)).toBeVisible({ timeout: 20000 });
    await expect.poll(async () => (await data.get('debts/loan')).studentLoanDetails.status, { timeout: 20000 }).toBe('repayment');
    const graduated = await data.get('debts/loan');
    expect(graduated.balance).toBe(10000);
    expect(graduated.studentLoanDetails).toEqual({ ...seeded.studentLoanDetails, status: 'repayment' });
    await expect(page.getByText(await shown(page, 10000)).first()).toBeVisible();
    await page.screenshot(shot('01-graduated'));

    // ── After reload: still in repayment, nothing else moved ─────────────────
    await page.reload();
    await expect(page.getByRole('button', { name: 'Debt options for Grad Loan', exact: true })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(await shown(page, 10000)).first()).toBeVisible();
    await expect(page.getByText('Deferred', { exact: true })).toHaveCount(0);
    const reloaded = await data.get('debts/loan');
    expect(reloaded.balance).toBe(10000);
    expect(reloaded.studentLoanDetails).toEqual({ ...seeded.studentLoanDetails, status: 'repayment' });
    await page.screenshot(shot('02-after-reload'));
});

test('a payment that reaches the server while graduation is saving is not undone', async ({ page, request }) => {
    test.setTimeout(150_000);
    await signUp(page, 'loan-graduate-race');
    const data = await financeEmulator(page, request);
    const dates = await localDates(page);

    // Graduating next year: nothing happens on load.
    await data.set('debts/loan', studentLoan(dates, dates.nextYear));
    await page.goto('/#/debt');
    await expect(page.getByText(await shown(page, 10000)).first()).toBeVisible({ timeout: 20000 });
    await expect(page.getByText('Deferred', { exact: true }).first()).toBeVisible();
    await page.screenshot(shot('03-in-school'));

    // Hold this tab's Firestore writes for a moment, so that another device's
    // change can reach the server first. Reads keep flowing. The Write channel
    // carries ordinary saves; documents:commit carries transactions.
    const held: Route[] = [];
    let holding = true;
    const isWrite = (url: URL) => url.pathname.endsWith('/google.firestore.v1.Firestore/Write/channel') || url.pathname.endsWith('/documents:commit');
    await page.route(isWrite, route => { if (holding) held.push(route); else void route.continue().catch(() => {}); });

    try {
        // On her phone, Sara moves the graduation date to yesterday. This tab
        // sees it and starts graduating the loan.
        const before = await data.get('debts/loan');
        await data.set('debts/loan', { ...before, studentLoanDetails: { ...before.studentLoanDetails, graduationDate: dates.yesterday } });
        await expect.poll(() => held.length, { timeout: 20000 }).toBeGreaterThan(0);

        // Before that save reaches the server, a $100 payment lands from the phone.
        const current = await data.get('debts/loan');
        expect(current.studentLoanDetails.status).toBe('in_school');
        await data.set('debts/loan', { ...current, balance: 9900 });
    } finally {
        holding = false;
        for (const route of held.splice(0)) await route.continue().catch(() => {});
        await page.unroute(isWrite);
    }

    // The loan moves to repayment, and the payment stands.
    await expect.poll(async () => (await data.get('debts/loan')).studentLoanDetails.status, { timeout: 20000 }).toBe('repayment');
    const graduated = await data.get('debts/loan');
    expect(graduated.balance).toBe(9900);
    expect(graduated.studentLoanDetails).toEqual({ ...studentLoan(dates, dates.yesterday).studentLoanDetails, status: 'repayment' });
    await page.screenshot(shot('04-graduated-after-payment'));

    // ── After reload: $9,900, in repayment ───────────────────────────────────
    await page.reload();
    await expect(page.getByRole('button', { name: 'Debt options for Grad Loan', exact: true })).toBeVisible({ timeout: 20000 });
    await expect(page.getByText(await shown(page, 9900)).first()).toBeVisible();
    await expect(page.getByText('Deferred', { exact: true })).toHaveCount(0);
    const reloaded = await data.get('debts/loan');
    expect(reloaded.balance).toBe(9900);
    expect(reloaded.studentLoanDetails.status).toBe('repayment');
    await page.screenshot(shot('05-after-reload'));
});
