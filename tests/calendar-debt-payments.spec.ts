import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { signUp } from './helpers/bnpl';
import { financeEmulator } from './helpers/finance-emulator';

const actualDescription = 'QA Payment Including Interest';
const dueDescription = 'QA Juniper Card Payment';
const calendar = (page: Page) => page.getByRole('heading', { name: 'Financial Calendar', exact: true }).locator('../..');
const dayCell = (page: Page, day: number) => calendar(page).locator('div.h-10.cursor-pointer')
    .filter({ has: page.getByText(String(day), { exact: true }) });
const expenseDot = (cell: Locator) => cell.locator('div.size-1.rounded-full.bg-orange-500');
const dueDateText = (date: Date) => date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
const paymentDateText = (date: Date) => date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

async function seed(page: Page, request: APIRequestContext) {
    await signUp(page, 'calendar-debt');
    const data = await financeEmulator(page, request);
    const [year, month] = await page.evaluate(() => {
        const now = new Date();
        return [now.getFullYear(), now.getMonth()] as const;
    });
    const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
    await data.set('accounts/checking', { id: 'checking', name: 'QA Checking', type: 'checking', balance: 1000 });
    await data.set('debts/card', {
        id: 'card', name: 'QA Juniper Card', type: 'credit_card', balance: 500, rate: 0, minPayment: 50, dueDate: 20,
    });
    await data.set('transactions/payment', {
        id: 'payment', type: 'expense', date: `${monthKey}-12`, category: 'Debt', description: actualDescription,
        amount: 150, principalAmount: 100, linkedDebtId: 'card', sourceAccountId: 'checking',
    });
    await expect.poll(async () => {
        const [card, checking] = await Promise.all([data.get('debts/card'), data.get('accounts/checking')]);
        return { card: card?.balance, checking: checking?.balance };
    }, { message: 'Seed prerequisite: the emulator cascade settles both balances', timeout: 45000 })
        .toEqual({ card: 400, checking: 850 });
    await page.goto('/#/dashboard');
    const paymentDate = new Date(year, month, 12, 12);
    const dueDate = new Date(year, month, 20, 12);
    await expect(calendar(page).getByText(paymentDate.toLocaleString('en-US', { month: 'short', year: 'numeric' }), { exact: true })).toBeVisible();
    await expect(dayCell(page, 20).getByText(dueDescription, { exact: true })).toHaveCount(1);
    return { paymentDate, dueDate };
}

async function checkDot(page: Page, label: string) {
    const dot = expenseDot(dayCell(page, 12));
    const count = await dot.count();
    expect.soft(count, `R4 payment dot before interaction (${label})`).toBe(1);
    if (count === 1) {
        await expect.soft(dot, `R4 rendered payment dot (${label})`).toBeVisible();
        await expect.soft(dot).toHaveCSS('opacity', '1');
    }
}

async function selectDay(page: Page, date: Date) {
    // Playwright moves the pointer into the cell to click it. The heading
    // anchors the details check outside the cell's own hover card.
    await dayCell(page, date.getDate()).click();
    await expect(calendar(page).getByText(`Selected: ${date.toLocaleDateString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric',
    })}`, { exact: true })).toBeVisible();
    return calendar(page).getByRole('heading', { name: `Selected Day Details — ${dueDateText(date)}`, exact: true }).locator('..');
}

async function checkActualDetails(page: Page, date: Date, label: string) {
    const details = await selectDay(page, date);
    const description = details.getByText(actualDescription, { exact: true });
    const count = await description.count();
    expect.soft(count, `R4 one saved $150 payment row (${label})`).toBe(1);
    if (count === 1) {
        const row = description.locator('../../..');
        await expect.soft(row).toBeVisible();
        await expect.soft(row.getByText('-$150', { exact: true })).toBeVisible();
        await expect.soft(row.getByText('Paid', { exact: true })).toBeVisible();
    }
}

async function checkDueDetails(page: Page, dueDate: Date, paymentDate: Date, label: string) {
    const details = await selectDay(page, dueDate);
    const row = details.getByText(dueDescription, { exact: true }).locator('../../..');
    await expect.soft(row).toBeVisible();
    await expect.soft(row.getByText('Paid', { exact: true })).toBeVisible();
    await expect.soft(row.getByText(`on ${paymentDateText(paymentDate)}`, { exact: true })).toBeVisible();
    expect.soft(await row.textContent(), `R4 paid due has no dollar amount (${label})`).not.toContain('$');
}

async function checkHover(page: Page, day: number, net: string) {
    const cell = dayCell(page, day);
    await cell.hover();
    const hover = cell.locator('div.pointer-events-none').filter({ has: page.getByText('Daily Net', { exact: true }) });
    const count = await hover.count();
    expect.soft(count, `R4 day ${day} has a hover card`).toBe(1);
    if (count === 1) {
        await expect.soft(hover).toHaveCSS('opacity', '1');
        const netRow = hover.getByText('Daily Net', { exact: true }).locator('..');
        await expect.soft(netRow, `R4 day ${day} Daily Net`).toHaveText(`Daily Net${net}`);
    }
}

test('R4 desktop Calendar shows the actual payment and status-only due before and after reload', async ({ page, request }, testInfo) => {
    const { paymentDate, dueDate } = await seed(page, request);
    await checkDot(page, 'desktop');
    await checkActualDetails(page, paymentDate, 'initial');
    await checkHover(page, 12, '-$150.00');
    await page.screenshot({ path: testInfo.outputPath('payment-day.png') });
    await checkDueDetails(page, dueDate, paymentDate, 'initial');
    await checkHover(page, 20, '$0.00');
    await page.screenshot({ path: testInfo.outputPath('due-day.png') });
    await page.reload();
    await expect(dayCell(page, 20).getByText(dueDescription, { exact: true })).toHaveCount(1);
    await checkActualDetails(page, paymentDate, 'reload');
    await checkDueDetails(page, dueDate, paymentDate, 'reload');
});

test.describe('R4 at 390 px', () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test('shows the payment dot before selecting or hovering', async ({ page, request }, testInfo) => {
        await seed(page, request);
        await checkDot(page, '390 px');
        await dayCell(page, 12).scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath('mobile-calendar.png') });
    });
});
