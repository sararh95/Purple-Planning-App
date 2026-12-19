import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import type { BNPLPlan } from '../src/types';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test.use({ timezoneId: 'America/Los_Angeles' });

const dates = ['2026-12-10', '2026-12-24', '2027-01-07', '2027-01-21'];
const weeklyDates = ['2026-12-10', '2026-12-17', '2026-12-24', '2026-12-31'];
const guidance = 'To change these plan terms, delete this plan and add it again.';
const providerName = 'Editor test provider';

type Payment = { dueDate: string; amount: number };
type SavedTerms = Pick<BNPLPlan, 'frequency' | 'startDate'> & { price: number; apr: number; rows: Payment[] };

const rows = (dueDates: string[], amounts: number[]): Payment[] =>
    dueDates.map((dueDate, index) => ({ dueDate, amount: amounts[index] }));
const baseTerms: SavedTerms = { price: 120, apr: 0, frequency: 'bi-weekly', startDate: dates[0], rows: rows(dates, [30, 30, 30, 30]) };
const interestTerms: SavedTerms = { ...baseTerms, apr: 26, rows: rows(dates, [30.75, 30.75, 30.75, 30.77]) };
const savedInterestTerms: SavedTerms = { ...baseTerms, apr: 26, rows: rows(dates, [31, 32, 32, 33]) };
const threePayments = { ...baseTerms, rows: rows(dates.slice(0, 3), [40, 40, 40]) };
const sumPayments = (payments: Payment[]) => payments.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100;

const term = (dialog: Locator, label: string) =>
    dialog.locator('label').filter({ hasText: label }).locator('..').locator('input, select');
const merchantInput = (dialog: Locator) => term(dialog, 'Merchant / Store');
const schedule = (dialog: Locator) => dialog.locator('div.max-h-40');
const dateInput = (dialog: Locator, index: number) => schedule(dialog).locator('input[type="date"]').nth(index);
const amountInput = (dialog: Locator, index: number) => schedule(dialog).locator('input[type="number"]').nth(index);
const planMenu = (page: Page, merchant: string) => page.getByRole('button', { name: `Plan actions for ${merchant}`, exact: true });
const updateButton = (dialog: Locator) => dialog.getByRole('button', { name: 'Update Plan', exact: true });
const addButton = (dialog: Locator) => dialog.getByRole('button', { name: 'Add Plan', exact: true });
const saveSuccess = (page: Page) => page.getByText(/plan updated/i);

async function setup(page: Page, request: APIRequestContext) {
    await signUp(page, `bnpl-editor-${crypto.randomUUID()}`);
    const data = await financeEmulator(page, request);
    const providerId = crypto.randomUUID();
    const providerPath = `debts/${providerId}`;
    const plansPath = `${providerPath}/bnpl_plans`;
    await data.set(providerPath, { id: providerId, name: providerName, type: 'bnpl', balance: 0, rate: 0, minPayment: 0, bnplPlans: [] });
    return { data, providerId, providerPath, plansPath };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

function planDocument(id: string, userId: string, terms: SavedTerms, merchant: string): BNPLPlan {
    const totalAmount = sumPayments(terms.rows);
    return {
        id, userId, merchant, totalAmount, remainingBalance: totalAmount, status: 'active',
        frequency: terms.frequency, startDate: terms.startDate, apr: terms.apr,
        ...(totalAmount !== terms.price ? { principalAmount: terms.price } : {}),
        installments: terms.rows.map(row => ({ ...row, id: crypto.randomUUID(), status: 'pending' })),
    };
}

async function seed(page: Page, fixture: Fixture, plan: BNPLPlan) {
    const path = `${fixture.plansPath}/${plan.id}`;
    await fixture.data.set(path, plan);
    await page.goto('/#/debt');
    return path;
}

async function openEdit(page: Page, merchant: string) {
    await planMenu(page, merchant).click();
    await page.getByRole('button', { name: /Edit$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit BNPL Plan' });
    await expect(merchantInput(dialog)).toHaveValue(merchant);
    return dialog;
}

async function openAdd(page: Page) {
    await page.getByRole('button', { name: /Add Plan$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Add BNPL Plan' });
    await expect(dialog).toBeVisible();
    return dialog;
}

async function fillTerms(dialog: Locator, terms: SavedTerms, merchant: string) {
    await merchantInput(dialog).fill(merchant);
    await term(dialog, '# of Payments').fill(String(terms.rows.length));
    await term(dialog, 'Frequency').selectOption(terms.frequency);
    await term(dialog, 'First Payment').fill(terms.startDate);
    await term(dialog, 'APR %').fill(String(terms.apr));
    await term(dialog, 'Total Amount').fill(String(terms.price));
}

async function expectTerms(dialog: Locator, terms: SavedTerms) {
    await expect(term(dialog, '# of Payments')).toHaveValue(String(terms.rows.length));
    await expect.poll(async () => Number(await term(dialog, 'Total Amount').inputValue())).toBe(terms.price);
    await expect(term(dialog, 'Frequency')).toHaveValue(terms.frequency);
    await expect(term(dialog, 'First Payment')).toHaveValue(terms.startDate);
    await expect.poll(async () => Number(await term(dialog, 'APR %').inputValue())).toBe(terms.apr);
}

async function expectLocks(dialog: Locator) {
    for (const label of ['# of Payments', 'Total Amount', 'First Payment', 'APR %']) {
        expect.soft(await term(dialog, label).evaluate((control: HTMLInputElement) => control.readOnly || control.disabled), `${label} is locked`).toBe(true);
    }
    expect.soft(await term(dialog, 'Frequency').isDisabled(), 'Frequency select is disabled').toBe(true);
    expect.soft(await dialog.getByText(guidance, { exact: true }).count(), 'one explanation for the locks').toBe(1);
}

async function expectPreview(dialog: Locator, payments: Payment[]) {
    const visibleRows = schedule(dialog).locator('div.flex.gap-2.items-center');
    await expect(visibleRows, 'schedule preview row count').toHaveCount(payments.length);
    const preview = () => visibleRows.evaluateAll(elements => elements.map(row => ({
        dueDate: row.querySelector<HTMLInputElement>('input[type="date"]')?.value,
        amount: row.querySelector<HTMLInputElement>('input[type="number"]')?.valueAsNumber,
    })));
    await expect.poll(preview, { message: 'schedule preview dates and amounts' }).toEqual(payments);
    await expect(dialog.getByText('Total:', { exact: true }).locator('..'))
        .toContainText(`$${sumPayments(payments).toFixed(2)}`);
}

async function changeRow(dialog: Locator, index: number, dueDate: string, amount: string) {
    await dateInput(dialog, index).fill(dueDate);
    await amountInput(dialog, index).fill(amount);
    await expect(dateInput(dialog, index)).toHaveValue(dueDate);
    await expect(amountInput(dialog, index)).toHaveValue(amount);
}

async function expectNativeValidity(dialog: Locator) {
    expect(await dialog.locator('form').evaluate((form: HTMLFormElement) => form.checkValidity()), 'native form accepts the amounts').toBe(true);
}

async function saveAddedPlan(page: Page, fixture: Fixture, dialog: Locator, merchant: string, terms: SavedTerms) {
    await expectNativeValidity(dialog);
    await addButton(dialog).click();
    await expect(dialog).toBeHidden();
    await expect(planMenu(page, merchant)).toBeVisible();
    const listed = await fixture.data.list(fixture.plansPath);
    const id = listed.find(plan => plan.merchant === merchant)?.id;
    expect(id).toBeTruthy();
    const saved: BNPLPlan = await fixture.data.get(`${fixture.plansPath}/${id}`);
    const payable = sumPayments(terms.rows);
    expect(saved).toMatchObject({
        id, merchant, frequency: terms.frequency, startDate: terms.startDate, apr: terms.apr,
        totalAmount: payable, remainingBalance: payable, status: 'active', userId: fixture.data.uid,
    });
    if (terms.price === payable) expect(Object.hasOwn(saved, 'principalAmount')).toBe(false);
    else expect(saved.principalAmount).toBe(terms.price);
    expect(saved.installments.map(({ dueDate, amount, status }) => ({ dueDate, amount, status })))
        .toEqual(terms.rows.map(row => ({ ...row, status: 'pending' })));
    expect(new Set(saved.installments.map(row => row.id)).size).toBe(terms.rows.length);
    await page.reload();
    const reopened = await openEdit(page, merchant);
    await expectTerms(reopened, terms);
    await expectPreview(reopened, terms.rows);
}

test('R1 locks all five saved terms and renames once without changing the schedule', async ({ page, request }, testInfo) => {
    const fixture = await setup(page, request);
    const plan = planDocument(crypto.randomUUID(), fixture.data.uid, savedInterestTerms, 'Interest purchase');
    const path = await seed(page, fixture, plan);
    const dialog = await openEdit(page, plan.merchant);
    await expectTerms(dialog, savedInterestTerms);
    await expectPreview(dialog, savedInterestTerms.rows);
    await expect(dialog.getByText('+$8.00 interest', { exact: true })).toBeVisible();
    await expectNativeValidity(dialog);
    await expectLocks(dialog);
    await page.screenshot({ path: testInfo.outputPath('saved-terms.png') });
    await merchantInput(dialog).fill('Renamed interest purchase');
    await updateButton(dialog).click();
    await expect(dialog).toBeHidden();
    expect.soft(await saveSuccess(page).count(), 'one success after the committed update').toBe(1);
    expect(await fixture.data.get(path)).toEqual({ ...plan, merchant: 'Renamed interest purchase' });
    await page.reload();
    const reopened = await openEdit(page, 'Renamed interest purchase');
    await expectTerms(reopened, savedInterestTerms);
    await expectLocks(reopened);
    await expectPreview(reopened, savedInterestTerms.rows);
});

test('R2 renames an older pay-in-four plan without introducing APR or principal', async ({ page, request }) => {
    const fixture = await setup(page, request);
    const plan = planDocument(crypto.randomUUID(), fixture.data.uid, baseTerms, 'Older purchase');
    delete plan.apr;
    const path = await seed(page, fixture, plan);
    const before = await fixture.data.get(path);
    expect(Object.hasOwn(before, 'apr')).toBe(false);
    expect(Object.hasOwn(before, 'principalAmount')).toBe(false);
    const dialog = await openEdit(page, plan.merchant);
    await merchantInput(dialog).fill('Renamed older purchase');
    await updateButton(dialog).click();
    await expect(dialog).toBeHidden();
    const saved = await fixture.data.get(path);
    expect.soft(saved.merchant).toBe('Renamed older purchase');
    expect.soft(Object.hasOwn(saved, 'apr'), 'APR field stays absent').toBe(false);
    expect.soft(Object.hasOwn(saved, 'principalAmount'), 'principal field stays absent').toBe(false);
    expect(saved).toEqual({ ...before, merchant: 'Renamed older purchase' });
    await page.reload();
    await expect(term(await openEdit(page, 'Renamed older purchase'), 'APR %')).toHaveValue('0');
});

const rebuildCases = [
    { name: 'R3 payment count', label: '# of Payments', value: '3', expected: threePayments },
    { name: 'R4 frequency', label: 'Frequency', value: 'weekly', expected: { ...baseTerms, frequency: 'weekly', rows: rows(weeklyDates, [30, 30, 30, 30]) } },
    { name: 'R5 first payment date', label: 'First Payment', value: '2026-12-12', expected: {
        ...baseTerms, startDate: '2026-12-12', rows: rows(['2026-12-12', '2026-12-26', '2027-01-09', '2027-01-23'], [30, 30, 30, 30]),
    } },
    { name: 'R6 purchase price', label: 'Total Amount', value: '160', expected: { ...baseTerms, price: 160, rows: rows(dates, [40, 40, 40, 40]) } },
    { name: 'R7 APR', label: 'APR %', value: '26', expected: interestTerms },
    { name: 'R8 frequency with interest', label: 'Frequency', value: 'weekly', initial: interestTerms, expected: {
        ...interestTerms, frequency: 'weekly', rows: rows(weeklyDates, [30.38, 30.38, 30.38, 30.36]),
    } },
] satisfies { name: string; label: string; value: string; initial?: SavedTerms; expected: SavedTerms }[];

for (const { name, label, value, initial = baseTerms, expected } of rebuildCases) {
    test(`${name} rebuilds and saves the whole Add schedule after a hand edit`, async ({ page, request }, testInfo) => {
        const fixture = await setup(page, request);
        await page.goto('/#/debt');
        const dialog = await openAdd(page);
        await fillTerms(dialog, initial, name);
        await expectPreview(dialog, initial.rows);
        await changeRow(dialog, 1, '2026-12-25', '29');
        const control = term(dialog, label);
        if (label === 'Frequency') await control.selectOption(value);
        else await control.fill(value);
        await expectPreview(dialog, expected.rows);
        if (name.startsWith('R7')) await page.screenshot({ path: testInfo.outputPath('rebuilt-schedule.png') });
        await saveAddedPlan(page, fixture, dialog, name, expected);
    });
}

test('R9 a later manual date and amount survive a merchant rename and save', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    const dialog = await openAdd(page);
    await fillTerms(dialog, baseTerms, 'First draft');
    await expectPreview(dialog, baseTerms.rows);
    await changeRow(dialog, 1, '2026-12-25', '29');
    await term(dialog, '# of Payments').fill('3');
    await expectPreview(dialog, threePayments.rows);
    await changeRow(dialog, 1, '2026-12-25', '41');
    await merchantInput(dialog).fill('Final draft');
    const expected = { ...threePayments, rows: rows([dates[0], '2026-12-25', dates[2]], [40, 41, 40]) };
    await expectPreview(dialog, expected.rows);
    await saveAddedPlan(page, fixture, dialog, 'Final draft', expected);
});

async function settledFixture(page: Page, request: APIRequestContext, options: { drift?: number; cancelled?: boolean; interest?: boolean } = {}) {
    const fixture = await setup(page, request);
    const id = crypto.randomUUID();
    const plan = planDocument(id, fixture.data.uid, options.interest ? savedInterestTerms : baseTerms, 'Partly paid purchase');
    const first = plan.installments[0];
    const transactionId = crypto.randomUUID();
    Object.assign(first, { status: 'paid', paidDate: first.dueDate, originalDueDate: '2026-12-09', transactionIds: [transactionId] });
    plan.remainingBalance -= first.amount;
    if (options.cancelled) {
        plan.installments[3].status = 'cancelled';
        plan.remainingBalance -= plan.installments[3].amount;
    }
    if (options.drift !== undefined) plan.remainingBalance = options.drift;
    await fixture.data.set(`transactions/${transactionId}`, {
        id: transactionId, description: 'Settled synthetic installment', amount: first.amount, date: first.dueDate,
        type: 'expense', category: 'Debt', linkedDebtId: fixture.providerId, linkedPlanId: id, linkedInstallmentId: first.id,
    });
    // Let the payment event finish before seeding the balance that already includes it.
    await expect.poll(() => fixture.data.get(`_paymentState/tx_${transactionId}`)).not.toBeNull();
    const path = await seed(page, fixture, plan);
    await expect.poll(async () => (await fixture.data.get(fixture.providerPath)).balance, { timeout: 30000 }).toBe(plan.remainingBalance);
    const transactions = await fixture.data.list('transactions');
    return { ...fixture, plan, path, transactions };
}

for (const { title, amount, balance, payable } of [
    { title: 'R10 lowering a pending amount keeps the original purchase price', amount: 25, balance: 85, payable: 115 },
    { title: 'raising a pending amount keeps the original purchase price', amount: 35, balance: 95, payable: 125 },
]) {
    test(title, async ({ page, request }) => {
        const fixture = await settledFixture(page, request);
        const { plan, path, data, transactions } = fixture;
        const dialog = await openEdit(page, plan.merchant);
        await expect(amountInput(dialog, 0)).toBeDisabled();
        await expect(dateInput(dialog, 0)).toBeDisabled();
        await amountInput(dialog, 1).fill(String(amount));
        await expectNativeValidity(dialog);
        await updateButton(dialog).click();
        await expect(dialog).toBeHidden();
        const expectedRows = plan.installments.map((row, index) => index === 1 ? { ...row, amount } : row);
        const expected = { ...plan, installments: expectedRows, principalAmount: 120, totalAmount: payable, remainingBalance: balance };
        expect(await data.get(path)).toEqual(expected);
        await page.reload();
        const reopened = await openEdit(page, plan.merchant);
        await expectTerms(reopened, baseTerms);
        await expectPreview(reopened, expectedRows.map(({ dueDate, amount: payment }) => ({ dueDate, amount: payment })));
        expect(await data.get(path)).toEqual(expected);
        expect(await data.list('transactions')).toEqual(transactions);
    });
}

for (const restored of [false, true]) {
    test(`R11 a rename keeps newer stored rows${restored ? ' after restoring the draft date and amount' : ''}`, async ({ page, request }) => {
        const fixture = await setup(page, request);
        const plan = planDocument(crypto.randomUUID(), fixture.data.uid, baseTerms, 'Open purchase');
        const path = await seed(page, fixture, plan);
        const dialog = await openEdit(page, plan.merchant);
        const newRows = plan.installments.map((row, index) => index === 1 ? { ...row, dueDate: '2026-12-25', amount: 35 } : row);
        const newer = { ...plan, installments: newRows, principalAmount: 120, totalAmount: 125, remainingBalance: 125 };
        await fixture.data.set(path, newer);
        await expectPreview(dialog, baseTerms.rows);
        if (restored) {
            await changeRow(dialog, 1, '2026-12-26', '32');
            await changeRow(dialog, 1, dates[1], '30.00');
        }
        await merchantInput(dialog).fill('Renamed open purchase');
        await updateButton(dialog).click();
        await expect(dialog).toBeHidden();
        expect(await fixture.data.get(path)).toEqual({ ...newer, merchant: 'Renamed open purchase' });
        await page.reload();
        const reopened = await openEdit(page, 'Renamed open purchase');
        await expectTerms(reopened, baseTerms);
        await expectPreview(reopened, newRows.map(({ dueDate, amount }) => ({ dueDate, amount })));
    });
}

test('R12 a signed-out save returns false and keeps the draft open without success', async ({ page }) => {
    const providerId = crypto.randomUUID();
    const plan = planDocument(crypto.randomUUID(), 'synthetic-owner', baseTerms, 'Signed-out purchase');
    // Reuse the finance-isolation boundaries and replace only the harness probe.
    await page.route('**/src/context/AuthContext.tsx', route => route.fulfill({ contentType: 'application/javascript', body: 'export { useAuth } from "/tests/fixtures/finance-harness-auth.tsx";' }));
    await page.route('**/src/config/firebase.ts', route => route.fulfill({ contentType: 'application/javascript', body: 'export const db = {}; export const functions = {};' }));
    await page.route('**/node_modules/.vite/deps/firebase_firestore.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export * from "/tests/fixtures/finance-firestore.ts";' }));
    await page.route('**/tests/fixtures/finance-harness.tsx', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const probe = 'function Probe() {';
        expect(body).toContain(probe);
        await route.fulfill({ response, body: body.replace(probe, `${probe}
            const [open, setOpen] = React.useState(true);
            const [editing] = React.useState(() => ({ providerId: ${JSON.stringify(providerId)}, plan: ${JSON.stringify(plan)} }));
            const finance = useFinance();
            window.signedOutUpdate = () => finance.updateBNPLPlan(editing.plan.id, editing.providerId, { merchant: 'Direct rename' });
            return React.createElement(React.Fragment, null,
                React.createElement(Toaster),
                React.createElement(AddDebtModal, { isOpen: open, editingPlan: editing, onClose: () => setOpen(false) })
            );
        }
        function OriginalProbe() {`) });
    });
    await page.goto('/tests/fixtures/finance-harness.html');
    const dialog = page.getByRole('dialog', { name: 'Edit BNPL Plan' });
    await expect(merchantInput(dialog)).toHaveValue(plan.merchant);
    expect.soft(await page.evaluate(() => (window as any).signedOutUpdate()), 'signed-out update result').toBe(false);
    await merchantInput(dialog).fill('Draft without a session');
    await updateButton(dialog).click();
    expect.soft(await saveSuccess(page).count(), 'no update success').toBe(0);
    await expect.soft(page.getByText('Sign in to save this plan.', { exact: true })).toBeVisible({ timeout: 1000 });
    await expect.soft(dialog).toBeVisible({ timeout: 1000 });
    await expect.soft(merchantInput(dialog)).toHaveValue('Draft without a session', { timeout: 1000 });
    await expect.soft(updateButton(dialog)).toBeEnabled({ timeout: 1000 });
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

test('Add preserves the purchase price after a manual payment decrease', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    const dialog = await openAdd(page);
    const merchant = 'Lower payment purchase';
    await fillTerms(dialog, baseTerms, merchant);
    await expectPreview(dialog, baseTerms.rows);
    await amountInput(dialog, 1).fill('25');
    const expected = { ...baseTerms, rows: rows(dates, [30, 25, 30, 30]) };
    await expectPreview(dialog, expected.rows);
    await saveAddedPlan(page, fixture, dialog, merchant, expected);
});

test('Add rejects a split with zero-cent payments and accepts a corrected cent schedule', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    const dialog = await openAdd(page);
    const merchant = 'Cent purchase';
    await fillTerms(dialog, { ...baseTerms, price: 0.01 }, merchant);
    await expect(dialog.getByText('Each payment must be at least $0.01. Increase the total amount or choose fewer payments.', { exact: true })).toBeVisible();
    await expect(addButton(dialog)).toBeDisabled();
    expect(await fixture.data.list(fixture.plansPath)).toEqual([]);
    await term(dialog, 'Total Amount').fill('0.07');
    const expected = { ...baseTerms, price: 0.07, rows: rows(dates, [0.01, 0.01, 0.01, 0.04]) };
    await expectPreview(dialog, expected.rows);
    await saveAddedPlan(page, fixture, dialog, merchant, expected);
});

test('Add keeps the draft while terms are invalid and rebuilds after correction', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    const dialog = await openAdd(page);
    await fillTerms(dialog, baseTerms, 'Incomplete terms');
    await expectPreview(dialog, baseTerms.rows);
    for (const [label, invalid, corrected] of [
        ['Total Amount', '120.001', '120'], ['# of Payments', '2.5', '4'],
        ['First Payment', '', dates[0]], ['APR %', '26.001', ''],
    ]) {
        await term(dialog, label).fill(invalid);
        await expectPreview(dialog, baseTerms.rows);
        await expect(addButton(dialog)).toBeDisabled();
        await term(dialog, label).fill(corrected);
        await expect(addButton(dialog)).toBeEnabled();
    }
    await term(dialog, '# of Payments').fill('3');
    await expectPreview(dialog, threePayments.rows);
    await saveAddedPlan(page, fixture, dialog, 'Incomplete terms', threePayments);
});

test('MF-1 clearing an unfinished APR restores the zero-percent Add schedule', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    const dialog = await openAdd(page);
    const merchant = 'Cleared APR purchase';
    await fillTerms(dialog, interestTerms, merchant);
    await expectPreview(dialog, interestTerms.rows);
    await expect(addButton(dialog)).toBeEnabled();

    const apr = term(dialog, 'APR %');
    const aprState = () => apr.evaluate((input: HTMLInputElement) => ({ value: input.value, badInput: input.validity.badInput }));
    await apr.press('Control+a');
    await apr.press('Minus');
    await expect.poll(aprState).toEqual({ value: '', badInput: true });
    await expect(addButton(dialog)).toBeDisabled();
    await expectPreview(dialog, interestTerms.rows);

    await apr.press('Backspace');
    await expect.poll(aprState).toEqual({ value: '', badInput: false });
    await expect(addButton(dialog), 'clearing the unfinished APR enables Add Plan').toBeEnabled();
    await expectPreview(dialog, baseTerms.rows);
    await saveAddedPlan(page, fixture, dialog, merchant, baseTerms);
});

for (const drift of [undefined, 85]) {
    test(`renaming a partly paid interest plan${drift ? ' with a drifted balance' : ''} preserves money and history`, async ({ page, request }) => {
        const { plan, path, data, providerPath, transactions } = await settledFixture(page, request, { drift, interest: true });
        const dialog = await openEdit(page, plan.merchant);
        await expect(dialog.getByText('+$8.00 interest', { exact: true })).toBeVisible();
        await merchantInput(dialog).fill('Renamed partly paid purchase');
        await expectNativeValidity(dialog);
        await updateButton(dialog).click();
        await expect(dialog).toBeHidden();
        await page.reload();
        const reopened = await openEdit(page, 'Renamed partly paid purchase');
        await expectTerms(reopened, savedInterestTerms);
        await expectPreview(reopened, savedInterestTerms.rows);
        await expect(reopened.getByText('+$8.00 interest', { exact: true })).toBeVisible();
        expect(await data.get(path)).toEqual({ ...plan, merchant: 'Renamed partly paid purchase' });
        expect((await data.get(providerPath)).balance).toBe(plan.remainingBalance);
        expect(await data.list('transactions')).toEqual(transactions);
    });
}

test('editing only a pending date keeps its original due date and leaves money alone', async ({ page, request }) => {
    const { plan, path, data, transactions } = await settledFixture(page, request);
    const dialog = await openEdit(page, plan.merchant);
    await dateInput(dialog, 1).fill('2026-12-25');
    await updateButton(dialog).click();
    await expect(dialog).toBeHidden();
    const installments = plan.installments.map((row, index) => index === 1 ? { ...row, dueDate: '2026-12-25', originalDueDate: row.dueDate } : row);
    expect(await data.get(path)).toEqual({ ...plan, installments });
    await page.reload();
    await expect(dateInput(await openEdit(page, plan.merchant), 1)).toHaveValue('2026-12-25');
    expect(await data.get(path)).toEqual({ ...plan, installments });
    expect(await data.list('transactions')).toEqual(transactions);
});

for (const { title, options, index, message } of [
    { title: 'a cancelled payment cannot be edited', options: { cancelled: true }, index: 3, message: 'Paid or cancelled installments cannot be changed.' },
    { title: 'a drifted balance refuses a new schedule', options: { drift: 85 }, index: 1, message: 'does not match its unpaid installments' },
]) {
    test(title, async ({ page, request }) => {
        const { plan, path, data, providerPath, transactions } = await settledFixture(page, request, options);
        const provider = await data.get(providerPath);
        const dialog = await openEdit(page, plan.merchant);
        await amountInput(dialog, index).fill('35');
        await updateButton(dialog).click();
        await expect(page.getByText(message)).toBeVisible();
        await expect(dialog).toBeVisible();
        await expect(updateButton(dialog)).toBeEnabled();
        await expect(saveSuccess(page)).toHaveCount(0);
        expect(await data.get(path)).toEqual(plan);
        expect(await data.get(providerPath)).toEqual(provider);
        expect(await data.list('transactions')).toEqual(transactions);
    });
}

test('ordinary Add preserves rounding, interest, and local dates across the clock change', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    const dialog = await openAdd(page);
    const merchant = 'Ordinary purchase';
    await fillTerms(dialog, { ...threePayments, price: 100 }, merchant);
    await expectPreview(dialog, rows(dates.slice(0, 3), [33.33, 33.33, 33.34]));
    await term(dialog, '# of Payments').fill('12');
    await term(dialog, 'Frequency').selectOption('monthly');
    await term(dialog, 'Total Amount').fill('1200');
    await term(dialog, 'APR %').fill('15');
    await expect(amountInput(dialog, 0)).toHaveValue('108.31');

    const march = { ...baseTerms, startDate: '2027-03-07' };
    await fillTerms(dialog, { ...march, frequency: 'weekly' }, merchant);
    await expectPreview(dialog, rows(['2027-03-07', '2027-03-14', '2027-03-21', '2027-03-28'], [30, 30, 30, 30]));
    await term(dialog, 'Frequency').selectOption('bi-weekly');
    const expected = { ...march, rows: rows(['2027-03-07', '2027-03-21', '2027-04-04', '2027-04-18'], [30, 30, 30, 30]) };
    await expectPreview(dialog, expected.rows);
    await saveAddedPlan(page, fixture, dialog, merchant, expected);
});

test('Add keeps a custom date through a rename and discards a dismissed draft', async ({ page, request }) => {
    const fixture = await setup(page, request);
    await page.goto('/#/debt');
    let dialog = await openAdd(page);
    await fillTerms(dialog, baseTerms, 'Discarded draft');
    await expectPreview(dialog, baseTerms.rows);
    await changeRow(dialog, 1, '2026-12-28', '29');
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    dialog = await openAdd(page);
    await expect(merchantInput(dialog)).toHaveValue('');
    await fillTerms(dialog, baseTerms, 'Custom date');
    await expectPreview(dialog, baseTerms.rows);
    await dateInput(dialog, 1).fill('2026-12-25');
    await term(dialog, 'APR %').fill('0.00');
    await term(dialog, 'Total Amount').fill('120.00');
    await merchantInput(dialog).fill('Renamed custom date');
    const expected = { ...baseTerms, rows: rows([dates[0], '2026-12-25', ...dates.slice(2)], [30, 30, 30, 30]) };
    await expectPreview(dialog, expected.rows);
    await saveAddedPlan(page, fixture, dialog, 'Renamed custom date', expected);
});

test('the provider Edit action and cancelling plan Delete leave the plan intact', async ({ page, request }) => {
    const fixture = await setup(page, request);
    const plan = planDocument(crypto.randomUUID(), fixture.data.uid, baseTerms, 'Plan to keep');
    const path = await seed(page, fixture, plan);
    const providerHeading = page.getByRole('heading', { name: providerName, exact: true });
    await providerHeading.locator('../../../..').getByRole('button', { name: '', exact: true }).click();
    await page.getByRole('button', { name: /Edit$/ }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Renamed test provider');
    await dialog.getByRole('button', { name: 'Save Provider' }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Renamed test provider' })).toBeVisible();
    await planMenu(page, plan.merchant).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Delete plan', exact: true })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(planMenu(page, plan.merchant)).toBeVisible();
    expect(await fixture.data.get(path)).toEqual(plan);
});
