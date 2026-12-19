import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { createEmulatorAccount } from './helpers/finance-emulator';

const firestore = 'http://127.0.0.1:8080/v1/projects/demo-purple-planning/databases/(default)/documents';
const password = 'synthetic-dashboard-day-123';
test.use({ locale: 'en-US', timezoneId: 'America/Los_Angeles', viewport: { width: 1280, height: 900 } });

async function signInWithFixture(page: Page, request: APIRequestContext, withCardPayment = false) {
    await page.goto('/');
    const periods = await page.evaluate(() => {
        const now = new Date();
        const monthAt = (offset: number) => {
            const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
            const dateFor = (day: number) => new Date(month.getFullYear(), month.getMonth(), day);
            const monthLabel = (length: 'short' | 'long') => month.toLocaleDateString('en-US', { month: length, year: 'numeric' });
            const dayLabel = (day: number, length: 'short' | 'long') => dateFor(day).toLocaleDateString('en-US', { month: length, day: 'numeric', year: 'numeric' });
            return {
                key: `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`,
                label: monthLabel('long'),
                calendarLabel: monthLabel('short'),
                days: ([10, 12, 15] as const).map(day => ({ day, full: dayLabel(day, 'long'), short: dayLabel(day, 'short') })),
            };
        };
        return { current: monthAt(0), previous: monthAt(-1) };
    });
    const email = `dashboard-day-${crypto.randomUUID()}@example.com`;
    const signed = await createEmulatorAccount(page, email, password);
    const { localId: uid } = await signed.json();

    async function seed(path: string, row: Record<string, string | number | boolean>) {
        const fields = Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
            typeof value === 'number' ? { doubleValue: value } : typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value },
        ]));
        const response = await request.patch(`${firestore}/users/${uid}/${path}`, { headers: { Authorization: 'Bearer owner' }, data: { fields } });
        expect(response.ok(), `Seed ${path}`).toBe(true);
    }

    await seed('settings/preferences', { onboardingCompleted: true, budgetActive: true, budgetStrategy: 'zero-based' });
    await seed('accounts/cash', { id: 'cash', type: 'checking', name: 'Synthetic Checking', balance: 1000 });

    if (withCardPayment) {
        await seed('debts/card', { id: 'card', name: 'Synthetic Card', type: 'credit_card', balance: 100, rate: 0, minPayment: 30, dueDate: 15 });
        await seed('transactions/card-fixture-food', {
            id: 'card-fixture-food', amount: 50, category: 'Food', date: `${periods.current.key}-10`, type: 'expense', description: 'Card fixture groceries',
        });
        await seed('transactions/card-payment', {
            id: 'card-payment', amount: 30, category: 'Debt Repayment', date: `${periods.current.key}-15`, type: 'expense',
            description: 'Card fixture payment', principalAmount: 25, linkedDebtId: 'card',
        });
    } else {
        for (const [period, limit] of [[periods.current, 100], [periods.previous, 200]] as const) {
            await seed(`budgets/${period.key}`, { id: period.key, category: 'Food', month: period.key, limit, spent: 0 });
        }
        for (const [id, period, day, amount, type, description] of [
            ['current-income-10', periods.current, 10, 100, 'income', 'Current freelance deposit'],
            ['current-food-10', periods.current, 10, 50, 'expense', 'Current market groceries'],
            ['current-income-15', periods.current, 15, 300, 'income', 'Current payroll deposit'],
            ['current-food-15', periods.current, 15, 90, 'expense', 'Current restaurant lunch'],
            ['previous-income-10', periods.previous, 10, 200, 'income', 'Previous freelance deposit'],
            ['previous-food-10', periods.previous, 10, 80, 'expense', 'Previous market groceries'],
            ['previous-income-15', periods.previous, 15, 300, 'income', 'Previous payroll deposit'],
            ['previous-food-15', periods.previous, 15, 20, 'expense', 'Previous restaurant lunch'],
        ] as const) {
            await seed(`transactions/${id}`, { id, amount, category: type === 'income' ? 'Salary' : 'Food', date: `${period.key}-${day}`, type, description });
        }
    }

    await page.goto('/');
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
    return periods;
}

type Period = Awaited<ReturnType<typeof signInWithFixture>>['current'];

function dashboard(page: Page) {
    const header = page.locator('header').filter({ hasText: "Here's your financial overview" });
    const calendar = page.getByRole('heading', { name: 'Financial Calendar' }).locator('../..');
    return {
        header,
        calendar,
        budget: page.getByRole('heading', { name: 'Budget vs Actual' }).locator('../../..'),
        details: calendar.getByRole('heading', { name: /^Selected Day Details/, level: 4 }),
        clearHeader: header.getByRole('button', { name: 'Clear selected day' }),
        clearCalendar: calendar.getByRole('button', { name: 'Clear', exact: true }),
        banner: calendar.getByText(/^Selected: /),
    };
}

function monthArrow(page: Page, scope: Locator, direction: 'left' | 'right') {
    return scope.getByRole('button').filter({ has: page.locator(`svg.lucide-chevron-${direction}`) });
}

async function selectDay(view: ReturnType<typeof dashboard>, period: Period, day: number) {
    const date = period.days.find(entry => entry.day === day)!;
    await view.calendar.getByText(String(day), { exact: true }).click();
    await expect(view.banner).toHaveText(`Selected: ${date.short}`);
    return date.full;
}

async function expectBudget(card: Locator, period: Period, spent: number, limit: number) {
    await expect(card.getByRole('heading', { name: 'Budget vs Actual', exact: true })).toBeVisible();
    await expect(card.getByText(period.label, { exact: true })).toBeVisible();
    await expect(card.getByRole('application').locator('text').filter({ hasText: /^Food$/ })).toBeVisible();
    await card.locator('.recharts-bar-rectangle path').hover();
    const tooltip = card.locator('.recharts-tooltip-wrapper');
    await expect(tooltip.getByText('Food', { exact: true })).toBeVisible();
    await expect(tooltip.getByText('Spent', { exact: true }).locator('..')).toHaveText(`Spent$${spent}`);
    await expect(tooltip.getByText('Budget', { exact: true }).locator('..')).toHaveText(`Budget$${limit}`);
    await expect(tooltip.getByText('Status', { exact: true }).locator('..')).toHaveText(`Status${spent > limit ? 'Over Budget' : 'On Track'}`);
    await expect(card.getByText(spent > limit ? '0% On Track' : '100% On Track', { exact: true })).toBeVisible();
}

async function expectScore(page: Page, score: number, savings: number, adherence: number) {
    const scoreRow = page.getByText('Score', { exact: true }).locator('..');
    const metrics = page.getByText('Savings Rate', { exact: true }).locator('../..');
    await expect(scoreRow).toHaveText(`${score}Score`);
    await expect(metrics.getByText('Savings Rate', { exact: true }).locator('..')).toHaveText(`Savings Rate${savings}%`);
    await expect(metrics.getByText('Budget Adherence', { exact: true }).locator('..')).toHaveText(`Budget Adherence${adherence}%`);
}

function statCard(page: Page, title: string) {
    return page.getByText(title, { exact: true }).locator('../..');
}

async function expectStats(page: Page) {
    for (const [title, amount, percent, direction] of [
        ['Income in period', '$400', '20%', 'down'],
        ['Expenses in period', '$140', '40%', 'up'],
        ['Net Savings', '$260', '35%', 'down'],
    ] as const) {
        const card = statCard(page, title);
        await expect(card.getByRole('heading')).toHaveText(amount);
        const badge = card.locator(':scope > div').first().locator(':scope > div').last();
        await expect(badge, `${title} comparison`).toHaveText(percent);
        await expect(badge.locator(`svg.lucide-trending-${direction}`), `${title} comparison direction`).toBeVisible();
    }
    const breakdown = page.getByRole('heading', { name: 'Spending Breakdown' }).locator('../../..');
    await expect(breakdown.getByText('Total', { exact: true }).locator('..')).toHaveText('Total$140');
}

test('R1 budget actuals and status stay on the full month', async ({ page, request }) => {
    const { current } = await signInWithFixture(page, request);
    const view = dashboard(page);
    await expectBudget(view.budget, current, 140, 100);
    for (const day of [10, 15, 12]) {
        await selectDay(view, current, day);
        await expectBudget(view.budget, current, 140, 100);
    }
    await view.clearCalendar.click();
    await expect(view.banner).toHaveCount(0);
    await expectBudget(view.budget, current, 140, 100);
});

test('R2 health score and budget follow the shown month through day selections', async ({ page, request }) => {
    const { current, previous } = await signInWithFixture(page, request);
    const view = dashboard(page);
    await expectScore(page, 60, 65, 0);
    for (const day of [10, 15, 12]) {
        await selectDay(view, current, day);
        await expectScore(page, 60, 65, 0);
    }
    await monthArrow(page, view.header, 'left').click();
    await expect(view.header.getByText(previous.label, { exact: true })).toBeVisible();
    await expectBudget(view.budget, previous, 100, 200);
    await expectScore(page, 84, 80, 100);
    await selectDay(view, previous, 10);
    await expect(view.header.getByText(previous.label, { exact: true })).toBeVisible();
    await expectBudget(view.budget, previous, 100, 200);
    await expectScore(page, 84, 80, 100);
});

test('R3 quick stats, comparison arrows and spending breakdown stay monthly', async ({ page, request }) => {
    const { current } = await signInWithFixture(page, request);
    await expectStats(page);
    await selectDay(dashboard(page), current, 10);
    await expectStats(page);
});

test('R4 both day headings give the full date and the mobile shortcut clears', async ({ page, request }, testInfo) => {
    const { current } = await signInWithFixture(page, request);
    const view = dashboard(page);

    async function expectDayLabels(date: string) {
        await expect(view.details).toHaveText(`Selected Day Details — ${date}`);
        await expect(view.header.getByText(`Calendar day — ${date}`, { exact: true })).toBeVisible();
        await expect(view.header.getByText(current.label, { exact: true })).toBeVisible();
        await expect(view.budget.getByText(current.label, { exact: true })).toBeVisible();
    }

    for (const day of [10, 15]) await expectDayLabels(await selectDay(view, current, day));

    await page.setViewportSize({ width: 375, height: 900 });
    const date = await selectDay(view, current, 15);
    await expectDayLabels(date);
    await view.header.scrollIntoViewIfNeeded();
    const shortcut = view.header.getByText(`Calendar day — ${date}`, { exact: true });
    await expect(shortcut).toBeInViewport({ ratio: 1 });
    await expect(view.clearHeader).toBeInViewport({ ratio: 1 });
    const [header, label, clear] = await Promise.all([view.header.boundingBox(), shortcut.boundingBox(), view.clearHeader.boundingBox()]);
    expect(header).not.toBeNull();
    expect(label).not.toBeNull();
    expect(clear).not.toBeNull();
    for (const box of [label!, clear!]) {
        expect(box.x).toBeGreaterThanOrEqual(header!.x);
        expect(box.y).toBeGreaterThanOrEqual(header!.y);
        expect(box.x + box.width).toBeLessThanOrEqual(header!.x + header!.width);
        expect(box.y + box.height).toBeLessThanOrEqual(header!.y + header!.height);
    }
    expect(label!.x + label!.width).toBeLessThanOrEqual(clear!.x);
    expect(await shortcut.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await view.header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('calendar-day-mobile.png') });
    await view.clearHeader.click();
    await expectSelectionCleared(view);
    await expect(view.header.getByText(current.label, { exact: true })).toBeVisible();
    await expect(view.budget.getByText(current.label, { exact: true })).toBeVisible();
});

test('R5 monthly expenses retain card interest and debt payments retain principal', async ({ page, request }) => {
    const { current } = await signInWithFixture(page, request, true);
    const view = dashboard(page);

    async function expectPaymentSplit() {
        const line = page.locator('[aria-label="Debt payments"]').getByText('Debt payments', { exact: true }).locator('..');
        await expect(line.locator('strong')).toHaveText('$25.00');
        await expect(statCard(page, 'Expenses in period').getByRole('heading')).toHaveText('$55');
    }

    await expectPaymentSplit();
    for (const day of [10, 12]) {
        await selectDay(view, current, day);
        await expectPaymentSplit();
    }
});

async function expectSelectionCleared(view: ReturnType<typeof dashboard>) {
    await expect(view.clearHeader).toHaveCount(0);
    await expect(view.header.getByText(/^Calendar day — /)).toHaveCount(0);
    await expect(view.clearCalendar).toHaveCount(0);
    await expect(view.banner).toHaveCount(0);
    await expect(view.details).toHaveCount(0);
}

async function expectMonth(page: Page, period: Period, isCurrent: boolean) {
    const view = dashboard(page);
    await expect(view.header.getByText(period.label, { exact: true })).toBeVisible();
    await expect(view.calendar.getByText(period.calendarLabel, { exact: true })).toBeVisible();
    await expectBudget(view.budget, period, isCurrent ? 140 : 100, isCurrent ? 100 : 200);
    await expectScore(page, isCurrent ? 60 : 84, isCurrent ? 65 : 80, isCurrent ? 0 : 100);
    for (const [title, current, previous] of [
        ['Income in period', '$400', '$500'],
        ['Expenses in period', '$140', '$100'],
        ['Net Savings', '$260', '$400'],
    ]) await expect(statCard(page, title).getByRole('heading')).toHaveText(isCurrent ? current : previous);
    const breakdown = page.getByRole('heading', { name: 'Spending Breakdown' }).locator('../../..');
    await expect(breakdown.getByText('Total', { exact: true }).locator('..')).toHaveText(isCurrent ? 'Total$140' : 'Total$100');
    await expect(page.getByText(`Six months through ${period.label}`, { exact: true })).toBeVisible();
}

test('G1 both sets of month arrows clear a populated day and refresh the figures', async ({ page, request }) => {
    const { current, previous } = await signInWithFixture(page, request);
    const view = dashboard(page);
    await expectSelectionCleared(view);
    await expectMonth(page, current, true);
    await selectDay(view, current, 10);
    await expect(view.details).toBeVisible();
    await monthArrow(page, view.header, 'left').click();
    await expectMonth(page, previous, false);
    await expectSelectionCleared(view);
    await selectDay(view, previous, 10);
    await expect(view.details).toBeVisible();
    await monthArrow(page, view.calendar, 'right').click();
    await expectMonth(page, current, true);
    await expectSelectionCleared(view);
});

test('G1 reload from a populated previous-month day restores the local current month', async ({ page, request }) => {
    const { current, previous } = await signInWithFixture(page, request);
    const view = dashboard(page);
    await monthArrow(page, view.header, 'left').click();
    await selectDay(view, previous, 10);
    await expect(view.details).toBeVisible();
    await page.reload();
    await expectMonth(page, current, true);
    await expectSelectionCleared(view);
});

async function expectDayItems(summary: Locator, names: string[]) {
    await expect(summary.locator('span.truncate')).toHaveCount(names.length);
    for (const name of names) await expect(summary.getByText(name, { exact: true })).toBeVisible();
}

test('G2 the expanded list shows just its day while other dates keep their previews', async ({ page, request }, testInfo) => {
    const { current, previous } = await signInWithFixture(page, request);
    const view = dashboard(page);
    const tenth = ['Current freelance deposit', 'Current market groceries'];
    const fifteenth = ['Current payroll deposit', 'Current restaurant lunch'];
    const details = view.details.locator('..');
    await selectDay(view, current, 10);
    await expectDayItems(details, tenth);

    const fifteenthCell = view.calendar.getByText('15', { exact: true }).locator('../..');
    await fifteenthCell.hover();
    await expect(fifteenthCell).toContainText('Daily Net');
    const preview = fifteenthCell.locator('div.pointer-events-none').filter({ hasText: 'Daily Net' });
    await expect(preview).toBeVisible();
    await expect(preview).toHaveCSS('opacity', '1');
    await expectDayItems(preview, fifteenth);
    await expectDayItems(details, tenth);
    await view.calendar.screenshot({ path: testInfo.outputPath('calendar-day-desktop.png') });

    await selectDay(view, current, 15);
    await expectDayItems(details, fifteenth);
    await selectDay(view, current, 12);
    await expect(view.details).toHaveCount(0);
    await view.clearCalendar.click();
    await expectSelectionCleared(view);
    await selectDay(view, current, 10);
    await expectDayItems(details, tenth);
    await view.clearHeader.click();
    await expectSelectionCleared(view);
    await monthArrow(page, view.header, 'left').click();
    await selectDay(view, previous, 10);
    await expectDayItems(details, ['Previous freelance deposit', 'Previous market groceries']);
});

test.describe('non-Gregorian browser locale', () => {
    test.use({ locale: 'fa-IR' });

    test('R6 day and month labels stay Gregorian in a non-Gregorian browser locale', async ({ page, request }) => {
        const { current } = await signInWithFixture(page, request);
        const view = dashboard(page);
        await expect(view.header.getByText(current.label, { exact: true })).toBeVisible();
        const date = await selectDay(view, current, 10);
        await expect(view.header.getByText(`Calendar day — ${date}`, { exact: true })).toBeVisible();
        await expect(view.details).toBeVisible();
        await expect(view.details).toHaveText(`Selected Day Details — ${date}`);
    });
});
