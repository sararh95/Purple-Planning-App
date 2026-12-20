import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const refusal = 'Choose a budget to refund before saving this reimbursement.';
const logged = 'Income logged successfully';
const updated = 'Income entry updated';
const green = 'rgb(16, 185, 129)';
const currentDate = firstOfThisMonth();
const previousMonth = new Date();
previousMonth.setDate(1);
previousMonth.setMonth(previousMonth.getMonth() - 1);
const otherDate = `${previousMonth.getFullYear()}-${String(previousMonth.getMonth() + 1).padStart(2, '0')}-01`;
type Data = Awaited<ReturnType<typeof financeEmulator>>;

function source(id: string, name: string, type = 'reimbursement') {
    return { id, name, type, frequency: 'monthly', expectedMonthly: 90, receivedThisMonth: 0 };
}

function budget(id: string, category: string, date: string, spent: number) {
    return { id, category, month: date.slice(0, 7), limit: 100, spent };
}

async function seed(page: Page, request: APIRequestContext, label: string, options: {
    name?: string;
    destination?: 'Food' | 'Travel';
    extraSources?: ReturnType<typeof source>[];
    type?: string;
} = {}) {
    await signUp(page, `refund-${label}`);
    const data = await financeEmulator(page, request);
    const refund = source('refund', options.name ?? 'Work Refund', options.type);
    const food = budget('food', 'Food', currentDate, 40);
    const travel = options.destination
        ? budget('travel', options.destination, otherDate, 30)
        : budget('travel', 'Travel', currentDate, 0);
    await Promise.all([
        data.set('accounts/checking', { id: 'checking', name: 'Checking', type: 'checking', balance: 1000 }),
        data.set('incomeSources/refund', refund),
        data.set('budgets/food', food),
        data.set('budgets/travel', travel),
        data.set('transactions/food-expense', { id: 'food-expense', type: 'expense', amount: 40, category: 'Food', date: currentDate, description: 'Food purchase' }),
        ...(options.extraSources ?? []).map(item => data.set(`incomeSources/${item.id}`, item)),
        ...(options.destination ? [data.set('transactions/other-expense', {
            id: 'other-expense', type: 'expense', amount: 30, category: options.destination, date: otherDate, description: 'Other month purchase',
        })] : []),
    ]);
    await expectMoney(data, 1000, 40, travel.spent);
    await page.goto('/#/income');
    await expect(page.getByRole('button', { name: `Manage income source ${refund.name}`, exact: true })).toBeVisible();
    return { data, refund, food };
}

function picker(dialog: Locator, title: string) {
    return dialog.getByText(title, { exact: true }).locator(title === 'Select Budget to Refund' ? '../..' : '..');
}

const budgets = (dialog: Locator) => picker(dialog, 'Select Budget to Refund');
const tile = (dialog: Locator, category: string) => budgets(dialog).getByRole('button', { name: `category ${category}`, exact: true });
const sourceTile = (dialog: Locator, name: string) => picker(dialog, 'Select Income Source')
    .getByRole('button').filter({ hasText: name });
const dateField = (dialog: Locator) => dialog.locator('input[type="date"]');
const notesField = (dialog: Locator) => dialog.getByPlaceholder('Optional notes...');
const accountField = (dialog: Locator) => dialog.locator('select').filter({ hasText: 'No Account Linked' });
const message = (page: Page, value: string) => page.getByText(value, { exact: true });

async function openAdd(page: Page, name?: string) {
    await page.getByRole('button', { name: 'Add Income', exact: true }).click();
    const dialog = page.getByRole('dialog');
    if (name) await sourceTile(dialog, name).click();
    return dialog;
}

async function openCard(page: Page, name: string) {
    await page.locator('div.glass-hover').filter({ has: page.getByRole('button', { name: `Manage income source ${name}`, exact: true }) })
        .getByRole('button', { name: 'Log Income', exact: true }).click();
    return page.getByRole('dialog');
}

function logSection(page: Page) {
    return page.getByRole('heading', { name: 'Income Log' }).locator('../..');
}

async function openEdit(page: Page, notes: string) {
    await logSection(page).getByText(notes, { exact: true }).locator('../..').getByRole('button').click();
    await logSection(page).getByRole('button', { name: 'Edit', exact: true }).click();
    return page.getByRole('dialog');
}

async function fill(dialog: Locator, notes: string, date = currentDate, amount = '15', deposit = true) {
    await dialog.getByPlaceholder('0.00').fill(amount);
    await notesField(dialog).fill(notes);
    await dateField(dialog).fill(date);
    if (deposit) await accountField(dialog).selectOption('account:checking');
}

async function expectDraft(dialog: Locator, name: string, notes: string, date: string) {
    await expect(dialog).toBeVisible();
    await expect(dialog.getByPlaceholder('0.00')).toHaveValue('15');
    await expect(notesField(dialog)).toHaveValue(notes);
    await expect(dateField(dialog)).toHaveValue(date);
    await expect(accountField(dialog)).toHaveValue('account:checking');
    await expect(sourceTile(dialog, name)).toHaveCSS('background-color', green);
}

async function snapshot(data: Data) {
    const collections = ['transactions', 'incomeSources', 'accounts', 'budgets'];
    return Promise.all(collections.map(async collection =>
        (await data.list(collection)).sort((a, b) => a.id.localeCompare(b.id))));
}

async function refuse(page: Page, dialog: Locator, data: Data, draft: { name: string; notes: string; date?: string; edit?: boolean }) {
    await expect(message(page, logged)).toBeHidden();
    await expect(message(page, updated)).toBeHidden();
    const before = await snapshot(data);
    const submit = dialog.getByRole('button', { name: draft.edit ? 'Save Changes' : 'Log Income', exact: true });
    await submit.click();
    const result = page.getByText(/^(Choose a budget to refund before saving this reimbursement\.|Income logged successfully|Income entry updated|Invalid update data: Category is required)$/);
    await expect(result).toBeVisible();
    const actual = await result.textContent();
    const after = await snapshot(data);
    const savedIncome = after[0].filter(row => row.type === 'income').map(({ id, category, date }) => ({ id, category, date }));
    expect(actual, `Submit result with persisted income ${JSON.stringify(savedIncome)}`).toBe(refusal);
    await expectDraft(dialog, draft.name, draft.notes, draft.date ?? currentDate);
    await expect(submit).toBeEnabled();
    await expect(message(page, logged)).toBeHidden();
    await expect(message(page, updated)).toBeHidden();
    expect(after).toEqual(before);
}

async function save(page: Page, dialog: Locator, editing = false) {
    await dialog.getByRole('button', { name: editing ? 'Save Changes' : 'Log Income', exact: true }).click();
    await expect(message(page, editing ? updated : logged)).toBeVisible();
    await expect(dialog).toHaveCount(0);
}

async function expectMoney(data: Data, balance: number, food: number, travel: number) {
    await expect.poll(async () => {
        const [account, foodBudget, travelBudget] = await Promise.all([
            data.get('accounts/checking'), data.get('budgets/food'), data.get('budgets/travel'),
        ]);
        return [account?.balance, foodBudget?.spent, travelBudget?.spent];
    }).toEqual([balance, food, travel]);
}

async function expectIncome(data: Data, expected: {
    amount: number;
    category: string;
    sourceId: string;
    date: string;
    description: string;
    sourceAccountId?: string;
    id?: string;
}) {
    const rows = (await data.list('transactions')).filter(row => row.type === 'income');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject(expected);
    if (!expected.sourceAccountId) expect(rows[0]).not.toHaveProperty('sourceAccountId');
    return rows[0].id as string;
}

function foodRefund(description: string) {
    return { amount: 15, category: 'Food', sourceId: 'refund', date: currentDate, description, sourceAccountId: 'checking' };
}

async function reloadRow(page: Page, notes: string, date = currentDate) {
    await page.reload();
    if (date.slice(0, 7) !== currentDate.slice(0, 7)) {
        const log = logSection(page);
        await log.getByRole('button', { name: /This Month/ }).click();
        await log.getByRole('button', { name: 'All Time', exact: true }).click();
    }
    await expect(logSection(page).getByText(notes, { exact: true })).toHaveCount(1);
}

async function saveFood(page: Page, dialog: Locator, data: Data, notes: string, sourceId = 'refund') {
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await save(page, dialog);
    await expectMoney(data, 1015, 25, 0);
    const expected = { ...foodRefund(notes), sourceId };
    const id = await expectIncome(data, expected);
    expect((await data.get(`incomeSources/${sourceId}`)).lastReceived).toBe(currentDate);
    await reloadRow(page, notes);
    await expectIncome(data, { ...expected, id });
    await expectMoney(data, 1015, 25, 0);
    expect((await data.get(`incomeSources/${sourceId}`)).lastReceived).toBe(currentDate);
}

async function seedFoodRefund(page: Page, data: Data, notes: string, travelSpend = 0) {
    const dialog = await openAdd(page, (await data.get('incomeSources/refund')).name);
    await fill(dialog, notes);
    await tile(dialog, 'Food').click();
    await save(page, dialog);
    await expectMoney(data, 1015, 25, travelSpend);
    return expectIncome(data, foodRefund(notes));
}

test('R1 Add Income requires a budget and keeps the draft for a retry', async ({ page, request }, info) => {
    const { data } = await seed(page, request, 'r1');
    const dialog = await openAdd(page, 'Work Refund');
    const notes = 'Reimbursed lunch from Add Income';
    await fill(dialog, notes);
    await refuse(page, dialog, data, { name: 'Work Refund', notes });
    await page.screenshot({ path: info.outputPath('reimbursement-refusal.png') });
    await saveFood(page, dialog, data, notes);
});

test('R2 source card does not select a same-name budget', async ({ page, request }, info) => {
    const { data } = await seed(page, request, 'r2', { name: 'Food' });
    const dialog = await openCard(page, 'Food');
    await expect(sourceTile(dialog, 'Food')).toHaveCSS('background-color', green);
    await expect(tile(dialog, 'Food')).toBeVisible();
    expect.soft(await tile(dialog, 'Food').evaluate(button => getComputedStyle(button).backgroundColor)).not.toBe(green);
    const notes = 'Same-name source card refund';
    await fill(dialog, notes);
    await refuse(page, dialog, data, { name: 'Food', notes });
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await page.screenshot({ path: info.outputPath('reimbursement-budget-selected.png') });
    await saveFood(page, dialog, data, notes);
});

test('R3 a new pick unavailable after a date change must be replaced', async ({ page, request }) => {
    const { data } = await seed(page, request, 'r3', { destination: 'Travel' });
    const dialog = await openAdd(page, 'Work Refund');
    const notes = 'Reimbursement dated in the other month';
    await fill(dialog, notes);
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await dateField(dialog).fill(otherDate);
    await expect(tile(dialog, 'Food')).toHaveCount(0);
    await expect(tile(dialog, 'Travel')).toBeVisible();
    await expect(tile(dialog, 'Travel')).not.toHaveCSS('background-color', green);
    await refuse(page, dialog, data, { name: 'Work Refund', notes, date: otherDate });
    await tile(dialog, 'Travel').click();
    await save(page, dialog);
    await expectMoney(data, 1015, 40, 15);
    await expectIncome(data, { ...foodRefund(notes), date: otherDate, category: 'Travel' });
});

test('R4 changing a Salary entry to reimbursement requires a budget before updating the same row', async ({ page, request }) => {
    const { data } = await seed(page, request, 'r4', { extraSources: [source('salary', 'Salary', 'salary')] });
    let dialog = await openAdd(page, 'Salary');
    await fill(dialog, 'Original salary', currentDate, '10');
    await save(page, dialog);
    await expectMoney(data, 1010, 40, 0);
    const id = await expectIncome(data, { ...foodRefund('Original salary'), amount: 10, sourceId: 'salary', category: 'Salary' });
    dialog = await openEdit(page, 'Original salary');
    await sourceTile(dialog, 'Work Refund').click();
    const notes = 'Corrected to an expense reimbursement';
    await fill(dialog, notes);
    await refuse(page, dialog, data, { name: 'Work Refund', notes, edit: true });
    await tile(dialog, 'Food').click();
    await save(page, dialog, true);
    const expected = { ...foodRefund(notes), id };
    await expectMoney(data, 1015, 25, 0);
    await expectIncome(data, expected);
    await reloadRow(page, notes);
    await expectIncome(data, expected);
    await expectMoney(data, 1015, 25, 0);
});

test('R5 a refused cross-month edit preserves the credit until a destination budget is picked', async ({ page, request }) => {
    const { data } = await seed(page, request, 'r5', { destination: 'Travel' });
    const notes = 'Existing refund that belongs in the other month';
    const id = await seedFoodRefund(page, data, notes, 30);
    const dialog = await openEdit(page, notes);
    await dateField(dialog).fill(otherDate);
    await expect(tile(dialog, 'Food')).toHaveCount(0);
    await expect(tile(dialog, 'Travel')).toBeVisible();
    await expect(tile(dialog, 'Travel')).not.toHaveCSS('background-color', green);
    await refuse(page, dialog, data, { name: 'Work Refund', notes, date: otherDate, edit: true });
    await expectIncome(data, { ...foodRefund(notes), id });
    await expectMoney(data, 1015, 25, 30);
    await tile(dialog, 'Travel').click();
    await save(page, dialog, true);
    const moved = { ...foodRefund(notes), id, date: otherDate, category: 'Travel' };
    await expectMoney(data, 1015, 40, 15);
    await expectIncome(data, moved);
    await reloadRow(page, notes, otherDate);
    await expectIncome(data, moved);
    await expectMoney(data, 1015, 40, 15);
});

test('R6 switching reimbursement sources clears an explicit budget pick', async ({ page, request }) => {
    const second = source('second', 'Second Refund');
    const { data } = await seed(page, request, 'r6-switch', { extraSources: [second] });
    const dialog = await openAdd(page, 'Work Refund');
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await sourceTile(dialog, second.name).click();
    await expect(tile(dialog, 'Food')).not.toHaveCSS('background-color', green);
    await expect(tile(dialog, 'Travel')).not.toHaveCSS('background-color', green);
    const notes = 'The second source refunded this expense';
    await fill(dialog, notes);
    await refuse(page, dialog, data, { name: second.name, notes });
    await saveFood(page, dialog, data, notes, second.id);
});

test('R6 reselecting the saved reimbursement source clears its saved category', async ({ page, request }) => {
    const { data } = await seed(page, request, 'r6-reselect');
    const original = 'Saved refund before reselecting';
    const id = await seedFoodRefund(page, data, original);
    const dialog = await openEdit(page, original);
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await sourceTile(dialog, 'Work Refund').click();
    const notes = 'Saved refund after reselecting';
    await fill(dialog, notes);
    await expect(tile(dialog, 'Food')).not.toHaveCSS('background-color', green);
    await expect(tile(dialog, 'Travel')).not.toHaveCSS('background-color', green);
    await refuse(page, dialog, data, { name: 'Work Refund', notes, edit: true });
    await tile(dialog, 'Food').click();
    await save(page, dialog, true);
    await expectIncome(data, { ...foodRefund(notes), id });
    await expectMoney(data, 1015, 25, 0);
});

test('R7 a removed live budget remains unselected when restored', async ({ page, request }) => {
    const { data, food } = await seed(page, request, 'r7');
    const dialog = await openAdd(page, 'Work Refund');
    const notes = 'Refund with a temporarily unavailable budget';
    await fill(dialog, notes);
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await data.remove('budgets/food');
    await expect(tile(dialog, 'Food')).toHaveCount(0);
    await expect(tile(dialog, 'Travel')).toBeVisible();
    await expect(tile(dialog, 'Travel')).not.toHaveCSS('background-color', green);
    await refuse(page, dialog, data, { name: 'Work Refund', notes });
    await data.set('budgets/food', food);
    await expect(tile(dialog, 'Food')).toBeVisible();
    await expect(tile(dialog, 'Food')).not.toHaveCSS('background-color', green);
    await page.mouse.move(0, 0); // a hovered toast does not close
    await expect(message(page, refusal)).toHaveCount(0, { timeout: 15_000 });
    await refuse(page, dialog, data, { name: 'Work Refund', notes });
    await saveFood(page, dialog, data, notes);
});

test('R8 a live source rename preserves a new explicit same-name budget pick', async ({ page, request, context }) => {
    const { data } = await seed(page, request, 'r8', { name: 'Food' });
    const dialog = await openCard(page, 'Food');
    const notes = 'New reimbursement after source rename';
    await tile(dialog, 'Food').click();
    await fill(dialog, notes);
    const other = await context.newPage();
    await other.goto('/#/income');
    await other.getByRole('button', { name: 'Manage income source Food', exact: true }).click();
    await other.getByRole('button', { name: 'Edit', exact: true }).click();
    const sourceEditor = other.getByRole('dialog');
    await sourceEditor.locator('input[type="text"]').first().fill('Renamed Refund');
    await sourceEditor.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(sourceTile(dialog, 'Renamed Refund')).toBeVisible();
    await other.close();
    await expectDraft(dialog, 'Renamed Refund', notes, currentDate);
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await save(page, dialog);
    const id = await expectIncome(data, foodRefund(notes));
    await expectMoney(data, 1015, 25, 0);
    await reloadRow(page, notes);
    await expectIncome(data, { ...foodRefund(notes), id });
    await expectMoney(data, 1015, 25, 0);
});

test('R9 a pending source rename preserves the untouched same-name category in an edit', async ({ page, request }) => {
    const { data } = await seed(page, request, 'r9', { name: 'Food' });
    const original = 'Same-name refund before source rename';
    const id = await seedFoodRefund(page, data, original);
    const dialog = await openEdit(page, original);
    const notes = 'Edited notes during a pending rename';
    await notesField(dialog).fill(notes);
    await data.set('incomeSources/refund', {
        ...await data.get('incomeSources/refund'),
        name: 'Renamed Refund',
        _categoryRename: { from: 'Food', to: 'Renamed Refund' },
    });
    await expectDraft(dialog, 'Renamed Refund', notes, currentDate);
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await save(page, dialog, true);
    const expected = { ...foodRefund(notes), id };
    await expectIncome(data, expected);
    await expectMoney(data, 1015, 25, 0);
    await reloadRow(page, notes);
    await expectIncome(data, expected);
    await expectMoney(data, 1015, 25, 0);
});

test('P2 a live change to reimbursement exposes the picker and requires a fresh pick', async ({ page, request }) => {
    const { data, refund } = await seed(page, request, 'p2-to-refund', { type: 'salary' });
    const dialog = await openAdd(page, refund.name);
    const notes = 'Salary draft became a reimbursement';
    await fill(dialog, notes);
    await expect(budgets(dialog)).toHaveCount(0);
    await data.set('incomeSources/refund', { ...refund, type: 'reimbursement' });
    await expect(sourceTile(dialog, refund.name)).toContainText('Reimbursement');
    expect.soft(await budgets(dialog).count()).toBe(1);
    await refuse(page, dialog, data, { name: refund.name, notes });
    await expect(tile(dialog, 'Food')).not.toHaveCSS('background-color', green);
    await saveFood(page, dialog, data, notes);
});

test('P2 a live change away from reimbursement drops the pick and saves ordinary income', async ({ page, request }) => {
    const { data, refund } = await seed(page, request, 'p2-to-salary');
    const dialog = await openAdd(page, refund.name);
    const notes = 'Reimbursement draft became salary';
    await fill(dialog, notes);
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await data.set('incomeSources/refund', { ...refund, type: 'salary' });
    await expect(sourceTile(dialog, refund.name)).toContainText('Est: $90');
    expect.soft(await budgets(dialog).count()).toBe(0);
    await expectDraft(dialog, refund.name, notes, currentDate);
    await save(page, dialog);
    await expectIncome(data, { ...foodRefund(notes), category: refund.name });
    await expectMoney(data, 1015, 40, 0);
});

test('G1 a valid first pick saves one reimbursement and credits only the chosen budget', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g1');
    const dialog = await openAdd(page, 'Work Refund');
    const notes = 'Valid refund on the first submit';
    await fill(dialog, notes);
    await saveFood(page, dialog, data, notes);
});

test('G2 Salary keeps the selected source and its current name without a budget', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g2-salary', { name: 'Salary', type: 'salary' });
    const dialog = await openAdd(page, 'Salary');
    const notes = 'Ordinary salary';
    await fill(dialog, notes);
    await expect(budgets(dialog)).toHaveCount(0);
    await save(page, dialog);
    await expectIncome(data, { ...foodRefund(notes), category: 'Salary' });
    await expectMoney(data, 1015, 40, 0);
});

test('G2 direct Add Income without a source keeps the General category and explicit empty source ID', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g2-direct');
    const dialog = await openAdd(page);
    const notes = 'One-off income';
    await fill(dialog, notes);
    await expect(budgets(dialog)).toHaveCount(0);
    await save(page, dialog);
    await expectIncome(data, { ...foodRefund(notes), category: 'General', sourceId: '' });
    await expectMoney(data, 1015, 40, 0);
});

test('G3 a notes edit keeps the saved refund and its credit', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g3-credit');
    const original = 'Existing refund with a matching budget';
    const id = await seedFoodRefund(page, data, original);
    const dialog = await openEdit(page, original);
    const notes = 'Edited notes on a budget refund';
    await notesField(dialog).fill(notes);
    await save(page, dialog, true);
    await expectIncome(data, { ...foodRefund(notes), id });
    await expectMoney(data, 1015, 25, 0);
});

test('G3 a historical refund keeps its absent category for a date change within the saved month', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g3-history');
    const original = 'Historical refund with no current match';
    const row = { ...foodRefund(original), id: 'historical', category: 'Old budget', type: 'income' };
    const { sourceAccountId: _deposit, ...history } = row;
    await data.set('transactions/historical', history);
    const dialog = await openEdit(page, original);
    await expect(tile(dialog, 'Old budget')).toHaveCount(0);
    const notes = 'Corrected notes and date for the historical refund';
    const date = `${currentDate.slice(0, 7)}-02`;
    await notesField(dialog).fill(notes);
    await dateField(dialog).fill(date);
    await save(page, dialog, true);
    await expectIncome(data, { ...history, date, description: notes });
    await expectMoney(data, 1000, 40, 0);
});

test('G3 a closed month refuses ordinary income and an open month accepts the same draft', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g3-closed', { name: 'Salary', type: 'salary' });
    const month = currentDate.slice(0, 7);
    await data.set(`monthlyClosures/${month}`, { id: month, status: 'finalized', isClosed: true });
    const dialog = await openAdd(page, 'Salary');
    const notes = 'Salary entered in a finalized month';
    await fill(dialog, notes);
    await expect(dialog.getByText('Month Locked', { exact: true })).toBeVisible();
    const before = await snapshot(data);
    await dialog.getByRole('button', { name: 'Log Income', exact: true }).click();
    await expect(message(page, 'Cannot add transaction to a closed month.')).toBeVisible();
    await expect(message(page, logged)).toBeHidden();
    await expectDraft(dialog, 'Salary', notes, currentDate);
    expect(await snapshot(data)).toEqual(before);
    await dateField(dialog).fill(otherDate);
    await save(page, dialog);
    await expectIncome(data, { ...foodRefund(notes), category: 'Salary', date: otherDate });
    await expectMoney(data, 1015, 40, 0);
});

test('G4 the unchanged saved category can move to a month that offers it', async ({ page, request }) => {
    const { data } = await seed(page, request, 'g4', { destination: 'Food' });
    const notes = 'Food refund moved to a month with Food';
    const id = await seedFoodRefund(page, data, notes, 30);
    const dialog = await openEdit(page, notes);
    await dateField(dialog).fill(otherDate);
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await save(page, dialog, true);
    await expectIncome(data, { ...foodRefund(notes), id, date: otherDate });
    await expectMoney(data, 1015, 40, 15);
});

test('MF1 deselecting the reimbursement source keeps the last explicit category after its budget is removed', async ({ page, request }, info) => {
    const { data } = await seed(page, request, 'mf1-category');
    const original = 'Original Food reimbursement';
    const id = await seedFoodRefund(page, data, original);
    const dialog = await openEdit(page, original);
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await tile(dialog, 'Travel').click();
    await expect(tile(dialog, 'Travel')).toHaveCSS('background-color', green);
    await data.remove('budgets/travel');
    await expect(tile(dialog, 'Travel')).toHaveCount(0);
    await expect(tile(dialog, 'Food')).not.toHaveCSS('background-color', green);
    expect(await data.get('budgets/travel')).toBeNull();

    await budgets(dialog).getByRole('button', { name: 'Change Source', exact: true }).click();
    await expect(budgets(dialog)).toHaveCount(0);
    await expect(sourceTile(dialog, 'Work Refund')).not.toHaveCSS('background-color', green);
    await page.screenshot({ path: info.outputPath('deselected-after-budget-removal.png') });
    await save(page, dialog, true);
    const expected = { ...foodRefund(original), id, category: 'Travel', sourceId: '' };
    const readTotals = async () => [
        (await data.get('accounts/checking')).balance,
        (await data.get('budgets/food')).spent,
        await data.get('budgets/travel'),
    ];
    await expectIncome(data, expected);
    await expect.poll(readTotals).toEqual([1015, 40, null]);
    await reloadRow(page, original);
    await expectIncome(data, expected);
    await expect.poll(readTotals).toEqual([1015, 40, null]);
});

test('MF1 deleting the only reimbursement source leaves Change Source available to recover the draft', async ({ page, request }, info) => {
    const { data } = await seed(page, request, 'mf1-deleted');
    const dialog = await openAdd(page, 'Work Refund');
    const notes = 'Draft with a deleted source';
    await fill(dialog, notes);
    await data.remove('incomeSources/refund');
    await expect(sourceTile(dialog, 'Work Refund')).toHaveCount(0);
    const before = await snapshot(data);
    const submit = dialog.getByRole('button', { name: 'Log Income', exact: true });
    await submit.click();
    await expect(message(page, 'This income source no longer exists. Choose another source before saving.')).toBeVisible();
    await expect(message(page, logged)).toBeHidden();
    expect(await snapshot(data)).toEqual(before);
    const deselect = dialog.getByRole('button', { name: 'Change Source', exact: true });
    expect(await deselect.count()).toBe(1);
    await page.screenshot({ path: info.outputPath('deleted-reimbursement-source-recovery.png') });
    await deselect.click();

    await expect(dialog).toBeVisible();
    await expect(dialog.getByPlaceholder('0.00')).toHaveValue('15');
    await expect(notesField(dialog)).toHaveValue(notes);
    await expect(dateField(dialog)).toHaveValue(currentDate);
    await expect(accountField(dialog)).toHaveValue('account:checking');
    await expect(budgets(dialog)).toHaveCount(0);
    await save(page, dialog);
    const expected = { ...foodRefund(notes), category: 'Income', sourceId: '' };
    const id = await expectIncome(data, expected);
    await expectMoney(data, 1015, 40, 0);
    expect(await data.list('incomeSources')).toEqual([]);
    await reloadRow(page, notes);
    await expectIncome(data, { ...expected, id });
});

test('MF1 a rename after a reimbursement becomes salary uses the final source name', async ({ page, request, context }) => {
    const { data, refund } = await seed(page, request, 'mf1-rename', { name: 'Original Refund' });
    const dialog = await openAdd(page, refund.name);
    const notes = 'Salary draft after a second rename';
    await fill(dialog, notes);
    await tile(dialog, 'Food').click();
    await expect(tile(dialog, 'Food')).toHaveCSS('background-color', green);
    await data.set('incomeSources/refund', { ...refund, name: 'Travel', type: 'salary' });
    await expect(sourceTile(dialog, 'Travel')).toContainText('Est: $90');
    await expect(budgets(dialog)).toHaveCount(0);

    const other = await context.newPage();
    await other.goto('/#/income');
    await other.getByRole('button', { name: 'Manage income source Travel', exact: true }).click();
    await other.getByRole('button', { name: 'Edit', exact: true }).click();
    const sourceEditor = other.getByRole('dialog');
    await sourceEditor.locator('input[type="text"]').first().fill('Final Salary');
    await sourceEditor.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(sourceEditor).toHaveCount(0);
    expect(await data.get('incomeSources/refund')).not.toHaveProperty('_categoryRename');
    await expectDraft(dialog, 'Final Salary', notes, currentDate);
    await other.close();

    await save(page, dialog);
    const expected = { ...foodRefund(notes), category: 'Final Salary' };
    const id = await expectIncome(data, expected);
    await expectMoney(data, 1015, 40, 0);
    await reloadRow(page, notes);
    await expectIncome(data, { ...expected, id });
    await expectMoney(data, 1015, 40, 0);
});

test('MF2 a reimbursement pick cannot save an expense from the Subscription tab', async ({ page, request }, info) => {
    const { data, refund } = await seed(page, request, 'mf2-subscription');

    // The screens expose separate tab sets. Mount the shared modal with all tabs
    // while keeping the signed-in user's real emulator-backed finance provider.
    const modalModule = await page.request.get('/src/components/AddExpenseModal.tsx');
    const toastModule = (await modalModule.text())
        .match(/["'](\/node_modules\/\.vite\/deps\/react-hot-toast\.js(?:\?[^"']*)?)["']/)?.[1];
    expect(toastModule, 'The fixture must share the modal’s Vite-resolved toast module').toBeTruthy();
    await page.route('**/src/index.tsx', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            import React from '/node_modules/.vite/deps/react.js';
            import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';
            import { Toaster } from ${JSON.stringify(toastModule)};
            import { AuthProvider } from '/src/context/AuthContext.tsx';
            import { FinanceProvider, useFinance } from '/src/context/FinanceContext.tsx';
            import { AddExpenseModal } from '/src/components/AddExpenseModal.tsx';
            import '/src/index.css';

            const h = React.createElement;
            function ExpenseForm() {
                const finance = useFinance();
                const [open, setOpen] = React.useState(true);
                return open && finance.user && !finance.loading
                    ? h(AddExpenseModal, { onSave: finance.addExpense, onCancel: () => setOpen(false) })
                    : null;
            }
            ReactDOM.createRoot(document.getElementById('root')).render(
                h(AuthProvider, null, h(FinanceProvider, null, h(ExpenseForm), h(Toaster)))
            );`,
    }));
    await page.goto('/?reimbursement=multi-tab');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Income', exact: true }).click();
    await sourceTile(dialog, refund.name).click();
    await fill(dialog, 'Reimbursement tab switch');
    await tile(dialog, 'Travel').click();
    await expect(tile(dialog, 'Travel')).toHaveCSS('background-color', green);

    await dialog.getByRole('button', { name: 'Subscription', exact: true }).click();
    await expect(dialog.getByText('Select Subscription to Pay', { exact: true })).toBeVisible();
    await expect(dialog.getByPlaceholder('0.00')).toHaveValue('15');
    await expect(accountField(dialog)).toHaveValue('account:checking');

    const before = await snapshot(data);
    const refusal = message(page, 'Choose a subscription before saving.');
    await dialog.getByRole('button', { name: 'Add Expense', exact: true }).click();
    await expect.poll(async () => await refusal.isVisible() || !(await dialog.isVisible())).toBe(true);

    const after = await snapshot(data);
    expect(after[0], 'Submitting without a subscription must leave transactions unchanged').toEqual(before[0]);
    await expect(refusal).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(after).toEqual(before);
    await expectMoney(data, 1000, 40, 0);
    await page.screenshot({ path: info.outputPath('subscription-refuses-reimbursement-pick.png') });
});

test('MF3 Subscription refuses a save with no subscription after a live source change', async ({ page, request }) => {
    const { data, refund } = await seed(page, request, 'mf3-subscription');

    const modalModule = await page.request.get('/src/components/AddExpenseModal.tsx');
    const toastModule = (await modalModule.text())
        .match(/["'](\/node_modules\/\.vite\/deps\/react-hot-toast\.js(?:\?[^"']*)?)["']/)?.[1];
    expect(toastModule, 'The fixture must share the modal’s Vite-resolved toast module').toBeTruthy();
    await page.route('**/src/index.tsx', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            import React from '/node_modules/.vite/deps/react.js';
            import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';
            import { Toaster } from ${JSON.stringify(toastModule)};
            import { AuthProvider } from '/src/context/AuthContext.tsx';
            import { FinanceProvider, useFinance } from '/src/context/FinanceContext.tsx';
            import { AddExpenseModal } from '/src/components/AddExpenseModal.tsx';
            import '/src/index.css';

            const h = React.createElement;
            function ExpenseForm() {
                const finance = useFinance();
                const [open, setOpen] = React.useState(true);
                return open && finance.user && !finance.loading
                    ? h(AddExpenseModal, { onSave: finance.addExpense, onCancel: () => setOpen(false) })
                    : null;
            }
            ReactDOM.createRoot(document.getElementById('root')).render(
                h(AuthProvider, null, h(FinanceProvider, null, h(ExpenseForm), h(Toaster)))
            );`,
    }));
    await page.goto('/?reimbursement=multi-tab');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Income', exact: true }).click();
    await sourceTile(dialog, refund.name).click();
    await fill(dialog, 'Live source change to subscription');
    await expect(budgets(dialog)).toHaveCount(1);
    await expect(tile(dialog, 'Food')).not.toHaveCSS('background-color', green);
    await expect(tile(dialog, 'Travel')).not.toHaveCSS('background-color', green);

    await data.set('incomeSources/refund', { ...refund, type: 'salary' });
    await expect(sourceTile(dialog, refund.name)).toContainText('Est: $90');
    await expect(budgets(dialog)).toHaveCount(0);
    await expect(dialog.getByText('Preview', { exact: true })).toBeVisible();

    await dialog.getByRole('button', { name: 'Subscription', exact: true }).click();
    await expect(dialog.getByText('Select Subscription to Pay', { exact: true })).toBeVisible();
    await expect(dialog.getByPlaceholder('0.00')).toHaveValue('15');
    await expect(accountField(dialog)).toHaveValue('account:checking');

    const before = await snapshot(data);
    const subscriptionRefusal = message(page, 'Choose a subscription before saving.');
    await dialog.getByRole('button', { name: 'Add Expense', exact: true }).click();
    await expect.poll(async () => await subscriptionRefusal.isVisible() || !(await dialog.isVisible())).toBe(true);

    const after = await snapshot(data);
    expect(after[0], 'Submitting without a subscription must leave transactions unchanged').toEqual(before[0]);
    await expect(subscriptionRefusal).toBeVisible();
    await expect(dialog).toBeVisible();
    expect(after).toEqual(before);
    await expectMoney(data, 1000, 40, 0);
});
