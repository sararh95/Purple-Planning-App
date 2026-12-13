import { test, expect, Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

// Hunt J7, Subscriptions. Synthetic emulator data. Reproduces the code-reading findings
// on the real screen. Each test states what a person should get. Dates are relative to
// today, except where a bill must be later this month, which holds on Nov 5.
const pad = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const now = new Date();
const today = local(now);
const month = today.slice(0, 7);
const daysAgo = (n: number) => local(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
const base = { logoColor: '#fff', logoText: 'S', logoBg: '#000', usage: 'High', renewalType: 'Automatic', frequency: 'Monthly' };

async function safeToSpend(page: Page) {
    await page.goto('/#/expenses');
    await page.reload();
    const tile = page.locator('main .grid.grid-cols-2 h3').first();
    await expect(tile).toBeVisible({ timeout: 20000 });
    await page.waitForTimeout(2000);
    return tile.textContent();
}

test('BL-O214: moving a renewal date leaves a paid bill paid', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j7-f1');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 1985 });
    await data.set('subscriptions/stream', { ...base, id: 'stream', name: 'Stream', category: 'Entertainment', cost: 15, startDate: `${month}-20`, renewalDate: `${month}-20` });
    await data.set('transactions/paid', { id: 'paid', description: 'Stream', amount: 15, type: 'expense', category: 'Stream', date: today, isRecurring: false, linkedSubscriptionId: 'stream', linkedSubscriptionDate: `${month}-20` });
    const before = await safeToSpend(page);

    await page.goto('/#/subscriptions');
    await page.reload();
    await page.getByTitle('Edit Subscription').first().click({ force: true, timeout: 20000 });
    const nextYearMonth = local(new Date(now.getFullYear(), now.getMonth() + 1, 25));
    await page.locator('label', { hasText: 'Next Renewal' }).locator('xpath=following-sibling::input').fill(nextYearMonth);
    await page.locator('form button[type="submit"]').last().click();
    await expect.poll(async () => (await data.get('subscriptions/stream'))?.renewalDate, { timeout: 15000 }).toBe(nextYearMonth);

    const after = await safeToSpend(page);
    console.log(`F1 safe to spend before=${before} after=${after}`);
    await page.screenshot({ path: 'audit_evidence/subscriptions/F1-after-edit.png' });
    expect(after).toBe(before);
});

test('BL-O215: an auto-pay confirmation spends against the budget made by import', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j7-f2');
    const data = await financeEmulator(page, request);
    const due = daysAgo(3);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2000 });
    await data.set('settings/preferences', { budgetActive: true, budgetStrategy: 'zero-based' });
    await data.set('budgets/stream', { id: 'stream', category: 'Stream', month: due.slice(0, 7), limit: 15, spent: 0 });
    await data.set('subscriptions/stream', { ...base, id: 'stream', name: 'Stream', category: 'Entertainment', cost: 15, startDate: due, renewalDate: due, autoPayEnabled: true });
    await page.goto('/#/expenses');
    await page.reload();
    await page.getByRole('combobox', { name: 'Paid From' }).first().selectOption('account:checking');
    await page.getByRole('button', { name: 'Yes, I Paid It' }).first().click({ timeout: 25000 });
    await expect.poll(async () => (await data.list('transactions')).length, { timeout: 15000 }).toBe(1);
    await page.waitForTimeout(4000);
    const row = (await data.list('transactions'))[0];
    const budget = await data.get('budgets/stream');
    console.log(`F2 row category=${row.category} budget spent=${budget?.spent}`);
    expect(budget?.spent).toBe(15);
});

test('BL-O216: confirming a newer bill still offers the older unpaid one', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j7-f3');
    const data = await financeEmulator(page, request);
    const first = daysAgo(10);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2000 });
    await data.set('subscriptions/gym', { ...base, id: 'gym', name: 'Gym', category: 'Health', cost: 15, frequency: 'Weekly', startDate: first, renewalDate: first, autoPayEnabled: true });
    await page.goto('/#/expenses');
    await page.reload();
    const yes = page.getByRole('button', { name: 'Yes, I Paid It' });
    await expect(yes.first()).toBeVisible({ timeout: 25000 });
    const offeredBefore = await yes.count();
    await page.screenshot({ path: 'audit_evidence/subscriptions/F3-offered.png' });
    // The newest bill is the last in the list.
    await page.getByRole('combobox', { name: 'Paid From' }).last().selectOption('account:checking');
    await yes.last().click();
    await expect.poll(async () => (await data.list('transactions')).length, { timeout: 15000 }).toBe(1);
    await page.waitForTimeout(1500);
    await page.reload();
    await page.waitForTimeout(6000);
    const offeredAfter = await page.getByRole('button', { name: 'Yes, I Paid It' }).count();
    const stamp = (await data.get('subscriptions/gym'))?.lastAutoPaidDate;
    console.log(`F3 offered before=${offeredBefore} after=${offeredAfter} lastAutoPaidDate=${stamp} first=${first}`);
    expect(offeredBefore).toBe(2);
    expect(offeredAfter).toBe(1);
});

test('BL-O217: the savings tip shows a monthly figure for a yearly charge', async ({ page, request }) => {
    test.setTimeout(90_000);
    await signUp(page, 'j7-f4');
    const data = await financeEmulator(page, request);
    await data.set('subscriptions/box', { ...base, id: 'box', name: 'Box Service', category: 'Other', cost: 120, usage: 'Low', frequency: 'Yearly', startDate: `${month}-01`, renewalDate: `${now.getFullYear() + 1}-${month.slice(5)}-01` });
    await page.goto('/#/subscriptions');
    await page.reload();
    await expect(page.locator('p', { hasText: "You haven't used" }).first()).toBeVisible({ timeout: 20000 });
    const text = (await page.locator('p', { hasText: "You haven't used" }).first().textContent())?.trim();
    console.log(`F4 tip="${text}"`);
    expect(text).toContain('$10.00/mo');
});

test('BL-O214: a later-day cost edit never invents a past bill from the first edited schedule', async ({ page, request }) => {
    test.setTimeout(120_000);
    // On days 1-3 there is no room for two earlier days in this month. Fix only
    // the browser's Date to day 4 then; timers keep running normally.
    const testNow = new Date(now.getFullYear(), now.getMonth(), Math.max(4, now.getDate()), 12);
    await page.clock.setFixedTime(testNow);
    // Day <=28 exists next month too, even when this month ends on day 31.
    const phantomDay = Math.min(28, testNow.getDate() - 2);
    const cutoff = local(new Date(testNow.getFullYear(), testNow.getMonth(), phantomDay - 1));
    const phantom = local(new Date(testNow.getFullYear(), testNow.getMonth(), phantomDay));
    const renewal = local(new Date(testNow.getFullYear(), testNow.getMonth() + 1, phantomDay));
    const original = local(new Date(testNow.getFullYear(), testNow.getMonth() - 1, 1));
    const oldRenewal = local(testNow);
    const oldBill = local(new Date(testNow.getFullYear(), testNow.getMonth() - 1, Math.min(testNow.getDate(), new Date(testNow.getFullYear(), testNow.getMonth(), 0).getDate())));
    await signUp(page, 'j7-second-edit');
    const data = await financeEmulator(page, request);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 2000 });
    await data.set('subscriptions/stream', { ...base, id: 'stream', name: 'Stream', category: 'Entertainment', cost: 15, startDate: original, renewalDate: renewal,
        scheduleHistory: [{ effectiveUntil: cutoff, renewalDate: oldRenewal, startDate: original, frequency: 'Monthly', cost: 15 }] });
    const before = await safeToSpend(page);
    expect(before).toContain('2,000');
    await page.goto('/#/subscriptions');
    await page.reload();
    await page.getByTitle('Edit Subscription').first().click({ force: true, timeout: 20000 });
    await page.locator('label', { hasText: /^Cost$/ }).locator('xpath=following-sibling::input').fill('20');
    await page.locator('form button[type="submit"]').last().click();
    await expect.poll(async () => (await data.get('subscriptions/stream'))?.cost, { timeout: 15000 }).toBe(20);
    expect(await safeToSpend(page)).toBe(before);
    // Enable auto-pay only after the edit, to keep its older legitimate bill
    // from covering the edit form. Settle that older occurrence explicitly.
    await data.set('transactions/old-paid', { id: 'old-paid', description: 'Stream', amount: 15, type: 'expense', category: 'Stream', date: oldBill, linkedSubscriptionId: 'stream', linkedSubscriptionDate: oldBill });
    await data.set('subscriptions/stream', { ...(await data.get('subscriptions/stream')), autoPayEnabled: true });
    await page.reload();
    await page.waitForTimeout(6000);
    await expect(page.getByRole('button', { name: 'Yes, I Paid It' })).toHaveCount(0);
    console.log(`Second edit cutoff=${cutoff} absent bill=${phantom} renewal=${renewal}`);
    await page.screenshot({ path: 'audit_evidence/subscriptions2/second-edit-after.png' });
});

test('BL-O216: confirming a legacy remainder and reloading leaves exactly the bill cost paid', async ({ page, request }) => {
    test.setTimeout(120_000);
    await signUp(page, 'j7-legacy-topup');
    const data = await financeEmulator(page, request);
    // Yesterday is always overdue and inside the previous/current-month window.
    const due = daysAgo(1);
    await data.set('accounts/checking', { id: 'checking', name: 'Everyday Checking', type: 'checking', balance: 1990 });
    await data.set('subscriptions/stream', { ...base, id: 'stream', name: 'Stream', category: 'Entertainment', cost: 15.01, startDate: due, renewalDate: due, autoPayEnabled: true });
    await data.set('transactions/legacy', { id: 'legacy', description: 'Stream', amount: 10, type: 'expense', category: 'Stream', date: due, linkedSubscriptionId: 'stream' });
    await page.goto('/#/expenses');
    await page.reload();
    const yes = page.getByRole('button', { name: 'Yes, I Paid It' });
    await expect(yes).toHaveCount(1, { timeout: 25000 });
    await expect(page.getByText(/Due on .*\$5\.01/)).toBeVisible();
    await page.getByRole('combobox', { name: 'Paid From' }).selectOption('account:checking');
    await yes.click();
    await expect.poll(async () => (await data.list('transactions')).length, { timeout: 15000 }).toBe(2);
    await page.reload();
    await page.waitForTimeout(6000);
    await expect(page.getByRole('button', { name: 'Yes, I Paid It' })).toHaveCount(0);
    const rows = (await data.list('transactions')).filter(row => row.type === 'expense' && row.linkedSubscriptionId === 'stream');
    expect(rows.map(row => row.amount).sort((a, b) => a - b)).toEqual([5.01, 10]);
    expect(rows.reduce((sum, row) => sum + Math.round(row.amount * 100), 0)).toBe(1501);
    expect(rows.every(row => row.linkedSubscriptionDate === due)).toBe(true);
    await page.screenshot({ path: 'audit_evidence/subscriptions2/legacy-topup-reloaded.png' });
});

