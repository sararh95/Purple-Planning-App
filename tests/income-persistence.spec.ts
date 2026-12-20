import { test, expect } from '@playwright/test';
import { signUp, firstOfThisMonth } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

test('source rename changes only its ID-linked open-month income', async ({ page, request }) => {
    test.setTimeout(60000); page.setDefaultTimeout(10000);
    await signUp(page, 'income-rename');
    const data = await financeEmulator(page, request);
    const previous = new Date(); previous.setDate(1); previous.setMonth(previous.getMonth() - 1);
    const closed = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
    await data.set(`monthlyClosures/${closed}`, { id: closed, status: 'finalized', isClosed: true });
    for (const id of ['a', 'b']) await data.set(`incomeSources/${id}`, { id, name: 'Original source', type: 'salary', frequency: 'monthly', expectedMonthly: 100, receivedThisMonth: 0 });
    for (const [id, sourceId, date] of [['own', 'a', firstOfThisMonth()], ['foreign', 'b', firstOfThisMonth()], ['closed', 'a', `${closed}-01`], ['legacy', '', firstOfThisMonth()]])
        await data.set(`transactions/${id}`, { id, type: 'income', amount: 10, category: 'Original source', date, description: `Synthetic ${id}`, ...(sourceId ? { sourceId } : {}) });
    await data.set('budgets/food', { id: 'food', category: 'Food', limit: 100, spent: 0, month: firstOfThisMonth().slice(0, 7) });
    await data.set('transactions/purchase', { id: 'purchase', type: 'expense', amount: 20, category: 'Food', date: firstOfThisMonth(), description: 'Synthetic purchase' });
    await data.set('transactions/reimbursement', { id: 'reimbursement', type: 'income', amount: 10, category: 'Food', sourceId: 'a', date: firstOfThisMonth(), description: 'Synthetic reimbursement' });
    await expect.poll(async () => (await data.get('budgets/food')).spent, { timeout: 30000 }).toBe(10);
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'Manage income source Original source', exact: true }).first().click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('dialog').locator('input[type="text"]').first().fill('Renamed source');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(async () => (await data.get('incomeSources/a')).name).toBe('Renamed source');
    expect((await data.get('transactions/own')).category).toBe('Renamed source');
    for (const id of ['foreign', 'closed', 'legacy']) expect((await data.get(`transactions/${id}`)).category).toBe('Original source');
    expect((await data.get('transactions/reimbursement')).category).toBe('Food');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Manage income source Renamed source' })).toBeVisible();
    expect(await data.list('transactions')).toHaveLength(6);
    expect((await data.get('budgets/food')).spent).toBe(10);
});

test('income reporting counts each row once and preserves unattributed income', async ({ page, request }) => {
    test.setTimeout(60000); page.setDefaultTimeout(10000);
    await signUp(page, 'income-totals');
    const data = await financeEmulator(page, request);
    for (const id of ['a', 'b']) await data.set(`incomeSources/${id}`, { id, name: 'Shared name', type: 'gig', frequency: 'variable', expectedMonthly: 100, receivedThisMonth: 0,
        pendingInvoices: id === 'a' ? [{ id: 'paid', description: 'Paid fixture', amount: 70, dueDate: firstOfThisMonth(), status: 'paid' }, { id: 'pending', description: 'Pending fixture', amount: 30, dueDate: firstOfThisMonth(), status: 'pending' }] : [] });
    for (const [id, amount, sourceId, category] of [['linked', 100, 'a', 'Shared name'], ['deleted', 40, 'deleted', 'Shared name'], ['oneoff', 30, '', 'Other'], ['ambiguous', 10, '', 'Shared name']] as const) {
        await data.set(`transactions/${id}`, { id, amount, type: 'income', category, description: `Synthetic ${id}`, date: firstOfThisMonth(), ...(sourceId ? { sourceId } : {}) });
    }
    await page.goto('/#/income');
    const received = page.getByText('Received Income', { exact: true }).locator('../..').getByRole('heading');
    await expect(received).toHaveText('$180');
    await expect(page.getByText('$30 pending', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Received', exact: true }).click();
    await expect(page.getByText('Other income', { exact: true })).toBeVisible();
    await page.reload();
    await expect(received).toHaveText('$180');
    expect(await data.list('transactions')).toHaveLength(4);
    expect((await data.get('incomeSources/a')).pendingInvoices[0].amount).toBe(70);
    expect((await data.get('incomeSources/a')).pendingInvoices[0]).not.toHaveProperty('paidAmount');
});

test('logging income from equal-named sources preserves the selected source ID', async ({ page, request }) => {
    test.setTimeout(60000); page.setDefaultTimeout(10000);
    await signUp(page, 'income-source-id');
    const data = await financeEmulator(page, request);
    for (const id of ['a', 'b']) await data.set(`incomeSources/${id}`, { id, name: 'Shared salary', type: 'salary', frequency: 'monthly', expectedMonthly: 100, receivedThisMonth: 0 });
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'Log Income', exact: true }).nth(1).click();
    await page.getByPlaceholder('0.00').first().fill('20');
    await page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true }).click();
    await expect.poll(async () => (await data.list('transactions')).length).toBe(1);
    expect((await data.list('transactions'))[0].sourceId).toBe('b');
});

test('invoice refusal, concurrent retry, correction and reversal preserve one deposit', async ({ page, request, context }, testInfo) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(10000);
    await signUp(page, 'invoice-cash');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Invoice cash', type: 'checking', balance: 1000 });
    const bill = { id: 'invoice', amount: 100, description: 'Synthetic invoice deposit', dueDate: firstOfThisMonth() };
    const unpaid = { ...bill, status: 'pending' };
    await data.set('incomeSources/gig', { id: 'gig', name: 'Synthetic gig', type: 'gig', frequency: 'variable', expectedMonthly: 100, receivedThisMonth: 0,
        pendingInvoices: [unpaid] });
    const invoices = async () => (await data.get('incomeSources/gig')).pendingInvoices;
    const savedInvoice = async () => (await invoices()).find((invoice: { id: string }) => invoice.id === bill.id);
    const balance = async () => (await data.get('accounts/cash')).balance;
    const invoiceRow = page.locator('[class~="group/inv"]').filter({ has: page.getByText(bill.description, { exact: true }) });
    const rowMenu = () => page.getByText(bill.description, { exact: true }).locator('../..').locator('[data-menu]').getByRole('button').first();
    const received = page.getByText('Received Income', { exact: true }).locator('../..').getByRole('heading');
    const invoiceBefore = await savedInvoice();
    const cashBefore = await balance();
    const transactionsBefore = await data.list('transactions');
    expect(invoiceBefore).toEqual(unpaid);
    expect(cashBefore).toBe(1000);
    expect(transactionsBefore).toEqual([]);
    await page.goto('/#/income');
    await page.getByRole('button', { name: /^(Mark Paid|Pay)$/ }).first().click();
    await page.getByLabel('Invoice deposit account').selectOption('cash');
    await data.blockTransactionWrites(true);
    try {
        await page.getByRole('button', { name: 'Record payment', exact: true }).click();
        await expect(page.getByText('Could not record invoice payment. Please retry.', { exact: true })).toBeVisible();
        expect(await data.list('transactions')).toEqual(transactionsBefore);
        expect(await balance()).toBe(cashBefore);
        expect(await savedInvoice()).toEqual(invoiceBefore);
    } finally { await data.blockTransactionWrites(false); }
    const other = await context.newPage();
    await other.goto('/#/income');
    await other.getByRole('button', { name: /^(Mark Paid|Pay)$/ }).first().click();
    await other.getByLabel('Invoice deposit account').selectOption('cash');
    await Promise.all([page.getByRole('button', { name: 'Record payment', exact: true }).click(), other.getByRole('button', { name: 'Record payment', exact: true }).click()]);
    await expect.poll(balance, { timeout: 30000 }).toBe(1100);
    await other.close();
    const payments = await data.list('transactions');
    expect(payments).toHaveLength(1);
    const [payment] = payments;
    const link = { id: payment.id, date: payment.date, type: 'income', sourceId: 'gig', linkedInvoiceId: bill.id, sourceAccountId: 'cash' };
    expect(payment).toMatchObject({ ...link, amount: 100 });
    expect(payment.date.slice(0, 7)).toBe(bill.dueDate.slice(0, 7));

    await page.reload();
    await rowMenu().click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByPlaceholder('0.00').first().fill('150');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(balance, { timeout: 30000 }).toBe(1150);
    const paid = { ...bill, status: 'paid', paidAmount: 150, paidDate: payment.date, transactionId: payment.id };
    expect((await savedInvoice()).amount, 'corrected deposit keeps the billed amount').toBe(100);
    expect(await savedInvoice()).toEqual(paid);
    expect(await data.list('transactions')).toMatchObject([{ ...link, amount: 150 }]);
    await page.reload();
    await expect(invoiceRow.getByText('$100', { exact: true })).toBeVisible();
    await expect(invoiceRow.getByText('Paid', { exact: true })).toBeVisible();
    await expect(received).toHaveText('$150');
    await testInfo.attach('corrected invoice and received income', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });

    await page.getByRole('button', { name: 'Add Invoice', exact: true }).first().click();
    await page.getByPlaceholder('e.g. Website Redesign Project').fill('Another synthetic invoice');
    await page.getByPlaceholder('0.00').fill('50');
    await page.getByRole('dialog').locator('input[type="date"]').fill(bill.dueDate);
    await page.getByRole('dialog').getByRole('button', { name: 'Add Invoice', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await invoices()).toHaveLength(2);
    expect(await savedInvoice()).toEqual(paid);
    page.once('dialog', dialog => dialog.accept());
    await page.getByTitle('Delete Invoice').click();
    await expect.poll(async () => (await invoices()).length).toBe(1);
    expect(await savedInvoice()).toEqual(paid);
    await rowMenu().click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => [await balance(), (await savedInvoice()).status], { timeout: 30000 }).toEqual([1000, 'pending']);
    expect(await savedInvoice()).toEqual(unpaid);
    await page.reload();
    const recordAgain = invoiceRow.getByRole('button', { name: /^(Mark Paid|Pay)$/ });
    await expect(recordAgain).toBeVisible();
    expect(await data.list('transactions')).toEqual([]);
    await recordAgain.click();
    await page.getByLabel('Invoice deposit account').selectOption('cash');
    await page.getByRole('button', { name: 'Record payment', exact: true }).click();
    await expect.poll(balance, { timeout: 30000 }).toBe(1100);
    expect(await data.list('transactions')).toMatchObject([{ ...link, date: expect.any(String), amount: 100 }]);
    const [newDeposit] = await data.list('transactions');
    expect(await savedInvoice()).toEqual({ ...paid, paidAmount: 100, paidDate: newDeposit.date });
});

test('refused income writes leave cash untouched and a retry records one deposit', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'income-refusal');
    const data = await financeEmulator(page, request);
    await data.set('accounts/cash', { id: 'cash', name: 'Deposit cash', type: 'checking', balance: 1000 });
    await data.set('incomeSources/salary', { id: 'salary', name: 'Synthetic salary', type: 'salary', frequency: 'monthly', expectedMonthly: 100, receivedThisMonth: 0 });
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'Log Income', exact: true }).first().click();
    await page.getByPlaceholder('0.00').first().fill('100');
    await page.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
    await data.blockTransactionWrites(true);
    try {
        await page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true }).click();
        await expect(page.getByText('The server refused this save. If the month is closed, reopen it and try again.', { exact: true })).toBeVisible();
        await expect(page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true })).toBeEnabled();
        expect(await data.list('transactions')).toEqual([]);
        expect((await data.get('accounts/cash')).balance).toBe(1000);
        expect((await data.get('incomeSources/salary')).lastReceived).toBeUndefined();
    } finally { await data.blockTransactionWrites(false); }
    await page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true }).click();
    await expect.poll(async () => (await data.get('accounts/cash'))?.balance, { timeout: 30000 }).toBe(1100);
    await page.reload();
    expect(await data.list('transactions')).toHaveLength(1);
    expect((await data.get('accounts/cash')).balance).toBe(1100);
    expect((await data.get('incomeSources/salary')).lastReceived).toBeTruthy();
});

test('income account selection, correction, move and deletion conserve persisted cash', async ({ page, request }) => {
    test.setTimeout(120000);
    page.setDefaultTimeout(10000);
    await signUp(page, 'income-cash');
    const data = await financeEmulator(page, request);
    await data.set('accounts/a', { id: 'a', name: 'Deposit A', type: 'checking', balance: 1000 });
    await data.set('accounts/b', { id: 'b', name: 'Deposit B', type: 'savings', balance: 1000 });
    await data.set('incomeSources/salary', { id: 'salary', name: 'Synthetic salary', type: 'salary', frequency: 'monthly', expectedMonthly: 100, receivedThisMonth: 0 });
    await page.goto('/#/income');
    await page.getByRole('button', { name: 'Log Income', exact: true }).first().click();
    await page.getByPlaceholder('0.00').first().fill('100');
    await page.getByPlaceholder('Optional notes...').fill('Synthetic deposit');
    const destination = page.locator('select').filter({ hasText: 'No Account Linked' });
    await destination.selectOption('account:a');
    await page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true }).click();
    await expect.poll(async () => (await data.get('accounts/a'))?.balance, { timeout: 30000 }).toBe(1100);
    async function menu() {
        await page.getByText('Synthetic deposit', { exact: true }).locator('..').locator('..').getByRole('button').click();
    }
    await menu();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(destination).toHaveValue('account:a');
    await page.getByPlaceholder('0.00').first().fill('150');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(async () => (await data.get('accounts/a'))?.balance, { timeout: 30000 }).toBe(1150);
    await menu();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await destination.selectOption('account:b');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(async () => [(await data.get('accounts/a'))?.balance, (await data.get('accounts/b'))?.balance], { timeout: 30000 }).toEqual([1000, 1150]);
    await page.reload();
    expect((await data.list('transactions'))).toHaveLength(1);
    expect((await data.list('transactions'))[0]).toMatchObject({ amount: 150, sourceAccountId: 'b', type: 'income', sourceId: 'salary' });
    await menu();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect.poll(async () => (await data.get('accounts/b'))?.balance, { timeout: 30000 }).toBe(1000);
    expect(await data.list('transactions')).toEqual([]);
});


