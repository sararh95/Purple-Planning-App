import { test, expect, Page, APIRequestContext } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * B6, `BL-O145`: a BNPL refund sends each payment back to where it came from.
 *
 * Sara's rule (Nov 4): each payment goes back to the source it recorded, its
 * account or its card. A payment with no recorded source is listed, and she is
 * asked, with the default "no money came back". The dialog says where each
 * amount goes before it happens.
 *
 * Before the fix the dialog offered one optional account and started on "No
 * account linked" whenever a plan had two payers. A plan paid from Checking and
 * from Savings got nothing back by default, or everything back into one of them.
 * A card could not get its money back at all.
 *
 * The made-up user is the J1 hunt's (`docs/bug-hunt/hunts/J1-bnpl.md`), cut down
 * to what each test needs: QA Boots, 4 x 25 on QA Afterpay, paid once from QA
 * Checking and once from QA Savings. The payments are written as real
 * transactions, so the real trigger moves the money. Clicks through the real
 * screens, reloads, and checks the numbers after each reload. Screenshots go
 * to `audit_evidence/B6/` (gitignored). The split itself is pinned in
 * `src/utils/__tests__/bnplRefund.test.ts`.
 */

const shot = (name: string) => ({ path: `audit_evidence/B6/${name}.png`, fullPage: true });

const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const thisM = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
const prevM = `${prev.getFullYear()}-${pad(prev.getMonth() + 1)}`;
const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
const nextM = `${next.getFullYear()}-${pad(next.getMonth() + 1)}`;
const monthEnd = `${thisM}-${pad(new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate())}`;

type Data = Awaited<ReturnType<typeof financeEmulator>>;
const inst = (id: string, amount: number, dueDate: string, status = 'pending') => ({ id, amount, dueDate, status });
const plan = (uid: string, id: string, merchant: string, installments: ReturnType<typeof inst>[], remainingBalance: number) => ({
    id, userId: uid, merchant, status: 'active', frequency: 'monthly', startDate: installments[0].dueDate, apr: 0,
    totalAmount: installments.reduce((sum, row) => sum + row.amount, 0), remainingBalance, installments
});
const payment = (id: string, debt: string, planId: string, installmentId: string, amount: number, date: string, source: { sourceAccountId?: string; sourceDebtId?: string }) => ({
    id, type: 'expense', amount, date, category: 'Debt', description: `Seeded payment: ${planId} ${installmentId}`,
    linkedDebtId: debt, linkedPlanId: planId, linkedInstallmentId: installmentId, ...source
});

/** Write each payment and wait for the trigger to settle it, as a person would pay them. */
async function pay(data: Data, rows: ReturnType<typeof payment>[]) {
    for (const row of rows) {
        await data.set(`transactions/${row.id}`, row);
        const path = `debts/${row.linkedDebtId}/bnpl_plans/${row.linkedPlanId}`;
        await expect.poll(async () => (await data.get(path))?.installments?.find((i: any) => i.id === row.linkedInstallmentId)?.status,
            { timeout: 45000 }).toBe('paid');
    }
}

async function expenses(page: Page) {
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 20000 });
}
const refundDialog = (page: Page) => page.locator('div.fixed.inset-0').filter({ has: page.getByRole('heading', { name: 'Refund Plan', exact: true }) });
async function openRefund(page: Page, merchant: string) {
    await page.getByRole('button', { name: `Plan actions for ${merchant}`, exact: true }).click();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(refundDialog(page)).toBeVisible();
}
/** The Pay dialog lists every cash account with its balance: the screen's own word on both accounts. */
async function accountsOnScreen(page: Page, merchant: string) {
    await page.getByText(merchant, { exact: true }).first().click();
    await page.getByRole('button', { name: 'Pay', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toBeVisible();
    const options = await page.getByLabel('Pay from account').locator('option').allTextContents();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toHaveCount(0);
    await page.getByText(merchant, { exact: true }).first().click();
    return options.filter(option => option.startsWith('QA '));
}
const refundRows = async (data: Data) => (await data.list('transactions')).filter(row => row.isPlanRefund)
    .map(row => ({ type: row.type, amount: row.amount, sourceAccountId: row.sourceAccountId ?? null, sourceDebtId: row.sourceDebtId ?? null }))
    .sort((a, b) => String(a.sourceAccountId ?? a.sourceDebtId).localeCompare(String(b.sourceAccountId ?? b.sourceDebtId)));

test('a plan paid from Checking and from Savings refunds each its own part, and undo takes both back', async ({ page, request }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(20000);
    await signUp(page, 'b6-two-accounts');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('accounts/savings', { id: 'savings', name: 'QA Savings', type: 'savings', balance: 500 });
    await data.set('debts/afterpay', { id: 'afterpay', name: 'QA Afterpay', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    await data.set('debts/afterpay/bnpl_plans/boots', plan(data.uid, 'boots', 'QA Boots',
        [inst('b1', 25, `${prevM}-20`), inst('b2', 25, `${thisM}-01`), inst('b3', 25, monthEnd), inst('b4', 25, `${nextM}-25`)], 100));
    // QA Lamp is never paid here. Its Pay dialog is where the screen shows both balances.
    await data.set('debts/afterpay/bnpl_plans/lamp', plan(data.uid, 'lamp', 'QA Lamp', [inst('l1', 30, monthEnd), inst('l2', 30, `${nextM}-15`)], 60));
    await pay(data, [
        payment('seed-b1', 'afterpay', 'boots', 'b1', 25, `${prevM}-20`, { sourceAccountId: 'checking' }),
        payment('seed-b2', 'afterpay', 'boots', 'b2', 25, `${thisM}-01`, { sourceAccountId: 'savings' })
    ]);
    const money = async () => ({
        checking: (await data.get('accounts/checking')).balance, savings: (await data.get('accounts/savings')).balance,
        boots: [(await data.get('debts/afterpay/bnpl_plans/boots')).status, (await data.get('debts/afterpay/bnpl_plans/boots')).remainingBalance],
        afterpay: (await data.get('debts/afterpay')).balance
    });
    const SEEDED = { checking: 1975, savings: 475, boots: ['active', 50], afterpay: 110 };
    await expect.poll(money, { timeout: 45000 }).toEqual(SEEDED);

    // ── The dialog says where each amount goes, before the click ─────────────
    await expenses(page);
    await openRefund(page, 'QA Boots');
    const dialog = refundDialog(page);
    await page.screenshot(shot('01-refund-dialog-two-accounts'));
    // Soft, so the money check below still runs and shows what the click did.
    // $50.00 shows twice: the amount coming back, and the unpaid installments to cancel.
    await expect.soft(dialog.getByText('$50.00', { exact: true }).first()).toBeVisible();
    await expect.soft(dialog.getByText('coming back to you', { exact: true })).toBeVisible();
    await expect.soft(dialog.getByText('$25.00 back to QA Checking', { exact: true })).toBeVisible();
    await expect.soft(dialog.getByText('$25.00 back to QA Savings', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });

    // ── Each account gets its own 25 back ────────────────────────────────────
    await expect.poll(money, { timeout: 45000 }).toEqual({ checking: 2000, savings: 500, boots: ['refunded', 0], afterpay: 60 });
    expect(await refundRows(data)).toEqual([
        { type: 'income', amount: 25, sourceAccountId: 'checking', sourceDebtId: null },
        { type: 'income', amount: 25, sourceAccountId: 'savings', sourceDebtId: null }
    ]);

    await expenses(page);
    expect(await accountsOnScreen(page, 'QA Lamp')).toEqual(['QA Checking ($2,000.00)', 'QA Savings ($500.00)']);
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    const history = page.getByRole('region', { name: 'History for QA Boots' });
    await expect(history.getByText('Refunded', { exact: true })).toBeVisible();
    await page.screenshot(shot('02-after-refund-reload'));

    // ── Undo takes both parts back, and the plan is as it was ────────────────
    await history.getByRole('button', { name: 'Undo refund', exact: true }).click();
    await expect.poll(money, { timeout: 45000 }).toEqual(SEEDED);
    expect(await refundRows(data)).toEqual([]);
    expect((await data.get('debts/afterpay/bnpl_plans/boots')).installments.map((i: any) => i.status)).toEqual(['paid', 'paid', 'pending', 'pending']);

    await expenses(page);
    expect(await accountsOnScreen(page, 'QA Lamp')).toEqual(['QA Checking ($1,975.00)', 'QA Savings ($475.00)']);
    await expect(page.getByText('QA Boots', { exact: true }).first().locator('xpath=ancestor::div[contains(@class,"cursor-pointer")][1]')).toContainText('$50.00');
    await page.screenshot(shot('03-after-undo-reload'));
});

test('a refund to a card lowers what it owes; a paid installment with no record credits nothing unless chosen', async ({ page, request }) => {
    test.setTimeout(240_000);
    page.setDefaultTimeout(20000);
    await signUp(page, 'b6-card');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('debts/visa', { id: 'visa', name: 'QA Visa', type: 'credit_card', balance: 500, rate: 20, minPayment: 25, creditLimit: 2000 });
    await data.set('debts/klarna', { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    // c1 was marked paid long ago with no payment row: nobody knows where that money came from.
    await data.set('debts/klarna/bnpl_plans/chair', plan(data.uid, 'chair', 'QA Chair',
        [inst('c1', 30, `${prevM}-10`, 'paid'), inst('c2', 30, `${thisM}-01`), inst('c3', 30, `${nextM}-01`)], 60));
    await pay(data, [payment('seed-c2', 'klarna', 'chair', 'c2', 30, `${thisM}-01`, { sourceDebtId: 'visa' })]);
    const money = async () => ({
        checking: (await data.get('accounts/checking')).balance, visa: (await data.get('debts/visa')).balance,
        chair: [(await data.get('debts/klarna/bnpl_plans/chair')).status, (await data.get('debts/klarna/bnpl_plans/chair')).remainingBalance]
    });
    const SEEDED = { checking: 2000, visa: 530, chair: ['active', 30] };
    await expect.poll(money, { timeout: 45000 }).toEqual(SEEDED);
    const visaOnScreen = async () => {
        await page.goto('/#/debt');
        await page.reload();
        return page.getByRole('button', { name: 'Debt options for QA Visa', exact: true }).locator('../..').locator('div.text-xl');
    };

    // ── The dialog names the card, and lists the payment it cannot place ─────
    await expenses(page);
    await openRefund(page, 'QA Chair');
    const dialog = refundDialog(page);
    await page.screenshot(shot('04-refund-dialog-card-and-unrecorded'));
    await expect.soft(dialog.getByText('$30.00 back to QA Visa, lowering what it owes', { exact: true })).toBeVisible();
    await expect.soft(dialog.getByRole('list', { name: 'Paid with no recorded source' })).toContainText('$30.00');
    await expect.soft(dialog.getByLabel('Unrecorded payments go back to')).toHaveValue('');
    await expect.soft(dialog.getByLabel('Unrecorded payments go back to').locator('option:checked')).toHaveText('No money came back');
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });

    // ── The card owes 30 less. Checking is untouched: nothing came back for c1 ─
    await expect.poll(money, { timeout: 45000 }).toEqual({ checking: 2000, visa: 500, chair: ['refunded', 0] });
    expect(await refundRows(data)).toEqual([{ type: 'income', amount: 30, sourceAccountId: null, sourceDebtId: 'visa' }]);
    await expect(await visaOnScreen()).toHaveText('$500');
    await page.screenshot(shot('05-card-after-refund-reload'));

    // ── Undo charges the card back, exactly ──────────────────────────────────
    await expenses(page);
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await page.getByRole('region', { name: 'History for QA Chair' }).getByRole('button', { name: 'Undo refund', exact: true }).click();
    await expect.poll(money, { timeout: 45000 }).toEqual(SEEDED);
    expect(await refundRows(data)).toEqual([]);
    expect((await data.get('debts/klarna/bnpl_plans/chair')).installments.map((i: any) => i.status)).toEqual(['paid', 'paid', 'pending']);
    await expect(await visaOnScreen()).toHaveText('$530');
    await page.screenshot(shot('06-card-after-undo-reload'));
});

/**
 * B6 review finding: Sara picks QA Visa for an unrecorded payment, and QA Visa
 * is deleted while the dialog is open (here, straight in the emulator, as
 * another tab would). Before the fix the dialog's split threw during render
 * and the app showed "Something went wrong". Now the dialog stays, goes back
 * to "No money came back", says why, and a refund from there moves no money.
 */
test('the refund dialog survives when the picked card is deleted while it is open', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20000);
    await signUp(page, 'b6-pick-gone');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('debts/visa', { id: 'visa', name: 'QA Visa', type: 'credit_card', balance: 500, rate: 20, minPayment: 25, creditLimit: 2000 });
    await data.set('debts/klarna', { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 60, rate: 0, minPayment: 30, bnplPlans: [] });
    await data.set('debts/klarna/bnpl_plans/chair', plan(data.uid, 'chair', 'QA Chair',
        [inst('c1', 30, `${prevM}-10`, 'paid'), inst('c2', 30, `${thisM}-01`), inst('c3', 30, `${nextM}-01`)], 60));

    await expenses(page);
    await openRefund(page, 'QA Chair');
    const dialog = refundDialog(page);
    const pick = dialog.getByLabel('Unrecorded payments go back to');
    await pick.selectOption('card:visa');
    await expect(dialog.getByText('$30.00 back to QA Visa, lowering what it owes', { exact: true })).toBeVisible();

    // QA Visa goes while the dialog is open.
    await data.remove('debts/visa');
    await expect(page.getByText('Something went wrong')).toHaveCount(0, { timeout: 5000 });
    await expect(dialog).toBeVisible();
    await expect(pick).toHaveValue('', { timeout: 10000 });
    await expect(dialog.getByText(/QA Visa is no longer there/)).toBeVisible();
    await expect(dialog.getByText('$30.00 back to QA Visa, lowering what it owes', { exact: true })).toHaveCount(0);
    await page.screenshot(shot('07-picked-card-deleted'));

    // A refund from here moves no money: nothing was picked that still exists.
    await dialog.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(dialog).toHaveCount(0, { timeout: 15000 });
    await expect.poll(async () => (await data.get('debts/klarna/bnpl_plans/chair')).status, { timeout: 30000 }).toBe('refunded');
    expect(await refundRows(data)).toEqual([{ type: 'transfer', amount: 0, sourceAccountId: null, sourceDebtId: null }]);
    expect((await data.get('accounts/checking')).balance).toBe(2000);
    await expenses(page);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    await page.screenshot(shot('08-after-refund-with-pick-gone'));
});
