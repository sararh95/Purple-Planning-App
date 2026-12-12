import { test, expect } from '@playwright/test';

// Fresh synthetic user only. Configure alternate LOCAL emulator ports via env.
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099'}/identitytoolkit.googleapis.com/v1`;
const FS = `http://${process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'}/v1/projects/demo-purple-planning/databases/(default)/documents`;
const password = 'synthetic-dashboard-123';
test.use({ timezoneId: 'America/Los_Angeles' });

for (const width of [1280, 375]) test(`dashboard periods, totals and history remain truthful at ${width}px`, async ({ page, request }, testInfo) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width, height: 900 });
    const [year, month] = await page.evaluate(() => [new Date().getFullYear(), new Date().getMonth()]);
    const key = (offset: number) => { const d = new Date(year, month + offset, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
    const email = `dashboard-${width}-${Date.now()}@example.com`;
    const signed = await request.post(`${AUTH}/accounts:signUp?key=fake-emulator-key`, { data: { email, password, returnSecureToken: true } });
    expect(signed.ok()).toBe(true);
    const uid = (await signed.json()).localId;
    async function seed(path: string, row: Record<string, string | number | boolean>) {
        const fields = Object.fromEntries(Object.entries(row).map(([k, value]) => [k, typeof value === 'number' ? { doubleValue: value } : typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value }]));
        const response = await request.patch(`${FS}/users/${uid}/${path}`, { headers: { Authorization: 'Bearer owner' }, data: { fields } });
        expect(response.ok()).toBe(true);
    }
    await seed('settings/preferences', { onboardingCompleted: true, budgetActive: true, budgetStrategy: 'zero-based' });
    await seed('accounts/cash', { id: 'cash', type: 'checking', name: 'Synthetic Checking', balance: 1000 });
    for (const [id, amount, category, date, type] of [
        ['food', 50, ' food ', `${key(0)}-10`, 'expense'],
        ['other', 70, 'Travel', `${key(0)}-15`, 'expense'],
        ['refund', 20, 'FOOD', `${key(0)}-11`, 'income'],
        ['historical', 80, 'Food', `${key(-1)}-10`, 'expense'],
    ] as const) await seed(`transactions/${id}`, { id, amount, category, date, type, description: 'Synthetic dashboard regression' });
    await seed('budgets/global', { id: 'global', category: 'Food', limit: 900, spent: 0 });
    for (const offset of [-1, 0, 1]) await seed(`budgets/month${offset}`, { id: `month${offset}`, category: 'Food', month: key(offset), limit: (offset + 2) * 100, spent: 0 });
    await page.goto('/');
    await page.getByPlaceholder('name@example.com').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(/#\/dashboard/, { timeout: 30000 });
    const expense = page.getByText('Expenses in period', { exact: true }).locator('..').getByRole('heading');
    await expect(expense).toHaveText('$120');
    await expect(page.getByText('Net-worth history is unavailable.', { exact: false })).toBeVisible();
    await expect(page.getByText('Net Worth Trend', { exact: true }).locator('..').getByText('History unavailable', { exact: true })).toBeVisible();
    await expect(page.getByText('$170', { exact: true }).first()).toBeVisible();
    const calendar = page.getByText('Financial Calendar', { exact: true }).locator('..').locator('..');
    await calendar.getByText('10', { exact: true }).click();
    await expect(expense).toHaveText('$50');
    await calendar.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(expense).toHaveText('$120');
    await calendar.getByText('10', { exact: true }).click();
    await page.getByRole('button', { name: 'Clear selected day' }).click();
    await expect(expense).toHaveText('$120');
    await expect(calendar.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
    const header = page.locator('header').filter({ hasText: "Here's your financial overview" });
    await header.getByRole('button').filter({ has: page.locator('svg.lucide-chevron-left') }).click();
    await expect(expense).toHaveText('$80');
    const pie = page.getByRole('heading', { name: 'Spending Breakdown' }).locator('..').locator('..').locator('..');
    await expect(pie.getByText('$80', { exact: true }).first()).toBeVisible();
    const previousLabel = new Date(year, month - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
    const budgetComparison = page.getByText('Budget vs Actual', { exact: true }).locator('..');
    await expect(budgetComparison.getByText(previousLabel, { exact: true })).toBeVisible();
    await expect(page.getByText(`Six months through ${previousLabel}`, { exact: true })).toBeVisible();
    const previousDate = new Date(year, month - 1, 1);
    for (let i = 0; i < previousDate.getMonth(); i++) await header.getByRole('button').filter({ has: page.locator('svg.lucide-chevron-left') }).click();
    await expect(header.getByText(`January ${previousDate.getFullYear()}`, { exact: true })).toBeVisible();
    await calendar.getByText('31', { exact: true }).click();
    await header.getByRole('button').filter({ has: page.locator('svg.lucide-chevron-right') }).click();
    await expect(header.getByText(`February ${previousDate.getFullYear()}`, { exact: true })).toBeVisible();
    await expect(calendar.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0);
    await page.reload();
    await expect(expense).toHaveText('$120');
    const stored = await request.get(`${FS}/users/${uid}/accounts/cash`, { headers: { Authorization: 'Bearer owner' } });
    expect((await stored.json()).fields.balance.doubleValue).toBe(1000);
    const txs = await request.get(`${FS}/users/${uid}/transactions`, { headers: { Authorization: 'Bearer owner' } });
    expect((await txs.json()).documents).toHaveLength(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`dashboard-${width}.png`), fullPage: true });
});
