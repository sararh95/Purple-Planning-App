import { expect, test, type Locator, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

type FinanceEmulator = Awaited<ReturnType<typeof financeEmulator>>;
type InvoiceStatus = 'pending' | 'paid';

async function monthStart(page: Page, offset = 0) {
    return page.evaluate(offset => {
        const now = new Date();
        const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
        return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-01`;
    }, offset);
}

function invoice(id: string, description: string, dueDate: string, status: InvoiceStatus = 'pending') {
    return { id, description, amount: 100, dueDate, status };
}

function gig(id: string, name: string) {
    return { id, name, type: 'gig', frequency: 'variable', expectedMonthly: 500, receivedThisMonth: 0 };
}

function manageSource(page: Page, sourceName: string) {
    return page.getByRole('button', { name: `Manage income source ${sourceName}`, exact: true });
}

async function sourceDelete(page: Page, sourceName: string) {
    const manage = manageSource(page, sourceName);
    await manage.click();
    return manage.locator('..').getByRole('button', { name: 'Delete', exact: true });
}

async function confirmDelete(page: Page, button: Locator, checkWhileOpen: () => Promise<void>, accept = false) {
    const handled = page.waitForEvent('dialog').then(async dialog => {
        const result = { type: dialog.type(), message: dialog.message() };
        let checked = false;
        try {
            await checkWhileOpen();
            checked = true;
        } finally {
            if (accept && checked) await dialog.accept();
            else await dialog.dismiss();
        }
        return result;
    });
    const [result] = await Promise.all([handled, button.click()]);
    expect(result.type).toBe('confirm');
    return result.message;
}

async function settleBrowserWrites(page: Page) {
    await page.evaluate(async () => {
        const appModule = '/src/config/firebase.ts';
        const firestoreModule = performance.getEntriesByType('resource')
            .find(entry => new URL(entry.name).pathname.endsWith('/firebase_firestore.js'))?.name;
        if (!firestoreModule) throw new Error('The browser has not loaded the app Firestore module');
        const { db } = await import(/* @vite-ignore */ appModule);
        const { waitForPendingWrites }: typeof import('firebase/firestore') =
            await import(/* @vite-ignore */ firestoreModule);
        await waitForPendingWrites(db);
    });
}

async function savedDocuments(data: FinanceEmulator, paths: string[]) {
    return Promise.all(paths.map(async path => {
        const document = await data.get(path);
        expect(document, `${path} exists before Delete`).not.toBeNull();
        return { path, document };
    }));
}

async function expectSaved(data: FinanceEmulator, documents: Awaited<ReturnType<typeof savedDocuments>>, when: string) {
    for (const { path, document } of documents) {
        expect(await data.get(path), `${path} ${when}`).toEqual(document);
    }
}

const targetGig = gig('delete-target-gig', 'Delete count gig');
const otherGig = gig('delete-other-gig', 'Other invoice gig');
const targetGigPath = `incomeSources/${targetGig.id}`;
const otherGigPath = `incomeSources/${otherGig.id}`;
const paymentAccountPath = 'accounts/invoice-deposit-checking';

async function payCurrentInvoice(page: Page, data: FinanceEmulator) {
    const last = invoice('last-month-invoice', 'Overdue design invoice', await monthStart(page, -1));
    const current = invoice('current-month-invoice', 'Current design invoice deposit', await monthStart(page));
    const next = invoice('next-month-invoice', 'Future design invoice', await monthStart(page, 1));
    await data.set(paymentAccountPath, { id: 'invoice-deposit-checking', name: 'Invoice deposit checking', type: 'checking', balance: 1000 });
    await data.set(targetGigPath, { ...targetGig, pendingInvoices: [last, current, next] });
    await data.set(otherGigPath, {
        ...otherGig,
        pendingInvoices: [invoice('other-gig-invoice', 'Unrelated design invoice', current.dueDate)],
    });
    await page.goto('/#/income');
    const card = manageSource(page, targetGig.name).locator('xpath=ancestor::div[contains(@class,"glass-hover")][1]');
    const row = card.getByText(current.description, { exact: true })
        .locator('xpath=ancestor::div[contains(@class,"group/inv")][1]');
    await row.getByRole('button', { name: 'Mark Paid', exact: true }).click();
    await page.getByLabel('Invoice deposit account').selectOption('invoice-deposit-checking');
    await page.getByRole('button', { name: 'Record payment', exact: true }).click();
    await expect.poll(async () => {
        const source = await data.get(targetGigPath);
        return [last, current, next].map(({ id }) =>
            source?.pendingInvoices.find((entry: { id: string }) => entry.id === id)?.status);
    }).toEqual(['pending', 'paid', 'pending']);
    await expect.poll(async () => (await data.get(paymentAccountPath))?.balance, { timeout: 30000 }).toBe(1100);
    const savedSource = await data.get(targetGigPath);
    const paymentId = savedSource.pendingInvoices.find((entry: { id: string }) => entry.id === current.id).transactionId;
    expect(paymentId).toEqual(expect.any(String));
    expect(paymentId).not.toBe('');
    const paymentPath = `transactions/${paymentId}`;
    expect(await data.get(paymentPath)).toMatchObject({
        id: paymentId, type: 'income', amount: 100, description: current.description,
        sourceId: targetGig.id, linkedInvoiceId: current.id, sourceAccountId: 'invoice-deposit-checking',
    });
    await expect(row.getByText('Paid', { exact: true })).toBeVisible();
    await expect(card.getByText(last.description, { exact: true })).toBeVisible();
    await expect(card.getByText(next.description, { exact: true })).toHaveCount(0);
    return { paymentPath, description: current.description };
}

test('R1 discloses two unpaid invoices across months for the selected source', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'delete-count-mixed');
    const data = await financeEmulator(page, request);
    const { paymentPath } = await payCurrentInvoice(page, data);
    const summary = await savedDocuments(data, [targetGigPath, otherGigPath, paymentPath, paymentAccountPath]);
    const message = await confirmDelete(page, await sourceDelete(page, targetGig.name),
        () => expectSaved(data, summary, 'while the confirmation is open'));
    await settleBrowserWrites(page);
    expect(message, 'mixed-source confirmation wording').toBe('Delete this income source? This also deletes 2 unpaid invoices.');
});

test('G1 source Cancel preserves invoices and OK preserves the paid transaction and deposit', async ({ page, request }) => {
    test.setTimeout(90000);
    await signUp(page, 'delete-count-income-guard');
    const data = await financeEmulator(page, request);
    const { paymentPath, description } = await payCurrentInvoice(page, data);
    const target = await savedDocuments(data, [targetGigPath]);
    const survivors = await savedDocuments(data, [otherGigPath, paymentPath, paymentAccountPath]);
    const summary = [...target, ...survivors];
    const whileOpen = () => expectSaved(data, summary, 'while the confirmation is open');
    const deleteButton = await sourceDelete(page, targetGig.name);
    await page.screenshot({ path: test.info().outputPath('income-delete-menu.png') });
    await confirmDelete(page, deleteButton, whileOpen);
    await settleBrowserWrites(page);
    await expectSaved(data, summary, 'after Cancel');
    await page.reload();
    await expect(manageSource(page, targetGig.name)).toBeVisible();
    await expectSaved(data, summary, 'after Cancel and reload');

    await confirmDelete(page, await sourceDelete(page, targetGig.name), whileOpen, true);
    await expect.poll(() => data.get(targetGigPath)).toBeNull();
    await page.reload();
    await expect(manageSource(page, otherGig.name)).toBeVisible();
    await expect(manageSource(page, targetGig.name)).toHaveCount(0);
    expect(await data.get(targetGigPath)).toBeNull();
    await expectSaved(data, survivors, 'after OK and reload');
    expect((await data.get(paymentAccountPath)).balance).toBe(1100);
    const incomeLog = page.getByRole('heading', { name: 'Income Log' }).locator('../..');
    const paymentRow = incomeLog.getByText(description, { exact: true }).locator('../..');
    await expect(paymentRow.getByText('+$100', { exact: true })).toBeVisible();
});

const zeroMessage = 'Delete this income source? No unpaid invoices will be deleted.';
const sourceCases = [
    { key: 'one-pending', label: 'one pending invoice', message: 'Delete this income source? This also deletes 1 unpaid invoice.' },
    { key: 'paid-only', label: 'one paid invoice', message: zeroMessage },
    { key: 'empty-list', label: 'an empty invoice list', message: zeroMessage },
    { key: 'missing-list', label: 'a missing invoice list', message: zeroMessage },
];

async function checkSourceDismissal(page: Page, data: FinanceEmulator, key: string) {
    const dueDate = await monthStart(page);
    const sources = [
        { ...gig('one-pending', 'One pending gig'), pendingInvoices: [invoice('single-pending-invoice', 'Single unpaid invoice', dueDate)] },
        { ...gig('paid-only', 'Paid only gig'), pendingInvoices: [invoice('single-paid-invoice', 'Previously paid invoice', dueDate, 'paid')] },
        { ...gig('empty-list', 'Empty list gig'), pendingInvoices: [] },
        gig('missing-list', 'Missing list gig'),
    ];
    for (const source of sources) await data.set(`incomeSources/${source.id}`, source);
    const source = sources.find(({ id }) => id === key)!;
    await page.goto('/#/income');
    const saved = await savedDocuments(data, [`incomeSources/${source.id}`]);
    expect(saved[0].document).toEqual(source);
    const message = await confirmDelete(page, await sourceDelete(page, source.name),
        () => expectSaved(data, saved, 'while the confirmation is open'));
    await settleBrowserWrites(page);
    await expectSaved(data, saved, 'after Cancel');
    await page.reload();
    await expect(manageSource(page, source.name)).toBeVisible();
    await expectSaved(data, saved, 'after Cancel and reload');
    return message;
}

for (const { key, label, message } of sourceCases) {
    test(`R2 discloses the invoice count for ${label}`, async ({ page, request }) => {
        await signUp(page, `delete-count-${key}`);
        const data = await financeEmulator(page, request);
        expect(await checkSourceDismissal(page, data, key), `${label} confirmation wording`).toBe(message);
    });

    test(`G4 source Cancel preserves ${label}`, async ({ page, request }) => {
        await signUp(page, `delete-guard-${key}`);
        const data = await financeEmulator(page, request);
        await checkSourceDismissal(page, data, key);
    });
}

const chosenChecking = { id: 'checking-linked', name: 'Delete count checking', type: 'checking', balance: 1000 };
const otherChecking = { id: 'checking-other', name: 'Unrelated checking', type: 'checking', balance: 450 };
const chosenCheckingPath = `accounts/${chosenChecking.id}`;
const otherCheckingPath = `accounts/${otherChecking.id}`;
const firstDebt = { id: 'a-linked-loan', name: 'First checking loan', linkedAccountId: chosenChecking.id };
const secondDebt = { id: 'b-linked-loan', name: 'Second checking loan', linkedAccountId: chosenChecking.id };
const otherDebt = { id: 'other-loan', name: 'Unrelated checking loan', linkedAccountId: otherChecking.id };
const firstDebtPath = `debts/${firstDebt.id}`;
const otherDebtPath = `debts/${otherDebt.id}`;
const expensePath = 'transactions/checking-delete-expense';

async function accountsFixture(page: Page, data: FinanceEmulator, matches: number) {
    await data.set(chosenCheckingPath, chosenChecking);
    await data.set(otherCheckingPath, otherChecking);
    const debts = [firstDebt, secondDebt].slice(0, matches).concat(otherDebt);
    for (const debt of debts) {
        await data.set(`debts/${debt.id}`, { ...debt, balance: 500, type: 'loan', rate: 0, minPayment: 25 });
    }
    const modal = await manageAccounts(page);
    for (const { name } of [chosenChecking, otherChecking, ...debts]) {
        await expect(modal.getByText(name, { exact: true })).toBeVisible();
    }
    return modal;
}

async function manageAccounts(page: Page) {
    await page.getByRole('button', { name: 'Manage Accounts', exact: true }).click();
    return page.getByRole('dialog', { name: 'Manage Accounts' });
}

function accountDelete(modal: Locator) {
    return modal.getByText(chosenChecking.name, { exact: true })
        .locator('../../..').getByTitle('Delete Account', { exact: true });
}

async function savedAccountExpense(page: Page, data: FinanceEmulator) {
    const expense = {
        id: 'checking-delete-expense', type: 'expense', amount: 200, category: 'Food',
        description: 'Saved expense for deleted checking', date: await monthStart(page), sourceAccountId: chosenChecking.id,
    };
    await data.set(expensePath, expense);
    await expect.poll(async () => (await data.get(chosenCheckingPath))?.balance, { timeout: 30000 }).toBe(800);
    expect(await data.get(expensePath)).toMatchObject(expense);
}

for (const { matches, label } of [{ matches: 1, label: 'one matching debt' }, { matches: 2, label: 'two matching debts' }]) {
    test(`R3 discloses one linked debt for ${label}`, async ({ page, request }) => {
        await signUp(page, `delete-count-debt-${matches}`);
        const data = await financeEmulator(page, request);
        const modal = await accountsFixture(page, data, matches);
        const paths = [chosenCheckingPath, otherCheckingPath, firstDebtPath, otherDebtPath];
        if (matches === 2) paths.push(`debts/${secondDebt.id}`);
        const saved = await savedDocuments(data, paths);
        const message = await confirmDelete(page, accountDelete(modal),
            () => expectSaved(data, saved, 'while the confirmation is open'));
        await settleBrowserWrites(page);
        expect(message, `${label} confirmation wording`).toBe('Are you sure you want to delete this account? This also deletes 1 linked debt.');
    });

    test(`G2 account Cancel preserves saved data and OK deletes the first match with ${label}`, async ({ page, request }) => {
        test.setTimeout(90000);
        await signUp(page, `delete-guard-debt-${matches}`);
        const data = await financeEmulator(page, request);
        let modal = await accountsFixture(page, data, matches);
        await savedAccountExpense(page, data);
        const survivorPaths = [otherCheckingPath, otherDebtPath, expensePath];
        if (matches === 2) survivorPaths.push(`debts/${secondDebt.id}`);
        const targets = await savedDocuments(data, [chosenCheckingPath, firstDebtPath]);
        const survivors = await savedDocuments(data, survivorPaths);
        const saved = [...targets, ...survivors];
        const whileOpen = () => expectSaved(data, saved, 'while the confirmation is open');
        await page.screenshot({ path: test.info().outputPath('manage-accounts.png') });
        await confirmDelete(page, accountDelete(modal), whileOpen);
        await settleBrowserWrites(page);
        await expectSaved(data, saved, 'after Cancel');
        await page.reload();
        modal = await manageAccounts(page);
        await expect(modal.getByText(firstDebt.name, { exact: true })).toBeVisible();
        await expectSaved(data, saved, 'after Cancel and reload');

        await confirmDelete(page, accountDelete(modal), whileOpen, true);
        await Promise.all([
            expect.poll(() => data.get(chosenCheckingPath)).toBeNull(),
            expect.poll(() => data.get(firstDebtPath)).toBeNull(),
        ]);
        await page.reload();
        modal = await manageAccounts(page);
        await expect(modal.getByText(otherChecking.name, { exact: true })).toBeVisible();
        expect(await data.get(chosenCheckingPath)).toBeNull();
        expect(await data.get(firstDebtPath)).toBeNull();
        await expectSaved(data, survivors, 'after OK and reload');
    });
}

test('G3 unlinked account uses the ordinary confirmation and leaves other records intact', async ({ page, request }) => {
    await signUp(page, 'delete-guard-unlinked');
    const data = await financeEmulator(page, request);
    let modal = await accountsFixture(page, data, 0);
    const target = await savedDocuments(data, [chosenCheckingPath]);
    const survivors = await savedDocuments(data, [otherCheckingPath, otherDebtPath]);
    const saved = [...target, ...survivors];
    const whileOpen = () => expectSaved(data, saved, 'while the confirmation is open');
    const message = await confirmDelete(page, accountDelete(modal), whileOpen);
    await settleBrowserWrites(page);
    expect(message).toBe('Are you sure you want to delete this account?');
    await expectSaved(data, saved, 'after Cancel');

    await confirmDelete(page, accountDelete(modal), whileOpen, true);
    await expect.poll(() => data.get(chosenCheckingPath)).toBeNull();
    await page.reload();
    modal = await manageAccounts(page);
    await expect(modal.getByText(otherChecking.name, { exact: true })).toBeVisible();
    expect(await data.get(chosenCheckingPath)).toBeNull();
    await expectSaved(data, survivors, 'after OK and reload');
});
