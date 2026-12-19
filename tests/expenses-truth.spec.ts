import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { firstOfThisMonth, signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const farm = 'Farm Stand fixture';
const card = 'Card payment fixture';
const netflix = 'Netflix fixture';
const utility = 'Utility fixture';
const wholeFoods = 'Whole Foods fixture';
const uber = 'Uber fixture';
const noMatch = 'no-match-fixture';
const expectAfterRender = expect.configure({ soft: true, timeout: 1000 });

function monthDate(offset = 0) {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth() + offset, 1);
}

function priorMonthStart() {
    const month = monthDate(-1);
    return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}-01`;
}

async function account(page: Page, request: APIRequestContext, scenario: string) {
    await signUp(page, `expenses-${scenario}`);
    return financeEmulator(page, request);
}

type Finance = Awaited<ReturnType<typeof financeEmulator>>;

async function seedSpending(page: Page, request: APIRequestContext, scenario: string) {
    const data = await account(page, request, scenario);
    const first = firstOfThisMonth();
    await data.set('debts/fixture-card', {
        id: 'fixture-card', type: 'credit_card', name: 'Fixture card', balance: 500, rate: 0, minPayment: 25,
    });
    await data.set('transactions/farm', {
        id: 'farm', type: 'expense', amount: 40, category: 'Groceries', date: first, description: farm,
    });
    await data.set('transactions/card', {
        id: 'card', type: 'expense', amount: 30, category: 'Debt Repayment', date: first,
        description: card, linkedDebtId: 'fixture-card', principalAmount: 25,
    });
    await seedUncategorized(data, 'netflix', netflix, `${first.slice(0, 7)}-03`, 60);
    await data.set('transactions/utility', {
        id: 'utility', type: 'expense', amount: 70, category: 'Utilities', date: priorMonthStart(), description: utility,
    });
    await page.goto('/#/expenses');
    return first;
}

async function seedUncategorized(data: Finance, id: string, description: string, date: string, amount = 20) {
    await data.set(`transactions/${id}`, { id, type: 'expense', amount, category: 'Uncategorized', date, description });
}

async function finalizeMonth(data: Finance, date: string) {
    const id = date.slice(0, 7);
    await data.set(`monthlyClosures/${id}`, { id, status: 'finalized', isClosed: true });
}

function recent(page: Page) {
    return page.getByRole('heading', { name: 'Recent Transactions', exact: true }).locator('../..');
}

function rows(page: Page) {
    return recent(page).locator('div.grid.items-center');
}

function merchants(page: Page) {
    return rows(page).locator('.col-span-4 span.truncate');
}

function search(page: Page) {
    return recent(page).getByPlaceholder('Search transactions...');
}

function totals(page: Page) {
    return page.locator('[aria-label="Expense totals"]');
}

async function expectCurrentMonthlyTotals(page: Page, soft = false) {
    const headline = totals(page);
    const check = soft ? expectAfterRender : expect;
    await check(headline.getByRole('heading'), 'monthly spending').toHaveText('$105');
    await check(headline.getByText('Debt payments', { exact: true }).locator('..')).toHaveText('Debt payments$25.00');
    await check(headline.getByText(/^trending_(up|down)$/), 'monthly trend direction').toHaveText('trending_up');
    await check(headline.getByText(/^\d+%$/), 'monthly trend percentage').toHaveText('50%');
    await check(headline.getByText('vs last month', { exact: true })).toBeVisible();
}

async function expectCustomTotals(page: Page) {
    const headline = totals(page);
    await expect(headline.getByRole('heading')).toHaveText('$45');
    await expect(headline.getByText('Debt payments', { exact: true }).locator('..')).toHaveText('Debt payments$25.00');
    await expect(headline.getByText('Total for selected range', { exact: true })).toBeVisible();
    await expect(headline.getByText(/^trending_(up|down)$/)).toHaveCount(0);
}

async function chooseCustom(page: Page, start: string, end: string) {
    const header = page.locator('header').filter({ has: page.getByRole('heading', { name: 'Expenses & Debt Management' }) });
    await header.getByRole('button', { name: 'Custom', exact: true }).click();
    const dates = header.locator('input[type="date"]');
    await dates.nth(0).fill(start);
    await dates.nth(1).fill(end);
}

async function moveMonth(page: Page, currentOffset: number, direction: 'previous' | 'next') {
    const label = monthDate(currentOffset).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
    const controls = page.getByRole('button', { name: label, exact: true }).locator('..').getByRole('button');
    await (direction === 'previous' ? controls.first() : controls.last()).click();
}

function breakdown(page: Page) {
    return page.getByRole('heading', { name: 'Spending Breakdown', exact: true }).locator('../..');
}

async function expectMonthlyBreakdown(page: Page) {
    const panel = breakdown(page);
    await expectAfterRender(panel.getByText('Total', { exact: true }).locator('..')).toHaveText('Total$105');
    const entries = panel.locator('.group').filter({ has: page.locator('.text-right') });
    await expectAfterRender(entries, 'complete monthly legend').toHaveText([
        'Uncategorized$6057%',
        'Groceries$4038%',
        'Debt Repayment$55%',
    ]);
}

function autoCategorize(page: Page) {
    return page.getByRole('button', { name: /^Auto-Categorize \(\d+\)$/ });
}

async function openSuggestions(page: Page, count: number) {
    await page.getByRole('button', { name: `Auto-Categorize (${count})`, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(`Found ${count} matches`, { exact: true })).toBeVisible();
    return dialog;
}

function expectRefusalSummary(messages: string[], summary: string) {
    expect.soft(messages, 'Apply summary').toContain(summary);
    expect.soft(messages.filter(message => /^Categorized \d+ transactions?!$/.test(message)), 'batch success notifications').toEqual([]);
}

async function expectRowCategory(page: Page, description: string, category: string) {
    const row = rows(page).filter({ has: page.getByText(description, { exact: true }) });
    await expect(row.getByText(category, { exact: true })).toBeVisible();
}

test('R1 search changes the recent rows while monthly totals and trend stay whole', async ({ page, request }, testInfo) => {
    await seedSpending(page, request, 'r1');
    await expectCurrentMonthlyTotals(page);
    await search(page).fill('fArM');
    await expect(merchants(page)).toHaveText([farm]);
    await expectCurrentMonthlyTotals(page, true);
    await testInfo.attach('monthly expenses with a merchant search', {
        body: await page.screenshot(),
        contentType: 'image/png',
    });

    await search(page).fill(noMatch);
    await expect(recent(page).getByText(`No expenses match “${noMatch}”`, { exact: true })).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
    await expectCurrentMonthlyTotals(page, true);
    await recent(page).getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(merchants(page)).toHaveCount(3);
    await expect(merchants(page).first()).toHaveText(netflix);
    await expect(recent(page).getByText(farm, { exact: true })).toBeVisible();
    await expect(recent(page).getByText(card, { exact: true })).toBeVisible();
});

test('R2 search leaves the breakdown and suggestions scoped to the selected range', async ({ page, request }) => {
    const first = await seedSpending(page, request, 'r2');
    await search(page).fill('Groceries');
    await expect(merchants(page)).toHaveText([farm]);
    await expectMonthlyBreakdown(page);
    await expectAfterRender(autoCategorize(page)).toHaveText('Auto-Categorize (1)');

    await search(page).fill(noMatch);
    await expect(rows(page)).toHaveCount(0);
    await expectMonthlyBreakdown(page);
    await expectAfterRender(autoCategorize(page)).toHaveText('Auto-Categorize (1)');
    // Record the missing launcher on BASE without trying to open a dialog that cannot exist.
    if (await autoCategorize(page).count()) {
        const dialog = await openSuggestions(page, 1);
        await expect(dialog.getByText(netflix, { exact: true })).toBeVisible();
        await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(dialog).toBeHidden();
    }

    await chooseCustom(page, first, first);
    const headline = totals(page);
    await expectAfterRender(headline.getByRole('heading')).toHaveText('$45');
    await expectAfterRender(headline.getByText('Debt payments', { exact: true }).locator('..')).toHaveText('Debt payments$25.00');
    await expect(headline.getByText('Total for selected range', { exact: true })).toBeVisible();
    await expectAfterRender(breakdown(page).getByText('Total', { exact: true }).locator('..')).toHaveText('Total$45');
    await expect(autoCategorize(page)).toHaveCount(0);
    await recent(page).getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(merchants(page)).toHaveCount(2);
    await expect(recent(page).getByText(farm, { exact: true })).toBeVisible();
    await expect(recent(page).getByText(card, { exact: true })).toBeVisible();
});

test('R3 a batch with one confirmed and one closed-month refusal reports both outcomes', async ({ page, request }) => {
    const data = await account(page, request, 'r3');
    const prior = priorMonthStart();
    const current = firstOfThisMonth();
    await seedUncategorized(data, 'whole-foods', wholeFoods, current);
    await seedUncategorized(data, 'netflix', netflix, prior);
    await finalizeMonth(data, prior);
    await page.goto('/#/expenses');
    await chooseCustom(page, prior, current);

    const dialog = await openSuggestions(page, 2);
    await dialog.getByRole('button', { name: 'Apply 2 Updates', exact: true }).click();
    await expect(dialog).toBeHidden();
    const messages = await page.getByRole('status').allTextContents();
    expect(messages).toContain('Cannot edit transaction in a closed month.');
    expectRefusalSummary(messages, "Categorized 1 transaction. 1 transaction couldn't be saved.");
    expect((await data.get('transactions/whole-foods')).category).toBe('Groceries');
    expect((await data.get('transactions/netflix')).category).toBe('Uncategorized');

    await page.reload();
    await chooseCustom(page, prior, current);
    await expectRowCategory(page, wholeFoods, 'Groceries');
    await expectRowCategory(page, netflix, 'Uncategorized');
});

test('R4 a batch with two closed-month refusals reports zero categorized', async ({ page, request }) => {
    const data = await account(page, request, 'r4');
    const prior = priorMonthStart();
    await seedUncategorized(data, 'whole-foods', wholeFoods, prior);
    await seedUncategorized(data, 'netflix', netflix, prior);
    await finalizeMonth(data, prior);
    await page.goto('/#/expenses');
    await moveMonth(page, 0, 'previous');

    const dialog = await openSuggestions(page, 2);
    await dialog.getByRole('button', { name: 'Apply 2 Updates', exact: true }).click();
    await expect(dialog).toBeHidden();
    const messages = await page.getByRole('status').allTextContents();
    expect(messages.filter(message => message === 'Cannot edit transaction in a closed month.')).toHaveLength(2);
    expectRefusalSummary(messages, "No transactions were categorized. Couldn't save categories for 2 transactions.");
    expect((await data.get('transactions/whole-foods')).category).toBe('Uncategorized');
    expect((await data.get('transactions/netflix')).category).toBe('Uncategorized');
});

test('R5 a server-refused update reports zero categorized and leaves the saved row alone', async ({ page, request }) => {
    const data = await account(page, request, 'r5');
    await seedUncategorized(data, 'whole-foods', wholeFoods, firstOfThisMonth());
    await page.goto('/#/expenses');
    const dialog = await openSuggestions(page, 1);
    await expect(dialog.getByText(wholeFoods, { exact: true })).toBeVisible();
    await expect(dialog.getByText(/Groceries$/)).toBeVisible();

    await data.blockTransactionWrites(true);
    try {
        await dialog.getByRole('button', { name: 'Apply 1 Update', exact: true }).click();
        await expect(page.getByText('The server refused this save. If the month is closed, reopen it and try again.', { exact: true })).toBeVisible();
        await expect(dialog).toBeHidden();
        const messages = await page.getByRole('status').allTextContents();
        expectRefusalSummary(messages, "No transactions were categorized. Couldn't save the category for 1 transaction.");
        expect((await data.get('transactions/whole-foods')).category).toBe('Uncategorized');
    } finally {
        await data.blockTransactionWrites(false);
    }
    await page.reload();
    await expectRowCategory(page, wholeFoods, 'Uncategorized');
});

test('G1 blank search preserves the card principal rule and month-to-month comparison', async ({ page, request }) => {
    await seedSpending(page, request, 'g1');
    await expectCurrentMonthlyTotals(page);
    await moveMonth(page, 0, 'previous');
    await expect(totals(page).getByRole('heading')).toHaveText('$70');
    await expect(totals(page).getByText('No data for last month', { exact: true })).toBeVisible();
    await moveMonth(page, -1, 'next');
    await expectCurrentMonthlyTotals(page);
});

test('G2 applying only the selected suggestions saves both and leaves Uber available', async ({ page, request }) => {
    const data = await account(page, request, 'g2');
    const current = firstOfThisMonth();
    await seedUncategorized(data, 'whole-foods', wholeFoods, current);
    await seedUncategorized(data, 'netflix', netflix, current);
    await seedUncategorized(data, 'uber', uber, current);
    await page.goto('/#/expenses');

    const dialog = await openSuggestions(page, 3);
    await dialog.getByText(uber, { exact: true }).click();
    await dialog.getByRole('button', { name: 'Apply 2 Updates', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('Categorized 2 transactions!', { exact: true })).toBeVisible();
    expect((await data.get('transactions/whole-foods')).category).toBe('Groceries');
    expect((await data.get('transactions/netflix')).category).toBe('Entertainment');
    expect((await data.get('transactions/uber')).category).toBe('Uncategorized');

    const remaining = await openSuggestions(page, 1);
    await expect(remaining.getByText(uber, { exact: true })).toBeVisible();
    await remaining.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(remaining).toBeHidden();
});

test('G3 blank search keeps Recent Transactions within its month or one-day Custom range', async ({ page, request }) => {
    const first = await seedSpending(page, request, 'g3');
    await expectCurrentMonthlyTotals(page);
    await expect(merchants(page)).toHaveCount(3);
    await expect(merchants(page).first()).toHaveText(netflix);
    await moveMonth(page, 0, 'previous');
    await expect(totals(page).getByRole('heading')).toHaveText('$70');
    await expect(merchants(page)).toHaveText([utility]);
    await moveMonth(page, -1, 'next');
    await expectCurrentMonthlyTotals(page);
    await expect(merchants(page)).toHaveCount(3);
    await expect(recent(page).getByText(utility, { exact: true })).toHaveCount(0);

    await chooseCustom(page, first, first);
    await expectCustomTotals(page);
    await expect(merchants(page)).toHaveCount(2);
    await expect(recent(page).getByText(farm, { exact: true })).toBeVisible();
    await expect(recent(page).getByText(card, { exact: true })).toBeVisible();
});
