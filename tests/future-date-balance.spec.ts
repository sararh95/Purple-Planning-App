import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';
import {
    FUTURE_EXPENSE_MESSAGE,
    FUTURE_INCOME_MESSAGE,
    FUTURE_DEBT_PAYMENT_MESSAGE,
} from '../src/utils/futureDate';

const formatLocal = (date: Date): string =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const todayString = (): string => formatLocal(new Date());

const daysFromToday = (days: number): string => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return formatLocal(date);
};

const monthLabel = (offset = 0): string => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + offset, 1)
        .toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
};

async function seedAccount(page: Page, request: APIRequestContext, label: string, balance = 1000) {
    await signUp(page, `future-${label}`);
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance });
    return data;
}

const expensesHeader = (page: Page) =>
    page.locator('header').filter({ has: page.getByRole('heading', { name: 'Expenses & Debt Management' }) });

const recentSection = (page: Page) =>
    page.getByRole('heading', { name: 'Recent Transactions', exact: true }).locator('../..');

const recentRows = (page: Page) =>
    recentSection(page).locator('div.grid.items-center');

const dateField = (dialog: Locator) => dialog.locator('input[type="date"]');
const notesField = (dialog: Locator) => dialog.getByPlaceholder('Optional notes...');
const accountField = (dialog: Locator) => dialog.locator('select').filter({ hasText: 'No Account Linked' });

async function moveExpensesMonth(page: Page, currentOffset: number, direction: 'previous' | 'next') {
    const controls = page.getByRole('button', { name: monthLabel(currentOffset), exact: true }).locator('..').getByRole('button');
    await (direction === 'previous' ? controls.first() : controls.last()).click();
}

async function openExpensesAddModal(page: Page) {
    await expensesHeader(page).getByRole('button', { name: /Add Expense/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    return dialog;
}

test('new expense with a future date and account is refused once, keeps the draft, and saves with today', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'expense', 1000);
    const today = todayString();
    const future = daysFromToday(5);

    await page.goto('/#/expenses');
    const dialog = await openExpensesAddModal(page);
    await dialog.getByPlaceholder('0.00').first().fill('125');
    await dialog.getByRole('button', { name: /Other/ }).click();
    await dateField(dialog).fill(future);
    await notesField(dialog).fill('Future rent fixture');
    await accountField(dialog).selectOption('account:checking');

    await expect(dialog.getByRole('alert')).toContainText(FUTURE_EXPENSE_MESSAGE);
    const submit = dialog.getByRole('button', { name: 'Add Expense', exact: true });
    await submit.click();
    await expect(submit).toBeEnabled();

    await expect(dialog).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: FUTURE_EXPENSE_MESSAGE })).toHaveCount(1);
    await expect(dialog.getByPlaceholder('0.00').first()).toHaveValue('125');
    await expect(notesField(dialog)).toHaveValue('Future rent fixture');
    await expect(dateField(dialog)).toHaveValue(future);
    await expect(accountField(dialog)).toHaveValue('account:checking');

    expect(await data.list('transactions')).toEqual([]);
    expect((await data.get('accounts/checking')).balance).toBe(1000);

    await dateField(dialog).fill(today);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await submit.click();
    await expect(dialog).toHaveCount(0);

    await expect.poll(async () => (await data.get('accounts/checking')).balance, { timeout: 45000 }).toBe(875);
    const saved = await data.list('transactions');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ date: today, amount: 125, description: 'Future rent fixture', sourceAccountId: 'checking' });

    await page.reload();
    expect((await data.get('accounts/checking')).balance).toBe(875);
});

test('new income with a future date and account is refused without writing lastReceived, and saves with today', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'income', 1000);
    await data.set('incomeSources/salary', {
        id: 'salary',
        name: 'QA Salary',
        type: 'salary',
        frequency: 'monthly',
        expectedMonthly: 400,
        receivedThisMonth: 0,
    });
    const today = todayString();
    const future = daysFromToday(5);

    await page.goto('/#/income');
    await expect(page.getByRole('button', { name: 'Manage income source QA Salary', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add Income', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Select Income Source', { exact: true }).locator('..').getByRole('button').filter({ hasText: 'QA Salary' }).click();
    await dialog.getByPlaceholder('0.00').first().fill('400');
    await dateField(dialog).fill(future);
    await notesField(dialog).fill('Future paycheck fixture');
    await accountField(dialog).selectOption('account:checking');

    await expect(dialog.getByRole('alert')).toContainText(FUTURE_INCOME_MESSAGE);
    const submit = dialog.getByRole('button', { name: 'Log Income', exact: true });
    await submit.click();
    await expect(submit).toBeEnabled();

    await expect(dialog).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: FUTURE_INCOME_MESSAGE })).toHaveCount(1);
    await expect(dialog.getByPlaceholder('0.00').first()).toHaveValue('400');
    await expect(notesField(dialog)).toHaveValue('Future paycheck fixture');
    await expect(dateField(dialog)).toHaveValue(future);
    await expect(accountField(dialog)).toHaveValue('account:checking');

    expect(await data.list('transactions')).toEqual([]);
    expect((await data.get('accounts/checking')).balance).toBe(1000);
    expect(await data.get('incomeSources/salary')).not.toHaveProperty('lastReceived');

    await dateField(dialog).fill(today);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await submit.click();
    await expect(dialog).toHaveCount(0);

    await expect.poll(async () => (await data.get('accounts/checking')).balance, { timeout: 45000 }).toBe(1400);
    expect((await data.get('incomeSources/salary')).lastReceived).toBe(today);
    const saved = await data.list('transactions');
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ type: 'income', date: today, amount: 400, sourceAccountId: 'checking' });
});

test('new debt payment with a future date is refused even with no account, and saves with today', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'debt', 1000);
    await data.set('debts/card', {
        id: 'card',
        name: 'QA Card',
        type: 'credit_card',
        balance: 500,
        rate: 20,
        minPayment: 50,
        creditLimit: 2000,
    });
    const today = todayString();
    const future = daysFromToday(5);

    await page.goto('/#/expenses');
    const dialog = await openExpensesAddModal(page);
    await dialog.getByRole('button', { name: 'Debt', exact: true }).click();
    await dialog.getByText('Select Debt to Pay', { exact: true }).locator('..').getByRole('button').filter({ hasText: 'QA Card' }).click();
    await dialog.getByPlaceholder('0.00').first().fill('75');
    await dateField(dialog).fill(future);
    await notesField(dialog).fill('Future card payment fixture');

    await expect(dialog.getByRole('alert')).toContainText(FUTURE_DEBT_PAYMENT_MESSAGE);
    const submit = dialog.getByRole('button', { name: 'Add Expense', exact: true });
    await submit.click();
    await expect(submit).toBeEnabled();

    await expect(dialog).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: FUTURE_DEBT_PAYMENT_MESSAGE })).toHaveCount(1);
    await expect(dialog.getByPlaceholder('0.00').first()).toHaveValue('75');
    await expect(notesField(dialog)).toHaveValue('Future card payment fixture');
    await expect(dateField(dialog)).toHaveValue(future);

    expect(await data.list('transactions')).toEqual([]);
    expect((await data.get('debts/card')).balance).toBe(500);
    expect((await data.get('accounts/checking')).balance).toBe(1000);

    await dateField(dialog).fill(today);
    await accountField(dialog).selectOption('account:checking');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await submit.click();
    await expect(dialog).toHaveCount(0);

    await expect.poll(async () => ({
        card: (await data.get('debts/card')).balance,
        checking: (await data.get('accounts/checking')).balance,
    }), { timeout: 45000 }).toEqual({ card: 425, checking: 925 });
});

test('editing a future row to add an account is refused, text edit is allowed, and deleting an old future row gives the money back once', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'edit-delete', 1000);
    const today = todayString();
    const future = daysFromToday(5);

    await data.set('transactions/plain-future', {
        id: 'plain-future',
        type: 'expense',
        amount: 60,
        category: 'Other',
        date: future,
        description: 'Planned future fixture',
    });
    await data.set('transactions/old-future', {
        id: 'old-future',
        type: 'expense',
        amount: 200,
        category: 'Other',
        date: future,
        description: 'Old future fixture',
        sourceAccountId: 'checking',
    });
    await expect.poll(async () => (await data.get('accounts/checking')).balance, { timeout: 45000 }).toBe(800);

    await page.goto('/#/expenses');
    if (future.slice(0, 7) !== today.slice(0, 7)) {
        await moveExpensesMonth(page, 0, 'next');
    }

    // 1. Adding an account to an existing future row is refused.
    const plainRow = recentRows(page).filter({ has: page.getByText('Planned future fixture', { exact: true }) });
    await expect(plainRow).toBeVisible();
    await plainRow.getByRole('button').click();
    await plainRow.getByRole('button', { name: 'Edit', exact: true }).click();
    let dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await accountField(dialog).selectOption('account:checking');
    await expect(dialog.getByRole('alert')).toContainText(FUTURE_EXPENSE_MESSAGE);

    const saveEdit = dialog.getByRole('button', { name: 'Save Changes', exact: true });
    await saveEdit.click();
    await expect(saveEdit).toBeEnabled();
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: FUTURE_EXPENSE_MESSAGE })).toHaveCount(1);
    expect(await data.get('transactions/plain-future')).not.toHaveProperty('sourceAccountId');
    expect((await data.get('accounts/checking')).balance).toBe(800);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    // 2. Changing only text on an already-stored future row stays allowed.
    const oldRow = recentRows(page).filter({ has: page.getByText('Old future fixture', { exact: true }) });
    await oldRow.getByRole('button').click();
    await oldRow.getByRole('button', { name: 'Edit', exact: true }).click();
    dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await notesField(dialog).fill('Old future fixture renamed');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await data.get('transactions/old-future'))?.description, { timeout: 20000 }).toBe('Old future fixture renamed');
    expect((await data.get('accounts/checking')).balance).toBe(800);

    // 3. Deleting an already-stored future row returns its money once.
    const renamedRow = recentRows(page).filter({ has: page.getByText('Old future fixture renamed', { exact: true }) });
    await renamedRow.getByRole('button').click();
    page.once('dialog', confirm => confirm.accept());
    await renamedRow.getByRole('button', { name: 'Delete', exact: true }).click();

    await expect.poll(async () => ({
        row: await data.get('transactions/old-future'),
        checking: (await data.get('accounts/checking')).balance,
    }), { timeout: 45000 }).toEqual({ row: null, checking: 1000 });

    await page.reload();
    expect((await data.get('accounts/checking')).balance).toBe(1000);
});

test('future month on Expenses starts the form with today, and a future row with no account still saves', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'future-month', 1000);
    const today = todayString();
    const future = daysFromToday(5);

    await page.goto('/#/expenses');
    await moveExpensesMonth(page, 0, 'next');

    const dialog = await openExpensesAddModal(page);
    await expect(dateField(dialog)).toHaveValue(today);

    await dialog.getByPlaceholder('0.00').first().fill('45');
    await dialog.getByRole('button', { name: /Other/ }).click();
    await dateField(dialog).fill(future);
    await notesField(dialog).fill('Future unlinked fixture');
    await expect(dialog.getByRole('alert')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Add Expense', exact: true }).click();
    await expect(dialog).toHaveCount(0);

    await expect.poll(async () => (await data.list('transactions')).length, { timeout: 20000 }).toBe(1);
    const [row] = await data.list('transactions');
    expect(row).toMatchObject({ date: future, amount: 45, description: 'Future unlinked fixture' });
    expect(row).not.toHaveProperty('sourceAccountId');
    expect((await data.get('accounts/checking')).balance).toBe(1000);
});

test('paying a future-due BNPL instalment with a future paymentDate is refused with one toast, and paying today succeeds', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'bnpl', 1000);
    const today = todayString();
    const future = daysFromToday(10);

    await data.set('debts/afterpay', {
        id: 'afterpay',
        name: 'QA Afterpay',
        type: 'bnpl',
        balance: 80,
        rate: 0,
        minPayment: 40,
        bnplPlans: [],
    });
    await data.set('debts/afterpay/bnpl_plans/lamp', {
        id: 'lamp',
        userId: data.uid,
        merchant: 'QA Lamp',
        status: 'active',
        frequency: 'monthly',
        startDate: future,
        apr: 0,
        totalAmount: 80,
        remainingBalance: 80,
        // The second one keeps the plan open, so that it can be refunded below.
        installments: [{ id: 'l1', amount: 40, dueDate: future, status: 'pending' }, { id: 'l2', amount: 40, dueDate: daysFromToday(40), status: 'pending' }],
    });

    await page.goto('/#/expenses');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'BNPL Plans' })).toBeVisible({ timeout: 20000 });
    await page.getByText('QA Lamp', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Pay', exact: true }).first().click();

    const payDialog = page.locator('div.fixed.inset-0').filter({ has: page.getByRole('heading', { name: 'Record Payment' }) });
    await expect(payDialog).toBeVisible();
    await payDialog.getByLabel('Pay from account').selectOption('checking');
    await payDialog.locator('input[type="date"]').fill(future);
    await payDialog.getByRole('button', { name: 'Confirm', exact: true }).click();

    await expect(page.getByText(FUTURE_DEBT_PAYMENT_MESSAGE, { exact: true })).toHaveCount(1);
    await expect(payDialog).toBeVisible();
    expect(await data.list('transactions')).toEqual([]);
    expect((await data.get('accounts/checking')).balance).toBe(1000);
    expect((await data.get('debts/afterpay/bnpl_plans/lamp')).installments[0].status).toBe('pending');

    await payDialog.locator('input[type="date"]').fill(today);
    await payDialog.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(payDialog).toHaveCount(0, { timeout: 15000 });

    await expect.poll(async () => ({
        checking: (await data.get('accounts/checking')).balance,
        status: (await data.get('debts/afterpay/bnpl_plans/lamp')).installments[0].status,
    }), { timeout: 45000 }).toEqual({ checking: 960, status: 'paid' });

    // A refund dated later is refused too, and the plan keeps its state.
    await page.getByRole('button', { name: 'Plan actions for QA Lamp', exact: true }).click();
    await page.getByRole('button', { name: 'Refund', exact: true }).click();
    const refund = page.locator('div.fixed.inset-0').filter({ has: page.getByRole('heading', { name: 'Refund Plan', exact: true }) });
    await refund.locator('input[type="date"]').fill(future);
    await refund.getByRole('button', { name: 'Refund', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: FUTURE_DEBT_PAYMENT_MESSAGE }).last()).toBeVisible();
    await expect(refund).toBeVisible();
    expect(await data.list('transactions')).toHaveLength(1);
    expect((await data.get('accounts/checking')).balance).toBe(960);
    expect((await data.get('debts/afterpay/bnpl_plans/lamp')).status).toBe('active');
});

test('taking only the account off an old future card payment gives that money back and keeps the payment', async ({ page, request }) => {
    const data = await seedAccount(page, request, 'two-links', 1000);
    const future = daysFromToday(5);
    await data.set('debts/card', { id: 'card', name: 'QA Card', type: 'credit_card', balance: 500, rate: 20, minPayment: 50, creditLimit: 2000 });
    await data.set('transactions/two-links', {
        id: 'two-links', type: 'expense', amount: 200, category: 'QA Card', date: future,
        description: 'Old future card payment', linkedDebtId: 'card', sourceAccountId: 'checking',
    });
    const balances = async () => ({ card: (await data.get('debts/card')).balance, checking: (await data.get('accounts/checking')).balance });
    await expect.poll(balances, { timeout: 45000 }).toEqual({ card: 300, checking: 800 });

    await page.goto('/#/expenses');
    if (future.slice(0, 7) !== todayString().slice(0, 7)) await moveExpensesMonth(page, 0, 'next');
    const row = recentRows(page).filter({ has: page.getByText('Old future card payment', { exact: true }) });
    await row.getByRole('button').click();
    await row.getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await accountField(dialog).selectOption('');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(balances, { timeout: 45000 }).toEqual({ card: 300, checking: 1000 });
});
