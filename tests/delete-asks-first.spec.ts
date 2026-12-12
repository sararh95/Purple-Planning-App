import { test, expect, Page, Locator } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * D1, `BL-O182`: deleting a card, a debt, a BNPL plan or a BNPL provider asks
 * first, and the question says what goes and what stays (DEBT_SPEC A7:
 * "Deleting anything states its blast radius before it happens").
 *
 * Before the fix each of these acted on one click, with no question and no
 * undo. Found by two hunts (J1-F1, J2).
 *
 * The question is the app's own in-app dialog (`ConfirmModal`, role "dialog"),
 * not `window.confirm`. For each kind: Delete, read the question, Cancel,
 * reload, check nothing went. Then Delete again and say yes: it works as it
 * did before, and reload shows it. Screenshots go to `audit_evidence/D1/`
 * (gitignored).
 *
 * On today's code the question never appears (soft check), and the hard check
 * after Cancel and reload fails because the record is already gone.
 */

const shot = (name: string) => ({ path: `audit_evidence/D1/${name}.png`, fullPage: true });

const pad = (n: number) => String(n).padStart(2, '0');
const now = new Date();
const thisM = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
const nextM = `${next.getFullYear()}-${pad(next.getMonth() + 1)}`;
const after = new Date(now.getFullYear(), now.getMonth() + 2, 1);
const afterM = `${after.getFullYear()}-${pad(after.getMonth() + 1)}`;

type Data = Awaited<ReturnType<typeof financeEmulator>>;
const inst = (id: string, amount: number, dueDate: string) => ({ id, amount, dueDate, status: 'pending' });
const plan = (uid: string, id: string, merchant: string, installments: ReturnType<typeof inst>[]) => {
    const total = installments.reduce((sum, row) => sum + row.amount, 0);
    return { id, userId: uid, merchant, status: 'active', frequency: 'monthly', startDate: installments[0].dueDate, apr: 0,
        totalAmount: total, remainingBalance: total, installments };
};
async function payFromChecking(data: Data, id: string, debt: string, planId: string, installmentId: string, amount: number) {
    await data.set(`transactions/${id}`, { id, type: 'expense', amount, date: `${thisM}-01`, category: 'Debt', description: `Seeded payment: ${planId}`,
        linkedDebtId: debt, linkedPlanId: planId, linkedInstallmentId: installmentId, sourceAccountId: 'checking' });
    await expect.poll(async () => (await data.get(`debts/${debt}/bnpl_plans/${planId}`))?.installments?.find((i: any) => i.id === installmentId)?.status,
        { timeout: 45000 }).toBe('paid');
}

async function debtPage(page: Page) {
    await page.goto('/#/debt');
    await page.reload();
    await expect(page.getByRole('heading', { name: /Debts by Interest Cost/ })).toBeVisible({ timeout: 20000 });
}
const providerCard = (page: Page, name: string) => page.locator('div.rounded-2xl.border-pink-100').filter({ has: page.getByRole('heading', { name, exact: true }) }).first();
const confirmDialog = (page: Page) => page.getByRole('dialog');

/**
 * Click a Delete control. Expect the question; return its text and Cancel it.
 * Soft, so on today's code the test goes on to show what one click deleted.
 */
async function deleteThenCancel(page: Page, openMenu: () => Promise<void>, deleteButton: () => Locator, screenshot: string) {
    await openMenu();
    await deleteButton().click();
    const dialog = confirmDialog(page);
    await expect.soft(dialog, 'Delete must ask first (DEBT_SPEC A7)').toBeVisible({ timeout: 5000 });
    // D1 previews can open on cache data. Read the question only after its
    // server-backed preview is ready; a loading dialog cannot delete yet.
    if (await dialog.count()) {
        await expect(dialog.getByRole('button', { name: /^Delete (plan|provider|debt)$/, exact: true })).toBeEnabled({ timeout: 20000 });
    }
    await page.screenshot(shot(screenshot));
    const text = await dialog.count() ? await dialog.innerText() : '';
    if (text) await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    return text;
}
async function deleteThenConfirm(page: Page, openMenu: () => Promise<void>, deleteButton: () => Locator, confirm: string) {
    await openMenu();
    await deleteButton().click();
    await confirmDialog(page).getByRole('button', { name: confirm, exact: true }).click();
    await expect(confirmDialog(page)).toHaveCount(0, { timeout: 15000 });
}

test('deleting a BNPL plan asks first, Cancel keeps it, and yes deletes only that plan', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20000);
    await signUp(page, 'd1-plan');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('debts/klarna', { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    await data.set('debts/klarna/bnpl_plans/phones', plan(data.uid, 'phones', 'QA Headphones', [inst('h1', 40, `${thisM}-01`), inst('h2', 40, `${nextM}-01`), inst('h3', 40, `${afterM}-01`)]));
    await data.set('debts/klarna/bnpl_plans/sofa', plan(data.uid, 'sofa', 'QA Sofa', [inst('s1', 50, `${nextM}-05`), inst('s2', 50, `${afterM}-05`)]));
    await payFromChecking(data, 'seed-h1', 'klarna', 'phones', 'h1', 40);
    await expect.poll(async () => (await data.get('accounts/checking')).balance, { timeout: 45000 }).toBe(1960);

    await debtPage(page);
    const openMenu = () => page.getByRole('button', { name: 'Plan actions for QA Headphones', exact: true }).click();
    const deleteButton = () => page.getByRole('button', { name: 'Delete', exact: true });
    const question = await deleteThenCancel(page, openMenu, deleteButton, '01-plan-question');
    expect.soft(question).toContain('QA Headphones');
    expect.soft(question).toContain('3 installments');
    expect.soft(question).toContain('$80.00 still owed');
    expect.soft(question).toContain('1 payment stays in your history');

    // Cancel kept everything.
    await debtPage(page);
    expect(await data.get('debts/klarna/bnpl_plans/phones'), 'Cancel must keep the plan').not.toBeNull();
    await expect(page.getByText('QA Headphones', { exact: true }).first()).toBeVisible();

    // Yes works as before: the plan goes, its payment and the other plan stay.
    await deleteThenConfirm(page, openMenu, deleteButton, 'Delete plan');
    await expect.poll(async () => await data.get('debts/klarna/bnpl_plans/phones'), { timeout: 30000 }).toBeNull();
    expect(await data.get('debts/klarna/bnpl_plans/sofa')).not.toBeNull();
    expect(await data.get('transactions/seed-h1')).not.toBeNull();
    expect((await data.get('accounts/checking')).balance).toBe(1960);
    await debtPage(page);
    await expect(page.getByText('QA Headphones', { exact: true })).toHaveCount(0);
    await expect(page.getByText('QA Sofa', { exact: true }).first()).toBeVisible();
    await page.screenshot(shot('02-plan-deleted-after-reload'));
});

test('deleting a BNPL provider asks first and names its plans, Cancel keeps all, yes deletes them', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20000);
    await signUp(page, 'd1-provider');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('debts/afterpay', { id: 'afterpay', name: 'QA Afterpay', type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    await data.set('debts/afterpay/bnpl_plans/boots', plan(data.uid, 'boots', 'QA Boots', [inst('b1', 25, `${thisM}-01`), inst('b2', 25, `${nextM}-01`)]));
    await data.set('debts/afterpay/bnpl_plans/lamp', plan(data.uid, 'lamp', 'QA Lamp', [inst('l1', 30, `${nextM}-10`), inst('l2', 30, `${afterM}-10`)]));
    await payFromChecking(data, 'seed-b1', 'afterpay', 'boots', 'b1', 25);
    await expect.poll(async () => (await data.get('accounts/checking')).balance, { timeout: 45000 }).toBe(1975);

    await debtPage(page);
    const openMenu = () => providerCard(page, 'QA Afterpay').locator('button:has(svg.lucide-ellipsis-vertical)').first().click();
    const deleteButton = () => page.getByRole('button', { name: 'Delete', exact: true });
    const question = await deleteThenCancel(page, openMenu, deleteButton, '03-provider-question');
    expect.soft(question).toContain('Delete QA Afterpay and its 2 plans');
    expect.soft(question).toContain('1 payment stays in your history');

    await debtPage(page);
    expect(await data.get('debts/afterpay'), 'Cancel must keep the provider').not.toBeNull();
    expect(await data.get('debts/afterpay/bnpl_plans/boots')).not.toBeNull();
    expect(await data.get('debts/afterpay/bnpl_plans/lamp')).not.toBeNull();
    await expect(page.getByRole('heading', { name: 'QA Afterpay', exact: true })).toBeVisible();

    await deleteThenConfirm(page, openMenu, deleteButton, 'Delete provider');
    await expect.poll(async () => [await data.get('debts/afterpay'), await data.get('debts/afterpay/bnpl_plans/boots'), await data.get('debts/afterpay/bnpl_plans/lamp')],
        { timeout: 30000 }).toEqual([null, null, null]);
    expect(await data.get('transactions/seed-b1')).not.toBeNull();
    expect((await data.get('accounts/checking')).balance).toBe(1975);
    await debtPage(page);
    await expect(page.getByRole('heading', { name: 'QA Afterpay', exact: true })).toHaveCount(0);
    await page.screenshot(shot('04-provider-deleted-after-reload'));
});

test('deleting a card or a loan asks first and names a linked account, Cancel keeps it, yes deletes it', async ({ page, request }) => {
    test.setTimeout(180_000);
    page.setDefaultTimeout(20000);
    await signUp(page, 'd1-debt');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('accounts/visa-account', { id: 'visa-account', name: 'QA Visa account', type: 'credit_card', balance: 0 });
    await data.set('debts/visa', { id: 'visa', name: 'QA Visa', type: 'credit_card', balance: 500, rate: 18, minPayment: 25, creditLimit: 2000, linkedAccountId: 'visa-account' });
    await data.set('debts/carloan', { id: 'carloan', name: 'QA Car Loan', type: 'loan', balance: 5000, rate: 6, minPayment: 150 });
    await data.set('transactions/seed-charge', { id: 'seed-charge', type: 'expense', amount: 30, date: `${thisM}-01`, category: 'Shopping', description: 'QA charge', sourceDebtId: 'visa' });
    await expect.poll(async () => (await data.get('debts/visa')).balance, { timeout: 45000 }).toBe(530);

    await debtPage(page);
    const deleteDebt = () => page.getByRole('button', { name: 'Delete Debt', exact: true });
    const menuFor = (name: string) => () => page.getByRole('button', { name: `Debt options for ${name}`, exact: true }).click();

    const loanQuestion = await deleteThenCancel(page, menuFor('QA Car Loan'), deleteDebt, '05-loan-question');
    expect.soft(loanQuestion).toContain('QA Car Loan');
    expect.soft(loanQuestion).toContain('$5,000.00 owed');
    const cardQuestion = await deleteThenCancel(page, menuFor('QA Visa'), deleteDebt, '06-card-question');
    expect.soft(cardQuestion).toContain('Delete QA Visa');
    expect.soft(cardQuestion).toContain('$530.00 owed');
    expect.soft(cardQuestion).toContain('QA Visa account');
    expect.soft(cardQuestion).toContain('1 transaction stays in your history');

    await debtPage(page);
    expect(await data.get('debts/carloan'), 'Cancel must keep the loan').not.toBeNull();
    expect(await data.get('debts/visa'), 'Cancel must keep the card').not.toBeNull();
    expect(await data.get('accounts/visa-account'), 'Cancel must keep the linked account').not.toBeNull();

    // Yes on the card: the card and its linked account go, as before. Its charge stays.
    await deleteThenConfirm(page, menuFor('QA Visa'), deleteDebt, 'Delete debt');
    await expect.poll(async () => [await data.get('debts/visa'), await data.get('accounts/visa-account')], { timeout: 30000 }).toEqual([null, null]);
    expect(await data.get('transactions/seed-charge')).not.toBeNull();
    expect(await data.get('debts/carloan')).not.toBeNull();
    expect((await data.get('accounts/checking')).balance).toBe(2000);
    await debtPage(page);
    await expect(page.getByRole('button', { name: 'Debt options for QA Visa', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Debt options for QA Car Loan', exact: true })).toBeVisible();
    await page.screenshot(shot('07-card-deleted-after-reload'));
});
