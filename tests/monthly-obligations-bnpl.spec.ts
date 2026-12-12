import { test, expect, Page, APIRequestContext } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H11, `BL-O185`: the Dashboard's Monthly Obligations card with BNPL (bug hunt
 * J1, findings F2 and F3; report `docs/bug-hunt/hunts/J1-bnpl.md`).
 *
 * F2. Last month's unpaid installment vanished from the card, while
 *     Safe-to-Spend kept holding it, so the two cards disagreed.
 * F3. Paying a plan's last installment made "Paid" go down: the finished plan
 *     dropped out of the card, and out of the calendar.
 *
 * The made-up user is the J1 hunt's, dates relative to today:
 *
 *   QA Checking 2000, QA Savings 500.
 *   QA Klarna (limit 1000)
 *     QA Sofa       4 x 50: last month 1st (paid), last month 15th (UNPAID, overdue),
 *                   this month's last day, next month 25th
 *     QA Headphones 3 x 40: this month 1st (paid), this month's last day, next month 10th
 *   QA Afterpay (no limit)
 *     QA Boots      4 x 25: last month 20th (paid), this month 1st (paid from Savings),
 *                   this month's last day, next month 25th
 *     QA Lamp       2 x 30: this month 1st (paid), this month's last day
 *
 * The five history payments are real transactions, so the real trigger moves
 * the money. The rule checked after every reload: Remaining on the card equals
 * "Unpaid debt payments" on Safe-to-Spend. Clicks through the real screens.
 * Screenshots go to `audit_evidence/H11/` (gitignored) for the coordinator.
 * The numbers are pinned on the real code in `monthlyObligationsBnpl.test.tsx`.
 */

const shot = (name: string) => ({ path: `audit_evidence/H11/${name}.png`, fullPage: true });

const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const thisM = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const prevM = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
const nextM = `${next.getFullYear()}-${pad(next.getMonth() + 1)}`;
const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
const monthEnd = `${thisM}-${pad(lastDay)}`;

type Data = Awaited<ReturnType<typeof financeEmulator>>;
const inst = (id: string, amount: number, dueDate: string) => ({ id, amount, dueDate, status: 'pending' });
const plan = (uid: string, id: string, merchant: string, installments: ReturnType<typeof inst>[]) => {
    const total = installments.reduce((sum, row) => sum + row.amount, 0);
    return { id, userId: uid, merchant, status: 'active', frequency: 'monthly', startDate: installments[0].dueDate, apr: 0,
        totalAmount: total, remainingBalance: total, installments };
};
const historyPayment = (id: string, debt: string, planId: string, installmentId: string, amount: number, date: string, merchant: string, account = 'checking') => ({
    id, type: 'expense', amount, date, category: 'Debt', description: `Seeded payment: ${merchant} ${installmentId}`,
    linkedDebtId: debt, linkedPlanId: planId, linkedInstallmentId: installmentId, sourceAccountId: account
});

/** What the server holds: cash, provider [balance, minimum], plan remaining. */
async function money(data: Data) {
    const [checking, savings, klarna, afterpay] = await Promise.all(['accounts/checking', 'accounts/savings', 'debts/klarna', 'debts/afterpay'].map(path => data.get(path)));
    const remaining = async (path: string) => (await data.get(path))?.remainingBalance ?? null;
    return {
        checking: checking?.balance, savings: savings?.balance,
        klarna: klarna ? [klarna.balance, klarna.minPayment] : null,
        afterpay: afterpay ? [afterpay.balance, afterpay.minPayment] : null,
        plans: [await remaining('debts/klarna/bnpl_plans/sofa'), await remaining('debts/klarna/bnpl_plans/phones'),
            await remaining('debts/afterpay/bnpl_plans/boots'), await remaining('debts/afterpay/bnpl_plans/lamp')]
    };
}
const SEEDED = { checking: 1855, savings: 475, klarna: [230, 140], afterpay: [80, 55], plans: [150, 80, 50, 30] };

async function seed(page: Page, request: APIRequestContext, prefix: string) {
    await signUp(page, prefix);
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('accounts/savings', { id: 'savings', name: 'QA Savings', type: 'savings', balance: 500 });
    await data.set('debts/klarna', { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, creditLimit: 1000, bnplPlans: [] });
    await data.set('debts/afterpay', { id: 'afterpay', name: 'QA Afterpay', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    await data.set('debts/klarna/bnpl_plans/sofa', plan(data.uid, 'sofa', 'QA Sofa',
        [inst('s1', 50, `${prevM}-01`), inst('s2', 50, `${prevM}-15`), inst('s3', 50, monthEnd), inst('s4', 50, `${nextM}-25`)]));
    await data.set('debts/klarna/bnpl_plans/phones', plan(data.uid, 'phones', 'QA Headphones',
        [inst('h1', 40, `${thisM}-01`), inst('h2', 40, monthEnd), inst('h3', 40, `${nextM}-10`)]));
    await data.set('debts/afterpay/bnpl_plans/boots', plan(data.uid, 'boots', 'QA Boots',
        [inst('b1', 25, `${prevM}-20`), inst('b2', 25, `${thisM}-01`), inst('b3', 25, monthEnd), inst('b4', 25, `${nextM}-25`)]));
    await data.set('debts/afterpay/bnpl_plans/lamp', plan(data.uid, 'lamp', 'QA Lamp',
        [inst('l1', 30, `${thisM}-01`), inst('l2', 30, monthEnd)]));
    // One payment at a time, each settled before the next, as a person would make them.
    const history = [
        historyPayment('seed-s1', 'klarna', 'sofa', 's1', 50, `${prevM}-01`, 'QA Sofa'),
        historyPayment('seed-h1', 'klarna', 'phones', 'h1', 40, `${thisM}-01`, 'QA Headphones'),
        historyPayment('seed-b1', 'afterpay', 'boots', 'b1', 25, `${prevM}-20`, 'QA Boots'),
        historyPayment('seed-b2', 'afterpay', 'boots', 'b2', 25, `${thisM}-01`, 'QA Boots', 'savings'),
        historyPayment('seed-l1', 'afterpay', 'lamp', 'l1', 30, `${thisM}-01`, 'QA Lamp'),
    ];
    for (const row of history) {
        await data.set(`transactions/${row.id}`, row);
        const path = `debts/${row.linkedDebtId}/bnpl_plans/${row.linkedPlanId}`;
        await expect.poll(async () => (await data.get(path))?.installments?.find((i: any) => i.id === row.linkedInstallmentId)?.status,
            { timeout: 45000 }).toBe('paid');
    }
    await expect.poll(() => money(data), { timeout: 45000 }).toEqual(SEEDED);
    return data;
}

const safeToSpend = (page: Page) => page.getByRole('region', { name: 'Safe To Spend' });
const unpaidDebts = (page: Page) => safeToSpend(page).locator('div').filter({ has: page.getByText('Unpaid debt payments', { exact: true }) }).locator('dd');
const obligations = (page: Page) => page.locator('div').filter({ has: page.getByRole('heading', { name: 'Monthly Obligations' }) }).filter({ hasText: 'Remaining:' }).last();
const obligation = (page: Page, label: 'Total Expected' | 'Paid') => obligations(page).getByText(label, { exact: true }).locator('xpath=following-sibling::p[1]');
const obligationRemaining = (page: Page) => obligations(page).getByText('Remaining:', { exact: true }).locator('xpath=following-sibling::span[1]');
const breakdownSection = (page: Page, title: 'Remaining Items' | 'Paid') => page.getByRole('heading', { name: 'Obligations Breakdown' })
    .locator('xpath=ancestor::div[contains(@class,"max-w-lg")][1]').getByRole('heading', { name: title, exact: true }).locator('..');
const calendarDay = (page: Page, day: number) => page.locator('div.h-10.cursor-pointer').filter({ has: page.getByText(String(day), { exact: true }) }).first();
const selectedDay = (page: Page) => page.getByRole('heading', { name: 'Selected Day Details' }).locator('..');

async function dashboard(page: Page) {
    await page.goto('/#/dashboard');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Monthly Obligations' })).toBeVisible({ timeout: 20000 });
}
async function expenses(page: Page) {
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 20000 });
}
async function payFromCard(page: Page, merchant: string, account = 'checking') {
    await page.getByText(merchant, { exact: true }).first().click();
    await page.getByRole('button', { name: 'Pay', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toBeVisible();
    await page.getByLabel('Pay from account').selectOption(account);
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toHaveCount(0, { timeout: 15000 });
}
/** The card's three numbers, and the debt Safe-to-Spend holds back. Remaining must equal it. */
async function expectCard(page: Page, card: { expected: string; paid: string; remaining: string }, held: string) {
    await expect(unpaidDebts(page)).toHaveText(held);
    await expect(obligation(page, 'Total Expected')).toHaveText(card.expected);
    await expect(obligation(page, 'Paid')).toHaveText(card.paid);
    await expect(obligationRemaining(page)).toHaveText(card.remaining);
    expect(`-${card.remaining}.00`, 'Monthly Obligations Remaining equals what Safe-to-Spend holds for debt').toBe(held);
}

test.describe('H11 Monthly Obligations with BNPL (BL-O185)', () => {
    test.beforeEach(() => { test.setTimeout(300_000); });

    test('the card agrees with Safe-to-Spend before and after each payment, and keeps a finished plan', async ({ page, request }) => {
        page.setDefaultTimeout(20000);
        const data = await seed(page, request, 'h11-pay');

        // ── S0: Sofa's $50 from last month is still unpaid ───────────────────
        // This month's installments are 240, of which 95 paid. Plus that $50
        // (DEBT_SPEC C3): 290 expected, 195 left, the 195 Safe-to-Spend holds.
        await dashboard(page);
        await expectCard(page, { expected: '$290', paid: '$95', remaining: '$195' }, '-$195.00');
        await page.screenshot(shot('01-dashboard-seeded'));
        await obligations(page).click();
        await expect(breakdownSection(page, 'Remaining Items').getByText('QA Sofa (QA Klarna) · overdue', { exact: true })).toBeVisible();
        await page.screenshot(shot('02-breakdown-seeded'));

        // Next month does not repeat the overdue $50: Sofa 50 + Headphones 40 + Boots 25.
        await dashboard(page);
        await page.locator('header button:has(svg.lucide-chevron-right)').first().click();
        await expect(page.locator('header').getByText(next.toLocaleString('en-US', { month: 'long', year: 'numeric' }), { exact: true })).toBeVisible();
        await expect(obligation(page, 'Total Expected')).toHaveText('$115');
        await expect(obligation(page, 'Paid')).toHaveText('$0');
        await page.screenshot(shot('03-dashboard-next-month'));

        // ── Pay Sofa's overdue $50 from Checking, on the provider card ───────
        await expenses(page);
        await payFromCard(page, 'QA Sofa');
        await expect.poll(() => money(data), { timeout: 45000 }).toEqual({ ...SEEDED, checking: 1805, klarna: [180, 90], plans: [100, 80, 50, 30] });
        await dashboard(page);
        // The $50 was paid this month: Paid goes up by 50, Total Expected stays.
        await expectCard(page, { expected: '$290', paid: '$145', remaining: '$145' }, '-$145.00');
        await expect(safeToSpend(page).locator('p.text-4xl')).toHaveText('$2,135.00');
        await page.screenshot(shot('04-dashboard-after-overdue-paid'));

        // ── Pay Lamp's last $30 from Checking: the plan finishes ─────────────
        await expenses(page);
        await payFromCard(page, 'QA Lamp');
        await expect.poll(() => money(data), { timeout: 45000 }).toEqual({ ...SEEDED, checking: 1775, klarna: [180, 90], afterpay: [50, 25], plans: [100, 80, 50, 0] });
        await expect.poll(async () => (await data.get('debts/afterpay/bnpl_plans/lamp'))?.status, { timeout: 45000 }).toBe('completed');
        await dashboard(page);
        // 30 more paid this month: 145 + 30. Left: Sofa 50, Headphones 40, Boots 25.
        await expectCard(page, { expected: '$290', paid: '$175', remaining: '$115' }, '-$115.00');
        await expect(safeToSpend(page).locator('p.text-4xl')).toHaveText('$2,135.00');
        await page.screenshot(shot('05-dashboard-after-lamp-finished'));
        await obligations(page).click();
        await expect(breakdownSection(page, 'Paid').getByText('QA Lamp (QA Afterpay)', { exact: true })).toHaveCount(2);
        await page.screenshot(shot('06-breakdown-after-lamp-finished'));

        // The finished plan stays on the calendar, on both of its due dates.
        await dashboard(page);
        await calendarDay(page, 1).click();
        await expect(selectedDay(page)).toContainText('QA Lamp (QA Afterpay)');
        await page.screenshot(shot('07-calendar-day-1'));
        await dashboard(page);
        await calendarDay(page, lastDay).click();
        await expect(selectedDay(page)).toContainText('QA Lamp (QA Afterpay)');
        await page.screenshot(shot('08-calendar-month-end'));
    });

    test('a refunded plan stays off the card, as today (Sara has not ruled on it)', async ({ page, request }) => {
        page.setDefaultTimeout(20000);
        const data = await seed(page, request, 'h11-refund');
        await expenses(page);
        await page.getByRole('button', { name: 'Plan actions for QA Boots', exact: true }).click();
        await page.getByRole('button', { name: 'Refund', exact: true }).click();
        // B6: each payment returns to its recorded source after live data loads.
        // b1 returns $25 to Checking (1855 + 25); b2 returns $25 to Savings (475 + 25).
        const refundDialog = page.locator('div.fixed.inset-0').filter({ has: page.getByRole('heading', { name: 'Refund Plan', exact: true }) });
        const refundButton = refundDialog.getByRole('button', { name: 'Refund', exact: true });
        await expect(refundButton).toBeEnabled();
        await expect(refundDialog.getByRole('list', { name: 'Where the money goes' })).toContainText('$25.00 back to QA Checking');
        await expect(refundDialog.getByRole('list', { name: 'Where the money goes' })).toContainText('$25.00 back to QA Savings');
        await refundButton.click();
        await expect.poll(() => money(data), { timeout: 45000 }).toEqual({ ...SEEDED, checking: 1880, savings: 500, afterpay: [30, 30], plans: [150, 80, 0, 30] });
        await dashboard(page);
        // Boots is gone from the card, its $25 paid this month included, as before
        // this fix. Owed now: Sofa 50 + 50, Headphones 40, Lamp 30 = 170.
        await expectCard(page, { expected: '$240', paid: '$70', remaining: '$170' }, '-$170.00');
        await expect(safeToSpend(page).locator('p.text-4xl')).toHaveText('$2,210.00');
        await obligations(page).click();
        await expect(page.getByRole('heading', { name: 'Obligations Breakdown' }).locator('xpath=ancestor::div[contains(@class,"max-w-lg")][1]')).not.toContainText('QA Boots');
        await page.screenshot(shot('09-breakdown-after-refund'));
    });
});
