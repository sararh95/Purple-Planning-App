import { test, expect, Page } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

/**
 * H10, `BL-O184` (bug hunt J1, finding F4): an ordinary expense, edited onto the
 * Debt tab with a BNPL provider chosen, saved as "Payment for QA Klarna" with no
 * plan and no installment. The server moved nothing for it: no installment was
 * paid. But client screens counted it as a Klarna payment, greyed Klarna out in
 * the Debt tab and hid the row from the calendar.
 *
 * A new payment already needs an installment. Now the edit refuses such a save
 * and says how to pay an installment instead. A row already saved that way is
 * not saved again, and can still be deleted.
 *
 * Clicks through the real screens, reloads, and checks the numbers after the
 * reload. Screenshots go to `audit_evidence/H10/` (gitignored). The form's
 * payloads are pinned in `src/utils/__tests__/addExpenseSave.test.tsx`.
 *
 * Made-up data: QA Checking 2,000. QA Klarna with one plan, QA Sofa, 4 x 50,
 * the first due on the 1st of this month and the rest in later months. A $50
 * expense "QA Klarna catch-up" from Checking: Checking 1,950.
 */
const shot = (page: Page, name: string) => page.screenshot({ path: `audit_evidence/H10/${name}.png`, fullPage: true });
const NO_INSTALLMENT = 'A BNPL payment must pay an installment, and an edit cannot choose one. To pay one, press Pay on the installment in the provider\'s card on Expenses, or add a new payment on the Debt tab.';

type Data = Awaited<ReturnType<typeof financeEmulator>>;
const pad = (n: number) => String(n).padStart(2, '0');
const monthsAhead = (months: number) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + months); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-05`; };
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

async function seed(data: Data, row: Record<string, unknown>) {
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 2000 });
    await data.set('debts/klarna', { id: 'klarna', name: 'QA Klarna', type: 'bnpl', balance: 200, rate: 0, minPayment: 50, creditLimit: 1000, bnplPlans: [] });
    await data.set('debts/klarna/bnpl_plans/sofa', { id: 'sofa', userId: data.uid, merchant: 'QA Sofa', status: 'active', frequency: 'monthly', startDate: firstOfThisMonth(), apr: 0,
        totalAmount: 200, remainingBalance: 200, installments: [
            { id: 's1', amount: 50, dueDate: firstOfThisMonth(), status: 'pending' }, { id: 's2', amount: 50, dueDate: monthsAhead(1), status: 'pending' },
            { id: 's3', amount: 50, dueDate: monthsAhead(2), status: 'pending' }, { id: 's4', amount: 50, dueDate: monthsAhead(3), status: 'pending' }] });
    await data.set(`transactions/${row.id}`, row);
    await expect.poll(() => money(data), { timeout: 45000 }).toEqual({ checking: 1950, klarna: [200, 50], sofa: 200, installments: ['pending', 'pending', 'pending', 'pending'] });
}

/** What the server holds: Checking, Klarna [balance, minimum], Sofa remaining and its installments. */
async function money(data: Data) {
    const [checking, klarna, sofa] = await Promise.all(['accounts/checking', 'debts/klarna', 'debts/klarna/bnpl_plans/sofa'].map(path => data.get(path)));
    return { checking: checking?.balance, klarna: [klarna?.balance, klarna?.minPayment], sofa: sofa?.remainingBalance,
        installments: (sofa?.installments ?? []).map((i: { status: string }) => i.status) };
}

const rowMenu = (page: Page, description: string) => page.getByText(description, { exact: true }).first().locator('../..').getByRole('button').first();
async function openExpenses(page: Page) {
    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 20000 });
}
async function editAndSave(page: Page, description: string, pickKlarna: boolean) {
    await rowMenu(page, description).click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Save Changes' })).toBeVisible({ timeout: 10000 });
    if (pickKlarna) {
        await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
        await dialog.locator('button').filter({ has: page.getByText('QA Klarna', { exact: true }) }).click();
    }
    await expect(dialog.locator('button').filter({ has: page.getByText('QA Klarna', { exact: true }) })).toHaveAttribute('style', /background/);
    await dialog.getByRole('button', { name: 'Save Changes' }).click();
}

test('an ordinary expense edited into a BNPL payment is refused; Pay on the installment still works', async ({ page, request }) => {
    test.setTimeout(150_000);
    page.setDefaultTimeout(15000);
    await signUp(page, 'h10-edit');
    const data = await financeEmulator(page, request);
    const catchUp = { id: 'catch-up', type: 'expense', amount: 50, date: today(), description: 'QA Klarna catch-up', category: 'Shopping', sourceAccountId: 'checking' };
    await seed(data, catchUp);
    await openExpenses(page);

    // Edit, Debt tab, QA Klarna, Save Changes: refused, and the form stays open.
    await editAndSave(page, 'QA Klarna catch-up', true);
    await expect(page.getByText(NO_INSTALLMENT).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await shot(page, '01-edit-into-klarna-refused');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.waitForTimeout(3000);

    // After reload: the row is still the ordinary expense it was, and nothing moved.
    await openExpenses(page);
    await expect(page.getByText('QA Klarna catch-up', { exact: true }).first()).toBeVisible();
    const row = await data.get('transactions/catch-up');
    expect({ amount: row.amount, category: row.category, description: row.description, linkedDebtId: row.linkedDebtId ?? null, sourceAccountId: row.sourceAccountId })
        .toEqual({ amount: 50, category: 'Shopping', description: 'QA Klarna catch-up', linkedDebtId: null, sourceAccountId: 'checking' });
    expect(await money(data)).toEqual({ checking: 1950, klarna: [200, 50], sofa: 200, installments: ['pending', 'pending', 'pending', 'pending'] });
    await shot(page, '02-after-reload');

    // What the message says to do: Pay on the installment, in the provider's card on Expenses.
    await page.getByText('QA Sofa', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Pay', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toBeVisible();
    await page.getByLabel('Pay from account').selectOption('checking');
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toHaveCount(0, { timeout: 15000 });
    await expect.poll(() => money(data), { timeout: 45000 }).toEqual({ checking: 1900, klarna: [150, 0], sofa: 150, installments: ['paid', 'pending', 'pending', 'pending'] });

    // After reload: two rows, the expense untouched and one real installment payment.
    await openExpenses(page);
    await expect(page.getByText('BNPL Payment: QA Sofa', { exact: true }).first()).toBeVisible();
    await shot(page, '03-installment-paid-after-reload');
    const rows = (await data.list('transactions')).map(t => ({ amount: t.amount, linkedDebtId: t.linkedDebtId ?? null, linkedInstallmentId: t.linkedInstallmentId ?? null }))
        .sort((a, b) => String(a.linkedDebtId).localeCompare(String(b.linkedDebtId)));
    expect(rows).toEqual([{ amount: 50, linkedDebtId: 'klarna', linkedInstallmentId: 's1' }, { amount: 50, linkedDebtId: null, linkedInstallmentId: null }]);
    // Safe to Spend: 1,900 cash, nothing else due this month.
    await page.goto('/#/dashboard');
    await page.reload();
    await expect(page.getByRole('region', { name: 'Safe To Spend', exact: true }).getByText('$1,900.00', { exact: true }).first()).toBeVisible({ timeout: 20000 });
    await shot(page, '04-dashboard-after-reload');
    expect(await money(data)).toEqual({ checking: 1900, klarna: [150, 0], sofa: 150, installments: ['paid', 'pending', 'pending', 'pending'] });
});

test('a row already saved as a BNPL payment with no installment is not saved again, and can be deleted', async ({ page, request }) => {
    test.setTimeout(150_000);
    page.setDefaultTimeout(15000);
    await signUp(page, 'h10-existing');
    const data = await financeEmulator(page, request);
    // The shape the bug saved: linked to Klarna, no plan, no installment.
    const payingNothing = { id: 'paying-nothing', type: 'expense', amount: 50, principalAmount: 50, date: today(), description: 'Payment for QA Klarna',
        category: 'QA Klarna', linkedDebtId: 'klarna', sourceAccountId: 'checking' };
    await seed(data, payingNothing);
    await openExpenses(page);

    // It opens on the Debt tab with QA Klarna chosen. Save Changes is refused.
    await editAndSave(page, 'Payment for QA Klarna', false);
    await expect(page.getByText(NO_INSTALLMENT).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await shot(page, '05-existing-row-refused');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(3000);

    // After reload: the row is as it was, and nothing moved.
    await openExpenses(page);
    const row = await data.get('transactions/paying-nothing');
    expect({ amount: row.amount, date: row.date, linkedDebtId: row.linkedDebtId, linkedPlanId: row.linkedPlanId ?? null, linkedInstallmentId: row.linkedInstallmentId ?? null })
        .toEqual({ amount: 50, date: today(), linkedDebtId: 'klarna', linkedPlanId: null, linkedInstallmentId: null });
    expect(await money(data)).toEqual({ checking: 1950, klarna: [200, 50], sofa: 200, installments: ['pending', 'pending', 'pending', 'pending'] });

    // Delete still works: the $50 goes back to Checking, and Klarna and Sofa do not move.
    page.once('dialog', dialog => void dialog.accept());
    await rowMenu(page, 'Payment for QA Klarna').click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(() => data.list('transactions'), { timeout: 20000 }).toEqual([]);
    await expect.poll(() => money(data), { timeout: 45000 }).toEqual({ checking: 2000, klarna: [200, 50], sofa: 200, installments: ['pending', 'pending', 'pending', 'pending'] });
    await openExpenses(page);
    await expect(page.getByText('Payment for QA Klarna', { exact: true })).toHaveCount(0);
    await shot(page, '06-existing-row-deleted-after-reload');
});
