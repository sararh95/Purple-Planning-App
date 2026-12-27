import { test, expect, Page } from '@playwright/test';
import type { Account, Transaction } from '../src/types';
import { chargeContribution } from '../functions/src/transactionContributions';

const collections = ['transactions', 'goals', 'budgets', 'accounts', 'subscriptions', 'debts', 'incomeSources', 'sinkingFunds', 'loanAllocations', 'monthlyClosures', 'settings/preferences', 'bnpl_plans', 'deletedCards'];
// A typed balance asks the server if a payment is still being counted (BL-O448). Here never.
// This runs before each test, so a test that needs other server answers sets its own route, and that one wins.
test.beforeEach(async ({ page }) => {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const httpsCallable = () => async () => ({ data: { saved: 0, deleted: 0 } });' }));
});
async function openHarness(page: Page, mode = '') {
    // Replace only external boundaries. The provider, its effects, forms and
    // validation run unchanged in a real browser. No Firebase connection exists.
    await page.route('**/src/context/AuthContext.tsx', route => route.fulfill({ contentType: 'application/javascript', body: 'export { useAuth } from "/tests/fixtures/finance-harness-auth.tsx";' }));
    await page.route('**/src/config/firebase.ts', route => route.fulfill({ contentType: 'application/javascript', body: 'export const db = {}; export const functions = {};' }));
    await page.route('**/node_modules/.vite/deps/firebase_firestore.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export * from "/tests/fixtures/finance-firestore.ts";' }));
    await page.goto(`/tests/fixtures/finance-harness.html?mode=${mode}`);
    await page.waitForFunction(() => typeof (window as any).switchUser === 'function');
}
async function switchUser(page: Page, uid: string | null) {
    await page.evaluate(uid => (window as any).switchUser(uid), uid);
    await expect.poll(async () => (await state(page)).uid).toBe(uid);
    if (uid) await page.waitForFunction(uid => (window as any).firestoreHarness.subscriptions().some((s: any) => s.path === `users/${uid}/accounts`), uid);
}
async function deliver(page: Page, uid: string, name: string, data: any[] = [], stale = false) {
    await page.evaluate(args => (window as any).firestoreHarness.deliver(...args), [uid, name, data, stale]);
}
async function load(page: Page, uid: string, rows: Record<string, any[]> = {}, except: string[] = []) {
    for (const name of collections.filter(n => !except.includes(n))) await deliver(page, uid, name, rows[name] ?? []);
}
const state = async (page: Page) => JSON.parse(await page.getByTestId('finance').innerText());

test('Planning budget uses category refunds and monthly overrides rather than all spending', async ({ page }) => {
    await openHarness(page, 'planning'); await switchUser(page, 'alice');
    const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
    await load(page, 'alice', { budgets: [
        { id: 'global', category: 'Food', limit: 500, spent: 0 },
        { id: 'food', category: 'food', month, limit: 100, spent: 0 }
    ], transactions: [
        { id: 'expense', type: 'expense', category: 'Food', amount: 40, date: `${month}-01`, description: 'Food' },
        { id: 'refund', type: 'income', category: 'FOOD', amount: 10, date: `${month}-02`, description: 'Refund' },
        { id: 'other', type: 'expense', category: 'Other', amount: 20, date: `${month}-02`, description: 'Other' }
    ] });
    await expect(page.getByRole('heading', { name: '$30 / $100', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '$70', exact: true })).toBeVisible();
});

test('concurrent month closes earmark once without spending cash', async ({ page }) => {
    await openHarness(page, 'month-close'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Goal', targetAmount: 500, savedAmount: 100, type: 'short-term' }] });
    await page.getByRole('button', { name: 'Close month twice' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('[{"ok":true},{"ok":true}]');
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(150);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => /\/(transactions|accounts)\//.test(w.path)))).toEqual([]);
    await page.getByRole('button', { name: 'Reopen month', exact: true }).click();
    await expect(page.getByTestId('write-result')).toHaveText('{"ok":true}');
    await page.getByRole('button', { name: 'Close month twice' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('[{"ok":true},{"ok":true}]');
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(150);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/monthlyClosures/2026-09').status)).toBe('draft');
});

test('month close preserves legacy protection and refuses changing a closed successor allowance', async ({ page }) => {
    await openHarness(page, 'month-close'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Goal', targetAmount: 500, savedAmount: 100, type: 'short-term' }] });
    const closure = { id: '2026-09', isClosed: true, status: 'finalized', dateClosed: '2026-09-30', totalSpend: 0, totalLimit: 50, surplus: 50, selectedAction: 'sinking_fund', targetGoalId: 'goal' };
    await page.evaluate(value => (window as any).firestoreHarness.seed('users/alice/monthlyClosures/2026-09', value), closure);
    await page.evaluate(() => (window as any).monthCommands.reopen('2026-09'));
    expect(await page.evaluate(value => (window as any).monthCommands.close({ ...value, selectedAction: 'rollover' }, 'rollover'), closure)).toEqual({ ok: true });
    await page.evaluate(() => (window as any).monthCommands.reopen('2026-09'));
    expect(await page.evaluate(value => (window as any).monthCommands.close(value, 'goal'), closure)).toMatchObject({ ok: false });
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(100);
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/monthlyClosures/2026-10', { status: 'finalized' }));
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/monthlyClosures/2026-09', { status: 'draft' }));
    expect(await page.evaluate(value => (window as any).monthCommands.close({ ...value, selectedAction: 'debt' }, 'blocked'), closure)).toMatchObject({ ok: false });
});

test('a stale draft cannot reopen a closed month', async ({ page }) => {
    await openHarness(page, 'month-close'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/monthlyClosures/2026-09', { status: 'finalized', isClosed: true }));
    expect(await page.evaluate(() => (window as any).monthCommands.draft({ id: '2026-09', status: 'draft', isClosed: false }))).toBe(false);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/monthlyClosures/2026-09').status)).toBe('finalized');
});

test('manual budget income adds carry once despite a legacy rollover row', async ({ page }) => {
    await openHarness(page, 'budget'); await switchUser(page, 'alice');
    const now = new Date(); const month = now.toLocaleDateString('en-CA').slice(0, 7);
    const previous = new Date(now.getFullYear(), now.getMonth() - 1, 1).toLocaleDateString('en-CA').slice(0, 7);
    await load(page, 'alice', { monthlyClosures: [{ id: previous, effectsVersion: 1, carryAmount: 50 }], transactions: [{ id: 'legacy', date: `${month}-01`, type: 'income', amount: 50, category: 'Rollover Surplus', description: 'Surplus from prior month' }] });
    await page.getByRole('button', { name: 'Select Strategy', exact: true }).first().click();
    await page.getByPlaceholder('Enter amount').fill('1000');
    await expect(page.getByText('The estimated amount available to budget this month is', { exact: false })).toContainText('$1,050');
});

test('refused debt target stays editable and saves no derived calendar rows', async ({ page }) => {
    await openHarness(page, 'debt-forecast'); await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'loan', name: 'Target loan', type: 'loan', balance: 1000, minPayment: 50, rate: 5 }] });
    await page.waitForFunction(() => (window as any).firestoreHarness.subscriptions().filter((row: any) => row.path === 'users/alice/settings/preferences').length >= 2);
    await deliver(page, 'alice', 'settings/preferences', [{ id: 'preferences' }]);
    await page.getByRole('button', { name: 'Debt options for Target loan' }).click();
    await page.getByRole('button', { name: /Adjust Target/ }).click();
    await page.getByRole('spinbutton', { name: 'Monthly target', exact: true }).fill('100');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Save Target' }).click();
    await expect(page.getByRole('button', { name: 'Saving…', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toBeVisible();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('spinbutton', { name: 'Monthly target', exact: true })).toHaveValue('100');
    await page.getByRole('button', { name: 'Save Target' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/debts/loan'))).toMatchObject({ balance: 1000, targetPayment: 100 });
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/debts/loan').projectedInstallments)).toBeUndefined();
    await page.getByRole('button', { name: 'Snowball Smallest Balance', exact: true }).click();
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: /Save Plan/ }).click();
    await expect(page.getByRole('button', { name: 'Snowball Smallest Balance', exact: true })).toBeDisabled();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('button', { name: /Save Plan/ })).toBeEnabled();
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/settings/preferences')?.payoffPlan)).toBeUndefined();
    await page.getByRole('button', { name: /Save Plan/ }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/settings/preferences').payoffPlan?.strategy)).toBe('snowball');
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/settings/preferences').debtStrategy)).toBe('snowball');
});

test('goal contributions retain a refused form and add to the stored balance despite a delayed snapshot', async ({ page }) => {
    await openHarness(page, 'funds'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Synthetic goal', targetAmount: 500, savedAmount: 100, type: 'short-term' }] });
    await page.getByRole('button', { name: 'Contribute', exact: false }).click();
    await page.getByPlaceholder('0.00').fill('50');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Add Funds', exact: false }).click();
    await expect(page.getByRole('button', { name: /Add Funds|Saving/ }).last()).toBeDisabled();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/goalCommands/')).length)).toBe(1);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByPlaceholder('0.00')).toHaveValue('50');
    await page.getByRole('button', { name: 'Add Funds', exact: false }).click();
    await expect(page.getByPlaceholder('0.00')).toHaveCount(0);
    await page.getByRole('button', { name: 'Contribute', exact: false }).click();
    await page.getByPlaceholder('0.00').fill('25');
    await page.getByRole('button', { name: 'Add Funds', exact: false }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(175);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => /\/(transactions|accounts)\//.test(w.path)))).toEqual([]);
});

test('goal Add Funds opens a usable contribution form', async ({ page }) => {
    await openHarness(page, 'goals'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Synthetic goal', targetAmount: 500, savedAmount: 100, type: 'short-term' }] });
    await page.getByRole('button', { name: 'Add Funds', exact: false }).click();
    await expect(page.getByRole('dialog', { name: /Contribute/ })).toBeVisible();
});

test('goal command retry applies once and independent contributions both survive', async ({ page }) => {
    await openHarness(page, 'goal-commands'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Goal', targetAmount: 500, savedAmount: 100, type: 'short-term' }] });
    await page.getByRole('button', { name: 'Retry concurrent goal contributions' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('[{"ok":true},{"ok":true},{"ok":true}]');
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(175);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/goalCommands/')).length)).toBe(2);
});

test('goal editor retains local first-of-month date and permits removing its deadline', async ({ page }) => {
    await openHarness(page, 'fund-editor'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Goal', targetAmount: 500, savedAmount: 100, monthlyContribution: 40, deadline: '2027-01-01', type: 'short-term' }] });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.locator('input[type=date]')).toHaveValue('2027-01-01');
    await page.locator('input[type=date]').fill('');
    await page.getByRole('button', { name: 'Update Goal', exact: false }).click();
    await expect(page.locator('input[type=date]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').deadline ?? null)).toBeNull();
});

test('goal metadata edit does not overwrite a contribution made while the editor is open', async ({ page }) => {
    await openHarness(page, 'fund-editor'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Goal', targetAmount: 500, savedAmount: 100, monthlyContribution: 40, type: 'short-term' }] });
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.evaluate(() => { const h = (window as any).firestoreHarness; h.seed('users/alice/goals/goal', { ...h.record('users/alice/goals/goal'), savedAmount: 175, monthlyContribution: 65 }); });
    await page.getByPlaceholder('e.g. Dream Vacation').fill('Renamed goal');
    await page.getByRole('button', { name: 'Update Goal', exact: false }).click();
    await expect(page.locator('input[type=date]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(175);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').monthlyContribution)).toBe(65);
});

test('goal simulator commits monthly and one-time earmarks together and resets the next preview', async ({ page }) => {
    await openHarness(page, 'goals'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Goal', targetAmount: 500, savedAmount: 100, monthlyContribution: 40, type: 'short-term' }] });
    await page.getByText('\"What-If\" Simulator', { exact: true }).click();
    await page.locator('input[type=range]').fill('50');
    await page.getByPlaceholder('0', { exact: true }).fill('25');
    await page.getByRole('button', { name: /Commit to This Plan/ }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').savedAmount)).toBe(125);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/goal').monthlyContribution)).toBe(90);
    await page.getByText('\"What-If\" Simulator', { exact: true }).click();
    await expect(page.locator('input[type=range]')).toHaveValue('0');
    await expect(page.getByPlaceholder('0', { exact: true })).toHaveValue('0');
});

const invoiceSource = { id: 'gig', name: 'Synthetic gig', type: 'gig', frequency: 'variable', expectedMonthly: 100, receivedThisMonth: 0 };
const invoiceBill = { id: 'invoice', amount: 100, description: 'Synthetic invoice', dueDate: '2026-09-14' };
const storedInvoiceSource = (page: Page) => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/incomeSources/gig'));
const invoiceTransactionWrites = (page: Page) => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/transactions/')));

test('concurrent invoice commands create only one source-linked income row', async ({ page }) => {
    await openHarness(page, 'invoice'); await switchUser(page, 'alice');
    await load(page, 'alice', { incomeSources: [{ ...invoiceSource, pendingInvoices: [{ ...invoiceBill, status: 'pending' }] }] });
    await page.getByRole('button', { name: 'Retry invoice', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Invoice attempts complete' })).toBeVisible();
    const writes = await invoiceTransactionWrites(page);
    expect(new Set(writes.map((w: any) => w.path)).size).toBe(1);
    expect(writes).toHaveLength(1);
    const payment = await page.evaluate(path => (window as any).firestoreHarness.record(path), writes[0].path);
    expect(payment).toMatchObject({ type: 'income', amount: 100, sourceId: 'gig', linkedInvoiceId: 'invoice' });
    const expected = { ...invoiceBill, status: 'paid', paidAmount: 100, paidDate: payment.date, transactionId: payment.id };
    const savedInvoice = async () => (await storedInvoiceSource(page)).pendingInvoices.find((row: { id: string }) => row.id === invoiceBill.id);
    expect(await savedInvoice(), 'Record payment saves the deposit amount before the sibling is added').toEqual(expected);
    await page.getByRole('button', { name: 'Add another invoice' }).click();
    await expect.poll(async () => (await storedInvoiceSource(page)).pendingInvoices.length).toBe(2);
    expect(await savedInvoice(), 'adding a sibling preserves the saved amount received').toEqual(expected);
});

test('adding an invoice saves a pending bill and discards supplied payment fields', async ({ page }) => {
    await openHarness(page, 'invoice'); await switchUser(page, 'alice');
    const existing = { ...invoiceBill, status: 'paid', paidAmount: 90, paidDate: '2026-09-14', transactionId: 'existing-payment' };
    await load(page, 'alice', { incomeSources: [{ ...invoiceSource, pendingInvoices: [existing] }] });
    await page.getByRole('button', { name: 'Add invoice with supplied payment' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('true');
    const { pendingInvoices } = await storedInvoiceSource(page);
    expect(pendingInvoices.find((row: { id: string }) => row.id === 'supplied')).toEqual({
        id: 'supplied', description: 'Invoice with supplied payment', amount: 50, dueDate: '2026-09-15', status: 'pending',
    });
    expect(pendingInvoices.find((row: { id: string }) => row.id === existing.id)).toEqual(existing);
    expect(await invoiceTransactionWrites(page)).toEqual([]);
});

test('adding an invoice preserves a sibling paid by a numeric zero deposit', async ({ page }) => {
    await openHarness(page, 'invoice'); await switchUser(page, 'alice');
    const existing = { ...invoiceBill, status: 'paid', paidAmount: 0, paidDate: '2026-09-14', transactionId: 'zero-deposit' };
    await load(page, 'alice', { incomeSources: [{ ...invoiceSource, pendingInvoices: [existing] }] });
    await page.getByRole('button', { name: 'Add another invoice' }).click();
    await expect.poll(async () => (await storedInvoiceSource(page)).pendingInvoices.length).toBe(2);
    const { pendingInvoices } = await storedInvoiceSource(page);
    expect(pendingInvoices.find((row: { id: string }) => row.id !== existing.id)).toMatchObject({ amount: 50, status: 'pending' });
    expect(pendingInvoices.find((row: { id: string }) => row.id === existing.id)).toEqual(existing);
});

for (const amount of [70, 0]) {
    test('legacy invoice with a stored bill of $' + amount + ' survives adding and deleting a sibling', async ({ page }) => {
        await page.clock.setFixedTime(new Date('2026-09-14T12:00:00'));
        await openHarness(page, 'income'); await switchUser(page, 'alice');
        const legacy = { ...invoiceBill, amount, status: 'paid', paidDate: '2026-09-14', transactionId: 'legacy-deposit' };
        const deposit = { id: legacy.transactionId, type: 'income', amount: amount === 0 ? 0 : 100, date: legacy.paidDate,
            sourceId: invoiceSource.id, linkedInvoiceId: legacy.id, description: 'Legacy deposit', category: invoiceSource.name };
        await load(page, 'alice', { incomeSources: [{ ...invoiceSource, pendingInvoices: [legacy] }], transactions: [deposit] });
        const savedDeposit = () => page.evaluate(id => (window as any).firestoreHarness.record('users/alice/transactions/' + id), deposit.id);
        await page.getByRole('button', { name: 'Add Invoice', exact: true }).first().click();
        const modal = page.getByRole('dialog');
        await modal.getByPlaceholder('e.g. Website Redesign Project').fill('Legacy bill sibling');
        await modal.getByPlaceholder('0.00').fill('50');
        await modal.locator('input[type="date"]').fill(legacy.dueDate);
        await modal.getByRole('button', { name: 'Add Invoice', exact: true }).click();
        // Wait for either completed result so validation refusal fails on the saved data.
        const completion = page.getByText(/Amount must be positive|Invoice added/, { exact: false });
        await expect.poll(async () => (await completion.count()) > 0 || (await modal.count()) === 0).toBe(true);
        const added = await storedInvoiceSource(page);
        expect(added.pendingInvoices, 'the sibling saves with the existing legacy invoice').toHaveLength(2);
        expect(added.pendingInvoices.find((row: { id: string }) => row.id === legacy.id)).toEqual(legacy);
        expect(added.pendingInvoices.find((row: { id: string }) => row.id !== legacy.id)).toMatchObject({ description: 'Legacy bill sibling', amount: 50, status: 'pending' });
        expect(await savedDeposit()).toEqual(deposit);
        await deliver(page, 'alice', 'incomeSources', [added]);
        page.once('dialog', dialog => dialog.accept());
        await page.getByTitle('Delete Invoice').click();
        await expect.poll(async () => (await storedInvoiceSource(page)).pendingInvoices).toEqual([legacy]);
        expect(await savedDeposit()).toEqual(deposit);
    });
}

test('income refuses failed edits and retries a pending deposit without a second transaction identity', async ({ page }) => {
    await openHarness(page, 'income'); await switchUser(page, 'alice');
    await load(page, 'alice', { accounts: [{ id: 'cash', name: 'Deposit cash', type: 'checking', balance: 1000 }],
        incomeSources: [{ id: 'salary', name: 'Synthetic salary', type: 'salary', frequency: 'monthly', expectedMonthly: 100, receivedThisMonth: 0 }] });
    await page.getByRole('button', { name: 'Log Income', exact: true }).first().click();
    await page.getByPlaceholder('0.00').first().fill('100');
    await page.locator('select').filter({ hasText: 'No Account Linked' }).selectOption('account:cash');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: /Saving/ })).toBeDisabled();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true })).toBeEnabled();
    await expect(page.getByPlaceholder('0.00').first()).toHaveValue('100');
    await page.getByRole('dialog').getByRole('button', { name: 'Log Income', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/transactions/')));
    expect(writes).toHaveLength(2);
    expect(writes[0].path).toBe(writes[1].path);
    expect(writes[1].value.sourceAccountId).toBe('cash');
    await deliver(page, 'alice', 'transactions', [writes[1].value]);
    await page.getByText(writes[1].value.description, { exact: true }).locator('../..').getByRole('button').click();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByPlaceholder('0.00').first().fill('150');
    await deliver(page, 'alice', 'incomeSources', [{ id: 'salary', name: 'Synthetic salary', type: 'salary', frequency: 'monthly', expectedMonthly: 100, receivedThisMonth: 0, lastReceived: '2026-09-14' }]);
    await expect(page.getByPlaceholder('0.00').first()).toHaveValue('150');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
    await expect(page.getByPlaceholder('0.00').first()).toHaveValue('150');
    await expect(page.getByText('Income entry updated', { exact: true })).toHaveCount(0);
});

test('a refused pending delete cannot restore the previous user budget into the next account', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice');
    await load(page, 'alice', { budgets: [{ id: 'original', category: 'Alice budget', limit: 100, spent: 0 }] });
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Delete escaped budget' }).click();
    await switchUser(page, 'bob'); await load(page, 'bob');
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByText('Failed to save. Your change may not have been stored.')).toBeVisible();
    expect((await state(page)).budgets).toEqual([]);
});

test('refused budget delete preserves the confirmation and restores the budget', async ({ page }) => {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const httpsCallable = () => async () => ({ data: {} });' }));
    await openHarness(page, 'budget'); await switchUser(page, 'alice');
    const now = new Date(); const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    await load(page, 'alice', { budgets: [{ id: 'original', category: 'Original category', month, type: 'need', limit: 100, spent: 0 }],
        'settings/preferences': [{ budgetActive: true, budgetStrategy: '50-30-20', onboardingCompleted: true }] });
    await page.getByTitle('Delete Budget', { exact: true }).click();
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect((await state(page)).budgets[0].id).toBe('original');
    await expect(page.getByText('Budget deleted', { exact: true })).toHaveCount(0);
});

test('budget edit keeps its document and a refused save retains the editor', async ({ page }) => {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const httpsCallable = () => async () => ({ data: {} });' }));
    await openHarness(page, 'budget'); await switchUser(page, 'alice');
    const month = new Date().toISOString().slice(0, 7);
    await load(page, 'alice', { budgets: [{ id: 'original', category: 'Original category', month, type: 'need', limit: 100, spent: 0, dueDate: 5 }],
        'settings/preferences': [{ budgetActive: true, budgetStrategy: '50-30-20', onboardingCompleted: true }] });
    await page.getByTitle('Edit Budget', { exact: true }).click();
    await page.getByPlaceholder('0.00').fill('150');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Budget' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBe(1);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes[0].path)).toBe('users/alice/budgets/original');
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
    await expect(page.getByPlaceholder('e.g., Groceries, Rent, Entertainment')).toHaveValue('Original category');
    await page.locator('select').filter({ hasText: 'No reminder' }).selectOption('');
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Budget' })).toBeHidden();
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/budgets/original').dueDate)).toBeUndefined();
});

async function openExpenseEdit(page: Page) {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const httpsCallable = () => async () => ({ data: {} });' }));
    await openHarness(page, 'expense'); await switchUser(page, 'alice');
    await load(page, 'alice', { accounts: [{ id: 'a', name: 'Cash A', type: 'checking', balance: 900 }, { id: 'b', name: 'Cash B', type: 'checking', balance: 1000 }],
        transactions: [{ id: 'expense', type: 'expense', amount: 100, date: '2026-09-01', description: 'Synthetic expense', category: 'Food', sourceAccountId: 'a', linkedSubscriptionDate: '2026-09-01' }] });
}

test('expense edit loads the payer and persists both a changed payer and explicit unlink', async ({ page }) => {
    await openExpenseEdit(page);
    const payer = page.locator('select').filter({ has: page.locator('option[value="account:b"]') });
    await expect(payer).toHaveValue('account:a');
    await payer.selectOption('account:b');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/transactions/expense').sourceAccountId)).toBe('b');
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/transactions/expense').linkedSubscriptionDate)).toBe('2026-09-01');
    await payer.selectOption('');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/transactions/expense').sourceAccountId)).toBeUndefined();
});

test('a queued expense remains pending until confirmed, then a refused write keeps input editable', async ({ page }) => {
    await openExpenseEdit(page);
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Waiting for server confirmation. Your change is not confirmed yet.')).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBe(1);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('button', { name: 'Save Changes' })).toBeEnabled();
    await expect(page.getByText('Failed to save. Your change may not have been stored.')).toBeVisible();
});

test('invalid input returns a refusal instead of throwing from the Zod error handler', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.getByRole('button', { name: 'Save invalid expense' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('{"ok":false,"reason":"write-failed"}');
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

test('new slash and percent budget is encoded once', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.getByRole('button', { name: 'Save escaped budget' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('true');
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes);
    expect(writes.map((w: any) => w.path)).toEqual(['users/alice/budgets/food%2Fdining 10%25_2026-09']);
});

test('existing doubly encoded budget edits and deletes the same document without migration', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice');
    const storedId = 'Food%252FDining 10%2525_2026-09';
    await load(page, 'alice', { budgets: [{ __docId: storedId, id: 'Food%2FDining 10%25_2026-09', category: 'Food/Dining 10%', month: '2026-09', limit: 100, spent: 0 }] });
    await page.getByRole('button', { name: 'Save escaped budget' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('true');
    await page.getByRole('button', { name: 'Delete escaped budget' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('deleted');
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes);
    expect(writes.map((w: any) => [w.kind, w.path])).toEqual([['set', `users/alice/budgets/${storedId}`], ['delete', `users/alice/budgets/${storedId}`]]);
});

test('BNPL retry creates one money record and leaves installment state to the server', async ({ page }) => {
    await openHarness(page, 'payment');
    await switchUser(page, 'alice');
    await load(page, 'alice');
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/debts/provider/bnpl_plans/plan', {
        merchant: 'Synthetic purchase', remainingBalance: 100, status: 'active',
        installments: [{ id: 'installment', amount: 100, dueDate: '2026-09-13', status: 'pending' }]
    }));
    await page.getByRole('button', { name: 'Retry installment payment' }).click();
    await expect(page.getByRole('button', { name: 'Payment attempts complete' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/transactions/')).length)).toBeGreaterThan(0);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes);
    const payments = writes.filter((w: any) => w.path.includes('/transactions/'));
    expect(new Set(payments.map((w: any) => w.path)).size).toBe(1);
    expect(payments[0].value).toMatchObject({ amount: 100, type: 'expense', linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'installment' });
    expect(writes.filter((w: any) => w.path.includes('/bnpl_plans/'))).toEqual([]);
});

test('BNPL schedule edit derives remaining balance and retains original date metadata', async ({ page }) => {
    await openHarness(page, 'bnpl-edit'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/debts/provider/bnpl_plans/plan', {
        id: 'plan', userId: 'alice', merchant: 'Synthetic plan', totalAmount: 200, remainingBalance: 100,
        status: 'active', frequency: 'monthly', startDate: '2026-09-01', installments: [
            { id: 'paid', amount: 100, dueDate: '2026-09-01', status: 'paid', paidDate: '2026-09-01' },
            { id: 'pending', amount: 100, dueDate: '2026-09-20', originalDueDate: '2026-09-15', status: 'pending' }
        ]
    }));
    await page.getByRole('button', { name: 'Edit pending installment amount' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('done');
    const write = await page.evaluate(() => (window as any).firestoreHarness.writes.find((w: any) => w.path.endsWith('/bnpl_plans/plan')));
    expect(write.value).toMatchObject({ remainingBalance: 150, totalAmount: 250,
        installments: [{ id: 'paid', status: 'paid', amount: 100 }, { id: 'pending', amount: 150, originalDueDate: '2026-09-15' }] });
});

test('BNPL payment refusal retains its funding account and retry writes that account once', async ({ page }) => {
    await openHarness(page, 'legacy'); await switchUser(page, 'alice');
    await load(page, 'alice', { accounts: [{ id: 'cash', name: 'Checking', type: 'checking', balance: 990.25 }], debts: [{ id: 'provider', type: 'bnpl', name: 'Synthetic provider', balance: 100, rate: 0, minPayment: 100 }] });
    await expect(page.getByText('Synthetic provider', { exact: true })).toBeVisible();
    await page.evaluate(() => {
        const harness = (window as any).firestoreHarness;
        const plan = { id: 'plan', merchant: 'Synthetic purchase', totalAmount: 100, remainingBalance: 100, status: 'active',
            frequency: 'monthly', startDate: '2026-09-01', installments: [{ id: 'installment', amount: 100, dueDate: '2026-09-01', status: 'pending' }] };
        harness.seed('users/alice/debts/provider/bnpl_plans/plan', plan);
        harness.deliver('alice', 'debts/provider/bnpl_plans', [plan]);
    });
    await page.getByText('Synthetic purchase', { exact: true }).click();
    await page.getByRole('button', { name: 'Pay', exact: true }).first().click();
    await expect(page.getByRole('button', { name: 'Confirm', exact: true })).toBeDisabled();
    await page.getByLabel('Pay from account').selectOption('cash');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBeGreaterThan(0);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toBeVisible();
    await expect(page.getByText(/Payment of \$100.00 recorded/)).toHaveCount(0);
    await expect(page.getByLabel('Pay from account')).toHaveValue('cash');
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Record Payment' })).toHaveCount(0);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/transactions/')));
    expect(new Set(writes.map((w: any) => w.path)).size).toBe(1);
    expect(writes.at(-1).value).toMatchObject({ sourceAccountId: 'cash', amount: 100, linkedInstallmentId: 'installment' });
});

test('editing a BNPL provider preserves its identity and balance', async ({ page }) => {
    await openHarness(page, 'debt-editor'); await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'provider', type: 'bnpl', name: 'Synthetic provider', balance: 200, rate: 0, minPayment: 100, creditLimit: 1000 }] });
    await page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay').fill('Renamed provider');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect(page.getByRole('dialog').locator('button[type="submit"]')).toBeDisabled();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBeGreaterThan(0);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByPlaceholder('e.g., Affirm, Klarna, Afterpay')).toHaveValue('Renamed provider');
    await expect(page.getByRole('dialog').locator('button[type="submit"]')).toBeEnabled();
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBe(2);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes);
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ kind: 'update', path: 'users/alice/debts/provider', value: { name: 'Renamed provider' } });
    expect(writes[0].value).not.toHaveProperty('balance');
});

test('generic debt payment routes a BNPL installment to its stable command', async ({ page }) => {
    await openHarness(page, 'expense'); await switchUser(page, 'alice');
    const plan = { id: 'plan', debtId: 'provider', userId: 'alice', merchant: 'Synthetic purchase', totalAmount: 100, remainingBalance: 100,
        status: 'active', frequency: 'monthly', startDate: '2026-09-01', installments: [{ id: 'installment', amount: 100, dueDate: '2026-09-01', status: 'pending' }] };
    await load(page, 'alice', { debts: [{ id: 'provider', type: 'bnpl', name: 'Synthetic provider', balance: 100, rate: 0, minPayment: 100 }], bnpl_plans: [plan] });
    await page.evaluate(plan => (window as any).firestoreHarness.seed('users/alice/debts/provider/bnpl_plans/plan', plan), plan);
    await page.getByRole('button', { name: 'Debt', exact: true }).click();
    await page.getByRole('button', { name: /Synthetic provider/ }).click();
    await page.getByLabel('BNPL installment').selectOption('plan/installment');
    await page.getByRole('dialog').locator('button[type="submit"]').click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBeGreaterThan(0);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes);
    expect(writes[0].path).toMatch(/\/transactions\/bnpl_/);
    expect(writes[0].value).toMatchObject({ amount: 100, linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'installment' });
});

test('a refunded plan payment cannot be deleted before undoing its refund', async ({ page }) => {
    await openHarness(page, 'refund-protection'); await switchUser(page, 'alice');
    await load(page, 'alice', { transactions: [{ id: 'payment', type: 'expense', amount: 100, date: '2026-09-01', description: 'Original payment', category: 'Debt', linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'first' }] });
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/debts/provider/bnpl_plans/plan', { status: 'refunded' }));
    await page.getByRole('button', { name: 'Delete refunded payment' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('false');
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

test('switching UID clears all finance state before delayed snapshots; stale callbacks cannot migrate A data into B', async ({ page }) => {
    await openHarness(page);
    await switchUser(page, 'alice');
    await load(page, 'alice', {
        accounts: [{ id: 'alice-account', name: 'Alice private', type: 'checking', balance: 100 }],
        goals: [{ id: 'fund', name: 'Emergency', targetAmount: 500, savedAmount: 0 }],
        sinkingFunds: [{ id: 'fund', name: 'Emergency', targetAmount: 500, savedAmount: 25 }],
        'settings/preferences': [{ budgetActive: true, budgetStrategy: 'zero-based', onboardingCompleted: true }],
        bnpl_plans: [{ id: 'alice-plan', debtId: 'provider', status: 'active', installments: [], remainingBalance: 100 }]
    });
    await expect.poll(async () => (await state(page)).loading).toBe(false);
    await switchUser(page, 'bob');
    const pending = await state(page);
    expect(pending.loading).toBe(true);
    for (const key of ['accounts', 'goals', 'debts', 'budgets', 'transactions', 'subscriptions', 'incomeSources', 'sinkingFunds', 'loanAllocations', 'monthlyClosures', 'plans', 'recurring']) expect(pending[key]).toEqual([]);
    expect(pending.budgetActive).toBe(false);
    expect(pending.budgetStrategy).toBe('');
    expect(pending.onboardingCompleted).toBe(false);
    await deliver(page, 'alice', 'accounts', [{ id: 'stale', name: 'Alice late', balance: 999 }], true);
    await load(page, 'bob', {}, ['bnpl_plans']);
    expect((await state(page)).loading).toBe(true);
    expect((await state(page)).accounts).toEqual([]);
    await deliver(page, 'bob', 'bnpl_plans');
    await expect.poll(async () => (await state(page)).loading).toBe(false);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.startsWith('users/bob/')))).toEqual([]);
    await switchUser(page, null);
    expect((await state(page)).accounts).toEqual([]);
    expect((await state(page)).plans).toEqual([]);
});

test('read failure does not unlock migrations with incomplete state', async ({ page }) => {
    await openHarness(page);
    await switchUser(page, 'alice');
    await load(page, 'alice', {}, ['goals']);
    await deliver(page, 'alice', 'sinkingFunds', [{ id: 'fund', name: 'Emergency', targetAmount: 500, savedAmount: 25 }]);
    await page.evaluate(() => (window as any).firestoreHarness.fail('alice', 'goals'));
    expect((await state(page)).loading).toBe(true);
    expect((await state(page)).syncError).toBeTruthy();
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

const refuse = (page: Page, name: string) => page.evaluate(name =>
    (window as any).firestoreHarness.fail('alice', name, 'permission-denied'), name);
const openReads = (page: Page): Promise<string[]> => page.evaluate(() =>
    (window as any).firestoreHarness.subscriptions().map((target: any) => target.path).sort());

test('refused reads open again and then show the finances', async ({ page }) => {
    await openHarness(page);
    await switchUser(page, 'alice');
    const reads = await openReads(page);
    await deliver(page, 'alice', 'accounts', [{ id: 'checking', name: 'Checking', type: 'checking', balance: 437 }]);
    await refuse(page, 'goals');
    await refuse(page, 'budgets');
    expect(await state(page)).toMatchObject({ loading: true, syncError: null });
    expect(await openReads(page)).not.toContain('users/alice/goals');

    // Every read opens again, once each.
    await expect.poll(() => openReads(page)).toEqual(reads);
    await load(page, 'alice', { accounts: [{ id: 'checking', name: 'Checking', type: 'checking', balance: 437 }] });
    await expect.poll(async () => (await state(page)).loading).toBe(false);
    expect((await state(page)).syncError).toBeNull();
    expect((await state(page)).accounts).toMatchObject([{ id: 'checking', balance: 437 }]);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

test('reads that stay refused show the error after three more tries', async ({ page }) => {
    await openHarness(page);
    await switchUser(page, 'alice');
    for (let retry = 1; retry <= 3; retry++) {
        await load(page, 'alice', {}, ['goals']);
        await refuse(page, 'goals');
        expect(await state(page)).toMatchObject({ loading: true, syncError: null });
        await expect.poll(() => openReads(page)).toContain('users/alice/goals');
    }
    await load(page, 'alice', {}, ['goals']);
    await refuse(page, 'goals');
    await expect.poll(async () => (await state(page)).syncError).toBeTruthy();
    expect((await state(page)).loading).toBe(true);
    // Longer than the longest wait: nothing opens the reads again.
    await page.waitForTimeout(4000);
    expect(await openReads(page)).not.toContain('users/alice/goals');
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

for (const sample of [
    { type: 'checking', balance: -100, display: '-$100' }, { type: 'checking', balance: -100.25, display: '-$100.25' },
    { type: 'savings', balance: -20.75, display: '-$20.75' }, { type: 'savings', balance: 125.50, display: '$125.5' },
    { type: 'credit_card', balance: -200.25, display: undefined }
]) {
    test(`renaming ${sample.type} preserves balance ${sample.balance}`, async ({ page }) => {
        await openHarness(page, 'account');
        await switchUser(page, 'alice');
        await load(page, 'alice', { accounts: [{ id: 'account', name: 'Original', ...sample }] });
        await page.getByPlaceholder('e.g. Chase Sapphire, Klarna').fill('Renamed');
        await page.getByRole('button', { name: 'Update Account' }).click();
        await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/accounts/account')?.name)).toBe('Renamed');
        expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/accounts/account').balance)).toBe(sample.balance);
        if (sample.display) await expect(page.getByText(sample.display, { exact: true })).toBeVisible();
    });
}

test('legacy migration is unavailable and cannot clear original plans', async ({ page }) => {
    await openHarness(page, 'legacy');
    await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'legacy', type: 'bnpl', name: 'Legacy provider', balance: 100, rate: 0, minPayment: 0,
        bnplPlans: [{ id: 'plan', merchant: 'Legacy purchase', totalAmount: 100, remainingBalance: 100, status: 'active', installments: [] }] }] });
    const optimize = page.getByTitle('Optimize Data Structure (Migration)');
    if (await optimize.count()) await optimize.click();
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
    await expect(page.getByText('Legacy migration is paused. Your original plans are kept.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Optimize|Migrate/i })).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

test('cached finances remain readable but automatic migration waits for all server reads', async ({ page }) => {
    await openHarness(page);
    await switchUser(page, 'alice');
    for (const name of collections) {
        const data = name === 'sinkingFunds' ? [{ id: 'fund', name: 'Emergency', targetAmount: 500, savedAmount: 25 }] : [];
        await page.evaluate(args => (window as any).firestoreHarness.deliver(...args), ['alice', name, data, false, true]);
    }
    await expect.poll(async () => (await state(page)).loading).toBe(false);
    expect((await state(page)).sinkingFunds).toHaveLength(1);
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
    await load(page, 'alice', { sinkingFunds: [{ id: 'fund', name: 'Emergency', targetAmount: 500, savedAmount: 25 }] });
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/goals/fund')?.savedAmount)).toBe(25);
});

test('repair cards retain inspection and cannot invoke Apply', async ({ page }) => {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: `
        window.maintenanceCalls = [];
        export const httpsCallable = (_, name) => async (request) => {
            window.maintenanceCalls.push({ name, request });
            return { data: name === 'reconcileLoanAllocations'
                ? { applied: false, totalUnderstated: 100, alreadyRepairedCount: 0, debts: [{ debtId: 'loan', name: 'Loan sample', currentBalance: 500, understatedBy: 100, transactionCount: 1 }] }
                : { applied: false, pairs: [{ accountId: 'mirror', debtId: 'card', name: 'Mirror sample', debtBalance: 500, accountBalance: 500, drift: 0, transactionIds: [] }], orphanedDebtIds: [], totalTransactions: 0, hasDrift: false, accountsRetired: 0, alreadyRetiredCount: 0 } };
        };` }));
    await openHarness(page, 'maintenance');
    await expect(page.getByText('Loan sample')).toBeVisible();
    await expect(page.getByText('Mirror sample')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Loan repair paused' })).toBeDisabled();
    const mirrorCard = page.getByRole('heading', { name: 'Some cards are saved twice', exact: true }).locator('..');
    await expect(mirrorCard.getByText('You do not need to do anything.')).toBeVisible();
    await expect(mirrorCard.getByRole('button')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).maintenanceCalls.some((call: any) => call.request.apply !== false))).toBe(false);
});


test('concurrent reschedules preserve both current installment dates', async ({ page }) => {
    await openHarness(page, 'bnpl-reschedule'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/debts/provider/bnpl_plans/plan', {
        status: 'active', installments: [{ id: 'one', amount: 100, dueDate: '2026-09-01', status: 'pending' }, { id: 'two', amount: 100, dueDate: '2026-09-15', status: 'pending' }]
    }));
    await page.getByRole('button', { name: 'Move both dates', exact: true }).click();
    await expect(page.getByTestId('write-result')).toHaveText('done');
    const plan = await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/debts/provider/bnpl_plans/plan'));
    expect(plan.installments.map((row: any) => row.dueDate)).toEqual(['2026-10-01', '2026-11-01']);
    expect(plan.installments.map((row: any) => row.originalDueDate)).toEqual(['2026-09-01', '2026-09-15']);
});

test('rescheduling rejects calendar dates that do not exist before writing', async ({ page }) => {
    await openHarness(page, 'bnpl-reschedule'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.evaluate(() => (window as any).firestoreHarness.seed('users/alice/debts/provider/bnpl_plans/plan', {
        status: 'active', installments: [{ id: 'one', amount: 100, dueDate: '2026-09-01', status: 'pending' }]
    }));
    await page.getByRole('button', { name: 'Move to invalid date', exact: true }).click();
    await expect(page.getByTestId('write-result')).toHaveText('invalid done');
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toHaveLength(0);
});

test('refused reschedule retains the chosen date and dialog for retry', async ({ page }) => {
    await openHarness(page, 'legacy'); await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'provider', type: 'bnpl', name: 'Synthetic provider', balance: 100, rate: 0, minPayment: 100 }] });
    await expect(page.getByText('Synthetic provider', { exact: true })).toBeVisible();
    await page.evaluate(() => {
        const harness = (window as any).firestoreHarness;
        const plan = { id: 'plan', merchant: 'Synthetic purchase', totalAmount: 100, remainingBalance: 100, status: 'active', frequency: 'monthly', startDate: '2026-09-01', installments: [{ id: 'one', amount: 100, dueDate: '2026-09-01', status: 'pending' }] };
        harness.seed('users/alice/debts/provider/bnpl_plans/plan', plan);
        harness.deliver('alice', 'debts/provider/bnpl_plans', [plan]);
    });
    await page.getByText('Synthetic purchase', { exact: true }).click();
    await page.getByTitle('Installment options', { exact: true }).click();
    await page.getByRole('button', { name: 'Reschedule', exact: true }).click();
    await page.locator('input[type=date]').fill('2026-10-01');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Move Date', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.length)).toBe(1);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('heading', { name: 'Reschedule Installment' })).toBeVisible();
    await expect(page.locator('input[type=date]')).toHaveValue('2026-10-01');
    await page.getByRole('button', { name: 'Move Date', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Reschedule Installment' })).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/debts/provider/bnpl_plans/plan').installments[0].dueDate)).toBe('2026-10-01');
});

test('refund protection reads the stored payment when its client snapshot is delayed', async ({ page }) => {
    await openHarness(page, 'refund-protection'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.evaluate(() => {
        const harness = (window as any).firestoreHarness;
        harness.seed('users/alice/transactions/payment', { id: 'payment', type: 'expense', amount: 100, date: '2026-09-01', description: 'Original payment', category: 'Debt', linkedDebtId: 'provider', linkedPlanId: 'plan', linkedInstallmentId: 'first' });
        harness.seed('users/alice/debts/provider/bnpl_plans/plan', { status: 'refunded' });
    });
    await page.getByRole('button', { name: 'Delete refunded payment' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('false');
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});

test('plan history keeps cancellation distinct from payment and can undo a zero-money refund', async ({ page }) => {
    await openHarness(page, 'legacy'); await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'provider', type: 'bnpl', name: 'Synthetic provider', balance: 0, rate: 0, minPayment: 0 }] });
    await expect(page.getByText('Synthetic provider', { exact: true })).toBeVisible();
    await page.evaluate(() => {
        const harness = (window as any).firestoreHarness;
        const plan = { id: 'plan', merchant: 'Cancelled purchase', totalAmount: 100, remainingBalance: 0, refundRemainingBalance: 100, status: 'refunded', refundTransactionId: 'refund', refundPendingInstallmentIds: ['one'], installments: [{ id: 'one', amount: 100, dueDate: '2026-09-01', status: 'cancelled' }] };
        harness.seed('users/alice/debts/provider/bnpl_plans/plan', plan);
        harness.seed('users/alice/transactions/refund', { id: 'refund', type: 'transfer', amount: 0, date: '2026-09-01', isPlanRefund: true, linkedDebtId: 'provider', linkedPlanId: 'plan' });
        harness.deliver('alice', 'debts/provider/bnpl_plans', [plan]);
    });
    await page.getByRole('button', { name: 'Plan history (1)', exact: true }).click();
    await expect(page.getByText('Refunded', { exact: true })).toBeVisible();
    await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
    await expect(page.getByText('Paid', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Undo refund', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.record('users/alice/debts/provider/bnpl_plans/plan').remainingBalance)).toBe(100);
    expect(await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/transactions/refund'))).toBeUndefined();
});

test('account summary names a card credit explicitly', async ({ page }) => {
    await openHarness(page, 'account-list'); await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'card', type: 'credit_card', name: 'Credit card', balance: -50, rate: 0, minPayment: 100 }] });
    await expect(page.getByText('$50 credit', { exact: true })).toBeVisible();
});

test('a zero-APR edited schedule does not call extra scheduled cost interest', async ({ page }) => {
    await openHarness(page, 'legacy'); await switchUser(page, 'alice');
    await load(page, 'alice', { debts: [{ id: 'provider', type: 'bnpl', name: 'Synthetic provider', balance: 130, rate: 0, minPayment: 130 }] });
    await expect(page.getByText('Synthetic provider', { exact: true })).toBeVisible();
    await page.evaluate(() => (window as any).firestoreHarness.deliver('alice', 'debts/provider/bnpl_plans', [{
        id: 'plan', merchant: 'Edited purchase', totalAmount: 230, principalAmount: 200, apr: 0, remainingBalance: 130, status: 'active',
        installments: [{ id: 'one', amount: 100, dueDate: '2026-09-01', status: 'paid' }, { id: 'two', amount: 130, dueDate: '2026-09-15', status: 'pending' }]
    }]));
    await expect(page.getByText('+$30.00 above purchase price', { exact: true })).toBeVisible();
    await expect(page.getByText('+$30.00 interest', { exact: true })).toHaveCount(0);
});

test('available cash is not reserved again for a paid debt and empty budgets stay empty', async ({ page }) => {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const httpsCallable = () => async () => ({ data: {} });' }));
    await openHarness(page, 'available'); await switchUser(page, 'alice');
    const date = new Date().toLocaleDateString('en-CA');
    await load(page, 'alice', {
        accounts: [{ id: 'cash', name: 'Cash', type: 'checking', balance: 1000.25 }],
        debts: [{ id: 'loan', name: 'Paid monthly loan', type: 'loan', balance: 350, minPayment: 150, rate: 0 }],
        transactions: [{ id: 'payment', description: 'Loan payment', linkedDebtId: 'loan', amount: 175, category: 'Debt', type: 'expense', date }]
    });
    expect((await state(page)).safeToSpend).toBe(1000.25);
    await expect(page.getByTestId('available-widget').getByText('$1,000.25', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('No budget set', { exact: true })).toBeVisible();
});


for (const action of ['Cancel', 'Pause']) test(`subscription ${action.toLowerCase()} keeps its in-app confirmation after a refused write`, async ({ page }) => {
    await openHarness(page, 'subscriptions'); await switchUser(page, 'alice');
    await load(page, 'alice', { subscriptions: [{ id: 'stream', name: 'Streamly', cost: 50, category: 'Entertainment', frequency: 'Monthly', renewalDate: '2026-09-22', usage: 'Medium' }] });
    await page.getByRole('button', { name: action, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: `${action} subscription?` });
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await dialog.getByRole('button', { name: `${action} subscription`, exact: true }).click();
    await expect(dialog.getByRole('button', { name: 'Waiting for confirmation…' })).toBeDisabled();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path === 'users/alice/subscriptions/stream').length)).toBe(1);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(dialog.getByRole('button', { name: `${action} subscription`, exact: true })).toBeEnabled();
    expect((await state(page)).subscriptions[0].endDate).toBeUndefined();
    await expect(page.locator('div.text-4xl').first()).toHaveText('$50.00');
    await expect(page.getByText(/cancelled — no longer counted/)).toHaveCount(0);
});


test('budget income refusal keeps the wizard and amount editable', async ({ page }) => {
    await page.route('**/node_modules/.vite/deps/firebase_functions.js*', route => route.fulfill({ contentType: 'application/javascript', body: 'export const httpsCallable = () => async () => ({ data: {} });' }));
    await openHarness(page, 'budget'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.getByRole('heading', { name: 'The Envelope System' }).click();
    await page.getByPlaceholder('Enter amount').fill('2000');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: /Continue to Expenses/ }).click();
    await expect(page.getByRole('button', { name: /Continue to Expenses/ })).toBeDisabled();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByRole('button', { name: /Continue to Expenses/ })).toBeEnabled();
    await expect(page.getByPlaceholder('Enter amount')).toHaveValue('2000');
    await expect(page.getByText('Step 2 of 4')).toBeVisible();
});

test('expense budget choices use current transaction spending and monthly category overrides', async ({ page }) => {
    await openHarness(page, 'expense'); await switchUser(page, 'alice');
    const month = new Date().toLocaleDateString('en-CA').slice(0, 7);
    await load(page, 'alice', { budgets: [
        { id: 'global', category: 'Food', limit: 500, spent: 0 },
        { id: 'food', category: 'food', month, limit: 100, spent: 0 }
    ], transactions: [{ id: 'expense', type: 'expense', category: 'Food', amount: 40, date: `${month}-01`, description: 'Food' }] });
    await expect(page.getByText('$60 left', { exact: true })).toBeVisible();
    await expect(page.getByText('$500 left', { exact: true })).toHaveCount(0);
});


test('concurrent case and spacing variants share a new budget document', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.getByRole('button', { name: 'Save normalized budgets concurrently' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('[true,true]');
    const paths = await page.evaluate(() => (window as any).firestoreHarness.writes.map((w: any) => w.path));
    expect(paths).toEqual(['users/alice/budgets/food%2Fdining 10%25_2026-09', 'users/alice/budgets/food%2Fdining 10%25_2026-09']);
});

test('case variant saves keep an existing physical budget ID', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice');
    await load(page, 'alice', { budgets: [{ id: 'legacy-physical', category: 'FOOD/DINING 10%', month: '2026-09', limit: 100, spent: 0 }] });
    await page.getByRole('button', { name: 'Save normalized budgets concurrently' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('[true,true]');
    const paths = await page.evaluate(() => (window as any).firestoreHarness.writes.map((w: any) => w.path));
    expect(paths).toEqual(['users/alice/budgets/legacy-physical', 'users/alice/budgets/legacy-physical']);
});


test('renaming onto an existing normalized monthly category is refused', async ({ page }) => {
    await openHarness(page, 'save'); await switchUser(page, 'alice');
    await load(page, 'alice', { budgets: [
        { id: 'food', category: 'Food', month: '2026-09', limit: 100, spent: 0 },
        { id: 'rent', category: 'Rent', month: '2026-09', limit: 500, spent: 0 }
    ] });
    await page.getByRole('button', { name: 'Rename to existing category' }).click();
    await expect(page.getByTestId('write-result')).toHaveText('false');
    expect(await page.evaluate(() => (window as any).firestoreHarness.writes)).toEqual([]);
});


for (const mode of ['planning', 'goals', 'fund-editor']) test(`${mode} separates deadline requirement from chosen monthly plan`, async ({ page }) => {
    await openHarness(page, mode); await switchUser(page, 'alice');
    const deadline = await page.evaluate(() => { const now = new Date(); return new Date(now.getFullYear(), now.getMonth() + 6, Math.min(now.getDate(), 28)).toLocaleDateString('en-CA'); });
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Deadline goal', targetAmount: 600, savedAmount: 0, monthlyContribution: 0, deadline, type: 'short-term' }] });
    await expect(page.getByText('Chosen monthly plan: $0.00/mo', { exact: true })).toBeVisible();
    await expect(page.getByText(/Needed by deadline: \$[0-9.]+\/mo/)).toBeVisible();
    await expect(page.getByText('No monthly plan; no completion estimate.', { exact: true })).toBeVisible();
    await expect(page.getByText('No sinking funds yet. Create one to save for irregular expenses!', { exact: true })).toHaveCount(0);
});


test('goal balance badge shows funded progress rather than promised monthly growth', async ({ page }) => {
    await openHarness(page, 'goals'); await switchUser(page, 'alice');
    await load(page, 'alice', { goals: [{ id: 'goal', name: 'Planned only', targetAmount: 600, savedAmount: 0, monthlyContribution: 80, type: 'short-term' }] });
    await expect(page.getByText('0% funded', { exact: true })).toBeVisible();
    await expect(page.getByText('+8000.0% /mo', { exact: true })).toHaveCount(0);
});


test('subscription creation keeps its draft and identity when a save is refused', async ({ page }) => {
    await openHarness(page, 'subscriptions'); await switchUser(page, 'alice'); await load(page, 'alice');
    await page.getByRole('button', { name: 'New Subscription' }).first().click();
    await page.getByPlaceholder('e.g. Netflix, Spotify').fill('Retry subscription');
    await page.getByPlaceholder('0.00').first().fill('10');
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await page.getByRole('button', { name: 'Add Subscription', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/subscriptions/')).length)).toBe(1);
    await expect(page.getByRole('button', { name: 'Add Subscription', exact: true })).toBeDisabled();
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(page.getByPlaceholder('e.g. Netflix, Spotify')).toHaveValue('Retry subscription');
    await page.getByRole('button', { name: 'Add Subscription', exact: true }).click();
    await expect(page.getByPlaceholder('e.g. Netflix, Spotify')).toHaveCount(0);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/subscriptions/')));
    expect(writes).toHaveLength(2); expect(writes[1].path).toBe(writes[0].path);
    expect(writes[1].value.startDate).toBe(writes[1].value.renewalDate);
});


test('global budget import waits for confirmation and retains selection on refusal', async ({ page }) => {
    await openHarness(page, 'budget'); await switchUser(page, 'alice');
    await load(page, 'alice', { budgets: [{ id: 'global', category: 'Legacy food', limit: 50, spent: 0, type: 'need' }], 'settings/preferences': [{ budgetActive: true, budgetStrategy: 'envelope' }] });
    await page.getByRole('button', { name: 'download Import', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import Categories' });
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    await dialog.getByRole('button', { name: /Import 1 Categories/ }).click();
    await expect(dialog).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/budgets/')).length)).toBe(1);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(dialog.getByRole('button', { name: /Import 1 Categories/ })).toBeEnabled();
    await expect(page.getByText(/Imported 1 global categories/)).toHaveCount(0);
    await dialog.getByRole('button', { name: /Import 1 Categories/ }).click();
    await expect(dialog).toHaveCount(0);
});


test('subscription readers agree on a renamed partial bill and independent same-name bill', async ({ page }) => {
    await openHarness(page, 'subscription-status'); await switchUser(page, 'alice');
    const today = new Date().toLocaleDateString('en-CA');
    const sub = { id: 'one', name: 'Renamed', cost: 20, category: 'Entertainment', usage: 'Medium', renewalDate: today, startDate: today, frequency: 'Monthly' };
    const transactions = [{ id: 'partial', description: 'Old name', category: 'Entertainment', type: 'expense', amount: 8, date: today, linkedSubscriptionId: 'one', linkedSubscriptionDate: today }];
    await load(page, 'alice', { subscriptions: [sub, { ...sub, id: 'two' }], transactions });
    const read = async () => JSON.parse(await page.getByTestId('subscription-status').innerText());
    let result = await read();
    expect(result.stats).toMatchObject({ totalExpected: 40, totalPaid: 8, remaining: 32 });
    expect(result.cash).toBe(-32);
    expect(result.events.filter((e: any) => e.eventType === 'subscription').map((e: any) => [e.amount, e.isPaid])).toEqual([[12, false], [20, false]]);
    expect(result.upcoming.filter((e: any) => e.projectedDate === today).map((e: any) => e.cost)).toEqual([12, 20]);
    await deliver(page, 'alice', 'transactions', [...transactions, { ...transactions[0], id: 'remainder', amount: 12 }]);
    result = await read();
    expect(result.stats).toMatchObject({ totalPaid: 20, remaining: 20 });
    expect(result.cash).toBe(-20);
    expect(result.upcoming.filter((e: any) => e.projectedDate === today).map((e: any) => e.cost)).toEqual([20]);
});

test('subscription expense saves the selected stable identity without moving the schedule', async ({ page }) => {
    await openHarness(page, 'subscription-expense'); await switchUser(page, 'alice');
    const today = new Date().toLocaleDateString('en-CA');
    await load(page, 'alice', { subscriptions: [{ id: 'stream', name: 'Streamly', cost: 20, category: 'Entertainment', usage: 'Medium', renewalDate: today, startDate: today, frequency: 'Monthly' }] });
    await page.getByRole('button', { name: /Streamly/ }).click();
    await page.getByPlaceholder('0.00').first().fill('8');
    await page.getByLabel('Bill occurrence').selectOption(today);
    await page.getByRole('button', { name: 'Add Expense', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/transactions/')).length)).toBe(1);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes);
    expect(writes.find((w: any) => w.path.includes('/transactions/')).value).toMatchObject({ linkedSubscriptionId: 'stream', linkedSubscriptionDate: today, amount: 8 });
    expect(writes.filter((w: any) => w.path.includes('/subscriptions/'))).toHaveLength(0);
});


test('copy last month waits and does not claim success after refusal', async ({ page }) => {
    await openHarness(page, 'budget'); await switchUser(page, 'alice');
    const today = new Date();
    const previous = new Date(today.getFullYear(), today.getMonth() - 1, 1).toLocaleDateString('en-CA').slice(0, 7);
    await load(page, 'alice', { budgets: [{ id: 'previous', category: 'Food', month: previous, limit: 50, spent: 40, type: 'need' }], 'settings/preferences': [{ budgetActive: true, budgetStrategy: 'envelope' }] });
    await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
    const copy = page.getByRole('button', { name: /Copy Last Month/ });
    await copy.click();
    await expect(copy).toBeDisabled();
    await expect.poll(() => page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/budgets/')).length)).toBe(1);
    await page.evaluate(() => (window as any).firestoreHarness.settleWrites(false));
    await expect(copy).toBeEnabled();
    await expect(page.getByText(/Copied 1 categories/)).toHaveCount(0);
    await copy.click();
    await expect(page.getByText('Copied 1 categories from last month!', { exact: true })).toBeVisible();
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/budgets/')));
    expect(writes).toHaveLength(2); expect(writes[1].path).toBe(writes[0].path);
    expect(writes[1].value).toMatchObject({ limit: 50, spent: 0 });
});


const recurringDue = '2026-11-12';
const recurringBill = {
    id: 'stream', name: 'Stream', cost: 20, category: 'Entertainment', usage: 'Medium',
    renewalDate: recurringDue, startDate: recurringDue, frequency: 'Monthly', autoPayEnabled: true
};
const recurringChecking: Account = { id: 'checking', name: 'Checking', type: 'checking', balance: 100 };
const recurringCard = { id: 'card', type: 'credit_card', name: 'Credit card', balance: 0, rate: 0, minPayment: 0 };

async function openRecurringHarness(page: Page, mode: string, rows: Record<string, any[]> = {}) {
    await page.clock.setFixedTime(new Date(2026, 10, 13, 12));
    await openHarness(page, mode);
    await switchUser(page, 'alice');
    await load(page, 'alice', { accounts: [recurringChecking], debts: [recurringCard], subscriptions: [recurringBill], ...rows });
}

async function recurringRows(page: Page): Promise<Transaction[]> {
    return page.evaluate(() => {
        const store = (window as any).firestoreHarness;
        const paths = new Set<string>(store.writes.filter((write: { path: string }) => write.path.startsWith('users/alice/transactions/'))
            .map((write: { path: string }) => write.path));
        return [...paths].map(path => store.record(path));
    });
}

test('G7 auto-pay payer choices start blank and Checking pays only the chosen occurrence', async ({ page }) => {
    await openRecurringHarness(page, 'recurring-modal', {
        accounts: [recurringChecking, { id: 'savings', name: 'Savings', type: 'savings', balance: 25 }],
        debts: [recurringCard, { ...recurringCard, id: 'loan', name: 'Loan', type: 'loan' },
            { ...recurringCard, id: 'bnpl', name: 'Pay Later', type: 'bnpl' }],
        subscriptions: [{ ...recurringBill, frequency: 'Weekly', startDate: '2026-11-05', renewalDate: '2026-11-05' },
            { ...recurringBill, id: 'other', name: 'Other bill' }]
    });
    const dialog = page.getByRole('dialog', { name: 'Recurring Bills Detected' });
    const streamDue = dialog.getByText(/Due on Nov 12.*\$20\.00/).first().locator('xpath=ancestor::div[.//button][1]');
    const confirm = streamDue.getByRole('button', { name: 'Yes, I Paid It' });
    await expect(confirm).toBeVisible();
    const pickers = dialog.getByRole('combobox', { name: 'Paid From' });
    const picker = streamDue.getByRole('combobox', { name: 'Paid From' });
    const options = await picker.locator('option').allTextContents();
    expect.soft(await pickers.count()).toBe(3);
    expect.soft(options).toEqual(expect.arrayContaining(['Checking ($100.00)', 'Savings ($25.00)', 'Credit card (Credit)']));
    expect.soft(options.join(' ')).not.toMatch(/No Account Linked|Loan|Pay Later/);
    expect.soft(await confirm.isDisabled()).toBe(true);
    await confirm.dispatchEvent('click');
    const blankRows = await recurringRows(page);
    expect.soft(blankRows).toHaveLength(0);
    if (options.length && !blankRows.length) {
        expect.soft(await pickers.evaluateAll(selects => selects.map(select => (select as HTMLSelectElement).value))).toEqual(['', '', '']);
        await picker.selectOption('account:checking');
        expect.soft(await pickers.evaluateAll(selects => selects.map(select => (select as HTMLSelectElement).value))).toEqual(['', 'account:checking', '']);
        await confirm.click();
    }
    const rows = await recurringRows(page);
    console.log(`G7 Checking options=${JSON.stringify(options)} blankWrites=${blankRows.length} rows=${JSON.stringify(rows)}`);
    expect.soft(rows).toHaveLength(1);
    expect.soft(rows[0]).toMatchObject({ id: `subscription_stream_${recurringDue}`, type: 'expense', amount: 20,
        sourceAccountId: 'checking', linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue });
    expect.soft(rows[0]).not.toHaveProperty('sourceDebtId');
});

test('G7 auto-pay payer can charge a credit card', async ({ page }) => {
    await openRecurringHarness(page, 'recurring-modal');
    const confirm = page.getByRole('button', { name: 'Yes, I Paid It' });
    await expect(confirm).toBeVisible();
    const picker = page.getByRole('combobox', { name: 'Paid From' });
    if (await picker.count()) await picker.selectOption('debt:card');
    await confirm.click();
    const rows = await recurringRows(page);
    console.log(`G7 credit card rows=${JSON.stringify(rows)}`);
    expect.soft(rows).toHaveLength(1);
    expect.soft(rows[0]).toMatchObject({ id: `subscription_stream_${recurringDue}`, type: 'expense', amount: 20,
        sourceDebtId: 'card', linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue });
    expect.soft(rows[0]).not.toHaveProperty('sourceAccountId');
});

test('G7 auto-pay payer uses one source after concurrent confirmations with different payers', async ({ page }) => {
    await openRecurringHarness(page, 'recurring-retry&secondPayer=card');
    await expect.poll(async () => (await state(page)).recurring.length).toBe(1);
    await page.getByRole('button', { name: 'Confirm recurring twice' }).click();
    await expect(page.getByTestId('recurring-result')).toHaveText('complete');
    // The harness applies top-level merges and field deletions to its stored row.
    const rows = await recurringRows(page);
    const row = rows[0];
    const payerFields = Object.keys(row ?? {}).filter(key => key === 'sourceAccountId' || key === 'sourceDebtId');
    const checkingDebit = row?.sourceAccountId === 'checking' ? chargeContribution(row) : 0;
    const cardCharge = row?.sourceDebtId === 'card' ? chargeContribution(row) : 0;
    console.log(`G7 concurrent rows=${rows.length} payerFields=${JSON.stringify(payerFields)} checkingDebit=${checkingDebit} cardCharge=${cardCharge}`);
    expect.soft(rows).toHaveLength(1);
    expect.soft(row).toMatchObject({ id: `subscription_stream_${recurringDue}`, type: 'expense', amount: 20,
        linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue });
    expect.soft(payerFields).toHaveLength(1);
    expect.soft([[20, 0], [0, 20]]).toContainEqual([checkingDebit, cardCharge]);
});

for (const legacy of [false, true]) {
    test(`G7 auto-pay payer keeps one top-up for a ${legacy ? 'legacy name-matched' : 'linked'} payment`, async ({ page }) => {
        const partial = { id: 'partial', description: 'Stream', category: 'Entertainment', type: 'expense', amount: legacy ? 12 : 8, date: recurringDue,
            ...(legacy ? {} : { linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue }) };
        const remaining = recurringBill.cost - partial.amount;
        await openRecurringHarness(page, 'recurring-retry', { transactions: [partial] });
        await expect.poll(async () => (await state(page)).recurring[0]?.remaining).toBe(remaining);
        await page.getByRole('button', { name: 'Confirm recurring twice' }).click();
        await expect(page.getByTestId('recurring-result')).toHaveText('complete');
        const original: Transaction = await page.evaluate(() => (window as any).firestoreHarness.record('users/alice/transactions/partial'));
        const topUps = (await recurringRows(page)).filter(row => row.id !== 'partial');
        console.log(`G7 ${legacy ? 'legacy' : 'linked'} original=${JSON.stringify(original)} topUps=${JSON.stringify(topUps)}`);
        expect.soft(original).toMatchObject({ ...partial, linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue });
        expect.soft(original).not.toHaveProperty('sourceAccountId');
        expect.soft(original).not.toHaveProperty('sourceDebtId');
        expect.soft(topUps).toHaveLength(1);
        expect.soft(topUps[0]).toMatchObject({ amount: remaining, linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue, sourceAccountId: 'checking' });
        expect.soft(topUps[0]).not.toHaveProperty('sourceDebtId');
    });
}

test('repeated recurring confirmation records one remaining payment identity', async ({ page }) => {
    await openHarness(page, 'recurring-retry'); await switchUser(page, 'alice');
    const past = new Date(); past.setDate(past.getDate() - 1);
    const date = past.toLocaleDateString('en-CA');
    await load(page, 'alice', { accounts: [recurringChecking], subscriptions: [{ id: 'stream', name: 'Renamed', cost: 20, category: 'Entertainment', usage: 'Medium', renewalDate: date, startDate: date, frequency: 'Monthly', autoPayEnabled: true }],
        transactions: [{ id: 'partial', description: 'Old name', category: 'Entertainment', type: 'expense', amount: 8, date, linkedSubscriptionId: 'stream', linkedSubscriptionDate: date }] });
    await expect.poll(async () => (await state(page)).recurring.length).toBe(1);
    expect((await state(page)).recurring[0].remaining).toBe(12);
    await page.getByRole('button', { name: 'Confirm recurring twice' }).click();
    await expect.poll(async () => (await state(page)).recurring.length).toBe(0);
    const writes = await page.evaluate(() => (window as any).firestoreHarness.writes.filter((w: any) => w.path.includes('/transactions/')));
    expect(new Set(writes.map((w: any) => w.path)).size).toBe(1);
    expect(writes[0].value).toMatchObject({ amount: 12, linkedSubscriptionId: 'stream', linkedSubscriptionDate: date });
});


test('Dashboard shows both same-name remainders after three other upcoming bills', async ({ page }) => {
    await openHarness(page, 'dashboard'); await switchUser(page, 'alice');
    const today = new Date().toLocaleDateString('en-CA');
    const sub = { name: 'QA Renamed', cost: 20, category: 'Service', usage: 'Medium', renewalDate: today, startDate: today, frequency: 'Yearly' };
    await load(page, 'alice', { subscriptions: [...['a', 'b', 'c'].map(id => ({ ...sub, id, name: `Earlier ${id}` })), { ...sub, id: 'one' }, { ...sub, id: 'two' }],
        transactions: [{ id: 'partial-one', description: 'Old', category: 'Service', type: 'expense', amount: 8, date: today, linkedSubscriptionId: 'one', linkedSubscriptionDate: today },
            { id: 'partial-two', description: 'QA Renamed', category: 'Service', type: 'expense', amount: 12, date: today, linkedSubscriptionId: 'two', linkedSubscriptionDate: today }] });
    const upcoming = page.getByRole('heading', { name: 'Upcoming Bills', exact: true }).locator('../..');
    await expect(upcoming.getByText('QA Renamed', { exact: true })).toHaveCount(2);
    await expect(upcoming.getByText('$12', { exact: true })).toBeVisible();
    await expect(upcoming.getByText('$8', { exact: true })).toBeVisible();
});

test('same-name subscription picker shows each remainder and prefills its unpaid amount', async ({ page }) => {
    await openHarness(page, 'subscription-expense'); await switchUser(page, 'alice');
    const today = new Date().toLocaleDateString('en-CA');
    const sub = { name: 'QA Renamed', cost: 20, category: 'Service', usage: 'Medium', renewalDate: today, startDate: today, frequency: 'Monthly' };
    await load(page, 'alice', { subscriptions: [{ ...sub, id: 'one' }, { ...sub, id: 'two' }], transactions: [{ id: 'partial', description: 'Old', category: 'Service', type: 'expense', amount: 8, date: today, linkedSubscriptionId: 'one', linkedSubscriptionDate: today }] });
    const partial = page.getByRole('button', { name: /QA Renamed.*12.00 remaining/ });
    await expect(partial).toBeVisible();
    await expect(page.getByRole('button', { name: /QA Renamed.*20.00 remaining/ })).toBeVisible();
    await partial.click();
    await expect(page.getByPlaceholder('0.00').first()).toHaveValue('12');
});

test.describe('account edit safety', () => {
    const checking: Account = { id: 'account', name: 'Checking', type: 'checking', balance: 1000 };
    const other: Account = { id: 'other', name: 'Emergency', type: 'savings', balance: 200 };
    const accountPath = 'users/alice/accounts/account';
    const refusal = 'The balance changed. Cancel and reopen the editor to review it.';
    const editor = (page: Page) => page.getByRole('dialog', { name: 'Manage Accounts' });
    const nameField = (page: Page) => editor(page).getByPlaceholder('e.g. Chase Sapphire, Klarna');
    const balanceField = (page: Page) => editor(page).getByPlaceholder('0.00');
    const record = (page: Page, path = accountPath) => page.evaluate(path => (window as any).firestoreHarness.record(path), path);
    const writes = (page: Page) => page.evaluate(() => (window as any).firestoreHarness.writes
        .filter((write: { path: string }) => write.path.startsWith('users/alice/accounts/')));

    async function openEdit(page: Page, account = checking) {
        await openHarness(page, 'account');
        await switchUser(page, 'alice');
        await load(page, 'alice', { accounts: [account] });
        await expect(nameField(page)).toHaveValue(account.name);
    }

    async function refreshAccounts(page: Page, accounts: typeof checking[]) {
        await deliver(page, 'alice', 'accounts', accounts);
        // A same-value snapshot leaves the probe's text unchanged. Let React
        // commit the replacement array and run the modal's snapshot effects.
        await page.evaluate(() => new Promise<void>(resolve => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }));
    }

    async function save(page: Page) {
        await editor(page).locator('form button[type="submit"]').click();
        await expect(editor(page).locator('form button[type="submit"]:disabled')).toHaveCount(0);
    }

    test('creates a separate Vacation account after a refresh during pencil edit', async ({ page }) => {
        const original = { ...checking, icon: 'wallet', color: 'text-violet-400' };
        await openHarness(page, 'account-list');
        await switchUser(page, 'alice');
        await load(page, 'alice', { accounts: [original, other] });
        const dialog = editor(page);
        await dialog.locator('div.group').filter({ has: page.getByText('Checking', { exact: true }) })
            .getByTitle('Edit Account').click();
        await expect(balanceField(page)).toHaveValue('1000');
        await refreshAccounts(page, [original, other]);

        const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
        if (await cancel.isVisible()) await cancel.click();
        await dialog.getByRole('button', { name: 'Add New Account' }).click();
        await nameField(page).fill('Vacation');
        await dialog.locator('form select').selectOption('savings');
        await balanceField(page).fill('500');
        await save(page);

        const accountWrites = await writes(page);
        expect.soft(await record(page), 'Checking must remain unchanged').toEqual(original);
        expect.soft(await record(page, 'users/alice/accounts/other')).toEqual(other);
        expect(accountWrites).toHaveLength(1);
        expect(accountWrites[0].path).not.toBe(accountPath);
        expect(accountWrites[0].path).not.toBe('users/alice/accounts/other');
        expect(await record(page, accountWrites[0].path)).toMatchObject({ name: 'Vacation', type: 'savings', balance: 500 });
    });

    test('renames Checking with a name-only write after its stored balance moves', async ({ page }) => {
        await openEdit(page);
        await expect(balanceField(page)).toHaveValue('1000');
        const moved = { ...checking, balance: 800 };
        await refreshAccounts(page, [moved]);
        await nameField(page).fill('Everyday');
        await save(page);
        expect.soft(await record(page)).toEqual({ ...moved, name: 'Everyday' });
        expect(await writes(page)).toEqual([{ kind: 'update', path: accountPath, value: { name: 'Everyday' } }]);
    });

    test('refuses a typed balance after the stored balance moves and keeps the draft open', async ({ page }) => {
        await openEdit(page);
        await expect(balanceField(page)).toHaveValue('1000');
        const moved = { ...checking, balance: 800 };
        await refreshAccounts(page, [moved]);
        await nameField(page).fill('Everyday');
        await balanceField(page).fill('900');
        await save(page);
        expect.soft(await record(page)).toEqual(moved);
        expect.soft(await writes(page)).toEqual([]);
        const draft = await editor(page).locator('form').evaluateAll(forms => forms.map(form => ({
            name: form.querySelector<HTMLInputElement>('input[placeholder="e.g. Chase Sapphire, Klarna"]')?.value,
            balance: form.querySelector<HTMLInputElement>('input[placeholder="0.00"]')?.value,
        })));
        expect.soft(draft).toEqual([{ name: 'Everyday', balance: '900' }]);
        expect(await page.getByText(refusal, { exact: true }).count()).toBe(1);
    });

    test('saves an intentional balance change when Checking still has the loaded balance', async ({ page }) => {
        await openEdit(page);
        await balanceField(page).fill('900');
        await save(page);
        expect(await record(page)).toMatchObject({ balance: 900 });
    });

    for (const [label, account] of [
        ['custom icon and colour', { ...checking, icon: 'wallet', color: 'text-violet-400' }],
        ['retired credit card without APR', { ...checking, type: 'credit_card', balance: -200.25 }],
        ['absent icon and colour', checking],
        ['retired loan with payment details', { ...checking, type: 'loan', balance: -900, apr: 6, minPayment: 25, dueDate: 17 }],
        ['retired BNPL with installment details', { ...checking, type: 'bnpl', balance: -150, frequency: 'bi-weekly', startDate: '2026-12-01', installmentsTotal: 6, installmentsPaid: 2 }],
    ] as const) {
        test(`keeps the saved fields when renaming an account with ${label}`, async ({ page }) => {
            await openEdit(page, account);
            await nameField(page).fill('Renamed');
            await save(page);
            expect.soft(await record(page)).toEqual({ ...account, name: 'Renamed' });
            expect(await writes(page)).toEqual([{ kind: 'update', path: accountPath, value: { name: 'Renamed' } }]);
        });
    }

    test('keeps the typed name through same-value and changed account snapshots', async ({ page }) => {
        await openEdit(page);
        await nameField(page).fill('Everyday');
        await refreshAccounts(page, [checking]);
        expect.soft(await nameField(page).inputValue()).toBe('Everyday');
        await refreshAccounts(page, [{ ...checking, balance: 800 }]);
        expect.soft(await nameField(page).inputValue()).toBe('Everyday');
        expect(await balanceField(page).inputValue()).toBe('1000');
    });

    test('opens the direct edit when the account first arrives after the dialog mounts', async ({ page }) => {
        await openHarness(page, 'account');
        await switchUser(page, 'alice');
        await load(page, 'alice');
        await expect(editor(page)).toBeVisible();
        await expect(nameField(page)).toHaveCount(0);
        await deliver(page, 'alice', 'accounts', [checking]);
        await expect(nameField(page)).toHaveValue('Checking');
        await expect(balanceField(page)).toHaveValue('1000');
    });
});

test.describe('G2 Clear All Allocations', () => {
    const month = '2026-12';
    const monthLabel = 'December 2026';
    const food = { limit: 100, spent: 0 };
    const monthly = [
        { ...food, __docId: 'food_2026-12', id: 'food', category: 'Food', month },
        { ...food, __docId: 'Food%2520_2026-12', id: 'food', category: 'Food ', month },
    ];
    const shared = { ...food, __docId: 'Food', id: 'Food', category: 'Food' };
    const outside = [
        shared,
        { ...food, __docId: 'food_2026-11', id: 'food', category: 'Food', month: '2026-11' },
        { ...food, __docId: 'food_2027-01', id: 'food', category: 'Food', month: '2027-01' },
    ];
    const path = (id: string) => `users/alice/budgets/${id}`;
    const oldSuccess = 'All budget allocations cleared.';
    const completion = (page: Page) => page.getByText(/allocations cleared\.|\b\d+ budget allocations? cleared for|\b\d+ deleted, \d+ refused/i);

    async function openBudget(page: Page, budgets: (typeof outside)[number][], finalized = false) {
        await page.clock.setFixedTime(new Date('2026-12-15T12:00:00'));
        await openHarness(page, 'budget');
        await switchUser(page, 'alice');
        await load(page, 'alice', {
            budgets,
            monthlyClosures: finalized ? [{ id: month, status: 'finalized', isClosed: true }] : [],
        });
        await expect(page.getByText(monthLabel, { exact: true })).toBeVisible();
    }

    async function confirmClear(page: Page) {
        const questions: string[] = [];
        page.on('dialog', async dialog => {
            questions.push(dialog.message());
            await dialog.accept();
        });
        await page.getByRole('button', { name: /\bClear All Allocations$/ }).click();
        return questions;
    }

    async function storedBudgets(page: Page, ids: string[]) {
        return page.evaluate(paths => {
            const firestore = (window as any).firestoreHarness;
            return {
                deletes: firestore.writes
                    .filter((write: { kind: string; path: string }) => write.kind === 'delete' && write.path.startsWith('users/alice/budgets/'))
                    .map((write: { path: string }) => write.path).sort(),
                records: paths.map(path => firestore.record(path) ?? null),
            };
        }, ids.map(path));
    }

    test('deletes both dated physical documents and preserves shared and adjacent budgets', async ({ page }) => {
        const rows = [...outside, ...monthly];
        await openBudget(page, rows);
        const questions = await confirmClear(page);
        const { deletes, records } = await storedBudgets(page, rows.map(row => row.__docId));
        const messages = await completion(page).allTextContents();
        console.log(`G2 (a) ${JSON.stringify({ questions, deletes, messages })}`);
        expect.soft(deletes, 'delete each December physical path once').toEqual(monthly.map(row => path(row.__docId)).sort());
        expect.soft(records, 'retain shared, November, and January rows').toEqual([...outside, null, null]);
        expect.soft(questions).toHaveLength(1);
        expect.soft(questions[0]).toContain(monthLabel);
        expect.soft(questions[0]).toMatch(/\b2 (?:budget )?(?:categories|allocations)\b/i);
        expect(messages).toEqual([expect.stringMatching(/\b2 budget allocations cleared for December 2026\b/i)]);
    });

    test('awaits each delete and reports one deleted and one refused', async ({ page }) => {
        await openBudget(page, monthly);
        await page.evaluate(() => (window as any).firestoreHarness.holdWrites());
        await confirmClear(page);
        const whilePending = await completion(page).allTextContents();
        const [accepted, refused] = monthly;
        const settledAccepted = await page.evaluate(path => (window as any).firestoreHarness.settleWrite(path, true), path(accepted.__docId));
        const whileOnePending = await completion(page).allTextContents();
        const settledRefused = await page.evaluate(path => (window as any).firestoreHarness.settleWrite(path, false), path(refused.__docId));
        await expect(completion(page).first()).toBeVisible();
        const messages = await completion(page).allTextContents();
        const { records } = await storedBudgets(page, monthly.map(row => row.__docId));
        console.log(`G2 (b) ${JSON.stringify({ whilePending, whileOnePending, messages, settledAccepted, settledRefused })}`);
        expect.soft([settledAccepted, settledRefused]).toEqual([true, true]);
        expect.soft(whilePending, 'no completion before the writes settle').toEqual([]);
        expect.soft(whileOnePending, 'no completion after only one write settles').toEqual([]);
        expect.soft(messages).not.toContain(oldSuccess);
        expect.soft(messages).toEqual([expect.stringMatching(/\b1 deleted, 1 refused\b/i)]);
        expect(records).toEqual([null, refused]);
    });

    test('finds nothing to clear when the month has only a shared default', async ({ page }) => {
        await openBudget(page, [shared]);
        const questions = await confirmClear(page);
        const { deletes, records } = await storedBudgets(page, [shared.__docId]);
        const messages = await page.getByRole('status').allTextContents();
        console.log(`G2 (c) ${JSON.stringify({ questions, deletes, messages })}`);
        expect.soft(deletes).toEqual([]);
        expect.soft(records).toEqual([shared]);
        expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(/no budget allocations to clear for December 2026/i)]));
    });

    test('deletes nothing from any month when December is finalized', async ({ page }) => {
        const rows = [...outside, ...monthly];
        await openBudget(page, rows, true);
        const questions = await confirmClear(page);
        const { deletes, records } = await storedBudgets(page, rows.map(row => row.__docId));
        console.log(`G2 (d) ${JSON.stringify({ questions, deletes })}`);
        expect.soft(deletes).toEqual([]);
        expect(records).toEqual(rows);
    });
});

test.describe('G6 Month End spending', () => {
    const month = '2026-12';
    const row = { type: 'expense', amount: 100, category: 'Groceries', date: `${month}-10`, description: 'Groceries' };
    const purchase = { ...row, id: 'purchase', sourceDebtId: 'card' };
    const payment = { ...row, id: 'payment', category: 'Debt Repayment', description: 'Payment to Test Card', linkedDebtId: 'card' };
    const card = { id: 'card', name: 'Test Card', type: 'credit_card', balance: 0, rate: 0, minPayment: 0 };
    const loan = { ...card, id: 'loan', name: 'Test Loan', type: 'loan' };
    // BL-103: the result is income less spending. The limit of 70 is not in the sum.
    const paycheck = { ...row, id: 'paycheck', type: 'income', category: 'Salary', description: 'Paycheck' };
    const budgets = [{ id: 'groceries', category: 'Groceries', month, limit: 70, spent: 0 }];
    const totalSpend = (page: Page) => page.getByText('Total Spend', { exact: true }).locator('xpath=following-sibling::div[1]');
    const netResult = (page: Page) => page.getByText('Income less spending', { exact: true }).locator('xpath=following-sibling::div[1]');

    async function openFinancialHealth(page: Page, transactions: object[], debts: object[]) {
        await page.clock.setFixedTime(new Date('2026-12-15T12:00:00'));
        await openHarness(page, 'planning');
        await switchUser(page, 'alice');
        await load(page, 'alice', { budgets, transactions: [paycheck, ...transactions], debts });
        await page.getByRole('button', { name: /Close Month$/ }).click();
        for (const name of ['Next: Income Audit', 'Next: Check Cards', 'Next: Financial Health']) {
            await page.getByRole('button', { name }).click();
        }
    }

    for (const [label, transactions, expectedSpend, expectedNet] of [
        ['full card principal', [purchase, { ...payment, principalAmount: 100 }], '$100.00', '+$0.00'],
        ['card principal with interest', [purchase, { ...payment, principalAmount: 90 }], '$110.00', '-$10.00'],
        ['legacy card payment without principalAmount', [purchase, payment], '$100.00', '+$0.00'],
        ['payment to a loan', [purchase, { ...payment, linkedDebtId: 'loan', principalAmount: 100 }], '$200.00', '-$100.00'],
        ['payment linked to a missing debt', [purchase, { ...payment, linkedDebtId: 'deleted-card', principalAmount: 100 }], '$200.00', '-$100.00'],
        ['matched refund and legacy carry rows', [
            purchase,
            { ...row, id: 'refund', type: 'income', category: 'GROCERIES', amount: 20 },
            { ...row, id: 'old-deficit', category: 'Debt', description: 'Deficit from November 2026', amount: 15 },
            { ...row, id: 'old-surplus', type: 'income', category: 'Rollover Surplus', description: 'Surplus from November 2026', amount: 30 },
        ], '$100.00', '+$20.00'],
    ] as const) {
        test(`shows Total Spend and Income less spending for ${label}`, async ({ page }) => {
            await openFinancialHealth(page, [...transactions], [card, loan]);
            const spend = await totalSpend(page).innerText();
            const net = await netResult(page).innerText();
            console.log(`G6 Financial Health ${label}: Total Spend ${spend}, Income less spending ${net}`);
            expect.soft(spend, 'Total Spend').toBe(expectedSpend);
            expect(net, 'Income less spending').toBe(expectedNet);
        });
    }

    test('recomputes Financial Health when the card arrives after the transactions', async ({ page }) => {
        await openFinancialHealth(page, [purchase, { ...payment, principalAmount: 100 }], []);
        const before = await totalSpend(page).innerText();
        await deliver(page, 'alice', 'debts', [card]);
        await expect.poll(async () => (await state(page)).debts.map((debt: { id: string }) => debt.id)).toEqual([card.id]);
        const after = await totalSpend(page).innerText();
        const net = await netResult(page).innerText();
        console.log(`G6 Financial Health late card: Total Spend ${before} -> ${after}, Income less spending ${net}`);
        expect.soft(before, 'Total Spend before the card arrives').toBe('$200.00');
        expect.soft(after, 'Total Spend after the card arrives').toBe('$100.00');
        expect(net, 'Income less spending after the card arrives').toBe('+$0.00');
    });
});

test.describe('G7b Add Expense Paid From', () => {
    const payerOptions = ['-- No Account Linked --', 'Checking ($100.00)', 'Savings ($25.00)', 'Credit card (Credit)'];

    async function openExpenseForm(page: Page, mode: 'subscription-expense' | 'expense') {
        await openRecurringHarness(page, mode, {
            accounts: [recurringChecking, { id: 'savings', name: 'Savings', type: 'savings', balance: 25 }]
        });
        const dialog = page.getByRole('dialog', { name: 'New Expense' });
        if (mode === 'subscription-expense') {
            await dialog.getByRole('button', { name: /Stream/ }).click();
            await dialog.getByLabel('Bill occurrence').selectOption(recurringDue);
        }
        await dialog.getByPlaceholder('0.00', { exact: true }).fill('20');
        return dialog;
    }

    async function choosePayer(dialog: ReturnType<Page['getByRole']>, value: string) {
        const label = dialog.getByText('Paid From (Optional)', { exact: true });
        expect(await label.count(), 'Paid From (Optional) label count').toBe(1);
        await expect(label).toBeVisible();
        const picker = dialog.getByRole('combobox').filter({ hasText: '-- No Account Linked --' });
        expect(await picker.locator('option').allTextContents()).toEqual(payerOptions);
        await picker.selectOption(value);
    }

    async function saveExpense(page: Page, dialog: ReturnType<Page['getByRole']>) {
        await dialog.getByRole('button', { name: 'Add Expense', exact: true }).click();
        await expect.poll(async () => (await recurringRows(page)).length).toBe(1);
        const [row] = await recurringRows(page);
        return row;
    }

    test.afterEach(({}, info) => {
        console.log(`G7b ${info.title}: ${info.status}`);
    });

    test('Subscription offers the Expense payer options and saves Checking', async ({ page }) => {
        const dialog = await openExpenseForm(page, 'subscription-expense');
        await choosePayer(dialog, 'account:checking');
        const row = await saveExpense(page, dialog);
        expect(row).toMatchObject({ type: 'expense', amount: 20, linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue, sourceAccountId: 'checking' });
        expect(row).not.toHaveProperty('sourceDebtId');
    });

    test('Subscription saves a credit card payer', async ({ page }) => {
        const dialog = await openExpenseForm(page, 'subscription-expense');
        await choosePayer(dialog, 'debt:card');
        const row = await saveExpense(page, dialog);
        expect(row).toMatchObject({ type: 'expense', amount: 20, linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue, sourceDebtId: 'card' });
        expect(row).not.toHaveProperty('sourceAccountId');
    });

    test('Expense keeps its payer options and saves Checking', async ({ page }) => {
        const dialog = await openExpenseForm(page, 'expense');
        await choosePayer(dialog, 'account:checking');
        const row = await saveExpense(page, dialog);
        expect(row).toMatchObject({ type: 'expense', amount: 20, sourceAccountId: 'checking' });
        expect(row).not.toHaveProperty('sourceDebtId');
    });

    test('Subscription still saves without a payer', async ({ page }) => {
        const dialog = await openExpenseForm(page, 'subscription-expense');
        const row = await saveExpense(page, dialog);
        expect(row).toMatchObject({ type: 'expense', amount: 20, linkedSubscriptionId: 'stream', linkedSubscriptionDate: recurringDue });
        expect(row).not.toHaveProperty('sourceAccountId');
        expect(row).not.toHaveProperty('sourceDebtId');
    });
});
